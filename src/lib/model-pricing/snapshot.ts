import type { RouteFixedRetailPrice, RoutePricingMode } from '@/lib/service-config'

export interface PricingSnapshotUpstreamOverride {
  /** OpenLux live text prices at freeze time (CNY / 1M tokens) */
  inputPerMillionCny?: number
  outputPerMillionCny?: number
  /** OpenLux live flat image price at freeze time (CNY / image) */
  flatCny?: number
  /** Video provider official discount rate at freeze time */
  officialDiscountRate?: number
}

export interface PricingSnapshot {
  businessModelKey?: string
  runtimeModelKey: string
  displayName?: string
  pricingMode?: RoutePricingMode
  retailMultiplier?: number
  fixedRetailPrice?: RouteFixedRetailPrice
  upstreamUnitOverride?: PricingSnapshotUpstreamOverride
  capturedAt?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function positiveFinite(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    return undefined
  }
  return value
}

function extractFixedRetailPrice(raw: unknown): RouteFixedRetailPrice | undefined {
  if (!isRecord(raw)) return undefined
  const flatCny = positiveFinite(raw.flatCny, 0.001, 100)
  const inputPerMillionCny = positiveFinite(raw.inputPerMillionCny, 0.1, 500)
  const outputPerMillionCny = positiveFinite(raw.outputPerMillionCny, 0.1, 500)
  const next: RouteFixedRetailPrice = {
    ...(flatCny !== undefined ? { flatCny } : {}),
    ...(inputPerMillionCny !== undefined ? { inputPerMillionCny } : {}),
    ...(outputPerMillionCny !== undefined ? { outputPerMillionCny } : {}),
  }
  return Object.keys(next).length > 0 ? next : undefined
}

function extractUpstreamOverride(raw: unknown): PricingSnapshotUpstreamOverride | undefined {
  if (!isRecord(raw)) return undefined
  const inputPerMillionCny = positiveFinite(raw.inputPerMillionCny, 0.0001, 10000)
  const outputPerMillionCny = positiveFinite(raw.outputPerMillionCny, 0.0001, 10000)
  const flatCny = positiveFinite(raw.flatCny, 0.0001, 1000)
  const officialDiscountRate = positiveFinite(raw.officialDiscountRate, 0.05, 2.0)
  const next: PricingSnapshotUpstreamOverride = {
    ...(inputPerMillionCny !== undefined ? { inputPerMillionCny } : {}),
    ...(outputPerMillionCny !== undefined ? { outputPerMillionCny } : {}),
    ...(flatCny !== undefined ? { flatCny } : {}),
    ...(officialDiscountRate !== undefined ? { officialDiscountRate } : {}),
  }
  return Object.keys(next).length > 0 ? next : undefined
}

export function extractPricingSnapshot(metadata: Record<string, unknown> | undefined): PricingSnapshot | null {
  if (!metadata || typeof metadata !== 'object') return null
  const raw = metadata.__pricingSnapshot
  if (!isRecord(raw)) return null
  const runtimeModelKey = typeof raw.runtimeModelKey === 'string' ? raw.runtimeModelKey.trim() : ''
  if (!runtimeModelKey) return null
  let retailMultiplier: number | undefined
  if (raw.retailMultiplier !== undefined && raw.retailMultiplier !== null) {
    if (
      typeof raw.retailMultiplier !== 'number'
      || !Number.isFinite(raw.retailMultiplier)
      || raw.retailMultiplier < 1
      || raw.retailMultiplier > 10
    ) {
      return null
    }
    retailMultiplier = raw.retailMultiplier
  }
  const pricingMode: RoutePricingMode | undefined =
    raw.pricingMode === 'fixed' || raw.pricingMode === 'multiplier'
      ? raw.pricingMode
      : undefined
  const fixedRetailPrice = extractFixedRetailPrice(raw.fixedRetailPrice)
  const upstreamUnitOverride = extractUpstreamOverride(raw.upstreamUnitOverride)
  return {
    ...(typeof raw.businessModelKey === 'string' && raw.businessModelKey.trim() ? { businessModelKey: raw.businessModelKey.trim() } : {}),
    runtimeModelKey,
    ...(typeof raw.displayName === 'string' && raw.displayName.trim() ? { displayName: raw.displayName.trim() } : {}),
    ...(pricingMode ? { pricingMode } : {}),
    ...(retailMultiplier !== undefined ? { retailMultiplier } : {}),
    ...(fixedRetailPrice ? { fixedRetailPrice } : {}),
    ...(upstreamUnitOverride ? { upstreamUnitOverride } : {}),
    ...(typeof raw.capturedAt === 'string' ? { capturedAt: raw.capturedAt } : {}),
  }
}
