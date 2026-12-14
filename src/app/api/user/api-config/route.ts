/**
 * 平台模型目录和用户默认模型偏好。用户无法写入 Provider 或 API 密钥。
 */

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireUserAuth, isErrorResponse } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { getUserConcurrencyPolicy } from '@/lib/config-service'
import { parseModelKeyStrict, type CapabilitySelections, type CapabilityValue } from '@/lib/model-config-contract'
import { resolveBuiltinModelContext, validateCapabilitySelectionsPayload } from '@/lib/model-capabilities/lookup'
import { normalizeUserConcurrencyPolicy } from '@/lib/workflow-concurrency'
import { getPlatformServiceConfigResponse } from '@/lib/platform-services/config'
import {
  isInternalModelViewer,
  listSelectableModelsForViewer,
  resolveSelectableModelKeyForViewer,
  viewerContextFromSession,
} from '@/lib/platform-services/model-selection'
import { findNoriBusinessModel } from '@/lib/nori-model-catalog'

interface ApiConfigPutBody {
  models?: unknown
  providers?: unknown
  defaultModels?: unknown
  capabilityDefaults?: unknown
  workflowConcurrency?: unknown
}

const DEFAULT_MODEL_FIELDS = [
  'analysisModel', 'characterModel', 'locationModel', 'storyboardModel', 'editModel',
  'videoModel', 'audioModel',
] as const
type DefaultModelField = typeof DEFAULT_MODEL_FIELDS[number]
const MODEL_TYPES = { analysisModel: 'llm', characterModel: 'image', locationModel: 'image', storyboardModel: 'image', editModel: 'image', videoModel: 'video', audioModel: 'audio' } as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function validateDefaultModelKey(value: unknown): string {
  const parsed = parseModelKeyStrict(typeof value === 'string' ? value : '')
  if (!parsed) throw new ApiError('INVALID_PARAMS', { code: 'MODEL_KEY_INVALID', message: 'must be provider::modelId' })
  return parsed.modelKey
}

function normalizeDefaults(input: unknown): Record<string, string> {
  if (input === undefined) return {}
  if (!isRecord(input)) throw new ApiError('INVALID_PARAMS', { field: 'defaultModels' })
  const output: Record<string, string> = {}
  for (const field of DEFAULT_MODEL_FIELDS) {
    if (input[field] === undefined) continue
    const parsed = parseModelKeyStrict(typeof input[field] === 'string' ? input[field] : '')
    if (!parsed) throw new ApiError('INVALID_PARAMS', { code: 'MODEL_KEY_INVALID', field: `defaultModels.${field}` })
    output[field] = validateDefaultModelKey(parsed.modelKey)
  }
  return output
}

const WORKSPACE_OWNER_ROLES = new Set(['super_admin', 'admin', 'personal'])

function isWorkspaceOwnerSession(session: {
  user: { id: string; role?: string | null; actorId?: string | null; workspaceOwnerId?: string | null }
}): boolean {
  const actorId = session.user.actorId || session.user.id
  const ownerId = session.user.workspaceOwnerId || session.user.id
  if (actorId !== ownerId) return false
  const role = typeof session.user.role === 'string' ? session.user.role.trim().toLowerCase() : ''
  return !role || WORKSPACE_OWNER_ROLES.has(role)
}

function normalizeConcurrency(input: unknown, maxConcurrency: number) {
  if (input === undefined) return {}
  if (!isRecord(input)) throw new ApiError('INVALID_PARAMS', { field: 'workflowConcurrency' })
  const output: Record<string, number> = {}
  for (const field of ['analysis', 'image', 'video', 'voice'] as const) {
    if (input[field] === undefined) continue
    const val = Number(input[field])
    if (!Number.isInteger(input[field]) || val <= 0 || val > maxConcurrency) {
      throw new ApiError('INVALID_PARAMS', {
        field: `workflowConcurrency.${field}`,
        message: `并发上限必须在 1 至 ${maxConcurrency} 之间（当前账号并发上限为 ${maxConcurrency}）。`,
      })
    }
    output[field] = val
  }
  return output
}

