import { round2 } from './pricing';

/**
 * Booking prices (agreed Dec 26, 2026): a booking is either by the day or by
 * the hour, never mixed. Calendar days are counted in India time.
 */

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** India Standard Time is UTC+05:30 all year (no daylight saving). */
const IST_OFFSET_MS = (5 * 60 + 30) * MINUTE_MS;

export const MIN_BOOKING_HOURS = 1;
export const MAX_BOOKING_HOURS = 23;
/** Longest day booking, extensions included. Longer rentals overflow the money columns. */
export const MAX_BOOKING_DAYS = 90;
/** How far ahead a pick-up can be booked. */
export const MAX_ADVANCE_DAYS = 365;
/** No late charge for this long after the return due time. */
export const LATE_GRACE_MINUTES = 30;

export type BookingModeValue = 'DAILY' | 'HOURLY';

export interface RentalRates {
  pricePerDay: number;
  /** 0 (or missing) means the vehicle can't be booked by the hour. */
  pricePerHour?: number | null;
}

export interface RentalCharge {
  mode: BookingModeValue;
  /** What the renter pays, tax-inclusive. */
  total: number;
  /** DAILY: calendar days charged. 0 for HOURLY. */
  days: number;
  /** HOURLY: hours charged. 0 for DAILY. */
  hours: number;
  /** When the vehicle is due back. */
  endDate: Date;
  /** The day or hour price used. */
  unitPrice: number;
  pricePerDay: number;
  pricePerHour: number;
}

export class RentalChargeError extends Error {}

/** The India calendar day of an instant, as a UTC midnight timestamp. */
function istDay(date: Date): number {
  const shifted = date.getTime() + IST_OFFSET_MS;
  return shifted - (((shifted % DAY_MS) + DAY_MS) % DAY_MS);
}

/** Midnight India time at the start of the calendar day (India time) of `date`. */
export function startOfIstDay(date: Date): Date {
  return new Date(istDay(date) - IST_OFFSET_MS);
}

/** 11:59 PM India time on the calendar day (India time) of `date`. */
export function endOfIstDay(date: Date): Date {
  return new Date(istDay(date) + DAY_MS - MINUTE_MS - IST_OFFSET_MS);
}

/** Calendar days from pick-up to return, both counted, in India time (Sat to Mon = 3). */
export function istCalendarDays(start: Date, returnDay: Date): number {
  return Math.round((istDay(returnDay) - istDay(start)) / DAY_MS) + 1;
}

/** By the day: days × day price, due back by 11:59 PM India time on the return date. */
export function dailyCharge(rates: RentalRates, start: Date, returnDay: Date): RentalCharge {
  const pricePerDay = Number(rates.pricePerDay) || 0;
  const days = istCalendarDays(start, returnDay);
  if (days < 1) {
    throw new RentalChargeError('The return date must be on or after the pick-up date.');
  }
  if (days > MAX_BOOKING_DAYS) {
    throw new RentalChargeError(`A booking can be at most ${MAX_BOOKING_DAYS} days.`);
  }
  return {
    mode: 'DAILY',
    total: round2(days * pricePerDay),
    days,
    hours: 0,
    endDate: endOfIstDay(returnDay),
    unitPrice: pricePerDay,
    pricePerDay,
    pricePerHour: Number(rates.pricePerHour) || 0,
  };
}

/** By the hour: hours × hourly price, due back at pick-up + hours (1 to 23). */
export function hourlyCharge(rates: RentalRates, start: Date, hours: number): RentalCharge {
  const pricePerHour = Number(rates.pricePerHour) || 0;
  if (pricePerHour <= 0) {
    throw new RentalChargeError('This vehicle can only be booked by the day.');
  }
  if (!Number.isInteger(hours) || hours < MIN_BOOKING_HOURS || hours > MAX_BOOKING_HOURS) {
    throw new RentalChargeError(
      `Book ${MIN_BOOKING_HOURS} to ${MAX_BOOKING_HOURS} hours, or book by the day.`,
    );
  }
  return {
    mode: 'HOURLY',
    total: round2(hours * pricePerHour),
    days: 0,
    hours,
    endDate: new Date(start.getTime() + hours * HOUR_MS),
    unitPrice: pricePerHour,
    pricePerDay: Number(rates.pricePerDay) || 0,
    pricePerHour,
  };
}

/**
 * The price of a booking request. No mode = DAILY (older clients). For DAILY
 * the end date only picks the return day; for HOURLY `hours` decides the end.
 */
export function bookingCharge(
  rates: RentalRates,
  input: { mode?: BookingModeValue | null; start: Date; end?: Date | null; hours?: number | null },
): RentalCharge {
  if (input.mode === 'HOURLY') {
    const hours =
      input.hours ??
      (input.end ? Math.round((input.end.getTime() - input.start.getTime()) / HOUR_MS) : NaN);
    return hourlyCharge(rates, input.start, hours);
  }
  if (!input.end) throw new RentalChargeError('Choose a return date.');
  return dailyCharge(rates, input.start, input.end);
}

export interface LateReturn {
  /** Whole minutes after the return due time (0 when on time). */
  lateMinutes: number;
  /** Tax-inclusive, paid at the counter. 0 inside the grace period. */
  lateCharge: number;
}

/**
 * Late return: no charge for 30 minutes. After that each started hour costs
 * the hourly price, each full 24 hours costs the day price, and the hours
 * past whole days never cost more than a day. With no hourly price, each
 * started day costs the day price.
 */
export function lateReturnCharge(
  rates: RentalRates,
  returnDue: Date,
  returnedAt: Date,
): LateReturn {
  const lateMinutes = Math.max(
    0,
    Math.floor((returnedAt.getTime() - returnDue.getTime()) / MINUTE_MS),
  );
  if (lateMinutes <= LATE_GRACE_MINUTES) return { lateMinutes, lateCharge: 0 };

  const pricePerDay = Number(rates.pricePerDay) || 0;
  const pricePerHour = Number(rates.pricePerHour) || 0;
  const lateHours = Math.ceil(lateMinutes / 60);
  let charge: number;
  if (pricePerHour > 0) {
    const fullDays = Math.floor(lateHours / 24);
    const rest = lateHours % 24;
    charge = fullDays * pricePerDay + Math.min(rest * pricePerHour, pricePerDay);
  } else {
    charge = Math.ceil(lateHours / 24) * pricePerDay;
  }
  return { lateMinutes, lateCharge: round2(charge) };
}

/** "3 days", "2 hours", "1 day". */
export function rentalDurationLabel(charge: { days: number; hours: number }): string {
  const parts: string[] = [];
  if (charge.days > 0) parts.push(`${charge.days} ${charge.days === 1 ? 'day' : 'days'}`);
  if (charge.hours > 0) parts.push(`${charge.hours} ${charge.hours === 1 ? 'hour' : 'hours'}`);
  return parts.join(' ') || '1 day';
}
