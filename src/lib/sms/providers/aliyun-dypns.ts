import { createHash, createHmac, randomUUID } from 'node:crypto'
import { ApiError } from '@/lib/api-errors'

export interface AliyunDypnsRuntimeConfig {
  accessKeyId: string
  accessKeySecret: string
  signName: string
  templateCode: string
  endpoint?: string // 默认 'dypnsapi.aliyuncs.com'
}

export interface SendSmsVerifyResult {
  provider: 'aliyun_dypns'
  bizId: string | null
  requestId: string | null
}

export interface SignedAliyunRequest {
  url: string
  canonicalQueryString: string
  canonicalRequest: string
  stringToSign: string
  authorization: string
  headers: Record<string, string>
}

export function percentEncode(str: string): string {
  return encodeURIComponent(str)
    .replace(/!/g, '%21')
    .replace(/'/g, '%27')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\*/g, '%2A')
}

export function mapAliyunSmsError(code: string, message: string): ApiError {
  switch (code) {
    case 'isv.BUSINESS_LIMIT_CONTROL':
      return new ApiError('CONFLICT', {
        code: 'SMS_RATE_LIMITED',
        message: '该手机号获取验证码过于频繁，请稍后再试。',
      })
    case 'isv.MOBILE_NUMBER_ILLEGAL':
      return new ApiError('INVALID_PARAMS', {
        code: 'SMS_INVALID_PHONE',
        message: '手机号格式不正确，请核对后重试。',
      })
    case 'isv.AMOUNT_NOT_ENOUGH':
    case 'isv.OUT_OF_SERVICE':
      return new ApiError('INTERNAL_ERROR', {
        code: 'SMS_SERVICE_QUOTA_EXHAUSTED',
        message: '短信服务暂时不可用，请联系平台管理员检查短信余额。',
      })
    case 'InvalidAccessKeyId.NotFound':
    case 'SignatureDoesNotMatch':
    case 'Forbidden.RAM':
      return new ApiError('INTERNAL_ERROR', {
        code: 'SMS_GATEWAY_AUTH_FAILED',
        message: '短信网关鉴权失败，请联系平台管理员检查 AccessKey 与 RAM 权限配置。',
      })
    default:
      return new ApiError('INTERNAL_ERROR', {
        code: 'SMS_SEND_FAILED',
        message: `短信发送失败（${code || 'UNKNOWN'}）：${message || '请稍后重试'}`,
      })
  }
}

export function buildAliyunDypnsSignedRequest(input: {
  config: AliyunDypnsRuntimeConfig
  phone: string
  code: string
  validMinutes?: number
  intervalSec?: number
  templateCodeOverride?: string
  now?: Date
  nonce?: string
}): SignedAliyunRequest {
  const host = (input.config.endpoint || 'dypnsapi.aliyuncs.com')
    .trim()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '')
  const validMinutes = Math.max(1, Math.min(30, input.validMinutes ?? 5))
  const intervalSec = Math.max(30, Math.min(300, input.intervalSec ?? 60))

  const params: Record<string, string> = {
    PhoneNumber: input.phone,
    SignName: input.config.signName.trim(),
    TemplateCode: (input.templateCodeOverride || input.config.templateCode).trim(),
    TemplateParam: JSON.stringify({ code: input.code, min: String(validMinutes) }),
    CodeLength: String(input.code.length),
    ValidTime: String(validMinutes * 60),
    Interval: String(intervalSec),
  }

  const method = 'POST'
  const action = 'SendSmsVerifyCode'
  const version = '2017-05-25'
  const isoDate = (input.now || new Date()).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const nonce = input.nonce || randomUUID()

  const canonicalQueryString = Object.entries(params)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${percentEncode(k)}=${percentEncode(v)}`)
    .join('&')

  const payloadHash = createHash('sha256').update('').digest('hex')
  const baseHeaders: Record<string, string> = {
    host,
    'x-acs-action': action,
    'x-acs-content-sha256': payloadHash,
    'x-acs-date': isoDate,
    'x-acs-signature-nonce': nonce,
    'x-acs-version': version,
  }

  const signedHeaderKeys = Object.keys(baseHeaders).sort()
  const canonicalHeaders = signedHeaderKeys.map((k) => `${k}:${baseHeaders[k].trim()}\n`).join('')
  const signedHeaders = signedHeaderKeys.join(';')

  const canonicalRequest = [
    method,
    '/',
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')

  const hashedCanonicalRequest = createHash('sha256').update(canonicalRequest).digest('hex')
  const stringToSign = `ACS3-HMAC-SHA256\n${hashedCanonicalRequest}`
  const signature = createHmac('sha256', input.config.accessKeySecret.trim())
    .update(stringToSign)
    .digest('hex')

  const authorization =
    `ACS3-HMAC-SHA256 Credential=${input.config.accessKeyId.trim()},SignedHeaders=${signedHeaders},Signature=${signature}`

  return {
    url: `https://${host}/?${canonicalQueryString}`,
    canonicalQueryString,
    canonicalRequest,
    stringToSign,
    authorization,
    headers: {
      ...baseHeaders,
      Authorization: authorization,
    },
  }
}

export async function sendAliyunDypnsVerifyCode(input: {
  config: AliyunDypnsRuntimeConfig
  phone: string // 11 位中国大陆手机号，如 '17601426829'
  code: string  // 6 位数字验证码，如 '682941'
  validMinutes?: number // 默认 5
  intervalSec?: number  // 默认 60
  templateCodeOverride?: string
  now?: Date
  nonce?: string
  timeoutMs?: number
}): Promise<SendSmsVerifyResult> {
  const signed = buildAliyunDypnsSignedRequest(input)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(1000, input.timeoutMs ?? 8_000))

  let res: Response
  try {
    res = await fetch(signed.url, {
      method: 'POST',
      headers: signed.headers,
      signal: controller.signal,
    })
  } catch (err) {
    throw new ApiError('INTERNAL_ERROR', {
      code: 'SMS_GATEWAY_NETWORK_ERROR',
      message: err instanceof Error && err.name === 'AbortError'
        ? '短信网关请求超时，请稍后重试。'
        : '短信网关连接失败，请稍后重试。',
    })
  } finally {
    clearTimeout(timer)
  }

  const rawText = await res.text()
  let parsed: {
    Code?: string
    Message?: string
    Success?: boolean
    RequestId?: string
    Model?: { RequestId?: string; BizId?: string }
  } = {}
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new ApiError('INTERNAL_ERROR', {
      code: 'SMS_GATEWAY_BAD_RESPONSE',
      message: `短信网关返回异常（HTTP ${res.status}）。`,
    })
  }

  if (!res.ok || parsed.Code !== 'OK' || parsed.Success === false) {
    throw mapAliyunSmsError(parsed.Code || `HTTP_${res.status}`, parsed.Message || rawText.slice(0, 200))
  }

  return {
    provider: 'aliyun_dypns',
    bizId: parsed.Model?.BizId || null,
    requestId: parsed.Model?.RequestId || parsed.RequestId || null,
  }
}
