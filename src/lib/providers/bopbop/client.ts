import { sanitizePublicError } from '@/lib/errors/sanitize-public-error'

export const BOPBOP_DEFAULT_BASE_URL = 'https://bopbop.tv'

export type JsonRecord = Record<string, unknown>

const BOPBOP_DEFAULT_TIMEOUT_MS = 60_000
const BOPBOP_DOWNLOAD_TIMEOUT_MS = 120_000
const MAX_REDIRECT_HOPS = 6
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308])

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

export function buildBopbopUrl(baseUrl: string | undefined, path: string): string {
  const base = (readString(baseUrl) || BOPBOP_DEFAULT_BASE_URL).replace(/\/+$/, '')
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  if (base.endsWith('/v1') && (normalizedPath === '/v1' || normalizedPath.startsWith('/v1/'))) {
    return `${base}${normalizedPath.slice('/v1'.length)}`
  }
  return `${base}${normalizedPath}`
}

export class BopbopHttpError extends Error {
  readonly status: number
  readonly errorCode?: string
  readonly requestId?: string

  constructor(message: string, options: { status: number; errorCode?: string; requestId?: string }) {
    super(message)
    this.name = 'BopbopHttpError'
    this.status = options.status
    this.errorCode = options.errorCode
    this.requestId = options.requestId
  }
}

export function extractBopbopErrorDetails(
  payload: unknown,
  fallback: string,
  headers?: Headers,
): {
  message: string
  errorCode?: string
  requestId?: string
} {
  const root = asRecord(payload)
  const requestId = readString(root?.request_id) || readString(headers?.get('x-request-id')) || undefined
  const nestedError = asRecord(root?.error)
  if (nestedError) {
    const code = readString(nestedError.code) || undefined
    const msg = readString(nestedError.message) || code || fallback
    return {
      message: sanitizePublicError(code && msg !== code && !msg.includes(code) ? `${code}: ${msg}` : msg),
      errorCode: code,
      requestId,
    }
  }
  const detail = asRecord(root?.detail)
  if (detail) {
    const code = readString(detail.error_code) || readString(detail.code) || undefined
    const msg = readString(detail.message) || code || fallback
    return {
      message: sanitizePublicError(msg),
      errorCode: code,
      requestId,
    }
  }
  const topLevelMessage = readString(root?.message) || readString(root?.error_message) || readString(root?.error)
  const topLevelCode = readString(root?.code) || undefined
  if (topLevelMessage || topLevelCode) {
    const rawMsg = topLevelCode && topLevelMessage && !topLevelMessage.includes(topLevelCode)
      ? `${topLevelCode}: ${topLevelMessage}`
      : (topLevelMessage || topLevelCode || fallback)
    return {
      message: sanitizePublicError(rawMsg),
      errorCode: topLevelCode,
      requestId,
    }
  }
  return {
    message: sanitizePublicError(fallback),
    requestId,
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
    throw new BopbopHttpError(`BOPBOP_RESPONSE_INVALID_JSON: HTTP ${response.status}`, {
      status: response.status,
      requestId: readString(response.headers.get('x-request-id')) || undefined,
    })
  }
}

async function executeBopbopFetch(input: {
  url: string
  method: 'GET' | 'POST'
  headers: Record<string, string>
  body?: BodyInit
  timeoutMs: number
  signal?: AbortSignal
}): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(input.url, {
      method: input.method,
      headers: input.headers,
      ...(input.body !== undefined ? { body: input.body } : {}),
      signal: input.signal || AbortSignal.timeout(input.timeoutMs),
    })
  } catch (error) {
    if (isTimeoutOrAbortError(error)) {
      const timeoutError = new Error('BOPBOP_REQUEST_TIMEOUT')
      timeoutError.name = error instanceof Error ? error.name : 'TimeoutError'
      throw timeoutError
    }
    const message = error instanceof Error ? error.message : String(error)
    const networkError = new Error(`BOPBOP_NETWORK_ERROR: ${sanitizePublicError(message)}`)
    if (error instanceof Error && error.name === 'TypeError') {
      networkError.name = 'TypeError'
    }
    throw networkError
  }

  const payload = await readJsonResponse(response)
  if (!response.ok) {
    const details = extractBopbopErrorDetails(payload, response.statusText || 'request failed', response.headers)
    throw new BopbopHttpError(
      `BOPBOP_HTTP_ERROR(${response.status}): ${details.message}`,
      {
        status: response.status,
        errorCode: details.errorCode,
        requestId: details.requestId,
      },
    )
  }
  return payload
}

export async function requestBopbop(input: {
  apiKey: string
  baseUrl?: string
  path: string
  method: 'GET' | 'POST'
  body?: Record<string, unknown>
  timeoutMs?: number
  signal?: AbortSignal
}): Promise<unknown> {
  return await executeBopbopFetch({
    url: buildBopbopUrl(input.baseUrl, input.path),
    method: input.method,
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
      ...(input.body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(input.body ? { body: JSON.stringify(input.body) } : {}),
    timeoutMs: input.timeoutMs || BOPBOP_DEFAULT_TIMEOUT_MS,
    signal: input.signal,
  })
}

export async function requestBopbopForm(input: {
  apiKey: string
  baseUrl?: string
  path: string
  form: FormData
  timeoutMs?: number
  signal?: AbortSignal
}): Promise<unknown> {
  return await executeBopbopFetch({
    url: buildBopbopUrl(input.baseUrl, input.path),
    method: 'POST',
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
    },
    body: input.form,
    timeoutMs: input.timeoutMs || BOPBOP_DEFAULT_TIMEOUT_MS,
    signal: input.signal,
  })
}

