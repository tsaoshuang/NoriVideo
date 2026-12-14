import path from 'node:path'
import { createScopedLogger } from '@/lib/logging/core'
import { resolveStorageKeyFromMediaValue } from '@/lib/media/service'
import { safeFetch } from '@/lib/security/safe-fetch'

type StorageHelpers = Pick<
  typeof import('@/lib/storage'),
  'generateUniqueKey' | 'getObjectBuffer' | 'getSignedObjectUrl' | 'toFetchableUrl' | 'uploadObject'
>

type InputIssueReason =
  | 'next_image_unwrapped'
  | 'empty_value_skipped'
  | 'relative_path_rejected'
  | 'non_string_skipped'

export type OutboundImageInputIssue = {
  index: number
  input: unknown
  normalized?: string
  reason: InputIssueReason
}

export type OutboundImageNormalizeStage =
  | 'normalize_original'
  | 'normalize_base64'
  | 'normalize_reference'

export type OutboundImageNormalizeErrorCode =
  | 'OUTBOUND_IMAGE_EMPTY_INPUT'
  | 'OUTBOUND_IMAGE_UNSUPPORTED_INPUT'
  | 'OUTBOUND_IMAGE_MEDIA_ROUTE_UNRESOLVED'
  | 'OUTBOUND_IMAGE_FETCH_FAILED'
  | 'OUTBOUND_IMAGE_FETCH_EXCEPTION'
  | 'OUTBOUND_IMAGE_REFERENCE_ALL_FAILED'

export class OutboundImageNormalizeError extends Error {
  readonly code: OutboundImageNormalizeErrorCode
  readonly stage: OutboundImageNormalizeStage
  readonly input: string

  constructor(params: {
    code: OutboundImageNormalizeErrorCode
    stage: OutboundImageNormalizeStage
    input: string
    message: string
  }) {
    super(params.message)
    this.name = 'OutboundImageNormalizeError'
    this.code = params.code
    this.stage = params.stage
    this.input = params.input
  }
}

export type OutboundImageNormalizationIssue = {
  index: number
  input: string
  code: OutboundImageNormalizeErrorCode | 'OUTBOUND_IMAGE_UNKNOWN'
  stage: OutboundImageNormalizeStage
  message: string
}

const logger = createScopedLogger({
  module: 'media.outbound-image',
})

const NEXT_IMAGE_PATH = '/_next/image'
const MAX_NEXT_IMAGE_UNWRAP_DEPTH = 6
const SIGNED_URL_TTL_SECONDS = 3600
const STORAGE_KEY_PREFIXES = ['images/', 'video/', 'voice/', 'toolbox-video-superresolved/'] as const
const DEFAULT_CONTENT_TYPE = 'application/octet-stream'

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
}

let storageHelpersPromise: Promise<StorageHelpers> | null = null

async function getStorageHelpers(): Promise<StorageHelpers> {
  if (!storageHelpersPromise) {
    storageHelpersPromise = import('@/lib/storage').then((mod) => ({
      generateUniqueKey: mod.generateUniqueKey,
      getObjectBuffer: mod.getObjectBuffer,
      getSignedObjectUrl: mod.getSignedObjectUrl,
      toFetchableUrl: mod.toFetchableUrl,
      uploadObject: mod.uploadObject,
    }))
  }
  return await storageHelpersPromise
}

const MAX_OUTBOUND_IMAGE_BYTES = 25 * 1024 * 1024

function detectSafeRasterMagicMime(buffer: Buffer): string | null {
  if (buffer.byteLength < 12) return null
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png'
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg'
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) return 'image/gif'
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  return null
}

async function readBoundedResponseBuffer(response: Response, maxBytes: number): Promise<Buffer> {
  const lenHeader = response.headers.get('content-length')
  const parsedLen = lenHeader ? Number.parseInt(lenHeader, 10) : NaN
  if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
    throw new Error('OUTBOUND_IMAGE_TOO_LARGE')
  }
  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer())
    if (buf.byteLength > maxBytes) throw new Error('OUTBOUND_IMAGE_TOO_LARGE')
    return buf
  }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new Error('OUTBOUND_IMAGE_TOO_LARGE')
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks)
}

