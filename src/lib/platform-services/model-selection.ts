import type { NoriBusinessModelType } from '@/lib/nori-model-catalog'
import { composeModelKey, parseModelKeyStrict } from '@/lib/model-config-contract'
import { getRawProviderKey } from '@/lib/model-provider-contract'
import { resolveOpenLuxKeyGroupForModel } from '@/lib/providers/openlux/groups'
import type { CustomerRouteOverrideEntry, PlatformModelRouteEntry } from '@/lib/service-config'
import type { PlatformServiceConfigResponse } from './config'
import {
  getActiveTeamMappingForSubaccount,
  isTeamMappedModelType,
  parseTeamModelKey,
  resolveEffectiveTeamEntriesForSubaccount,
} from './team-model-mappings-contract'

// Kept inline (no server-module runtime imports) because client admin components
// import PROVIDER_DISPLAY_NAMES from this module.
const KUAIZI_SEEDANCE_25_INTL_MODEL_ID = 'doubao-seedance-2-5-260628-intl'
const KUAIZI_SEEDANCE_25_INTL_MODEL_KEY = `kuaizi::${KUAIZI_SEEDANCE_25_INTL_MODEL_ID}`

const CUSTOMER_BUSINESS_MODEL_NAMES: Readonly<Record<string, string>> = {
  'nori::nori-gpt': 'Nori GPT',
  'nori::nori-gpt-max': 'Nori GPT Max',
  'nori::nori-gemini': 'Nori Gemini',
  'nori::nori-deepseek': 'Nori DeepSeek',
  'nori::nori-deepseek-pro': 'Nori DeepSeek Pro',
  'nori::nori-kimi': 'Nori Kimi',
  'nori::gpt-5.6-luna': 'GPT-5.6 Luna',
  'nori::gpt-5.6-terra': 'GPT-5.6 Terra',
  'nori::gpt-5.6-sol': 'GPT-5.6 Sol',
  'nori::gpt-6-luna': 'GPT-6 Luna',
  'nori::gpt-6-sol': 'GPT-6 Sol',
  'nori::gpt-6.1-terra': 'GPT-6.1 Terra',
  'nori::gpt-6.1-sol': 'GPT-6.1 Sol',
  'nori::gpt-6.2-sol': 'GPT-6.2 Sol',
  'nori::doubao-seed-2-1-pro': '豆包 Seed 2.1 Pro（视频理解）',
  'nori::nori-image-2': 'GPT Image 2',
  'nori::nori-image-mini': 'GPT Image 2.5 Mini',
  'nori::nori-image-fast': 'GPT Image 2.5 Fast',
  'nori::nori-image': 'GPT Image 2.5',
  'nori::nori-image-pro': 'GPT Image 2.5 Pro',
  'nori::nori-image-2.6': 'GPT Image 2.6',
  'nori::nori-image-2.6-pro': 'GPT Image 2.6 Pro',
  'nori::norivideo2.5': 'Seedance 2.5',
  'nori::norivideo2.5-intl': 'Seedance 2.5 国际版',
  'nori::seedance2.5-flash': 'Seedance 2.5 Flash',
  'nori::happywan': 'HappyWan 全能',
  'nori::happywan-prime': 'HappyWan Prime',
  'nori::happywan-nv': 'HappyWan 仅文生',
  'nori::happywan-fixed-nv': 'HappyWan 仅文生按条',
  'nori::seedance2.0-mini': 'Seedance 2.0 Mini',
  'nori::seedance2.0-fast': 'Seedance 2.0 Fast',
  'nori::seedance2.0': 'Seedance 2.0',
  'nori::wan3.0': 'Wan 3.0',
  'nori::wan3.0-prime': 'Wan 3.0 Prime',
  'nori::nori-audio': 'Nori Audio',
  'nori::nori-music': 'Nori Music',
  'nori::nori-sfx': 'Nori SFX',
}

export type SelectableModelType = NoriBusinessModelType

export const PROVIDER_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  openlux: 'OpenLux',
  kuaizi: 'Kuaizi',
  topenrouter: 'TopenRouter',
  ark: '火山方舟 Ark',
  bopbop: 'BopBop',
  bytestream: 'ByteStream',
}

