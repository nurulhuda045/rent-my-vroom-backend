import { Module } from '@nestjs/common';
import { MessagingModule } from '../messaging/messaging.module';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { paymentGatewayProvider } from './gateways/payment-gateway.provider';

@Module({
  imports: [MessagingModule],
  controllers: [PaymentsController],
  providers: [PaymentsService, paymentGatewayProvider],
  exports: [PaymentsService],
})
export class PaymentsModule {}
