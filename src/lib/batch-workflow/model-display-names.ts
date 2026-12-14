import type { PlatformModelRouteEntry } from '@/lib/service-config'
import { getRawProviderKey } from '@/lib/model-provider-contract'
import { resolveOpenLuxKeyGroupForModel } from '@/lib/providers/openlux/groups'
import { getPlatformServiceConfigResponse, type PlatformServiceConfigResponse } from '@/lib/platform-services/config'
import * as modelSelection from '@/lib/platform-services/model-selection'
import type { ModelViewerContext } from '@/lib/platform-services/model-selection'
import {
  composeTeamModelKey,
  isSubaccountViewer,
  parseTeamModelKey,
  type TeamSubaccountModelMapping,
} from '@/lib/platform-services/team-model-mappings-contract'
import type { BatchItemStageOutputs, WorkflowModelConfig } from './types'

const KUAIZI_SEEDANCE_25_INTL_MODEL_ID = 'doubao-seedance-2-5-260628-intl'
const OPAQUE_ALIAS_SLUG_RE = /^m_[a-z0-9_-]{4,}$/i

export interface ResolveModelDisplayNameOptions {
  runWorkspaceOwnerId?: string
  runCreatedById?: string
  viewer?: ModelViewerContext | null
}

function readOptionalExport<T>(mod: Record<string, unknown>, name: string): T | null {
  try {
    const value = mod[name]
    return typeof value === 'function' ? (value as T) : null
  } catch {
    return null
  }
}

function safeIsInternalViewer(
  platformConfig: PlatformServiceConfigResponse,
  viewer?: ModelViewerContext | null,
): boolean {
  if (!viewer) return false
  const fn = readOptionalExport<typeof modelSelection.isInternalModelViewer>(
    modelSelection as Record<string, unknown>,
    'isInternalModelViewer',
  )
  if (!fn) return false
  try {
    return fn(platformConfig, viewer)
  } catch {
    return false
  }
}

function safeResolveEffectiveRoute(
  platformConfig: PlatformServiceConfigResponse,
  routeKey: string,
  viewer?: ModelViewerContext | null,
) {
  if (!viewer) return null
  const fn = readOptionalExport<typeof modelSelection.resolveEffectiveRoute>(
    modelSelection as Record<string, unknown>,
    'resolveEffectiveRoute',
  )
  if (!fn) return null
  try {
    return fn(platformConfig, routeKey, viewer)
  } catch {
    return null
  }
}

function safeProviderDisplayName(runtimeModelKey: string, modelId: string): string {
  const fn = readOptionalExport<typeof modelSelection.providerModelDisplayName>(
    modelSelection as Record<string, unknown>,
    'providerModelDisplayName',
  )
  if (fn) {
    return fn(runtimeModelKey, modelId)
  }
  const sep = runtimeModelKey.indexOf('::')
  const provider = sep >= 0 ? runtimeModelKey.slice(0, sep) : runtimeModelKey
  return `${provider} · ${modelId}`
}

function safeCustomerDisplayName(modelKey: string, fallbackModelId?: string): string {
  const fn = readOptionalExport<typeof modelSelection.customerModelDisplayName>(
    modelSelection as Record<string, unknown>,
    'customerModelDisplayName',
  )
  const raw = fn
    ? fn(modelKey, fallbackModelId)
    : (fallbackModelId || modelKey.split('::').slice(1).join('::') || modelKey)
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (!trimmed || OPAQUE_ALIAS_SLUG_RE.test(trimmed)) return ''
  return trimmed
}

function readCatalogRoutes(
  platformConfig: Partial<PlatformServiceConfigResponse> | null | undefined,
): PlatformModelRouteEntry[] {
  if (!platformConfig || typeof platformConfig !== 'object') return []
  if (Array.isArray(platformConfig.catalogRoutes) && platformConfig.catalogRoutes.length > 0) {
    return platformConfig.catalogRoutes
  }
  const businessModels = Array.isArray(platformConfig.businessModels) ? platformConfig.businessModels : []
  return businessModels.map((business, idx) => ({
    key: business.key,
    type: business.type,
    displayName: business.customerName || safeCustomerDisplayName(business.key) || business.key,
    description: business.description,
    targetModelKey: (platformConfig.modelRouting?.[business.key as keyof typeof platformConfig.modelRouting] || '').trim(),
    enabled: platformConfig.customerVisibleModels?.[business.key] === true,
    sortOrder: idx,
  }))
}

