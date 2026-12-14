import { parseModelKeyStrict, type UnifiedModelType } from '@/lib/model-config-contract'
import { getServiceLlmConfig, type PlatformModelRouteEntry, type ServiceConfigLlm } from '@/lib/service-config'
import { getAccountActorContext } from '@/lib/account/request-context'
import {
  getActiveTeamMappingForSubaccount,
  parseTeamModelKey,
  resolveEffectiveTeamEntriesForSubaccount,
} from '@/lib/platform-services/team-model-mappings-contract'
import { readTeamModelMappingsStore } from '@/lib/platform-services/team-model-mappings-store'
import { getRawProviderKey } from '@/lib/model-provider-contract'
import { fixedPlatformModels } from '@/lib/platform-services/config'
import { findBuiltinPricingCatalogEntry, type PricingApiType } from '@/lib/model-pricing/catalog'

export const NORI_PROVIDER_ID = 'nori'

export const NORI_MODEL_TIERS = ['mini', 'fast', 'standard', 'pro'] as const
export type NoriModelTier = typeof NORI_MODEL_TIERS[number]

export const NORI_MODEL_TIER_LABELS: Record<NoriModelTier, string> = {
  mini: 'Mini',
  fast: 'Fast',
  standard: '标准',
  pro: 'Pro',
}

