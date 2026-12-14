import { afterEach, describe, expect, it, vi } from 'vitest'
import * as serviceConfig from '@/lib/service-config'
import type { ServiceConfigLlm } from '@/lib/service-config'
import {
  calcRetailVideo,
  calcRetailVideoByDuration,
  calcRetailVideoByTokens,
  calcUpstreamVideo,
  calcUpstreamVideoByDuration,
  calcUpstreamVideoByTokens,
  calcVideo,
  calcVideoByDuration,
  calcVideoByTokens,
  isPerRequestVideoModel,
  isSeedance2TokenPricedModel,
} from '@/lib/billing/cost'
import { listBuiltinCapabilityCatalog } from '@/lib/model-capabilities/catalog'
import { listBuiltinPricingCatalog } from '@/lib/model-pricing/catalog'
import { isTokenTierPricingEntry } from '@/lib/model-pricing/lookup'
import {
  getProviderOfficialDiscountRate,
  resolveOfficialVideoFamily,
} from '@/lib/model-pricing/official-video-base'
import {
  listBytestreamCatalogModels,
  listBytestreamSelectableModels,
} from '@/lib/providers/bytestream/catalog'
import {
  NORI_BUSINESS_MODELS,
  normalizeProjectBusinessModelKey,
  resolveNoriModelRoute,
} from '@/lib/nori-model-catalog'
import { buildRuntimeModelSummary, formatRetailPriceFromSummary } from '@/lib/platform-services/route-pricing-summary'
import { buildVideoPricingAnnouncement } from '@/lib/platform-services/video-pricing-announcement'
import type { PlatformServiceConfigResponse } from '@/lib/platform-services/config'

function mockServiceLlmConfig(llm: ServiceConfigLlm | undefined) {
  return vi.spyOn(serviceConfig, 'getServiceLlmConfig').mockReturnValue(llm)
}

const EXPECTED_BYTESTREAM_MODEL_IDS = [
  'Happywan',
  'Happywan-prime',
  'doubao-seedance-2-0',
  'doubao-seedance-2-0-fast',
  'doubao-seedance-2-0-mini',
  'doubao-seedance-2-5',
  'doubao-seedance-2-5-flash',
  'wan3.0-video',
  'wan3.0-video-prime',
] as const

