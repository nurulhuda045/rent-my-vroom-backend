import { InvoicesService } from './invoices.service';
import { BookingPaymentStatus } from '../generated/prisma/client';

describe('InvoicesService', () => {
  it('issues a missing invoice on demand for a paid booking', async () => {
    const prisma: any = {
      booking: {
        findUnique: jest.fn().mockResolvedValue({
          renterId: 'r',
          merchantId: 'm',
          paymentStatus: BookingPaymentStatus.PAID,
          invoices: [],
        }),
      },
    };
    const service = new InvoicesService(prisma, {} as any);
    const issued = {
      id: 'i1',
      number: 'RTP/2026-27/000001',
      baseAmount: 423.73,
      taxAmount: 76.27,
      totalAmount: 500,
      taxRatePercent: 18,
      taxLines: [],
    };
    jest.spyOn(service, 'issueForBooking').mockResolvedValue(issued as any);

    const result = await service.getForBooking('b1', 'r');

    expect(service.issueForBooking).toHaveBeenCalledWith('b1');
    expect(result.number).toBe('RTP/2026-27/000001');
  });

  it('treats a date-only "to" as the whole day', async () => {
    const prisma: any = { booking: { findMany: jest.fn().mockResolvedValue([]) } };
    const service = new InvoicesService(prisma, {} as any);

    await service.merchantStatement('m', '2027-01-01', '2027-01-31');

    const range = prisma.booking.findMany.mock.calls[0][0].where.startDate;
    expect(range.lte.toISOString()).toBe('2027-01-31T23:59:59.999Z');
  });
});
