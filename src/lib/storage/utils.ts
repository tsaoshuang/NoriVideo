import { StorageConfigError } from './errors'
import { getInternalBaseUrl } from '@/lib/env'

export const DEFAULT_SIGNED_URL_EXPIRES_SECONDS = 24 * 60 * 60

export function resolveBaseUrl(): string {
  return getInternalBaseUrl()
}

export function toFetchableUrl(inputUrl: string): string {
  if (inputUrl.startsWith('http://') || inputUrl.startsWith('https://') || inputUrl.startsWith('data:')) {
    return inputUrl
  }
  if (inputUrl.startsWith('/')) {
    return `${resolveBaseUrl()}${inputUrl}`
  }
  return inputUrl
}

export function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value || !value.trim()) {
    throw new StorageConfigError(`Missing required environment variable: ${name}`)
  }
  return value.trim()
}

export function isHttpUrl(value: string): boolean {
  return value.startsWith('http://') || value.startsWith('https://')
}

export function normalizeKey(raw: string): string {
  const trimmed = String(raw ?? '').trim().replace(/^\/+/, '')
  if (!trimmed) return ''
  if (trimmed.includes('\0') || trimmed.includes('\\') || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new Error('INVALID_STORAGE_KEY')
  }
  const segments = trimmed.split('/')
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new Error('INVALID_STORAGE_KEY')
  }
  return segments.join('/')
}

function isNonRetryableStorageError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  // Deterministic 4xx responses (except 408 Request Timeout and 429 Too Many Requests) should fail fast.
  const match = message.match(/(?:FAILED:\s*|\bstatus\s+|\bHTTP\s+)(4\d{2})\b/i)
  if (!match) return false
  const status = Number.parseInt(match[1], 10)
  return status >= 400 && status < 500 && status !== 408 && status !== 429
}

export async function withRetry<T>(
  action: () => Promise<T>,
  maxRetries: number,
  delayBaseMs: number,
): Promise<T> {
  let lastError: unknown = null

  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    try {
      return await action()
    } catch (error: unknown) {
      lastError = error
      if (attempt === maxRetries || isNonRetryableStorageError(error)) break
      const delayMs = delayBaseMs * Math.pow(2, attempt - 1)
      await new Promise((resolve) => setTimeout(resolve, delayMs))
    }
  }

  throw lastError ?? new Error('Unknown retry failure')
}

export async function streamToBuffer(body: unknown): Promise<Buffer> {
  if (!body) {
    throw new Error('Empty response body from storage provider')
  }
  if (body instanceof Uint8Array) {
    return Buffer.from(body)
  }
  if (typeof body === 'string') {
    return Buffer.from(body)
  }

  const chunks: Buffer[] = []
  for await (const chunk of body as AsyncIterable<unknown>) {
    if (Buffer.isBuffer(chunk)) {
      chunks.push(chunk)
      continue
    }
    if (chunk instanceof Uint8Array) {
      chunks.push(Buffer.from(chunk))
      continue
    }
    chunks.push(Buffer.from(String(chunk)))
  }

  return Buffer.concat(chunks)
}
