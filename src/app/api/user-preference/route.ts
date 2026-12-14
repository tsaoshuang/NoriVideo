import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { requireUserAuth, isErrorResponse } from '@/lib/api-auth'
import { ApiError, apiHandler } from '@/lib/api-errors'
import { isArtStyleValue, isCustomArtStyleValue, parseCustomArtStyles } from '@/lib/constants'
import { normalizeImageGenerationCountPreferences } from '@/lib/image-generation/count'
import { normalizeSemverTag } from '@/lib/update-check'
import { normalizeVideoEnhanceSettings } from '@/lib/video-enhance/settings'
import { parseModelKeyStrict } from '@/lib/model-config-contract'
import { getPlatformServiceConfigResponse } from '@/lib/platform-services/config'
import { resolveSelectableModelKeyForViewer, viewerContextFromSession } from '@/lib/platform-services/model-selection'

const SAFE_USER_PREFERENCE_SELECT = {
  id: true,
  userId: true,
  analysisModel: true,
  characterModel: true,
  locationModel: true,
  storyboardModel: true,
  editModel: true,
  videoModel: true,
  audioModel: true,
  lipSyncModel: true,
  voiceDesignModel: true,
  analysisConcurrency: true,
  imageConcurrency: true,
  videoConcurrency: true,
  videoRatio: true,
  videoResolution: true,
  artStyle: true,
  ttsRate: true,
  imageResolution: true,
  capabilityDefaults: true,
  imageGenerationCounts: true,
  videoEnhanceSettings: true,
  mutedUpdateVersion: true,
  customArtStyles: true,
  createdAt: true,
  updatedAt: true,
} as const

const WORKSPACE_MODEL_FIELD_TYPES = {
  analysisModel: 'llm',
  characterModel: 'image',
  locationModel: 'image',
  storyboardModel: 'image',
  editModel: 'image',
  videoModel: 'video',
  audioModel: 'audio',
  lipSyncModel: 'video',
} as const

type WorkspaceModelField = keyof typeof WORKSPACE_MODEL_FIELD_TYPES

const WORKSPACE_OWNER_ROLES = new Set(['super_admin', 'admin', 'personal'])

function canEditWorkspaceDefaultModels(session: {
  user: { id: string; role?: string | null; actorId?: string | null; workspaceOwnerId?: string | null }
}): boolean {
  const role = typeof session.user.role === 'string' ? session.user.role.trim().toLowerCase() : ''
  if (!WORKSPACE_OWNER_ROLES.has(role)) return false
  if (session.user.actorId && session.user.workspaceOwnerId && session.user.actorId !== session.user.workspaceOwnerId) {
    return false
  }
  return true
}

function validateVideoRatioField(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{1,2}:\d{1,2}$/.test(value.trim())) {
    throw new ApiError('INVALID_PARAMS', { field: 'videoRatio', message: 'videoRatio must be a valid ratio such as 9:16 or 16:9' })
  }
  return value.trim()
}

function validateTtsRateField(value: unknown): string {
  if (typeof value !== 'string' || !/^[+-]?\d{1,3}%$/.test(value.trim())) {
    throw new ApiError('INVALID_PARAMS', { field: 'ttsRate', message: 'ttsRate must be a valid percentage string' })
  }
  return value.trim()
}

function validateArtStyleField(value: unknown): string {
  if (typeof value !== 'string') {
    throw new ApiError('INVALID_PARAMS', {
      code: 'INVALID_ART_STYLE',
      field: 'artStyle',
      message: 'artStyle must be a supported value',
    })
  }
  const artStyle = value.trim()
  if (!isArtStyleValue(artStyle) && !isCustomArtStyleValue(artStyle)) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'INVALID_ART_STYLE',
      field: 'artStyle',
      message: 'artStyle must be a supported value',
    })
  }
  return artStyle
}

function validateCustomArtStyles(value: unknown): string {
  if (typeof value !== 'string') {
    throw new ApiError('INVALID_PARAMS', {
      code: 'INVALID_CUSTOM_ART_STYLES',
      field: 'customArtStyles',
      message: 'customArtStyles must be a JSON string',
    })
  }
  // Validate it parses correctly
  parseCustomArtStyles(value)
  return value
}

function validateImageGenerationCounts(value: unknown): Prisma.InputJsonValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'INVALID_IMAGE_GENERATION_COUNTS',
      field: 'imageGenerationCounts',
      message: 'imageGenerationCounts must be an object',
    })
  }
  return normalizeImageGenerationCountPreferences(value) as Prisma.InputJsonValue
}

function validateVideoEnhanceSettings(value: unknown): Prisma.InputJsonValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'INVALID_VIDEO_ENHANCE_SETTINGS',
      field: 'videoEnhanceSettings',
      message: 'videoEnhanceSettings must be an object',
    })
  }
  return normalizeVideoEnhanceSettings(value) as unknown as Prisma.InputJsonValue
}

