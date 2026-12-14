import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as serviceConfig from '@/lib/service-config'
import type { ServiceConfigLlm } from '@/lib/service-config'
import {
  calcImage,
  calcRetailImage,
  calcRetailVideo,
  calcRetailVideoByDuration,
  calcUpstreamImage,
  calcUpstreamVideo,
  calcUpstreamVideoByDuration,
  calcVideo,
  calcVideoByDuration,
  calcVideoByTokens,
  isPerRequestVideoModel,
  isSeedance2TokenPricedModel,
} from '@/lib/billing/cost'
import { buildDefaultTaskBillingInfo } from '@/lib/billing/task-policy'
import { estimateVideoTakeCostCny } from '@/lib/batch-workflow/cost-estimate'
import { TASK_TYPE } from '@/lib/task/types'
import { listBuiltinCapabilityCatalog } from '@/lib/model-capabilities/catalog'
import { listBuiltinPricingCatalog } from '@/lib/model-pricing/catalog'
import { getProviderOfficialDiscountRate } from '@/lib/model-pricing/official-video-base'
import { listBopbopCatalogModels, listBopbopSelectableModels } from '@/lib/providers/bopbop/catalog'
import {
  NORI_BUSINESS_MODELS,
  normalizeProjectBusinessModelKey,
  resolveNoriModelRoute,
} from '@/lib/nori-model-catalog'
import { buildRuntimeModelSummary, formatRetailPriceFromSummary } from '@/lib/platform-services/route-pricing-summary'
import {
  resetTeamModelMappingsCache,
  saveTeamSubaccountModelMapping,
} from '@/lib/platform-services/team-model-mappings-store'
import { calculateUsageCost } from '@/lib/platform-services/usage-cost'

function mockServiceLlmConfig(llm: ServiceConfigLlm | undefined) {
  return vi.spyOn(serviceConfig, 'getServiceLlmConfig').mockReturnValue(llm)
}

const EXPECTED_BOPBOP_MODEL_IDS = [
  'gpt-image-2.5',
  'gpt-image-2.5-sunburst',
  'happywan',
  'happywan-nv',
  'happywan-fixed-nv',
  'seedance2.0',
  'seedance2.0-fast',
  'seedance2.0-mini',
  'seedance2.5',
  'seedance2.5-flash',
] as const

