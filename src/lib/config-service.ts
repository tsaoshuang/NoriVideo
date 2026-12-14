/**
 * 统一配置服务
 *
 * 所有 API 通过此服务获取模型配置，确保数据源一致性。
 *
 * 优先级：项目配置 > 用户偏好 > null
 */

import { prisma } from '@/lib/prisma'
import {
  type CapabilitySelections,
  type CapabilityValue,
  composeModelKey as composeStrictModelKey,
  parseModelKeyStrict,
} from '@/lib/model-config-contract'
import { findBuiltinCapabilities } from '@/lib/model-capabilities/catalog'
import { normalizeProviderModelId } from '@/lib/model-provider-contract'
import { resolveGenerationOptionsForModel } from '@/lib/model-capabilities/lookup'
import {
  type UserConcurrencyPolicy,
  type WorkflowConcurrencyConfig,
  normalizeUserConcurrencyPolicy,
} from '@/lib/workflow-concurrency'
import { PROJECT_LEVEL, resolveTargetAudiencePrompt } from '@/lib/projects/creation-config'
import type { ProjectStyleReferenceValue } from '@/lib/projects/style-reference-contract'
import { getServiceDefaultModel } from '@/lib/service-config'
import {
  normalizeProjectBusinessModelKey,
  resolveRuntimeModelKey,
} from '@/lib/nori-model-catalog'

export type ParsedModelKey = { provider: string, modelId: string }

/**
 * 解析模型复合 Key（严格模式，仅接受 provider::modelId）
 */
export function parseModelKey(key: string | null | undefined): ParsedModelKey | null {
  const parsed = parseModelKeyStrict(key)
  if (!parsed) return null
  return {
    provider: parsed.provider,
    modelId: parsed.modelId,
  }
}

/**
 * 组合 provider 与 modelId 为标准复合主键。
 */
export function composeModelKey(provider: string, modelId: string): string {
  return composeStrictModelKey(provider, modelId)
}

/**
 * 从复合 Key 中提取真正的 modelId（用于 API 调用）
 */
export function extractModelId(key: string | null | undefined): string | null {
  const parsed = parseModelKey(key)
  return parsed?.modelId || null
}

/**
 * 从模型字段中提取标准 modelKey（provider::modelId）
 */
