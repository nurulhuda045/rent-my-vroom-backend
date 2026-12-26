import {
  IsString,
  IsNumber,
  IsArray,
  IsOptional,
  IsBoolean,
  Min,
  IsInt,
  Max,
  IsDateString,
  IsEnum,
  ValidateIf,
  MaxLength,
  ArrayMaxSize,
} from 'class-validator';
import { VehicleKind, VehicleRegistration } from '../../generated/prisma/client';
import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';

const transformBooleanQueryValue = ({ value }: { value: unknown }) => {
  if (value === undefined || typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'string') {
    const normalizedValue = value.trim().toLowerCase();

    if (normalizedValue === 'true' || normalizedValue === '1') {
      return true;
    }

    if (normalizedValue === 'false' || normalizedValue === '0') {
      return false;
    }
  }

  return value;
};

export const VEHICLE_SEARCH_RADIUS_LIMITS = {
  MIN_KM: 1,
  MAX_KM: 500,
} as const;

export class CreateVehicleDto {
  @ApiProperty({ example: 'Toyota' })
  @IsString()
  @MaxLength(60)
  make: string;

  @ApiProperty({ example: 'Camry' })
  @IsString()
  @MaxLength(60)
  model: string;

  @ApiProperty({ example: 2022 })
  @IsInt()
  @Min(1900)
  @Max(2100)
  year: number;

  @ApiProperty({ example: 'Black' })
  @IsString()
  @MaxLength(40)
  color: string;

  @ApiProperty({
    example: 'KA01AB1234',
    required: false,
    description: 'Required for REGISTERED vehicles; leave out (or null) for LOW_SPEED_EV.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  licensePlate?: string | null;

  @ApiProperty({ enum: VehicleKind, required: false, default: VehicleKind.CAR })
  @IsOptional()
  @IsEnum(VehicleKind)
  vehicleKind?: VehicleKind;

  @ApiProperty({
    enum: VehicleRegistration,
    required: false,
    default: VehicleRegistration.REGISTERED,
    description:
      'LOW_SPEED_EV = electric two-wheeler up to 25 km/h with no number plate; bookable without a verified licence.',
  })
  @IsOptional()
  @IsEnum(VehicleRegistration)
  registrationType?: VehicleRegistration;

  @ApiProperty({
    required: false,
    description: 'Two-wheelers only (required for them). Ignored and stored as null for cars.',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsBoolean()
  helmetIncluded?: boolean | null;

  @ApiProperty({
    example: 80,
    description:
      'Price for each hour left over after whole days, capped at the day price. 0 = day rentals only (a part day costs a full day).',
  })
  @IsNumber()
  @Type(() => Number)
  @Min(0)
  @Max(100000)
  pricePerHour: number;

  @ApiProperty({ example: 75.0 })
  @IsNumber()
  @Type(() => Number)
  @Min(1)
  @Max(100000)
  pricePerDay: number;

  @ApiProperty({ example: 5 })
  @IsInt()
  @Min(1)
  @Max(60)
  seats: number;

  @ApiProperty({ example: 'Petrol' })
  @IsString()
  @MaxLength(30)
  fuelType: string;

  @ApiProperty({ example: 'Automatic' })
  @IsString()
  @MaxLength(30)
  transmission: string;

  @ApiProperty({ example: 50000, required: false })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2000000)
  mileage?: number;

  @ApiProperty({
    example: 'Comfortable sedan perfect for city driving',
    required: false,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiProperty({ example: ['AC', 'GPS', 'Bluetooth'], required: false })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(20)
  @MaxLength(40, { each: true })
  features?: string[];

  @ApiProperty({ example: ['vehicle-image/12/1706980301-abcd123.jpg'], required: false })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(10)
  imageKeys?: string[];

  @ApiProperty({ example: true, required: false })
  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean;
}

export class UpdateVehicleDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  make?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  model?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsInt()
  @Min(1900)
  @Max(2100)
  year?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  color?: string;

  @ApiProperty({
    example: 'KA01AB1234',
    required: false,
    description: 'Required for REGISTERED vehicles; leave out (or null) for LOW_SPEED_EV.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  licensePlate?: string | null;

  @ApiProperty({ enum: VehicleKind, required: false, default: VehicleKind.CAR })
  @IsOptional()
  @IsEnum(VehicleKind)
  vehicleKind?: VehicleKind;

  @ApiProperty({
    enum: VehicleRegistration,
    required: false,
    default: VehicleRegistration.REGISTERED,
    description:
      'LOW_SPEED_EV = electric two-wheeler up to 25 km/h with no number plate; bookable without a verified licence.',
  })
  @IsOptional()
  @IsEnum(VehicleRegistration)
  registrationType?: VehicleRegistration;

  @ApiProperty({
    required: false,
    description: 'Two-wheelers only (required for them). Ignored and stored as null for cars.',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsBoolean()
  helmetIncluded?: boolean | null;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  @Min(0)
  @Max(100000)
  pricePerHour?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  @Min(1)
  @Max(100000)
  pricePerDay?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  seats?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  fuelType?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  transmission?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2000000)
  mileage?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(20)
  @MaxLength(40, { each: true })
  features?: string[];

  @ApiProperty({ required: false })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(10)
  imageKeys?: string[];

  @ApiProperty({ required: false })
  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean;
}

export class FindVehiclesQueryDto {
  @ApiProperty({
    required: false,
    enum: VehicleRegistration,
    description: 'LOW_SPEED_EV lists only vehicles bookable without a verified licence',
  })
  @IsOptional()
  @IsEnum(VehicleRegistration)
  registrationType?: VehicleRegistration;

  @ApiProperty({ required: false, enum: VehicleKind })
  @IsOptional()
  @IsEnum(VehicleKind)
  vehicleKind?: VehicleKind;

  @ApiProperty({
    required: false,
    example: 'Electric',
    description: 'Fuel type, matched without regard to case (e.g. Electric, Petrol, Diesel)',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(30)
  fuelType?: string;

  @ApiProperty({ required: false, example: true })
  @IsOptional()
  @Transform(transformBooleanQueryValue)
  @IsBoolean()
  isAvailable?: boolean;

  @ApiProperty({
    required: false,
    example: '2026-03-08T10:00:00.000Z',
    description: 'Filter vehicles available from this date (ISO 8601)',
  })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiProperty({
    required: false,
    example: '2026-03-09T10:00:00.000Z',
    description: 'Filter vehicles available until this date (ISO 8601)',
  })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiProperty({
    required: false,
    example: 40.7128,
    description: 'Search origin latitude',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number;

  @ApiProperty({
    required: false,
    example: -74.006,
    description: 'Search origin longitude',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number;

  @ApiProperty({
    required: false,
    example: 25,
    description: 'Search radius in kilometers',
    minimum: VEHICLE_SEARCH_RADIUS_LIMITS.MIN_KM,
    maximum: VEHICLE_SEARCH_RADIUS_LIMITS.MAX_KM,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(VEHICLE_SEARCH_RADIUS_LIMITS.MIN_KM)
  @Max(VEHICLE_SEARCH_RADIUS_LIMITS.MAX_KM)
  radiusKm?: number;

  @ApiProperty({ required: false, example: 1, description: 'Page number (starts at 1)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiProperty({ required: false, example: 20, description: 'Page size (max 100)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
