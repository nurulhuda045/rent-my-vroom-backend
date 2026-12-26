import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateVehicleDto, FindVehiclesQueryDto, UpdateVehicleDto } from './dto/vehicles.dto';
import {
  Prisma,
  Role,
  Vehicle,
  VehicleKind,
  VehicleRegistration,
} from '../generated/prisma/client';
import {
  ERROR_MESSAGES,
  SUCCESS_MESSAGES,
  MERCHANT_FIELDS,
  PUBLIC_MERCHANT_FIELDS,
  PAGINATION,
  GeoUtils,
} from '../common';
import { FileType } from '../uploads/dto/uploads.dto';
import { UploadsService } from '../uploads/uploads.service';

type VehicleSearchCriteria = {
  isAvailable?: boolean;
  registrationType?: VehicleRegistration;
  vehicleKind?: VehicleKind;
  fuelType?: string;
  startDate?: Date;
  endDate?: Date;
  latitude?: number;
  longitude?: number;
  radiusKm?: number;
};

type ListingShapeInput = {
  vehicleKind?: VehicleKind;
  registrationType?: VehicleRegistration;
  licensePlate?: string | null;
  fuelType?: string;
  helmetIncluded?: boolean | null;
};

type ListingShape = {
  vehicleKind: VehicleKind;
  registrationType: VehicleRegistration;
  licensePlate: string | null;
  helmetIncluded: boolean | null;
};

/** Adds `requiresLicence`, which the apps use to gate booking. */
export function withLicenceFlag<T extends { registrationType: VehicleRegistration }>(vehicle: T) {
  return {
    ...vehicle,
    requiresLicence: vehicle.registrationType !== VehicleRegistration.LOW_SPEED_EV,
  };
}