function isUsableRuntimeModel(
  platformConfig: PlatformServiceConfigResponse,
  providerId: string,
  modelId: string,
): boolean {
  const providers = Array.isArray(platformConfig.providers) ? platformConfig.providers : []
  const provider = providers.find((item) => item?.id === providerId)
  if (!provider) return false
  if (providerId === 'openlux') {
    const group = resolveOpenLuxKeyGroupForModel(modelId)
    const hasKey = provider.hasApiKey === true || (group !== 'default' && provider.groupApiKeyStatus?.[group] === true)
    if (!hasKey) return false
  } else if (!provider.hasApiKey) {
    return false
  }
  if (
    providerId === 'kuaizi'
    && modelId === KUAIZI_SEEDANCE_25_INTL_MODEL_ID
    && !provider.seedance25IntlKzep?.trim()
  ) {
    return false
  }
  return true
}

function resolveTeamEntryDisplayName(
  mapping: TeamSubaccountModelMapping | undefined,
  aliasId: string,
  subaccountId: string,
): string {
  if (!mapping || !Array.isArray(mapping.entries)) return ''
  const entry = mapping.entries.find((item) => item?.aliasId === aliasId)
  if (!entry) return ''
  const overrideName = subaccountId
    ? mapping.subaccountOverrides?.[subaccountId]?.[aliasId]?.displayName?.trim() || ''
    : ''
  return overrideName || entry.displayName?.trim() || ''
}

function resolveTeamAliasDisplayName(
  platformConfig: PlatformServiceConfigResponse,
  aliasId: string,
  options?: ResolveModelDisplayNameOptions,
): string {
  const teamMappings = platformConfig.teamModelMappings
  if (!teamMappings || typeof teamMappings !== 'object') return ''

  const ownerId = (options?.runWorkspaceOwnerId || options?.viewer?.workspaceOwnerId || '').trim()
  const viewerActorId = isSubaccountViewer(options?.viewer)
    ? (options?.viewer?.actorId || options?.viewer?.userId || '').trim()
    : ''
  const subaccountId = (options?.runCreatedById || viewerActorId).trim()

  if (ownerId && teamMappings[ownerId]) {
    const ownerResolved = resolveTeamEntryDisplayName(teamMappings[ownerId], aliasId, subaccountId)
    if (ownerResolved) return ownerResolved
  }

  for (const mapping of Object.values(teamMappings)) {
    const fallbackResolved = resolveTeamEntryDisplayName(
      mapping,
      aliasId,
      ownerId ? '' : subaccountId,
    )
    if (fallbackResolved) return fallbackResolved
  }

  return ''
}

function findRouteByTargetModelKey(
  routes: readonly PlatformModelRouteEntry[],
  targetModelKey: string,
): PlatformModelRouteEntry | undefined {
  const matches = routes.filter((route) => route.targetModelKey === targetModelKey)
  if (matches.length === 0) return undefined
  matches.sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
    return (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
  })
  return matches[0]
}

function resolveCatalogRouteDisplayName(
  platformConfig: PlatformServiceConfigResponse,
  route: PlatformModelRouteEntry,
  internalViewer: boolean,
  viewer?: ModelViewerContext | null,
): string {
  if (internalViewer) {
    const targetKey = (route.targetModelKey || '').trim()
    if (targetKey) {
      const targetModelId = targetKey.split('::').slice(1).join('::') || targetKey
      return safeProviderDisplayName(targetKey, targetModelId).trim()
    }
    return (route.displayName || '').trim() || safeCustomerDisplayName(route.key)
  }

  const effectiveName = (safeResolveEffectiveRoute(platformConfig, route.key, viewer)?.displayName || '').trim()
  const label = effectiveName || (route.displayName || '').trim() || safeCustomerDisplayName(route.key)
  return label && !OPAQUE_ALIAS_SLUG_RE.test(label) ? label : ''
}

