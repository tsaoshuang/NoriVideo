import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DELISTED_MODEL_MIGRATION_MAP } from '@/lib/delisted-models'
import {
  readServiceConfig,
  resetServiceConfigCache,
  resolveServiceConfigPath,
  type CatalogModelType,
  type CustomerRouteOverrideEntry,
  type OpenLuxGroupBindingKey,
  type OpenLuxGroupStrategy,
  type PlatformModelRouteEntry,
  type RouteFixedRetailPrice,
  type RoutePricingMode,
  type ServiceConfig,
  type ServiceConfigDefaultModels,
  type ServiceConfigLlm,
  type ServiceConfigModel,
  type ServiceConfigProvider,
  type TosCdnAuthType,
} from '@/lib/service-config'
import { logWarn } from '@/lib/logging/core'
import { resetStorageProvider } from '@/lib/storage'
import { composeModelKey, parseModelKeyStrict, type UnifiedModelType } from '@/lib/model-config-contract'
import { getRawProviderKey } from '@/lib/model-provider-contract'
import { CANVAS_AGENT_SELECTION_KEY, type CanvasAgentModelCatalog, type CanvasAgentModelSettings } from '@/lib/canvas-agent/model-catalog'
import { getCanvasAgentModelCatalog } from '@/lib/canvas-agent/model-runtime'
import { CANVAS_AGENT_MODEL_CANDIDATES } from '@/lib/canvas-agent/provider-registry'
import { KUAIZI_SEEDANCE_25_INTL_MODEL_KEY, listKuaiziCatalogModels } from '@/lib/providers/kuaizi/catalog'
import { listOpenLuxSelectableModels } from '@/lib/providers/openlux/catalog'
import {
  isOpenLuxTextKeyGroup,
  OPENLUX_TEXT_KEY_GROUPS,
  resolveOpenLuxKeyGroupForModel,
  type OpenLuxTextKeyGroup,
} from '@/lib/providers/openlux/groups'
import { listTopenrouterSelectableModels } from '@/lib/providers/topenrouter/catalog'
import { listBopbopSelectableModels } from '@/lib/providers/bopbop/catalog'
import { listBytestreamSelectableModels } from '@/lib/providers/bytestream/catalog'
import { BYTESTREAM_DEFAULT_BASE_URL } from '@/lib/providers/bytestream/client'
import {
  listNoriBusinessModels,
  NORI_DEFAULT_MODEL_KEYS,
  type NoriBusinessModelKey,
  type NoriModelTier,
} from '@/lib/nori-model-catalog'
import type { TeamSubaccountModelMapping } from './team-model-mappings-contract'
import { readTeamModelMappingsStore } from './team-model-mappings-store'

const DEFAULT_MODEL_TYPES: Record<keyof ServiceConfigDefaultModels, UnifiedModelType> = {
  analysisModel: 'llm',
  characterModel: 'image',
  locationModel: 'image',
  storyboardModel: 'image',
  editModel: 'image',
  videoModel: 'video',
  audioModel: 'audio',
  lipSyncModel: 'lipsync',
}
const PROVIDER_BASE_URLS = {
  openlux: 'https://api.openlux.ai/v1',
  kuaizi: 'https://aiopenapi.kuaizi.cn',
  topenrouter: 'https://tp-api.chinadatapay.com:8000',
  ark: 'https://ark.cn-beijing.volces.com/api/v3',
  bopbop: 'https://bopbop.tv',
  bytestream: BYTESTREAM_DEFAULT_BASE_URL,
} as const
const BASE_PLATFORM_PROVIDER_IDS = ['openlux', 'kuaizi', 'topenrouter'] as const
const PLATFORM_PROVIDER_IDS = ['openlux', 'kuaizi', 'topenrouter', 'ark', 'bopbop', 'bytestream'] as const
const LEGACY_IGNORED_PROVIDER_IDS = new Set(['tgg', 'deepseek', 'kimi', 'huimengi', 'ailink', 'openai'])
const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  openlux: 'OpenLux API',
  kuaizi: 'Kuaizi API',
  topenrouter: 'TopenRouter API',
  ark: '火山方舟 Ark',
  bopbop: 'BopBop API',
  bytestream: 'ByteStream',
}

type JsonRecord = Record<string, unknown>

export interface PlatformServiceProvider extends Omit<ServiceConfigProvider, 'apiKey' | 'groupApiKeys'> {
  hasApiKey: boolean
  groupApiKeyStatus?: Record<string, boolean>
}

export interface PlatformStorageConfig {
  type: 'tos'
  endpoint: string
  publicEndpoint: string
  cdnDomain: string
  cdnAuthType: TosCdnAuthType
  region: string
  bucket: string
  forcePathStyle: boolean
  hasAccessKey: boolean
  hasSecretKey: boolean
  hasCdnAuthKey: boolean
}

export interface PlatformServiceConfigResponse {
  sourceFile: string
  updatedAt: string | null
  providers: PlatformServiceProvider[]
  models: ServiceConfigModel[]
  defaultModels: ServiceConfigDefaultModels
  /** Single source of truth: unified platform customer-facing model routes */
  catalogRoutes: PlatformModelRouteEntry[]
  /** Sparse per-customer exception overrides keyed by customerUserId -> routeKey */
  customerRouteOverrides: Record<string, Record<string, CustomerRouteOverrideEntry>>
  businessModels: Array<{
    key: NoriBusinessModelKey
    name: string
    customerName: string
    description: string
    type: 'llm' | 'image' | 'video' | 'audio'
    tier: NoriModelTier
  }>
  modelRouting: Record<NoriBusinessModelKey | typeof CANVAS_AGENT_SELECTION_KEY, string>
  modelEnabled: Record<string, boolean>
  internalModelViewUserIds: string[]
  customerVisibleModels: Record<string, boolean>
  customerModelOverrides: Record<string, Record<string, boolean>>
  customerModelRoutingOverrides: Record<string, Record<string, string>>
  teamModelMappings?: Record<string, TeamSubaccountModelMapping>
  agentModels: Record<string, CanvasAgentModelSettings>
  canvasAgentModelCatalog: CanvasAgentModelCatalog
  storage: PlatformStorageConfig
}

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function string(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function isUsableServiceSecret(value: unknown): boolean {
  const normalized = string(value)
  if (!normalized || !/^[\x20-\x7E]+$/.test(normalized)) return false
  return !/^(?:your[-_ ]|placeholder$|replace[-_ ]?me$)/i.test(normalized)
}

function requiredString(value: unknown, field: string, max = 255): string {
  const normalized = string(value)
  if (!normalized || normalized.length > max) throw new Error(`SERVICE_CONFIG_INVALID: ${field}`)
  return normalized
}

function optionalUrl(value: unknown, field: string): string | undefined {
  const normalized = string(value)
  if (!normalized) return undefined
  let parsed: URL
  try {
    parsed = new URL(normalized)
  } catch {
    throw new Error(`SERVICE_CONFIG_INVALID: ${field} must be a valid URL`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`SERVICE_CONFIG_INVALID: ${field} must use http or https`)
  }
  return normalized.replace(/\/+$/, '')
}

function cloneConfig(config: ServiceConfig): ServiceConfig {
  return JSON.parse(JSON.stringify(config)) as ServiceConfig
}

function resolveWritablePath(): string {
  const existing = resolveServiceConfigPath()
  if (existing) return existing
  const configured = string(process.env.NORI_SERVICE_CONFIG)
  return path.isAbsolute(configured)
    ? configured
    : path.join(process.cwd(), configured || 'config/services.json')
}

export function isUsableKuaiziKzep(value: unknown): boolean {
  const normalized = string(value)
  return normalized.length > 0 && normalized.length <= 191 && /^kzep_[A-Za-z0-9_-]+$/.test(normalized)
}

export function environmentKuaiziIntlKzep(): string {
  const value = string(process.env.KUAIZI_SEEDANCE_25_INTL_KZEP)
  return isUsableKuaiziKzep(value) ? value : ''
}

export function environmentOpenLuxGroupKeys(): Partial<Record<OpenLuxTextKeyGroup, string>> {
  const result: Partial<Record<OpenLuxTextKeyGroup, string>> = {}
  for (const group of OPENLUX_TEXT_KEY_GROUPS) {
    const value = string(process.env[group.envKey])
    if (isUsableServiceSecret(value)) result[group.id] = value
  }
  return result
}

function mergeOpenLuxGroupApiKeys(
  rawGroupKeys: unknown,
  existingGroupKeys?: Record<string, string>,
): Record<string, string> | undefined {
  if (rawGroupKeys !== undefined && !isRecord(rawGroupKeys)) {
    throw new Error('SERVICE_CONFIG_INVALID: openlux.groupApiKeys must be an object')
  }
  const incoming = isRecord(rawGroupKeys) ? rawGroupKeys : {}
  for (const key of Object.keys(incoming)) {
    if (!isOpenLuxTextKeyGroup(key)) {
      throw new Error(`SERVICE_CONFIG_INVALID: unsupported OpenLux key group ${key}`)
    }
  }
  const envKeys = environmentOpenLuxGroupKeys()
  const merged: Record<string, string> = {}
  for (const group of OPENLUX_TEXT_KEY_GROUPS) {
    const chosen = [incoming[group.id], existingGroupKeys?.[group.id], envKeys[group.id]]
      .map(string)
      .find(isUsableServiceSecret) || ''
    if (chosen) merged[group.id] = chosen
  }
  return Object.keys(merged).length > 0 ? merged : undefined
}

export function environmentProviderKey(providerId: string): string {
  const providerKey = getRawProviderKey(providerId).toLowerCase()
  if (providerKey === 'openlux') return string(process.env.OPENLUX_API_KEY)
  if (providerKey === 'kuaizi') return string(process.env.KUAIZI_API_KEY)
  if (providerKey === 'topenrouter') return string(process.env.TOPENROUTER_API_KEY)
  if (providerKey === 'ark') return string(process.env.ARK_API_KEY)
  if (providerKey === 'bopbop') return string(process.env.BOPBOP_API_KEY)
  if (providerKey === 'bytestream') return string(process.env.BYTESTREAM_API_KEY)
  return ''
}

export function fixedPlatformModels(): ServiceConfigModel[] {
  return [
    // Only models with a verified pricing entry are selectable. Registered
    // models without a deterministic price stay visible in the discovery
    // catalog but cannot be routed to a paying workflow.
    ...listOpenLuxSelectableModels().map((model): ServiceConfigModel => ({
      modelId: model.modelId,
      name: model.name,
      type: model.modality,
      provider: 'openlux',
      modelKey: `openlux::${model.modelId}`,
      ...(model.modality === 'llm' ? { llmProtocol: 'chat-completions' as const } : {}),
    })),
    // Images now run on OpenLux only; Kuaizi keeps video and speech.
    ...listKuaiziCatalogModels()
      .filter((model) => model.modality !== 'llm' && model.modality !== 'image')
      .map((model): ServiceConfigModel => ({
        modelId: model.modelId,
        name: model.name,
        type: model.modality,
        provider: 'kuaizi',
        modelKey: `kuaizi::${model.modelId}`,
      })),
    ...listTopenrouterSelectableModels().map((model): ServiceConfigModel => ({
      modelId: model.modelId,
      name: model.name,
      type: 'video',
      provider: 'topenrouter',
      modelKey: `topenrouter::${model.modelId}`,
    })),
    ...listBopbopSelectableModels().map((model): ServiceConfigModel => ({
      modelId: model.modelId,
      name: model.name,
      type: model.modality,
      provider: 'bopbop',
      modelKey: `bopbop::${model.modelId}`,
    })),
    ...listBytestreamSelectableModels().map((model): ServiceConfigModel => ({
      modelId: model.modelId,
      name: model.name,
      type: model.modality,
      provider: 'bytestream',
      modelKey: `bytestream::${model.modelId}`,
    })),
    {
      modelId: 'doubao-seed-2-1-pro-260628',
      name: 'Doubao Seed 2.1 Pro (S1 视频理解)',
      type: 'llm',
      provider: 'ark',
      modelKey: 'ark::doubao-seed-2-1-pro-260628',
    },
  ]
}

// 视频模型由管理员逐个开关；未保存过开关时，沿用当前路由指向且已配置密钥的模型保持开启。
function materializeModelEnabled(
  models: ServiceConfigModel[],
  stored: Record<string, boolean> | undefined,
  routing: Record<string, string>,
  providers?: ServiceConfigProvider[],
): Record<string, boolean> {
  const routed = new Set(listNoriBusinessModels('video').map((model) => string(routing[model.key])).filter(Boolean))
  const keyedProviders = providers
    ? new Set(providers.filter((provider) => isUsableServiceSecret(provider.apiKey)).map((provider) => provider.id))
    : null
  return Object.fromEntries(models.filter((model) => model.type === 'video').map((model) => {
    const key = composeModelKey(model.provider, model.modelId)
    if (stored && Object.hasOwn(stored, key)) return [key, stored[key] === true]
    const hasKey = !keyedProviders || keyedProviders.has(model.provider)
    return [key, hasKey && routed.has(key)]
  }))
}

function normalizeInternalModelViewUserIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return Array.from(new Set(
    raw
      .map((item) => string(item))
      .filter((item) => item.length > 0 && item.length <= 191),
  )).slice(0, 100)
}

