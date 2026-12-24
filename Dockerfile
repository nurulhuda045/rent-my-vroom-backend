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

# ---------- Production ----------
FROM base AS production

ENV NODE_ENV=production
ENV PORT=4000

COPY package*.json ./
# Production dependencies only (includes the Prisma CLI for migrations)
RUN npm ci --omit=dev && npm cache clean --force

COPY prisma ./prisma
COPY prisma.config.ts ./
COPY --from=builder /app/dist ./dist

USER node

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/health || exit 1

# Apply pending migrations (Prisma takes a lock, so this is safe with several
# replicas), then start the API.
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/main"]