const PROVIDER_MODEL_DISPLAY_OVERRIDES: Readonly<Record<string, string>> = {
  [KUAIZI_SEEDANCE_25_INTL_MODEL_KEY]: 'Kuaizi · Seedance 2.5 国际版',
  'topenrouter::wan3.0-video': 'TopenRouter · Wan 3.0',
  'topenrouter::wan3.0-video-prime': 'TopenRouter · Wan 3.0 Prime',
  'bytestream::wan3.0-video': 'ByteStream · Wan 3.0',
  'bytestream::wan3.0-video-prime': 'ByteStream · Wan 3.0 Prime',
  'bytestream::Happywan': 'ByteStream · HappyWan',
  'bytestream::Happywan-prime': 'ByteStream · HappyWan Prime',
  'bytestream::doubao-seedance-2-0': 'ByteStream · Seedance 2.0',
  'bytestream::doubao-seedance-2-0-fast': 'ByteStream · Seedance 2.0 Fast',
  'bytestream::doubao-seedance-2-0-mini': 'ByteStream · Seedance 2.0 Mini',
  'bytestream::doubao-seedance-2-5': 'ByteStream · Seedance 2.5',
  'bytestream::doubao-seedance-2-5-flash': 'ByteStream · Seedance 2.5 Flash',
  'ark::doubao-seed-2-1-pro-260628': '火山方舟 Ark · Doubao Seed 2.1 Pro (S1 视频理解)',
  'bopbop::seedance2.0': 'BopBop · Seedance 2.0',
  'bopbop::seedance2.0-fast': 'BopBop · Seedance 2.0 Fast',
  'bopbop::seedance2.0-mini': 'BopBop · Seedance 2.0 Mini',
  'bopbop::seedance2.5': 'BopBop · Seedance 2.5',
  'bopbop::seedance2.5-flash': 'BopBop · Seedance 2.5 Flash',
  'bopbop::happywan': 'BopBop · HappyWan 全能',
  'bopbop::happywan-nv': 'BopBop · HappyWan 仅文生',
  'bopbop::happywan-fixed-nv': 'BopBop · HappyWan 仅文生按条',
  'bopbop::gpt-image-2.5': 'BopBop · GPT Image 2.5',
  'bopbop::gpt-image-2.5-sunburst': 'BopBop · GPT Image 2.5 Sunburst',
  'openlux::gpt-image-2-c': 'OpenLux · GPT Image 2 C (按次最省)',
  'openlux::gemini-3.6-flash': 'OpenLux · Gemini 3.6 Flash',
  'openlux::gemini-3-flash-preview': 'OpenLux · Gemini 3 Flash Preview',
  'openlux::gemini-3.1-flash-lite': 'OpenLux · Gemini 3.1 Flash Lite',
  'openlux::gemini-3.7-flash': 'OpenLux · Gemini 3.7 Flash',
  'openlux::gemini-3.8-flash': 'OpenLux · Gemini 3.8 Flash (已下架)',
  'openlux::deepseek-v4.1-flash': 'OpenLux · DeepSeek V4.1 Flash',
  'openlux::deepseek-v4-pro': 'OpenLux · DeepSeek V4 Pro',
  'openlux::qwen3.8-max': 'OpenLux · Qwen 3.8 Max',
  'openlux::kimi-k2.6': 'OpenLux · Kimi K2.6',
  'openlux::claude-sonnet-5': 'OpenLux · Claude Sonnet 5',
  'openlux::gpt-5.6-luna': 'OpenLux · GPT-5.6 Luna',
  'openlux::gpt-5.6-terra': 'OpenLux · GPT-5.6 Terra',
  'openlux::gpt-5.6-sol': 'OpenLux · GPT-5.6 Sol',
  'openlux::gpt-6-luna': 'OpenLux · GPT-6 Luna',
  'openlux::gpt-6-sol': 'OpenLux · GPT-6 Sol',
  'openlux::gpt-6.1-terra': 'OpenLux · GPT-6.1 Terra',
  'openlux::gpt-6.1-sol': 'OpenLux · GPT-6.1 Sol',
  'openlux::gpt-6.2-sol': 'OpenLux · GPT-6.2 Sol',
}

export function providerModelDisplayName(runtimeModelKey: string, modelId: string): string {
  if (PROVIDER_MODEL_DISPLAY_OVERRIDES[runtimeModelKey]) {
    return PROVIDER_MODEL_DISPLAY_OVERRIDES[runtimeModelKey]
  }
  const provider = getRawProviderKey(runtimeModelKey).toLowerCase()
  return `${PROVIDER_DISPLAY_NAMES[provider] || provider} · ${modelId}`
}

export interface ModelViewerContext {
  userId?: string | null
  actorId?: string | null
  workspaceOwnerId?: string | null
}

export function viewerContextFromSession(session: {
  user: {
    id: string
    actorId?: string | null
    workspaceOwnerId?: string | null
  }
}): ModelViewerContext {
  return {
    userId: session.user.id,
    actorId: session.user.actorId || session.user.id,
    workspaceOwnerId: session.user.workspaceOwnerId || session.user.id,
  }
}

/**
 * Returns true when the viewer is a sub-account whose workspace manager has
 * enabled custom sub-account model mapping.
 */
export function hasActiveTeamModelMappingForViewer(
  config: Pick<PlatformServiceConfigResponse, 'teamModelMappings'>,
  viewer?: ModelViewerContext | null,
): boolean {
  return getActiveTeamMappingForSubaccount(config.teamModelMappings, viewer) !== null
}

/**
 * Team mappings take priority. Only explicitly shared owner grants are inherited.
 * Pre-scope configuration retains its existing inheritance until an admin changes it.
 */
export function isInternalModelViewer(
  config: Pick<PlatformServiceConfigResponse, 'internalModelViewUserIds' | 'internalModelTeamOwnerIds' | 'teamModelMappings'>,
  viewer?: ModelViewerContext | string | null,
): boolean {
  if (!Array.isArray(config.internalModelViewUserIds) || config.internalModelViewUserIds.length === 0) {
    return false
  }
  if (typeof viewer === 'string') {
    const id = viewer.trim()
    return Boolean(id && config.internalModelViewUserIds.includes(id))
  }
  if (hasActiveTeamModelMappingForViewer(config, viewer)) {
    return false
  }
  const actorId = (viewer?.actorId || viewer?.userId)?.trim() || ''
  if (actorId && config.internalModelViewUserIds.includes(actorId)) return true
  const workspaceOwnerId = viewer?.workspaceOwnerId?.trim() || ''
  const inherited = config.internalModelTeamOwnerIds ?? config.internalModelViewUserIds
  return Boolean(workspaceOwnerId && config.internalModelViewUserIds.includes(workspaceOwnerId) && inherited.includes(workspaceOwnerId))
}

