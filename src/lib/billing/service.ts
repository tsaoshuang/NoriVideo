import { assertAdmission } from '@/lib/system/maintenance'
import { enterpriseRates } from './enterprise-context'
import { customerPrice, frozenPrice } from './enterprise-store'
import { createHash, randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { logError as _ulogError } from '@/lib/logging/core'
import { getLogContext } from '@/lib/logging/context'
import { getAccountActorContext, resolveGenerationPayerId } from '@/lib/account/request-context'
import { getServiceLlmConfig } from '@/lib/service-config'
import { prisma } from '@/lib/prisma'
import { parseModelKeyStrict } from '@/lib/model-config-contract'
import {
  applyMembershipDiscount,
  calcImage,
  calcLipSync,
  calcText,
  calcUpstreamImage,
  calcUpstreamText,
  calcUpstreamVideo,
  calcUpstreamVideoByDuration,
  calcUpstreamVideoByTokens,
  calcUpstreamVoice,
  calcVideo,
  calcVideoByTokens,
  calcVideoByDuration,
  isSeedance2TokenPricedModel,
  calcVoice,
  calcVoiceDesign,
  type ModelCustomPricing,
} from './cost'
import { extractPricingSnapshot, type PricingSnapshot, type PricingSnapshotUpstreamOverride } from '@/lib/model-pricing/snapshot'
import {
  findCatalogRouteEntry,
  resolveNoriModelDisplayName,
  resolveNoriRetailMultiplier,
  resolveRuntimeModelKey,
  resolveTeamTargetBusinessKey,
} from '@/lib/nori-model-catalog'
import { parseTeamModelKey } from '@/lib/platform-services/team-model-mappings-contract'
import { readTeamModelMappingsStore } from '@/lib/platform-services/team-model-mappings-store'
import { getProviderOfficialDiscountRate } from '@/lib/model-pricing/official-video-base'
import { bopPrices } from '@/lib/providers/bopbop/pricing-sync'
import { readOpenLuxLiveModelPrice } from '@/lib/providers/openlux/pricing-sync'
import {
  confirmChargeWithRecord,
  freezeBalance,
  getBalance,
  getFreezeByIdempotencyKey,
  increasePendingFreezeAmount,
  recordShadowUsage,
  resolveFundingSource,
  rollbackFreeze,
} from './ledger'
import type { ApiType, UsageUnit } from './cost'
import { getBillingMode } from './mode'
import { BillingOperationError, DailyLimitExceededError, InsufficientBalanceError, insufficientBalanceDetails } from './errors'
import { roundMoney } from './money'
import { withTextUsageCollection, type TextUsageEntry } from './runtime-usage'
import type {
  BillingRecordParams,
  TaskBillingInfo,
} from './types'
import { BUILTIN_PRICING_VERSION } from '@/lib/model-pricing/version'
import { requireGenerationCredit } from './generation-gate'

type CostInput = {
  apiType: ApiType
  model: string
  quantity: number
  unit: UsageUnit
  metadata?: Record<string, unknown>
  quotedCost?: number
  maxCost?: number
  customPricing?: ModelCustomPricing | null
  discountRate?: number
}

type SyncBillingParams<T> = {
  userId: string
  projectId: string
  action: string
  apiType: ApiType
  model: string
  quantity: number
  unit: UsageUnit
  metadata?: Record<string, unknown>
  quotedCost?: number
  maxCost?: number
  customPricing?: ModelCustomPricing | null
  extractActualQuantity?: (result: T) => number | null | undefined
}

type ResolvedActual = {
  actualCost: number
  actualQuantity: number
  upstreamCost?: number
  metadata?: Record<string, unknown>
}

function captureUpstreamOverride(runtimeModelKey: string): PricingSnapshotUpstreamOverride | undefined {
  const parsed = parseModelKeyStrict(runtimeModelKey)
  if (!parsed) return undefined
  if (parsed.provider === 'bopbop') {
    const bopRates=bopPrices(parsed.modelId)
    return bopRates ? {bopRates} : undefined
  }
  if (parsed.provider === 'openlux') {
    const live = readOpenLuxLiveModelPrice(parsed.modelId)
    if (live && !live.delisted && live.available !== false) {
      const override: PricingSnapshotUpstreamOverride = {}
      if (live.modality === 'image' && typeof live.flatCny === 'number' && live.flatCny > 0) {
        override.flatCny = live.flatCny
      } else if (live.quotaType === 0) {
        if (typeof live.inputPerMillionCny === 'number' && live.inputPerMillionCny > 0) {
          override.inputPerMillionCny = live.inputPerMillionCny
        }
        if (typeof live.outputPerMillionCny === 'number' && live.outputPerMillionCny > 0) {
          override.outputPerMillionCny = live.outputPerMillionCny
        }
      } else if (typeof live.flatCny === 'number' && live.flatCny > 0) {
        override.flatCny = live.flatCny
      }
      if (Object.keys(override).length > 0) return override
    }
    return undefined
  }
  const discountRate = getProviderOfficialDiscountRate(parsed.provider)
  if (discountRate !== null) {
    return { officialDiscountRate: discountRate }
  }
  return undefined
}

function resolveTeamAliasSnapshotDisplayName(
  teamModelKey: string,
  managerViewer?: { workspaceOwnerId?: string | null },
): string | undefined {
  const parsed = parseTeamModelKey(teamModelKey)
  if (!parsed) return undefined
  const store = readTeamModelMappingsStore()
  const actorCtx = getAccountActorContext()
  const ownerId = (managerViewer?.workspaceOwnerId || actorCtx?.workspaceOwnerId || '').trim()
  const subaccountId = (actorCtx?.actorId || '').trim()
  const candidates = ownerId && store.workspaces[ownerId]
    ? [store.workspaces[ownerId]]
    : Object.values(store.workspaces)
  for (const mapping of candidates) {
    const entry = mapping?.entries?.find((item) => item.aliasId === parsed.aliasId)
    if (!entry) continue
    const overrideName = subaccountId && mapping === store.workspaces[ownerId]
      ? mapping.subaccountOverrides?.[subaccountId]?.[parsed.aliasId]?.displayName?.trim()
      : undefined
    const label = overrideName || entry.displayName?.trim()
    if (label) return label
  }
  return undefined
}

function capturePricingSnapshot(
  model: string,
  existingMetadata?: Record<string, unknown>,
): PricingSnapshot | null {
  const existing = extractPricingSnapshot(existingMetadata)
  if (existing) return existing
  const trimmed = (model || '').trim()
  if (!trimmed) return null
  const teamTarget = resolveTeamTargetBusinessKey(trimmed)
  const businessModelKey = teamTarget ? teamTarget.targetModelKey : trimmed
  const viewer = teamTarget ? teamTarget.managerViewer : undefined
  const teamDisplayName = teamTarget ? resolveTeamAliasSnapshotDisplayName(trimmed, viewer) : undefined
  const parsedBusiness = parseModelKeyStrict(businessModelKey)
  if (parsedBusiness?.provider !== 'nori') {
    // BILL-036 defense-in-depth: if a real retail request passes a raw upstream provider::modelId,
    // reverse-map it to its enabled nori:: catalog route so retailMultiplier / fixedRetailPrice apply.
    const actorCtx = getAccountActorContext()
    if (!actorCtx?.workspaceOwnerId) return null
    const llm = getServiceLlmConfig()
    const matchedRoute = llm?.catalogRoutes?.find(
      (entry) => entry.enabled !== false && entry.targetModelKey === businessModelKey,
    )
    if (!matchedRoute?.key) return null
    const pricingMode = matchedRoute.pricingMode || 'multiplier'
    const retailMultiplier = resolveNoriRetailMultiplier(matchedRoute.key)
    const fixedRetailPrice = pricingMode === 'fixed' ? matchedRoute.fixedRetailPrice : undefined
    const upstreamUnitOverride = captureUpstreamOverride(businessModelKey)
    const resolvedDisplayName = teamDisplayName || matchedRoute.displayName
    return {
      businessModelKey: matchedRoute.key,
      runtimeModelKey: businessModelKey,
      ...(resolvedDisplayName ? { displayName: resolvedDisplayName } : {}),
      pricingMode,
      retailMultiplier,
      ...(fixedRetailPrice ? { fixedRetailPrice } : {}),
      ...(upstreamUnitOverride ? { upstreamUnitOverride } : {}),
      capturedAt: new Date().toISOString(),
    }
  }
  const runtimeModelKey = resolveRuntimeModelKey(businessModelKey, viewer)
  if (!runtimeModelKey || runtimeModelKey === businessModelKey) return null
  const displayName = teamDisplayName || resolveNoriModelDisplayName(businessModelKey, viewer) || undefined
  const routeEntry = findCatalogRouteEntry(businessModelKey)
  const pricingMode = routeEntry?.pricingMode || 'multiplier'
  const retailMultiplier = resolveNoriRetailMultiplier(businessModelKey)
  const fixedRetailPrice = pricingMode === 'fixed' ? routeEntry?.fixedRetailPrice : undefined
  const upstreamUnitOverride = captureUpstreamOverride(runtimeModelKey)
  return {
    businessModelKey,
    runtimeModelKey,
    ...(displayName ? { displayName } : {}),
    pricingMode,
    retailMultiplier,
    ...(fixedRetailPrice ? { fixedRetailPrice } : {}),
    ...(upstreamUnitOverride ? { upstreamUnitOverride } : {}),
    capturedAt: new Date().toISOString(),
  }
}

function withCapturedPricingSnapshot(
  model: string,
  metadata?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const snapshot = capturePricingSnapshot(model, metadata)
  if (!snapshot) return metadata
  return {
    ...(metadata || {}),
    __pricingSnapshot: snapshot,
  }
}

function resolveUpstreamCostSafe(input: {
  apiType: ApiType
  model: string
  quantity: number
  metadata?: Record<string, unknown>
  customPricing?: ModelCustomPricing | null
  textUsage?: TextUsageEntry[]
  actualVideoTokens?: number | null
  durationSeconds?: number | null
  resolution?: string
}): number | undefined {
  try {
    if (input.apiType === 'text') {
      if (Array.isArray(input.textUsage) && input.textUsage.length > 0) {
        let sum = 0
        for (const item of input.textUsage) {
          const inTok = Math.max(0, Math.floor(Number(item.inputTokens || 0)))
          const outTok = Math.max(0, Math.floor(Number(item.outputTokens || 0)))
          if (inTok > 0 || outTok > 0) {
            sum += calcUpstreamText(input.model || item.model || 'unknown', inTok, outTok, input.customPricing, input.metadata)
          }
        }
        return normalizeMoney(sum)
      }
      const inTok = Number(input.metadata?.actualInputTokens ?? input.metadata?.inputTokens ?? input.metadata?.maxInputTokens ?? Math.floor(input.quantity * 0.7))
      const outTok = Number(input.metadata?.actualOutputTokens ?? input.metadata?.outputTokens ?? input.metadata?.maxOutputTokens ?? Math.max(input.quantity - inTok, 0))
      return normalizeMoney(calcUpstreamText(input.model, Math.max(inTok, 0), Math.max(outTok, 0), input.customPricing, input.metadata))
    }
    if (input.apiType === 'image') {
      return normalizeMoney(calcUpstreamImage(input.model, input.quantity, input.metadata, input.customPricing))
    }
    if (input.apiType === 'video') {
      const res = input.resolution || (typeof input.metadata?.resolution === 'string' ? input.metadata.resolution : '720p')
      if (isSeedance2TokenPricedModel(input.model, input.metadata) && typeof input.actualVideoTokens === 'number' && input.actualVideoTokens >= 0) {
        return normalizeMoney(calcUpstreamVideoByTokens(input.model, input.actualVideoTokens, input.metadata))
      }
      if (typeof input.durationSeconds === 'number' && input.durationSeconds > 0 && !isSeedance2TokenPricedModel(input.model, input.metadata)) {
        return normalizeMoney(calcUpstreamVideoByDuration(input.model, input.durationSeconds, res, input.quantity, input.metadata, input.customPricing))
      }
      return normalizeMoney(calcUpstreamVideo(input.model, res, input.quantity, input.metadata, input.customPricing))
    }
    if (input.apiType === 'voice') {
      return normalizeMoney(calcUpstreamVoice(input.quantity, input.model, input.metadata))
    }
    return undefined
  } catch {
    return undefined
  }
}

type UsageByModel = Record<string, { inputTokens: number; outputTokens: number; cost: number }>

const MONEY_SCALE = 6
const MONEY_EPSILON = 1e-9

function normalizeMoney(value: number): number {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return 0
  return roundMoney(Math.max(0, numeric), MONEY_SCALE)
}

function asNumber(value: unknown): number | null {
  if (value == null || value === '' || typeof value === 'boolean') return null
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  return n
}

/**
 * 全站统一模型单价：取消会员等级与消费折扣差异，所有账号均按 1.0x 原价计费。
 */
export async function resolveActiveMembershipDiscountRate(_userId: string): Promise<number> {
  return 1.0
}

function resolveCost(input: CostInput) {
  const discountRate = typeof input.discountRate === 'number' && Number.isFinite(input.discountRate)
    ? input.discountRate
    : 1.0
  const asMoney = (value: number) => normalizeMoney(applyMembershipDiscount(value, discountRate))

  if (typeof input.maxCost === 'number' && input.maxCost >= 0) {
    return normalizeMoney(input.maxCost)
  }

  if (typeof input.quotedCost === 'number' && input.quotedCost >= 0) {
    return normalizeMoney(input.quotedCost)
  }

  switch (input.apiType) {
    case 'text': {
      const inputTokens = Number(input.metadata?.inputTokens ?? input.metadata?.maxInputTokens ?? Math.floor(input.quantity * 0.7))
      const outputTokens = Number(input.metadata?.outputTokens ?? input.metadata?.maxOutputTokens ?? Math.max(input.quantity - inputTokens, 0))
      return asMoney(calcText(input.model, Math.max(inputTokens, 0), Math.max(outputTokens, 0), input.customPricing, input.metadata))
    }
    case 'image':
      return asMoney(calcImage(input.model, input.quantity, input.metadata, input.customPricing))
    case 'video': {
      const resolution = typeof input.metadata?.resolution === 'string' ? input.metadata.resolution : '720p'
      return asMoney(calcVideo(input.model, resolution, input.quantity, input.metadata, input.customPricing))
    }
    case 'voice':
      return asMoney(calcVoice(input.quantity, input.model, input.metadata))
    case 'voice-design':
      return asMoney(calcVoiceDesign())
    case 'lip-sync':
      return asMoney(calcLipSync(input.model))
    default:
      throw new BillingOperationError('BILLING_INVALID_API_TYPE', `Unsupported billing apiType: ${String(input.apiType)}`, {
        apiType: input.apiType,
        model: input.model,
      })
  }
}

function resolveTextCostFromUsage(
  usage: TextUsageEntry[],
  customPricing?: ModelCustomPricing | null,
  billingModel?: string,
  discountRate = 1.0,
  metadata?: Record<string, unknown>,
): ResolvedActual | null {
  if (!Array.isArray(usage) || usage.length === 0) return null

  let inputTokens = 0
  let outputTokens = 0
  let cost = 0
  const byModel: UsageByModel = {}

  for (const item of usage) {
    const inTokens = Math.max(0, Math.floor(Number(item.inputTokens || 0)))
    const outTokens = Math.max(0, Math.floor(Number(item.outputTokens || 0)))
    const model = item.model || 'unknown'
    const hasBillableTokens = inTokens > 0 || outTokens > 0
    // Provider responses commonly report only the runtime model id (for
    // example `gpt-5.5`). Pricing, however, belongs to the stable model key
    // selected for the task (for example `nori::nori-gpt`). Keep the runtime
    // model in usage metadata, but never use that unqualified id as the
    // billing identity.
    const pricingModel = billingModel || model
    const itemCost = hasBillableTokens
      ? normalizeMoney(applyMembershipDiscount(calcText(pricingModel, inTokens, outTokens, customPricing, metadata), discountRate))
      : 0

    inputTokens += inTokens
    outputTokens += outTokens
    cost += itemCost

    if (!byModel[model]) {
      byModel[model] = { inputTokens: 0, outputTokens: 0, cost: 0 }
    }
    byModel[model].inputTokens += inTokens
    byModel[model].outputTokens += outTokens
    byModel[model].cost += itemCost
  }

  const upstreamCost = resolveUpstreamCostSafe({
    apiType: 'text',
    model: billingModel || usage[0]?.model || 'unknown',
    quantity: inputTokens + outputTokens,
    metadata,
    customPricing,
    textUsage: usage,
  })

  return {
    actualCost: normalizeMoney(cost),
    actualQuantity: inputTokens + outputTokens,
    ...(upstreamCost !== undefined ? { upstreamCost } : {}),
    metadata: {
      actualInputTokens: inputTokens,
      actualOutputTokens: outputTokens,
      usageByModel: byModel,
      ...(upstreamCost !== undefined ? { upstreamCost } : {}),
    },
  }
}

function resolveRecordModel(defaultModel: string, metadata?: Record<string, unknown>) {
  const usageByModelValue = metadata?.usageByModel
  if (!usageByModelValue || typeof usageByModelValue !== 'object' || Array.isArray(usageByModelValue)) {
    return {
      model: defaultModel,
      actualModels: [] as string[],
    }
  }
  const actualModels = Object.keys(usageByModelValue as UsageByModel).filter((item) => typeof item === 'string' && item.trim())
  if (actualModels.length === 0) {
    return {
      model: defaultModel,
      actualModels,
    }
  }
  if (actualModels.length === 1) {
    return {
      model: actualModels[0],
      actualModels,
    }
  }
  return {
    model: 'multi-model',
    actualModels,
  }
}

async function executeWithUsage<T>(
  apiType: ApiType,
  execute: () => Promise<T>,
): Promise<{ result: T; textUsage: TextUsageEntry[] }> {
  if (apiType !== 'text') {
    return {
      result: await execute(),
      textUsage: [],
    }
  }
  return await withTextUsageCollection(execute)
}

function clampChargedCost(actualCost: number, freezeCost: number) {
  const normalizedActual = normalizeMoney(actualCost)
  const normalizedFreeze = normalizeMoney(freezeCost)
  if (normalizedActual <= normalizedFreeze + MONEY_EPSILON) {
    return normalizedActual
  }
  _ulogError('[Billing] actual cost exceeds frozen max, overage freeze required', {
    actualCost: normalizedActual,
    frozenCost: normalizedFreeze,
    requiredOverage: normalizeMoney(normalizedActual - normalizedFreeze),
  })
  return normalizedActual
}

async function ensureFreezeCoverage(params: {
  freezeId: string
  actualCost: number
  quotedCost: number
  allowPartialSettle?: boolean
}): Promise<{ chargedCost: number; uncollectedOverage: number }> {
  const normalizedQuoted = normalizeMoney(params.quotedCost)
  const chargedCost = clampChargedCost(params.actualCost, normalizedQuoted)
  if (chargedCost <= normalizedQuoted + MONEY_EPSILON) {
    return { chargedCost, uncollectedOverage: 0 }
  }

  const overage = normalizeMoney(chargedCost - normalizedQuoted)
  if (overage <= MONEY_EPSILON) {
    return { chargedCost, uncollectedOverage: 0 }
  }
  let expanded = false
  try {
    expanded = await increasePendingFreezeAmount(params.freezeId, overage)
  } catch (error) {
    if (error instanceof DailyLimitExceededError && params.allowPartialSettle) {
      _ulogError('[Billing] overage freeze expansion hit daily limit on completed task; settling up to frozen amount', {
        freezeId: params.freezeId,
        actualCost: chargedCost,
        frozenCost: normalizedQuoted,
        uncollectedOverage: overage,
      })
      return { chargedCost: normalizedQuoted, uncollectedOverage: overage }
    }
    throw error
  }
  if (expanded) {
    return { chargedCost, uncollectedOverage: 0 }
  }

  // BILL-010: For already-completed async tasks, NEVER roll back the entire freeze when overage
  // cannot be expanded — settle up to the frozen amount and record uncollectedOverage instead of giving the asset away free.
  if (params.allowPartialSettle) {
    _ulogError('[Billing] overage freeze expansion failed on completed task; settling up to frozen amount', {
      freezeId: params.freezeId,
      actualCost: chargedCost,
      frozenCost: normalizedQuoted,
      uncollectedOverage: overage,
    })
    return { chargedCost: normalizedQuoted, uncollectedOverage: overage }
  }

  // The freeze row owns the payer; a task frozen before the payer switch is
  // still settled against the manager wallet and must not auto-top-up.
  const freeze = await prisma.balanceFreeze.findUnique({
    where: { id: params.freezeId },
    select: { userId: true },
  })
  await rollbackFreeze(params.freezeId)
  const payerId = freeze?.userId
  if (!payerId) {
    throw new InsufficientBalanceError(chargedCost, 0)
  }
  const [balance, funding] = await Promise.all([getBalance(payerId), resolveFundingSource(payerId)])
  throw new InsufficientBalanceError(chargedCost, balance.balance, { memberPointMode: funding.pointMode })
}

function resolveActualForSync<T>(
  params: SyncBillingParams<T>,
  result: T,
  textUsage: TextUsageEntry[],
  quotedCost: number,
  discountRate = 1.0,
): ResolvedActual {
  const textResolved = resolveTextCostFromUsage(textUsage, params.customPricing, params.model, discountRate, params.metadata)
  if (params.apiType === 'text' && textResolved) {
    if (textResolved.actualQuantity > 0) {
      return textResolved
    }
    return {
      actualCost: quotedCost,
      actualQuantity: params.quantity,
      upstreamCost: textResolved.upstreamCost,
      metadata: {
        ...(textResolved.metadata || {}),
      },
    }
  }

  if (params.extractActualQuantity) {
    const actualQuantity = asNumber(params.extractActualQuantity(result))
    if (actualQuantity !== null && actualQuantity >= 0) {
      const upstreamCost = resolveUpstreamCostSafe({
        apiType: params.apiType,
        model: params.model,
        quantity: actualQuantity,
        metadata: params.metadata,
        customPricing: params.customPricing,
      })
      return {
        actualCost: resolveCost({
          apiType: params.apiType,
          model: params.model,
          quantity: actualQuantity,
          unit: params.unit,
          metadata: params.metadata,
          customPricing: params.customPricing,
          discountRate,
        }),
        actualQuantity,
        ...(upstreamCost !== undefined ? { upstreamCost } : {}),
      }
    }
  }

  const upstreamCost = resolveUpstreamCostSafe({
    apiType: params.apiType,
    model: params.model,
    quantity: params.quantity,
    metadata: params.metadata,
    customPricing: params.customPricing,
  })
  return {
    actualCost: quotedCost,
    actualQuantity: params.quantity,
    ...(upstreamCost !== undefined ? { upstreamCost } : {}),
  }
}

function resolveTaskActual(
  info: Extract<TaskBillingInfo, { billable: true }>,
  quotedCost: number,
  options?: {
    result?: Record<string, unknown> | void
    textUsage?: TextUsageEntry[]
  },
  customPricing?: ModelCustomPricing | null,
  discountRate = 1.0,
): ResolvedActual {
  const payload = options?.result && typeof options.result === 'object' ? options.result : null
  // BILL-003: Short-circuit superseded/already-ready tasks that performed zero upstream work
  if (payload?.skippedBilling === true) {
    return {
      actualCost: 0,
      actualQuantity: 0,
      upstreamCost: 0,
      metadata: { skippedBilling: true },
    }
  }

  const textResolved = resolveTextCostFromUsage(
    options?.textUsage || [],
    customPricing,
    info.model,
    discountRate,
    info.metadata,
  )
  if (info.apiType === 'text' && textResolved) {
    if (textResolved.actualQuantity > 0) {
      return textResolved
    }
    return {
      actualCost: quotedCost,
      actualQuantity: info.quantity,
      upstreamCost: textResolved.upstreamCost,
      metadata: {
        ...(textResolved.metadata || {}),
      },
    }
  }

  const actualVideoTokens = payload
    ? asNumber((payload as Record<string, unknown>).actualVideoTokens)
    : null
  if (info.apiType === 'video' && isSeedance2TokenPricedModel(info.model, info.metadata)
    && actualVideoTokens !== null && actualVideoTokens >= 0) {
    // BILL-018: Merge actual resolution from worker result into Seedance token settlement metadata
    const tokenResolution = typeof payload?.resolution === 'string' && payload.resolution.trim()
      ? payload.resolution.trim()
      : (typeof info.metadata?.resolution === 'string' ? info.metadata.resolution : undefined)
    const tokenMetadata = {
      ...(info.metadata || {}),
      ...(tokenResolution ? { resolution: tokenResolution } : {}),
    }
    const upstreamCost = resolveUpstreamCostSafe({
      apiType: 'video',
      model: info.model,
      quantity: info.quantity,
      metadata: tokenMetadata,
      customPricing,
      actualVideoTokens,
      ...(tokenResolution ? { resolution: tokenResolution } : {}),
    })
    return {
      actualCost: normalizeMoney(applyMembershipDiscount(calcVideoByTokens(info.model, actualVideoTokens, tokenMetadata), discountRate)),
      actualQuantity: actualVideoTokens,
      ...(upstreamCost !== undefined ? { upstreamCost } : {}),
      metadata: {
        ...(tokenResolution ? { resolution: tokenResolution } : {}),
        actualVideoTokens,
        ...(upstreamCost !== undefined ? { upstreamCost } : {}),
      },
    }
  }
  if (info.apiType === 'video') {
    const duration = asNumber(payload?.durationSeconds ?? payload?.actualDurationSeconds ?? payload?.duration)
    const actualInputVideoSeconds = asNumber(payload?.inputVideoSeconds)
    const resolution = typeof payload?.resolution === 'string' ? payload.resolution : info.metadata?.resolution
    const metadata = {
      ...info.metadata,
      ...(typeof resolution === 'string' ? { resolution } : {}),
      ...(duration !== null && duration > 0 ? { duration } : {}),
      // BILL-017: Honor explicit 0 inputVideoSeconds to overwrite pre-frozen inputVideoSeconds when provider duration already includes total
      ...(actualInputVideoSeconds !== null && actualInputVideoSeconds >= 0
        ? (actualInputVideoSeconds > 0
          ? { inputVideoSeconds: actualInputVideoSeconds, containsVideoInput: true }
          : { inputVideoSeconds: 0 })
        : {}),
      ...(typeof payload?.generateAudio === 'boolean' ? { generateAudio: payload.generateAudio } : {}),
      ...(actualVideoTokens !== null ? { actualVideoTokens } : {}),
    }
    const isTokenPriced = isSeedance2TokenPricedModel(info.model, metadata)
    const upstreamCost = resolveUpstreamCostSafe({
      apiType: 'video',
      model: info.model,
      quantity: info.quantity,
      metadata,
      customPricing,
      durationSeconds: duration,
      resolution: typeof resolution === 'string' ? resolution : '720p',
    })
    return {
      actualCost: duration !== null && duration > 0 && !isTokenPriced
        ? normalizeMoney(applyMembershipDiscount(
            calcVideoByDuration(
              info.model,
              duration,
              typeof resolution === 'string' ? resolution : '720p',
              info.quantity,
              metadata,
              customPricing,
            ),
            discountRate,
          ))
        : resolveCost({ apiType: 'video', model: info.model, quantity: info.quantity, unit: info.unit, metadata: { ...metadata, __measuredDuration: true }, customPricing, discountRate }),
      // Video count is not a duration or token count on duration-priced models.
      actualQuantity: info.quantity,
      ...(upstreamCost !== undefined ? { upstreamCost } : {}),
      metadata: {
        ...metadata,
        ...(upstreamCost !== undefined ? { upstreamCost } : {}),
      },
    }
  }
  const actualQuantity = payload
    ? asNumber(
      (payload as Record<string, unknown>).actualQuantity
      ?? (payload as Record<string, unknown>).actualSeconds
      ?? (payload as Record<string, unknown>).actualDurationSeconds
      ?? (payload as Record<string, unknown>).actualCharacters
    )
    : null

  if (actualQuantity !== null && actualQuantity >= 0) {
    const upstreamCost = resolveUpstreamCostSafe({
      apiType: info.apiType,
      model: info.model,
      quantity: actualQuantity,
      metadata: info.metadata,
      customPricing,
    })
    return {
      actualCost: resolveCost({
        apiType: info.apiType,
        model: info.model,
        quantity: actualQuantity,
        unit: info.unit,
        metadata: info.metadata,
        customPricing,
        discountRate,
      }),
      actualQuantity,
      ...(upstreamCost !== undefined ? { upstreamCost } : {}),
    }
  }

  const upstreamCost = resolveUpstreamCostSafe({
    apiType: info.apiType,
    model: info.model,
    quantity: info.quantity,
    metadata: info.metadata,
    customPricing,
  })
  return {
    actualCost: resolveCost({
      apiType: info.apiType,
      model: info.model,
      quantity: info.quantity,
      unit: info.unit,
      metadata: info.metadata,
      quotedCost: info.maxFrozenCost,
      customPricing,
      discountRate,
    }),
    actualQuantity: info.quantity,
    ...(upstreamCost !== undefined ? { upstreamCost } : {}),
  }
}

function buildSyncBillingKey<T>(params: SyncBillingParams<T>, recordParams: BillingRecordParams) {
  if (recordParams.billingKey) return recordParams.billingKey

  const metadataFingerprint = JSON.stringify({
    ...(recordParams.metadata || {}),
    ...(params.metadata || {}),
  })
  const requestId =
    recordParams.requestId
    || (typeof recordParams.metadata?.requestId === 'string' ? recordParams.metadata.requestId : null)
    || getLogContext().requestId

  if (requestId) {
    const digest = createHash('sha1')
      .update(`${params.userId}:${resolveGenerationPayerId(params.userId)}:${params.projectId}:${params.action}:${params.apiType}:${params.model}:${params.quantity}:${metadataFingerprint}:${requestId}`)
      .digest('hex')
      .slice(0, 16)
    return `sync_${requestId}_${digest}`
  }

  return `sync_${randomUUID()}`
}

async function withSyncBillingCore<T>(
  params: SyncBillingParams<T>,
  recordParams: BillingRecordParams,
  execute: () => Promise<T>,
): Promise<T> {
  await assertAdmission(params.apiType)
  // This preflight also applies in OFF/SHADOW modes and to zero-priced custom
  // models. No synchronous generation path may contact a provider at zero
  // points; ENFORCE mode then performs the stricter full-cost reservation.
  await requireGenerationCredit(params.userId)
  const payerId = resolveGenerationPayerId(params.userId)
  const pricingVersion = BUILTIN_PRICING_VERSION
  const pricingSelections = params.metadata || {}
  const mode = await getBillingMode()
  if (mode === 'OFF') {
    return await execute()
  }

  const discountRateSnapshot = await resolveActiveMembershipDiscountRate(params.userId)
  const policy = await customerPrice(params.userId)
  const enrichedMetadata = withCapturedPricingSnapshot(params.model, policy ? { ...params.metadata, __pricingSnapshot: undefined } : params.metadata)
  const effectiveParams: SyncBillingParams<T> = { ...params, metadata: { ...enrichedMetadata, enterpriseRevision: policy?.id } }
  const quotedCost = enterpriseRates.run(policy?.plan ?? null, () => resolveCost({
    apiType: effectiveParams.apiType,
    model: effectiveParams.model,
    quantity: effectiveParams.quantity,
    unit: effectiveParams.unit,
    metadata: effectiveParams.metadata,
    quotedCost: policy ? undefined : effectiveParams.quotedCost,
    maxCost: policy ? undefined : effectiveParams.maxCost,
    customPricing: effectiveParams.customPricing,
    discountRate: discountRateSnapshot,
  }))
  const measure = (result:T, usage:TextUsageEntry[]) => enterpriseRates.run(policy?.plan ?? null, () => resolveActualForSync(effectiveParams,result,usage,quotedCost,discountRateSnapshot))

  if (quotedCost <= 0) {
    if (mode === 'ENFORCE') {
      throw new BillingOperationError(
        'BILLING_UNKNOWN_MODEL',
        `Refusing unpriced ${effectiveParams.apiType} model in ENFORCE mode: ${effectiveParams.model}`,
        {
          apiType: effectiveParams.apiType,
          model: effectiveParams.model,
          quotedCost,
        },
      )
    }
    return await execute()
  }

  if (mode === 'SHADOW') {
    const { result, textUsage } = await executeWithUsage(effectiveParams.apiType, execute)
    const actual = measure(result,textUsage)
    await recordShadowUsage(payerId, {
      projectId: effectiveParams.projectId,
      taskType: effectiveParams.action || null,
      action: effectiveParams.action,
      apiType: effectiveParams.apiType,
      model: effectiveParams.model,
      quantity: actual.actualQuantity,
      unit: effectiveParams.unit,
      cost: actual.actualCost,
      metadata: {
        ...(recordParams.metadata || {}),
        ...(effectiveParams.metadata || {}),
        ...(actual.metadata || {}),
        mode: 'SHADOW',
        quotedCost,
        actualCost: actual.actualCost,
        ...(actual.upstreamCost !== undefined ? { upstreamCost: actual.upstreamCost } : {}),
        discountRateSnapshot,
        pricingVersion,
        pricingSelections,
      },
    })
    return result
  }

  const billingKey = buildSyncBillingKey(params, recordParams)
  const requestId = recordParams.requestId || getLogContext().requestId || undefined
  const existingFreeze = await getFreezeByIdempotencyKey(billingKey)
  if (existingFreeze) {
    if (existingFreeze.status === 'confirmed') {
      throw new BillingOperationError(
        'BILLING_IDEMPOTENT_ALREADY_CONFIRMED',
        'duplicate billing request already confirmed',
        { billingKey, freezeId: existingFreeze.id },
      )
    }
    if (existingFreeze.status === 'pending') {
      throw new BillingOperationError(
        'BILLING_IDEMPOTENT_IN_PROGRESS',
        'duplicate billing request is already in progress',
        { billingKey, freezeId: existingFreeze.id },
      )
    }
    if (existingFreeze.status === 'rolled_back') {
      throw new BillingOperationError(
        'BILLING_IDEMPOTENT_ROLLED_BACK',
        'duplicate billing request was already rolled back',
        { billingKey, freezeId: existingFreeze.id },
      )
    }
  }

  const freezeId = await freezeBalance(payerId, quotedCost, {
    source: 'sync',
    requestId,
    idempotencyKey: billingKey,
    rejectExisting: true,
    metadata: {
      projectId: effectiveParams.projectId,
      action: effectiveParams.action,
      apiType: effectiveParams.apiType,
      model: effectiveParams.model,
      unit: effectiveParams.unit,
      quantity: effectiveParams.quantity,
      billingKey,
      requestId,
      ...(recordParams.metadata || {}),
      ...(effectiveParams.metadata || {}),
      discountRateSnapshot,
      pricingVersion,
      pricingSelections,
    },
  })
  if (!freezeId) {
    const [balance, funding] = await Promise.all([getBalance(payerId), resolveFundingSource(payerId)])
    throw new InsufficientBalanceError(quotedCost, balance.balance, { memberPointMode: funding.pointMode })
  }

  try {
    const { result, textUsage } = await executeWithUsage(effectiveParams.apiType, execute)
    const actual = measure(result,textUsage)
    const recordModel = resolveRecordModel(effectiveParams.model, actual.metadata)
    // BILL-062: Once upstream synchronous AI execution has succeeded, never roll back the
    // initial freeze to ¥0 when overage expansion fails on a low-balance wallet; settle at
    // least up to the already-frozen amount and record uncollectedOverage for audit.
    const { chargedCost, uncollectedOverage } = await ensureFreezeCoverage({
      freezeId,
      actualCost: actual.actualCost,
      quotedCost,
      allowPartialSettle: true,
    })
    await confirmChargeWithRecord(
      freezeId,
      {
        projectId: effectiveParams.projectId,
        action: effectiveParams.action,
        apiType: effectiveParams.apiType,
        model: recordModel.model,
        quantity: actual.actualQuantity,
        unit: effectiveParams.unit,
        metadata: {
          ...(recordParams.metadata || {}),
          ...(effectiveParams.metadata || {}),
          ...(actual.metadata || {}),
          mode: 'ENFORCE',
          quotedCost,
          actualCost: actual.actualCost,
          ...(actual.upstreamCost !== undefined ? { upstreamCost: actual.upstreamCost } : {}),
          chargedCost,
          ...(uncollectedOverage > 0 ? { uncollectedOverage, partialSettle: true } : {}),
          discountRateSnapshot,
          pricingVersion,
          pricingSelections,
          billingKey,
          requestId,
          ...(recordModel.actualModels.length > 0 ? { actualModels: recordModel.actualModels } : {}),
        },
      },
      { chargedAmount: chargedCost },
    )
    if (typeof recordParams.onChargedCost === 'function' && Number.isFinite(chargedCost) && chargedCost >= 0) {
      try {
        recordParams.onChargedCost(chargedCost)
      } catch {
        // Non-fatal observer callback
      }
    }
    return result
  } catch (error) {
    try {
      const rolledBack = await rollbackFreeze(freezeId)
      if (!rolledBack) {
        _ulogError('[Billing] sync billing rollback returned false', {
          freezeId,
          billingKey,
          projectId: effectiveParams.projectId,
          action: effectiveParams.action,
          userId: payerId,
        })
      }
    } catch (rollbackError) {
      _ulogError('[Billing] sync billing rollback threw error', {
        freezeId,
        billingKey,
        projectId: effectiveParams.projectId,
        action: effectiveParams.action,
        userId: payerId,
        error: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
      })
    }
    if (error instanceof BillingOperationError) {
      throw new BillingOperationError(error.code, error.message, {
        ...(error.details || {}),
        billingKey,
        pricingVersion,
      }, error)
    }
    throw error
  }
}

/**
 * Load user custom pricing for a specific model from their stored config.
 */
async function loadUserCustomPricing(
  userId: string,
  model: string,
): Promise<ModelCustomPricing | null> {
  const parsed = parseModelKeyStrict(model)
  if (!parsed) return null

  const pref = await prisma.userPreference.findUnique({
    where: { userId },
    select: { customModels: true },
  })
  if (!pref?.customModels) return null

  let models: Array<{ modelKey: string; customPricing?: unknown }>
  try {
    models = JSON.parse(pref.customModels) as typeof models
  } catch {
    return null
  }
  if (!Array.isArray(models)) return null

  const target = models.find((m) => m.modelKey === parsed.modelKey)
  const raw = target?.customPricing
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const pricing = raw as Record<string, unknown>

  const llmRaw = (pricing.llm && typeof pricing.llm === 'object' && !Array.isArray(pricing.llm))
    ? (pricing.llm as Record<string, unknown>)
    : pricing

  const inputPerMillion = typeof llmRaw.inputPerMillion === 'number'
    ? llmRaw.inputPerMillion
    : typeof pricing.input === 'number'
      ? pricing.input
      : undefined
  const outputPerMillion = typeof llmRaw.outputPerMillion === 'number'
    ? llmRaw.outputPerMillion
    : typeof pricing.output === 'number'
      ? pricing.output
      : undefined

  const normalizeMedia = (value: unknown): ModelCustomPricing['image'] | undefined => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
    const record = value as Record<string, unknown>
    const basePrice = typeof record.basePrice === 'number' ? record.basePrice : undefined
    const rawOptions = record.optionPrices
    let optionPrices: Record<string, Record<string, number>> | undefined
    if (rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions)) {
      optionPrices = {}
      for (const [field, rawFieldOptions] of Object.entries(rawOptions as Record<string, unknown>)) {
        if (!rawFieldOptions || typeof rawFieldOptions !== 'object' || Array.isArray(rawFieldOptions)) continue
        const normalizedField: Record<string, number> = {}
        for (const [optionKey, rawAmount] of Object.entries(rawFieldOptions as Record<string, unknown>)) {
          if (typeof rawAmount !== 'number' || !Number.isFinite(rawAmount) || rawAmount < 0) continue
          normalizedField[optionKey] = rawAmount
        }
        if (Object.keys(normalizedField).length > 0) {
          optionPrices[field] = normalizedField
        }
      }
      if (Object.keys(optionPrices).length === 0) {
        optionPrices = undefined
      }
    }
    if (basePrice === undefined && optionPrices === undefined) return undefined
    return {
      ...(basePrice !== undefined ? { basePrice } : {}),
      ...(optionPrices ? { optionPrices } : {}),
    }
  }

  const image = normalizeMedia(pricing.image)
  const video = normalizeMedia(pricing.video)
  const llm = (typeof inputPerMillion === 'number' || typeof outputPerMillion === 'number')
    ? {
      ...(typeof inputPerMillion === 'number' ? { inputPerMillion } : {}),
      ...(typeof outputPerMillion === 'number' ? { outputPerMillion } : {}),
    }
    : undefined

  if (!llm && !image && !video) return null
  return {
    ...(llm ? { llm } : {}),
    ...(image ? { image } : {}),
    ...(video ? { video } : {}),
  }
}

