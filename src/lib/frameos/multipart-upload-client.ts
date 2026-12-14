import { apiFetch, getPageLocale } from '@/lib/api-fetch'
import type { FrameosMaterialItem } from '@/components/frameos/materials/contracts'

export const MULTIPART_UPLOAD_THRESHOLD_BYTES = 16 * 1024 * 1024
export const MAX_CLIENT_VIDEO_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024
export const DIRECT_UPLOAD_PART_CONCURRENCY = 6
export const PROXY_UPLOAD_PART_CONCURRENCY = 2
const UPLOAD_PART_MAX_RETRIES = 3
const SIGN_BATCH_SIZE = 128
const PREFETCH_SIGN_THRESHOLD = 16
const PROGRESS_THROTTLE_MS = 100
const SPEED_WINDOW_MS = 4000
const METADATA_PROBE_TIMEOUT_MS = 2500
const METADATA_COMPLETE_WAIT_MS = 600
const RESUME_STORAGE_PREFIX = 'nori:video-upload-resume:v1:'
const RESUME_MAX_AGE_MS = 5 * 3600 * 1000
const RESUME_MAX_ENTRIES = 10
const FINGERPRINT_SAMPLE_BYTES = 64 * 1024

export class UploadCancelledError extends Error {
  readonly code = 'UPLOAD_CANCELLED'
  constructor(message = '上传已取消') {
    super(message)
    this.name = 'UploadCancelledError'
  }
}

export function isUploadCancelledError(error: unknown): boolean {
  if (error instanceof UploadCancelledError) return true
  if (error && typeof error === 'object') {
    const obj = error as { name?: unknown; code?: unknown; message?: unknown }
    if (obj.code === 'UPLOAD_CANCELLED' || obj.name === 'AbortError') return true
    if (typeof obj.message === 'string' && obj.message.includes('上传已取消')) return true
  }
  return false
}

export interface VideoMultipartUploadProgress {
  percent: number
  uploadedBytes: number
  totalBytes: number
  completedParts: number
  totalParts: number
  mode: 'single' | 'direct' | 'proxy'
  bytesPerSecond?: number
  etaSeconds?: number | null
  resumedParts?: number
  phase?: 'preparing' | 'uploading' | 'finalizing'
}

export interface UploadVideoMaterialOptions {
  projectId?: string
  title?: string
  assetCategory?: string
  signal?: AbortSignal
  onProgress?: (progress: VideoMultipartUploadProgress) => void
}

interface MultipartInitResponse {
  uploadSessionId: string
  storageKey: string
  uploadMode?: 'single_put' | 'multipart'
  contentType?: string
  partSize: number
  partCount: number
  directUploadSupported: boolean
  presignedPutUrl?: string | null
  presignedPartUrls: Record<string, string>
}

interface MultipartSignResponse {
  directUploadSupported: boolean
  presignedPartUrls: Record<string, string>
}

interface ResumableUploadCheckpoint {
  v: 1
  fingerprint: string
  uploadSessionId: string
  storageKey: string
  projectId: string
  sizeBytes: number
  partSize: number
  partCount: number
  createdAtMs: number
  parts: Record<string, string>
}

