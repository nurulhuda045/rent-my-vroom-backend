/**
 * End-to-end merchant flow against a real PostgreSQL database: sign-in limits
 * for the merchant portal, merchant cancellation of a paid booking, and
 * merchant account deletion.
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
const PROXY_KEY = 'e2e-portal-proxy-key-0123456789abcdef0123';

describeE2E('Merchant flow (e2e)', () => {
  let app: INestApplication;
  let prisma: any;
  let http: any;

  let merchantToken: string;
  let adminToken: string;
  let merchantId: string;
  let renterToken: string;
  let vehicleId: string;
  let spareVehicleId: string;
  let bookingId: string;

  const day = 24 * 60 * 60 * 1000;
  const base = Math.ceil(Date.now() / 3600000) * 3600000;
  const at = (days: number) => new Date(base + days * day).toISOString();
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  const login = async (phone: string, role: string) => {
    const res = await http
      .post('/auth/verify-otp')
      .send({ phone, otp: '123456', role })
      .expect(200);
    return { token: res.body.accessToken as string, id: res.body.user.id as string };
  };

  const addCar = (token: string, licensePlate: string) =>
    http.post('/vehicles').set(auth(token)).send({
      make: 'Maruti',
      model: 'Swift',
      year: 2022,
      color: 'Red',
      licensePlate,
      pricePerHour: 100,
      pricePerDay: 500,
      seats: 5,
      fuelType: 'Petrol',
      transmission: 'Manual',
    });

  const completeMerchantProfile = (token: string) =>
    http
      .post('/auth/complete-profile/merchant')
      .set(auth(token))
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

  const bookAndPay = async () => {
    const created = await http
      .post('/bookings')
      .set(auth(renterToken))
      .send({ vehicleId, startDate: at(3), endDate: at(4) })
      .expect(201);
    const order = await http
      .post(`/payments/bookings/${created.body.id}/order`)
      .set(auth(renterToken))
      .expect(200);
    await http
      .post(`/payments/${order.body.paymentId}/verify`)
      .set(auth(renterToken))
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
      R2_ENDPOINT: 'https://test-account.r2.cloudflarestorage.com',
      R2_PUBLIC_URL: 'https://cdn.example.com',
      TEST_OTP: '123456',
      PAYMENT_PROVIDER: 'mock',
      BREVO_API_KEY: '',
      TRUSTED_PROXY_KEY: PROXY_KEY,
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

    const merchant = await login('+919822222222', 'MERCHANT');
    merchantToken = merchant.token;
    merchantId = merchant.id;
    await completeMerchantProfile(merchantToken);
    vehicleId = (await addCar(merchantToken, 'MH12AB1234').expect(201)).body.id;
    spareVehicleId = (await addCar(merchantToken, 'MH12CD5678').expect(201)).body.id;

    const renter = await login('+919833333333', 'RENTER');
    renterToken = renter.token;
    await prisma.user.update({
      where: { id: renter.id },
      data: {
        firstName: 'Ria',
        lastName: 'Renter',
        licenseStatus: 'APPROVED',
        registrationStep: 'KYC_APPROVED',
      },
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('listing and profile checks', () => {
    it('stores the state by name, and refuses a bad PIN code or a GSTIN from another state', async () => {
      const token = merchantToken;
      const me = await http.get('/users/me').set(auth(token)).expect(200);
      expect(me.body).toMatchObject({ state: 'Maharashtra', country: 'India' });
      await http.patch('/users/me').set(auth(token)).send({ postalCode: '4110' }).expect(400);
      await http.patch('/users/me').set(auth(token)).send({ state: 'Atlantis' }).expect(400);
      await http.patch('/users/me').set(auth(token)).send({ state: 'Karnataka' }).expect(400);
      await http
        .patch('/users/me')
        .set(auth(token))
        .send({ postalCode: '411 002', state: 'maharashtra' })
        .expect(200);
    });

    it('stores plates without spaces and refuses the same plate written differently', async () => {
      const token = merchantToken;
      const res = await addCar(token, 'mh 14 zz 4321').expect(201);
      expect(res.body.licensePlate).toBe('MH14ZZ4321');
      await addCar(token, 'MH-14-ZZ-4321').expect(409);
      await addCar(token, 'NOT A PLATE').expect(400);
      // Later checks count this merchant's cars.
      await http.delete(`/vehicles/${res.body.id}`).set(auth(token)).expect(200);
    });
  });

  describe('responses', () => {
    it('are gzipped for clients that accept it', async () => {
      const res = await http.get('/vehicles').set('Accept-Encoding', 'gzip').expect(200);
      expect(res.headers['content-encoding']).toBe('gzip');
      expect(res.body).toHaveLength(2);
    });

    it('filters the car list by fuel type, ignoring case', async () => {
      const petrol = await http.get('/vehicles?fuelType=PETROL&page=1&limit=20').expect(200);
      expect(petrol.body).toHaveLength(2);
      const electric = await http.get('/vehicles?fuelType=electric').expect(200);
      expect(electric.body).toHaveLength(0);
      const nearby = await http
        .get('/vehicles?fuelType=Electric&latitude=18.52&longitude=73.85&radiusKm=50')
        .expect(200);
      expect(nearby.body).toHaveLength(0);
    });
  });

  describe('sign-in limits', () => {
    it('limits code sends per phone number, not per address', async () => {
      // Many merchants signing in from one address (the portal's server).
      for (let i = 0; i < 8; i++) {
        await http
          .post('/auth/send-otp')
          .send({ phone: `+91970000000${i}`, role: 'MERCHANT' })
          .expect(200);
      }

      // One number asking again and again is stopped.
      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) {
        const res = await http
          .post('/auth/send-otp')
          .send({ phone: '+919711111111', role: 'MERCHANT' });
        statuses.push(res.status);
      }
      expect(statuses.slice(0, 5).every((s) => s === 200)).toBe(true);
      expect(statuses[5]).toBe(429);
    });

    it('still caps one address, unless the trusted portal names the real client', async () => {
      // Requests from the "portal" (same socket IP) but for different
      // merchants' own addresses each get their own per-IP budget.
      for (let i = 0; i < 35; i++) {
        await http
          .post('/auth/send-otp')
          .set('X-Routrip-Proxy-Key', PROXY_KEY)
          .set('X-Routrip-Client-Ip', `203.0.113.${i + 1}`)
          .send({ phone: `+9196000000${String(i).padStart(2, '0')}`, role: 'MERCHANT' })
          .expect(200);
      }

      // Without the key the forwarded address is ignored, and one address
      // runs into the per-IP cap (30 per 10 minutes; 14 already used above).
      const statuses: number[] = [];
      for (let i = 0; i < 25; i++) {
        const res = await http
          .post('/auth/send-otp')
          .set('X-Routrip-Client-Ip', `198.51.100.${i + 1}`)
          .send({ phone: `+9195000000${String(i).padStart(2, '0')}`, role: 'MERCHANT' });
        statuses.push(res.status);
      }
      expect(statuses).toContain(429);
      expect(statuses.filter((s) => s === 200)).toHaveLength(16);
    });
  });

  describe('merchant cancels an accepted online booking', () => {
    it('refunds the renter, cancels the invoice and drops it from earnings', async () => {
      bookingId = await bookAndPay();
      await http.patch(`/bookings/${bookingId}/accept`).set(auth(merchantToken)).expect(200);

      const statsBefore = await http
        .get('/bookings/merchant/stats')
        .set(auth(merchantToken))
        .expect(200);
      expect(statsBefore.body).toMatchObject({
        activeBookingsCount: 1,
        totalBookingsCount: 1,
        totalEarnings: 0,
        onlineServiceFee: 0,
        offlineAmountCollected: 0,
      });

      // A reason is required, and renters can't use the merchant action.
      await http
        .patch(`/bookings/${bookingId}/merchant-cancel`)
        .set(auth(merchantToken))
        .send({})
        .expect(400);
      await http
        .patch(`/bookings/${bookingId}/merchant-cancel`)
        .set(auth(renterToken))
        .send({ reason: 'x' })
        .expect(403);

      const res = await http
        .patch(`/bookings/${bookingId}/merchant-cancel`)
        .set(auth(merchantToken))
        .send({ reason: 'Car failed its service check' })
        .expect(200);
      expect(res.body.status).toBe('CANCELLED');
      expect(res.body.paymentStatus).toBe('REFUNDED');
      expect(res.body.cancellationReason).toBe(
        'Cancelled by merchant: Car failed its service check',
      );
      expect(res.body.priceBreakup.total).toBe(1000);

      const payments = await prisma.payment.findMany({ where: { bookingId } });
      expect(payments.map((p: any) => p.status)).toEqual(['REFUNDED']);
      const invoice = await prisma.invoice.findUnique({ where: { bookingId } });
      expect(invoice.status).toBe('CANCELLED');

      const statement = await http
        .get(`/invoices/merchant/statement?from=${at(0)}&to=${at(60)}`)
        .set(auth(merchantToken))
        .expect(200);
      expect(statement.body.totals.bookings).toBe(0);

      const statsAfter = await http
        .get('/bookings/merchant/stats')
        .set(auth(merchantToken))
        .expect(200);
      expect(statsAfter.body).toMatchObject({
        activeBookingsCount: 0,
        totalBookingsCount: 1,
        currentMonthEarnings: 0,
        totalEarnings: 0,
      });

      // Cancelling twice is refused.
      await http
        .patch(`/bookings/${bookingId}/merchant-cancel`)
        .set(auth(merchantToken))
        .send({ reason: 'again' })
        .expect(400);
    });

    it('refuses once the trip has started', async () => {
      const id = await bookAndPay();
      await http.patch(`/bookings/${id}/accept`).set(auth(merchantToken)).expect(200);
      await prisma.booking.update({
        where: { id },
        data: { startDate: new Date(Date.now() - 60 * 60 * 1000) },
      });
      await http
        .patch(`/bookings/${id}/merchant-cancel`)
        .set(auth(merchantToken))
        .send({ reason: 'Too late' })
        .expect(400);
      // Finish it so it doesn't block the deletion tests below.
      await http.patch(`/bookings/${id}/complete`).set(auth(merchantToken)).expect(200);
    });
  });

  describe('hour bookings, extensions and late returns', () => {
    it('extends an hourly trip after the merchant accepts and the renter pays, then charges a late return', async () => {
      // ₹500 a day, ₹100 an hour. 3 hours = ₹300.
      const start = new Date(at(5));
      const created = await http
        .post('/bookings')
        .set(auth(renterToken))
        .send({
          vehicleId,
          startDate: start.toISOString(),
          endDate: new Date(start.getTime() + 3 * 3600000).toISOString(),
          bookingMode: 'HOURLY',
          hours: 3,
        })
        .expect(201);
      expect(created.body).toMatchObject({ bookingMode: 'HOURLY', chargedHours: 3, chargedDays: 0 });
      expect(Number(created.body.totalPrice)).toBe(300);
      const id = created.body.id as string;
      const order = await http.post(`/payments/bookings/${id}/order`).set(auth(renterToken)).expect(200);
      await http
        .post(`/payments/${order.body.paymentId}/verify`)
        .set(auth(renterToken))
        .send({ providerPaymentId: `mock_${id}`, signature: 'mock_success' })
        .expect(200);
      await http.patch(`/bookings/${id}/accept`).set(auth(merchantToken)).expect(200);

      // The renter asks for 5 hours in all: 2 more hours, ₹200.
      const ext = await http
        .post(`/bookings/${id}/extensions`)
        .set(auth(renterToken))
        .send({ newEndDate: new Date(start.getTime() + 5 * 3600000).toISOString(), hours: 5 })
        .expect(201);
      expect(ext.body).toMatchObject({ status: 'PENDING_MERCHANT', hours: 5, extraAmount: 200 });
      await http
        .post(`/bookings/${id}/extensions`)
        .set(auth(renterToken))
        .send({ newEndDate: new Date(start.getTime() + 6 * 3600000).toISOString(), hours: 6 })
        .expect(409);
      // Paying before the merchant accepts is refused.
      await http
        .post(`/payments/bookings/${id}/order`)
        .set(auth(renterToken))
        .send({ extensionId: ext.body.id })
        .expect(409);

      const seen = await http.get(`/bookings/${id}`).set(auth(merchantToken)).expect(200);
      expect(seen.body.extension).toMatchObject({ id: ext.body.id, status: 'PENDING_MERCHANT' });
      expect(seen.body).toMatchObject({ bookingMode: 'HOURLY', hours: 3 });
      const accepted = await http
        .patch(`/bookings/${id}/extensions/${ext.body.id}/accept`)
        .set(auth(merchantToken))
        .expect(200);
      expect(accepted.body.status).toBe('AWAITING_PAYMENT');

      const extOrder = await http
        .post(`/payments/bookings/${id}/order`)
        .set(auth(renterToken))
        .send({ extensionId: ext.body.id })
        .expect(200);
      expect(extOrder.body.amount).toBe(200);
      await http
        .post(`/payments/${extOrder.body.paymentId}/verify`)
        .set(auth(renterToken))
        .send({ providerPaymentId: `mock_ext_${id}`, signature: 'mock_success' })
        .expect(200);

      const extended = await http.get(`/bookings/${id}`).set(auth(renterToken)).expect(200);
      expect(extended.body).toMatchObject({ chargedHours: 5, hours: 5 });
      expect(extended.body.extension.status).toBe('PAID');
      expect(Number(extended.body.totalPrice)).toBe(500);
      expect(new Date(extended.body.returnDueAt).getTime()).toBe(start.getTime() + 5 * 3600000);
      const invoice = await http.get(`/invoices/bookings/${id}`).set(auth(renterToken)).expect(200);
      expect(invoice.body.totalAmount).toBe(500);
      expect(invoice.body.extensions).toHaveLength(1);
      expect(invoice.body.extensions[0].amount).toBe(200);
      expect(invoice.body.details.duration).toBe('5 hours');

      // A further request can be declined, with a reason.
      const second = await http
        .post(`/bookings/${id}/extensions`)
        .set(auth(renterToken))
        .send({ newEndDate: new Date(start.getTime() + 8 * 3600000).toISOString(), hours: 8 })
        .expect(201);
      const declined = await http
        .patch(`/bookings/${id}/extensions/${second.body.id}/decline`)
        .set(auth(merchantToken))
        .send({ reason: 'Booked right after' })
        .expect(200);
      expect(declined.body).toMatchObject({ status: 'DECLINED', declineReason: 'Booked right after' });

      // The trip happened earlier today and is now 70 minutes overdue.
      const due = new Date(Date.now() - 70 * 60000);
      await prisma.booking.update({
        where: { id },
        data: { startDate: new Date(due.getTime() - 5 * 3600000), endDate: due },
      });
      const quote = await http.get(`/bookings/${id}/return-quote`).set(auth(merchantToken)).expect(200);
      // 70 minutes late = 2 started hours at ₹100.
      expect(quote.body).toMatchObject({ graceMinutes: 30, lateCharge: 200 });
      await http
        .patch(`/bookings/${id}/complete`)
        .set(auth(merchantToken))
        .send({ returnedAt: new Date(Date.now() + 3600000).toISOString() })
        .expect(400);
      const done = await http
        .patch(`/bookings/${id}/complete`)
        .set(auth(merchantToken))
        .send({ returnedAt: new Date().toISOString() })
        .expect(200);
      expect(done.body).toMatchObject({ status: 'COMPLETED', lateMinutes: expect.any(Number) });
      expect(Number(done.body.lateCharge)).toBe(200);
      expect(Number(done.body.totalPrice)).toBe(700);
      // The 15% fee is on the ₹500 paid online, not the ₹200 paid at the counter.
      expect(Number(done.body.commissionAmount)).toBe(75);
      expect(Number(done.body.merchantPayout)).toBe(625);
      const finalInvoice = await http.get(`/invoices/bookings/${id}`).set(auth(renterToken)).expect(200);
      expect(finalInvoice.body.totalAmount).toBe(700);
      expect(finalInvoice.body.lateReturn).toMatchObject({ amount: 200 });
      const html = await http.get(`/invoices/bookings/${id}/html`).set(auth(merchantToken)).expect(200);
      expect(html.text).toContain('Late return');
      expect(html.text).toContain('Extension to');
    });
  });

  describe('merchant asks to delete their account, an admin decides', () => {
    let activeId: string;
    let requestId: string;

    it('does not delete a merchant at once', async () => {
      await http.delete('/users/me').set(auth(merchantToken)).expect(403);
      expect(
        await http.get('/users/me/deletion-request').set(auth(merchantToken)).expect(200),
      ).toMatchObject({ body: {} });
      await http.post('/users/me/deletion-request').set(auth(renterToken)).send({}).expect(403);
    });

    it('lets the merchant request, withdraw and request again', async () => {
      const first = await http
        .post('/users/me/deletion-request')
        .set(auth(merchantToken))
        .send({ reason: 'Trying it out' })
        .expect(201);
      expect(first.body).toMatchObject({ status: 'PENDING', reason: 'Trying it out' });
      await http.post('/users/me/deletion-request').set(auth(merchantToken)).send({}).expect(409);

      const withdrawn = await http
        .delete('/users/me/deletion-request')
        .set(auth(merchantToken))
        .expect(200);
      expect(withdrawn.body.status).toBe('WITHDRAWN');
      await http.delete('/users/me/deletion-request').set(auth(merchantToken)).expect(404);
    });

    it('lets an admin reject with feedback, and the account stays', async () => {
      const req = await http
        .post('/users/me/deletion-request')
        .set(auth(merchantToken))
        .send({})
        .expect(201);

      // Only admins review, and a note is required.
      await http
        .patch(`/admin/deletion-requests/${req.body.id}/reject`)
        .set(auth(merchantToken))
        .send({ note: 'x' })
        .expect(403);
      await http
        .patch(`/admin/deletion-requests/${req.body.id}/reject`)
        .set(auth(adminToken))
        .send({})
        .expect(400);

      const rejected = await http
        .patch(`/admin/deletion-requests/${req.body.id}/reject`)
        .set(auth(adminToken))
        .send({ note: 'Please settle your December payout first' })
        .expect(200);
      expect(rejected.body).toMatchObject({
        status: 'REJECTED',
        reviewNote: 'Please settle your December payout first',
      });
      expect(rejected.body.reviewedAt).toBeTruthy();

      const mine = await http
        .get('/users/me/deletion-request')
        .set(auth(merchantToken))
        .expect(200);
      expect(mine.body.reviewNote).toBe('Please settle your December payout first');
      await http.get('/users/me').set(auth(merchantToken)).expect(200);

      // A decided request can't be decided again.
      await http
        .patch(`/admin/deletion-requests/${req.body.id}/approve`)
        .set(auth(adminToken))
        .send({ note: 'ok' })
        .expect(409);
    });

    it('refuses approval while a booking is accepted', async () => {
      activeId = await bookAndPay();
      await http.patch(`/bookings/${activeId}/accept`).set(auth(merchantToken)).expect(200);

      const req = await http
        .post('/users/me/deletion-request')
        .set(auth(merchantToken))
        .send({ reason: 'Closing the business' })
        .expect(201);
      requestId = req.body.id;
      expect(req.body.blockingBookings).toBe(1);

      const list = await http
        .get('/admin/deletion-requests?status=PENDING')
        .set(auth(adminToken))
        .expect(200);
      expect(list.body.total).toBe(1);
      expect(list.body.items[0]).toMatchObject({
        id: requestId,
        blockingBookings: 1,
        user: { businessName: 'Pune Wheels' },
      });

      await http
        .patch(`/admin/deletion-requests/${requestId}/approve`)
        .set(auth(adminToken))
        .send({ note: 'Approved' })
        .expect(409);
      // Nothing changed, and the request is still waiting.
      const me = await prisma.user.findUnique({ where: { id: merchantId } });
      expect(me.deletedAt).toBeNull();
      expect(me.phone).toBe('+919822222222');
      const still = await prisma.accountDeletionRequest.findUnique({ where: { id: requestId } });
      expect(still.status).toBe('PENDING');
    });

    it('closes the account on approval and keeps renters’ trips and invoices', async () => {
      await http
        .patch(`/bookings/${activeId}/merchant-cancel`)
        .set(auth(merchantToken))
        .send({ reason: 'Closing the business' })
        .expect(200);

      // An unpaid request the merchant never saw doesn't block deletion.
      const unpaid = await http
        .post('/bookings')
        .set(auth(renterToken))
        .send({ vehicleId, startDate: at(40), endDate: at(41) })
        .expect(201);
      const openOrder = await http
        .post(`/payments/bookings/${unpaid.body.id}/order`)
        .set(auth(renterToken))
        .expect(200);

      const approved = await http
        .patch(`/admin/deletion-requests/${requestId}/approve`)
        .set(auth(adminToken))
        .send({ note: 'All bookings settled, account closed as asked' })
        .expect(200);
      expect(approved.body).toMatchObject({
        status: 'APPROVED',
        reviewNote: 'All bookings settled, account closed as asked',
        blockingBookings: 0,
      });

      // Signed out everywhere.
      await http.get('/users/me').set(auth(merchantToken)).expect(401);

      const after = await prisma.booking.findUnique({ where: { id: unpaid.body.id } });
      expect(after.status).toBe('CANCELLED');
      await http
        .post(`/payments/bookings/${unpaid.body.id}/order`)
        .set(auth(renterToken))
        .expect(409);

      // A checkout that was already open when the account closed still
      // completes verification, and the money goes back.
      const lateVerify = await http
        .post(`/payments/${openOrder.body.paymentId}/verify`)
        .set(auth(renterToken))
        .send({ providerPaymentId: 'mock_late', signature: 'mock_success' })
        .expect(409);
      expect(lateVerify.body).toBeDefined();
      const late = await prisma.payment.findUnique({ where: { id: openOrder.body.paymentId } });
      expect(late.status).toBe('REFUNDED');

      // Personal details erased, row kept.
      const me = await prisma.user.findUnique({ where: { id: merchantId } });
      expect(me.deletedAt).toBeTruthy();
      expect(me.phone).toBe(`deleted:${merchantId}`);
      expect(me.email).toBeNull();
      expect(me.addressLine1).toBeNull();

      // Cars: the one with history is kept off the listing, the spare is gone.
      expect(await prisma.vehicle.findUnique({ where: { id: spareVehicleId } })).toBeNull();
      const kept = await prisma.vehicle.findUnique({ where: { id: vehicleId } });
      expect(kept.isAvailable).toBe(false);
      const list = await http.get('/vehicles?isAvailable=false').expect(200);
      expect(list.body.find((v: any) => v.id === vehicleId)).toBeUndefined();
      await http.get(`/vehicles/${vehicleId}`).expect(404);

      // The renter still sees their past trip and its invoice.
      const trip = await http.get(`/bookings/${bookingId}`).set(auth(renterToken)).expect(200);
      expect(trip.body.merchant.businessName).toBe('Deleted merchant');
      expect(trip.body.merchant.phone).toBeNull();
      await http
        .post(`/messages/${bookingId}`)
        .set(auth(renterToken))
        .send({ content: 'Hello?' })
        .expect(400);
      const invoice = await http
        .get(`/invoices/bookings/${bookingId}`)
        .set(auth(renterToken))
        .expect(200);
      expect(invoice.body.seller.businessName).toBe('Pune Wheels');
    });

    it('lets the same number sign up again and list the same car', async () => {
      const again = await login('+919822222222', 'MERCHANT');
      expect(again.id).not.toBe(merchantId);
      await completeMerchantProfile(again.token);
      await addCar(again.token, 'MH12AB1234').expect(201);
    });
  });
});