function normalizeInput(input: string): string {
  const value = typeof input === 'string' ? input.trim() : ''
  if (!value) {
    throw new OutboundImageNormalizeError({
      code: 'OUTBOUND_IMAGE_EMPTY_INPUT',
      stage: 'normalize_original',
      input: String(input ?? ''),
      message: 'outbound image input is empty',
    })
  }
  return value
}

function isDataUrl(value: string): boolean {
  return value.startsWith('data:')
}

function isHttpUrl(value: string): boolean {
  return value.startsWith('http://') || value.startsWith('https://')
}

function isAbsoluteOrRootPath(value: string): boolean {
  return isHttpUrl(value) || value.startsWith('/')
}

function isStorageKey(value: string): boolean {
  return STORAGE_KEY_PREFIXES.some((prefix) => value.startsWith(prefix))
}

function isNextImagePath(pathname: string): boolean {
  return pathname === NEXT_IMAGE_PATH || pathname.endsWith(NEXT_IMAGE_PATH)
}

function decodeRepeatedly(raw: string): string {
  let value = raw
  for (let i = 0; i < MAX_NEXT_IMAGE_UNWRAP_DEPTH; i += 1) {
    try {
      const decoded = decodeURIComponent(value)
      if (decoded === value) {
        break
      }
      value = decoded
    } catch {
      break
    }
  }
  return value
}

function normalizeUnwrappedTarget(raw: string): string {
  const value = decodeRepeatedly(raw).trim()
  if (!value) return value
  if (isAbsoluteOrRootPath(value) || isDataUrl(value) || isStorageKey(value)) return value
  if (value.startsWith('m/')) return `/${value}`
  if (value.startsWith('api/')) return `/${value}`
  return value
}

function toUrlMaybe(value: string): URL | null {
  try {
    if (isHttpUrl(value)) return new URL(value)
    if (value.startsWith('/')) return new URL(value, 'http://localhost')
  } catch {
    return null
  }
  return null
}

function detectMimeFromBuffer(buffer: Uint8Array): string | null {
  if (buffer.length >= 8) {
    const isPng =
      buffer[0] === 0x89
      && buffer[1] === 0x50
      && buffer[2] === 0x4e
      && buffer[3] === 0x47
      && buffer[4] === 0x0d
      && buffer[5] === 0x0a
      && buffer[6] === 0x1a
      && buffer[7] === 0x0a
    if (isPng) return 'image/png'
  }

  if (buffer.length >= 3) {
    const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
    if (isJpeg) return 'image/jpeg'
  }

  if (buffer.length >= 6) {
    const isGif87a =
      buffer[0] === 0x47
      && buffer[1] === 0x49
      && buffer[2] === 0x46
      && buffer[3] === 0x38
      && buffer[4] === 0x37
      && buffer[5] === 0x61
    const isGif89a =
      buffer[0] === 0x47
      && buffer[1] === 0x49
      && buffer[2] === 0x46
      && buffer[3] === 0x38
      && buffer[4] === 0x39
      && buffer[5] === 0x61
    if (isGif87a || isGif89a) return 'image/gif'
  }

  if (buffer.length >= 12) {
    const isWebp =
      buffer[0] === 0x52
      && buffer[1] === 0x49
      && buffer[2] === 0x46
      && buffer[3] === 0x46
      && buffer[8] === 0x57
      && buffer[9] === 0x45
      && buffer[10] === 0x42
      && buffer[11] === 0x50
    if (isWebp) return 'image/webp'
  }

  if (buffer.length >= 12) {
    const isWav =
      buffer[0] === 0x52
      && buffer[1] === 0x49
      && buffer[2] === 0x46
      && buffer[3] === 0x46
      && buffer[8] === 0x57
      && buffer[9] === 0x41
      && buffer[10] === 0x56
      && buffer[11] === 0x45
    if (isWav) return 'audio/wav'
  }

  if (buffer.length >= 4) {
    const isOgg =
      buffer[0] === 0x4f
      && buffer[1] === 0x67
      && buffer[2] === 0x67
      && buffer[3] === 0x53
    if (isOgg) return 'audio/ogg'
  }

  if (buffer.length >= 3) {
    const isMp3WithId3 =
      buffer[0] === 0x49
      && buffer[1] === 0x44
      && buffer[2] === 0x33
    const isMp3FrameSync =
      buffer[0] === 0xff
      && (buffer[1] & 0xe0) === 0xe0
    if (isMp3WithId3 || isMp3FrameSync) return 'audio/mpeg'
  }

  if (buffer.length >= 12) {
    const isWebm =
      buffer[0] === 0x1a
      && buffer[1] === 0x45
      && buffer[2] === 0xdf
      && buffer[3] === 0xa3
    if (isWebm) return 'video/webm'
  }

  if (buffer.length >= 8) {
    const isMp4 =
      buffer[4] === 0x66
      && buffer[5] === 0x74
      && buffer[6] === 0x79
      && buffer[7] === 0x70
    if (isMp4) return 'video/mp4'
  }

  return null
}

