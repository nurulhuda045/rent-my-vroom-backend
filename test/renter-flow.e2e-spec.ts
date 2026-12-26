/**
 * End-to-end renter flow against a real PostgreSQL database.
 *
 * Run:
 *   E2E_DATABASE_URL=postgresql://user@localhost:5432/rmv_test npm run test:e2e
 *
 * The database is migrated with `prisma migrate deploy` and ALL TABLES ARE
 * TRUNCATED — never point this at a database you care about. Skipped when
 * E2E_DATABASE_URL is not set.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { execSync } from 'child_process';
import request from 'supertest';

const DB_URL = process.env.E2E_DATABASE_URL;
const describeE2E = DB_URL ? describe : describe.skip;

describeE2E('Renter flow (e2e)', () => {
  let app: INestApplication;
  let prisma: any;
  let http: any;

  let adminToken: string;
  let merchantToken: string;
  let renterToken: string;
  let renter2Token: string;
  let renterId: string;
  let vehicleId: string;

  const day = 24 * 60 * 60 * 1000;
  const base = Math.ceil(Date.now() / 3600000) * 3600000; // next whole hour
  const at = (days: number) => new Date(base + days * day).toISOString();

  const login = async (phone: string, role: string) => {
    const res = await http
      .post('/auth/verify-otp')
      .send({ phone, otp: '123456', role })
      .expect(200);
    return { token: res.body.accessToken as string, id: res.body.user.id as string };
  };
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      DATABASE_URL: DB_URL,
      JWT_SECRET: 'e2e-access-secret-0123456789abcdef0123456789',
      JWT_REFRESH_SECRET: 'e2e-refresh-secret-0123456789abcdef012345678',
      R2_ACCESS_KEY: 'key',
      R2_SECRET_KEY: 'secret',
      R2_BUCKET_NAME: 'bucket',
      R2_ENDPOINT: 'https://test-account.r2.cloudflarestorage.com',
      R2_PUBLIC_URL: 'https://cdn.example.com',
      TEST_OTP: '123456',
      PAYMENT_PROVIDER: 'mock',
      BREVO_API_KEY: '',
    });

    execSync('npx prisma migrate deploy', { stdio: 'ignore', env: process.env });

    // Imported after env is set: PrismaService reads DATABASE_URL on construction.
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
      'TRUNCATE "Invoice","Payment","Message","Review","Booking","Vehicle","KYC","RefreshToken","OTP","SystemConfig","User" CASCADE',
    );

    await prisma.user.create({
      data: {
        phone: '+919900000000',
        role: 'ADMIN',
        phoneVerified: true,
        registrationStep: 'KYC_APPROVED',
      },
    });
    adminToken = (await login('+919900000000', 'ADMIN')).token;

    merchantToken = (await login('+919822222222', 'MERCHANT')).token;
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
    const vehicle = await http
      .post('/vehicles')
      .set(auth(merchantToken))
      .send({
        make: 'Maruti',
        model: 'Swift',
        year: 2022,
        color: 'Red',
        licensePlate: 'MH12AB1234',
        pricePerHour: 100,
        pricePerDay: 500,
        seats: 5,
        fuelType: 'Petrol',
        transmission: 'Manual',
      })
      .expect(201);
    vehicleId = vehicle.body.id;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('onboards a renter: profile, own uploads, KYC, admin approval', async () => {
    const r = await login('+919833333333', 'RENTER');
    renterToken = r.token;
    renterId = r.id;

    await http
      .post('/auth/complete-profile/renter')
      .set(auth(renterToken))
      .send({ firstName: 'Ria', lastName: 'Renter' })
      .expect(201);

    // Phone (the login identity) can't be changed from the profile.
    await http
      .patch('/users/me')
      .set(auth(renterToken))
      .send({ phone: '+911234567890' })
      .expect(400);

    // Active content types are refused.
    await http
      .post('/uploads/presign')
      .set(auth(renterToken))
      .send({ fileName: 'x.html', contentType: 'text/html', fileType: 'license' })
      .expect(400);

    const lic = await http
      .post('/uploads/presign')
      .set(auth(renterToken))
      .send({ fileName: 'dl.jpg', contentType: 'image/jpeg', fileType: 'license' })
      .expect(201);
    const selfie = await http
      .post('/uploads/presign')
      .set(auth(renterToken))
      .send({ fileName: 'me.jpg', contentType: 'image/jpeg', fileType: 'holder-photo' })
      .expect(201);

    const expiry = `${new Date().getFullYear() + 5}-01-01`;

    // Someone else's file is refused.
    await http
      .post('/auth/submit-kyc')
      .set(auth(renterToken))
      .send({
        licenseNumber: 'MH1220200001',
        licenseImageKey: 'license/00000000-0000-4000-8000-000000000000/x.jpg',
        holderPhotoKey: selfie.body.key,
        licenseExpiryDate: expiry,
      })
      .expect(400);

    // An expired licence is refused.
    await http
      .post('/auth/submit-kyc')
      .set(auth(renterToken))
      .send({
        licenseNumber: 'MH1220200001',
        licenseImageKey: lic.body.key,
        holderPhotoKey: selfie.body.key,
        licenseExpiryDate: '2020-01-01',
      })
      .expect(400);

    await http
      .post('/auth/submit-kyc')
      .set(auth(renterToken))
      .send({
        licenseNumber: 'MH1220200001',
        licenseImageKey: lic.body.key,
        holderPhotoKey: selfie.body.key,
        licenseExpiryDate: expiry,
      })
      .expect(201);

    const pending = await http.get('/kyc/pending').set(auth(adminToken)).expect(200);
    await http.post(`/kyc/approve/${pending.body[0].id}`).set(auth(adminToken)).expect(200);

    const status = await http.get('/auth/registration-status').set(auth(renterToken)).expect(200);
    expect(status.body.nextStep).toBe('registration_complete');

    const r2 = await login('+919844444444', 'RENTER');
    renter2Token = r2.token;
    await prisma.user.update({
      where: { id: r2.id },
      data: { licenseStatus: 'APPROVED', registrationStep: 'KYC_APPROVED' },
    });
  });

  it('public vehicle pages do not expose merchant phone or email', async () => {
    const list = await http.get('/vehicles').expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].merchant.phone).toBeUndefined();

    const detail = await http.get(`/vehicles/${vehicleId}`).expect(200);
    expect(detail.body.merchant.businessName).toBe('Pune Wheels');
    expect(detail.body.merchant.phone).toBeUndefined();
    expect(detail.body.merchant.email).toBeUndefined();
  });

  it('lets only one of several simultaneous bookings for the same dates through', async () => {
    const body = { vehicleId, startDate: at(10), endDate: at(12) };
    const results = await Promise.all(
      [renterToken, renter2Token, renterToken, renter2Token, renterToken].map((t) =>
        http.post('/bookings').set(auth(t)).send(body),
      ),
    );
    const created = results.filter((r) => r.status === 201);
    expect(created).toHaveLength(1);
    expect(results.filter((r) => r.status === 400)).toHaveLength(4);

    // Clean up so later tests can use the car freely.
    const owner = created[0].body.renterId === renterId ? renterToken : renter2Token;
    await http.patch(`/bookings/${created[0].body.id}/cancel`).set(auth(owner)).expect(200);
  });

  let bookingId: string;

  it('books, pays (after one failed attempt) and gets accepted', async () => {
    const created = await http
      .post('/bookings')
      .set(auth(renterToken))
      .send({ vehicleId, startDate: at(3), endDate: at(4), renterNotes: 'Weekend trip' })
      .expect(201);
    bookingId = created.body.id;
    expect(created.body.status).toBe('PENDING');
    expect(created.body.paymentStatus).toBe('UNPAID');
    // The renter pays the listed price; it is tax-inclusive.
    expect(Number(created.body.totalPrice)).toBe(1000);
    expect(created.body.priceBreakup).toEqual({
      currency: 'INR',
      total: 1000,
      baseAmount: 847.46,
      taxRatePercent: 18,
      taxAmount: 152.54,
      taxes: [
        { name: 'CGST', ratePercent: 9, amount: 76.27 },
        { name: 'SGST', ratePercent: 9, amount: 76.27 },
      ],
    });
    // 15% platform fee on the full amount comes out of the merchant's side.
    expect(Number(created.body.commissionAmount)).toBe(150);
    expect(Number(created.body.merchantPayout)).toBe(850);

    // No invoice before payment.
    await http.get(`/invoices/bookings/${created.body.id}`).set(auth(renterToken)).expect(404);

    // The merchant doesn't see or act on an unpaid request.
    let merchantList = await http.get('/bookings/merchant').set(auth(merchantToken)).expect(200);
    expect(merchantList.body.find((b: any) => b.id === bookingId)).toBeUndefined();
    await http.patch(`/bookings/${bookingId}/accept`).set(auth(merchantToken)).expect(400);

    const order1 = await http
      .post(`/payments/bookings/${bookingId}/order`)
      .set(auth(renterToken))
      .expect(200);
    expect(order1.body.provider).toBe('MOCK');
    expect(order1.body.amount).toBe(1000);

    await http
      .post(`/payments/${order1.body.paymentId}/verify`)
      .set(auth(renterToken))
      .send({ providerPaymentId: 'mock_pay_1', signature: 'mock_failure' })
      .expect(400);

    const order2 = await http
      .post(`/payments/bookings/${bookingId}/order`)
      .set(auth(renterToken))
      .expect(200);
    expect(order2.body.paymentId).not.toBe(order1.body.paymentId);

    const paid = await http
      .post(`/payments/${order2.body.paymentId}/verify`)
      .set(auth(renterToken))
      .send({ providerPaymentId: 'mock_pay_2', signature: 'mock_success' })
      .expect(200);
    expect(paid.body.status).toBe('SUCCEEDED');
    expect(paid.body.booking.paymentStatus).toBe('PAID');
    expect(paid.body.booking.responseDeadline).toBeTruthy();

    // Verifying again is harmless.
    await http
      .post(`/payments/${order2.body.paymentId}/verify`)
      .set(auth(renterToken))
      .send({ providerPaymentId: 'mock_pay_2', signature: 'mock_success' })
      .expect(200);

    merchantList = await http.get('/bookings/merchant').set(auth(merchantToken)).expect(200);
    expect(merchantList.body.find((b: any) => b.id === bookingId)).toBeDefined();

    await http.patch(`/bookings/${bookingId}/accept`).set(auth(merchantToken)).expect(200);
    // A second accept is refused rather than silently re-applied.
    await http.patch(`/bookings/${bookingId}/accept`).set(auth(merchantToken)).expect(400);
  });

  it('quotes a price with the tax breakup before booking', async () => {
    const res = await http
      .get(`/bookings/quote?vehicleId=${vehicleId}&startDate=${at(30)}&endDate=${at(30)}&bookingMode=DAILY`)
      .set(auth(renterToken))
      .expect(200);
    expect(res.body).toMatchObject({ days: 1, available: true });
    expect(res.body.priceBreakup).toMatchObject({
      total: 500,
      baseAmount: 423.73,
      taxAmount: 76.27,
    });
  });

  it('quotes by the day or by the hour, never mixed', async () => {
    const start = at(30);
    const hours = (n: number) => new Date(new Date(start).getTime() + n * 3600000).toISOString();
    const quote = (qs: string) =>
      http.get(`/bookings/quote?vehicleId=${vehicleId}&startDate=${start}&${qs}`).set(auth(renterToken));
    // ₹500 a day, ₹100 an hour.
    const hourly = (await quote(`endDate=${hours(3)}&bookingMode=HOURLY&hours=3`).expect(200)).body;
    expect(hourly).toMatchObject({ bookingMode: 'HOURLY', days: 0, hours: 3, pricePerHour: 100 });
    expect(hourly.priceBreakup.total).toBe(300);
    expect(new Date(hourly.endDate).toISOString()).toBe(hours(3));
    // Day bookings: pick-up day to return day, both counted, due back 11:59 PM India time.
    const daily = (await quote(`endDate=${at(32)}&bookingMode=DAILY`).expect(200)).body;
    expect(daily).toMatchObject({ bookingMode: 'DAILY', days: 3, hours: 0 });
    expect(daily.priceBreakup.total).toBe(1500);
    expect(new Date(daily.endDate).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })).toBe(
      '23:59:00',
    );
    // 24 hours or more is a day booking; 0 hours is refused.
    await quote(`endDate=${hours(24)}&bookingMode=HOURLY&hours=24`).expect(400);
    await quote(`endDate=${hours(1)}&bookingMode=HOURLY&hours=0`).expect(400);
  });

  it('issues a numbered tax invoice once paid, in the merchant name', async () => {
    const res = await http
      .get(`/invoices/bookings/${bookingId}`)
      .set(auth(renterToken))
      .expect(200);
    expect(res.body.number).toMatch(/^RTP\/\d{4}-\d{2}\/\d{6}$/);
    expect(res.body.status).toBe('ISSUED');
    expect(res.body.seller).toMatchObject({
      businessName: 'Pune Wheels',
      gstNumber: '27AAPFU0939F1ZV',
    });
    expect(res.body.buyer).toMatchObject({ name: 'Ria Renter' });
    expect(res.body).toMatchObject({ baseAmount: 847.46, taxAmount: 152.54, totalAmount: 1000 });
    expect(res.body.details.paymentRef).toBe('mock_pay_2');

    const html = await http
      .get(`/invoices/bookings/${bookingId}/html`)
      .set(auth(merchantToken))
      .expect(200);
    expect(html.headers['content-type']).toMatch(/text\/html/);
    expect(html.text).toContain('Pune Wheels');
    expect(html.text).toContain('CGST @ 9%');
    expect(html.text).toContain('2 days');

    await http.get(`/invoices/bookings/${bookingId}`).set(auth(renter2Token)).expect(403);
  });

  it('gives the merchant an earnings statement with fee and payout', async () => {
    const res = await http
      .get(`/invoices/merchant/statement?from=${at(0)}&to=${at(60)}`)
      .set(auth(merchantToken))
      .expect(200);
    expect(res.body.totals).toMatchObject({
      bookings: 1,
      total: 1000,
      commissionAmount: 150,
      merchantPayout: 850,
    });
    await http.get('/invoices/merchant/statement').set(auth(renterToken)).expect(403);
  });

  it('shows the renter their booking detail with merchant contact', async () => {
    const res = await http.get(`/bookings/${bookingId}`).set(auth(renterToken)).expect(200);
    expect(res.body.status).toBe('ACCEPTED');
    expect(res.body.merchant.phone).toBe('+919822222222');
    expect(res.body.unreadMessages).toBe(0);

    await http.get(`/bookings/${bookingId}`).set(auth(renter2Token)).expect(403);

    const payments = await http
      .get(`/payments/bookings/${bookingId}`)
      .set(auth(renterToken))
      .expect(200);
    expect(payments.body.map((p: any) => p.status).sort()).toEqual(['FAILED', 'SUCCEEDED']);
  });

  it('validates messages', async () => {
    await http
      .post(`/messages/${bookingId}`)
      .set(auth(renterToken))
      .send({ content: '   ' })
      .expect(400);
    await http
      .post(`/messages/${bookingId}`)
      .set(auth(renterToken))
      .send({ content: 'What time can I pick it up?' })
      .expect(201);
    const res = await http.get(`/bookings/${bookingId}`).set(auth(merchantToken)).expect(200);
    expect(res.body.unreadMessages).toBe(1);
  });

  it('keeps a car with bookings from being deleted', async () => {
    await http.delete(`/vehicles/${vehicleId}`).set(auth(merchantToken)).expect(409);
    expect(await prisma.booking.count({ where: { vehicleId } })).toBeGreaterThan(0);
  });

  it('blocks account deletion while a booking is active, then refunds on cancel and deletes', async () => {
    await http.delete('/users/me').set(auth(renterToken)).expect(409);

    const cancelled = await http
      .patch(`/bookings/${bookingId}/cancel`)
      .set(auth(renterToken))
      .expect(200);
    expect(cancelled.body.status).toBe('CANCELLED');
    expect(cancelled.body.paymentStatus).toBe('REFUNDED');
    const invoice = await prisma.invoice.findUnique({ where: { bookingId } });
    expect(invoice.status).toBe('CANCELLED');

    await http.delete('/users/me').set(auth(renterToken)).expect(200);
    await http.get('/users/me').set(auth(renterToken)).expect(401);
    // The merchant keeps the booking record, without the renter link.
    const kept = await prisma.booking.findUnique({ where: { id: bookingId } });
    expect(kept.renterId).toBeNull();
  });

  it('releases an unpaid booking after its payment window', async () => {
    const created = await http
      .post('/bookings')
      .set(auth(renter2Token))
      .send({ vehicleId, startDate: at(20), endDate: at(21) })
      .expect(201);
    await prisma.booking.update({
      where: { id: created.body.id },
      data: { paymentDueAt: new Date(Date.now() - 1000) },
    });

    const { BookingExpiryService } = await import('../src/booking-expiry/booking-expiry.service');
    await app.get(BookingExpiryService).processExpiredBookings();

    const after = await prisma.booking.findUnique({ where: { id: created.body.id } });
    expect(after.status).toBe('CANCELLED');
    await http
      .post(`/payments/bookings/${created.body.id}/order`)
      .set(auth(renter2Token))
      .expect(409);
  });

  it('rate-limits OTP sends', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      const res = await http
        .post('/auth/send-otp')
        .send({ phone: '+919855555555', role: 'RENTER' });
      statuses.push(res.status);
    }
    expect(statuses).toContain(429);
  });

  it('survives two refreshes of the same token at the same moment', async () => {
    const res = await http
      .post('/auth/verify-otp')
      .send({ phone: '+919866666666', otp: '123456', role: 'RENTER' })
      .expect(200);
    const { refreshToken } = res.body;

    const [a, b] = await Promise.all([
      http.post('/auth/refresh').send({ refreshToken }),
      http.post('/auth/refresh').send({ refreshToken }),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.refreshToken).not.toBe(b.body.refreshToken);

    // Both new sessions work.
    await http.get('/users/me').set(auth(a.body.accessToken)).expect(200);
    await http.post('/auth/refresh').send({ refreshToken: b.body.refreshToken }).expect(200);

    // Once the grace period has passed the old token is dead.
    await prisma.refreshToken.update({
      where: { token: refreshToken },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await http.post('/auth/refresh').send({ refreshToken }).expect(401);
  });

  it('lets a renter without a verified licence book only low-speed EVs', async () => {
    const scooter = {
      make: 'Breeze',
      model: 'Lite',
      year: 2025,
      color: 'White',
      pricePerHour: 40,
      pricePerDay: 349,
      seats: 1,
      fuelType: 'Electric',
      transmission: 'Automatic',
      vehicleKind: 'TWO_WHEELER',
      registrationType: 'LOW_SPEED_EV',
      helmetIncluded: true,
    };
    await http
      .post('/vehicles')
      .set(auth(merchantToken))
      .send({ ...scooter, licensePlate: 'MH12ZZ0001' })
      .expect(400);
    await http
      .post('/vehicles')
      .set(auth(merchantToken))
      .send({ ...scooter, helmetIncluded: undefined })
      .expect(400);
    const created = await http.post('/vehicles').set(auth(merchantToken)).send(scooter).expect(201);
    expect(created.body.licensePlate).toBeNull();
    expect(created.body.requiresLicence).toBe(false);

    const lowSpeed = await http
      .get('/vehicles')
      .query({ registrationType: 'LOW_SPEED_EV' })
      .expect(200);
    expect(lowSpeed.body.map((v: any) => v.id)).toEqual([created.body.id]);
    expect(lowSpeed.body[0].helmetIncluded).toBe(true);

    const nearby = await http
      .get('/vehicles')
      .query({ registrationType: 'LOW_SPEED_EV', latitude: 18.52, longitude: 73.85, radiusKm: 10 })
      .expect(200);
    expect(nearby.body.map((v: any) => v.id)).toEqual([created.body.id]);

    const unverified = await login('+919855555555', 'RENTER');
    const blocked = await http
      .post('/bookings')
      .set(auth(unverified.token))
      .send({ vehicleId, startDate: at(30), endDate: at(31) })
      .expect(403);
    expect(blocked.body.message).toContain('Verify your driving licence');

    const ok = await http
      .post('/bookings')
      .set(auth(unverified.token))
      .send({ vehicleId: created.body.id, startDate: at(30), endDate: at(31) })
      .expect(201);
    expect(ok.body.vehicle.registrationType).toBe('LOW_SPEED_EV');

    // The type is frozen while that booking is upcoming.
    await http
      .patch(`/vehicles/${created.body.id}`)
      .set(auth(merchantToken))
      .send({ registrationType: 'REGISTERED', licensePlate: 'MH12ZZ0002' })
      .expect(409);
  });

  it('health check reports the database', async () => {
    const res = await http.get('/health').expect(200);
    expect(res.body.database).toBe('up');
  });
});
