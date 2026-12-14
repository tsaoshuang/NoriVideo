import fs from 'node:fs/promises'
import path from 'node:path'
import { createScopedLogger } from '@/lib/logging/core'
import { createStorageProvider } from '@/lib/storage/factory'
import { getServiceConfigRevision } from '@/lib/service-config'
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
} from '@/lib/storage/types'
import { DEFAULT_SIGNED_URL_EXPIRES_SECONDS, withRetry } from '@/lib/storage/utils'
import { remuxMp4Faststart } from '@/lib/media/mp4-faststart'

const storageLogger = createScopedLogger({
  module: 'storage.provider',
})

const UPLOAD_MAX_RETRIES = 3
const RETRY_DELAY_BASE_MS = 2000

let providerSingleton: StorageProvider | null = null
let providerConfigRevision: string | null = null

export function getStorageProvider(): StorageProvider {
  const revision = getServiceConfigRevision()
  if (!providerSingleton || providerConfigRevision !== revision) {
    providerSingleton = createStorageProvider()
    providerConfigRevision = revision
    storageLogger.info(`[Storage] provider initialized: ${providerSingleton.kind}`)
  }
  return providerSingleton
}

export function resetStorageProvider(): void {
  providerSingleton = null
  providerConfigRevision = null
}

export function getStorageType(): string {
  return getStorageProvider().kind
}

export function toFetchableUrl(inputUrl: string): string {
  return getStorageProvider().toFetchableUrl(inputUrl)
}

export function generateUniqueKey(prefix: string, ext: string = 'png'): string {
  return getStorageProvider().generateUniqueKey({ prefix, ext })
}

export async function uploadObject(
  body: Buffer,
  key: string,
  maxRetries: number = UPLOAD_MAX_RETRIES,
  contentType?: string,
): Promise<string> {
  const provider = getStorageProvider()

  const result = await withRetry(
    async () => {
      return await provider.uploadObject({ key, body, contentType })
    },
    maxRetries,
    RETRY_DELAY_BASE_MS,
  )

  return result.key
}

export async function deleteObject(key: string): Promise<void> {
  await getStorageProvider().deleteObject(key)
}

export async function deleteObjects(keys: string[]): Promise<DeleteObjectsResult> {
  return await getStorageProvider().deleteObjects(keys)
}

export function extractStorageKey(input: string | null | undefined): string | null {
  return getStorageProvider().extractStorageKey(input)
}

export async function getObjectBuffer(key: string): Promise<Buffer> {
  return await getStorageProvider().getObjectBuffer(key)
}

export async function downloadObjectToFile(
  key: string,
  destPath: string,
  signal?: AbortSignal,
): Promise<{ sizeBytes: number }> {
  const provider = getStorageProvider()
  if (typeof provider.downloadObjectToFile === 'function') {
    return await provider.downloadObjectToFile(key, destPath, signal)
  }
  const buffer = await provider.getObjectBuffer(key)
  await fs.mkdir(path.dirname(destPath), { recursive: true })
  await fs.writeFile(destPath, buffer)
  return { sizeBytes: buffer.byteLength }
}

export function supportsMultipartUpload(): boolean {
  const provider = getStorageProvider()
  return typeof provider.initiateMultipartUpload === 'function'
    && typeof provider.uploadMultipartPart === 'function'
    && typeof provider.completeMultipartUpload === 'function'
}

export function supportsDirectMultipartUpload(): boolean {
  const provider = getStorageProvider()
  return provider.kind === 'tos' && typeof provider.getSignedMultipartPartUrl === 'function'
}

export function supportsDirectPutUpload(): boolean {
  const provider = getStorageProvider()
  return provider.kind === 'tos' && typeof provider.getSignedPutObjectUrl === 'function'
}

export async function getSignedPutObjectUrl(
  params: SignedPutObjectUrlParams,
): Promise<string> {
  const provider = getStorageProvider()
  if (typeof provider.getSignedPutObjectUrl !== 'function') {
    throw new Error(`STORAGE_DIRECT_PUT_UNSUPPORTED: 存储驱动 ${provider.kind} 暂不支持单次直传签名`)
  }
  return await provider.getSignedPutObjectUrl(params)
}

export async function initiateMultipartUpload(
  params: InitiateMultipartUploadParams,
): Promise<{ uploadId: string }> {
  const provider = getStorageProvider()
  if (typeof provider.initiateMultipartUpload !== 'function') {
    throw new Error(`STORAGE_MULTIPART_UNSUPPORTED: 存储驱动 ${provider.kind} 暂不支持分片上传`)
  }
  return await provider.initiateMultipartUpload(params)
}

export async function getSignedMultipartPartUrl(
  params: SignedMultipartPartUrlParams,
): Promise<string> {
  const provider = getStorageProvider()
  if (typeof provider.getSignedMultipartPartUrl !== 'function') {
    throw new Error(`STORAGE_MULTIPART_DIRECT_UNSUPPORTED: 存储驱动 ${provider.kind} 暂不支持分片直传签名`)
  }
  return await provider.getSignedMultipartPartUrl(params)
}

