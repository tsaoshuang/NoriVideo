import fs from 'node:fs'
import path from 'node:path'
import { isSupportedModelProvider } from '@/lib/model-provider-contract'

export type ServiceConfigLlmProtocol = 'chat' | 'responses'
export type ServiceConfigModelType = 'llm' | 'image' | 'video' | 'audio' | 'lipsync'
export type CatalogModelType = 'llm' | 'image' | 'video' | 'audio'
export type RoutePricingMode = 'multiplier' | 'fixed'
export type OpenLuxGroupStrategy = 'auto-cheapest' | 'manual'
export type OpenLuxGroupBindingKey = 'default' | 'aistudio-gemini-3' | 'self-deployed' | 'claude'

export interface RouteFixedRetailPrice {
  /** Image / audio: flat CNY per image/call (e.g. 0.10 = 10 积分/张) */
  flatCny?: number
  /** LLM: CNY per 1M input tokens */
  inputPerMillionCny?: number
  /** LLM: CNY per 1M output tokens */
  outputPerMillionCny?: number
}

export interface PlatformModelRouteEntry {
  /** Stable business key: existing 'nori::wan3.0' etc., or custom 'nori::m_<6-hex>' */
  key: string
  /** Modality */
  type: CatalogModelType
  /** Admin-editable customer-facing display name (1-48 chars) */
  displayName: string
  /** Optional description (1-100 chars) */
  description?: string
  /** Underlying provider model key, e.g. 'topenrouter::wan3.0-video' (or '' if unassigned) */
  targetModelKey: string
  /** Single source-of-truth on/off switch: true = open to customers, false = hidden & blocked */
  enabled: boolean
  /** Site-wide default model for this modality (at most 1 per type) */
  isDefault?: boolean
  /** Display order (ascending) */
  sortOrder: number
  /** Optional display badge (e.g. '推荐' / '高速' / '旗舰') */
  badge?: string
  /** Optional retail price multiplier over upstream targetModelKey cost (default 1.0) */
  retailMultiplier?: number
  /** Pricing mode: 'multiplier' (default) or 'fixed' */
  pricingMode?: RoutePricingMode
  /** Fixed retail price when pricingMode === 'fixed' */
  fixedRetailPrice?: RouteFixedRetailPrice
}

export interface CustomerRouteOverrideEntry {
  enabled?: boolean
  targetModelKey?: string
  displayName?: string
}

export type TosCdnAuthType = 'none' | 'volc-type-a'

export interface ServiceConfigStorageTos {
  endpoint?: string
  publicEndpoint?: string
  /** 火山 CDN 加速域名，如 "https://media.lanmiaoai.com"（不拼桶名前缀，留空则沿用原 TOS 逻辑） */
  cdnDomain?: string
  /** 可选：火山 CDN URL 鉴权方式（默认 'none'；如开启火山 CDN Type A 鉴权可填 'volc-type-a'） */
  cdnAuthType?: TosCdnAuthType
  /** 可选：火山 CDN Type A 鉴权主密钥（仅 cdnAuthType === 'volc-type-a' 生效，前端脱敏不回传明文） */
  cdnAuthKey?: string
  region?: string
  bucket?: string
  accessKey?: string
  secretKey?: string
  forcePathStyle?: boolean
}

export interface ServiceConfigStorage {
  type?: 'tos' | 'minio' | 'local' | 'cos'
  tos?: ServiceConfigStorageTos
}

export interface ServiceConfigProvider {
  id: string
  name: string
  baseUrl?: string
  apiKey?: string
  groupApiKeys?: Record<string, string>
  assetGroupId?: string
  seedance25IntlKzep?: string
  /**
   * Video/aggregator provider actual procurement discount vs official base table
   * (e.g. 0.6 = 60%, 1.0 = official price). Range [0.05, 2.0].
   */
  officialDiscountRate?: number
  /** OpenLux group pricing strategy: 'auto-cheapest' (default) or 'manual' */
  openluxGroupStrategy?: OpenLuxGroupStrategy
  /** OpenLux manual group bindings per key group when openluxGroupStrategy === 'manual' */
  openluxGroupBindings?: Partial<Record<OpenLuxGroupBindingKey, string>>
}

