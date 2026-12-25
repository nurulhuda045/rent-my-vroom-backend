import { ServiceUnavailableException } from '@nestjs/common';
import { AppController } from './app.controller';

describe('AppController', () => {
  it('returns a healthy status payload when the database responds', async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]) } as any;
    const controller = new AppController(prisma);

    const result = await controller.getHealth();

    expect(result.status).toBe('ok');
    expect(result.database).toBe('up');
    expect(new Date(result.timestamp).toISOString()).toBe(result.timestamp);
  });

  it('returns 503 when the database is unreachable', async () => {
    const prisma = { $queryRaw: jest.fn().mockRejectedValue(new Error('down')) } as any;
    const controller = new AppController(prisma);

    await expect(controller.getHealth()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('answers the keep-alive ping without touching the database', () => {
    const prisma = { $queryRaw: jest.fn() } as any;
    const controller = new AppController(prisma);

    expect(controller.ping()).toBe('ok');
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});