export interface EffectiveModelRoute {
  key: string
  type: SelectableModelType
  displayName: string
  description?: string
  badge?: string
  targetModelKey: string
  enabled: boolean
  isDefault: boolean
  sortOrder: number
  retailMultiplier: number
  source: 'customer_override' | 'global'
}

function findCustomerRouteOverride(
  config: Pick<PlatformServiceConfigResponse, 'customerRouteOverrides'>,
  routeKey: string,
  viewer?: ModelViewerContext | null,
): CustomerRouteOverrideEntry | null {
  const overrides = config.customerRouteOverrides
  if (!overrides || !viewer) return null
  const actorId = viewer.actorId?.trim() || viewer.userId?.trim() || ''
  if (actorId && overrides[actorId]?.[routeKey]) return overrides[actorId][routeKey]
  const workspaceOwnerId = viewer.workspaceOwnerId?.trim() || ''
  if (workspaceOwnerId && overrides[workspaceOwnerId]?.[routeKey]) return overrides[workspaceOwnerId][routeKey]
  return null
}

function getEffectiveCatalogRoutes(
  config: Pick<
    PlatformServiceConfigResponse,
    'catalogRoutes' | 'businessModels' | 'modelRouting' | 'customerVisibleModels'
  >,
): PlatformModelRouteEntry[] {
  if (Array.isArray(config.catalogRoutes) && config.catalogRoutes.length > 0) {
    return config.catalogRoutes
  }
  const businessModels = Array.isArray(config.businessModels) ? config.businessModels : []
  return businessModels.map((business, idx) => ({
    key: business.key,
    type: business.type,
    displayName: business.customerName || customerModelDisplayName(business.key),
    description: business.description,
    targetModelKey: (config.modelRouting?.[business.key as keyof typeof config.modelRouting] || '').trim(),
    enabled: config.customerVisibleModels?.[business.key] === true,
    sortOrder: idx,
  }))
}

/**
 * Single authoritative runtime route resolver:
 * merges global `catalogRoutes` with sparse per-customer `customerRouteOverrides`
 * (actorId -> workspaceOwnerId), with seamless fallback to legacy override maps.
 */
export function resolveEffectiveRoute(
  config: Pick<
    PlatformServiceConfigResponse,
    | 'catalogRoutes'
    | 'customerRouteOverrides'
    | 'businessModels'
    | 'modelRouting'
    | 'customerVisibleModels'
    | 'customerModelOverrides'
    | 'customerModelRoutingOverrides'
  >,
  routeKey: string,
  viewer?: ModelViewerContext | null,
): EffectiveModelRoute | null {
  const key = routeKey.trim()
  if (!key) return null
  const routes = getEffectiveCatalogRoutes(config)
  const base = routes.find((item) => item.key === key)
  if (!base) return null

  const v2Override = findCustomerRouteOverride(config, key, viewer)
  if (v2Override) {
    return {
      key: base.key,
      type: base.type,
      displayName: v2Override.displayName?.trim() || base.displayName,
      ...(base.description ? { description: base.description } : {}),
      ...(base.badge ? { badge: base.badge } : {}),
      targetModelKey: v2Override.targetModelKey?.trim() || base.targetModelKey,
      enabled: typeof v2Override.enabled === 'boolean' ? v2Override.enabled : base.enabled,
      isDefault: base.isDefault === true,
      sortOrder: base.sortOrder,
      retailMultiplier: typeof base.retailMultiplier === 'number' && Number.isFinite(base.retailMultiplier) ? base.retailMultiplier : 1,
      source: 'customer_override',
    }
  }

  // Legacy override compatibility when v2 customerRouteOverrides is not populated
  const actorId = viewer?.actorId?.trim() || viewer?.userId?.trim() || ''
  const workspaceOwnerId = viewer?.workspaceOwnerId?.trim() || ''
  const legacyVis = config.customerModelOverrides || {}
  const legacyRt = config.customerModelRoutingOverrides || {}

  let overrideEnabled: boolean | undefined
  if (actorId && legacyVis[actorId] && Object.hasOwn(legacyVis[actorId], key)) {
    overrideEnabled = legacyVis[actorId][key] === true
  } else if (workspaceOwnerId && legacyVis[workspaceOwnerId] && Object.hasOwn(legacyVis[workspaceOwnerId], key)) {
    overrideEnabled = legacyVis[workspaceOwnerId][key] === true
  }

  let overrideTarget = ''
  if (actorId && legacyRt[actorId] && Object.hasOwn(legacyRt[actorId], key)) {
    overrideTarget = (legacyRt[actorId][key] || '').trim()
  } else if (workspaceOwnerId && legacyRt[workspaceOwnerId] && Object.hasOwn(legacyRt[workspaceOwnerId], key)) {
    overrideTarget = (legacyRt[workspaceOwnerId][key] || '').trim()
  }

  const hasLegacyOverride = overrideEnabled !== undefined || Boolean(overrideTarget)
  return {
    key: base.key,
    type: base.type,
    displayName: base.displayName,
    ...(base.description ? { description: base.description } : {}),
    ...(base.badge ? { badge: base.badge } : {}),
    targetModelKey: overrideTarget || base.targetModelKey,
    enabled: overrideEnabled !== undefined ? overrideEnabled : base.enabled,
    isDefault: base.isDefault === true,
    sortOrder: base.sortOrder,
    retailMultiplier: typeof base.retailMultiplier === 'number' && Number.isFinite(base.retailMultiplier) ? base.retailMultiplier : 1,
    source: hasLegacyOverride ? 'customer_override' : 'global',
  }
}

