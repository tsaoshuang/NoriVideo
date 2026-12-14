import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { ApiError } from '@/lib/api-errors'
import type { AuthSession } from '@/lib/api-auth'
import { getWorkspaceActor, projectReadWhere } from '@/lib/collaboration/access'
import { prisma } from '@/lib/prisma'
import { redis } from '@/lib/redis'
import {
  abortMultipartUpload,
  completeMultipartUpload,
  deleteObject,
  generateUniqueKey,
  getSignedMultipartPartUrl,
  getSignedPutObjectUrl,
  initiateMultipartUpload,
  objectExists,
  supportsDirectMultipartUpload,
  supportsDirectPutUpload,
  supportsMultipartUpload,
  uploadMultipartPart,
} from '@/lib/storage'
import type { MultipartUploadPart } from '@/lib/storage/types'
import { normalizeFrameosAssetCategory } from './material-category'
import { PERSONAL_MATERIAL_PROJECT_ID } from './material-ownership'
import { registerFrameosMaterial } from './material-service'
import { MAX_MATERIAL_TITLE_LENGTH } from './upload-file-policy'

// Up to 2 GB video upload via direct PUT (<= 16 MB) or adaptive multipart (> 16 MB).
export const MAX_MULTIPART_VIDEO_BYTES = 2 * 1024 * 1024 * 1024
export const DIRECT_SINGLE_PUT_MAX_BYTES = 16 * 1024 * 1024
// Volcengine TOS requires non-final parts >= 5 MB.
export const MIN_MULTIPART_PART_SIZE_BYTES = 5 * 1024 * 1024
export const MULTIPART_PART_SIZE_BYTES = 8 * 1024 * 1024
export const MAX_MULTIPART_PART_SIZE_BYTES = 16 * 1024 * 1024
export const MULTIPART_MAX_PARTS = 1000
export const MULTIPART_SESSION_TTL_SECONDS = 6 * 3600
export const MULTIPART_PRESIGN_EXPIRES_SECONDS = 2 * 3600
// Covers all parts up to 2 GB (128 parts @ 16 MB) in one init call, eliminating mid-upload sign pauses.
export const MULTIPART_INITIAL_PRESIGN_BATCH = 256
export const MULTIPART_SIGN_BATCH_LIMIT = 128

export type FrameosVideoUploadMode = 'single_put' | 'multipart'

export function resolveMultipartPartSize(sizeBytes: number): number {
  if (sizeBytes <= 64 * 1024 * 1024) return MIN_MULTIPART_PART_SIZE_BYTES
  if (sizeBytes <= 256 * 1024 * 1024) return MULTIPART_PART_SIZE_BYTES
  return MAX_MULTIPART_PART_SIZE_BYTES
}

const ALLOWED_VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'webm', 'avi', 'mkv'])
const ALLOWED_VIDEO_MIME_BY_EXT: Record<string, string> = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
}

const SESSION_KEY_PREFIX = 'nori:frameos:multipart:v1:'
const memorySessionFallback = new Map<string, { value: MultipartUploadSessionRecord; expiresAt: number }>()

export interface MultipartUploadSessionRecord {
  sessionId: string
  uploadMode?: FrameosVideoUploadMode
  uploadId: string
  storageKey: string
  workspaceOwnerId: string
  actorId: string
  projectId: string
  personalOwnerId: string | null
  ownerName: string | null
  title: string
  assetCategory: string | null
  fileName: string
  contentType: string
  extension: string
  sizeBytes: number
  partSize: number
  partCount: number
  createdAt: string
}

export interface MultipartVideoInitInput {
  fileName: unknown
  contentType?: unknown
  sizeBytes: unknown
  title?: unknown
  projectId?: unknown
  assetCategory?: unknown
}

export interface ValidatedMultipartVideoInit {
  fileName: string
  title: string
  extension: string
  contentType: string
  sizeBytes: number
  partSize: number
  partCount: number
  projectId: string
  assetCategory: string | null
}

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

