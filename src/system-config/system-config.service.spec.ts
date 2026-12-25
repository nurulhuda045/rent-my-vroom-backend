import {
  SystemConfigService,
  SYSTEM_CONFIG_CACHE_TTL_MS,
  validateSetting,
} from './system-config.service';
import { buildPoolConfig } from '../prisma/prisma.service';

describe('SystemConfigService', () => {
  const rows = [
    { key: 'BOOKING_TAX_RATE_PERCENT', value: '18' },
    { key: 'PLATFORM_COMMISSION_PERCENT', value: '15' },
  ];
  let prisma: any;
  let service: SystemConfigService;

  beforeEach(() => {
    jest.useFakeTimers();
    prisma = {
      systemConfig: {
        findMany: jest.fn().mockResolvedValue(rows),
        upsert: jest.fn().mockImplementation(({ create }) => Promise.resolve(create)),
      },
    };
    service = new SystemConfigService(prisma);
  });

  afterEach(() => jest.useRealTimers());

  it('reads all settings once and serves later reads from memory', async () => {
    const [tax, fee, missing] = await Promise.all([
      service.get('BOOKING_TAX_RATE_PERCENT'),
      service.get('PLATFORM_COMMISSION_PERCENT'),
      service.get('NOT_SET'),
    ]);
    expect([tax, fee, missing]).toEqual(['18', '15', null]);
    expect(await service.get('BOOKING_TAX_RATE_PERCENT')).toBe('18');
    expect(prisma.systemConfig.findMany).toHaveBeenCalledTimes(1);
  });

  it('reads again once the cached copy is older than the TTL', async () => {
    await service.get('BOOKING_TAX_RATE_PERCENT');
    jest.advanceTimersByTime(SYSTEM_CONFIG_CACHE_TTL_MS + 1);
    await service.get('BOOKING_TAX_RATE_PERCENT');
    expect(prisma.systemConfig.findMany).toHaveBeenCalledTimes(2);
  });

  it('applies a change at once after set()', async () => {
    expect(await service.get('BOOKING_TAX_RATE_PERCENT')).toBe('18');
    prisma.systemConfig.findMany.mockResolvedValue([
      { key: 'BOOKING_TAX_RATE_PERCENT', value: '12' },
    ]);
    await service.set('BOOKING_TAX_RATE_PERCENT', '12');
    expect(await service.get('BOOKING_TAX_RATE_PERCENT')).toBe('12');
  });

  it('does not keep a failed read', async () => {
    prisma.systemConfig.findMany.mockRejectedValueOnce(new Error('db down'));
    await expect(service.get('BOOKING_TAX_RATE_PERCENT')).rejects.toThrow('db down');
    expect(await service.get('BOOKING_TAX_RATE_PERCENT')).toBe('18');
  });
});

describe('validateSetting', () => {
  it('accepts values in range', () => {
    expect(validateSetting('BOOKING_TAX_RATE_PERCENT', ' 18 ')).toBe('18');
    expect(validateSetting('PLATFORM_COMMISSION_PERCENT', '12.5')).toBe('12.5');
    expect(validateSetting('BOOKING_TAX_SPLIT', 'IGST')).toBe('IGST');
    expect(validateSetting('BOOKING_CANCELLATION_WINDOW_HOURS', '0')).toBe('0');
    expect(validateSetting('SOME_OTHER_KEY', 'anything')).toBe('anything');
  });

  it.each([
    ['BOOKING_TAX_RATE_PERCENT', '41'],
    ['BOOKING_TAX_RATE_PERCENT', '-1'],
    ['BOOKING_TAX_RATE_PERCENT', 'abc'],
    ['PLATFORM_COMMISSION_PERCENT', '75'],
    ['PLATFORM_COMMISSION_PERCENT', '1.234'],
    ['BOOKING_TAX_SPLIT', 'VAT'],
    ['BOOKING_CANCELLATION_WINDOW_HOURS', '1000'],
  ])('rejects %s = %s', (key, value) => {
    expect(() => validateSetting(key, value)).toThrow();
  });

  it('does not save a rejected value', async () => {
    const prisma: any = { systemConfig: { upsert: jest.fn(), findMany: jest.fn() } };
    await expect(
      new SystemConfigService(prisma).set('BOOKING_TAX_RATE_PERCENT', '99'),
    ).rejects.toThrow();
    expect(prisma.systemConfig.upsert).not.toHaveBeenCalled();
  });
});

describe('buildPoolConfig', () => {
  it('uses defaults suited to Neon', () => {
    expect(buildPoolConfig({ DATABASE_URL: 'postgres://x' } as any)).toMatchObject({
      connectionString: 'postgres://x',
      max: 10,
      idleTimeoutMillis: 60_000,
      connectionTimeoutMillis: 15_000,
      keepAlive: true,
    });
  });

  it('takes overrides and ignores invalid values', () => {
    expect(
      buildPoolConfig({
        DB_POOL_MAX: '4',
        DB_POOL_IDLE_MS: 'abc',
        DB_CONNECT_TIMEOUT_MS: '-1',
      } as any),
    ).toMatchObject({ max: 4, idleTimeoutMillis: 60_000, connectionTimeoutMillis: 15_000 });
  });
});
