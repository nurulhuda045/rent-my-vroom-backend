import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '../generated/prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool, PoolConfig } from 'pg';

const logger = new Logger('PrismaService');

function positiveInt(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/**
 * Connection pool settings, tuned for a small API instance on Neon:
 * - DB_POOL_MAX (default 10): Neon's free plan allows plenty of direct
 *   connections; 10 covers bursts from one instance without hogging them.
 * - Idle connections close after DB_POOL_IDLE_MS (default 60 s), well before
 *   Neon's 5-minute auto-suspend, so the database can pause when traffic stops.
 * - DB_CONNECT_TIMEOUT_MS (default 15 s): a paused Neon database takes a few
 *   seconds to wake, so a short timeout would fail the first request after a pause.
 */
export function buildPoolConfig(env: Record<string, string | undefined> = process.env): PoolConfig {
  return {
    connectionString: env.DATABASE_URL,
    max: positiveInt(env.DB_POOL_MAX, 10),
    idleTimeoutMillis: positiveInt(env.DB_POOL_IDLE_MS, 60_000),
    connectionTimeoutMillis: positiveInt(env.DB_CONNECT_TIMEOUT_MS, 15_000),
    keepAlive: true,
  };
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    const pool = new Pool(buildPoolConfig());
    // An idle connection can be dropped by the server (e.g. when Neon pauses).
    // Without a listener, pg's 'error' event would crash the process; the pool
    // discards the broken connection and opens a new one on the next query.
    pool.on('error', (error) => {
      logger.warn(`Idle database connection closed: ${error.message}`);
    });
    const adapter = new PrismaPg(pool);
    super({ adapter });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
