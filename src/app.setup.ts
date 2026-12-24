import { INestApplication, ValidationPipe } from '@nestjs/common';
import { AllExceptionsFilter, PrismaExceptionFilter } from './common';

/**
 * Request pipeline shared by the real server (main.ts) and e2e tests, so
 * tests exercise exactly the same validation and error formatting.
 */
export function configureApp(app: INestApplication): INestApplication {
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Order matters: Prisma-specific first, catch-all last.
  app.useGlobalFilters(new PrismaExceptionFilter(), new AllExceptionsFilter());

  return app;
}