export function resolveModelDisplayNameMapForKeys(
  platformConfig: PlatformServiceConfigResponse,
  keys: Iterable<string | null | undefined>,
  options?: ResolveModelDisplayNameOptions,
): Record<string, string> {
  if (!platformConfig || typeof platformConfig !== 'object') return {}

  const routes = readCatalogRoutes(platformConfig)
  const routeByKey = new Map(routes.map((route) => [route.key, route]))
  const internalViewer = safeIsInternalViewer(platformConfig, options?.viewer)
  const result: Record<string, string> = {}

  for (const rawKey of keys) {
    const key = typeof rawKey === 'string' ? rawKey.trim() : ''
    if (!key || Object.hasOwn(result, key)) continue

    const teamParsed = parseTeamModelKey(key)
    if (teamParsed) {
      const teamLabel = resolveTeamAliasDisplayName(platformConfig, teamParsed.aliasId, options)
      if (teamLabel) result[key] = teamLabel
      continue
    }

    const matchedRoute = routeByKey.get(key)
    if (matchedRoute) {
      const routeLabel = resolveCatalogRouteDisplayName(
        platformConfig,
        matchedRoute,
        internalViewer,
        options?.viewer,
      )
      if (routeLabel) result[key] = routeLabel
      continue
    }

    if (key.startsWith('nori::')) {
      const fallbackNoriLabel = safeCustomerDisplayName(key)
      if (fallbackNoriLabel) result[key] = fallbackNoriLabel
      continue
    }

    const sep = key.indexOf('::')
    if (sep <= 0) continue
    const provider = key.slice(0, sep).trim()
    const modelId = key.slice(sep + 2).trim()
    if (!provider || !modelId) continue

    if (internalViewer) {
      const providerLabel = safeProviderDisplayName(key, modelId).trim()
      if (providerLabel) result[key] = providerLabel
      continue
    }

    const matchedByTarget = findRouteByTargetModelKey(routes, key)
    if (matchedByTarget) {
      const effectiveName = (safeResolveEffectiveRoute(platformConfig, matchedByTarget.key, options?.viewer)?.displayName || '').trim()
      const routeLabel = effectiveName || (matchedByTarget.displayName || '').trim() || safeCustomerDisplayName(key)
      if (routeLabel && !OPAQUE_ALIAS_SLUG_RE.test(routeLabel)) {
        result[key] = routeLabel
        continue
      }
    }

    const fallbackCustomerLabel = safeCustomerDisplayName(key)
    if (fallbackCustomerLabel) result[key] = fallbackCustomerLabel
  }

  return result
}

export function collectBatchRunModelKeys(run: {
  modelConfig?: Partial<WorkflowModelConfig> | null
  items?: Array<{ stageOutputs?: BatchItemStageOutputs | null } | null> | null
} | null | undefined): string[] {
  if (!run || typeof run !== 'object') return []

  const collected = new Set<string>()
  const push = (value: unknown) => {
    if (typeof value !== 'string') return
    const trimmed = value.trim()
    if (trimmed) collected.add(trimmed)
  }

  push(run.modelConfig?.textModelKey)
  push(run.modelConfig?.imageModelKey)
  push(run.modelConfig?.videoModelKey)

  if (Array.isArray(run.items)) {
    for (const item of run.items) {
      const outputs = item?.stageOutputs
      if (!outputs || typeof outputs !== 'object') continue
      push(outputs.storyboard?.videoModelKey)
      const videoGen = outputs.video_gen
      if (!videoGen || typeof videoGen !== 'object') continue
      push(videoGen.modelKey)
      if (Array.isArray(videoGen.shots)) {
        for (const shot of videoGen.shots) {
          if (!shot || typeof shot !== 'object') continue
          push((shot as { videoModelKey?: unknown }).videoModelKey)
          if (Array.isArray(shot.takes)) {
            for (const take of shot.takes) {
              push(take?.modelKey)
            }
          }
        }
      }
    }
  }

  return Array.from(collected)
}