function normalizeCapabilities(input: unknown) {
  if (input === undefined) return undefined
  if (!isRecord(input)) throw new ApiError('INVALID_PARAMS', { field: 'capabilityDefaults' })
  const result: CapabilitySelections = {}
  for (const [modelKey, selection] of Object.entries(input)) {
    if (!isRecord(selection)) throw new ApiError('INVALID_PARAMS', { field: `capabilityDefaults.${modelKey}` })
    const clean: Record<string, CapabilityValue> = {}
    for (const [field, value] of Object.entries(selection)) {
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') throw new ApiError('INVALID_PARAMS', { field: `capabilityDefaults.${modelKey}.${field}` })
      clean[field] = value
    }
    if (Object.keys(clean).length) result[modelKey] = clean
  }
  return result
}

function storedCapabilities(input: string | null | undefined): CapabilitySelections {
  try { return normalizeCapabilities(input ? JSON.parse(input) : {}) || {} } catch { return {} }
}

export const GET = apiHandler(async () => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth
  const actorUserId = auth.session.user.actorId || auth.session.user.id
  const workspaceOwnerId = auth.session.user.workspaceOwnerId || auth.session.user.id
  const isOwner = isWorkspaceOwnerSession(auth.session)
  const pref = await prisma.userPreference.findUnique({ where: { userId: workspaceOwnerId } })
  const actorPolicy = actorUserId === workspaceOwnerId
    ? normalizeUserConcurrencyPolicy(pref)
    : await getUserConcurrencyPolicy(actorUserId)
  const config = getPlatformServiceConfigResponse()
  const viewer = viewerContextFromSession(auth.session)
  const internalViewer = isInternalModelViewer(config, viewer)
  const defaultModels: Record<string, string> = {}
  const available = new Map((['llm', 'image', 'video', 'audio'] as const).flatMap((type) => (
    listSelectableModelsForViewer(config, type, viewer)
  )).map((model) => [model.modelKey, model]))
  for (const field of DEFAULT_MODEL_FIELDS) {
    const stored = parseModelKeyStrict(typeof pref?.[field] === 'string' ? pref[field] : '')
    const fallback = parseModelKeyStrict(config.defaultModels[field as keyof typeof config.defaultModels])
    const resolved = [stored, fallback].map((candidate) => (
      candidate ? resolveSelectableModelKeyForViewer(config, candidate.modelKey, MODEL_TYPES[field] as 'llm' | 'image' | 'video' | 'audio', viewer) : ''
    ))
    const selectedKey = resolved.find((key) => available.get(key)?.type === MODEL_TYPES[field])
    defaultModels[field] = selectedKey || ''
  }
  return NextResponse.json({
    models: [...available.values()].map((model) => ({
      modelKey: model.modelKey,
      modelId: model.modelId,
      name: model.name,
      type: model.type,
      provider: internalViewer
        ? (findNoriBusinessModel(model.modelKey) || model.modelKey.startsWith('nori::') ? 'nori' : model.modelKey.split('::')[0])
        : 'nori',
      enabled: true,
      price: 0,
      priceLabel: '--',
      capabilities: resolveBuiltinModelContext(model.type, model.runtimeModelKey || model.modelKey)?.capabilities,
    })),
    providers: internalViewer
      ? config.providers.map((provider) => ({ id: provider.id, name: provider.name, baseUrl: provider.baseUrl, hasApiKey: provider.hasApiKey }))
      : [],
    defaultModels,
    capabilityDefaults: storedCapabilities(pref?.capabilityDefaults),
    pricingDisplay: {},
    workflowConcurrency: {
      analysis: actorPolicy.analysis,
      image: actorPolicy.image,
      video: actorPolicy.video,
    },
    workflowConcurrencyPolicy: actorPolicy,
    canEditWorkspaceModels: isOwner,
    canEditWorkflowConcurrency: true,
  })
})

