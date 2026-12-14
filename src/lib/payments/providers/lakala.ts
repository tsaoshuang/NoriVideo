import { createHash, createPublicKey, createSign, createVerify, randomBytes, X509Certificate } from 'node:crypto'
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

export const LAKALA_PROD_BASE_URL = 'https://s2.lakala.com'
export const LAKALA_SANDBOX_BASE_URL = 'https://test.wsmsd.cn/sit'

export type LakalaProductMode = 'cashier' | 'preorder'
export type LakalaAccountType = 'WECHAT' | 'ALIPAY' | 'UQRCODEPAY'

const REQUEST_TIMEOUT_MS = 10_000

function unescapeMultiline(raw: string): string {
  return raw.trim().replace(/\\n/g, '\n').replace(/\r\n/g, '\n')
}

export function normalizeLakalaPrivateKeyPem(rawKey: string): string {
  const unescaped = unescapeMultiline(rawKey)
  if (unescaped.includes('-----BEGIN')) return unescaped
  const clean = unescaped.replace(/\s+/g, '')
  const lines = clean.match(/.{1,64}/g) || [clean]
  return `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----`
}

export function resolveLakalaVerifyKey(rawCertOrPem: string) {
  const unescaped = unescapeMultiline(rawCertOrPem)
  if (unescaped.includes('-----BEGIN CERTIFICATE-----')) {
    return new X509Certificate(unescaped).publicKey
  }
  if (unescaped.includes('-----BEGIN')) {
    return createPublicKey(unescaped)
  }
  const clean = unescaped.replace(/\s+/g, '')
  const lines = clean.match(/.{1,64}/g) || [clean]
  const certPem = `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----`
  try {
    return new X509Certificate(certPem).publicKey
  } catch {
    const pubPem = `-----BEGIN PUBLIC KEY-----\n${lines.join('\n')}\n-----END PUBLIC KEY-----`
    return createPublicKey(pubPem)
  }
}