export interface ServiceConfigModel {
  modelId: string
  modelKey?: string
  name?: string
  type: ServiceConfigModelType
  provider: string
  llmProtocol?: 'responses' | 'chat-completions'
  price?: number
}

export interface ServiceConfigDefaultModels {
  analysisModel?: string
  characterModel?: string
  locationModel?: string
  storyboardModel?: string
  editModel?: string
  videoModel?: string
  audioModel?: string
  lipSyncModel?: string
}

export interface ServiceConfigLlm {
  providers?: ServiceConfigProvider[]
  models?: ServiceConfigModel[]
  defaultModels?: ServiceConfigDefaultModels
  /** Single source of truth: unified platform customer-facing model route catalog */
  catalogRoutes?: PlatformModelRouteEntry[]
  /** Sparse per-customer exception overrides: Record<customerUserId, Record<routeKey, CustomerRouteOverrideEntry>> */
  customerRouteOverrides?: Record<string, Record<string, CustomerRouteOverrideEntry>>
  modelRouting?: Record<string, string>
  modelEnabled?: Record<string, boolean>
  internalModelViewUserIds?: string[]
  customerVisibleModels?: Record<string, boolean>
  customerModelOverrides?: Record<string, Record<string, boolean>>
  customerModelRoutingOverrides?: Record<string, Record<string, string>>
  agentModels?: Record<string, { canvasAgent?: boolean; supportsTemperature?: boolean }>
}

export interface ServiceConfigModel3DFrameos {
  protocol?: 'tripo-v2' | 'frameos-v1'
  baseUrl?: string
  apiKey?: string
  modelVersion?: string
  createPath?: string
  taskPath?: string
  pollIntervalMs?: number
  timeoutMs?: number
}

export interface ServiceConfigModel3D {
  frameos3d?: ServiceConfigModel3DFrameos
}

export interface ServiceConfig {
  storage?: ServiceConfigStorage
  llm?: ServiceConfigLlm
  model3d?: ServiceConfigModel3D
}

type ParsedYamlLine = {
  indent: number
  content: string
}

let cachedConfig: ServiceConfig | null = null
let cachedPath: string | null = null
let cachedSignature: string | null = null

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function compact(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizePath(input: string): string {
  return path.isAbsolute(input) ? input : path.join(process.cwd(), input)
}

function candidateConfigPaths(): string[] {
  const configuredPath = compact(process.env.NORI_SERVICE_CONFIG)
  if (configuredPath) return [normalizePath(configuredPath)]
  return [
    'config/services.local.json',
    'config/services.local.yaml',
    'config/services.local.yml',
    'config/services.json',
    'config/services.yaml',
    'config/services.yml',
  ].map((item) => path.join(process.cwd(), item))
}

export function resolveServiceConfigPath(): string | null {
  for (const candidate of candidateConfigPaths()) {
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

export function resolveEffectiveServiceConfigPath(): string {
  return resolveServiceConfigPath() || candidateConfigPaths()[0]
}

function stripInlineComment(value: string): string {
  let quote: '"' | "'" | null = null
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]
    if ((char === '"' || char === "'") && value[index - 1] !== '\\') {
      quote = quote === char ? null : (quote || char)
      continue
    }
    if (!quote && char === '#' && (index === 0 || /\s/.test(value[index - 1] || ''))) {
      return value.slice(0, index).trimEnd()
    }
  }
  return value.trimEnd()
}

function parseYamlScalar(raw: string): unknown {
  const value = raw.trim()
  if (!value) return ''
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1)
  }
  if (value === 'true') return true
  if (value === 'false') return false
  if (value === 'null' || value === '~') return null
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value)
  return value
}

function splitYamlKeyValue(content: string): [string, string] {
  let colonIndex = -1
  let quote: '"' | "'" | null = null
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index]
    if ((char === '"' || char === "'") && content[index - 1] !== '\\') {
      quote = quote === char ? null : (quote || char)
      continue
    }
    if (!quote && char === ':' && (index === content.length - 1 || /\s/.test(content[index + 1] || ''))) {
      colonIndex = index
      break
    }
  }
  if (colonIndex < 0) return [content.trim(), '']
  const rawKey = content.slice(0, colonIndex).trim()
  const key = (rawKey.startsWith('"') && rawKey.endsWith('"')) || (rawKey.startsWith("'") && rawKey.endsWith("'"))
    ? rawKey.slice(1, -1)
    : rawKey
  return [key, content.slice(colonIndex + 1).trim()]
}

