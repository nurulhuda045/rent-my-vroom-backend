-- EV listing types: car vs two-wheeler, registered vs low-speed EV, helmet info.
CREATE TYPE "VehicleKind" AS ENUM ('CAR', 'TWO_WHEELER');
CREATE TYPE "VehicleRegistration" AS ENUM ('REGISTERED', 'LOW_SPEED_EV');

-- Existing listings stay registered cars with a number plate, so nothing
-- changes for them.
ALTER TABLE "Vehicle"
  ADD COLUMN "vehicleKind" "VehicleKind" NOT NULL DEFAULT 'CAR',
  ADD COLUMN "registrationType" "VehicleRegistration" NOT NULL DEFAULT 'REGISTERED',
  ADD COLUMN "helmetIncluded" BOOLEAN,
  ALTER COLUMN "licensePlate" DROP NOT NULL;

CREATE INDEX "Vehicle_registrationType_idx" ON "Vehicle"("registrationType");