export function validateMultipartVideoInit(input: MultipartVideoInitInput): ValidatedMultipartVideoInit {
  const rawFileName = cleanText(input.fileName)
  if (!rawFileName) {
    throw new ApiError('INVALID_PARAMS', { message: '缺少视频文件名。' })
  }
  const baseName = path.basename(rawFileName)
  if (!baseName || baseName !== rawFileName || baseName.includes('..') || baseName.includes('/') || baseName.includes('\\')) {
    throw new ApiError('INVALID_PARAMS', { message: '视频文件名包含非法路径字符。' })
  }
  const ext = path.extname(baseName).replace(/^\./, '').toLowerCase()
  if (!ALLOWED_VIDEO_EXTENSIONS.has(ext)) {
    throw new ApiError('INVALID_PARAMS', {
      message: '分片上传仅支持 MP4 / MOV / WEBM / AVI / MKV 视频文件。',
    })
  }
  const rawSize = typeof input.sizeBytes === 'number' ? input.sizeBytes : Number(input.sizeBytes)
  if (!Number.isSafeInteger(rawSize) || rawSize <= 0) {
    throw new ApiError('INVALID_PARAMS', { message: '视频文件大小无效。' })
  }
  if (rawSize > MAX_MULTIPART_VIDEO_BYTES) {
    throw new ApiError('INVALID_PARAMS', { message: '单个视频大小上限为 2GB，请压缩后重试。' })
  }

  const rawContentType = cleanText(input.contentType).toLowerCase()
  const contentType = rawContentType.startsWith('video/')
    ? rawContentType
    : (ALLOWED_VIDEO_MIME_BY_EXT[ext] || 'video/mp4')

  const partSize = resolveMultipartPartSize(rawSize)
  const partCount = Math.ceil(rawSize / partSize)
  if (partCount < 1 || partCount > MULTIPART_MAX_PARTS) {
    throw new ApiError('INVALID_PARAMS', { message: '视频分片数量超出支持上限。' })
  }

  const fallbackTitle = baseName.replace(/\.[^.]+$/, '').replace(/\s+/g, ' ').trim() || '参考视频'
  const title = (cleanText(input.title) || fallbackTitle).slice(0, MAX_MATERIAL_TITLE_LENGTH)
  const projectId = cleanText(input.projectId) || PERSONAL_MATERIAL_PROJECT_ID
  const assetCategory = normalizeFrameosAssetCategory(input.assetCategory)

  return {
    fileName: baseName.slice(0, 200),
    title,
    extension: ext,
    contentType,
    sizeBytes: rawSize,
    partSize,
    partCount,
    projectId,
    assetCategory,
  }
}

async function assertProjectAccess(session: AuthSession, projectId: string): Promise<void> {
  if (projectId === 'global' || projectId === 'global-asset-hub' || projectId === PERSONAL_MATERIAL_PROJECT_ID) return
  const project = await prisma.project.findFirst({
    where: projectReadWhere(session, projectId),
    select: { id: true },
  })
  if (!project) throw new ApiError('NOT_FOUND', { message: '目标项目不存在或无访问权限。' })
}

async function saveUploadSession(record: MultipartUploadSessionRecord): Promise<void> {
  const key = `${SESSION_KEY_PREFIX}${record.sessionId}`
  try {
    await redis.set(key, JSON.stringify(record), 'EX', MULTIPART_SESSION_TTL_SECONDS)
    return
  } catch {
    // Fallback to process-local bounded map if Redis is unavailable in local dev/tests.
  }
  const now = Date.now()
  for (const [entryKey, entry] of memorySessionFallback.entries()) {
    if (entry.expiresAt <= now) memorySessionFallback.delete(entryKey)
  }
  memorySessionFallback.set(record.sessionId, {
    value: record,
    expiresAt: now + MULTIPART_SESSION_TTL_SECONDS * 1000,
  })
}

