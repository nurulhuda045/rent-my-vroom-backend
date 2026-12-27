import { rentalDurationLabel } from '../pricing/rental-charge';
import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PricingService } from '../pricing/pricing.service';
import {
  BookingPaymentStatus,
  BookingSource,
  BookingStatus,
  InvoiceStatus,
  PaymentStatus,
  Prisma,
} from '../generated/prisma/client';
import { ERROR_MESSAGES } from '../common';
import { round2 } from '../pricing/pricing';
import { renderInvoiceHtml } from './invoice-html';

/** Indian financial year label, e.g. "2026-27" for dates Apr 2026 – Mar 2027. */
export function financialYear(date: Date): string {
  const year = date.getMonth() >= 3 ? date.getFullYear() : date.getFullYear() - 1;
  return `${year}-${String((year + 1) % 100).padStart(2, '0')}`;
}

/** "Make Model (PLATE)", or just "Make Model" for a low-speed EV with no plate. */
/** "14 Jan 2027, 11:59 pm" in India time. */
function istDateTime(date: Date): string {
  return date.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function vehicleLabel(v: { make: string; model: string; licensePlate: string | null }): string {
  const name = `${v.make} ${v.model}`;
  return v.licensePlate ? `${name} (${v.licensePlate})` : name;
}

@Injectable()
export class InvoicesService {
  private readonly logger = new Logger(InvoicesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingService,
  ) {}

  /**
   * Issue the renter's tax invoice for a paid ONLINE booking. Idempotent:
   * returns the existing invoice if one was already issued.
   */
  async issueForBooking(bookingId: string) {
    const existing = await this.prisma.invoice.findUnique({ where: { bookingId } });
    if (existing) return existing;

    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: {
        merchant: true,
        renter: true,
        vehicle: true,
        payments: { where: { status: PaymentStatus.SUCCEEDED }, take: 1 },
      },
    });
    if (!booking) throw new NotFoundException(ERROR_MESSAGES.BOOKING_NOT_FOUND);

    const breakup = await this.pricing.breakupForBooking(booking);
    const m = booking.merchant;
    const address = [m.addressLine1, m.addressLine2, m.city, m.state, m.postalCode, m.country]
      .filter(Boolean)
      .join(', ');
    // Bookings made before hourly pricing were charged per started day.
    const charged =
      booking.chargedDays !== null && booking.chargedDays !== undefined
        ? { days: booking.chargedDays, hours: booking.chargedHours ?? 0 }
        : {
            days: Math.max(
              1,
              Math.ceil(
                (booking.endDate.getTime() - booking.startDate.getTime()) / (24 * 60 * 60 * 1000),
              ),
            ),
            hours: 0,
          };

    const issuedAt = new Date();
    const prefix = (process.env.INVOICE_PREFIX || 'RTP').trim();

    try {
      // One issuer per booking at a time: without the lock, two requests that
      // race (a verify retry while the first is still running) each take a
      // number and the loser's is lost, leaving gaps in the invoice series.
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'invoice:' + bookingId}))`;
        const already = await tx.invoice.findUnique({ where: { bookingId } });
        if (already) return already;
        const [{ nextval }] = await tx.$queryRaw<{ nextval: bigint }[]>`
          SELECT nextval('invoice_number_seq') AS nextval
        `;
        const number = `${prefix}/${financialYear(issuedAt)}/${String(nextval).padStart(6, '0')}`;
        return tx.invoice.create({
          data: {
            number,
            bookingId,
            issuedAt,
            currency: breakup.currency,
            baseAmount: breakup.baseAmount,
            taxAmount: breakup.taxAmount,
            totalAmount: breakup.total,
            taxRatePercent: breakup.taxRatePercent,
            taxLines: breakup.taxes as unknown as Prisma.InputJsonValue,
            seller: {
              name: [m.firstName, m.lastName].filter(Boolean).join(' ') || null,
              businessName: m.businessName ?? null,
              gstNumber: m.gstNumber ?? null,
              address: address || null,
              phone: m.phone,
              email: m.email ?? null,
            },
            buyer: {
              name:
                [booking.renter?.firstName, booking.renter?.lastName].filter(Boolean).join(' ') ||
                null,
              phone: booking.renter?.phone ?? null,
              email: booking.renter?.email ?? null,
            },
            details: {
              description: 'Vehicle rental',
              vehicle: vehicleLabel(booking.vehicle),
              startDate: booking.startDate.toISOString(),
              endDate: booking.endDate.toISOString(),
              days: charged.days,
              hours: charged.hours,
              bookingMode: booking.bookingMode ?? null,
              duration: rentalDurationLabel(charged),
              paymentRef: booking.payments[0]?.providerPaymentId ?? null,
              paymentProvider: booking.payments[0]?.provider ?? null,
            },
          },
        });
      });
    } catch (error: any) {
      // Two requests raced to issue: the other one won.
      if (error?.code === 'P2002') {
        return this.prisma.invoice.findUnique({ where: { bookingId } });
      }
      throw error;
    }
  }

  /**
   * Bring an issued invoice up to date after a paid extension or a late
   * return: new totals and tax split, the new return time and duration, and
   * a line for each extra. Does nothing when no invoice was issued.
   */
  async refreshForBooking(bookingId: string): Promise<void> {
    const invoice = await this.prisma.invoice.findUnique({ where: { bookingId } });
    if (!invoice || invoice.status !== InvoiceStatus.ISSUED) return;
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { extensions: { where: { status: 'PAID' }, orderBy: { paidAt: 'asc' } } },
    });
    if (!booking) return;

    const breakup = await this.pricing.breakupForBooking(booking);
    const details = (invoice.details ?? {}) as Record<string, unknown>;
    const days = booking.chargedDays ?? Number(details.days ?? 1);
    const hours = booking.chargedHours ?? Number(details.hours ?? 0);
    const extensions = booking.extensions.map((ext) => ({
      label: `Extension to ${istDateTime(ext.newEndDate)}`,
      amount: Number(ext.extraAmount),
    }));
    const lateCharge = Number(booking.lateCharge ?? 0);
    const lateReturn =
      lateCharge > 0
        ? {
            label: 'Late return (paid at the counter)',
            amount: lateCharge,
            minutes: booking.lateMinutes ?? null,
          }
        : null;

    await this.prisma.invoice.update({
      where: { id: invoice.id },
      data: {
        baseAmount: breakup.baseAmount,
        taxAmount: breakup.taxAmount,
        totalAmount: breakup.total,
        taxRatePercent: breakup.taxRatePercent,
        taxLines: breakup.taxes as unknown as Prisma.InputJsonValue,
        details: {
          ...details,
          endDate: booking.endDate.toISOString(),
          days,
          hours,
          duration: rentalDurationLabel({ days, hours }),
          bookingMode: booking.bookingMode ?? null,
          returnedAt: booking.returnedAt?.toISOString() ?? null,
          extensions,
          lateReturn,
        } as Prisma.InputJsonValue,
      },
    });
  }

  /** Mark the invoice cancelled when the booking's payment is refunded. */
  async cancelForBooking(bookingId: string): Promise<void> {
    await this.prisma.invoice.updateMany({
      where: { bookingId, status: InvoiceStatus.ISSUED },
      data: { status: InvoiceStatus.CANCELLED, cancelledAt: new Date() },
    });
  }

  async getForBooking(bookingId: string, userId: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: { renterId: true, merchantId: true, paymentStatus: true, invoices: true },
    });
    if (!booking) throw new NotFoundException(ERROR_MESSAGES.BOOKING_NOT_FOUND);
    if (booking.renterId !== userId && booking.merchantId !== userId) {
      throw new ForbiddenException(ERROR_MESSAGES.BOOKING_VIEW_UNAUTHORIZED);
    }
    let invoice = booking.invoices[0];
    if (!invoice && booking.paymentStatus === BookingPaymentStatus.PAID) {
      // Recovery: the booking is paid but issuing failed at payment time.
      invoice = await this.issueForBooking(bookingId);
    }
    if (!invoice) throw new NotFoundException(ERROR_MESSAGES.INVOICE_NOT_FOUND);
    return this.toResponse(invoice);
  }

  async getHtmlForBooking(bookingId: string, userId: string): Promise<string> {
    return renderInvoiceHtml(await this.getForBooking(bookingId, userId));
  }

  /**
   * Merchant earnings statement: one row per ONLINE booking in the period
   * (by trip start) that is ACCEPTED or COMPLETED, with the platform fee and
   * payout, plus totals.
   */
  async merchantStatement(merchantId: string, from?: string, to?: string) {
    const now = new Date();
    const fromDate = from ? new Date(from) : new Date(now.getFullYear(), now.getMonth(), 1);
    // A date-only `to` (YYYY-MM-DD) includes that whole day.
    const toDate = to
      ? /^\d{4}-\d{2}-\d{2}$/.test(to)
        ? new Date(new Date(to).getTime() + 24 * 60 * 60 * 1000 - 1)
        : new Date(to)
      : now;

    const bookings = await this.prisma.booking.findMany({
      where: {
        merchantId,
        source: BookingSource.ONLINE,
        status: { in: [BookingStatus.ACCEPTED, BookingStatus.COMPLETED] },
        paymentStatus: { in: [BookingPaymentStatus.PAID] },
        startDate: { gte: fromDate, lte: toDate },
      },
      include: {
        vehicle: { select: { make: true, model: true, licensePlate: true } },
        invoices: { select: { number: true } },
      },
      orderBy: { startDate: 'asc' },
    });

    const rows = bookings.map((b) => ({
      bookingId: b.id,
      invoiceNumber: b.invoices[0]?.number ?? null,
      status: b.status,
      startDate: b.startDate,
      endDate: b.endDate,
      vehicle: vehicleLabel(b.vehicle),
      total: Number(b.totalPrice),
      baseAmount: Number(b.baseAmount ?? b.totalPrice),
      taxAmount: Number(b.taxAmount ?? 0),
      commissionRatePercent: Number(b.commissionRatePercent ?? 0),
      commissionAmount: Number(b.commissionAmount ?? 0),
      merchantPayout: Number(b.merchantPayout ?? b.totalPrice),
    }));

    const sum = (key: keyof (typeof rows)[number]) =>
      round2(rows.reduce((acc, row) => acc + (row[key] as number), 0));

    return {
      merchantId,
      from: fromDate,
      to: toDate,
      currency: 'INR',
      bookings: rows,
      totals: {
        bookings: rows.length,
        total: sum('total'),
        baseAmount: sum('baseAmount'),
        taxAmount: sum('taxAmount'),
        commissionAmount: sum('commissionAmount'),
        merchantPayout: sum('merchantPayout'),
      },
    };
  }

  private toResponse(invoice: any) {
    return {
      id: invoice.id,
      number: invoice.number,
      status: invoice.status,
      bookingId: invoice.bookingId,
      issuedAt: invoice.issuedAt,
      cancelledAt: invoice.cancelledAt,
      currency: invoice.currency,
      seller: invoice.seller,
      buyer: invoice.buyer,
      details: invoice.details,
      // Extra tax-inclusive lines after the rental itself.
      extensions: (invoice.details as any)?.extensions ?? [],
      lateReturn: (invoice.details as any)?.lateReturn ?? null,
      baseAmount: Number(invoice.baseAmount),
      taxRatePercent: Number(invoice.taxRatePercent),
      taxes: invoice.taxLines,
      taxAmount: Number(invoice.taxAmount),
      totalAmount: Number(invoice.totalAmount),
    };
  }
}
