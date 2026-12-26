import {
  bookingCharge,
  dailyCharge,
  endOfIstDay,
  hourlyCharge,
  istCalendarDays,
  lateReturnCharge,
  rentalDurationLabel,
} from './rental-charge';

// 2027-01-02 is a Saturday. 04:30 UTC = 10:00 AM India time.
const satTenAm = new Date('2027-01-02T04:30:00.000Z');
const rates = { pricePerDay: 500, pricePerHour: 80 };
const hoursAfter = (date: Date, hours: number) => new Date(date.getTime() + hours * 3600000);

describe('day bookings', () => {
  it('counts calendar days in India time, both ends included', () => {
    const mon = new Date('2027-01-04T06:00:00.000Z');
    expect(istCalendarDays(satTenAm, mon)).toBe(3);
    expect(istCalendarDays(satTenAm, satTenAm)).toBe(1);
    // 11:00 PM India time Saturday is still Saturday; 12:30 AM is Sunday.
    expect(istCalendarDays(satTenAm, new Date('2027-01-02T17:30:00.000Z'))).toBe(1);
    expect(istCalendarDays(satTenAm, new Date('2027-01-02T19:00:00.000Z'))).toBe(2);
  });

  it('is due back at 11:59 PM India time on the last day', () => {
    const charge = dailyCharge(rates, satTenAm, new Date('2027-01-04T06:00:00.000Z'));
    expect(charge).toMatchObject({ mode: 'DAILY', days: 3, hours: 0, total: 1500, unitPrice: 500 });
    expect(charge.endDate.toISOString()).toBe('2027-01-04T18:29:00.000Z');
    expect(endOfIstDay(satTenAm).toISOString()).toBe('2027-01-02T18:29:00.000Z');
  });

  it('refuses a return date before the pick-up date', () => {
    expect(() => dailyCharge(rates, satTenAm, hoursAfter(satTenAm, -24))).toThrow('on or after');
  });
});

describe('hour bookings', () => {
  it('charges whole hours at the hourly price, due back at pick-up plus hours', () => {
    const charge = hourlyCharge(rates, satTenAm, 3);
    expect(charge).toMatchObject({ mode: 'HOURLY', days: 0, hours: 3, total: 240, unitPrice: 80 });
    expect(charge.endDate.toISOString()).toBe('2027-01-02T07:30:00.000Z');
  });

  it('takes 1 to 23 hours, and only vehicles with an hourly price', () => {
    expect(() => hourlyCharge(rates, satTenAm, 0)).toThrow('1 to 23');
    expect(() => hourlyCharge(rates, satTenAm, 24)).toThrow('1 to 23');
    expect(() => hourlyCharge(rates, satTenAm, 2.5)).toThrow('1 to 23');
    expect(() => hourlyCharge({ pricePerDay: 500, pricePerHour: 0 }, satTenAm, 3)).toThrow('by the day');
  });

  it('works out hours from the end date when hours are not sent', () => {
    expect(bookingCharge(rates, { mode: 'HOURLY', start: satTenAm, end: hoursAfter(satTenAm, 5) }).hours).toBe(5);
  });

  it('treats a request with no mode as a day booking', () => {
    expect(bookingCharge(rates, { start: satTenAm, end: hoursAfter(satTenAm, 24) })).toMatchObject({
      mode: 'DAILY',
      days: 2,
    });
  });
});

describe('late return', () => {
  const due = satTenAm;
  it('allows 30 minutes of grace', () => {
    expect(lateReturnCharge(rates, due, hoursAfter(due, -1))).toEqual({ lateMinutes: 0, lateCharge: 0 });
    expect(lateReturnCharge(rates, due, new Date(due.getTime() + 30 * 60000))).toEqual({
      lateMinutes: 30,
      lateCharge: 0,
    });
  });

  it('charges each started hour past the grace, capped at a day for the part day', () => {
    expect(lateReturnCharge(rates, due, new Date(due.getTime() + 45 * 60000))).toEqual({
      lateMinutes: 45,
      lateCharge: 80,
    });
    expect(lateReturnCharge(rates, due, new Date(due.getTime() + 130 * 60000)).lateCharge).toBe(240);
    expect(lateReturnCharge(rates, due, hoursAfter(due, 10)).lateCharge).toBe(500);
    expect(lateReturnCharge(rates, due, hoursAfter(due, 26)).lateCharge).toBe(660);
  });

  it('charges whole days when the vehicle has no hourly price', () => {
    const dayOnly = { pricePerDay: 500, pricePerHour: 0 };
    expect(lateReturnCharge(dayOnly, due, hoursAfter(due, 2)).lateCharge).toBe(500);
    expect(lateReturnCharge(dayOnly, due, hoursAfter(due, 26)).lateCharge).toBe(1000);
  });
});

describe('rentalDurationLabel', () => {
  it('reads naturally', () => {
    expect(rentalDurationLabel({ days: 3, hours: 0 })).toBe('3 days');
    expect(rentalDurationLabel({ days: 0, hours: 1 })).toBe('1 hour');
  });
});