function parseDownloadUrl(rawUrl: string, base: string, baseProtocol: string): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl, base)
  } catch {
    throw new Error('BOPBOP_DOWNLOAD_URL_INVALID')
  }
  const protocolAllowed = parsed.protocol === 'https:' || (baseProtocol === 'http:' && parsed.protocol === 'http:')
  if (!protocolAllowed) {
    throw new Error('BOPBOP_DOWNLOAD_URL_UNSAFE')
  }
  if (parsed.username || parsed.password) {
    throw new Error('BOPBOP_DOWNLOAD_URL_UNSAFE')
  }
  return parsed
}

/**
 * Resolves a video download URL safely. Same-origin `/v1/videos/{id}/content`
 * endpoints are probed with `redirect: 'manual'`; any cross-origin redirect
 * drops `Authorization` immediately so the API key is never leaked to a CDN.
 */
export async function resolveBopbopVideoDownloadTarget(input: {
  candidateUrl: string
  apiKey: string
  baseUrl?: string
  timeoutMs?: number
  signal?: AbortSignal
}): Promise<{ url: string; downloadHeaders?: Record<string, string> }> {
  const baseRoot = new URL(buildBopbopUrl(input.baseUrl, '/'))
  let currentUrl = parseDownloadUrl(input.candidateUrl, baseRoot.href, baseRoot.protocol)
  if (currentUrl.origin !== baseRoot.origin) {
    return { url: currentUrl.href }
  }

  for (let hop = 0; hop < MAX_REDIRECT_HOPS; hop += 1) {
    const response = await fetch(currentUrl.href, {
      method: 'GET',
      headers: { Authorization: `Bearer ${input.apiKey}` },
      redirect: 'manual',
      signal: input.signal || AbortSignal.timeout(input.timeoutMs || BOPBOP_DOWNLOAD_TIMEOUT_MS),
    })

    if (REDIRECT_STATUS_CODES.has(response.status)) {
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => undefined)
      if (!location) {
        throw new Error('BOPBOP_DOWNLOAD_REDIRECT_INVALID')
      }
      const nextUrl = parseDownloadUrl(location, currentUrl.href, baseRoot.protocol)
      if (nextUrl.origin !== baseRoot.origin) {
        return { url: nextUrl.href }
      }
      currentUrl = nextUrl
      continue
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new BopbopHttpError(
        `BOPBOP_HTTP_ERROR(${response.status}): ${sanitizePublicError(response.statusText || 'download failed')}`,
        {
          status: response.status,
          requestId: readString(response.headers.get('x-request-id')) || undefined,
        },
      )
    }

    await response.body?.cancel().catch(() => undefined)
    return {
      url: currentUrl.href,
      downloadHeaders: { Authorization: `Bearer ${input.apiKey}` },
    }
  }

  throw new Error('BOPBOP_DOWNLOAD_TOO_MANY_REDIRECTS')
}

/**
 * Fetches `/v1/videos/{id}/content` or a signed download URL across redirects,
 * permanently stripping `Authorization` once any redirect leaves `baseUrl`'s origin.
 */
export async function fetchBopbopContentResponse(input: {
  url: string
  apiKey: string
  baseUrl?: string
  timeoutMs?: number
  signal?: AbortSignal
}): Promise<{ response: Response; finalUrl: string; usedAuth: boolean }> {
  const baseRoot = new URL(buildBopbopUrl(input.baseUrl, '/'))
  let currentUrl = parseDownloadUrl(input.url, baseRoot.href, baseRoot.protocol)
  let trusted = currentUrl.origin === baseRoot.origin

  for (let hop = 0; hop < MAX_REDIRECT_HOPS; hop += 1) {
    const response = await fetch(currentUrl.href, {
      method: 'GET',
      headers: trusted ? { Authorization: `Bearer ${input.apiKey}` } : {},
      redirect: 'manual',
      signal: input.signal || AbortSignal.timeout(input.timeoutMs || BOPBOP_DOWNLOAD_TIMEOUT_MS),
    })

    if (REDIRECT_STATUS_CODES.has(response.status)) {
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => undefined)
      if (!location) {
        throw new Error('BOPBOP_DOWNLOAD_REDIRECT_INVALID')
      }
      const nextUrl = parseDownloadUrl(location, currentUrl.href, baseRoot.protocol)
      trusted = trusted && nextUrl.origin === baseRoot.origin
      currentUrl = nextUrl
      continue
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new BopbopHttpError(
        `BOPBOP_HTTP_ERROR(${response.status}): ${sanitizePublicError(response.statusText || 'download failed')}`,
        {
          status: response.status,
          requestId: readString(response.headers.get('x-request-id')) || undefined,
        },
      )
    }

    return {
      response,
      finalUrl: currentUrl.href,
      usedAuth: trusted,
    }
  }

  throw new Error('BOPBOP_DOWNLOAD_TOO_MANY_REDIRECTS')
}
