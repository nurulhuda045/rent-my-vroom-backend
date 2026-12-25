import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BOOKING_CONFIG } from '../common';

/**
 * How long settings are served from memory. Prices, quotes and the booking
 * list read the tax and fee rates on every request; the table is a handful
 * of rows that admins rarely change, so one read per period is enough.
 * A change made through this service applies at once on this instance; other
 * instances (if the API is ever scaled out) pick it up within this period.
 */
export const SYSTEM_CONFIG_CACHE_TTL_MS = 30_000;

@Injectable()
export class SystemConfigService {
  private cache: { values: Map<string, string>; expiresAt: number } | null = null;
  private loading: Promise<Map<string, string>> | null = null;

  constructor(private prisma: PrismaService) {}

  async get(key: string): Promise<string | null> {
    const values = await this.values();
    return values.get(key) ?? null;
  }

  async getAll() {
    return this.prisma.systemConfig.findMany({ orderBy: { key: 'asc' } });
  }

  async set(key: string, value: string) {
    const saved = await this.prisma.systemConfig.upsert({
      where: { key },
      update: { value },
      create: { key, value },
    });
    this.invalidate();
    return saved;
  }

  /** Drops the in-memory copy so the next read comes from the database. */
  invalidate() {
    this.cache = null;
    this.loading = null;
  }

  async getCancellationWindowHours(): Promise<number> {
    const value = await this.get(BOOKING_CONFIG.CANCELLATION_WINDOW_KEY);
    const parsed = value ? Number(value) : NaN;
    return isNaN(parsed) ? BOOKING_CONFIG.DEFAULT_CANCELLATION_WINDOW_HOURS : parsed;
  }

  private async values(): Promise<Map<string, string>> {
    if (this.cache && this.cache.expiresAt > Date.now()) {
      return this.cache.values;
    }
    // Concurrent requests share one load instead of each querying.
    if (!this.loading) {
      const loading = this.prisma.systemConfig
        .findMany({ select: { key: true, value: true } })
        .then((rows) => {
          const values = new Map(rows.map((row) => [row.key, row.value]));
          if (this.loading === loading) {
            this.cache = { values, expiresAt: Date.now() + SYSTEM_CONFIG_CACHE_TTL_MS };
            this.loading = null;
          }
          return values;
        })
        .catch((error) => {
          if (this.loading === loading) this.loading = null;
          throw error;
        });
      this.loading = loading;
    }
    return this.loading;
  }
}