describe('bopbop capability catalog, pricing calibration, and billing separation', () => {
  let tempDir = ''
  const prevTeamPath = process.env.NORI_TEAM_MODEL_MAPPINGS_PATH

  afterEach(() => {
    vi.restoreAllMocks()
    resetTeamModelMappingsCache()
    if (prevTeamPath === undefined) delete process.env.NORI_TEAM_MODEL_MAPPINGS_PATH
    else process.env.NORI_TEAM_MODEL_MAPPINGS_PATH = prevTeamPath
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true })
      tempDir = ''
    }
  })

  it('publishes one capability and one pricing entry for all 10 bopbop models with strict schema boundaries', () => {
    const providerCatalog = listBopbopCatalogModels()
    const providerSelectable = listBopbopSelectableModels()
    const capabilities = listBuiltinCapabilityCatalog().filter((entry) => entry.provider === 'bopbop')
    const pricing = listBuiltinPricingCatalog().filter((entry) => entry.provider === 'bopbop')

    expect(providerCatalog.map((entry) => entry.modelId).sort()).toEqual([...EXPECTED_BOPBOP_MODEL_IDS].sort())
    expect(providerSelectable.map((entry) => entry.modelId).sort()).toEqual([...EXPECTED_BOPBOP_MODEL_IDS].sort())
    expect(capabilities.map((entry) => entry.modelId).sort()).toEqual([...EXPECTED_BOPBOP_MODEL_IDS].sort())
    expect(pricing.map((entry) => entry.modelId).sort()).toEqual([...EXPECTED_BOPBOP_MODEL_IDS].sort())

    const capById = new Map(capabilities.map((entry) => [entry.modelId, entry]))
    const pricingById = new Map(pricing.map((entry) => [entry.modelId, entry]))
    for (const modelId of [
      'seedance2.0',
      'seedance2.0-fast',
      'seedance2.0-mini',
      'seedance2.5',
      'seedance2.5-flash',
      'happywan',
      'happywan-nv',
      'happywan-fixed-nv',
    ] as const) {
      const videoCap = capById.get(modelId)?.capabilities?.video
      expect(videoCap?.generationModeOptions).toEqual(['normal'])
      expect(videoCap?.generateAudioOptions).toBeUndefined()
      expect(videoCap?.firstlastframe).toBe(false)
      expect(videoCap?.supportGenerateAudio).toBe(false)
      expect(videoCap?.durationOptions).not.toContain(-1)
    }

    for (const modelId of ['happywan', 'happywan-nv', 'happywan-fixed-nv'] as const) {
      const videoCap = capById.get(modelId)?.capabilities?.video
      expect(videoCap?.resolutionOptions).toEqual(['480p', '720p', '1080p'])
      expect(videoCap?.durationOptions).toHaveLength(42)
      expect(videoCap?.durationOptions?.[0]).toBe(4)
      expect(videoCap?.durationOptions?.[41]).toBe(45)
    }
    expect(capById.get('happywan')?.capabilities?.video?.inputSchema?.video).toEqual({ min: 0, max: 10 })
    expect(capById.get('happywan-nv')?.capabilities?.video?.inputSchema?.video).toEqual({ min: 0, max: 0 })
    expect(capById.get('happywan-fixed-nv')?.capabilities?.video?.inputSchema?.video).toEqual({ min: 0, max: 0 })

    expect(pricingById.get('happywan')?.pricing.unit).toBe('second')
    expect(pricingById.get('happywan-nv')?.pricing.unit).toBe('second')
    expect(pricingById.get('happywan-fixed-nv')?.pricing.unit).toBe('request')

    expect(capById.get('seedance2.0')?.capabilities?.video?.resolutionOptions).toEqual(['480p', '720p', '1080p', '4k'])
    expect(capById.get('seedance2.0')?.capabilities?.video?.durationOptions).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])
    expect(capById.get('seedance2.0-fast')?.capabilities?.video?.resolutionOptions).toEqual(['480p', '720p'])
    expect(capById.get('seedance2.0-mini')?.capabilities?.video?.resolutionOptions).toEqual(['480p', '720p'])
    expect(capById.get('seedance2.5')?.capabilities?.video?.resolutionOptions).toEqual(['480p', '720p', '1080p', '4k'])
    expect(capById.get('seedance2.5')?.capabilities?.video?.durationOptions).toHaveLength(27)
    expect(capById.get('seedance2.5-flash')?.capabilities?.video?.resolutionOptions).toEqual(['480p', '720p'])
    expect(capById.get('seedance2.5-flash')?.capabilities?.video?.durationOptions).toHaveLength(27)

    expect(capById.get('gpt-image-2.5')?.capabilities?.image).toMatchObject({
      resolutionOptions: ['1K'],
      supportsInpaint: false,
      inputSchema: { image: { min: 0, max: 10 }, requiredFields: ['prompt'] },
    })
    expect(capById.get('gpt-image-2.5-sunburst')?.capabilities?.image).toMatchObject({
      resolutionOptions: ['1K', '2K', '4K'],
      supportsInpaint: false,
      inputSchema: { image: { min: 0, max: 10 }, requiredFields: ['prompt'] },
    })
  })

  it('keeps bopbop Seedance and HappyWan out of token pricing and excludes bopbop from official-video-base discounts', () => {
    for (const modelId of [
      'seedance2.0',
      'seedance2.0-fast',
      'seedance2.0-mini',
      'seedance2.5',
      'seedance2.5-flash',
      'happywan',
      'happywan-nv',
      'happywan-fixed-nv',
    ]) {
      const key = `bopbop::${modelId}`
      expect(isSeedance2TokenPricedModel(key)).toBe(false)
      expect(() => calcVideoByTokens(key, 100_000)).toThrow(/Video token settlement is not supported/)
    }

    expect(isPerRequestVideoModel('bopbop::happywan')).toBe(false)
    expect(isPerRequestVideoModel('bopbop::happywan-nv')).toBe(false)
    expect(isPerRequestVideoModel('bopbop::happywan-fixed-nv')).toBe(true)
    expect(isPerRequestVideoModel('bopbop::seedance2.5')).toBe(false)

    // Existing providers keep token billing unchanged
    expect(isSeedance2TokenPricedModel('kuaizi::doubao-seedance-2-0-260128')).toBe(true)
    expect(isSeedance2TokenPricedModel('topenrouter::doubao-seedance-2-5-260628')).toBe(true)

    // Snapshot & Nori routes pointing to bopbop also bypass token billing
    expect(
      isSeedance2TokenPricedModel('nori::seedance2.0', {
        __pricingSnapshot: { runtimeModelKey: 'bopbop::seedance2.0' },
      }),
    ).toBe(false)

    // Even if raw config accidentally carries officialDiscountRate on bopbop, official-video-base stays disabled
    mockServiceLlmConfig({
      providers: [
        { id: 'bopbop', name: 'BopBop API', officialDiscountRate: 0.5 },
        { id: 'kuaizi', name: 'Kuaizi API', officialDiscountRate: 0.6 },
      ],
    })
    expect(getProviderOfficialDiscountRate('bopbop')).toBeNull()
    expect(getProviderOfficialDiscountRate('kuaizi')).toBe(0.6)
    expect(calcUpstreamVideo('bopbop::seedance2.0-mini', '480p', 1, { duration: 5 })).toBeCloseTo(0.45, 8)
  })

  it('prices all bopbop image and video models at exact upstream CNY rates and scales linearly by duration', () => {
    // Images: flat CNY/request across all supported resolutions
    expect(calcImage('bopbop::gpt-image-2.5', 1, { resolution: '1K' })).toBeCloseTo(0.03, 8)
    expect(calcImage('bopbop::gpt-image-2.5', 3)).toBeCloseTo(0.09, 8)
    expect(calcImage('bopbop::gpt-image-2.5-sunburst', 1, { resolution: '1K' })).toBeCloseTo(0.01, 8)
    expect(calcImage('bopbop::gpt-image-2.5-sunburst', 1, { resolution: '2K' })).toBeCloseTo(0.01, 8)
    expect(calcImage('bopbop::gpt-image-2.5-sunburst', 4, { resolution: '4K' })).toBeCloseTo(0.04, 8)

    // Videos: 5s base tiers and linear duration scaling
    const videoCases: Array<[string, string, number, number]> = [
      ['bopbop::seedance2.0', '480p', 5, 1.0],
      ['bopbop::seedance2.0', '720p', 5, 1.4],
      ['bopbop::seedance2.0', '1080p', 5, 3.65],
      ['bopbop::seedance2.0', '4k', 5, 7.85],
      ['bopbop::seedance2.0', '720p', 4, 1.12],
      ['bopbop::seedance2.0', '4k', 15, 23.55],
      ['bopbop::seedance2.0-fast', '480p', 5, 0.6],
      ['bopbop::seedance2.0-fast', '720p', 5, 0.95],
      ['bopbop::seedance2.0-fast', '480p', 10, 1.2],
      ['bopbop::seedance2.0-mini', '480p', 5, 0.45],
      ['bopbop::seedance2.0-mini', '720p', 5, 0.7],
      ['bopbop::seedance2.0-mini', '720p', 12, 1.68],
      ['bopbop::seedance2.5', '480p', 5, 1.55],
      ['bopbop::seedance2.5', '720p', 5, 2.3],
      ['bopbop::seedance2.5', '1080p', 5, 4.15],
      ['bopbop::seedance2.5', '4k', 5, 9.45],
      ['bopbop::seedance2.5', '720p', 30, 13.8],
      ['bopbop::seedance2.5-flash', '480p', 5, 1.05],
      ['bopbop::seedance2.5-flash', '720p', 5, 1.55],
      ['bopbop::seedance2.5-flash', '720p', 25, 7.75],
    ]

    for (const [modelKey, resolution, duration, expected] of videoCases) {
      expect(calcVideo(modelKey, resolution, 1, { resolution, duration })).toBeCloseTo(expected, 8)
      expect(calcUpstreamVideo(modelKey, resolution, 1, { resolution, duration })).toBeCloseTo(expected, 8)
    }

    // Measured fractional duration settlement via calcVideoByDuration
    expect(calcVideoByDuration('bopbop::seedance2.0', 6.5, '720p', 1)).toBeCloseTo(1.82, 8)
    expect(calcUpstreamVideoByDuration('bopbop::seedance2.5', 7.5, '1080p', 1)).toBeCloseTo(6.225, 8)

    // Unsupported resolutions, durations (-1/3/16/31), and firstlastframe mode must fail closed
    expect(() => calcVideo('bopbop::seedance2.0-fast', '1080p', 1, { duration: 5 })).toThrow(/Unsupported video resolution/)
    expect(() => calcVideo('bopbop::seedance2.0-mini', '4k', 1, { duration: 5 })).toThrow(/Unsupported video resolution/)
    expect(() => calcVideo('bopbop::seedance2.5-flash', '1080p', 1, { duration: 5 })).toThrow(/Unsupported video resolution/)
    expect(() => calcVideo('bopbop::seedance2.0', '720p', 1, { duration: -1 })).toThrow(/Unsupported video capability/)
    expect(() => calcVideo('bopbop::seedance2.0', '720p', 1, { duration: 16 })).toThrow(/Unsupported video capability/)
    expect(() => calcVideo('bopbop::seedance2.5', '720p', 1, { duration: 31 })).toThrow(/Unsupported video capability/)
    expect(() => calcVideo('bopbop::seedance2.5', '720p', 1, { duration: 5, generationMode: 'firstlastframe' })).toThrow(/Unsupported video capability/)
  })

  it('calibrates Nori routes, retail multipliers, anti-inversion floors, frozen snapshots, and route pricing summaries', () => {
    expect(NORI_BUSINESS_MODELS.some((model) => model.key === 'nori::seedance2.5-flash')).toBe(true)

    mockServiceLlmConfig({
      catalogRoutes: [
        {
          key: 'nori::seedance2.5-flash',
          type: 'video',
          displayName: 'Seedance 2.5 Flash',
          targetModelKey: 'bopbop::seedance2.5-flash',
          enabled: true,
          sortOrder: 0,
          pricingMode: 'multiplier',
          retailMultiplier: 1.5,
        },
        {
          key: 'nori::seedance2.0',
          type: 'video',
          displayName: 'Seedance 2.0 (BopBop)',
          targetModelKey: 'bopbop::seedance2.0',
          enabled: true,
          sortOrder: 1,
          pricingMode: 'multiplier',
          retailMultiplier: 2,
        },
        {
          key: 'nori::nori-image',
          type: 'image',
          displayName: 'GPT Image 2.5',
          targetModelKey: 'bopbop::gpt-image-2.5',
          enabled: true,
          sortOrder: 2,
          pricingMode: 'fixed',
          fixedRetailPrice: { flatCny: 0.01 },
        },
        {
          key: 'nori::nori-image-pro',
          type: 'image',
          displayName: 'GPT Image 2.5 Sunburst',
          targetModelKey: 'bopbop::gpt-image-2.5-sunburst',
          enabled: true,
          sortOrder: 3,
          pricingMode: 'multiplier',
          retailMultiplier: 2,
        },
      ],
    })

    expect(resolveNoriModelRoute('nori::seedance2.5-flash')).toBe('bopbop::seedance2.5-flash')
    expect(resolveNoriModelRoute('nori::seedance2.0')).toBe('bopbop::seedance2.0')
    expect(resolveNoriModelRoute('nori::nori-image')).toBe('bopbop::gpt-image-2.5')
    expect(resolveNoriModelRoute('nori::nori-image-pro')).toBe('bopbop::gpt-image-2.5-sunburst')
    expect(normalizeProjectBusinessModelKey('bopbop::seedance2.5-flash', 'video')).toBe('nori::seedance2.5-flash')

    // Nori route pointing to bopbop::seedance2.0 uses duration pricing (NOT token billing)
    expect(isSeedance2TokenPricedModel('nori::seedance2.0')).toBe(false)
    expect(calcUpstreamVideo('nori::seedance2.0', '720p', 1, { duration: 5 })).toBeCloseTo(1.4, 8)
    expect(calcVideo('nori::seedance2.0', '720p', 1, { duration: 5 })).toBeCloseTo(2.8, 8)
    expect(calcRetailVideo('nori::seedance2.0', '720p', 1, { duration: 5 }, 0.8)).toBeCloseTo(2.24, 8)

    expect(calcUpstreamVideo('nori::seedance2.5-flash', '720p', 1, { duration: 5 })).toBeCloseTo(1.55, 8)
    expect(calcVideo('nori::seedance2.5-flash', '720p', 1, { duration: 5 })).toBeCloseTo(2.325, 8)

    // Fixed retail below upstream (¥0.01 < ¥0.03) triggers 1.0x anti-inversion floor
    expect(calcUpstreamImage('nori::nori-image', 1)).toBeCloseTo(0.03, 8)
    expect(calcImage('nori::nori-image', 1)).toBeCloseTo(0.03, 8)
    expect(calcUpstreamImage('nori::nori-image-pro', 1)).toBeCloseTo(0.01, 8)
    expect(calcRetailImage('nori::nori-image-pro', 1, undefined, 1.0)).toBeCloseTo(0.02, 8)

    // Frozen pricing snapshot isolates settlement from later route changes
    expect(
      calcVideoByDuration('nori::seedance2.0', 10, '1080p', 1, {
        __pricingSnapshot: {
          businessModelKey: 'nori::seedance2.5',
          runtimeModelKey: 'bopbop::seedance2.5',
          pricingMode: 'multiplier',
          retailMultiplier: 1.2,
        },
      }),
    ).toBeCloseTo(4.15 * 2 * 1.2, 8)

    // Usage cost settlement stays at 1.0x upstream cost
    expect(calculateUsageCost({
      modelKey: 'nori::seedance2.0',
      serviceType: 'video',
      operation: 'video-generate',
      status: 'success',
      inputTokens: 0,
      outputTokens: 0,
      units: 5,
      metadata: { resolution: '720p' },
    })).toBeCloseTo(1.4, 8)
    expect(calculateUsageCost({
      modelKey: 'nori::nori-image-pro',
      serviceType: 'image',
      operation: 'image-generate',
      status: 'success',
      inputTokens: 0,
      outputTokens: 0,
      units: 3,
    })).toBeCloseTo(0.03, 8)

    // Route pricing summaries show non-token duration tiers and flat image prices cleanly
    const seedance2Summary = buildRuntimeModelSummary({ provider: 'bopbop', modelId: 'seedance2.0', type: 'video' })
    expect(seedance2Summary?.isTokenMetered).toBeUndefined()
    expect(seedance2Summary?.costOriginText).toBe('BopBop 官网直连价')
    expect(seedance2Summary?.upstreamPriceText).toBe('480P ¥1.00 / 720P ¥1.40 / 1080P ¥3.65 / 4K ¥7.85 (5s)')
    expect(formatRetailPriceFromSummary(seedance2Summary ?? undefined, 2).retailCnyText).toBe(
      '480P ¥2.00 / 720P ¥2.80 / 1080P ¥7.30 / 4K ¥15.7 (5s)',
    )

    const imgSummary = buildRuntimeModelSummary({ provider: 'bopbop', modelId: 'gpt-image-2.5', type: 'image' })
    expect(imgSummary?.upstreamPriceText).toBe('¥0.03/张')
    expect(imgSummary?.costOriginText).toBe('BopBop 官网直连价')
    expect(formatRetailPriceFromSummary(imgSummary ?? undefined, 1, 'fixed', { flatCny: 0.01 })).toMatchObject({
      health: 'danger',
      healthLabel: '倒挂保护中',
      retailCnyText: '¥0.03/张',
    })

    const sunburstSummary = buildRuntimeModelSummary({ provider: 'bopbop', modelId: 'gpt-image-2.5-sunburst', type: 'image' })
    expect(sunburstSummary?.upstreamPriceText).toBe('¥0.01/张')
    expect(sunburstSummary?.capabilityText).toBe('1K/2K/4K')

    const flashSummary = buildRuntimeModelSummary({ provider: 'bopbop', modelId: 'seedance2.5-flash', type: 'video' })
    expect(flashSummary?.upstreamPriceText).toBe('480P ¥1.05 / 720P ¥1.55 (5s)')
    expect(flashSummary?.isTokenMetered).toBeUndefined()

    const s25Summary = buildRuntimeModelSummary({ provider: 'bopbop', modelId: 'seedance2.5', type: 'video' })
    expect(s25Summary?.upstreamPriceText).toBe('480P ¥1.55 / 720P ¥2.30 / 1080P ¥4.15 / 4K ¥9.45 (5s)')
    expect(s25Summary?.isTokenMetered).toBeUndefined()
  })

  it('prices happywan & happywan-nv per second across 4-45s and enforces flat per-request invariance for happywan-fixed-nv', () => {
    const perSecondCases: Array<[string, string, number, number]> = [
      // happywan: 480p ¥0.16/s, 720p ¥0.29/s, 1080p ¥0.52/s
      ['bopbop::happywan', '480p', 4, 0.64],
      ['bopbop::happywan', '480p', 5, 0.8],
      ['bopbop::happywan', '480p', 10, 1.6],
      ['bopbop::happywan', '480p', 45, 7.2],
      ['bopbop::happywan', '720p', 4, 1.16],
      ['bopbop::happywan', '720p', 5, 1.45],
      ['bopbop::happywan', '720p', 10, 2.9],
      ['bopbop::happywan', '720p', 45, 13.05],
      ['bopbop::happywan', '1080p', 4, 2.08],
      ['bopbop::happywan', '1080p', 5, 2.6],
      ['bopbop::happywan', '1080p', 10, 5.2],
      ['bopbop::happywan', '1080p', 45, 23.4],
      // happywan-nv: 480p ¥0.12/s, 720p ¥0.22/s, 1080p ¥0.37/s
      ['bopbop::happywan-nv', '480p', 4, 0.48],
      ['bopbop::happywan-nv', '480p', 5, 0.6],
      ['bopbop::happywan-nv', '480p', 10, 1.2],
      ['bopbop::happywan-nv', '480p', 45, 5.4],
      ['bopbop::happywan-nv', '720p', 4, 0.88],
      ['bopbop::happywan-nv', '720p', 5, 1.1],
      ['bopbop::happywan-nv', '720p', 10, 2.2],
      ['bopbop::happywan-nv', '720p', 45, 9.9],
      ['bopbop::happywan-nv', '1080p', 4, 1.48],
      ['bopbop::happywan-nv', '1080p', 5, 1.85],
      ['bopbop::happywan-nv', '1080p', 10, 3.7],
      ['bopbop::happywan-nv', '1080p', 45, 16.65],
    ]

    for (const [modelKey, resolution, duration, expected] of perSecondCases) {
      expect(calcVideo(modelKey, resolution, 1, { resolution, duration })).toBeCloseTo(expected, 8)
      expect(calcUpstreamVideo(modelKey, resolution, 1, { resolution, duration })).toBeCloseTo(expected, 8)
      expect(calcVideoByDuration(modelKey, duration, resolution, 1)).toBeCloseTo(expected, 8)
      expect(calcUpstreamVideoByDuration(modelKey, duration, resolution, 1)).toBeCloseTo(expected, 8)
    }

    // Measured fractional duration for per-second happywan models
    expect(calcVideoByDuration('bopbop::happywan', 6.5, '720p', 1)).toBeCloseTo(0.29 * 6.5, 8)
    expect(calcUpstreamVideoByDuration('bopbop::happywan-nv', 7.5, '1080p', 1)).toBeCloseTo(0.37 * 7.5, 8)

    // happywan-fixed-nv: flat per-request price across 4s, 10s, 45s AND measured durations (NEVER scaled by duration / 5)
    const fixedRates: Array<[string, number]> = [
      ['480p', 5.5],
      ['720p', 10],
      ['1080p', 16.7],
    ]
    for (const [resolution, expected] of fixedRates) {
      for (const duration of [4, 5, 10, 45]) {
        expect(calcVideo('bopbop::happywan-fixed-nv', resolution, 1, { resolution, duration })).toBeCloseTo(expected, 8)
        expect(calcUpstreamVideo('bopbop::happywan-fixed-nv', resolution, 1, { resolution, duration })).toBeCloseTo(expected, 8)
        expect(calcVideoByDuration('bopbop::happywan-fixed-nv', duration, resolution, 1)).toBeCloseTo(expected, 8)
        expect(calcUpstreamVideoByDuration('bopbop::happywan-fixed-nv', duration, resolution, 1)).toBeCloseTo(expected, 8)
      }
      // Fractional or slightly clamped ffprobe durations still settle at exact flat per-request price
      expect(calcVideoByDuration('bopbop::happywan-fixed-nv', 46.2, resolution, 1)).toBeCloseTo(expected, 8)
      // Quantity count=2 multiplies request count, not duration
      expect(calcVideo('bopbop::happywan-fixed-nv', resolution, 2, { resolution, duration: 45 })).toBeCloseTo(expected * 2, 8)
    }

    // Invalid resolution / duration bounds / firstlastframe still fail closed
    expect(() => calcVideo('bopbop::happywan', '4k', 1, { duration: 10 })).toThrow(/Unsupported video resolution/)
    expect(() => calcVideo('bopbop::happywan-fixed-nv', '4k', 1, { duration: 10 })).toThrow(/Unsupported video resolution/)
    expect(() => calcVideo('bopbop::happywan-fixed-nv', '480p', 1, { duration: 3 })).toThrow(/Unsupported video capability/)
    expect(() => calcVideo('bopbop::happywan-fixed-nv', '480p', 1, { duration: 46 })).toThrow(/Unsupported video capability/)
    expect(() => calcVideo('bopbop::happywan', '720p', 1, { duration: 10, generationMode: 'firstlastframe' })).toThrow(/Unsupported video capability/)
  })

  it('routes nori::happywan* and team::* aliases cleanly for billing, settlement, snapshots, usage-cost, task-policy, and summaries', () => {
    for (const key of ['nori::happywan', 'nori::happywan-nv', 'nori::happywan-fixed-nv']) {
      expect(NORI_BUSINESS_MODELS.some((model) => model.key === key)).toBe(true)
    }

    tempDir = mkdtempSync(path.join(os.tmpdir(), 'nori-bopbop-hw-'))
    process.env.NORI_TEAM_MODEL_MAPPINGS_PATH = path.join(tempDir, 'team-model-mappings.json')
    resetTeamModelMappingsCache()

    mockServiceLlmConfig({
      catalogRoutes: [
        {
          key: 'nori::happywan',
          type: 'video',
          displayName: 'HappyWan 全能',
          targetModelKey: 'bopbop::happywan',
          enabled: true,
          sortOrder: 0,
          pricingMode: 'multiplier',
          retailMultiplier: 1.5,
        },
        {
          key: 'nori::happywan-nv',
          type: 'video',
          displayName: 'HappyWan 仅文生',
          targetModelKey: 'bopbop::happywan-nv',
          enabled: true,
          sortOrder: 1,
          pricingMode: 'multiplier',
          retailMultiplier: 1.2,
        },
        {
          key: 'nori::happywan-fixed-nv',
          type: 'video',
          displayName: 'HappyWan 仅文生按条',
          badge: '按条',
          targetModelKey: 'bopbop::happywan-fixed-nv',
          enabled: true,
          sortOrder: 2,
          pricingMode: 'multiplier',
          retailMultiplier: 1.5,
        },
      ],
    })

    saveTeamSubaccountModelMapping('mgr-1', {
      enabled: true,
      entries: [
        {
          aliasId: 'm_hw_fixed',
          type: 'video',
          displayName: '团队按条视频',
          targetModelKey: 'nori::happywan-fixed-nv',
          enabled: true,
          sortOrder: 0,
        },
        {
          aliasId: 'm_hw_direct_fixed',
          type: 'video',
          displayName: '团队直连按条视频',
          targetModelKey: 'bopbop::happywan-fixed-nv',
          enabled: true,
          sortOrder: 1,
        },
      ],
      subaccountOverrides: {},
      updatedAt: null,
      updatedBy: 'mgr-1',
    })

    expect(resolveNoriModelRoute('nori::happywan')).toBe('bopbop::happywan')
    expect(resolveNoriModelRoute('nori::happywan-nv')).toBe('bopbop::happywan-nv')
    expect(resolveNoriModelRoute('nori::happywan-fixed-nv')).toBe('bopbop::happywan-fixed-nv')
    expect(normalizeProjectBusinessModelKey('bopbop::happywan-fixed-nv', 'video')).toBe('nori::happywan-fixed-nv')

    expect(isPerRequestVideoModel('nori::happywan')).toBe(false)
    expect(isPerRequestVideoModel('nori::happywan-fixed-nv')).toBe(true)
    expect(isPerRequestVideoModel('team::m_hw_fixed')).toBe(true)
    expect(isPerRequestVideoModel('team::m_hw_direct_fixed')).toBe(true)
    expect(
      isPerRequestVideoModel('nori::custom-snapshot', {
        __pricingSnapshot: { runtimeModelKey: 'bopbop::happywan-fixed-nv' },
      }),
    ).toBe(true)

    // nori::happywan (per second, 1.5x retailMultiplier)
    expect(calcUpstreamVideo('nori::happywan', '480p', 1, { duration: 45 })).toBeCloseTo(7.2, 8)
    expect(calcVideo('nori::happywan', '480p', 1, { duration: 45 })).toBeCloseTo(7.2 * 1.5, 8)
    expect(calcVideoByDuration('nori::happywan', 10, '720p', 1)).toBeCloseTo(2.9 * 1.5, 8)

    // nori::happywan-nv (per second, 1.2x retailMultiplier)
    expect(calcUpstreamVideo('nori::happywan-nv', '1080p', 1, { duration: 10 })).toBeCloseTo(3.7, 8)
    expect(calcVideo('nori::happywan-nv', '1080p', 1, { duration: 10 })).toBeCloseTo(3.7 * 1.2, 8)

    // nori::happywan-fixed-nv (per request, 1.5x retailMultiplier) invariant at 4s vs 45s
    for (const duration of [4, 10, 45]) {
      expect(calcUpstreamVideo('nori::happywan-fixed-nv', '480p', 1, { duration })).toBeCloseTo(5.5, 8)
      expect(calcUpstreamVideoByDuration('nori::happywan-fixed-nv', duration, '480p', 1)).toBeCloseTo(5.5, 8)
      expect(calcVideo('nori::happywan-fixed-nv', '480p', 1, { duration })).toBeCloseTo(8.25, 8)
      expect(calcVideoByDuration('nori::happywan-fixed-nv', duration, '480p', 1)).toBeCloseTo(8.25, 8)
      expect(calcRetailVideo('nori::happywan-fixed-nv', '720p', 1, { duration }, 0.8)).toBeCloseTo(10 * 1.5 * 0.8, 8)
      expect(calcRetailVideoByDuration('nori::happywan-fixed-nv', duration, '1080p', 1, undefined, 0.8)).toBeCloseTo(16.7 * 1.5 * 0.8, 8)
    }

    // team::* aliases mapped to nori::happywan-fixed-nv (1.5x) and bopbop::happywan-fixed-nv (1.0x)
    for (const duration of [4, 45]) {
      expect(calcUpstreamVideo('team::m_hw_fixed', '480p', 1, { duration })).toBeCloseTo(5.5, 8)
      expect(calcUpstreamVideoByDuration('team::m_hw_fixed', duration, '480p', 1)).toBeCloseTo(5.5, 8)
      expect(calcVideo('team::m_hw_fixed', '480p', 1, { duration })).toBeCloseTo(8.25, 8)
      expect(calcVideoByDuration('team::m_hw_fixed', duration, '480p', 1)).toBeCloseTo(8.25, 8)

      expect(calcUpstreamVideo('team::m_hw_direct_fixed', '720p', 1, { duration })).toBeCloseTo(10, 8)
      expect(calcVideo('team::m_hw_direct_fixed', '720p', 1, { duration })).toBeCloseTo(10, 8)
      expect(calcVideoByDuration('team::m_hw_direct_fixed', duration, '1080p', 1)).toBeCloseTo(16.7, 8)
    }

    // Frozen snapshot settlement isolates per-request rate at 4s and 45s
    const fixedSnapshot = {
      businessModelKey: 'nori::happywan-fixed-nv',
      runtimeModelKey: 'bopbop::happywan-fixed-nv',
      pricingMode: 'multiplier' as const,
      retailMultiplier: 1.4,
    }
    expect(calcVideoByDuration('nori::happywan-fixed-nv', 4, '480p', 1, { __pricingSnapshot: fixedSnapshot })).toBeCloseTo(5.5 * 1.4, 8)
    expect(calcVideoByDuration('nori::happywan-fixed-nv', 45, '480p', 1, { __pricingSnapshot: fixedSnapshot })).toBeCloseTo(5.5 * 1.4, 8)
    expect(calcUpstreamVideoByDuration('nori::happywan-fixed-nv', 45, '480p', 1, { __pricingSnapshot: fixedSnapshot })).toBeCloseTo(5.5, 8)

    // UsageCost, TaskPolicy pre-freeze, and BatchWorkflow cost estimate
    expect(calculateUsageCost({
      modelKey: 'nori::happywan',
      serviceType: 'video',
      operation: 'workflow_video:no-video-input',
      status: 'success',
      inputTokens: 0,
      outputTokens: 0,
      units: 10,
      metadata: { resolution: '720p' },
    })).toBeCloseTo(2.9, 8)
    expect(calculateUsageCost({
      modelKey: 'nori::happywan-fixed-nv',
      serviceType: 'video',
      operation: 'workflow_video:no-video-input',
      status: 'success',
      inputTokens: 0,
      outputTokens: 0,
      units: 45,
      metadata: { resolution: '480p' },
    })).toBeCloseTo(5.5, 8)
    expect(calculateUsageCost({
      modelKey: 'team::m_hw_fixed',
      serviceType: 'video',
      operation: 'workflow_video:no-video-input',
      status: 'success',
      inputTokens: 0,
      outputTokens: 0,
      units: 4,
      metadata: { resolution: '1080p' },
    })).toBeCloseTo(16.7, 8)

    const task4s = buildDefaultTaskBillingInfo(TASK_TYPE.TOOLBOX_VIDEO, {
      videoModel: 'nori::happywan-fixed-nv',
      generationOptions: { resolution: '480p', duration: 4 },
    })
    const task45s = buildDefaultTaskBillingInfo(TASK_TYPE.TOOLBOX_VIDEO, {
      videoModel: 'nori::happywan-fixed-nv',
      generationOptions: { resolution: '480p', duration: 45 },
    })
    expect(task4s?.billable && task4s.maxFrozenCost).toBeCloseTo(8.25, 8)
    expect(task45s?.billable && task45s.maxFrozenCost).toBeCloseTo(8.25, 8)
    expect(estimateVideoTakeCostCny({
      modelKey: 'nori::happywan-fixed-nv',
      resolution: '480p',
      durationSec: 4,
      generateAudio: false,
    })).toBeCloseTo(8.25, 8)
    expect(estimateVideoTakeCostCny({
      modelKey: 'nori::happywan-fixed-nv',
      resolution: '480p',
      durationSec: 45,
      generateAudio: false,
    })).toBeCloseTo(8.25, 8)

    // Route pricing summaries for HappyWan per-second vs per-request models
    const hwSummary = buildRuntimeModelSummary({ provider: 'bopbop', modelId: 'happywan', type: 'video' })
    expect(hwSummary?.sampleUnit).toBe('5s 480P')
    expect(hwSummary?.sampleUpstreamCny).toBeCloseTo(0.8, 8)
    expect(hwSummary?.upstreamPriceText).toBe('480P ¥0.80 / 720P ¥1.45 / 1080P ¥2.60 (5s)')
    expect(hwSummary?.videoBillingUnit).toBeUndefined()

    const hwNvSummary = buildRuntimeModelSummary({ provider: 'bopbop', modelId: 'happywan-nv', type: 'video' })
    expect(hwNvSummary?.sampleUnit).toBe('5s 480P')
    expect(hwNvSummary?.sampleUpstreamCny).toBeCloseTo(0.6, 8)
    expect(hwNvSummary?.upstreamPriceText).toBe('480P ¥0.60 / 720P ¥1.10 / 1080P ¥1.85 (5s)')

    const hwFixedSummary = buildRuntimeModelSummary({ provider: 'bopbop', modelId: 'happywan-fixed-nv', type: 'video' })
    expect(hwFixedSummary?.sampleUnit).toBe('条')
    expect(hwFixedSummary?.sampleUpstreamCny).toBeCloseTo(5.5, 8)
    expect(hwFixedSummary?.videoBillingUnit).toBe('request')
    expect(hwFixedSummary?.costOriginText).toBe('BopBop 官网直连价')
    expect(hwFixedSummary?.upstreamPriceText).toBe('480P ¥5.50 / 720P ¥10 / 1080P ¥16.7 (按条)')
    expect(formatRetailPriceFromSummary(hwFixedSummary ?? undefined, 1.5)).toMatchObject({
      retailCnyText: '480P ¥8.25 / 720P ¥15 / 1080P ¥25.05 (按条)',
      retailPointsText: '825 / 1500 / 2505 积分/条',
    })
  })
})
