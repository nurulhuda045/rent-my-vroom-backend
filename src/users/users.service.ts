import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { UploadLicenseDto, ApproveLicenseDto, UpdateProfileDto } from './dto/users.dto';
import {
  BookingPaymentStatus,
  BookingStatus,
  DeletionRequestStatus,
  KYCStatus,
  LicenseStatus,
  Role,
} from '../generated/prisma/client';
import { FileType } from '../uploads/dto/uploads.dto';
import { MessagingService } from '../messaging/messaging.service';
import { UploadsService } from '../uploads/uploads.service';
import { ERROR_MESSAGES, USER_PROFILE_FIELDS, RENTER_FIELDS } from '../common';
import { gstinMatchesState } from '../common/constants/indian-states';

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

    // The photo may be in the private KYC bucket: hand back a signed link.
    return this.uploadsService.withSignedLicenseUrl(updatedUser);
  }

  async approveLicense(adminId: string, userId: string, dto: ApproveLicenseDto) {
    await this.verifyAdmin(adminId);
    const user = await this.findUserById(userId);

    if (user.role !== Role.RENTER) {
      throw new BadRequestException(ERROR_MESSAGES.LICENSE_APPROVAL_RENTER_ONLY);
    }

    if (dto.status === LicenseStatus.APPROVED) {
      const kyc = await this.prisma.kYC.findUnique({
        where: { userId },
        select: { licenseExpiryDate: true, status: true },
      });
      // A licence is approved only through a reviewed KYC submission; this
      // older route can't approve a renter who never sent one (bookings
      // check only licenseStatus).
      if (!kyc || kyc.status !== KYCStatus.APPROVED) {
        throw new BadRequestException(ERROR_MESSAGES.LICENSE_APPROVAL_NEEDS_KYC);
      }
      if (kyc.licenseExpiryDate <= new Date()) {
        throw new BadRequestException(ERROR_MESSAGES.KYC_LICENCE_EXPIRED);
      }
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

    return this.uploadsService.withSignedLicenseUrl(user);
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    await this.checkGstinMatchesState(userId, dto);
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

  /** A GSTIN starts with its state's code (27 = Maharashtra), so it must match the business's state. */
  private async checkGstinMatchesState(userId: string, dto: UpdateProfileDto) {
    if (dto.gstNumber === undefined && dto.state === undefined) return;
    const current =
      dto.gstNumber !== undefined && dto.state !== undefined
        ? null
        : await this.prisma.user.findUnique({
            where: { id: userId },
            select: { gstNumber: true, state: true },
          });
    const gstNumber = dto.gstNumber ?? current?.gstNumber;
    const state = dto.state ?? current?.state;
    if (!gstinMatchesState(gstNumber, state)) {
      throw new BadRequestException(ERROR_MESSAGES.GSTIN_STATE_MISMATCH);
    }
  }

  /**
   * Delete the current user's account (required by the App Store / Play Store
   * account-deletion policies). Admin accounts are closed through support.
   */
  async deleteAccount(userId: string) {
    const user = await this.findUserById(userId);

    if (user.role === Role.RENTER) {
      return this.deleteRenterAccount(user);
    }
    if (user.role === Role.MERCHANT) {
      // Merchants go through an admin review (requestMerchantDeletion).
      throw new ForbiddenException(ERROR_MESSAGES.ACCOUNT_DELETE_MERCHANT_NEEDS_REVIEW);
    }
    throw new ForbiddenException(ERROR_MESSAGES.ACCOUNT_DELETE_NOT_ALLOWED);
  }

  // ---------------------------------------------------------------------------
  // Merchant account deletion: the merchant asks, an admin decides.
  // ---------------------------------------------------------------------------

  /** Bookings that must be finished before a merchant account can be closed. */
  countBlockingMerchantBookings(merchantId: string, client: any = this.prisma): Promise<number> {
    return client.booking.count({
      where: {
        merchantId,
        OR: [
          // Unpaid requests are invisible to the merchant and are released
          // when the account closes. (paymentStatus is null for walk-ins.)
          {
            status: { in: [BookingStatus.PENDING, BookingStatus.ACCEPTED] },
            paymentStatus: null,
          },
          {
            status: { in: [BookingStatus.PENDING, BookingStatus.ACCEPTED] },
            paymentStatus: { not: BookingPaymentStatus.UNPAID },
          },
          { paymentStatus: BookingPaymentStatus.REFUND_PENDING },
        ],
      },
    });
  }

  async requestMerchantDeletion(userId: string, reason?: string) {
    const user = await this.findUserById(userId);
    if (user.role !== Role.MERCHANT) {
      throw new ForbiddenException(ERROR_MESSAGES.DELETION_REQUEST_MERCHANT_ONLY);
    }

    let request;
    try {
      request = await this.prisma.accountDeletionRequest.create({
        data: { userId, reason: reason?.trim() || null },
      });
    } catch (error: any) {
      if (error?.code === 'P2002') {
        throw new ConflictException(ERROR_MESSAGES.DELETION_REQUEST_ALREADY_PENDING);
      }
      throw error;
    }

    return this.presentDeletionRequest(request, await this.countBlockingMerchantBookings(userId));
  }

  /** The merchant's latest request, or null if they never made one. */
  async getMyDeletionRequest(userId: string) {
    const request = await this.prisma.accountDeletionRequest.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
    if (!request) return null;
    return this.presentDeletionRequest(request, await this.countBlockingMerchantBookings(userId));
  }

  async withdrawMyDeletionRequest(userId: string) {
    const result = await this.prisma.accountDeletionRequest.updateMany({
      where: { userId, status: DeletionRequestStatus.PENDING },
      data: { status: DeletionRequestStatus.WITHDRAWN },
    });
    if (result.count === 0) {
      throw new NotFoundException(ERROR_MESSAGES.DELETION_REQUEST_NONE_PENDING);
    }
    return this.getMyDeletionRequest(userId);
  }

  private presentDeletionRequest(
    request: {
      id: string;
      status: DeletionRequestStatus;
      reason: string | null;
      reviewNote: string | null;
      createdAt: Date;
      reviewedAt: Date | null;
    },
    blockingBookings: number,
  ) {
    return {
      id: request.id,
      status: request.status,
      reason: request.reason,
      reviewNote: request.reviewNote,
      createdAt: request.createdAt,
      reviewedAt: request.reviewedAt,
      // Bookings to reject, complete or cancel before an admin can approve.
      blockingBookings,
    };
  }

  /**
   * Renter: the row is removed.
   *
   * - Refused while the renter has a PENDING or ACCEPTED booking, so a merchant
   *   is never left with a live booking whose customer vanished.
   * - Past bookings are kept for the merchant's records with the renter link
   *   removed (Booking.renterId is ON DELETE SET NULL). KYC, refresh tokens,
   *   messages and reviews authored by the user are removed by cascade.
   */
  private async deleteRenterAccount(user: { id: string; phone: string }) {
    const activeBookings = await this.prisma.booking.count({
      where: {
        renterId: user.id,
        status: { in: [BookingStatus.PENDING, BookingStatus.ACCEPTED] },
      },
    });

    if (activeBookings > 0) {
      throw new ConflictException(ERROR_MESSAGES.ACCOUNT_DELETE_ACTIVE_BOOKINGS);
    }

    await this.prisma.$transaction([
      this.prisma.oTP.deleteMany({ where: { phone: user.phone } }),
      this.prisma.user.delete({ where: { id: user.id } }),
    ]);

    return { message: 'Your account has been deleted' };
  }

  /**
   * Close a merchant account (called when an admin approves the merchant's
   * deletion request). The personal details are erased, but the row is kept. Deleting it would cascade to the merchant's vehicles and
   * bookings, wiping renters' trip history and the tax invoices (which must
   * be kept for GST). Invoices keep their own snapshot of the seller details.
   *
   * - Refused while a booking the merchant can see is PENDING or ACCEPTED
   *   (reject, complete or cancel it first), or while a refund is in flight.
   * - Unpaid requests (the merchant never saw them) are cancelled. Their open
   *   payment orders stay open, so a checkout finishing afterwards is still
   *   verified and then refunded automatically.
   * - Phone and email are freed, so the same number can sign up again as a
   *   new account. Sessions, KYC, sign-in codes and the merchant's own chat
   *   messages are removed.
   * - Vehicles without bookings are deleted; the rest are switched off and
   *   their number plate freed so the car can be listed again by someone else.
   */
  async closeMerchantAccount(
    user: { id: string; phone: string },
    // Runs inside the same transaction first, e.g. to claim the approved
    // request, so the closure and the decision commit together.
    beforeClose?: (tx: any) => Promise<void>,
  ) {
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      if (beforeClose) await beforeClose(tx);

      // Take each car's booking lock (same key as BookingsService) so no new
      // request can slip in while the account is being closed.
      const vehicles = await tx.vehicle.findMany({
        where: { merchantId: user.id },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      for (const vehicle of vehicles) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${vehicle.id}))`;
      }

      const releasedRequests = await tx.booking.findMany({
        where: {
          merchantId: user.id,
          status: BookingStatus.PENDING,
          paymentStatus: BookingPaymentStatus.UNPAID,
        },
        select: { id: true },
      });
      const releasedIds = releasedRequests.map((b) => b.id);
      if (releasedIds.length > 0) {
        await tx.booking.updateMany({
          where: { id: { in: releasedIds }, status: BookingStatus.PENDING },
          data: {
            status: BookingStatus.CANCELLED,
            cancelledAt: now,
            cancellationReason: 'Merchant closed their account',
          },
        });
        // Open payment orders are left open on purpose: a renter may be in
        // the middle of checkout. If that payment completes, verifyPayment
        // finds the booking closed and refunds it.
      }

      const blocking = await this.countBlockingMerchantBookings(user.id, tx);
      if (blocking > 0) {
        // Rolls back the cancellations above too.
        throw new ConflictException(ERROR_MESSAGES.ACCOUNT_DELETE_MERCHANT_ACTIVE_BOOKINGS);
      }

      await tx.vehicle.deleteMany({ where: { merchantId: user.id, bookings: { none: {} } } });
      const kept = await tx.vehicle.findMany({
        where: { merchantId: user.id },
        select: { id: true, licensePlate: true },
      });
      for (const vehicle of kept) {
        await tx.vehicle.update({
          where: { id: vehicle.id },
          data: {
            isAvailable: false,
            // Frees the plate for a new listing; low-speed EVs have none.
            ...(vehicle.licensePlate
              ? { licensePlate: `${vehicle.licensePlate}#deleted-${vehicle.id.slice(0, 8)}` }
              : {}),
          },
        });
      }

      await tx.message.deleteMany({ where: { senderId: user.id } });
      await tx.refreshToken.deleteMany({ where: { userId: user.id } });
      await tx.kYC.deleteMany({ where: { userId: user.id } });
      await tx.oTP.deleteMany({ where: { phone: user.phone } });

      await tx.user.update({
        where: { id: user.id },
        data: {
          deletedAt: now,
          // Not a phone number, so nobody can sign in to this row again.
          phone: `deleted:${user.id}`,
          email: null,
          firstName: null,
          lastName: null,
          businessName: 'Deleted merchant',
          gstNumber: null,
          licenseUrl: null,
          addressLine1: null,
          addressLine2: null,
          city: null,
          state: null,
          postalCode: null,
          country: null,
          latitude: null,
          longitude: null,
          phoneVerified: false,
          registrationStep: null,
        },
      });
    });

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

    return Promise.all(users.map((user) => this.uploadsService.withSignedLicenseUrl(user)));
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
