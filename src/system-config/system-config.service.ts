import { BadRequestException, Injectable } from '@nestjs/common';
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

type SettingRule =
  | { kind: 'number'; min: number; max: number }
  | { kind: 'choice'; options: string[] };

/**
 * Allowed values for the settings the API reads. Other keys are stored as
 * given. Ranges: GST up to 40% (the highest slab), platform fee up to 50%,
 * free cancellation up to 30 days before pickup.
 */
export const SETTING_RULES: Record<string, SettingRule> = {
  BOOKING_TAX_RATE_PERCENT: { kind: 'number', min: 0, max: 40 },
  BOOKING_TAX_SPLIT: { kind: 'choice', options: ['CGST_SGST', 'IGST', 'SINGLE'] },
  PLATFORM_COMMISSION_PERCENT: { kind: 'number', min: 0, max: 50 },
  [BOOKING_CONFIG.CANCELLATION_WINDOW_KEY]: { kind: 'number', min: 0, max: 720 },
};

/** Returns the value to store (trimmed), or throws if it is out of range. */
export function validateSetting(key: string, raw: string): string {
  const value = raw.trim();
  const rule = SETTING_RULES[key];
  if (!rule) return raw;
  if (rule.kind === 'choice') {
    if (!rule.options.includes(value)) {
      throw new BadRequestException(`${key} must be one of: ${rule.options.join(', ')}`);
    }
    return value;
  }
  const number = Number(value);
  if (!/^\d+(\.\d{1,2})?$/.test(value) || number < rule.min || number > rule.max) {
    throw new BadRequestException(
      `${key} must be a number from ${rule.min} to ${rule.max}, with at most 2 decimals`,
    );
  }
  return value;
}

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

  async set(key: string, raw: string) {
    const value = validateSetting(key, raw);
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
