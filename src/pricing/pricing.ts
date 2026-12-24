/**
 * Pure money maths for bookings. All amounts are in rupees with 2 decimals.
 *
 * The renter pays exactly the merchant's price, which is TAX-INCLUSIVE. We
 * split it into a taxable base + tax for display and invoices, and take the
 * platform's service fee out of the merchant's side.
 */

/** How the tax is shown: split into CGST+SGST (intra-state), one IGST line, or a single "Tax" line. */
export type TaxSplitMode = 'CGST_SGST' | 'IGST' | 'SINGLE';

export interface PricingRates {
  /** e.g. 18 for 18%. 0 means no tax line. */
  taxRatePercent: number;
  taxSplit: TaxSplitMode;
  /** Platform service fee charged to the merchant, e.g. 15 for 15%. */
  commissionRatePercent: number;
}

export interface TaxLine {
  name: string;
  ratePercent: number;
  amount: number;
}

export interface PriceBreakup {
  currency: 'INR';
  /** What the renter pays (tax-inclusive). */
  total: number;
  /** Taxable value: total minus taxes. */
  baseAmount: number;
  taxRatePercent: number;
  taxAmount: number;
  taxes: TaxLine[];
}

export interface MerchantSettlement {
  /** Fee base: the full tax-inclusive amount the renter pays (business decision, Dec 2026). */
  commissionRatePercent: number;
  commissionAmount: number;
  /** total − commission: what the merchant keeps (they remit their own tax). */
  merchantPayout: number;
}

/** Round half away from zero to 2 decimals, avoiding float drift. */
export function round2(value: number): number {
  return (Math.sign(value) * Math.round(Math.abs(value) * 100 + Number.EPSILON)) / 100;
}

export function computePriceBreakup(
  total: number,
  rates: Pick<PricingRates, 'taxRatePercent' | 'taxSplit'>,
): PriceBreakup {
  const gross = round2(total);
  const rate = rates.taxRatePercent > 0 ? rates.taxRatePercent : 0;
  const baseAmount = rate > 0 ? round2(gross / (1 + rate / 100)) : gross;
  const taxAmount = round2(gross - baseAmount);

  let taxes: TaxLine[] = [];
  if (rate > 0) {
    if (rates.taxSplit === 'CGST_SGST') {
      const cgst = round2(taxAmount / 2);
      taxes = [
        { name: 'CGST', ratePercent: rate / 2, amount: cgst },
        { name: 'SGST', ratePercent: rate / 2, amount: round2(taxAmount - cgst) },
      ];
    } else {
      taxes = [
        { name: rates.taxSplit === 'IGST' ? 'IGST' : 'Tax', ratePercent: rate, amount: taxAmount },
      ];
    }
  }

  return { currency: 'INR', total: gross, baseAmount, taxRatePercent: rate, taxAmount, taxes };
}

export function computeMerchantSettlement(
  breakup: PriceBreakup,
  commissionRatePercent: number,
): MerchantSettlement {
  const rate = commissionRatePercent > 0 ? commissionRatePercent : 0;
  const commissionAmount = round2((breakup.total * rate) / 100);
  return {
    commissionRatePercent: rate,
    commissionAmount,
    merchantPayout: round2(breakup.total - commissionAmount),
  };
}
