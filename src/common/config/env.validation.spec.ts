import { validateEnv } from './env.validation';

const strong = 'x'.repeat(40);
const base = {
  DATABASE_URL: 'postgresql://localhost/db',
  JWT_SECRET: strong,
  JWT_REFRESH_SECRET: 'y'.repeat(40),
};

describe('validateEnv', () => {
  it('accepts a minimal development config', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'development' })).not.toThrow();
  });

  it('requires DATABASE_URL and JWT secrets', () => {
    expect(() => validateEnv({})).toThrow(/DATABASE_URL is required/);
  });

  it('requires R2 settings and strong secrets in production', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production', JWT_SECRET: 'change-me' })).toThrow(
      /R2_BUCKET_NAME is required in production[\s\S]*JWT_SECRET must be/,
    );
  });

  it('accepts a complete production config', () => {
    expect(() =>
      validateEnv({
        ...base,
        NODE_ENV: 'production',
        R2_ACCESS_KEY: 'a',
        R2_SECRET_KEY: 'b',
        R2_BUCKET_NAME: 'c',
        R2_ENDPOINT: 'https://e',
        R2_PUBLIC_URL: 'https://p',
        PAYMENT_ALLOW_MOCK: 'true',
      }),
    ).not.toThrow();
  });

  it('refuses the mock payment gateway in production unless explicitly allowed', () => {
    expect(() =>
      validateEnv({
        ...base,
        NODE_ENV: 'production',
        R2_ACCESS_KEY: 'a',
        R2_SECRET_KEY: 'b',
        R2_BUCKET_NAME: 'c',
        R2_ENDPOINT: 'https://e',
        R2_PUBLIC_URL: 'https://p',
      }),
    ).toThrow(/PAYMENT_ALLOW_MOCK/);
  });
});
