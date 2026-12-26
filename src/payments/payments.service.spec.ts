import { PricingService } from '../pricing/pricing.service';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { PaymentsService } from './payments.service';
import { MockPaymentGateway } from './gateways/mock.gateway';
import {
  BookingPaymentStatus,
  BookingSource,
  BookingStatus,
  PaymentStatus,
} from '../generated/prisma/client';

const unpaidBooking = (overrides: any = {}) => ({
  id: 'b1',
  renterId: 'r1',
  merchantId: 'm1',
  source: BookingSource.ONLINE,
  status: BookingStatus.PENDING,
  paymentStatus: BookingPaymentStatus.UNPAID,
  paymentDueAt: new Date(Date.now() + 10 * 60 * 1000),
  startDate: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
  totalPrice: 1500,
  ...overrides,
});

const makeService = () => {
  const prisma: any = {
    booking: {
      findUnique: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn(),
    },
    payment: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn((args: any) => Promise.resolve(args.data)),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  prisma.$transaction = jest.fn((fn: any) => fn(prisma));
  const messaging = { notifyNewBookingMerchant: jest.fn() } as any;
  const gateway = new MockPaymentGateway();
  const invoices = { issueForBooking: jest.fn(), cancelForBooking: jest.fn() } as any;
  return {
    service: new PaymentsService(
      prisma,
      messaging,
      gateway,
      invoices,
      new PricingService({ get: jest.fn().mockResolvedValue(null) } as any),
    ),
    prisma,
    messaging,
    gateway,
    invoices,
  };
};

describe('PaymentsService.createOrder', () => {
  it('creates a mock order for an unpaid booking', async () => {
    const { service, prisma } = makeService();
    prisma.booking.findUnique.mockResolvedValue(unpaidBooking());

    const order = await service.createOrder('b1', 'r1');

    expect(order.provider).toBe('MOCK');
    expect(order.amount).toBe(1500);
    expect(order.orderId).toMatch(/^mock_order_/);
    expect(prisma.payment.create).toHaveBeenCalled();
  });

  it('reuses an open order instead of creating another', async () => {
    const { service, prisma } = makeService();
    prisma.booking.findUnique.mockResolvedValue(unpaidBooking());
    prisma.payment.findFirst.mockResolvedValue({
      id: 'p1',
      amount: 1500,
      currency: 'INR',
      provider: 'MOCK',
      providerOrderId: 'mock_order_x',
    });

    const order = await service.createOrder('b1', 'r1');

    expect(order.paymentId).toBe('p1');
    expect(prisma.payment.create).not.toHaveBeenCalled();
  });

  it("refuses someone else's booking", async () => {
    const { service, prisma } = makeService();
    prisma.booking.findUnique.mockResolvedValue(unpaidBooking());
    await expect(service.createOrder('b1', 'other')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses when the payment window has passed', async () => {
    const { service, prisma } = makeService();
    prisma.booking.findUnique.mockResolvedValue(
      unpaidBooking({ paymentDueAt: new Date(Date.now() - 1000) }),
    );
    await expect(service.createOrder('b1', 'r1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses an already paid booking', async () => {
    const { service, prisma } = makeService();
    prisma.booking.findUnique.mockResolvedValue(
      unpaidBooking({ paymentStatus: BookingPaymentStatus.PAID }),
    );
    await expect(service.createOrder('b1', 'r1')).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('PaymentsService.verifyPayment', () => {
  const openPayment = (bookingOverrides: any = {}) => ({
    id: 'p1',
    bookingId: 'b1',
    status: PaymentStatus.CREATED,
    providerOrderId: 'mock_order_abc',
    amount: 1500,
    currency: 'INR',
    booking: unpaidBooking(bookingOverrides),
  });

  it('marks the booking PAID, starts the merchant window and notifies the merchant', async () => {
    const { service, prisma, messaging } = makeService();
    prisma.payment.findUnique.mockResolvedValueOnce(openPayment()).mockResolvedValue({ id: 'p1' });
    prisma.booking.findUnique.mockResolvedValue({ ...unpaidBooking(), merchant: {}, vehicle: {} });

    await service.verifyPayment('p1', 'r1', {
      providerPaymentId: 'mock_pay_1',
      signature: MockPaymentGateway.SUCCESS_SIGNATURE,
    });

    const bookingUpdate = prisma.booking.updateMany.mock.calls[0][0];
    expect(bookingUpdate.where).toMatchObject({
      status: BookingStatus.PENDING,
      paymentStatus: BookingPaymentStatus.UNPAID,
    });
    expect(bookingUpdate.where.OR).toEqual([
      { paymentDueAt: null },
      { paymentDueAt: { gt: expect.any(Date) } },
    ]);
    expect(bookingUpdate.data.paymentStatus).toBe(BookingPaymentStatus.PAID);
    expect(bookingUpdate.data.responseDeadline).toBeInstanceOf(Date);
    expect(messaging.notifyNewBookingMerchant).toHaveBeenCalled();
  });

  it('marks the payment FAILED on a bad signature', async () => {
    const { service, prisma } = makeService();
    prisma.payment.findUnique.mockResolvedValue(openPayment());

    await expect(
      service.verifyPayment('p1', 'r1', { providerPaymentId: 'x', signature: 'mock_failure' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: PaymentStatus.FAILED }) }),
    );
    expect(prisma.booking.updateMany).not.toHaveBeenCalled();
  });

  it('refunds when the booking closed while the renter was paying', async () => {
    const { service, prisma } = makeService();
    prisma.payment.findUnique
      .mockResolvedValueOnce(openPayment())
      .mockResolvedValue({ ...openPayment(), providerPaymentId: 'mock_pay_1' });
    prisma.booking.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.verifyPayment('p1', 'r1', {
        providerPaymentId: 'mock_pay_1',
        signature: MockPaymentGateway.SUCCESS_SIGNATURE,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // SUCCEEDED → REFUND_PENDING claim, then REFUNDED (mock refunds instantly)
    expect(prisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: PaymentStatus.REFUND_PENDING }),
      }),
    );
    expect(prisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: PaymentStatus.REFUNDED }),
      }),
    );
  });

  it('is idempotent for an already successful payment', async () => {
    const { service, prisma } = makeService();
    prisma.payment.findUnique.mockResolvedValue({
      ...openPayment(),
      status: PaymentStatus.SUCCEEDED,
    });

    const { invoices } = service as any;
    await service.verifyPayment('p1', 'r1', { providerPaymentId: 'x', signature: 'y' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    // A retry re-attempts the (idempotent) invoice in case it failed before.
    expect(invoices.issueForBooking).toHaveBeenCalledWith('b1');
  });
});

describe('PaymentsService.refundBooking', () => {
  it('does nothing when nothing was paid', async () => {
    const { service, prisma } = makeService();
    prisma.payment.findFirst.mockResolvedValue(null);
    await service.refundBooking('b1', 'x');
    expect(prisma.payment.updateMany).not.toHaveBeenCalled();
  });
});
