import { PricingModule } from '../pricing/pricing.module';
import { Module } from '@nestjs/common';
import { MessagingModule } from '../messaging/messaging.module';
import { InvoicesModule } from '../invoices/invoices.module';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { paymentGatewayProvider } from './gateways/payment-gateway.provider';

@Module({
  imports: [MessagingModule, InvoicesModule, PricingModule],
  controllers: [PaymentsController],
  providers: [PaymentsService, paymentGatewayProvider],
  exports: [PaymentsService],
})
export class PaymentsModule {}