async function resolveEffectiveCustomPricing(
  payerId: string,
  ownerUserId: string,
  model: string,
): Promise<ModelCustomPricing | null> {
  const payerPricing = await loadUserCustomPricing(payerId, model)
  if (payerPricing) return payerPricing
  if (ownerUserId && ownerUserId !== payerId) {
    return await loadUserCustomPricing(ownerUserId, model)
  }
  return null
}

export async function withTextBilling<T>(
  userId: string,
  model: string,
  maxInputTokens: number,
  maxOutputTokens: number,
  recordParams: BillingRecordParams,
  generateFn: () => Promise<T>,
): Promise<T> {
  const payerId = resolveGenerationPayerId(userId)
  const customPricing = await resolveEffectiveCustomPricing(payerId, userId, model)
  // BILL-016: Let withSyncBillingCore resolve quotedCost with membership discount & __pricingSnapshot
  return await withSyncBillingCore(
    {
      userId,
      projectId: recordParams.projectId,
      action: recordParams.action,
      apiType: 'text',
      model,
      quantity: maxInputTokens + maxOutputTokens,
      unit: 'token',
      metadata: {
        ...recordParams.metadata,
        payerId,
        maxInputTokens,
        maxOutputTokens,
      },
      customPricing,
    },
    recordParams,
    generateFn,
  )
}

