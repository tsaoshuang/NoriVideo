import { parseModelKeyStrict, type UnifiedModelType } from '@/lib/model-config-contract'
import { sanitizePublicError } from '@/lib/errors/sanitize-public-error'
import { KUAIZI_SEEDANCE_25_INTL_MODEL_ID } from '@/lib/providers/kuaizi/catalog'
import { resolveOpenLuxKeyGroupForModel } from '@/lib/providers/openlux/groups'
import type { PlatformServiceConfigResponse } from './config'
import {
  isInternalModelViewer,
  resolveEffectiveRoute,
  resolveTeamMappedModelForViewer,
  type ModelViewerContext,
} from './model-selection'
import { isTeamModelKey } from './team-model-mappings-contract'

export type CachedProviderHealth = {
  targetType: string
  targetId: string
  status: string
  message?: string | null
  checkedAt?: string | Date
}

export type ConfiguredModelAvailability = {
  configured: boolean
  available: boolean
  runtimeModelKey: string | null
  healthStatus: 'healthy' | 'unhealthy' | 'unknown'
  healthMessage: string | null
  healthCheckedAt: string | null
  unavailableReason: string | null
}

const MODEL_HEALTH_FRESH_MS = 15 * 60 * 1000

function compact(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function checkedAt(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString()
  if (typeof value !== 'string' || !value.trim()) return null
  const parsed = new Date(value)
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null
}

/**
 * Resolve generation availability from the administrator-owned service config
 * and the latest persisted health probe. This is intentionally read-only: a
 * creative-surface request must never trigger a paid or high-latency probe.
 */
export function resolveConfiguredModelAvailability(input: {
  modelKey: string
  type: Extract<UnifiedModelType, 'llm' | 'image' | 'video' | 'audio'>
  config: PlatformServiceConfigResponse
  health: readonly CachedProviderHealth[]
  now?: Date
  redactProviderNames?: boolean
  viewer?: ModelViewerContext | null
}): ConfiguredModelAvailability {
  const redact = input.redactProviderNames === true
  const safeReason = (internal: string, generic: string) => (redact ? generic : internal)
  const safeMessage = (message: string | null) => (message && redact ? sanitizePublicError(message) : message)
  const effectiveRoute = resolveEffectiveRoute(input.config, input.modelKey, input.viewer)
  const internalViewer = isInternalModelViewer(input.config, input.viewer)
  const teamMapped = isTeamModelKey(input.modelKey)
    ? resolveTeamMappedModelForViewer(input.config, input.modelKey, input.type, input.viewer)
    : null
  const runtimeModelKey = teamMapped
    ? compact(teamMapped.runtimeModelKey)
    : effectiveRoute
      ? compact(effectiveRoute.targetModelKey)
      : compact(input.config.modelRouting?.[input.modelKey as keyof typeof input.config.modelRouting])
        || parseModelKeyStrict(input.modelKey)?.modelKey
        || ''
  if (effectiveRoute && !internalViewer && !teamMapped && !effectiveRoute.enabled) {
    return {
      configured: true,
      available: false,
      runtimeModelKey: runtimeModelKey || null,
      healthStatus: 'unknown',
      healthMessage: null,
      healthCheckedAt: null,
      unavailableReason: '该模型已在平台下架或未对当前账号开放。',
    }
  }
  if (!runtimeModelKey) {
    return {
      configured: false,
      available: false,
      runtimeModelKey: null,
      healthStatus: 'unknown',
      healthMessage: null,
      healthCheckedAt: null,
      unavailableReason: '管理员尚未为该模型配置运行模型。',
    }
  }

  const runtime = parseModelKeyStrict(runtimeModelKey)
  const configuredModel = runtime
    ? input.config.models.find((model) => (
        model.provider === runtime.provider
        && model.modelId === runtime.modelId
        && model.type === input.type
      ))
    : null
  if (!runtime || !configuredModel) {
    return {
      configured: false,
      available: false,
      runtimeModelKey,
      healthStatus: 'unknown',
      healthMessage: null,
      healthCheckedAt: null,
      unavailableReason: '模型路由未指向一个已配置的同类型模型。',
    }
  }

  const provider = input.config.providers.find((item) => item.id === runtime.provider)
  const openLuxKeyGroup = runtime.provider === 'openlux' ? resolveOpenLuxKeyGroupForModel(runtime.modelId) : 'default'
  const providerHasKey = Boolean(
    provider?.hasApiKey
    || (runtime.provider === 'openlux' && openLuxKeyGroup !== 'default' && provider?.groupApiKeyStatus?.[openLuxKeyGroup]),
  )
  if (!provider || !providerHasKey) {
    return {
      configured: false,
      available: false,
      runtimeModelKey,
      healthStatus: 'unknown',
      healthMessage: null,
      healthCheckedAt: null,
      unavailableReason: safeReason(`服务 ${provider?.name || runtime.provider} 尚未配置有效 API Key。`, '该模型暂不可用，请联系管理员。'),
    }
  }
  if (runtime.provider === 'kuaizi' && runtime.modelId === KUAIZI_SEEDANCE_25_INTL_MODEL_ID && !compact(provider.seedance25IntlKzep)) {
    return {
      configured: false,
      available: false,
      runtimeModelKey,
      healthStatus: 'unknown',
      healthMessage: null,
      healthCheckedAt: null,
      unavailableReason: safeReason('服务 Kuaizi API 尚未配置 Seedance 2.5 国际版 EP (kzep)。', '该模型暂不可用，请联系管理员。'),
    }
  }
  const hasV2Routes = Array.isArray(input.config.catalogRoutes) && input.config.catalogRoutes.length > 0
  if (
    !hasV2Routes
    && input.type === 'video'
    && internalViewer
    && input.config.modelEnabled?.[runtimeModelKey] !== true
  ) {
    return {
      configured: true,
      available: false,
      runtimeModelKey,
      healthStatus: 'unknown',
      healthMessage: null,
      healthCheckedAt: null,
      unavailableReason: '该视频模型已在「模型与路由」中关闭。',
    }
  }

  const latestHealth = input.health.find((item) => (
    item.targetType === 'provider' && item.targetId === runtime.provider
  ))
  const healthCheckedAt = checkedAt(latestHealth?.checkedAt)
  const checkedTime = healthCheckedAt ? new Date(healthCheckedAt).getTime() : Number.NaN
  const nowTime = (input.now || new Date()).getTime()
  const configTime = input.config.updatedAt ? new Date(input.config.updatedAt).getTime() : Number.NaN
  const freshByAge = Number.isFinite(checkedTime)
    && checkedTime <= nowTime + 60_000
    && nowTime - checkedTime <= MODEL_HEALTH_FRESH_MS
  const freshForConfig = !Number.isFinite(configTime) || checkedTime >= configTime
  const healthIsFresh = freshByAge && freshForConfig
  const healthStatus = healthIsFresh && latestHealth?.status === 'healthy'
    ? 'healthy'
    : healthIsFresh && latestHealth?.status === 'unhealthy'
      ? 'unhealthy'
      : 'unknown'
  const cachedMessage = compact(latestHealth?.message)
  const healthMessage = !healthIsFresh && latestHealth
    ? `上次检测结果已过期${cachedMessage ? `：${cachedMessage}` : ''}`
    : cachedMessage || null
  const publicHealthMessage = safeMessage(healthMessage)
  if (healthStatus === 'unhealthy') {
    return {
      configured: true,
      available: false,
      runtimeModelKey,
      healthStatus,
      healthMessage: publicHealthMessage,
      healthCheckedAt,
      unavailableReason: publicHealthMessage || safeReason(`服务 ${provider.name} 最近一次健康检测失败。`, '该模型当前服务异常，请稍后重试。'),
    }
  }

  return {
    configured: true,
    available: true,
    runtimeModelKey,
    healthStatus,
    healthMessage: publicHealthMessage,
    healthCheckedAt,
    unavailableReason: null,
  }
}
