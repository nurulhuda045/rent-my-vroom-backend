import { HttpException } from '@nestjs/common';
import { OTPService } from './otp.service';
import { OTPUtils } from '../common';

const makeService = (env: Record<string, string>) => {
  const prisma: any = {
    oTP: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
  };
  const config = { get: (key: string, def?: any) => env[key] ?? def } as any;
  return { service: new OTPService(prisma, {} as any, {} as any, config), prisma };
};

describe('OTPService TEST_OTP handling', () => {
  it('accepts TEST_OTP outside production', async () => {
    const { service } = makeService({ TEST_OTP: '123456', NODE_ENV: 'development' });
    await expect(service.verifyOTP('+919800000000', '123456')).resolves.toBe(true);
  });

  it('ignores TEST_OTP in production', async () => {
    const { service } = makeService({ TEST_OTP: '123456', NODE_ENV: 'production' });
    // No OTP was ever sent, so the shared code must not sign anyone in.
    await expect(service.verifyOTP('+919800000000', '123456')).rejects.toBeInstanceOf(
      HttpException,
    );
  });
});

describe('OTPUtils', () => {
  it('generates 6-digit codes and verifies them against their hash', () => {
    for (let i = 0; i < 50; i++) {
      const otp = OTPUtils.generate();
      expect(otp).toMatch(/^\d{6}$/);
      expect(OTPUtils.verify(otp, OTPUtils.hash(otp))).toBe(true);
    }
    expect(OTPUtils.verify('000000', OTPUtils.hash('111111'))).toBe(false);
    expect(OTPUtils.verify('000000', 'not-a-hash')).toBe(false);
  });
});
