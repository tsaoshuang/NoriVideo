import { createDecipheriv, createHash, createSign, createVerify, randomBytes } from 'node:crypto'
import { ApiError } from '@/lib/api-errors'
import type {
  CreateChargeInput,
  CreateChargeResult,
  GatewayRuntimeConfig,
  PaymentProviderAdapter,
  ProbeResult,
  QueryOrderResult,
  RefundOrderInput,
  RefundOrderResult,
} from './types'

const WECHAT_BASE_URL = 'https://api.mch.weixin.qq.com'

function formatPem(rawKey: string, kind: 'PRIVATE KEY' | 'PUBLIC KEY'): string {
  const trimmed = rawKey.trim()
  if (trimmed.includes('-----BEGIN')) return trimmed
  const clean = trimmed.replace(/\s+/g, '')
  const lines = clean.match(/.{1,64}/g) || [clean]
  return `-----BEGIN ${kind}-----\n${lines.join('\n')}\n-----END ${kind}-----`
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function signWechatRequest(params: {
  method: string
  canonicalUrl: string
  timestamp: string
  nonce: string
  body: string
  privateKey: string
}): string {
  const message = `${params.method}\n${params.canonicalUrl}\n${params.timestamp}\n${params.nonce}\n${params.body}\n`
  const signer = createSign('RSA-SHA256')
  signer.update(message, 'utf8')
  return signer.sign(formatPem(params.privateKey, 'PRIVATE KEY'), 'base64')
}

export function decryptWechatAesGcm(params: {
  apiV3Key: string
  ciphertext: string
  nonce: string
  associatedData: string
}): Record<string, unknown> {
  const keyBuf = Buffer.from(params.apiV3Key, 'utf8')
  if (keyBuf.length !== 32) {
    throw new Error('微信支付 API v3 密钥必须为 32 字节')
  }
  const encrypted = Buffer.from(params.ciphertext, 'base64')
  const authTag = encrypted.subarray(encrypted.length - 16)
  const cipherText = encrypted.subarray(0, encrypted.length - 16)
  const decipher = createDecipheriv('aes-256-gcm', keyBuf, Buffer.from(params.nonce, 'utf8'))
  decipher.setAuthTag(authTag)
  if (params.associatedData) {
    decipher.setAAD(Buffer.from(params.associatedData, 'utf8'))
  }
  const plain = Buffer.concat([decipher.update(cipherText), decipher.final()]).toString('utf8')
  return JSON.parse(plain) as Record<string, unknown>
}

async function callWechatApi(
  config: GatewayRuntimeConfig,
  method: 'GET' | 'POST',
  canonicalUrl: string,
  bodyObj?: Record<string, unknown>,
) {
  const mchId = String(config.publicConfig.mchId || '')
  const serialNo = String(config.publicConfig.serialNo || '')
  const privateKey = config.secrets.privateKey || ''
  if (!mchId || !serialNo || !privateKey) {
    throw new Error('微信支付商户号、证书序列号或商户私钥未配置')
  }
  const timestamp = Math.floor(Date.now() / 1000).toString()
  const nonce = randomBytes(16).toString('hex')
  const bodyText = bodyObj ? JSON.stringify(bodyObj) : ''
  const signature = signWechatRequest({
    method,
    canonicalUrl,
    timestamp,
    nonce,
    body: bodyText,
    privateKey,
  })
  const authHeader = `WECHATPAY2-SHA256-RSA2048 mchid="${mchId}",nonce_str="${nonce}",signature="${signature}",timestamp="${timestamp}",serial_no="${serialNo}"`

  const WECHAT_REQUEST_TIMEOUT_MS = 15_000
  let response: Response
  let text: string
  try {
    response = await fetch(`${WECHAT_BASE_URL}${canonicalUrl}`, {
      method,
      headers: {
        Authorization: authHeader,
        Accept: 'application/json',
        'User-Agent': 'LanmiaoTV-PaymentGateway/1.0',
        ...(bodyObj ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(bodyObj ? { body: bodyText } : {}),
      signal: AbortSignal.timeout(WECHAT_REQUEST_TIMEOUT_MS),
    })
    text = await response.text()
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
    throw new ApiError('EXTERNAL_ERROR', {
      message: isTimeout
        ? '微信支付网关请求超时，请稍后重试'
        : `微信支付网关连接失败: ${err instanceof Error ? err.message : String(err)}`,
      provider: 'wechat',
      timeout: isTimeout,
    })
  }
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : {}
  return { ok: response.ok, status: response.status, json }
}

export const wechatAdapter: PaymentProviderAdapter = {
  provider: 'wechat',

  async createCharge(config: GatewayRuntimeConfig, input: CreateChargeInput): Promise<CreateChargeResult> {
    const appId = String(config.publicConfig.appId || '')
    const mchId = String(config.publicConfig.mchId || '')
    const { ok, json } = await callWechatApi(config, 'POST', '/v3/pay/transactions/native', {
      appid: appId,
      mchid: mchId,
      description: input.subject.slice(0, 127),
      out_trade_no: input.orderNo,
      time_expire: input.expiresAt.toISOString(),
      notify_url: input.notifyUrl,
      amount: {
        total: Math.max(1, Math.floor(input.amountFen)),
        currency: 'CNY',
      },
    })
    if (!ok || !json.code_url) {
      throw new Error(`微信下单失败: ${String(json.message || json.code || 'unknown')}`)
    }
    return {
      qrCodeUrl: String(json.code_url),
      checkoutUrl: String(json.code_url),
      raw: json,
    }
  },

  async queryOrder(config: GatewayRuntimeConfig, orderNo: string, providerTradeNo?: string | null): Promise<QueryOrderResult> {
    const mchId = String(config.publicConfig.mchId || '')
    const { json } = await callWechatApi(
      config,
      'GET',
      `/v3/pay/transactions/out-trade-no/${encodeURIComponent(orderNo)}?mchid=${encodeURIComponent(mchId)}`,
    )
    const tradeState = String(json.trade_state || '')
    let status: QueryOrderResult['status'] = 'pending'
    if (tradeState === 'SUCCESS') status = 'paid'
    else if (tradeState === 'REFUND') status = 'refunded'
    else if (tradeState === 'CLOSED' || tradeState === 'REVOKED') status = 'closed'

    const payer = (json.payer && typeof json.payer === 'object' ? (json.payer as Record<string, unknown>).openid : null)
    const amount = (json.amount && typeof json.amount === 'object' ? (json.amount as Record<string, unknown>).payer_total : null)

    return {
      orderNo,
      status,
      providerTradeNo: json.transaction_id ? String(json.transaction_id) : providerTradeNo || null,
      payerChannelHash: payer ? sha256Hex(`wechat:${String(payer)}`) : null,
      paidAmountFen: typeof amount === 'number' ? amount : null,
      raw: json,
    }
  },

  async refundOrder(config: GatewayRuntimeConfig, input: RefundOrderInput): Promise<RefundOrderResult> {
    const { ok, json } = await callWechatApi(config, 'POST', '/v3/refund/domestic/refunds', {
      out_trade_no: input.orderNo,
      ...(input.providerTradeNo ? { transaction_id: input.providerTradeNo } : {}),
      out_refund_no: input.refundNo,
      reason: (input.reason || '系统退款').slice(0, 80),
      amount: {
        refund: Math.max(1, Math.floor(input.refundAmountFen)),
        total: Math.max(1, Math.floor(input.totalAmountFen)),
        currency: 'CNY',
      },
    })
    const refundStatus = String(json.status || '')
    return {
      refundNo: input.refundNo,
      providerRefundNo: json.refund_id ? String(json.refund_id) : null,
      status: ok && refundStatus === 'SUCCESS' ? 'succeeded' : ok && refundStatus === 'PROCESSING' ? 'pending' : 'failed',
      raw: json,
    }
  },

  async verifyWebhook(config: GatewayRuntimeConfig, rawBody: string, headers: Headers) {
    const apiV3Key = config.secrets.apiV3Key || ''
    const platformPublicKey = config.secrets.platformPublicKey || ''
    if (!apiV3Key) {
      return { verified: false, reason: 'Missing WeChat Pay API v3 key' }
    }

    const timestamp = headers.get('wechatpay-timestamp') || ''
    const nonce = headers.get('wechatpay-nonce') || ''
    const signature = headers.get('wechatpay-signature') || ''
    if (platformPublicKey) {
      if (!timestamp || !nonce || !signature) {
        return { verified: false, reason: 'Missing WeChat Pay signature headers' }
      }
      const message = `${timestamp}\n${nonce}\n${rawBody}\n`
      const verifier = createVerify('RSA-SHA256')
      verifier.update(message, 'utf8')
      if (!verifier.verify(formatPem(platformPublicKey, 'PUBLIC KEY'), signature, 'base64')) {
        return { verified: false, reason: 'WeChat Pay RSA signature verification failed' }
      }
    }

    let envelope: Record<string, unknown>
    try {
      envelope = JSON.parse(rawBody) as Record<string, unknown>
    } catch {
      return { verified: false, reason: 'Malformed JSON body' }
    }

    const resource = envelope.resource as Record<string, unknown> | undefined
    if (!resource || typeof resource.ciphertext !== 'string' || typeof resource.nonce !== 'string') {
      return { verified: false, reason: 'Missing encrypted resource payload' }
    }

    let plain: Record<string, unknown>
    try {
      plain = decryptWechatAesGcm({
        apiV3Key,
        ciphertext: resource.ciphertext,
        nonce: resource.nonce,
        associatedData: typeof resource.associated_data === 'string' ? resource.associated_data : '',
      })
    } catch (error) {
      return { verified: false, reason: error instanceof Error ? error.message : 'AEAD decrypt failed' }
    }

    const rawEventType = String(envelope.event_type || '')
    let eventType: 'payment.succeeded' | 'payment.closed' | 'refund.succeeded' | 'ignored' = 'ignored'
    if (rawEventType === 'TRANSACTION.SUCCESS' && String(plain.trade_state || 'SUCCESS') === 'SUCCESS') {
      eventType = 'payment.succeeded'
    } else if (rawEventType === 'REFUND.SUCCESS' && String(plain.refund_status || 'SUCCESS') === 'SUCCESS') {
      eventType = 'refund.succeeded'
    } else if (rawEventType === 'TRANSACTION.CLOSED') {
      eventType = 'payment.closed'
    }

    const payer = (plain.payer && typeof plain.payer === 'object' ? (plain.payer as Record<string, unknown>).openid : null)
    const amount = (plain.amount && typeof plain.amount === 'object' ? (plain.amount as Record<string, unknown>).total : null)

    return {
      verified: true,
      event: {
        eventId: String(envelope.id || `${String(plain.out_trade_no)}_${rawEventType}`),
        eventType,
        orderNo: String(plain.out_trade_no || ''),
        providerTradeNo: plain.transaction_id ? String(plain.transaction_id) : null,
        providerRefundNo: plain.refund_id ? String(plain.refund_id) : null,
        payerChannelHash: payer ? sha256Hex(`wechat:${String(payer)}`) : null,
        amountFen: typeof amount === 'number' ? amount : null,
        paidAt: plain.success_time ? new Date(String(plain.success_time)) : new Date(),
        payload: plain,
      },
    }
  },

  async probe(config: GatewayRuntimeConfig): Promise<ProbeResult> {
    const started = Date.now()
    const appId = String(config.publicConfig.appId || '')
    const mchId = String(config.publicConfig.mchId || '')
    const serialNo = String(config.publicConfig.serialNo || '')
    const privateKey = config.secrets.privateKey || ''
    const apiV3Key = config.secrets.apiV3Key || ''
    if (!appId || !mchId || !serialNo || !privateKey || !apiV3Key) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: '缺少 AppID、商户号、证书序列号、商户私钥或 API v3 密钥',
      }
    }
    if (Buffer.from(apiV3Key, 'utf8').length !== 32) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: 'API v3 密钥长度必须为 32 字节',
      }
    }
    try {
      const { ok, status, json } = await callWechatApi(config, 'GET', '/v3/certificates')
      return {
        ok,
        latencyMs: Date.now() - started,
        message: ok
          ? '微信支付 API v3 签名与平台证书接口连通性验证通过'
          : `微信接口返回 HTTP ${status}: ${String(json.message || json.code || 'unknown')}`,
      }
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  },
}