function materializeCustomerVisibleModels(
  stored: Record<string, boolean> | undefined,
  routing: Record<string, string>,
  modelEnabled: Record<string, boolean>,
  providers: ServiceConfigProvider[],
): Record<string, boolean> {
  const kuaiziKzep = providers.find((provider) => provider.id === 'kuaizi')?.seedance25IntlKzep
  return Object.fromEntries(listNoriBusinessModels().map((business) => {
    if (stored && Object.hasOwn(stored, business.key)) {
      return [business.key, stored[business.key] === true]
    }
    const target = string(routing[business.key])
    if (!target) return [business.key, false]
    if (business.type === 'video') {
      if (target === KUAIZI_SEEDANCE_25_INTL_MODEL_KEY && !isUsableKuaiziKzep(kuaiziKzep)) {
        return [business.key, false]
      }
      return [business.key, modelEnabled[target] === true]
    }
    return [business.key, true]
  }))
}

function normalizeCustomerModelOverrides(raw: unknown): Record<string, Record<string, boolean>> {
  if (!isRecord(raw)) return {}
  const validBusinessKeys = new Set<string>(listNoriBusinessModels().map((model) => model.key))
  const output: Record<string, Record<string, boolean>> = {}
  for (const [rawUserId, rawMap] of Object.entries(raw).slice(0, 500)) {
    const userId = string(rawUserId)
    if (!userId || userId.length > 191 || !isRecord(rawMap)) continue
    const inner: Record<string, boolean> = {}
    for (const [modelKey, flag] of Object.entries(rawMap)) {
      if (!validBusinessKeys.has(modelKey) || typeof flag !== 'boolean') continue
      inner[modelKey] = flag
    }
    if (Object.keys(inner).length > 0) output[userId] = inner
  }
  return output
}

function normalizeCustomerModelRoutingOverrides(
  raw: unknown,
  models: ServiceConfigModel[],
): Record<string, Record<string, string>> {
  if (!isRecord(raw)) return {}
  const businessByKey = new Map<string, ReturnType<typeof listNoriBusinessModels>[number]>(
    listNoriBusinessModels().map((model) => [model.key, model]),
  )
  const modelByKey = new Map(models.map((model) => [composeModelKey(model.provider, model.modelId), model]))
  const output: Record<string, Record<string, string>> = {}
  for (const [rawUserId, rawMap] of Object.entries(raw).slice(0, 500)) {
    const userId = string(rawUserId)
    if (!userId || userId.length > 191 || !isRecord(rawMap)) continue
    const inner: Record<string, string> = {}
    for (const [modelKey, rawTarget] of Object.entries(rawMap)) {
      const business = businessByKey.get(modelKey)
      const target = migrateDelistedRouteTarget(string(rawTarget), `customerModelRoutingOverrides:${userId}:${modelKey}`)
      if (!business || !target) continue
      const runtimeModel = modelByKey.get(target)
      if (!runtimeModel || runtimeModel.type !== business.type) continue
      inner[modelKey] = target
    }
    if (Object.keys(inner).length > 0) output[userId] = inner
  }
  return output
}

const CATALOG_MODEL_TYPES: readonly CatalogModelType[] = ['llm', 'image', 'video', 'audio']
const CATALOG_ROUTE_KEY_RE = /^nori::[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const VIDEO_DISCOUNT_PROVIDER_IDS = new Set(['kuaizi', 'topenrouter'])
const OPENLUX_BINDING_KEYS: readonly OpenLuxGroupBindingKey[] = ['default', 'aistudio-gemini-3', 'self-deployed', 'claude']
const DELISTED_TARGET_MIGRATIONS: Readonly<Record<string, string>> = DELISTED_MODEL_MIGRATION_MAP
let loggedDelistedMigration = false

function migrateDelistedRouteTarget(targetModelKey: string, context: string): string {
  const replacement = DELISTED_TARGET_MIGRATIONS[targetModelKey]
  if (!replacement) return targetModelKey
  if (!loggedDelistedMigration && typeof logWarn === 'function') {
    loggedDelistedMigration = true
    logWarn('[PlatformServices] 检测到已下架上游模型，已自动迁移至在售替代模型', {
      from: targetModelKey,
      to: replacement,
      context,
    })
  }
  return replacement
}

function normalizeFixedRetailPrice(
  raw: unknown,
  type: CatalogModelType,
  displayName: string,
  strict: boolean,
): RouteFixedRetailPrice | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!isRecord(raw)) {
    if (strict) throw new Error(`SERVICE_CONFIG_INVALID: 模型「${displayName}」的固定零售价格式无效`)
    return undefined
  }
  const next: RouteFixedRetailPrice = {}
  if (type === 'llm') {
    if (raw.inputPerMillionCny !== undefined && raw.inputPerMillionCny !== null && raw.inputPerMillionCny !== '') {
      const val = Number(raw.inputPerMillionCny)
      if (!Number.isFinite(val) || val < 0.1 || val > 500) {
        if (strict) throw new Error(`SERVICE_CONFIG_INVALID: 模型「${displayName}」的固定输入价须在 0.1–500 元/百万 token 之间`)
      } else {
        next.inputPerMillionCny = Math.round(val * 10_000) / 10_000
      }
    }
    if (raw.outputPerMillionCny !== undefined && raw.outputPerMillionCny !== null && raw.outputPerMillionCny !== '') {
      const val = Number(raw.outputPerMillionCny)
      if (!Number.isFinite(val) || val < 0.1 || val > 500) {
        if (strict) throw new Error(`SERVICE_CONFIG_INVALID: 模型「${displayName}」的固定输出价须在 0.1–500 元/百万 token 之间`)
      } else {
        next.outputPerMillionCny = Math.round(val * 10_000) / 10_000
      }
    }
  } else if (type === 'image' || type === 'audio') {
    const minFlatCny = type === 'audio' ? 0.001 : 0.01
    if (raw.flatCny !== undefined && raw.flatCny !== null && raw.flatCny !== '') {
      const val = Number(raw.flatCny)
      if (!Number.isFinite(val) || val < minFlatCny || val > 100) {
        if (strict) throw new Error(`SERVICE_CONFIG_INVALID: 模型「${displayName}」的固定单价须在 ${minFlatCny}–100 元之间`)
      } else {
        next.flatCny = Math.round(val * 10_000) / 10_000
      }
    }
  }
  return Object.keys(next).length > 0 ? next : undefined
}

function normalizeOpenLuxGroupBindings(
  raw: unknown,
  existing?: Partial<Record<OpenLuxGroupBindingKey, string>>,
  strict = false,
): Partial<Record<OpenLuxGroupBindingKey, string>> | undefined {
  if (raw === undefined) return existing
  if (raw === null) return undefined
  if (!isRecord(raw)) {
    if (strict) throw new Error('SERVICE_CONFIG_INVALID: openlux.openluxGroupBindings 必须是对象')
    return existing
  }
  const next: Partial<Record<OpenLuxGroupBindingKey, string>> = {}
  for (const key of OPENLUX_BINDING_KEYS) {
    const val = string(raw[key])
    if (val) {
      if (val.length > 128) {
        if (strict) throw new Error(`SERVICE_CONFIG_INVALID: OpenLux 分组绑定 ${key} 名称过长`)
        continue
      }
      next[key] = val
    }
  }
  return Object.keys(next).length > 0 ? next : undefined
}

export function hasProviderCredentialsForModel(
  providers: readonly ServiceConfigProvider[],
  targetModelKey: string,
): { ready: boolean; reason?: string } {
  const parsed = parseModelKeyStrict(targetModelKey)
  if (!parsed) return { ready: false, reason: '底层供应商模型格式无效' }
  const providerId = getRawProviderKey(parsed.provider).toLowerCase()
  const provider = providers.find((item) => item.id.toLowerCase() === providerId)
  if (!provider) return { ready: false, reason: `未找到供应商 ${providerId}` }
  if (providerId === 'openlux') {
    const group = resolveOpenLuxKeyGroupForModel(parsed.modelId)
    const hasKey = isUsableServiceSecret(provider.apiKey)
      || isUsableServiceSecret(environmentProviderKey('openlux'))
      || (group !== 'default' && (
        isUsableServiceSecret(provider.groupApiKeys?.[group])
        || isUsableServiceSecret(environmentOpenLuxGroupKeys()[group])
      ))
    if (!hasKey) return { ready: false, reason: 'OpenLux 尚未配置有效 API Key' }
  } else {
    const hasKey = isUsableServiceSecret(provider.apiKey) || isUsableServiceSecret(environmentProviderKey(providerId))
    if (!hasKey) {
      return { ready: false, reason: `${PROVIDER_NAMES[providerId] || providerId} 尚未配置有效 API Key` }
    }
  }
  if (parsed.modelKey === KUAIZI_SEEDANCE_25_INTL_MODEL_KEY) {
    if (!isUsableKuaiziKzep(provider.seedance25IntlKzep || environmentKuaiziIntlKzep())) {
      return { ready: false, reason: 'Kuaizi 尚未配置 Seedance 2.5 国际版 EP (kzep)' }
    }
  }
  return { ready: true }
}