function validateMutedUpdateVersion(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string') {
    throw new ApiError('INVALID_PARAMS', {
      code: 'INVALID_MUTED_UPDATE_VERSION',
      field: 'mutedUpdateVersion',
      message: 'mutedUpdateVersion must be a semver string or null',
    })
  }

  try {
    return normalizeSemverTag(value)
  } catch {
    throw new ApiError('INVALID_PARAMS', {
      code: 'INVALID_MUTED_UPDATE_VERSION',
      field: 'mutedUpdateVersion',
      message: 'mutedUpdateVersion must be a semver string or null',
    })
  }
}

// GET - 获取用户偏好配置
export const GET = apiHandler(async () => {
  // 🔐 统一权限验证
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult
  const { session } = authResult

  // 获取或创建用户偏好（严格白名单 select，禁止泄漏任何 API Key 或内部配置列）
  const preference = await prisma.userPreference.upsert({
    where: { userId: session.user.id },
    update: {},
    create: { userId: session.user.id },
    select: SAFE_USER_PREFERENCE_SELECT,
  })

  return NextResponse.json({ preference })
})

// PATCH - 更新用户偏好配置
export const PATCH = apiHandler(async (request: NextRequest) => {
  // 🔐 统一权限验证
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult
  const { session } = authResult

  const body = await request.json()
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError('INVALID_PARAMS')
  }

  // 只允许更新特定字段
  const allowedFields = [
    'analysisModel',
    'characterModel',
    'locationModel',
    'storyboardModel',
    'editModel',
    'videoModel',
    'audioModel',
    'lipSyncModel',
    'videoRatio',
    'artStyle',
    'customArtStyles',
    'imageGenerationCounts',
    'videoEnhanceSettings',
    'mutedUpdateVersion',
    'ttsRate'
  ]

  const touchesWorkspaceModels = Object.keys(WORKSPACE_MODEL_FIELD_TYPES).some(
    (field) => body[field] !== undefined,
  )
  if (touchesWorkspaceModels && !canEditWorkspaceDefaultModels(session)) {
    throw new ApiError('FORBIDDEN', { message: '仅主账号或管理员可修改工作区默认模型配置。' })
  }

  const platformConfig = touchesWorkspaceModels ? getPlatformServiceConfigResponse() : null
  const viewer = touchesWorkspaceModels ? viewerContextFromSession(session) : null

  const updateData: Record<string, unknown> = {}
  for (const field of allowedFields) {
    if (body[field] !== undefined) {
      if (field in WORKSPACE_MODEL_FIELD_TYPES) {
        const rawVal = body[field]
        if (rawVal === null || rawVal === '') {
          updateData[field] = null
          continue
        }
        if (typeof rawVal !== 'string') {
          throw new ApiError('INVALID_PARAMS', { field, message: '模型标识必须为字符串或 null。' })
        }
        const parsed = parseModelKeyStrict(rawVal.trim())
        if (!parsed) {
          throw new ApiError('INVALID_PARAMS', { field, code: 'MODEL_KEY_INVALID', message: '模型标识格式无效。' })
        }
        const expectedType = WORKSPACE_MODEL_FIELD_TYPES[field as WorkspaceModelField]
        const resolved = platformConfig && viewer
          ? resolveSelectableModelKeyForViewer(platformConfig, parsed.modelKey, expectedType, viewer)
          : ''
        if (!resolved) {
          throw new ApiError('INVALID_PARAMS', { field, message: '所选模型当前不可用或类型不匹配。' })
        }
        updateData[field] = resolved
        continue
      }
      if (field === 'videoRatio') {
        updateData[field] = validateVideoRatioField(body[field])
        continue
      }
      if (field === 'ttsRate') {
        updateData[field] = validateTtsRateField(body[field])
        continue
      }
      if (field === 'artStyle') {
        updateData[field] = validateArtStyleField(body[field])
        continue
      }
      if (field === 'customArtStyles') {
        updateData[field] = validateCustomArtStyles(body[field])
        continue
      }
      if (field === 'imageGenerationCounts') {
        updateData[field] = validateImageGenerationCounts(body[field])
        continue
      }
      if (field === 'videoEnhanceSettings') {
        updateData[field] = validateVideoEnhanceSettings(body[field])
        continue
      }
      if (field === 'mutedUpdateVersion') {
        updateData[field] = validateMutedUpdateVersion(body[field])
        continue
      }
      updateData[field] = body[field]
    }
  }

  if (Object.keys(updateData).length === 0) {
    throw new ApiError('INVALID_PARAMS')
  }

  // 更新或创建用户偏好
  const preference = await prisma.userPreference.upsert({
    where: { userId: session.user.id },
    update: updateData,
    create: {
      userId: session.user.id,
      ...updateData
    },
    select: SAFE_USER_PREFERENCE_SELECT,
  })

  return NextResponse.json({ preference })
})