export async function withImageBilling<T>(
  userId: string,
  model: string,
  count: number,
  recordParams: BillingRecordParams,
  generateFn: () => Promise<T>,
): Promise<T> {
  const payerId = resolveGenerationPayerId(userId)
  const customPricing = await resolveEffectiveCustomPricing(payerId, userId, model)
  return await withSyncBillingCore(
    {
      userId,
      projectId: recordParams.projectId,
      action: recordParams.action,
      apiType: 'image',
      model,
      quantity: count,
      unit: 'image',
      metadata: {
        ...recordParams.metadata,
        payerId,
      },
      customPricing,
    },
    recordParams,
    generateFn,
  )
}

export async function withVideoBilling<T>(
  userId: string,
  model: string,
  resolution: string,
  maxCount: number,
  recordParams: BillingRecordParams,
  generateFn: () => Promise<T>,
): Promise<T> {
  const payerId = resolveGenerationPayerId(userId)
  const customPricing = await resolveEffectiveCustomPricing(payerId, userId, model)
  return await withSyncBillingCore(
    {
      userId,
      projectId: recordParams.projectId,
      action: recordParams.action,
      apiType: 'video',
      model,
      quantity: maxCount,
      unit: 'video',
      metadata: { ...recordParams.metadata, payerId, resolution },
      customPricing,
    },
    recordParams,
    generateFn,
  )
}

