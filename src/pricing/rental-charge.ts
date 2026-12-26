import { round2 } from './pricing';

const HOUR_MS = 60 * 60 * 1000;

export interface RentalRates {
  pricePerDay: number;
  /** 0 (or missing) means the merchant only rents by the day. */
  pricePerHour?: number | null;
}

export interface RentalCharge {
  /** What the renter pays, tax-inclusive. */
  total: number;
  /** Whole days charged at the day price (a part day capped at the day price counts here). */
  days: number;
  /** Extra hours charged at the hourly price. */
  hours: number;
  /** Rental length in started hours (a part hour counts as a full hour, minimum 1). */
  totalHours: number;
  pricePerDay: number;
  pricePerHour: number;
}

/**
 * The price of a rental from start to end.
 *
 * Every started 24 hours costs the day price. The hours left over cost the
 * hourly price each, but never more than one day price. With no hourly price
 * the leftover hours cost a full day, as before hourly pricing existed.
 *
 * Example at ₹500/day and ₹80/hour: 3 hours = ₹240, 8 hours = ₹500 (capped),
 * 26 hours = ₹500 + 2 × ₹80 = ₹660.
 */
export function rentalCharge(rates: RentalRates, startDate: Date, endDate: Date): RentalCharge {
  const pricePerDay = Number(rates.pricePerDay) || 0;
  const pricePerHour = Number(rates.pricePerHour) || 0;
  const totalHours = Math.max(1, Math.ceil((endDate.getTime() - startDate.getTime()) / HOUR_MS));
  let days = Math.floor(totalHours / 24);
  let hours = totalHours % 24;

  if (hours > 0 && (pricePerHour <= 0 || hours * pricePerHour >= pricePerDay)) {
    days += 1;
    hours = 0;
  }

  return {
    total: round2(days * pricePerDay + hours * pricePerHour),
    days,
    hours,
    totalHours,
    pricePerDay,
    pricePerHour,
  };
}

/** "2 days 3 hours", "5 hours", "1 day". */
export function rentalDurationLabel(charge: Pick<RentalCharge, 'days' | 'hours'>): string {
  const parts: string[] = [];
  if (charge.days > 0) parts.push(`${charge.days} ${charge.days === 1 ? 'day' : 'days'}`);
  if (charge.hours > 0) parts.push(`${charge.hours} ${charge.hours === 1 ? 'hour' : 'hours'}`);
  return parts.join(' ') || '1 hour';
}