export const PUT = apiHandler(async (request: NextRequest) => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth
  const actorUserId = auth.session.user.actorId || auth.session.user.id
  const workspaceOwnerId = auth.session.user.workspaceOwnerId || auth.session.user.id
  const isOwner = isWorkspaceOwnerSession(auth.session)

  let body: ApiConfigPutBody
  try {
    const parsed = await request.json()
    if (!isRecord(parsed)) throw new ApiError('INVALID_PARAMS', { field: 'body' })
    body = parsed as ApiConfigPutBody
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError('INVALID_PARAMS', { field: 'body' })
  }

  if (body.providers !== undefined || body.models !== undefined) {
    throw new ApiError('FORBIDDEN', { message: '平台 API 与模型由管理员统一配置。' })
  }

  const touchesWorkspaceModels = body.defaultModels !== undefined || body.capabilityDefaults !== undefined
  const touchesConcurrency = body.workflowConcurrency !== undefined

  if (!isOwner && touchesWorkspaceModels) {
    throw new ApiError('FORBIDDEN', { message: '仅主账号或个人账号可修改工作区默认模型配置。' })
  }
  if (!isOwner && !touchesConcurrency) {
    throw new ApiError('INVALID_PARAMS', { field: 'workflowConcurrency', message: '子账号仅可修改个人工作流并发配置。' })
  }

  const updateData: Record<string, unknown> = {}

  if (isOwner && touchesWorkspaceModels) {
    const config = getPlatformServiceConfigResponse()
    const viewer = viewerContextFromSession(auth.session)
    const available = new Map((['llm', 'image', 'video', 'audio'] as const).flatMap((type) => (
      listSelectableModelsForViewer(config, type, viewer)
    )).map((model) => [model.modelKey, model]))
    const defaults = normalizeDefaults(body.defaultModels)
    const capabilities = normalizeCapabilities(body.capabilityDefaults)

    for (const [field, modelKey] of Object.entries(defaults)) {
      if (available.get(modelKey)?.type !== MODEL_TYPES[field as DefaultModelField]) {
        throw new ApiError('INVALID_PARAMS', { field: `defaultModels.${field}`, message: '请选择平台已配置的对应类型模型。' })
      }
      updateData[field] = modelKey
    }

    if (capabilities !== undefined) {
      const issues = validateCapabilitySelectionsPayload(capabilities, (modelKey) => {
        const model = available.get(modelKey)
        return model ? resolveBuiltinModelContext(model.type, model.runtimeModelKey || modelKey) : null
      })
      if (issues.length) throw new ApiError('INVALID_PARAMS', { field: issues[0].field, message: issues[0].message })
      updateData.capabilityDefaults = Object.keys(capabilities).length ? JSON.stringify(capabilities) : null
    }
  }

  if (touchesConcurrency) {
    const actorCap = (await getUserConcurrencyPolicy(actorUserId)).cap
    const concurrency = normalizeConcurrency(body.workflowConcurrency, actorCap)
    if (!isOwner && Object.keys(concurrency).length === 0) {
      throw new ApiError('INVALID_PARAMS', { field: 'workflowConcurrency', message: '请至少指定一个工作流并发通道配置。' })
    }
    const concurrencyFields = {
      analysis: 'analysisConcurrency',
      image: 'imageConcurrency',
      video: 'videoConcurrency',
      voice: 'voiceConcurrency',
    } as const
    for (const [field, value] of Object.entries(concurrency)) {
      updateData[concurrencyFields[field as keyof typeof concurrencyFields]] = value
    }
  }

  const targetPreferenceUserId = isOwner ? workspaceOwnerId : actorUserId
  await prisma.userPreference.upsert({
    where: { userId: targetPreferenceUserId },
    update: updateData,
    create: { userId: targetPreferenceUserId, ...updateData },
  })
  return NextResponse.json({ success: true })
})
