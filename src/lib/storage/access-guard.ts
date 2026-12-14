import { LRUCache } from 'lru-cache'
import { ApiError } from '@/lib/api-errors'
import type { AuthSession } from '@/lib/api-auth'
import { getWorkspaceActor, workspaceUserWhere } from '@/lib/collaboration/access'
import { prisma } from '@/lib/prisma'
import { normalizeKey } from '@/lib/storage/utils'

const HARD_BLOCKED_PREFIXES = [
  'partner-exports/',
  '.multipart/',
  'settings-probe/',
  'mp/releases/',
] as const

const PLATFORM_SHARED_READ_PREFIXES = [
  'platform-assets/support-group-qr/',
] as const

const ALLOWED_MEDIA_ROOT_PREFIXES = [
  'images/',
  'video/',
  'videos/',
  'voice/',
  'audio/',
  'feedback/',
  'workflow-exports/',
  'artifacts/novel-promotion/',
  'canvas-operations/',
  'canvas-playlists/',
  'toolbox-video-superresolved/',
  'folder/',
] as const

const OWNER_DIRECTORY_PREFIXES = [
  'feedback/',
  'workflow-exports/',
  'artifacts/novel-promotion/',
  'canvas-operations/',
  'canvas-playlists/',
  'toolbox-video-superresolved/',
  'videos/',
  'images/global-voice/',
  'images/voices/',
] as const

const EMBEDDED_OWNER_PREFIXES = [
  'images/temp-',
  'images/frameos-material-',
  'images/frameos-video-',
] as const

const ownershipCache = new LRUCache<string, boolean>({
  max: 10_000,
  ttl: 60_000,
})

function safeOwnerSegment(ownerId: string): string {
  return ownerId.replace(/[^a-zA-Z0-9._-]+/g, '-')
}

function matchesOwnerSegment(segment: string, ownerId: string): boolean {
  if (!segment) return false
  return segment === ownerId || segment === safeOwnerSegment(ownerId)
}

function extractProjectScopedPrefixId(key: string): string | null {
  if (key.startsWith('images/voice/custom/')) {
    const rest = key.slice('images/voice/custom/'.length)
    return rest.split('/')[0] || null
  }
  if (key.startsWith('voice/')) {
    const rest = key.slice('voice/'.length)
    const first = rest.split('/')[0] || ''
    return first && rest.includes('/') ? first : null
  }
  return null
}

