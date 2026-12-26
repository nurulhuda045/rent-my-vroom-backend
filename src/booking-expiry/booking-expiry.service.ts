import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { MessagingService } from '../messaging/messaging.service';
import { PaymentsService } from '../payments/payments.service';
import { BookingPaymentStatus, BookingStatus } from '../generated/prisma/client';

export const UNPAID_EXPIRY_REASON = 'Auto-cancelled: payment was not completed in time.';
export const NO_RESPONSE_EXPIRY_REASON =
  'Auto-cancelled: merchant did not respond within the response window.';

/**
 * Cancels ONLINE bookings that have run out of time:
 *
 *  1. Unpaid — the renter didn't pay before `paymentDueAt`. Nobody is
 *     notified by message (the merchant never saw it; the app shows the state).
 *  2. Unanswered — paid (or legacy) PENDING bookings whose merchant
 *     `responseDeadline` passed. The renter is refunded and both sides are
 *     notified.
 *
 * Every cancellation is a conditional update (status must still be PENDING),
 * so running several app instances, or a merchant accepting at the same
 * moment, can't double-cancel or double-notify.
 *
 * To move this to a queue (Bull/BullMQ): drop the @Cron and call
 * `processExpiredBookings()` from a repeating job.
 */
@Injectable()
export class BookingExpiryService {
  private readonly logger = new Logger(BookingExpiryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly messaging: MessagingService,
    private readonly payments: PaymentsService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async handleExpiredBookings(): Promise<void> {
    await this.processExpiredBookings();
  }

  async processExpiredBookings(): Promise<void> {
    await this.expireUnpaidBookings();
    await this.expireUnansweredBookings();
    await this.expireStaleExtensions();
  }

  /**
   * Extensions the renter didn't pay for in time, and requests still waiting
   * on the merchant when the trip's return time came, lapse. The booking
   * itself is unchanged.
   */
  private async expireStaleExtensions(): Promise<void> {
    const now = new Date();
    try {
      const unpaid = await this.prisma.bookingExtension.findMany({
        where: { status: 'AWAITING_PAYMENT', paymentDueAt: { lt: now } },
        select: { id: true },
      });
      for (const { id } of unpaid) {
        const result = await this.prisma.bookingExtension.updateMany({
          where: { id, status: 'AWAITING_PAYMENT' },
          data: { status: 'EXPIRED' },
        });
        if (result.count === 1) {
          await this.prisma.payment.updateMany({
            where: { extensionId: id, status: 'CREATED' },
            data: { status: 'CANCELLED' },
          });
        }
      }
      await this.prisma.bookingExtension.updateMany({
        where: { status: 'PENDING_MERCHANT', booking: { endDate: { lt: now } } },
        data: { status: 'EXPIRED' },
      });
    } catch (error) {
      this.logger.error('Failed to expire stale extension requests', error);
    }
  }

  private async expireUnpaidBookings(): Promise<void> {
    const now = new Date();
    const expired = await this.prisma.booking.findMany({
      where: {
        status: BookingStatus.PENDING,
        paymentStatus: BookingPaymentStatus.UNPAID,
        paymentDueAt: { lt: now },
      },
      select: { id: true },
    });

    for (const { id } of expired) {
      try {
        const result = await this.prisma.booking.updateMany({
          where: { id, status: BookingStatus.PENDING, paymentStatus: BookingPaymentStatus.UNPAID },
          data: {
            status: BookingStatus.CANCELLED,
            cancelledAt: now,
            cancellationReason: UNPAID_EXPIRY_REASON,
          },
        });
        if (result.count === 1) {
          await this.payments.cancelOpenOrders(id);
          this.logger.log(`Booking ${id} released (payment not completed)`);
        }
      } catch (error) {
        this.logger.error(`Failed to release unpaid booking ${id}`, error);
      }
    }
  }

  private async expireUnansweredBookings(): Promise<void> {
    const now = new Date();
    const expired = await this.prisma.booking.findMany({
      where: {
        status: BookingStatus.PENDING,
        responseDeadline: { lt: now },
        // Unpaid bookings are handled above and have no response deadline.
        OR: [{ paymentStatus: null }, { paymentStatus: { not: BookingPaymentStatus.UNPAID } }],
      },
      include: { renter: true, merchant: true, vehicle: true },
    });

    if (expired.length === 0) return;
    this.logger.log(`Auto-cancelling ${expired.length} unanswered booking(s)`);

    for (const booking of expired) {
      try {
        const result = await this.prisma.booking.updateMany({
          where: { id: booking.id, status: BookingStatus.PENDING },
          data: {
            status: BookingStatus.CANCELLED,
            cancelledAt: now,
            cancellationReason: NO_RESPONSE_EXPIRY_REASON,
          },
        });
        if (result.count === 0) continue; // someone else acted first

        if (booking.paymentStatus === BookingPaymentStatus.PAID) {
          await this.payments.refundBooking(booking.id, 'Merchant did not respond in time');
        }

        await Promise.allSettled([
          booking.renter
            ? this.messaging.notifyBookingAutoCancelledRenter(
                booking.renter.email,
                booking.renter.firstName,
                booking.renter.phone,
                booking,
              )
            : Promise.resolve(),
          this.messaging.notifyBookingAutoCancelledMerchant(
            booking.merchant.email,
            booking.merchant.firstName,
            booking.merchant.phone,
            booking,
          ),
        ]);

        this.logger.log(`Booking ${booking.id} auto-cancelled (no merchant response)`);
      } catch (error) {
        this.logger.error(`Failed to auto-cancel booking ${booking.id}`, error);
      }
    }
  }
}
