import path from 'node:path'
import { NextRequest, NextResponse } from 'next/server'
import sharp from 'sharp'
import { ApiError } from '@/lib/api-errors'
import { normalizeUploadedVideo } from '@/lib/media/video-audio'
import { prisma } from '@/lib/prisma'
import { generateUniqueKey, uploadObject } from '@/lib/storage'
import { registerFrameosMaterial, type FrameosMaterialType } from './material-service'
import { probeMediaDurationSeconds } from '@/lib/media/duration-probe'
import { assertSelfContainedGlbV2 } from '@/lib/model3d/glb-validation'
import type { AuthSession } from '@/lib/api-auth'
import { getWorkspaceActor, projectReadWhere } from '@/lib/collaboration/access'
import { normalizeFrameosAssetCategory } from './material-category'
import { PERSONAL_MATERIAL_PROJECT_ID } from './material-ownership'
import { readRequestFormData } from '@/lib/http/request-form-data'
import { isImageUpload, MAX_MATERIAL_FILE_BYTES } from './upload-file-policy'
import {
  UploadPermitAbortError,
  UploadPermitOverflowError,
  UploadPermitPool,
  UploadPermitTimeoutError,
} from './upload-permit'

const MAX_FILE_BYTES = MAX_MATERIAL_FILE_BYTES
// Multipart boundaries and field names add a small amount around the actual
// file. The authoritative file cap is still checked again using File.size.
const MAX_REQUEST_BYTES = MAX_FILE_BYTES + 256 * 1024
const MAX_CONCURRENT_UPLOADS = 2
// A 200MB video can occupy a permit for minutes. Uploads that arrive meanwhile
// wait in a bounded FIFO instead of failing immediately; only genuinely
// saturated bursts get a 429.
const UPLOAD_QUEUE_WAIT_MS = 120_000
const UPLOAD_MAX_QUEUE = 8
export const MAX_IMAGE_PIXELS = 40_000_000

export function assertFrameosImagePixelLimit(width: number, height: number): void {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new ApiError('INVALID_PARAMS', { message: '无法读取这张图片，请更换文件。' })
  }
  if (width * height > MAX_IMAGE_PIXELS) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'IMAGE_PIXELS_EXCEEDED',
      width: Math.round(width),
      height: Math.round(height),
      message: `图片尺寸过大（${Math.round(width)}×${Math.round(height)}），请压缩到 4000 万像素以内再上传。`,
    })
  }
}

const materialUploadPermits = new UploadPermitPool({
  limit: MAX_CONCURRENT_UPLOADS,
  waitMs: UPLOAD_QUEUE_WAIT_MS,
  maxQueue: UPLOAD_MAX_QUEUE,
})

type MaterialUploadSession = AuthSession

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

function isDisabledStorageAccountError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error || '')
  const normalized = message.toLowerCase()
  return normalized.includes('accountdisabled')
    || normalized.includes('account disabled')
    || (normalized.includes('account') && normalized.includes('disabled') && normalized.includes('overdue'))
    || normalized.includes('disabled due to overdue bills')
}

const ALLOWED_AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'm4a', 'ogg', 'aac', 'flac'])
const ALLOWED_VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'webm', 'avi', 'mkv'])
const ALLOWED_IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])

export function detectAudioMagicFormat(buffer: Buffer): { extension: string; contentType: string } | null {
  if (buffer.byteLength < 12) return null
  // Explicitly reject text/XML/SVG/HTML payloads disguised as audio
  const headText = buffer.subarray(0, Math.min(256, buffer.byteLength)).toString('utf8').trimStart().toLowerCase()
  if (headText.startsWith('<svg') || headText.startsWith('<?xml') || headText.startsWith('<!doctype') || headText.startsWith('<html')) {
    return null
  }
  // ID3 tag or MP3/AAC ADTS frame sync
  if (buffer.subarray(0, 3).toString('ascii') === 'ID3') {
    return { extension: 'mp3', contentType: 'audio/mpeg' }
  }
  if (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0) {
    return { extension: 'mp3', contentType: 'audio/mpeg' }
  }
  // RIFF....WAVE
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WAVE') {
    return { extension: 'wav', contentType: 'audio/wav' }
  }
  // OggS
  if (buffer.subarray(0, 4).toString('ascii') === 'OggS') {
    return { extension: 'ogg', contentType: 'audio/ogg' }
  }
  // fLaC
  if (buffer.subarray(0, 4).toString('ascii') === 'fLaC') {
    return { extension: 'flac', contentType: 'audio/flac' }
  }
  // ISO BMFF (M4A / MP4 audio)
  if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    return { extension: 'm4a', contentType: 'audio/mp4' }
  }
  return null
}

