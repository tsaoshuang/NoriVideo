import { logError as _ulogError } from '@/lib/logging/core'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireProjectAuth, requireProjectAuthLight, isErrorResponse } from '@/lib/api-auth'
import { encodeImageUrls } from '@/lib/contracts/image-urls-contract'
import { resolveMediaRefFromLegacyValue } from '@/lib/media/service'
import { assertOwnedMediaValueForWrite } from '@/lib/media/storage-ownership'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { PRIMARY_APPEARANCE_INDEX, isArtStyleValue, isCustomArtStyleValue, type ArtStyleValue } from '@/lib/constants'
import { resolveTaskLocale } from '@/lib/task/resolve-locale'
import { normalizeImageGenerationCount } from '@/lib/image-generation/count'
import { stringifyCharacterDescriptionsWithFrameOSMetadata } from '@/lib/novel-promotion/character-appearance-frameos-metadata'

function toObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

function normalizeString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeCoverageEpisodes(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  return Array.from(new Set(value
    .map((item) => Number(item))
    .filter((item) => Number.isInteger(item) && item > 0)))
    .sort((left, right) => left - right)
}

// 更新角色信息（名字或介绍）
export const PATCH = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> }
) => {
  const { projectId } = await context.params

  // 🔐 统一权限验证
  const authResult = await requireProjectAuthLight(projectId)
  if (isErrorResponse(authResult)) return authResult

  const body = await request.json()
  const { characterId, name, introduction } = body

  if (!characterId) {
    throw new ApiError('INVALID_PARAMS')
  }

  if (!name && introduction === undefined) {
    throw new ApiError('INVALID_PARAMS')
  }

  // 构建更新数据
  const updateData: { name?: string; introduction?: string } = {}
  if (name) updateData.name = name.trim()
  if (introduction !== undefined) updateData.introduction = introduction.trim()

  const existingCharacter = await prisma.novelPromotionCharacter.findFirst({
    where: {
      id: characterId,
      novelPromotionProject: { projectId }
    },
    select: { id: true }
  })
  if (!existingCharacter) {
    throw new ApiError('NOT_FOUND')
  }

  // 更新角色
  const character = await prisma.novelPromotionCharacter.update({
    where: { id: existingCharacter.id },
    data: updateData
  })

  return NextResponse.json({ success: true, character })
})

// 删除角色（级联删除关联的形象记录）
export const DELETE = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> }
) => {
  const { projectId } = await context.params

  // 🔐 统一权限验证
  const authResult = await requireProjectAuthLight(projectId)
  if (isErrorResponse(authResult)) return authResult

  const { searchParams } = new URL(request.url)
  const characterId = searchParams.get('id')

  if (!characterId) {
    throw new ApiError('INVALID_PARAMS')
  }

  const character = await prisma.novelPromotionCharacter.findFirst({
    where: {
      id: characterId,
      novelPromotionProject: { projectId },
    },
    select: { id: true },
  })
  if (!character) {
    throw new ApiError('NOT_FOUND')
  }

  // 删除角色（CharacterAppearance 会级联删除）
  await prisma.novelPromotionCharacter.delete({
    where: { id: character.id }
  })

  return NextResponse.json({ success: true })
})

