import { InvoicesModule } from '../invoices/invoices.module';
import { Module } from '@nestjs/common';
import { BookingsController } from './bookings.controller';
import { BookingsService } from './bookings.service';
import { MessagingModule } from '../messaging/messaging.module';
import { SystemConfigModule } from '../system-config/system-config.module';
import { PaymentsModule } from '../payments/payments.module';
import { PricingModule } from '../pricing/pricing.module';

@Module({
  imports: [MessagingModule, SystemConfigModule, PaymentsModule, PricingModule, InvoicesModule],
  controllers: [BookingsController],
  providers: [BookingsService],
  exports: [BookingsService],
})
export class BookingsModule {}