export const NORI_BUSINESS_MODELS = [
  {
    key: 'nori::nori-gpt',
    modelId: 'nori-gpt',
    name: 'nori-gpt',
    customerName: 'Nori GPT',
    description: '标准文本与画面描写模型',
    type: 'llm',
    tier: 'standard',
    suggestedRoute: 'openlux::qwen3.8-max',
  },
  {
    key: 'nori::nori-gpt-max',
    modelId: 'nori-gpt-max',
    name: 'nori-gpt-max',
    customerName: 'Nori GPT Max',
    description: '高质量剧本创作与分镜提示词模型',
    type: 'llm',
    tier: 'pro',
    suggestedRoute: 'openlux::claude-sonnet-5',
  },
  {
    key: 'nori::nori-gemini',
    modelId: 'nori-gemini',
    name: 'nori-gemini',
    customerName: 'Nori Gemini',
    description: 'Gemini 3.6 Flash 高性价比多模态文本模型',
    type: 'llm',
    tier: 'fast',
    suggestedRoute: 'openlux::gemini-3.6-flash',
  },
  {
    key: 'nori::nori-deepseek',
    modelId: 'nori-deepseek',
    name: 'nori-deepseek',
    customerName: 'Nori DeepSeek',
    description: 'DeepSeek V4.1 Flash 高性价比文本模型',
    type: 'llm',
    tier: 'fast',
    suggestedRoute: 'openlux::deepseek-v4.1-flash',
  },
  {
    key: 'nori::nori-deepseek-pro',
    modelId: 'nori-deepseek-pro',
    name: 'nori-deepseek-pro',
    customerName: 'Nori DeepSeek Pro',
    description: 'DeepSeek V4 Pro 深度推理与长文本创作模型',
    type: 'llm',
    tier: 'pro',
    suggestedRoute: 'openlux::deepseek-v4-pro',
  },
  {
    key: 'nori::nori-kimi',
    modelId: 'nori-kimi',
    name: 'nori-kimi',
    customerName: 'Nori Kimi',
    description: 'Kimi K2.6 长上下文中文写作与画面描写模型',
    type: 'llm',
    tier: 'standard',
    suggestedRoute: 'openlux::kimi-k2.6',
  },
  {
    key: 'nori::gpt-5.6-luna',
    modelId: 'gpt-5.6-luna',
    name: 'gpt-5.6-luna',
    customerName: 'GPT-5.6 Luna',
    description: 'GPT-5.6 轻量高性价比文本与多模态模型',
    type: 'llm',
    tier: 'mini',
    suggestedRoute: 'openlux::gpt-5.6-luna',
  },
  {
    key: 'nori::gpt-5.6-terra',
    modelId: 'gpt-5.6-terra',
    name: 'gpt-5.6-terra',
    customerName: 'GPT-5.6 Terra',
    description: 'GPT-5.6 标准均衡文本与多模态理解模型',
    type: 'llm',
    tier: 'standard',
    suggestedRoute: 'openlux::gpt-5.6-terra',
  },
  {
    key: 'nori::gpt-5.6-sol',
    modelId: 'gpt-5.6-sol',
    name: 'gpt-5.6-sol',
    customerName: 'GPT-5.6 Sol',
    description: 'GPT-5.6 旗舰长文本与复杂剧情推理模型',
    type: 'llm',
    tier: 'pro',
    suggestedRoute: 'openlux::gpt-5.6-sol',
  },
  {
    key: 'nori::gpt-6-luna',
    modelId: 'gpt-6-luna',
    name: 'gpt-6-luna',
    customerName: 'GPT-6 Luna',
    description: 'GPT-6 极速低成本文本与分镜处理模型',
    type: 'llm',
    tier: 'fast',
    suggestedRoute: 'openlux::gpt-6-luna',
  },
  {
    key: 'nori::gpt-6-sol',
    modelId: 'gpt-6-sol',
    name: 'gpt-6-sol',
    customerName: 'GPT-6 Sol',
    description: 'GPT-6 标准多模态文本与剧本创作模型',
    type: 'llm',
    tier: 'standard',
    suggestedRoute: 'openlux::gpt-6-sol',
  },
  {
    key: 'nori::gpt-6.1-terra',
    modelId: 'gpt-6.1-terra',
    name: 'gpt-6.1-terra',
    customerName: 'GPT-6.1 Terra',
    description: 'GPT-6.1 快速均衡文本与多模态理解模型',
    type: 'llm',
    tier: 'fast',
    suggestedRoute: 'openlux::gpt-6.1-terra',
  },
  {
    key: 'nori::gpt-6.1-sol',
    modelId: 'gpt-6.1-sol',
    name: 'gpt-6.1-sol',
    customerName: 'GPT-6.1 Sol',
    description: 'GPT-6.1 标准增强文本与分镜提示词模型',
    type: 'llm',
    tier: 'standard',
    suggestedRoute: 'openlux::gpt-6.1-sol',
  },
  {
    key: 'nori::gpt-6.2-sol',
    modelId: 'gpt-6.2-sol',
    name: 'gpt-6.2-sol',
    customerName: 'GPT-6.2 Sol',
    description: 'GPT-6.2 新一代标准多模态文本创作模型',
    type: 'llm',
    tier: 'standard',
    suggestedRoute: 'openlux::gpt-6.2-sol',
  },
  {
    key: 'nori::doubao-seed-2-1-pro',
    modelId: 'doubao-seed-2-1-pro',
    name: 'doubao-seed-2-1-pro',
    customerName: '豆包 Seed 2.1 Pro（视频理解）',
    description: '火山方舟 S1 视频理解专用模型（配置价格与启停，不进文本对话下拉）',
    type: 'llm',
    tier: 'pro',
    suggestedRoute: 'ark::doubao-seed-2-1-pro-260628',
  },
  {
    key: 'nori::nori-image-2',
    modelId: 'nori-image-2',
    name: 'nori-image-2',
    customerName: 'GPT Image 2',
    description: 'OpenLux 按次计费最省渠道（Gpt-Image-1 优先级最低价）',
    type: 'image',
    tier: 'mini',
    suggestedRoute: 'openlux::gpt-image-2-c',
  },
  {
    key: 'nori::nori-image-mini',
    modelId: 'nori-image-mini',
    name: 'nori-image-mini',
    customerName: 'GPT Image 2.5 Mini',
    description: '低成本草图与批量试验',
    type: 'image',
    tier: 'mini',
    suggestedRoute: 'openlux::gpt-image-2.5-flare',
  },
  {
    key: 'nori::nori-image-fast',
    modelId: 'nori-image-fast',
    name: 'nori-image-fast',
    customerName: 'GPT Image 2.5 Fast',
    description: '快速预览与提示词调试',
    type: 'image',
    tier: 'fast',
    suggestedRoute: 'openlux::gpt-image-2.5-flare',
  },
  {
    key: 'nori::nori-image',
    modelId: 'nori-image',
    name: 'nori-image',
    customerName: 'GPT Image 2.5',
    description: '标准图片模型',
    type: 'image',
    tier: 'standard',
    suggestedRoute: 'openlux::gpt-image-2.6-sunburst-c',
  },
  {
    key: 'nori::nori-image-pro',
    modelId: 'nori-image-pro',
    name: 'nori-image-pro',
    customerName: 'GPT Image 2.5 Pro',
    description: '高质量图片模型',
    type: 'image',
    tier: 'pro',
    suggestedRoute: 'openlux::gpt-image-2.6-sunburst-c',
  },
  {
    key: 'nori::nori-image-2.6',
    modelId: 'nori-image-2.6',
    name: 'nori-image-2.6',
    customerName: 'GPT Image 2.6',
    description: '新一代标准图片模型',
    type: 'image',
    tier: 'standard',
    suggestedRoute: 'openlux::gpt-image-2.6-flare-c',
  },
  {
    key: 'nori::nori-image-2.6-pro',
    modelId: 'nori-image-2.6-pro',
    name: 'nori-image-2.6-pro',
    customerName: 'GPT Image 2.6 Pro',
    description: '新一代高质量图片模型',
    type: 'image',
    tier: 'pro',
    suggestedRoute: 'openlux::gpt-image-2.6-sunburst-c',
  },
  {
    key: 'nori::norivideo2.5',
    modelId: 'norivideo2.5',
    name: 'LanMiaoTV 2.5',
    customerName: 'Seedance 2.5',
    description: 'Seedance 2.5 高质量视频（最长 30 秒，多模态参考）',
    type: 'video',
    tier: 'pro',
    suggestedRoute: 'kuaizi::doubao-seedance-2-5-260628',
  },
  {
    key: 'nori::norivideo2.5-intl',
    modelId: 'norivideo2.5-intl',
    name: 'Seedance 2.5 国际版',
    customerName: 'Seedance 2.5 国际版',
    description: 'Seedance 2.5 国际版高质量视频（最长 30 秒，多模态参考）',
    type: 'video',
    tier: 'pro',
    suggestedRoute: 'kuaizi::doubao-seedance-2-5-260628-intl',
  },
  {
    key: 'nori::seedance2.5-flash',
    modelId: 'seedance2.5-flash',
    name: 'seedance2.5-flash',
    customerName: 'Seedance 2.5 Flash',
    description: 'Seedance 2.5 轻量版（最长 30 秒，多模态参考，高性价比）',
    type: 'video',
    tier: 'fast',
    suggestedRoute: 'bopbop::seedance2.5-flash',
  },
  {
    key: 'nori::happywan',
    modelId: 'happywan',
    name: 'happywan',
    customerName: 'HappyWan 全能',
    description: 'HappyWan 全能视频生成（4–45 秒，480p/720p/1080p，支持图/视频/音频参考）',
    type: 'video',
    tier: 'pro',
    suggestedRoute: 'bopbop::happywan',
  },
  {
    key: 'nori::happywan-prime',
    modelId: 'happywan-prime',
    name: 'happywan-prime',
    customerName: 'HappyWan Prime',
    description: 'HappyWan Prime 高质量音画同步视频生成（2–45 秒，480p/720p/1080p，支持首尾帧与多图/视频/音频参考）',
    type: 'video',
    tier: 'pro',
    suggestedRoute: 'bytestream::Happywan-prime',
  },
  {
    key: 'nori::happywan-nv',
    modelId: 'happywan-nv',
    name: 'happywan-nv',
    customerName: 'HappyWan 仅文生',
    description: 'HappyWan 无视频参考版（4–45 秒，480p/720p/1080p，支持图/音频参考）',
    type: 'video',
    tier: 'fast',
    suggestedRoute: 'bopbop::happywan-nv',
  },
  {
    key: 'nori::happywan-fixed-nv',
    modelId: 'happywan-fixed-nv',
    name: 'happywan-fixed-nv',
    customerName: 'HappyWan 仅文生按条',
    description: 'HappyWan 按条固定计费版（4–45 秒同价，支持图/音频参考，不支持视频参考）',
    type: 'video',
    tier: 'standard',
    suggestedRoute: 'bopbop::happywan-fixed-nv',
  },
  {
    key: 'nori::seedance2.0-mini',
    modelId: 'seedance2.0-mini',
    name: 'seedance2.0-mini',
    customerName: 'Seedance 2.0 Mini',
    description: '低成本预演，适合快速验证镜头',
    type: 'video',
    tier: 'mini',
    suggestedRoute: 'kuaizi::doubao-seedance-2-0-mini-260615',
  },
  {
    key: 'nori::seedance2.0-fast',
    modelId: 'seedance2.0-fast',
    name: 'seedance2.0-fast',
    customerName: 'Seedance 2.0 Fast',
    description: '快速生成，适合镜头迭代',
    type: 'video',
    tier: 'fast',
    suggestedRoute: 'kuaizi::doubao-seedance-2-0-fast-260128',
  },
  {
    key: 'nori::seedance2.0',
    modelId: 'seedance2.0',
    name: 'seedance2.0-pro',
    customerName: 'Seedance 2.0',
    description: '正式成片与高质量交付',
    type: 'video',
    tier: 'pro',
    suggestedRoute: 'kuaizi::doubao-seedance-2-0-260128',
  },
  {
    key: 'nori::wan3.0',
    modelId: 'wan3.0',
    name: 'wan3.0',
    customerName: 'Wan 3.0',
    description: 'Wan 3.0 音画同步视频生成（支持 2–30 秒、首尾帧与多图/视频/音频参考）',
    type: 'video',
    tier: 'standard',
    suggestedRoute: 'topenrouter::wan3.0-video',
  },
  {
    key: 'nori::wan3.0-prime',
    modelId: 'wan3.0-prime',
    name: 'wan3.0-prime',
    customerName: 'Wan 3.0 Prime',
    description: 'Wan 3.0 Prime 高质量音画同步视频生成（支持 2–30 秒与多模态参考）',
    type: 'video',
    tier: 'pro',
    suggestedRoute: 'topenrouter::wan3.0-video-prime',
  },
  {
    key: 'nori::nori-audio',
    modelId: 'nori-audio',
    name: 'nori-audio',
    customerName: 'Nori Audio',
    description: '语音合成模型',
    type: 'audio',
    tier: 'standard',
    suggestedRoute: 'kuaizi::speech-2.8-hd',
  },
  {
    key: 'nori::nori-music',
    modelId: 'nori-music',
    name: 'nori-music',
    customerName: 'Nori Music',
    description: '音乐生成模型',
    type: 'audio',
    tier: 'standard',
    suggestedRoute: '',
  },
  {
    key: 'nori::nori-sfx',
    modelId: 'nori-sfx',
    name: 'nori-sfx',
    customerName: 'Nori SFX',
    description: '音效生成模型',
    type: 'audio',
    tier: 'standard',
    suggestedRoute: '',
  },
] as const satisfies ReadonlyArray<{
  key: string
  modelId: string
  name: string
  customerName: string
  description: string
  type: Extract<UnifiedModelType, 'llm' | 'image' | 'video' | 'audio'>
  tier: NoriModelTier
  suggestedRoute: string
}>