export function isCustomerModelVisibleForViewer(
  config: Pick<
    PlatformServiceConfigResponse,
    | 'catalogRoutes'
    | 'customerRouteOverrides'
    | 'businessModels'
    | 'modelRouting'
    | 'customerVisibleModels'
    | 'customerModelOverrides'
    | 'customerModelRoutingOverrides'
  >,
  businessModelKey: string,
  viewer?: ModelViewerContext | null,
): boolean {
  const effective = resolveEffectiveRoute(config, businessModelKey, viewer)
  if (effective) return effective.enabled
  const overrides = config.customerModelOverrides || {}
  const actorId = viewer?.actorId?.trim() || viewer?.userId?.trim() || ''
  if (actorId && overrides[actorId] && Object.hasOwn(overrides[actorId], businessModelKey)) {
    return overrides[actorId][businessModelKey] === true
  }
  const workspaceOwnerId = viewer?.workspaceOwnerId?.trim() || ''
  if (workspaceOwnerId && overrides[workspaceOwnerId] && Object.hasOwn(overrides[workspaceOwnerId], businessModelKey)) {
    return overrides[workspaceOwnerId][businessModelKey] === true
  }
  return config.customerVisibleModels?.[businessModelKey] === true
}

/**
 * Returns the explicit per-customer provider route override (actorId -> workspaceOwnerId)
 * for a route key, or '' when the customer inherits the global default route.
 */
export function resolveCustomerModelRoutingOverride(
  config: Pick<PlatformServiceConfigResponse, 'customerRouteOverrides' | 'customerModelRoutingOverrides'>,
  businessModelKey: string,
  viewer?: ModelViewerContext | null,
): string {
  const v2 = findCustomerRouteOverride(config, businessModelKey, viewer)
  if (v2?.targetModelKey?.trim()) return v2.targetModelKey.trim()
  const overrides = config.customerModelRoutingOverrides || {}
  const actorId = viewer?.actorId?.trim() || viewer?.userId?.trim() || ''
  if (actorId && overrides[actorId] && Object.hasOwn(overrides[actorId], businessModelKey)) {
    const target = (overrides[actorId][businessModelKey] || '').trim()
    if (target) return target
  }
  const workspaceOwnerId = viewer?.workspaceOwnerId?.trim() || ''
  if (workspaceOwnerId && overrides[workspaceOwnerId] && Object.hasOwn(overrides[workspaceOwnerId], businessModelKey)) {
    const target = (overrides[workspaceOwnerId][businessModelKey] || '').trim()
    if (target) return target
  }
  return ''
}

/**
 * Resolves the authoritative runtime provider model behind a catalog route key
 * for a viewer: actor override -> workspaceOwner override -> global catalogRoutes/modelRouting.
 */
export function resolveBusinessModelRouteForViewer(
  config: Pick<
    PlatformServiceConfigResponse,
    | 'catalogRoutes'
    | 'customerRouteOverrides'
    | 'businessModels'
    | 'modelRouting'
    | 'customerVisibleModels'
    | 'customerModelOverrides'
    | 'customerModelRoutingOverrides'
  >,
  businessModelKey: string,
  viewer?: ModelViewerContext | null,
): string {
  const effective = resolveEffectiveRoute(config, businessModelKey, viewer)
  if (effective) return effective.targetModelKey
  const overridden = resolveCustomerModelRoutingOverride(config, businessModelKey, viewer)
  if (overridden) return overridden
  return (config.modelRouting?.[businessModelKey as keyof typeof config.modelRouting] || '').trim()
}

export function customerModelDisplayName(modelKey: string, fallbackModelId?: string): string {
  if (CUSTOMER_BUSINESS_MODEL_NAMES[modelKey]) return CUSTOMER_BUSINESS_MODEL_NAMES[modelKey]
  const raw = (fallbackModelId || modelKey.split('::').slice(1).join('::') || modelKey).trim()
  if (raw === KUAIZI_SEEDANCE_25_INTL_MODEL_ID || raw === 'norivideo2.5-intl') return 'Seedance 2.5 国际版'
  if (raw === 'doubao-seedance-2-5-260628' || raw === 'doubao-seedance-2-5' || raw === 'norivideo2.5') return 'Seedance 2.5'
  if (raw === 'doubao-seedance-2-5-260628-exp' || raw === 'norivideo2.5-exp') return 'Seedance 2.5 Exp'
  if (raw === 'seedance2.5-flash' || raw === 'doubao-seedance-2-5-flash') return 'Seedance 2.5 Flash'
  if (raw === 'doubao-seedance-2-0') return 'Seedance 2.0'
  if (raw === 'doubao-seedance-2-0-fast') return 'Seedance 2.0 Fast'
  if (raw === 'doubao-seedance-2-0-mini') return 'Seedance 2.0 Mini'
  if (raw === 'Happywan-prime' || raw === 'happywan-prime') return 'HappyWan Prime'
  if (raw === 'Happywan') return 'HappyWan'
  if (raw === 'happywan') return 'HappyWan 全能'
  if (raw === 'happywan-nv') return 'HappyWan 仅文生'
  if (raw === 'happywan-fixed-nv') return 'HappyWan 仅文生按条'
  if (raw === 'gpt-image-2.5-flare') return 'GPT Image 2.5 Flare'
  if (raw === 'gpt-image-2.5-flare-c') return 'GPT Image 2.5 Flare C'
  if (raw === 'gpt-image-2.6-sunburst') return 'GPT Image 2.6 Sunburst'
  if (raw === 'gpt-image-2.6-sunburst-c') return 'GPT Image 2.6 Sunburst C'
  if (raw === 'gpt-image-2.5-sunburst') return 'GPT Image 2.5 Sunburst'
  if (raw === 'gpt-image-2.5') return 'GPT Image 2.5'
  if (raw === 'wan3.0-video-prime' || raw === 'wan3.0-prime') return 'Wan 3.0 Prime'
  if (raw === 'wan3.0-video' || raw === 'wan3.0') return 'Wan 3.0'
  return raw
}