export function formatUploadBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function formatUploadSpeed(bytesPerSecond?: number): string {
  if (!bytesPerSecond || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return ''
  if (bytesPerSecond < 1024 * 1024) return `${Math.max(1, Math.round(bytesPerSecond / 1024))} KB/s`
  return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`
}

export function formatUploadEta(etaSeconds?: number | null): string {
  if (etaSeconds == null || !Number.isFinite(etaSeconds) || etaSeconds <= 0) return ''
  const secs = Math.max(1, Math.round(etaSeconds))
  if (secs < 60) return `约剩 ${secs} 秒`
  const mins = Math.floor(secs / 60)
  const rem = secs % 60
  return rem > 0 ? `约剩 ${mins} 分 ${rem} 秒` : `约剩 ${mins} 分钟`
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const data = await response.json() as { error?: { message?: string } | string; message?: string }
    return extractErrorMessageFromJson(data, fallback)
  } catch {
    // Ignore non-JSON error body
  }
  return fallback
}

function extractErrorMessageFromJson(data: unknown, fallback: string): string {
  if (!data || typeof data !== 'object') return fallback
  const obj = data as { error?: { message?: string } | string; message?: string }
  if (typeof obj.error === 'string' && obj.error.trim()) return obj.error.trim()
  if (obj.error && typeof obj.error === 'object' && typeof obj.error.message === 'string' && obj.error.message.trim()) {
    return obj.error.message.trim()
  }
  if (typeof obj.message === 'string' && obj.message.trim()) return obj.message.trim()
  return fallback
}

function parseXhrErrorMessage(responseText: string, fallback: string): string {
  if (!responseText) return fallback
  try {
    return extractErrorMessageFromJson(JSON.parse(responseText), fallback)
  } catch {
    return fallback
  }
}

export function isSupportedVideoFile(file: File): boolean {
  if (file.type && file.type.startsWith('video/')) return true
  return /\.(mp4|mov|webm|avi|mkv)$/i.test(file.name)
}

async function probeBrowserVideoMetadata(
  file: File,
): Promise<{ durationSeconds: number | null; width: number | null; height: number | null }> {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return { durationSeconds: null, width: null, height: null }
  }
  return await new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file)
    const video = document.createElement('video')
    video.preload = 'metadata'
    video.muted = true
    let settled = false
    const finish = (result: { durationSeconds: number | null; width: number | null; height: number | null }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(objectUrl)
      resolve(result)
    }
    const timer = setTimeout(() => finish({ durationSeconds: null, width: null, height: null }), METADATA_PROBE_TIMEOUT_MS)
    video.onloadedmetadata = () => {
      finish({
        durationSeconds: Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration * 100) / 100 : null,
        width: video.videoWidth > 0 ? video.videoWidth : null,
        height: video.videoHeight > 0 ? video.videoHeight : null,
      })
    }
    video.onerror = () => finish({ durationSeconds: null, width: null, height: null })
    video.src = objectUrl
  })
}

function awaitMetaWithCap(
  metaPromise: Promise<{ durationSeconds: number | null; width: number | null; height: number | null }>,
  capMs = METADATA_COMPLETE_WAIT_MS,
): Promise<{ durationSeconds: number | null; width: number | null; height: number | null }> {
  return Promise.race([
    metaPromise,
    new Promise<{ durationSeconds: number | null; width: number | null; height: number | null }>((resolve) => {
      setTimeout(() => resolve({ durationSeconds: null, width: null, height: null }), capMs)
    }),
  ])
}

async function sleepMs(ms: number, signal?: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new UploadCancelledError())
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new UploadCancelledError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function fnv1aHex(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i]
    h1 ^= b
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= b
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
}

async function computeFileFingerprint(file: File, projectId: string): Promise<string> {
  const metaText = `${projectId}|${file.name}|${file.size}|${file.lastModified}`
  try {
    const headBuf = await file.slice(0, Math.min(file.size, FINGERPRINT_SAMPLE_BYTES)).arrayBuffer()
    const tailStart = Math.max(0, file.size - FINGERPRINT_SAMPLE_BYTES)
    const tailBuf = tailStart > 0 ? await file.slice(tailStart, file.size).arrayBuffer() : new ArrayBuffer(0)
    const metaBytes = new TextEncoder().encode(metaText)
    const combined = new Uint8Array(metaBytes.byteLength + headBuf.byteLength + tailBuf.byteLength)
    combined.set(metaBytes, 0)
    combined.set(new Uint8Array(headBuf), metaBytes.byteLength)
    combined.set(new Uint8Array(tailBuf), metaBytes.byteLength + headBuf.byteLength)
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
      const digest = await crypto.subtle.digest('SHA-256', combined)
      return Array.from(new Uint8Array(digest).slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('')
    }
    return fnv1aHex(combined)
  } catch {
    return fnv1aHex(new TextEncoder().encode(metaText))
  }
}

function safeLocalStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null
    const storage = window.localStorage
    if (
      typeof storage.getItem !== 'function'
      || typeof storage.setItem !== 'function'
      || typeof storage.removeItem !== 'function'
      || typeof storage.key !== 'function'
    ) {
      return null
    }
    return storage
  } catch {
    return null
  }
}

function readResumableCheckpoint(fingerprint: string, fileSize: number, projectId: string): ResumableUploadCheckpoint | null {
  const storage = safeLocalStorage()
  if (!storage) return null
  const key = `${RESUME_STORAGE_PREFIX}${fingerprint}`
  try {
    const raw = storage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<ResumableUploadCheckpoint>
    if (
      parsed.v !== 1
      || parsed.fingerprint !== fingerprint
      || parsed.sizeBytes !== fileSize
      || parsed.projectId !== projectId
      || typeof parsed.uploadSessionId !== 'string'
      || !parsed.uploadSessionId
      || typeof parsed.partSize !== 'number'
      || parsed.partSize <= 0
      || typeof parsed.partCount !== 'number'
      || parsed.partCount <= 0
      || typeof parsed.createdAtMs !== 'number'
      || Date.now() - parsed.createdAtMs > RESUME_MAX_AGE_MS
      || !parsed.parts
      || typeof parsed.parts !== 'object'
    ) {
      storage.removeItem(key)
      return null
    }
    const validParts: Record<string, string> = {}
    for (const [k, etag] of Object.entries(parsed.parts)) {
      const n = Number(k)
      if (Number.isInteger(n) && n >= 1 && n <= parsed.partCount && typeof etag === 'string' && etag.trim()) {
        validParts[String(n)] = etag.trim()
      }
    }
    if (Object.keys(validParts).length === 0) return null
    return {
      v: 1,
      fingerprint,
      uploadSessionId: parsed.uploadSessionId,
      storageKey: typeof parsed.storageKey === 'string' ? parsed.storageKey : '',
      projectId,
      sizeBytes: fileSize,
      partSize: parsed.partSize,
      partCount: parsed.partCount,
      createdAtMs: parsed.createdAtMs,
      parts: validParts,
    }
  } catch {
    try { storage.removeItem(key) } catch { /* ignore */ }
    return null
  }
}

function saveResumableCheckpoint(checkpoint: ResumableUploadCheckpoint): void {
  const storage = safeLocalStorage()
  if (!storage) return
  try {
    const now = Date.now()
    const entries: Array<{ key: string; createdAtMs: number }> = []
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i)
      if (!k || !k.startsWith(RESUME_STORAGE_PREFIX)) continue
      try {
        const item = JSON.parse(storage.getItem(k) || '{}') as { createdAtMs?: number }
        if (!item.createdAtMs || now - item.createdAtMs > RESUME_MAX_AGE_MS) {
          storage.removeItem(k)
        } else {
          entries.push({ key: k, createdAtMs: item.createdAtMs })
        }
      } catch {
        storage.removeItem(k)
      }
    }
    if (entries.length >= RESUME_MAX_ENTRIES) {
      entries.sort((a, b) => a.createdAtMs - b.createdAtMs)
      const toRemove = entries.slice(0, entries.length - RESUME_MAX_ENTRIES + 1)
      for (const entry of toRemove) storage.removeItem(entry.key)
    }
    storage.setItem(`${RESUME_STORAGE_PREFIX}${checkpoint.fingerprint}`, JSON.stringify(checkpoint))
  } catch {
    // Ignore quota or privacy mode errors.
  }
}

function clearResumableCheckpoint(fingerprint: string | null): void {
  if (!fingerprint) return
  const storage = safeLocalStorage()
  if (!storage) return
  try {
    storage.removeItem(`${RESUME_STORAGE_PREFIX}${fingerprint}`)
  } catch {
    // Ignore storage cleanup errors.
  }
}

class UploadSpeedEstimator {
  private samples: Array<{ t: number; bytes: number }> = []
  private readonly startTime = Date.now()

  record(transferredBytes: number, now = Date.now()): number {
    const safeBytes = Math.max(0, transferredBytes)
    this.samples.push({ t: now, bytes: safeBytes })
    const cutoff = now - SPEED_WINDOW_MS
    while (this.samples.length > 2 && this.samples[0].t < cutoff) {
      this.samples.shift()
    }
    const oldest = this.samples[0]
    const elapsedMs = now - oldest.t
    if (elapsedMs >= 250) {
      const deltaBytes = safeBytes - oldest.bytes
      if (deltaBytes > 0) return (deltaBytes * 1000) / elapsedMs
    }
    const totalElapsedMs = now - this.startTime
    if (totalElapsedMs >= 250 && safeBytes > 0) {
      return (safeBytes * 1000) / totalElapsedMs
    }
    return 0
  }
}

interface XhrUploadResult {
  ok: boolean
  status: number
  etag: string | null
  responseText: string
}

async function uploadPayloadWithProgress(input: {
  url: string
  method: 'PUT' | 'POST'
  body: Blob | FormData
  headers?: Record<string, string>
  withCredentials?: boolean
  timeoutMs?: number
  signal?: AbortSignal
  onBytesLoaded?: (loaded: number) => void
}): Promise<XhrUploadResult> {
  if (input.signal?.aborted) throw new UploadCancelledError()

  if (typeof XMLHttpRequest === 'undefined') {
    const isSameOriginApi = input.url.startsWith('/')
    const res = isSameOriginApi
      ? await apiFetch(input.url, {
          method: input.method,
          headers: input.headers,
          body: input.body,
          signal: input.signal,
        })
      : await fetch(input.url, {
          method: input.method,
          headers: input.headers,
          body: input.body,
          signal: input.signal,
        })
    const etag = res.headers.get('etag') || res.headers.get('ETag')
    const responseText = res.ok && input.method === 'PUT' ? '' : await res.text().catch(() => '')
    if (res.ok && input.body instanceof Blob) {
      input.onBytesLoaded?.(input.body.size)
    }
    return { ok: res.ok, status: res.status, etag, responseText }
  }

  return await new Promise<XhrUploadResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    let settled = false
    const cleanup = () => {
      input.signal?.removeEventListener('abort', handleAbort)
    }
    const finishResolve = (result: XhrUploadResult) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }
    const finishReject = (err: Error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    }
    const handleAbort = () => {
      try { xhr.abort() } catch { /* ignore */ }
      finishReject(new UploadCancelledError())
    }

    if (input.signal) {
      if (input.signal.aborted) {
        finishReject(new UploadCancelledError())
        return
      }
      input.signal.addEventListener('abort', handleAbort, { once: true })
    }

    xhr.open(input.method, input.url, true)
    xhr.withCredentials = Boolean(input.withCredentials)
    if (input.timeoutMs) xhr.timeout = input.timeoutMs

    if (input.headers) {
      for (const [k, v] of Object.entries(input.headers)) {
        if (v) xhr.setRequestHeader(k, v)
      }
    }

    if (xhr.upload && input.onBytesLoaded) {
      xhr.upload.onprogress = (event) => {
        if (event.loaded > 0) {
          input.onBytesLoaded?.(event.loaded)
        }
      }
    }

    xhr.onload = () => {
      const ok = xhr.status >= 200 && xhr.status < 300
      const etag = xhr.getResponseHeader('etag') || xhr.getResponseHeader('ETag')
      finishResolve({
        ok,
        status: xhr.status,
        etag,
        responseText: typeof xhr.responseText === 'string' ? xhr.responseText : '',
      })
    }
    xhr.onerror = () => finishReject(new Error('网络异常，直传连接中断'))
    xhr.ontimeout = () => finishReject(new Error('上传超时，请检查网络后重试'))
    xhr.onabort = () => finishReject(new UploadCancelledError())

    try {
      xhr.send(input.body)
    } catch (err) {
      finishReject(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

async function uploadViaLegacySingleEndpoint(
  file: File,
  params: {
    title: string
    projectId: string
    assetCategory?: string
    signal?: AbortSignal
    onProgress?: (progress: VideoMultipartUploadProgress) => void
  },
): Promise<FrameosMaterialItem> {
  const speedEstimator = new UploadSpeedEstimator()
  let lastReportAt = 0

  const emitProgress = (uploadedBytes: number, phase: 'uploading' | 'finalizing', force = false) => {
    const now = Date.now()
    if (!force && now - lastReportAt < PROGRESS_THROTTLE_MS) return
    lastReportAt = now
    const clamped = Math.min(file.size, Math.max(0, uploadedBytes))
    const speed = speedEstimator.record(clamped, now)
    const percent = phase === 'finalizing'
      ? 99
      : Math.min(98, Math.max(1, Math.round((clamped / file.size) * 98)))
    params.onProgress?.({
      percent,
      uploadedBytes: clamped,
      totalBytes: file.size,
      completedParts: phase === 'finalizing' ? 1 : 0,
      totalParts: 1,
      mode: 'single',
      bytesPerSecond: speed,
      etaSeconds: phase === 'finalizing' ? null : (speed > 0 ? Math.max(1, Math.ceil((file.size - clamped) / speed)) : null),
      phase,
    })
  }

  emitProgress(0, 'uploading', true)
  const form = new FormData()
  form.set('file', file)
  form.set('title', params.title)
  form.set('projectId', params.projectId)
  if (params.assetCategory) form.set('assetCategory', params.assetCategory)

  const res = await uploadPayloadWithProgress({
    url: '/api/frameos/materials',
    method: 'POST',
    body: form,
    headers: { 'Accept-Language': getPageLocale() },
    withCredentials: true,
    timeoutMs: 15 * 60_000,
    signal: params.signal,
    onBytesLoaded: (loaded) => {
      if (loaded >= file.size) emitProgress(file.size, 'finalizing', true)
      else emitProgress(loaded, 'uploading')
    },
  })

  if (!res.ok) {
    throw new Error(parseXhrErrorMessage(res.responseText, '上传视频素材失败'))
  }
  let payload: { material?: FrameosMaterialItem }
  try {
    payload = JSON.parse(res.responseText) as { material?: FrameosMaterialItem }
  } catch {
    throw new Error('上传成功但返回数据解析失败。')
  }
  if (!payload.material) throw new Error('上传成功但未返回视频素材信息。')
  params.onProgress?.({
    percent: 100,
    uploadedBytes: file.size,
    totalBytes: file.size,
    completedParts: 1,
    totalParts: 1,
    mode: 'single',
    phase: 'finalizing',
  })
  return payload.material
}

function bestEffortAbortSession(uploadSessionId: string): void {
  void apiFetch('/api/frameos/materials/multipart/abort', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uploadSessionId }),
  }).catch(() => undefined)
}

/**
 * Uploads a video material up to 2 GB with maximum throughput:
 * - Files <= 16 MB use a direct single presigned PUT to TOS (skipping VPS proxy & ffmpeg re-encode),
 *   with transparent fallback to same-origin `/api/frameos/materials` if direct upload is blocked.
 * - Larger files use adaptive multipart direct PUT to TOS (up to 6 concurrent XHR streams,
 *   all parts pre-signed upfront, real-time byte-level progress/speed/ETA, and localStorage
 *   resumable checkpoints across transient network errors), with automatic same-origin chunk fallback.
 */
export async function uploadVideoMaterialWithMultipart(
  file: File,
  options: UploadVideoMaterialOptions = {},
): Promise<FrameosMaterialItem> {
  if (!isSupportedVideoFile(file)) {
    throw new Error('请选择 MP4 / MOV / WEBM / AVI / MKV 视频文件。')
  }
  if (file.size <= 0) {
    throw new Error('所选视频文件为空，请重新选择。')
  }
  if (file.size > MAX_CLIENT_VIDEO_UPLOAD_BYTES) {
    throw new Error('单个视频文件大小上限为 2GB，请压缩后重试。')
  }
  if (options.signal?.aborted) {
    throw new UploadCancelledError()
  }

  const title = (options.title || file.name.replace(/\.[^.]+$/, '')).trim().slice(0, 160) || '参考视频'
  const projectId = options.projectId || 'personal'

  // Start local metadata probe immediately in parallel with init + upload so it never delays byte transfer.
  const metaPromise = probeBrowserVideoMetadata(file)

  options.onProgress?.({
    percent: 1,
    uploadedBytes: 0,
    totalBytes: file.size,
    completedParts: 0,
    totalParts: 1,
    mode: 'direct',
    phase: 'preparing',
  })

  // Check if a large video can resume a previous interrupted multipart session.
  const canResume = file.size > MULTIPART_UPLOAD_THRESHOLD_BYTES
  const fingerprint = canResume ? await computeFileFingerprint(file, projectId) : null
  if (options.signal?.aborted) throw new UploadCancelledError()

  let uploadSessionId = ''
  let storageKey = ''
  let uploadMode: 'single_put' | 'multipart' = 'multipart'
  let contentType = file.type || 'video/mp4'
  let partSize = 0
  let partCount = 0
  let presignedPutUrl: string | null = null
  let useDirectUpload = false
  const presignedUrls = new Map<number, string>()
  const completedPartsMap = new Map<number, string>()
  let resumedPartCount = 0
  let checkpointCreatedAtMs = Date.now()

  if (fingerprint) {
    const checkpoint = readResumableCheckpoint(fingerprint, file.size, projectId)
    if (checkpoint) {
      const remaining: number[] = []
      for (let n = 1; n <= checkpoint.partCount; n += 1) {
        const etag = checkpoint.parts[String(n)]
        if (etag) completedPartsMap.set(n, etag)
        else remaining.push(n)
      }
      if (remaining.length === 0) {
        // Every part already landed on TOS before an interrupted /complete — jump straight to /complete.
        uploadSessionId = checkpoint.uploadSessionId
        storageKey = checkpoint.storageKey
        partSize = checkpoint.partSize
        partCount = checkpoint.partCount
        useDirectUpload = true
        resumedPartCount = completedPartsMap.size
        checkpointCreatedAtMs = checkpoint.createdAtMs
      } else {
        try {
          const batch = remaining.slice(0, SIGN_BATCH_SIZE)
          const signRes = await apiFetch('/api/frameos/materials/multipart/sign', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              uploadSessionId: checkpoint.uploadSessionId,
              partNumbers: batch,
            }),
            signal: options.signal,
          })
          if (signRes.ok) {
            const signData = await signRes.json() as MultipartSignResponse
            uploadSessionId = checkpoint.uploadSessionId
            storageKey = checkpoint.storageKey
            partSize = checkpoint.partSize
            partCount = checkpoint.partCount
            useDirectUpload = Boolean(signData.directUploadSupported)
            resumedPartCount = completedPartsMap.size
            checkpointCreatedAtMs = checkpoint.createdAtMs
            for (const [k, url] of Object.entries(signData.presignedPartUrls || {})) {
              const n = Number(k)
              if (Number.isFinite(n) && typeof url === 'string' && url) {
                presignedUrls.set(n, url)
              }
            }
          } else {
            completedPartsMap.clear()
            clearResumableCheckpoint(fingerprint)
          }
        } catch (err) {
          if (isUploadCancelledError(err) || options.signal?.aborted) {
            throw new UploadCancelledError()
          }
          completedPartsMap.clear()
          clearResumableCheckpoint(fingerprint)
        }
      }
    }
  }

  // Fresh init when not resumed.
  if (!uploadSessionId) {
    let initResponse: Response
    try {
      initResponse = await apiFetch('/api/frameos/materials/multipart/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: file.name,
          contentType: file.type || undefined,
          sizeBytes: file.size,
          title,
          projectId,
          assetCategory: options.assetCategory,
        }),
        signal: options.signal,
      })
    } catch (err) {
      if (isUploadCancelledError(err) || options.signal?.aborted) throw new UploadCancelledError()
      if (file.size <= MULTIPART_UPLOAD_THRESHOLD_BYTES) {
        return await uploadViaLegacySingleEndpoint(file, {
          title,
          projectId,
          assetCategory: options.assetCategory,
          signal: options.signal,
          onProgress: options.onProgress,
        })
      }
      throw err
    }

    if (!initResponse.ok) {
      // If storage does not support multipart/direct upload (e.g. legacy provider), fall back for <= 16 MB.
      if (file.size <= MULTIPART_UPLOAD_THRESHOLD_BYTES && initResponse.status >= 500) {
        return await uploadViaLegacySingleEndpoint(file, {
          title,
          projectId,
          assetCategory: options.assetCategory,
          signal: options.signal,
          onProgress: options.onProgress,
        })
      }
      throw new Error(await readErrorMessage(initResponse, '初始化视频上传失败'))
    }

    const initData = await initResponse.json() as MultipartInitResponse
    uploadSessionId = initData.uploadSessionId
    storageKey = initData.storageKey
    uploadMode = initData.uploadMode || 'multipart'
    contentType = initData.contentType || file.type || 'video/mp4'
    partSize = initData.partSize
    partCount = initData.partCount
    presignedPutUrl = initData.presignedPutUrl || null
    checkpointCreatedAtMs = Date.now()

    for (const [k, url] of Object.entries(initData.presignedPartUrls || {})) {
      const n = Number(k)
      if (Number.isFinite(n) && typeof url === 'string' && url) {
        presignedUrls.set(n, url)
      }
    }
    useDirectUpload = uploadMode === 'single_put'
      ? Boolean(initData.directUploadSupported && presignedPutUrl)
      : Boolean(initData.directUploadSupported && presignedUrls.size > 0)
  }

  // Fast direct single-PUT path for small/medium videos (<= 16 MB) on TOS.
  if (uploadMode === 'single_put' && presignedPutUrl) {
    const speedEstimator = new UploadSpeedEstimator()
    let lastReportAt = 0
    const emitSingleProgress = (loadedBytes: number, phase: 'uploading' | 'finalizing', force = false) => {
      const now = Date.now()
      if (!force && now - lastReportAt < PROGRESS_THROTTLE_MS) return
      lastReportAt = now
      const clamped = Math.min(file.size, Math.max(0, loadedBytes))
      const speed = speedEstimator.record(clamped, now)
      const percent = phase === 'finalizing'
        ? 99
        : Math.min(98, Math.max(1, Math.round((clamped / file.size) * 98)))
      options.onProgress?.({
        percent,
        uploadedBytes: clamped,
        totalBytes: file.size,
        completedParts: phase === 'finalizing' ? 1 : 0,
        totalParts: 1,
        mode: 'direct',
        bytesPerSecond: speed,
        etaSeconds: phase === 'finalizing' ? null : (speed > 0 ? Math.max(1, Math.ceil((file.size - clamped) / speed)) : null),
        phase,
      })
    }

    let directSucceeded = false
    let shouldFallbackToServer = false
    let lastError: Error | null = null

    for (let attempt = 1; attempt <= UPLOAD_PART_MAX_RETRIES; attempt += 1) {
      if (options.signal?.aborted) {
        bestEffortAbortSession(uploadSessionId)
        throw new UploadCancelledError()
      }
      emitSingleProgress(0, 'uploading', attempt === 1)
      try {
        const res = await uploadPayloadWithProgress({
          url: presignedPutUrl,
          method: 'PUT',
          body: file,
          headers: contentType ? { 'Content-Type': contentType } : undefined,
          timeoutMs: 300_000,
          signal: options.signal,
          onBytesLoaded: (loaded) => emitSingleProgress(loaded, 'uploading'),
        })
        if (res.ok) {
          directSucceeded = true
          break
        }
        if (res.status === 403 || res.status === 405) {
          shouldFallbackToServer = true
          break
        }
        lastError = new Error(`视频直传失败（HTTP ${res.status}）`)
      } catch (err) {
        if (isUploadCancelledError(err) || options.signal?.aborted) {
          bestEffortAbortSession(uploadSessionId)
          throw new UploadCancelledError()
        }
        // Network/CORS boundary -> fall back transparently to same-origin endpoint.
        shouldFallbackToServer = true
        lastError = err instanceof Error ? err : new Error(String(err))
        break
      }

      if (attempt < UPLOAD_PART_MAX_RETRIES) {
        await sleepMs(600 * attempt, options.signal)
      }
    }

    if (!directSucceeded) {
      bestEffortAbortSession(uploadSessionId)
      if (shouldFallbackToServer) {
        return await uploadViaLegacySingleEndpoint(file, {
          title,
          projectId,
          assetCategory: options.assetCategory,
          signal: options.signal,
          onProgress: options.onProgress,
        })
      }
      throw lastError || new Error('视频上传失败，请重试。')
    }

    emitSingleProgress(file.size, 'finalizing', true)
    const meta = await awaitMetaWithCap(metaPromise)
    try {
      const completeRes = await apiFetch('/api/frameos/materials/multipart/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uploadSessionId,
          parts: [],
          durationSeconds: meta.durationSeconds,
          width: meta.width,
          height: meta.height,
        }),
        signal: options.signal,
      })
      if (!completeRes.ok) {
        throw new Error(await readErrorMessage(completeRes, '确认视频上传失败'))
      }
      const completePayload = await completeRes.json() as { material?: FrameosMaterialItem }
      if (!completePayload.material) {
        throw new Error('视频上传完成但未返回素材信息。')
      }
      options.onProgress?.({
        percent: 100,
        uploadedBytes: file.size,
        totalBytes: file.size,
        completedParts: 1,
        totalParts: 1,
        mode: 'direct',
        phase: 'finalizing',
      })
      return completePayload.material
    } catch (error) {
      if (isUploadCancelledError(error) || options.signal?.aborted) {
        bestEffortAbortSession(uploadSessionId)
        throw new UploadCancelledError()
      }
      bestEffortAbortSession(uploadSessionId)
      throw error
    }
  }

  // Adaptive multipart path (files > 16 MB or non-single-put storage).
  let signPromise: Promise<void> | null = null

  const requestPresignedBatch = async (startPartNumber: number): Promise<void> => {
    if (!useDirectUpload) return
    if (signPromise) {
      await signPromise
      return
    }
    const partNumbers: number[] = []
    for (let n = startPartNumber; n <= partCount && partNumbers.length < SIGN_BATCH_SIZE; n += 1) {
      if (!completedPartsMap.has(n) && !presignedUrls.has(n)) {
        partNumbers.push(n)
      }
    }
    if (partNumbers.length === 0) return
    signPromise = (async () => {
      try {
        const res = await apiFetch('/api/frameos/materials/multipart/sign', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ uploadSessionId, partNumbers }),
          signal: options.signal,
        })
        if (!res.ok) {
          useDirectUpload = false
          return
        }
        const data = await res.json() as MultipartSignResponse
        if (!data.directUploadSupported) {
          useDirectUpload = false
          return
        }
        for (const [k, url] of Object.entries(data.presignedPartUrls || {})) {
          const n = Number(k)
          if (Number.isFinite(n) && typeof url === 'string' && url) {
            presignedUrls.set(n, url)
          }
        }
      } catch {
        if (!options.signal?.aborted) useDirectUpload = false
      } finally {
        signPromise = null
      }
    })()
    await signPromise
  }

  const ensurePresignedUrl = async (partNumber: number): Promise<string | null> => {
    if (!useDirectUpload) return null
    const existing = presignedUrls.get(partNumber)
    if (existing) return existing
    await requestPresignedBatch(partNumber)
    return presignedUrls.get(partNumber) ?? null
  }

  const partSizeFor = (partNumber: number): number => {
    const start = (partNumber - 1) * partSize
    return Math.max(0, Math.min(file.size, start + partSize) - start)
  }

  let completedBytes = 0
  for (const partNumber of completedPartsMap.keys()) {
    completedBytes += partSizeFor(partNumber)
  }
  const resumedBytes = completedBytes
  const inFlightBytes = new Map<number, number>()
  const speedEstimator = new UploadSpeedEstimator()
  let lastReportAt = 0

  const persistCheckpointNow = () => {
    if (!fingerprint || completedPartsMap.size === 0) return
    saveResumableCheckpoint({
      v: 1,
      fingerprint,
      uploadSessionId,
      storageKey,
      projectId,
      sizeBytes: file.size,
      partSize,
      partCount,
      createdAtMs: checkpointCreatedAtMs,
      parts: Object.fromEntries(Array.from(completedPartsMap.entries(), ([n, etag]) => [String(n), etag])),
    })
  }

  const reportProgress = (phase: 'uploading' | 'finalizing' = 'uploading', force = false) => {
    const now = Date.now()
    if (!force && now - lastReportAt < PROGRESS_THROTTLE_MS) return
    lastReportAt = now
    let activeBytes = 0
    for (const loaded of inFlightBytes.values()) activeBytes += loaded
    const uploadedBytes = Math.min(file.size, completedBytes + activeBytes)
    const transferredInSession = Math.max(0, uploadedBytes - resumedBytes)
    const speed = speedEstimator.record(transferredInSession, now)
    const percent = phase === 'finalizing'
      ? 99
      : Math.min(99, Math.max(1, Math.round((uploadedBytes / file.size) * 99)))
    options.onProgress?.({
      percent,
      uploadedBytes,
      totalBytes: file.size,
      completedParts: completedPartsMap.size,
      totalParts: partCount,
      mode: useDirectUpload ? 'direct' : 'proxy',
      bytesPerSecond: speed,
      etaSeconds: phase === 'finalizing' ? null : (speed > 0 ? Math.max(1, Math.ceil((file.size - uploadedBytes) / speed)) : null),
      ...(resumedPartCount > 0 ? { resumedParts: resumedPartCount } : {}),
      phase,
    })
  }
  reportProgress('uploading', true)

  const uploadSinglePart = async (partNumber: number): Promise<{ partNumber: number; etag: string }> => {
    const start = (partNumber - 1) * partSize
    const end = Math.min(file.size, start + partSize)
    const chunkSize = end - start
    const chunk = file.slice(start, end)

    let lastError: Error | null = null
    for (let attempt = 1; attempt <= UPLOAD_PART_MAX_RETRIES; attempt += 1) {
      if (options.signal?.aborted) throw new UploadCancelledError()
      inFlightBytes.set(partNumber, 0)

      // Primary path: direct PUT to TOS presigned URL with byte-level XHR progress.
      if (useDirectUpload) {
        const presignedUrl = await ensurePresignedUrl(partNumber)
        if (presignedUrl) {
          try {
            const directRes = await uploadPayloadWithProgress({
              url: presignedUrl,
              method: 'PUT',
              body: chunk,
              timeoutMs: 180_000,
              signal: options.signal,
              onBytesLoaded: (loaded) => {
                inFlightBytes.set(partNumber, Math.min(chunkSize, loaded))
                reportProgress('uploading')
              },
            })
            if (directRes.ok) {
              const etag = directRes.etag?.trim()
              if (etag) {
                inFlightBytes.delete(partNumber)
                return { partNumber, etag }
              }
              // ETag header not exposed by CORS -> gracefully fall back to same-origin chunk proxy.
              useDirectUpload = false
            } else if (directRes.status === 403 || directRes.status === 405) {
              useDirectUpload = false
            } else {
              lastError = new Error(`TOS 分片 ${partNumber} 直传失败（HTTP ${directRes.status}）`)
            }
          } catch (err) {
            inFlightBytes.delete(partNumber)
            if (isUploadCancelledError(err) || options.signal?.aborted) throw new UploadCancelledError()
            useDirectUpload = false
            lastError = err instanceof Error ? err : new Error(String(err))
          }
        }
      }

      // Fallback path: same-origin chunk upload to Next.js API -> TOS/local storage.
      if (!useDirectUpload) {
        inFlightBytes.set(partNumber, 0)
        try {
          const proxyRes = await uploadPayloadWithProgress({
            url: '/api/frameos/materials/multipart/part',
            method: 'POST',
            headers: {
              'Content-Type': 'application/octet-stream',
              'Accept-Language': getPageLocale(),
              'x-upload-session-id': uploadSessionId,
              'x-part-number': String(partNumber),
            },
            body: chunk,
            withCredentials: true,
            timeoutMs: 180_000,
            signal: options.signal,
            onBytesLoaded: (loaded) => {
              inFlightBytes.set(partNumber, Math.min(chunkSize, loaded))
              reportProgress('uploading')
            },
          })
          if (proxyRes.ok) {
            const data = JSON.parse(proxyRes.responseText) as { partNumber: number; etag: string }
            if (data.etag) {
              inFlightBytes.delete(partNumber)
              return { partNumber, etag: data.etag }
            }
            lastError = new Error(`分片 ${partNumber} 响应缺少 ETag`)
          } else {
            lastError = new Error(parseXhrErrorMessage(proxyRes.responseText, `分片 ${partNumber} 上传失败`))
          }
        } catch (err) {
          inFlightBytes.delete(partNumber)
          if (isUploadCancelledError(err) || options.signal?.aborted) throw new UploadCancelledError()
          lastError = err instanceof Error ? err : new Error(String(err))
        }
      }

      inFlightBytes.delete(partNumber)
      if (attempt < UPLOAD_PART_MAX_RETRIES) {
        await sleepMs(600 * attempt, options.signal)
      }
    }
    throw lastError || new Error(`视频分片 ${partNumber}/${partCount} 上传失败，请重试。`)
  }

  const remainingParts: number[] = []
  for (let n = 1; n <= partCount; n += 1) {
    if (!completedPartsMap.has(n)) remainingParts.push(n)
  }

  try {
    let cursor = 0
    let firstError: unknown = null
    const initialConcurrency = Math.min(
      useDirectUpload ? DIRECT_UPLOAD_PART_CONCURRENCY : PROXY_UPLOAD_PART_CONCURRENCY,
      Math.max(1, remainingParts.length),
    )

    if (remainingParts.length > 0) {
      await Promise.all(
        Array.from({ length: initialConcurrency }, async (_, workerIndex) => {
          while (!firstError) {
            // If direct upload fell back to server proxy mid-flight, shed extra workers to protect server RAM.
            if (!useDirectUpload && workerIndex >= PROXY_UPLOAD_PART_CONCURRENCY) break
            const idx = cursor
            cursor += 1
            if (idx >= remainingParts.length) break
            const partNumber = remainingParts[idx]

            // Background-prefetch upcoming presigned URLs before running dry so workers never stall.
            if (useDirectUpload && !signPromise) {
              const lookaheadPart = remainingParts[idx + PREFETCH_SIGN_THRESHOLD]
              if (lookaheadPart && !presignedUrls.has(lookaheadPart)) {
                void requestPresignedBatch(lookaheadPart)
              }
            }

            try {
              const partResult = await uploadSinglePart(partNumber)
              completedPartsMap.set(partResult.partNumber, partResult.etag)
              completedBytes += partSizeFor(partResult.partNumber)
              persistCheckpointNow()
              reportProgress('uploading', true)
            } catch (err) {
              if (!firstError) firstError = err
              break
            }
          }
        }),
      )
    }

    if (firstError) throw firstError

    reportProgress('finalizing', true)
    const meta = await awaitMetaWithCap(metaPromise)
    const sortedParts = Array.from(completedPartsMap.entries())
      .map(([partNumber, etag]) => ({ partNumber, etag }))
      .sort((a, b) => a.partNumber - b.partNumber)

    const completeRes = await apiFetch('/api/frameos/materials/multipart/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uploadSessionId,
        parts: sortedParts,
        durationSeconds: meta.durationSeconds,
        width: meta.width,
        height: meta.height,
      }),
      signal: options.signal,
    })
    if (!completeRes.ok) {
      if (completeRes.status === 404) {
        clearResumableCheckpoint(fingerprint)
      }
      throw new Error(await readErrorMessage(completeRes, '合并视频分片失败'))
    }
    const completePayload = await completeRes.json() as { material?: FrameosMaterialItem }
    if (!completePayload.material) {
      throw new Error('视频上传完成但未返回素材信息。')
    }
    clearResumableCheckpoint(fingerprint)
    options.onProgress?.({
      percent: 100,
      uploadedBytes: file.size,
      totalBytes: file.size,
      completedParts: partCount,
      totalParts: partCount,
      mode: useDirectUpload ? 'direct' : 'proxy',
      ...(resumedPartCount > 0 ? { resumedParts: resumedPartCount } : {}),
      phase: 'finalizing',
    })
    return completePayload.material
  } catch (error) {
    const cancelled = isUploadCancelledError(error) || Boolean(options.signal?.aborted)
    if (cancelled) {
      clearResumableCheckpoint(fingerprint)
      bestEffortAbortSession(uploadSessionId)
      throw new UploadCancelledError()
    }
    // Keep checkpoint + live TOS session when >= 1 part succeeded so the user can retry with resume.
    if (fingerprint && completedPartsMap.size > 0) {
      persistCheckpointNow()
    } else {
      clearResumableCheckpoint(fingerprint)
      bestEffortAbortSession(uploadSessionId)
    }
    throw error
  }
}
