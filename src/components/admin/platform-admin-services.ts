import type { CanvasAgentModelCatalog, CanvasAgentModelSettings } from '@/lib/canvas-agent/model-catalog'
import type {
  CatalogModelType,
  CustomerRouteOverrideEntry,
  OpenLuxGroupBindingKey,
  OpenLuxGroupStrategy,
  PlatformModelRouteEntry,
  RouteFixedRetailPrice,
  RoutePricingMode,
} from '@/lib/service-config'
import type {
  RoutePricingHealth,
  RuntimeModelCapabilityAndPriceSummary,
} from '@/lib/platform-services/route-pricing-summary'

export type {
  CatalogModelType,
  CustomerRouteOverrideEntry,
  OpenLuxGroupBindingKey,
  OpenLuxGroupStrategy,
  PlatformModelRouteEntry,
  RouteFixedRetailPrice,
  RoutePricingHealth,
  RoutePricingMode,
  RuntimeModelCapabilityAndPriceSummary,
}

export interface OpenLuxPricingSnapshotView {
  version: 1
  sourceBaseUrl: string
  usdExchangeRate: number
  strategy: OpenLuxGroupStrategy
  syncedAt: string
  lastSyncAttemptAt: string
  lastSyncError: string | null
  groupRatios: Record<string, number>
  summary: {
    totalTracked: number
    availableCount: number
    delistedCount: number
    warningCount: number
    changedCount: number
  }
}

export type ModelType = 'llm' | 'image' | 'video' | 'audio' | 'lipsync'

export const PROVIDER_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  openlux: 'OpenLux',
  kuaizi: 'Kuaizi',
  topenrouter: 'TopenRouter',
  bytestream: 'ByteStream',
  ark: '火山方舟 Ark',
}
export type DefaultField = 'analysisModel' | 'characterModel' | 'locationModel' | 'storyboardModel' | 'editModel' | 'videoModel' | 'audioModel' | 'lipSyncModel'

export interface BusinessModelDraft {
  key: string
  name: string
  customerName?: string
  description: string
  type: 'llm' | 'image' | 'video' | 'audio'
  tier: 'mini' | 'fast' | 'standard' | 'pro'
}

export type AdminServicesSection = 'providers' | 'models' | 'customers' | 'usage' | 'all'

export interface ModelViewUser {
  id: string
  name: string
  role: string
  workspaceOwnerId?: string | null
  subAccountCount?: number
}

export interface ProviderDraft {
  id: string
  name: string
  baseUrl?: string
  assetGroupId?: string
  seedance25IntlKzep?: string
  officialDiscountRate?: number
  openluxGroupStrategy?: OpenLuxGroupStrategy
  openluxGroupBindings?: Partial<Record<OpenLuxGroupBindingKey, string>>
  hasApiKey: boolean
  groupApiKeyStatus?: Record<string, boolean>
}

export interface ModelDraft {
  modelId: string
  modelKey?: string
  name?: string
  type: ModelType
  provider: string
  llmProtocol?: 'responses' | 'chat-completions'
}

export interface ServiceConfig {
  sourceFile: string
  updatedAt: string | null
  providers: ProviderDraft[]
  models: ModelDraft[]
  defaultModels: Partial<Record<DefaultField, string>>
  businessModels: BusinessModelDraft[]
  catalogRoutes?: PlatformModelRouteEntry[]
  customerRouteOverrides?: Record<string, Record<string, CustomerRouteOverrideEntry>>
  modelRouting: Record<string, string>
  modelEnabled?: Record<string, boolean>
  customerVisibleModels?: Record<string, boolean>
  internalModelViewUserIds?: string[]
  customerModelOverrides?: Record<string, Record<string, boolean>>
  customerModelRoutingOverrides?: Record<string, Record<string, string>>
  agentModels?: Record<string, CanvasAgentModelSettings>
  canvasAgentModelCatalog?: CanvasAgentModelCatalog
  storage: {
    type: 'tos'
    endpoint: string
    publicEndpoint: string
    cdnDomain: string
    cdnAuthType: 'none' | 'volc-type-a'
    region: string
    bucket: string
    forcePathStyle: boolean
    hasAccessKey: boolean
    hasSecretKey: boolean
    hasCdnAuthKey: boolean
  }

}

