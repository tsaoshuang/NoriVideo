import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireUserAuth, isErrorResponse } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { getPlatformServiceConfigResponse } from '@/lib/platform-services/config'
import {
  customerModelDisplayName,
  isInternalModelViewer,
  listSelectableModelsForViewer,
  providerModelDisplayName,
  resolveModelKeyForViewer,
  type ModelViewerContext,
} from '@/lib/platform-services/model-selection'
import {
  TEAM_MAPPED_MODEL_TYPES,
  isTeamMappedModelType,
  isValidTeamAliasId,
  type SubaccountModelOverride,
  type TeamMappedModelType,
  type TeamModelMappingEntry,
  type TeamSubaccountModelMapping,
} from '@/lib/platform-services/team-model-mappings-contract'
import {
  generateOpaqueTeamAliasId,
  getTeamSubaccountModelMapping,
  saveTeamSubaccountModelMapping,
} from '@/lib/platform-services/team-model-mappings-store'

const MAX_MAPPING_ENTRIES = 120

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function compact(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function assertTeamManager(session: {
  user: {
    id: string
    role?: string | null
    actorId?: string | null
    workspaceOwnerId?: string | null
  }
}): { managerId: string; viewer: ModelViewerContext } {
  const actorId = compact(session.user.actorId || session.user.id)
  const workspaceOwnerId = compact(session.user.workspaceOwnerId || session.user.id)
  if (session.user.role !== 'admin' || !actorId || actorId !== workspaceOwnerId) {
    throw new ApiError('FORBIDDEN', { message: '仅团队管理账号可配置子账号模型映射。' })
  }
  return {
    managerId: actorId,
    viewer: {
      userId: actorId,
      actorId,
      workspaceOwnerId: actorId,
    },
  }
}

async function listManagerSubaccounts(managerId: string) {
  return await prisma.user.findMany({
    where: {
      id: { not: managerId },
      OR: [
        { parentAccountId: managerId },
        { workspaceOwnerId: managerId },
      ],
    },
    orderBy: [{ createdAt: 'asc' }],
    select: {
      id: true,
      name: true,
      role: true,
      roleLabel: true,
      status: true,
    },
  })
}

function buildManagerAvailableModels(viewer: ModelViewerContext) {
  const config = getPlatformServiceConfigResponse()
  const internalViewer = isInternalModelViewer(config, viewer)
  const mapType = (type: TeamMappedModelType) => (
    listSelectableModelsForViewer(config, type, viewer).map((model) => ({
      modelKey: model.modelKey,
      name: model.name,
      type,
    }))
  )
  return {
    modelViewMode: internalViewer ? 'internal' as const : 'customer' as const,
    availableModels: {
      llm: mapType('llm'),
      image: mapType('image'),
      video: mapType('video'),
    },
  }
}

export const GET = apiHandler(async () => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth
  const { managerId, viewer } = assertTeamManager(auth.session)

  const [mapping, subaccounts] = await Promise.all([
    Promise.resolve(getTeamSubaccountModelMapping(managerId)),
    listManagerSubaccounts(managerId),
  ])
  const { modelViewMode, availableModels } = buildManagerAvailableModels(viewer)

  return NextResponse.json({
    mapping,
    modelViewMode,
    availableModels,
    subaccounts: subaccounts.map((item) => ({
      id: item.id,
      username: item.name,
      role: item.role,
      roleLabel: item.roleLabel,
      status: item.status,
    })),
  })
})

