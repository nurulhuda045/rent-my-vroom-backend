# Renter app API guide

What the renter mobile app needs from this backend. Full request/response
schemas are in Swagger at `/api` (enabled outside production, or with
`SWAGGER_ENABLED=true`). All authenticated calls send
`Authorization: Bearer <accessToken>`.

## Sign-in and onboarding

| Step | Call |
| --- | --- |
| Send code | `POST /auth/send-otp` `{ phone: "+91…", role: "RENTER" }` — 5 per 10 min per phone number, 30 per IP |
| Verify code | `POST /auth/verify-otp` `{ phone, otp: "6 digits", role: "RENTER" }` → `{ user, accessToken, refreshToken }` — 10 per 10 min per phone number, 60 per IP |
| Refresh | `POST /auth/refresh` `{ refreshToken }` (send only this field) → new pair; the old refresh token stops working. 10 per minute per token |
| Profile | `POST /auth/complete-profile/renter` `{ firstName, lastName, email? }` → 201 |
| Upload URL | `POST /uploads/presign` `{ fileName, contentType, fileType }` → `{ uploadUrl, key, publicUrl }`; then `PUT` the file to `uploadUrl` with the same `Content-Type` |
| KYC | `POST /auth/submit-kyc` `{ licenseNumber, licenseImageKey, holderPhotoKey, licenseExpiryDate: "YYYY-MM-DD" }` → 201 |
| Where am I? | `GET /auth/registration-status` → `{ user, nextStep }` |

- `fileType`: `license` (jpeg/png/webp/heic/heif/pdf), `holder-photo` (images),
  `vehicle-image` (images). Other content types are refused.
- KYC keys must be ones this user got from `/uploads/presign`; the licence must
  not be expired. Resubmitting after a rejection resets `licenseStatus` to
  `PENDING` and `nextStep` to `waiting_for_kyc_approval`.
- `nextStep` values: `complete_profile`, `submit_kyc`,
  `waiting_for_kyc_approval`, `registration_complete`.
- Read status from `/auth/registration-status` or `/users/me`, **not** from the
  JWT claims: the token's `registrationStep` is a snapshot from when it was
  issued (up to 15 minutes old). After KYC approval, either call one of these
  endpoints or refresh the token.

## Profile and account

- `GET /users/me`, `PATCH /users/me` (names, email, address; phone can't be changed here).
- `DELETE /users/me` — permanently deletes a renter account. 409 while the
  renter has a PENDING or ACCEPTED booking.

## Finding a car

`GET /vehicles` (public). Query: `startDate`, `endDate` (ISO), `latitude` +
`longitude` + `radiusKm` (together), `isAvailable` (defaults to `true`),
`page` + `limit` (optional; without them the full list is returned). Each
vehicle has `merchant: { id, firstName, businessName, city, state, country,
latitude, longitude }` and, for radius searches, `distanceKm`.

`GET /vehicles/:id` adds `bookings: [{ startDate, endDate }]` — upcoming busy
windows to grey out in a date picker.

### Vehicle types and helmets

Every vehicle has:

- `vehicleKind`: `CAR` or `TWO_WHEELER`.
- `registrationType`: `REGISTERED` (has a number plate) or `LOW_SPEED_EV`
  (electric two-wheeler up to 25 km/h, no number plate; `licensePlate` is null).
- `requiresLicence`: `false` only for `LOW_SPEED_EV`.
- `helmetIncluded`: `true`/`false` for two-wheelers, `null` for cars (show
  nothing for cars).

Filter with `registrationType=LOW_SPEED_EV` (or `REGISTERED`),
`vehicleKind=TWO_WHEELER` (or `CAR`) and `fuelType=Electric` (any fuel type,
matched without regard to case). All three combine with each other, with dates,
with radius searches and with `page`/`limit`, e.g.
`GET /vehicles?fuelType=Electric&vehicleKind=TWO_WHEELER&page=1&limit=20`.

Reviews: `GET /reviews/merchant/:merchantId`.

## Prices, taxes and fees

Listed prices are **tax-inclusive**: the renter pays exactly the merchant's
price. A booking is either **by the day** or **by the hour**, never mixed
(`bookingMode`: `DAILY` or `HOURLY`; no mode = `DAILY`):
- `DAILY`: calendar days from the pick-up date to the return date, both counted
  (India time), at `pricePerDay`; due back by 11:59 PM on the last day. Pick up
  Sat 10 AM, return by Mon 11:59 PM = 3 days.
- `HOURLY`: 1 to 23 whole hours (`hours`) at `pricePerHour`, only for vehicles
  with an hourly price; due back at pick-up + hours.
The server recomputes `endDate` (the return due time) from these. The total is shown split
into base charge + taxes. The platform's 15% service fee is taken from the
merchant's side, calculated on the full amount the renter pays (₹500 booking →
₹75 fee, ₹425 to the merchant), and never added for the renter.