export async function withVoiceBilling<T>(
  userId: string,
  maxFreezeSeconds: number,
  recordParams: BillingRecordParams,
  generateFn: () => Promise<T>,
): Promise<T> {
  const model = typeof recordParams.metadata?.model === 'string' && recordParams.metadata.model.trim()
    ? recordParams.metadata.model.trim()
    : 'nori::nori-audio'
  return await withSyncBillingCore(
    {
      userId,
      projectId: recordParams.projectId,
      action: recordParams.action,
      apiType: 'voice',
      model,
      quantity: maxFreezeSeconds,
      unit: 'second',
      metadata: recordParams.metadata,
      extractActualQuantity: (result) => {
        if (!result || typeof result !== 'object') return null
        const value =
          (result as Record<string, unknown>).actualDurationSeconds
          ?? (result as Record<string, unknown>).actualSeconds
        return asNumber(value)
      },
    },
    recordParams,
    generateFn,
  )
}

export async function withVoiceDesignBilling<T>(
  userId: string,
  recordParams: BillingRecordParams,
  generateFn: () => Promise<T>,
): Promise<T> {
  return await withSyncBillingCore(
    {
      userId,
      projectId: recordParams.projectId,
      action: recordParams.action,
      apiType: 'voice-design',
      model: 'bailian',
      quantity: 1,
      unit: 'call',
      metadata: recordParams.metadata,
    },
    recordParams,
    generateFn,
  )
}