// 新增角色
export const POST = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> }
) => {
  const { projectId } = await context.params

  // 🔐 统一权限验证
  const authResult = await requireProjectAuth(projectId)
  if (isErrorResponse(authResult)) return authResult
  const { novelData } = authResult

  const rawBody = await request.json().catch(() => ({}))
  const body = toObject(rawBody)
  const taskLocale = resolveTaskLocale(request, body)
  const bodyMeta = toObject(body.meta)
  const acceptLanguage = request.headers.get('accept-language') || ''
  const name = normalizeString(body.name)
  const description = normalizeString(body.description)
  const introduction = normalizeString(body.introduction) || description
  const role = normalizeString(body.role) || 'supporting'
  const coverageEpisodes = normalizeCoverageEpisodes(body.coverageEpisodes)
  const referenceImageUrl = normalizeString(body.referenceImageUrl)
  const generateFromReference = body.generateFromReference === true
  const uploadDirect = body.uploadDirect === true
  const customDescription = normalizeString(body.customDescription)
  const count = generateFromReference
    ? normalizeImageGenerationCount('reference-to-character', body.count)
    : normalizeImageGenerationCount('character', body.count)
  let artStyle: ArtStyleValue | undefined
  if (Object.prototype.hasOwnProperty.call(body, 'artStyle')) {
    const parsedArtStyle = normalizeString(body.artStyle)
    if (!isArtStyleValue(parsedArtStyle) && !isCustomArtStyleValue(parsedArtStyle)) {
      throw new ApiError('INVALID_PARAMS', {
        code: 'INVALID_ART_STYLE',
        message: 'artStyle must be a supported value',
      })
    }
    artStyle = parsedArtStyle
  }
  const resolvedArtStyle: ArtStyleValue = artStyle ?? 'american-comic'
  const referenceImageUrls = Array.isArray(body.referenceImageUrls)
    ? body.referenceImageUrls.map((item) => normalizeString(item)).filter(Boolean)
    : []

  if (!name) {
    throw new ApiError('INVALID_PARAMS')
  }

  // 🔥 支持多张参考图（最多 5 张），兼容单张旧格式
  let allReferenceImages: string[] = []
  if (referenceImageUrls.length > 0) {
    allReferenceImages = referenceImageUrls.slice(0, 5)
  } else if (referenceImageUrl) {
    allReferenceImages = [referenceImageUrl]
  }

  // 创建角色
  const character = await prisma.novelPromotionCharacter.create({
    data: {
      novelPromotionProjectId: novelData.id,
      name,
      aliases: null,
      introduction: introduction || null,
      profileData: JSON.stringify({
        role,
        description: introduction || description || `${name} 的角色设定`,
        background: introduction || null,
        coverage_episodes: coverageEpisodes,
      }),
    }
  })

  if (uploadDirect && allReferenceImages.length > 0) {
    for (const img of allReferenceImages) {
      await assertOwnedMediaValueForWrite({
        rawValue: img,
        workspaceOwnerId: authResult.session.user.id,
        projectId,
        allowExternalHttps: false,
      })
    }
  }

  // 创建初始形象（独立表）
  const descText = description || `${name} 的角色设定`
  const appearance = await prisma.characterAppearance.create({
    data: {
      characterId: character.id,
      appearanceIndex: PRIMARY_APPEARANCE_INDEX,
      changeReason: '初始形象',
      description: descText,
      descriptions: stringifyCharacterDescriptionsWithFrameOSMetadata([descText], {
        appearance_index: PRIMARY_APPEARANCE_INDEX,
        change_reason: '初始形象',
        label: '初始形象',
        coverage_episodes: coverageEpisodes,
      }),
      imageUrls: encodeImageUrls([]),
      previousImageUrls: encodeImageUrls([])}
  })

  if (uploadDirect && allReferenceImages.length > 0) {
    // Direct upload: resolve each image to MediaObject, store media URLs
    const mediaRefs = await Promise.all(
      allReferenceImages.map((img) => resolveMediaRefFromLegacyValue(img))
    )
    const firstMedia = mediaRefs[0]
    const mediaUrls = mediaRefs.map((ref) => ref?.url || null).filter(Boolean) as string[]
    await prisma.characterAppearance.update({
      where: { id: appearance.id },
      data: {
        imageUrl: firstMedia?.url || null,
        imageUrls: encodeImageUrls(mediaUrls),
      }
    })
  } else if (generateFromReference && allReferenceImages.length > 0) {
    const { getBaseUrl } = await import('@/lib/env')
    const baseUrl = getBaseUrl()
    fetch(`${baseUrl}/api/novel-promotion/${projectId}/reference-to-character`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cookie': request.headers.get('cookie') || '',
        ...(acceptLanguage ? { 'Accept-Language': acceptLanguage } : {})
      },
      body: JSON.stringify({
        referenceImageUrls: allReferenceImages,
        characterName: name,
        characterId: character.id,
        appearanceId: appearance.id,
        count,
        isBackgroundJob: true,
        artStyle: resolvedArtStyle,
        customDescription: customDescription || undefined,  // 🔥 传递自定义描述（文生图模式）
        locale: taskLocale || undefined,
        meta: {
          ...bodyMeta,
          locale: taskLocale || bodyMeta.locale || undefined,
        },
      })
    }).catch(err => {
      _ulogError('[Character API] 参考图后台生成任务触发失败:', err)
    })
  }

  // 返回包含形象的角色数据
  const characterWithAppearances = await prisma.novelPromotionCharacter.findUnique({
    where: { id: character.id },
    include: { appearances: true }
  })

  return NextResponse.json({ success: true, character: characterWithAppearances })
})
