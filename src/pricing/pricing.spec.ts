import { computeMerchantSettlement, computePriceBreakup, round2 } from './pricing';
import { PricingService, PRICING_DEFAULTS } from './pricing.service';
import { financialYear } from '../invoices/invoices.service';

describe('pricing maths', () => {
  it('splits a tax-inclusive ₹500 at 18% into ₹423.73 + ₹76.27 (CGST/SGST halves)', () => {
    const b = computePriceBreakup(500, { taxRatePercent: 18, taxSplit: 'CGST_SGST' });
    expect(b.total).toBe(500);
    expect(b.baseAmount).toBe(423.73);
    expect(b.taxAmount).toBe(76.27);
    expect(b.taxes).toEqual([
      { name: 'CGST', ratePercent: 9, amount: 38.14 },
      { name: 'SGST', ratePercent: 9, amount: 38.13 },
    ]);
    expect(round2(b.baseAmount + b.taxAmount)).toBe(500);
  });

  it('always adds back up to the total for many prices', () => {
    for (let total = 1; total < 5000; total += 37.37) {
      const b = computePriceBreakup(total, { taxRatePercent: 18, taxSplit: 'CGST_SGST' });
      expect(round2(b.baseAmount + b.taxAmount)).toBe(round2(total));
      expect(round2(b.taxes[0].amount + b.taxes[1].amount)).toBe(b.taxAmount);
    }
  });

  it('supports IGST and zero tax', () => {
    expect(computePriceBreakup(118, { taxRatePercent: 18, taxSplit: 'IGST' }).taxes).toEqual([
      { name: 'IGST', ratePercent: 18, amount: 18 },
    ]);
    const none = computePriceBreakup(100, { taxRatePercent: 0, taxSplit: 'CGST_SGST' });
    expect(none).toMatchObject({ baseAmount: 100, taxAmount: 0, taxes: [] });
  });

  it('takes 15% of the full tax-inclusive amount from the merchant, not from the renter', () => {
    const b = computePriceBreakup(500, { taxRatePercent: 18, taxSplit: 'CGST_SGST' });
    expect(computeMerchantSettlement(b, 15)).toEqual({
      commissionRatePercent: 15,
      commissionAmount: 75,
      merchantPayout: 425,
    });
    expect(b.total).toBe(500); // renter still pays the listed price
  });
});

describe('PricingService', () => {
  it('uses defaults (18% CGST/SGST, 15% fee) when nothing is configured', async () => {
    const service = new PricingService({ get: jest.fn().mockResolvedValue(null) } as any);
    await expect(service.getRates()).resolves.toEqual(PRICING_DEFAULTS);
  });

  it('reads admin overrides from system config and ignores invalid values', async () => {
    const values: Record<string, string> = {
      BOOKING_TAX_RATE_PERCENT: '12',
      BOOKING_TAX_SPLIT: 'IGST',
      PLATFORM_COMMISSION_PERCENT: 'abc',
    };
    const service = new PricingService({ get: jest.fn((k: string) => values[k] ?? null) } as any);
    await expect(service.getRates()).resolves.toEqual({
      taxRatePercent: 12,
      taxSplit: 'IGST',
      commissionRatePercent: 15,
    });
  });

  it('uses the booking snapshot, not current rates, for an existing booking', async () => {
    const service = new PricingService({ get: jest.fn().mockResolvedValue('5') } as any);
    const b = await service.breakupForBooking({
      totalPrice: 118,
      taxRatePercent: 18,
      taxSplit: 'IGST',
    });
    expect(b.taxAmount).toBe(18);
  });
});

describe('financialYear', () => {
  it('labels April–March years', () => {
    expect(financialYear(new Date('2027-03-31T12:00:00'))).toBe('2026-27');
    expect(financialYear(new Date('2027-04-01T12:00:00'))).toBe('2027-28');
  });
});
