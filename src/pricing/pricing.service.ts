import { Injectable } from '@nestjs/common';
import { SystemConfigService } from '../system-config/system-config.service';
import {
  computeMerchantSettlement,
  computePriceBreakup,
  round2,
  PriceBreakup,
  PricingRates,
  TaxSplitMode,
} from './pricing';

/**
 * Rates come from SystemConfig (editable by admins via PATCH /system-config/:key)
 * and fall back to env vars, then to the defaults below.
 *
 * Defaults: 18% GST (confirmed by the business, Dec 2026), shown as
 * CGST 9% + SGST 9%; 15% platform fee on the full tax-inclusive booking amount.
 * The CGST/SGST split assumes intra-state supply — set BOOKING_TAX_SPLIT=IGST
 * where that doesn't hold. Have an accountant confirm before relying on it.
 */
export const PRICING_CONFIG_KEYS = {
  TAX_RATE_PERCENT: 'BOOKING_TAX_RATE_PERCENT',
  TAX_SPLIT: 'BOOKING_TAX_SPLIT',
  COMMISSION_RATE_PERCENT: 'PLATFORM_COMMISSION_PERCENT',
} as const;

export const PRICING_DEFAULTS: PricingRates = {
  taxRatePercent: 18,
  taxSplit: 'CGST_SGST',
  commissionRatePercent: 15,
};

const TAX_SPLITS: TaxSplitMode[] = ['CGST_SGST', 'IGST', 'SINGLE'];

@Injectable()
export class PricingService {
  constructor(private readonly systemConfig: SystemConfigService) {}

  async getRates(): Promise<PricingRates> {
    const [tax, split, commission] = await Promise.all([
      this.read(PRICING_CONFIG_KEYS.TAX_RATE_PERCENT),
      this.read(PRICING_CONFIG_KEYS.TAX_SPLIT),
      this.read(PRICING_CONFIG_KEYS.COMMISSION_RATE_PERCENT),
    ]);

    return {
      taxRatePercent: this.percent(tax, PRICING_DEFAULTS.taxRatePercent),
      taxSplit: TAX_SPLITS.includes(split as TaxSplitMode)
        ? (split as TaxSplitMode)
        : PRICING_DEFAULTS.taxSplit,
      commissionRatePercent: this.percent(commission, PRICING_DEFAULTS.commissionRatePercent),
    };
  }

  /**
   * Snapshot stored on a booking so later rate changes never alter what a
   * renter was shown or invoiced.
   */
  async snapshot(total: number, options: { chargeCommission: boolean }) {
    const rates = await this.getRates();
    const breakup = computePriceBreakup(total, rates);
    const settlement = computeMerchantSettlement(
      breakup,
      options.chargeCommission ? rates.commissionRatePercent : 0,
    );
    return {
      breakup,
      columns: {
        baseAmount: breakup.baseAmount,
        taxAmount: breakup.taxAmount,
        taxRatePercent: breakup.taxRatePercent,
        taxSplit: rates.taxSplit,
        commissionRatePercent: settlement.commissionRatePercent,
        commissionAmount: settlement.commissionAmount,
        merchantPayout: settlement.merchantPayout,
      },
    };
  }

  /**
   * Breakup for a stored booking: uses its snapshot when present, otherwise
   * (bookings made before this feature) the current rates.
   */
  async breakupForBooking(booking: {
    totalPrice: unknown;
    taxRatePercent?: unknown;
    taxSplit?: string | null;
  }): Promise<PriceBreakup> {
    if (booking.taxRatePercent !== null && booking.taxRatePercent !== undefined) {
      return computePriceBreakup(Number(booking.totalPrice), {
        taxRatePercent: Number(booking.taxRatePercent),
        taxSplit: (booking.taxSplit as TaxSplitMode) ?? PRICING_DEFAULTS.taxSplit,
      });
    }
    return computePriceBreakup(Number(booking.totalPrice), await this.getRates());
  }

  /**
   * New money columns for a booking whose total changed (paid extension or
   * late return), keeping its own tax and fee rates. The platform fee applies
   * to `feeBase` only: what was paid online.
   */
  async repriceColumns(
    booking: {
      totalPrice: unknown;
      taxRatePercent?: unknown;
      taxSplit?: string | null;
      commissionRatePercent?: unknown;
    },
    total: number,
    feeBase: number,
  ) {
    const breakup = await this.breakupForBooking({ ...booking, totalPrice: total });
    const rate = Number(booking.commissionRatePercent ?? 0);
    const commissionAmount = rate > 0 ? round2((feeBase * rate) / 100) : 0;
    return {
      totalPrice: breakup.total,
      baseAmount: breakup.baseAmount,
      taxAmount: breakup.taxAmount,
      commissionAmount,
      merchantPayout: round2(breakup.total - commissionAmount),
    };
  }

  private async read(key: string): Promise<string | undefined> {
    return (await this.systemConfig.get(key)) ?? process.env[key] ?? undefined;
  }

  private percent(raw: string | undefined, fallback: number): number {
    const value = raw === undefined ? NaN : Number(raw);
    return Number.isFinite(value) && value >= 0 && value <= 100 ? value : fallback;
  }
}
