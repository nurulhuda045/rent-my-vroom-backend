import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { UploadLicenseDto, ApproveLicenseDto, UpdateProfileDto } from './dto/users.dto';
import { BookingStatus, LicenseStatus, Role } from '../generated/prisma/client';
import { FileType } from '../uploads/dto/uploads.dto';
import { MessagingService } from '../messaging/messaging.service';
import { UploadsService } from '../uploads/uploads.service';
import { ERROR_MESSAGES, USER_PROFILE_FIELDS, RENTER_FIELDS } from '../common';

@Injectable()
export class UsersService {
  constructor(
    private prisma: PrismaService,
    private messagingService: MessagingService,
    private uploadsService: UploadsService,
  ) {}

  async uploadLicense(userId: string, dto: UploadLicenseDto) {
    const user = await this.findUserById(userId);

    if (user.role !== Role.RENTER) {
      throw new ForbiddenException(ERROR_MESSAGES.LICENSE_ONLY_RENTERS);
    }

    const updatedUser = await this.prisma.user.update({
      where: { id: userId },
      data: {
        licenseUrl: this.uploadsService.buildPublicUrl(
          this.uploadsService.assertKeyOwnedBy(dto.licenseKey, userId, [FileType.LICENSE]),
        ),
        licenseStatus: LicenseStatus.PENDING,
      },
      select: RENTER_FIELDS,
    });

    return updatedUser;
  }

  async approveLicense(adminId: string, userId: string, dto: ApproveLicenseDto) {
    await this.verifyAdmin(adminId);
    const user = await this.findUserById(userId);

    if (user.role !== Role.RENTER) {
      throw new BadRequestException(ERROR_MESSAGES.LICENSE_APPROVAL_RENTER_ONLY);
    }

    const updatedUser = await this.prisma.user.update({
      where: { id: userId },
      data: {
        licenseStatus: dto.status,
        licenseApprovedAt: dto.status === LicenseStatus.APPROVED ? new Date() : null,
      },
      select: RENTER_FIELDS,
    });

    if (dto.status === LicenseStatus.APPROVED) {
      await this.messagingService.notifyLicenseApproved(user.email, user.firstName, user.phone);
    } else if (dto.status === LicenseStatus.REJECTED) {
      await this.messagingService.notifyLicenseRejected(user.email, user.firstName, user.phone);
    }

    return updatedUser;
  }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: USER_PROFILE_FIELDS,
    });

    if (!user) {
      throw new NotFoundException(ERROR_MESSAGES.USER_NOT_FOUND);
    }

    return user;
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    try {
      const user = await this.prisma.user.update({
        where: { id: userId },
        data: dto,
        select: USER_PROFILE_FIELDS,
      });

      return user;
    } catch (error: any) {
      // Prisma P2002: unique constraint — email is the only unique field updated here
      if (error?.code === 'P2002') {
        throw new ConflictException('Email is already in use');
      }
      throw error;
    }
  }

  /**
   * Permanently delete the current renter's account (required by the App
   * Store / Play Store account-deletion policies).
   *
   * - Refused while the renter has a PENDING or ACCEPTED booking, so a merchant
   *   is never left with a live booking whose customer vanished.
   * - Past bookings are kept for the merchant's records with the renter link
   *   removed (Booking.renterId is ON DELETE SET NULL). KYC, refresh tokens,
   *   messages and reviews authored by the user are removed by cascade.
   * - Merchant and admin accounts are not self-deletable here because their
   *   vehicles and bookings belong to other people's history; they go through
   *   support.
   */
  async deleteAccount(userId: string) {
    const user = await this.findUserById(userId);

    if (user.role !== Role.RENTER) {
      throw new ForbiddenException(ERROR_MESSAGES.ACCOUNT_DELETE_RENTER_ONLY);
    }

    const activeBookings = await this.prisma.booking.count({
      where: {
        renterId: userId,
        status: { in: [BookingStatus.PENDING, BookingStatus.ACCEPTED] },
      },
    });

    if (activeBookings > 0) {
      throw new ConflictException(ERROR_MESSAGES.ACCOUNT_DELETE_ACTIVE_BOOKINGS);
    }

    await this.prisma.$transaction([
      this.prisma.oTP.deleteMany({ where: { phone: user.phone } }),
      this.prisma.user.delete({ where: { id: userId } }),
    ]);

    return { message: 'Your account has been deleted' };
  }

  async getPendingLicenses() {
    const users = await this.prisma.user.findMany({
      where: {
        role: Role.RENTER,
        licenseStatus: LicenseStatus.PENDING,
      },
      select: RENTER_FIELDS,
      orderBy: {
        createdAt: 'desc',
      },
    });

    return users;
  }

  // Private helper methods

  /**
   * Find user by ID or throw error
   */
  private async findUserById(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException(ERROR_MESSAGES.USER_NOT_FOUND);
    }

    return user;
  }

  /**
   * Verify user is admin
   */
  private async verifyAdmin(adminId: string) {
    const admin = await this.prisma.user.findUnique({
      where: { id: adminId },
    });

    if (!admin || admin.role !== Role.ADMIN) {
      throw new ForbiddenException(ERROR_MESSAGES.LICENSE_APPROVAL_ADMIN_ONLY);
    }

    return admin;
  }
}