export function formatLakalaShanghaiTime(date = new Date()): string {
  const shifted = new Date(date.getTime() + 8 * 3600_000)
  const y = shifted.getUTCFullYear()
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const d = String(shifted.getUTCDate()).padStart(2, '0')
  const hh = String(shifted.getUTCHours()).padStart(2, '0')
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0')
  const ss = String(shifted.getUTCSeconds()).padStart(2, '0')
  return `${y}${m}${d}${hh}${mm}${ss}`
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function resolveLakalaBaseUrl(config: GatewayRuntimeConfig): string {
  const custom = typeof config.publicConfig.gatewayUrl === 'string' ? config.publicConfig.gatewayUrl.trim() : ''
  if (custom) return custom.replace(/\/+$/, '')
  return config.sandbox ? LAKALA_SANDBOX_BASE_URL : LAKALA_PROD_BASE_URL
}

export function resolveLakalaProductMode(config: GatewayRuntimeConfig): LakalaProductMode {
  return config.publicConfig.productMode === 'preorder' ? 'preorder' : 'cashier'
}

export function resolveLakalaAccountType(config: GatewayRuntimeConfig): LakalaAccountType {
  const raw = typeof config.publicConfig.accountType === 'string' ? config.publicConfig.accountType.trim().toUpperCase() : ''
  if (raw === 'ALIPAY' || raw === 'UQRCODEPAY') return raw
  return 'WECHAT'
}

export interface LakalaSignedRequest {
  timestamp: string
  nonceStr: string
  signContent: string
  signature: string
  authorization: string
}

/**
 * Lakala Open Platform V3 LKLAPI-SHA256withRSA request signer.
 * Canonical 5-line string (each line terminated with `\n`, including the final body line):
 *   `${appId}\n${serialNo}\n${timestamp}\n${nonceStr}\n${body}\n`
 */
export function buildLakalaSignedRequest(input: {
  appId: string
  serialNo: string
  body: string
  privateKey: string
  now?: Date
  nonceStr?: string
}): LakalaSignedRequest {
  const appId = input.appId.trim()
  const serialNo = input.serialNo.trim()
  const timestamp = String(Math.floor((input.now || new Date()).getTime() / 1000))
  const nonceStr = (input.nonceStr || randomBytes(12).toString('hex')).slice(0, 32)
  const signContent = `${appId}\n${serialNo}\n${timestamp}\n${nonceStr}\n${input.body}\n`
  const signer = createSign('RSA-SHA256')
  signer.update(signContent, 'utf8')
  const signature = signer.sign(normalizeLakalaPrivateKeyPem(input.privateKey), 'base64')
  const authorization =
    `LKLAPI-SHA256withRSA appid="${appId}",serial_no="${serialNo}",timestamp="${timestamp}",nonce_str="${nonceStr}",signature="${signature}"`

  return {
    timestamp,
    nonceStr,
    signContent,
    signature,
    authorization,
  }
}

export interface ParsedLakalaNotifyHeaders {
  appId: string
  serialNo: string
  timestamp: string
  nonceStr: string
  signature: string
}

export function parseLakalaNotifyHeaders(headers: Headers): ParsedLakalaNotifyHeaders {
  const auth = headers.get('authorization') || headers.get('Authorization') || ''
  const parsed: Record<string, string> = {}
  if (auth) {
    const body = auth.replace(/^LKLAPI-[A-Za-z0-9-]+\s+/i, '')
    const re = /([a-zA-Z0-9_]+)\s*=\s*"([^"]*)"/g
    let match: RegExpExecArray | null
    while ((match = re.exec(body)) !== null) {
      parsed[match[1].toLowerCase()] = match[2]
    }
  }

  return {
    appId: headers.get('lklapi-appid') || parsed.appid || '',
    serialNo: headers.get('lklapi-serial') || headers.get('lklapi-serial-no') || parsed.serial_no || '',
    timestamp: headers.get('lklapi-timestamp') || parsed.timestamp || '',
    nonceStr: headers.get('lklapi-nonce') || headers.get('lklapi-nonce-str') || parsed.nonce_str || '',
    signature: headers.get('lklapi-signature') || parsed.signature || '',
  }
}

export function verifyLakalaNotificationSignature(params: {
  rawBody: string
  headers: Headers
  platformCert: string
  appId?: string
}): { verified: boolean; reason?: string } {
  const parsed = parseLakalaNotifyHeaders(params.headers)
  if (!parsed.timestamp || !parsed.nonceStr || !parsed.signature) {
    return { verified: false, reason: 'Missing Lakala signature headers (timestamp/nonce_str/signature)' }
  }

  let verifyKey: ReturnType<typeof resolveLakalaVerifyKey>
  try {
    verifyKey = resolveLakalaVerifyKey(params.platformCert)
  } catch (error) {
    return {
      verified: false,
      reason: `Invalid Lakala platform verification certificate: ${error instanceof Error ? error.message : String(error)}`,
    }
  }

  const effectiveAppId = parsed.appId || (params.appId || '').trim()
  const candidates: string[] = []
  // Standard Lakala V3 5-line notification format when appId/serialNo are included
  if (effectiveAppId || parsed.serialNo) {
    candidates.push(`${effectiveAppId}\n${parsed.serialNo}\n${parsed.timestamp}\n${parsed.nonceStr}\n${params.rawBody}\n`)
  }
  // Standard Lakala Authorization notification 3-line format: timestamp\nnonce_str\nbody\n
  candidates.push(`${parsed.timestamp}\n${parsed.nonceStr}\n${params.rawBody}\n`)

  for (const message of candidates) {
    try {
      const verifier = createVerify('RSA-SHA256')
      verifier.update(message, 'utf8')
      if (verifier.verify(verifyKey, parsed.signature, 'base64')) {
        return { verified: true }
      }
    } catch {
      // Try next candidate format
    }
  }

  return { verified: false, reason: 'Lakala RSA-SHA256 webhook signature verification failed' }
}

