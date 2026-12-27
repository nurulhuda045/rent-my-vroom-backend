import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  BookingQuoteQueryDto,
  CompleteBookingDto,
  CreateBookingDto,
  CreateExtensionDto,
  CreateOfflineBookingDto,
  UpdateBookingStatusDto,
  UpdateOfflinePaymentDto,
} from './dto/bookings.dto';
import {
  BookingExtensionStatus,
  BookingMode,
  BookingPaymentStatus,
  BookingSource,
  BookingStatus,
  KYCStatus,
  LicenseStatus,
  VehicleRegistration,
  Prisma,
  Role,
} from '../generated/prisma/client';
import { MessagingService } from '../messaging/messaging.service';
import { SystemConfigService } from '../system-config/system-config.service';
import { ERROR_MESSAGES, paymentWindowMinutes } from '../common';
import { PaymentsService } from '../payments/payments.service';
import { PricingService } from '../pricing/pricing.service';
import { InvoicesService } from '../invoices/invoices.service';
import { computePriceBreakup } from '../pricing/pricing';
import {
  RentalChargeError,
  bookingCharge,
  lateReturnCharge,
  LATE_GRACE_MINUTES,
  MAX_ADVANCE_DAYS,
  endOfIstDay,
  startOfIstDay,
} from '../pricing/rental-charge';

/** Unpaid requests one renter can hold at once (each blocks a car for the payment window). */
export const MAX_OPEN_UNPAID_HOLDS = 2;

type TxClient = Prisma.TransactionClient;

/** Raw aggregate row; Postgres returns sums as numeric and counts as bigint. */
type MerchantStatsRow = Record<
  | 'currentMonthEarnings'
  | 'totalEarnings'
  | 'onlineEarnings'
  | 'offlineEarnings'
  | 'offlineAmountCollected'
  | 'onlineServiceFee'
  | 'onlinePayout'
  | 'activeBookingsCount'
  | 'totalBookingsCount',
  unknown
>;

/** Contact details a renter sees for the merchant on their own booking. */
const BOOKING_MERCHANT_FIELDS = {
  id: true,
  firstName: true,
  lastName: true,
  businessName: true,
  phone: true,
  email: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  state: true,
  postalCode: true,
  country: true,
  latitude: true,
  longitude: true,
  deletedAt: true,
} as const;

/**
 * A merchant who closed their account keeps a placeholder phone ("deleted:<id>")
 * so the row stays unique; never show that to a renter as a number to call.
 */
function presentMerchant<
  T extends { merchant?: { phone?: string | null; deletedAt?: Date | null } | null },
>(booking: T): T {
  if (!booking?.merchant?.deletedAt) return booking;
  return { ...booking, merchant: { ...booking.merchant, phone: null } };
}

/**
 * ONLINE bookings that haven't been paid are the renter's draft: merchants
 * don't see or act on them. (paymentStatus is null for offline and legacy
 * bookings, which stay visible.)
 */
const VISIBLE_TO_MERCHANT: Prisma.BookingWhereInput = {
  OR: [{ paymentStatus: null }, { paymentStatus: { not: BookingPaymentStatus.UNPAID } }],
};

/** The latest extension request, read with every booking. */
const LATEST_EXTENSION = { orderBy: { createdAt: 'desc' }, take: 1 } as const;

type ExtensionRow = {
  id: string;
  status: BookingExtensionStatus;
  newEndDate: Date;
  newDays: number | null;
  newHours: number | null;
  extraAmount: unknown;
  paymentDueAt: Date | null;
  declineReason: string | null;
  createdAt: Date;
  decidedAt: Date | null;
  paidAt: Date | null;
};

export function presentExtension(ext: ExtensionRow | null | undefined) {
  if (!ext) return null;
  return {
    id: ext.id,
    status: ext.status,
    newEndDate: ext.newEndDate,
    days: ext.newDays,
    hours: ext.newHours,
    extraAmount: Number(ext.extraAmount),
    paymentDueAt: ext.paymentDueAt,
    declineReason: ext.declineReason,
    createdAt: ext.createdAt,
    decidedAt: ext.decidedAt,
    paidAt: ext.paidAt,
  };
}

/**
 * Adds the booking-mode fields apps read: `hours` for hourly bookings,
 * `returnDueAt` (the end date) and the latest `extension`.
 */
function presentBooking<
  T extends {
    endDate: Date;
    bookingMode?: BookingMode | null;
    chargedHours?: number | null;
    extensions?: ExtensionRow[];
  },
>(booking: T) {
  if (!booking) return booking;
  const { extensions, ...rest } = booking;
  return {
    ...rest,
    hours: booking.bookingMode === BookingMode.HOURLY ? (booking.chargedHours ?? null) : null,
    returnDueAt: booking.endDate,
    extension: presentExtension(extensions?.[0]),
  };
}

/** Details a merchant sees for the renter on their own booking. */
const BOOKING_RENTER_FIELDS = {
  id: true,
  firstName: true,
  lastName: true,
  phone: true,
  email: true,
} as const;

@Injectable()
export class BookingsService {
  constructor(
    private prisma: PrismaService,
    private messagingService: MessagingService,
    private systemConfigService: SystemConfigService,
    private paymentsService: PaymentsService,
    private pricingService: PricingService,
    private invoicesService: InvoicesService,
  ) {}

  /**
   * Price quote for a renter before booking: tax-inclusive total with its
   * breakup and whether the dates are free. Does not hold the car.
   */
  async quote(query: BookingQuoteQueryDto) {
    const vehicleId = query.vehicleId;
    const startDate = new Date(query.startDate);
    const requestedEnd = new Date(query.endDate);
    const vehicle = await this.prisma.vehicle.findUnique({
      where: { id: vehicleId },
      select: { pricePerDay: true, pricePerHour: true, isAvailable: true },
    });
    if (!vehicle) {
      throw new NotFoundException(ERROR_MESSAGES.VEHICLE_NOT_FOUND);
    }
    if (!query.bookingMode && requestedEnd <= startDate) {
      throw new BadRequestException(ERROR_MESSAGES.BOOKING_DATE_RANGE_INVALID);
    }

    const charge = this.chargeFor(vehicle, {
      mode: query.bookingMode,
      start: startDate,
      end: requestedEnd,
      hours: query.hours,
    });
    const [overlapping, rates] = await Promise.all([
      this.findOverlappingBooking(vehicleId, startDate, charge.endDate),
      this.pricingService.getRates(),
    ]);

    return {
      vehicleId,
      startDate,
      // The return due time: 11:59 PM on the last day, or pick-up + hours.
      endDate: charge.endDate,
      bookingMode: charge.mode,
      days: charge.days,
      hours: charge.hours,
      pricePerDay: charge.pricePerDay,
      pricePerHour: charge.pricePerHour,
      available: vehicle.isAvailable && !overlapping && startDate > new Date(),
      priceBreakup: computePriceBreakup(charge.total, rates),
    };
  }

