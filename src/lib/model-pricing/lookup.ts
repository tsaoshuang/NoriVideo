import {
  parseModelKeyStrict,
  type CapabilityValue,
} from '@/lib/model-config-contract'
import {
  findBuiltinPricingCatalogEntriesByModelId,
  findBuiltinPricingCatalogEntry,
  type BuiltinPricingCatalogEntry,
  type PricingApiType,
} from '@/lib/model-pricing/catalog'
import {
  ANTI_INVERSION_FLOOR_MULTIPLIER,
  findCatalogRouteEntry,
  resolveNoriRetailMultiplier,
  resolveRuntimeModelKey,
  resolveTeamTargetBusinessKey,
} from '@/lib/nori-model-catalog'
import { logWarn } from '@/lib/logging/core'
import { extractPricingSnapshot, type PricingSnapshot } from '@/lib/model-pricing/snapshot'
import {
  getProviderOfficialDiscountRate,
  resolveOfficialVideoBaseAmount,
  resolveOfficialVideoFamily,
} from '@/lib/model-pricing/official-video-base'
import { readOpenLuxLiveModelPrice } from '@/lib/providers/openlux/pricing-sync'
import type { RouteFixedRetailPrice } from '@/lib/service-config'

export { extractPricingSnapshot, type PricingSnapshot }

export interface PricingResolutionResolved {
  status: 'resolved'
  entry: BuiltinPricingCatalogEntry
  amount: number
  mode: 'flat' | 'capability'
  antiInversionApplied?: boolean
}

export interface PricingResolutionNotConfigured {
  status: 'not_configured'
}

export interface PricingResolutionAmbiguousModel {
  status: 'ambiguous_model'
  apiType: PricingApiType
  modelId: string
  candidates: BuiltinPricingCatalogEntry[]
}

export interface PricingResolutionMissingCapabilityMatch {
  status: 'missing_capability_match'
  entry: BuiltinPricingCatalogEntry
  selections: Record<string, CapabilityValue>
}

export type PricingResolution =
  | PricingResolutionResolved
  | PricingResolutionNotConfigured
  | PricingResolutionAmbiguousModel
  | PricingResolutionMissingCapabilityMatch

export type PricingLookupScope = 'retail' | 'upstream'

function cloneSelections(
  raw: Record<string, CapabilityValue> | undefined,
): Record<string, CapabilityValue> {
  if (!raw) return {}
  const next: Record<string, CapabilityValue> = {}
  for (const [field, value] of Object.entries(raw)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      next[field] = value
    }
  }
  return next
}

function valuesMatch(
  field: string,
  actual: CapabilityValue | undefined,
  expected: CapabilityValue,
): boolean {
  if (actual === expected) return true
  if (field === 'resolution' && typeof actual === 'string' && typeof expected === 'string') {
    return actual.trim().toLowerCase() === expected.trim().toLowerCase()
  }
  return false
}

function matchTier(
  entry: BuiltinPricingCatalogEntry,
  selections: Record<string, CapabilityValue>,
): number | null {
  const tiers = entry.pricing.tiers || []
  for (const tier of tiers) {
    const matched = Object.entries(tier.when).every(([field, expectedValue]) => (
      valuesMatch(field, selections[field], expectedValue)
    ))
    if (matched) return tier.amount
  }
  return null
}

/**
 * Returns true when a pricing catalog entry uses Seedance 2.x per-million-token
 * tiers (`when.containsVideoInput: boolean`). Used to prevent unit collisions
 * between per-5s static tables (e.g. nori::seedance2.0-mini) and token-metered
 * upstream channels (e.g. huimengi::seedance-2.0-mini).
 */
export function isTokenTierPricingEntry(entry: BuiltinPricingCatalogEntry): boolean {
  return entry.pricing.mode === 'capability'
    && (entry.pricing.tiers || []).some((tier) => typeof tier.when.containsVideoInput === 'boolean')
}

function roundScaledAmount(amount: number, multiplier: number): number {
  if (multiplier === 1) return amount
  return Math.round(amount * multiplier * 1e10) / 1e10
}

function round4(amount: number): number {
  return Math.round(amount * 10_000) / 10_000
}

function resolveUniqueModelIdEntry(apiType: PricingApiType, modelId: string): PricingResolution {
  const candidates = findBuiltinPricingCatalogEntriesByModelId(apiType, modelId)
  if (candidates.length === 0) {
    return { status: 'not_configured' }
  }
  if (candidates.length > 1) {
    return {
      status: 'ambiguous_model',
      apiType,
      modelId,
      candidates,
    }
  }

  return {
    status: 'resolved',
    entry: candidates[0],
    amount: 0,
    mode: candidates[0].pricing.mode,
  }
}

