import { alipayAdapter } from './alipay'
import { lakalaAdapter } from './lakala'
import { mockPaymentAdapter } from './mock'
import type { PaymentProviderAdapter, PaymentProviderId } from './types'
import { wechatAdapter } from './wechat'

const ADAPTERS: Record<PaymentProviderId, PaymentProviderAdapter> = {
  lakala: lakalaAdapter,
  alipay: alipayAdapter,
  wechat: wechatAdapter,
  mock: mockPaymentAdapter,
}

export function normalizePaymentProvider(input: unknown): PaymentProviderId | null {
  if (input === 'lakala' || input === 'alipay' || input === 'wechat' || input === 'mock') {
    return input
  }
  return null
}

export function getPaymentProvider(provider: PaymentProviderId): PaymentProviderAdapter {
  return ADAPTERS[provider]
}

export * from './types'