function parseYamlBlock(lines: ParsedYamlLine[], startIndex: number, indent: number): { value: unknown; nextIndex: number } {
  const first = lines[startIndex]
  if (!first || first.indent < indent) return { value: {}, nextIndex: startIndex }
  const isArray = first.indent === indent && first.content.startsWith('- ')
  if (isArray) {
    const result: unknown[] = []
    let index = startIndex
    while (index < lines.length) {
      const line = lines[index]
      if (line.indent < indent || line.indent !== indent || !line.content.startsWith('- ')) break
      const item = line.content.slice(2).trim()
      index += 1
      if (!item) {
        const parsed = parseYamlBlock(lines, index, indent + 2)
        result.push(parsed.value)
        index = parsed.nextIndex
        continue
      }
      if (item.includes(':')) {
        const [key, rawValue] = splitYamlKeyValue(item)
        const object: Record<string, unknown> = {}
        object[key] = rawValue ? parseYamlScalar(rawValue) : {}
        if (index < lines.length && lines[index].indent > indent) {
          const parsed = parseYamlBlock(lines, index, indent + 2)
          if (isRecord(parsed.value)) {
            Object.assign(object, parsed.value)
          }
          index = parsed.nextIndex
        }
        result.push(object)
      } else {
        result.push(parseYamlScalar(item))
      }
    }
    return { value: result, nextIndex: index }
  }

  const result: Record<string, unknown> = {}
  let index = startIndex
  while (index < lines.length) {
    const line = lines[index]
    if (line.indent < indent || line.indent !== indent || line.content.startsWith('- ')) break
    const [key, rawValue] = splitYamlKeyValue(line.content)
    index += 1
    if (rawValue) {
      result[key] = parseYamlScalar(rawValue)
    } else {
      const parsed = parseYamlBlock(lines, index, indent + 2)
      result[key] = parsed.value
      index = parsed.nextIndex
    }
  }
  return { value: result, nextIndex: index }
}

function parseSimpleYaml(content: string): unknown {
  const lines = content
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line): ParsedYamlLine | null => {
      const stripped = stripInlineComment(line)
      if (!stripped.trim()) return null
      const indent = stripped.match(/^ */)?.[0].length || 0
      return { indent, content: stripped.trim() }
    })
    .filter((line): line is ParsedYamlLine => Boolean(line))
  if (lines.length === 0) return {}
  return parseYamlBlock(lines, 0, lines[0].indent).value
}

function parseServiceConfigFile(filePath: string): ServiceConfig {
  const raw = fs.readFileSync(filePath, 'utf8')
  const lower = filePath.toLowerCase()
  const parsed = lower.endsWith('.json')
    ? JSON.parse(raw)
    : parseSimpleYaml(raw)
  if (!isRecord(parsed)) {
    throw new Error(`SERVICE_CONFIG_INVALID: root must be an object (${filePath})`)
  }
  return parsed as ServiceConfig
}

function fileSignature(filePath: string): string {
  const stat = fs.statSync(filePath)
  return `${stat.mtimeMs}:${stat.size}:${stat.ino}`
}

export function readServiceConfig(): ServiceConfig {
  const filePath = resolveServiceConfigPath()
  if (!filePath) return {}
  const signature = fileSignature(filePath)
  if (cachedConfig && cachedPath === filePath && cachedSignature === signature) return cachedConfig
  cachedConfig = parseServiceConfigFile(filePath)
  cachedPath = filePath
  cachedSignature = signature
  return cachedConfig
}

export function resetServiceConfigCache() {
  cachedConfig = null
  cachedPath = null
  cachedSignature = null
}

export function getServiceConfigRevision(): string {
  const filePath = resolveServiceConfigPath()
  return filePath ? `${filePath}:${fileSignature(filePath)}` : 'none'
}

export function getServiceStorageConfig(): ServiceConfigStorage | undefined {
  return readServiceConfig().storage
}

import { DELISTED_MODEL_MIGRATION_MAP } from './delisted-models'
export { DELISTED_MODEL_MIGRATION_MAP }