function isVideoUnderstandingOnlyLlmRoute(routeKey: string, runtimeModelKey?: string): boolean {
  if (routeKey === 'nori::doubao-seed-2-1-pro') return true
  const rawProvider = getRawProviderKey(runtimeModelKey || routeKey).toLowerCase()
  return rawProvider === 'ark'
}

function isUsableRuntimeModel(
  config: PlatformServiceConfigResponse,
  providerId: string,
  modelId: string,
): boolean {
  const provider = config.providers.find((item) => item.id === providerId)
  if (!provider) return false
  if (providerId === 'openlux') {
    const group = resolveOpenLuxKeyGroupForModel(modelId)
    const hasKey = provider.hasApiKey === true || (group !== 'default' && provider.groupApiKeyStatus?.[group] === true)
    if (!hasKey) return false
  } else if (!provider.hasApiKey) {
    return false
  }
  if (providerId === 'kuaizi' && modelId === KUAIZI_SEEDANCE_25_INTL_MODEL_ID && !provider.seedance25IntlKzep?.trim()) {
    return false
  }
  return true
}

/** 旧版业务键（nori::*）映射到当前可选的直连模型键；无法映射时原样返回。 */
export function resolveSelectableModelKey(
  config: PlatformServiceConfigResponse,
  modelKey: string,
  type: SelectableModelType,
): string {
  if (type !== 'video' || !modelKey) return modelKey
  const business = config.businessModels.find((model) => model.key === modelKey && model.type === 'video')
  if (!business) return modelKey
  const target = config.modelRouting[business.key as keyof typeof config.modelRouting]
  return target && listConfiguredSelectableModels(config, 'video').some((model) => model.modelKey === target) ? target : modelKey
}

export function listSelectableModelAliases(config: PlatformServiceConfigResponse): Record<string, string> {
  return Object.fromEntries(config.businessModels
    .filter((model) => model.type === 'video')
    .map((model) => [model.key, resolveSelectableModelKey(config, model.key, 'video')])
    .filter(([key, value]) => key !== value))
}

export interface ConfiguredSelectableModel {
  modelKey: string
  modelId: string
  name: string
  description?: string
  badge?: string
  isDefault?: boolean
  retailMultiplier?: number
  type: SelectableModelType
  runtimeModelKey: string
  /** Optional underlying target key when this option comes from a team sub-account mapping. */
  mappedTargetModelKey?: string
}

export function resolveTeamMappedModelForViewer(
  config: PlatformServiceConfigResponse,
  modelKey: string,
  type: SelectableModelType,
  viewer?: ModelViewerContext | null,
): ConfiguredSelectableModel | null {
  if (!isTeamMappedModelType(type)) return null
  const parsed = parseTeamModelKey(modelKey)
  if (!parsed) return null
  const activeTeam = getActiveTeamMappingForSubaccount(config.teamModelMappings, viewer)
  if (activeTeam) {
    const managerViewer: ModelViewerContext = {
      userId: activeTeam.managerId,
      actorId: activeTeam.managerId,
      workspaceOwnerId: activeTeam.managerId,
    }
    const entry = resolveEffectiveTeamEntriesForSubaccount(activeTeam.mapping, activeTeam.subaccountId, type)
      .find((item) => item.aliasId === parsed.aliasId && item.enabled)
    if (!entry) return null
    const managerAccess = resolveModelKeyForViewer(config, entry.targetModelKey, type, managerViewer)
    if (!managerAccess.allowed) return null
    return {
      modelKey: entry.modelKey,
      modelId: entry.aliasId,
      name: entry.displayName,
      type,
      runtimeModelKey: managerAccess.runtimeModelKey,
      mappedTargetModelKey: managerAccess.modelKey,
    }
  }
  // If the workspace manager themselves opens a canvas/workflow created by their
  // sub-account with a team::<aliasId> key, resolve it through the manager's own
  // mapping table while still enforcing the manager's ceiling.
  const managerId = (viewer?.workspaceOwnerId || viewer?.actorId || viewer?.userId)?.trim() || ''
  const actorId = (viewer?.actorId || viewer?.userId)?.trim() || ''
  const managerMapping = managerId && actorId === managerId ? config.teamModelMappings?.[managerId] : null
  if (!managerMapping) return null
  const entry = managerMapping.entries.find((item) => item.aliasId === parsed.aliasId && item.type === type)
  if (!entry) return null
  const managerViewer: ModelViewerContext = { userId: managerId, actorId: managerId, workspaceOwnerId: managerId }
  const managerAccess = resolveModelKeyForViewer(config, entry.targetModelKey, type, managerViewer)
  if (!managerAccess.allowed) return null
  return {
    modelKey: parsed.modelKey,
    modelId: entry.aliasId,
    name: entry.displayName,
    type,
    runtimeModelKey: managerAccess.runtimeModelKey,
    mappedTargetModelKey: managerAccess.modelKey,
  }
}