export async function withLipSyncBilling<T>(
  userId: string,
  recordParams: BillingRecordParams,
  model = 'kling',
  generateFn: () => Promise<T>,
): Promise<T> {
  return await withSyncBillingCore(
    {
      userId,
      projectId: recordParams.projectId,
      action: recordParams.action,
      apiType: 'lip-sync',
      model,
      quantity: 1,
      unit: 'call',
      metadata: recordParams.metadata,
    },
    recordParams,
    generateFn,
  )
}

export type PreparedStreamingTextBilling = {
  id: string
  userId: string
  projectId: string
  model: string
  billingInfo: TaskBillingInfo | { billable: false } | null
}

export async function prepareStreamingTextBilling(params: {
  id?: string
  userId: string
  projectId: string
  action: string
  model: string
  maxInputTokens: number
  maxOutputTokens: number
  billingKey?: string
  metadata?: Record<string, unknown>
}): Promise<PreparedStreamingTextBilling> {
  await assertAdmission('text')
  await requireGenerationCredit(params.userId)
  const id = params.id || `stream_${randomUUID()}`
  const maxInputTokens = Math.max(0, Math.floor(params.maxInputTokens))
  const maxOutputTokens = Math.max(0, Math.floor(params.maxOutputTokens))
  const billingInfo = await prepareTaskBilling({
    id,
    userId: params.userId,
    projectId: params.projectId,
    billingInfo: {
      billable: true,
      source: 'task',
      taskType: params.action,
      apiType: 'text',
      model: params.model,
      quantity: maxInputTokens + maxOutputTokens,
      unit: 'token',
      maxFrozenCost: 0,
      pricingVersion: BUILTIN_PRICING_VERSION,
      action: params.action,
      metadata: {
        ...(params.metadata || {}),
        inputTokens: maxInputTokens,
        outputTokens: maxOutputTokens,
        maxInputTokens,
        maxOutputTokens,
      },
      billingKey: params.billingKey || id,
      status: 'quoted',
    },
  })

  return {
    id,
    userId: params.userId,
    projectId: params.projectId,
    model: params.model,
    billingInfo,
  }
}