export interface HealthRow {
  targetType: 'provider' | 'storage'
  targetId: string
  status: 'healthy' | 'unhealthy'
  latencyMs: number | null
  message: string | null
  checkedAt: string
}

export interface UsageRow {
  provider: string
  modelKey: string | null
  serviceType: string
  operation: string
  calls: number
  success: number
  failed: number
  inputTokens: number
  outputTokens: number
  units: number
  averageLatencyMs: number | null
  lastUsedAt: string
  cost: number
}

export interface UsageTypeAmount {
  type: string
  label: string
  calls: number
  cost: number
  lastUsedAt: string | null
}

export interface ProviderUsageTypeAmount {
  serviceType: string
  calls: number
  cost: number
  units: number
}

export interface ProviderUsageAmount {
  provider: string
  calls: number
  success: number
  failed: number
  cost: number
  byType: ProviderUsageTypeAmount[]
}

export interface UsageOverview {
  rangeDays: number
  collectedSince: string
  summary: {
    calls: number
    success: number
    failed: number
    cost: number
    averageLatencyMs: number | null
    byType: UsageTypeAmount[]
  }
  rows: UsageRow[]
  byProvider: ProviderUsageAmount[]
  storage: { objectCount: number; knownBytes: number }
}

export interface ServicesPayload {
  config: ServiceConfig
  health: HealthRow[]
  usage: UsageOverview
  modelViewUsers?: ModelViewUser[]
  runtimeModelSummaries?: Record<string, RuntimeModelCapabilityAndPriceSummary>
  openluxPricingSnapshot?: OpenLuxPricingSnapshotView | null
}

export interface ModelDiscoveryPayload {
  providerId: string
  availableCount: number
  models: ModelDraft[]
}

export const MODEL_TYPE_LABELS: Record<ModelType, string> = {
  llm: '文本 LLM',
  image: '图片',
  video: '视频',
  audio: '语音',
  lipsync: '口型同步',
}

export const MODEL_TIER_LABELS: Record<BusinessModelDraft['tier'], string> = {
  mini: 'Mini',
  fast: 'Fast',
  standard: '标准',
  pro: 'Pro',
}

export const MODEL_TIER_TONES: Record<BusinessModelDraft['tier'], string> = {
  mini: 'nori-admin-tier is-mini',
  fast: 'nori-admin-tier is-fast',
  standard: 'nori-admin-tier is-standard',
  pro: 'nori-admin-tier is-pro',
}

export function modelKey(model: ModelDraft) {
  return `${model.provider}::${model.modelId}`
}

export function formatNumber(value: number) {
  return new Intl.NumberFormat('zh-CN', { notation: value >= 100_000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(value)
}

export function formatBytes(value: number) {
  if (!value) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1)
  return `${(value / 1024 ** index).toFixed(index > 1 ? 1 : 0)} ${units[index]}`
}

export function formatDate(value: string | null) {
  if (!value) return '尚未检测'
  return new Date(value).toLocaleString('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai',
  })
}

export function errorText(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback
}

export function fmtCnyAdmin(v: number): string {
  if (!Number.isFinite(v)) return '--'
  if (v >= 10) return `¥${v.toFixed(2).replace(/\.?0+$/, '')}`
  if (v >= 0.1) return `¥${v.toFixed(2)}`
  return `¥${v.toFixed(3).replace(/0+$/, '')}`
}

