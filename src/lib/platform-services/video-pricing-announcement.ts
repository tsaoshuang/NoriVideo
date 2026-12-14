import { calcRetailVideo, isPerRequestVideoModel } from '@/lib/billing/cost'
import { resolveBuiltinCapabilitiesByModelKey } from '@/lib/model-capabilities/lookup'
import { parseModelKeyStrict } from '@/lib/model-config-contract'
import type { PricingSnapshot } from '@/lib/model-pricing/snapshot'
import { getRawProviderKey } from '@/lib/model-provider-contract'
import { resolveNoriModelRoute } from '@/lib/nori-model-catalog'
import type { PlatformModelRouteEntry } from '@/lib/service-config'
import { getPlatformServiceConfigResponse, type PlatformServiceConfigResponse } from './config'
import {
  customerModelDisplayName,
  hasActiveTeamModelMappingForViewer,
  resolveEffectiveRoute,
  resolveModelKeyForViewer,
  type ModelViewerContext,
} from './model-selection'
import {
  getActiveTeamMappingForSubaccount,
  resolveEffectiveTeamEntriesForSubaccount,
} from './team-model-mappings-contract'

export const VIDEO_PRICING_BASE_COLUMNS = ['480p', '720p', '1080p'] as const
export const VIDEO_PRICING_ALL_COLUMNS = ['480p', '720p', '1080p', '4k'] as const

export type VideoPricingResolutionColumn = (typeof VIDEO_PRICING_ALL_COLUMNS)[number]

export type VideoPricingBillingUnit = 'second' | 'request'

export interface VideoPricingAnnouncementRow {
  /** Customer-facing route key (`nori::*` or `team::*`), never upstream targetModelKey */
  key: string
  displayName: string
  badge?: string
  description?: string
  isDefault: boolean
  /** Billing unit for this row (`'second'` default when omitted; `'request'` for flat per-video models) */
  billingUnit?: VideoPricingBillingUnit
  /** Customer-facing retail CNY (per second, or per video when `billingUnit === 'request'`) keyed by resolution, null if unsupported */
  pricesPerSecond: Partial<Record<VideoPricingResolutionColumn, number | null>>
}

export interface VideoPricingAnnouncementData {
  unit: '元/秒'
  columns: VideoPricingResolutionColumn[]
  models: VideoPricingAnnouncementRow[]
  isTeamMapped: boolean
  updatedAt: string | null
}

export interface BuildVideoPricingAnnouncementParams {
  viewer?: ModelViewerContext | null
  discountRate?: number
  config?: PlatformServiceConfigResponse
}

const OFFICIAL_DISCOUNT_EXCLUDED_PROVIDERS = new Set(['bopbop', 'bytestream'])