export type NoriBusinessModel = typeof NORI_BUSINESS_MODELS[number]
export type NoriBusinessModelKey = NoriBusinessModel['key']
export type NoriBusinessModelType = NoriBusinessModel['type']

export const NORI_DEFAULT_MODEL_KEYS = {
  llm: 'nori::nori-gemini',
  image: 'nori::nori-image-fast',
  video: 'nori::wan3.0',
  audio: 'nori::nori-audio',
} as const satisfies Record<NoriBusinessModelType, NoriBusinessModelKey>

const CATALOG_BY_KEY = new Map<string, NoriBusinessModel>(
  NORI_BUSINESS_MODELS.map((model) => [model.key, model]),
)

function compact(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function findNoriBusinessModel(modelKey: string | null | undefined): NoriBusinessModel | null {
  return CATALOG_BY_KEY.get(compact(modelKey)) || null
}

export function isNoriBusinessModelKey(modelKey: string | null | undefined): modelKey is NoriBusinessModelKey {
  return Boolean(findNoriBusinessModel(modelKey))
}

export function listNoriBusinessModels(type?: NoriBusinessModelType): NoriBusinessModel[] {
  return NORI_BUSINESS_MODELS
    .filter((model) => !type || model.type === type)
    .map((model) => ({ ...model }))
}

/**
 * Returns the administrator-controlled provider model behind a stable Nori model key.
 * Suggested routes keep existing installations working until their first admin save.
 */
export type NoriModelRouteViewer = {
  userId?: string | null
  actorId?: string | null
  workspaceOwnerId?: string | null
}

export function findCatalogRouteEntry(
  modelKey: string | null | undefined,
  llmConfig?: ServiceConfigLlm | null,
): PlatformModelRouteEntry | null {
  const key = compact(modelKey)
  if (!key) return null
  const llm = llmConfig === undefined ? getServiceLlmConfig() : llmConfig
  if (Array.isArray(llm?.catalogRoutes) && llm.catalogRoutes.length > 0) {
    const hit = llm.catalogRoutes.find((route) => route.key === key)
    if (hit) return hit
  }
  return null
}

export function isNoriCatalogRouteKey(
  modelKey: string | null | undefined,
  llmConfig?: ServiceConfigLlm | null,
): boolean {
  return Boolean(findCatalogRouteEntry(modelKey, llmConfig) || findNoriBusinessModel(modelKey))
}

export function resolveNoriModelDisplayName(
  modelKey: string | null | undefined,
  viewer?: NoriModelRouteViewer | null,
  llmConfig?: ServiceConfigLlm | null,
): string | null {
  const key = compact(modelKey)
  if (!key) return null
  const llm = llmConfig === undefined ? getServiceLlmConfig() : llmConfig
  const activeViewer: NoriModelRouteViewer | null | undefined = viewer === undefined ? getAccountActorContext() : viewer
  const customerOverrides = llm?.customerRouteOverrides
  if (activeViewer && customerOverrides) {
    const actorId = compact(activeViewer.actorId || activeViewer.userId)
    const actorName = actorId ? compact(customerOverrides[actorId]?.[key]?.displayName) : ''
    if (actorName) return actorName
    const ownerId = compact(activeViewer.workspaceOwnerId)
    const ownerName = ownerId ? compact(customerOverrides[ownerId]?.[key]?.displayName) : ''
    if (ownerName) return ownerName
  }
  const routeEntry = findCatalogRouteEntry(key, llm)
  if (routeEntry?.displayName) return routeEntry.displayName
  const businessModel = findNoriBusinessModel(key)
  if (businessModel) return businessModel.customerName
  return null
}

export function resolveNoriModelRoute(
  modelKey: string | null | undefined,
  viewer?: NoriModelRouteViewer | null,
): string | null {
  const key = compact(modelKey)
  if (!key) return null
  const llmConfig = getServiceLlmConfig()
  const catalogRoute = findCatalogRouteEntry(key, llmConfig)
  const businessModel = findNoriBusinessModel(key)
  if (!catalogRoute && !businessModel) return null
  const routeType: NoriBusinessModelType = catalogRoute?.type || businessModel!.type
  const modelId = businessModel?.modelId || key.split('::').slice(1).join('::')

  const activeViewer: NoriModelRouteViewer | null | undefined = viewer === undefined ? getAccountActorContext() : viewer
  let overridden = ''
  if (activeViewer) {
    const actorId = compact(activeViewer.actorId || activeViewer.userId)
    const workspaceOwnerId = compact(activeViewer.workspaceOwnerId)
    const v2Overrides = llmConfig?.customerRouteOverrides
    if (v2Overrides) {
      if (actorId && v2Overrides[actorId]?.[key]?.targetModelKey) {
        overridden = compact(v2Overrides[actorId][key].targetModelKey)
      }
      if (!overridden && workspaceOwnerId && v2Overrides[workspaceOwnerId]?.[key]?.targetModelKey) {
        overridden = compact(v2Overrides[workspaceOwnerId][key].targetModelKey)
      }
    }
    const legacyRoutingOverrides = llmConfig?.customerModelRoutingOverrides
    if (!overridden && legacyRoutingOverrides) {
      if (actorId && legacyRoutingOverrides[actorId] && Object.hasOwn(legacyRoutingOverrides[actorId], key)) {
        overridden = compact(legacyRoutingOverrides[actorId][key])
      }
      if (!overridden && workspaceOwnerId && legacyRoutingOverrides[workspaceOwnerId] && Object.hasOwn(legacyRoutingOverrides[workspaceOwnerId], key)) {
        overridden = compact(legacyRoutingOverrides[workspaceOwnerId][key])
      }
    }
  }

  // Images run on OpenLux or BopBop; chat LLM runs on OpenLux; S1 video-understanding route allows Ark.
  const allowedProviders = routeType === 'llm'
    ? (key === 'nori::doubao-seed-2-1-pro' ? ['ark', 'openlux'] : ['openlux'])
    : routeType === 'image'
      ? ['openlux', 'bopbop']
      : routeType === 'video'
        ? ['kuaizi', 'topenrouter', 'bopbop', 'bytestream']
        : ['kuaizi']
  const isAllowedTarget = (candidate: string): boolean => {
    const p = parseModelKeyStrict(candidate)
    if (!p || p.provider === NORI_PROVIDER_ID) return false
    return allowedProviders.includes(getRawProviderKey(p.provider).toLowerCase())
  }

  // BILL-037: Validate customer override against allowedProviders BEFORE letting it shadow global route
  const validOverride = overridden && isAllowedTarget(overridden) ? overridden : ''
  const routing = llmConfig?.modelRouting
  const configured = validOverride
    || (catalogRoute ? catalogRoute.targetModelKey : '')
    || (routing && Object.hasOwn(routing, key) ? routing[key] : (businessModel?.suggestedRoute || ''))
  const target = compact(configured)
  const parsed = parseModelKeyStrict(target)
  const provider = getRawProviderKey(parsed?.provider).toLowerCase()
  if (!parsed || parsed.provider === NORI_PROVIDER_ID) return null
  if (!allowedProviders.includes(provider)) return null
  const pricingType: PricingApiType = routeType === 'llm'
    ? 'text'
    : routeType === 'audio'
      ? 'voice'
      : routeType
  if (!findBuiltinPricingCatalogEntry(pricingType, NORI_PROVIDER_ID, modelId)
    && !findBuiltinPricingCatalogEntry(pricingType, parsed.provider, parsed.modelId)) return null
  return parsed.modelKey
}

function resolveTeamAliasTargetModelKey(
  modelKey: string,
  viewer?: NoriModelRouteViewer | null,
): { targetModelKey: string; managerViewer: NoriModelRouteViewer } | null {
  const parsed = parseTeamModelKey(modelKey)
  if (!parsed) return null
  const store = readTeamModelMappingsStore()
  const activeViewer: NoriModelRouteViewer | null | undefined = viewer === undefined ? getAccountActorContext() : viewer
  const activeTeam = getActiveTeamMappingForSubaccount(store.workspaces, activeViewer)
  if (activeTeam) {
    const entry = resolveEffectiveTeamEntriesForSubaccount(activeTeam.mapping, activeTeam.subaccountId)
      .find((item) => item.aliasId === parsed.aliasId && item.enabled)
    if (!entry?.targetModelKey) return null
    return {
      targetModelKey: entry.targetModelKey,
      managerViewer: {
        userId: activeTeam.managerId,
        actorId: activeTeam.managerId,
        workspaceOwnerId: activeTeam.managerId,
      },
    }
  }
  const ownerId = compact(activeViewer?.workspaceOwnerId || activeViewer?.actorId || activeViewer?.userId)
  if (ownerId && store.workspaces[ownerId]) {
    const entry = store.workspaces[ownerId].entries.find((item) => item.aliasId === parsed.aliasId)
    if (entry?.targetModelKey) {
      return {
        targetModelKey: entry.targetModelKey,
        managerViewer: { userId: ownerId, actorId: ownerId, workspaceOwnerId: ownerId },
      }
    }
  }
  // Read-only fallback (capabilities/pricing lookup without request context):
  // resolve only when the opaque aliasId uniquely identifies one workspace entry.
  let matched: { targetModelKey: string; managerId: string } | null = null
  for (const [managerId, mapping] of Object.entries(store.workspaces)) {
    const entry = mapping.entries.find((item) => item.aliasId === parsed.aliasId)
    if (!entry?.targetModelKey) continue
    if (matched) return null
    matched = { targetModelKey: entry.targetModelKey, managerId }
  }
  if (!matched) return null
  return {
    targetModelKey: matched.targetModelKey,
    managerViewer: { userId: matched.managerId, actorId: matched.managerId, workspaceOwnerId: matched.managerId },
  }
}

export const DEFAULT_NORI_RETAIL_MULTIPLIER = 1
export const ANTI_INVERSION_FLOOR_MULTIPLIER = 1
const ACCESSIBLE_AHA_RETAIL_MULTIPLIERS: Readonly<Record<string, number>> = {
  'nori::seedance2.0-mini': 1,
  'nori::seedance2.0-fast': 1,
}

/**
 * Returns the explicit `retailMultiplier` configured on a `catalogRoutes[]` entry,
 * or `null` when the route does not specify an explicit multiplier (legacy fallback).
 */
export function resolveExplicitNoriRetailMultiplier(
  modelKey: string | null | undefined,
  llmConfig?: ServiceConfigLlm | null,
): number | null {
  const key = compact(modelKey)
  if (!key) return null
  const entry = findCatalogRouteEntry(key, llmConfig)
  if (typeof entry?.retailMultiplier === 'number' && Number.isFinite(entry.retailMultiplier)) {
    return Math.round(Math.min(10, Math.max(1, entry.retailMultiplier)) * 100) / 100
  }
  return null
}

export function resolveNoriRetailMultiplier(
  modelKey: string | null | undefined,
  llmConfig?: ServiceConfigLlm | null,
): number {
  const explicit = resolveExplicitNoriRetailMultiplier(modelKey, llmConfig)
  if (explicit !== null) return explicit
  const key = compact(modelKey)
  if (key && Object.hasOwn(ACCESSIBLE_AHA_RETAIL_MULTIPLIERS, key)) {
    return ACCESSIBLE_AHA_RETAIL_MULTIPLIERS[key]
  }
  return DEFAULT_NORI_RETAIL_MULTIPLIER
}

/**
 * Unwraps a `team::<aliasId>` sub-account key into the manager's configured target key
 * (preserving `nori::*` retail routes instead of bypassing directly to upstream provider keys).
 */
export function resolveTeamTargetBusinessKey(
  modelKey: string | null | undefined,
  viewer?: NoriModelRouteViewer | null,
): { targetModelKey: string; managerViewer: NoriModelRouteViewer } | null {
  const compacted = compact(modelKey)
  if (!compacted) return null
  return resolveTeamAliasTargetModelKey(compacted, viewer)
}

export function resolveRuntimeModelKey(
  modelKey: string | null | undefined,
  viewer?: NoriModelRouteViewer | null,
): string | null {
  const compacted = compact(modelKey)
  if (!compacted) return null
  const teamTarget = resolveTeamAliasTargetModelKey(compacted, viewer)
  if (teamTarget) {
    return resolveNoriModelRoute(teamTarget.targetModelKey, teamTarget.managerViewer)
      || parseModelKeyStrict(teamTarget.targetModelKey)?.modelKey
      || null
  }
  return resolveNoriModelRoute(compacted, viewer) || parseModelKeyStrict(compacted)?.modelKey || null
}

export function getNoriModelRouting(): Record<NoriBusinessModelKey, string> {
  return Object.fromEntries(
    NORI_BUSINESS_MODELS.map((model) => [model.key, resolveNoriModelRoute(model.key, null) || '']),
  ) as Record<NoriBusinessModelKey, string>
}

function inferLegacyBusinessModel(modelKey: string, type: NoriBusinessModelType): NoriBusinessModelKey {
  const lower = modelKey.toLowerCase()
  if (type === 'audio') return NORI_DEFAULT_MODEL_KEYS.audio
  if (type === 'video') {
    if (lower.includes('happywan') && lower.includes('prime')) return 'nori::happywan-prime'
    if (lower.includes('happywan') && (lower.includes('fixed') || lower.includes('按条'))) return 'nori::happywan-fixed-nv'
    if (lower.includes('happywan') && (/(?:^|[-_])nv(?:$|[-_])/.test(lower) || lower.includes('仅文生'))) return 'nori::happywan-nv'
    if (lower.includes('happywan')) return 'nori::happywan'
    if (lower.includes('wan3') && lower.includes('prime')) return 'nori::wan3.0-prime'
    if (lower.includes('wan3')) return 'nori::wan3.0'
    if (lower.includes('2-5-260628-intl') || lower.includes('2.5-intl')) return 'nori::norivideo2.5-intl'
    if (/(?<!\d)2[.\-_]?5(?!\d)/.test(lower) && /flash/.test(lower)) return 'nori::seedance2.5-flash'
    if (/(?:lite|mini)/.test(lower)) return 'nori::seedance2.0-mini'
    if (/(?:fast|flash|turbo)/.test(lower)) return 'nori::seedance2.0-fast'
    // Legacy keys keep their historical tier so a default change never silently reprices old projects.
    return /(?<!\d)2[.\-_]?5(?!\d)/.test(lower) ? 'nori::norivideo2.5' : 'nori::seedance2.0'
  }
  if (type === 'image') {
    if (/(?:mini|2\.5-flash)/.test(lower)) return 'nori::nori-image-mini'
    if (/(?:fast|flash)/.test(lower)) return 'nori::nori-image-fast'
    return /(?:image[-_ ]?2pro|image[-_ ]?pro|pro)/.test(lower)
      ? 'nori::nori-image-pro'
      : NORI_DEFAULT_MODEL_KEYS.image
  }
  if (lower.includes('seed-2-1-pro')) return 'nori::doubao-seed-2-1-pro'
  if (lower.includes('deepseek') && /(?:pro|reasoner)/.test(lower)) return 'nori::nori-deepseek-pro'
  if (lower.includes('deepseek')) return 'nori::nori-deepseek'
  if (lower.includes('kimi')) return 'nori::nori-kimi'
  if (lower.includes('gemini')) return 'nori::nori-gemini'
  if (/gpt[-_ ]?6\.2/.test(lower)) {
    if (lower.includes('sol')) return 'nori::gpt-6.2-sol'
  }
  if (/gpt[-_ ]?6\.1/.test(lower)) {
    if (lower.includes('terra')) return 'nori::gpt-6.1-terra'
    if (lower.includes('sol')) return 'nori::gpt-6.1-sol'
  }
  if (/gpt[-_ ]?6(?![.\d])/.test(lower)) {
    if (lower.includes('luna')) return 'nori::gpt-6-luna'
    if (lower.includes('sol')) return 'nori::gpt-6-sol'
  }
  if (/gpt[-_ ]?5\.6/.test(lower)) {
    if (lower.includes('luna')) return 'nori::gpt-5.6-luna'
    if (lower.includes('terra')) return 'nori::gpt-5.6-terra'
    if (lower.includes('sol')) return 'nori::gpt-5.6-sol'
  }
  if (/(?:claude|5\.6|terra|gpt[-_ ]?max|reasoner)/.test(lower)) return 'nori::nori-gpt-max'
  if (lower.includes('qwen')) return 'nori::nori-gpt'
  return NORI_DEFAULT_MODEL_KEYS.llm
}

/**
 * Converts legacy project/provider keys to stable business keys so future route changes
 * also affect projects created before the platform model layer was introduced.
 */
export function normalizeProjectBusinessModelKey(
  modelKey: string | null | undefined,
  type: NoriBusinessModelType,
): string {
  const compacted = compact(modelKey)
  const llmConfig = getServiceLlmConfig()
  const catalogRoute = findCatalogRouteEntry(compacted, llmConfig)
  if (catalogRoute?.type === type) return catalogRoute.key
  const businessModel = findNoriBusinessModel(compacted)
  if (businessModel?.type === type) return businessModel.key

  const parsed = parseModelKeyStrict(compacted)
  if (!compacted) return NORI_DEFAULT_MODEL_KEYS[type]
  if (!parsed) return inferLegacyBusinessModel(compacted, type)
  if (parsed.provider === NORI_PROVIDER_ID) return inferLegacyBusinessModel(parsed.modelKey, type)
  const catalogCandidates = Array.isArray(llmConfig?.catalogRoutes) && llmConfig.catalogRoutes.length > 0
    ? llmConfig.catalogRoutes.filter((route) => route.type === type && route.enabled && route.targetModelKey === parsed.modelKey)
    : []
  if (catalogCandidates.length === 1) return catalogCandidates[0].key
  if (catalogCandidates.length > 1) return '__ambiguous__'
  const routedMatches = NORI_BUSINESS_MODELS.filter(
    (candidate) => candidate.type === type && resolveNoriModelRoute(candidate.key) === parsed.modelKey,
  )
  if (routedMatches.length === 1) return routedMatches[0].key
  if (routedMatches.length > 1) return '__ambiguous__'
  if (fixedPlatformModels().some((model) => (
    model.provider === parsed.provider
    && model.modelId === parsed.modelId
    && model.type === type
  ))) return '__unrouted__'

  return inferLegacyBusinessModel(parsed.modelKey, type)
}
