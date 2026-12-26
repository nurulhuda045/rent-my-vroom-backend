-- Booking by the day or by the hour, late return and extensions (Dec 26, 2026).
-- Additive only: existing bookings keep null in the new columns.

-- CreateEnum
CREATE TYPE "BookingMode" AS ENUM ('DAILY', 'HOURLY');

-- CreateEnum
CREATE TYPE "BookingExtensionStatus" AS ENUM ('PENDING_MERCHANT', 'AWAITING_PAYMENT', 'PAID', 'DECLINED', 'EXPIRED');

-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "bookingMode" "BookingMode",
ADD COLUMN     "chargedDays" INTEGER,
ADD COLUMN     "chargedHours" INTEGER,
ADD COLUMN     "lateCharge" DECIMAL(10,2),
ADD COLUMN     "lateMinutes" INTEGER,
ADD COLUMN     "returnedAt" TIMESTAMP(3),
ADD COLUMN     "unitPrice" DECIMAL(10,2);

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "extensionId" UUID;

-- CreateTable
CREATE TABLE "BookingExtension" (
    "id" UUID NOT NULL,
    "bookingId" UUID NOT NULL,
    "status" "BookingExtensionStatus" NOT NULL DEFAULT 'PENDING_MERCHANT',
    "previousEndDate" TIMESTAMP(3) NOT NULL,
    "newEndDate" TIMESTAMP(3) NOT NULL,
    "newDays" INTEGER,
    "newHours" INTEGER,
    "extraAmount" DECIMAL(10,2) NOT NULL,
    "paymentDueAt" TIMESTAMP(3),
    "declineReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),

    CONSTRAINT "BookingExtension_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BookingExtension_bookingId_createdAt_idx" ON "BookingExtension"("bookingId", "createdAt");

-- CreateIndex
CREATE INDEX "BookingExtension_status_paymentDueAt_idx" ON "BookingExtension"("status", "paymentDueAt");

-- CreateIndex
CREATE INDEX "Payment_extensionId_idx" ON "Payment"("extensionId");

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_extensionId_fkey" FOREIGN KEY ("extensionId") REFERENCES "BookingExtension"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingExtension" ADD CONSTRAINT "BookingExtension_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One open extension request per booking (kept out of schema.prisma, like
-- AccountDeletionRequest_one_pending_per_user).
CREATE UNIQUE INDEX "BookingExtension_one_open_per_booking" ON "BookingExtension"("bookingId")
WHERE "status" IN ('PENDING_MERCHANT', 'AWAITING_PAYMENT');
