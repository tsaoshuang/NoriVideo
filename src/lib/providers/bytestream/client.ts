import { sanitizePublicError } from '@/lib/errors/sanitize-public-error'

export const BYTESTREAM_DEFAULT_BASE_URL = 'https://aiapi.bytestream.com.cn'

export type JsonRecord = Record<string, unknown>

const BYTESTREAM_DEFAULT_TIMEOUT_MS = 60_000

export function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonRecord
    : null
}

export function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function readFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

export function readInteger(value: unknown): number | undefined {
  const parsed = readFiniteNumber(value)
  return parsed !== undefined && Number.isInteger(parsed) ? parsed : undefined
}

export function buildBytestreamUrl(baseUrl: string | undefined, path: string): string {
  const base = (readString(baseUrl) || BYTESTREAM_DEFAULT_BASE_URL).replace(/\/+$/, '')
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  if (base.endsWith('/v1') && (normalizedPath === '/v1' || normalizedPath.startsWith('/v1/'))) {
    return `${base}${normalizedPath.slice('/v1'.length)}`
  }
  return `${base}${normalizedPath}`
}

export class BytestreamHttpError extends Error {
  readonly status: number
  readonly errorCode?: string
  readonly requestId?: string

  constructor(message: string, options: { status: number; errorCode?: string; requestId?: string }) {
    super(message)
    this.name = 'BytestreamHttpError'
    this.status = options.status
    this.errorCode = options.errorCode
    this.requestId = options.requestId
  }
}

export function extractBytestreamErrorDetails(
  payload: unknown,
  fallback: string,
  headers?: Headers,
): {
  message: string
  errorCode?: string
  requestId?: string
} {
  const root = asRecord(payload)
  const headerRequestId = readString(headers?.get('x-request-id')) || undefined
  const topLevelRequestId = readString(root?.request_id) || headerRequestId

  // (a) Ark ResponseMetadata.Error.{Code, Message}
  const metadata = asRecord(root?.ResponseMetadata)
  const arkError = asRecord(metadata?.Error)
  if (arkError) {
    const code = readString(arkError.Code) || readString(arkError.code) || undefined
    const msg = readString(arkError.Message) || readString(arkError.message) || code || fallback
    const requestId = readString(metadata?.RequestId) || topLevelRequestId
    const rawMsg = code && msg !== code && !msg.includes(code) ? `${code}: ${msg}` : msg
    return {
      message: sanitizePublicError(rawMsg),
      errorCode: code,
      requestId,
    }
  }

  // (b) OpenAI / Gateway { error: { message, code, type } }
  const nestedError = asRecord(root?.error)
  if (nestedError) {
    const code = readString(nestedError.code) || readString(nestedError.type) || undefined
    const msg = readString(nestedError.message) || code || fallback
    const rawMsg = code && msg !== code && !msg.includes(code) ? `${code}: ${msg}` : msg
    return {
      message: sanitizePublicError(rawMsg),
      errorCode: code,
      requestId: topLevelRequestId,
    }
  }

  // (c1) ByteStream Asset server { detail: { Code, Message } | string }
  const detailText = readString(root?.detail)
  if (detailText) {
    return {
      message: sanitizePublicError(detailText),
      requestId: topLevelRequestId,
    }
  }
  const detailObj = asRecord(root?.detail)
  if (detailObj) {
    const code = readString(detailObj.Code)
      || readString(detailObj.code)
      || readString(detailObj.error_code)
      || undefined
    const msg = readString(detailObj.Message) || readString(detailObj.message) || code || fallback
    const rawMsg = code && msg !== code && !msg.includes(code) ? `${code}: ${msg}` : msg
    return {
      message: sanitizePublicError(rawMsg),
      errorCode: code,
      requestId: topLevelRequestId,
    }
  }

  // (c2) Wan3 / HappyWan / Gateway top-level { code, message, request_id }
  const topLevelMessage = readString(root?.message)
    || readString(root?.error_message)
    || readString(root?.error)
  const topLevelCode = readString(root?.code)
    || (typeof root?.code === 'number' && Number.isFinite(root.code) ? String(root.code) : '')
    || undefined
  if (topLevelMessage || topLevelCode) {
    const rawMsg = topLevelCode && topLevelMessage && topLevelMessage !== topLevelCode && !topLevelMessage.includes(topLevelCode)
      ? `${topLevelCode}: ${topLevelMessage}`
      : (topLevelMessage || topLevelCode || fallback)
    return {
      message: sanitizePublicError(rawMsg),
      errorCode: topLevelCode,
      requestId: topLevelRequestId,
    }
  }

  return {
    message: sanitizePublicError(fallback),
    requestId: topLevelRequestId,
  }
}

function isTimeoutOrAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
}

async function readJsonResponse(response: Response): Promise<unknown> {
  const text = await response.text().catch(() => '')
  if (!text) return {}
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error(`BYTESTREAM_RESPONSE_INVALID_JSON: HTTP ${response.status}`)
  }
}

export async function requestBytestream(input: {
  apiKey: string
  baseUrl?: string
  path: string
  method: 'GET' | 'POST'
  body?: Record<string, unknown>
  timeoutMs?: number
  signal?: AbortSignal
}): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(buildBytestreamUrl(input.baseUrl, input.path), {
      method: input.method,
      headers: {
        Authorization: `Bearer ${input.apiKey}`,
        ...(input.body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(input.body ? { body: JSON.stringify(input.body) } : {}),
      signal: input.signal || AbortSignal.timeout(input.timeoutMs || BYTESTREAM_DEFAULT_TIMEOUT_MS),
    })
  } catch (error) {
    if (isTimeoutOrAbortError(error)) {
      const timeoutError = new Error('BYTESTREAM_REQUEST_TIMEOUT')
      timeoutError.name = error instanceof Error ? error.name : 'TimeoutError'
      throw timeoutError
    }
    const message = error instanceof Error ? error.message : String(error)
    const networkError = new Error(`BYTESTREAM_NETWORK_ERROR: ${sanitizePublicError(message)}`)
    if (error instanceof Error && error.name === 'TypeError') {
      networkError.name = 'TypeError'
    }
    throw networkError
  }

  const payload = await readJsonResponse(response)
  if (!response.ok) {
    const details = extractBytestreamErrorDetails(payload, response.statusText || 'request failed', response.headers)
    throw new BytestreamHttpError(
      `BYTESTREAM_HTTP_ERROR(${response.status}): ${details.message}`,
      {
        status: response.status,
        errorCode: details.errorCode,
        requestId: details.requestId,
      },
    )
  }
  return payload
}
