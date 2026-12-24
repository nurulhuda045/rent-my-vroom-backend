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

## Deleting a merchant account

`DELETE /users/me` (merchant token) → `{ message }`.

- **409** while any booking the merchant can see is `PENDING` or `ACCEPTED`, or
  a refund is still `REFUND_PENDING`. The merchant must reject pending
  requests, complete or cancel accepted bookings (see below), then try again.
  The message says so in plain words.
- Unpaid requests (which the merchant never sees) are released automatically;
  a payment that arrives later is refunded.
- What happens on success:
  - The merchant is signed out everywhere; the old tokens return 401.
  - Name, phone, email, address, GSTIN and KYC are erased. The phone number is
    free, so signing in with it again creates a brand-new, empty account.
  - Cars with no bookings are deleted. Cars with past bookings are taken off
    the listing (they no longer appear in search or `GET /vehicles/:id`), and
    their number plate is freed so the same car can be listed again.
  - The merchant's own chat messages are deleted.
  - Past bookings and tax invoices are kept for the renters' history and for
    GST record-keeping. Invoices keep their own copy of the seller details.
    Renters see the merchant as `businessName: "Deleted merchant"` with
    `merchant.deletedAt` set and `merchant.phone: null`, and can no longer
    message them.
- Earnings already owed to the merchant aren't settled by this call; there is
  no payout system yet, so settle those by hand before or after.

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
