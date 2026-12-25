# Merchant portal API guide

What the merchant web portal needs from this backend, beyond what is shared
with the renter app (see `RENTER_API.md` for sign-in, prices, invoices and the
statement). Full schemas are in Swagger at `/api`.

## Calling the API from the portal's server

The portal's server calls the API on behalf of every merchant, so the API sees
one address for all of them. Rate limits are counted like this:

| What | Limit | Counted per |
| --- | --- | --- |
| All routes | 120 per minute (`RATE_LIMIT_PER_MINUTE`) | client IP |
| `POST /auth/send-otp` | 5 per 10 min | phone number |
| | 30 per 10 min | client IP |
| `POST /auth/verify-otp` | 10 per 10 min (and 3 tries per code) | phone number |
| | 60 per 10 min | client IP |
| `POST /auth/refresh` | 10 per minute | refresh token |
| | 120 per minute | client IP |

A 429 carries `Retry-After` (seconds) for the limit that was hit
(`Retry-After-subject` for the per-phone/per-token one).

So that one merchant's traffic doesn't use up the per-IP budget of all the
others, the portal's server should send, on **every** request:

```
X-Routrip-Proxy-Key: <TRUSTED_PROXY_KEY>
X-Routrip-Client-Ip: <the merchant's own IP, one address, no list>
```

- `TRUSTED_PROXY_KEY` is a shared secret: the same random value (32+
  characters) in the API's environment (Render generates it, see
  `render.yaml`) and in the portal's server environment. Never send it to the
  browser.
- Without a matching key the API ignores `X-Routrip-Client-Ip` and uses the
  connecting address, so nobody else can choose their own rate-limit bucket.
  Plain `X-Forwarded-For` from the portal is not used for this.
- A value that isn't a single valid IPv4/IPv6 address is ignored.

## Deleting a merchant account (admin review)

Merchants don't delete their account directly: they send a request and an
admin approves or rejects it with a note. `DELETE /users/me` returns **403**
for merchants (it still deletes renter accounts at once).

### Merchant side (merchant token)

| Call | Result |
| --- | --- |
| `POST /users/me/deletion-request` `{ reason?: "up to 1000 chars" }` | 201 → request. **409** if one is already waiting |
| `GET /users/me/deletion-request` | Latest request, or empty body if none |
| `DELETE /users/me/deletion-request` | Withdraws the waiting request → request with `status: WITHDRAWN`. **404** if none is waiting |

Request shape:

```json
{
  "id": "uuid",
  "status": "PENDING | APPROVED | REJECTED | WITHDRAWN",
  "reason": "merchant's reason or null",
  "reviewNote": "admin's reason or feedback, or null until decided",
  "createdAt": "…",
  "reviewedAt": "… or null",
  "blockingBookings": 0
}
```

- `blockingBookings` counts bookings the merchant must still reject,
  complete or cancel (pending, accepted, or waiting for a refund). An admin
  can't approve while it's above 0, so show it with the request.
- After a rejection the merchant can send a new request.
- After approval the merchant's tokens stop working (401), so the portal
  should sign them out. They also get an email with the admin's note
  (rejections are emailed too).

### Admin side (admin token)

| Call | Result |
| --- | --- |
| `GET /admin/deletion-requests?status=PENDING&page=&pageSize=&search=` | `{ items, total, page, pageSize }`; each item has the request, `user` (names, business, phone, email, `_count` of vehicles and bookings), `reviewedBy` and `blockingBookings` |
| `GET /admin/deletion-requests/:id` | One request, same shape |
| `PATCH /admin/deletion-requests/:id/approve` `{ note }` | Closes the account → request `APPROVED`. **409** while `blockingBookings` > 0, or if already decided |
| `PATCH /admin/deletion-requests/:id/reject` `{ note }` | Keeps the account → request `REJECTED`. **409** if already decided |

`note` (1-1000 chars) is required for both and is emailed to the merchant.

### What approval does

- The merchant is signed out everywhere.
- Name, phone, email, address, GSTIN and KYC are erased. The phone number is
  free, so signing in with it again creates a brand-new, empty account.
- Unpaid requests (which the merchant never saw) are released; a checkout
  that finishes afterwards is refunded automatically.
- Cars with no bookings are deleted. Cars with past bookings are taken off
  the listing (gone from search and `GET /vehicles/:id`), and their number
  plate is freed so the same car can be listed again.
- The merchant's own chat messages are deleted.
- Past bookings and tax invoices are kept for the renters' history and for
  GST record-keeping. Invoices keep their own copy of the seller details.
  Renters see the merchant as `businessName: "Deleted merchant"` with
  `merchant.deletedAt` set and `merchant.phone: null`, and can no longer
  message them.
- Earnings already owed to the merchant aren't settled by this; there is no
  payout system yet, so settle those by hand before approving.

## Cancelling an accepted online booking

`PATCH /bookings/:id/merchant-cancel` `{ reason: "1-500 chars" }` → the booking
(with `priceBreakup`), now `status: CANCELLED`.

- Only for `ONLINE` bookings in `ACCEPTED` and **before the trip starts**.
  - Pending request → use `PATCH /bookings/:id/reject`.
  - Walk-in booking → `PATCH /bookings/:id/offline/cancel`.
  - Trip already started → `PATCH /bookings/:id/complete`.
  These cases return 400 with a message saying which to use.
- The renter is refunded in full (`paymentStatus` → `REFUNDED`, or
  `REFUND_PENDING` if the gateway is slow), the invoice becomes `CANCELLED`,
  and the booking drops out of `GET /bookings/merchant/stats` earnings and the
  statement.
- `cancellationReason` is `"Cancelled by merchant: <reason>"`. The renter gets
  an email with the reason (and a WhatsApp message if
  `WHATSAPP_TMPL_BOOKING_CANCELLED_BY_MERCHANT_RENTER` names an approved
  template with parameters: first name, vehicle, start date, end date).
- 409 means the booking changed meanwhile (for example the renter cancelled
  first); reload it.

## Listing types: car or two-wheeler, registered or low-speed EV

`POST /vehicles` and `PATCH /vehicles/:id` take three optional fields:

| Field | Values | Default |
|---|---|---|
| `vehicleKind` | `CAR`, `TWO_WHEELER` | `CAR` |
| `registrationType` | `REGISTERED`, `LOW_SPEED_EV` | `REGISTERED` |
| `helmetIncluded` | `true`, `false` | `null` |

Rules (400 with a plain message when broken):

- `REGISTERED` needs `licensePlate`.
- `LOW_SPEED_EV` is only for `TWO_WHEELER` with `fuelType: "Electric"`, and
  must have no `licensePlate` (send `null` or leave it out). Renters can book
  these without a verified driving licence.
- `TWO_WHEELER` needs `helmetIncluded`. For `CAR` it is always stored as `null`.
- On `PATCH`, the kind, registration type and number plate can't change while
  the vehicle has pending or accepted bookings that haven't ended (409).

Existing listings were migrated as `CAR` + `REGISTERED`. Responses include
`requiresLicence`.
