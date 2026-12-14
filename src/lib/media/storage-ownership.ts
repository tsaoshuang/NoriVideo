import { createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web'
import { ApiError } from '@/lib/api-errors'
import { prisma } from '@/lib/prisma'
import { assertSafeExternalUrl, safeFetch } from '@/lib/security/safe-fetch'
import { deleteObject, downloadObjectToFile, getObjectBuffer } from '@/lib/storage'
import { normalizeKey } from '@/lib/storage/utils'
import { extractStorageKeyFromLegacyValue, getMediaObjectByPublicId } from '@/lib/media/service'

const OWNER_SCOPED_WRITE_PREFIXES = [
  'images/temp-',
  'images/frameos-material-',
  'images/frameos-video-',
  'images/global-voice/',
  'images/voices/',
  'workflow-exports/',
  'artifacts/novel-promotion/',
  'canvas-operations/',
  'canvas-playlists/',
  'toolbox-video-superresolved/',
  'videos/',
  'feedback/',
] as const

const BLOCKED_PRIVATE_PREFIXES = [
  'partner-exports/',
  '.multipart/',
  'settings-probe/',
  'mp/releases/',
] as const

function safeOwnerSegment(ownerId: string): string {
  return ownerId.replace(/[^a-zA-Z0-9._-]+/g, '-')
}

function keyBelongsToForeignOwnerPrefix(storageKey: string, workspaceOwnerId: string): boolean {
  const safeSeg = safeOwnerSegment(workspaceOwnerId)
  for (const prefix of OWNER_SCOPED_WRITE_PREFIXES) {
    if (!storageKey.startsWith(prefix)) continue
    const rest = storageKey.slice(prefix.length)
    if (prefix.endsWith('/')) {
      const seg = rest.split('/')[0] || ''
      return seg !== workspaceOwnerId && seg !== safeSeg
    }
    return !rest.startsWith(`${workspaceOwnerId}-`) && !rest.startsWith(`${safeSeg}-`)
  }
  return false
}

function keyMatchesOwnPrefix(
  storageKey: string,
  workspaceOwnerId: string,
  projectId?: string,
  panelId?: string,
): boolean {
  const safeSeg = safeOwnerSegment(workspaceOwnerId)
  const ownerMatches = [
    `images/temp-${workspaceOwnerId}-`,
    `images/temp-${safeSeg}-`,
    `images/frameos-material-${workspaceOwnerId}-`,
    `images/frameos-material-${safeSeg}-`,
    `images/frameos-video-${workspaceOwnerId}-`,
    `images/frameos-video-${safeSeg}-`,
    `images/global-voice/${workspaceOwnerId}/`,
    `images/global-voice/${safeSeg}/`,
    `images/voices/${workspaceOwnerId}/`,
    `images/voices/${safeSeg}/`,
    `workflow-exports/${workspaceOwnerId}/`,
    `artifacts/novel-promotion/${workspaceOwnerId}/`,
    `artifacts/novel-promotion/${safeSeg}/`,
    `toolbox-video-superresolved/${workspaceOwnerId}/`,
    `videos/${workspaceOwnerId}/`,
  ]
  if (ownerMatches.some((prefix) => storageKey.startsWith(prefix))) {
    return true
  }
  if (projectId) {
    const projectPrefixes = [
      `images/voice/custom/${projectId}/`,
      `images/toolbox-audio/${projectId}-`,
      `voice/${projectId}/`,
      `images/project-style-${projectId}-`,
    ]
    if (projectPrefixes.some((prefix) => storageKey.startsWith(prefix))) {
      return true
    }
  }
  if (panelId) {
    const panelPrefixes = [
      `images/panel-candidate-${panelId}-`,
      `images/panel-modify-${panelId}-`,
      `images/panel-variant-${panelId}-`,
      `images/panel-${panelId}-`,
      `images/panel-video-${panelId}-`,
      `images/lip-sync-${panelId}-`,
    ]
    if (panelPrefixes.some((prefix) => storageKey.startsWith(prefix))) {
      return true
    }
  }
  return false
}

async function resolveStorageKeyReadOnly(rawValue: string): Promise<string | null> {
  const trimmed = rawValue.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('/m/')) {
    const routePart = trimmed.split('?')[0]?.split('#')[0] || ''
    const publicId = decodeURIComponent(routePart.slice('/m/'.length).replace(/^\/+/, ''))
    if (!publicId) return null
    const media = await getMediaObjectByPublicId(publicId)
    return media?.storageKey || null
  }
  return extractStorageKeyFromLegacyValue(trimmed)
}