export function extractModelKey(key: string | null | undefined): string | null {
  const parsed = parseModelKey(key)
  if (!parsed?.provider || !parsed?.modelId) return null
  const provider = parsed.provider === 'dev_ghc_api' || parsed.provider === 'dev_text_llm'
    ? 'ghc'
    : parsed.provider
  return composeModelKey(provider, normalizeProviderModelId(provider, parsed.modelId))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isCapabilityValue(value: unknown): value is CapabilityValue {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
}

function normalizeCapabilitySelections(raw: unknown): CapabilitySelections {
  if (!isRecord(raw)) return {}

  const normalized: CapabilitySelections = {}
  for (const [modelKey, rawSelection] of Object.entries(raw)) {
    if (!isRecord(rawSelection)) continue

    const selection: Record<string, CapabilityValue> = {}
    for (const [field, value] of Object.entries(rawSelection)) {
      if (field === 'aspectRatio') continue
      if (!isCapabilityValue(value)) continue
      selection[field] = value
    }

    if (Object.keys(selection).length > 0) {
      normalized[modelKey] = selection
    }
  }

  return normalized
}

function parseCapabilitySelections(raw: string | null | undefined): CapabilitySelections {
  if (!raw) return {}
  try {
    return normalizeCapabilitySelections(JSON.parse(raw) as unknown)
  } catch {
    return {}
  }
}

export interface ProjectModelConfig {
  analysisModel: string | null
  characterModel: string | null
  locationModel: string | null
  storyboardModel: string | null
  editModel: string | null
  videoModel: string | null
  audioModel: string | null
  projectLevel: string
  projectStyle: string
  targetAudience: string
  targetAudiencePrompt: string
  videoRatio: string | null
  videoResolution: string | null
  episodeDurationMode: string
  episodeDurationValue: number
  targetEpisodeDurationSeconds: number
  artStyle: string | null
  artStylePrompt: string | null
  artStyleReferences: ProjectStyleReferenceValue[]
  capabilityDefaults: CapabilitySelections
  capabilityOverrides: CapabilitySelections
}

export interface UserModelConfig {
  analysisModel: string | null
  characterModel: string | null
  locationModel: string | null
  storyboardModel: string | null
  editModel: string | null
  videoModel: string | null
  audioModel: string | null
  capabilityDefaults: CapabilitySelections
}

export async function getUserConcurrencyPolicy(
  userId: string,
): Promise<UserConcurrencyPolicy> {
  if (typeof prisma.userPreference?.findUnique !== 'function') {
    return normalizeUserConcurrencyPolicy(null)
  }

  const userPref = await prisma.userPreference.findUnique({
    where: { userId },
    select: {
      analysisConcurrency: true,
      imageConcurrency: true,
      videoConcurrency: true,
      voiceConcurrency: true,
      concurrencyCap: true,
    },
  })

  return normalizeUserConcurrencyPolicy(userPref)
}

export async function getUserWorkflowConcurrencyConfig(
  userId: string,
): Promise<WorkflowConcurrencyConfig> {
  const policy = await getUserConcurrencyPolicy(userId)
  return {
    analysis: policy.analysis,
    image: policy.image,
    video: policy.video,
  }
}

/**
 * 获取项目级模型配置
 */
export async function getProjectModelConfig(
  projectId: string,
  userId: string,
): Promise<ProjectModelConfig> {
  const [projectData, userPref] = await Promise.all([
    prisma.novelPromotionProject.findUnique({ where: { projectId } }),
    prisma.userPreference.findUnique({ where: { userId } }),
  ])

  return {
    analysisModel: normalizeProjectBusinessModelKey(projectData?.analysisModel || userPref?.analysisModel || getServiceDefaultModel('analysisModel'), 'llm'),
    characterModel: normalizeProjectBusinessModelKey(projectData?.characterModel || userPref?.characterModel || getServiceDefaultModel('characterModel'), 'image'),
    locationModel: normalizeProjectBusinessModelKey(projectData?.locationModel || userPref?.locationModel || getServiceDefaultModel('locationModel'), 'image'),
    storyboardModel: normalizeProjectBusinessModelKey(projectData?.storyboardModel || userPref?.storyboardModel || getServiceDefaultModel('storyboardModel'), 'image'),
    editModel: normalizeProjectBusinessModelKey(projectData?.editModel || userPref?.editModel || getServiceDefaultModel('editModel'), 'image'),
    videoModel: normalizeProjectBusinessModelKey(projectData?.videoModel || userPref?.videoModel || getServiceDefaultModel('videoModel'), 'video'),
    audioModel: extractModelKey(projectData?.audioModel) || extractModelKey(userPref?.audioModel) || extractModelKey(getServiceDefaultModel('audioModel')) || null,
    projectLevel: projectData?.projectLevel || PROJECT_LEVEL,
    projectStyle: projectData?.projectStyle || 'live-action',
    targetAudience: projectData?.targetAudience || 'zh-platform',
    targetAudiencePrompt: resolveTargetAudiencePrompt(projectData?.targetAudience),
    videoRatio: projectData?.videoRatio || '16:9',
    videoResolution: projectData?.videoResolution || '480p',
    episodeDurationMode: projectData?.episodeDurationMode || 'per-episode',
    episodeDurationValue: projectData?.episodeDurationValue || projectData?.targetEpisodeDurationSeconds || 120,
    targetEpisodeDurationSeconds: projectData?.targetEpisodeDurationSeconds || 120,
    artStyle: projectData?.artStyle || null,
    artStylePrompt: projectData?.artStylePrompt || null,
    artStyleReferences: Array.isArray(projectData?.artStyleReferences)
      ? projectData.artStyleReferences as unknown as ProjectStyleReferenceValue[]
      : [],
    capabilityDefaults: parseCapabilitySelections(userPref?.capabilityDefaults),
    capabilityOverrides: parseCapabilitySelections(projectData?.capabilityOverrides),
  }
}

/**
 * 获取用户级模型配置（无项目时使用）
 */
export async function getUserModelConfig(userId: string): Promise<UserModelConfig> {
  const userPref = await prisma.userPreference.findUnique({
    where: { userId },
  })

  return {
    analysisModel: normalizeProjectBusinessModelKey(userPref?.analysisModel || getServiceDefaultModel('analysisModel'), 'llm'),
    characterModel: normalizeProjectBusinessModelKey(userPref?.characterModel || getServiceDefaultModel('characterModel'), 'image'),
    locationModel: normalizeProjectBusinessModelKey(userPref?.locationModel || getServiceDefaultModel('locationModel'), 'image'),
    storyboardModel: normalizeProjectBusinessModelKey(userPref?.storyboardModel || getServiceDefaultModel('storyboardModel'), 'image'),
    editModel: normalizeProjectBusinessModelKey(userPref?.editModel || getServiceDefaultModel('editModel'), 'image'),
    videoModel: normalizeProjectBusinessModelKey(userPref?.videoModel || getServiceDefaultModel('videoModel'), 'video'),
    audioModel: extractModelKey(userPref?.audioModel) || extractModelKey(getServiceDefaultModel('audioModel')) || null,
    capabilityDefaults: parseCapabilitySelections(userPref?.capabilityDefaults),
  }
}

export function resolveModelCapabilityGenerationOptions(input: {
  modelType: 'llm' | 'image' | 'video' | 'audio'
  modelKey: string
  capabilityDefaults?: CapabilitySelections
  capabilityOverrides?: CapabilitySelections
  runtimeSelections?: Record<string, CapabilityValue>
}): Record<string, CapabilityValue> {
  const runtimeModelKey = resolveRuntimeModelKey(input.modelKey) || input.modelKey
  const parsed = parseModelKeyStrict(runtimeModelKey)
  if (!parsed) {
    throw new Error(`MODEL_KEY_INVALID: ${input.modelKey}`)
  }

  const capabilities = findBuiltinCapabilities(input.modelType, parsed.provider, parsed.modelId)
  const resolved = resolveGenerationOptionsForModel({
    modelType: input.modelType,
    modelKey: input.modelKey,
    capabilities,
    capabilityDefaults: input.capabilityDefaults,
    capabilityOverrides: input.capabilityOverrides,
    runtimeSelections: input.runtimeSelections,
    // Audio mode is required by the audio request contract and supplied as a
    // runtime selection. Duration may be a continuous range rather than an
    // option field, so it must not be auto-treated as a globally required
    // capability (notably for TTS).
    requireAllFields: input.modelType !== 'llm' && input.modelType !== 'audio',
  })

  if (resolved.issues.length > 0) {
    const first = resolved.issues[0]
    throw new Error(`${first.code}: ${first.field} ${first.message}`)
  }

  return resolved.options
}

export async function resolveProjectModelCapabilityGenerationOptions(input: {
  projectId: string
  userId: string
  modelType: 'llm' | 'image' | 'video' | 'audio'
  modelKey: string
  runtimeSelections?: Record<string, CapabilityValue>
}): Promise<Record<string, CapabilityValue>> {
  const config = await getProjectModelConfig(input.projectId, input.userId)
  return resolveModelCapabilityGenerationOptions({
    modelType: input.modelType,
    modelKey: input.modelKey,
    capabilityDefaults: config.capabilityDefaults,
    capabilityOverrides: config.capabilityOverrides,
    runtimeSelections: input.runtimeSelections,
  })
}

/**
 * 检查必需的模型配置是否存在
 */
export function checkRequiredModels(
  config: Partial<ProjectModelConfig | UserModelConfig>,
  requiredFields: (keyof ProjectModelConfig | keyof UserModelConfig)[],
): string[] {
  const missing: string[] = []
  const configValues = config as Record<string, unknown>

  const fieldNames: Record<string, string> = {
    analysisModel: 'AI分析模型',
    characterModel: '角色图像模型',
    locationModel: '场景图像模型',
    storyboardModel: '分镜图像模型',
    editModel: '修图/编辑模型',
    videoModel: '视频模型',
    audioModel: '语音合成模型',
  }

  for (const field of requiredFields) {
    if (!configValues[field]) {
      missing.push(fieldNames[field] || field)
    }
  }

  return missing
}

/**
 * 生成缺失配置的错误消息
 */
export function getMissingConfigError(missingFields: string[]): string {
  if (missingFields.length === 0) return ''
  if (missingFields.length === 1) {
    return `请先在项目设置中配置"${missingFields[0]}"`
  }
  return `请先在项目设置中配置以下模型：${missingFields.join('、')}`
}

/**
 * 为图片类任务统一构建 billingPayload（项目级，async）
 *
 * 生图和修图统一使用严格模式：用户必须已在项目设置中配置好 resolution。
 * resolution 会同时注入到 billingPayload.generationOptions（计费用）
 * 和 task payload（worker 读取后传给 API 的 imageSize 参数）。
 */
function sanitizeBaseImageBillingPayload(basePayload: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = { ...basePayload }
  delete clean.resolution
  delete clean.generationOptions
  delete clean.modelId
  delete clean.model
  delete clean.billingInfo
  delete clean.candidateCount
  return clean
}

export async function buildImageBillingPayload(input: {
  projectId: string
  userId: string
  imageModel: string | null
  basePayload: Record<string, unknown>
}): Promise<Record<string, unknown>> {
  const { projectId, userId, imageModel, basePayload } = input
  const cleanBase = sanitizeBaseImageBillingPayload(basePayload)
  if (!imageModel) return cleanBase

  let capabilityOptions: Record<string, CapabilityValue> = {}
  try {
    capabilityOptions = await resolveProjectModelCapabilityGenerationOptions({
      projectId,
      userId,
      modelType: 'image',
      modelKey: imageModel,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Image model capability not configured'
    throw Object.assign(new Error(message), { code: 'IMAGE_MODEL_CAPABILITY_NOT_CONFIGURED', message })
  }

  return {
    ...cleanBase,
    imageModel,
    ...(Object.keys(capabilityOptions).length > 0 ? { generationOptions: capabilityOptions } : {}),
  }
}

/**
 * 为图片类任务统一构建 billingPayload（用户级，sync）
 *
 * 适用于 asset-hub 等无 projectId 场景，使用已取出的 userModelConfig。
 */
export function buildImageBillingPayloadFromUserConfig(input: {
  userModelConfig: UserModelConfig
  imageModel: string | null
  basePayload: Record<string, unknown>
}): Record<string, unknown> {
  const { userModelConfig, imageModel, basePayload } = input
  const cleanBase = sanitizeBaseImageBillingPayload(basePayload)
  if (!imageModel) return cleanBase

  let capabilityOptions: Record<string, CapabilityValue> = {}
  try {
    capabilityOptions = resolveModelCapabilityGenerationOptions({
      modelType: 'image',
      modelKey: imageModel,
      capabilityDefaults: userModelConfig.capabilityDefaults,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Image model capability not configured'
    throw Object.assign(new Error(message), { code: 'IMAGE_MODEL_CAPABILITY_NOT_CONFIGURED', message })
  }

  return {
    ...cleanBase,
    imageModel,
    ...(Object.keys(capabilityOptions).length > 0 ? { generationOptions: capabilityOptions } : {}),
  }
}