export const PUT = apiHandler(async (request: NextRequest) => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth
  const { managerId, viewer } = assertTeamManager(auth.session)

  let body: unknown
  try {
    body = await request.json()
  } catch {
    throw new ApiError('INVALID_PARAMS', { message: '请求体 JSON 格式无效。' })
  }
  if (!isRecord(body)) {
    throw new ApiError('INVALID_PARAMS', { message: '请求参数格式无效。' })
  }

  const config = getPlatformServiceConfigResponse()
  const enabled = body.enabled === true
  const rawEntries = Array.isArray(body.entries) ? body.entries : []
  if (rawEntries.length > MAX_MAPPING_ENTRIES) {
    throw new ApiError('INVALID_PARAMS', { message: `自定义模型映射最多支持 ${MAX_MAPPING_ENTRIES} 条。` })
  }

  const usedAliasIds = new Set<string>()
  const entryTypeByAlias = new Map<string, TeamMappedModelType>()
  const entries: TeamModelMappingEntry[] = []

  for (let index = 0; index < rawEntries.length; index += 1) {
    const raw = rawEntries[index]
    if (!isRecord(raw)) {
      throw new ApiError('INVALID_PARAMS', { message: `第 ${index + 1} 条映射格式无效。` })
    }
    const type = raw.type
    if (!isTeamMappedModelType(type)) {
      throw new ApiError('INVALID_PARAMS', { message: `仅支持文本（llm）、图片（image）、视频（video）三种模型映射。` })
    }
    const displayName = compact(raw.displayName)
    if (!displayName || displayName.length > 64) {
      throw new ApiError('INVALID_PARAMS', { message: `第 ${index + 1} 条映射的展示名称不能为空且不超过 64 个字符。` })
    }
    const requestedTarget = compact(raw.targetModelKey)
    if (!requestedTarget) {
      throw new ApiError('INVALID_PARAMS', { message: `请为「${displayName}」选择底层绑定的可用模型。` })
    }
    const access = resolveModelKeyForViewer(config, requestedTarget, type, viewer)
    if (!access.allowed) {
      throw new ApiError('FORBIDDEN', { message: `「${displayName}」绑定的底层模型不在当前管理账号可用范围内：${access.reason}` })
    }

    let aliasId = compact(raw.aliasId)
    if (!aliasId) {
      do {
        aliasId = generateOpaqueTeamAliasId()
      } while (usedAliasIds.has(aliasId))
    } else if (!isValidTeamAliasId(aliasId)) {
      throw new ApiError('INVALID_PARAMS', { message: `映射标识「${aliasId}」仅支持字母、数字、下划线和短横线（2-64位）。` })
    }
    if (usedAliasIds.has(aliasId)) {
      throw new ApiError('INVALID_PARAMS', { message: `映射标识「${aliasId}」重复，请修改后重试。` })
    }
    usedAliasIds.add(aliasId)
    entryTypeByAlias.set(aliasId, type)
    entries.push({
      aliasId,
      type,
      displayName,
      targetModelKey: access.modelKey,
      enabled: raw.enabled !== false,
      sortOrder: typeof raw.sortOrder === 'number' && Number.isFinite(raw.sortOrder) ? Math.floor(raw.sortOrder) : index,
    })
  }

  const subaccounts = await listManagerSubaccounts(managerId)
  const ownedSubIds = new Set(subaccounts.map((item) => item.id))
  const subaccountOverrides: Record<string, Record<string, SubaccountModelOverride>> = {}

  if (body.subaccountOverrides !== undefined) {
    if (!isRecord(body.subaccountOverrides)) {
      throw new ApiError('INVALID_PARAMS', { message: 'subaccountOverrides 必须为对象。' })
    }
    for (const [rawSubId, rawPerAlias] of Object.entries(body.subaccountOverrides)) {
      const subId = compact(rawSubId)
      if (!ownedSubIds.has(subId)) {
        throw new ApiError('FORBIDDEN', { message: '仅允许为当前团队名下的子账号配置模型覆盖。' })
      }
      if (!isRecord(rawPerAlias)) {
        throw new ApiError('INVALID_PARAMS', { message: `子账号 ${subId} 的覆盖配置格式无效。` })
      }
      const perAlias: Record<string, SubaccountModelOverride> = {}
      for (const [rawAliasId, rawOverride] of Object.entries(rawPerAlias)) {
        const aliasId = compact(rawAliasId)
        const entryType = entryTypeByAlias.get(aliasId)
        if (!entryType || !isRecord(rawOverride)) continue
        const nextOverride: SubaccountModelOverride = {}
        if (typeof rawOverride.enabled === 'boolean') {
          nextOverride.enabled = rawOverride.enabled
        }
        const customDisplayName = compact(rawOverride.displayName)
        if (customDisplayName) {
          if (customDisplayName.length > 64) {
            throw new ApiError('INVALID_PARAMS', { message: `子账号自定义展示名称不能超过 64 个字符。` })
          }
          nextOverride.displayName = customDisplayName
        }
        const customTarget = compact(rawOverride.targetModelKey)
        if (customTarget) {
          const access = resolveModelKeyForViewer(config, customTarget, entryType, viewer)
          if (!access.allowed) {
            throw new ApiError('FORBIDDEN', { message: `子账号覆盖绑定的模型不在当前管理账号可用范围内：${access.reason}` })
          }
          nextOverride.targetModelKey = access.modelKey
        }
        if (Object.keys(nextOverride).length > 0) {
          perAlias[aliasId] = nextOverride
        }
      }
      if (Object.keys(perAlias).length > 0) {
        subaccountOverrides[subId] = perAlias
      }
    }
  }

  const saved: TeamSubaccountModelMapping = saveTeamSubaccountModelMapping(managerId, {
    enabled,
    entries,
    subaccountOverrides,
    updatedAt: null,
    updatedBy: managerId,
  })
  const { modelViewMode, availableModels } = buildManagerAvailableModels(viewer)

  void TEAM_MAPPED_MODEL_TYPES
  return NextResponse.json({
    success: true,
    mapping: saved,
    modelViewMode,
    availableModels,
    subaccounts: subaccounts.map((item) => ({
      id: item.id,
      username: item.name,
      role: item.role,
      roleLabel: item.roleLabel,
      status: item.status,
    })),
  })
})
