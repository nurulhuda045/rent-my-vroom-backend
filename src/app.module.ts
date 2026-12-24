import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { VehiclesModule } from './vehicles/vehicles.module';
import { BookingsModule } from './bookings/bookings.module';
import { MessagesModule } from './messages/messages.module';
import { ReviewsModule } from './reviews/reviews.module';
import { UploadsModule } from './uploads/uploads.module';
import { NotificationsModule } from './notifications/notifications.module';
import { MessagingModule } from './messaging/messaging.module';
import { WhatsAppModule } from './whatsapp/whatsapp.module';
import { OTPModule } from './otp/otp.module';
import { KYCModule } from './kyc/kyc.module';
import { SystemConfigModule } from './system-config/system-config.module';
import { BookingExpiryModule } from './booking-expiry/booking-expiry.module';
import { AdminModule } from './admin/admin.module';
import { PaymentsModule } from './payments/payments.module';
import { InvoicesModule } from './invoices/invoices.module';
import { PricingModule } from './pricing/pricing.module';
import { AppController } from './app.controller';
import { RATE_LIMITS } from './common/constants/config';
import { validateEnv } from './common/config/env.validation';
import {
  AppThrottlerGuard,
  SUBJECT_THROTTLER,
  skipUnlessSubjectThrottled,
} from './common/throttling/app-throttler.guard';

@Module({
  controllers: [AppController],
  providers: [{ provide: APP_GUARD, useClass: AppThrottlerGuard }],
  imports: [
    // Configuration
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
    }),

    // Schedule for cron jobs
    ScheduleModule.forRoot(),

    // Rate limiting — applied to every route by the global AppThrottlerGuard.
    // `default` counts per client IP; `subject` counts per phone number or
    // refresh token on the auth routes that opt in (see app-throttler.guard.ts).
    ThrottlerModule.forRoot([
      {
        name: 'default',
        ttl: RATE_LIMITS.DEFAULT_TTL,
        limit: Number(process.env.RATE_LIMIT_PER_MINUTE) || RATE_LIMITS.DEFAULT_LIMIT,
      },
      {
        name: SUBJECT_THROTTLER,
        // Placeholder values: every opted-in route sets its own limit.
        ttl: RATE_LIMITS.DEFAULT_TTL,
        limit: RATE_LIMITS.DEFAULT_LIMIT,
        skipIf: skipUnlessSubjectThrottled,
      },
    ]),

    // Core modules
    PrismaModule,
    AuthModule,
    UsersModule,
    VehiclesModule,
    BookingsModule,
    MessagesModule,
    ReviewsModule,
    UploadsModule,
    NotificationsModule,
    MessagingModule,
    WhatsAppModule,
    OTPModule,
    KYCModule,
    SystemConfigModule,
    BookingExpiryModule,
    AdminModule,
    PaymentsModule,
    PricingModule,
    InvoicesModule,
  ],
})
export class AppModule {}
