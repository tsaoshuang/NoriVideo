import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { logWarn } from '@/lib/logging/core'
import {
  getServiceLlmConfig,
  resolveEffectiveServiceConfigPath,
  type OpenLuxGroupBindingKey,
  type OpenLuxGroupStrategy,
  type ServiceConfig,
} from '@/lib/service-config'
import { listOpenLuxCatalogModels, listOpenLuxSelectableModels } from '@/lib/providers/openlux/catalog'
import { resolveOpenLuxKeyGroupForModel } from '@/lib/providers/openlux/groups'
import { findBuiltinPricingCatalogEntry } from '@/lib/model-pricing/catalog'

const OPENLUX_PUBLIC_BASE_URL = 'https://www.openlux.ai'
const OPENLUX_FETCH_TIMEOUT_MS = 10_000
const OPENLUX_FALLBACK_USD_RATE = 7.2
const OPENLUX_STALE_MAX_AGE_MS = 12 * 60 * 60 * 1000
const OPENLUX_BACKGROUND_RETRY_COOLDOWN_MS = 10 * 60 * 1000
const CST_OFFSET_MS = 8 * 60 * 60 * 1000
/**
 * Calibrated against live OpenLux /v1/images/generations usage + billing ledger:
 * 1024x1024 returns ~1756 output + ~13-50 input tokens billed on Openai-Gpt-1 (0.58824)
 * / Azure-Gpt-5 (0.60), averaging ~$0.0325 USD (~¥0.2174 CNY @ 6.68274).
 * Using 1850 equivalent output tokens tracks live USD exchange rate & group ratios within <1%.
 */
const TOKEN_METERED_IMAGE_BASELINE_OUTPUT_TOKENS = 1850

export interface OpenLuxModelLivePrice {
  modelId: string
  modality: 'llm' | 'image'
  quotaType: 0 | 1
  available: boolean
  delisted: boolean
  resolvedGroup: string | null
  resolvedGroupRatio: number | null
  inputPerMillionCny?: number
  outputPerMillionCny?: number
  flatCny?: number
  pricingWarning?: 'TOKEN_METERED_IMAGE'
  groupMismatch?: boolean
  enableGroups?: string[]
  modelRatio?: number
  completionRatio?: number
  modelPrice?: number
}

export interface OpenLuxLivePricingSnapshotSummary {
  totalTracked: number
  availableCount: number
  delistedCount: number
  warningCount: number
  changedCount: number
}

export interface OpenLuxLivePricingSnapshot {
  version: 1
  sourceBaseUrl: string
  usdExchangeRate: number
  strategy: OpenLuxGroupStrategy
  syncedAt: string
  lastSyncAttemptAt: string
  lastSyncError: string | null
  groupRatios: Record<string, number>
  models: Record<string, OpenLuxModelLivePrice>
  summary: OpenLuxLivePricingSnapshotSummary
}

export interface OpenLuxSyncResult {
  ok: boolean
  error?: string
  snapshot: OpenLuxLivePricingSnapshot | null
}

interface RawOpenLuxPricingItem {
  model_name?: unknown
  quota_type?: unknown
  model_ratio?: unknown
  completion_ratio?: unknown
  model_price?: unknown
  enable_groups?: unknown
  available?: unknown
}

let cachedSnapshot: OpenLuxLivePricingSnapshot | null = null
let cachedSnapshotPath: string | null = null
let cachedSnapshotSignature: string | null = null
let testSnapshotOverride: OpenLuxLivePricingSnapshot | null | undefined = undefined
let inflightSyncPromise: Promise<OpenLuxSyncResult> | null = null
let lastBackgroundAttemptMs = 0

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

export function resolveOpenLuxPricingSnapshotPath(): string {
  const serviceConfigPath = resolveEffectiveServiceConfigPath()
  return path.join(path.dirname(serviceConfigPath), 'openlux-pricing-snapshot.json')
}

function fileSignature(filePath: string): string | null {
  try {
    const stat = fs.statSync(filePath)
    return `${stat.mtimeMs}:${stat.size}:${stat.ino}`
  } catch {
    return null
  }
}

export function resetOpenLuxPricingSnapshotCache(): void {
  cachedSnapshot = null
  cachedSnapshotPath = null
  cachedSnapshotSignature = null
  testSnapshotOverride = undefined
  inflightSyncPromise = null
  lastBackgroundAttemptMs = 0
}