function guessContentType(input: string, contentTypeHeader: string | null, buffer: Uint8Array): string {
  const headerType = contentTypeHeader?.split(';')[0]?.trim()
  if (headerType && headerType !== DEFAULT_CONTENT_TYPE) return headerType
  const sniffedType = detectMimeFromBuffer(buffer)
  if (sniffedType) return sniffedType
  const parsed = toUrlMaybe(input)
  const pathname = parsed?.pathname ?? input
  const ext = path.extname(pathname).toLowerCase()
  return MIME_BY_EXT[ext] || DEFAULT_CONTENT_TYPE
}

function extensionFromMimeType(mimeType: string): string {
  const normalized = mimeType.split(';')[0]?.trim().toLowerCase()
  if (normalized === 'image/png') return 'png'
  if (normalized === 'image/jpeg' || normalized === 'image/jpg') return 'jpg'
  if (normalized === 'image/webp') return 'webp'
  if (normalized === 'image/gif') return 'gif'
  return 'jpg'
}

async function signStorageKey(storageKey: string, ttlSeconds?: number): Promise<string> {
  const { getSignedObjectUrl, toFetchableUrl } = await getStorageHelpers()
  const signedUrl = await getSignedObjectUrl(storageKey, ttlSeconds ?? SIGNED_URL_TTL_SECONDS)
  return signedUrl.startsWith('/') ? toFetchableUrl(signedUrl) : signedUrl
}

async function toFetchableAbsoluteUrl(value: string): Promise<string> {
  const { toFetchableUrl } = await getStorageHelpers()
  return toFetchableUrl(value)
}

function resolveStorageKeyFromAppRoute(input: string): string | null {
  const parsed = toUrlMaybe(input)
  if (!parsed) return null

  if (parsed.pathname === '/api/storage/sign') {
    const key = parsed.searchParams.get('key')?.trim()
    return key || null
  }

  if (parsed.pathname.startsWith('/api/files/')) {
    const encodedKey = parsed.pathname.slice('/api/files/'.length)
    if (!encodedKey) return null
    try {
      return decodeURIComponent(encodedKey).replace(/^\/+/, '') || null
    } catch {
      return encodedKey.replace(/^\/+/, '') || null
    }
  }

  return null
}

