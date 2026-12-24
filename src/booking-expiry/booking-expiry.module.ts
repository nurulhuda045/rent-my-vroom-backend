import { Module } from '@nestjs/common';
import { BookingExpiryService } from './booking-expiry.service';
import { PrismaModule } from '../prisma/prisma.module';
import { MessagingModule } from '../messaging/messaging.module';
import { PaymentsModule } from '../payments/payments.module';

@Module({
  imports: [PrismaModule, MessagingModule, PaymentsModule],
  providers: [BookingExpiryService],
})
export class BookingExpiryModule {}
