import { BadRequestException, ConflictException } from '@nestjs/common';
import { KYCService } from './kyc.service';

describe('KYCService decisions', () => {
  const makeService = (licenseExpiryDate: Date, claimedCount = 1) => {
    const kyc = {
      findUnique: jest.fn().mockResolvedValue({
        id: 'k1',
        userId: 'u1',
        status: 'PENDING',
        licenseExpiryDate,
        user: { email: null, firstName: 'Ria', phone: '+919800000000' },
      }),
      updateMany: jest.fn().mockResolvedValue({ count: claimedCount }),
    };
    const user = { update: jest.fn().mockResolvedValue({}) };
    const prisma: any = {
      kYC: kyc,
      user,
      $transaction: jest.fn((fn: (tx: any) => unknown) => fn({ kYC: kyc, user })),
    };
    const messaging: any = { notifyKycApproved: jest.fn(), notifyKycRejected: jest.fn() };
    const uploads: any = { withSignedKycImages: jest.fn((k: unknown) => k) };
    return { service: new KYCService(prisma, messaging, uploads), prisma, messaging };
  };

  it('refuses a licence that has expired while waiting for review', async () => {
    const { service, prisma } = makeService(new Date(Date.now() - 60_000));
    await expect(service.approveKYC('k1')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.kYC.updateMany).not.toHaveBeenCalled();
  });

  it('approves a licence that is still valid, claiming only a pending KYC', async () => {
    const { service, prisma } = makeService(new Date(Date.now() + 365 * 864e5));
    await service.approveKYC('k1');
    expect(prisma.kYC.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'k1', status: 'PENDING' } }),
    );
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ licenseStatus: 'APPROVED' }) }),
    );
  });

  it('lets only one of two admins deciding at once win, and leaves the user alone for the other', async () => {
    const { service, prisma, messaging } = makeService(new Date(Date.now() + 365 * 864e5), 0);
    await expect(service.rejectKYC('k1', 'Blurry photo')).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(messaging.notifyKycRejected).not.toHaveBeenCalled();
  });
});