async function callLakalaApi(
  config: GatewayRuntimeConfig,
  path: string,
  reqData: Record<string, unknown>,
  options?: { now?: Date; nonceStr?: string },
) {
  const appId = String(config.publicConfig.appId || '').trim()
  const serialNo = String(config.publicConfig.serialNo || '').trim()
  const privateKey = (config.secrets.privateKey || '').trim()
  if (!appId || !serialNo || !privateKey) {
    throw new Error('拉卡拉 AppID、证书序列号或商户私钥未配置')
  }

  const now = options?.now || new Date()
  const body = JSON.stringify({
    req_time: formatLakalaShanghaiTime(now),
    version: '3.0',
    req_data: reqData,
  })
  const signed = buildLakalaSignedRequest({
    appId,
    serialNo,
    body,
    privateKey,
    now,
    nonceStr: options?.nonceStr,
  })

  const baseUrl = resolveLakalaBaseUrl(config)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

  let response: Response
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        Authorization: signed.authorization,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'LanmiaoTV-PaymentGateway/1.0',
      },
      body,
      signal: controller.signal,
    })
  } catch (err) {
    throw new Error(
      err instanceof Error && err.name === 'AbortError'
        ? '拉卡拉支付网关请求超时，请稍后重试'
        : `拉卡拉支付网关连接失败: ${err instanceof Error ? err.message : String(err)}`,
    )
  } finally {
    clearTimeout(timer)
  }

  const rawText = await response.text()
  let json: Record<string, unknown> = {}
  try {
    json = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {}
  } catch {
    throw new Error(`拉卡拉网关返回非 JSON 报文（HTTP ${response.status}）`)
  }
  return { ok: response.ok, status: response.status, json }
}

function parseIntFen(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value)
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number.parseInt(value.trim(), 10)
  return null
}

function parseLakalaDate(raw: unknown): Date | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (/^\d{14}$/.test(trimmed)) {
    const iso = `${trimmed.slice(0, 4)}-${trimmed.slice(4, 6)}-${trimmed.slice(6, 8)}T${trimmed.slice(8, 10)}:${trimmed.slice(10, 12)}:${trimmed.slice(12, 14)}+08:00`
    const parsed = new Date(iso)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }
  const parsed = new Date(trimmed)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

function mapCashierStatus(orderStatus: string): QueryOrderResult['status'] {
  const s = orderStatus.trim()
  if (s === '2') return 'paid'
  if (s === '6') return 'refunded'
  if (s === '3' || s === '4' || s === '5' || s === '7') return 'closed'
  return 'pending'
}

function mapLabsTradeState(tradeState: string): QueryOrderResult['status'] {
  const s = tradeState.trim().toUpperCase()
  if (s === 'SUCCESS') return 'paid'
  if (s === 'REFUND' || s === 'PARTIAL_REFUND') return 'refunded'
  if (s === 'FAIL' || s === 'CANCEL' || s === 'CLOSE' || s === 'CLOSED' || s === 'REVOKED') return 'closed'
  return 'pending'
}

function extractTradeInfo(respData: Record<string, unknown>): Record<string, unknown> | null {
  const raw = respData.order_trade_info
  if (Array.isArray(raw)) {
    const paid = raw.find(
      (item) => item && typeof item === 'object' && String((item as Record<string, unknown>).trade_status || '').toUpperCase() === 'S',
    )
    const first = paid || raw[0]
    return first && typeof first === 'object' ? (first as Record<string, unknown>) : null
  }
  if (raw && typeof raw === 'object') {
    return raw as Record<string, unknown>
  }
  return null
}

function sanitizeClientIp(ip: string | null | undefined): string {
  if (!ip) return '127.0.0.1'
  const first = ip.split(',')[0].trim()
  return /^[\d.:a-fA-F]+$/.test(first) ? first : '127.0.0.1'
}

