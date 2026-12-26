import {
  IsEmail,
  IsString,
  IsEnum,
  IsOptional,
  Matches,
  IsNumber,
  Min,
  Max,
  MaxLength,
  IsNotEmpty,
  IsDateString,
  Length,
  IsNumberString,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { Role } from '../../generated/prisma/client';
import { IsIndia, IsIndianPinCode, IsIndianState } from '../../common/validation/indian-address';

// WhatsApp OTP Authentication DTOs

export class SendOTPDto {
  @ApiProperty({ example: '+919876543210', description: 'Phone number in E.164 format' })
  @IsString()
  @Matches(/^\+[1-9]\d{1,14}$/, {
    message: 'Phone number must be in E.164 format (e.g., +919876543210)',
  })
  phone: string;

  @ApiProperty({ enum: Role, example: Role.RENTER, description: 'User role: RENTER or MERCHANT' })
  @IsEnum(Role)
  role: Role;
}

export class VerifyOTPDto {
  @ApiProperty({ example: '+919876543210', description: 'Phone number in E.164 format' })
  @IsString()
  @Matches(/^\+[1-9]\d{1,14}$/, { message: 'Phone number must be in E.164 format' })
  phone: string;

  @ApiProperty({ example: '123456', description: '6-digit OTP code' })
  @IsString()
  @Length(6, 6)
  @IsNumberString({ no_symbols: true })
  otp: string;

  @ApiProperty({ enum: Role, example: Role.RENTER, description: 'User role: RENTER or MERCHANT' })
  @IsEnum(Role)
  role: Role;
}

export class CompleteRenterProfileDto {
  @ApiProperty({ example: 'John' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  firstName: string;

  @ApiProperty({ example: 'Doe' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  lastName: string;

  @ApiProperty({
    example: 'john.doe@example.com',
    required: false,
    description: 'Email is optional',
  })
  @IsOptional()
  @IsEmail()
  email?: string;
}

export class CompleteMerchantProfileDto {
  @ApiProperty({ example: 'John' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  firstName: string;

  @ApiProperty({ example: 'Doe' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  lastName: string;

  @ApiProperty({
    example: 'john.doe@example.com',
    required: false,
    description: 'Email is optional',
  })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiProperty({ example: 'My Business' })
  @IsString()
  businessName: string;

  @ApiProperty({ required: false, example: '27AAPFU0939F1ZV', description: 'GSTIN (merchants)' })
  @IsOptional()
  @Matches(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, {
    message: 'gstNumber must be a valid 15-character GSTIN',
  })
  gstNumber?: string;

  @ApiProperty({ example: '123 Main St' })
  @IsString()
  addressLine1: string;

  @ApiProperty({ example: 'Suite 100', required: false })
  @IsOptional()
  @IsString()
  addressLine2?: string;

  @ApiProperty({ example: 'New York' })
  @IsString()
  city: string;

  @ApiProperty({ example: 'Maharashtra' })
  @IsString()
  @IsIndianState()
  state: string;

  @ApiProperty({ example: '400001' })
  @IsString()
  @IsIndianPinCode()
  postalCode: string;

  @ApiProperty({ example: 'India' })
  @IsString()
  @IsIndia()
  country: string;

  @ApiProperty({ example: 40.7128, required: false })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number;

  @ApiProperty({ example: -74.006, required: false })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number;
}

export class SubmitKYCDto {
  @ApiProperty({ example: 'DL1234567890' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  licenseNumber: string;

  @ApiProperty({ example: 'license/12/1706980301-abcd123.jpg' })
  @IsString()
  licenseImageKey: string;

  @ApiProperty({ example: 'holder-photo/12/1706980301-selfie.jpg' })
  @IsString()
  holderPhotoKey: string;

  @ApiProperty({ example: '2030-12-31', description: 'License expiry date in YYYY-MM-DD format' })
  @IsDateString()
  licenseExpiryDate: string;
}

export class RefreshTokenDto {
  @ApiProperty()
  @IsString()
  refreshToken: string;
}
