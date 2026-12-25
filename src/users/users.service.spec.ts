import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { UsersService } from './users.service';
import { BookingStatus, LicenseStatus, Role } from '../generated/prisma/client';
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

  it('refuses to approve a renter whose licence has expired', async () => {
    const adminId = randomUUID();
    const targetUserId = randomUUID();
    const prisma = {
      user: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce({ id: adminId, role: Role.ADMIN })
          .mockResolvedValueOnce({ id: targetUserId, role: Role.RENTER }),
        update: jest.fn(),
      },
      kYC: {
        findUnique: jest.fn().mockResolvedValue({ licenseExpiryDate: new Date(Date.now() - 1000) }),
      },
    } as any;
    const service = new UsersService(prisma, {} as any, { buildPublicUrl: jest.fn() } as any);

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
        update: jest.fn().mockResolvedValue({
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

  it('refuses admin self-deletion', async () => {
    const prisma = makePrisma(Role.ADMIN, 0);
    const service = new UsersService(prisma, {} as any, makeUploadsService());

    await expect(service.deleteAccount('u1')).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('UsersService.closeMerchantAccount', () => {
  const makeMerchantPrisma = (blockingBookings: number) => {
    const tx: any = {
      vehicle: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([{ id: 'v1' }, { id: 'v2' }]) // lock pass
          .mockResolvedValueOnce([{ id: 'v1-aaaaaaaa', licensePlate: 'MH12AB1234' }]),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn(),
      },
      booking: {
        findMany: jest.fn().mockResolvedValue([{ id: 'unpaid-1' }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        count: jest.fn().mockResolvedValue(blockingBookings),
      },
      payment: { updateMany: jest.fn() },
      message: { deleteMany: jest.fn() },
      refreshToken: { deleteMany: jest.fn() },
      kYC: { deleteMany: jest.fn() },
      oTP: { deleteMany: jest.fn() },
      user: { update: jest.fn() },
      $executeRaw: jest.fn(),
    };
    const prisma: any = {
      user: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'm1', role: Role.MERCHANT, phone: '+919811111111' }),
      },
      $transaction: jest.fn((fn: any) => fn(tx)),
    };
    return { prisma, tx };
  };

  it('closes the account, erases personal details and keeps booking history', async () => {
    const { prisma, tx } = makeMerchantPrisma(0);
    const service = new UsersService(prisma, {} as any, makeUploadsService());

    await expect(
      service.closeMerchantAccount({ id: 'm1', phone: '+919811111111' }),
    ).resolves.toEqual({
      message: 'Your account has been deleted',
    });

    expect(tx.$executeRaw).toHaveBeenCalledTimes(2); // one booking lock per car
    expect(tx.booking.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['unpaid-1'] }, status: BookingStatus.PENDING },
      }),
    );
    // A checkout in progress must stay verifiable (and then refunded).
    expect(tx.payment.updateMany).not.toHaveBeenCalled();
    expect(tx.vehicle.deleteMany).toHaveBeenCalledWith({
      where: { merchantId: 'm1', bookings: { none: {} } },
    });
    expect(tx.vehicle.update).toHaveBeenCalledWith({
      where: { id: 'v1-aaaaaaaa' },
      data: { isAvailable: false, licensePlate: 'MH12AB1234#deleted-v1-aaaaa' },
    });
    expect(tx.refreshToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 'm1' } });
    expect(tx.oTP.deleteMany).toHaveBeenCalledWith({ where: { phone: '+919811111111' } });
    const data = tx.user.update.mock.calls[0][0].data;
    expect(data.deletedAt).toBeInstanceOf(Date);
    expect(data.phone).toBe('deleted:m1');
    expect(data.email).toBeNull();
    expect(data.gstNumber).toBeNull();
    expect(data.addressLine1).toBeNull();
  });

  it('refuses while a booking is pending, accepted or being refunded', async () => {
    const { prisma, tx } = makeMerchantPrisma(1);
    const service = new UsersService(prisma, {} as any, makeUploadsService());

    await expect(
      service.closeMerchantAccount({ id: 'm1', phone: '+919811111111' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(tx.vehicle.deleteMany).not.toHaveBeenCalled();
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

describe('UsersService merchant deletion requests', () => {
  const makePrisma = (role: Role) =>
    ({
      user: { findUnique: jest.fn().mockResolvedValue({ id: 'm1', role, phone: '+919811111111' }) },
      booking: { count: jest.fn().mockResolvedValue(2) },
      accountDeletionRequest: {
        create: jest.fn().mockResolvedValue({
          id: 'r1',
          status: 'PENDING',
          reason: 'Closing shop',
          reviewNote: null,
          createdAt: new Date(),
          reviewedAt: null,
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    }) as any;

  it('sends merchants to the review flow instead of deleting at once', async () => {
    const service = new UsersService(makePrisma(Role.MERCHANT), {} as any, makeUploadsService());
    await expect(service.deleteAccount('m1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('records a request with the bookings still to finish', async () => {
    const prisma = makePrisma(Role.MERCHANT);
    const service = new UsersService(prisma, {} as any, makeUploadsService());

    const result = await service.requestMerchantDeletion('m1', '  Closing shop ');

    expect(prisma.accountDeletionRequest.create).toHaveBeenCalledWith({
      data: { userId: 'm1', reason: 'Closing shop' },
    });
    expect(result).toMatchObject({ id: 'r1', status: 'PENDING', blockingBookings: 2 });
  });

  it('refuses a second open request', async () => {
    const prisma = makePrisma(Role.MERCHANT);
    prisma.accountDeletionRequest.create.mockRejectedValue({ code: 'P2002' });
    const service = new UsersService(prisma, {} as any, makeUploadsService());

    await expect(service.requestMerchantDeletion('m1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses renters', async () => {
    const service = new UsersService(makePrisma(Role.RENTER), {} as any, makeUploadsService());
    await expect(service.requestMerchantDeletion('m1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('says so when there is nothing to withdraw', async () => {
    const service = new UsersService(makePrisma(Role.MERCHANT), {} as any, makeUploadsService());
    await expect(service.withdrawMyDeletionRequest('m1')).rejects.toThrow(
      'There is no deletion request waiting for review',
    );
  });
});