export function listConfiguredSelectableModels(
  config: PlatformServiceConfigResponse,
  type: SelectableModelType,
): ConfiguredSelectableModel[] {
  const modelsByKey = new Map(config.models.map((model) => [composeModelKey(model.provider, model.modelId), model]))
  // Unified v2 single-truth path: all modalities (llm / image / video / audio) read catalogRoutes[]
  if (Array.isArray(config.catalogRoutes) && config.catalogRoutes.length > 0) {
    return [...config.catalogRoutes]
      .filter((route) => route.type === type && route.enabled && Boolean(route.targetModelKey))
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .filter((route) => {
        if (type === 'llm' && isVideoUnderstandingOnlyLlmRoute(route.key, route.targetModelKey)) return false
        const runtime = modelsByKey.get(route.targetModelKey)
        return Boolean(runtime && runtime.type === type && isUsableRuntimeModel(config, runtime.provider, runtime.modelId))
      })
      .map((route) => ({
        modelKey: route.key,
        modelId: route.key.split('::').slice(1).join('::'),
        name: route.displayName,
        ...(route.description ? { description: route.description } : {}),
        ...(route.badge ? { badge: route.badge } : {}),
        ...(route.isDefault ? { isDefault: true } : {}),
        ...(typeof route.retailMultiplier === 'number' ? { retailMultiplier: route.retailMultiplier } : {}),
        type,
        runtimeModelKey: route.targetModelKey,
      }))
  }

  // Legacy fallback for minimal test fixtures without catalogRoutes
  const providers = new Map(config.providers.map((provider) => [provider.id, provider.hasApiKey]))
  const providerById = new Map(config.providers.map((provider) => [provider.id, provider]))
  if (type === 'video' && config.modelEnabled && Object.keys(config.modelEnabled).length > 0) {
    return config.models
      .filter((model) => {
        if (model.type !== 'video' || providers.get(model.provider) !== true) return false
        const key = composeModelKey(model.provider, model.modelId)
        if (config.modelEnabled?.[key] !== true) return false
        if (key === KUAIZI_SEEDANCE_25_INTL_MODEL_KEY && !providerById.get('kuaizi')?.seedance25IntlKzep?.trim()) {
          return false
        }
        return true
      })
      .map((model) => {
        const modelKey = composeModelKey(model.provider, model.modelId)
        return { modelKey, modelId: model.modelId, name: model.modelId, type, runtimeModelKey: modelKey }
      })
  }
  return config.businessModels.filter((business) => {
    if (business.type !== type) return false
    const runtimeModelKey = config.modelRouting[business.key as keyof typeof config.modelRouting]
    const runtime = runtimeModelKey ? modelsByKey.get(runtimeModelKey) : null
    return runtime?.type === type && isUsableRuntimeModel(config, runtime.provider, runtime.modelId)
  }).map((business) => {
    const runtimeModelKey = config.modelRouting[business.key as keyof typeof config.modelRouting]
    return {
      modelKey: business.key,
      modelId: runtimeModelKey.split('::').slice(1).join('::'),
      name: runtimeModelKey.split('::').slice(1).join('::'),
      type,
      runtimeModelKey,
    }
  })
}

