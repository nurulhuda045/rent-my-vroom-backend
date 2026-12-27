import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { KYCStatus, RegistrationStep } from '../generated/prisma/client';
import { ERROR_MESSAGES, SUCCESS_MESSAGES, KYC_FIELDS, KYC_WITH_USER_FIELDS } from '../common';
import { MessagingService } from '../messaging/messaging.service';
import { UploadsService } from '../uploads/uploads.service';

@Injectable()
export class KYCService {
  private readonly logger = new Logger(KYCService.name);

  constructor(
    private prisma: PrismaService,
    private messaging: MessagingService,
    private uploads: UploadsService,
  ) {}

  /**
   * Get KYC status for a user
   */
  async getKYCStatus(userId: string) {
    const kyc = await this.prisma.kYC.findUnique({
      where: { userId },
      select: KYC_FIELDS,
    });

    if (!kyc) {
      throw new HttpException(ERROR_MESSAGES.KYC_NOT_FOUND, HttpStatus.NOT_FOUND);
    }

    return this.uploads.withSignedKycImages(kyc);
  }

  /**
   * Get all pending KYC requests (Admin only)
   */
  async getPendingKYCRequests() {
    const pendingKYCs = await this.prisma.kYC.findMany({
      where: {
        status: KYCStatus.PENDING,
      },
      select: KYC_WITH_USER_FIELDS,
      orderBy: {
        createdAt: 'asc',
      },
    });

    return Promise.all(pendingKYCs.map((kyc) => this.uploads.withSignedKycImages(kyc)));
  }

  /**
   * Approve KYC (Admin only)
   */
  async approveKYC(kycId: string) {
    const kyc = await this.findKYCById(kycId);
    this.verifyKYCPending(kyc.status);
    if (kyc.licenseExpiryDate <= new Date()) {
      throw new BadRequestException(ERROR_MESSAGES.KYC_LICENCE_EXPIRED);
    }

    // Claim the decision and update the user in one transaction, so two
    // admins deciding at once can't leave KYC rejected but the licence approved.
    const updatedKYC = await this.decide(
      kycId,
      kyc.userId,
      { status: KYCStatus.APPROVED, verifiedAt: new Date() },
      RegistrationStep.KYC_APPROVED,
      'APPROVED',
    );

    this.logger.log(`KYC approved for user ${kyc.userId}`);

    await this.messaging.notifyKycApproved(kyc.user.email, kyc.user.firstName, kyc.user.phone);

    return {
      message: SUCCESS_MESSAGES.KYC_APPROVED,
      kyc: updatedKYC,
    };
  }

  /**
   * Reject KYC (Admin only)
   */
  async rejectKYC(kycId: string, reason: string) {
    const kyc = await this.findKYCById(kycId);
    this.verifyKYCPending(kyc.status);

    // User goes back to PROFILE_COMPLETED so they can submit again.
    const updatedKYC = await this.decide(
      kycId,
      kyc.userId,
      { status: KYCStatus.REJECTED, rejectionReason: reason },
      RegistrationStep.PROFILE_COMPLETED,
      'REJECTED',
    );

    this.logger.log(`KYC rejected for user ${kyc.userId}: ${reason}`);

    await this.messaging.notifyKycRejected(
      kyc.user.email,
      kyc.user.firstName,
      kyc.user.phone,
      reason,
    );

    return {
      message: SUCCESS_MESSAGES.KYC_REJECTED,
      kyc: updatedKYC,
    };
  }

  // Private helper methods

  /**
   * Find KYC by ID or throw error
   */
  private async findKYCById(kycId: string) {
    const kyc = await this.prisma.kYC.findUnique({
      where: { id: kycId },
      include: { user: true },
    });

    if (!kyc) {
      throw new HttpException(ERROR_MESSAGES.KYC_NOT_FOUND, HttpStatus.NOT_FOUND);
    }

    return kyc;
  }

  /**
   * Verify KYC is in pending status
   */
  private verifyKYCPending(status: KYCStatus) {
    if (status !== KYCStatus.PENDING) {
      throw new HttpException(ERROR_MESSAGES.KYC_NOT_PENDING, HttpStatus.BAD_REQUEST);
    }
  }

  /**
   * Update user's KYC status and registration step
   */
  private async decide(
    kycId: string,
    userId: string,
    data: { status: KYCStatus; verifiedAt?: Date; rejectionReason?: string },
    registrationStep: RegistrationStep,
    licenseStatus: 'APPROVED' | 'REJECTED',
  ) {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.kYC.updateMany({
        where: { id: kycId, status: KYCStatus.PENDING },
        data,
      });
      if (claimed.count === 0) {
        throw new ConflictException(ERROR_MESSAGES.KYC_NOT_PENDING);
      }
      await tx.user.update({
        where: { id: userId },
        data: {
          registrationStep,
          licenseStatus: licenseStatus as any,
          licenseApprovedAt: licenseStatus === 'APPROVED' ? new Date() : null,
        },
      });
      return tx.kYC.findUnique({ where: { id: kycId } });
    });
  }
}
