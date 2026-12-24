import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.enableShutdownHooks();
  app.disable('x-powered-by');

  // Behind a load balancer / reverse proxy, trust X-Forwarded-For so rate
  // limiting sees the real client IP. Set TRUST_PROXY to the number of hops.
  const trustProxy = process.env.TRUST_PROXY;
  if (trustProxy) {
    app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy === 'true');
  }

  // CORS: in production, restrict to FRONTEND_URLS; otherwise allow all origins.
  const isProd = process.env.NODE_ENV === 'production';
  const allowedOrigins = (process.env.FRONTEND_URLS || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

  app.enableCors({
    origin: isProd ? allowedOrigins : true,
    credentials: true,
  });

  configureApp(app);

  // Swagger documentation — on by default outside production; in production
  // only when SWAGGER_ENABLED=true.
  const swaggerEnabled = !isProd || process.env.SWAGGER_ENABLED === 'true';
  const config = new DocumentBuilder()
    .setTitle('RentMyVroom API')
    .setDescription('Vehicle Rental Platform API Documentation')
    .setVersion('1.0')
    .addBearerAuth()
    .addTag('auth', 'Authentication endpoints')
    .addTag('users', 'User management endpoints')
    .addTag('vehicles', 'Vehicle management endpoints')
    .addTag('bookings', 'Booking management endpoints')
    .addTag('messages', 'Messaging endpoints')
    .addTag('reviews', 'Review endpoints')
    .addTag('uploads', 'File upload endpoints')
    .addTag('payments', 'Online payment endpoints')
    .addTag('invoices', 'Invoices and merchant statements')
    .addTag('health', 'Health check endpoints')
    .build();

  if (swaggerEnabled) {
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api', app, document);
  }

  const port = process.env.PORT || 4000;
  await app.listen(port);

  const logger = new Logger('Bootstrap');
  logger.log(`🚀 Application is running on: http://localhost:${port}`);
  if (swaggerEnabled) {
    logger.log(`📚 API Documentation: http://localhost:${port}/api`);
  }
}

bootstrap();