async function readUploadSession(sessionId: string): Promise<MultipartUploadSessionRecord | null> {
  const normalized = cleanText(sessionId)
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(normalized)) return null
  const key = `${SESSION_KEY_PREFIX}${normalized}`
  try {
    const raw = await redis.get(key)
    if (raw) {
      return JSON.parse(raw) as MultipartUploadSessionRecord
    }
  } catch {
    // Fall through to memory fallback.
  }
  const cached = memorySessionFallback.get(normalized)
  if (!cached) return null
  if (cached.expiresAt <= Date.now()) {
    memorySessionFallback.delete(normalized)
    return null
  }
  return cached.value
}

async function deleteUploadSession(sessionId: string): Promise<void> {
  const normalized = cleanText(sessionId)
  if (!normalized) return
  memorySessionFallback.delete(normalized)
  try {
    await redis.del(`${SESSION_KEY_PREFIX}${normalized}`)
  } catch {
    // Best-effort cleanup.
  }
}

async function requireOwnedUploadSession(
  session: AuthSession,
  uploadSessionId: string,
): Promise<MultipartUploadSessionRecord> {
  const record = await readUploadSession(uploadSessionId)
  if (!record) {
    throw new ApiError('NOT_FOUND', { message: '分片上传会话已过期或不存在，请重新上传。' })
  }
  const actor = getWorkspaceActor(session)
  if (record.actorId !== actor.actorId || record.workspaceOwnerId !== actor.workspaceOwnerId) {
    throw new ApiError('FORBIDDEN', { message: '无权操作该分片上传会话。' })
  }
  return record
}

async function presignPartBatch(
  record: MultipartUploadSessionRecord,
  partNumbers: readonly number[],
): Promise<Record<number, string>> {
  if (!supportsDirectMultipartUpload()) return {}
  const entries = await Promise.all(
    partNumbers.map(async (partNumber) => {
      const url = await getSignedMultipartPartUrl({
        key: record.storageKey,
        uploadId: record.uploadId,
        partNumber,
        expiresInSeconds: MULTIPART_PRESIGN_EXPIRES_SECONDS,
      })
      return [partNumber, url] as const
    }),
  )
  return Object.fromEntries(entries)
}

export async function initFrameosVideoMultipartUpload(
  session: AuthSession,
  input: MultipartVideoInitInput,
) {
  const canSingleDirectPut = supportsDirectPutUpload()
  const canMultipart = supportsMultipartUpload()
  if (!canMultipart && !canSingleDirectPut) {
    throw new ApiError('EXTERNAL_ERROR', { message: '当前存储服务暂不支持分片上传。' })
  }
  const validated = validateMultipartVideoInit(input)
  await assertProjectAccess(session, validated.projectId)

  const actor = getWorkspaceActor(session)
  const personalOwnerId = validated.projectId === PERSONAL_MATERIAL_PROJECT_ID ? actor.actorId : null
  const storageKey = generateUniqueKey(`frameos-video-${session.user.id}`, validated.extension)
  const sessionId = randomUUID().replace(/-/g, '')

  // Small/medium videos (<= 16 MB) on TOS bypass server transcoding & multipart init overhead
  // via a single direct presigned PUT straight from the browser to TOS.
  if (validated.sizeBytes <= DIRECT_SINGLE_PUT_MAX_BYTES && canSingleDirectPut) {
    const presignedPutUrl = await getSignedPutObjectUrl({
      key: storageKey,
      expiresInSeconds: MULTIPART_PRESIGN_EXPIRES_SECONDS,
    })
    const record: MultipartUploadSessionRecord = {
      sessionId,
      uploadMode: 'single_put',
      uploadId: '',
      storageKey,
      workspaceOwnerId: actor.workspaceOwnerId,
      actorId: actor.actorId,
      projectId: validated.projectId,
      personalOwnerId,
      ownerName: session.user.name || null,
      title: validated.title,
      assetCategory: validated.assetCategory,
      fileName: validated.fileName,
      contentType: validated.contentType,
      extension: validated.extension,
      sizeBytes: validated.sizeBytes,
      partSize: validated.sizeBytes,
      partCount: 1,
      createdAt: new Date().toISOString(),
    }
    await saveUploadSession(record)

    return {
      uploadSessionId: sessionId,
      storageKey,
      uploadMode: 'single_put' as const,
      contentType: record.contentType,
      partSize: record.partSize,
      partCount: 1,
      directUploadSupported: true,
      presignedPutUrl,
      presignedPartUrls: {} as Record<number, string>,
    }
  }

  if (!canMultipart) {
    throw new ApiError('EXTERNAL_ERROR', { message: '当前存储服务暂不支持大文件分片上传。' })
  }

  const { uploadId } = await initiateMultipartUpload({
    key: storageKey,
    contentType: validated.contentType,
  })

  const record: MultipartUploadSessionRecord = {
    sessionId,
    uploadMode: 'multipart',
    uploadId,
    storageKey,
    workspaceOwnerId: actor.workspaceOwnerId,
    actorId: actor.actorId,
    projectId: validated.projectId,
    personalOwnerId,
    ownerName: session.user.name || null,
    title: validated.title,
    assetCategory: validated.assetCategory,
    fileName: validated.fileName,
    contentType: validated.contentType,
    extension: validated.extension,
    sizeBytes: validated.sizeBytes,
    partSize: validated.partSize,
    partCount: validated.partCount,
    createdAt: new Date().toISOString(),
  }
  await saveUploadSession(record)

  const directUploadSupported = supportsDirectMultipartUpload()
  const initialCount = Math.min(record.partCount, MULTIPART_INITIAL_PRESIGN_BATCH)
  const initialPartNumbers = Array.from({ length: initialCount }, (_, idx) => idx + 1)
  const presignedPartUrls = directUploadSupported
    ? await presignPartBatch(record, initialPartNumbers)
    : {}

  return {
    uploadSessionId: sessionId,
    storageKey,
    uploadMode: 'multipart' as const,
    contentType: record.contentType,
    partSize: record.partSize,
    partCount: record.partCount,
    directUploadSupported,
    presignedPutUrl: null as string | null,
    presignedPartUrls,
  }
}

