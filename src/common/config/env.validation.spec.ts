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

  it('refuses the local storage defaults in production', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://x',
        JWT_SECRET: 'a'.repeat(40),
        JWT_REFRESH_SECRET: 'b'.repeat(40),
        R2_ACCESS_KEY: 'k',
        R2_SECRET_KEY: 's',
        R2_BUCKET_NAME: 'b',
        R2_ENDPOINT: 'http://localhost:9090',
        R2_PUBLIC_URL: 'http://localhost:9090/routrip',
        PAYMENT_ALLOW_MOCK: 'true',
      }),
    ).toThrow(/R2_ENDPOINT must be an https address[\s\S]*R2_PUBLIC_URL must be an https address/);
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