export function listSelectableModelsForViewer(
  config: PlatformServiceConfigResponse,
  type: SelectableModelType,
  viewer?: ModelViewerContext | null,
): ConfiguredSelectableModel[] {
  const mappedType = isTeamMappedModelType(type) ? type : null
  const activeTeam = mappedType
    ? getActiveTeamMappingForSubaccount(config.teamModelMappings, viewer)
    : null
  if (activeTeam && mappedType) {
    const managerViewer: ModelViewerContext = {
      userId: activeTeam.managerId,
      actorId: activeTeam.managerId,
      workspaceOwnerId: activeTeam.managerId,
    }
    const effectiveEntries = resolveEffectiveTeamEntriesForSubaccount(
      activeTeam.mapping,
      activeTeam.subaccountId,
      mappedType,
    )
    const mapped: ConfiguredSelectableModel[] = []
    for (const entry of effectiveEntries) {
      if (!entry.enabled || !entry.targetModelKey) continue
      const managerAccess = resolveModelKeyForViewer(config, entry.targetModelKey, type, managerViewer)
      if (!managerAccess.allowed) continue
      mapped.push({
        modelKey: entry.modelKey,
        modelId: entry.aliasId,
        name: entry.displayName,
        type,
        runtimeModelKey: managerAccess.runtimeModelKey,
        mappedTargetModelKey: managerAccess.modelKey,
      })
    }
    return mapped
  }

  const internalViewer = isInternalModelViewer(config, viewer)
  const modelsByKey = new Map(config.models.map((model) => [composeModelKey(model.provider, model.modelId), model]))

  if (internalViewer) {
    // Internal debug whitelist (not overridden by team mapping):
    // sees ALL usable keyed underlying provider models (video/image/llm) so operators
    // can benchmark and compare every configured upstream channel directly.
    const hasV2Routes = Array.isArray(config.catalogRoutes) && config.catalogRoutes.length > 0
    if (type === 'video' || type === 'image' || type === 'llm') {
      return config.models
        .filter((model) => {
          if (model.type !== type || !isUsableRuntimeModel(config, model.provider, model.modelId)) return false
          if (type === 'llm' && getRawProviderKey(model.provider).toLowerCase() === 'ark') return false
          // Legacy-only fallback when catalogRoutes is absent in older fixtures
          if (!hasV2Routes && type === 'video') {
            const key = composeModelKey(model.provider, model.modelId)
            if (config.modelEnabled?.[key] !== true) return false
          }
          return true
        })
        .map((model) => {
          const modelKey = composeModelKey(model.provider, model.modelId)
          return {
            modelKey,
            modelId: model.modelId,
            name: providerModelDisplayName(modelKey, model.modelId),
            type,
            runtimeModelKey: modelKey,
          }
        })
    }
    return getEffectiveCatalogRoutes(config)
      .filter((route) => route.type === type && Boolean(route.targetModelKey))
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .filter((route) => {
        const runtime = modelsByKey.get(route.targetModelKey)
        return Boolean(runtime && runtime.type === type && isUsableRuntimeModel(config, runtime.provider, runtime.modelId))
      })
      .map((route) => {
        const runtimeModelId = route.targetModelKey.split('::').slice(1).join('::')
        return {
          modelKey: route.key,
          modelId: runtimeModelId,
          name: providerModelDisplayName(route.targetModelKey, runtimeModelId),
          ...(route.isDefault ? { isDefault: true } : {}),
          type,
          runtimeModelKey: route.targetModelKey,
        }
      })
  }

  // Customer white-label view: ONLY enabled routes from unified catalogRoutes[]
  // (merged with sparse customerRouteOverrides), with admin-configured displayName
  // and strict upstream credential check.
  const routes = getEffectiveCatalogRoutes(config)
    .filter((route) => route.type === type)
    .sort((a, b) => a.sortOrder - b.sortOrder)

  const selectable: ConfiguredSelectableModel[] = []
  for (const route of routes) {
    const effective = resolveEffectiveRoute(config, route.key, viewer)
    if (!effective || !effective.enabled || !effective.targetModelKey) continue
    if (type === 'llm' && isVideoUnderstandingOnlyLlmRoute(effective.key, effective.targetModelKey)) {
      continue
    }
    const runtime = modelsByKey.get(effective.targetModelKey)
    if (!runtime || runtime.type !== type || !isUsableRuntimeModel(config, runtime.provider, runtime.modelId)) {
      continue
    }
    const routeModelId = effective.key.split('::').slice(1).join('::')
    selectable.push({
      modelKey: effective.key,
      modelId: routeModelId,
      name: effective.displayName || customerModelDisplayName(effective.key, routeModelId),
      ...(effective.description ? { description: effective.description } : {}),
      ...(effective.badge ? { badge: effective.badge } : {}),
      ...(effective.isDefault ? { isDefault: true } : {}),
      retailMultiplier: effective.retailMultiplier,
      type,
      runtimeModelKey: effective.targetModelKey,
    })
  }
  return selectable
}

export function resolvePlatformDefaultModelKey(
  config: PlatformServiceConfigResponse,
  type: SelectableModelType,
  viewer?: ModelViewerContext | null,
): string {
  const selectable = listSelectableModelsForViewer(config, type, viewer)
  if (selectable.length === 0) return ''
  const explicitDefault = selectable.find((model) => model.isDefault === true)
  if (explicitDefault) return explicitDefault.modelKey
  // Internal viewers use raw provider keys: match the global catalog default route's targetModelKey
  if (isInternalModelViewer(config, viewer)) {
    const globalDefault = getEffectiveCatalogRoutes(config).find(
      (route) => route.type === type && route.isDefault && route.enabled && route.targetModelKey,
    )
    if (globalDefault) {
      const matched = selectable.find((model) => model.modelKey === globalDefault.targetModelKey)
      if (matched) return matched.modelKey
    }
  }
  return selectable[0].modelKey
}

export function resolveSelectableModelKeyForViewer(
  config: PlatformServiceConfigResponse,
  modelKey: string,
  type: SelectableModelType,
  viewer?: ModelViewerContext | null,
): string {
  if (!modelKey) return resolvePlatformDefaultModelKey(config, type, viewer)
  const selectable = listSelectableModelsForViewer(config, type, viewer)
  if (selectable.some((model) => model.modelKey === modelKey)) return modelKey
  if (isInternalModelViewer(config, viewer)) {
    const effective = resolveEffectiveRoute(config, modelKey, viewer)
    if (effective && effective.type === type && effective.targetModelKey) {
      if (selectable.some((model) => model.modelKey === effective.targetModelKey)) {
        return effective.targetModelKey
      }
    }
    return resolvePlatformDefaultModelKey(config, type, viewer)
  }
  // Customer / team-mapped compatibility: map a legacy direct provider::modelId or
  // nori::* key to the visible model currently routed to it.
  const matchedByTarget = selectable.find((model) => (
    model.mappedTargetModelKey === modelKey || model.runtimeModelKey === modelKey
  ))
  if (matchedByTarget) return matchedByTarget.modelKey
  return resolvePlatformDefaultModelKey(config, type, viewer)
}

