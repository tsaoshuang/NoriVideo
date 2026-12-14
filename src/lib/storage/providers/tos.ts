import { createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web'
import type {
  AbortMultipartUploadParams,
  CompleteMultipartUploadParams,
  DeleteObjectsResult,
  InitiateMultipartUploadParams,
  SignedMultipartPartUrlParams,
  SignedPutObjectUrlParams,
  SignedUrlParams,
  StorageProvider,
  UploadMultipartPartParams,
  UploadObjectParams,
  UploadObjectResult,
} from '@/lib/storage/types'
import { normalizeKey, requireEnv, streamToBuffer, toFetchableUrl } from '@/lib/storage/utils'
import { createHash, createHmac } from 'node:crypto'
import { getServiceStorageConfig, type ServiceConfigStorageTos, type TosCdnAuthType } from '@/lib/service-config'

interface NormalizedEndpoint {
  endpoint: string
  secure: boolean
}

function normalizeEndpoint(raw: string): NormalizedEndpoint {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    const parsed = new URL(trimmed)
    return {
      endpoint: parsed.host,
      secure: parsed.protocol === 'https:',
    }
  }
  return {
    endpoint: trimmed.replace(/^\/+/, ''),
    secure: true,
  }
}

function readOptionalEndpoint(name: string): NormalizedEndpoint | null {
  const value = process.env[name]?.trim()
  return value ? normalizeEndpoint(value) : null
}

function readConfiguredValue(config: ServiceConfigStorageTos | undefined, key: keyof ServiceConfigStorageTos, envName: string): string {
  const configured = config?.[key]
  if (typeof configured === 'string' && configured.trim()) return configured.trim()
  return requireEnv(envName)
}

function readConfiguredOptionalEndpoint(config: ServiceConfigStorageTos | undefined, key: keyof ServiceConfigStorageTos, envName: string): NormalizedEndpoint | null {
  const configured = config?.[key]
  if (typeof configured === 'string' && configured.trim()) return normalizeEndpoint(configured)
  return readOptionalEndpoint(envName)
}

function normalizeOptionalCdnDomain(raw: string | undefined): string | null {
  const trimmed = raw?.trim().replace(/\/+$/, '') || ''
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    return parsed.origin.replace(/\/+$/, '')
  } catch {
    return null
  }
}

export class TosStorageProvider implements StorageProvider {
  readonly kind = 'tos' as const

  private readonly bucket: string
  private readonly endpoint: NormalizedEndpoint
  private readonly publicEndpoint: NormalizedEndpoint | null
  private readonly cdnDomain: string | null
  private readonly cdnAuthType: TosCdnAuthType
  private readonly cdnAuthKey: string | null
  private readonly region: string
  private readonly accessKeyId: string
  private readonly secretAccessKey: string
  private readonly forcePathStyle: boolean

