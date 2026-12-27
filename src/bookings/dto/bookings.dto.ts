import {
  IsUUID,
  IsDateString,
  IsString,
  IsOptional,
  IsEnum,
  IsNumber,
  IsBoolean,
  IsEmail,
  Min,
  MaxLength,
  IsNotEmpty,
  IsInt,
  Max,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { BookingMode, BookingSource, PaymentMethod } from '../../generated/prisma/client';

/** Largest rupee amount the money columns (Decimal(10,2)) can hold, rounded down. */
export const MAX_RUPEE_AMOUNT = 9_999_999;

/** By the day or by the hour, and the hours for an hourly booking. */
class BookingModeFields {
  @ApiProperty({
    enum: BookingMode,
    required: false,
    default: BookingMode.DAILY,
    description:
      'DAILY: calendar days from the pick-up date to the endDate day, both counted (India time), due back 11:59 PM on the last day. HOURLY: 1 to 23 whole hours at the hourly price, due back at pick-up + hours. Never mixed.',
  })
  @IsOptional()
  @IsEnum(BookingMode)
  bookingMode?: BookingMode;

  @ApiProperty({
    required: false,
    minimum: 1,
    maximum: 23,
    description: 'HOURLY only: whole hours',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(23)
  hours?: number;
}

export class CreateBookingDto extends BookingModeFields {
  @ApiProperty({ example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890', format: 'uuid' })
  @IsUUID('4')
  vehicleId: string;

  @ApiProperty({ example: '2024-02-01T10:00:00Z' })
  @IsDateString()
  startDate: string;

  @ApiProperty({ example: '2024-02-05T10:00:00Z' })
  @IsDateString()
  endDate: string;

  @ApiProperty({ example: 'Need the car for a weekend trip', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  renterNotes?: string;
}

export class BookingQuoteQueryDto extends BookingModeFields {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  vehicleId: string;

  @ApiProperty({ example: '2027-01-10T10:00:00Z' })
  @IsDateString()
  startDate: string;

  @ApiProperty({ example: '2027-01-12T10:00:00Z' })
  @IsDateString()
  endDate: string;
}

export class UpdateBookingStatusDto {
  @ApiProperty({ example: 'Approved for rental', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  merchantNotes?: string;
}

export class MerchantCancelBookingDto {
  @ApiProperty({
    example: 'The car failed its service check and is off the road',
    description: 'Shown to the renter in the cancellation email',
    maxLength: 500,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;
}

export class CreateOfflineBookingDto extends BookingModeFields {
  @ApiProperty({ example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890', format: 'uuid' })
  @IsUUID('4')
  vehicleId: string;

  @ApiProperty({ example: '2026-04-10T10:00:00Z' })
  @IsDateString()
  startDate: string;

  @ApiProperty({ example: '2026-04-12T10:00:00Z' })
  @IsDateString()
  endDate: string;

  @ApiProperty({ example: 'Rahul Sharma' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  offlineCustomerName: string;

  @ApiProperty({ example: '+919876543210' })
  @IsString()
  offlineCustomerPhone: string;

  @ApiProperty({ example: 'rahul@example.com', required: false })
  @IsOptional()
  @IsEmail()
  offlineCustomerEmail?: string;

  @ApiProperty({ example: 'Walked in on Saturday evening', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  offlineCustomerNotes?: string;

  @ApiProperty({
    example: 2500,
    required: false,
    description: 'Override the computed totalPrice (e.g. walk-in discount).',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_RUPEE_AMOUNT)
  totalPrice?: number;

  @ApiProperty({ enum: PaymentMethod, required: false })
  @IsOptional()
  @IsEnum(PaymentMethod)
  paymentMethod?: PaymentMethod;

  @ApiProperty({
    example: 2500,
    required: false,
    description: 'Amount collected by the merchant at booking time.',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_RUPEE_AMOUNT)
  amountCollected?: number;

  @ApiProperty({ example: 'Paid via Paytm UPI', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  paymentNote?: string;

  @ApiProperty({
    example: false,
    required: false,
    description:
      'Create the booking directly as COMPLETED (for back-dated walk-ins that already finished).',
  })
  @IsOptional()
  @IsBoolean()
  createAsCompleted?: boolean;

  @ApiProperty({ example: 'Customer paid full amount in cash', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  merchantNotes?: string;
}

export class UpdateOfflinePaymentDto {
  @ApiProperty({ enum: PaymentMethod })
  @IsEnum(PaymentMethod)
  paymentMethod: PaymentMethod;

  @ApiProperty({ example: 2500 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_RUPEE_AMOUNT)
  amountCollected: number;

  @ApiProperty({ example: 'Paid via UPI ref #1234', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  paymentNote?: string;
}

export class MerchantBookingsQueryDto {
  @ApiProperty({
    enum: BookingSource,
    required: false,
    description: 'Filter bookings by source (ONLINE or OFFLINE). Omit for all.',
  })
  @IsOptional()
  @IsEnum(BookingSource)
  source?: BookingSource;
}

export class CompleteBookingDto {
  @ApiProperty({
    required: false,
    example: '2027-01-12T19:10:00.000Z',
    description:
      'When the vehicle actually came back (defaults to now). Past the return due time plus 30 minutes, a late charge is added, paid at the counter.',
  })
  @IsOptional()
  @IsDateString()
  returnedAt?: string;
}

export class ReturnQuoteQueryDto {
  @ApiProperty({ required: false, description: 'Return time to price (defaults to now)' })
  @IsOptional()
  @IsDateString()
  returnedAt?: string;
}

export class CreateExtensionDto {
  @ApiProperty({
    example: '2027-01-14T18:29:00.000Z',
    description:
      'DAILY: any time on the new return day (due back 11:59 PM India time). HOURLY: pick-up + new total hours.',
  })
  @IsDateString()
  newEndDate: string;

  @ApiProperty({
    required: false,
    minimum: 2,
    maximum: 23,
    description: 'HOURLY only: the new total hours',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(23)
  hours?: number;
}

export class DeclineExtensionDto {
  @ApiProperty({ required: false, example: 'The scooter is booked right after', maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