function typeFromFile(file: File): FrameosMaterialType | null {
  const ext = path.extname(file.name).replace(/^\./, '').toLowerCase()
  if (ext === 'svg' || file.type === 'image/svg+xml') return null
  if (isImageUpload(file)) return 'image'
  if (file.type.startsWith('video/') || ALLOWED_VIDEO_EXTENSIONS.has(ext)) return 'video'
  if (file.type.startsWith('audio/') || ALLOWED_AUDIO_EXTENSIONS.has(ext)) return 'audio'
  if (file.type === 'model/gltf-binary' || ext === 'glb') return 'model3d'
  return null
}

function extensionForFile(file: File, type: FrameosMaterialType): string {
  if (type === 'model3d') return 'glb'
  const ext = path.extname(file.name).replace(/^\./, '').toLowerCase()
  if (type === 'image') return ALLOWED_IMAGE_EXTENSIONS.has(ext) ? (ext === 'jpeg' ? 'jpg' : ext) : 'jpg'
  if (type === 'video') return ALLOWED_VIDEO_EXTENSIONS.has(ext) ? ext : 'mp4'
  return ALLOWED_AUDIO_EXTENSIONS.has(ext) ? ext : 'mp3'
}

async function assertProjectAccess(session: MaterialUploadSession, projectId: string) {
  if (projectId === 'global' || projectId === 'global-asset-hub' || projectId === PERSONAL_MATERIAL_PROJECT_ID) return
  const project = await prisma.project.findFirst({
    where: projectReadWhere(session, projectId),
    select: { id: true },
  })
  if (!project) throw new ApiError('NOT_FOUND')
}

export function assertUploadContentLength(request: NextRequest) {
  const rawContentLength = request.headers.get('content-length')?.trim()
  if (!rawContentLength || !/^\d+$/.test(rawContentLength)) return
  const contentLength = Number(rawContentLength)
  if (!Number.isSafeInteger(contentLength) || contentLength > MAX_REQUEST_BYTES) {
    throw new ApiError('INVALID_PARAMS', { message: '素材文件大小必须在 200MB 以内。' })
  }
}

/**
 * Validates an uploaded image and normalises it to an upright JPEG, the same
 * way every library image upload is stored.
 */
export async function normalizeFrameosImageUpload(original: Buffer) {
  // 先松开像素上限读元数据，才能把“像素过大”和“文件损坏”区分开，
  // 否则超限图片只会得到一句无法定位问题的“无法读取这张图片”。
  const metadata = await sharp(original, { limitInputPixels: false, sequentialRead: true })
    .metadata()
    .catch(() => null)
  if (!metadata?.width || !metadata.height) {
    throw new ApiError('INVALID_PARAMS', { message: '无法读取这张图片，请更换文件。' })
  }
  assertFrameosImagePixelLimit(metadata.width, metadata.height)
  const body = await sharp(original, {
    limitInputPixels: MAX_IMAGE_PIXELS,
    sequentialRead: true,
  }).rotate().jpeg({ quality: 92, mozjpeg: true }).toBuffer()
  return {
    body,
    width: metadata.width,
    height: metadata.height,
    extension: 'jpg',
    contentType: 'image/jpeg',
  }
}

export async function storeFrameosMaterialObject(
  body: Buffer<ArrayBufferLike>,
  userId: string,
  extension: string,
  contentType: string | undefined,
): Promise<string> {
  const storageKey = generateUniqueKey(`frameos-material-${userId}`, extension)
  try {
    await uploadObject(body, storageKey, undefined, contentType)
  } catch (error) {
    if (isDisabledStorageAccountError(error)) {
      throw new ApiError('EXTERNAL_ERROR', {
        message: '平台素材存储暂不可用，请联系管理员检查对象存储账户状态。',
        storageStatus: 'account_disabled',
      })
    }
    throw error
  }
  return storageKey
}

export async function withMaterialUploadPermit<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try {
    return await materialUploadPermits.run(task, { signal })
  } catch (error) {
    if (error instanceof UploadPermitTimeoutError) {
      throw new ApiError('RATE_LIMIT', {
        message: '当前素材上传任务较多，排队等待超时，请稍后重试。',
        retryAfterSeconds: Math.ceil(error.waitMs / 1000),
      })
    }
    if (error instanceof UploadPermitOverflowError) {
      throw new ApiError('RATE_LIMIT', {
        message: '当前素材上传任务较多，为避免内存过载，请稍后重试。',
        retryAfterSeconds: 10,
      })
    }
    if (error instanceof UploadPermitAbortError) {
      throw new ApiError('NETWORK_ERROR', { message: '上传请求已取消。' })
    }
    throw error
  }
}

