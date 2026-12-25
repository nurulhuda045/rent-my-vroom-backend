/**
 * Fail-fast validation of environment variables at startup.
 *
 * Always required: DATABASE_URL, JWT_SECRET, JWT_REFRESH_SECRET.
 * In production additionally: R2 storage settings, and JWT secrets that are
 * long and not the placeholder values from .env.example.
 */
const ALWAYS_REQUIRED = ['DATABASE_URL', 'JWT_SECRET', 'JWT_REFRESH_SECRET'] as const;

const PRODUCTION_REQUIRED = [
  'R2_ACCESS_KEY',
  'R2_SECRET_KEY',
  'R2_BUCKET_NAME',
  'R2_ENDPOINT',
  'R2_PUBLIC_URL',
] as const;

const PLACEHOLDER_SECRETS = new Set(['change-me', 'change-me-too', 'your-super-secret-jwt-key']);
const MIN_PRODUCTION_SECRET_LENGTH = 32;

export function validateEnv(config: Record<string, unknown>): Record<string, unknown> {
  const errors: string[] = [];
  const value = (key: string) => {
    const raw = config[key];
    return typeof raw === 'string' ? raw.trim() : raw === undefined ? '' : String(raw);
  };

  for (const key of ALWAYS_REQUIRED) {
    if (!value(key)) errors.push(`${key} is required`);
  }

  if (value('NODE_ENV') === 'production') {
    for (const key of PRODUCTION_REQUIRED) {
      if (!value(key)) errors.push(`${key} is required in production`);
    }

    // .env.example's storage defaults point at local S3Mock; catch them (or
    // any plain-http address) before photos are stored somewhere temporary.
    for (const key of ['R2_ENDPOINT', 'R2_PUBLIC_URL']) {
      const url = value(key);
      if (url && !/^https:\/\//i.test(url)) {
        errors.push(
          `${key} must be an https address in production (use your Cloudflare R2 settings)`,
        );
      }
    }

    for (const key of ['JWT_SECRET', 'JWT_REFRESH_SECRET']) {
      const secret = value(key);
      if (!secret) continue;
      if (PLACEHOLDER_SECRETS.has(secret) || secret.length < MIN_PRODUCTION_SECRET_LENGTH) {
        errors.push(
          `${key} must be a random string of at least ${MIN_PRODUCTION_SECRET_LENGTH} characters in production`,
        );
      }
    }

    const paymentProvider = (value('PAYMENT_PROVIDER') || 'mock').toLowerCase();
    if (paymentProvider === 'mock' && value('PAYMENT_ALLOW_MOCK') !== 'true') {
      errors.push(
        'PAYMENT_PROVIDER is "mock" (no real money is collected). Set PAYMENT_ALLOW_MOCK=true to run it in production on purpose, or configure a real gateway.',
      );
    }

    const proxyKey = value('TRUSTED_PROXY_KEY');
    if (proxyKey && proxyKey.length < MIN_PRODUCTION_SECRET_LENGTH) {
      errors.push(
        `TRUSTED_PROXY_KEY must be a random string of at least ${MIN_PRODUCTION_SECRET_LENGTH} characters in production`,
      );
    }

    if (value('JWT_SECRET') && value('JWT_SECRET') === value('JWT_REFRESH_SECRET')) {
      errors.push('JWT_SECRET and JWT_REFRESH_SECRET must be different in production');
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid environment configuration:\n  - ${errors.join('\n  - ')}`);
  }

  return config;
}