  /** The booking's price and return due time, by the day or by the hour (never mixed). */
  private chargeFor(
    vehicle: { pricePerDay: unknown; pricePerHour?: unknown },
    input: { mode?: BookingMode | null; start: Date; end?: Date | null; hours?: number | null },
  ) {
    if (input.start.getTime() > Date.now() + MAX_ADVANCE_DAYS * 24 * 60 * 60 * 1000) {
      throw new BadRequestException(`Pick-up can be at most ${MAX_ADVANCE_DAYS} days from today.`);
    }
    try {
      return bookingCharge(
        {
          pricePerDay: Number(vehicle.pricePerDay),
          pricePerHour: Number(vehicle.pricePerHour ?? 0),
        },
        input,
      );
    } catch (error) {
      if (error instanceof RentalChargeError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  /** Adds the renter-facing tax breakup to a booking. */
  private async withBreakup<T extends { totalPrice: unknown }>(booking: T) {
    if (!booking) return booking;
    return {
      ...booking,
      priceBreakup: await this.pricingService.breakupForBooking(booking as any),
    };
  }

  // ---------------------------------------------------------------------------
  // ONLINE booking flow (renter-initiated)
  // ---------------------------------------------------------------------------

  async create(renterId: string, dto: CreateBookingDto) {
    // Verify renter has approved license
    const renter = await this.prisma.user.findUnique({
      where: { id: renterId },
      include: { kyc: { select: { status: true, licenseExpiryDate: true } } },
    });

    if (!renter) {
      throw new NotFoundException('Renter not found');
    }

    if (renter.role !== Role.RENTER) {
      throw new ForbiddenException('Only renters can create bookings');
    }

    // Get vehicle and merchant info
    const vehicle = await this.prisma.vehicle.findUnique({
      where: { id: dto.vehicleId },
      include: { merchant: true },
    });

    if (!vehicle) {
      throw new NotFoundException(ERROR_MESSAGES.VEHICLE_NOT_FOUND);
    }

    if (!vehicle.isAvailable || vehicle.merchant.deletedAt) {
      throw new BadRequestException(ERROR_MESSAGES.BOOKING_VEHICLE_UNAVAILABLE);
    }

    // A vehicle with a number plate needs a verified driving licence. Low-speed
    // EVs (no plate, up to 25 km/h) are exempt under the Motor Vehicles rules,
    // so any signed-in renter can book them.
    const needsLicence = vehicle.registrationType !== VehicleRegistration.LOW_SPEED_EV;
    if (needsLicence && renter.licenseStatus !== LicenseStatus.APPROVED) {
      throw new ForbiddenException(ERROR_MESSAGES.BOOKING_LICENCE_REQUIRED);
    }

    // Price and return due time, by the day or by the hour.
    const startDate = new Date(dto.startDate);
    const requestedEnd = new Date(dto.endDate);

    if (startDate <= new Date()) {
      throw new BadRequestException(ERROR_MESSAGES.BOOKING_PAST_DATE);
    }

    if (!dto.bookingMode && requestedEnd <= startDate) {
      throw new BadRequestException(ERROR_MESSAGES.BOOKING_DATE_RANGE_INVALID);
    }

    const charge = this.chargeFor(vehicle, {
      mode: dto.bookingMode,
      start: startDate,
      end: requestedEnd,
      hours: dto.hours,
    });
    const endDate = charge.endDate;

    // The renter's licence must stay valid for the whole rental.
    if (
      needsLicence &&
      renter.kyc?.status === KYCStatus.APPROVED &&
      renter.kyc.licenseExpiryDate &&
      renter.kyc.licenseExpiryDate < endDate
    ) {
      throw new ForbiddenException(ERROR_MESSAGES.BOOKING_LICENSE_EXPIRES);
    }

    if (vehicle.merchantId === renterId) {
      throw new BadRequestException('You cannot book your own vehicle');
    }

    const totalPrice = charge.total;
    // Tax-inclusive price split + 15% platform fee, frozen on the booking.
    const pricing = await this.pricingService.snapshot(totalPrice, { chargeCommission: true });

    // The renter must pay within the payment window to confirm the request.
    // The merchant's response window (responseDeadline) starts only once the
    // booking is paid — see PaymentsService.verifyPayment.
    const now = new Date();
    const paymentDueAt = new Date(now.getTime() + paymentWindowMinutes() * 60 * 1000);

    // Overlap check + insert run under a per-vehicle lock so two renters
    // booking the same car at the same moment can't both succeed.
    const booking = await this.withVehicleLock(dto.vehicleId, async (tx) => {
      // Re-check under the lock: the merchant may have switched the car off or
      // closed their account (which takes the same lock) since the read above.
      const stillListed = await tx.vehicle.count({
        where: { id: dto.vehicleId, isAvailable: true, merchant: { deletedAt: null } },
      });
      if (stillListed === 0) {
        throw new BadRequestException(ERROR_MESSAGES.BOOKING_VEHICLE_UNAVAILABLE);
      }

      // Re-check the licence rule under the lock: the merchant may have turned
      // a low-speed EV into a registered vehicle since the read above (the
      // type change takes the same lock).
      if (renter.licenseStatus !== LicenseStatus.APPROVED) {
        const stillLicenceFree = await tx.vehicle.count({
          where: { id: dto.vehicleId, registrationType: VehicleRegistration.LOW_SPEED_EV },
        });
        if (stillLicenceFree === 0) {
          throw new ForbiddenException(ERROR_MESSAGES.BOOKING_LICENCE_REQUIRED);
        }
      }

      const overlapping = await this.findOverlappingBooking(dto.vehicleId, startDate, endDate, tx);

      if (overlapping) {
        throw new BadRequestException(ERROR_MESSAGES.BOOKING_OVERLAP);
      }

      // One renter can't hold the whole fleet with unpaid requests. The renter
      // lock makes the count and the insert atomic across different cars.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'renter:' + renterId}))`;
      const openHolds = await tx.booking.count({
        where: {
          renterId,
          source: BookingSource.ONLINE,
          status: BookingStatus.PENDING,
          paymentStatus: BookingPaymentStatus.UNPAID,
          paymentDueAt: { gt: new Date() },
        },
      });
      if (openHolds >= MAX_OPEN_UNPAID_HOLDS) {
        throw new ConflictException(ERROR_MESSAGES.BOOKING_TOO_MANY_UNPAID);
      }

      return tx.booking.create({
        data: {
          renterId,
          merchantId: vehicle.merchantId,
          vehicleId: dto.vehicleId,
          source: BookingSource.ONLINE,
          startDate,
          endDate,
          totalPrice,
          ...pricing.columns,
          bookingMode: charge.mode,
          chargedDays: charge.days,
          chargedHours: charge.hours,
          unitPrice: charge.unitPrice,
          renterNotes: dto.renterNotes,
          status: BookingStatus.PENDING,
          paymentStatus: BookingPaymentStatus.UNPAID,
          paymentDueAt,
        },
        include: {
          vehicle: true,
          renter: { select: BOOKING_RENTER_FIELDS },
          merchant: { select: BOOKING_MERCHANT_FIELDS },
        },
      });
    });

    // The merchant is notified after payment, not here.
    return { ...booking, priceBreakup: pricing.breakup };
  }

  async findRenterBookings(renterId: string) {
    const bookings = await this.prisma.booking.findMany({
      where: { renterId },
      include: {
        review: true,
        vehicle: true,
        merchant: { select: BOOKING_MERCHANT_FIELDS },
        extensions: LATEST_EXTENSION,
      },
      orderBy: { createdAt: 'desc' },
    });

    const rates = await this.pricingService.getRates();
    return bookings
      .map(presentMerchant)
      .map(presentBooking)
      .map((booking) => ({
        ...booking,
        priceBreakup: computePriceBreakup(
          Number(booking.totalPrice),
          booking.taxRatePercent !== null && booking.taxRatePercent !== undefined
            ? {
                taxRatePercent: Number(booking.taxRatePercent),
                taxSplit: (booking.taxSplit as any) ?? rates.taxSplit,
              }
            : rates,
        ),
      }));
  }

  /**
   * Single booking, visible only to its renter or its merchant.
   */
  async findOneForUser(bookingId: string, userId: string) {
    // The unread count is read alongside the booking (one round trip, not
    // two); it is only returned after the access check below passes.
    const [booking, unreadMessages] = await Promise.all([
      this.prisma.booking.findUnique({
        where: { id: bookingId },
        include: {
          review: true,
          vehicle: true,
          merchant: { select: BOOKING_MERCHANT_FIELDS },
          renter: { select: BOOKING_RENTER_FIELDS },
          extensions: LATEST_EXTENSION,
        },
      }),
      this.prisma.message.count({
        where: { bookingId, receiverId: userId, isRead: false },
      }),
    ]);

    if (!booking) {
      throw new NotFoundException(ERROR_MESSAGES.BOOKING_NOT_FOUND);
    }

    const isRenter = booking.renterId === userId;
    const isMerchant = booking.merchantId === userId;
    if (!isRenter && (!isMerchant || booking.paymentStatus === BookingPaymentStatus.UNPAID)) {
      throw new ForbiddenException(ERROR_MESSAGES.BOOKING_VIEW_UNAUTHORIZED);
    }

    return {
      ...(await this.withBreakup(presentBooking(presentMerchant(booking)))),
      unreadMessages,
    };
  }

  async findMerchantBookings(merchantId: string, source?: BookingSource) {
    const bookings = await this.prisma.booking.findMany({
      where: {
        merchantId,
        ...(source ? { source } : {}),
        ...VISIBLE_TO_MERCHANT,
      },
      include: {
        vehicle: true,
        renter: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phone: true,
            email: true,
          },
        },
        extensions: LATEST_EXTENSION,
      },
      orderBy: { createdAt: 'desc' },
    });

    return bookings.map(presentBooking);
  }

  async acceptBooking(bookingId: string, merchantId: string, dto?: UpdateBookingStatusDto) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { renter: true, vehicle: true },
    });

    if (!booking) {
      throw new NotFoundException(ERROR_MESSAGES.BOOKING_NOT_FOUND);
    }

    if (booking.merchantId !== merchantId) {
      throw new ForbiddenException(ERROR_MESSAGES.BOOKING_MANAGE_UNAUTHORIZED);
    }

    if (booking.status !== BookingStatus.PENDING) {
      throw new BadRequestException('Only pending bookings can be accepted');
    }

    if (booking.paymentStatus === BookingPaymentStatus.UNPAID) {
      throw new BadRequestException(ERROR_MESSAGES.BOOKING_PAYMENT_PENDING);
    }

    const updated = await this.transitionStatus(
      bookingId,
      [BookingStatus.PENDING],
      {
        status: BookingStatus.ACCEPTED,
        acceptedAt: new Date(),
        merchantNotes: dto?.merchantNotes,
      },
      {
        vehicle: true,
        renter: { select: BOOKING_RENTER_FIELDS },
      },
    );

    // Send notification to renter (online bookings only — offline never reaches PENDING)
    if (booking.renter) {
      await this.messagingService.notifyBookingAccepted(
        booking.renter.email,
        booking.renter.firstName,
        booking.renter.phone,
        updated,
      );
    }

    return updated;
  }

  async rejectBooking(bookingId: string, merchantId: string, dto?: UpdateBookingStatusDto) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { renter: true, vehicle: true },
    });

    if (!booking) {
      throw new NotFoundException(ERROR_MESSAGES.BOOKING_NOT_FOUND);
    }

    if (booking.merchantId !== merchantId) {
      throw new ForbiddenException(ERROR_MESSAGES.BOOKING_MANAGE_UNAUTHORIZED);
    }

    if (booking.status !== BookingStatus.PENDING) {
      throw new BadRequestException('Only pending bookings can be rejected');
    }

    const updated = await this.transitionStatus(
      bookingId,
      [BookingStatus.PENDING],
      {
        status: BookingStatus.REJECTED,
        rejectedAt: new Date(),
        merchantNotes: dto?.merchantNotes,
      },
      {
        vehicle: true,
        renter: { select: BOOKING_RENTER_FIELDS },
      },
    );

    if (booking.paymentStatus === BookingPaymentStatus.PAID) {
      await this.paymentsService.refundBooking(bookingId, 'Rejected by merchant');
    }

    if (booking.renter) {
      await this.messagingService.notifyBookingRejected(
        booking.renter.email,
        booking.renter.firstName,
        booking.renter.phone,
        updated,
      );
    }

    return updated;
  }

  /**
   * What a return at `returnedAt` (default now) would cost in late charges.
   * For the merchant's return screen; nothing is saved.
   */
  async returnQuote(bookingId: string, merchantId: string, returnedAt?: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { vehicle: true },
    });
    if (!booking) throw new NotFoundException(ERROR_MESSAGES.BOOKING_NOT_FOUND);
    if (booking.merchantId !== merchantId) {
      throw new ForbiddenException(ERROR_MESSAGES.BOOKING_MANAGE_UNAUTHORIZED);
    }
    const at = returnedAt ? new Date(returnedAt) : new Date();
    const late = lateReturnCharge(this.lateRates(booking), booking.endDate, at);
    return {
      returnDueAt: booking.endDate,
      returnedAt: at,
      graceMinutes: LATE_GRACE_MINUTES,
      ...late,
    };
  }

  /**
   * The merchant marks the vehicle returned. A return more than 30 minutes
   * after the due time adds a late charge, paid at the counter: it joins the
   * booking total and the invoice, with no platform fee on it.
   */
  async completeBooking(bookingId: string, merchantId: string, dto: CompleteBookingDto = {}) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { renter: true, vehicle: true },
    });

    if (!booking) {
      throw new NotFoundException(ERROR_MESSAGES.BOOKING_NOT_FOUND);
    }

    if (booking.merchantId !== merchantId) {
      throw new ForbiddenException(ERROR_MESSAGES.BOOKING_MANAGE_UNAUTHORIZED);
    }

    if (booking.status !== BookingStatus.ACCEPTED) {
      throw new BadRequestException('Only accepted bookings can be completed');
    }

    const now = new Date();
    const returnedAt = dto.returnedAt ? new Date(dto.returnedAt) : now;
    // A minute of slack for clocks a little ahead.
    if (returnedAt.getTime() > now.getTime() + 60 * 1000) {
      throw new BadRequestException(ERROR_MESSAGES.BOOKING_RETURN_IN_FUTURE);
    }
    if (returnedAt < booking.startDate) {
      throw new BadRequestException(ERROR_MESSAGES.BOOKING_RETURN_BEFORE_START);
    }

    const late = lateReturnCharge(this.lateRates(booking), booking.endDate, returnedAt);
    const money =
      late.lateCharge > 0
        ? await this.pricingService.repriceColumns(
            booking,
            Number(booking.totalPrice) + late.lateCharge,
            // Fee only on what was paid online (walk-ins carry no fee rate).
            Number(booking.totalPrice),
          )
        : {};

    const updated = await this.transitionStatus(
      bookingId,
      [BookingStatus.ACCEPTED],
      {
        status: BookingStatus.COMPLETED,
        completedAt: now,
        returnedAt,
        lateMinutes: late.lateMinutes,
        lateCharge: late.lateCharge,
        ...money,
      },
      {
        vehicle: true,
        renter: { select: BOOKING_RENTER_FIELDS },
        extensions: LATEST_EXTENSION,
      },
    );
    await this.closeOpenExtensions(bookingId);
    if (late.lateCharge > 0) await this.refreshInvoiceSafely(bookingId);

    // Skip renter email for offline bookings (merchant handles communication in-person)
    if (booking.source === BookingSource.ONLINE && booking.renter) {
      await this.messagingService.notifyBookingCompleted(
        booking.renter.email,
        booking.renter.firstName,
        booking.renter.phone,
        updated,
      );
    }

    return this.withBreakup(presentBooking(updated));
  }

  /** Late charges use the booking's own day/hour price where it has one, else the vehicle's. */
  private lateRates(booking: {
    bookingMode: BookingMode | null;
    unitPrice: unknown;
    vehicle: { pricePerDay: unknown; pricePerHour: unknown };
  }) {
    const unit =
      booking.unitPrice !== null && booking.unitPrice !== undefined
        ? Number(booking.unitPrice)
        : null;
    return {
      pricePerDay:
        booking.bookingMode === BookingMode.DAILY && unit !== null
          ? unit
          : Number(booking.vehicle.pricePerDay),
      pricePerHour:
        booking.bookingMode === BookingMode.HOURLY && unit !== null
          ? unit
          : Number(booking.vehicle.pricePerHour ?? 0),
    };
  }

  // ---------------------------------------------------------------------------
  // Extensions: the renter asks to return later, the merchant decides, the
  // renter pays the difference online (PaymentsService), then the due moves.
  // ---------------------------------------------------------------------------

  async requestExtension(bookingId: string, renterId: string, dto: CreateExtensionDto) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { vehicle: true },
    });
    if (!booking) throw new NotFoundException(ERROR_MESSAGES.BOOKING_NOT_FOUND);
    if (booking.renterId !== renterId) {
      throw new ForbiddenException(ERROR_MESSAGES.BOOKING_VIEW_UNAUTHORIZED);
    }
    if (booking.status !== BookingStatus.ACCEPTED || booking.source !== BookingSource.ONLINE) {
      throw new BadRequestException(ERROR_MESSAGES.EXTENSION_NOT_ALLOWED);
    }
    if (!booking.bookingMode) {
      throw new BadRequestException(ERROR_MESSAGES.EXTENSION_OLD_BOOKING);
    }
    if (booking.endDate <= new Date()) {
      throw new BadRequestException(ERROR_MESSAGES.EXTENSION_TOO_LATE);
    }

    const plan = this.extensionPlan(booking, dto);

    return this.withVehicleLock(booking.vehicleId, async (tx) => {
      const open = await tx.bookingExtension.count({
        where: {
          bookingId,
          status: {
            in: [BookingExtensionStatus.PENDING_MERCHANT, BookingExtensionStatus.AWAITING_PAYMENT],
          },
        },
      });
      if (open > 0) throw new ConflictException(ERROR_MESSAGES.EXTENSION_ALREADY_OPEN);

      const clash = await this.findOverlappingBooking(
        booking.vehicleId,
        booking.endDate,
        plan.newEndDate,
        tx,
        bookingId,
      );
      if (clash) throw new ConflictException(ERROR_MESSAGES.EXTENSION_NOT_FREE);

      const ext = await tx.bookingExtension.create({
        data: {
          bookingId,
          previousEndDate: booking.endDate,
          newEndDate: plan.newEndDate,
          newDays: plan.newDays,
          newHours: plan.newHours,
          extraAmount: plan.extraAmount,
        },
      });
      return presentExtension(ext);
    });
  }

  /** The new return time and what the extra time costs, at the booking's own price. */
  private extensionPlan(
    booking: {
      bookingMode: BookingMode | null;
      startDate: Date;
      endDate: Date;
      chargedDays: number | null;
      chargedHours: number | null;
      unitPrice: unknown;
      vehicle: { pricePerDay: unknown; pricePerHour: unknown };
    },
    dto: CreateExtensionDto,
  ) {
    const mode = booking.bookingMode as BookingMode;
    const unit =
      booking.unitPrice !== null && booking.unitPrice !== undefined
        ? Number(booking.unitPrice)
        : Number(
            mode === BookingMode.HOURLY
              ? booking.vehicle.pricePerHour
              : booking.vehicle.pricePerDay,
          );
    const rates =
      mode === BookingMode.HOURLY
        ? { pricePerDay: 0, pricePerHour: unit }
        : { pricePerDay: unit, pricePerHour: 0 };
    const charge = this.chargeFor(rates, {
      mode,
      start: booking.startDate,
      end: new Date(dto.newEndDate),
      hours: dto.hours,
    });
    const before =
      mode === BookingMode.HOURLY ? (booking.chargedHours ?? 0) : (booking.chargedDays ?? 0);
    const after = mode === BookingMode.HOURLY ? charge.hours : charge.days;
    if (after <= before || charge.endDate <= booking.endDate) {
      throw new BadRequestException(ERROR_MESSAGES.EXTENSION_NOT_LATER);
    }
    return {
      newEndDate: charge.endDate,
      newDays: mode === BookingMode.DAILY ? after : null,
      newHours: mode === BookingMode.HOURLY ? after : null,
      extraAmount: Math.round((after - before) * unit * 100) / 100,
    };
  }

  /** Merchant accepts: the renter then has the payment window to pay the difference. */
  async acceptExtension(bookingId: string, extensionId: string, merchantId: string) {
    const ext = await this.getExtensionForMerchant(bookingId, extensionId, merchantId);
    if (ext.status !== BookingExtensionStatus.PENDING_MERCHANT) {
      throw new ConflictException(ERROR_MESSAGES.EXTENSION_NOT_PENDING);
    }
    const now = new Date();
    if (ext.booking.status !== BookingStatus.ACCEPTED || ext.booking.endDate <= now) {
      throw new BadRequestException(ERROR_MESSAGES.EXTENSION_TOO_LATE);
    }
    const updated = await this.withVehicleLock(ext.booking.vehicleId, async (tx) => {
      const clash = await this.findOverlappingBooking(
        ext.booking.vehicleId,
        ext.booking.endDate,
        ext.newEndDate,
        tx,
        bookingId,
      );
      if (clash) throw new ConflictException(ERROR_MESSAGES.EXTENSION_NOT_FREE);
      const result = await tx.bookingExtension.updateMany({
        where: { id: extensionId, status: BookingExtensionStatus.PENDING_MERCHANT },
        data: {
          status: BookingExtensionStatus.AWAITING_PAYMENT,
          decidedAt: now,
          paymentDueAt: new Date(now.getTime() + paymentWindowMinutes() * 60 * 1000),
        },
      });
      if (result.count === 0) throw new ConflictException(ERROR_MESSAGES.EXTENSION_NOT_PENDING);
      return tx.bookingExtension.findUnique({ where: { id: extensionId } });
    });
    return presentExtension(updated);
  }

  async declineExtension(
    bookingId: string,
    extensionId: string,
    merchantId: string,
    reason?: string,
  ) {
    const ext = await this.getExtensionForMerchant(bookingId, extensionId, merchantId);
    const result = await this.prisma.bookingExtension.updateMany({
      where: { id: extensionId, status: BookingExtensionStatus.PENDING_MERCHANT },
      data: {
        status: BookingExtensionStatus.DECLINED,
        decidedAt: new Date(),
        declineReason: reason?.trim() || null,
      },
    });
    if (result.count === 0) throw new ConflictException(ERROR_MESSAGES.EXTENSION_NOT_PENDING);
    return presentExtension(
      await this.prisma.bookingExtension.findUnique({ where: { id: ext.id } }),
    );
  }

  private async getExtensionForMerchant(
    bookingId: string,
    extensionId: string,
    merchantId: string,
  ) {
    const ext = await this.prisma.bookingExtension.findUnique({
      where: { id: extensionId },
      include: { booking: true },
    });
    if (!ext || ext.bookingId !== bookingId) {
      throw new NotFoundException(ERROR_MESSAGES.EXTENSION_NOT_FOUND);
    }
    if (ext.booking.merchantId !== merchantId) {
      throw new ForbiddenException(ERROR_MESSAGES.BOOKING_MANAGE_UNAUTHORIZED);
    }
    return ext;
  }

  /** A booking that ends or is cancelled closes any open extension request. */
  private async closeOpenExtensions(bookingId: string) {
    await this.prisma.bookingExtension.updateMany({
      where: {
        bookingId,
        status: {
          in: [BookingExtensionStatus.PENDING_MERCHANT, BookingExtensionStatus.AWAITING_PAYMENT],
        },
      },
      data: { status: BookingExtensionStatus.EXPIRED },
    });
    await this.paymentsService.cancelOpenOrders(bookingId);
  }

  private async refreshInvoiceSafely(bookingId: string) {
    try {
      await this.invoicesService.refreshForBooking(bookingId);
    } catch {
      // The invoice can be refreshed again later; the return itself stands.
    }
  }

  async cancelBooking(bookingId: string, renterId: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { renter: true, vehicle: true, merchant: true },
    });

    if (!booking) {
      throw new NotFoundException(ERROR_MESSAGES.BOOKING_NOT_FOUND);
    }

    if (booking.renterId !== renterId) {
      throw new ForbiddenException(ERROR_MESSAGES.BOOKING_CANCEL_UNAUTHORIZED);
    }

    // Walk-ins are the merchant's own records; only the merchant cancels them.
    if (booking.source !== BookingSource.ONLINE) {
      throw new ForbiddenException(ERROR_MESSAGES.BOOKING_WALK_IN_RENTER_CANCEL);
    }

    if (booking.status !== BookingStatus.PENDING && booking.status !== BookingStatus.ACCEPTED) {
      throw new BadRequestException(ERROR_MESSAGES.BOOKING_CANCEL_NOT_ALLOWED);
    }

    const now = new Date();
    const isUnpaid = booking.paymentStatus === BookingPaymentStatus.UNPAID;

    // An unpaid request can always be withdrawn; the merchant never saw it.
    const cancellationWindowHours = isUnpaid
      ? 0
      : await this.systemConfigService.getCancellationWindowHours();
    const hoursUntilStart = (booking.startDate.getTime() - now.getTime()) / (1000 * 60 * 60);

    if (!isUnpaid && hoursUntilStart < cancellationWindowHours) {
      throw new BadRequestException(
        ERROR_MESSAGES.BOOKING_CANCEL_WINDOW_EXPIRED.replace(
          '{hours}',
          String(cancellationWindowHours),
        ),
      );
    }

    const updated = await this.transitionStatus(
      bookingId,
      [BookingStatus.PENDING, BookingStatus.ACCEPTED],
      {
        status: BookingStatus.CANCELLED,
        cancelledAt: now,
        cancellationReason: 'Cancelled by renter',
      },
      {
        vehicle: true,
        renter: { select: BOOKING_RENTER_FIELDS },
        merchant: { select: BOOKING_MERCHANT_FIELDS },
      },
    );

    // Decide from the state at cancellation time, not the earlier read: a
    // payment may have completed in between.
    const paidWhenCancelled = updated.paymentStatus === BookingPaymentStatus.PAID;
    await this.paymentsService.cancelOpenOrders(bookingId);
    // No-op when nothing succeeded; refunds a payment that slipped in.
    await this.closeOpenExtensions(bookingId);
    await this.paymentsService.refundBooking(bookingId, 'Cancelled by renter');

    if (isUnpaid && !paidWhenCancelled) {
      // The merchant never saw this request.
      return this.prisma.booking.findUnique({
        where: { id: bookingId },
        include: {
          vehicle: true,
          renter: { select: BOOKING_RENTER_FIELDS },
          merchant: { select: BOOKING_MERCHANT_FIELDS },
        },
      });
    }

    await this.messagingService.notifyBookingCancelledMerchant(
      booking.merchant.email,
      booking.merchant.firstName,
      booking.merchant.phone,
      updated,
    );

    return this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: {
        vehicle: true,
        renter: { select: BOOKING_RENTER_FIELDS },
        merchant: { select: BOOKING_MERCHANT_FIELDS },
      },
    });
  }

  /**
   * Merchant cancels an ONLINE booking they already accepted (car broke down,
   * double-booked elsewhere, ...). Allowed only before the trip starts. The
   * renter is always refunded in full through the normal refund path, which
   * also cancels the invoice; the booking leaves the merchant's earnings and
   * statement because those only count ACCEPTED/COMPLETED bookings.
   */
  async cancelByMerchant(bookingId: string, merchantId: string, reason: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { renter: true, vehicle: true },
    });

    if (!booking) {
      throw new NotFoundException(ERROR_MESSAGES.BOOKING_NOT_FOUND);
    }
    if (booking.merchantId !== merchantId) {
      throw new ForbiddenException(ERROR_MESSAGES.BOOKING_MANAGE_UNAUTHORIZED);
    }
    if (booking.source !== BookingSource.ONLINE) {
      throw new BadRequestException(ERROR_MESSAGES.BOOKING_ONLINE_ONLY);
    }
    if (booking.status !== BookingStatus.ACCEPTED) {
      throw new BadRequestException(ERROR_MESSAGES.BOOKING_MERCHANT_CANCEL_NOT_ALLOWED);
    }
    if (booking.startDate <= new Date()) {
      throw new BadRequestException(ERROR_MESSAGES.BOOKING_MERCHANT_CANCEL_STARTED);
    }

    const trimmedReason = reason.trim();
    const updated = await this.transitionStatus(
      bookingId,
      [BookingStatus.ACCEPTED],
      {
        status: BookingStatus.CANCELLED,
        cancelledAt: new Date(),
        cancellationReason: `Cancelled by merchant: ${trimmedReason}`,
      },
      {
        vehicle: true,
        renter: { select: BOOKING_RENTER_FIELDS },
        merchant: { select: BOOKING_MERCHANT_FIELDS },
      },
    );

    await this.paymentsService.cancelOpenOrders(bookingId);
    await this.closeOpenExtensions(bookingId);
    await this.paymentsService.refundBooking(bookingId, 'Cancelled by merchant');

    if (booking.renter) {
      await this.messagingService.notifyBookingCancelledByMerchantRenter(
        booking.renter.email,
        booking.renter.firstName,
        booking.renter.phone,
        updated,
        trimmedReason,
      );
    }

    // Re-read so the response shows the refund state.
    const result = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: {
        vehicle: true,
        renter: { select: BOOKING_RENTER_FIELDS },
        merchant: { select: BOOKING_MERCHANT_FIELDS },
      },
    });
    return this.withBreakup(result);
  }

  // ---------------------------------------------------------------------------
  // OFFLINE booking flow (merchant-initiated walk-in)
  // ---------------------------------------------------------------------------

  async createOffline(merchantId: string, dto: CreateOfflineBookingDto) {
    // Vehicle ownership check
    const vehicle = await this.prisma.vehicle.findUnique({
      where: { id: dto.vehicleId },
    });

    if (!vehicle) {
      throw new NotFoundException(ERROR_MESSAGES.VEHICLE_NOT_FOUND);
    }

    if (vehicle.merchantId !== merchantId) {
      throw new ForbiddenException(ERROR_MESSAGES.BOOKING_VEHICLE_UNAUTHORIZED);
    }

    const createAsCompleted = dto.createAsCompleted === true;

    // Availability check only applies to forward-looking bookings. A merchant
    // should still be allowed to record a past walk-in (createAsCompleted) even
    // if the vehicle has since been disabled.
    if (!createAsCompleted && !vehicle.isAvailable) {
      throw new BadRequestException(ERROR_MESSAGES.BOOKING_VEHICLE_UNAVAILABLE);
    }

    const startDate = new Date(dto.startDate);
    const requestedEnd = new Date(dto.endDate);

    if (!dto.bookingMode && requestedEnd <= startDate) {
      throw new BadRequestException(ERROR_MESSAGES.BOOKING_DATE_RANGE_INVALID);
    }
    const charge = this.chargeFor(vehicle, {
      mode: dto.bookingMode,
      start: startDate,
      end: requestedEnd,
      hours: dto.hours,
    });
    const endDate = charge.endDate;

    // For ACCEPTED offline bookings, reject past start dates (allow today, in
    // India time). Back-dated creations (createAsCompleted=true) must already
    // have ended: a "completed" trip in the future would skip the overlap
    // check and count in earnings early.
    if (!createAsCompleted) {
      if (startDate < startOfIstDay(new Date())) {
        throw new BadRequestException(ERROR_MESSAGES.BOOKING_PAST_DATE);
      }
    } else {
      // A trip recorded as already completed must have ended: an hourly one
      // by now, a day one on or before today (its due time is 11:59 PM, so a
      // same-day walk-in returned this afternoon still counts).
      const now = new Date();
      const latestEnd =
        charge.mode === 'HOURLY' ? new Date(now.getTime() + 60 * 1000) : endOfIstDay(now);
      if (startDate > now || endDate > latestEnd) {
        throw new BadRequestException(ERROR_MESSAGES.BOOKING_COMPLETED_IN_FUTURE);
      }
    }

    // Computed price; the merchant may override it for walk-in discounts.
    const computedPrice = charge.total;
    const totalPrice = dto.totalPrice !== undefined ? dto.totalPrice : computedPrice;
    if (dto.amountCollected !== undefined && dto.amountCollected > totalPrice) {
      throw new BadRequestException(ERROR_MESSAGES.BOOKING_COLLECTED_OVER_TOTAL);
    }
    // Walk-ins are found and paid off-platform, so no platform fee is taken.
    const pricing = await this.pricingService.snapshot(totalPrice, { chargeCommission: false });

    // Hybrid customer linking: auto-attach renterId if phone matches an existing RENTER
    const existingUser = await this.prisma.user.findUnique({
      where: { phone: dto.offlineCustomerPhone },
    });
    const linkedRenterId =
      existingUser && existingUser.role === Role.RENTER ? existingUser.id : null;

    const now = new Date();
    const status = createAsCompleted ? BookingStatus.COMPLETED : BookingStatus.ACCEPTED;

    const booking = await this.withVehicleLock(dto.vehicleId, async (tx) => {
      // Re-check under the lock: the merchant may have closed their account
      // (which takes the same lock) while this request was in flight.
      const stillOwned = await tx.vehicle.count({
        where: { id: dto.vehicleId, merchantId, merchant: { deletedAt: null } },
      });
      if (stillOwned === 0) {
        throw new BadRequestException(ERROR_MESSAGES.BOOKING_VEHICLE_UNAVAILABLE);
      }

      // Offline bookings share inventory with online bookings. A back-dated
      // COMPLETED entry does not block future dates (it's already finished).
      if (!createAsCompleted) {
        const overlapping = await this.findOverlappingBooking(
          dto.vehicleId,
          startDate,
          endDate,
          tx,
        );
        if (overlapping) {
          throw new BadRequestException(ERROR_MESSAGES.BOOKING_OVERLAP);
        }
      }

      return tx.booking.create({
        data: {
          merchantId,
          vehicleId: dto.vehicleId,
          renterId: linkedRenterId,
          source: BookingSource.OFFLINE,
          startDate,
          endDate,
          totalPrice,
          ...pricing.columns,
          bookingMode: charge.mode,
          chargedDays: charge.days,
          chargedHours: charge.hours,
          unitPrice: charge.unitPrice,
          status,
          acceptedAt: now,
          completedAt: createAsCompleted ? now : null,
          merchantNotes: dto.merchantNotes,
          offlineCustomerName: dto.offlineCustomerName,
          offlineCustomerPhone: dto.offlineCustomerPhone,
          offlineCustomerEmail: dto.offlineCustomerEmail,
          offlineCustomerNotes: dto.offlineCustomerNotes,
          paymentMethod: dto.paymentMethod,
          amountCollected: dto.amountCollected,
          paymentNote: dto.paymentNote,
        },
        include: {
          vehicle: true,
          renter: { select: BOOKING_RENTER_FIELDS },
          merchant: { select: BOOKING_MERCHANT_FIELDS },
        },
      });
    });

    // Intentionally no notifications: merchant created the booking in-person,
    // and the renter (online or linked) did not initiate it.
    return booking;
  }

  async updateOfflinePayment(bookingId: string, merchantId: string, dto: UpdateOfflinePaymentDto) {
    const booking = await this.getOfflineBookingForMerchant(bookingId, merchantId);
    if (dto.amountCollected > Number(booking.totalPrice)) {
      throw new BadRequestException(ERROR_MESSAGES.BOOKING_COLLECTED_OVER_TOTAL);
    }

    return this.prisma.booking.update({
      where: { id: bookingId },
      data: {
        paymentMethod: dto.paymentMethod,
        amountCollected: dto.amountCollected,
        paymentNote: dto.paymentNote,
      },
      include: {
        vehicle: true,
        renter: { select: BOOKING_RENTER_FIELDS },
        merchant: { select: BOOKING_MERCHANT_FIELDS },
      },
    });
  }

  async cancelOfflineBooking(bookingId: string, merchantId: string) {
    const booking = await this.getOfflineBookingForMerchant(bookingId, merchantId);

    if (booking.status !== BookingStatus.ACCEPTED) {
      throw new BadRequestException(ERROR_MESSAGES.BOOKING_OFFLINE_CANCEL_NOT_ALLOWED);
    }

    return this.prisma.booking.update({
      where: { id: bookingId },
      data: {
        status: BookingStatus.CANCELLED,
        cancelledAt: new Date(),
      },
      include: {
        vehicle: true,
        renter: { select: BOOKING_RENTER_FIELDS },
        merchant: { select: BOOKING_MERCHANT_FIELDS },
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Merchant stats (includes both online and offline)
  // ---------------------------------------------------------------------------

  async getMerchantStats(merchantId: string) {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    // One pass over the merchant's bookings (index on merchantId) instead of
    // eight separate aggregate queries. "Visible" matches VISIBLE_TO_MERCHANT:
    // unpaid online requests are hidden from the merchant.
    const [row] = await this.prisma.$queryRaw<MerchantStatsRow[]>(Prisma.sql`
      SELECT
        COALESCE(SUM("totalPrice") FILTER (
          WHERE status IN ('ACCEPTED', 'COMPLETED') AND "startDate" >= ${startOfMonth}
        ), 0) AS "currentMonthEarnings",
        COALESCE(SUM("totalPrice") FILTER (WHERE status = 'COMPLETED'), 0) AS "totalEarnings",
        COALESCE(SUM("totalPrice") FILTER (
          WHERE source = 'ONLINE' AND status = 'COMPLETED'
        ), 0) AS "onlineEarnings",
        COALESCE(SUM("totalPrice") FILTER (
          WHERE source = 'OFFLINE' AND status = 'COMPLETED'
        ), 0) AS "offlineEarnings",
        COALESCE(SUM("amountCollected") FILTER (WHERE source = 'OFFLINE'), 0) AS "offlineAmountCollected",
        COALESCE(SUM("commissionAmount") FILTER (
          WHERE source = 'ONLINE' AND status = 'COMPLETED'
        ), 0) AS "onlineServiceFee",
        COALESCE(SUM("merchantPayout") FILTER (
          WHERE source = 'ONLINE' AND status = 'COMPLETED'
        ), 0) AS "onlinePayout",
        COUNT(*) FILTER (
          WHERE status IN ('PENDING', 'ACCEPTED') AND "paymentStatus" IS DISTINCT FROM 'UNPAID'
        ) AS "activeBookingsCount",
        COUNT(*) FILTER (WHERE "paymentStatus" IS DISTINCT FROM 'UNPAID') AS "totalBookingsCount"
      FROM "Booking"
      WHERE "merchantId" = ${merchantId}::uuid
    `);

    return {
      currentMonthEarnings: Number(row?.currentMonthEarnings ?? 0),
      totalEarnings: Number(row?.totalEarnings ?? 0),
      onlineEarnings: Number(row?.onlineEarnings ?? 0),
      offlineEarnings: Number(row?.offlineEarnings ?? 0),
      offlineAmountCollected: Number(row?.offlineAmountCollected ?? 0),
      // Platform service fee on completed online bookings, and what's left for the merchant
      onlineServiceFee: Number(row?.onlineServiceFee ?? 0),
      onlinePayout: Number(row?.onlinePayout ?? 0),
      activeBookingsCount: Number(row?.activeBookingsCount ?? 0),
      totalBookingsCount: Number(row?.totalBookingsCount ?? 0),
    };
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /**
   * Unified vehicle availability check — shared by online and offline flows
   * so both channels block each other on overlapping dates. Considers
   * PENDING + ACCEPTED bookings (i.e. anything actively holding the vehicle).
   */
  private async findOverlappingBooking(
    vehicleId: string,
    startDate: Date,
    endDate: Date,
    client: TxClient | PrismaService = this.prisma,
    excludeBookingId?: string,
  ) {
    const now = new Date();
    const booking = await client.booking.findFirst({
      where: {
        vehicleId,
        ...(excludeBookingId ? { id: { not: excludeBookingId } } : {}),
        status: { in: [BookingStatus.PENDING, BookingStatus.ACCEPTED] },
        startDate: { lt: endDate },
        endDate: { gt: startDate },
        // An unpaid request whose payment window has lapsed no longer holds
        // the car (the expiry job cancels it within a minute).
        OR: [
          { paymentStatus: null },
          { paymentStatus: { not: BookingPaymentStatus.UNPAID } },
          { paymentDueAt: { gt: now } },
        ],
      },
      // Callers only need to know whether one exists.
      select: { id: true },
    });
    if (booking) return booking;
    // An accepted extension holds its extra time while the renter pays.
    const extension = await client.bookingExtension.findFirst({
      where: {
        status: BookingExtensionStatus.AWAITING_PAYMENT,
        paymentDueAt: { gt: now },
        previousEndDate: { lt: endDate },
        newEndDate: { gt: startDate },
        booking: {
          vehicleId,
          status: BookingStatus.ACCEPTED,
          ...(excludeBookingId ? { id: { not: excludeBookingId } } : {}),
        },
      },
      select: { bookingId: true },
    });
    return extension ? { id: extension.bookingId } : null;
  }

  /**
   * Atomically move a booking from one of `fromStatuses` to a new status.
   * Guards against races with the expiry cron, the other party, or a double
   * tap (e.g. a merchant accepting a booking the renter just cancelled).
   */
  private async transitionStatus(
    bookingId: string,
    fromStatuses: BookingStatus[],
    data: Prisma.BookingUpdateManyMutationInput,
    include: Prisma.BookingInclude,
  ) {
    const result = await this.prisma.booking.updateMany({
      where: { id: bookingId, status: { in: fromStatuses } },
      data,
    });

    if (result.count === 0) {
      throw new ConflictException(ERROR_MESSAGES.BOOKING_STATUS_CHANGED);
    }

    return this.prisma.booking.findUnique({ where: { id: bookingId }, include });
  }

  /**
   * Run `fn` in a transaction holding a Postgres advisory lock scoped to the
   * vehicle, so availability check + insert are atomic across requests and
   * across app instances. The lock is released when the transaction ends.
   */
  private withVehicleLock<T>(vehicleId: string, fn: (tx: TxClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${vehicleId}))`;
      return fn(tx);
    });
  }

  private async getOfflineBookingForMerchant(bookingId: string, merchantId: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
    });

    if (!booking) {
      throw new NotFoundException(ERROR_MESSAGES.BOOKING_NOT_FOUND);
    }

    if (booking.merchantId !== merchantId) {
      throw new ForbiddenException(ERROR_MESSAGES.BOOKING_MANAGE_UNAUTHORIZED);
    }

    if (booking.source !== BookingSource.OFFLINE) {
      throw new BadRequestException(ERROR_MESSAGES.BOOKING_OFFLINE_ONLY);
    }

    return booking;
  }
}