function migrateDelistedTargetKey(targetKey: string): string {
  return DELISTED_MODEL_MIGRATION_MAP[targetKey] || targetKey
}

function sanitizeFixedRetailPrice(raw: unknown): RouteFixedRetailPrice | undefined {
  if (!isRecord(raw)) return undefined
  const next: RouteFixedRetailPrice = {}
  if (typeof raw.flatCny === 'number' && Number.isFinite(raw.flatCny) && raw.flatCny >= 0.001 && raw.flatCny <= 100) {
    next.flatCny = Math.round(raw.flatCny * 10_000) / 10_000
  }
  if (
    typeof raw.inputPerMillionCny === 'number'
    && Number.isFinite(raw.inputPerMillionCny)
    && raw.inputPerMillionCny >= 0.1
    && raw.inputPerMillionCny <= 500
  ) {
    next.inputPerMillionCny = Math.round(raw.inputPerMillionCny * 10_000) / 10_000
  }
  if (
    typeof raw.outputPerMillionCny === 'number'
    && Number.isFinite(raw.outputPerMillionCny)
    && raw.outputPerMillionCny >= 0.1
    && raw.outputPerMillionCny <= 500
  ) {
    next.outputPerMillionCny = Math.round(raw.outputPerMillionCny * 10_000) / 10_000
  }
  return Object.keys(next).length > 0 ? next : undefined
}

function sanitizeOpenLuxGroupBindings(raw: unknown): Partial<Record<OpenLuxGroupBindingKey, string>> | undefined {
  if (!isRecord(raw)) return undefined
  const allowed: readonly OpenLuxGroupBindingKey[] = ['default', 'aistudio-gemini-3', 'self-deployed', 'claude']
  const next: Partial<Record<OpenLuxGroupBindingKey, string>> = {}
  for (const key of allowed) {
    const val = compact(raw[key])
    if (val) next[key] = val
  }
  return Object.keys(next).length > 0 ? next : undefined
}