async function processFrameosMaterialUpload(
  request: NextRequest,
  session: MaterialUploadSession,
  options: { expectedProjectId?: string; projectAccessVerified?: boolean } = {},
) {
  const form = await readRequestFormData(request, { fileSizeLabel: '200MB' })
  const fileValue = form.get('file')
  const file = fileValue instanceof File ? fileValue : null
  const title = cleanText(form.get('title'))
  const assetCategory = normalizeFrameosAssetCategory(form.get('assetCategory'))
  const requestedProjectId = cleanText(form.get('projectId'))
  if (options.expectedProjectId && requestedProjectId && requestedProjectId !== options.expectedProjectId && requestedProjectId !== PERSONAL_MATERIAL_PROJECT_ID) {
    throw new ApiError('INVALID_PARAMS', { message: '上传素材的项目与当前画布不一致。' })
  }
  const projectId = requestedProjectId || options.expectedProjectId || PERSONAL_MATERIAL_PROJECT_ID

  if (!file || !title) {
    throw new ApiError('INVALID_PARAMS', { message: '请选择文件并填写素材名称。' })
  }
  if (file.size <= 0 || file.size > MAX_FILE_BYTES) {
    throw new ApiError('INVALID_PARAMS', { message: '素材文件大小必须在 200MB 以内。' })
  }
  if (/\.gltf$/i.test(file.name) || (file.type === 'model/gltf+json' && !/\.glb$/i.test(file.name))) {
    throw new ApiError('INVALID_PARAMS', {
      message: '暂不支持 .gltf 多文件模型；它可能依赖外部 .bin 或贴图。请导出并上传自包含的 GLB 2.0 文件。',
    })
  }
  const type = typeFromFile(file)
  if (!type) {
    throw new ApiError('INVALID_PARAMS', { message: '仅支持图片、视频、音频或自包含的 GLB 2.0 模型。' })
  }
  if (!options.projectAccessVerified || projectId !== options.expectedProjectId) {
    await assertProjectAccess(session, projectId)
  }

  const original = Buffer.from(await file.arrayBuffer())
  let body: Buffer<ArrayBufferLike> = original
  let contentType = file.type || undefined
  let width: number | null = null
  let height: number | null = null
  let extension = extensionForFile(file, type)
  const durationSeconds = type === 'audio' || type === 'video'
    ? await probeMediaDurationSeconds(original)
    : null
  if (type === 'model3d') {
    try {
      assertSelfContainedGlbV2(original)
    } catch (error) {
      const reason = error instanceof Error ? error.message : '文件结构无效'
      throw new ApiError('INVALID_PARAMS', {
        message: `无法上传该 3D 模型：${reason}。请使用自包含的 GLB 2.0 文件。`,
      })
    }
    extension = 'glb'
    contentType = 'model/gltf-binary'
  }
  if (type === 'video') {
    try {
      body = await normalizeUploadedVideo(original)
      extension = 'mp4'
      contentType = 'video/mp4'
    } catch (error) {
      throw new ApiError('INVALID_PARAMS', {
        message: error instanceof Error ? error.message : '无法处理该视频，请更换文件后重试。',
      })
    }
  }
  if (type === 'audio') {
    const detectedAudio = detectAudioMagicFormat(original)
    if (!detectedAudio) {
      throw new ApiError('INVALID_PARAMS', {
        message: '音频文件内容无效或格式不受支持，仅支持 MP3、WAV、M4A、OGG、FLAC 等标准音频文件。',
      })
    }
    extension = detectedAudio.extension
    contentType = detectedAudio.contentType
  }
  if (type === 'image') {
    const image = await normalizeFrameosImageUpload(original)
    width = image.width
    height = image.height
    body = image.body
    extension = image.extension
    contentType = image.contentType
  }

  const storageKey = await storeFrameosMaterialObject(body, session.user.id, extension, contentType)
  const actor = getWorkspaceActor(session)
  const personalOwnerId = projectId === PERSONAL_MATERIAL_PROJECT_ID ? actor.actorId : null
  const material = await registerFrameosMaterial({
    userId: actor.workspaceOwnerId,
    personalOwnerId,
    projectId,
    ownerName: session.user.name,
    title,
    type,
    source: 'upload',
    storageKey,
    metadata: {
      assetAuthor: actor.actorId,
      assetCategory,
      originalName: file.name,
      mimeType: contentType || file.type,
      sizeBytes: body.length,
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      ...(durationSeconds !== null ? { durationSeconds } : {}),
    },
  })

  return NextResponse.json({
    success: true,
    material: {
      ...material,
      url: material.resultUrl || material.storageKey,
      projectName: personalOwnerId ? '个人素材' : projectId === 'global' ? '账号素材' : '项目素材',
    },
  })
}

export async function uploadFrameosMaterial(
  request: NextRequest,
  session: MaterialUploadSession,
  options: { expectedProjectId?: string; projectAccessVerified?: boolean } = {},
) {
  // Reject clearly oversized HTTP bodies before request.formData() buffers the
  // multipart payload. A bounded permit then covers parsing, Sharp and upload.
  assertUploadContentLength(request)
  return await withMaterialUploadPermit(async () => {
    return await processFrameosMaterialUpload(request, session, options)
  }, request.signal)
}