function isLocalHttpUrl(value: string): boolean {
  const parsed = toUrlMaybe(value)
  if (!parsed || parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  const hostname = parsed.hostname.toLowerCase()
  return hostname === 'localhost'
    || hostname === '127.0.0.1'
    || hostname === '0.0.0.0'
    || hostname === '::1'
}

async function uploadImageBufferToStorage(buffer: Buffer, mimeType: string, ttlSeconds?: number): Promise<string> {
  const { generateUniqueKey, uploadObject } = await getStorageHelpers()
  const key = generateUniqueKey('outbound-reference', extensionFromMimeType(mimeType))
  const storageKey = await uploadObject(buffer, key, undefined, mimeType)
  return await signStorageKey(storageKey, ttlSeconds)
}

async function uploadDataUrlToStorage(dataUrl: string, ttlSeconds?: number): Promise<string> {
  const marker = ';base64,'
  const markerIndex = dataUrl.indexOf(marker)
  if (markerIndex === -1) {
    throw new OutboundImageNormalizeError({
      code: 'OUTBOUND_IMAGE_UNSUPPORTED_INPUT',
      stage: 'normalize_original',
      input: dataUrl.slice(0, 80),
      message: 'unsupported data URL without base64 payload',
    })
  }

  const mimeType = dataUrl.slice(5, markerIndex) || 'image/png'
  const base64 = dataUrl.slice(markerIndex + marker.length)
  return await uploadImageBufferToStorage(Buffer.from(base64, 'base64'), mimeType, ttlSeconds)
}

async function uploadFetchableImageToStorage(input: string, ttlSeconds?: number): Promise<string> {
  const directStorageKey = resolveStorageKeyFromAppRoute(input)
  if (directStorageKey) {
    const { getObjectBuffer } = await getStorageHelpers()
    const buffer = await getObjectBuffer(directStorageKey)
    const mimeType = detectSafeRasterMagicMime(buffer) || guessContentType(directStorageKey, null, buffer)
    return await uploadImageBufferToStorage(buffer, mimeType, ttlSeconds)
  }

  const fetchUrl = await toFetchableAbsoluteUrl(input)
  if (isLocalHttpUrl(fetchUrl)) {
    throw new OutboundImageNormalizeError({
      code: 'OUTBOUND_IMAGE_UNSUPPORTED_INPUT',
      stage: 'normalize_original',
      input,
      message: `blocked local loopback fetch in normalizeToPublicImageUrlForGeneration: ${fetchUrl}`,
    })
  }
  let response: Response
  try {
    response = await safeFetch(fetchUrl, { timeoutMs: 30_000 })
  } catch {
    throw new OutboundImageNormalizeError({
      code: 'OUTBOUND_IMAGE_FETCH_EXCEPTION',
      stage: 'normalize_original',
      input,
      message: `normalizeToPublicImageUrlForGeneration fetch exception: ${fetchUrl}`,
    })
  }

  if (!response.ok) {
    throw new OutboundImageNormalizeError({
      code: 'OUTBOUND_IMAGE_FETCH_FAILED',
      stage: 'normalize_original',
      input,
      message: `normalizeToPublicImageUrlForGeneration fetch failed (${response.status}): ${fetchUrl}`,
    })
  }

  let buffer: Buffer
  try {
    buffer = await readBoundedResponseBuffer(response, MAX_OUTBOUND_IMAGE_BYTES)
  } catch {
    throw new OutboundImageNormalizeError({
      code: 'OUTBOUND_IMAGE_FETCH_FAILED',
      stage: 'normalize_original',
      input,
      message: `normalizeToPublicImageUrlForGeneration payload exceeds limit: ${fetchUrl}`,
    })
  }
  const detectedMime = detectSafeRasterMagicMime(buffer)
  if (!detectedMime) {
    throw new OutboundImageNormalizeError({
      code: 'OUTBOUND_IMAGE_UNSUPPORTED_INPUT',
      stage: 'normalize_original',
      input,
      message: `normalizeToPublicImageUrlForGeneration rejected non-image payload: ${fetchUrl}`,
    })
  }
  return await uploadImageBufferToStorage(buffer, detectedMime, ttlSeconds)
}

function unwrapNextImageInternal(input: string): string {
  let current = input.trim()
  for (let i = 0; i < MAX_NEXT_IMAGE_UNWRAP_DEPTH; i += 1) {
    const parsed = toUrlMaybe(current)
    if (!parsed || !isNextImagePath(parsed.pathname)) {
      break
    }
    const wrapped = parsed.searchParams.get('url')
    if (!wrapped) {
      break
    }
    const unwrapped = normalizeUnwrappedTarget(wrapped)
    if (!unwrapped || unwrapped === current) {
      break
    }
    current = unwrapped
  }
  return current
}

async function normalizeMediaRouteUrl(input: string, ttlSeconds?: number): Promise<string | null> {
  const parsed = toUrlMaybe(input)
  if (!parsed || !parsed.pathname.startsWith('/m/')) {
    return null
  }

  const mediaPath = parsed.pathname
  const storageKey = await resolveStorageKeyFromMediaValue(mediaPath)
  if (!storageKey) {
    throw new OutboundImageNormalizeError({
      code: 'OUTBOUND_IMAGE_MEDIA_ROUTE_UNRESOLVED',
      stage: 'normalize_original',
      input,
      message: `failed to resolve /m route to storage key: ${mediaPath}`,
    })
  }

  return await signStorageKey(storageKey, ttlSeconds)
}

export function unwrapNextImageDisplayUrl(input: string): string {
  return unwrapNextImageInternal(input)
}

export async function normalizeToOriginalMediaUrl(input: string, options?: { ttlSeconds?: number }): Promise<string> {
  const ttlSeconds = options?.ttlSeconds
  const normalizedInput = normalizeInput(input)
  if (isDataUrl(normalizedInput)) {
    return normalizedInput
  }

  const unwrappedInput = unwrapNextImageInternal(normalizedInput)
  if (unwrappedInput !== normalizedInput) {
    return await normalizeToOriginalMediaUrl(unwrappedInput, options)
  }

  if (isStorageKey(unwrappedInput)) {
    return await signStorageKey(unwrappedInput, ttlSeconds)
  }

  const appRouteStorageKey = resolveStorageKeyFromAppRoute(unwrappedInput)
  if (appRouteStorageKey) {
    return await signStorageKey(appRouteStorageKey, ttlSeconds)
  }

  const mediaRouteUrl = await normalizeMediaRouteUrl(unwrappedInput, ttlSeconds)
  if (mediaRouteUrl) {
    return mediaRouteUrl
  }

  if (unwrappedInput.startsWith('/')) {
    const rootStorageKey = unwrappedInput.slice(1)
    if (isStorageKey(rootStorageKey)) {
      return await signStorageKey(rootStorageKey, ttlSeconds)
    }
    throw new OutboundImageNormalizeError({
      code: 'OUTBOUND_IMAGE_UNSUPPORTED_INPUT',
      stage: 'normalize_original',
      input: unwrappedInput,
      message: `unsupported root-relative outbound image input: ${unwrappedInput}`,
    })
  }

  if (isHttpUrl(unwrappedInput)) {
    return unwrappedInput
  }

  const storageKey = await resolveStorageKeyFromMediaValue(unwrappedInput)
  if (storageKey) {
    return await signStorageKey(storageKey, ttlSeconds)
  }

  throw new OutboundImageNormalizeError({
    code: 'OUTBOUND_IMAGE_UNSUPPORTED_INPUT',
    stage: 'normalize_original',
    input: unwrappedInput,
    message: `unsupported outbound image input: ${unwrappedInput}`,
  })
}

export async function normalizeToPublicImageUrlForGeneration(input: string, options?: { ttlSeconds?: number }): Promise<string> {
  const normalizedUrl = await normalizeToOriginalMediaUrl(input, options)
  if (isDataUrl(normalizedUrl)) {
    return await uploadDataUrlToStorage(normalizedUrl, options?.ttlSeconds)
  }
  if (normalizedUrl.startsWith('/') || isLocalHttpUrl(normalizedUrl)) {
    return await uploadFetchableImageToStorage(normalizedUrl, options?.ttlSeconds)
  }
  return normalizedUrl
}

export async function normalizeToBase64ForGeneration(input: string): Promise<string> {
  const normalizedUrl = await normalizeToOriginalMediaUrl(input)
  if (isDataUrl(normalizedUrl)) {
    return normalizedUrl
  }

  const directStorageKey = resolveStorageKeyFromAppRoute(normalizedUrl)
  if (directStorageKey) {
    const { getObjectBuffer } = await getStorageHelpers()
    const buffer = await getObjectBuffer(directStorageKey)
    const mimeType = detectSafeRasterMagicMime(buffer) || guessContentType(directStorageKey, null, buffer)
    return `data:${mimeType};base64,${buffer.toString('base64')}`
  }

  const fetchUrl = await toFetchableAbsoluteUrl(normalizedUrl)
  if (isLocalHttpUrl(fetchUrl)) {
    throw new OutboundImageNormalizeError({
      code: 'OUTBOUND_IMAGE_UNSUPPORTED_INPUT',
      stage: 'normalize_base64',
      input: normalizedUrl,
      message: `blocked local loopback fetch in normalizeToBase64ForGeneration: ${fetchUrl}`,
    })
  }
  let response: Response
  try {
    response = await safeFetch(fetchUrl, { timeoutMs: 30_000 })
  } catch {
    throw new OutboundImageNormalizeError({
      code: 'OUTBOUND_IMAGE_FETCH_EXCEPTION',
      stage: 'normalize_base64',
      input: normalizedUrl,
      message: `normalizeToBase64ForGeneration fetch exception: ${fetchUrl}`,
    })
  }

  if (!response.ok) {
    throw new OutboundImageNormalizeError({
      code: 'OUTBOUND_IMAGE_FETCH_FAILED',
      stage: 'normalize_base64',
      input: normalizedUrl,
      message: `normalizeToBase64ForGeneration fetch failed (${response.status}): ${fetchUrl}`,
    })
  }

  let buffer: Buffer
  try {
    buffer = await readBoundedResponseBuffer(response, MAX_OUTBOUND_IMAGE_BYTES)
  } catch {
    throw new OutboundImageNormalizeError({
      code: 'OUTBOUND_IMAGE_FETCH_FAILED',
      stage: 'normalize_base64',
      input: normalizedUrl,
      message: `normalizeToBase64ForGeneration payload exceeds limit: ${fetchUrl}`,
    })
  }
  const detectedMime = detectSafeRasterMagicMime(buffer)
  if (!detectedMime) {
    throw new OutboundImageNormalizeError({
      code: 'OUTBOUND_IMAGE_UNSUPPORTED_INPUT',
      stage: 'normalize_base64',
      input: normalizedUrl,
      message: `normalizeToBase64ForGeneration rejected non-image payload: ${fetchUrl}`,
    })
  }
  return `data:${detectedMime};base64,${buffer.toString('base64')}`
}

function toNormalizationIssue(
  error: unknown,
  input: string,
  index: number,
): OutboundImageNormalizationIssue {
  if (error instanceof OutboundImageNormalizeError) {
    return {
      index,
      input,
      code: error.code,
      stage: error.stage,
      message: error.message,
    }
  }
  return {
    index,
    input,
    code: 'OUTBOUND_IMAGE_UNKNOWN',
    stage: 'normalize_reference',
    message: error instanceof Error ? error.message : String(error),
  }
}

export async function normalizeReferenceImagesForGeneration(
  inputs: string[],
  options: {
    onIssue?: (issue: OutboundImageNormalizationIssue) => void
    context?: Record<string, unknown>
    // Providers whose workers fetch references hours after submission (TGG
    // queues can outlive the default 1h signature) pass a longer TTL here.
    ttlSeconds?: number
  } = {},
): Promise<string[]> {
  const seen = new Set<string>()
  const normalized: string[] = []
  let candidateCount = 0

  for (let index = 0; index < inputs.length; index += 1) {
    const item = inputs[index]
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    candidateCount += 1

    try {
      normalized.push(await normalizeToPublicImageUrlForGeneration(trimmed, { ttlSeconds: options.ttlSeconds }))
    } catch (error) {
      const issue = toNormalizationIssue(error, trimmed, index)
      options.onIssue?.(issue)
      logger.warn({
        message: 'reference image normalize failed',
        details: {
          ...issue,
          context: options.context || null,
        },
      })
    }
  }

  if (candidateCount > 0 && normalized.length === 0) {
    throw new OutboundImageNormalizeError({
      code: 'OUTBOUND_IMAGE_REFERENCE_ALL_FAILED',
      stage: 'normalize_reference',
      input: `candidates=${candidateCount}`,
      message: 'all reference images failed to normalize',
    })
  }

  return normalized
}

export function sanitizeImageInputsForTaskPayload(inputs: unknown[]): {
  normalized: string[]
  issues: OutboundImageInputIssue[]
} {
  const issues: OutboundImageInputIssue[] = []
  const normalized: string[] = []
  const seen = new Set<string>()

  for (let i = 0; i < inputs.length; i += 1) {
    const raw = inputs[i]
    if (typeof raw !== 'string') {
      issues.push({ index: i, input: raw, reason: 'non_string_skipped' })
      continue
    }

    const trimmed = raw.trim()
    if (!trimmed) {
      issues.push({ index: i, input: raw, reason: 'empty_value_skipped' })
      continue
    }

    const unwrapped = unwrapNextImageInternal(trimmed)
    if (unwrapped !== trimmed) {
      issues.push({ index: i, input: raw, normalized: unwrapped, reason: 'next_image_unwrapped' })
    }

    if (
      unwrapped.startsWith('/')
      && !unwrapped.startsWith('/m/')
      && !unwrapped.startsWith('/api/storage/sign')
      && !unwrapped.startsWith('/api/files/')
    ) {
      issues.push({ index: i, input: raw, normalized: unwrapped, reason: 'relative_path_rejected' })
      continue
    }
    if (isLocalHttpUrl(unwrapped)) {
      issues.push({ index: i, input: raw, normalized: unwrapped, reason: 'relative_path_rejected' })
      continue
    }

    if (seen.has(unwrapped)) continue
    seen.add(unwrapped)
    normalized.push(unwrapped)
  }

  return { normalized, issues }
}
