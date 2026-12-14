import type { CapabilityValue } from '@/lib/model-config-contract'
import { getRawProviderKey } from '@/lib/model-provider-contract'
import { getServiceLlmConfig } from '@/lib/service-config'

export type OfficialVideoFamilyId =
  | 'seedance-2.5'
  | 'seedance-2.0'
  | 'seedance-2.0-fast'
  | 'seedance-2.0-mini'
  | 'wan3.0'
  | 'wan3.0-prime'

export type OfficialVideoBillingUnit = 'token' | 'duration'

interface OfficialVideoFamilyDefinition {
  id: OfficialVideoFamilyId
  label: string
  unit: OfficialVideoBillingUnit
  resolveAmount: (selections: Record<string, CapabilityValue>) => number | null
}

function normalizeResolution(value: CapabilityValue | undefined): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

export const OFFICIAL_VIDEO_BASE_TABLE: Readonly<Record<OfficialVideoFamilyId, OfficialVideoFamilyDefinition>> = {
  'seedance-2.5': {
    id: 'seedance-2.5',
    label: 'Seedance 2.5 官方基准',
    unit: 'token',
    resolveAmount: (selections) => {
      const hasVideo = selections.containsVideoInput === true
      const res = normalizeResolution(selections.resolution)
      if (res === '1080p') return hasVideo ? 46 : 77
      if (!res || res === '480p' || res === '720p') return hasVideo ? 42 : 70
      return null
    },
  },
  'seedance-2.0': {
    id: 'seedance-2.0',
    label: 'Seedance 2.0 官方基准',
    unit: 'token',
    resolveAmount: (selections) => {
      const hasVideo = selections.containsVideoInput === true
      const res = normalizeResolution(selections.resolution)
      if (!res || res === '480p' || res === '720p' || res === '1080p') {
        return hasVideo ? 37.8 : 62.1
      }
      return null
    },
  },
  'seedance-2.0-fast': {
    id: 'seedance-2.0-fast',
    label: 'Seedance 2.0 Fast 官方基准',
    unit: 'token',
    resolveAmount: (selections) => {
      const hasVideo = selections.containsVideoInput === true
      const res = normalizeResolution(selections.resolution)
      if (!res || res === '480p' || res === '720p' || res === '1080p') {
        return hasVideo ? 29.7 : 49.95
      }
      return null
    },
  },
  'seedance-2.0-mini': {
    id: 'seedance-2.0-mini',
    label: 'Seedance 2.0 Mini 官方基准',
    unit: 'duration',
    resolveAmount: (selections) => {
      const res = normalizeResolution(selections.resolution)
      if (res === '480p') return 0.49
      if (res === '720p') return 1.03
      if (res === '1080p') return 2.45
      return null
    },
  },
  'wan3.0': {
    id: 'wan3.0',
    label: 'Wan 3.0 阿里百炼官方基准',
    unit: 'duration',
    resolveAmount: (selections) => {
      const res = normalizeResolution(selections.resolution)
      if (res === '480p') return 1.5
      if (res === '720p') return 3.0
      if (res === '1080p') return 6.0
      return null
    },
  },
  'wan3.0-prime': {
    id: 'wan3.0-prime',
    label: 'Wan 3.0 Prime 阿里百炼官方基准',
    unit: 'duration',
    resolveAmount: (selections) => {
      const res = normalizeResolution(selections.resolution)
      if (res === '480p') return 2.25
      if (res === '720p') return 4.5
      if (res === '1080p') return 9.0
      return null
    },
  },
}

/**
 * Maps an upstream video `modelId` to its authoritative official base family.
 * Excludes non-standard variant SKUs (e.g. `doubao-seedance-2-5-flash`, `wan3.0-video-value`)
 * so they cleanly keep their own provider pricing tables.
 */
export function resolveOfficialVideoFamily(modelId: string | null | undefined): OfficialVideoFamilyId | null {
  const normalized = (modelId || '').trim().toLowerCase()
  if (!normalized) return null

  if (
    !normalized.includes('flash')
    && (
      normalized.startsWith('doubao-seedance-2-5')
      || normalized === 'seedance-2.5'
      || normalized.startsWith('seedance-2.5-')
      || normalized === 'norivideo2.5'
      || normalized.startsWith('norivideo2.5-')
    )
  ) {
    return 'seedance-2.5'
  }

  if (
    normalized.startsWith('doubao-seedance-2-0-fast')
    || normalized === 'seedance-2.0-fast'
    || normalized === 'seedance2.0-fast'
  ) {
    return 'seedance-2.0-fast'
  }

  if (
    normalized.startsWith('doubao-seedance-2-0-mini')
    || normalized === 'seedance-2.0-mini'
    || normalized === 'seedance2.0-mini'
  ) {
    return 'seedance-2.0-mini'
  }

  if (
    normalized === 'doubao-seedance-2-0-260128'
    || normalized === 'doubao-seedance-2-0'
    || normalized === 'seedance-2.0'
    || normalized === 'seedance2.0'
  ) {
    return 'seedance-2.0'
  }

  if (normalized === 'wan3.0-prime' || normalized === 'wan3.0-video-prime') {
    return 'wan3.0-prime'
  }

  if (
    normalized !== 'wan3.0-video-value'
    && (
      normalized === 'wan3.0'
      || normalized === 'wan3.0-video'
      || (normalized.startsWith('wan3.0') && !normalized.includes('value') && !normalized.includes('prime'))
    )
  ) {
    return 'wan3.0'
  }

  return null
}

/**
 * Resolves the authoritative 1.0x official base amount for a video family,
 * strictly enforcing unit compatibility so token-metered channels (like
 * `huimengi::seedance-2.0-mini`) never collide with duration-metered base rates.
 */
export function resolveOfficialVideoBaseAmount(
  family: OfficialVideoFamilyId,
  selections: Record<string, CapabilityValue>,
  entryIsTokenMetered: boolean,
): { amount: number; unit: OfficialVideoBillingUnit } | null {
  const def = OFFICIAL_VIDEO_BASE_TABLE[family]
  if (!def) return null
  const expectedUnit: OfficialVideoBillingUnit = entryIsTokenMetered ? 'token' : 'duration'
  if (def.unit !== expectedUnit) return null
  const amount = def.resolveAmount(selections)
  if (amount === null || !Number.isFinite(amount) || amount <= 0) return null
  return { amount, unit: def.unit }
}

const OFFICIAL_DISCOUNT_EXCLUDED_PROVIDERS = new Set(['bopbop', 'bytestream'])

export function getProviderOfficialDiscountRate(providerId: string | null | undefined): number | null {
  const rawProvider = getRawProviderKey(providerId || '').toLowerCase()
  if (!rawProvider || OFFICIAL_DISCOUNT_EXCLUDED_PROVIDERS.has(rawProvider)) return null
  const providers = getServiceLlmConfig()?.providers
  if (!Array.isArray(providers)) return null
  const hit = providers.find((item) => item.id.toLowerCase() === rawProvider)
  const rate = hit?.officialDiscountRate
  if (typeof rate === 'number' && Number.isFinite(rate) && rate >= 0.05 && rate <= 2.0) {
    return Math.round(rate * 10_000) / 10_000
  }
  return null
}
