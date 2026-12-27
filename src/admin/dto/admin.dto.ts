import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
  IsNotEmpty,
  MaxLength,
  Matches,
  IsISO8601,
} from 'class-validator';
import {
  BookingSource,
  BookingStatus,
  DeletionRequestStatus,
  KYCStatus,
  LicenseStatus,
  RegistrationStep,
  Role,
} from '../../generated/prisma/client';

export class AdminListQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 10;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z]{1,40}$/, { message: 'sortBy must be a field name' })
  sortBy?: string;

  @IsOptional()
  @Transform(({ value }) => (value === 'asc' ? 'asc' : 'desc'))
  sortOrder?: 'asc' | 'desc' = 'desc';
}

export class AdminUsersQueryDto extends AdminListQueryDto {
  @IsOptional()
  @IsEnum(Role)
  role?: Role;

  @IsOptional()
  @IsEnum(LicenseStatus)
  licenseStatus?: LicenseStatus;

  @IsOptional()
  @IsEnum(KYCStatus)
  kycStatus?: KYCStatus;

  @IsOptional()
  @IsEnum(RegistrationStep)
  registrationStep?: RegistrationStep;
}

export class AdminBookingsQueryDto extends AdminListQueryDto {
  @IsOptional()
  @IsEnum(BookingStatus)
  status?: BookingStatus;

  @IsOptional()
  @IsEnum(BookingSource)
  source?: BookingSource;

  @IsOptional()
  @IsUUID('4')
  merchantId?: string;

  @IsOptional()
  @IsUUID('4')
  vehicleId?: string;

  @IsOptional()
  @IsISO8601()
  dateFrom?: string;

  @IsOptional()
  @IsISO8601()
  dateTo?: string;
}

export class AdminVehiclesQueryDto extends AdminListQueryDto {
  @IsOptional()
  @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : undefined))
  isAvailable?: boolean;

  @IsOptional()
  @IsUUID('4')
  merchantId?: string;
}

export class AdminKycQueryDto extends AdminListQueryDto {
  @IsOptional()
  @IsEnum(KYCStatus)
  status?: KYCStatus;
}

export class AdminLicensesQueryDto extends AdminListQueryDto {
  @IsOptional()
  @IsEnum(LicenseStatus)
  status?: LicenseStatus;
}

export class AdminReviewsQueryDto extends AdminListQueryDto {
  @IsOptional()
  @IsUUID('4')
  merchantId?: string;
}

export class AdminMessagesQueryDto extends AdminListQueryDto {
  @IsOptional()
  @IsUUID('4')
  bookingId?: string;
}

export class AdminLicenseDecisionDto {
  @IsEnum(LicenseStatus)
  @IsIn([LicenseStatus.APPROVED, LicenseStatus.REJECTED])
  status: LicenseStatus;
}

export class AdminDeletionRequestsQueryDto extends AdminListQueryDto {
  @IsOptional()
  @IsEnum(DeletionRequestStatus)
  status?: DeletionRequestStatus;
}

export class AdminDeletionDecisionDto {
  @ApiProperty({
    example: 'All bookings are settled; account closed as requested.',
    description: 'Reason or feedback, emailed to the merchant',
    maxLength: 1000,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  note: string;
}

export class AdminKycDecisionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;
}

export class AdminDashboardActivityQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number = 12;
}