async function isStorageKeyOwnedInDb(
  safeKey: string,
  workspaceOwnerId: string,
  projectId?: string,
): Promise<boolean> {
  const checks: Array<Promise<unknown>> = []
  if (typeof prisma.frameosMaterial?.findFirst === 'function') {
    checks.push(
      prisma.frameosMaterial.findFirst({
        where: { userId: workspaceOwnerId, storageKey: safeKey, deletedAt: null },
        select: { id: true },
      }),
    )
  }
  if (typeof prisma.frameosToolboxAsset?.findFirst === 'function') {
    checks.push(
      prisma.frameosToolboxAsset.findFirst({
        where: {
          userId: workspaceOwnerId,
          OR: [{ resultUrl: safeKey }, { resultUrl: { contains: safeKey } }],
        },
        select: { id: true },
      }),
    )
  }
  if (typeof prisma.globalVoice?.findFirst === 'function') {
    checks.push(
      prisma.globalVoice.findFirst({
        where: { userId: workspaceOwnerId, customVoiceUrl: safeKey },
        select: { id: true },
      }),
    )
  }
  if (typeof prisma.globalCharacter?.findFirst === 'function') {
    checks.push(
      prisma.globalCharacter.findFirst({
        where: { userId: workspaceOwnerId, customVoiceUrl: safeKey },
        select: { id: true },
      }),
    )
  }
  if (typeof prisma.globalCharacterAppearance?.findFirst === 'function') {
    checks.push(
      prisma.globalCharacterAppearance.findFirst({
        where: {
          character: { userId: workspaceOwnerId },
          OR: [{ imageUrl: safeKey }, { imageUrls: { contains: safeKey } }],
        },
        select: { id: true },
      }),
    )
  }
  if (typeof prisma.globalLocationImage?.findFirst === 'function') {
    checks.push(
      prisma.globalLocationImage.findFirst({
        where: { location: { userId: workspaceOwnerId }, imageUrl: safeKey },
        select: { id: true },
      }),
    )
  }
  if (projectId) {
    if (typeof prisma.characterAppearance?.findFirst === 'function') {
      checks.push(
        prisma.characterAppearance.findFirst({
          where: {
            character: { novelPromotionProject: { projectId, project: { userId: workspaceOwnerId } } },
            OR: [{ imageUrl: safeKey }, { imageUrls: { contains: safeKey } }],
          },
          select: { id: true },
        }),
      )
    }
    if (typeof prisma.locationImage?.findFirst === 'function') {
      checks.push(
        prisma.locationImage.findFirst({
          where: {
            location: { novelPromotionProject: { projectId, project: { userId: workspaceOwnerId } } },
            imageUrl: safeKey,
          },
          select: { id: true },
        }),
      )
    }
    if (typeof prisma.novelPromotionPanel?.findFirst === 'function') {
      checks.push(
        prisma.novelPromotionPanel.findFirst({
          where: {
            storyboard: {
              episode: { novelPromotionProject: { projectId, project: { userId: workspaceOwnerId } } },
            },
            OR: [
              { imageUrl: safeKey },
              { videoUrl: safeKey },
              { lipSyncVideoUrl: safeKey },
              { candidateImages: { contains: safeKey } },
            ],
          },
          select: { id: true },
        }),
      )
    }
    if (typeof prisma.novelPromotionVoiceLine?.findFirst === 'function') {
      checks.push(
        prisma.novelPromotionVoiceLine.findFirst({
          where: {
            episode: { novelPromotionProject: { projectId, project: { userId: workspaceOwnerId } } },
            audioUrl: safeKey,
          },
          select: { id: true },
        }),
      )
    }
    if (typeof prisma.novelPromotionCharacter?.findFirst === 'function') {
      checks.push(
        prisma.novelPromotionCharacter.findFirst({
          where: {
            novelPromotionProject: { projectId, project: { userId: workspaceOwnerId } },
            customVoiceUrl: safeKey,
          },
          select: { id: true },
        }),
      )
    }
  }
  const results = await Promise.all(checks)
  return results.some(Boolean)
}

