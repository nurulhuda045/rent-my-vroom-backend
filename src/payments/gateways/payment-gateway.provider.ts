import { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PAYMENT_GATEWAY, PaymentGateway } from './payment-gateway.interface';
import { MockPaymentGateway } from './mock.gateway';

/**
 * Picks the gateway adapter from PAYMENT_PROVIDER (default "mock").
 *
 * To add a real gateway: implement PaymentGateway (see
 * payment-gateway.interface.ts), then add a case below, e.g.
 *   case 'razorpay': return new RazorpayPaymentGateway(config);
 */
export const paymentGatewayProvider: Provider = {
  provide: PAYMENT_GATEWAY,
  inject: [ConfigService],
  useFactory: (config: ConfigService): PaymentGateway => {
    const provider = (config.get<string>('PAYMENT_PROVIDER') || 'mock').trim().toLowerCase();

    switch (provider) {
      case 'mock':
        return new MockPaymentGateway();
      default:
        throw new Error(`Unsupported PAYMENT_PROVIDER "${provider}". Supported: mock`);
    }
  },
};