export async function uploadMultipartPart(
  params: UploadMultipartPartParams,
): Promise<{ etag: string }> {
  const provider = getStorageProvider()
  if (typeof provider.uploadMultipartPart !== 'function') {
    throw new Error(`STORAGE_MULTIPART_UNSUPPORTED: 存储驱动 ${provider.kind} 暂不支持分片上传`)
  }
  return await withRetry(
    async () => await provider.uploadMultipartPart!(params),
    UPLOAD_MAX_RETRIES,
    RETRY_DELAY_BASE_MS,
  )
}

export async function completeMultipartUpload(
  params: CompleteMultipartUploadParams,
): Promise<{ key: string }> {
  const provider = getStorageProvider()
  if (typeof provider.completeMultipartUpload !== 'function') {
    throw new Error(`STORAGE_MULTIPART_UNSUPPORTED: 存储驱动 ${provider.kind} 暂不支持分片合并`)
  }
  return await provider.completeMultipartUpload(params)
}

export async function abortMultipartUpload(
  params: AbortMultipartUploadParams,
): Promise<void> {
  const provider = getStorageProvider()
  if (typeof provider.abortMultipartUpload !== 'function') return
  await provider.abortMultipartUpload(params)
}

export async function objectExists(key: string): Promise<boolean> {
  const provider = getStorageProvider()
  if (typeof provider.objectExists === 'function') {
    return await provider.objectExists(key)
  }
  try {
    await provider.getObjectBuffer(key)
    return true
  } catch {
    return false
  }
}

export function getCdnReadUrl(
  key: string,
  expiresInSeconds: number = DEFAULT_SIGNED_URL_EXPIRES_SECONDS,
  signingBucketSeconds?: number,
): string | null {
  const provider = getStorageProvider()
  if (typeof provider.buildCdnPlaybackUrl !== 'function') return null
  return provider.buildCdnPlaybackUrl(key, expiresInSeconds, signingBucketSeconds)
}

export async function getSignedObjectUrl(
  key: string,
  expiresInSeconds: number = DEFAULT_SIGNED_URL_EXPIRES_SECONDS,
  response?: Pick<SignedUrlParams, 'responseContentType' | 'responseContentDisposition' | 'signingBucketSeconds' | 'responseCacheControl'>,
): Promise<string> {
  return await getStorageProvider().getSignedObjectUrl({
    key,
    expiresInSeconds,
    ...response,
  })
}

export function getSignedUrl(key: string, expiresInSeconds: number = DEFAULT_SIGNED_URL_EXPIRES_SECONDS): string {
  const provider = getStorageProvider()
  if (provider.kind === 'local') {
    return `/api/files/${encodeURIComponent(key)}`
  }

  return `/api/storage/sign?key=${encodeURIComponent(key)}&expires=${encodeURIComponent(String(expiresInSeconds))}`
}

export function getSignedUrls(keys: string[], expiresInSeconds: number = DEFAULT_SIGNED_URL_EXPIRES_SECONDS): string[] {
  return keys.map((key) => getSignedUrl(key, expiresInSeconds))
}

export async function downloadAndUploadImage(
  imageUrl: string,
  key: string,
  maxRetries: number = UPLOAD_MAX_RETRIES,
): Promise<string> {
  const sharp = (await import('sharp')).default

  return await withRetry(async () => {
    const response = await fetch(toFetchableUrl(imageUrl))
    if (!response.ok) {
      throw new Error(`Failed to download image: ${response.status} ${response.statusText}`)
    }

    const buffer = Buffer.from(await response.arrayBuffer())
    let processed = await sharp(buffer).jpeg({ quality: 95, mozjpeg: true }).toBuffer()
    let quality = 95
    const maxSizeBytes = 10 * 1024 * 1024

    while (processed.length > maxSizeBytes && quality > 60) {
      quality -= 5
      processed = await sharp(buffer).jpeg({ quality, mozjpeg: true }).toBuffer()
    }

    const jpgKey = key.replace(/\.(png|webp)$/i, '.jpg')
    return await uploadObject(processed, jpgKey, 1, 'image/jpeg')
  }, maxRetries, RETRY_DELAY_BASE_MS)
}

export async function downloadAndUploadVideo(
  videoUrl: string,
  key: string,
  maxRetries: number = UPLOAD_MAX_RETRIES,
  requestHeaders?: Record<string, string>,
): Promise<string> {
  return await withRetry(async () => {
    const response = await fetch(toFetchableUrl(videoUrl), {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; VideoDownloader/1.0)',
        ...(requestHeaders || {}),
      },
      signal: AbortSignal.timeout(180_000),
    })

    if (!response.ok) {
      throw new Error(`Failed to download video: ${response.status} ${response.statusText}`)
    }

    const rawBuffer = Buffer.from(await response.arrayBuffer())
    const buffer = key.toLowerCase().endsWith('.mp4')
      ? await remuxMp4Faststart(rawBuffer)
      : rawBuffer
    // Some providers return a generic binary MIME type. Videos uploaded without
    // an explicit type become attachments and may not load in HTML players.
    return await uploadObject(buffer, key, 1, 'video/mp4')
  }, maxRetries, RETRY_DELAY_BASE_MS)
}

export * from './signed-urls'