function enforceSingleDefaultPerModality(routes: PlatformModelRouteEntry[]): PlatformModelRouteEntry[] {
  const byType = new Map<CatalogModelType, PlatformModelRouteEntry[]>()
  for (const type of CATALOG_MODEL_TYPES) byType.set(type, [])
  for (const route of routes) {
    byType.get(route.type)?.push({ ...route })
  }
  const output: PlatformModelRouteEntry[] = []
  for (const type of CATALOG_MODEL_TYPES) {
    const list = (byType.get(type) || []).sort((a, b) => a.sortOrder - b.sortOrder)
    let defaultKey = ''
    for (const item of list) {
      if (item.isDefault && item.enabled && item.targetModelKey) {
        defaultKey = item.key
        break
      }
    }
    if (!defaultKey) {
      const preferred = list.find((item) => item.key === NORI_DEFAULT_MODEL_KEYS[type] && item.enabled && item.targetModelKey)
      const firstEnabled = list.find((item) => item.enabled && item.targetModelKey)
      defaultKey = preferred?.key || firstEnabled?.key || ''
    }
    for (let idx = 0; idx < list.length; idx += 1) {
      const item = list[idx]
      const isDefault = Boolean(defaultKey) && item.key === defaultKey
      output.push({
        key: item.key,
        type: item.type,
        displayName: item.displayName,
        ...(item.description ? { description: item.description } : {}),
        targetModelKey: item.targetModelKey,
        enabled: item.enabled,
        ...(isDefault ? { isDefault: true } : {}),
        sortOrder: idx,
        ...(item.badge ? { badge: item.badge } : {}),
        ...(typeof item.retailMultiplier === 'number' ? { retailMultiplier: item.retailMultiplier } : {}),
        ...(item.pricingMode ? { pricingMode: item.pricingMode } : {}),
        ...(item.fixedRetailPrice ? { fixedRetailPrice: item.fixedRetailPrice } : {}),
      })
    }
  }
  return output
}

/**
 * Materializes the unified single-source-of-truth `catalogRoutes[]` from either
 * the saved v2 `catalogRoutes` array or legacy `modelRouting` + `customerVisibleModels`
 * + `modelEnabled`.
 *
 * Legacy video split repair: if a legacy video business model points to a provider
 * model disabled in `modelEnabled`, auto-marks `enabled = false` so dead channels
 * never leak to customers.
 */
const AUTO_BACKFILL_BUILTIN_ROUTES: Readonly<Record<string, { badge?: string; defaultEnabled?: boolean }>> = {
  'nori::gpt-5.6-luna': {},
  'nori::gpt-5.6-terra': {},
  'nori::gpt-5.6-sol': {},
  'nori::gpt-6-luna': {},
  'nori::gpt-6-sol': {},
  'nori::gpt-6.1-terra': {},
  'nori::gpt-6.1-sol': {},
  'nori::gpt-6.2-sol': {},
  'nori::doubao-seed-2-1-pro': { badge: '视频理解' },
  'nori::nori-image-2': { badge: '按次最省' },
  'nori::happywan': { defaultEnabled: false },
  'nori::happywan-prime': { defaultEnabled: false },
  'nori::happywan-nv': { defaultEnabled: false },
  'nori::happywan-fixed-nv': { defaultEnabled: false, badge: '按条' },
}

export function materializeCatalogRoutes(
  llm: ServiceConfigLlm | undefined,
  models: readonly ServiceConfigModel[],
  providers: readonly ServiceConfigProvider[],
): PlatformModelRouteEntry[] {
  const modelByKey = new Map(models.map((model) => [composeModelKey(model.provider, model.modelId), model]))
  if (Array.isArray(llm?.catalogRoutes) && llm.catalogRoutes.length > 0) {
    const seenKeys = new Set<string>()
    const normalized: PlatformModelRouteEntry[] = []
    for (let idx = 0; idx < llm.catalogRoutes.length; idx += 1) {
      const raw = llm.catalogRoutes[idx]
      if (!raw || !CATALOG_ROUTE_KEY_RE.test(string(raw.key))) continue
      const key = string(raw.key)
      if (seenKeys.has(key)) continue
      if (!CATALOG_MODEL_TYPES.includes(raw.type)) continue
      seenKeys.add(key)
      const rawTarget = migrateDelistedRouteTarget(string(raw.targetModelKey), `catalogRoutes:${key}`)
      const targetModel = rawTarget ? modelByKey.get(rawTarget) : null
      const validTarget = targetModel && targetModel.type === raw.type ? rawTarget : ''
      const displayName = string(raw.displayName).slice(0, 48) || key.split('::').slice(1).join('::')
      const description = string(raw.description).slice(0, 100)
      const badge = string(raw.badge).slice(0, 24)
      const retailMultiplier = typeof raw.retailMultiplier === 'number' && Number.isFinite(raw.retailMultiplier)
        ? Math.round(Math.min(10, Math.max(1, raw.retailMultiplier)) * 100) / 100
        : undefined
      const pricingMode: RoutePricingMode = raw.pricingMode === 'fixed' ? 'fixed' : 'multiplier'
      const fixedRetailPrice = normalizeFixedRetailPrice(raw.fixedRetailPrice, raw.type, displayName, false)
      normalized.push({
        key,
        type: raw.type,
        displayName,
        ...(description ? { description } : {}),
        targetModelKey: validTarget,
        enabled: Boolean(raw.enabled) && Boolean(validTarget),
        ...(raw.isDefault === true ? { isDefault: true } : {}),
        sortOrder: typeof raw.sortOrder === 'number' && Number.isFinite(raw.sortOrder) ? raw.sortOrder : idx,
        ...(badge ? { badge } : {}),
        ...(retailMultiplier !== undefined ? { retailMultiplier } : {}),
        ...(pricingMode === 'fixed' && fixedRetailPrice ? { pricingMode: 'fixed', fixedRetailPrice } : { pricingMode: 'multiplier' }),
      })
    }
    if (normalized.length > 0) {
      const targetedKeys = new Set(normalized.map((item) => item.targetModelKey).filter(Boolean))
      for (const business of listNoriBusinessModels()) {
        const meta = AUTO_BACKFILL_BUILTIN_ROUTES[business.key]
        if (!meta || seenKeys.has(business.key)) continue
        const suggested = string(business.suggestedRoute)
        const targetModel = suggested ? modelByKey.get(suggested) : null
        const validTarget = targetModel && targetModel.type === business.type ? suggested : ''
        if (validTarget && targetedKeys.has(validTarget)) continue
        const credsReady = validTarget ? hasProviderCredentialsForModel(providers, validTarget).ready : false
        const shouldEnableByDefault = meta.defaultEnabled !== false
        const maxSortOrder = normalized
          .filter((item) => item.type === business.type)
          .reduce((max, item) => Math.max(max, item.sortOrder), -1)
        normalized.push({
          key: business.key,
          type: business.type,
          displayName: business.customerName,
          ...(business.description ? { description: business.description } : {}),
          targetModelKey: validTarget,
          enabled: shouldEnableByDefault && Boolean(validTarget) && credsReady,
          sortOrder: maxSortOrder + 1,
          ...(meta.badge ? { badge: meta.badge } : {}),
          pricingMode: 'multiplier',
          retailMultiplier: 1,
        })
        seenKeys.add(business.key)
      }
      return enforceSingleDefaultPerModality(normalized)
    }
  }

  // Zero-downtime auto-migration from legacy fields + NORI_BUSINESS_MODELS
  const routing = llm?.modelRouting || {}
  const visible = llm?.customerVisibleModels || {}
  const videoEnabled = llm?.modelEnabled || {}
  const perTypeIndex: Record<CatalogModelType, number> = { llm: 0, image: 0, video: 0, audio: 0 }

  const migrated: PlatformModelRouteEntry[] = listNoriBusinessModels().map((business) => {
    const rawTarget = migrateDelistedRouteTarget(string(routing[business.key]), `legacyModelRouting:${business.key}`)
    const targetModel = rawTarget ? modelByKey.get(rawTarget) : null
    const validTarget = targetModel && targetModel.type === business.type ? rawTarget : ''
    const credsReady = validTarget ? hasProviderCredentialsForModel(providers, validTarget).ready : false
    let enabled = visible[business.key] === true && Boolean(validTarget) && credsReady
    // Fix legacy video split: never keep a video route enabled when its underlying
    // provider channel was explicitly turned OFF in legacy modelEnabled.
    if (business.type === 'video' && validTarget && Object.hasOwn(videoEnabled, validTarget) && videoEnabled[validTarget] !== true) {
      enabled = false
    }
    const sortOrder = perTypeIndex[business.type]++
    return {
      key: business.key,
      type: business.type,
      displayName: business.customerName,
      ...(business.description ? { description: business.description } : {}),
      targetModelKey: validTarget,
      enabled,
      ...(business.key === NORI_DEFAULT_MODEL_KEYS[business.type] && enabled ? { isDefault: true } : {}),
      sortOrder,
      ...(AUTO_BACKFILL_BUILTIN_ROUTES[business.key]?.badge ? { badge: AUTO_BACKFILL_BUILTIN_ROUTES[business.key].badge } : {}),
      pricingMode: 'multiplier' as const,
      retailMultiplier: 1,
    }
  })
  return enforceSingleDefaultPerModality(migrated)
}