export async function assertOwnedMediaValueForWrite(params: {
  rawValue: string
  workspaceOwnerId: string
  projectId?: string
  allowExternalHttps: boolean
}): Promise<{ storageKey: string | null }> {
  const trimmed = params.rawValue.trim()
  if (!trimmed) {
    throw new ApiError('INVALID_PARAMS', { message: '媒体地址不能为空。' })
  }

  const resolvedKey = await resolveStorageKeyReadOnly(trimmed)
  if (resolvedKey) {
    let safeKey: string
    try {
      safeKey = normalizeKey(resolvedKey)
    } catch {
      throw new ApiError('INVALID_PARAMS', { message: '无效的媒体存储路径。' })
    }
    const lower = safeKey.toLowerCase()
    if (BLOCKED_PRIVATE_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
      throw new ApiError('FORBIDDEN', { message: '不允许引用该私有存储路径。' })
    }
    if (keyBelongsToForeignOwnerPrefix(safeKey, params.workspaceOwnerId)) {
      throw new ApiError('FORBIDDEN', { message: '无权引用其他工作区的存储资源。' })
    }
    if (keyMatchesOwnPrefix(safeKey, params.workspaceOwnerId, params.projectId)) {
      return { storageKey: safeKey }
    }
    const owned = await isStorageKeyOwnedInDb(safeKey, params.workspaceOwnerId, params.projectId)
    if (!owned) {
      throw new ApiError('FORBIDDEN', { message: '只能引用当前工作区已上传或已拥有的媒体资源。' })
    }
    return { storageKey: safeKey }
  }

  if (trimmed.startsWith('/')) {
    throw new ApiError('INVALID_PARAMS', { message: '不支持引用未授权的站内相对路径。' })
  }

  if (params.allowExternalHttps && /^https:\/\//i.test(trimmed)) {
    try {
      await assertSafeExternalUrl(trimmed)
      return { storageKey: null }
    } catch {
      throw new ApiError('INVALID_PARAMS', { message: '外部媒体地址不合法或被安全策略拦截。' })
    }
  }

  throw new ApiError('INVALID_PARAMS', { message: '不允许直接绑定外部或未校验的媒体地址。' })
}

