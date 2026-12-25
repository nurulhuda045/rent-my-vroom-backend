import { BadRequestException } from '@nestjs/common';
import { KYCService } from './kyc.service';

describe('KYCService.approveKYC', () => {
  const makeService = (licenseExpiryDate: Date) => {
    const prisma: any = {
      kYC: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'k1',
          userId: 'u1',
          status: 'PENDING',
          licenseExpiryDate,
          user: { email: null, firstName: 'Ria', phone: '+919800000000' },
        }),
        update: jest.fn().mockResolvedValue({ id: 'k1', status: 'APPROVED' }),
      },
      user: { update: jest.fn().mockResolvedValue({}) },
    };
    const messaging: any = { notifyKycApproved: jest.fn() };
    return { service: new KYCService(prisma, messaging), prisma };
  };

  it('refuses a licence that has expired while waiting for review', async () => {
    const { service, prisma } = makeService(new Date(Date.now() - 60_000));
    await expect(service.approveKYC('k1')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.kYC.update).not.toHaveBeenCalled();
  });

  it('approves a licence that is still valid', async () => {
    const { service, prisma } = makeService(new Date(Date.now() + 365 * 864e5));
    await service.approveKYC('k1');
    expect(prisma.kYC.update).toHaveBeenCalled();
  });
});
