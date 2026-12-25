import { Controller, Get, Header, ServiceUnavailableException } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { PrismaService } from './prisma/prisma.service';

@ApiTags('health')
@SkipThrottle()
@Controller()
export class AppController {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Keep-alive for an uptime monitor (UptimeRobot, cron-job.org): answers
   * without touching the database, so pinging it keeps the API awake on
   * Render's free plan while Neon can still pause. Not rate limited (the
   * whole controller skips throttling) and needs no sign-in.
   */
  @Get('ping')
  @Header('Content-Type', 'text/plain; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Keep-alive ping (no database access)' })
  @ApiOkResponse({ description: 'Plain text "ok"' })
  ping(): string {
    return 'ok';
  }

  @Get('health')
  @ApiOperation({ summary: 'Health check (includes a database ping)' })
  @ApiOkResponse({ description: 'Service and database are healthy' })
  @ApiServiceUnavailableResponse({ description: 'Database is unreachable' })
  async getHealth() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException({
        status: 'error',
        database: 'down',
        timestamp: new Date().toISOString(),
      });
    }

    return {
      status: 'ok',
      database: 'up',
      timestamp: new Date().toISOString(),
    };
  }
}
