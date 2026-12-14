import { createHash, createSign, createVerify } from 'node:crypto'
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

function formatPemKey(rawKey: string, kind: 'PRIVATE KEY' | 'RSA PRIVATE KEY' | 'PUBLIC KEY'): string {
  const trimmed = rawKey.trim()
  if (trimmed.includes('-----BEGIN')) return trimmed
  const clean = trimmed.replace(/\s+/g, '')
  const lines = clean.match(/.{1,64}/g) || [clean]
  return `-----BEGIN ${kind}-----\n${lines.join('\n')}\n-----END ${kind}-----`
}

function resolvePrivateKeyPem(rawKey: string): string {
  const trimmed = rawKey.trim()
  if (trimmed.includes('-----BEGIN')) return trimmed
  // Try PKCS#8 first (standard RSA2 key in Alipay portal), fallback to PKCS#1 framing if needed
  return formatPemKey(trimmed, 'PRIVATE KEY')
}

function formatAlipayTimestamp(date = new Date()): string {
  // Alipay expects yyyy-MM-dd HH:mm:ss in GMT+8
  const cst = new Date(date.getTime() + 8 * 60 * 60 * 1000)
  return cst.toISOString().slice(0, 19).replace('T', ' ')
}

function buildSignContent(params: Record<string, string>, includeSignType = true): string {
  return Object.keys(params)
    .filter((key) => {
      if (key === 'sign') return false
      if (!includeSignType && key === 'sign_type') return false
      return params[key] !== undefined && params[key] !== null && params[key] !== ''
    })
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&')
}

export function signAlipayParams(
  params: Record<string, string>,
  rawPrivateKey: string,
  includeSignType = true,
): string {
  const content = buildSignContent(params, includeSignType)
  const signer = createSign('RSA-SHA256')
  signer.update(content, 'utf8')
  try {
    return signer.sign(resolvePrivateKeyPem(rawPrivateKey), 'base64')
  } catch {
    const pkcs1Signer = createSign('RSA-SHA256')
    pkcs1Signer.update(content, 'utf8')
    return pkcs1Signer.sign(formatPemKey(rawPrivateKey, 'RSA PRIVATE KEY'), 'base64')
  }
}

export function verifyAlipayParams(params: Record<string, string>, rawPublicKey: string): boolean {
  const sign = params.sign
  if (!sign || !rawPublicKey) return false
  const content = buildSignContent(params, false)
  const verifier = createVerify('RSA-SHA256')
  verifier.update(content, 'utf8')
  return verifier.verify(formatPemKey(rawPublicKey, 'PUBLIC KEY'), sign, 'base64')
}

function fenToYuanString(amountFen: number): string {
  return (Math.max(0, Math.floor(amountFen)) / 100).toFixed(2)
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

async function callAlipayMethod(
  config: GatewayRuntimeConfig,
  method: string,
  bizContent: Record<string, unknown>,
  extraParams?: Record<string, string>,
) {
  const appId = String(config.publicConfig.appId || '')
  const privateKey = config.secrets.privateKey || ''
  const gatewayUrl = String(config.publicConfig.gatewayUrl || 'https://openapi.alipay.com/gateway.do')

  if (!appId || !privateKey) {
    throw new Error('支付宝 AppID 或应用私钥未配置')
  }

  const baseParams: Record<string, string> = {
    app_id: appId,
    method,
    format: 'JSON',
    charset: 'utf-8',
    sign_type: 'RSA2',
    timestamp: formatAlipayTimestamp(),
    version: '1.0',
    biz_content: JSON.stringify(bizContent),
    ...(extraParams || {}),
  }

  baseParams.sign = signAlipayParams(baseParams, privateKey)
  const search = new URLSearchParams(baseParams)

  const ALIPAY_REQUEST_TIMEOUT_MS = 15_000
  let json: Record<string, Record<string, unknown>>
  try {
    const response = await fetch(gatewayUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
      body: search.toString(),
      signal: AbortSignal.timeout(ALIPAY_REQUEST_TIMEOUT_MS),
    })
    json = (await response.json()) as Record<string, Record<string, unknown>>
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
    throw new ApiError('EXTERNAL_ERROR', {
      message: isTimeout
        ? '支付宝网关请求超时，请稍后重试'
        : `支付宝网关连接失败: ${err instanceof Error ? err.message : String(err)}`,
      provider: 'alipay',
      timeout: isTimeout,
    })
  }
  const responseKey = `${method.replace(/\./g, '_')}_response`
  const node = json[responseKey] || json.error_response || {}
  return { raw: json, node }
}