export function getServiceLlmConfig(): ServiceConfigLlm | undefined {
  const config = readServiceConfig().llm
  if (!config) return undefined
  const providers = (config.providers || [])
    .filter((provider) => isSupportedModelProvider(provider.id))
    .map((provider): ServiceConfigProvider => {
      const next: ServiceConfigProvider = { ...provider }
      if (
        typeof provider.officialDiscountRate === 'number'
        && Number.isFinite(provider.officialDiscountRate)
        && provider.officialDiscountRate >= 0.05
        && provider.officialDiscountRate <= 2.0
      ) {
        next.officialDiscountRate = Math.round(provider.officialDiscountRate * 10_000) / 10_000
      } else {
        delete next.officialDiscountRate
      }
      if (provider.openluxGroupStrategy === 'auto-cheapest' || provider.openluxGroupStrategy === 'manual') {
        next.openluxGroupStrategy = provider.openluxGroupStrategy
      } else {
        delete next.openluxGroupStrategy
      }
      const bindings = sanitizeOpenLuxGroupBindings(provider.openluxGroupBindings)
      if (bindings) next.openluxGroupBindings = bindings
      else delete next.openluxGroupBindings
      return next
    })
  const providerIds = new Set(providers.map((provider) => provider.id))
  const catalogRoutes = Array.isArray(config.catalogRoutes)
    ? config.catalogRoutes
      .filter((entry): entry is PlatformModelRouteEntry => (
        isRecord(entry)
        && Boolean(compact(entry.key))
        && (entry.type === 'llm' || entry.type === 'image' || entry.type === 'video' || entry.type === 'audio')
      ))
      .map((entry, idx): PlatformModelRouteEntry => {
        const rawTarget = migrateDelistedTargetKey(compact(entry.targetModelKey))
        const targetProvider = rawTarget ? rawTarget.split('::')[0] : ''
        const validTarget = rawTarget && isSupportedModelProvider(targetProvider) ? rawTarget : ''
        const description = compact(entry.description)
        const badge = compact(entry.badge)
        const rawMult = typeof entry.retailMultiplier === 'number' && Number.isFinite(entry.retailMultiplier)
          ? Math.round(Math.min(10, Math.max(1, entry.retailMultiplier)) * 100) / 100
          : undefined
        const pricingMode: RoutePricingMode | undefined =
          entry.pricingMode === 'fixed' || entry.pricingMode === 'multiplier'
            ? entry.pricingMode
            : undefined
        const fixedRetailPrice = sanitizeFixedRetailPrice(entry.fixedRetailPrice)
        return {
          key: compact(entry.key),
          type: entry.type,
          displayName: compact(entry.displayName) || compact(entry.key).split('::').slice(1).join('::'),
          ...(description ? { description } : {}),
          targetModelKey: validTarget,
          enabled: Boolean(entry.enabled) && Boolean(validTarget),
          ...(entry.isDefault === true ? { isDefault: true } : {}),
          sortOrder: typeof entry.sortOrder === 'number' && Number.isFinite(entry.sortOrder) ? entry.sortOrder : idx,
          ...(badge ? { badge } : {}),
          ...(rawMult !== undefined ? { retailMultiplier: rawMult } : {}),
          ...(pricingMode ? { pricingMode } : {}),
          ...(fixedRetailPrice ? { fixedRetailPrice } : {}),
        }
      })
    : undefined

  const customerRouteOverrides = isRecord(config.customerRouteOverrides)
    ? Object.fromEntries(
      Object.entries(config.customerRouteOverrides)
        .map(([rawUserId, rawMap]) => {
          const userId = compact(rawUserId)
          if (!userId || !isRecord(rawMap)) return [userId, {}] as const
          const inner: Record<string, CustomerRouteOverrideEntry> = {}
          for (const [rawRouteKey, rawOverride] of Object.entries(rawMap)) {
            const routeKey = compact(rawRouteKey)
            if (!routeKey || !isRecord(rawOverride)) continue
            const next: CustomerRouteOverrideEntry = {}
            if (typeof rawOverride.enabled === 'boolean') next.enabled = rawOverride.enabled
            const rawTarget = migrateDelistedTargetKey(compact(rawOverride.targetModelKey))
            if (rawTarget && isSupportedModelProvider(rawTarget.split('::')[0])) {
              next.targetModelKey = rawTarget
            }
            const rawName = compact(rawOverride.displayName)
            if (rawName) next.displayName = rawName
            if (Object.keys(next).length > 0) inner[routeKey] = next
          }
          return [userId, inner] as const
        })
        .filter(([userId, map]) => Boolean(userId) && Object.keys(map).length > 0),
    )
    : undefined

  return {
    ...config,
    providers,
    models: (config.models || []).filter((model) => providerIds.has(model.provider)),
    ...(catalogRoutes ? { catalogRoutes } : {}),
    ...(customerRouteOverrides ? { customerRouteOverrides } : {}),
    modelRouting: Object.fromEntries(Object.entries(config.modelRouting || {})
      .map(([k, value]) => [k, migrateDelistedTargetKey(compact(value))] as const)
      .filter(([, normalized]) => {
        // An explicit empty route means the administrator disabled this
        // capability. Keep it so it cannot fall back to the suggested route.
        if (!normalized) return true
        const provider = normalized.split('::')[0]
        // Accept every official platform provider even when a legacy config file
        // has not materialized the fourth provider entry yet. Retired providers
        // (hfsy, ark, …) stay rejected.
        return isSupportedModelProvider(provider)
      })),
    customerModelRoutingOverrides: isRecord(config.customerModelRoutingOverrides)
      ? Object.fromEntries(Object.entries(config.customerModelRoutingOverrides)
        .map(([userId, rawMap]) => {
          if (!isRecord(rawMap)) return [userId, {}] as const
          const filtered = Object.fromEntries(Object.entries(rawMap)
            .map(([k, value]) => [k, migrateDelistedTargetKey(compact(value))] as const)
            .filter(([, normalized]) => {
              if (!normalized) return false
              const provider = normalized.split('::')[0]
              return isSupportedModelProvider(provider)
            }))
          return [userId, filtered] as const
        })
        .filter(([userId, map]) => Boolean(compact(userId)) && Object.keys(map).length > 0))
      : undefined,
  }
}

export function getServiceModel3DConfig(): ServiceConfigModel3D | undefined {
  return readServiceConfig().model3d
}

export function getServiceDefaultModel(field: keyof ServiceConfigDefaultModels): string {
  return compact(getServiceLlmConfig()?.defaultModels?.[field])
}
