-- Performance indexes (Dec 2026). Composite indexes match how the API reads:
-- booking and vehicle lists newest first, a booking's chat oldest first, and
-- the date search that looks for active bookings overlapping a window.
-- New indexes are created before the ones they replace are dropped.

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Booking_renterId_createdAt_idx" ON "Booking"("renterId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Booking_merchantId_createdAt_idx" ON "Booking"("merchantId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Booking_vehicleId_startDate_idx" ON "Booking"("vehicleId", "startDate");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Booking_status_endDate_startDate_vehicleId_idx" ON "Booking"("status", "endDate", "startDate", "vehicleId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Message_bookingId_createdAt_idx" ON "Message"("bookingId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Vehicle_merchantId_createdAt_idx" ON "Vehicle"("merchantId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Vehicle_isAvailable_createdAt_idx" ON "Vehicle"("isAvailable", "createdAt");

-- Replaced by the composite indexes above (same leading column).
DROP INDEX IF EXISTS "Booking_merchantId_idx";
DROP INDEX IF EXISTS "Booking_renterId_idx";
DROP INDEX IF EXISTS "Booking_status_idx";
DROP INDEX IF EXISTS "Booking_vehicleId_idx";
DROP INDEX IF EXISTS "Message_bookingId_idx";
DROP INDEX IF EXISTS "Vehicle_isAvailable_idx";
DROP INDEX IF EXISTS "Vehicle_merchantId_idx";

-- Duplicates of unique constraints, which already have their own index.
DROP INDEX IF EXISTS "KYC_userId_idx";
DROP INDEX IF EXISTS "RefreshToken_token_idx";
DROP INDEX IF EXISTS "SystemConfig_key_idx";
DROP INDEX IF EXISTS "User_email_idx";
DROP INDEX IF EXISTS "User_phone_idx";
