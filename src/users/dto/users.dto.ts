import {
  IsString,
  IsEnum,
  IsOptional,
  IsIn,
  IsNumber,
  Min,
  Max,
  MaxLength,
  IsEmail,
  Matches,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIndia, IsIndianPinCode, IsIndianState } from '../../common/validation/indian-address';
import { LicenseStatus } from '../../generated/prisma/client';

export class UploadLicenseDto {
  @ApiProperty({ example: 'license/12/1706980301-abcd123.jpg' })
  @IsString()
  licenseKey: string;
}

export class ApproveLicenseDto {
  @ApiProperty({
    enum: [LicenseStatus.APPROVED, LicenseStatus.REJECTED],
    example: LicenseStatus.APPROVED,
  })
  @IsEnum(LicenseStatus)
  @IsIn([LicenseStatus.APPROVED, LicenseStatus.REJECTED])
  status: LicenseStatus;
}

export class UpdateProfileDto {
  // NOTE: phone is intentionally not editable here — it is the login identity
  // and can only change through an OTP-verified flow.

  @ApiProperty({ required: false })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiProperty({ required: false, example: '27AAPFU0939F1ZV', description: 'GSTIN (merchants)' })
  @IsOptional()
  @Matches(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, {
    message: 'gstNumber must be a valid 15-character GSTIN',
  })
  gstNumber?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  firstName?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  lastName?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  businessName?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  addressLine1?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  addressLine2?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  city?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @IsIndianState()
  state?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @IsIndianPinCode()
  postalCode?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @IsIndia()
  country?: string;

  @ApiProperty({ required: false, example: 40.7128 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number;

  @ApiProperty({ required: false, example: -74.006 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number;
}

export class CreateDeletionRequestDto {
  @ApiProperty({
    required: false,
    maxLength: 1000,
    example: 'Closing my rental business',
    description: 'Why the merchant wants to close the account (shown to admins)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}
