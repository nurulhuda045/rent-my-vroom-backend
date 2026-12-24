/**
 * Time windows that drive the online booking lifecycle.
 */
export const DEFAULT_PAYMENT_WINDOW_MINUTES = 15;

/** How long a renter has to pay after creating an ONLINE booking. */
export function paymentWindowMinutes(): number {
  const configured = Number(process.env.PAYMENT_WINDOW_MINUTES);
  return Number.isFinite(configured) && configured > 0
    ? configured
    : DEFAULT_PAYMENT_WINDOW_MINUTES;
}

/**
 * Deadline for the merchant to accept/reject, counted from when the booking
 * became actionable (paid): same-day trips → 1 hour, later trips → 24 hours.
 */
export function merchantResponseDeadline(startDate: Date, from: Date = new Date()): Date {
  const isSameDay = startDate.toDateString() === from.toDateString();
  const hours = isSameDay ? 1 : 24;
  const deadline = new Date(from.getTime() + hours * 60 * 60 * 1000);
  // Never later than the trip start itself.
  return deadline > startDate && startDate > from ? startDate : deadline;
}