function resolveUpstreamEntryByKey(
  apiType: PricingApiType,
  routedModel: string,
): PricingResolution {
  const parsed = parseModelKeyStrict(routedModel)
  if (parsed) {
    // findBuiltinPricingCatalogEntry handles alias fallback internally
    const exact = findBuiltinPricingCatalogEntry(apiType, parsed.provider, parsed.modelId)
    if (exact) {
      return { status: 'resolved', entry: exact, amount: 0, mode: exact.pricing.mode }
    }
    // Same upstream modelId (for example Seedance on Kuaizi vs Ark) keeps one price.
    return resolveUniqueModelIdEntry(apiType, parsed.modelId)
  }
  return resolveUniqueModelIdEntry(apiType, routedModel)
}

function evaluateEntryAmount(
  entry: BuiltinPricingCatalogEntry,
  selections: Record<string, CapabilityValue>,
  multiplier: number,
): PricingResolution {
  if (entry.pricing.mode === 'flat') {
    const amount = entry.pricing.flatAmount
    if (typeof amount !== 'number') {
      return {
        status: 'missing_capability_match',
        entry,
        selections,
      }
    }
    return {
      status: 'resolved',
      entry,
      amount: roundScaledAmount(amount, multiplier),
      mode: 'flat',
    }
  }

  const amount = matchTier(entry, selections)
  if (amount === null) {
    return {
      status: 'missing_capability_match',
      entry,
      selections,
    }
  }
  return {
    status: 'resolved',
    entry,
    amount: roundScaledAmount(amount, multiplier),
    mode: 'capability',
  }
}

function resolveFixedRetailAmount(
  apiType: PricingApiType,
  selections: Record<string, CapabilityValue>,
  fixedRetailPrice: RouteFixedRetailPrice | undefined,
): number | null {
  if (!fixedRetailPrice) return null
  if (apiType === 'text') {
    if (selections.tokenType === 'input' && typeof fixedRetailPrice.inputPerMillionCny === 'number') {
      return fixedRetailPrice.inputPerMillionCny
    }
    if (selections.tokenType === 'output' && typeof fixedRetailPrice.outputPerMillionCny === 'number') {
      return fixedRetailPrice.outputPerMillionCny
    }
    return null
  }
  if ((apiType === 'image' || apiType === 'voice') && typeof fixedRetailPrice.flatCny === 'number') {
    return fixedRetailPrice.flatCny
  }
  return null
}

/**
 * Resolves the real 1.0x upstream procurement cost for a target provider model:
 * 1. OpenLux (`openlux::*` text/image): live snapshot (auto-cheapest or manual group),
 *    or freeze snapshot `upstreamUnitOverride`; falls back to `openlux.pricing.json`.
 * 2. Video providers with configured `officialDiscountRate`: authoritative official
 *    video base table × `officialDiscountRate` (strictly unit-matched, NEVER double-discounting
 *    provider static JSON tables).
 * 3. Static provider catalog fallback.
 */