export function materializeCustomerRouteOverrides(
  llm: ServiceConfigLlm | undefined,
  catalogRoutes: readonly PlatformModelRouteEntry[],
  models: readonly ServiceConfigModel[],
): Record<string, Record<string, CustomerRouteOverrideEntry>> {
  const routeByKey = new Map(catalogRoutes.map((route) => [route.key, route]))
  const modelByKey = new Map(models.map((model) => [composeModelKey(model.provider, model.modelId), model]))

  if (isRecord(llm?.customerRouteOverrides)) {
    const output: Record<string, Record<string, CustomerRouteOverrideEntry>> = {}
    for (const [rawUserId, rawMap] of Object.entries(llm.customerRouteOverrides).slice(0, 500)) {
      const userId = string(rawUserId)
      if (!userId || userId.length > 191 || !isRecord(rawMap)) continue
      const inner: Record<string, CustomerRouteOverrideEntry> = {}
      for (const [rawKey, rawEntry] of Object.entries(rawMap)) {
        const route = routeByKey.get(rawKey)
        if (!route || !isRecord(rawEntry)) continue
        const next: CustomerRouteOverrideEntry = {}
        if (typeof rawEntry.enabled === 'boolean') next.enabled = rawEntry.enabled
        const rawTarget = migrateDelistedRouteTarget(string(rawEntry.targetModelKey), `customerRouteOverrides:${userId}:${rawKey}`)
        if (rawTarget) {
          const targetModel = modelByKey.get(rawTarget)
          if (targetModel && targetModel.type === route.type) next.targetModelKey = rawTarget
        }
        const rawName = string(rawEntry.displayName).slice(0, 48)
        if (rawName) next.displayName = rawName
        if (Object.keys(next).length > 0) inner[route.key] = next
      }
      if (Object.keys(inner).length > 0) output[userId] = inner
    }
    return output
  }

  // Zero-downtime auto-migration from legacy customerModelOverrides + customerModelRoutingOverrides
  const visOverrides = llm?.customerModelOverrides || {}
  const routeOverrides = llm?.customerModelRoutingOverrides || {}
  const videoEnabled = llm?.modelEnabled || {}
  const legacyVisible = llm?.customerVisibleModels || {}
  const allUserIds = Array.from(new Set([...Object.keys(visOverrides), ...Object.keys(routeOverrides)])).slice(0, 500)
  const output: Record<string, Record<string, CustomerRouteOverrideEntry>> = {}

  for (const rawUserId of allUserIds) {
    const userId = string(rawUserId)
    if (!userId || userId.length > 191) continue
    const userVis = visOverrides[rawUserId] || {}
    const userRoutes = routeOverrides[rawUserId] || {}
    const routeKeys = new Set([...Object.keys(userVis), ...Object.keys(userRoutes)])
    const inner: Record<string, CustomerRouteOverrideEntry> = {}
    for (const key of routeKeys) {
      const route = routeByKey.get(key)
      if (!route) continue
      const next: CustomerRouteOverrideEntry = {}
      if (typeof userVis[key] === 'boolean') {
        next.enabled = userVis[key]
      }
      const rawTarget = migrateDelistedRouteTarget(string(userRoutes[key]), `legacyCustomerRouteOverrides:${userId}:${key}`)
      if (rawTarget) {
        const targetModel = modelByKey.get(rawTarget)
        if (targetModel && targetModel.type === route.type) {
          next.targetModelKey = rawTarget
          // Preserve working customer routing overrides when global route was auto-disabled
          // due to legacy Kuaizi split, provided the customer's target is enabled.
          if (
            next.enabled === undefined
            && !route.enabled
            && legacyVisible[key] === true
            && (route.type !== 'video' || !Object.hasOwn(videoEnabled, rawTarget) || videoEnabled[rawTarget] === true)
          ) {
            next.enabled = true
          }
        }
      }
      if (Object.keys(next).length > 0) inner[key] = next
    }
    if (Object.keys(inner).length > 0) output[userId] = inner
  }
  return output
}