describe('bytestream capability catalog, pricing, billing, and route summaries', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('publishes one capability and one pricing entry for all 9 bytestream models with exact case & schema constraints', () => {
    const providerCatalog = listBytestreamCatalogModels()
    const providerSelectable = listBytestreamSelectableModels()
    const capabilities = listBuiltinCapabilityCatalog().filter((entry) => entry.provider === 'bytestream')
    const pricing = listBuiltinPricingCatalog().filter((entry) => entry.provider === 'bytestream')

    expect(providerCatalog.map((entry) => entry.modelId).sort()).toEqual([...EXPECTED_BYTESTREAM_MODEL_IDS].sort())
    expect(providerSelectable.map((entry) => entry.modelId).sort()).toEqual([...EXPECTED_BYTESTREAM_MODEL_IDS].sort())
    expect(capabilities.map((entry) => entry.modelId).sort()).toEqual([...EXPECTED_BYTESTREAM_MODEL_IDS].sort())
    expect(pricing.map((entry) => entry.modelId).sort()).toEqual([...EXPECTED_BYTESTREAM_MODEL_IDS].sort())

    const capById = new Map(capabilities.map((entry) => [entry.modelId, entry]))
    const pricingById = new Map(pricing.map((entry) => [entry.modelId, entry]))

    for (const modelId of ['wan3.0-video', 'wan3.0-video-prime'] as const) {
      const videoCap = capById.get(modelId)?.capabilities?.video
      expect(videoCap?.generationModeOptions).toEqual(['normal', 'firstlastframe'])
      expect(videoCap?.generateAudioOptions).toEqual([true, false])
      expect(videoCap?.durationOptions).toHaveLength(29)
      expect(videoCap?.durationOptions?.[0]).toBe(2)
      expect(videoCap?.durationOptions?.[28]).toBe(30)
      expect(videoCap?.resolutionOptions).toEqual(['480p', '720p', '1080p'])
      expect(videoCap?.firstlastframe).toBe(true)
      expect(videoCap?.supportGenerateAudio).toBe(true)
      expect(videoCap?.inputSchema).toEqual({
        image: { min: 0, max: 10 },
        video: { min: 0, max: 5, maxTotalDurationSeconds: 15 },
        audio: { min: 0, max: 5, maxTotalDurationSeconds: 15 },
        requiredFields: [],
      })
    }

    for (const modelId of ['Happywan', 'Happywan-prime'] as const) {
      const videoCap = capById.get(modelId)?.capabilities?.video
      expect(videoCap?.generationModeOptions).toEqual(['normal', 'firstlastframe'])
      expect(videoCap?.generateAudioOptions).toEqual([true, false])
      expect(videoCap?.durationOptions).toHaveLength(44)
      expect(videoCap?.durationOptions?.[0]).toBe(2)
      expect(videoCap?.durationOptions?.[43]).toBe(45)
      expect(videoCap?.resolutionOptions).toEqual(['480p', '720p', '1080p'])
      expect(videoCap?.firstlastframe).toBe(true)
      expect(videoCap?.supportGenerateAudio).toBe(true)
      expect(videoCap?.inputSchema).toEqual({
        image: { min: 0, max: 50 },
        video: { min: 0, max: 10, maxTotalDurationSeconds: 45 },
        audio: { min: 0, max: 10, maxTotalDurationSeconds: 45 },
        requiredFields: [],
      })
    }

    expect(capById.get('doubao-seedance-2-0')?.capabilities?.video).toMatchObject({
      resolutionOptions: ['480p', '720p', '1080p', '4k'],
      durationOptions: Array.from({ length: 12 }, (_, idx) => idx + 4),
      inputSchema: {
        image: { min: 0, max: 9 },
        video: { min: 0, max: 3, maxTotalDurationSeconds: 15 },
        audio: { min: 0, max: 3, maxTotalDurationSeconds: 15 },
        requiredFields: ['prompt'],
      },
    })

    for (const modelId of ['doubao-seedance-2-0-fast', 'doubao-seedance-2-0-mini'] as const) {
      const videoCap = capById.get(modelId)?.capabilities?.video
      expect(videoCap?.resolutionOptions).toEqual(['480p', '720p'])
      expect(videoCap?.durationOptions).toEqual(Array.from({ length: 12 }, (_, idx) => idx + 4))
      expect(videoCap?.inputSchema?.video).toEqual({ min: 0, max: 0 })
      const tiers = pricingById.get(modelId)?.pricing.tiers || []
      expect(tiers.every((tier) => !('containsVideoInput' in tier.when))).toBe(true)
      expect(isTokenTierPricingEntry(pricingById.get(modelId)!)).toBe(false)
    }

    expect(capById.get('doubao-seedance-2-5')?.capabilities?.video?.resolutionOptions).toEqual(['480p', '720p', '1080p'])
    expect(capById.get('doubao-seedance-2-5-flash')?.capabilities?.video?.resolutionOptions).toEqual(['480p', '720p'])
  })

  it('recognizes official family for doubao-seedance-2-0 and excludes bytestream from official discounts', () => {
    expect(resolveOfficialVideoFamily('doubao-seedance-2-0')).toBe('seedance-2.0')
    expect(resolveOfficialVideoFamily('doubao-seedance-2-0-fast')).toBe('seedance-2.0-fast')
    expect(resolveOfficialVideoFamily('doubao-seedance-2-0-mini')).toBe('seedance-2.0-mini')
    expect(resolveOfficialVideoFamily('doubao-seedance-2-5')).toBe('seedance-2.5')
    expect(resolveOfficialVideoFamily('doubao-seedance-2-5-flash')).toBeNull()

    mockServiceLlmConfig({
      providers: [
        { id: 'bytestream', name: 'ByteStream', officialDiscountRate: 0.5 },
        { id: 'kuaizi', name: 'Kuaizi', officialDiscountRate: 0.6 },
      ],
    })
    expect(getProviderOfficialDiscountRate('bytestream')).toBeNull()
    expect(getProviderOfficialDiscountRate('kuaizi')).toBe(0.6)

    expect(calcUpstreamVideoByTokens('bytestream::doubao-seedance-2-0', 1_000_000, {
      containsVideoInput: false,
      resolution: '720p',
    })).toBeCloseTo(46, 8)
    expect(calcUpstreamVideo('bytestream::wan3.0-video', '720p', 1, { duration: 5 })).toBeCloseTo(3.0, 8)
  })

  it('prices all 5 ByteStream Seedance models by tokens and rejects unsupported resolutions', () => {
    for (const modelId of [
      'doubao-seedance-2-0',
      'doubao-seedance-2-0-fast',
      'doubao-seedance-2-0-mini',
      'doubao-seedance-2-5',
      'doubao-seedance-2-5-flash',
    ] as const) {
      expect(isSeedance2TokenPricedModel(`bytestream::${modelId}`)).toBe(true)
      expect(isPerRequestVideoModel(`bytestream::${modelId}`)).toBe(false)
    }

    const tokenCases: Array<[string, boolean, string | undefined, number]> = [
      ['bytestream::doubao-seedance-2-0', false, '480p', 46],
      ['bytestream::doubao-seedance-2-0', true, '480p', 28],
      ['bytestream::doubao-seedance-2-0', false, '720p', 46],
      ['bytestream::doubao-seedance-2-0', true, '720p', 28],
      ['bytestream::doubao-seedance-2-0', false, '1080p', 51],
      ['bytestream::doubao-seedance-2-0', true, '1080p', 31],
      ['bytestream::doubao-seedance-2-0', false, '4k', 26],
      ['bytestream::doubao-seedance-2-0', true, '4k', 16],
      ['bytestream::doubao-seedance-2-0-fast', false, '480p', 37],
      ['bytestream::doubao-seedance-2-0-fast', false, '720p', 37],
      ['bytestream::doubao-seedance-2-0-fast', false, undefined, 37],
      ['bytestream::doubao-seedance-2-0-mini', false, '480p', 23],
      ['bytestream::doubao-seedance-2-0-mini', false, '720p', 23],
      ['bytestream::doubao-seedance-2-0-mini', false, undefined, 23],
      ['bytestream::doubao-seedance-2-5', false, '480p', 70],
      ['bytestream::doubao-seedance-2-5', true, '720p', 42],
      ['bytestream::doubao-seedance-2-5', false, '1080p', 77],
      ['bytestream::doubao-seedance-2-5', true, '1080p', 46],
      ['bytestream::doubao-seedance-2-5-flash', false, '480p', 46],
      ['bytestream::doubao-seedance-2-5-flash', true, '720p', 28],
    ]

    for (const [modelKey, containsVideoInput, resolution, expected] of tokenCases) {
      const meta = { containsVideoInput, ...(resolution ? { resolution } : {}) }
      expect(calcVideoByTokens(modelKey, 1_000_000, meta)).toBeCloseTo(expected, 8)
      expect(calcUpstreamVideoByTokens(modelKey, 1_000_000, meta)).toBeCloseTo(expected, 8)
      expect(calcRetailVideoByTokens(modelKey, 1_000_000, meta, 0.8)).toBeCloseTo(expected * 0.8, 8)
    }

    // Quoted 5s 16:9 estimates (720p = 108,000 tokens, 4k = 3840*2160*24/1024*5 = 972,000 tokens)
    expect(calcVideo('bytestream::doubao-seedance-2-0', '720p', 1, { duration: 5, containsVideoInput: false }))
      .toBeCloseTo(0.108 * 46, 8)
    expect(calcVideo('bytestream::doubao-seedance-2-0', '4k', 1, { duration: 5, containsVideoInput: false }))
      .toBeCloseTo(0.972 * 26, 8)
    expect(calcVideo('bytestream::doubao-seedance-2-0', '720p', 1, {
      duration: 5,
      containsVideoInput: true,
      inputVideoSeconds: 2,
    })).toBeCloseTo((194_400 / 1_000_000) * 28, 8)
    expect(calcVideo('bytestream::doubao-seedance-2-0-fast', '720p', 1, { duration: 5, containsVideoInput: false }))
      .toBeCloseTo(0.108 * 37, 8)
    expect(calcVideo('bytestream::doubao-seedance-2-0-mini', '720p', 1, { duration: 5, containsVideoInput: false }))
      .toBeCloseTo(0.108 * 23, 8)
    expect(calcVideo('bytestream::doubao-seedance-2-5', '720p', 1, { duration: 5, containsVideoInput: false }))
      .toBeCloseTo(0.108 * 70, 8)
    expect(calcVideo('bytestream::doubao-seedance-2-5-flash', '720p', 1, { duration: 5, containsVideoInput: false }))
      .toBeCloseTo(0.108 * 46, 8)

    // Unsupported resolutions fail closed
    expect(() => calcVideo('bytestream::doubao-seedance-2-0-fast', '1080p', 1, { duration: 5 }))
      .toThrow(/Unsupported video resolution/)
    expect(() => calcVideo('bytestream::doubao-seedance-2-0-mini', '1080p', 1, { duration: 5 }))
      .toThrow(/Unsupported video resolution/)
    expect(() => calcVideo('bytestream::doubao-seedance-2-5', '4k', 1, { duration: 5 }))
      .toThrow(/Unsupported video resolution/)
    expect(() => calcVideo('bytestream::doubao-seedance-2-5-flash', '1080p', 1, { duration: 5 }))
      .toThrow(/Unsupported video resolution/)
  })

  it('prices Wan 3.0 (with inputVideoSeconds) and Happywan / Happywan-prime (2-45s) by duration', () => {
    for (const modelId of ['wan3.0-video', 'wan3.0-video-prime', 'Happywan', 'Happywan-prime'] as const) {
      expect(isSeedance2TokenPricedModel(`bytestream::${modelId}`)).toBe(false)
      expect(isPerRequestVideoModel(`bytestream::${modelId}`)).toBe(false)
    }

    // wan3.0-video & wan3.0-video-prime (2-30s, inputVideoSeconds + output duration)
    expect(calcVideo('bytestream::wan3.0-video', '480p', 1, { duration: 5 })).toBeCloseTo(1.5, 8)
    expect(calcVideo('bytestream::wan3.0-video', '720p', 1, { duration: 2 })).toBeCloseTo(1.2, 8)
    expect(calcVideo('bytestream::wan3.0-video', '1080p', 1, { duration: 30 })).toBeCloseTo(36.0, 8)
    expect(calcVideo('bytestream::wan3.0-video', '480p', 1, {
      duration: 5,
      containsVideoInput: true,
      inputVideoSeconds: 5,
    })).toBeCloseTo(3.0, 8)
    expect(calcVideoByDuration('bytestream::wan3.0-video', 7.5, '720p', 1)).toBeCloseTo(4.5, 8)

    expect(calcVideo('bytestream::wan3.0-video-prime', '480p', 1, { duration: 5 })).toBeCloseTo(2.25, 8)
    expect(calcVideo('bytestream::wan3.0-video-prime', '720p', 1, { duration: 5 })).toBeCloseTo(4.5, 8)
    expect(calcVideo('bytestream::wan3.0-video-prime', '1080p', 1, { duration: 5 })).toBeCloseTo(9.0, 8)
    expect(calcVideoByDuration('bytestream::wan3.0-video-prime', 5, '720p', 1, {
      containsVideoInput: true,
      inputVideoSeconds: 5,
    })).toBeCloseTo(9.0, 8)

    // Happywan & Happywan-prime (2-45s, firstlastframe & generateAudio allowed)
    const happywanCases: Array<[string, string, number, number]> = [
      ['bytestream::Happywan', '480p', 2, 0.32],
      ['bytestream::Happywan', '480p', 5, 0.8],
      ['bytestream::Happywan', '480p', 45, 7.2],
      ['bytestream::Happywan', '720p', 5, 1.45],
      ['bytestream::Happywan', '1080p', 5, 2.6],
      ['bytestream::Happywan', '1080p', 45, 23.4],
      ['bytestream::Happywan-prime', '480p', 2, 0.48],
      ['bytestream::Happywan-prime', '480p', 5, 1.2],
      ['bytestream::Happywan-prime', '480p', 45, 10.8],
      ['bytestream::Happywan-prime', '720p', 5, 2.175],
      ['bytestream::Happywan-prime', '720p', 10, 4.35],
      ['bytestream::Happywan-prime', '1080p', 5, 3.9],
      ['bytestream::Happywan-prime', '1080p', 45, 35.1],
    ]

    for (const [modelKey, resolution, duration, expected] of happywanCases) {
      expect(calcVideo(modelKey, resolution, 1, {
        resolution,
        duration,
        generationMode: 'firstlastframe',
        generateAudio: true,
      })).toBeCloseTo(expected, 8)
      expect(calcUpstreamVideo(modelKey, resolution, 1, { resolution, duration })).toBeCloseTo(expected, 8)
      expect(calcVideoByDuration(modelKey, duration, resolution, 1)).toBeCloseTo(expected, 8)
      expect(calcUpstreamVideoByDuration(modelKey, duration, resolution, 1)).toBeCloseTo(expected, 8)
    }

    expect(() => calcVideo('bytestream::Happywan', '480p', 1, { duration: 1 })).toThrow(/Unsupported video capability/)
    expect(() => calcVideo('bytestream::Happywan-prime', '480p', 1, { duration: 46 })).toThrow(/Unsupported video capability/)
    expect(() => calcVideo('bytestream::Happywan-prime', '4k', 1, { duration: 5 })).toThrow(/Unsupported video resolution/)
  })

  it('routes nori::happywan-prime, summarizes ByteStream costs, and excludes official discounts in video pricing announcement', () => {
    const happywanPrimeEntry = NORI_BUSINESS_MODELS.find((model) => model.key === 'nori::happywan-prime')
    expect(happywanPrimeEntry).toMatchObject({
      key: 'nori::happywan-prime',
      customerName: 'HappyWan Prime',
      suggestedRoute: 'bytestream::Happywan-prime',
      tier: 'pro',
    })

    mockServiceLlmConfig({
      catalogRoutes: [
        {
          key: 'nori::happywan-prime',
          type: 'video',
          displayName: 'HappyWan Prime',
          targetModelKey: 'bytestream::Happywan-prime',
          enabled: true,
          sortOrder: 0,
          pricingMode: 'multiplier',
          retailMultiplier: 1.5,
        },
        {
          key: 'nori::seedance2.0',
          type: 'video',
          displayName: 'Seedance 2.0',
          targetModelKey: 'bytestream::doubao-seedance-2-0',
          enabled: true,
          sortOrder: 1,
          pricingMode: 'multiplier',
          retailMultiplier: 1.2,
        },
      ],
    })

    expect(resolveNoriModelRoute('nori::happywan-prime')).toBe('bytestream::Happywan-prime')
    expect(normalizeProjectBusinessModelKey('bytestream::Happywan-prime', 'video')).toBe('nori::happywan-prime')
    expect(calcUpstreamVideo('nori::happywan-prime', '720p', 1, { duration: 5 })).toBeCloseTo(2.175, 8)
    expect(calcVideo('nori::happywan-prime', '720p', 1, { duration: 5 })).toBeCloseTo(2.175 * 1.5, 8)
    expect(calcRetailVideo('nori::happywan-prime', '720p', 1, { duration: 5 }, 0.8)).toBeCloseTo(2.175 * 1.5 * 0.8, 8)
    expect(calcRetailVideoByDuration('nori::happywan-prime', 10, '1080p', 1, undefined, 0.8)).toBeCloseTo(7.8 * 1.5 * 0.8, 8)

    const primeSummary = buildRuntimeModelSummary({ provider: 'bytestream', modelId: 'Happywan-prime', type: 'video' })
    expect(primeSummary?.costOriginText).toBe('ByteStream 网关基准价')
    expect(primeSummary?.upstreamPriceText).toBe('480P ¥1.20 / 720P ¥2.175 / 1080P ¥3.90 (5s)')
    expect(formatRetailPriceFromSummary(primeSummary ?? undefined, 1.5).retailCnyText).toContain('480P ¥1.80')

    const fastSummary = buildRuntimeModelSummary({ provider: 'bytestream', modelId: 'doubao-seedance-2-0-fast', type: 'video' })
    expect(fastSummary?.costOriginText).toBe('ByteStream 网关基准价')
    expect(fastSummary?.isTokenMetered).toBe(true)
    expect(fastSummary?.upstreamPriceText).toContain('¥37/M tok')

    const announcement = buildVideoPricingAnnouncement({
      discountRate: 1,
      config: {
        providers: [
          { id: 'bytestream', name: 'ByteStream', hasApiKey: true, officialDiscountRate: 0.5 },
        ],
        catalogRoutes: [
          {
            key: 'nori::happywan-prime',
            type: 'video',
            displayName: 'HappyWan Prime',
            targetModelKey: 'bytestream::Happywan-prime',
            enabled: true,
            sortOrder: 0,
            retailMultiplier: 1.5,
          },
          {
            key: 'nori::seedance2.0',
            type: 'video',
            displayName: 'Seedance 2.0',
            targetModelKey: 'bytestream::doubao-seedance-2-0',
            enabled: true,
            sortOrder: 1,
            retailMultiplier: 1,
          },
        ],
      } as unknown as PlatformServiceConfigResponse,
    })

    const happywanPrimeRow = announcement.models.find((m) => m.key === 'nori::happywan-prime')
    expect(happywanPrimeRow?.pricesPerSecond['480p']).toBeCloseTo(0.24 * 1.5, 4)
    expect(happywanPrimeRow?.pricesPerSecond['720p']).toBeCloseTo(0.435 * 1.5, 4)
    expect(happywanPrimeRow?.pricesPerSecond['1080p']).toBeCloseTo(0.78 * 1.5, 4)

    const s20Row = announcement.models.find((m) => m.key === 'nori::seedance2.0')
    expect(s20Row?.pricesPerSecond['720p']).toBeCloseTo((0.108 * 46) / 5, 4)
    expect(s20Row?.pricesPerSecond['4k']).toBeCloseTo((0.972 * 26) / 5, 4)
  })
})
