import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AuthService, REFRESH_REUSE_GRACE_SECONDS } from './auth.service';
import { KYCStatus, LicenseStatus, RegistrationStep, Role } from '../generated/prisma/client';
import { randomUUID } from 'crypto';
import { makeUploadsService } from '../test-utils/uploads';

describe('AuthService.submitKYC', () => {
  const makeKycPrisma = (userId: string, kyc: any = null) => {
    const prisma: any = {
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: userId,
          role: Role.RENTER,
          registrationStep: RegistrationStep.PROFILE_COMPLETED,
          kyc,
        }),
        update: jest.fn().mockResolvedValue({ id: userId }),
      },
      kYC: {
        create: jest.fn().mockResolvedValue({
          id: randomUUID(),
          status: KYCStatus.PENDING,
          createdAt: new Date(),
        }),
        delete: jest.fn(),
      },
    };
    prisma.$transaction = jest.fn((fn: any) => fn(prisma));
    return prisma;
  };

  const future = () => `${new Date().getFullYear() + 3}-01-01`;

  it('stores KYC document and holder photo as Cloudflare R2 public urls from keys', async () => {
    const userId = randomUUID();
    const prisma = makeKycPrisma(userId);
    const service = new AuthService(prisma, {} as any, {} as any, {} as any, makeUploadsService());

    await service.submitKYC(userId, {
      licenseNumber: 'DL1234567890',
      licenseImageKey: `license/${userId}/kyc.jpg`,
      holderPhotoKey: `holder-photo/${userId}/selfie.jpg`,
      licenseExpiryDate: future(),
    });

    expect(prisma.kYC.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          licenseImageUrl: `https://cdn.example.com/license/${userId}/kyc.jpg`,
          holderPhotoUrl: `https://cdn.example.com/holder-photo/${userId}/selfie.jpg`,
        }),
      }),
    );
  });

  it("rejects another user's uploaded licence image", async () => {
    const userId = randomUUID();
    const prisma = makeKycPrisma(userId);
    const service = new AuthService(prisma, {} as any, {} as any, {} as any, makeUploadsService());

    await expect(
      service.submitKYC(userId, {
        licenseNumber: 'DL1',
        licenseImageKey: `license/${randomUUID()}/kyc.jpg`,
        holderPhotoKey: `holder-photo/${userId}/selfie.jpg`,
        licenseExpiryDate: future(),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.kYC.create).not.toHaveBeenCalled();
  });

  it('rejects an expired licence', async () => {
    const userId = randomUUID();
    const prisma = makeKycPrisma(userId);
    const service = new AuthService(prisma, {} as any, {} as any, {} as any, makeUploadsService());

    await expect(
      service.submitKYC(userId, {
        licenseNumber: 'DL1',
        licenseImageKey: `license/${userId}/kyc.jpg`,
        holderPhotoKey: `holder-photo/${userId}/selfie.jpg`,
        licenseExpiryDate: '2020-01-01',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('resubmission after rejection replaces the old KYC and resets licence status to PENDING', async () => {
    const userId = randomUUID();
    const prisma = makeKycPrisma(userId, { status: KYCStatus.REJECTED });
    const service = new AuthService(prisma, {} as any, {} as any, {} as any, makeUploadsService());

    await service.submitKYC(userId, {
      licenseNumber: 'DL2',
      licenseImageKey: `license/${userId}/kyc2.jpg`,
      holderPhotoKey: `holder-photo/${userId}/selfie2.jpg`,
      licenseExpiryDate: future(),
    });

    expect(prisma.kYC.delete).toHaveBeenCalledWith({ where: { userId } });
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: userId },
      data: {
        registrationStep: RegistrationStep.KYC_PENDING,
        licenseStatus: LicenseStatus.PENDING,
        licenseApprovedAt: null,
      },
    });
  });
});

// ─── refresh ─────────────────────────────────────────────────────────────────

describe('AuthService.refresh', () => {
  it('returns camelCase token keys', async () => {
    const userId = randomUUID();
    const refreshTokenId = randomUUID();
    const oldRefreshToken = 'old-refresh-token';
    const accessToken = 'new-access-token';
    const newRefreshToken = 'new-refresh-token';

    const prisma = {
      refreshToken: {
        findUnique: jest.fn().mockResolvedValue({
          token: oldRefreshToken,
          expiresAt: new Date(Date.now() + 1000 * 60 * 60),
          user: {
            id: userId,
            phone: '+919876543210',
            role: Role.RENTER,
            phoneVerified: true,
            registrationStep: RegistrationStep.PHONE_VERIFIED,
          },
        }),
        create: jest.fn().mockResolvedValue({ id: refreshTokenId }),
        delete: jest.fn().mockResolvedValue({ id: refreshTokenId }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    } as any;

    const jwtService = {
      signAsync: jest
        .fn()
        .mockResolvedValueOnce(accessToken)
        .mockResolvedValueOnce(newRefreshToken),
    } as any;

    const configService = {
      get: jest.fn((key: string) => {
        if (key === 'JWT_SECRET') return 'access-secret';
        if (key === 'JWT_REFRESH_SECRET') return 'refresh-secret';
        if (key === 'JWT_EXPIRATION') return '15m';
        if (key === 'JWT_REFRESH_EXPIRATION') return '7d';
        return undefined;
      }),
    } as any;

    const service = new AuthService(prisma, jwtService, configService, {} as any, {} as any);

    const result = await service.refresh(oldRefreshToken);

    expect(result).toMatchObject({ accessToken, refreshToken: newRefreshToken });

    // The old token isn't deleted outright: it gets a short grace period so a
    // concurrent second refresh still succeeds.
    expect(prisma.refreshToken.delete).not.toHaveBeenCalled();
    const update = prisma.refreshToken.updateMany.mock.calls[0][0];
    expect(update.where.token).toBe(oldRefreshToken);
    const graceMs = update.data.expiresAt.getTime() - Date.now();
    expect(graceMs).toBeGreaterThan(0);
    expect(graceMs).toBeLessThanOrEqual(REFRESH_REUSE_GRACE_SECONDS * 1000);

    // Every token gets a unique jwtid.
    const ids = jwtService.signAsync.mock.calls.map((c: any[]) => c[1].jwtid);
    expect(new Set(ids).size).toBe(2);
  });
});

// ─── Role-guard tests ────────────────────────────────────────────────────────

describe('AuthService.sendOTP — role guard', () => {
  it('throws ForbiddenException when phone is registered under a different role', async () => {
    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ role: Role.RENTER }),
      },
    } as any;

    const service = new AuthService(prisma, {} as any, {} as any, {} as any, {} as any);

    await expect(service.sendOTP({ phone: '+919876543210', role: Role.MERCHANT })).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('proceeds normally when user does not exist yet', async () => {
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(null) },
    } as any;

    const otpService = { sendOTP: jest.fn().mockResolvedValue(undefined) } as any;

    const service = new AuthService(prisma, {} as any, {} as any, otpService, {} as any);

    const result = await service.sendOTP({ phone: '+919876543210', role: Role.MERCHANT });

    expect(result).toHaveProperty('message');
    expect(otpService.sendOTP).toHaveBeenCalledWith('+919876543210', undefined);
  });
});

describe('AuthService.verifyOTPAndAuthenticate — role guard', () => {
  it('throws ForbiddenException when existing user has a different role', async () => {
    const userId = randomUUID();

    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: userId,
          phone: '+919876543210',
          role: Role.RENTER,
          phoneVerified: true,
          registrationStep: RegistrationStep.PROFILE_COMPLETED,
        }),
      },
    } as any;

    const otpService = {
      verifyOTP: jest.fn().mockResolvedValue(undefined),
    } as any;

    const service = new AuthService(prisma, {} as any, {} as any, otpService, {} as any);

    await expect(
      service.verifyOTPAndAuthenticate({
        phone: '+919876543210',
        otp: '123456',
        role: Role.MERCHANT,
      }),
    ).rejects.toThrow(ForbiddenException);
  });
});