export async function settleStreamingTextBilling(
  prepared: PreparedStreamingTextBilling,
  usage: {
    inputTokens: number
    outputTokens: number
    model?: string
  },
) {
  return await settleTaskBilling({
    id: prepared.id,
    userId: prepared.userId,
    projectId: prepared.projectId,
    billingInfo: prepared.billingInfo,
  }, {
    textUsage: [{
      model: usage.model || prepared.model,
      inputTokens: Math.max(0, Math.floor(usage.inputTokens || 0)),
      outputTokens: Math.max(0, Math.floor(usage.outputTokens || 0)),
    }],
  })
}

export async function rollbackStreamingTextBilling(
  prepared: PreparedStreamingTextBilling,
) {
  return await rollbackTaskBilling({
    id: prepared.id,
    billingInfo: prepared.billingInfo,
  })
}

export function handleBillingError(error: unknown): NextResponse | null {
  if (error instanceof InsufficientBalanceError) {
    return NextResponse.json(
      {
        error: error.message,
        code: 'INSUFFICIENT_BALANCE',
        ...insufficientBalanceDetails(error.required, error.available),
      },
      { status: 402 },
    )
  }

  if (error instanceof DailyLimitExceededError) {
    return NextResponse.json(
      {
        error: error.message,
        code: 'DAILY_LIMIT_EXCEEDED',
        limitPoints: error.limitPoints,
        usedPoints: error.usedPoints,
        requestedPoints: error.requestedPoints,
        resetsAt: error.windowEnd,
      },
      { status: 402 },
    )
  }

  return null
}

