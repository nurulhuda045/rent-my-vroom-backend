# ---------- Base image ----------
FROM node:22-alpine AS base

# OpenSSL is required by Prisma
RUN apk add --no-cache openssl

WORKDIR /app

# ---------- Dependencies (all, for building) ----------
FROM base AS deps

COPY package*.json ./
RUN npm ci

# ---------- Build ----------
FROM base AS builder

COPY --from=deps /app/node_modules ./node_modules
COPY . .

# The Prisma client is generated into src/generated and committed; webpack
# bundles it into dist/main.js.
RUN npm run build

# ---------- Production dependencies ----------
# Reuses the install from `deps` (no second download), drops dev packages,
# then removes files nothing loads at runtime: TypeScript declarations,
# source maps, docs (licence files are kept), the TypeScript compiler (only
# an optional peer of the Prisma client) and Prisma's query compilers for
# databases other than PostgreSQL. `prisma migrate deploy` still works.
FROM deps AS prod-deps

RUN npm prune --omit=dev \
 && rm -rf node_modules/typescript \
 && find node_modules -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' \) -delete \
 && find node_modules -type f -name '*.md' ! -iname 'licen*' ! -iname 'notice*' -delete \
 && for db in mysql sqlite sqlserver cockroachdb; do rm -f node_modules/@prisma/client/runtime/*_bg.$db.*; done

# ---------- Production ----------
FROM base AS production

ENV NODE_ENV=production
ENV PORT=4000

COPY package*.json ./
# Production dependencies only (includes the Prisma CLI for migrations)
COPY --from=prod-deps /app/node_modules ./node_modules

COPY prisma ./prisma
COPY prisma.config.ts ./
COPY --from=builder /app/dist ./dist

USER node

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/health || exit 1

# Apply pending migrations (Prisma takes a lock, so this is safe with several
# replicas), then start the API.
# The CLI is called directly rather than through npx, which saves npx's own
# start-up on every boot.
CMD ["sh", "-c", "node_modules/.bin/prisma migrate deploy && node dist/main"]
