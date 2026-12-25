import { INestApplication, ValidationPipe } from '@nestjs/common';
import compression from 'compression';
import { AllExceptionsFilter, PrismaExceptionFilter } from './common';

/**
 * Request pipeline shared by the real server (main.ts) and e2e tests, so
 * tests exercise exactly the same validation and error formatting.
 */
export function configureApp(app: INestApplication): INestApplication {
  // gzip JSON and HTML responses over 1 KB (car and booking lists shrink
  // about 10x), for clients that send Accept-Encoding, as the apps do.
  app.use(compression({ threshold: 1024 }));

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