Quote before booking: `GET /bookings/quote?vehicleId=&startDate=&endDate=&bookingMode=&hours=` →

```json
{
  "vehicleId": "…", "startDate": "…", "endDate": "…",
  "bookingMode": "DAILY", "days": 1, "hours": 0, "pricePerDay": 500, "pricePerHour": 80, "available": true,
  "priceBreakup": {
    "currency": "INR", "total": 500, "baseAmount": 423.73,
    "taxRatePercent": 18, "taxAmount": 76.27,
    "taxes": [
      { "name": "CGST", "ratePercent": 9, "amount": 38.14 },
      { "name": "SGST", "ratePercent": 9, "amount": 38.13 }
    ]
  }
}
```

The same `priceBreakup` object is on `POST /bookings`, `GET /bookings/:id` and
each item of `GET /bookings/renter`. Show the renter `taxes[]` lines and
`total`; they always add up exactly. The rate (default 18%, CGST+SGST) is an
admin setting and is frozen on each booking when it's made.

Bookings also carry `commissionRatePercent`, `commissionAmount` and
`merchantPayout` (merchant-facing; the renter app can ignore them).

## Booking and paying

Online bookings must be paid to be confirmed.

0. Licence rule: a renter whose `licenseStatus` isn't `APPROVED` can book only
   vehicles with `requiresLicence: false`. Anything else returns **403**
   "Verify your driving licence to book vehicles with a number plate. Low-speed
   EVs don't need one." The licence-expiry check also applies only to vehicles
   that require a licence.
1. `POST /bookings` `{ vehicleId, startDate, endDate, renterNotes? }` → booking
   with `status: PENDING`, `paymentStatus: UNPAID`, `paymentDueAt`
   (15 minutes; `PAYMENT_WINDOW_MINUTES`). The merchant can't see it yet.
2. `POST /payments/bookings/:bookingId/order` → `{ paymentId, provider, orderId,
   amount, currency, paymentDueAt, clientParams }`. Calling again before paying
   returns the same open order.
3. Run the gateway checkout with `clientParams`. With the mock gateway there's
   no checkout: go straight to step 4.
4. `POST /payments/:paymentId/verify` `{ providerPaymentId, signature }`.
   Mock gateway: `signature: "mock_success"` succeeds, anything else fails.
   - 200 → `{ status: "SUCCEEDED", booking: { status, paymentStatus: "PAID", responseDeadline } }`.
     The merchant is notified and must answer by `responseDeadline`
     (1 hour for same-day trips, else 24 hours).
   - 400 → payment failed; start again at step 2 (a new order is created).
   - 409 → the booking expired or was cancelled meanwhile; any money taken is refunded.
5. `GET /bookings/:id` to follow it; `GET /bookings/renter` for the list.
   `GET /payments/bookings/:bookingId` lists payment attempts.