function validateAndNormalizeCatalogRoutesInput(
  rawInput: unknown,
  models: readonly ServiceConfigModel[],
  providers: readonly ServiceConfigProvider[],
): PlatformModelRouteEntry[] {
  if (!Array.isArray(rawInput)) {
    throw new Error('SERVICE_CONFIG_INVALID: catalogRoutes 必须是数组')
  }
  if (rawInput.length === 0 || rawInput.length > 200) {
    throw new Error('SERVICE_CONFIG_INVALID: catalogRoutes 至少包含 1 条且最多 200 条路由')
  }
  const modelByKey = new Map(models.map((model) => [composeModelKey(model.provider, model.modelId), model]))
  const seenKeys = new Set<string>()
  const parsedList: PlatformModelRouteEntry[] = []

  for (let idx = 0; idx < rawInput.length; idx += 1) {
    const raw = rawInput[idx]
    if (!isRecord(raw)) throw new Error(`SERVICE_CONFIG_INVALID: catalogRoutes[${idx}] 格式无效`)
    const key = string(raw.key)
    if (!CATALOG_ROUTE_KEY_RE.test(key)) {
      throw new Error(`SERVICE_CONFIG_INVALID: 模型键「${key || `#${idx}`}」格式无效（须以 nori:: 开头且仅含字母数字._-）`)
    }
    if (seenKeys.has(key)) {
      throw new Error(`SERVICE_CONFIG_INVALID: 存在重复的模型键「${key}」`)
    }
    seenKeys.add(key)

    const type = raw.type
    if (type !== 'llm' && type !== 'image' && type !== 'video' && type !== 'audio') {
      throw new Error(`SERVICE_CONFIG_INVALID: 模型「${key}」类型无效`)
    }

    const displayName = string(raw.displayName)
    if (!displayName || displayName.length > 48) {
      throw new Error(`SERVICE_CONFIG_INVALID: 模型「${key}」的对客展示名须为 1–48 个字符`)
    }

    const description = string(raw.description)
    if (description.length > 100) {
      throw new Error(`SERVICE_CONFIG_INVALID: 模型「${displayName}」的简介不能超过 100 个字符`)
    }

    const badge = string(raw.badge)
    if (badge.length > 24) {
      throw new Error(`SERVICE_CONFIG_INVALID: 模型「${displayName}」的标签不能超过 24 个字符`)
    }

    const targetModelKey = string(raw.targetModelKey)
    if (targetModelKey) {
      const targetModel = modelByKey.get(targetModelKey)
      if (!targetModel || targetModel.type !== type) {
        throw new Error(`SERVICE_CONFIG_INVALID: 模型「${displayName}」必须指向同类型的已登记底层模型`)
      }
    }

    const enabled = raw.enabled === true
    if (enabled) {
      if (!targetModelKey) {
        throw new Error(`SERVICE_CONFIG_INVALID: 模型「${displayName}」已启用，必须先选择底层供应商通道`)
      }
      const cred = hasProviderCredentialsForModel(providers, targetModelKey)
      if (!cred.ready) {
        throw new Error(`SERVICE_CONFIG_INVALID: 模型「${displayName}」指向的通道不可用（${cred.reason || targetModelKey}），请先配置密钥或关闭启用开关`)
      }
    }

    const sortOrder = typeof raw.sortOrder === 'number' && Number.isFinite(raw.sortOrder) ? Math.floor(raw.sortOrder) : idx
    let retailMultiplier: number | undefined
    if (raw.retailMultiplier !== undefined && raw.retailMultiplier !== null && raw.retailMultiplier !== '') {
      const parsedMult = Number(raw.retailMultiplier)
      if (!Number.isFinite(parsedMult) || parsedMult < 1 || parsedMult > 10) {
        throw new Error(`SERVICE_CONFIG_INVALID: 模型「${displayName}」的零售倍率须在 1.0–10.0 之间`)
      }
      retailMultiplier = Math.round(parsedMult * 100) / 100
    }
    const rawPricingMode = raw.pricingMode
    if (rawPricingMode !== undefined && rawPricingMode !== null && rawPricingMode !== 'multiplier' && rawPricingMode !== 'fixed') {
      throw new Error(`SERVICE_CONFIG_INVALID: 模型「${displayName}」的定价模式无效（仅支持 multiplier / fixed）`)
    }
    const pricingMode: RoutePricingMode = rawPricingMode === 'fixed' ? 'fixed' : 'multiplier'
    const fixedRetailPrice = normalizeFixedRetailPrice(raw.fixedRetailPrice, type, displayName, pricingMode === 'fixed')
    if (pricingMode === 'fixed') {
      if (type === 'video') {
        throw new Error(`SERVICE_CONFIG_INVALID: 视频模型「${displayName}」按分辨率/时长或 token 计费，请使用倍率模式定价`)
      }
      if (type === 'llm' && (fixedRetailPrice?.inputPerMillionCny === undefined || fixedRetailPrice?.outputPerMillionCny === undefined)) {
        throw new Error(`SERVICE_CONFIG_INVALID: 文本模型「${displayName}」启用固定价时须同时填写输入与输出单价（0.1–500 元/百万 token）`)
      }
      if ((type === 'image' || type === 'audio') && fixedRetailPrice?.flatCny === undefined) {
        throw new Error(`SERVICE_CONFIG_INVALID: 模型「${displayName}」启用固定价时须填写固定单价（0.01–100 元）`)
      }
    }
    parsedList.push({
      key,
      type,
      displayName,
      ...(description ? { description } : {}),
      targetModelKey,
      enabled,
      ...(raw.isDefault === true ? { isDefault: true } : {}),
      sortOrder,
      ...(badge ? { badge } : {}),
      ...(retailMultiplier !== undefined ? { retailMultiplier } : {}),
      pricingMode,
      ...(pricingMode === 'fixed' && fixedRetailPrice ? { fixedRetailPrice } : {}),
    })
  }

  return enforceSingleDefaultPerModality(parsedList)
}

function validateAndNormalizeCustomerRouteOverridesInput(
  rawInput: unknown,
  catalogRoutes: readonly PlatformModelRouteEntry[],
  models: readonly ServiceConfigModel[],
  providers: readonly ServiceConfigProvider[],
): Record<string, Record<string, CustomerRouteOverrideEntry>> {
  if (!isRecord(rawInput)) {
    throw new Error('SERVICE_CONFIG_INVALID: customerRouteOverrides 必须是对象')
  }
  const entries = Object.entries(rawInput)
  if (entries.length > 500) {
    throw new Error('SERVICE_CONFIG_INVALID: 单客例外覆写最多支持 500 个客户')
  }
  const routeByKey = new Map(catalogRoutes.map((route) => [route.key, route]))
  const modelByKey = new Map(models.map((model) => [composeModelKey(model.provider, model.modelId), model]))
  const output: Record<string, Record<string, CustomerRouteOverrideEntry>> = {}

  for (const [rawUserId, rawMap] of entries) {
    const userId = string(rawUserId)
    if (!userId || userId.length > 191 || !isRecord(rawMap)) {
      throw new Error(`SERVICE_CONFIG_INVALID: customerRouteOverrides.${rawUserId}`)
    }
    const inner: Record<string, CustomerRouteOverrideEntry> = {}
    for (const [routeKey, rawOverride] of Object.entries(rawMap)) {
      const baseRoute = routeByKey.get(routeKey)
      if (!baseRoute || !isRecord(rawOverride)) {
        throw new Error(`SERVICE_CONFIG_INVALID: 单客覆写引用了未知路由 ${routeKey}`)
      }
      const next: CustomerRouteOverrideEntry = {}
      if (rawOverride.enabled !== undefined) {
        if (typeof rawOverride.enabled !== 'boolean') {
          throw new Error(`SERVICE_CONFIG_INVALID: customerRouteOverrides.${userId}.${routeKey}.enabled`)
        }
        next.enabled = rawOverride.enabled
      }
      if (rawOverride.targetModelKey !== undefined) {
        if (typeof rawOverride.targetModelKey !== 'string') {
          throw new Error(`SERVICE_CONFIG_INVALID: customerRouteOverrides.${userId}.${routeKey}.targetModelKey`)
        }
        const target = string(rawOverride.targetModelKey)
        if (target) {
          const runtimeModel = modelByKey.get(target)
          if (!runtimeModel || runtimeModel.type !== baseRoute.type) {
            throw new Error(`SERVICE_CONFIG_INVALID: 客户覆写「${baseRoute.displayName}」必须指向同类型的已登记底层模型`)
          }
          next.targetModelKey = target
        }
      }
      if (rawOverride.displayName !== undefined) {
        if (typeof rawOverride.displayName !== 'string') {
          throw new Error(`SERVICE_CONFIG_INVALID: customerRouteOverrides.${userId}.${routeKey}.displayName`)
        }
        const customName = string(rawOverride.displayName)
        if (customName.length > 48) {
          throw new Error(`SERVICE_CONFIG_INVALID: 客户覆写展示名不能超过 48 个字符`)
        }
        if (customName) next.displayName = customName
      }
      const effectiveEnabled = next.enabled ?? baseRoute.enabled
      const effectiveTarget = next.targetModelKey || baseRoute.targetModelKey
      if (effectiveEnabled && (next.enabled === true || Boolean(next.targetModelKey))) {
        if (!effectiveTarget) {
          throw new Error(`SERVICE_CONFIG_INVALID: 客户覆写「${baseRoute.displayName}」已开启但未绑定底层供应商通道`)
        }
        const cred = hasProviderCredentialsForModel(providers, effectiveTarget)
        if (!cred.ready) {
          throw new Error(`SERVICE_CONFIG_INVALID: 客户覆写「${baseRoute.displayName}」指向的通道不可用（${cred.reason || effectiveTarget}）`)
        }
      }
      if (Object.keys(next).length > 0) inner[routeKey] = next
    }
    if (Object.keys(inner).length > 0) output[userId] = inner
  }
  return output
}

function deriveLegacyFieldsFromCatalogRoutes(
  catalogRoutes: readonly PlatformModelRouteEntry[],
  customerRouteOverrides: Record<string, Record<string, CustomerRouteOverrideEntry>>,
  models: readonly ServiceConfigModel[],
  canvasAgentDefault: string,
  existingDefaultModels: ServiceConfigDefaultModels,
) {
  const routeByKey = new Map(catalogRoutes.map((route) => [route.key, route]))
  const builtinKeys = new Set<string>(listNoriBusinessModels().map((item) => item.key))

  const modelRouting: Record<string, string> = {}
  const customerVisibleModels: Record<string, boolean> = {}
  for (const business of listNoriBusinessModels()) {
    const route = routeByKey.get(business.key)
    modelRouting[business.key] = route?.targetModelKey || ''
    customerVisibleModels[business.key] = route?.enabled === true
  }
  modelRouting[CANVAS_AGENT_SELECTION_KEY] = canvasAgentDefault

  const activeVideoTargets = new Set<string>()
  for (const route of catalogRoutes) {
    if (route.type === 'video' && route.enabled && route.targetModelKey) {
      activeVideoTargets.add(route.targetModelKey)
    }
  }
  const customerModelOverrides: Record<string, Record<string, boolean>> = {}
  const customerModelRoutingOverrides: Record<string, Record<string, string>> = {}
  for (const [userId, overrides] of Object.entries(customerRouteOverrides)) {
    const visMap: Record<string, boolean> = {}
    const rtMap: Record<string, string> = {}
    for (const [routeKey, entry] of Object.entries(overrides)) {
      const base = routeByKey.get(routeKey)
      if (base?.type === 'video') {
        const effEnabled = entry.enabled ?? base.enabled
        const effTarget = entry.targetModelKey || base.targetModelKey
        if (effEnabled && effTarget) activeVideoTargets.add(effTarget)
      }
      if (!builtinKeys.has(routeKey)) continue
      if (typeof entry.enabled === 'boolean') visMap[routeKey] = entry.enabled
      if (entry.targetModelKey) rtMap[routeKey] = entry.targetModelKey
    }
    if (Object.keys(visMap).length > 0) customerModelOverrides[userId] = visMap
    if (Object.keys(rtMap).length > 0) customerModelRoutingOverrides[userId] = rtMap
  }

  const modelEnabled: Record<string, boolean> = Object.fromEntries(
    models
      .filter((model) => model.type === 'video')
      .map((model) => {
        const key = composeModelKey(model.provider, model.modelId)
        return [key, activeVideoTargets.has(key)]
      }),
  )

  const defaultModels: ServiceConfigDefaultModels = { ...existingDefaultModels }
  const defaultByType = new Map<CatalogModelType, string>()
  for (const route of catalogRoutes) {
    if (route.isDefault && route.enabled && route.targetModelKey) {
      defaultByType.set(route.type, route.targetModelKey)
    }
  }
  if (defaultByType.get('llm')) defaultModels.analysisModel = defaultByType.get('llm')
  if (defaultByType.get('image')) {
    const imgTarget = defaultByType.get('image')
    defaultModels.characterModel = imgTarget
    defaultModels.locationModel = imgTarget
    defaultModels.storyboardModel = imgTarget
    defaultModels.editModel = imgTarget
  }
  if (defaultByType.get('video')) defaultModels.videoModel = defaultByType.get('video')
  if (defaultByType.get('audio')) defaultModels.audioModel = defaultByType.get('audio')

  return {
    modelRouting,
    customerVisibleModels,
    modelEnabled,
    customerModelOverrides,
    customerModelRoutingOverrides,
    defaultModels,
  }
}

export function isPlatformVideoModelEnabled(modelKey: string): boolean {
  const llm = materializeEnvironmentConfig(readServiceConfig()).llm
  if (Array.isArray(llm?.catalogRoutes) && llm.catalogRoutes.length > 0) {
    if (llm.catalogRoutes.some((route) => route.type === 'video' && route.enabled && route.targetModelKey === modelKey)) {
      return true
    }
    const routeByKey = new Map(llm.catalogRoutes.map((route) => [route.key, route]))
    for (const overrides of Object.values(llm.customerRouteOverrides || {})) {
      for (const [routeKey, entry] of Object.entries(overrides)) {
        const base = routeByKey.get(routeKey)
        if (!base || base.type !== 'video') continue
        const effEnabled = entry.enabled ?? base.enabled
        const effTarget = entry.targetModelKey || base.targetModelKey
        if (effEnabled && effTarget === modelKey) return true
      }
    }
    return false
  }
  return llm?.modelEnabled?.[modelKey] === true
}

export function isPlatformVideoModel(modelKey: string): boolean {
  return fixedPlatformModels().some((model) => model.type === 'video' && composeModelKey(model.provider, model.modelId) === modelKey)
}

function materializeEnvironmentConfig(raw: ServiceConfig): ServiceConfig {
  const config = cloneConfig(raw)
  const currentProviders = new Map((config.llm?.providers || []).map((provider) => [provider.id, provider]))
  config.llm ||= {}
  config.llm.providers = PLATFORM_PROVIDER_IDS.map((id) => {
    const current = currentProviders.get(id)
    const groupApiKeys = id === 'openlux' ? mergeOpenLuxGroupApiKeys(undefined, current?.groupApiKeys) : undefined
    const officialDiscountRate = VIDEO_DISCOUNT_PROVIDER_IDS.has(id)
      && typeof current?.officialDiscountRate === 'number'
      && Number.isFinite(current.officialDiscountRate)
      && current.officialDiscountRate >= 0.05
      && current.officialDiscountRate <= 2.0
      ? Math.round(current.officialDiscountRate * 10_000) / 10_000
      : undefined
    const openluxGroupStrategy: OpenLuxGroupStrategy | undefined = id === 'openlux'
      ? (current?.openluxGroupStrategy === 'manual' ? 'manual' : 'auto-cheapest')
      : undefined
    const openluxGroupBindings = id === 'openlux'
      ? normalizeOpenLuxGroupBindings(current?.openluxGroupBindings, undefined, false)
      : undefined
    return {
      id,
      name: PROVIDER_NAMES[id],
      baseUrl: PROVIDER_BASE_URLS[id],
      ...(current?.assetGroupId && id === 'kuaizi' ? { assetGroupId: current.assetGroupId } : {}),
      ...(id === 'kuaizi' && (string(current?.seedance25IntlKzep) || environmentKuaiziIntlKzep()) ? { seedance25IntlKzep: string(current?.seedance25IntlKzep) || environmentKuaiziIntlKzep() } : {}),
      ...(groupApiKeys ? { groupApiKeys } : {}),
      ...(officialDiscountRate !== undefined ? { officialDiscountRate } : {}),
      ...(openluxGroupStrategy ? { openluxGroupStrategy } : {}),
      ...(openluxGroupBindings ? { openluxGroupBindings } : {}),
      apiKey: [current?.apiKey, environmentProviderKey(id)].map(string).find(isUsableServiceSecret) || '',
    }
  })
  config.llm.models = fixedPlatformModels()
  const modelByKey = new Map(config.llm.models.map((model) => [composeModelKey(model.provider, model.modelId), model]))
  const canvasAgentDefault = string(config.llm.modelRouting?.[CANVAS_AGENT_SELECTION_KEY])
  config.llm.modelRouting = Object.fromEntries(listNoriBusinessModels().map((businessModel) => {
    const currentRouting = config.llm!.modelRouting || {}
    const hasConfigured = Object.hasOwn(currentRouting, businessModel.key)
    const configured = hasConfigured ? migrateDelistedRouteTarget(string(currentRouting[businessModel.key]), `modelRouting:${businessModel.key}`) : ''
    // An explicit empty route is an administrator decision to disable this
    // capability. Never replace it with the suggested route.
    if (hasConfigured && !configured) return [businessModel.key, '']
    const suggested = string(businessModel.suggestedRoute)
    const routed = Boolean(suggested)
      && modelByKey.get(configured)?.type === businessModel.type
    return [businessModel.key, routed ? configured : suggested]
  }))
  config.llm.modelRouting[CANVAS_AGENT_SELECTION_KEY] = canvasAgentDefault
  config.llm.modelEnabled = materializeModelEnabled(
    config.llm.models,
    config.llm.modelEnabled,
    config.llm.modelRouting,
    config.llm.providers,
  )
  config.llm.internalModelViewUserIds = normalizeInternalModelViewUserIds(config.llm.internalModelViewUserIds)
  config.llm.customerVisibleModels = materializeCustomerVisibleModels(
    config.llm.customerVisibleModels,
    config.llm.modelRouting,
    config.llm.modelEnabled,
    config.llm.providers,
  )
  config.llm.customerModelOverrides = normalizeCustomerModelOverrides(config.llm.customerModelOverrides)
  config.llm.customerModelRoutingOverrides = normalizeCustomerModelRoutingOverrides(config.llm.customerModelRoutingOverrides, config.llm.models)
  config.llm.catalogRoutes = materializeCatalogRoutes(config.llm, config.llm.models, config.llm.providers)
  config.llm.customerRouteOverrides = materializeCustomerRouteOverrides(config.llm, config.llm.catalogRoutes, config.llm.models)
  // Keep legacy fields cleanly aligned whenever v2 catalogRoutes was explicitly persisted
  if (Array.isArray(raw.llm?.catalogRoutes) && raw.llm.catalogRoutes.length > 0) {
    const synced = deriveLegacyFieldsFromCatalogRoutes(
      config.llm.catalogRoutes,
      config.llm.customerRouteOverrides,
      config.llm.models,
      canvasAgentDefault,
      config.llm.defaultModels || {},
    )
    config.llm.modelRouting = synced.modelRouting
    config.llm.customerVisibleModels = synced.customerVisibleModels
    config.llm.modelEnabled = synced.modelEnabled
    config.llm.customerModelOverrides = synced.customerModelOverrides
    config.llm.customerModelRoutingOverrides = synced.customerModelRoutingOverrides
  }
  const defaultModels = { ...(config.llm.defaultModels || {}) }
  for (const [field, expectedType] of Object.entries(DEFAULT_MODEL_TYPES) as Array<[keyof ServiceConfigDefaultModels, UnifiedModelType]>) {
    const current = parseModelKeyStrict(defaultModels[field])
    if (current && modelByKey.has(current.modelKey) && config.llm.models.some((model) => composeModelKey(model.provider, model.modelId) === current.modelKey && model.type === expectedType)) continue
    delete defaultModels[field]
  }
  config.llm.defaultModels = defaultModels
  return config
}

export function readMaterializedPlatformServiceConfig(): ServiceConfig {
  return materializeEnvironmentConfig(readServiceConfig())
}

function normalizeProvider(raw: unknown, index: number, currentById: Map<string, ServiceConfigProvider>): ServiceConfigProvider {
  if (!isRecord(raw)) throw new Error(`SERVICE_CONFIG_INVALID: providers[${index}]`)
  const id = requiredString(raw.id, `providers[${index}].id`, 128).toLowerCase()
  if (!PLATFORM_PROVIDER_IDS.includes(id as typeof PLATFORM_PROVIDER_IDS[number])) {
    throw new Error(`SERVICE_CONFIG_INVALID: unsupported provider ${id}`)
  }
  const existing = currentById.get(id)
  const apiKey = [raw.apiKey, existing?.apiKey, environmentProviderKey(id)].map(string).find(isUsableServiceSecret) || ''
  const suppliedBaseUrl = optionalUrl(raw.baseUrl, `providers[${index}].baseUrl`)
  const baseUrl = PROVIDER_BASE_URLS[id as keyof typeof PROVIDER_BASE_URLS]
  if (suppliedBaseUrl && suppliedBaseUrl !== baseUrl) throw new Error(`SERVICE_CONFIG_INVALID: ${id} must use the official base URL`)
  const assetGroupId = string(raw.assetGroupId) || string(existing?.assetGroupId)
  if (assetGroupId.length > 191) throw new Error(`SERVICE_CONFIG_INVALID: providers[${index}].assetGroupId`)
  const seedance25IntlKzep = id === 'kuaizi'
    ? (Object.hasOwn(raw, 'seedance25IntlKzep') ? string(raw.seedance25IntlKzep) : string(existing?.seedance25IntlKzep))
    : ''
  if (seedance25IntlKzep && !isUsableKuaiziKzep(seedance25IntlKzep)) {
    throw new Error(`SERVICE_CONFIG_INVALID: providers[${index}].seedance25IntlKzep 格式无效（需以 kzep_ 开头）`)
  }
  const groupApiKeys = id === 'openlux'
    ? mergeOpenLuxGroupApiKeys(raw.groupApiKeys, existing?.groupApiKeys)
    : undefined
  let officialDiscountRate: number | undefined
  if (VIDEO_DISCOUNT_PROVIDER_IDS.has(id)) {
    if (Object.hasOwn(raw, 'officialDiscountRate')) {
      const rawRate = raw.officialDiscountRate
      if (rawRate !== null && rawRate !== undefined && rawRate !== '') {
        const parsedRate = Number(rawRate)
        if (!Number.isFinite(parsedRate) || parsedRate < 0.05 || parsedRate > 2.0) {
          throw new Error(`SERVICE_CONFIG_INVALID: ${PROVIDER_NAMES[id] || id} 的实际采购折扣须在 0.05–2.0 之间（如 0.6 表示 6 折）`)
        }
        officialDiscountRate = Math.round(parsedRate * 10_000) / 10_000
      }
    } else if (typeof existing?.officialDiscountRate === 'number') {
      officialDiscountRate = existing.officialDiscountRate
    }
  }
  let openluxGroupStrategy: OpenLuxGroupStrategy | undefined
  let openluxGroupBindings: Partial<Record<OpenLuxGroupBindingKey, string>> | undefined
  if (id === 'openlux') {
    if (Object.hasOwn(raw, 'openluxGroupStrategy') && raw.openluxGroupStrategy !== undefined && raw.openluxGroupStrategy !== null && raw.openluxGroupStrategy !== '') {
      if (raw.openluxGroupStrategy !== 'auto-cheapest' && raw.openluxGroupStrategy !== 'manual') {
        throw new Error('SERVICE_CONFIG_INVALID: OpenLux 分组取价策略仅支持 auto-cheapest 或 manual')
      }
      openluxGroupStrategy = raw.openluxGroupStrategy
    } else {
      openluxGroupStrategy = existing?.openluxGroupStrategy === 'manual' ? 'manual' : 'auto-cheapest'
    }
    openluxGroupBindings = Object.hasOwn(raw, 'openluxGroupBindings')
      ? normalizeOpenLuxGroupBindings(raw.openluxGroupBindings, undefined, true)
      : existing?.openluxGroupBindings
  }
  return {
    id,
    name: PROVIDER_NAMES[id],
    baseUrl,
    ...(apiKey ? { apiKey } : {}),
    ...(groupApiKeys ? { groupApiKeys } : {}),
    ...(id === 'kuaizi' && assetGroupId ? { assetGroupId } : {}),
    ...(id === 'kuaizi' && seedance25IntlKzep ? { seedance25IntlKzep } : {}),
    ...(officialDiscountRate !== undefined ? { officialDiscountRate } : {}),
    ...(openluxGroupStrategy ? { openluxGroupStrategy } : {}),
    ...(openluxGroupBindings ? { openluxGroupBindings } : {}),
  }
}







const TOS_BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/
const TOS_REGION_RE = /^[a-z0-9-]{2,64}$/

function assertSafeTosEndpointUrl(raw: string, field: string): string {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error(`SERVICE_CONFIG_INVALID: ${field}`)
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error(`SERVICE_CONFIG_INVALID: ${field} must be an HTTPS URL`)
  }
  const host = parsed.hostname.toLowerCase()
  if (
    host === 'localhost'
    || host === '127.0.0.1'
    || host === '::1'
    || host.endsWith('.local')
    || host.endsWith('.internal')
    || /^10\./.test(host)
    || /^192\.168\./.test(host)
    || /^169\.254\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    || /^\d+\.\d+\.\d+\.\d+$/.test(host)
  ) {
    throw new Error(`SERVICE_CONFIG_INVALID: ${field} must be a public HTTPS hostname`)
  }
  return parsed.origin
}