export async function safeDeleteStorageObjectIfUnreferenced(params: {
  storageKey: string | null | undefined
  workspaceOwnerId?: string
}): Promise<boolean> {
  if (!params.storageKey) return false
  let safeKey: string
  try {
    safeKey = normalizeKey(params.storageKey)
  } catch {
    return false
  }
  const lower = safeKey.toLowerCase()
  if (BLOCKED_PRIVATE_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return false
  }
  if (params.workspaceOwnerId && keyBelongsToForeignOwnerPrefix(safeKey, params.workspaceOwnerId)) {
    return false
  }

  // Check MediaObject FK counts across all 19 relations if MediaObject exists
  if (typeof prisma.mediaObject?.findUnique === 'function') {
    const media = await prisma.mediaObject.findUnique({
      where: { storageKey: safeKey },
      select: {
        _count: {
          select: {
            characterAppearanceImages: true,
            locationImages: true,
            novelPromotionCharacterVoices: true,
            novelPromotionEpisodeAudios: true,
            novelPromotionPanelImages: true,
            novelPromotionPanelVideos: true,
            novelPromotionPanelLipSyncVideos: true,
            novelPromotionPanelSketchImages: true,
            novelPromotionPanelPreviousImages: true,
            novelPromotionShotImages: true,
            supplementaryPanelImages: true,
            novelPromotionVoiceLineAudios: true,
            voicePresetAudios: true,
            globalCharacterVoices: true,
            globalCharacterAppearanceImages: true,
            globalCharacterAppearancePreviousImgs: true,
            globalLocationImageImages: true,
            globalLocationImagePreviousImages: true,
            globalVoiceCustomVoices: true,
          },
        },
      },
    })
    if (media?._count) {
      const totalFkRefs = Object.values(media._count).reduce((sum, n) => sum + Number(n || 0), 0)
      if (totalFkRefs > 0) return false
    }
  }

  // Also check legacy string/JSON references across workspace tables
  const refChecks: Array<Promise<unknown>> = []
  if (typeof prisma.frameosMaterial?.findFirst === 'function') {
    refChecks.push(prisma.frameosMaterial.findFirst({ where: { storageKey: safeKey }, select: { id: true } }))
  }
  if (typeof prisma.frameosToolboxAsset?.findFirst === 'function') {
    refChecks.push(
      prisma.frameosToolboxAsset.findFirst({
        where: { OR: [{ resultUrl: safeKey }, { resultUrl: { contains: safeKey } }] },
        select: { id: true },
      }),
    )
  }
  if (typeof prisma.globalLocationImage?.findFirst === 'function') {
    refChecks.push(prisma.globalLocationImage.findFirst({ where: { imageUrl: safeKey }, select: { id: true } }))
  }
  if (typeof prisma.locationImage?.findFirst === 'function') {
    refChecks.push(prisma.locationImage.findFirst({ where: { imageUrl: safeKey }, select: { id: true } }))
  }
  if (typeof prisma.globalCharacterAppearance?.findFirst === 'function') {
    refChecks.push(
      prisma.globalCharacterAppearance.findFirst({
        where: { OR: [{ imageUrl: safeKey }, { imageUrls: { contains: safeKey } }] },
        select: { id: true },
      }),
    )
  }
  if (typeof prisma.characterAppearance?.findFirst === 'function') {
    refChecks.push(
      prisma.characterAppearance.findFirst({
        where: { OR: [{ imageUrl: safeKey }, { imageUrls: { contains: safeKey } }] },
        select: { id: true },
      }),
    )
  }
  if (typeof prisma.novelPromotionPanel?.findFirst === 'function') {
    refChecks.push(
      prisma.novelPromotionPanel.findFirst({
        where: {
          OR: [
            { imageUrl: safeKey },
            { videoUrl: safeKey },
            { lipSyncVideoUrl: safeKey },
            { candidateImages: { contains: safeKey } },
          ],
        },
        select: { id: true },
      }),
    )
  }
  if (typeof prisma.novelPromotionVoiceLine?.findFirst === 'function') {
    refChecks.push(prisma.novelPromotionVoiceLine.findFirst({ where: { audioUrl: safeKey }, select: { id: true } }))
  }
  if (typeof prisma.globalVoice?.findFirst === 'function') {
    refChecks.push(prisma.globalVoice.findFirst({ where: { customVoiceUrl: safeKey }, select: { id: true } }))
  }

  const refHits = await Promise.all(refChecks)
  if (refHits.some(Boolean)) return false

  await deleteObject(safeKey)
  return true
}