| `status` | `paymentStatus` | Meaning for the renter |
| --- | --- | --- |
| PENDING | UNPAID | Waiting for your payment (until `paymentDueAt`) |
| PENDING | PAID | Paid, waiting for the merchant (until `responseDeadline`) |
| ACCEPTED | PAID | Confirmed |
| REJECTED | REFUNDED / REFUND_PENDING | Merchant declined; refunded |
| CANCELLED | null/UNPAID | Released — not paid in time, or you withdrew it |
| CANCELLED | REFUNDED / REFUND_PENDING | Cancelled after paying (by you, by the merchant, or the merchant didn't answer); refunded |
| COMPLETED | PAID | Trip finished — you can review it |

`cancellationReason` says why a booking was cancelled. A merchant can cancel a
confirmed booking before the trip starts; it then reads
`"Cancelled by merchant: <their reason>"` and the renter is refunded in full.

- Cancel: `PATCH /bookings/:id/cancel`. An unpaid request can be withdrawn any
  time; a paid one only until the cancellation window before the start
  (default 4 hours). Paid bookings are refunded.
- Two renters can't hold the same car for overlapping dates; the second gets 400.
- 409 on accept/cancel means someone else changed the booking first — refresh.

## Invoices

Issued automatically when a booking is paid, in the merchant's name (with the
merchant's GSTIN if set), numbered `RTP/<financial year>/<6 digits>`, e.g.
`RTP/2026-27/000001`. A refund marks it `CANCELLED`.

- `GET /invoices/bookings/:bookingId` (renter or merchant; 404 until paid) →
  `{ id, number, status: ISSUED|CANCELLED, bookingId, issuedAt, cancelledAt,
  currency, seller: { name, businessName, gstNumber, address, phone, email },
  buyer: { name, phone, email }, details: { description, vehicle, startDate,
  endDate, days, hours, duration, paymentRef, paymentProvider }, baseAmount, taxRatePercent,
  taxes: [{ name, ratePercent, amount }], taxAmount, totalAmount }`
- `GET /invoices/bookings/:bookingId/html` → printable page (open in a web
  view with the auth header, or print/share as PDF).
- Merchants: `GET /invoices/merchant/statement?from=&to=` → `{ bookings: [{
  bookingId, invoiceNumber, status, startDate, endDate, vehicle, total,
  baseAmount, taxAmount, commissionRatePercent, commissionAmount,
  merchantPayout }], totals: { bookings, total, baseAmount, taxAmount,
  commissionAmount, merchantPayout } }`. Merchants set their GSTIN with
  `PATCH /users/me { gstNumber }`.

## After booking

- `GET /bookings/:id` → booking with `vehicle`, `merchant` (name, business,
  phone, email, address, coordinates, `deletedAt`), `review`, `unreadMessages`.
- If the merchant has closed their account, `merchant.deletedAt` is set,
  `merchant.businessName` is `"Deleted merchant"`, `merchant.phone` is `null`
  and other contact fields are empty: hide call/chat buttons. The trip and its
  invoice stay available. Sending a message returns 400.
- Messages: `POST /messages/:bookingId` `{ content }` (1–2000 chars),
  `GET /messages/:bookingId` (marks received messages read).
- Review a COMPLETED booking: `POST /reviews` `{ bookingId, rating: 1-5, comment? }`.

## Plugging in a real payment gateway

Implement `PaymentGateway` (`src/payments/gateways/payment-gateway.interface.ts`):
`createOrder`, `verifyPayment` (e.g. Razorpay's HMAC-SHA256 of
`order_id|payment_id` with the key secret) and `refund`. Register it in
`payment-gateway.provider.ts` and set `PAYMENT_PROVIDER`. Production refuses
to start on the mock gateway unless `PAYMENT_ALLOW_MOCK=true`. A gateway
webhook (for payments that complete after the app is closed) is not built yet.

## Late return and extensions

- Bookings carry `bookingMode`, `chargedDays`, `chargedHours`, `hours`
  (hourly), `unitPrice`, `returnDueAt` (= `endDate`), `returnedAt`,
  `lateMinutes`, `lateCharge` and `extension` (the latest request:
  `{ id, status, newEndDate, days, hours, extraAmount, paymentDueAt,
  declineReason, createdAt, decidedAt, paidAt }`, status `PENDING_MERCHANT`,
  `AWAITING_PAYMENT`, `PAID`, `DECLINED` or `EXPIRED`).
- **Late return**: when the merchant marks the booking returned
  (`PATCH /bookings/:id/complete { returnedAt? }`), 30 minutes of grace,
  then each started hour at the hourly price with each 24 hours capped at
  the day price (no hourly price: each started day at the day price). Paid at
  the counter; added to `totalPrice` and the invoice (`lateReturn`), with no
  platform fee on it. Merchants can preview it:
  `GET /bookings/:id/return-quote?returnedAt=`.
- **Extension**: `POST /bookings/:id/extensions { newEndDate, hours? }`
  (renter; confirmed online booking, before the return time, one open
  request, vehicle free). The merchant accepts or declines
  (`PATCH /bookings/:id/extensions/:extensionId/accept|decline { reason? }`).
  On accept the renter pays the difference within the payment window:
  `POST /payments/bookings/:bookingId/order { extensionId }` then
  `POST /payments/:paymentId/verify`. Once paid the return time moves and the
  invoice gets an `extensions` line. Unpaid or unanswered requests expire.