export async function prepareTaskBilling(task: {
  id: string
  userId: string
  projectId: string
  billingInfo: TaskBillingInfo | { billable: false } | null
}) {
  const info = task.billingInfo
  if (!info || !info.billable) return info

  const mode = await getBillingMode()
  const next: TaskBillingInfo = {
    ...info,
    modeSnapshot: mode,
    billingKey: info.billingKey || task.id,
    pricingVersion: info.pricingVersion || BUILTIN_PRICING_VERSION,
  }

  if (mode === 'OFF') {
    next.status = 'skipped'
    return next
  }

  const payerId = resolveGenerationPayerId(task.userId)
  const [customPricing, discountRateSnapshot] = await Promise.all([
    resolveEffectiveCustomPricing(payerId, task.userId, info.model),
    resolveActiveMembershipDiscountRate(task.userId),
  ])
  const policy = await customerPrice(task.userId)
  const pricingSnapshot = capturePricingSnapshot(info.model, policy ? undefined : info.metadata)
  next.metadata = {
    ...(info.metadata || {}),
    ...(policy ? { __pricingSnapshot: undefined } : {}),
    enterpriseRevision: policy?.id,
    ...(pricingSnapshot ? { __pricingSnapshot: pricingSnapshot } : {}),
    discountRateSnapshot,
    payerId,
  }
  let quotedCost: number
  try {
    quotedCost = enterpriseRates.run(policy?.plan ?? null, () => resolveCost({
      apiType: info.apiType,
      model: info.model,
      quantity: info.quantity,
      unit: info.unit,
      metadata: next.metadata,
      quotedCost: !policy && info.maxFrozenCost > 0
        ? applyMembershipDiscount(info.maxFrozenCost, discountRateSnapshot)
        : undefined,
      customPricing,
      discountRate: discountRateSnapshot,
    }))
  } catch (error) {
    if (mode !== 'ENFORCE' && error instanceof BillingOperationError && error.code === 'BILLING_UNKNOWN_MODEL') {
      next.status = 'skipped'
      next.maxFrozenCost = 0
      return next
    }
    throw error
  }

  if (quotedCost <= 0) {
    if (mode === 'ENFORCE') {
      throw new BillingOperationError(
        'BILLING_UNKNOWN_MODEL',
        `Refusing unpriced ${info.apiType} model in ENFORCE mode: ${info.model}`,
        {
          apiType: info.apiType,
          model: info.model,
          quotedCost,
        },
      )
    }
    next.status = 'skipped'
    return next
  }

  if (mode === 'SHADOW') {
    next.status = 'quoted'
    next.maxFrozenCost = quotedCost
    return next
  }

  const freezeId = await freezeBalance(payerId, quotedCost, {
    source: 'task',
    taskId: task.id,
    idempotencyKey: info.billingKey || task.id,
    metadata: {
      taskType: info.taskType,
      action: info.action,
      apiType: info.apiType,
      model: info.model,
      quantity: info.quantity,
      unit: info.unit,
      billingKey: info.billingKey || task.id,
      pricingVersion: info.pricingVersion || BUILTIN_PRICING_VERSION,
      pricingSelections: info.metadata || {},
      ...(next.metadata || {}),
    },
  })
  if (!freezeId) {
    const [balance, funding] = await Promise.all([getBalance(payerId), resolveFundingSource(payerId)])
    throw new InsufficientBalanceError(quotedCost, balance.balance, { memberPointMode: funding.pointMode })
  }

  next.status = 'frozen'
  next.freezeId = freezeId
  next.maxFrozenCost = quotedCost
  return next
}