function normalizeOptionalCdnDomain(value: unknown, field: string): string {
  const text = string(value)
  if (!text) return ''
  let parsed: URL
  try {
    parsed = new URL(text)
  } catch {
    throw new Error(`SERVICE_CONFIG_INVALID: ${field}`)
  }
  const allowHttp = process.env.NODE_ENV !== 'production'
  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
    throw new Error(`SERVICE_CONFIG_INVALID: ${field} must use https://`)
  }
  if (parsed.username || parsed.password) {
    throw new Error(`SERVICE_CONFIG_INVALID: ${field} must not include credentials`)
  }
  const host = parsed.hostname.toLowerCase()
  if (
    host === 'localhost'
    || host === '127.0.0.1'
    || host === '::1'
    || host === '0.0.0.0'
    || host.endsWith('.local')
    || host.endsWith('.internal')
    || /^10\./.test(host)
    || /^192\.168\./.test(host)
    || /^169\.254\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    || /^\d+\.\d+\.\d+\.\d+$/.test(host)
  ) {
    throw new Error(`SERVICE_CONFIG_INVALID: ${field} must be a public hostname`)
  }
  return parsed.origin.replace(/\/+$/, '')
}

function normalizeCdnAuthType(value: unknown, fallback?: unknown): TosCdnAuthType {
  const text = string(value) || string(fallback)
  if (text === 'volc-type-a') return 'volc-type-a'
  return 'none'
}

function normalizeStorage(raw: unknown, current: ServiceConfig): NonNullable<ServiceConfig['storage']> {
  if (!isRecord(raw)) throw new Error('SERVICE_CONFIG_INVALID: storage')
  const currentTos = current.storage?.tos
  const endpoint = assertSafeTosEndpointUrl(
    optionalUrl(raw.endpoint, 'storage.endpoint')
      || string(currentTos?.endpoint)
      || 'https://tos-cn-beijing.volces.com',
    'storage.endpoint',
  )
  const publicEndpoint = assertSafeTosEndpointUrl(
    optionalUrl(raw.publicEndpoint, 'storage.publicEndpoint')
      || string(currentTos?.publicEndpoint)
      || endpoint,
    'storage.publicEndpoint',
  )
  const cdnDomain = 'cdnDomain' in raw
    ? normalizeOptionalCdnDomain(raw.cdnDomain, 'storage.cdnDomain')
    : normalizeOptionalCdnDomain(currentTos?.cdnDomain, 'storage.cdnDomain')
  const cdnAuthType = normalizeCdnAuthType(raw.cdnAuthType, currentTos?.cdnAuthType)
  const cdnAuthKey = [raw.cdnAuthKey, currentTos?.cdnAuthKey, process.env.TOS_CDN_AUTH_KEY]
    .map(string)
    .find(isUsableServiceSecret) || ''
  const region = requiredString(raw.region || currentTos?.region || 'cn-beijing', 'storage.region', 64)
  if (!TOS_REGION_RE.test(region)) {
    throw new Error('SERVICE_CONFIG_INVALID: storage.region')
  }
  const bucket = requiredString(raw.bucket || currentTos?.bucket, 'storage.bucket', 63)
  if (!TOS_BUCKET_RE.test(bucket)) {
    throw new Error('SERVICE_CONFIG_INVALID: storage.bucket')
  }
  const accessKey = [raw.accessKey, currentTos?.accessKey, process.env.TOS_ACCESS_KEY]
    .map(string)
    .find(isUsableServiceSecret) || ''
  const secretKey = [raw.secretKey, currentTos?.secretKey, process.env.TOS_SECRET_KEY]
    .map(string)
    .find(isUsableServiceSecret) || ''
  if (!accessKey || !secretKey) throw new Error('SERVICE_CONFIG_INVALID: TOS credentials are required')
  return {
    type: 'tos',
    tos: {
      endpoint,
      publicEndpoint,
      ...(cdnDomain ? { cdnDomain } : {}),
      cdnAuthType,
      ...(cdnAuthKey ? { cdnAuthKey } : {}),
      region,
      bucket,
      accessKey,
      secretKey,
      forcePathStyle: raw.forcePathStyle === true,
    },
  }
}




