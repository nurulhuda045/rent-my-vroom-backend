import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { BookingsService } from './bookings.service';
import {
  BookingPaymentStatus,
  BookingSource,
  BookingStatus,
  KYCStatus,
  LicenseStatus,
  Role,
  VehicleRegistration,
} from '../generated/prisma/client';
import { randomUUID } from 'crypto';
import { PricingService } from '../pricing/pricing.service';

const makeService = () => {
  const prisma: any = {
    user: { findUnique: jest.fn() },
    vehicle: { findUnique: jest.fn(), count: jest.fn().mockResolvedValue(1) },
    message: { count: jest.fn().mockResolvedValue(0) },
    booking: {
      create: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    bookingExtension: {
      findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    $executeRaw: jest.fn().mockResolvedValue(0),
  };
  // Interactive transactions run the callback against the same mock client.
  prisma.$transaction = jest.fn((fn: any) => fn(prisma));

  const messagingService = {
    notifyNewBookingMerchant: jest.fn(),
    notifyBookingCancelledMerchant: jest.fn(),
    notifyBookingAccepted: jest.fn(),
    notifyBookingRejected: jest.fn(),
    notifyBookingCancelledByMerchantRenter: jest.fn(),
  } as any;

  const systemConfigService = {
    getCancellationWindowHours: jest.fn().mockResolvedValue(4),
  } as any;

  const paymentsService = {
    refundBooking: jest.fn(),
    cancelOpenOrders: jest.fn(),
  } as any;

  return {
    service: new BookingsService(
      prisma,
      messagingService,
      systemConfigService,
      paymentsService,
      new PricingService({ get: jest.fn().mockResolvedValue(null) } as any),
      { refreshForBooking: jest.fn() } as any,
    ),
    prisma,
    messagingService,
    systemConfigService,
    paymentsService,
  };
};

const approvedRenter = (id: string, kyc: any = null) => ({
  id,
  role: Role.RENTER,
  licenseStatus: LicenseStatus.APPROVED,
  kyc,
});

const availableVehicle = (id: string, merchantId: string) => ({
  id,
  isAvailable: true,
  pricePerDay: 100,
  merchantId,
  merchant: { email: 'merchant@example.com', firstName: 'Mina' },
});

// Fixed base (rounded to the minute, 1h ahead) so day counts are exact.
const BASE = Math.ceil(Date.now() / 60000) * 60000 + 60 * 60 * 1000;
const inDays = (days: number) => new Date(BASE + days * 24 * 60 * 60 * 1000).toISOString();

describe('BookingsService.create', () => {
  it('throws NotFoundException when renter does not exist', async () => {
    const { service, prisma } = makeService();
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(
      service.create(randomUUID(), {
        vehicleId: randomUUID(),
        startDate: '2026-01-01T10:00:00Z',
        endDate: '2026-01-02T10:00:00Z',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('throws BadRequestException when startDate is in the past', async () => {
    const { service, prisma } = makeService();
    const renterId = randomUUID();
    const merchantId = randomUUID();
    const vehicleId = randomUUID();

    prisma.user.findUnique.mockResolvedValue({
      id: renterId,
      role: Role.RENTER,
      licenseStatus: LicenseStatus.APPROVED,
    });

    prisma.vehicle.findUnique.mockResolvedValue({
      id: vehicleId,
      isAvailable: true,
      pricePerDay: 100,
      merchantId,
      merchant: { email: 'merchant@example.com', firstName: 'Mina' },
    });

    await expect(
      service.create(renterId, {
        vehicleId,
        startDate: '2020-01-01T10:00:00Z',
        endDate: '2020-01-05T10:00:00Z',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.booking.create).not.toHaveBeenCalled();
  });

  it('throws BadRequestException when endDate is before or equal to startDate', async () => {
    const { service, prisma } = makeService();
    const renterId = randomUUID();
    const merchantId = randomUUID();
    const vehicleId = randomUUID();

    prisma.user.findUnique.mockResolvedValue({
      id: renterId,
      role: Role.RENTER,
      licenseStatus: LicenseStatus.APPROVED,
    });

    prisma.vehicle.findUnique.mockResolvedValue({
      id: vehicleId,
      isAvailable: true,
      pricePerDay: 100,
      merchantId,
      merchant: { email: 'merchant@example.com', firstName: 'Mina' },
    });

    await expect(
      service.create(renterId, {
        vehicleId,
        startDate: '2030-01-02T10:00:00Z',
        endDate: '2030-01-02T10:00:00Z',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.booking.create).not.toHaveBeenCalled();
  });

  it('keeps renter role guard in place', async () => {
    const { service, prisma } = makeService();
    const userId = randomUUID();
    const vehicleId = randomUUID();

    prisma.user.findUnique.mockResolvedValue({
      id: userId,
      role: Role.MERCHANT,
      licenseStatus: LicenseStatus.APPROVED,
    });

    await expect(
      service.create(userId, {
        vehicleId,
        startDate: '2026-01-01T10:00:00Z',
        endDate: '2026-01-03T10:00:00Z',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('BookingsService.cancelBooking', () => {
  it('throws NotFoundException when booking does not exist', async () => {
    const { service, prisma } = makeService();
    prisma.booking.findUnique.mockResolvedValue(null);

    await expect(service.cancelBooking(randomUUID(), randomUUID())).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('throws ForbiddenException when renter does not own the booking', async () => {
    const { service, prisma } = makeService();
    const bookingId = randomUUID();
    const renterId = randomUUID();

    prisma.booking.findUnique.mockResolvedValue({
      id: bookingId,
      renterId: randomUUID(), // different renter
      status: BookingStatus.PENDING,
      startDate: new Date('2030-06-01T10:00:00Z'),
    });

    await expect(service.cancelBooking(bookingId, renterId)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('throws BadRequestException when booking is already completed', async () => {
    const { service, prisma } = makeService();
    const bookingId = randomUUID();
    const renterId = randomUUID();

    prisma.booking.findUnique.mockResolvedValue({
      id: bookingId,
      renterId,
      source: BookingSource.ONLINE,
      status: BookingStatus.COMPLETED,
      startDate: new Date('2030-06-01T10:00:00Z'),
    });

    await expect(service.cancelBooking(bookingId, renterId)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('throws BadRequestException when within cancellation window', async () => {
    const { service, prisma, systemConfigService } = makeService();
    systemConfigService.getCancellationWindowHours.mockResolvedValue(4);
    const bookingId = randomUUID();
    const renterId = randomUUID();

    const twoHoursFromNow = new Date(Date.now() + 2 * 60 * 60 * 1000);
    prisma.booking.findUnique.mockResolvedValue({
      id: bookingId,
      renterId,
      source: BookingSource.ONLINE,
      status: BookingStatus.PENDING,
      startDate: twoHoursFromNow,
    });

    await expect(service.cancelBooking(bookingId, renterId)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('successfully cancels a booking outside the cancellation window', async () => {
    const { service, prisma, systemConfigService } = makeService();
    systemConfigService.getCancellationWindowHours.mockResolvedValue(4);
    const bookingId = randomUUID();
    const renterId = randomUUID();

    const tenHoursFromNow = new Date(Date.now() + 10 * 60 * 60 * 1000);
    const bookingData = {
      id: bookingId,
      renterId,
      source: BookingSource.ONLINE,
      status: BookingStatus.PENDING,
      startDate: tenHoursFromNow,
      renter: { email: 'renter@test.com', firstName: 'John' },
      merchant: { email: 'merchant@test.com', firstName: 'Jane', phone: '+10000000001' },
      vehicle: { make: 'Toyota', model: 'Camry' },
    };

    prisma.booking.findUnique
      .mockResolvedValueOnce(bookingData)
      .mockResolvedValue({ ...bookingData, status: BookingStatus.CANCELLED });

    const result = await service.cancelBooking(bookingId, renterId);
    expect(result.status).toBe(BookingStatus.CANCELLED);
    expect(prisma.booking.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: bookingId,
          status: { in: [BookingStatus.PENDING, BookingStatus.ACCEPTED] },
        },
        data: expect.objectContaining({ status: BookingStatus.CANCELLED }),
      }),
    );
  });

  it('lets a renter withdraw an unpaid request inside the window, without notifying the merchant', async () => {
    const { service, prisma, messagingService, paymentsService } = makeService();
    const bookingId = randomUUID();
    const renterId = randomUUID();
    const booking = {
      id: bookingId,
      renterId,
      source: BookingSource.ONLINE,
      status: BookingStatus.PENDING,
      paymentStatus: BookingPaymentStatus.UNPAID,
      startDate: new Date(Date.now() + 60 * 60 * 1000), // 1h away, inside a 4h window
      merchant: { email: 'm@test.com' },
    };
    prisma.booking.findUnique.mockResolvedValue(booking);

    await service.cancelBooking(bookingId, renterId);

    expect(paymentsService.cancelOpenOrders).toHaveBeenCalledWith(bookingId);
    expect(messagingService.notifyBookingCancelledMerchant).not.toHaveBeenCalled();
  });

  it('refunds a payment that completed between the read and the cancellation', async () => {
    const { service, prisma, paymentsService, messagingService } = makeService();
    const bookingId = randomUUID();
    const renterId = randomUUID();
    const stale = {
      id: bookingId,
      renterId,
      source: BookingSource.ONLINE,
      status: BookingStatus.PENDING,
      paymentStatus: BookingPaymentStatus.UNPAID,
      startDate: new Date(Date.now() + 48 * 60 * 60 * 1000),
      merchant: { email: 'm@test.com' },
    };
    prisma.booking.findUnique.mockResolvedValueOnce(stale).mockResolvedValue({
      ...stale,
      status: BookingStatus.CANCELLED,
      paymentStatus: BookingPaymentStatus.PAID,
    });

    await service.cancelBooking(bookingId, renterId);

    expect(paymentsService.refundBooking).toHaveBeenCalledWith(bookingId, 'Cancelled by renter');
    expect(messagingService.notifyBookingCancelledMerchant).toHaveBeenCalled();
  });

  it('refunds a paid booking that the renter cancels', async () => {
    const { service, prisma, paymentsService } = makeService();
    const bookingId = randomUUID();
    const renterId = randomUUID();
    const booking = {
      id: bookingId,
      renterId,
      source: BookingSource.ONLINE,
      status: BookingStatus.ACCEPTED,
      paymentStatus: BookingPaymentStatus.PAID,
      startDate: new Date(Date.now() + 48 * 60 * 60 * 1000),
      merchant: { email: 'm@test.com' },
    };
    prisma.booking.findUnique.mockResolvedValue(booking);

    await service.cancelBooking(bookingId, renterId);

    expect(paymentsService.refundBooking).toHaveBeenCalledWith(bookingId, 'Cancelled by renter');
  });

  it("doesn't let a renter cancel a merchant's walk-in booking linked to their phone", async () => {
    const { service, prisma } = makeService();
    const bookingId = randomUUID();
    const renterId = randomUUID();
    prisma.booking.findUnique.mockResolvedValue({
      id: bookingId,
      renterId,
      source: BookingSource.OFFLINE,
      status: BookingStatus.ACCEPTED,
      startDate: new Date('2030-06-01T10:00:00Z'),
    });
    await expect(service.cancelBooking(bookingId, renterId)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(prisma.booking.updateMany).not.toHaveBeenCalled();
  });
});

describe('BookingsService online payment + concurrency', () => {
  it('creates an UNPAID booking with a payment deadline under a vehicle lock, and does not notify the merchant yet', async () => {
    const { service, prisma, messagingService } = makeService();
    const renterId = randomUUID();
    const merchantId = randomUUID();
    const vehicleId = randomUUID();
    prisma.user.findUnique.mockResolvedValue(approvedRenter(renterId));
    prisma.vehicle.findUnique.mockResolvedValue(availableVehicle(vehicleId, merchantId));
    prisma.booking.create.mockResolvedValue({ id: 'b1', merchant: {} });

    await service.create(renterId, { vehicleId, startDate: inDays(2), endDate: inDays(4) });

    expect(prisma.$transaction).toHaveBeenCalled();
    expect(prisma.$executeRaw).toHaveBeenCalled(); // advisory lock
    const data = prisma.booking.create.mock.calls[0][0].data;
    expect(data.paymentStatus).toBe(BookingPaymentStatus.UNPAID);
    expect(data.paymentDueAt).toBeInstanceOf(Date);
    expect(data.responseDeadline).toBeUndefined();
    // By the day: pick-up day to return day, both counted = 3 days at 100.
    expect(data.totalPrice).toBe(300);
    expect(data).toMatchObject({
      bookingMode: 'DAILY',
      chargedDays: 3,
      chargedHours: 0,
      unitPrice: 100,
    });
    expect(messagingService.notifyNewBookingMerchant).not.toHaveBeenCalled();
  });

  it('rejects an overlapping booking found inside the lock', async () => {
    const { service, prisma } = makeService();
    const renterId = randomUUID();
    const vehicleId = randomUUID();
    prisma.user.findUnique.mockResolvedValue(approvedRenter(renterId));
    prisma.vehicle.findUnique.mockResolvedValue(availableVehicle(vehicleId, randomUUID()));
    prisma.booking.findFirst.mockResolvedValue({ id: 'existing' });

    await expect(
      service.create(renterId, { vehicleId, startDate: inDays(2), endDate: inDays(3) }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.booking.create).not.toHaveBeenCalled();
  });

  it('refuses a booking that ends after the renter licence expires', async () => {
    const { service, prisma } = makeService();
    const renterId = randomUUID();
    const vehicleId = randomUUID();
    prisma.user.findUnique.mockResolvedValue(
      approvedRenter(renterId, {
        status: KYCStatus.APPROVED,
        licenseExpiryDate: new Date(inDays(3)),
      }),
    );
    prisma.vehicle.findUnique.mockResolvedValue(availableVehicle(vehicleId, randomUUID()));

    await expect(
      service.create(renterId, { vehicleId, startDate: inDays(2), endDate: inDays(5) }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses a vehicle with a number plate when the renter licence is not verified', async () => {
    const { service, prisma } = makeService();
    const renterId = randomUUID();
    const vehicleId = randomUUID();
    prisma.user.findUnique.mockResolvedValue({
      ...approvedRenter(renterId),
      licenseStatus: LicenseStatus.PENDING,
    });
    prisma.vehicle.findUnique.mockResolvedValue({
      ...availableVehicle(vehicleId, randomUUID()),
      registrationType: VehicleRegistration.REGISTERED,
    });

    await expect(
      service.create(renterId, { vehicleId, startDate: inDays(2), endDate: inDays(3) }),
    ).rejects.toThrow('Verify your driving licence to book vehicles with a number plate');
    expect(prisma.booking.create).not.toHaveBeenCalled();
  });

  it('lets a renter without a verified licence book a low-speed EV', async () => {
    const { service, prisma } = makeService();
    const renterId = randomUUID();
    const vehicleId = randomUUID();
    prisma.user.findUnique.mockResolvedValue({
      ...approvedRenter(renterId),
      licenseStatus: LicenseStatus.REJECTED,
    });
    prisma.vehicle.findUnique.mockResolvedValue({
      ...availableVehicle(vehicleId, randomUUID()),
      registrationType: VehicleRegistration.LOW_SPEED_EV,
    });
    prisma.booking.create.mockResolvedValue({ id: 'b1', merchant: {} });

    await service.create(renterId, { vehicleId, startDate: inDays(2), endDate: inDays(3) });

    expect(prisma.booking.create).toHaveBeenCalled();
  });

  it('refuses an unverified renter if the vehicle became registered before the lock', async () => {
    const { service, prisma } = makeService();
    const renterId = randomUUID();
    const vehicleId = randomUUID();
    prisma.user.findUnique.mockResolvedValue({
      ...approvedRenter(renterId),
      licenseStatus: LicenseStatus.PENDING,
    });
    prisma.vehicle.findUnique.mockResolvedValue({
      ...availableVehicle(vehicleId, randomUUID()),
      registrationType: VehicleRegistration.LOW_SPEED_EV,
    });
    prisma.vehicle.count.mockImplementation(({ where }: any) =>
      Promise.resolve(where.registrationType ? 0 : 1),
    );

    await expect(
      service.create(renterId, { vehicleId, startDate: inDays(2), endDate: inDays(3) }),
    ).rejects.toThrow('Verify your driving licence');
    expect(prisma.booking.create).not.toHaveBeenCalled();
  });

  it('ignores licence expiry for a low-speed EV', async () => {
    const { service, prisma } = makeService();
    const renterId = randomUUID();
    const vehicleId = randomUUID();
    prisma.user.findUnique.mockResolvedValue(
      approvedRenter(renterId, {
        status: KYCStatus.APPROVED,
        licenseExpiryDate: new Date(inDays(3)),
      }),
    );
    prisma.vehicle.findUnique.mockResolvedValue({
      ...availableVehicle(vehicleId, randomUUID()),
      registrationType: VehicleRegistration.LOW_SPEED_EV,
    });
    prisma.booking.create.mockResolvedValue({ id: 'b1', merchant: {} });

    await service.create(renterId, { vehicleId, startDate: inDays(2), endDate: inDays(5) });

    expect(prisma.booking.create).toHaveBeenCalled();
  });

  it('does not let a merchant accept an unpaid booking', async () => {
    const { service, prisma } = makeService();
    const merchantId = randomUUID();
    prisma.booking.findUnique.mockResolvedValue({
      id: 'b1',
      merchantId,
      status: BookingStatus.PENDING,
      paymentStatus: BookingPaymentStatus.UNPAID,
    });

    await expect(service.acceptBooking('b1', merchantId)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.booking.updateMany).not.toHaveBeenCalled();
  });

  it('returns 409 when the booking changed status between read and write', async () => {
    const { service, prisma } = makeService();
    const merchantId = randomUUID();
    prisma.booking.findUnique.mockResolvedValue({
      id: 'b1',
      merchantId,
      status: BookingStatus.PENDING,
      paymentStatus: BookingPaymentStatus.PAID,
    });
    prisma.booking.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.acceptBooking('b1', merchantId)).rejects.toBeInstanceOf(ConflictException);
  });

  it('refunds when a merchant rejects a paid booking', async () => {
    const { service, prisma, paymentsService } = makeService();
    const merchantId = randomUUID();
    prisma.booking.findUnique.mockResolvedValue({
      id: 'b1',
      merchantId,
      status: BookingStatus.PENDING,
      paymentStatus: BookingPaymentStatus.PAID,
      renter: { email: 'r@test.com' },
    });

    await service.rejectBooking('b1', merchantId);

    expect(paymentsService.refundBooking).toHaveBeenCalledWith('b1', 'Rejected by merchant');
  });
});

describe('BookingsService.findOneForUser', () => {
  it('returns the booking to its renter with an unread count', async () => {
    const { service, prisma } = makeService();
    prisma.booking.findUnique.mockResolvedValue({ id: 'b1', renterId: 'r', merchantId: 'm' });
    prisma.message.count.mockResolvedValue(3);

    await expect(service.findOneForUser('b1', 'r')).resolves.toMatchObject({ unreadMessages: 3 });
  });

  it('hides it from anyone else', async () => {
    const { service, prisma } = makeService();
    prisma.booking.findUnique.mockResolvedValue({ id: 'b1', renterId: 'r', merchantId: 'm' });

    await expect(service.findOneForUser('b1', 'x')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('hides an unpaid request from the merchant', async () => {
    const { service, prisma } = makeService();
    prisma.booking.findUnique.mockResolvedValue({
      id: 'b1',
      renterId: 'r',
      merchantId: 'm',
      paymentStatus: BookingPaymentStatus.UNPAID,
    });

    await expect(service.findOneForUser('b1', 'm')).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('BookingsService.cancelByMerchant', () => {
  const acceptedOnline = (merchantId: string, overrides: any = {}) => ({
    id: 'b1',
    merchantId,
    source: 'ONLINE',
    status: BookingStatus.ACCEPTED,
    paymentStatus: BookingPaymentStatus.PAID,
    startDate: new Date(Date.now() + 24 * 60 * 60 * 1000),
    endDate: new Date(Date.now() + 48 * 60 * 60 * 1000),
    totalPrice: 500,
    renter: { email: 'r@test.com', firstName: 'Ria', phone: '+919800000001' },
    vehicle: { make: 'Maruti', model: 'Swift' },
    ...overrides,
  });

  it('cancels, refunds in full and tells the renter with the reason', async () => {
    const { service, prisma, paymentsService, messagingService } = makeService();
    const merchantId = randomUUID();
    prisma.booking.findUnique.mockResolvedValue(acceptedOnline(merchantId));

    await service.cancelByMerchant('b1', merchantId, '  Car failed its service check ');

    const update = prisma.booking.updateMany.mock.calls[0][0];
    expect(update.where).toEqual({ id: 'b1', status: { in: [BookingStatus.ACCEPTED] } });
    expect(update.data.status).toBe(BookingStatus.CANCELLED);
    expect(update.data.cancellationReason).toBe(
      'Cancelled by merchant: Car failed its service check',
    );
    expect(paymentsService.cancelOpenOrders).toHaveBeenCalledWith('b1');
    expect(paymentsService.refundBooking).toHaveBeenCalledWith('b1', 'Cancelled by merchant');
    expect(messagingService.notifyBookingCancelledByMerchantRenter).toHaveBeenCalledWith(
      'r@test.com',
      'Ria',
      '+919800000001',
      expect.anything(),
      'Car failed its service check',
    );
  });

  it("refuses another merchant's booking", async () => {
    const { service, prisma, paymentsService } = makeService();
    prisma.booking.findUnique.mockResolvedValue(acceptedOnline(randomUUID()));

    await expect(service.cancelByMerchant('b1', randomUUID(), 'x')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(paymentsService.refundBooking).not.toHaveBeenCalled();
  });

  it.each([
    ['a pending request', { status: BookingStatus.PENDING }],
    ['a completed trip', { status: BookingStatus.COMPLETED }],
    ['a walk-in booking', { source: 'OFFLINE' }],
    ['a trip that already started', { startDate: new Date(Date.now() - 60 * 1000) }],
  ])('refuses %s', async (_label, overrides) => {
    const { service, prisma, paymentsService } = makeService();
    const merchantId = randomUUID();
    prisma.booking.findUnique.mockResolvedValue(acceptedOnline(merchantId, overrides));

    await expect(service.cancelByMerchant('b1', merchantId, 'x')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.booking.updateMany).not.toHaveBeenCalled();
    expect(paymentsService.refundBooking).not.toHaveBeenCalled();
  });

  it('returns 409 and refunds nothing when the renter cancelled first', async () => {
    const { service, prisma, paymentsService } = makeService();
    const merchantId = randomUUID();
    prisma.booking.findUnique.mockResolvedValue(acceptedOnline(merchantId));
    prisma.booking.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.cancelByMerchant('b1', merchantId, 'x')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(paymentsService.refundBooking).not.toHaveBeenCalled();
  });
});

describe('BookingsService.create against closed listings', () => {
  it('refuses a car whose merchant closed their account', async () => {
    const { service, prisma } = makeService();
    const renterId = randomUUID();
    const vehicleId = randomUUID();
    prisma.user.findUnique.mockResolvedValue(approvedRenter(renterId));
    prisma.vehicle.findUnique.mockResolvedValue({
      ...availableVehicle(vehicleId, randomUUID()),
      merchant: { deletedAt: new Date() },
    });

    await expect(
      service.create(renterId, { vehicleId, startDate: inDays(2), endDate: inDays(3) }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.booking.create).not.toHaveBeenCalled();
  });

  it('re-checks the listing under the vehicle lock', async () => {
    const { service, prisma } = makeService();
    const renterId = randomUUID();
    const vehicleId = randomUUID();
    prisma.user.findUnique.mockResolvedValue(approvedRenter(renterId));
    prisma.vehicle.findUnique.mockResolvedValue(availableVehicle(vehicleId, randomUUID()));
    prisma.vehicle.count.mockResolvedValue(0);

    await expect(
      service.create(renterId, { vehicleId, startDate: inDays(2), endDate: inDays(3) }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.booking.create).not.toHaveBeenCalled();
  });
});

describe('BookingsService.createOffline against a closing account', () => {
  it('re-checks the merchant account under the vehicle lock', async () => {
    const { service, prisma } = makeService();
    const merchantId = randomUUID();
    const vehicleId = randomUUID();
    prisma.vehicle.findUnique.mockResolvedValue(availableVehicle(vehicleId, merchantId));
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.vehicle.count.mockResolvedValue(0);

    await expect(
      service.createOffline(merchantId, {
        vehicleId,
        startDate: inDays(2),
        endDate: inDays(3),
        offlineCustomerName: 'Walk In',
        offlineCustomerPhone: '+919877777777',
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.vehicle.count).toHaveBeenCalledWith({
      where: { id: vehicleId, merchantId, merchant: { deletedAt: null } },
    });
    expect(prisma.booking.create).not.toHaveBeenCalled();
  });
});