export async function readOwnedExportMediaBuffer(params: {
  rawUrl: string
  workspaceOwnerId: string
  projectId: string
  panelId?: string
  maxBytes: number
  timeoutMs?: number
  signal?: AbortSignal
}): Promise<Buffer> {
  const trimmed = params.rawUrl.trim()
  if (!trimmed) {
    throw new Error('EMPTY_MEDIA_URL')
  }

  const resolvedKey = await resolveStorageKeyReadOnly(trimmed)
  if (resolvedKey) {
    const safeKey = normalizeKey(resolvedKey)
    const lower = safeKey.toLowerCase()
    if (BLOCKED_PRIVATE_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
      throw new Error('FORBIDDEN_STORAGE_KEY')
    }
    if (keyBelongsToForeignOwnerPrefix(safeKey, params.workspaceOwnerId)) {
      throw new Error('FORBIDDEN_STORAGE_KEY')
    }
    const owned = keyMatchesOwnPrefix(safeKey, params.workspaceOwnerId, params.projectId, params.panelId)
      || await isStorageKeyOwnedInDb(safeKey, params.workspaceOwnerId, params.projectId)
    if (!owned) {
      throw new Error('FORBIDDEN_STORAGE_KEY')
    }
    const buf = await getObjectBuffer(safeKey)
    if (buf.byteLength > params.maxBytes) {
      throw new Error('MEDIA_SIZE_LIMIT_EXCEEDED')
    }
    return buf
  }

  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('UNSUPPORTED_MEDIA_SOURCE')
  }

  const response = await safeFetch(trimmed, {
    signal: params.signal,
    timeoutMs: params.timeoutMs ?? 60_000,
  })
  if (!response.ok) {
    throw new Error(`HTTP_${response.status}`)
  }
  const contentLength = response.headers.get('content-length')
  const parsedLen = contentLength ? Number.parseInt(contentLength, 10) : NaN
  if (Number.isFinite(parsedLen) && parsedLen > params.maxBytes) {
    throw new Error('MEDIA_SIZE_LIMIT_EXCEEDED')
  }
  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer())
    if (buf.byteLength > params.maxBytes) throw new Error('MEDIA_SIZE_LIMIT_EXCEEDED')
    return buf
  }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > params.maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new Error('MEDIA_SIZE_LIMIT_EXCEEDED')
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks)
}

export async function downloadOwnedExportMediaToFile(params: {
  rawUrl: string
  destPath: string
  workspaceOwnerId: string
  projectId: string
  panelId?: string
  maxBytes: number
  timeoutMs?: number
  signal?: AbortSignal
}): Promise<number> {
  const trimmed = params.rawUrl.trim()
  if (!trimmed) {
    throw new Error('EMPTY_MEDIA_URL')
  }

  const resolvedKey = await resolveStorageKeyReadOnly(trimmed)
  if (resolvedKey) {
    const safeKey = normalizeKey(resolvedKey)
    const lower = safeKey.toLowerCase()
    if (BLOCKED_PRIVATE_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
      throw new Error('FORBIDDEN_STORAGE_KEY')
    }
    if (keyBelongsToForeignOwnerPrefix(safeKey, params.workspaceOwnerId)) {
      throw new Error('FORBIDDEN_STORAGE_KEY')
    }
    const owned = keyMatchesOwnPrefix(safeKey, params.workspaceOwnerId, params.projectId, params.panelId)
      || await isStorageKeyOwnedInDb(safeKey, params.workspaceOwnerId, params.projectId)
    if (!owned) {
      throw new Error('FORBIDDEN_STORAGE_KEY')
    }
    await downloadObjectToFile(safeKey, params.destPath)
    const { stat } = await import('node:fs/promises')
    const info = await stat(params.destPath)
    if (info.size > params.maxBytes) {
      throw new Error('MEDIA_SIZE_LIMIT_EXCEEDED')
    }
    return info.size
  }

  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('UNSUPPORTED_MEDIA_SOURCE')
  }

  const response = await safeFetch(trimmed, {
    signal: params.signal,
    timeoutMs: params.timeoutMs ?? 120_000,
  })
  if (!response.ok || !response.body) {
    throw new Error(`HTTP_${response.status}`)
  }
  const contentLength = response.headers.get('content-length')
  const parsedLen = contentLength ? Number.parseInt(contentLength, 10) : NaN
  if (Number.isFinite(parsedLen) && parsedLen > params.maxBytes) {
    throw new Error('MEDIA_SIZE_LIMIT_EXCEEDED')
  }

  let total = 0
  const reader = response.body.getReader()
  const boundedWebStream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read()
      if (done) {
        controller.close()
        return
      }
      total += value.byteLength
      if (total > params.maxBytes) {
        await reader.cancel().catch(() => undefined)
        controller.error(new Error('MEDIA_SIZE_LIMIT_EXCEEDED'))
        return
      }
      controller.enqueue(value)
    },
    async cancel() {
      await reader.cancel().catch(() => undefined)
    },
  })

  await pipeline(
    Readable.fromWeb(boundedWebStream as unknown as NodeWebReadableStream<Uint8Array>),
    createWriteStream(params.destPath),
  )
  return total
}
