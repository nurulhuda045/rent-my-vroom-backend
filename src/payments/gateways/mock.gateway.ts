import { randomBytes } from 'crypto';
import {
  CreateGatewayOrderInput,
  GatewayOrder,
  GatewayRefund,
  PaymentGateway,
  VerifyGatewayPaymentInput,
} from './payment-gateway.interface';

/**
 * Dummy gateway used until a real one is integrated. No money moves.
 *
 * The app "pays" by calling POST /payments/:id/verify with
 *   { providerPaymentId: <any string>, signature: "mock_success" }
 * Any other signature (e.g. "mock_failure") is treated as a failed payment.
 */
export class MockPaymentGateway implements PaymentGateway {
  static readonly SUCCESS_SIGNATURE = 'mock_success';
  readonly name = 'MOCK';

  async createOrder(input: CreateGatewayOrderInput): Promise<GatewayOrder> {
    const orderId = `mock_order_${randomBytes(10).toString('hex')}`;
    return {
      orderId,
      clientParams: {
        mode: 'mock',
        orderId,
        amount: input.amount,
        currency: input.currency,
        successSignature: MockPaymentGateway.SUCCESS_SIGNATURE,
      },
    };
  }

  async verifyPayment(input: VerifyGatewayPaymentInput): Promise<boolean> {
    return (
      input.orderId.startsWith('mock_order_') &&
      !!input.providerPaymentId &&
      input.signature === MockPaymentGateway.SUCCESS_SIGNATURE
    );
  }

  async refund(): Promise<GatewayRefund> {
    return { refundId: `mock_refund_${randomBytes(8).toString('hex')}`, status: 'COMPLETED' };
  }
}
