import { BadRequestException, ConflictException } from '@nestjs/common';
import { VehiclesService } from './vehicles.service';
import { Role, VehicleKind, VehicleRegistration } from '../generated/prisma/client';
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
      $queryRaw: jest.fn().mockResolvedValue([]),
    } as any;

    const uploadsService = makeUploadsService();

    const service = new VehiclesService(prisma, uploadsService);

    await service.create(merchantId, {
      make: 'Toyota',
      model: 'Yaris',
      year: 2020,
      color: 'Blue',
      licensePlate: 'KA01XY0111',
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
      { id: id2, make: 'Honda', distanceKm: 4.2, requiresLicence: true },
      { id: id1, make: 'Toyota', distanceKm: 7.8, requiresLicence: true },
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
    licensePlate: 'KA01XY0222',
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
      $queryRaw: jest.fn().mockResolvedValue([]),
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

describe('VehiclesService listing types', () => {
  const merchantId = randomUUID();
  const scooter = {
    make: 'Breeze',
    model: 'Lite',
    year: 2025,
    color: 'White',
    pricePerHour: 40,
    pricePerDay: 349,
    seats: 1,
    fuelType: 'Electric',
    transmission: 'Automatic',
    vehicleKind: VehicleKind.TWO_WHEELER,
    registrationType: VehicleRegistration.LOW_SPEED_EV,
    helmetIncluded: true,
  };
  const make = (existing: any = null, upcoming = 0, platesTaken: string[] = []) => {
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ id: merchantId, role: Role.MERCHANT }) },
      vehicle: {
        findUnique: jest
          .fn()
          .mockImplementation(({ where }) =>
            where.id ? Promise.resolve(existing) : Promise.resolve(null),
          ),
        create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'v', ...data })),
        update: jest
          .fn()
          .mockImplementation(({ data }) => Promise.resolve({ ...existing, ...data })),
      },
      booking: { count: jest.fn().mockResolvedValue(upcoming) },
      $executeRaw: jest.fn(),
      // checkLicensePlateUnique: the plate is the first interpolated value.
      $queryRaw: jest
        .fn()
        .mockImplementation((_strings: any, plate: string) =>
          Promise.resolve(platesTaken.includes(plate) ? [{ id: 'other' }] : []),
        ),
    } as any;
    prisma.$transaction = jest.fn((fn: any) => fn(prisma));
    return { prisma, service: new VehiclesService(prisma, makeUploadsService()) };
  };

  it('lists a low-speed EV without a number plate and flags it as licence-free', async () => {
    const { service, prisma } = make();
    const v = await service.create(merchantId, scooter);
    const data = prisma.vehicle.create.mock.calls[0][0].data;
    expect(data.licensePlate).toBeNull();
    expect(data.helmetIncluded).toBe(true);
    expect(v.requiresLicence).toBe(false);
  });

  it('refuses a number plate on a low-speed EV', async () => {
    const { service } = make();
    await expect(
      service.create(merchantId, { ...scooter, licensePlate: 'KA01AB1' }),
    ).rejects.toThrow('A low-speed EV has no number plate');
  });

  it('refuses a low-speed EV that is a car or not electric', async () => {
    const { service } = make();
    await expect(
      service.create(merchantId, { ...scooter, vehicleKind: VehicleKind.CAR }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.create(merchantId, { ...scooter, fuelType: 'Petrol' })).rejects.toThrow(
      'must be electric',
    );
  });

  it('requires a number plate on a registered vehicle', async () => {
    const { service } = make();
    await expect(
      service.create(merchantId, {
        ...scooter,
        registrationType: VehicleRegistration.REGISTERED,
      }),
    ).rejects.toThrow('Enter the number plate');
  });

  it('requires helmet info for two-wheelers and clears it for cars', async () => {
    const { service, prisma } = make();
    await expect(
      service.create(merchantId, { ...scooter, helmetIncluded: undefined }),
    ).rejects.toThrow('helmet');
    const car = await service.create(merchantId, {
      ...scooter,
      vehicleKind: VehicleKind.CAR,
      registrationType: VehicleRegistration.REGISTERED,
      licensePlate: 'KA01AB1234',
      fuelType: 'Petrol',
      helmetIncluded: true,
    });
    expect(prisma.vehicle.create.mock.calls[0][0].data.helmetIncluded).toBeNull();
    expect(car.requiresLicence).toBe(true);
  });

  it('keeps existing listings as registered cars', async () => {
    const { service, prisma } = make();
    await service.create(merchantId, {
      ...scooter,
      vehicleKind: undefined,
      registrationType: undefined,
      licensePlate: 'KA01AB9',
      fuelType: 'Petrol',
      helmetIncluded: undefined,
    });
    const data = prisma.vehicle.create.mock.calls[0][0].data;
    expect(data.vehicleKind).toBe(VehicleKind.CAR);
    expect(data.registrationType).toBe(VehicleRegistration.REGISTERED);
  });

  const car = {
    ...scooter,
    vehicleKind: VehicleKind.CAR,
    registrationType: VehicleRegistration.REGISTERED,
    fuelType: 'Petrol',
    helmetIncluded: undefined,
  };

  it('stores number plates without spaces or dashes, in capitals', async () => {
    const { service, prisma } = make();
    await service.create(merchantId, { ...car, licensePlate: 'mh 01-ab 1234' });
    expect(prisma.vehicle.create.mock.calls[0][0].data.licensePlate).toBe('MH01AB1234');
  });

  it('refuses a plate already listed with different spacing', async () => {
    const { service, prisma } = make(null, 0, ['MH01AB1234']);
    await expect(
      service.create(merchantId, { ...car, licensePlate: 'MH 01 AB 1234' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.vehicle.create).not.toHaveBeenCalled();
  });

  it('refuses a new plate that is not an Indian number plate', async () => {
    const { service } = make();
    await expect(service.create(merchantId, { ...car, licensePlate: 'HELLO' })).rejects.toThrow(
      'valid number plate',
    );
    await expect(
      service.create(merchantId, { ...car, licensePlate: '22 BH 1234 AA' }),
    ).resolves.toBeDefined();
  });

  it('leaves an older plate as stored when the merchant does not change it', async () => {
    const existing = { id: 'v', merchantId, ...car, licensePlate: 'MH 12 X 1' };
    const { service, prisma } = make(existing, 1);
    await service.update('v', merchantId, { licensePlate: 'mh12x1', pricePerDay: 400 });
    expect(prisma.vehicle.update.mock.calls[0][0].data.licensePlate).toBe('MH 12 X 1');
  });

  it('refuses an hourly price above the day price, and a future year', async () => {
    const { service } = make();
    await expect(
      service.create(merchantId, {
        ...car,
        licensePlate: 'KA01AB1234',
        pricePerHour: 500,
        pricePerDay: 400,
      }),
    ).rejects.toThrow('hourly price');
    await expect(
      service.create(merchantId, {
        ...car,
        licensePlate: 'KA01AB1234',
        year: new Date().getFullYear() + 2,
      }),
    ).rejects.toThrow('future');
  });

  it('will not change the type while upcoming bookings exist', async () => {
    const existing = {
      id: 'v',
      merchantId,
      ...scooter,
      licensePlate: null,
    };
    const { service, prisma } = make(existing, 1);
    await expect(
      service.update('v', merchantId, {
        registrationType: VehicleRegistration.REGISTERED,
        licensePlate: 'KA01AB7777',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.vehicle.update).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).toHaveBeenCalled(); // same lock as booking creation

    // A price change on the same vehicle is fine.
    await service.update('v', merchantId, { pricePerDay: 299 });
    expect(prisma.vehicle.update).toHaveBeenCalled();
  });

  it('filters the public list by registration type', async () => {
    const prisma = { vehicle: { findMany: jest.fn().mockResolvedValue([]) } } as any;
    const service = new VehiclesService(prisma, makeUploadsService());
    await service.findAll({ registrationType: VehicleRegistration.LOW_SPEED_EV });
    expect(prisma.vehicle.findMany.mock.calls[0][0].where.registrationType).toBe(
      VehicleRegistration.LOW_SPEED_EV,
    );
  });

  it('filters the public list by fuel type, ignoring case', async () => {
    const prisma = { vehicle: { findMany: jest.fn().mockResolvedValue([]) } } as any;
    const service = new VehiclesService(prisma, makeUploadsService());
    await service.findAll({ fuelType: 'electric', vehicleKind: VehicleKind.TWO_WHEELER });
    const { where } = prisma.vehicle.findMany.mock.calls[0][0];
    expect(where.fuelType).toEqual({ equals: 'electric', mode: 'insensitive' });
    expect(where.vehicleKind).toBe(VehicleKind.TWO_WHEELER);
  });
});
