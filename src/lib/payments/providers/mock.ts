import { createHmac, timingSafeEqual } from 'node:crypto'
import type {
  CreateChargeInput,
  CreateChargeResult,
  GatewayRuntimeConfig,
  PaymentProviderAdapter,
  ProbeResult,
  QueryOrderResult,
  RefundOrderInput,
  RefundOrderResult,
  VerifiedWebhookEvent,
} from './types'

export interface MockOrderLedgerState {
  status: 'pending' | 'paid' | 'closed' | 'refunded'
  providerTradeNo?: string
  payerChannelHash?: string
  paidAmountFen?: number
  refundedAmountFen?: number
  paidAt?: Date
}

const mockOrders = new Map<string, MockOrderLedgerState>()

export function setMockGatewayOrderState(orderNo: string, state: MockOrderLedgerState) {
  mockOrders.set(orderNo, { ...state })
}

export function getMockGatewayOrderState(orderNo: string): MockOrderLedgerState | null {
  return mockOrders.get(orderNo) || null
}

export function clearMockGatewayOrders() {
  mockOrders.clear()
}

export function signMockWebhookBody(rawBody: string, secret: string): string {
  return createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')
}

export const mockPaymentAdapter: PaymentProviderAdapter = {
  provider: 'mock',

  async createCharge(_config: GatewayRuntimeConfig, input: CreateChargeInput): Promise<CreateChargeResult> {
    mockOrders.set(input.orderNo, {
      status: 'pending',
      paidAmountFen: input.amountFen,
    })
    return {
      checkoutUrl: `/api/payments/mock/simulate?orderNo=${encodeURIComponent(input.orderNo)}`,
      qrCodeUrl: `mock://pay/${input.orderNo}`,
      providerTradeNo: null,
      raw: { sandbox: true, orderNo: input.orderNo },
    }
  },

  async queryOrder(_config: GatewayRuntimeConfig, orderNo: string, providerTradeNo?: string | null): Promise<QueryOrderResult> {
    const state = mockOrders.get(orderNo)
    if (!state) {
      return {
        orderNo,
        status: 'pending',
        providerTradeNo: providerTradeNo || null,
      }
    }
    return {
      orderNo,
      status: state.status,
      providerTradeNo: state.providerTradeNo || providerTradeNo || `MOCK_TR_${orderNo}`,
      payerChannelHash: state.payerChannelHash || null,
      paidAmountFen: state.paidAmountFen ?? null,
      refundedAmountFen: state.refundedAmountFen ?? null,
      paidAt: state.paidAt ?? null,
    }
  },

  async refundOrder(_config: GatewayRuntimeConfig, input: RefundOrderInput): Promise<RefundOrderResult> {
    const existing = mockOrders.get(input.orderNo)
    mockOrders.set(input.orderNo, {
      ...(existing || {}),
      status: 'refunded',
      providerTradeNo: input.providerTradeNo || existing?.providerTradeNo || `MOCK_TR_${input.orderNo}`,
      paidAmountFen: existing?.paidAmountFen ?? input.totalAmountFen,
      refundedAmountFen: input.refundAmountFen,
    })
    return {
      refundNo: input.refundNo,
      providerRefundNo: `MOCK_RF_${input.refundNo}`,
      status: 'succeeded',
      raw: { reason: input.reason || null },
    }
  },

  async verifyWebhook(config: GatewayRuntimeConfig, rawBody: string, headers: Headers) {
    // BILL-006: Hard-block mock webhook verification in production unless explicit sandbox env is active
    if (process.env.NODE_ENV === 'production' && process.env.PAYMENT_SANDBOX !== 'true') {
      return { verified: false, reason: 'Mock payment gateway is disabled in production' }
    }
    const secret = (config.secrets.webhookSecret || (process.env.NODE_ENV !== 'production' ? 'nori-mock-payment-secret' : '')).trim()
    if (!secret) {
      return { verified: false, reason: 'Mock webhook secret is not configured' }
    }
    const providedSig = (headers.get('x-mock-signature') || '').trim()
    if (!providedSig) {
      return { verified: false, reason: 'Missing x-mock-signature header' }
    }
    const expectedSig = signMockWebhookBody(rawBody, secret)
    const a = Buffer.from(providedSig, 'hex')
    const b = Buffer.from(expectedSig, 'hex')
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return { verified: false, reason: 'Invalid mock webhook signature' }
    }

    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(rawBody) as Record<string, unknown>
    } catch {
      return { verified: false, reason: 'Malformed JSON body' }
    }

    const eventTypeRaw = String(parsed.eventType || 'payment.succeeded')
    const eventType: VerifiedWebhookEvent['eventType'] =
      eventTypeRaw === 'payment.succeeded'
      || eventTypeRaw === 'payment.closed'
      || eventTypeRaw === 'refund.succeeded'
        ? eventTypeRaw
        : 'ignored'

    const event: VerifiedWebhookEvent = {
      eventId: String(parsed.eventId || `mock_evt_${Date.now()}`),
      eventType,
      orderNo: String(parsed.orderNo || ''),
      providerTradeNo: parsed.providerTradeNo ? String(parsed.providerTradeNo) : null,
      providerRefundNo: parsed.providerRefundNo ? String(parsed.providerRefundNo) : null,
      payerChannelHash: parsed.payerChannelHash ? String(parsed.payerChannelHash) : null,
      amountFen: typeof parsed.amountFen === 'number' ? parsed.amountFen : null,
      paidAt: parsed.paidAt ? new Date(String(parsed.paidAt)) : new Date(),
      payload: parsed,
    }
    return { verified: true, event }
  },

  async probe(config: GatewayRuntimeConfig): Promise<ProbeResult> {
    const start = Date.now()
    return {
      ok: config.enabled,
      latencyMs: Date.now() - start,
      message: config.enabled ? 'Mock 沙箱通道可用' : 'Mock 沙箱通道已禁用',
    }
  },
}