export function setOpenLuxPricingSnapshotForTest(snapshot: OpenLuxLivePricingSnapshot | null | undefined): void {
  testSnapshotOverride = snapshot
}

export function readOpenLuxPricingSnapshot(): OpenLuxLivePricingSnapshot | null {
  if (testSnapshotOverride !== undefined) return testSnapshotOverride
  const snapshotPath = resolveOpenLuxPricingSnapshotPath()
  const sig = fileSignature(snapshotPath)
  if (!sig) {
    cachedSnapshot = null
    cachedSnapshotPath = snapshotPath
    cachedSnapshotSignature = null
    return null
  }
  if (cachedSnapshot && cachedSnapshotPath === snapshotPath && cachedSnapshotSignature === sig) {
    return cachedSnapshot
  }
  try {
    const raw = fs.readFileSync(snapshotPath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (!isRecord(parsed) || !isRecord(parsed.models) || typeof parsed.usdExchangeRate !== 'number') {
      return null
    }
    cachedSnapshot = parsed as unknown as OpenLuxLivePricingSnapshot
    cachedSnapshotPath = snapshotPath
    cachedSnapshotSignature = sig
    return cachedSnapshot
  } catch {
    return null
  }
}

/**
 * Returns true if the snapshot is missing, older than 12 hours, or predates
 * the most recent daily 04:00 CST (UTC+8) refresh boundary.
 */
export function isOpenLuxSnapshotStale(
  snapshot: OpenLuxLivePricingSnapshot | null,
  now: Date = new Date(),
): boolean {
  if (!snapshot?.syncedAt) return true
  if (listOpenLuxSelectableModels().some((model) => !snapshot.models?.[model.modelId])) {
    return true
  }
  const syncedMs = Date.parse(snapshot.syncedAt)
  if (!Number.isFinite(syncedMs)) return true
  const nowMs = now.getTime()
  if (nowMs - syncedMs >= OPENLUX_STALE_MAX_AGE_MS) return true

  // Compute the most recent 04:00 CST boundary <= now
  const cstNowMs = nowMs + CST_OFFSET_MS
  const cstDate = new Date(cstNowMs)
  const cstYear = cstDate.getUTCFullYear()
  const cstMonth = cstDate.getUTCMonth()
  const cstDay = cstDate.getUTCDate()
  let boundaryCstMs = Date.UTC(cstYear, cstMonth, cstDay, 4, 0, 0, 0)
  if (cstNowMs < boundaryCstMs) {
    boundaryCstMs -= 24 * 60 * 60 * 1000
  }
  const boundaryUtcMs = boundaryCstMs - CST_OFFSET_MS
  return syncedMs < boundaryUtcMs
}

export function ensureOpenLuxPricingFreshInBackground(): void {
  if (process.env.VITEST || process.env.NODE_ENV === 'test') return
  if (testSnapshotOverride !== undefined) return
  if (inflightSyncPromise) return
  const now = new Date()
  const current = readOpenLuxPricingSnapshot()
  if (!isOpenLuxSnapshotStale(current, now)) return
  if (now.getTime() - lastBackgroundAttemptMs < OPENLUX_BACKGROUND_RETRY_COOLDOWN_MS) return
  lastBackgroundAttemptMs = now.getTime()
  const promise = syncOpenLuxPricingSnapshot().finally(() => {
    if (inflightSyncPromise === promise) inflightSyncPromise = null
  })
  inflightSyncPromise = promise
}

export function readOpenLuxLiveModelPrice(modelId: string): OpenLuxModelLivePrice | null {
  const normalized = (modelId || '').trim()
  if (!normalized) return null
  ensureOpenLuxPricingFreshInBackground()
  const snapshot = readOpenLuxPricingSnapshot()
  if (!snapshot) return null
  return snapshot.models[normalized] || null
}

async function fetchJsonWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`)
    }
    return await response.json()
  } finally {
    clearTimeout(timer)
  }
}

async function writeSnapshotAtomic(snapshot: OpenLuxLivePricingSnapshot): Promise<void> {
  const targetPath = resolveOpenLuxPricingSnapshotPath()
  await fsp.mkdir(path.dirname(targetPath), { recursive: true })
  const tmpPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`
  await fsp.writeFile(tmpPath, `${JSON.stringify(snapshot, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await fsp.rename(tmpPath, targetPath)
  cachedSnapshot = snapshot
  cachedSnapshotPath = targetPath
  cachedSnapshotSignature = fileSignature(targetPath)
}

function collectTrackedOpenLuxModels(serviceConfig?: ServiceConfig): Map<string, 'llm' | 'image'> {
  const tracked = new Map<string, 'llm' | 'image'>()
  for (const item of listOpenLuxSelectableModels()) {
    tracked.set(item.modelId, item.modality)
  }
  const allCatalog = listOpenLuxCatalogModels()
  const llm = serviceConfig?.llm ?? getServiceLlmConfig()
  for (const route of llm?.catalogRoutes || []) {
    if (route.targetModelKey.startsWith('openlux::')) {
      const modelId = route.targetModelKey.slice('openlux::'.length).trim()
      if (modelId && !tracked.has(modelId)) {
        tracked.set(modelId, route.type === 'image' ? 'image' : 'llm')
      }
    }
  }
  for (const rawTarget of Object.values(llm?.modelRouting || {})) {
    if (typeof rawTarget === 'string' && rawTarget.startsWith('openlux::')) {
      const modelId = rawTarget.slice('openlux::'.length).trim()
      if (modelId && !tracked.has(modelId)) {
        const def = allCatalog.find((item) => item.modelId === modelId)
        tracked.set(modelId, def?.modality || 'llm')
      }
    }
  }
  return tracked
}

function readOpenLuxStrategyConfig(serviceConfig?: ServiceConfig): {
  strategy: OpenLuxGroupStrategy
  bindings: Partial<Record<OpenLuxGroupBindingKey, string>>
} {
  const llm = serviceConfig?.llm ?? getServiceLlmConfig()
  const openlux = (llm?.providers || []).find((provider) => provider.id.toLowerCase() === 'openlux')
  const strategy: OpenLuxGroupStrategy = openlux?.openluxGroupStrategy === 'manual' ? 'manual' : 'auto-cheapest'
  const bindings: Partial<Record<OpenLuxGroupBindingKey, string>> = openlux?.openluxGroupBindings || {}
  return { strategy, bindings }
}

function resolveGroupForModel(
  modelId: string,
  enableGroups: string[],
  groupRatios: Record<string, number>,
  strategy: OpenLuxGroupStrategy,
  bindings: Partial<Record<OpenLuxGroupBindingKey, string>>,
  options?: { modality?: 'llm' | 'image'; quotaType?: 0 | 1 },
): { group: string | null; ratio: number | null; groupMismatch: boolean } {
  const validGroups = enableGroups
    .filter((group) => typeof groupRatios[group] === 'number' && Number.isFinite(groupRatios[group]) && groupRatios[group] > 0)
    .sort((a, b) => {
      const diff = groupRatios[a] - groupRatios[b]
      if (Math.abs(diff) > 1e-12) return diff
      return a.localeCompare(b)
    })

  if (validGroups.length === 0) {
    return { group: null, ratio: null, groupMismatch: false }
  }

  // Codex-* pools do not serve /v1/images/generations; OpenLux bills token-metered
  // image models on image-capable Openai-* / Azure-* groups instead.
  let candidateGroups = validGroups
  if (options?.modality === 'image' && options?.quotaType === 0) {
    const nonCodex = validGroups.filter((group) => !/^codex-/i.test(group))
    if (nonCodex.length > 0) {
      const openaiImageGroups = nonCodex.filter((group) => /^openai-/i.test(group))
      candidateGroups = openaiImageGroups.length > 0 ? openaiImageGroups : nonCodex
    }
  }

  if (strategy === 'manual') {
    const keyGroup = resolveOpenLuxKeyGroupForModel(modelId) as OpenLuxGroupBindingKey
    const bound = bindings[keyGroup]?.trim()
    if (bound && validGroups.includes(bound)) {
      return { group: bound, ratio: groupRatios[bound], groupMismatch: false }
    }
    const cheapest = candidateGroups[0]
    return { group: cheapest, ratio: groupRatios[cheapest], groupMismatch: true }
  }

  const cheapest = candidateGroups[0]
  return { group: cheapest, ratio: groupRatios[cheapest], groupMismatch: false }
}

function pricesDiffer(a: OpenLuxModelLivePrice | undefined, b: OpenLuxModelLivePrice): boolean {
  if (!a) return true
  return (
    a.delisted !== b.delisted
    || a.resolvedGroup !== b.resolvedGroup
    || a.inputPerMillionCny !== b.inputPerMillionCny
    || a.outputPerMillionCny !== b.outputPerMillionCny
    || a.flatCny !== b.flatCny
  )
}

export async function syncOpenLuxPricingSnapshot(options?: {
  fetchImpl?: typeof fetch
  serviceConfig?: ServiceConfig
  now?: Date
  persist?: boolean
  baseUrl?: string
}): Promise<OpenLuxSyncResult> {
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch
  const now = options?.now ?? new Date()
  const attemptIso = now.toISOString()
  const baseUrl = (options?.baseUrl || OPENLUX_PUBLIC_BASE_URL).replace(/\/+$/, '')
  const shouldPersist = options?.persist !== false
  const previous = readOpenLuxPricingSnapshot()

  try {
    const [statusRaw, pricingRaw] = await Promise.all([
      fetchJsonWithTimeout(`${baseUrl}/api/status`, fetchImpl, OPENLUX_FETCH_TIMEOUT_MS).catch(() => null),
      fetchJsonWithTimeout(`${baseUrl}/api/pricing`, fetchImpl, OPENLUX_FETCH_TIMEOUT_MS),
    ])

    let usdExchangeRate = OPENLUX_FALLBACK_USD_RATE
    if (isRecord(statusRaw) && isRecord(statusRaw.data)) {
      const parsedRate = Number(statusRaw.data.usd_exchange_rate)
      if (Number.isFinite(parsedRate) && parsedRate > 0) {
        usdExchangeRate = parsedRate
      }
    }

    if (!isRecord(pricingRaw)) {
      throw new Error('OpenLux /api/pricing response is not an object')
    }
    const rawGroupRatios = isRecord(pricingRaw.group_ratio)
      ? pricingRaw.group_ratio
      : (isRecord(pricingRaw.data) && isRecord(pricingRaw.data.group_ratio) ? pricingRaw.data.group_ratio : null)
    const rawItems = Array.isArray(pricingRaw.data)
      ? pricingRaw.data
      : (isRecord(pricingRaw.data) && Array.isArray(pricingRaw.data.models) ? pricingRaw.data.models : null)

    if (!rawGroupRatios || !rawItems) {
      throw new Error('OpenLux /api/pricing missing group_ratio or data array')
    }

    const groupRatios: Record<string, number> = {}
    for (const [groupName, ratioVal] of Object.entries(rawGroupRatios)) {
      const ratioNum = Number(ratioVal)
      if (Number.isFinite(ratioNum) && ratioNum > 0) {
        groupRatios[groupName] = ratioNum
      }
    }

    const remoteByName = new Map<string, RawOpenLuxPricingItem>()
    for (const item of rawItems) {
      if (!isRecord(item) || typeof item.model_name !== 'string') continue
      const name = item.model_name.trim()
      if (name) remoteByName.set(name, item)
    }

    const tracked = collectTrackedOpenLuxModels(options?.serviceConfig)
    const { strategy, bindings } = readOpenLuxStrategyConfig(options?.serviceConfig)
    const models: Record<string, OpenLuxModelLivePrice> = {}
    let availableCount = 0
    let delistedCount = 0
    let warningCount = 0
    let changedCount = 0

    for (const [modelId, modality] of tracked.entries()) {
      const remote = remoteByName.get(modelId)
      const isAvailable = Boolean(remote) && remote?.available !== false
      if (!remote || !isAvailable) {
        const entry: OpenLuxModelLivePrice = {
          modelId,
          modality,
          quotaType: modality === 'image' ? 1 : 0,
          available: false,
          delisted: true,
          resolvedGroup: null,
          resolvedGroupRatio: null,
        }
        models[modelId] = entry
        delistedCount += 1
        if (pricesDiffer(previous?.models[modelId], entry)) changedCount += 1
        continue
      }

      const quotaType: 0 | 1 = Number(remote.quota_type) === 1 ? 1 : 0
      const enableGroups = Array.isArray(remote.enable_groups)
        ? remote.enable_groups.filter((g): g is string => typeof g === 'string' && g.trim().length > 0)
        : []
      const { group, ratio, groupMismatch } = resolveGroupForModel(
        modelId,
        enableGroups,
        groupRatios,
        strategy,
        bindings,
        { modality, quotaType },
      )

      const modelRatio = Number(remote.model_ratio)
      const completionRatio = Number(remote.completion_ratio)
      const modelPrice = Number(remote.model_price)

      const entry: OpenLuxModelLivePrice = {
        modelId,
        modality,
        quotaType,
        available: true,
        delisted: false,
        resolvedGroup: group,
        resolvedGroupRatio: ratio,
        ...(groupMismatch ? { groupMismatch: true } : {}),
        ...(enableGroups.length > 0 ? { enableGroups } : {}),
        ...(Number.isFinite(modelRatio) && modelRatio > 0 ? { modelRatio } : {}),
        ...(Number.isFinite(completionRatio) && completionRatio > 0 ? { completionRatio } : {}),
        ...(Number.isFinite(modelPrice) && modelPrice > 0 ? { modelPrice } : {}),
      }

      if (modality === 'image') {
        if (quotaType === 1 && ratio !== null && Number.isFinite(modelPrice) && modelPrice > 0) {
          entry.flatCny = round4(modelPrice * ratio * usdExchangeRate)
        } else if (quotaType === 0) {
          if (ratio !== null && Number.isFinite(modelRatio) && modelRatio > 0) {
            const comp = Number.isFinite(completionRatio) && completionRatio > 0 ? completionRatio : 1
            const rawInput = modelRatio * 2 * ratio * usdExchangeRate
            const rawOutput = rawInput * comp
            entry.inputPerMillionCny = round4(rawInput)
            entry.outputPerMillionCny = round4(rawOutput)
            entry.flatCny = round4((TOKEN_METERED_IMAGE_BASELINE_OUTPUT_TOKENS / 1_000_000) * rawOutput)
          } else {
            const staticEntry = findBuiltinPricingCatalogEntry('image', 'openlux', modelId)
            if (staticEntry?.pricing.mode === 'flat' && typeof staticEntry.pricing.flatAmount === 'number') {
              entry.flatCny = staticEntry.pricing.flatAmount
            }
          }
          entry.pricingWarning = 'TOKEN_METERED_IMAGE'
          warningCount += 1
        }
      } else if (quotaType === 0 && ratio !== null && Number.isFinite(modelRatio) && modelRatio > 0) {
        const comp = Number.isFinite(completionRatio) && completionRatio > 0 ? completionRatio : 1
        const rawInput = modelRatio * 2 * ratio * usdExchangeRate
        entry.inputPerMillionCny = round4(rawInput)
        entry.outputPerMillionCny = round4(rawInput * comp)
      } else if (quotaType === 1 && ratio !== null && Number.isFinite(modelPrice) && modelPrice > 0) {
        entry.flatCny = round4(modelPrice * ratio * usdExchangeRate)
      }

      models[modelId] = entry
      availableCount += 1
      if (pricesDiffer(previous?.models[modelId], entry)) changedCount += 1
    }

    const snapshot: OpenLuxLivePricingSnapshot = {
      version: 1,
      sourceBaseUrl: baseUrl,
      usdExchangeRate,
      strategy,
      syncedAt: attemptIso,
      lastSyncAttemptAt: attemptIso,
      lastSyncError: null,
      groupRatios,
      models,
      summary: {
        totalTracked: tracked.size,
        availableCount,
        delistedCount,
        warningCount,
        changedCount,
      },
    }

    if (shouldPersist) {
      await writeSnapshotAtomic(snapshot)
    } else {
      cachedSnapshot = snapshot
    }
    return { ok: true, snapshot }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (typeof logWarn === 'function') {
      logWarn('[OpenLuxPricingSync] 同步报价失败，保留现有有效快照', { error: message })
    }
    if (previous) {
      const preserved: OpenLuxLivePricingSnapshot = {
        ...previous,
        lastSyncAttemptAt: attemptIso,
        lastSyncError: message,
      }
      if (shouldPersist) {
        try {
          await writeSnapshotAtomic(preserved)
        } catch {
          // Keep in-memory preserved snapshot even if disk write fails
        }
      }
      return { ok: false, error: message, snapshot: preserved }
    }
    return { ok: false, error: message, snapshot: null }
  }
}
