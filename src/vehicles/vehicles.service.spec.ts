import { BadRequestException, ConflictException } from '@nestjs/common';
import { VehiclesService } from './vehicles.service';
import { Role } from '../generated/prisma/client';
import { randomUUID } from 'crypto';
import { makeUploadsService } from '../test-utils/uploads';

describe('VehiclesService image key mapping', () => {
  it('maps image keys to public urls when creating vehicle', async () => {
    const merchantId = randomUUID();
    const vehicleId = randomUUID();

    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: merchantId, role: Role.MERCHANT }),
      },
      vehicle: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: vehicleId }),
      },
    } as any;

    const uploadsService = makeUploadsService();

    const service = new VehiclesService(prisma, uploadsService);

    await service.create(merchantId, {
      make: 'Toyota',
      model: 'Yaris',
      year: 2020,
      color: 'Blue',
      licensePlate: 'XYZ-111',
      pricePerHour: 10,
      pricePerDay: 60,
      seats: 5,
      fuelType: 'Petrol',
      transmission: 'Automatic',
      imageKeys: [`vehicle-image/${merchantId}/car.jpg`],
    });

    expect(prisma.vehicle.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          images: [`https://cdn.example.com/vehicle-image/${merchantId}/car.jpg`],
        }),
      }),
    );
  });
});

describe('VehiclesService search', () => {
  it('rejects incomplete geo search parameters', async () => {
    const prisma = {
      vehicle: {
        findMany: jest.fn(),
      },
    } as any;

    const uploadsService = {
      buildPublicUrls: jest.fn(),
    } as any;

    const service = new VehiclesService(prisma, uploadsService);

    await expect(
      service.findAll({
        latitude: 12.9716,
        radiusKm: 10,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('returns radius matches ordered by computed distance', async () => {
    const id1 = randomUUID();
    const id2 = randomUUID();

    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([
        { id: id2, distanceKm: 4.2 },
        { id: id1, distanceKm: 7.8 },
      ]),
      vehicle: {
        findMany: jest.fn().mockResolvedValue([
          { id: id1, make: 'Toyota' },
          { id: id2, make: 'Honda' },
        ]),
      },
    } as any;

    const uploadsService = {
      buildPublicUrls: jest.fn(),
    } as any;

    const service = new VehiclesService(prisma, uploadsService);

    const result = await service.findAll({
      latitude: 12.9716,
      longitude: 77.5946,
      radiusKm: 10,
      isAvailable: true,
    });

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prisma.vehicle.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: {
            in: [id2, id1],
          },
        },
      }),
    );
    expect(result).toEqual([
      { id: id2, make: 'Honda', distanceKm: 4.2 },
      { id: id1, make: 'Toyota', distanceKm: 7.8 },
    ]);
  });
});

describe('VehiclesService security', () => {
  const merchantId = randomUUID();
  const baseDto = {
    make: 'Toyota',
    model: 'Yaris',
    year: 2020,
    color: 'Blue',
    licensePlate: 'XYZ-222',
    pricePerHour: 10,
    pricePerDay: 60,
    seats: 5,
    fuelType: 'Petrol',
    transmission: 'Automatic',
  };

  it('rejects image keys uploaded by someone else', async () => {
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ id: merchantId, role: Role.MERCHANT }) },
      vehicle: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn() },
    } as any;
    const service = new VehiclesService(prisma, makeUploadsService());

    await expect(
      service.create(merchantId, {
        ...baseDto,
        imageKeys: [`vehicle-image/${randomUUID()}/x.jpg`],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.vehicle.create).not.toHaveBeenCalled();
  });

  it('refuses to delete a vehicle that has bookings', async () => {
    const vehicleId = randomUUID();
    const prisma = {
      vehicle: {
        findUnique: jest.fn().mockResolvedValue({ id: vehicleId, merchantId }),
        delete: jest.fn(),
      },
      booking: { count: jest.fn().mockResolvedValue(2) },
    } as any;
    const service = new VehiclesService(prisma, makeUploadsService());

    await expect(service.remove(vehicleId, merchantId)).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.vehicle.delete).not.toHaveBeenCalled();
  });

  it('public vehicle detail does not expose merchant phone or email', async () => {
    const prisma = {
      vehicle: { findUnique: jest.fn().mockResolvedValue({ id: 'v' }) },
    } as any;
    const service = new VehiclesService(prisma, makeUploadsService());

    await service.findOne('v');

    const select = prisma.vehicle.findUnique.mock.calls[0][0].include.merchant.select;
    expect(select.phone).toBeUndefined();
    expect(select.email).toBeUndefined();
    expect(select.businessName).toBe(true);
  });

  it('lists only available vehicles by default and supports paging', async () => {
    const prisma = { vehicle: { findMany: jest.fn().mockResolvedValue([]) } } as any;
    const service = new VehiclesService(prisma, makeUploadsService());

    await service.findAll({ page: 2, limit: 20 });

    expect(prisma.vehicle.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isAvailable: true }),
        skip: 20,
        take: 20,
      }),
    );
  });
});
