# Routrip API

The backend for **Routrip**, a vehicle rental marketplace for India. Renters
find and book cars and two-wheelers from local rental businesses
(merchants); merchants list their fleet and manage bookings; admins verify
licences and run the platform. This NestJS service is the single source of
truth for all three apps.

[![CI](https://github.com/nurulhuda045/rent-my-vroom-backend/actions/workflows/ci.yml/badge.svg)](https://github.com/nurulhuda045/rent-my-vroom-backend/actions/workflows/ci.yml)

## Contents

- [The Routrip platform](#the-routrip-platform)
- [Features](#features)
- [Tech stack](#tech-stack)
- [Architecture](#architecture)
- [Getting started](#getting-started)
- [Environment variables](#environment-variables)
- [Scripts](#scripts)
- [Testing](#testing)
- [Deployment](#deployment)
- [API overview](#api-overview)
- [Project structure](#project-structure)
- [Contributing](#contributing)

## The Routrip platform

| Repository | What it is | Used by |
| --- | --- | --- |
| **rent-my-vroom-backend** (this repo) | REST API, database, background jobs | All apps |
| [renter-app](https://github.com/nurulhuda045/renter-app) | Expo (React Native) app for Android and iOS | Renters |
| [merchant-web](https://github.com/nurulhuda045/merchant-web) | Next.js progressive web app | Merchants (rental businesses) |
| [admin-dashboard](https://github.com/nurulhuda045/admin-dashboard) | Vite + React single-page app | Routrip admins |

## Features

**Sign-in and accounts**
- Phone number sign-in with one-time codes sent over WhatsApp; JWT access tokens with rotating refresh tokens.
- Three roles (`RENTER`, `MERCHANT`, `ADMIN`). Signed-in routes check the JWT and, where a route is limited to a role, the role. Vehicle search and details and a merchant's reviews are public.
- Step-by-step registration: phone verified → profile completed → KYC submitted → KYC approved.
- Renters can delete their own account. Merchants send a deletion request that an admin approves or rejects with a note; approval is blocked while the merchant has open bookings.

**KYC and licence checks**
- Renters upload a driving licence photo and a selfie (uploaded straight to Cloudflare R2 with presigned URLs).
- Admins approve or reject with a reason. An expired licence can't be submitted or approved, and a rejected renter can resubmit, which puts them back under review.

**Vehicles**
- Merchants list **cars** and **two-wheelers**. A two-wheeler is either a **Registered** vehicle (number plate, licence required) or a **Low-speed EV** (no number plate, no licence needed).
- Two-wheelers record whether a **helmet** is included.
- The type or number plate can't change while a vehicle has upcoming bookings, and a vehicle that has bookings can't be deleted.

**Bookings and payments**
- Price quotes before booking, overlap checks that prevent double bookings, and a free-cancellation window set by admins.
- Online bookings are paid first (renter has `PAYMENT_WINDOW_MINUTES`, default 15), then the merchant accepts or rejects; a reject or cancel refunds the payment.
- Merchants can also record **walk-in** bookings and mark them paid.
- A background job runs every minute and releases unpaid or unanswered bookings.
- Payments go through a gateway adapter. Today only the **mock** gateway exists, so **no real money moves**; see [docs/RENTER_API.md](docs/RENTER_API.md#plugging-in-a-real-payment-gateway) for plugging in a real one.

**Pricing, GST and invoices**
- Listed prices are tax-inclusive. Every booking carries a `priceBreakup` (base amount + GST lines); the default is 18% split as CGST + SGST, configurable to IGST or a single tax.
- The Routrip platform fee (default 15%) is taken from the merchant's side on the full amount the renter pays, and stored as `commissionAmount` and `merchantPayout`.
- Tax invoices are numbered per financial year (for example `RTP/2026-27/000001`), available as JSON and printable HTML, plus a merchant statement.
- Tax rate, split, fee and cancellation window are admin settings (`/system-config`) that change without a deploy. Tax and fee rates are frozen on each booking when it's made; the cancellation window in force when the renter cancels is the one that applies.

**Messaging, reviews and notifications**
- Chat between renter and merchant on each booking.
- Reviews and ratings after a completed trip.
- Email notifications through Brevo, and optional WhatsApp template messages, for KYC results and booking events.

**Production hardening**
- Rate limits per IP, per phone number and per refresh token (stricter on sign-in routes).
- Production refuses to start with weak or matching JWT secrets, missing or non-https storage settings, a short `TRUSTED_PROXY_KEY`, or the mock gateway without an explicit opt-in. A `TEST_OTP` left set in production is ignored, with an error in the log.
- CORS restricted to `FRONTEND_URLS` in production, gzip responses, health check at `/health`, Swagger at `/api` (off in production unless enabled).

## Tech stack

| Area | Choice |
| --- | --- |
| Runtime | Node.js 22, TypeScript 5 |
| Framework | NestJS 11 (Express) |
| Database | PostgreSQL 16 via Prisma 7 (`@prisma/adapter-pg`) |
| Auth | Passport JWT, WhatsApp Business Cloud API for one-time codes |
| Storage | Cloudflare R2 (S3 API, presigned uploads) |
| Email | Brevo transactional API |
| Scheduling | `@nestjs/schedule` |
| Docs | Swagger / OpenAPI (`@nestjs/swagger`) |
| Tests | Jest, Supertest |
| Hosting | Docker on Render, Neon Postgres |

## Architecture

```mermaid
flowchart LR
  subgraph API[Routrip API - NestJS]
    direction TB
    C[Controllers + guards] --> S[Services]
    S --> J[Jobs: booking expiry, OTP cleanup]
  end
  R[Renter app<br/>Android / iOS] -->|HTTPS + JWT| API
  M[Merchant portal<br/>Next.js server routes] -->|HTTPS + JWT<br/>X-Routrip-Proxy-Key| API
  A[Admin dashboard<br/>browser] -->|HTTPS + JWT| API
  API --> DB[(PostgreSQL<br/>Neon)]
  API --> R2[(Cloudflare R2<br/>photos)]
  API --> WA[WhatsApp Cloud API<br/>sign-in codes]
  API --> BR[Brevo<br/>email]
```

Each feature is a NestJS module under `src/` (controller, service, DTOs).
Requests pass through a shared pipeline (`src/app.setup.ts`): gzip, a strict
validation pipe that rejects unknown fields, and exception filters that turn
Prisma and other errors into consistent JSON. The e2e tests use the same
pipeline.

The Prisma client is generated into `src/generated/prisma` and committed, so a
fresh clone builds without a generate step.

## Getting started

### Prerequisites

- Node.js 22 and npm
- Docker with Compose (for local Postgres and photo storage)

Run `docker compose -f docker-compose.dev.yml up -d` for Postgres and local
photo storage; the `.env.example` defaults work with it. It starts Postgres 16
on port 5432 (database `routrip`) and S3Mock, an S3-compatible stand-in for
Cloudflare R2, on port 9090 with a `routrip` bucket. Photos survive
`docker compose stop` but not `down`.

WhatsApp and Brevo keys are **not** needed for local development: sign in
with the test code, and emails are skipped without a Brevo key.

### Setup

```bash
git clone https://github.com/nurulhuda045/rent-my-vroom-backend.git
cd rent-my-vroom-backend
npm ci

# Local Postgres and photo storage
docker compose -f docker-compose.dev.yml up -d

# Configuration: the defaults match the services above.
cp .env.example .env
# Edit .env and uncomment TEST_OTP=123456 (development only)

# Apply all migrations
npx prisma migrate deploy

# Create an admin user (ADMIN_PHONE is required; use your own number)
ADMIN_PHONE=+919900000000 npm run seed

# Start with hot reload
npm run start:dev
```

The API runs on **http://localhost:4000**:

- Health check: http://localhost:4000/health → `{"status":"ok","database":"up"}`
- Swagger UI: http://localhost:4000/api

With `TEST_OTP` set, any phone number signs in with that code, for example:

```bash
curl -X POST http://localhost:4000/auth/verify-otp \
  -H 'Content-Type: application/json' \
  -d '{"phone":"+919900000000","otp":"123456","role":"ADMIN"}'
```

### Changing the database schema

Edit `prisma/schema.prisma`, then create a migration **against your local
database only**:

```bash
npx prisma migrate dev --name describe_your_change
```

`migrate dev` can't see the partial unique index
`AccountDeletionRequest_one_pending_per_user`, so a generated migration may
contain `DROP INDEX "AccountDeletionRequest_one_pending_per_user";`. Delete
that line before committing. See [docs/DEPLOY.md](docs/DEPLOY.md#database-migrations).

## Environment variables

Copy `.env.example` to `.env`. Values below are placeholders; never commit real
secrets.

### Core

| Variable | Required | Example | Description |
| --- | --- | --- | --- |
| `NODE_ENV` | yes | `development` | `production` turns on the start-up safety checks, strict CORS and secure defaults |
| `PORT` | no | `4000` | HTTP port |
| `DATABASE_URL` | yes | `postgresql://user:password@host:5432/db?sslmode=require` | PostgreSQL connection. On Neon use the **direct** (non-pooler) string |
| `JWT_SECRET` | yes | `change-me` | Access-token signing secret (long and random in production) |
| `JWT_REFRESH_SECRET` | yes | `change-me-too` | Refresh-token signing secret |
| `JWT_EXPIRATION` | no | `15m` | Access-token lifetime |
| `JWT_REFRESH_EXPIRATION` | no | `7d` | Refresh-token lifetime |
| `FRONTEND_URLS` | prod | `https://merchant.example.com,https://admin.example.com` | Allowed CORS origins (enforced only in production). The mobile app needs no entry |
| `SWAGGER_ENABLED` | no | `false` | Turn Swagger on in production |

### Rate limiting and proxies

| Variable | Required | Example | Description |
| --- | --- | --- | --- |
| `RATE_LIMIT_PER_MINUTE` | no | `120` | Requests per minute per client IP |
| `TRUST_PROXY` | prod | `1` | Number of proxy hops to trust (Render needs `1`) |
| `TRUSTED_PROXY_KEY` | prod | `<32+ random chars>` | Shared with the merchant portal so merchants are rate-limited one by one |

### Sign-in codes (OTP)

| Variable | Required | Example | Description |
| --- | --- | --- | --- |
| `WHATSAPP_ACCESS_TOKEN` | prod | `your_whatsapp_access_token` | Meta WhatsApp Cloud API token |
| `WHATSAPP_PHONE_NUMBER_ID` | prod | `your_phone_number_id` | Sending phone number id |
| `WHATSAPP_API_VERSION` | no | `v21.0` | Graph API version |
| `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | prod | `your_random_secure_token` | Verifies `GET /whatsapp/webhook` |
| `WHATSAPP_TMPL_*` | no | | Optional approved template names for booking and KYC messages (see `.env.example`) |
| `OTP_EXPIRY_MINUTES` | no | `5` | Code lifetime |
| `OTP_MAX_ATTEMPTS` | no | `3` | Tries per code |
| `OTP_RESEND_COOLDOWN_SECONDS` | no | `30` | Wait before resending |
| `TEST_OTP` | dev only | `123456` | Shared code that signs in any phone. **Ignored in production** (an error is logged) |

### Storage and email

| Variable | Required | Example | Description |
| --- | --- | --- | --- |
| `R2_ACCESS_KEY` | yes | `local` | Storage key. Production: your Cloudflare R2 API token's key |
| `R2_SECRET_KEY` | yes | `local-secret` | Storage secret. Production: the R2 token's secret |
| `R2_BUCKET_NAME` | yes | `routrip` | Bucket for photos |
| `R2_ENDPOINT` | yes | `http://localhost:9090` | S3 endpoint. Production: `https://<account-id>.r2.cloudflarestorage.com` (must be https) |
| `R2_PUBLIC_URL` | yes | `http://localhost:9090/routrip` | Public base URL for stored files. Production: `https://<public-bucket-domain>.r2.dev` (must be https) |
| `R2_FORCE_PATH_STYLE` | local only | `true` | Path-style S3 addresses (`localhost:9090/routrip/...`) for the local stand-in. Leave unset in production |

The defaults above point at the local services in `docker-compose.dev.yml`.
On an Android emulator, use `10.0.2.2` in place of `localhost` in
`R2_ENDPOINT` and `R2_PUBLIC_URL`. Production refuses a non-https
`R2_ENDPOINT` or `R2_PUBLIC_URL`, so the local values can't slip into a
deploy.
| `BREVO_API_KEY` | no | | Without it, emails are skipped |
| `EMAIL_FROM` | no | `noreply@example.com` | Sender address |
| `EMAIL_FROM_NAME` | no | `Routrip` | Sender name |

### Payments, tax and invoices

| Variable | Required | Example | Description |
| --- | --- | --- | --- |
| `PAYMENT_PROVIDER` | yes | `mock` | Gateway adapter. Only `mock` exists today |
| `PAYMENT_ALLOW_MOCK` | prod | `true` | Explicit opt-in to run the mock gateway in production |
| `PAYMENT_WINDOW_MINUTES` | no | `15` | Time a renter has to pay before the request is released |
| `BOOKING_TAX_RATE_PERCENT` | no | `18` | Default GST rate (admins can override at runtime) |
| `BOOKING_TAX_SPLIT` | no | `CGST_SGST` | `CGST_SGST`, `IGST` or `SINGLE` |
| `PLATFORM_COMMISSION_PERCENT` | no | `15` | Default platform fee taken from the merchant's side |
| `INVOICE_PREFIX` | no | `RTP` | Invoice numbers look like `RTP/2026-27/000001` |

### Database pool (optional)

| Variable | Default | Description |
| --- | --- | --- |
| `DB_POOL_MAX` | `10` | Connections per instance |
| `DB_POOL_IDLE_MS` | `60000` | Idle connections close so Neon can pause |
| `DB_CONNECT_TIMEOUT_MS` | `15000` | Leaves time for a paused Neon database to wake |

### Seeding

| Variable | Description |
| --- | --- |
| `ADMIN_PHONE` | **Required** by `npm run seed`: the phone number (E.164, e.g. `+919900000000`) it makes an admin. The script stops with a message if it's missing or invalid |

## Scripts

| Command | What it does |
| --- | --- |
| `npm run start:dev` | Start with hot reload |
| `npm run start:debug` | Start with the Node inspector |
| `npm run build` | Compile to `dist/` |
| `npm run start:prod` | Run the compiled build (`node dist/main`) |
| `npm run lint` | ESLint with auto-fix |
| `npm run format` | Prettier on `src/` and `test/` |
| `npm test` | Unit tests |
| `npm run test:cov` | Unit tests with coverage |
| `npm run test:e2e` | End-to-end tests against a real database |
| `npm run seed` | Create or update the admin user (`ADMIN_PHONE`) |
| `npm run prisma:deploy` | Apply pending migrations (`prisma migrate deploy`) |
| `npm run prisma:migrate` | Create a migration locally (`prisma migrate dev`); **local databases only** |
| `npm run prisma:studio` | Browse data in Prisma Studio |

## Testing

```bash
# Type check and lint (as CI does)
npx tsc --noEmit -p tsconfig.json
npx eslint "src/**/*.ts" "test/**/*.ts"

# Unit tests
npm test

# End-to-end renter and merchant flows against a throwaway database
docker compose -f docker-compose.dev.yml exec postgres createdb -U postgres rmv_test
E2E_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/rmv_test npm run test:e2e
```

> **Warning:** the e2e suite migrates the database it is given and **truncates
> every table**. Never point `E2E_DATABASE_URL` at a database you care about.
> Without `E2E_DATABASE_URL` the e2e tests are skipped.

CI (`.github/workflows/ci.yml`) runs type check, lint, unit tests, e2e tests
against a Postgres 16 service and a build on every push and pull request.

## Deployment

Production runs as a Docker container on **Render** with a **Neon** Postgres
database, both on free plans. The full walkthrough, including creating the
first admin, is in **[docs/DEPLOY.md](docs/DEPLOY.md)**. In short:

1. Create a Neon project and copy its **direct** connection string.
2. In Render, create a **Blueprint** from this repository. `render.yaml` defines
   the service, generates the JWT secrets and `TRUSTED_PROXY_KEY`, and asks for
   the secrets (`DATABASE_URL`, `R2_*`, WhatsApp, Brevo, `FRONTEND_URLS`).
3. Each deploy builds the `Dockerfile`, runs `prisma migrate deploy`, and starts
   the API. It's live when `https://<service>.onrender.com/health` answers
   `{"status":"ok","database":"up"}`.
4. To stop the free service sleeping, point an uptime monitor (UptimeRobot,
   cron-job.org) at `https://<service>.onrender.com/ping` every 5 to 10
   minutes. Details and the database trade-off are in
   [docs/DEPLOY.md](docs/DEPLOY.md#keeping-the-free-server-awake).
5. Give that URL to the renter app (`API_BASE_URL`), the merchant portal
   (`BACKEND_API_BASE_URL`) and the admin dashboard (`VITE_API_BASE_URL`), and
   add the two web apps' addresses to `FRONTEND_URLS`.

To run the production image yourself:

```bash
docker build -t routrip-api .
docker run --env-file /path/outside/repo/routrip-prod.env -p 4000:4000 routrip-api
```

Keep the production values in a file outside the repository (only `.env` is git-ignored).

> **Never run `prisma migrate dev` or `prisma migrate reset` against Neon or any
> database with real data.** They can drop the schema. Production uses only
> `prisma migrate deploy`; check where a database stands with
> `npx prisma migrate status`, which only reads.

## API overview

Full request and response schemas are in Swagger at `/api`. Integration guides:

- **[docs/RENTER_API.md](docs/RENTER_API.md)**: sign-in, onboarding, search, prices and taxes, booking and paying, invoices.
- **[docs/MERCHANT_API.md](docs/MERCHANT_API.md)**: rate limits for the portal's server, fleet, bookings, walk-ins, earnings, deletion requests.
- **[docs/DEPLOY.md](docs/DEPLOY.md)**: hosting and database migrations.
- `postman_collection.json`: a Postman collection for manual testing.

| Prefix | Purpose |
| --- | --- |
| `/auth` | Send and verify codes, complete renter or merchant profile, submit KYC, refresh, logout |
| `/users` | Own profile, licence upload, account deletion and merchant deletion requests |
| `/kyc` | KYC status for the signed-in user |
| `/vehicles` | Public search and details; merchants create, update and delete their fleet |
| `/bookings` | Quote, book, accept, reject, complete, cancel, walk-in bookings, merchant stats |
| `/payments` | Create a payment order for a booking and verify it |
| `/invoices` | Booking invoice (JSON and HTML) and merchant statement |
| `/messages` | Chat on a booking |
| `/reviews` | Post a review, list a merchant's reviews |
| `/uploads` | Presigned upload URLs for photos |
| `/system-config` | Tax, fee and cancellation settings (admins change them) |
| `/admin` | Dashboard, users, KYC review, deletion requests, vehicles, bookings, reviews, messages, CSV exports |
| `/whatsapp` | Meta webhook |
| `/health` | Liveness and database check |
| `/ping` | Keep-alive for an uptime monitor: plain `ok`, no database (see [docs/DEPLOY.md](docs/DEPLOY.md#keeping-the-free-server-awake)) |

## Project structure

```
.
├── docs/                 Integration and deployment guides
├── prisma/
│   ├── schema.prisma     Data model
│   ├── migrations/       SQL migrations (applied with migrate deploy)
│   └── seed.ts           Creates the admin user
├── src/
│   ├── admin/            Admin endpoints
│   ├── auth/             Sign-in, tokens, guards, strategies
│   ├── booking-expiry/   Every-minute job releasing unpaid or unanswered bookings
│   ├── bookings/         Booking lifecycle and walk-ins
│   ├── common/           Config checks, guards, filters, throttling, utils
│   ├── generated/prisma/ Generated Prisma client (committed)
│   ├── invoices/         Invoice numbering, HTML invoice, statements
│   ├── kyc/              Licence and selfie verification
│   ├── messages/         Booking chat
│   ├── messaging/        WhatsApp transactional messages
│   ├── notifications/    Email templates and sending
│   ├── otp/              One-time codes
│   ├── payments/         Payment flow and gateway adapters (mock)
│   ├── pricing/          GST breakup and platform fee maths
│   ├── reviews/          Ratings and reviews
│   ├── system-config/    Runtime settings
│   ├── uploads/          R2 presigned uploads
│   ├── users/            Profile and account deletion
│   ├── vehicles/         Fleet management and search
│   ├── whatsapp/         Webhook
│   ├── app.setup.ts      Shared request pipeline
│   └── main.ts           Bootstrap, CORS, Swagger
├── test/                 End-to-end renter and merchant flows
├── Dockerfile            Multi-stage production image
└── render.yaml           Render Blueprint
```

## Contributing

- `main` is the deployed branch; Render redeploys on every push to it. Work on
  a feature branch and open a pull request into `main`.
- CI must pass (type check, lint, unit, e2e, build) before review. Pull requests
  are merged by the repository owner.
- Keep money logic on the server: the apps display `priceBreakup`,
  `commissionAmount` and `merchantPayout` and never compute tax or fees.
- When you add an environment variable, add it to `.env.example`, `render.yaml`
  (if production needs it) and this README.
- Format with `npm run format` and keep `npm run lint` clean.
