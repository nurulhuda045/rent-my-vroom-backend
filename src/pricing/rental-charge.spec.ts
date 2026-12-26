import { rentalCharge, rentalDurationLabel } from './rental-charge';

const at = (hours: number) => new Date(Date.UTC(2027, 0, 1, 10) + hours * 60 * 60 * 1000);
const charge = (hours: number, rates = { pricePerDay: 500, pricePerHour: 80 }) =>
  rentalCharge(rates, at(0), at(hours));

describe('rentalCharge', () => {
  it('charges short trips by the hour', () => {
    expect(charge(3)).toMatchObject({ total: 240, days: 0, hours: 3 });
  });

  it('never charges more than a day for the leftover hours', () => {
    expect(charge(8)).toMatchObject({ total: 500, days: 1, hours: 0 });
    expect(charge(23)).toMatchObject({ total: 500, days: 1, hours: 0 });
  });

  it('adds hours after whole days', () => {
    expect(charge(26)).toMatchObject({ total: 660, days: 1, hours: 2 });
    expect(charge(48)).toMatchObject({ total: 1000, days: 2, hours: 0 });
  });

  it('counts a started hour as a full hour, with one hour at least', () => {
    expect(rentalCharge({ pricePerDay: 500, pricePerHour: 80 }, at(0), at(1.25))).toMatchObject({
      total: 160,
      hours: 2,
    });
    expect(rentalCharge({ pricePerDay: 500, pricePerHour: 80 }, at(0), at(0.1)).total).toBe(80);
  });

  it('charges a full day for a part day when there is no hourly price', () => {
    expect(charge(3, { pricePerDay: 500, pricePerHour: 0 })).toMatchObject({ total: 500, days: 1 });
    expect(charge(26, { pricePerDay: 500, pricePerHour: 0 })).toMatchObject({
      total: 1000,
      days: 2,
    });
  });

  it('keeps paise exact', () => {
    expect(charge(3, { pricePerDay: 999.99, pricePerHour: 33.33 }).total).toBe(99.99);
  });
});

describe('rentalDurationLabel', () => {
  it('reads naturally', () => {
    expect(rentalDurationLabel({ days: 2, hours: 3 })).toBe('2 days 3 hours');
    expect(rentalDurationLabel({ days: 1, hours: 0 })).toBe('1 day');
    expect(rentalDurationLabel({ days: 0, hours: 1 })).toBe('1 hour');
  });
});
