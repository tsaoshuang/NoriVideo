export type PaymentProviderId = 'lakala' | 'alipay' | 'wechat' | 'mock'

export type PaymentOrderStatus = 'pending' | 'paid' | 'settled' | 'closed' | 'refunded' | 'failed'

export interface GatewayRuntimeConfig {
  provider: PaymentProviderId
  enabled: boolean
  sandbox: boolean
  publicConfig: Record<string, string | boolean | null>
  secrets: Record<string, string>
  source: 'database' | 'env' | 'none'
}

export interface CreateChargeInput {
  orderNo: string
  amountFen: number
  subject: string
  body?: string
  notifyUrl: string
  returnUrl?: string
  clientIp?: string | null
  channel?: 'page' | 'wap' | 'native' | 'mock'
  expiresAt: Date
}

export interface CreateChargeResult {
  checkoutUrl?: string | null
  qrCodeUrl?: string | null
  providerTradeNo?: string | null
  raw?: Record<string, unknown>
}

export interface QueryOrderResult {
  orderNo: string
  status: 'pending' | 'paid' | 'closed' | 'refunded'
  providerTradeNo?: string | null
  payerChannelHash?: string | null
  paidAmountFen?: number | null
  refundedAmountFen?: number | null
  paidAt?: Date | null
  raw?: Record<string, unknown>
}

export interface RefundOrderInput {
  orderNo: string
  refundNo: string
  providerTradeNo?: string | null
  totalAmountFen: number
  refundAmountFen: number
  reason?: string | null
}

export interface RefundOrderResult {
  refundNo: string
  providerRefundNo?: string | null
  status: 'pending' | 'succeeded' | 'failed'
  raw?: Record<string, unknown>
}

export interface VerifiedWebhookEvent {
  eventId: string
  eventType: 'payment.succeeded' | 'payment.closed' | 'refund.succeeded' | 'ignored'
  orderNo: string
  providerTradeNo?: string | null
  providerRefundNo?: string | null
  payerChannelHash?: string | null
  amountFen?: number | null
  paidAt?: Date | null
  payload: Record<string, unknown>
}

export interface ProbeResult {
  ok: boolean
  latencyMs: number
  message: string
}

export interface PaymentProviderAdapter {
  provider: PaymentProviderId
  createCharge(config: GatewayRuntimeConfig, input: CreateChargeInput): Promise<CreateChargeResult>
  queryOrder(config: GatewayRuntimeConfig, orderNo: string, providerTradeNo?: string | null): Promise<QueryOrderResult>
  refundOrder(config: GatewayRuntimeConfig, input: RefundOrderInput): Promise<RefundOrderResult>
  verifyWebhook(
    config: GatewayRuntimeConfig,
    rawBody: string,
    headers: Headers,
  ): Promise<{ verified: boolean; event?: VerifiedWebhookEvent; reason?: string }>
  probe(config: GatewayRuntimeConfig): Promise<ProbeResult>
}
