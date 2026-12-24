import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import {
  BookingPaymentStatus,
  BookingSource,
  BookingStatus,
  PaymentStatus,
} from '../generated/prisma/client';
import { MessagingService } from '../messaging/messaging.service';
import { ERROR_MESSAGES, merchantResponseDeadline } from '../common';
import { PAYMENT_GATEWAY, PaymentGateway } from './gateways/payment-gateway.interface';
import { VerifyPaymentDto } from './dto/payments.dto';
import { InvoicesService } from '../invoices/invoices.service';

const PAYMENT_PUBLIC_FIELDS = {
  id: true,
  bookingId: true,
  amount: true,
  currency: true,
  provider: true,
  status: true,
  providerOrderId: true,
  providerPaymentId: true,
  failureReason: true,
  createdAt: true,
  paidAt: true,
  refundedAt: true,
} as const;

/**
 * Online payment for ONLINE bookings.
 *
 * Flow: renter creates booking (PENDING, paymentStatus UNPAID, paymentDueAt)
 *   → POST /payments/bookings/:bookingId/order   (gateway order)
 *   → app runs the gateway checkout
 *   → POST /payments/:paymentId/verify            (booking becomes PAID,
 *     merchant response window starts, merchant is notified)
 * Rejection, renter cancellation or auto-expiry of a PAID booking refunds it.
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly messaging: MessagingService,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly invoices: InvoicesService,
  ) {}

  /**
   * Create (or reuse) a gateway order for the renter's unpaid booking.
   */
  async createOrder(bookingId: string, renterId: string) {
    const booking = await this.prisma.booking.findUnique({ where: { id: bookingId } });

    if (!booking) {
      throw new NotFoundException(ERROR_MESSAGES.BOOKING_NOT_FOUND);
    }
    if (booking.renterId !== renterId) {
      throw new ForbiddenException(ERROR_MESSAGES.BOOKING_VIEW_UNAUTHORIZED);
    }
    this.assertAwaitingPayment(booking);

    const existing = await this.prisma.payment.findFirst({
      where: { bookingId, status: PaymentStatus.CREATED, provider: this.gateway.name },
      orderBy: { createdAt: 'desc' },
    });

    const amount = Number(booking.totalPrice);
    const currency = 'INR';

    if (existing) {
      return this.orderResponse(existing, booking.paymentDueAt, {
        mode: this.gateway.name.toLowerCase(),
        orderId: existing.providerOrderId,
        amount,
        currency,
      });
    }

    // Reserve our own id first so it can be sent to the gateway as receipt.
    const paymentId = randomUUID();
    const order = await this.gateway.createOrder({
      amount,
      currency,
      receipt: paymentId,
      notes: { bookingId },
    });

    const payment = await this.prisma.payment.create({
      data: {
        id: paymentId,
        bookingId,
        userId: renterId,
        amount,
        currency,
        provider: this.gateway.name,
        providerOrderId: order.orderId,
      },
    });

    return this.orderResponse(payment, booking.paymentDueAt, order.clientParams);
  }

  /**
   * Confirm a payment with the checkout result from the app. Idempotent: a
   * second call for an already-successful payment returns the same result.
   */
  async verifyPayment(paymentId: string, renterId: string, dto: VerifyPaymentDto) {
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: { booking: true },
    });

    if (!payment) {
      throw new NotFoundException(ERROR_MESSAGES.PAYMENT_NOT_FOUND);
    }
    if (payment.booking.renterId !== renterId) {
      throw new ForbiddenException(ERROR_MESSAGES.BOOKING_VIEW_UNAUTHORIZED);
    }

    if (payment.status === PaymentStatus.SUCCEEDED) {
      // A retry is also the recovery path if the invoice failed last time.
      await this.issueInvoiceSafely(payment.bookingId);
      return this.paymentResult(paymentId);
    }
    if (payment.status !== PaymentStatus.CREATED) {
      throw new ConflictException(ERROR_MESSAGES.PAYMENT_NOT_OPEN);
    }

    const valid = await this.gateway.verifyPayment({
      orderId: payment.providerOrderId,
      providerPaymentId: dto.providerPaymentId,
      signature: dto.signature,
    });

    if (!valid) {
      await this.prisma.payment.updateMany({
        where: { id: paymentId, status: PaymentStatus.CREATED },
        data: {
          status: PaymentStatus.FAILED,
          providerPaymentId: dto.providerPaymentId,
          failureReason: 'Payment verification failed',
        },
      });
      throw new BadRequestException(ERROR_MESSAGES.PAYMENT_FAILED);
    }

    const now = new Date();
    const { paymentUpdated, bookingUpdated } = await this.prisma.$transaction(async (tx) => {
      const paymentUpdate = await tx.payment.updateMany({
        where: { id: paymentId, status: PaymentStatus.CREATED },
        data: {
          status: PaymentStatus.SUCCEEDED,
          providerPaymentId: dto.providerPaymentId,
          paidAt: now,
        },
      });
      if (paymentUpdate.count === 0) {
        return { paymentUpdated: false, bookingUpdated: false };
      }

      const bookingUpdate = await tx.booking.updateMany({
        where: {
          id: payment.bookingId,
          status: BookingStatus.PENDING,
          paymentStatus: BookingPaymentStatus.UNPAID,
          // A payment that lands after the window is treated as late and refunded.
          OR: [{ paymentDueAt: null }, { paymentDueAt: { gt: now } }],
        },
        data: {
          paymentStatus: BookingPaymentStatus.PAID,
          paidAt: now,
          responseDeadline: merchantResponseDeadline(payment.booking.startDate, now),
        },
      });
      return { paymentUpdated: true, bookingUpdated: bookingUpdate.count === 1 };
    });

    if (!paymentUpdated) {
      // Another request settled this payment first.
      return this.paymentResult(paymentId);
    }

    if (!bookingUpdated) {
      // The booking expired or was cancelled while the renter was paying:
      // the money must go back.
      this.logger.warn(`Payment ${paymentId} succeeded for a booking that is no longer open`);
      await this.refundPayment(paymentId, 'Booking was no longer open when payment completed');
      throw new ConflictException(ERROR_MESSAGES.PAYMENT_BOOKING_CLOSED);
    }

    await this.issueInvoiceSafely(payment.bookingId);
    await this.notifyMerchantOfPaidBooking(payment.bookingId);
    return this.paymentResult(paymentId);
  }

  async findForBooking(bookingId: string, userId: string) {
    const booking = await this.prisma.booking.findUnique({ where: { id: bookingId } });
    if (!booking) {
      throw new NotFoundException(ERROR_MESSAGES.BOOKING_NOT_FOUND);
    }
    if (booking.renterId !== userId && booking.merchantId !== userId) {
      throw new ForbiddenException(ERROR_MESSAGES.BOOKING_VIEW_UNAUTHORIZED);
    }

    return this.prisma.payment.findMany({
      where: { bookingId },
      select: PAYMENT_PUBLIC_FIELDS,
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Refund the successful payment on a booking (merchant rejected, renter
   * cancelled, or merchant never responded). Safe to call when nothing was
   * paid. Never throws: a gateway failure leaves the payment REFUND_PENDING
   * so it can be retried/handled from the gateway dashboard.
   */
  async refundBooking(bookingId: string, reason: string): Promise<void> {
    const payment = await this.prisma.payment.findFirst({
      where: { bookingId, status: PaymentStatus.SUCCEEDED },
    });
    if (!payment) return;
    await this.refundPayment(payment.id, reason);
  }

  /** Close unpaid orders when their booking is cancelled or expires. */
  async cancelOpenOrders(bookingId: string): Promise<void> {
    await this.prisma.payment.updateMany({
      where: { bookingId, status: PaymentStatus.CREATED },
      data: { status: PaymentStatus.CANCELLED },
    });
  }

  // ---------------------------------------------------------------------------

  private async refundPayment(paymentId: string, reason: string): Promise<void> {
    const claimed = await this.prisma.payment.updateMany({
      where: { id: paymentId, status: PaymentStatus.SUCCEEDED },
      data: { status: PaymentStatus.REFUND_PENDING, failureReason: reason },
    });
    if (claimed.count === 0) return; // already being refunded

    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    await this.invoices.cancelForBooking(payment.bookingId);
    await this.prisma.booking.update({
      where: { id: payment.bookingId },
      data: { paymentStatus: BookingPaymentStatus.REFUND_PENDING },
    });

    try {
      const refund = await this.gateway.refund(
        payment.providerPaymentId,
        Number(payment.amount),
        payment.currency,
      );
      const completed = refund.status === 'COMPLETED';
      await this.prisma.payment.update({
        where: { id: paymentId },
        data: {
          providerRefundId: refund.refundId,
          status: completed ? PaymentStatus.REFUNDED : PaymentStatus.REFUND_PENDING,
          refundedAt: completed ? new Date() : null,
        },
      });
      if (completed) {
        await this.prisma.booking.update({
          where: { id: payment.bookingId },
          data: { paymentStatus: BookingPaymentStatus.REFUNDED },
        });
      }
    } catch (error) {
      this.logger.error(`Refund failed for payment ${paymentId}; left as REFUND_PENDING`, error);
    }
  }

  private assertAwaitingPayment(booking: {
    source: BookingSource;
    status: BookingStatus;
    paymentStatus: BookingPaymentStatus | null;
    paymentDueAt: Date | null;
  }) {
    if (booking.source !== BookingSource.ONLINE) {
      throw new BadRequestException(ERROR_MESSAGES.PAYMENT_ONLINE_ONLY);
    }
    if (booking.paymentStatus !== BookingPaymentStatus.UNPAID) {
      throw new ConflictException(ERROR_MESSAGES.PAYMENT_ALREADY_PAID);
    }
    if (
      booking.status !== BookingStatus.PENDING ||
      (booking.paymentDueAt && booking.paymentDueAt <= new Date())
    ) {
      throw new ConflictException(ERROR_MESSAGES.PAYMENT_BOOKING_CLOSED);
    }
  }

  /**
   * Issue the invoice without failing the payment. issueForBooking is
   * idempotent; a missed invoice is also issued on demand by
   * GET /invoices/bookings/:id and on a verify retry.
   */
  private async issueInvoiceSafely(bookingId: string) {
    try {
      await this.invoices.issueForBooking(bookingId);
    } catch (error) {
      this.logger.error(`Failed to issue invoice for booking ${bookingId}`, error);
    }
  }

  private async notifyMerchantOfPaidBooking(bookingId: string) {
    try {
      const booking = await this.prisma.booking.findUnique({
        where: { id: bookingId },
        include: { merchant: true, vehicle: true },
      });
      await this.messaging.notifyNewBookingMerchant(
        booking.merchant.email,
        booking.merchant.firstName,
        booking.merchant.phone,
        booking,
      );
    } catch (error) {
      this.logger.error(`Failed to notify merchant for booking ${bookingId}`, error);
    }
  }

  private async paymentResult(paymentId: string) {
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      select: {
        ...PAYMENT_PUBLIC_FIELDS,
        booking: {
          select: {
            id: true,
            status: true,
            paymentStatus: true,
            paidAt: true,
            responseDeadline: true,
          },
        },
      },
    });
    return payment;
  }

  private orderResponse(
    payment: {
      id: string;
      amount: unknown;
      currency: string;
      provider: string;
      providerOrderId: string;
    },
    paymentDueAt: Date | null,
    clientParams: Record<string, unknown>,
  ) {
    return {
      paymentId: payment.id,
      provider: payment.provider,
      orderId: payment.providerOrderId,
      amount: Number(payment.amount),
      currency: payment.currency,
      paymentDueAt,
      clientParams,
    };
  }
}