export async function signFrameosVideoMultipartParts(
  session: AuthSession,
  input: { uploadSessionId: string; partNumbers: number[] },
) {
  const record = await requireOwnedUploadSession(session, input.uploadSessionId)
  if (record.uploadMode === 'single_put') {
    throw new ApiError('INVALID_PARAMS', { message: '单次直传会话不支持申请分片签名。' })
  }
  if (!Array.isArray(input.partNumbers) || input.partNumbers.length === 0 || input.partNumbers.length > MULTIPART_SIGN_BATCH_LIMIT) {
    throw new ApiError('INVALID_PARAMS', { message: `每次最多申请 ${MULTIPART_SIGN_BATCH_LIMIT} 个分片的直传签名。` })
  }
  const normalizedParts = Array.from(new Set(
    input.partNumbers.map((n) => Math.floor(Number(n))),
  ))
  for (const partNumber of normalizedParts) {
    if (!Number.isFinite(partNumber) || partNumber < 1 || partNumber > record.partCount) {
      throw new ApiError('INVALID_PARAMS', { message: `分片序号 ${partNumber} 超出有效范围（1..${record.partCount}）。` })
    }
  }
  const presignedPartUrls = await presignPartBatch(record, normalizedParts)
  return {
    directUploadSupported: supportsDirectMultipartUpload(),
    presignedPartUrls,
  }
}

export async function uploadFrameosVideoMultipartPart(
  session: AuthSession,
  input: { uploadSessionId: string; partNumber: number; body: Buffer },
) {
  const record = await requireOwnedUploadSession(session, input.uploadSessionId)
  if (record.uploadMode === 'single_put') {
    throw new ApiError('INVALID_PARAMS', { message: '单次直传会话不支持分片代理上传。' })
  }
  const partNumber = Math.floor(Number(input.partNumber))
  if (!Number.isFinite(partNumber) || partNumber < 1 || partNumber > record.partCount) {
    throw new ApiError('INVALID_PARAMS', { message: `分片序号无效（1..${record.partCount}）。` })
  }
  if (!input.body || input.body.byteLength <= 0 || input.body.byteLength > record.partSize + 1024) {
    throw new ApiError('INVALID_PARAMS', { message: '单个分片大小超出允许范围。' })
  }
  const { etag } = await uploadMultipartPart({
    key: record.storageKey,
    uploadId: record.uploadId,
    partNumber,
    body: input.body,
  })
  return { partNumber, etag }
}