function roundPerSecondCny(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

function clampRetailMultiplier(rawMultiplier: number | undefined): number {
  if (typeof rawMultiplier !== 'number' || !Number.isFinite(rawMultiplier)) return 1
  return Math.round(Math.min(10, Math.max(1, rawMultiplier)) * 100) / 100
}

function resolveConfigOfficialDiscountRate(
  config: Pick<PlatformServiceConfigResponse, 'providers'>,
  runtimeModelKey: string,
): number | undefined {
  const parsed = parseModelKeyStrict(runtimeModelKey)
  if (!parsed) return undefined
  const rawProvider = getRawProviderKey(parsed.provider).toLowerCase()
  if (!rawProvider || OFFICIAL_DISCOUNT_EXCLUDED_PROVIDERS.has(rawProvider)) return undefined
  const hit = (config.providers || []).find((provider) => provider.id.toLowerCase() === rawProvider)
  const rate = hit?.officialDiscountRate
  if (typeof rate === 'number' && Number.isFinite(rate) && rate >= 0.05 && rate <= 2.0) {
    return Math.round(rate * 10_000) / 10_000
  }
  return undefined
}

function buildRoutePricingSnapshot(input: {
  config: Pick<PlatformServiceConfigResponse, 'providers'>
  businessModelKey?: string
  runtimeModelKey: string
  displayName: string
  routeEntry?: Pick<PlatformModelRouteEntry, 'pricingMode' | 'retailMultiplier' | 'fixedRetailPrice'> | null
  retailMultiplierOverride?: number
}): PricingSnapshot | undefined {
  const parsedRuntime = parseModelKeyStrict(input.runtimeModelKey)
  if (!parsedRuntime || parsedRuntime.provider === 'nori' || parsedRuntime.provider === 'team') {
    return undefined
  }
  const officialDiscountRate = resolveConfigOfficialDiscountRate(input.config, parsedRuntime.modelKey)
  const retailMultiplier = clampRetailMultiplier(
    input.retailMultiplierOverride ?? input.routeEntry?.retailMultiplier,
  )
  return {
    ...(input.businessModelKey ? { businessModelKey: input.businessModelKey } : {}),
    runtimeModelKey: parsedRuntime.modelKey,
    displayName: input.displayName,
    pricingMode: input.routeEntry?.pricingMode || 'multiplier',
    retailMultiplier,
    ...(input.routeEntry?.fixedRetailPrice ? { fixedRetailPrice: input.routeEntry.fixedRetailPrice } : {}),
    ...(officialDiscountRate !== undefined ? { upstreamUnitOverride: { officialDiscountRate } } : {}),
  }
}

function computeVideoAnnouncementPrices(input: {
  quoteModelKey: string
  capabilityModelKey: string
  discountRate: number
  snapshot?: PricingSnapshot
}): {
  billingUnit: VideoPricingBillingUnit
  prices: Record<VideoPricingResolutionColumn, number | null>
} {
  const capabilities =
    resolveBuiltinCapabilitiesByModelKey('video', input.capabilityModelKey)
    || (input.capabilityModelKey !== input.quoteModelKey
      ? resolveBuiltinCapabilitiesByModelKey('video', input.quoteModelKey)
      : undefined)

  const snapshotMetadata = input.snapshot ? { __pricingSnapshot: input.snapshot } : undefined
  const isPerRequest =
    isPerRequestVideoModel(input.quoteModelKey, snapshotMetadata)
    || (input.capabilityModelKey !== input.quoteModelKey && isPerRequestVideoModel(input.capabilityModelKey, snapshotMetadata))

  const rawResolutions = capabilities?.video?.resolutionOptions
  const supportedResolutions = Array.isArray(rawResolutions) && rawResolutions.length > 0
    ? new Set(rawResolutions.map((res) => String(res).trim().toLowerCase()))
    : null

  const durationOptions = (capabilities?.video?.durationOptions || []).filter(
    (duration): duration is number => typeof duration === 'number' && Number.isFinite(duration) && duration > 0,
  )
  const baseDuration = durationOptions.length === 0 || durationOptions.includes(5)
    ? 5
    : durationOptions[0]

  const result: Record<VideoPricingResolutionColumn, number | null> = {
    '480p': null,
    '720p': null,
    '1080p': null,
    '4k': null,
  }

  for (const resolution of VIDEO_PRICING_ALL_COLUMNS) {
    if (supportedResolutions) {
      if (!supportedResolutions.has(resolution)) continue
    } else if (resolution === '4k') {
      // Never synthesize a 4K column for models without explicit capability declarations.
      continue
    }

    try {
      const totalRetailCny = calcRetailVideo(
        input.quoteModelKey,
        resolution,
        1,
        {
          duration: baseDuration,
          containsVideoInput: false,
          ...(input.snapshot ? { __pricingSnapshot: input.snapshot } : {}),
        },
        input.discountRate,
      )
      if (Number.isFinite(totalRetailCny) && totalRetailCny > 0) {
        result[resolution] = roundPerSecondCny(
          isPerRequest ? totalRetailCny : totalRetailCny / baseDuration,
        )
      }
    } catch {
      result[resolution] = null
    }
  }

  return {
    billingUnit: isPerRequest ? 'request' : 'second',
    prices: result,
  }
}

interface RawComputedRow {
  key: string
  displayName: string
  badge?: string
  description?: string
  isDefault: boolean
  billingUnit: VideoPricingBillingUnit
  rawPrices: Record<VideoPricingResolutionColumn, number | null>
}

function finalizeAnnouncement(
  rows: RawComputedRow[],
  isTeamMapped: boolean,
  updatedAt: string | null,
): VideoPricingAnnouncementData {
  const has4k = rows.some((row) => typeof row.rawPrices['4k'] === 'number' && Number.isFinite(row.rawPrices['4k']))
  const columns: VideoPricingResolutionColumn[] = has4k
    ? [...VIDEO_PRICING_ALL_COLUMNS]
    : [...VIDEO_PRICING_BASE_COLUMNS]

  const models: VideoPricingAnnouncementRow[] = rows.map((row) => ({
    key: row.key,
    displayName: row.displayName,
    ...(row.badge ? { badge: row.badge } : {}),
    ...(row.description ? { description: row.description } : {}),
    isDefault: row.isDefault,
    ...(row.billingUnit === 'request' ? { billingUnit: 'request' as const } : {}),
    pricesPerSecond: {
      '480p': row.rawPrices['480p'],
      '720p': row.rawPrices['720p'],
      '1080p': row.rawPrices['1080p'],
      ...(has4k ? { '4k': row.rawPrices['4k'] } : {}),
    },
  }))

  return {
    unit: '元/秒',
    columns,
    models,
    isTeamMapped,
    updatedAt,
  }
}

/**
 * Computes customer-facing video model retail pricing (CNY/second) directly from
 * the Admin-configured `catalogRoutes` (or active white-label `teamModelMappings`
 * for mapped subaccounts), without leaking upstream provider identities or costs.
 */
export function buildVideoPricingAnnouncement(
  params?: BuildVideoPricingAnnouncementParams,
): VideoPricingAnnouncementData {
  const hasExplicitConfig = Boolean(params?.config)
  const config = params?.config ?? getPlatformServiceConfigResponse()
  const viewer = params?.viewer ?? null
  const discountRate = typeof params?.discountRate === 'number' && Number.isFinite(params.discountRate)
    ? params.discountRate
    : 1.0
  const updatedAt = config.updatedAt ?? null

  if (hasActiveTeamModelMappingForViewer(config, viewer)) {
    const activeTeam = getActiveTeamMappingForSubaccount(config.teamModelMappings, viewer)
    if (!activeTeam) {
      return finalizeAnnouncement([], true, updatedAt)
    }
    const managerViewer: ModelViewerContext = {
      userId: activeTeam.managerId,
      actorId: activeTeam.managerId,
      workspaceOwnerId: activeTeam.managerId,
    }
    const routesByKey = new Map((config.catalogRoutes || []).map((route) => [route.key, route]))
    const teamEntries = resolveEffectiveTeamEntriesForSubaccount(
      activeTeam.mapping,
      activeTeam.subaccountId,
      'video',
    ).filter((entry) => entry.enabled && Boolean(entry.targetModelKey))

    const rows: RawComputedRow[] = []
    for (const entry of teamEntries) {
      const managerAccess = resolveModelKeyForViewer(config, entry.targetModelKey, 'video', managerViewer)
      if (!managerAccess.allowed) continue

      const targetRoute = entry.targetModelKey.startsWith('nori::')
        ? resolveEffectiveRoute(config, entry.targetModelKey, managerViewer)
        : null
      const baseRouteEntry = targetRoute ? routesByKey.get(targetRoute.key) : undefined
      const runtimeModelKey = managerAccess.runtimeModelKey
      const snapshot = buildRoutePricingSnapshot({
        config,
        businessModelKey: targetRoute?.key,
        runtimeModelKey,
        displayName: entry.displayName,
        routeEntry: baseRouteEntry,
        retailMultiplierOverride: targetRoute?.retailMultiplier,
      })

      const computed = computeVideoAnnouncementPrices({
        quoteModelKey: targetRoute?.key || runtimeModelKey,
        capabilityModelKey: runtimeModelKey,
        discountRate,
        snapshot,
      })

      rows.push({
        key: entry.modelKey,
        displayName: entry.displayName,
        isDefault: false,
        billingUnit: computed.billingUnit,
        rawPrices: computed.prices,
      })
    }

    return finalizeAnnouncement(rows, true, updatedAt)
  }

  const catalogRoutes = Array.isArray(config.catalogRoutes) ? config.catalogRoutes : []
  const sortedVideoRoutes = catalogRoutes
    .filter((route) => route.type === 'video')
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder)

  const rows: RawComputedRow[] = []
  for (const route of sortedVideoRoutes) {
    const effective = resolveEffectiveRoute(config, route.key, viewer)
    if (!effective || effective.enabled !== true) continue

    const capabilityModelKey = effective.targetModelKey
      || route.targetModelKey
      || (!hasExplicitConfig ? resolveNoriModelRoute(route.key, viewer) : null)
      || route.key

    const displayName = effective.displayName?.trim() || customerModelDisplayName(route.key)
    const snapshot = buildRoutePricingSnapshot({
      config,
      businessModelKey: route.key,
      runtimeModelKey: capabilityModelKey,
      displayName,
      routeEntry: route,
      retailMultiplierOverride: effective.retailMultiplier,
    })

    const computed = computeVideoAnnouncementPrices({
      quoteModelKey: route.key,
      capabilityModelKey,
      discountRate,
      snapshot,
    })

    rows.push({
      key: effective.key,
      displayName,
      ...(effective.badge?.trim() ? { badge: effective.badge.trim() } : {}),
      ...(effective.description?.trim() ? { description: effective.description.trim() } : {}),
      isDefault: effective.isDefault === true,
      billingUnit: computed.billingUnit,
      rawPrices: computed.prices,
    })
  }

  return finalizeAnnouncement(rows, false, updatedAt)
}