  constructor() {
    const tosConfig = getServiceStorageConfig()?.tos
    this.endpoint = normalizeEndpoint(readConfiguredValue(tosConfig, 'endpoint', 'TOS_ENDPOINT'))
    this.publicEndpoint = readConfiguredOptionalEndpoint(tosConfig, 'publicEndpoint', 'TOS_PUBLIC_ENDPOINT')
    this.cdnDomain = normalizeOptionalCdnDomain(
      (typeof tosConfig?.cdnDomain === 'string' && tosConfig.cdnDomain.trim())
        ? tosConfig.cdnDomain
        : process.env.TOS_CDN_DOMAIN,
    )
    const rawAuthType = (typeof tosConfig?.cdnAuthType === 'string' && tosConfig.cdnAuthType.trim())
      ? tosConfig.cdnAuthType.trim()
      : (process.env.TOS_CDN_AUTH_TYPE?.trim() || 'none')
    this.cdnAuthType = rawAuthType === 'volc-type-a' ? 'volc-type-a' : 'none'
    const rawAuthKey = (typeof tosConfig?.cdnAuthKey === 'string' && tosConfig.cdnAuthKey.trim())
      ? tosConfig.cdnAuthKey.trim()
      : (process.env.TOS_CDN_AUTH_KEY?.trim() || '')
    this.cdnAuthKey = rawAuthKey || null
    this.accessKeyId = readConfiguredValue(tosConfig, 'accessKey', 'TOS_ACCESS_KEY')
    this.secretAccessKey = readConfiguredValue(tosConfig, 'secretKey', 'TOS_SECRET_KEY')
    this.bucket = readConfiguredValue(tosConfig, 'bucket', 'TOS_BUCKET')
    this.region = readConfiguredValue(tosConfig, 'region', 'TOS_REGION')
    if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(this.bucket)) {
      throw new Error('INVALID_TOS_BUCKET')
    }
    if (!/^[a-z0-9-]{2,64}$/.test(this.region)) {
      throw new Error('INVALID_TOS_REGION')
    }
    this.forcePathStyle = typeof tosConfig?.forcePathStyle === 'boolean'
      ? tosConfig.forcePathStyle
      : process.env.TOS_FORCE_PATH_STYLE === 'true'
  }

  /**
   * Builds a clean Volcengine CDN read/playback URL without TOS SigV4 params
   * or `<bucket>.` prefix so CDN edge cache hit rate reaches 100%.
   * Strictly read-only: write/upload/delete/server-fetch paths always hit TOS origin.
   */
  buildCdnPlaybackUrl(key: string, expiresInSeconds: number, signingBucketSeconds?: number): string | null {
    if (!this.cdnDomain) return null
    const encodedKey = encodeStoragePath(normalizeKey(key))
    const baseUrl = `${this.cdnDomain}/${encodedKey}`
    if (this.cdnAuthType === 'volc-type-a' && this.cdnAuthKey) {
      const bucket = typeof signingBucketSeconds === 'number' && Number.isFinite(signingBucketSeconds) && signingBucketSeconds > 0
        ? Math.floor(signingBucketSeconds)
        : 0
      const nowMs = bucket > 0
        ? Math.floor(Date.now() / (bucket * 1000)) * bucket * 1000
        : Date.now()
      const ttl = Math.max(1, Math.floor(expiresInSeconds)) + bucket
      const exp = Math.floor(nowMs / 1000) + ttl
      const t = exp.toString(16)
      const sign = md5Hex(`${this.cdnAuthKey}/${encodedKey}${t}`)
      return `${baseUrl}?sign=${sign}&t=${t}`
    }
    return baseUrl
  }

  private objectUrl(key: string, endpoint: NormalizedEndpoint = this.endpoint): URL {
    const encodedKey = encodeStoragePath(key)
    const protocol = endpoint.secure ? 'https' : 'http'
    if (this.forcePathStyle) {
      return new URL(`${protocol}://${endpoint.endpoint}/${this.bucket}/${encodedKey}`)
    }
    return new URL(`${protocol}://${this.bucket}.${endpoint.endpoint}/${encodedKey}`)
  }

  private signRequest(input: {
    method: string
    url: URL
    body?: Buffer
    headers?: Record<string, string>
    unsignedPayload?: boolean
    now?: Date
  }): Record<string, string> {
    const now = input.now ?? new Date()
    const amzDate = toAmzDate(now)
    const dateStamp = amzDate.slice(0, 8)
    const payloadHash = 'UNSIGNED-PAYLOAD'
    const headersToSend = normalizeHeaders({
      ...(input.headers || {}),
      host: input.url.host,
      'x-tos-content-sha256': payloadHash,
      'x-tos-date': amzDate,
    })
    const headersToSign = pickTosSignedHeaders(headersToSend)
    const signedHeaders = Object.keys(headersToSign).sort().join(';')
    const canonicalRequest = [
      input.method.toUpperCase(),
      input.url.pathname,
      canonicalTosQuery(input.url.searchParams),
      canonicalHeaders(headersToSign),
      signedHeaders,
      payloadHash,
    ].join('\n')
    const credentialScope = `${dateStamp}/${this.region}/tos/request`
    const stringToSign = [
      'TOS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n')
    const signature = hmacHex(signingKey(this.secretAccessKey, dateStamp, this.region, 'tos'), stringToSign)
    return {
      ...headersToSend,
      Authorization: `TOS4-HMAC-SHA256 Credential=${this.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    }
  }

  private async signedFetch(input: {
    method: string
    url: URL
    body?: Buffer
    contentType?: string
    unsignedPayload?: boolean
    timeoutMs?: number
    signal?: AbortSignal
  }): Promise<Response> {
    const headers = this.signRequest({
      method: input.method,
      url: input.url,
      body: input.body,
      unsignedPayload: input.unsignedPayload,
      headers: input.contentType ? { 'content-type': input.contentType } : undefined,
    })
    const timeoutMs = input.timeoutMs ?? (input.method === 'DELETE' ? 30_000 : 180_000)
    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    const signal = input.signal
      ? AbortSignal.any([input.signal, timeoutSignal])
      : timeoutSignal
    const bodyView = input.body
      ? new Uint8Array(input.body.buffer as ArrayBuffer, input.body.byteOffset, input.body.byteLength)
      : undefined
    const res = await fetch(input.url, {
      method: input.method,
      headers,
      body: bodyView,
      redirect: 'error',
      signal,
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`TOS_${input.method}_FAILED: ${res.status} ${res.statusText}${text ? ` ${text.slice(0, 500)}` : ''}`)
    }
    return res
  }

  async uploadObject(params: UploadObjectParams): Promise<UploadObjectResult> {
    const key = normalizeKey(params.key)
    await this.signedFetch({
      method: 'PUT',
      url: this.objectUrl(key),
      body: params.body,
      contentType: params.contentType,
    })
    return { key }
  }

  async deleteObject(key: string): Promise<void> {
    await this.signedFetch({
      method: 'DELETE',
      url: this.objectUrl(normalizeKey(key)),
    })
  }

  async deleteObjects(keys: string[]): Promise<DeleteObjectsResult> {
    const validKeys = keys.map(normalizeKey).filter((key) => key.length > 0)
    let success = 0
    let failed = 0
    for (const key of validKeys) {
      try {
        await this.deleteObject(key)
        success += 1
      } catch {
        failed += 1
      }
    }
    return { success, failed }
  }

  async getSignedObjectUrl(params: SignedUrlParams): Promise<string> {
    const url = this.objectUrl(normalizeKey(params.key), this.publicEndpoint || this.endpoint)
    if (params.responseContentType) url.searchParams.set('response-content-type', params.responseContentType)
    if (params.responseContentDisposition) url.searchParams.set('response-content-disposition', params.responseContentDisposition)
    if (params.responseCacheControl) url.searchParams.set('response-cache-control', params.responseCacheControl)
    const bucket = Math.max(0, Math.floor(params.signingBucketSeconds || 0))
    const now = new Date(bucket ? Math.floor(Date.now() / (bucket * 1000)) * bucket * 1000 : Date.now())
    const amzDate = toAmzDate(now)
    const dateStamp = amzDate.slice(0, 8)
    const credentialScope = `${dateStamp}/${this.region}/tos/request`
    url.searchParams.set('X-Tos-Algorithm', 'TOS4-HMAC-SHA256')
    url.searchParams.set('X-Tos-Content-Sha256', 'UNSIGNED-PAYLOAD')
    url.searchParams.set('X-Tos-Credential', `${this.accessKeyId}/${credentialScope}`)
    url.searchParams.set('X-Tos-Date', amzDate)
    url.searchParams.set('X-Tos-Expires', String(Math.min(604800, Math.max(1, Math.floor(params.expiresInSeconds)) + bucket)))
    url.searchParams.set('X-Tos-SignedHeaders', 'host')
    const canonicalRequest = [
      'GET',
      url.pathname,
      canonicalTosQuery(url.searchParams),
      `host:${url.host}\n`,
      'host',
      'UNSIGNED-PAYLOAD',
    ].join('\n')
    const stringToSign = [
      'TOS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n')
    url.searchParams.set('X-Tos-Signature', hmacHex(signingKey(this.secretAccessKey, dateStamp, this.region, 'tos'), stringToSign))
    return url.toString()
  }

  async getObjectBuffer(key: string): Promise<Buffer> {
    const res = await this.signedFetch({
      method: 'GET',
      url: this.objectUrl(normalizeKey(key)),
      unsignedPayload: true,
    })
    return await streamToBuffer(res.body)
  }

  async downloadObjectToFile(
    key: string,
    destPath: string,
    signal?: AbortSignal,
  ): Promise<{ sizeBytes: number }> {
    const res = await this.signedFetch({
      method: 'GET',
      url: this.objectUrl(normalizeKey(key)),
      unsignedPayload: true,
      timeoutMs: 15 * 60_000,
      signal,
    })
    if (!res.body) {
      throw new Error('TOS_GET_EMPTY_BODY: 对象存储下载流为空')
    }
    await fs.mkdir(path.dirname(destPath), { recursive: true })
    let sizeBytes = 0
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        sizeBytes += chunk.byteLength
        callback(null, chunk)
      },
    })
    const source = Readable.fromWeb(res.body as unknown as NodeWebReadableStream<Uint8Array>)
    const sink = createWriteStream(destPath)
    try {
      await pipeline(source, counter, sink, ...(signal ? [{ signal }] : []))
      return { sizeBytes }
    } catch (error) {
      await fs.rm(destPath, { force: true }).catch(() => undefined)
      throw error
    }
  }

  async initiateMultipartUpload(params: InitiateMultipartUploadParams): Promise<{ uploadId: string }> {
    const key = normalizeKey(params.key)
    const url = this.objectUrl(key)
    url.searchParams.set('uploads', '')
    const res = await this.signedFetch({
      method: 'POST',
      url,
      contentType: params.contentType,
      unsignedPayload: true,
      timeoutMs: 30_000,
    })
    const rawText = await res.text()
    let uploadId = ''
    try {
      const parsed = JSON.parse(rawText) as { UploadId?: unknown; uploadId?: unknown }
      if (typeof parsed.UploadId === 'string') uploadId = parsed.UploadId.trim()
      else if (typeof parsed.uploadId === 'string') uploadId = parsed.uploadId.trim()
    } catch {
      const xmlMatch = rawText.match(/<UploadId>([^<]+)<\/UploadId>/i)
      if (xmlMatch?.[1]) uploadId = xmlMatch[1].trim()
    }
    if (!uploadId) {
      throw new Error(`TOS_MULTIPART_INIT_INVALID: 未返回 UploadId (${rawText.slice(0, 200)})`)
    }
    return { uploadId }
  }

  private signPresignedPutUrl(url: URL, expiresInSeconds: number): string {
    const now = new Date()
    const amzDate = toAmzDate(now)
    const dateStamp = amzDate.slice(0, 8)
    const credentialScope = `${dateStamp}/${this.region}/tos/request`
    url.searchParams.set('X-Tos-Algorithm', 'TOS4-HMAC-SHA256')
    url.searchParams.set('X-Tos-Content-Sha256', 'UNSIGNED-PAYLOAD')
    url.searchParams.set('X-Tos-Credential', `${this.accessKeyId}/${credentialScope}`)
    url.searchParams.set('X-Tos-Date', amzDate)
    url.searchParams.set('X-Tos-Expires', String(Math.min(604800, Math.max(60, Math.floor(expiresInSeconds)))))
    url.searchParams.set('X-Tos-SignedHeaders', 'host')
    const canonicalRequest = [
      'PUT',
      url.pathname,
      canonicalTosQuery(url.searchParams),
      `host:${url.host}\n`,
      'host',
      'UNSIGNED-PAYLOAD',
    ].join('\n')
    const stringToSign = [
      'TOS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n')
    url.searchParams.set('X-Tos-Signature', hmacHex(signingKey(this.secretAccessKey, dateStamp, this.region, 'tos'), stringToSign))
    return url.toString()
  }

  async getSignedPutObjectUrl(params: SignedPutObjectUrlParams): Promise<string> {
    const key = normalizeKey(params.key)
    const url = this.objectUrl(key, this.publicEndpoint || this.endpoint)
    return this.signPresignedPutUrl(url, params.expiresInSeconds)
  }

  async getSignedMultipartPartUrl(params: SignedMultipartPartUrlParams): Promise<string> {
    const key = normalizeKey(params.key)
    const url = this.objectUrl(key, this.publicEndpoint || this.endpoint)
    url.searchParams.set('partNumber', String(Math.floor(params.partNumber)))
    url.searchParams.set('uploadId', params.uploadId)
    return this.signPresignedPutUrl(url, params.expiresInSeconds)
  }

  async uploadMultipartPart(params: UploadMultipartPartParams): Promise<{ etag: string }> {
    const key = normalizeKey(params.key)
    const url = this.objectUrl(key)
    url.searchParams.set('partNumber', String(Math.floor(params.partNumber)))
    url.searchParams.set('uploadId', params.uploadId)
    const res = await this.signedFetch({
      method: 'PUT',
      url,
      body: params.body,
      unsignedPayload: true,
      timeoutMs: 180_000,
    })
    const etag = res.headers.get('etag')?.trim() || ''
    if (!etag) {
      throw new Error(`TOS_MULTIPART_PART_MISSING_ETAG: 分片 ${params.partNumber} 未返回 ETag`)
    }
    return { etag }
  }

  async completeMultipartUpload(params: CompleteMultipartUploadParams): Promise<{ key: string }> {
    const key = normalizeKey(params.key)
    const url = this.objectUrl(key)
    url.searchParams.set('uploadId', params.uploadId)
    const sortedParts = [...params.parts]
      .sort((a, b) => a.partNumber - b.partNumber)
      .map((part) => ({
        PartNumber: Math.floor(part.partNumber),
        ETag: part.etag.trim(),
      }))
    const payload = Buffer.from(JSON.stringify({ Parts: sortedParts }), 'utf8')
    await this.signedFetch({
      method: 'POST',
      url,
      body: payload,
      contentType: 'application/json',
      unsignedPayload: true,
      timeoutMs: 120_000,
    })
    return { key }
  }

  async abortMultipartUpload(params: AbortMultipartUploadParams): Promise<void> {
    const key = normalizeKey(params.key)
    const url = this.objectUrl(key)
    url.searchParams.set('uploadId', params.uploadId)
    await this.signedFetch({
      method: 'DELETE',
      url,
      unsignedPayload: true,
      timeoutMs: 30_000,
    })
  }

  async objectExists(key: string): Promise<boolean> {
    const url = this.objectUrl(normalizeKey(key))
    const headers = this.signRequest({
      method: 'HEAD',
      url,
      unsignedPayload: true,
    })
    const res = await fetch(url, {
      method: 'HEAD',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    })
    if (res.ok) return true
    if (res.status === 404) return false
    const text = await res.text().catch(() => '')
    throw new Error(`TOS_HEAD_FAILED: ${res.status} ${res.statusText}${text ? ` ${text.slice(0, 500)}` : ''}`)
  }

  extractStorageKey(input: string | null | undefined): string | null {
    if (!input) return null
    const trimmed = input.trim()
    if (!trimmed) return null
    if (trimmed.startsWith('/')) return null

    if (!/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
      try {
        return normalizeKey(trimmed) || null
      } catch {
        return null
      }
    }

    if (!/^https?:\/\//i.test(trimmed)) {
      return null
    }

    try {
      const parsed = new URL(trimmed)
      const host = parsed.host.toLowerCase()
      const endpoints = [this.endpoint, this.publicEndpoint].filter(
        (ep): ep is NormalizedEndpoint => Boolean(ep),
      )
      const decodedPath = parsed.pathname
        .replace(/^\/+/, '')
        .split('/')
        .map((segment) => decodeURIComponent(segment))
        .join('/')
      const bucketLower = this.bucket.toLowerCase()
      const bucketPrefix = `${this.bucket}/`

      if (this.cdnDomain) {
        try {
          const cdnHost = new URL(this.cdnDomain).host.toLowerCase()
          if (host === cdnHost) {
            return decodedPath ? normalizeKey(decodedPath) || null : null
          }
        } catch {
          // ignore malformed cdnDomain
        }
      }

      for (const ep of endpoints) {
        const epHost = ep.endpoint.toLowerCase()
        if (host === `${bucketLower}.${epHost}`) {
          return decodedPath ? normalizeKey(decodedPath) || null : null
        }
        if (host === epHost) {
          if (!decodedPath.startsWith(bucketPrefix)) return null
          const keyPart = decodedPath.slice(bucketPrefix.length)
          return keyPart ? normalizeKey(keyPart) || null : null
        }
      }
      return null
    } catch {
      return null
    }
  }

  toFetchableUrl(inputUrl: string): string {
    return toFetchableUrl(inputUrl)
  }

  generateUniqueKey(params: { prefix: string; ext: string }): string {
    const timestamp = Date.now()
    const random = Math.random().toString(36).slice(2, 8)
    return `images/${params.prefix}-${timestamp}-${random}.${params.ext}`
  }
}

function md5Hex(value: string | Buffer): string {
  return createHash('md5').update(value).digest('hex')
}

function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac('sha256', key).update(value).digest()
}

function hmacHex(key: Buffer | string, value: string): string {
  return createHmac('sha256', key).update(value).digest('hex')
}

function signingKey(secretAccessKey: string, dateStamp: string, region: string, service: string): Buffer {
  const dateKey = hmac(secretAccessKey, dateStamp)
  const regionKey = hmac(dateKey, region)
  const serviceKey = hmac(regionKey, service)
  return hmac(serviceKey, 'request')
}

function toAmzDate(date: Date): string {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, '')
}

function encodeStoragePath(key: string): string {
  return normalizeKey(key)
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/')
}

function normalizeHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers)
      .map(([key, value]) => [key.toLowerCase(), value.trim()] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  )
}

function canonicalHeaders(headers: Record<string, string>): string {
  return Object.entries(normalizeHeaders(headers))
    .map(([key, value]) => `${key}:${value.replace(/\s+/g, ' ')}\n`)
    .join('')
}

function pickTosSignedHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(([key, value]) => value != null && (key === 'host' || key.startsWith('x-tos-'))),
  )
}

export function canonicalTosQuery(params: URLSearchParams): string {
  const compare = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0
  return [...params.entries()]
    .map(([key, value]) => [encodeRfc3986(key), encodeRfc3986(value)] as const)
    // TOS signing requires byte/ASCII ordering, not locale collation. The
    // latter puts lowercase response overrides before uppercase X-Tos keys.
    .sort(([keyA, valueA], [keyB, valueB]) => keyA === keyB ? compare(valueA, valueB) : compare(keyA, keyB))
    .map(([key, value]) => `${key}=${value}`)
    .join('&')
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
}