export async function settleTaskBilling(task: {
  id: string
  projectId: string
  episodeId?: string | null
  userId: string
  billingInfo: TaskBillingInfo | { billable: false } | null
}, options?: {
  result?: Record<string, unknown> | void
  textUsage?: TextUsageEntry[]
  deferRollbackOnConfirmFailure?: boolean
}) {
  const info = task.billingInfo
  if (!info || !info.billable) return info

  const mode = info.modeSnapshot || await getBillingMode()
  const noChargeStatus = info.status === 'skipped' ? 'skipped' : 'settled'
  if (mode === 'OFF') {
    return {
      ...info,
      modeSnapshot: mode,
      status: noChargeStatus,
      chargedCost: 0,
    } satisfies TaskBillingInfo
  }

  // A skipped task was explicitly allowed to run without a billable price
  // during preparation (for example a newly routed internal model). Its
  // successful provider response must not be turned into a task failure by a
  // second pricing lookup during settlement.
  if (info.status === 'skipped') {
    return {
      ...info,
      modeSnapshot: mode,
      status: 'skipped',
      chargedCost: 0,
    } satisfies TaskBillingInfo
  }

  let payerId = typeof info.metadata?.payerId === 'string' && info.metadata.payerId.trim()
    ? info.metadata.payerId.trim()
    : ''
  if (!payerId && info.freezeId && typeof prisma.balanceFreeze?.findUnique === 'function') {
    const freezeRow = await prisma.balanceFreeze.findUnique({
      where: { id: info.freezeId },
      select: { userId: true },
    }).catch(() => null)
    if (freezeRow?.userId) {
      payerId = freezeRow.userId
    }
  }
  if (!payerId) {
    payerId = resolveGenerationPayerId(task.userId)
  }

  const customPricing = await resolveEffectiveCustomPricing(payerId, task.userId, info.model)
  const discountRateSnapshot =
    typeof info.metadata?.discountRateSnapshot === 'number' && Number.isFinite(info.metadata.discountRateSnapshot)
      ? info.metadata.discountRateSnapshot
      : 1.0
  let quotedCost: number
  try {
    quotedCost = resolveCost({
      apiType: info.apiType,
      model: info.model,
      quantity: info.quantity,
      unit: info.unit,
      metadata: info.metadata,
      quotedCost: info.maxFrozenCost,
      customPricing,
      discountRate: discountRateSnapshot,
    })
  } catch (error) {
    if (mode === 'SHADOW' && error instanceof BillingOperationError && error.code === 'BILLING_UNKNOWN_MODEL') {
      return {
        ...info,
        modeSnapshot: mode,
        status: noChargeStatus,
        chargedCost: 0,
      } satisfies TaskBillingInfo
    }
    throw error
  }

  if (mode === 'SHADOW' && quotedCost <= 0) {
    return {
      ...info,
      modeSnapshot: mode,
      status: noChargeStatus,
      chargedCost: 0,
    } satisfies TaskBillingInfo
  }

  let actual: ResolvedActual
  try {
    const frozen = await frozenPrice(info.metadata?.enterpriseRevision)
    actual = enterpriseRates.run(frozen?.plan ?? null, () => resolveTaskActual(info, quotedCost, options, customPricing, discountRateSnapshot))
  } catch (error) {
    if (mode === 'SHADOW' && error instanceof BillingOperationError && error.code === 'BILLING_UNKNOWN_MODEL') {
      return {
        ...info,
        modeSnapshot: mode,
        status: noChargeStatus,
        chargedCost: 0,
      } satisfies TaskBillingInfo
    }
    throw error
  }

  if (mode === 'SHADOW') {
    await recordShadowUsage(payerId, {
      projectId: task.projectId,
      episodeId: typeof task.episodeId === 'string' ? task.episodeId : null,
      taskType: info.taskType || null,
      action: info.action,
      apiType: info.apiType,
      model: info.model,
      quantity: actual.actualQuantity,
      unit: info.unit,
      cost: actual.actualCost,
      metadata: {
        ...(info.metadata || {}),
        ...(actual.metadata || {}),
        mode: 'SHADOW',
        taskId: task.id,
        taskType: info.taskType,
        quotedCost,
        pricingVersion: info.pricingVersion || BUILTIN_PRICING_VERSION,
        pricingSelections: info.metadata || {},
      },
    })
    return {
      ...info,
      modeSnapshot: mode,
      status: 'settled',
      chargedCost: 0,
    } satisfies TaskBillingInfo
  }

  if (mode !== 'ENFORCE') {
    return {
      ...info,
      modeSnapshot: mode,
      status: 'settled',
      chargedCost: 0,
    } satisfies TaskBillingInfo
  }

  if (!info.freezeId) {
    return {
      ...info,
      status: 'failed',
    } satisfies TaskBillingInfo
  }

  const { chargedCost, uncollectedOverage } = await ensureFreezeCoverage({
    freezeId: info.freezeId,
    actualCost: actual.actualCost,
    quotedCost,
    allowPartialSettle: true,
  })
  const recordModel = resolveRecordModel(info.model, actual.metadata)
  try {
    await confirmChargeWithRecord(
      info.freezeId,
      {
        projectId: task.projectId,
        action: info.action,
        apiType: info.apiType,
        model: recordModel.model,
        quantity: actual.actualQuantity,
        unit: info.unit,
        metadata: {
          ...(info.metadata || {}),
          ...(actual.metadata || {}),
          billingKey: info.billingKey || task.id,
          source: 'task',
          taskType: info.taskType,
          taskId: task.id,
          mode: 'ENFORCE',
          quotedCost,
          actualCost: actual.actualCost,
          ...(actual.upstreamCost !== undefined ? { upstreamCost: actual.upstreamCost } : {}),
          chargedCost,
          ...(uncollectedOverage > 0 ? { uncollectedOverage } : {}),
          pricingVersion: info.pricingVersion || BUILTIN_PRICING_VERSION,
          pricingSelections: info.metadata || {},
          ...(recordModel.actualModels.length > 0 ? { actualModels: recordModel.actualModels } : {}),
        },
      },
      { chargedAmount: chargedCost },
    )
  } catch (error) {
    if (options?.deferRollbackOnConfirmFailure) {
      _ulogError('[Billing] confirm task charge failed; deferring rollback so completed task is not given free', {
        taskId: task.id,
        freezeId: info.freezeId,
        error: error instanceof Error ? error.message : String(error),
      })
      if (error instanceof BillingOperationError) {
        throw new BillingOperationError(error.code, error.message, {
          ...(error.details || {}),
          taskId: task.id,
          freezeId: info.freezeId,
        }, error)
      }
      throw error
    }
    const rolledBack = (await rollbackTaskBilling({
      id: task.id,
      billingInfo: info,
    })) as TaskBillingInfo
    if (rolledBack.billable && rolledBack.status !== 'rolled_back') {
      throw new BillingOperationError('BILLING_CONFIRM_FAILED', 'confirm task charge failed; billing rollback failed', {
        taskId: task.id,
        freezeId: info.freezeId,
      }, error)
    }
    if (error instanceof BillingOperationError) {
      throw new BillingOperationError(error.code, error.message, {
        ...(error.details || {}),
        taskId: task.id,
        freezeId: info.freezeId,
      }, error)
    }
    throw error
  }

  return {
    ...info,
    status: 'settled',
    chargedCost,
  } satisfies TaskBillingInfo
}

export async function rollbackTaskBilling(task: {
  id: string
  billingInfo: TaskBillingInfo | { billable: false } | null
}) {
  const info = task.billingInfo
  if (!info || !info.billable) return info
  if (info.status === 'settled' || info.status === 'rolled_back') return info
  if (!info.freezeId) return info
  if (info.modeSnapshot !== 'ENFORCE') return info

  try {
    const rolledBack = await rollbackFreeze(info.freezeId)
    if (!rolledBack) {
      _ulogError('[Billing] rollback task freeze returned false', {
        taskId: task.id,
        freezeId: info.freezeId,
      })
      return {
        ...info,
        status: 'failed',
        metadata: {
          ...(info.metadata || {}),
          rollbackError: 'rollbackFreeze returned false',
          rollbackFailedAt: new Date().toISOString(),
        },
      } satisfies TaskBillingInfo
    }
    return {
      ...info,
      status: 'rolled_back',
    } satisfies TaskBillingInfo
  } catch (error) {
    _ulogError('[Billing] rollback task freeze failed:', error)
    return {
      ...info,
      status: 'failed',
      metadata: {
        ...(info.metadata || {}),
        rollbackError: error instanceof Error ? error.message : String(error),
        rollbackFailedAt: new Date().toISOString(),
      },
    } satisfies TaskBillingInfo
  }
}