export function computeRouteRetailPreview(
  summary: RuntimeModelCapabilityAndPriceSummary | undefined,
  route: Pick<PlatformModelRouteEntry, 'type' | 'retailMultiplier' | 'pricingMode' | 'fixedRetailPrice'>,
): {
  retailCnyText: string
  retailPointsText: string
  health: RoutePricingHealth
  healthLabel: string
  antiInversion: boolean
} {
  if (!summary) {
    return { retailCnyText: '未选通道', retailPointsText: '--', health: 'danger', healthLabel: '未配置通道', antiInversion: false }
  }
  if (summary.delisted) {
    return { retailCnyText: '上游已下架', retailPointsText: '--', health: 'danger', healthLabel: '上游下架', antiInversion: false }
  }
  if (summary.sampleUpstreamCny === null) {
    return { retailCnyText: '未定价', retailPointsText: '--', health: 'danger', healthLabel: '未定价', antiInversion: false }
  }

  const upstream = summary.sampleUpstreamCny
  const mode: RoutePricingMode = route.pricingMode === 'fixed' ? 'fixed' : 'multiplier'
  const mult = typeof route.retailMultiplier === 'number' && Number.isFinite(route.retailMultiplier) && route.retailMultiplier >= 1
    ? route.retailMultiplier
    : 1

  const classify = (retail: number, baseUp: number, isParity: boolean, clamped: boolean): { health: RoutePricingHealth; healthLabel: string } => {
    if (clamped || retail + 1e-9 < baseUp) return { health: 'danger', healthLabel: '倒挂保护中' }
    if (isParity || Math.abs(retail - baseUp) <= 1e-9) return { health: 'parity', healthLabel: '1.0x 平价' }
    if (retail * 0.7 + 1e-9 >= baseUp * 1.25) return { health: 'healthy', healthLabel: '健康' }
    return { health: 'thin', healthLabel: '偏薄预警' }
  }

  if (mode === 'fixed' && route.fixedRetailPrice) {
    if (summary.type === 'llm') {
      const upIn = summary.sampleInputCny ?? 0
      const upOut = summary.sampleOutputCny ?? 0
      const fixedIn = route.fixedRetailPrice.inputPerMillionCny ?? upIn
      const fixedOut = route.fixedRetailPrice.outputPerMillionCny ?? upOut
      const antiInversion = fixedIn + 1e-9 < upIn || fixedOut + 1e-9 < upOut
      const effIn = Math.max(fixedIn, upIn)
      const effOut = Math.max(fixedOut, upOut)
      const { health, healthLabel } = classify(effOut, upOut, false, antiInversion)
      return {
        retailCnyText: `入 ${fmtCnyAdmin(effIn)} / 出 ${fmtCnyAdmin(effOut)}`,
        retailPointsText: `${Math.round(effIn * 100)}/${Math.round(effOut * 100)} 分/M`,
        health,
        healthLabel,
        antiInversion,
      }
    }
    const fixedFlat = route.fixedRetailPrice.flatCny ?? upstream
    const antiInversion = fixedFlat + 1e-9 < upstream
    const eff = Math.max(fixedFlat, upstream)
    const { health, healthLabel } = classify(eff, upstream, false, antiInversion)
    return {
      retailCnyText: `${fmtCnyAdmin(eff)}/${summary.sampleUnit}`,
      retailPointsText: `${Math.round(eff * 100)} 积分/${summary.sampleUnit}`,
      health,
      healthLabel,
      antiInversion,
    }
  }

  const isParity = Math.abs(mult - 1) < 1e-6
  if (summary.type === 'llm' && typeof summary.sampleInputCny === 'number' && typeof summary.sampleOutputCny === 'number') {
    const effIn = Math.round(summary.sampleInputCny * mult * 10_000) / 10_000
    const effOut = Math.round(summary.sampleOutputCny * mult * 10_000) / 10_000
    const { health, healthLabel } = classify(effOut, summary.sampleOutputCny, isParity, false)
    return {
      retailCnyText: `入 ${fmtCnyAdmin(effIn)} / 出 ${fmtCnyAdmin(effOut)}`,
      retailPointsText: `${Math.round(effIn * 100)}/${Math.round(effOut * 100)} 分/M`,
      health,
      healthLabel,
      antiInversion: false,
    }
  }

  const retail = Math.round(upstream * mult * 10_000) / 10_000
  const { health, healthLabel } = classify(retail, upstream, isParity, false)
  return {
    retailCnyText: `${fmtCnyAdmin(retail)}/${summary.sampleUnit}`,
    retailPointsText: `${Math.round(retail * 100)} 积分/${summary.sampleUnit}`,
    health,
    healthLabel,
    antiInversion: false,
  }
}