function resolveUpstreamAmount(input: {
  apiType: PricingApiType
  targetKey: string
  selections: Record<string, CapabilityValue>
  snapshot?: PricingSnapshot | null
  requireTokenPricing?: boolean
}): PricingResolution {
  const { apiType, targetKey, selections, snapshot, requireTokenPricing } = input
  const parsed = parseModelKeyStrict(targetKey)
  const upstreamEntryRes = resolveUpstreamEntryByKey(apiType, targetKey)
  if (upstreamEntryRes.status !== 'resolved') return upstreamEntryRes
  const entry = upstreamEntryRes.entry

  // 1) OpenLux live / frozen snapshot pricing (text & flat-rate image)
  if (parsed?.provider === 'openlux' && (apiType === 'text' || apiType === 'image')) {
    const snapOverride = snapshot?.upstreamUnitOverride
    if (snapOverride) {
      if (apiType === 'text') {
        const snapPrice = selections.tokenType === 'input'
          ? snapOverride.inputPerMillionCny
          : selections.tokenType === 'output'
            ? snapOverride.outputPerMillionCny
            : undefined
        if (typeof snapPrice === 'number' && snapPrice > 0) {
          return { status: 'resolved', entry, amount: snapPrice, mode: 'capability' }
        }
      } else if (apiType === 'image' && typeof snapOverride.flatCny === 'number' && snapOverride.flatCny > 0) {
        return { status: 'resolved', entry, amount: snapOverride.flatCny, mode: 'flat' }
      }
    } else {
      const live = readOpenLuxLiveModelPrice(parsed.modelId)
      if (live && !live.delisted && live.available !== false) {
        if (apiType === 'text' && live.quotaType === 0) {
          const livePrice = selections.tokenType === 'input'
            ? live.inputPerMillionCny
            : selections.tokenType === 'output'
              ? live.outputPerMillionCny
              : undefined
          if (typeof livePrice === 'number' && livePrice > 0) {
            return { status: 'resolved', entry, amount: livePrice, mode: 'capability' }
          }
        } else if (
          apiType === 'image'
          && typeof live.flatCny === 'number'
          && live.flatCny > 0
        ) {
          return { status: 'resolved', entry, amount: live.flatCny, mode: 'flat' }
        }
      }
    }
  }

  // 2) Video providers with officialDiscountRate: official base × provider discount (never double-discount!)
  if (apiType === 'video' && parsed) {
    const discountRate = typeof snapshot?.upstreamUnitOverride?.officialDiscountRate === 'number'
      ? snapshot.upstreamUnitOverride.officialDiscountRate
      : (snapshot ? null : getProviderOfficialDiscountRate(parsed.provider))
    if (discountRate !== null) {
      const family = resolveOfficialVideoFamily(parsed.modelId)
      if (family) {
        const entryIsToken = isTokenTierPricingEntry(entry) || Boolean(requireTokenPricing)
        const officialBase = resolveOfficialVideoBaseAmount(family, selections, entryIsToken)
        if (officialBase !== null) {
          return {
            status: 'resolved',
            entry,
            amount: roundScaledAmount(officialBase.amount, discountRate),
            mode: 'capability',
          }
        }
      }
    }
  }

  // 3) Static provider catalog fallback
  return evaluateEntryAmount(entry, selections, 1)
}

function applyFixedPriceWithFloor(
  upstreamRes: PricingResolutionResolved,
  fixedAmount: number,
  context: { model: string; runtimeModelKey: string },
): PricingResolutionResolved {
  const floor = round4(upstreamRes.amount * ANTI_INVERSION_FLOOR_MULTIPLIER)
  if (fixedAmount < floor) {
    if (typeof logWarn === 'function') {
      logWarn('[billing] anti-inversion floor triggered (fixed mode)', {
        model: context.model,
        runtimeModelKey: context.runtimeModelKey,
        fixedAmount,
        upstreamAmount: upstreamRes.amount,
        floorAmount: floor,
      })
    }
    return {
      ...upstreamRes,
      amount: floor,
      antiInversionApplied: true,
    }
  }
  return {
    ...upstreamRes,
    amount: fixedAmount,
  }
}

/**
 * Unified single-entry pricing decision engine:
 * 1. `upstream` scope: resolves real 1.0x procurement cost (OpenLux live snapshot,
 *    official video base × provider `officialDiscountRate`, or static upstream catalog).
 * 2. `retail` scope with freeze `pricingSnapshot`: settles strictly from frozen
 *    `runtimeModelKey`, `pricingMode`, `retailMultiplier`/`fixedRetailPrice`, and
 *    `upstreamUnitOverride` (immune to mid-flight config or OpenLux sync changes).
 * 3. `retail` scope for `nori::*` / `team::*` routes:
 *    - Branch A (`pricingMode === 'fixed'`): returns `fixedRetailPrice`, guarded by
 *      `1.0x` anti-inversion floor (`antiInversionApplied: true`).
 *    - Branch B (`pricingMode !== 'fixed'`, default `'multiplier'`): whenever
 *      `routedTarget` resolves to a valid upstream cost, returns
 *      `upstreamCost × resolveNoriRetailMultiplier(effectiveModel)` (site default `1.0x`,
 *      NEVER falling back to historical 2x static `nori::*` JSON tables).
 *    - Only falls back to static `nori::*` entries when no upstream route/price exists.
 * 4. Direct `provider::modelId` calls (internal debug/probes): 1.0x real upstream cost.
 */