function normalizeRoutingInput(
  input: unknown,
  current: Record<string, string>,
  models: ServiceConfigModel[],
): Record<string, string> {
  const next = { ...current }
  if (isRecord(input)) {
    const modelByKey = new Map(models.map((model) => [composeModelKey(model.provider, model.modelId), model]))
    for (const model of listNoriBusinessModels()) {
      if (!Object.hasOwn(input, model.key)) continue
      const value = string(input[model.key])
      if (!value) {
        // Persist the explicit disable instead of deleting the key, otherwise a
        // missing route would be treated as "unconfigured" and resurrect the
        // suggested route on the next read.
        next[model.key] = ''
        continue
      }
      if (string(model.suggestedRoute) && modelByKey.get(value)?.type === model.type) {
        next[model.key] = value
        continue
      }
      if (string(model.suggestedRoute)) next[model.key] = model.suggestedRoute
      else delete next[model.key]
    }
  }
  return next
}

function normalizeAgentModels(raw: unknown): Record<string, CanvasAgentModelSettings> {
  if (!isRecord(raw)) throw new Error('SERVICE_CONFIG_INVALID: 喵导模型设置格式无效')
  const known = new Set(CANVAS_AGENT_MODEL_CANDIDATES.map((model) => `${model.providerId}::${model.modelId}`))
  return Object.fromEntries(Object.entries(raw).map(([key, flags]) => {
    if (!known.has(key) || !isRecord(flags) || Object.entries(flags).some(([flag, value]) =>
      !['canvasAgent', 'supportsTemperature'].includes(flag) || typeof value !== 'boolean'
    )) throw new Error('SERVICE_CONFIG_INVALID: 喵导模型设置包含未登记模型或非法能力')
    return [key, {
      canvasAgent: flags.canvasAgent === true,
      supportsTemperature: flags.supportsTemperature === true,
    }]
  }))
}

export async function savePlatformServiceConfig(input: unknown): Promise<PlatformServiceConfigResponse> {
  if (!isRecord(input)) throw new Error('SERVICE_CONFIG_INVALID: payload')
  const current = readMaterializedPlatformServiceConfig()
  const rawProviders = (Array.isArray(input.providers) ? input.providers : [])
    .filter((provider) => !(isRecord(provider) && LEGACY_IGNORED_PROVIDER_IDS.has(string(provider.id).toLowerCase())))
  for (const provider of rawProviders) {
    const id = isRecord(provider) ? string(provider.id).toLowerCase() : ''
    if (id && !PLATFORM_PROVIDER_IDS.includes(id as typeof PLATFORM_PROVIDER_IDS[number])) {
      throw new Error(`SERVICE_CONFIG_INVALID: unsupported provider ${id}`)
    }
  }
  const currentById = new Map((current.llm?.providers || []).map((provider) => [provider.id.toLowerCase(), provider]))
  const providers = rawProviders.map((provider, index) => normalizeProvider(provider, index, currentById))
  const providerIds = new Set(providers.map((provider) => provider.id))
  if (
    providerIds.size !== providers.length
    || !BASE_PLATFORM_PROVIDER_IDS.every((providerId) => providerIds.has(providerId))
  ) {
    throw new Error('SERVICE_CONFIG_INVALID: providers must include OpenLux, Kuaizi and TopenRouter exactly once')
  }
  // Preserve optional server-side providers (such as ark) when older callers only submit the 3 base providers.
  for (const extraId of PLATFORM_PROVIDER_IDS) {
    if (!providerIds.has(extraId)) {
      providers.push(normalizeProvider({ id: extraId }, providers.length, currentById))
      providerIds.add(extraId)
    }
  }

  const models = fixedPlatformModels()
  const modelRouting = normalizeRoutingInput(input.modelRouting, current.llm?.modelRouting || {}, models)
  const routing = isRecord(input.modelRouting) ? input.modelRouting : {}
  const hasAgentDefault = Object.hasOwn(routing, CANVAS_AGENT_SELECTION_KEY)
  if (hasAgentDefault) {
    if (typeof routing[CANVAS_AGENT_SELECTION_KEY] !== 'string') throw new Error('SERVICE_CONFIG_INVALID: 喵导默认模型格式无效')
    modelRouting[CANVAS_AGENT_SELECTION_KEY] = string(routing[CANVAS_AGENT_SELECTION_KEY])
  }
  const modelEnabled = { ...(current.llm?.modelEnabled || {}) }
  if (input.modelEnabled !== undefined) {
    if (!isRecord(input.modelEnabled)) throw new Error('SERVICE_CONFIG_INVALID: modelEnabled')
    const videoKeys = new Set(models.filter((model) => model.type === 'video').map((model) => composeModelKey(model.provider, model.modelId)))
    for (const [key, value] of Object.entries(input.modelEnabled)) {
      if (!videoKeys.has(key) || typeof value !== 'boolean') throw new Error(`SERVICE_CONFIG_INVALID: modelEnabled.${key}`)
      const targetProvider = providers.find((provider) => provider.id === getRawProviderKey(key).toLowerCase())
      if (value && !isUsableServiceSecret(targetProvider?.apiKey)) {
        throw new Error(`SERVICE_CONFIG_INVALID: ${PROVIDER_NAMES[getRawProviderKey(key).toLowerCase()] || key} 尚未配置 API Key，不能开启其模型`)
      }
      if (value && key === KUAIZI_SEEDANCE_25_INTL_MODEL_KEY && !isUsableKuaiziKzep(targetProvider?.seedance25IntlKzep || environmentKuaiziIntlKzep())) {
        throw new Error('SERVICE_CONFIG_INVALID: Kuaizi 尚未配置 Seedance 2.5 国际版 EP (kzep)，不能开启该模型')
      }
      modelEnabled[key] = value
    }
  }
  const validBusinessKeys = new Set<string>(listNoriBusinessModels().map((model) => model.key))
  let internalModelViewUserIds = current.llm?.internalModelViewUserIds || []
  if (input.internalModelViewUserIds !== undefined) {
    if (!Array.isArray(input.internalModelViewUserIds)) {
      throw new Error('SERVICE_CONFIG_INVALID: internalModelViewUserIds 必须是数组')
    }
    const normalizedIds: string[] = []
    for (const item of input.internalModelViewUserIds) {
      if (typeof item !== 'string' || !item.trim() || item.trim().length > 191) {
        throw new Error('SERVICE_CONFIG_INVALID: internalModelViewUserIds 包含无效账号 ID')
      }
      if (!normalizedIds.includes(item.trim())) normalizedIds.push(item.trim())
    }
    if (normalizedIds.length > 100) {
      throw new Error('SERVICE_CONFIG_INVALID: internalModelViewUserIds 最多支持 100 个账号')
    }
    internalModelViewUserIds = normalizedIds
  }
  const customerVisibleModels = { ...(current.llm?.customerVisibleModels || {}) }
  if (input.customerVisibleModels !== undefined) {
    if (!isRecord(input.customerVisibleModels)) {
      throw new Error('SERVICE_CONFIG_INVALID: customerVisibleModels')
    }
    for (const [key, value] of Object.entries(input.customerVisibleModels)) {
      if (!validBusinessKeys.has(key) || typeof value !== 'boolean') {
        throw new Error(`SERVICE_CONFIG_INVALID: customerVisibleModels.${key}`)
      }
      customerVisibleModels[key] = value
    }
  }
  let customerModelOverrides = current.llm?.customerModelOverrides || {}
  if (input.customerModelOverrides !== undefined) {
    if (!isRecord(input.customerModelOverrides)) {
      throw new Error('SERVICE_CONFIG_INVALID: customerModelOverrides')
    }
    const nextOverrides: Record<string, Record<string, boolean>> = {}
    const entries = Object.entries(input.customerModelOverrides)
    if (entries.length > 500) {
      throw new Error('SERVICE_CONFIG_INVALID: customerModelOverrides 最多支持 500 个客户配置')
    }
    for (const [rawUserId, rawMap] of entries) {
      const userId = string(rawUserId)
      if (!userId || userId.length > 191 || !isRecord(rawMap)) {
        throw new Error(`SERVICE_CONFIG_INVALID: customerModelOverrides.${rawUserId}`)
      }
      const inner: Record<string, boolean> = {}
      for (const [modelKey, flag] of Object.entries(rawMap)) {
        if (!validBusinessKeys.has(modelKey) || typeof flag !== 'boolean') {
          throw new Error(`SERVICE_CONFIG_INVALID: customerModelOverrides.${userId}.${modelKey}`)
        }
        inner[modelKey] = flag
      }
      if (Object.keys(inner).length > 0) nextOverrides[userId] = inner
    }
    customerModelOverrides = nextOverrides
  }
  let customerModelRoutingOverrides = current.llm?.customerModelRoutingOverrides || {}
  if (input.customerModelRoutingOverrides !== undefined) {
    if (!isRecord(input.customerModelRoutingOverrides)) {
      throw new Error('SERVICE_CONFIG_INVALID: customerModelRoutingOverrides')
    }
    const businessByKey = new Map<string, ReturnType<typeof listNoriBusinessModels>[number]>(
      listNoriBusinessModels().map((model) => [model.key, model]),
    )
    const modelByKey = new Map(models.map((model) => [composeModelKey(model.provider, model.modelId), model]))
    const nextRoutingOverrides: Record<string, Record<string, string>> = {}
    const entries = Object.entries(input.customerModelRoutingOverrides)
    if (entries.length > 500) {
      throw new Error('SERVICE_CONFIG_INVALID: customerModelRoutingOverrides 最多支持 500 个客户配置')
    }
    for (const [rawUserId, rawMap] of entries) {
      const userId = string(rawUserId)
      if (!userId || userId.length > 191 || !isRecord(rawMap)) {
        throw new Error(`SERVICE_CONFIG_INVALID: customerModelRoutingOverrides.${rawUserId}`)
      }
      const inner: Record<string, string> = {}
      for (const [modelKey, rawTarget] of Object.entries(rawMap)) {
        const business = businessByKey.get(modelKey)
        if (!business || typeof rawTarget !== 'string') {
          throw new Error(`SERVICE_CONFIG_INVALID: customerModelRoutingOverrides.${userId}.${modelKey}`)
        }
        const target = string(rawTarget)
        if (!target) continue
        const runtimeModel = modelByKey.get(target)
        if (!runtimeModel || runtimeModel.type !== business.type) {
          throw new Error(`SERVICE_CONFIG_INVALID: customerModelRoutingOverrides.${userId}.${modelKey} 必须指向同类型的已登记模型`)
        }
        inner[modelKey] = target
      }
      if (Object.keys(inner).length > 0) nextRoutingOverrides[userId] = inner
    }
    customerModelRoutingOverrides = nextRoutingOverrides
  }
  const agentModels = input.agentModels === undefined ? current.llm?.agentModels ?? {} : normalizeAgentModels(input.agentModels)

  const hasV2RoutesInput = input.catalogRoutes !== undefined || input.customerRouteOverrides !== undefined
  let finalCatalogRoutes: PlatformModelRouteEntry[]
  let finalCustomerRouteOverrides: Record<string, Record<string, CustomerRouteOverrideEntry>>
  let finalModelRouting = modelRouting
  let finalModelEnabled = modelEnabled
  let finalCustomerVisibleModels = customerVisibleModels
  let finalCustomerModelOverrides = customerModelOverrides
  let finalCustomerModelRoutingOverrides = customerModelRoutingOverrides
  let finalDefaultModels: ServiceConfigDefaultModels = isRecord(input.defaultModels)
    ? input.defaultModels
    : current.llm?.defaultModels || {}

  if (hasV2RoutesInput) {
    finalCatalogRoutes = input.catalogRoutes !== undefined
      ? validateAndNormalizeCatalogRoutesInput(input.catalogRoutes, models, providers)
      : (current.llm?.catalogRoutes || materializeCatalogRoutes(current.llm, models, providers))
    finalCustomerRouteOverrides = input.customerRouteOverrides !== undefined
      ? validateAndNormalizeCustomerRouteOverridesInput(input.customerRouteOverrides, finalCatalogRoutes, models, providers)
      : (current.llm?.customerRouteOverrides || materializeCustomerRouteOverrides(current.llm, finalCatalogRoutes, models))
    const derived = deriveLegacyFieldsFromCatalogRoutes(
      finalCatalogRoutes,
      finalCustomerRouteOverrides,
      models,
      string(modelRouting[CANVAS_AGENT_SELECTION_KEY]),
      finalDefaultModels,
    )
    finalModelRouting = derived.modelRouting
    finalCustomerVisibleModels = derived.customerVisibleModels
    finalModelEnabled = derived.modelEnabled
    finalCustomerModelOverrides = derived.customerModelOverrides
    finalCustomerModelRoutingOverrides = derived.customerModelRoutingOverrides
    finalDefaultModels = derived.defaultModels
  } else {
    // Legacy save path: preserve existing custom catalogRoutes display names / custom slots
    // while keeping built-in entries synchronized with the submitted legacy fields.
    const existingByKey = new Map((current.llm?.catalogRoutes || []).map((route) => [route.key, route]))
    const hasLegacyRouteMutation =
      input.modelRouting !== undefined
      || input.modelEnabled !== undefined
      || input.customerVisibleModels !== undefined
      || input.customerModelOverrides !== undefined
      || input.customerModelRoutingOverrides !== undefined

    if (hasLegacyRouteMutation) {
      const rebuilt = materializeCatalogRoutes(
        {
          modelRouting,
          modelEnabled,
          customerVisibleModels,
        },
        models,
        providers,
      ).map((route) => {
        const prev = existingByKey.get(route.key)
        return prev
          ? {
              ...route,
              displayName: prev.displayName,
              ...(prev.description ? { description: prev.description } : {}),
              ...(prev.badge ? { badge: prev.badge } : {}),
              sortOrder: prev.sortOrder,
              ...(prev.isDefault ? { isDefault: true } : {}),
              ...(typeof prev.retailMultiplier === 'number' ? { retailMultiplier: prev.retailMultiplier } : {}),
              ...(prev.pricingMode ? { pricingMode: prev.pricingMode } : {}),
              ...(prev.fixedRetailPrice ? { fixedRetailPrice: prev.fixedRetailPrice } : {}),
            }
          : route
      })
      const customRoutes = (current.llm?.catalogRoutes || []).filter((route) => !validBusinessKeys.has(route.key))
      finalCatalogRoutes = enforceSingleDefaultPerModality([...rebuilt, ...customRoutes])
      finalCustomerRouteOverrides = materializeCustomerRouteOverrides(
        {
          customerModelOverrides,
          customerModelRoutingOverrides,
          modelEnabled,
          customerVisibleModels,
        },
        finalCatalogRoutes,
        models,
      )
    } else {
      finalCatalogRoutes = current.llm?.catalogRoutes || materializeCatalogRoutes(current.llm, models, providers)
      finalCustomerRouteOverrides = current.llm?.customerRouteOverrides || materializeCustomerRouteOverrides(current.llm, finalCatalogRoutes, models)
    }
  }

  const next: ServiceConfig = {
    storage: normalizeStorage(input.storage, current),
    llm: {
      providers,
      models,
      defaultModels: finalDefaultModels,
      catalogRoutes: finalCatalogRoutes,
      customerRouteOverrides: finalCustomerRouteOverrides,
      modelRouting: finalModelRouting,
      modelEnabled: finalModelEnabled,
      internalModelViewUserIds,
      customerVisibleModels: finalCustomerVisibleModels,
      customerModelOverrides: finalCustomerModelOverrides,
      customerModelRoutingOverrides: finalCustomerModelRoutingOverrides,
      agentModels,
    },
  }
  if (input.agentModels !== undefined || hasAgentDefault) {
    const catalog = getCanvasAgentModelCatalog(next)
    if (Object.entries(agentModels).some(([key, flags]) =>
      flags.canvasAgent === true && !catalog.models.some((entry) => entry.modelKey === key && entry.enabled)
    )) throw new Error('SERVICE_CONFIG_INVALID: 喵导只能开放已配置密钥和价格且通过工具流验证的模型')
    const anyEnabled = catalog.models.some((entry) => entry.enabled)
    if ((anyEnabled || modelRouting[CANVAS_AGENT_SELECTION_KEY]) && !catalog.defaultModelKey) {
      throw new Error('SERVICE_CONFIG_INVALID: 喵导默认模型必须在已开放列表中')
    }
  }

  await writeServiceConfigFile(next)
  return getPlatformServiceConfigResponse()
}

