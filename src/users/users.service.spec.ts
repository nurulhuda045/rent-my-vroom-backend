import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { UsersService } from './users.service';
import { LicenseStatus, Role } from '../generated/prisma/client';
import { randomUUID } from 'crypto';
import { makeUploadsService } from '../test-utils/uploads';

describe('UsersService.uploadLicense', () => {
  it('stores Cloudflare R2 public url based on uploaded key', async () => {
    const userId = randomUUID();

    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: userId, role: Role.RENTER }),
        update: jest.fn().mockResolvedValue({ id: userId, licenseStatus: LicenseStatus.PENDING }),
      },
    } as any;

    const messagingService = {
      notifyLicenseApproved: jest.fn(),
      notifyLicenseRejected: jest.fn(),
    } as any;

    const service = new UsersService(prisma, messagingService, makeUploadsService());

    await service.uploadLicense(userId, { licenseKey: `license/${userId}/doc.jpg` });

    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          licenseUrl: `https://cdn.example.com/license/${userId}/doc.jpg`,
          licenseStatus: LicenseStatus.PENDING,
        }),
      }),
    );
  });
});

describe('UsersService.approveLicense', () => {
  it('rejects approving license for non-renter accounts', async () => {
    const adminId = randomUUID();
    const targetUserId = randomUUID();

    const prisma = {
      user: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce({ id: adminId, role: Role.ADMIN })
          .mockResolvedValueOnce({ id: targetUserId, role: Role.MERCHANT }),
        update: jest.fn(),
      },
    } as any;

    const messagingService = {
      notifyLicenseApproved: jest.fn(),
      notifyLicenseRejected: jest.fn(),
    } as any;

    const uploadsService = {
      buildPublicUrl: jest.fn(),
    } as any;

    const service = new UsersService(prisma, messagingService, uploadsService);

    await expect(
      service.approveLicense(adminId, targetUserId, { status: LicenseStatus.APPROVED }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});

describe('UsersService.updateProfile', () => {
  it('returns full user profile fields after update', async () => {
    const userId = randomUUID();

    const prisma = {
      user: {
        update: jest
          .fn()
          .mockResolvedValue({
            id: userId,
            licenseStatus: LicenseStatus.APPROVED,
            registrationStep: 'KYC_APPROVED',
          }),
      },
    } as any;

    const messagingService = {
      notifyLicenseApproved: jest.fn(),
      notifyLicenseRejected: jest.fn(),
    } as any;

    const uploadsService = {
      buildPublicUrl: jest.fn(),
    } as any;

    const service = new UsersService(prisma, messagingService, uploadsService);

    const result = await service.updateProfile(userId, { firstName: 'Jane' });

    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: userId },
        data: { firstName: 'Jane' },
        select: expect.objectContaining({
          licenseStatus: true,
          registrationStep: true,
        }),
      }),
    );
    expect(result).toEqual(expect.objectContaining({ id: userId }));
  });
});

describe('UsersService.deleteAccount', () => {
  const makePrisma = (role: Role, activeBookings: number) => {
    const prisma: any = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: 'u1', role, phone: '+919800000000' }),
        delete: jest.fn().mockReturnValue('delete-user'),
      },
      booking: { count: jest.fn().mockResolvedValue(activeBookings) },
      oTP: { deleteMany: jest.fn().mockReturnValue('delete-otps') },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    return prisma;
  };

  it('deletes a renter with no active bookings', async () => {
    const prisma = makePrisma(Role.RENTER, 0);
    const service = new UsersService(prisma, {} as any, makeUploadsService());

    await expect(service.deleteAccount('u1')).resolves.toEqual({
      message: 'Your account has been deleted',
    });
    expect(prisma.$transaction).toHaveBeenCalledWith(['delete-otps', 'delete-user']);
  });

  it('refuses while the renter has a pending or accepted booking', async () => {
    const prisma = makePrisma(Role.RENTER, 1);
    const service = new UsersService(prisma, {} as any, makeUploadsService());

    await expect(service.deleteAccount('u1')).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses merchant self-deletion', async () => {
    const prisma = makePrisma(Role.MERCHANT, 0);
    const service = new UsersService(prisma, {} as any, makeUploadsService());

    await expect(service.deleteAccount('u1')).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('UsersService.uploadLicense ownership', () => {
  it("rejects another user's upload key", async () => {
    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: 'me', role: Role.RENTER }),
        update: jest.fn(),
      },
    } as any;
    const service = new UsersService(prisma, {} as any, makeUploadsService());

    await expect(
      service.uploadLicense('me', { licenseKey: 'license/someone-else/doc.jpg' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});
