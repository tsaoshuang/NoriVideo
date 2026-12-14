import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetServiceConfigCache } from '@/lib/service-config'
import {
  getPlatformServiceConfigResponse,
  materializeCatalogRoutes,
  materializeCustomerRouteOverrides,
  savePlatformServiceConfig,
} from '@/lib/platform-services/config'
import {
  listConfiguredSelectableModels,
  listSelectableModelsForViewer,
  resolveEffectiveRoute,
  resolveModelKeyForViewer,
  resolvePlatformDefaultModelKey,
} from '@/lib/platform-services/model-selection'
import { calcImage, calcRetailText, calcText, calcUpstreamText, calcUpstreamVideo, calcVideo } from '@/lib/billing/cost'
import { buildRuntimeModelSummary, formatRetailPriceFromSummary } from '@/lib/platform-services/route-pricing-summary'
import { syncOpenLuxPricingSnapshot, resetOpenLuxPricingSnapshotCache } from '@/lib/providers/openlux/pricing-sync'

describe('Unified catalogRoutes v2.0 (migration, displayName, switching, credential guard, custom slots)', () => {
  let tempDir = ''
  let prevServicesFile: string | undefined

  beforeEach(() => {
    prevServicesFile = process.env.NORI_SERVICE_CONFIG
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'nori-catalog-routes-'))
    process.env.NORI_SERVICE_CONFIG = path.join(tempDir, 'services.test.json')
    resetServiceConfigCache()
  })

  afterEach(() => {
    resetServiceConfigCache()
    if (prevServicesFile === undefined) delete process.env.NORI_SERVICE_CONFIG
    else process.env.NORI_SERVICE_CONFIG = prevServicesFile
    if (tempDir) rmSync(tempDir, { recursive: true, force: true })
  })

  it('auto-migrates legacy services.json without losing working customer overrides and auto-disables dead Kuaizi video splits', () => {
    const legacyConfig = {
      llm: {
        providers: [
          { id: 'openlux', name: 'OpenLux', apiKey: 'sk-olx-998877665544332211' },
          { id: 'kuaizi', name: 'Kuaizi', apiKey: 'sk-kz-998877665544332211' },
          { id: 'topenrouter', name: 'TopenRouter', apiKey: 'sk-topen-998877665544332211' },
          { id: 'huimengi', name: 'HuiMeng', apiKey: 'sk-hm-998877665544332211' },
        ],
        modelRouting: {
          'nori::norivideo2.5': 'kuaizi::doubao-seedance-2-5-260628',
          'nori::wan3.0': 'topenrouter::wan3.0-video',
          'nori::nori-gpt': 'openlux::gpt-5.5',
        },
        customerVisibleModels: {
          'nori::norivideo2.5': true,
          'nori::wan3.0': true,
          'nori::nori-gpt': true,
        },
        modelEnabled: {
          'kuaizi::doubao-seedance-2-5-260628': false,
          'kuaizi::doubao-seedance-2-5-260628-intl': false,
          'kuaizi::doubao-seedance-2-0-mini-260615': false,
          'kuaizi::doubao-seedance-2-0-fast-260128': false,
          'kuaizi::doubao-seedance-2-0-260128': false,
          'topenrouter::doubao-seedance-2-5-260628': true,
          'topenrouter::wan3.0-video': true,
          'topenrouter::wan3.0-video-prime': false,
        },
        customerModelRoutingOverrides: {
          'cust-special': {
            'nori::norivideo2.5': 'topenrouter::doubao-seedance-2-5-260628',
          },
        },
      },
    }
    writeFileSync(process.env.NORI_SERVICE_CONFIG!, JSON.stringify(legacyConfig, null, 2))
    resetServiceConfigCache()

    const resp = getPlatformServiceConfigResponse()
    // Retired providers (huimengi, ailink, openai) are cleanly excluded from active providers & models
    expect(resp.providers.map((p) => p.id)).toEqual(['openlux', 'kuaizi', 'topenrouter', 'ark', 'bopbop', 'bytestream'])
    expect(resp.models.some((m) => ['huimengi', 'ailink', 'openai'].includes(m.provider))).toBe(false)
    const norivideo = resp.catalogRoutes.find((r) => r.key === 'nori::norivideo2.5')
    const wan3 = resp.catalogRoutes.find((r) => r.key === 'nori::wan3.0')

    // Dead Kuaizi route MUST be auto-disabled globally
    expect(norivideo?.enabled).toBe(false)
    // Healthy TopenRouter route stays enabled and becomes default
    expect(wan3?.enabled).toBe(true)
    expect(wan3?.isDefault).toBe(true)

    // Special customer override to TopenRouter MUST be preserved & stay enabled
    const custOverride = resp.customerRouteOverrides['cust-special']?.['nori::norivideo2.5']
    expect(custOverride?.targetModelKey).toBe('topenrouter::doubao-seedance-2-5-260628')
    expect(custOverride?.enabled).toBe(true)

    const effectiveForRegular = listSelectableModelsForViewer(resp, 'video', { userId: 'regular-user' })
    expect(effectiveForRegular.map((m) => m.modelKey)).not.toContain('nori::norivideo2.5')
    expect(effectiveForRegular.map((m) => m.modelKey)).toContain('nori::wan3.0')

    const effectiveForSpecial = listSelectableModelsForViewer(resp, 'video', { userId: 'cust-special' })
    const specialSeedance = effectiveForSpecial.find((m) => m.modelKey === 'nori::norivideo2.5')
    expect(specialSeedance?.runtimeModelKey).toBe('topenrouter::doubao-seedance-2-5-260628')
  })

  it('supports renaming displayName, switching providers instantly, custom nori::m_* routes, and blocks unkeyed enabled channels on save', async () => {
    writeFileSync(process.env.NORI_SERVICE_CONFIG!, JSON.stringify({
      llm: {
        providers: [
          { id: 'openlux', name: 'OpenLux', apiKey: 'sk-olx-998877665544332211' },
          { id: 'topenrouter', name: 'TopenRouter', apiKey: 'sk-topen-998877665544332211' },
          { id: 'huimengi', name: 'HuiMeng', apiKey: 'sk-hm-998877665544332211' },
          { id: 'ailink', name: 'AILink', apiKey: 'sk-al-998877665544332211' },
          { id: 'openai', name: 'OpenAI', apiKey: 'sk-oa-998877665544332211' },
          { id: 'kuaizi', name: 'Kuaizi', apiKey: '' },
        ],
      },
    }))
    resetServiceConfigCache()
    const baseResp = getPlatformServiceConfigResponse()
    expect(baseResp.providers.map((p) => p.id)).toEqual(['openlux', 'kuaizi', 'topenrouter', 'ark', 'bopbop', 'bytestream'])
    const validStorage = {
      ...baseResp.storage,
      endpoint: 'https://tos-cn-beijing.volces.com',
      publicEndpoint: 'https://tos-cn-beijing.volces.com',
      region: 'cn-beijing',
      bucket: 'lanmiao-assets',
    }

    // 1. Saving an enabled route pointing to unkeyed Kuaizi MUST fail
    await expect(savePlatformServiceConfig({
      providers: baseResp.providers,
      storage: validStorage,
      catalogRoutes: [
        {
          key: 'nori::norivideo2.5',
          type: 'video',
          displayName: '蓝喵电影 2.5',
          targetModelKey: 'kuaizi::doubao-seedance-2-5-260628',
          enabled: true,
          sortOrder: 0,
          retailMultiplier: 2,
        },
      ],
    })).rejects.toThrow(/不可用/)

    // 2. Saving renamed Wan 3.0 + custom nori::m_prime1 pointing to keyed TopenRouter succeeds
    //    (legacy retired provider entries in payload are ignored without error)
    const saved = await savePlatformServiceConfig({
      providers: [
        ...baseResp.providers,
        { id: 'huimengi', name: 'HuiMeng', apiKey: 'ignored' },
        { id: 'ailink', name: 'AILink', apiKey: 'ignored' },
        { id: 'openai', name: 'OpenAI', apiKey: 'ignored' },
      ],
      storage: validStorage,
      catalogRoutes: [
        {
          key: 'nori::wan3.0',
          type: 'video',
          displayName: '万相 3.0 旗舰版',
          targetModelKey: 'topenrouter::wan3.0-video',
          enabled: true,
          isDefault: true,
          sortOrder: 0,
          retailMultiplier: 2,
        },
        {
          key: 'nori::m_prime1',
          type: 'video',
          displayName: '万相 3.0 精修版',
          targetModelKey: 'topenrouter::wan3.0-video-prime',
          enabled: true,
          sortOrder: 1,
          retailMultiplier: 1.8,
        },
      ],
    })
    expect(saved.providers.map((p) => p.id)).toEqual(['openlux', 'kuaizi', 'topenrouter', 'ark', 'bopbop', 'bytestream'])

    // Frontend selectable list returns custom displayName & preserves underlying targetModelKey
    const viewer = { userId: 'customer-1' }
    const videoList = listSelectableModelsForViewer(saved, 'video', viewer)
    expect(videoList.map((m) => ({ key: m.modelKey, name: m.name, runtime: m.runtimeModelKey }))).toEqual([
      { key: 'nori::wan3.0', name: '万相 3.0 旗舰版', runtime: 'topenrouter::wan3.0-video' },
      { key: 'nori::m_prime1', name: '万相 3.0 精修版', runtime: 'topenrouter::wan3.0-video-prime' },
    ])
    expect(resolvePlatformDefaultModelKey(saved, 'video', viewer)).toBe('nori::wan3.0')
    expect(resolveModelKeyForViewer(saved, 'nori::m_prime1', 'video', viewer)).toMatchObject({
      allowed: true,
      modelKey: 'nori::m_prime1',
      runtimeModelKey: 'topenrouter::wan3.0-video-prime',
    })

    // Billing honors custom retailMultiplier (2.0x on TopenRouter 4.3折 = ¥2.58; 1.8x on Wan 3.0 Prime 5折 = ¥4.05)
    expect(calcUpstreamVideo('nori::wan3.0', '720p', 1, { duration: 5 })).toBeCloseTo(1.29, 8)
    expect(calcVideo('nori::wan3.0', '720p', 1, { duration: 5 })).toBeCloseTo(2.58, 8)
    expect(calcVideo('nori::m_prime1', '720p', 1, { duration: 5 })).toBeCloseTo(2.25 * 1.8, 8)

    // 3. Switching nori::wan3.0 from wan3.0-video -> wan3.0-video-prime immediately updates both runtime route AND price
    const switched = await savePlatformServiceConfig({
      providers: saved.providers,
      storage: saved.storage,
      catalogRoutes: saved.catalogRoutes.map((route) =>
        route.key === 'nori::wan3.0' ? { ...route, targetModelKey: 'topenrouter::wan3.0-video-prime' } : route),
    })
    const effective = resolveEffectiveRoute(switched, 'nori::wan3.0', viewer)
    expect(effective?.displayName).toBe('万相 3.0 旗舰版')
    expect(effective?.targetModelKey).toBe('topenrouter::wan3.0-video-prime')
    expect(calcUpstreamVideo('nori::wan3.0', '720p', 1, { duration: 5 })).toBeCloseTo(2.25, 8)
    expect(calcVideo('nori::wan3.0', '720p', 1, { duration: 5 })).toBeCloseTo(4.5, 8)

    // 4. Admin video pricing summary displays all resolution tiers (480P / 720P / 1080P)
    const wanSummary = buildRuntimeModelSummary({ provider: 'topenrouter', modelId: 'wan3.0-video', type: 'video' })
    expect(wanSummary?.upstreamPriceText).toContain('480P ¥0.645')
    expect(wanSummary?.upstreamPriceText).toContain('720P ¥1.29')
    expect(wanSummary?.upstreamPriceText).toContain('1080P ¥2.58')
    const retailSummary = formatRetailPriceFromSummary(wanSummary ?? undefined, 1)
    expect(retailSummary.retailCnyText).toContain('480P ¥0.645')
    expect(retailSummary.retailCnyText).toContain('720P ¥1.29')
    expect(retailSummary.retailCnyText).toContain('1080P ¥2.58')
  })

  it('materialize helpers stay deterministic on empty inputs', () => {
    const routes = materializeCatalogRoutes(undefined, [], [])
    expect(Array.isArray(routes)).toBe(true)
    const overrides = materializeCustomerRouteOverrides(undefined, routes, [])
    expect(overrides).toEqual({})
  })

  it('auto-backfills Seed 2.1 Pro & GPT Image 2-c into existing v2 configs, supports configurable multiplier/fixed pricing, and keeps Seed 2.1 Pro out of chat dropdowns', async () => {
    const prevArkKey = process.env.ARK_API_KEY
    process.env.ARK_API_KEY = 'ark-test-secret-key'
    resetOpenLuxPricingSnapshotCache()
    try {
      // Simulate an existing production services.prod.json before Seed 2.1 Pro & GPT Image 2 were added
      const existingV2Config = {
        llm: {
          providers: [
            { id: 'openlux', name: 'OpenLux API', apiKey: 'sk-olx-998877665544332211', openluxGroupStrategy: 'auto-cheapest' },
            { id: 'kuaizi', name: 'Kuaizi API', apiKey: 'sk-kz-998877665544332211' },
            { id: 'topenrouter', name: 'TopenRouter API', apiKey: 'sk-topen-998877665544332211' },
          ],
          catalogRoutes: [
            {
              key: 'nori::nori-gpt',
              type: 'llm',
              displayName: 'Qwen3.8-Max',
              targetModelKey: 'openlux::qwen3.8-max',
              enabled: true,
              isDefault: true,
              sortOrder: 0,
              pricingMode: 'multiplier',
              retailMultiplier: 1.2,
            },
            {
              key: 'nori::nori-image',
              type: 'image',
              displayName: 'GPT Image Sunburst Fast',
              targetModelKey: 'openlux::gpt-image-2.5-sunburst-c',
              enabled: true,
              isDefault: true,
              sortOrder: 0,
              pricingMode: 'fixed',
              fixedRetailPrice: { flatCny: 0.2 },
            },
          ],
        },
        storage: {
          type: 'tos',
          tos: {
            endpoint: 'https://tos-cn-beijing.volces.com',
            publicEndpoint: 'https://tos-cn-beijing.volces.com',
            region: 'cn-beijing',
            bucket: 'lanmiao-assets',
            accessKey: 'ak-test',
            secretKey: 'sk-test',
          },
        },
      }
      writeFileSync(process.env.NORI_SERVICE_CONFIG!, JSON.stringify(existingV2Config, null, 2))
      resetServiceConfigCache()

      const resp = getPlatformServiceConfigResponse()
      const seedRoute = resp.catalogRoutes.find((r) => r.key === 'nori::doubao-seed-2-1-pro')
      const img2Route = resp.catalogRoutes.find((r) => r.key === 'nori::nori-image-2')

      // 1) Auto-backfilled cleanly without breaking existing default/sortOrder
      expect(seedRoute).toMatchObject({
        key: 'nori::doubao-seed-2-1-pro',
        type: 'llm',
        targetModelKey: 'ark::doubao-seed-2-1-pro-260628',
        enabled: true,
        badge: '视频理解',
        pricingMode: 'multiplier',
        retailMultiplier: 1,
      })
      expect(img2Route).toMatchObject({
        key: 'nori::nori-image-2',
        type: 'image',
        targetModelKey: 'openlux::gpt-image-2-c',
        enabled: true,
        badge: '按次最省',
        pricingMode: 'multiplier',
        retailMultiplier: 1,
      })
      expect(resp.catalogRoutes.find((r) => r.key === 'nori::nori-gpt')?.isDefault).toBe(true)
      expect(resp.catalogRoutes.find((r) => r.key === 'nori::nori-image')?.isDefault).toBe(true)

      // 2) Chat LLM dropdowns NEVER expose Ark video-understanding-only models (customer OR internal!)
      //    while auto-backfilling OpenLux GPT-5.6 / GPT-6 routes cleanly
      const customerLlms = listSelectableModelsForViewer(resp, 'llm', { userId: 'cust-1' })
      expect(customerLlms.map((m) => m.modelKey)).toEqual([
        'nori::nori-gpt',
        'nori::gpt-5.6-luna',
        'nori::gpt-5.6-terra',
        'nori::gpt-5.6-sol',
        'nori::gpt-6-luna',
        'nori::gpt-6-sol',
        'nori::gpt-6.1-terra',
        'nori::gpt-6.1-sol',
        'nori::gpt-6.2-sol',
      ])
      expect(customerLlms.some((m) => m.modelKey === 'nori::doubao-seed-2-1-pro')).toBe(false)
      const internalViewerResp = { ...resp, internalModelViewUserIds: ['admin-debug'] }
      const internalLlms = listSelectableModelsForViewer(internalViewerResp, 'llm', { userId: 'admin-debug' })
      expect(internalLlms.some((m) => m.runtimeModelKey.startsWith('ark::'))).toBe(false)
      expect(listConfiguredSelectableModels(resp, 'llm').some((m) => m.runtimeModelKey.startsWith('ark::'))).toBe(false)
      expect(resolveModelKeyForViewer(resp, 'nori::doubao-seed-2-1-pro', 'llm', { userId: 'cust-1' }).allowed).toBe(false)

      // 3) Admin summary reports ¥8.10 / ¥40.50 upstream & supports saving custom multiplier and fixed pricing for Seed 2.1 Pro
      const seedSummary = buildRuntimeModelSummary({ provider: 'ark', modelId: 'doubao-seed-2-1-pro-260628', type: 'llm' })
      expect(seedSummary?.upstreamPriceText).toContain('8.1')
      expect(seedSummary?.upstreamPriceText).toContain('40.5')
      expect(seedSummary?.costOriginText).toBe('火山方舟官方价')

      // Save 1.5x multiplier on Seed 2.1 Pro (note saving with only 3 base providers still preserves ark)
      await savePlatformServiceConfig({
        providers: resp.providers.filter((p) => p.id !== 'ark'),
        storage: resp.storage,
        catalogRoutes: resp.catalogRoutes.map((route) =>
          route.key === 'nori::doubao-seed-2-1-pro'
            ? { ...route, pricingMode: 'multiplier', retailMultiplier: 1.5 }
            : route),
      })
      expect(calcUpstreamText('nori::doubao-seed-2-1-pro', 1_000_000, 1_000_000)).toBeCloseTo(48.6, 6)
      expect(calcText('nori::doubao-seed-2-1-pro', 1_000_000, 1_000_000)).toBeCloseTo(48.6 * 1.5, 6)
      expect(calcRetailText('nori::doubao-seed-2-1-pro', 1_000_000, 1_000_000, 1.0)).toBeCloseTo(72.9, 6)

      // Save fixed retail pricing (入 ¥10 / 出 ¥50) on Seed 2.1 Pro
      const savedFixed = await savePlatformServiceConfig({
        providers: resp.providers,
        storage: resp.storage,
        catalogRoutes: resp.catalogRoutes.map((route) =>
          route.key === 'nori::doubao-seed-2-1-pro'
            ? { ...route, pricingMode: 'fixed', fixedRetailPrice: { inputPerMillionCny: 10, outputPerMillionCny: 50 } }
            : route),
      })
      expect(calcText('nori::doubao-seed-2-1-pro', 1_000_000, 1_000_000)).toBeCloseTo(60, 6)
      const fixedPreview = formatRetailPriceFromSummary(
        seedSummary ?? undefined,
        1,
        'fixed',
        savedFixed.catalogRoutes.find((r) => r.key === 'nori::doubao-seed-2-1-pro')?.fixedRetailPrice,
      )
      expect(fixedPreview.retailCnyText).toBe('入 ¥10 / 出 ¥50')

      // 4) OpenLux gpt-image-2-c auto-cheapest sync picks Gpt-Image-1 (0.12 * 0.07353 * 6.68274 = ¥0.059)
      const syncRes = await syncOpenLuxPricingSnapshot({
        fetchImpl: (async (url: string | URL | Request) => {
          const u = String(url)
          if (u.endsWith('/api/status')) {
            return new Response(JSON.stringify({ success: true, data: { usd_exchange_rate: 6.68274 } }), { status: 200 })
          }
          return new Response(JSON.stringify({
            success: true,
            group_ratio: { 'Gpt-Image-1': 0.07353, 'Gpt-Image-2': 0.09192, 'Gpt-Image-3': 0.13787 },
            data: [
              {
                model_name: 'gpt-image-2-c',
                quota_type: 1,
                model_price: 0.12,
                model_ratio: 0,
                completion_ratio: 0,
                enable_groups: ['Gpt-Image-3', 'Gpt-Image-1', 'Gpt-Image-2'],
                available: true,
              },
            ],
          }), { status: 200 })
        }) as unknown as typeof fetch,
      })
      expect(syncRes.ok).toBe(true)
      expect(syncRes.snapshot?.models['gpt-image-2-c']).toMatchObject({
        resolvedGroup: 'Gpt-Image-1',
        flatCny: 0.059,
      })
      expect(calcImage('nori::nori-image-2', 1)).toBeCloseTo(0.059, 4)
    } finally {
      resetOpenLuxPricingSnapshotCache()
      if (prevArkKey === undefined) delete process.env.ARK_API_KEY
      else process.env.ARK_API_KEY = prevArkKey
    }
  })

  it('displays per-request unit labels (条 / 按条 / 积分/条) and non-scaled retail pricing for happywan-fixed-nv', async () => {
    writeFileSync(process.env.NORI_SERVICE_CONFIG!, JSON.stringify({
      llm: {
        providers: [
          { id: 'bopbop', name: 'BopBop', apiKey: 'sk-bop-test-123456' },
        ],
      },
      storage: {
        type: 'tos',
        tos: {
          endpoint: 'https://tos-cn-beijing.volces.com',
          publicEndpoint: 'https://tos-cn-beijing.volces.com',
          region: 'cn-beijing',
          bucket: 'lanmiao-assets',
          accessKey: 'ak-test',
          secretKey: 'sk-test',
        },
      },
    }))
    resetServiceConfigCache()
    const baseResp = getPlatformServiceConfigResponse()

    await savePlatformServiceConfig({
      providers: baseResp.providers,
      storage: baseResp.storage,
      catalogRoutes: [
        {
          key: 'nori::happywan',
          type: 'video',
          displayName: 'HappyWan 全能',
          targetModelKey: 'bopbop::happywan',
          enabled: true,
          sortOrder: 0,
          retailMultiplier: 1.5,
        },
        {
          key: 'nori::happywan-fixed-nv',
          type: 'video',
          displayName: 'HappyWan 仅文生按条',
          badge: '按条',
          targetModelKey: 'bopbop::happywan-fixed-nv',
          enabled: true,
          sortOrder: 1,
          retailMultiplier: 1.5,
        },
      ],
    })

    // Wholesale & retail pricing for per-request model is invariant to duration (4s vs 45s)
    expect(calcUpstreamVideo('nori::happywan-fixed-nv', '480p', 1, { duration: 4 })).toBeCloseTo(5.5, 8)
    expect(calcUpstreamVideo('nori::happywan-fixed-nv', '480p', 1, { duration: 45 })).toBeCloseTo(5.5, 8)
    expect(calcVideo('nori::happywan-fixed-nv', '480p', 1, { duration: 4 })).toBeCloseTo(8.25, 8)
    expect(calcVideo('nori::happywan-fixed-nv', '480p', 1, { duration: 45 })).toBeCloseTo(8.25, 8)

    // Summary displays '条' / '(按条)' / '积分/条' instead of '5s 480P' / '积分/5s'
    const fixedSummary = buildRuntimeModelSummary({ provider: 'bopbop', modelId: 'happywan-fixed-nv', type: 'video' })
    expect(fixedSummary).toMatchObject({
      sampleUnit: '条',
      sampleUpstreamCny: 5.5,
      videoBillingUnit: 'request',
      upstreamPriceText: '480P ¥5.50 / 720P ¥10 / 1080P ¥16.7 (按条)',
      costOriginText: 'BopBop 官网直连价',
    })
    expect(formatRetailPriceFromSummary(fixedSummary ?? undefined, 1.5)).toMatchObject({
      retailCnyText: '480P ¥8.25 / 720P ¥15 / 1080P ¥25.05 (按条)',
      retailPointsText: '825 / 1500 / 2505 积分/条',
    })
    expect(formatRetailPriceFromSummary({ ...fixedSummary!, videoTierSamples: undefined }, 1.5)).toMatchObject({
      retailCnyText: '¥8.25/条',
      retailPointsText: '825 积分/条',
    })

    // Per-second HappyWan keeps 5s sample display
    const perSecondSummary = buildRuntimeModelSummary({ provider: 'bopbop', modelId: 'happywan', type: 'video' })
    expect(perSecondSummary?.sampleUnit).toBe('5s 480P')
    expect(perSecondSummary?.sampleUpstreamCny).toBeCloseTo(0.8, 8)
    expect(perSecondSummary?.upstreamPriceText).toBe('480P ¥0.80 / 720P ¥1.45 / 1080P ¥2.60 (5s)')
  })
})