export function listSelectableModelAliasesForViewer(
  config: PlatformServiceConfigResponse,
  viewer?: ModelViewerContext | null,
): Record<string, string> {
  if (!isInternalModelViewer(config, viewer)) return {}
  const selectableVideo = listSelectableModelsForViewer(config, 'video', viewer)
  const selectableImage = listSelectableModelsForViewer(config, 'image', viewer)
  const selectableLlm = listSelectableModelsForViewer(config, 'llm', viewer)
  const selectableKeys = new Set([...selectableVideo, ...selectableImage, ...selectableLlm].map((model) => model.modelKey))
  const aliases: Record<string, string> = {}
  for (const route of getEffectiveCatalogRoutes(config)) {
    if (route.type !== 'video' && route.type !== 'image' && route.type !== 'llm') continue
    const effective = resolveEffectiveRoute(config, route.key, viewer)
    const target = effective?.targetModelKey || route.targetModelKey || ''
    if (target && selectableKeys.has(target) && route.key !== target) {
      aliases[route.key] = target
    }
  }
  const ownerId = viewer?.workspaceOwnerId?.trim() || viewer?.actorId?.trim() || viewer?.userId?.trim() || ''
  const workspaceMapping = ownerId ? config.teamModelMappings?.[ownerId] : undefined
  if (workspaceMapping?.entries?.length) {
    for (const entry of workspaceMapping.entries) {
      if (!entry.aliasId || !entry.targetModelKey) continue
      const aliasKey = `team::${entry.aliasId}`
      const resolvedTarget = aliases[entry.targetModelKey] || entry.targetModelKey
      if (selectableKeys.has(resolvedTarget) && aliasKey !== resolvedTarget) {
        aliases[aliasKey] = resolvedTarget
      }
    }
  }
  return aliases
}

export function resolveModelKeyForViewer(
  config: PlatformServiceConfigResponse,
  requestedModelKey: string,
  type: SelectableModelType,
  viewer?: ModelViewerContext | null,
): { allowed: true; modelKey: string; runtimeModelKey: string } | { allowed: false; reason: string } {
  const normalized = requestedModelKey.trim()
  if (!normalized) return { allowed: false, reason: '模型参数不能为空。' }
  const selectable = listSelectableModelsForViewer(config, type, viewer)
  const direct = selectable.find((model) => model.modelKey === normalized)
  if (direct) {
    return { allowed: true, modelKey: direct.modelKey, runtimeModelKey: direct.runtimeModelKey }
  }
  if (isInternalModelViewer(config, viewer)) {
    const teamMapped = resolveTeamMappedModelForViewer(config, normalized, type, viewer)
    if (teamMapped) {
      return {
        allowed: true,
        modelKey: teamMapped.mappedTargetModelKey || teamMapped.runtimeModelKey,
        runtimeModelKey: teamMapped.runtimeModelKey,
      }
    }
    const effective = resolveEffectiveRoute(config, normalized, viewer)
    if (effective && effective.type === type && effective.targetModelKey) {
      const matched = selectable.find((model) => model.modelKey === effective.targetModelKey)
      if (matched) {
        return { allowed: true, modelKey: matched.modelKey, runtimeModelKey: matched.runtimeModelKey }
      }
    }
    const parsedDirect = parseModelKeyStrict(normalized)
    if (parsedDirect && !isUsableRuntimeModel(config, parsedDirect.provider, parsedDirect.modelId)) {
      return { allowed: false, reason: '所选模型对应的底层供应商尚未配置有效密钥或 EP（MODEL_PROVIDER_NOT_READY）。' }
    }
    return { allowed: false, reason: '所选模型当前已关闭、不可用或未配置密钥。' }
  }
  const managerTeamMapped = resolveTeamMappedModelForViewer(config, normalized, type, viewer)
  if (managerTeamMapped) {
    return {
      allowed: true,
      modelKey: managerTeamMapped.mappedTargetModelKey || managerTeamMapped.modelKey,
      runtimeModelKey: managerTeamMapped.runtimeModelKey,
    }
  }
  // Customer / team-mapped compatibility: allow a legacy saved canvas node pointing
  // at a direct provider::modelId or nori::* key ONLY when it matches an active
  // allowed model's target/runtime key, transparently upgrading it.
  const compat = selectable.find((model) => (
    model.mappedTargetModelKey === normalized || model.runtimeModelKey === normalized
  ))
  if (compat) {
    return { allowed: true, modelKey: compat.modelKey, runtimeModelKey: compat.runtimeModelKey }
  }
  const effective = resolveEffectiveRoute(config, normalized, viewer)
  if (effective && effective.enabled && effective.targetModelKey) {
    const parsedTarget = parseModelKeyStrict(effective.targetModelKey)
    if (parsedTarget && !isUsableRuntimeModel(config, parsedTarget.provider, parsedTarget.modelId)) {
      return { allowed: false, reason: '模型底层通道未配置有效密钥或 EP（MODEL_PROVIDER_NOT_READY），请联系管理员。' }
    }
  }
  return { allowed: false, reason: '当前账号无权使用该模型，请选择可用模型。' }
}