async function isKeyOwnedByWorkspaceInDb(safeKey: string, workspaceOwnerId: string): Promise<boolean> {
  const cacheKey = `${workspaceOwnerId}:${safeKey}`
  const cached = ownershipCache.get(cacheKey)
  if (cached !== undefined) return cached

  let workspaceUserIds = [workspaceOwnerId]
  if (typeof prisma.user?.findMany === 'function') {
    const users = await prisma.user.findMany({
      where: workspaceUserWhere(workspaceOwnerId),
      select: { id: true },
    })
    if (users.length > 0) {
      workspaceUserIds = users.map((u) => u.id)
    }
  }

  const projectPrefixId = extractProjectScopedPrefixId(safeKey)
  if (projectPrefixId && typeof prisma.project?.findFirst === 'function') {
    const project = await prisma.project.findFirst({
      where: { id: projectPrefixId, userId: workspaceOwnerId },
      select: { id: true },
    })
    if (project) {
      ownershipCache.set(cacheKey, true)
      return true
    }
  }

  const checks: Array<Promise<unknown>> = []
  if (typeof prisma.frameosMaterial?.findFirst === 'function') {
    checks.push(
      prisma.frameosMaterial.findFirst({
        where: { storageKey: safeKey, userId: { in: workspaceUserIds } },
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
  if (typeof prisma.characterAppearance?.findFirst === 'function') {
    checks.push(
      prisma.characterAppearance.findFirst({
        where: {
          character: { novelPromotionProject: { project: { userId: workspaceOwnerId } } },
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
          location: { novelPromotionProject: { project: { userId: workspaceOwnerId } } },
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
          storyboard: { episode: { novelPromotionProject: { project: { userId: workspaceOwnerId } } } },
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
          episode: { novelPromotionProject: { project: { userId: workspaceOwnerId } } },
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
          novelPromotionProject: { project: { userId: workspaceOwnerId } },
          customVoiceUrl: safeKey,
        },
        select: { id: true },
      }),
    )
  }
  if (typeof prisma.videoEnhanceTask?.findFirst === 'function') {
    checks.push(
      prisma.videoEnhanceTask.findFirst({
        where: {
          userId: workspaceOwnerId,
          OR: [
            { storageKey: safeKey },
            { resultStorageKey: safeKey },
            { sourceUrl: safeKey },
            { inputVideoUrl: safeKey },
            { resultVideoUrl: safeKey },
          ],
        },
        select: { id: true },
      }),
    )
  }

  const results = await Promise.all(checks)
  const owned = results.some(Boolean)
  if (owned) {
    ownershipCache.set(cacheKey, true)
  }
  return owned
}

export async function assertAuthorizedStorageKeyForSession(
  rawKey: string,
  session: AuthSession,
): Promise<string> {
  let safeKey: string
  try {
    safeKey = normalizeKey(rawKey)
  } catch {
    throw new ApiError('INVALID_PARAMS', { message: '无效的存储路径。' })
  }
  if (!safeKey) {
    throw new ApiError('INVALID_PARAMS', { message: '无效的存储路径。' })
  }

  const lower = safeKey.toLowerCase()
  if (HARD_BLOCKED_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    throw new ApiError('FORBIDDEN', { message: '不允许通过该接口访问私有或内部存储路径。' })
  }
  if (PLATFORM_SHARED_READ_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return safeKey
  }
  if (lower.startsWith('workflow-exports/') && lower.endsWith('.zip')) {
    throw new ApiError('FORBIDDEN', { message: '导出压缩包请通过专用下载接口获取。' })
  }
  if (!ALLOWED_MEDIA_ROOT_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    throw new ApiError('FORBIDDEN', { message: '不允许访问该存储路径。' })
  }

  const actor = getWorkspaceActor(session)
  const workspaceOwnerId = actor.workspaceOwnerId
  const isSuperAdmin = session.user.role === 'super_admin'

  for (const prefix of OWNER_DIRECTORY_PREFIXES) {
    if (safeKey.startsWith(prefix)) {
      if (isSuperAdmin && prefix === 'feedback/') {
        return safeKey
      }
      const rest = safeKey.slice(prefix.length)
      const ownerSegment = rest.split('/')[0] || ''
      if (!matchesOwnerSegment(ownerSegment, workspaceOwnerId)) {
        throw new ApiError('FORBIDDEN', { message: '无权访问其他工作区的存储资源。' })
      }
      return safeKey
    }
  }

  for (const prefix of EMBEDDED_OWNER_PREFIXES) {
    if (safeKey.startsWith(prefix)) {
      if (isSuperAdmin) return safeKey
      const rest = safeKey.slice(prefix.length)
      if (!rest.startsWith(`${workspaceOwnerId}-`) && !rest.startsWith(`${safeOwnerSegment(workspaceOwnerId)}-`)) {
        throw new ApiError('FORBIDDEN', { message: '无权访问其他工作区的存储资源。' })
      }
      return safeKey
    }
  }

  if (isSuperAdmin) {
    return safeKey
  }

  const owned = await isKeyOwnedByWorkspaceInDb(safeKey, workspaceOwnerId)
  if (!owned) {
    throw new ApiError('FORBIDDEN', { message: '无权访问该存储资源。' })
  }
  return safeKey
}

export async function assertStorageKeyOwnedByWorkspace(
  rawKey: string,
  workspaceOwnerId: string,
  options?: { allowReleasePrefixForWorkId?: string },
): Promise<string> {
  let safeKey: string
  try {
    safeKey = normalizeKey(rawKey)
  } catch {
    throw new ApiError('INVALID_PARAMS', { message: '无效的存储路径。' })
  }
  if (!safeKey) {
    throw new ApiError('INVALID_PARAMS', { message: '无效的存储路径。' })
  }

  const lower = safeKey.toLowerCase()
  if (lower.startsWith('mp/releases/') && options?.allowReleasePrefixForWorkId) {
    const parts = safeKey.split('/')
    const releaseId = parts[2] || ''
    if (releaseId && typeof prisma.storyRelease?.findFirst === 'function') {
      const release = await prisma.storyRelease.findFirst({
        where: { id: releaseId, workId: options.allowReleasePrefixForWorkId },
        select: { id: true },
      })
      if (release) return safeKey
    }
    throw new ApiError('FORBIDDEN', { message: '无权引用其他作品的发布素材。' })
  }

  if (HARD_BLOCKED_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    throw new ApiError('FORBIDDEN', { message: '不允许访问私有或内部存储路径。' })
  }
  if (!ALLOWED_MEDIA_ROOT_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    throw new ApiError('FORBIDDEN', { message: '不允许访问该存储路径。' })
  }

  for (const prefix of OWNER_DIRECTORY_PREFIXES) {
    if (safeKey.startsWith(prefix)) {
      const rest = safeKey.slice(prefix.length)
      const ownerSegment = rest.split('/')[0] || ''
      if (!matchesOwnerSegment(ownerSegment, workspaceOwnerId)) {
        throw new ApiError('FORBIDDEN', { message: '无权访问其他工作区的存储资源。' })
      }
      return safeKey
    }
  }

  for (const prefix of EMBEDDED_OWNER_PREFIXES) {
    if (safeKey.startsWith(prefix)) {
      const rest = safeKey.slice(prefix.length)
      if (!rest.startsWith(`${workspaceOwnerId}-`) && !rest.startsWith(`${safeOwnerSegment(workspaceOwnerId)}-`)) {
        throw new ApiError('FORBIDDEN', { message: '无权访问其他工作区的存储资源。' })
      }
      return safeKey
    }
  }

  const owned = await isKeyOwnedByWorkspaceInDb(safeKey, workspaceOwnerId)
  if (!owned) {
    throw new ApiError('FORBIDDEN', { message: '无权访问该存储资源。' })
  }
  return safeKey
}

export function clearStorageAccessGuardCacheForTests(): void {
  ownershipCache.clear()
}