export async function completeFrameosVideoMultipartUpload(
  session: AuthSession,
  input: {
    uploadSessionId: string
    parts: MultipartUploadPart[]
    durationSeconds?: number | null
    width?: number | null
    height?: number | null
  },
) {
  const record = await requireOwnedUploadSession(session, input.uploadSessionId)
  const isSinglePut = record.uploadMode === 'single_put'

  if (isSinglePut) {
    const exists = await objectExists(record.storageKey)
    if (!exists) {
      throw new ApiError('INVALID_PARAMS', { message: '视频文件尚未上传完成，请重试。' })
    }
    await deleteUploadSession(record.sessionId)
  } else {
    if (!Array.isArray(input.parts) || input.parts.length !== record.partCount) {
      throw new ApiError('INVALID_PARAMS', {
        message: `分片数量不完整：需要 ${record.partCount} 片，实际收到 ${Array.isArray(input.parts) ? input.parts.length : 0} 片。`,
      })
    }
    const seen = new Set<number>()
    const normalizedParts: MultipartUploadPart[] = []
    for (const raw of input.parts) {
      const partNumber = Math.floor(Number(raw?.partNumber))
      const etag = typeof raw?.etag === 'string' ? raw.etag.trim() : ''
      if (!Number.isFinite(partNumber) || partNumber < 1 || partNumber > record.partCount || seen.has(partNumber) || !etag) {
        throw new ApiError('INVALID_PARAMS', { message: `分片校验失败（partNumber=${raw?.partNumber}）。` })
      }
      seen.add(partNumber)
      normalizedParts.push({ partNumber, etag })
    }

    await completeMultipartUpload({
      key: record.storageKey,
      uploadId: record.uploadId,
      parts: normalizedParts,
    })
    await deleteUploadSession(record.sessionId)
  }

  const durationSeconds = typeof input.durationSeconds === 'number' && Number.isFinite(input.durationSeconds) && input.durationSeconds > 0 && input.durationSeconds <= 14400
    ? Math.round(input.durationSeconds * 100) / 100
    : null
  const width = typeof input.width === 'number' && Number.isFinite(input.width) && input.width > 0 && input.width <= 16384
    ? Math.round(input.width)
    : null
  const height = typeof input.height === 'number' && Number.isFinite(input.height) && input.height > 0 && input.height <= 16384
    ? Math.round(input.height)
    : null

  const material = await registerFrameosMaterial({
    userId: record.workspaceOwnerId,
    personalOwnerId: record.personalOwnerId,
    projectId: record.projectId,
    ownerName: record.ownerName,
    title: record.title,
    type: 'video',
    source: 'upload',
    storageKey: record.storageKey,
    metadata: {
      assetCategory: record.assetCategory,
      originalName: record.fileName,
      mimeType: record.contentType,
      sizeBytes: record.sizeBytes,
      directUpload: true,
      ...(isSinglePut ? { singleDirectUpload: true } : { multipartUpload: true }),
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      ...(durationSeconds !== null ? { durationSeconds } : {}),
    },
  })

  return {
    success: true,
    material: {
      ...material,
      url: material.resultUrl || material.storageKey,
      projectName: record.personalOwnerId ? '个人素材' : record.projectId === 'global' ? '账号素材' : '项目素材',
    },
  }
}

export async function abortFrameosVideoMultipartUpload(
  session: AuthSession,
  uploadSessionId: string,
): Promise<{ success: true }> {
  const record = await requireOwnedUploadSession(session, uploadSessionId)
  if (record.uploadMode === 'single_put') {
    await deleteObject(record.storageKey).catch(() => undefined)
  } else {
    await abortMultipartUpload({
      key: record.storageKey,
      uploadId: record.uploadId,
    }).catch(() => undefined)
  }
  await deleteUploadSession(record.sessionId)
  return { success: true }
}
