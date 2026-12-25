import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { PrismaClient, Role, RegistrationStep } from '../src/generated/prisma/client';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

// The admin's phone number must be given explicitly, in E.164 form
// (e.g. ADMIN_PHONE=+919900000000 npm run seed). There is no built-in default,
// so the seed can never make an unexpected number an admin.
const ADMIN_PHONE = (process.env.ADMIN_PHONE ?? '').trim();
if (!/^\+[1-9]\d{7,14}$/.test(ADMIN_PHONE)) {
  console.error(
    ADMIN_PHONE
      ? `ADMIN_PHONE "${ADMIN_PHONE}" is not a phone number in E.164 form, e.g. +919900000000.`
      : 'ADMIN_PHONE is required: run ADMIN_PHONE=+91XXXXXXXXXX npm run seed with the number that should become the admin.',
  );
  process.exit(1);
}

async function main() {
  const adminUser = await prisma.user.upsert({
    where: { phone: ADMIN_PHONE },
    update: {
      role: Role.ADMIN,
      phoneVerified: true,
      registrationStep: RegistrationStep.PROFILE_COMPLETED,
      firstName: 'Admin',
      lastName: 'User',
    },
    create: {
      phone: ADMIN_PHONE,
      role: Role.ADMIN,
      phoneVerified: true,
      registrationStep: RegistrationStep.PROFILE_COMPLETED,
      firstName: 'Admin',
      lastName: 'User',
    },
    select: {
      id: true,
      phone: true,
      role: true,
      phoneVerified: true,
      registrationStep: true,
    },
  });

  console.log('Admin user seeded:', adminUser);
}

main()
  .catch((error) => {
    console.error('Seed failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