/** "mh-01 ab 1234" -> "MH01AB1234". */
export function normalisePlate(plate: string): string {
  return plate.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Indian number plates: state code, RTO number, up to 3 series letters and up
 * to 4 digits (MH01AB1234, DL3CAB1234, KA05M1234), or Bharat series (22BH1234AA).
 */
export function isValidIndianPlate(plate: string): boolean {
  return (
    /^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{1,4}$/.test(plate) ||
    /^[0-9]{2}BH[0-9]{4}[A-Z]{1,2}$/.test(plate)
  );
}

type VehicleDistanceRow = {
  id: string;
  distanceKm: number;
};

@Injectable()
export class VehiclesService {
  constructor(
    private prisma: PrismaService,
    private uploadsService: UploadsService,
  ) {}

  async create(merchantId: string, dto: CreateVehicleDto) {
    // Verify user is a merchant
    await this.verifyMerchant(merchantId);

    const shape = this.resolveListingShape(dto);

    // Check if license plate already exists
    if (shape.licensePlate) {
      await this.checkLicensePlateUnique(shape.licensePlate);
    }
    this.checkPricesAndYear(dto);

    const vehicle = await this.prisma.vehicle.create({
      data: {
        ...this.mapCreateVehicleAssetKeys(dto, merchantId),
        ...shape,
        merchantId,
      },
      include: {
        merchant: {
          select: MERCHANT_FIELDS,
        },
      },
    });

    return withLicenceFlag(vehicle);
  }

  async findAll(query: FindVehiclesQueryDto = {}) {
    const criteria = this.normalizeSearchCriteria(query);

    if (this.hasGeoSearch(criteria)) {
      const results = (await this.findAllWithinRadius(criteria)).map(withLicenceFlag);
      const { skip, take } = this.buildPagination(query);
      return take === undefined ? results : results.slice(skip, skip + take);
    }

    const vehicles = await this.prisma.vehicle.findMany({
      where: this.buildVehicleWhereInput(criteria),
      include: { merchant: { select: PUBLIC_MERCHANT_FIELDS } },
      orderBy: {
        createdAt: 'desc',
      },
      ...this.buildPagination(query),
    });
    return vehicles.map(withLicenceFlag);
  }

  /**
   * Optional paging. Without `page`/`limit` the full list is returned (keeps
   * the existing array response for current clients); `limit` is capped.
   */
  private buildPagination(query: FindVehiclesQueryDto): { skip?: number; take?: number } {
    if (query.page === undefined && query.limit === undefined) {
      return {};
    }
    const take = Math.min(query.limit ?? PAGINATION.DEFAULT_LIMIT, PAGINATION.MAX_LIMIT);
    const page = Math.max(query.page ?? PAGINATION.DEFAULT_PAGE, 1);
    return { skip: (page - 1) * take, take };
  }

  async findMyVehicles(merchantId: string) {
    const vehicles = await this.prisma.vehicle.findMany({
      where: { merchantId },
      orderBy: {
        createdAt: 'desc',
      },
    });

    return vehicles.map(withLicenceFlag);
  }

  async findOne(id: string) {
    const vehicle = await this.prisma.vehicle.findUnique({
      // A closed merchant account's cars are no longer listed.
      where: { id, merchant: { deletedAt: null } },
      include: {
        merchant: {
          select: PUBLIC_MERCHANT_FIELDS,
        },
        // Upcoming busy windows so the app can grey out unavailable dates.
        bookings: {
          where: {
            status: {
              in: ['ACCEPTED', 'PENDING'],
            },
            endDate: { gt: new Date() },
          },
          select: {
            startDate: true,
            endDate: true,
          },
          orderBy: { startDate: 'asc' },
        },
      },
    });

    if (!vehicle) {
      throw new NotFoundException(ERROR_MESSAGES.VEHICLE_NOT_FOUND);
    }

    return withLicenceFlag(vehicle);
  }

  async update(id: string, merchantId: string, dto: UpdateVehicleDto) {
    const vehicle = await this.findVehicleById(id);
    this.verifyOwnership(vehicle.merchantId, merchantId);

    const shape = this.resolveListingShape(dto, vehicle);
    this.checkPricesAndYear(dto, vehicle);
    const shapeChanged =
      shape.vehicleKind !== vehicle.vehicleKind ||
      shape.registrationType !== vehicle.registrationType ||
      shape.licensePlate !== vehicle.licensePlate;

    if (!shapeChanged) {
      const updated = await this.prisma.vehicle.update({
        where: { id },
        data: { ...this.mapUpdateVehicleAssetKeys(dto, merchantId), ...shape },
      });
      return withLicenceFlag(updated);
    }

    if (shape.licensePlate && shape.licensePlate !== vehicle.licensePlate) {
      await this.checkLicensePlateUnique(shape.licensePlate, id);
    }

    // Renters booked under the old type (e.g. without a licence for a
    // low-speed EV), so the type is frozen while upcoming trips exist. The
    // check and the write take the same per-vehicle lock as booking creation,
    // so a booking can't slip in between them.
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
      const upcoming = await tx.booking.count({
        where: {
          vehicleId: id,
          status: { in: ['PENDING', 'ACCEPTED'] },
          endDate: { gt: new Date() },
        },
      });
      if (upcoming > 0) {
        throw new ConflictException(ERROR_MESSAGES.VEHICLE_TYPE_CHANGE_BLOCKED);
      }
      return tx.vehicle.update({
        where: { id },
        data: { ...this.mapUpdateVehicleAssetKeys(dto, merchantId), ...shape },
      });
    });

    return withLicenceFlag(updated);
  }

  async remove(id: string, merchantId: string) {
    const vehicle = await this.findVehicleById(id);
    this.verifyOwnership(vehicle.merchantId, merchantId);

    // Deleting a vehicle cascades to its bookings (and their messages and
    // reviews). Refuse while any booking exists so renters' trips and the
    // merchant's history are never silently wiped.
    const bookingCount = await this.prisma.booking.count({ where: { vehicleId: id } });
    if (bookingCount > 0) {
      throw new ConflictException(ERROR_MESSAGES.VEHICLE_HAS_BOOKINGS);
    }

    await this.prisma.vehicle.delete({
      where: { id },
    });

    return { message: SUCCESS_MESSAGES.VEHICLE_DELETED };
  }

  // Private helper methods

  /**
   * Verify user is a merchant
   */
  private async verifyMerchant(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException(ERROR_MESSAGES.USER_NOT_FOUND);
    }

    if (user.role !== Role.MERCHANT) {
      throw new ForbiddenException(ERROR_MESSAGES.MERCHANT_ONLY);
    }

    return user;
  }

  /**
   * Check if license plate is unique
   */
  private async checkLicensePlateUnique(licensePlate: string, excludeVehicleId?: string) {
    // Older listings may have been saved with spaces or dashes ("MH 01 AB
    // 1234"), so compare plates with those taken out.
    const plate = normalisePlate(licensePlate);
    const existing = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Vehicle"
      WHERE regexp_replace(upper("licensePlate"), '[^A-Z0-9]', '', 'g') = ${plate}
      ${excludeVehicleId ? Prisma.sql`AND id <> ${excludeVehicleId}::uuid` : Prisma.empty}
      LIMIT 1
    `;

    if (existing.length > 0) {
      throw new ConflictException(ERROR_MESSAGES.VEHICLE_LICENSE_EXISTS);
    }
  }

  /**
   * The plate to store: written without spaces or dashes in capitals
   * ("MH01AB1234"). A plate the merchant left as it was keeps its stored form,
   * so older listings aren't treated as changed; a new plate must look like an
   * Indian number plate.
   */
  private resolvePlate(input: string | null | undefined, current?: string | null): string | null {
    if (input === undefined) return current?.trim() ? current : null;
    if (input === null || !input.trim()) return null;
    const plate = normalisePlate(input);
    if (current && normalisePlate(current) === plate) return current;
    if (!isValidIndianPlate(plate)) {
      throw new BadRequestException(ERROR_MESSAGES.VEHICLE_PLATE_INVALID);
    }
    return plate;
  }

  /** The hourly price can't be above the day price, and the year can't be in the future. */
  private checkPricesAndYear(
    input: { pricePerDay?: number; pricePerHour?: number; year?: number },
    current?: Vehicle,
  ) {
    const perDay = Number(input.pricePerDay ?? current?.pricePerDay ?? 0);
    const perHour = Number(input.pricePerHour ?? current?.pricePerHour ?? 0);
    if (perHour > 0 && perHour > perDay) {
      throw new BadRequestException(ERROR_MESSAGES.VEHICLE_HOURLY_ABOVE_DAILY);
    }
    if (input.year !== undefined && input.year > new Date().getFullYear() + 1) {
      throw new BadRequestException(ERROR_MESSAGES.VEHICLE_YEAR_INVALID);
    }
  }

  /**
   * Works out the listing's kind, registration, plate and helmet from the
   * request (and, on update, the stored vehicle), enforcing:
   * - LOW_SPEED_EV only for electric two-wheelers, with no number plate;
   * - REGISTERED vehicles always have a number plate;
   * - helmet info is required for two-wheelers and null for cars.
   */
  private resolveListingShape(input: ListingShapeInput, current?: Vehicle): ListingShape {
    const vehicleKind = input.vehicleKind ?? current?.vehicleKind ?? VehicleKind.CAR;
    const registrationType =
      input.registrationType ?? current?.registrationType ?? VehicleRegistration.REGISTERED;
    const fuelType = input.fuelType ?? current?.fuelType ?? '';
    const licensePlate = this.resolvePlate(input.licensePlate, current?.licensePlate);

    if (registrationType === VehicleRegistration.LOW_SPEED_EV) {
      if (vehicleKind !== VehicleKind.TWO_WHEELER) {
        throw new BadRequestException(ERROR_MESSAGES.VEHICLE_LOW_SPEED_TWO_WHEELER);
      }
      if (fuelType.trim().toLowerCase() !== 'electric') {
        throw new BadRequestException(ERROR_MESSAGES.VEHICLE_LOW_SPEED_ELECTRIC);
      }
      if (licensePlate) {
        throw new BadRequestException(ERROR_MESSAGES.VEHICLE_LOW_SPEED_NO_PLATE);
      }
    } else if (!licensePlate) {
      throw new BadRequestException(ERROR_MESSAGES.VEHICLE_PLATE_REQUIRED);
    }

    let helmetIncluded: boolean | null = null;
    if (vehicleKind === VehicleKind.TWO_WHEELER) {
      const helmet =
        input.helmetIncluded !== undefined ? input.helmetIncluded : current?.helmetIncluded;
      if (typeof helmet !== 'boolean') {
        throw new BadRequestException(ERROR_MESSAGES.VEHICLE_HELMET_REQUIRED);
      }
      helmetIncluded = helmet;
    }

    return { vehicleKind, registrationType, licensePlate, helmetIncluded };
  }

  /**
   * Find vehicle by ID or throw error
   */
  private async findVehicleById(id: string) {
    const vehicle = await this.prisma.vehicle.findUnique({
      where: { id },
    });

    if (!vehicle) {
      throw new NotFoundException(ERROR_MESSAGES.VEHICLE_NOT_FOUND);
    }

    return vehicle;
  }

  private mapCreateVehicleAssetKeys(dto: CreateVehicleDto, merchantId: string) {
    const { imageKeys, ...rest } = dto;

    return {
      ...rest,
      images: imageKeys ? this.buildOwnedImageUrls(imageKeys, merchantId) : undefined,
    };
  }

  private mapUpdateVehicleAssetKeys(dto: UpdateVehicleDto, merchantId: string) {
    const { imageKeys, ...rest } = dto;

    if (!imageKeys) {
      return rest;
    }

    return {
      ...rest,
      images: this.buildOwnedImageUrls(imageKeys, merchantId),
    };
  }

  private buildOwnedImageUrls(imageKeys: string[], merchantId: string) {
    return imageKeys.map((key) =>
      this.uploadsService.buildPublicUrl(
        this.uploadsService.assertKeyOwnedBy(key, merchantId, [FileType.VEHICLE_IMAGE]),
      ),
    );
  }

  private normalizeSearchCriteria(query: FindVehiclesQueryDto): VehicleSearchCriteria {
    this.validateGeoSearch(query);

    const startDate = query.startDate ? new Date(query.startDate) : undefined;
    const endDate = query.startDate
      ? query.endDate
        ? new Date(query.endDate)
        : this.getDefaultSearchEndDate(query.startDate)
      : undefined;

    if (startDate && endDate && endDate <= startDate) {
      throw new BadRequestException('endDate must be after startDate');
    }

    return {
      // Public listing hides vehicles the merchant has switched off unless
      // the caller explicitly asks for them.
      isAvailable: query.isAvailable ?? true,
      registrationType: query.registrationType,
      vehicleKind: query.vehicleKind,
      fuelType: query.fuelType || undefined,
      startDate,
      endDate,
      latitude: query.latitude,
      longitude: query.longitude,
      radiusKm: query.radiusKm,
    };
  }

  private async findAllWithinRadius(criteria: VehicleSearchCriteria) {
    const matches = await this.findVehicleIdsWithinRadius(criteria);

    if (matches.length === 0) {
      return [];
    }

    const distanceByVehicleId = new Map(
      matches.map((match, index) => [match.id, { distanceKm: Number(match.distanceKm), index }]),
    );

    const vehicles = await this.prisma.vehicle.findMany({
      where: {
        id: {
          in: matches.map((match) => match.id),
        },
      },
      include: { merchant: { select: PUBLIC_MERCHANT_FIELDS } },
    });

    return vehicles
      .sort(
        (left, right) =>
          (distanceByVehicleId.get(left.id)?.index ?? 0) -
          (distanceByVehicleId.get(right.id)?.index ?? 0),
      )
      .map((vehicle) => ({
        ...vehicle,
        distanceKm: distanceByVehicleId.get(vehicle.id)?.distanceKm ?? null,
      }));
  }

  private async findVehicleIdsWithinRadius(criteria: VehicleSearchCriteria) {
    const { latitude, longitude, radiusKm } = criteria;

    if (latitude === undefined || longitude === undefined || radiusKm === undefined) {
      throw new BadRequestException('latitude, longitude, and radiusKm are required');
    }

    const bounds = GeoUtils.getBoundingBox(latitude, longitude, radiusKm);
    const distanceSql = this.buildDistanceSql(latitude, longitude);
    const isAvailableSql =
      criteria.isAvailable === undefined
        ? Prisma.empty
        : Prisma.sql`AND v."isAvailable" = ${criteria.isAvailable}`;
    const registrationSql = criteria.registrationType
      ? Prisma.sql`AND v."registrationType" = ${criteria.registrationType}::"VehicleRegistration"`
      : Prisma.empty;
    const kindSql = criteria.vehicleKind
      ? Prisma.sql`AND v."vehicleKind" = ${criteria.vehicleKind}::"VehicleKind"`
      : Prisma.empty;
    const fuelSql = criteria.fuelType
      ? Prisma.sql`AND LOWER(v."fuelType") = LOWER(${criteria.fuelType})`
      : Prisma.empty;
    const bookingsSql =
      criteria.startDate && criteria.endDate
        ? Prisma.sql`
            AND NOT EXISTS (
              SELECT 1
              FROM "Booking" b
              WHERE b."vehicleId" = v.id
                AND b."status" IN ('PENDING', 'ACCEPTED')
                AND b."startDate" < ${criteria.endDate}
                AND b."endDate" > ${criteria.startDate}
            )
          `
        : Prisma.empty;

    return this.prisma.$queryRaw<VehicleDistanceRow[]>(Prisma.sql`
      WITH candidate_vehicles AS (
        SELECT
          v.id,
          v."createdAt",
          ${distanceSql} AS "distanceKm"
        FROM "Vehicle" v
        INNER JOIN "User" m ON m.id = v."merchantId"
        WHERE m."deletedAt" IS NULL
          AND m."latitude" IS NOT NULL
          AND m."longitude" IS NOT NULL
          AND CAST(m."latitude" AS double precision) BETWEEN ${bounds.minLatitude} AND ${bounds.maxLatitude}
          AND ${this.buildLongitudeBoundsSql(bounds)}
          ${isAvailableSql}
          ${registrationSql}
          ${kindSql}
          ${fuelSql}
          ${bookingsSql}
      )
      SELECT id, "distanceKm"
      FROM candidate_vehicles
      WHERE "distanceKm" <= ${radiusKm}
      ORDER BY "distanceKm" ASC, "createdAt" DESC
    `);
  }

  private buildVehicleWhereInput(criteria: VehicleSearchCriteria): Prisma.VehicleWhereInput {
    return {
      merchant: { deletedAt: null },
      ...(criteria.isAvailable !== undefined ? { isAvailable: criteria.isAvailable } : {}),
      ...(criteria.registrationType ? { registrationType: criteria.registrationType } : {}),
      ...(criteria.vehicleKind ? { vehicleKind: criteria.vehicleKind } : {}),
      ...(criteria.fuelType
        ? { fuelType: { equals: criteria.fuelType, mode: 'insensitive' as const } }
        : {}),
      ...this.buildAvailabilityWindowWhere(criteria),
    };
  }

  private buildAvailabilityWindowWhere(
    criteria: Pick<VehicleSearchCriteria, 'startDate' | 'endDate'>,
  ): Prisma.VehicleWhereInput {
    if (!criteria.startDate || !criteria.endDate) {
      return {};
    }

    return {
      bookings: {
        none: {
          status: { in: ['PENDING', 'ACCEPTED'] },
          startDate: { lt: criteria.endDate },
          endDate: { gt: criteria.startDate },
        },
      },
    };
  }

  private buildDistanceSql(latitude: number, longitude: number) {
    return Prisma.sql`
      6371 * 2 * ASIN(
        SQRT(
          POWER(SIN(RADIANS((${latitude} - CAST(m."latitude" AS double precision)) / 2)), 2) +
          COS(RADIANS(${latitude})) *
          COS(RADIANS(CAST(m."latitude" AS double precision))) *
          POWER(SIN(RADIANS((${longitude} - CAST(m."longitude" AS double precision)) / 2)), 2)
        )
      )
    `;
  }

  private buildLongitudeBoundsSql(bounds: ReturnType<typeof GeoUtils.getBoundingBox>) {
    if (!bounds.crossesAntimeridian) {
      return Prisma.sql`
        CAST(m."longitude" AS double precision) BETWEEN ${bounds.minLongitude} AND ${bounds.maxLongitude}
      `;
    }

    return Prisma.sql`
      (
        CAST(m."longitude" AS double precision) >= ${bounds.minLongitude}
        OR CAST(m."longitude" AS double precision) <= ${bounds.maxLongitude}
      )
    `;
  }

  private getDefaultSearchEndDate(startDate: string) {
    const endDate = new Date(startDate);
    endDate.setUTCDate(endDate.getUTCDate() + 1);
    return endDate;
  }

  private hasGeoSearch(criteria: VehicleSearchCriteria) {
    return (
      criteria.latitude !== undefined &&
      criteria.longitude !== undefined &&
      criteria.radiusKm !== undefined
    );
  }

  private validateGeoSearch(query: FindVehiclesQueryDto) {
    const geoFields = [query.latitude, query.longitude, query.radiusKm];
    const providedFieldCount = geoFields.filter((value) => value !== undefined).length;

    if (providedFieldCount > 0 && providedFieldCount < geoFields.length) {
      throw new BadRequestException('latitude, longitude, and radiusKm must be provided together');
    }
  }

  /**
   * Verify vehicle ownership
   */
  private verifyOwnership(vehicleMerchantId: string, requestMerchantId: string) {
    if (vehicleMerchantId !== requestMerchantId) {
      throw new ForbiddenException(ERROR_MESSAGES.VEHICLE_UNAUTHORIZED);
    }
  }
}