async function writeServiceConfigFile(next: ServiceConfig): Promise<void> {
  const targetPath = resolveWritablePath()
  await fsp.mkdir(path.dirname(targetPath), { recursive: true })
  const temporaryPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`
  await fsp.writeFile(temporaryPath, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await fsp.rename(temporaryPath, targetPath)
  await fsp.chmod(targetPath, 0o600)
  resetServiceConfigCache()
  resetStorageProvider()
}

export function getPlatformServiceConfigResponse(): PlatformServiceConfigResponse {
  // Direct call instead of readMaterializedPlatformServiceConfig() to avoid
  // a webpack scope-hoisting bug that turns the intermediate export into a
  // factory returning the inner function instead of invoking it.
  const config = materializeEnvironmentConfig(readServiceConfig())
  const targetPath = resolveWritablePath()
  let updatedAt: string | null = null
  try {
    updatedAt = fs.statSync(targetPath).mtime.toISOString()
  } catch {
    updatedAt = null
  }
  const tos = config.storage?.tos || {}
  const providers = config.llm?.providers || []
  const models = config.llm?.models || []
  const modelByKey = new Map(models.map((model) => [composeModelKey(model.provider, model.modelId), model]))
  const canvasAgentModelCatalog = getCanvasAgentModelCatalog(config)
  const modelRouting = Object.fromEntries(listNoriBusinessModels().map((businessModel) => {
    const targetKey = string(config.llm?.modelRouting?.[businessModel.key])
    const targetModel = modelByKey.get(targetKey)
    return [businessModel.key, targetModel?.type === businessModel.type ? targetKey : '']
  })) as Record<NoriBusinessModelKey, string>
  const catalogRoutes = config.llm?.catalogRoutes || materializeCatalogRoutes(config.llm, models, providers)
  const customerRouteOverrides = config.llm?.customerRouteOverrides || materializeCustomerRouteOverrides(config.llm, catalogRoutes, models)
  const routeByKey = new Map(catalogRoutes.map((route) => [route.key, route]))
  return {
    sourceFile: path.basename(targetPath),
    updatedAt,
    providers: providers.map((provider) => ({
      id: provider.id,
      name: provider.name,
      ...(provider.baseUrl ? { baseUrl: provider.baseUrl } : {}),
      ...(provider.assetGroupId ? { assetGroupId: provider.assetGroupId } : {}),
      ...(provider.seedance25IntlKzep ? { seedance25IntlKzep: provider.seedance25IntlKzep } : {}),
      ...(typeof provider.officialDiscountRate === 'number' ? { officialDiscountRate: provider.officialDiscountRate } : {}),
      ...(provider.openluxGroupStrategy ? { openluxGroupStrategy: provider.openluxGroupStrategy } : {}),
      ...(provider.openluxGroupBindings ? { openluxGroupBindings: provider.openluxGroupBindings } : {}),
      hasApiKey: isUsableServiceSecret(provider.apiKey) || isUsableServiceSecret(environmentProviderKey(provider.id)),
      ...(provider.id === 'openlux' ? {
        groupApiKeyStatus: Object.fromEntries(OPENLUX_TEXT_KEY_GROUPS.map((group) => [
          group.id,
          isUsableServiceSecret(provider.groupApiKeys?.[group.id]) || isUsableServiceSecret(process.env[group.envKey]),
        ])),
      } : {}),
    })),
    models,
    defaultModels: config.llm?.defaultModels || {},
    catalogRoutes,
    customerRouteOverrides,
    businessModels: listNoriBusinessModels().map((model) => {
      const route = routeByKey.get(model.key)
      return {
        key: model.key,
        name: model.name,
        customerName: route?.displayName || model.customerName,
        description: route?.description || model.description,
        type: model.type,
        tier: model.tier,
      }
    }),
    modelRouting: { ...modelRouting, [CANVAS_AGENT_SELECTION_KEY]: canvasAgentModelCatalog.defaultModelKey ?? '' },
    modelEnabled: config.llm?.modelEnabled || {},
    internalModelViewUserIds: config.llm?.internalModelViewUserIds || [],
    customerVisibleModels: config.llm?.customerVisibleModels || {},
    customerModelOverrides: config.llm?.customerModelOverrides || {},
    customerModelRoutingOverrides: config.llm?.customerModelRoutingOverrides || {},
    teamModelMappings: readTeamModelMappingsStore().workspaces,
    agentModels: config.llm?.agentModels || {},
    canvasAgentModelCatalog,
    storage: {
      type: 'tos',
      endpoint: string(tos.endpoint),
      publicEndpoint: string(tos.publicEndpoint) || string(tos.endpoint),
      cdnDomain: (string(tos.cdnDomain) || string(process.env.TOS_CDN_DOMAIN)).replace(/\/+$/, ''),
      cdnAuthType: normalizeCdnAuthType(tos.cdnAuthType, process.env.TOS_CDN_AUTH_TYPE),
      region: string(tos.region),
      bucket: string(tos.bucket),
      forcePathStyle: tos.forcePathStyle === true,
      hasAccessKey: isUsableServiceSecret(tos.accessKey) || isUsableServiceSecret(process.env.TOS_ACCESS_KEY),
      hasSecretKey: isUsableServiceSecret(tos.secretKey) || isUsableServiceSecret(process.env.TOS_SECRET_KEY),
      hasCdnAuthKey: isUsableServiceSecret(tos.cdnAuthKey) || isUsableServiceSecret(process.env.TOS_CDN_AUTH_KEY),
    },

  }
}
