-- Hourly pricing: record how each booking was charged (days at the day price
-- plus hours at the hourly price). Nullable, so existing bookings are untouched.
ALTER TABLE "Booking" ADD COLUMN "chargedDays" INTEGER;
ALTER TABLE "Booking" ADD COLUMN "chargedHours" INTEGER;
