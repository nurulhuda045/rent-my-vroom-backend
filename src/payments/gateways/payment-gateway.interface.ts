/**
 * Contract every payment gateway adapter implements.
 *
 * Only MockPaymentGateway exists today. To go live, add an adapter (e.g.
 * RazorpayPaymentGateway in ./razorpay.gateway.ts), register it in
 * payment-gateway.provider.ts and set PAYMENT_PROVIDER. Nothing else in the
 * booking or payment flow needs to change.
 */
export interface CreateGatewayOrderInput {
  /** Amount in major units (e.g. rupees), already validated. */
  amount: number;
  currency: string;
  /** Our own reference (the Payment id) — shown in the gateway dashboard. */
  receipt: string;
  notes?: Record<string, string>;
}

export interface GatewayOrder {
  orderId: string;
  /**
   * Values the mobile app passes to the gateway's checkout SDK (public key,
   * order id, amount in minor units…). Never contains secrets.
   */
  clientParams: Record<string, unknown>;
}

export interface VerifyGatewayPaymentInput {
  orderId: string;
  providerPaymentId: string;
  signature: string;
}

export interface GatewayRefund {
  refundId: string;
  /** COMPLETED when the gateway confirms immediately, else PENDING. */
  status: 'PENDING' | 'COMPLETED';
}

export interface PaymentGateway {
  /** Stored on each Payment row, e.g. "MOCK" or "RAZORPAY". */
  readonly name: string;

  createOrder(input: CreateGatewayOrderInput): Promise<GatewayOrder>;

  /**
   * Check that the checkout result the app sent back is genuine (for real
   * gateways: an HMAC signature over order id + payment id).
   */
  verifyPayment(input: VerifyGatewayPaymentInput): Promise<boolean>;

  refund(providerPaymentId: string, amount: number, currency: string): Promise<GatewayRefund>;
}

export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');