export function resolveBuiltinPricing(input: {
  apiType: PricingApiType
  model: string
  selections?: Record<string, CapabilityValue>
  pricingScope?: PricingLookupScope
  pricingSnapshot?: PricingSnapshot | null
  requireTokenPricing?: boolean
}): PricingResolution {
  const scope = input.pricingScope || 'retail'
  const selections = cloneSelections(input.selections)
  const snapshot = input.pricingSnapshot || null

  // 1) Upstream scope: strictly 1.0x real procurement cost
  if (scope === 'upstream') {
    const targetKey = snapshot?.runtimeModelKey || resolveRuntimeModelKey(input.model) || input.model
    return resolveUpstreamAmount({
      apiType: input.apiType,
      targetKey,
      selections,
      snapshot,
      requireTokenPricing: input.requireTokenPricing,
    })
  }

  // 2) Retail scope with captured freeze snapshot
  if (snapshot) {
    const upstreamRes = resolveUpstreamAmount({
      apiType: input.apiType,
      targetKey: snapshot.runtimeModelKey,
      selections,
      snapshot,
      requireTokenPricing: input.requireTokenPricing,
    })
    if (snapshot.pricingMode === 'fixed') {
      const fixedAmount = resolveFixedRetailAmount(input.apiType, selections, snapshot.fixedRetailPrice)
      if (fixedAmount !== null && upstreamRes.status === 'resolved') {
        return applyFixedPriceWithFloor(upstreamRes, fixedAmount, {
          model: snapshot.businessModelKey || input.model,
          runtimeModelKey: snapshot.runtimeModelKey,
        })
      }
    }
    if (typeof snapshot.retailMultiplier === 'number') {
      if (upstreamRes.status !== 'resolved') return upstreamRes
      return {
        ...upstreamRes,
        amount: roundScaledAmount(upstreamRes.amount, snapshot.retailMultiplier),
      }
    }
    if (upstreamRes.status === 'resolved') {
      const fallbackMult = snapshot.businessModelKey
        ? resolveNoriRetailMultiplier(snapshot.businessModelKey)
        : 1
      return {
        ...upstreamRes,
        amount: roundScaledAmount(upstreamRes.amount, fallbackMult),
      }
    }
    return upstreamRes
  }

  // 3) Retail scope: unwrap team::<aliasId> -> manager's route first
  const teamTarget = resolveTeamTargetBusinessKey(input.model)
  const effectiveModel = teamTarget ? teamTarget.targetModelKey : input.model
  const effectiveViewer = teamTarget ? teamTarget.managerViewer : undefined
  const directParsed = parseModelKeyStrict(effectiveModel)

  if (directParsed?.provider === 'nori') {
    const routedTarget = resolveRuntimeModelKey(effectiveModel, effectiveViewer)
    const routeEntry = findCatalogRouteEntry(effectiveModel)

    // Branch A: Fixed retail price mode with 1.0x anti-inversion floor
    if (routeEntry?.pricingMode === 'fixed') {
      const fixedAmount = resolveFixedRetailAmount(input.apiType, selections, routeEntry.fixedRetailPrice)
      if (fixedAmount !== null) {
        if (routedTarget && routedTarget !== effectiveModel) {
          const upstreamRes = resolveUpstreamAmount({
            apiType: input.apiType,
            targetKey: routedTarget,
            selections,
            requireTokenPricing: input.requireTokenPricing,
          })
          if (upstreamRes.status === 'resolved') {
            return applyFixedPriceWithFloor(upstreamRes, fixedAmount, {
              model: effectiveModel,
              runtimeModelKey: routedTarget,
            })
          }
        }
        const directNori = findBuiltinPricingCatalogEntry(input.apiType, directParsed.provider, directParsed.modelId)
        if (directNori) {
          return {
            status: 'resolved',
            entry: directNori,
            amount: fixedAmount,
            mode: directNori.pricing.mode,
          }
        }
      }
    }

    // Branch B: Unified multiplier mode (default 1.0x) -> strictly upstreamCost × retailMultiplier
    if (routedTarget && routedTarget !== effectiveModel) {
      const upstreamRes = resolveUpstreamAmount({
        apiType: input.apiType,
        targetKey: routedTarget,
        selections,
        requireTokenPricing: input.requireTokenPricing,
      })
      if (upstreamRes.status === 'resolved') {
        const multiplier = resolveNoriRetailMultiplier(effectiveModel)
        return {
          ...upstreamRes,
          amount: roundScaledAmount(upstreamRes.amount, multiplier),
        }
      }
      if (upstreamRes.status !== 'not_configured') {
        return upstreamRes
      }
    }

    // Static fallback ONLY when routedTarget is absent or upstream has no pricing entry
    const directNori = findBuiltinPricingCatalogEntry(input.apiType, directParsed.provider, directParsed.modelId)
    if (!directNori) {
      return { status: 'not_configured' }
    }
    if (input.requireTokenPricing && !isTokenTierPricingEntry(directNori)) {
      return { status: 'not_configured' }
    }
    return evaluateEntryAmount(directNori, selections, 1)
  }

  // 4) Direct provider::modelId calls (internal debug accounts / provider probes / direct tests)
  const routedModel = resolveRuntimeModelKey(effectiveModel, effectiveViewer) || effectiveModel
  return resolveUpstreamAmount({
    apiType: input.apiType,
    targetKey: routedModel,
    selections,
    requireTokenPricing: input.requireTokenPricing,
  })
}