export function resolveBatchRunModelDisplayNames(
  run: {
    modelConfig?: Partial<WorkflowModelConfig> | null
    items?: Array<{ stageOutputs?: BatchItemStageOutputs | null } | null> | null
  },
  options?: ResolveModelDisplayNameOptions,
  platformConfig?: PlatformServiceConfigResponse,
): Record<string, string> {
  let config = platformConfig
  if (!config) {
    try {
      if (typeof getPlatformServiceConfigResponse === 'function') {
        config = getPlatformServiceConfigResponse()
      }
    } catch {
      return {}
    }
  }
  if (!config || typeof config !== 'object') return {}

  const keys = collectBatchRunModelKeys(run)
  if (keys.length === 0) return {}

  return resolveModelDisplayNameMapForKeys(config, keys, options)
}

export function buildViewerModelDisplayNameMap(
  platformConfig: PlatformServiceConfigResponse,
  viewer?: ModelViewerContext | null,
): Record<string, string> {
  if (!platformConfig || typeof platformConfig !== 'object') return {}

  const map: Record<string, string> = {}
  const internalViewer = safeIsInternalViewer(platformConfig, viewer)
  const routes = readCatalogRoutes(platformConfig)

  if (internalViewer) {
    for (const mapping of Object.values(platformConfig.teamModelMappings || {})) {
      for (const entry of mapping?.entries || []) {
        const aliasId = typeof entry?.aliasId === 'string' ? entry.aliasId.trim() : ''
        const label = typeof entry?.displayName === 'string' ? entry.displayName.trim() : ''
        if (aliasId && label) {
          map[composeTeamModelKey(aliasId)] = label
        }
      }
    }

    const models = Array.isArray(platformConfig.models) ? platformConfig.models : []
    for (const model of models) {
      if (!model?.provider || !model?.modelId) continue
      if (model.type === 'llm' && getRawProviderKey(model.provider).toLowerCase() === 'ark') continue
      if (!isUsableRuntimeModel(platformConfig, model.provider, model.modelId)) continue
      const modelKey = (model.modelKey || `${model.provider}::${model.modelId}`).trim()
      const label = safeProviderDisplayName(modelKey, model.modelId).trim()
      if (modelKey && label) {
        map[modelKey] = label
      }
    }

    for (const route of routes) {
      const label = resolveCatalogRouteDisplayName(platformConfig, route, true, viewer)
      if (route.key && label) {
        map[route.key] = label
      }
    }
  } else {
    for (const route of routes) {
      const label = resolveCatalogRouteDisplayName(platformConfig, route, false, viewer)
      if (route.key && label) {
        map[route.key] = label
      }
    }
  }

  const workspaceOwnerId = (viewer?.workspaceOwnerId || viewer?.actorId || viewer?.userId || '').trim()
  const actorId = (viewer?.actorId || viewer?.userId || '').trim()
  const ownTeamMapping = workspaceOwnerId ? platformConfig.teamModelMappings?.[workspaceOwnerId] : undefined
  if (ownTeamMapping && Array.isArray(ownTeamMapping.entries)) {
    const subaccountOverrideMap = isSubaccountViewer(viewer) && actorId
      ? ownTeamMapping.subaccountOverrides?.[actorId]
      : undefined
    for (const entry of ownTeamMapping.entries) {
      const aliasId = typeof entry?.aliasId === 'string' ? entry.aliasId.trim() : ''
      if (!aliasId) continue
      const overrideName = subaccountOverrideMap?.[aliasId]?.displayName?.trim() || ''
      const label = overrideName || entry.displayName?.trim() || ''
      if (label) {
        map[composeTeamModelKey(aliasId)] = label
      }
    }
  }

  return map
}
