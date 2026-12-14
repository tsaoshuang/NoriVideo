import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ANTI_INVERSION_FLOOR_MULTIPLIER,
  DEFAULT_NORI_RETAIL_MULTIPLIER,
} from '@/lib/nori-model-catalog'
import { resetServiceConfigCache } from '@/lib/service-config'
import { resolveBuiltinPricing } from '@/lib/model-pricing/lookup'
import {
  calcRetailImage,
  calcRetailText,
  calcRetailVideo,
  calcUpstreamImage,
  calcUpstreamText,
  calcUpstreamVideo,
  calcUpstreamVideoByTokens,
} from '@/lib/billing/cost'
import {
  readOpenLuxPricingSnapshot,
  resetOpenLuxPricingSnapshotCache,
  setOpenLuxPricingSnapshotForTest,
  syncOpenLuxPricingSnapshot,
} from '@/lib/providers/openlux/pricing-sync'

function makeMockOpenLuxFetch(options?: {
  usdRate?: number
  failPricing?: boolean
  omitModels?: string[]
  imageFlatPriceOverride?: number
}) {
  const omit = new Set(options?.omitModels || [])
  const usdRate = options?.usdRate ?? 6.68274
  const imagePrice = options?.imageFlatPriceOverride ?? 0.16

  return (async (url: string | URL | Request) => {
    const u = String(url)
    if (u.endsWith('/api/status')) {
      return new Response(
        JSON.stringify({ success: true, data: { usd_exchange_rate: usdRate } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (u.endsWith('/api/pricing')) {
      if (options?.failPricing) {
        return new Response('Internal Server Error', { status: 500 })
      }
      const allItems = [
        {
          model_name: 'qwen3.8-max',
          quota_type: 0,
          model_ratio: 1,
          completion_ratio: 3,
          model_price: 0,
          enable_groups: ['Self-Deployed-1', 'Self-Deployed-2', 'default'],
          available: true,
        },
        {
          model_name: 'gemini-3.6-flash',
          quota_type: 0,
          model_ratio: 0.375,
          completion_ratio: 5,
          model_price: 0,
          enable_groups: ['Aistudio-Gemini-3', 'default'],
          available: true,
        },
        {
          model_name: 'gemini-3-flash-preview',
          quota_type: 0,
          model_ratio: 0.25,
          completion_ratio: 6,
          model_price: 0,
          enable_groups: ['Anti-Gemini-2', 'Aistudio-Gemini-3'],
          available: true,
        },
        {
          model_name: 'gemini-3.1-flash-lite',
          quota_type: 0,
          model_ratio: 0.125,
          completion_ratio: 6,
          model_price: 0,
          enable_groups: ['Aistudio-Gemini-3'],
          available: true,
        },
        {
          model_name: 'gemini-3.7-flash',
          quota_type: 0,
          model_ratio: 0.375,
          completion_ratio: 5,
          model_price: 0,
          enable_groups: ['Vertex-Gemini-3'],
          available: true,
        },
        {
          model_name: 'deepseek-v4.1-flash',
          quota_type: 0,
          model_ratio: 0.15,
          completion_ratio: 4,
          model_price: 0,
          enable_groups: ['Self-Deployed-1'],
          available: true,
        },
        {
          model_name: 'deepseek-v4-pro',
          quota_type: 0,
          model_ratio: 1,
          completion_ratio: 3,
          model_price: 0,
          enable_groups: ['Self-Deployed-1'],
          available: true,
        },
        {
          model_name: 'kimi-k2.6',
          quota_type: 0,
          model_ratio: 0.475,
          completion_ratio: 4.2105,
          model_price: 0,
          enable_groups: ['Self-Deployed-1'],
          available: true,
        },
        {
          model_name: 'claude-sonnet-5',
          quota_type: 0,
          model_ratio: 1,
          completion_ratio: 5,
          model_price: 0,
          enable_groups: ['Kiro-Claude-1', 'default'],
          available: true,
        },
        {
          model_name: 'gpt-image-2.6-sunburst-c',
          quota_type: 1,
          model_ratio: 0,
          completion_ratio: 1,
          model_price: imagePrice,
          enable_groups: ['Gpt-Image-2', 'default'],
          available: true,
        },
        {
          model_name: 'gpt-image-2.6-flare-c',
          quota_type: 1,
          model_ratio: 0,
          completion_ratio: 1,
          model_price: 0.16,
          enable_groups: ['Gpt-Image-2', 'default'],
          available: true,
        },
        {
          model_name: 'gpt-image-2.5-flare',
          quota_type: 0,
          model_ratio: 2.5,
          completion_ratio: 6,
          model_price: 0,
          enable_groups: ['Codex-Gpt-2', 'Azure-Gpt-4', 'Openai-Gpt-1', 'default'],
          available: true,
        },
        {
          model_name: 'gpt-image-2.5-flare-c',
          quota_type: 1,
          model_ratio: 0,
          completion_ratio: 0,
          model_price: 0.16,
          enable_groups: ['Gpt-Image-1', 'Gpt-Image-2'],
          available: true,
        },
      ].filter((item) => !omit.has(item.model_name))

      return new Response(
        JSON.stringify({
          success: true,
          group_ratio: {
            default: 1.0,
            'Self-Deployed-1': 0.3,
            'Self-Deployed-2': 0.5,
            'Aistudio-Gemini-3': 0.44118,
            'Anti-Gemini-2': 0.15,
            'Vertex-Gemini-3': 0.9,
            'Kiro-Claude-1': 0.08824,
            'Codex-Gpt-2': 0.05883,
            'Azure-Gpt-4': 0.44,
            'Openai-Gpt-1': 0.58824,
            'Gpt-Image-1': 0.07353,
            'Gpt-Image-2': 0.09192,
          },
          data: allItems,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    return new Response('Not Found', { status: 404 })
  }) as unknown as typeof fetch
}

describe('OpenLux auto-cheapest sync, video official discount & 1.0x unified pricing', () => {
  let tmpDir: string
  let configPath: string
  let prevEnvPath: string | undefined

  const writeConfig = (config: Record<string, unknown>) => {
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8')
    resetServiceConfigCache()
  }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-openlux-pricing-'))
    configPath = path.join(tmpDir, 'services.json')
    prevEnvPath = process.env.NORI_SERVICE_CONFIG
    process.env.NORI_SERVICE_CONFIG = configPath
    resetServiceConfigCache()
    resetOpenLuxPricingSnapshotCache()
  })

  afterEach(() => {
    if (prevEnvPath === undefined) delete process.env.NORI_SERVICE_CONFIG
    else process.env.NORI_SERVICE_CONFIG = prevEnvPath
    resetServiceConfigCache()
    resetOpenLuxPricingSnapshotCache()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('computes exact OpenLux auto-cheapest and manual group prices, warns on token-metered image, preserves cache on failure, and flags delisted models', async () => {
    writeConfig({
      llm: {
        providers: [
          { id: 'openlux', name: 'OpenLux API', apiKey: 'sk-test', openluxGroupStrategy: 'auto-cheapest' },
        ],
      },
    })

    // 1) Auto-cheapest sync
    const res1 = await syncOpenLuxPricingSnapshot({ fetchImpl: makeMockOpenLuxFetch() })
    expect(res1.ok).toBe(true)
    expect(res1.snapshot).not.toBeNull()
    const snap = res1.snapshot!
    expect(snap.usdExchangeRate).toBe(6.68274)
    expect(snap.models['qwen3.8-max'].resolvedGroup).toBe('Self-Deployed-1')
    expect(snap.models['qwen3.8-max'].inputPerMillionCny).toBe(4.0096)
    expect(snap.models['qwen3.8-max'].outputPerMillionCny).toBe(12.0289)
    expect(snap.models['gpt-image-2.6-sunburst-c'].resolvedGroup).toBe('Gpt-Image-2')
    expect(snap.models['gpt-image-2.6-sunburst-c'].flatCny).toBe(0.0983)
    expect(snap.models['gpt-image-2.5-flare-c'].resolvedGroup).toBe('Gpt-Image-1')
    expect(snap.models['gpt-image-2.5-flare-c'].flatCny).toBe(0.0786)
    // Token-metered image must skip non-image Codex-Gpt-2 and derive CNY from live Openai-Gpt-1 USD rate
    expect(snap.models['gpt-image-2.5-flare'].pricingWarning).toBe('TOKEN_METERED_IMAGE')
    expect(snap.models['gpt-image-2.5-flare'].resolvedGroup).toBe('Openai-Gpt-1')
    expect(snap.models['gpt-image-2.5-flare'].flatCny).toBe(0.2182)

    // Lookup reads live snapshot immediately
    expect(calcUpstreamText('openlux::qwen3.8-max', 1_000_000, 0)).toBeCloseTo(4.0096, 4)
    expect(calcUpstreamText('openlux::qwen3.8-max', 0, 1_000_000)).toBeCloseTo(12.0289, 4)
    expect(calcUpstreamImage('openlux::gpt-image-2.6-sunburst-c', 1)).toBeCloseTo(0.0983, 4)
    expect(calcUpstreamImage('openlux::gpt-image-2.5-flare-c', 1)).toBeCloseTo(0.0786, 4)
    // Token-metered image uses live OpenLux USD-derived CNY price (never stale $0.03 USD)
    expect(calcUpstreamImage('openlux::gpt-image-2.5-flare', 1)).toBeCloseTo(0.2182, 4)

    // 2) Manual group override -> Self-Deployed-2 (0.5)
    writeConfig({
      llm: {
        providers: [
          {
            id: 'openlux',
            name: 'OpenLux API',
            apiKey: 'sk-test',
            openluxGroupStrategy: 'manual',
            openluxGroupBindings: { 'self-deployed': 'Self-Deployed-2' },
          },
        ],
      },
    })
    const resManual = await syncOpenLuxPricingSnapshot({ fetchImpl: makeMockOpenLuxFetch() })
    expect(resManual.ok).toBe(true)
    expect(resManual.snapshot!.models['qwen3.8-max'].resolvedGroup).toBe('Self-Deployed-2')
    expect(resManual.snapshot!.models['qwen3.8-max'].inputPerMillionCny).toBe(6.6827)
    expect(resManual.snapshot!.models['qwen3.8-max'].outputPerMillionCny).toBe(20.0482)

    // 3) Failure preserves existing valid snapshot and does NOT throw
    const resFail = await syncOpenLuxPricingSnapshot({
      fetchImpl: makeMockOpenLuxFetch({ failPricing: true }),
    })
    expect(resFail.ok).toBe(false)
    expect(resFail.error).toContain('HTTP 500')
    expect(resFail.snapshot?.models['qwen3.8-max'].inputPerMillionCny).toBe(6.6827)
    expect(resFail.snapshot?.lastSyncError).toContain('HTTP 500')
    expect(readOpenLuxPricingSnapshot()?.models['qwen3.8-max'].inputPerMillionCny).toBe(6.6827)

    // 4) Delisted model detection
    const resDelist = await syncOpenLuxPricingSnapshot({
      fetchImpl: makeMockOpenLuxFetch({ omitModels: ['gemini-3.7-flash'] }),
    })
    expect(resDelist.ok).toBe(true)
    expect(resDelist.snapshot!.models['gemini-3.7-flash'].delisted).toBe(true)
    expect(resDelist.snapshot!.summary.delistedCount).toBeGreaterThanOrEqual(1)
  })

  it('applies video officialDiscountRate strictly to official base (never double-discounting static provider tables)', () => {
    writeConfig({
      llm: {
        providers: [
          { id: 'kuaizi', name: 'Kuaizi API', apiKey: 'kz-key', officialDiscountRate: 0.6 },
          { id: 'topenrouter', name: 'TopenRouter API', apiKey: 'tr-key', officialDiscountRate: 0.8 },
        ],
        catalogRoutes: [
          {
            key: 'nori::wan3.0',
            type: 'video',
            displayName: 'Wan 3.0',
            targetModelKey: 'topenrouter::wan3.0-video',
            enabled: true,
            isDefault: true,
            sortOrder: 0,
            pricingMode: 'multiplier',
            retailMultiplier: 1,
          },
          {
            key: 'nori::norivideo2.5',
            type: 'video',
            displayName: 'Seedance 2.5',
            targetModelKey: 'kuaizi::doubao-seedance-2-5-260628',
            enabled: true,
            sortOrder: 1,
            pricingMode: 'multiplier',
            retailMultiplier: 1,
          },
        ],
      },
    })

    // Official Wan 3.0 720p is 3.0 -> 3.0 * 0.8 = 2.40 (NEVER static 1.29 * 0.8!)
    expect(calcUpstreamVideo('topenrouter::wan3.0-video', '720p')).toBeCloseTo(2.4, 6)
    expect(calcUpstreamVideo('topenrouter::wan3.0-video', '480p')).toBeCloseTo(1.2, 6)
    expect(calcUpstreamVideo('topenrouter::wan3.0-video', '1080p')).toBeCloseTo(4.8, 6)

    // Official Wan 3.0 Prime 720p is 4.5 (0.90/s) -> with topenrouter 0.8 override = 3.60 (never 3.0*0.8=2.40!)
    expect(calcUpstreamVideo('topenrouter::wan3.0-video-prime', '720p')).toBeCloseTo(3.6, 6)

    // Official Seedance 2.5 no-video is 70 -> 70 * 0.6 = 42.00
    expect(calcUpstreamVideoByTokens('kuaizi::doubao-seedance-2-5-260628', 1_000_000)).toBeCloseTo(42.0, 6)
    expect(calcUpstreamVideoByTokens('kuaizi::doubao-seedance-2-5-260628', 1_000_000, { containsVideoInput: true })).toBeCloseTo(25.2, 6)

    // At 1.0x retailMultiplier -> retail === upstream (2.40)
    expect(calcRetailVideo('nori::wan3.0', '720p')).toBeCloseTo(2.4, 6)

    // At 1.5x retailMultiplier -> retail === 2.40 * 1.5 = 3.60
    writeConfig({
      llm: {
        providers: [
          { id: 'topenrouter', name: 'TopenRouter API', apiKey: 'tr-key', officialDiscountRate: 0.8 },
        ],
        catalogRoutes: [
          {
            key: 'nori::wan3.0',
            type: 'video',
            displayName: 'Wan 3.0',
            targetModelKey: 'topenrouter::wan3.0-video',
            enabled: true,
            isDefault: true,
            sortOrder: 0,
            pricingMode: 'multiplier',
            retailMultiplier: 1.5,
          },
        ],
      },
    })
    expect(calcRetailVideo('nori::wan3.0', '720p')).toBeCloseTo(3.6, 6)
  })

  it('enforces 1.0x site default parity across all nori routes without falling back to legacy 2x static tables, and enforces 1.0x floor in fixed mode', async () => {
    expect(DEFAULT_NORI_RETAIL_MULTIPLIER).toBe(1)
    expect(ANTI_INVERSION_FLOOR_MULTIPLIER).toBe(1)

    writeConfig({
      llm: {
        providers: [
          { id: 'openlux', name: 'OpenLux API', apiKey: 'sk-test', openluxGroupStrategy: 'auto-cheapest' },
          { id: 'topenrouter', name: 'TopenRouter API', apiKey: 'tr-key' },
          { id: 'kuaizi', name: 'Kuaizi API', apiKey: 'kz-key' },
        ],
      },
    })
    await syncOpenLuxPricingSnapshot({ fetchImpl: makeMockOpenLuxFetch() })

    // Default multiplier = 1.0x -> retail strictly equals 1.0x upstream (NOT legacy 2x nori-kuaizi static!)
    expect(calcRetailText('nori::nori-gpt', 1_000_000, 1_000_000)).toBeCloseTo(
      calcUpstreamText('nori::nori-gpt', 1_000_000, 1_000_000),
      6,
    )
    expect(calcRetailText('nori::nori-gemini', 1_000_000, 1_000_000)).toBeCloseTo(
      calcUpstreamText('nori::nori-gemini', 1_000_000, 1_000_000),
      6,
    )
    expect(calcRetailImage('nori::nori-image', 1)).toBeCloseTo(
      calcUpstreamImage('nori::nori-image', 1),
      6,
    )
    expect(calcRetailImage('nori::nori-image-fast', 1)).toBeCloseTo(0.2182, 4)
    expect(calcRetailVideo('nori::wan3.0', '720p')).toBeCloseTo(
      calcUpstreamVideo('nori::wan3.0', '720p'),
      6,
    )

    // Fixed retail mode on nori::nori-image = 0.30 CNY
    writeConfig({
      llm: {
        providers: [
          { id: 'openlux', name: 'OpenLux API', apiKey: 'sk-test', openluxGroupStrategy: 'auto-cheapest' },
        ],
        catalogRoutes: [
          {
            key: 'nori::nori-image',
            type: 'image',
            displayName: 'GPT Image 2.5',
            targetModelKey: 'openlux::gpt-image-2.6-sunburst-c',
            enabled: true,
            isDefault: true,
            sortOrder: 0,
            pricingMode: 'fixed',
            fixedRetailPrice: { flatCny: 0.3 },
          },
        ],
      },
    })

    // Upstream is 0.0983 (< 0.30) -> returns stable fixed 0.30 with no anti-inversion clamp
    const fixedNormal = resolveBuiltinPricing({ apiType: 'image', model: 'nori::nori-image' })
    expect(fixedNormal.status).toBe('resolved')
    if (fixedNormal.status === 'resolved') {
      expect(fixedNormal.amount).toBeCloseTo(0.3, 6)
      expect(fixedNormal.antiInversionApplied).toBeUndefined()
    }

    // Upstream spikes to 0.35 (> 0.30) -> 1.0x red-light anti-inversion floor clamps to 0.35
    setOpenLuxPricingSnapshotForTest({
      version: 1,
      sourceBaseUrl: 'https://www.openlux.ai',
      usdExchangeRate: 7.0,
      strategy: 'auto-cheapest',
      syncedAt: new Date().toISOString(),
      lastSyncAttemptAt: new Date().toISOString(),
      lastSyncError: null,
      groupRatios: { default: 1 },
      models: {
        'gpt-image-2.6-sunburst-c': {
          modelId: 'gpt-image-2.6-sunburst-c',
          modality: 'image',
          quotaType: 1,
          available: true,
          delisted: false,
          resolvedGroup: 'default',
          resolvedGroupRatio: 1,
          flatCny: 0.35,
        },
      },
      summary: { totalTracked: 1, availableCount: 1, delistedCount: 0, warningCount: 0, changedCount: 1 },
    })

    const fixedSpiked = resolveBuiltinPricing({ apiType: 'image', model: 'nori::nori-image' })
    expect(fixedSpiked.status).toBe('resolved')
    if (fixedSpiked.status === 'resolved') {
      expect(fixedSpiked.amount).toBeCloseTo(0.35, 6)
      expect(fixedSpiked.antiInversionApplied).toBe(true)
    }

    // Regression: fixed ¥0.20 routed to token-metered openlux::gpt-image-2.5-flare must trigger
    // 1.0x anti-inversion floor up to live USD-aligned ¥0.2182 (never underpricing at stale $0.03 USD)
    setOpenLuxPricingSnapshotForTest(undefined)
    writeConfig({
      llm: {
        providers: [
          { id: 'openlux', name: 'OpenLux API', apiKey: 'sk-test', openluxGroupStrategy: 'auto-cheapest' },
        ],
        catalogRoutes: [
          {
            key: 'nori::nori-image-fast',
            type: 'image',
            displayName: 'GPT Image 2.5 Flare',
            targetModelKey: 'openlux::gpt-image-2.5-flare',
            enabled: true,
            isDefault: true,
            sortOrder: 0,
            pricingMode: 'fixed',
            fixedRetailPrice: { flatCny: 0.2 },
          },
        ],
      },
    })
    await syncOpenLuxPricingSnapshot({ fetchImpl: makeMockOpenLuxFetch() })
    const flareFloored = resolveBuiltinPricing({ apiType: 'image', model: 'nori::nori-image-fast' })
    expect(flareFloored.status).toBe('resolved')
    if (flareFloored.status === 'resolved') {
      expect(flareFloored.amount).toBeCloseTo(0.2182, 4)
      expect(flareFloored.antiInversionApplied).toBe(true)
    }
  })
})