export const alipayAdapter: PaymentProviderAdapter = {
  provider: 'alipay',

  async createCharge(config: GatewayRuntimeConfig, input: CreateChargeInput): Promise<CreateChargeResult> {
    const appId = String(config.publicConfig.appId || '')
    const privateKey = config.secrets.privateKey || ''
    const gatewayUrl = String(config.publicConfig.gatewayUrl || 'https://openapi.alipay.com/gateway.do')
    if (!appId || !privateKey) {
      throw new Error('支付宝 AppID 或应用私钥未配置')
    }

    const method = input.channel === 'wap' ? 'alipay.trade.wap.pay' : 'alipay.trade.page.pay'
    const bizContent = {
      out_trade_no: input.orderNo,
      total_amount: fenToYuanString(input.amountFen),
      subject: input.subject.slice(0, 128),
      body: (input.body || input.subject).slice(0, 128),
      product_code: input.channel === 'wap' ? 'QUICK_WAP_WAY' : 'FAST_INSTANT_TRADE_PAY',
      time_expire: formatAlipayTimestamp(input.expiresAt),
    }

    const params: Record<string, string> = {
      app_id: appId,
      method,
      format: 'JSON',
      charset: 'utf-8',
      sign_type: 'RSA2',
      timestamp: formatAlipayTimestamp(),
      version: '1.0',
      notify_url: input.notifyUrl,
      ...(input.returnUrl ? { return_url: input.returnUrl } : {}),
      biz_content: JSON.stringify(bizContent),
    }
    params.sign = signAlipayParams(params, privateKey)
    const checkoutUrl = `${gatewayUrl}?${new URLSearchParams(params).toString()}`

    return {
      checkoutUrl,
      qrCodeUrl: checkoutUrl,
      raw: { method },
    }
  },

  async queryOrder(config: GatewayRuntimeConfig, orderNo: string, providerTradeNo?: string | null): Promise<QueryOrderResult> {
    const { node, raw } = await callAlipayMethod(config, 'alipay.trade.query', {
      out_trade_no: orderNo,
      ...(providerTradeNo ? { trade_no: providerTradeNo } : {}),
    })
    const tradeStatus = String(node.trade_status || '')
    const buyer = String(node.buyer_user_id || node.buyer_open_id || node.buyer_logon_id || '')
    let status: QueryOrderResult['status'] = 'pending'
    if (tradeStatus === 'TRADE_SUCCESS' || tradeStatus === 'TRADE_FINISHED') {
      status = 'paid'
    } else if (tradeStatus === 'TRADE_CLOSED') {
      status = 'closed'
    }
    const paidYuan = Number(node.total_amount)
    return {
      orderNo,
      status,
      providerTradeNo: node.trade_no ? String(node.trade_no) : providerTradeNo || null,
      payerChannelHash: buyer ? sha256Hex(`alipay:${buyer}`) : null,
      paidAmountFen: Number.isFinite(paidYuan) ? Math.round(paidYuan * 100) : null,
      raw,
    }
  },

  async refundOrder(config: GatewayRuntimeConfig, input: RefundOrderInput): Promise<RefundOrderResult> {
    const { node, raw } = await callAlipayMethod(config, 'alipay.trade.refund', {
      out_trade_no: input.orderNo,
      ...(input.providerTradeNo ? { trade_no: input.providerTradeNo } : {}),
      refund_amount: fenToYuanString(input.refundAmountFen),
      out_request_no: input.refundNo,
      refund_reason: (input.reason || '系统退款').slice(0, 128),
    })
    const ok = String(node.code || '') === '10000' && String(node.fund_change || 'Y') === 'Y'
    return {
      refundNo: input.refundNo,
      providerRefundNo: node.trade_no ? String(node.trade_no) : null,
      status: ok || String(node.code || '') === '10000' ? 'succeeded' : 'failed',
      raw,
    }
  },

  async verifyWebhook(config: GatewayRuntimeConfig, rawBody: string) {
    const publicKey = config.secrets.alipayPublicKey || ''
    if (!publicKey) {
      return { verified: false, reason: 'Missing alipayPublicKey' }
    }

    const search = new URLSearchParams(rawBody)
    const params: Record<string, string> = {}
    search.forEach((value, key) => {
      params[key] = value
    })

    if (!verifyAlipayParams(params, publicKey)) {
      return { verified: false, reason: 'Alipay RSA2 signature verification failed' }
    }

    const tradeStatus = params.trade_status || ''
    const hasRefundFee = Number(params.refund_fee || 0) > 0
    let eventType: 'payment.succeeded' | 'payment.closed' | 'refund.succeeded' | 'ignored' = 'ignored'
    if (tradeStatus === 'TRADE_CLOSED' && hasRefundFee) {
      eventType = 'refund.succeeded'
    } else if (tradeStatus === 'TRADE_SUCCESS' || tradeStatus === 'TRADE_FINISHED') {
      eventType = hasRefundFee ? 'refund.succeeded' : 'payment.succeeded'
    } else if (tradeStatus === 'TRADE_CLOSED') {
      eventType = 'payment.closed'
    }

    const buyer = params.buyer_id || params.buyer_open_id || params.buyer_logon_id || ''
    const amountYuan = Number(params.total_amount || 0)

    return {
      verified: true,
      event: {
        eventId: params.notify_id || `${params.trade_no || params.out_trade_no}_${tradeStatus}`,
        eventType,
        orderNo: params.out_trade_no || '',
        providerTradeNo: params.trade_no || null,
        payerChannelHash: buyer ? sha256Hex(`alipay:${buyer}`) : null,
        amountFen: Number.isFinite(amountYuan) && amountYuan > 0 ? Math.round(amountYuan * 100) : null,
        paidAt: params.gmt_payment ? new Date(`${params.gmt_payment.replace(' ', 'T')}+08:00`) : new Date(),
        payload: params,
      },
    }
  },

  async probe(config: GatewayRuntimeConfig): Promise<ProbeResult> {
    const started = Date.now()
    const appId = String(config.publicConfig.appId || '')
    const privateKey = config.secrets.privateKey || ''
    const alipayPublicKey = config.secrets.alipayPublicKey || ''
    if (!appId || !privateKey || !alipayPublicKey) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: '缺少 AppID、应用私钥或支付宝公钥',
      }
    }
    try {
      // Sign check + live API ping using non-existent trade number; ACQ.TRADE_NOT_EXIST proves auth passed
      const { node } = await callAlipayMethod(config, 'alipay.trade.query', {
        out_trade_no: `LM_PROBE_${Date.now()}`,
      })
      const code = String(node.code || '')
      const subCode = String(node.sub_code || '')
      const ok = code === '10000' || subCode === 'ACQ.TRADE_NOT_EXIST'
      return {
        ok,
        latencyMs: Date.now() - started,
        message: ok
          ? '支付宝网关签名与连通性验证通过'
          : `网关返回错误: ${code} ${subCode} ${String(node.sub_msg || node.msg || '')}`.trim(),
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
