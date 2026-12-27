/**
 * Abuse cases found in the Dec 27 security review, against a real
 * PostgreSQL database. Each test is a repro that failed before its fix.
 *
 * Run:
 *   E2E_DATABASE_URL=postgresql://user@localhost:5432/rmv_test npm run test:e2e
 *
 * ALL TABLES ARE TRUNCATED — never point this at a database you care about.
 * Skipped when E2E_DATABASE_URL is not set.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { execSync } from 'child_process';
import request from 'supertest';

const DB_URL = process.env.E2E_DATABASE_URL;
const describeE2E = DB_URL ? describe : describe.skip;

describeE2E('Security review fixes (e2e)', () => {
  let app: INestApplication;
  let prisma: any;
  let http: any;
  let adminToken: string;
  let merchantToken: string;
  let renterToken: string;
  let renterPhone: string;
  let renterId: string;

  const day = 24 * 60 * 60 * 1000;
  const base = Math.ceil(Date.now() / 3600000) * 3600000;
  const at = (days: number) => new Date(base + days * day).toISOString();
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  let phoneSeq = 0;
  const nextPhone = () => `+91970000${String(++phoneSeq).padStart(4, '0')}`;

  const login = async (phone: string, role: string) => {
    await http.post('/auth/send-otp').send({ phone, role });
    const res = await http
      .post('/auth/verify-otp')
      .send({ phone, otp: '123456', role })
      .expect(200);
    return {
      token: res.body.accessToken as string,
      refreshToken: res.body.refreshToken as string,
      id: res.body.user.id as string,
    };
  };

  let plateSeq = 0;
  const addCar = async (extra: Record<string, unknown> = {}) => {
    const res = await http
      .post('/vehicles')
      .set(auth(merchantToken))
      .send({
        make: 'Maruti',
        model: 'Swift',
        year: 2022,
        color: 'Red',
        licensePlate: `MH12SR${String(++plateSeq).padStart(4, '0')}`,
        pricePerHour: 100,
        pricePerDay: 500,
        seats: 5,
        fuelType: 'Petrol',
        transmission: 'Manual',
        ...extra,
      })
      .expect(201);
    return res.body.id as string;
  };

  const newRenter = async (approved = true) => {
    const phone = nextPhone();
    const r = await login(phone, 'RENTER');
    await http
      .post('/auth/complete-profile/renter')
      .set(auth(r.token))
      .send({ firstName: 'Ria', lastName: 'R', email: `r${phoneSeq}@example.com` })
      .expect(201);
    if (approved) {
      await prisma.user.update({ where: { id: r.id }, data: { licenseStatus: 'APPROVED' } });
    }
    return { ...r, phone };
  };

  const bookAndPay = async (token: string, vehicleId: string, from = 3, to = 4) => {
    const created = await http
      .post('/bookings')
      .set(auth(token))
      .send({ vehicleId, startDate: at(from), endDate: at(to) })
      .expect(201);
    const order = await http
      .post(`/payments/bookings/${created.body.id}/order`)
      .set(auth(token))
      .expect(200);
    await http
      .post(`/payments/${order.body.paymentId}/verify`)
      .set(auth(token))
      .send({ providerPaymentId: `mock_${created.body.id}`, signature: 'mock_success' })
      .expect(200);
    return created.body.id as string;
  };

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      DATABASE_URL: DB_URL,
      JWT_SECRET: 'e2e-access-secret-0123456789abcdef0123456789',
      JWT_REFRESH_SECRET: 'e2e-refresh-secret-0123456789abcdef012345678',
      R2_ACCESS_KEY: 'key',
      R2_SECRET_KEY: 'secret',
      R2_BUCKET_NAME: 'bucket',
      R2_KYC_BUCKET_NAME: 'kyc-private',
      R2_ENDPOINT: 'https://test-account.r2.cloudflarestorage.com',
      R2_PUBLIC_URL: 'https://cdn.example.com',
      TEST_OTP: '123456',
      PAYMENT_PROVIDER: 'mock',
      BREVO_API_KEY: '',
      RATE_LIMIT_PER_MINUTE: '100000',
    });

    execSync('npx prisma migrate deploy', { stdio: 'ignore', env: process.env });

    const { AppModule } = await import('../src/app.module');
    const { configureApp } = await import('../src/app.setup');
    const { PrismaService } = await import('../src/prisma/prisma.service');

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
    prisma = app.get(PrismaService);
    http = {
      get: (p: string) => request(app.getHttpServer()).get(p),
      post: (p: string) => request(app.getHttpServer()).post(p),
      patch: (p: string) => request(app.getHttpServer()).patch(p),
      delete: (p: string) => request(app.getHttpServer()).delete(p),
    };

    await prisma.$executeRawUnsafe(
      'TRUNCATE "Invoice","Payment","Message","Review","BookingExtension","Booking","Vehicle","KYC","RefreshToken","OTP","SystemConfig","AccountDeletionRequest","User" CASCADE',
    );

    await prisma.user.create({
      data: {
        phone: '+919900000000',
        role: 'ADMIN',
        phoneVerified: true,
        registrationStep: 'PROFILE_COMPLETED',
        firstName: 'Ada',
      },
    });
    adminToken = (await login('+919900000000', 'ADMIN')).token;

    merchantToken = (await login(nextPhone(), 'MERCHANT')).token;
    await http
      .post('/auth/complete-profile/merchant')
      .set(auth(merchantToken))
      .send({
        firstName: 'Mo',
        lastName: 'Merchant',
        businessName: 'Pune Wheels',
        addressLine1: '1 MG Road',
        city: 'Pune',
        state: 'MH',
        postalCode: '411001',
        country: 'IN',
        latitude: 18.52,
        longitude: 73.85,
        email: 'merchant@example.com',
        gstNumber: '27AAPFU0939F1ZV',
      })
      .expect(201);

    const r = await newRenter();
    renterToken = r.token;
    renterPhone = r.phone;
    renterId = r.id;
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('bookings', () => {
    it('limits how many unpaid holds one renter can keep, so they cannot block the fleet', async () => {
      const holder = await newRenter();
      const cars = [await addCar(), await addCar(), await addCar()];
      for (const car of cars.slice(0, 2)) {
        await http
          .post('/bookings')
          .set(auth(holder.token))
          .send({ vehicleId: car, startDate: at(5), endDate: at(6) })
          .expect(201);
      }
      const third = await http
        .post('/bookings')
        .set(auth(holder.token))
        .send({ vehicleId: cars[2], startDate: at(5), endDate: at(6) })
        .expect(409);
      expect(third.body.message).toMatch(/unpaid booking requests/);
    });

    it('keeps the unpaid-hold limit when requests for different cars arrive at once', async () => {
      const holder = await newRenter();
      const cars = await Promise.all([addCar(), addCar(), addCar(), addCar()]);
      await http
        .post('/bookings')
        .set(auth(holder.token))
        .send({ vehicleId: cars[0], startDate: at(5), endDate: at(6) })
        .expect(201);
      const results = await Promise.all(
        cars.slice(1).map((car) =>
          http
            .post('/bookings')
            .set(auth(holder.token))
            .send({ vehicleId: car, startDate: at(5), endDate: at(6) }),
        ),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      const holds = await prisma.booking.count({
        where: { renterId: holder.id, paymentStatus: 'UNPAID', status: 'PENDING' },
      });
      expect(holds).toBe(2);
    });

    it('refuses very long or far-off bookings with a 400 instead of a 500', async () => {
      const car = await addCar();
      await http
        .post('/bookings')
        .set(auth(renterToken))
        .send({
          vehicleId: car,
          startDate: '9000-01-01T05:00:00Z',
          endDate: '9999-01-01T05:00:00Z',
        })
        .expect(400);
      await http
        .post('/bookings')
        .set(auth(renterToken))
        .send({ vehicleId: car, startDate: at(2), endDate: at(200) })
        .expect(400);
      await http
        .get('/bookings/quote')
        .set(auth(renterToken))
        .query({ vehicleId: car, startDate: at(2), endDate: at(200) })
        .expect(400);
    });

    it('refuses an extension past the longest booking with a 400 instead of a 500', async () => {
      const car = await addCar();
      const bookingId = await bookAndPay(renterToken, car, 3, 4);
      await http
        .patch(`/bookings/${bookingId}/accept`)
        .set(auth(merchantToken))
        .send({})
        .expect(200);
      await http
        .post(`/bookings/${bookingId}/extensions`)
        .set(auth(renterToken))
        .send({ newEndDate: '9999-01-01T00:00:00Z' })
        .expect(400);
    });
  });

  describe('walk-in bookings linked to a renter by phone', () => {
    it("can't be used by the merchant to write their own reviews", async () => {
      const car = await addCar();
      const walkIn = await http
        .post('/bookings/offline')
        .set(auth(merchantToken))
        .send({
          vehicleId: car,
          startDate: at(-3),
          endDate: at(-2),
          offlineCustomerName: 'Friend',
          offlineCustomerPhone: renterPhone,
          createAsCompleted: true,
        })
        .expect(201);
      expect(walkIn.body.renterId).toBe(renterId);
      await http
        .post('/reviews')
        .set(auth(renterToken))
        .send({ bookingId: walkIn.body.id, rating: 5, comment: 'Great' })
        .expect(400);
    });

    it("can't be cancelled by the linked renter", async () => {
      const car = await addCar();
      const walkIn = await http
        .post('/bookings/offline')
        .set(auth(merchantToken))
        .send({
          vehicleId: car,
          startDate: at(5),
          endDate: at(6),
          offlineCustomerName: 'Friend',
          offlineCustomerPhone: renterPhone,
        })
        .expect(201);
      await http.patch(`/bookings/${walkIn.body.id}/cancel`).set(auth(renterToken)).expect(403);
      const row = await prisma.booking.findUnique({ where: { id: walkIn.body.id } });
      expect(row.status).toBe('ACCEPTED');
    });

    it('refuses a "completed" walk-in that started but is not due back until a later day', async () => {
      const car = await addCar();
      await http
        .post('/bookings/offline')
        .set(auth(merchantToken))
        .send({
          vehicleId: car,
          startDate: at(-1),
          endDate: at(3),
          offlineCustomerName: 'Walk-in',
          offlineCustomerPhone: '+919811111111',
          createAsCompleted: true,
        })
        .expect(400);
    });

    it('refuses a "completed" walk-in that starts in the future, and amounts over the total', async () => {
      const car = await addCar();
      await http
        .post('/bookings/offline')
        .set(auth(merchantToken))
        .send({
          vehicleId: car,
          startDate: at(30),
          endDate: at(31),
          offlineCustomerName: 'Walk-in',
          offlineCustomerPhone: '+919811111111',
          createAsCompleted: true,
        })
        .expect(400);
      await http
        .post('/bookings/offline')
        .set(auth(merchantToken))
        .send({
          vehicleId: car,
          startDate: at(2),
          endDate: at(3),
          offlineCustomerName: 'Walk-in',
          offlineCustomerPhone: '+919811111111',
          amountCollected: 5000,
        })
        .expect(400);
      const ok = await http
        .post('/bookings/offline')
        .set(auth(merchantToken))
        .send({
          vehicleId: car,
          startDate: at(2),
          endDate: at(3),
          offlineCustomerName: 'Walk-in',
          offlineCustomerPhone: '+919811111111',
          amountCollected: 400,
        })
        .expect(201);
      await http
        .patch(`/bookings/${ok.body.id}/offline/payment`)
        .set(auth(merchantToken))
        .send({ paymentMethod: 'CASH', amountCollected: 1e10 })
        .expect(400);
      await http
        .patch(`/bookings/${ok.body.id}/offline/payment`)
        .set(auth(merchantToken))
        .send({ paymentMethod: 'CASH', amountCollected: 1001 })
        .expect(400);
    });
  });

  describe('invoices', () => {
    it('keeps the invoice series without gaps when the same payment is verified many times at once', async () => {
      const before = await prisma.invoice.count();
      const car = await addCar();
      const created = await http
        .post('/bookings')
        .set(auth(renterToken))
        .send({ vehicleId: car, startDate: at(8), endDate: at(9) })
        .expect(201);
      const order = await http
        .post(`/payments/bookings/${created.body.id}/order`)
        .set(auth(renterToken))
        .expect(200);
      const [{ last_value: lastBefore }] = await prisma.$queryRawUnsafe(
        'SELECT last_value FROM invoice_number_seq',
      );
      await Promise.all(
        Array.from({ length: 6 }, () =>
          http
            .post(`/payments/${order.body.paymentId}/verify`)
            .set(auth(renterToken))
            .send({ providerPaymentId: 'p', signature: 'mock_success' }),
        ),
      );
      const [{ last_value: lastAfter }] = await prisma.$queryRawUnsafe(
        'SELECT last_value FROM invoice_number_seq',
      );
      expect(await prisma.invoice.count()).toBe(before + 1);
      expect(Number(lastAfter) - Number(lastBefore)).toBeLessThanOrEqual(1);
    });
  });

  describe('admin', () => {
    it("answers the admin sign-in the same way for any number, so admins can't be found", async () => {
      const admin = await http
        .post('/auth/send-otp')
        .send({ phone: '+919900000000', role: 'ADMIN' });
      const stranger = await http
        .post('/auth/send-otp')
        .send({ phone: '+919812345678', role: 'ADMIN' });
      expect(stranger.status).toBe(admin.status);
      expect(stranger.body.message).toBe(admin.body.message);
    });

    it("won't approve a licence through the old route without an approved KYC", async () => {
      const r = await newRenter(false);
      await http
        .patch(`/admin/licenses/${r.id}`)
        .set(auth(adminToken))
        .send({ status: 'APPROVED' })
        .expect(400);
      const row = await prisma.user.findUnique({ where: { id: r.id } });
      expect(row.licenseStatus).toBe('PENDING');
    });

    it('gives admins short-lived signed links to licence photos, from the private bucket', async () => {
      const r = await newRenter(false);
      const presign = async (fileType: string) =>
        (
          await http
            .post('/uploads/presign')
            .set(auth(r.token))
            .send({ fileType, contentType: 'image/jpeg', fileName: 'a.jpg' })
            .expect(201)
        ).body;
      const lic = await presign('license');
      const selfie = await presign('holder-photo');
      expect(lic.uploadUrl).toContain('kyc-private');
      await http
        .post('/auth/submit-kyc')
        .set(auth(r.token))
        .send({
          licenseNumber: 'MH1220200001234',
          licenseImageKey: lic.key,
          holderPhotoKey: selfie.key,
          licenseExpiryDate: new Date(Date.now() + 365 * day).toISOString().slice(0, 10),
        })
        .expect(201);
      const list = await http.get('/admin/kyc').set(auth(adminToken)).expect(200);
      const item = list.body.items.find((k: any) => k.userId === r.id);
      expect(item.licenseImageUrl).toContain('kyc-private');
      expect(item.licenseImageUrl).toContain('X-Amz-Expires=900');
      expect(item.holderPhotoUrl).toContain('X-Amz-Signature=');
      const detail = await http.get(`/admin/kyc/${item.id}`).set(auth(adminToken)).expect(200);
      expect(detail.body.licenseImageUrl).toContain('X-Amz-Signature=');
    });

    it('gives signed links for licence photos sent through the older upload route', async () => {
      const r = await newRenter(false);
      const lic = (
        await http
          .post('/uploads/presign')
          .set(auth(r.token))
          .send({ fileType: 'license', contentType: 'image/jpeg', fileName: 'a.jpg' })
          .expect(201)
      ).body;
      const uploaded = await http
        .post('/users/upload-license')
        .set(auth(r.token))
        .send({ licenseKey: lic.key })
        .expect(201);
      expect(uploaded.body.licenseUrl).toContain('kyc-private');
      expect(uploaded.body.licenseUrl).toContain('X-Amz-Signature=');
      const list = await http.get('/admin/licenses').set(auth(adminToken)).expect(200);
      const row = list.body.items.find((u: any) => u.id === r.id);
      expect(row.licenseUrl).toContain('X-Amz-Signature=');
    });

    it('neutralises spreadsheet formulas in CSV exports', async () => {
      const r = await newRenter(false);
      await prisma.user.update({
        where: { id: r.id },
        data: { firstName: '=HYPERLINK("https://evil.example","Click")' },
      });
      const csv = await http.get('/admin/reports/users/export').set(auth(adminToken)).expect(200);
      expect(csv.text).not.toMatch(/(^|,)"=HYPERLINK/m);
      expect(csv.text).toContain(`"'=HYPERLINK`);
    });

    it('answers a bad sort field or date with a 400, not a 500', async () => {
      await http.get('/admin/bookings').query({ sortBy: 'kyc' }).set(auth(adminToken)).expect(400);
      await http
        .get('/admin/bookings')
        .query({ dateFrom: 'garbage' })
        .set(auth(adminToken))
        .expect(400);
    });
  });

  describe('sessions', () => {
    it('logs out with only the refresh token, after the access token has expired', async () => {
      const s = await login(nextPhone(), 'MERCHANT');
      await http.post('/auth/logout').send({ refreshToken: s.refreshToken }).expect(200);
      await http.post('/auth/refresh').send({ refreshToken: s.refreshToken }).expect(401);
    });
  });
});