export const lakalaAdapter: PaymentProviderAdapter = {
  provider: 'lakala',

  async createCharge(config: GatewayRuntimeConfig, input: CreateChargeInput): Promise<CreateChargeResult> {
    const merchantNo = String(config.publicConfig.merchantNo || '').trim()
    const termNo = String(config.publicConfig.termNo || '').trim()
    if (!merchantNo) {
      throw new Error('拉卡拉商户号（merchant_no）未配置')
    }

    const mode = resolveLakalaProductMode(config)

    if (mode === 'preorder') {
      if (!termNo) {
        throw new Error('拉卡拉聚合主扫模式需要配置终端号（term_no）')
      }
      const accountType = resolveLakalaAccountType(config)
      const { ok, json } = await callLakalaApi(config, '/api/v3/labs/trans/preorder', {
        merchant_no: merchantNo,
        term_no: termNo,
        out_trade_no: input.orderNo,
        account_type: accountType,
        trans_type: '41',
        total_amount: String(Math.max(1, Math.floor(input.amountFen))),
        location_info: {
          request_ip: sanitizeClientIp(input.clientIp),
        },
        notify_url: input.notifyUrl,
        subject: input.subject.slice(0, 64),
      })

      const code = String(json.code || '')
      const respData = (json.resp_data && typeof json.resp_data === 'object'
        ? (json.resp_data as Record<string, unknown>)
        : {})
      const accResp = (respData.acc_resp_fields && typeof respData.acc_resp_fields === 'object'
        ? (respData.acc_resp_fields as Record<string, unknown>)
        : {})
      const qrCode = String(accResp.code || respData.code_url || accResp.prepay_id || '')

      if (!ok || code !== 'BBS00000' || !qrCode) {
        throw new Error(`拉卡拉聚合主扫下单失败: [${code || 'ERR'}] ${String(json.msg || '未知错误')}`)
      }

      return {
        qrCodeUrl: qrCode,
        checkoutUrl: /^https?:\/\//.test(qrCode) ? qrCode : null,
        providerTradeNo: respData.trade_no ? String(respData.trade_no) : null,
        raw: json,
      }
    }

    // Default mode: 聚合收银台 (CCSS special_create) — unified QR + H5/PC checkout for WeChat / Alipay / UnionPay
    const { ok, json } = await callLakalaApi(config, '/api/v3/ccss/counter/order/special_create', {
      out_order_no: input.orderNo,
      merchant_no: merchantNo,
      total_amount: Math.max(1, Math.floor(input.amountFen)),
      order_efficient_time: formatLakalaShanghaiTime(input.expiresAt),
      notify_url: input.notifyUrl,
      ...(input.returnUrl ? { callback_url: input.returnUrl } : {}),
      order_info: input.subject.slice(0, 64),
      support_refund: 1,
      support_cancel: 1,
      ...(termNo ? { term_no: termNo } : {}),
    })

    const code = String(json.code || '')
    const respData = (json.resp_data && typeof json.resp_data === 'object'
      ? (json.resp_data as Record<string, unknown>)
      : {})
    const counterUrl = String(respData.counter_url || '')

    if (!ok || code !== '000000' || !counterUrl) {
      throw new Error(`拉卡拉收银台下单失败: [${code || 'ERR'}] ${String(json.msg || '未知错误')}`)
    }

    return {
      checkoutUrl: counterUrl,
      qrCodeUrl: counterUrl,
      providerTradeNo: respData.pay_order_no ? String(respData.pay_order_no) : null,
      raw: json,
    }
  },

  async queryOrder(
    config: GatewayRuntimeConfig,
    orderNo: string,
    providerTradeNo?: string | null,
  ): Promise<QueryOrderResult> {
    const merchantNo = String(config.publicConfig.merchantNo || '').trim()
    const termNo = String(config.publicConfig.termNo || '').trim()
    const mode = resolveLakalaProductMode(config)

    if (mode === 'preorder') {
      const { json } = await callLakalaApi(config, '/api/v3/labs/query/tradequery', {
        merchant_no: merchantNo,
        term_no: termNo,
        out_trade_no: orderNo,
        ...(providerTradeNo ? { trade_no: providerTradeNo } : {}),
      })
      const respData = (json.resp_data && typeof json.resp_data === 'object'
        ? (json.resp_data as Record<string, unknown>)
        : {})
      const status = mapLabsTradeState(String(respData.trade_state || ''))
      const payerId = respData.user_id2 || respData.user_id1 || respData.acc_trade_no || null

      return {
        orderNo,
        status,
        providerTradeNo: respData.trade_no ? String(respData.trade_no) : providerTradeNo || null,
        payerChannelHash: payerId ? sha256Hex(`lakala:${String(payerId)}`) : null,
        paidAmountFen: parseIntFen(respData.payer_amount ?? respData.total_amount),
        paidAt: parseLakalaDate(respData.trade_time),
        raw: json,
      }
    }

    const { json } = await callLakalaApi(config, '/api/v3/ccss/counter/order/query', {
      merchant_no: merchantNo,
      out_order_no: orderNo,
      ...(providerTradeNo ? { pay_order_no: providerTradeNo } : {}),
    })
    const respData = (json.resp_data && typeof json.resp_data === 'object'
      ? (json.resp_data as Record<string, unknown>)
      : {})
    const tradeInfo = extractTradeInfo(respData)
    const status = mapCashierStatus(String(respData.order_status ?? ''))
    const payerId = tradeInfo?.user_id2 || tradeInfo?.user_id1 || null
    const resolvedTradeNo =
      (tradeInfo?.trade_no ? String(tradeInfo.trade_no) : null)
      || (respData.pay_order_no ? String(respData.pay_order_no) : null)
      || providerTradeNo
      || null

    return {
      orderNo,
      status,
      providerTradeNo: resolvedTradeNo,
      payerChannelHash: payerId ? sha256Hex(`lakala:${String(payerId)}`) : null,
      paidAmountFen: parseIntFen(tradeInfo?.payer_amount ?? tradeInfo?.trade_amount ?? respData.total_amount),
      paidAt: parseLakalaDate(tradeInfo?.trade_time ?? respData.pay_time),
      raw: json,
    }
  },

  async refundOrder(config: GatewayRuntimeConfig, input: RefundOrderInput): Promise<RefundOrderResult> {
    const merchantNo = String(config.publicConfig.merchantNo || '').trim()
    const termNo = String(config.publicConfig.termNo || '').trim()
    if (!merchantNo || !termNo) {
      throw new Error('拉卡拉退款需要配置商户号（merchant_no）与终端号（term_no）')
    }

    const mode = resolveLakalaProductMode(config)
    const refundPath = mode === 'preorder' ? '/api/v3/labs/relation/refund' : '/api/v3/rfd/refund_front/refund'
    const { ok, json } = await callLakalaApi(config, refundPath, {
      merchant_no: merchantNo,
      term_no: termNo,
      out_trade_no: input.refundNo,
      refund_amount: String(Math.max(1, Math.floor(input.refundAmountFen))),
      origin_out_trade_no: input.orderNo,
      ...(input.providerTradeNo ? { origin_trade_no: input.providerTradeNo } : {}),
      location_info: {
        request_ip: '127.0.0.1',
      },
      refund_reason: (input.reason || '系统退款').slice(0, 64),
    })

    const code = String(json.code || '')
    const respData = (json.resp_data && typeof json.resp_data === 'object'
      ? (json.resp_data as Record<string, unknown>)
      : {})
    const state = String(respData.trade_state || '').toUpperCase()
    const isSuccessCode = code === '000000' || code === 'BBS00000'
    const status: RefundOrderResult['status'] =
      ok && isSuccessCode
        ? (state === 'DEAL' || state === 'PROCESSING' ? 'pending' : 'succeeded')
        : 'failed'

    return {
      refundNo: input.refundNo,
      providerRefundNo: respData.trade_no ? String(respData.trade_no) : null,
      status,
      raw: json,
    }
  },

  async verifyWebhook(config: GatewayRuntimeConfig, rawBody: string, headers: Headers) {
    const platformCert = (config.secrets.platformCert || '').trim()
    const appId = String(config.publicConfig.appId || '').trim()

    if (!platformCert) {
      return { verified: false, reason: 'Missing Lakala platform verification certificate (lkl-apigw-v2.cer)' }
    }

    const sigCheck = verifyLakalaNotificationSignature({
      rawBody,
      headers,
      platformCert,
      appId,
    })
    if (!sigCheck.verified) {
      return { verified: false, reason: sigCheck.reason }
    }

    let payload: Record<string, unknown>
    try {
      payload = JSON.parse(rawBody) as Record<string, unknown>
    } catch {
      return { verified: false, reason: 'Malformed JSON body' }
    }

    // Handle both CCSS Cashier notify (`out_order_no`, `order_status`, `order_trade_info`)
    // and Labs Preorder / Refund notify (`out_trade_no`, `trade_state`, `origin_out_trade_no`).
    const data = (payload.resp_data && typeof payload.resp_data === 'object'
      ? (payload.resp_data as Record<string, unknown>)
      : payload)

    const isCashier = data.out_order_no !== undefined || data.order_status !== undefined
    if (isCashier) {
      const tradeInfo = extractTradeInfo(data)
      const orderNo = String(data.out_order_no || '')
      const orderStatus = String(data.order_status ?? '')
      const tradeNo =
        (tradeInfo?.trade_no ? String(tradeInfo.trade_no) : null)
        || (data.pay_order_no ? String(data.pay_order_no) : null)
      const payerId = tradeInfo?.user_id2 || tradeInfo?.user_id1 || null

      let eventType: VerifiedWebhookEvent['eventType'] = 'ignored'
      if (orderStatus === '2') eventType = 'payment.succeeded'
      else if (orderStatus === '6') eventType = 'refund.succeeded'
      else if (orderStatus === '3' || orderStatus === '4' || orderStatus === '5' || orderStatus === '7') {
        eventType = 'payment.closed'
      }

      return {
        verified: true,
        event: {
          eventId: String(data.pay_order_no || tradeNo || orderNo) + `:${orderStatus}`,
          eventType,
          orderNo,
          providerTradeNo: tradeNo,
          providerRefundNo: eventType === 'refund.succeeded' ? tradeNo : null,
          payerChannelHash: payerId ? sha256Hex(`lakala:${String(payerId)}`) : null,
          amountFen: parseIntFen(tradeInfo?.payer_amount ?? tradeInfo?.trade_amount ?? data.total_amount),
          paidAt: parseLakalaDate(tradeInfo?.trade_time ?? data.pay_time) || new Date(),
          payload: data,
        },
      }
    }

    // Labs Preorder / Refund notification
    const tradeState = String(data.trade_state || '').toUpperCase()
    const isRefund = Boolean(data.origin_out_trade_no || data.refund_amount || tradeState === 'REFUND')
    const orderNo = String((isRefund ? data.origin_out_trade_no : data.out_trade_no) || data.out_trade_no || '')
    const tradeNo = data.trade_no ? String(data.trade_no) : null
    const payerId = data.user_id2 || data.user_id1 || null

    let eventType: VerifiedWebhookEvent['eventType'] = 'ignored'
    if (isRefund && (tradeState === 'SUCCESS' || tradeState === 'REFUND' || !tradeState)) {
      eventType = 'refund.succeeded'
    } else if (tradeState === 'SUCCESS') {
      eventType = 'payment.succeeded'
    } else if (tradeState === 'FAIL' || tradeState === 'CANCEL' || tradeState === 'CLOSE' || tradeState === 'CLOSED') {
      eventType = 'payment.closed'
    }

    return {
      verified: true,
      event: {
        eventId: String(tradeNo || data.out_trade_no || orderNo) + `:${tradeState || 'NOTIFY'}`,
        eventType,
        orderNo,
        providerTradeNo: isRefund ? (data.origin_trade_no ? String(data.origin_trade_no) : null) : tradeNo,
        providerRefundNo: isRefund ? tradeNo : null,
        payerChannelHash: payerId ? sha256Hex(`lakala:${String(payerId)}`) : null,
        amountFen: parseIntFen(isRefund ? data.refund_amount : (data.payer_amount ?? data.total_amount)),
        paidAt: parseLakalaDate(data.trade_time) || new Date(),
        payload: data,
      },
    }
  },

  async probe(config: GatewayRuntimeConfig): Promise<ProbeResult> {
    const started = Date.now()
    const appId = String(config.publicConfig.appId || '').trim()
    const serialNo = String(config.publicConfig.serialNo || '').trim()
    const merchantNo = String(config.publicConfig.merchantNo || '').trim()
    const termNo = String(config.publicConfig.termNo || '').trim()
    const privateKey = (config.secrets.privateKey || '').trim()
    const platformCert = (config.secrets.platformCert || '').trim()

    if (!appId || !serialNo || !merchantNo || !privateKey) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: '配置不完整：请填写 AppID、证书序列号（serial_no）、商户号（merchant_no）及商户私钥（.pem）',
      }
    }
    if (resolveLakalaProductMode(config) === 'preorder' && !termNo) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: '聚合主扫模式请补充填写终端号（term_no）',
      }
    }

    // 1) Local cryptographic self-check for private key & platform cert
    try {
      buildLakalaSignedRequest({
        appId,
        serialNo,
        body: '{"probe":true}',
        privateKey,
      })
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: `商户私钥 PEM 格式错误: ${error instanceof Error ? error.message : String(error)}`,
      }
    }

    if (platformCert) {
      try {
        resolveLakalaVerifyKey(platformCert)
      } catch (error) {
        return {
          ok: false,
          latencyMs: Date.now() - started,
          message: `通知验签证书（.cer / 公钥）格式错误: ${error instanceof Error ? error.message : String(error)}`,
        }
      }
    }

    // 2) Live signed connectivity probe against Lakala gateway
    try {
      const mode = resolveLakalaProductMode(config)
      const probeOrderNo = `LMPROBE${Date.now()}`
      const res = mode === 'preorder'
        ? await callLakalaApi(config, '/api/v3/labs/query/tradequery', {
            merchant_no: merchantNo,
            term_no: termNo,
            out_trade_no: probeOrderNo,
          })
        : await callLakalaApi(config, '/api/v3/ccss/counter/order/query', {
            merchant_no: merchantNo,
            out_order_no: probeOrderNo,
          })

      const code = String(res.json.code || '')
      const msg = String(res.json.msg || '')
      const authFailed =
        res.status === 401
        || res.status === 403
        || /sign|签名|鉴权|appid|serial|证书/i.test(`${code} ${msg}`)

      if (authFailed) {
        return {
          ok: false,
          latencyMs: Date.now() - started,
          message: `拉卡拉鉴权或签名失败（HTTP ${res.status} / ${code || 'ERR'}）: ${msg || '请检查 AppID、证书序列号与私钥是否匹配'}`,
        }
      }

      const certNote = platformCert ? '，通知验签证书校验正常' : '（提示：尚未配置通知验签证书 lkl-apigw-v2.cer）'
      return {
        ok: true,
        latencyMs: Date.now() - started,
        message: `拉卡拉${config.sandbox ? '测试' : '生产'}网关连通且 RSA 签名验证通过（${mode === 'cashier' ? '聚合收银台' : '聚合主扫'}）${certNote}`,
      }
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: error instanceof Error ? error.message : '拉卡拉网关探测失败',
      }
    }
  },
}
