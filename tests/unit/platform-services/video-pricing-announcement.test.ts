import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetServiceConfigCache } from '@/lib/service-config'
import {
  getPlatformServiceConfigResponse,
  savePlatformServiceConfig,
  type PlatformServiceConfigResponse,
} from '@/lib/platform-services/config'
import { buildVideoPricingAnnouncement } from '@/lib/platform-services/video-pricing-announcement'

function makeTestConfig(overrides: Partial<PlatformServiceConfigResponse> = {}): PlatformServiceConfigResponse {
  return {
    sourceFile: 'memory://test',
    updatedAt: '2026-12-06T06:00:00.000Z',
    providers: [
      { id: 'openlux', name: 'OpenLux API', hasApiKey: true },
      { id: 'kuaizi', name: 'Kuaizi API', hasApiKey: true },
      { id: 'topenrouter', name: 'TopenRouter API', hasApiKey: true },
      { id: 'bopbop', name: 'BopBop API', hasApiKey: true },
      { id: 'ark', name: '火山方舟 Ark', hasApiKey: true },
    ],
    models: [
      { provider: 'bopbop', modelId: 'seedance2.5', type: 'video', name: 'Seedance 2.5' },
      { provider: 'bopbop', modelId: 'seedance2.5-flash', type: 'video', name: 'Seedance 2.5 Flash' },
      { provider: 'bopbop', modelId: 'seedance2.0', type: 'video', name: 'Seedance 2.0' },
      { provider: 'bopbop', modelId: 'happywan', type: 'video', name: 'HappyWan 全能' },
      { provider: 'bopbop', modelId: 'happywan-nv', type: 'video', name: 'HappyWan 仅文生' },
      { provider: 'bopbop', modelId: 'happywan-fixed-nv', type: 'video', name: 'HappyWan 仅文生按条' },
      { provider: 'topenrouter', modelId: 'wan3.0-video', type: 'video', name: 'Wan 3.0' },
      { provider: 'topenrouter', modelId: 'wan3.0-video-prime', type: 'video', name: 'Wan 3.0 Prime' },
      { provider: 'kuaizi', modelId: 'doubao-seedance-2-5-260628', type: 'video', name: 'Seedance 2.5' },
      { provider: 'openlux', modelId: 'qwen3.8-max', type: 'llm', name: 'Qwen 3.8 Max' },
    ],
    defaultModels: {},
    catalogRoutes: [],
    customerRouteOverrides: {},
    businessModels: [],
    modelRouting: {} as PlatformServiceConfigResponse['modelRouting'],
    modelEnabled: {},
    internalModelViewUserIds: ['mgr-internal'],
    customerVisibleModels: {},
    customerModelOverrides: {},
    customerModelRoutingOverrides: {},
    teamModelMappings: {},
    agentModels: {},
    canvasAgentModelCatalog: { defaultModelKey: null, models: [] },
    storage: {
      type: 'tos',
      endpoint: 'https://tos-cn-beijing.volces.com',
      publicEndpoint: 'https://tos-cn-beijing.volces.com',
      region: 'cn-beijing',
      bucket: 'test-bucket',
      forcePathStyle: false,
      hasAccessKey: true,
      hasSecretKey: true,
      cdnDomain: '',
      cdnAuthType: 'none',
      hasCdnAuthKey: false,
    },
    ...overrides,
  }
}

describe('buildVideoPricingAnnouncement', () => {
  let tempDir = ''
  let prevServicesFile: string | undefined

  beforeEach(() => {
    prevServicesFile = process.env.NORI_SERVICE_CONFIG
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'nori-vpa-'))
    process.env.NORI_SERVICE_CONFIG = path.join(tempDir, 'services.test.json')
    resetServiceConfigCache()
  })

  afterEach(() => {
    resetServiceConfigCache()
    if (prevServicesFile === undefined) delete process.env.NORI_SERVICE_CONFIG
    else process.env.NORI_SERVICE_CONFIG = prevServicesFile
    if (tempDir) rmSync(tempDir, { recursive: true, force: true })
  })

  it('reads live Admin catalogRoutes, filters enabled video routes in sortOrder, computes dynamic per-second retail prices, and hides upstream keys', async () => {
    writeFileSync(process.env.NORI_SERVICE_CONFIG!, JSON.stringify({
      llm: {
        providers: [
          { id: 'openlux', name: 'OpenLux', apiKey: 'sk-olx-test-123456' },
          { id: 'topenrouter', name: 'TopenRouter', apiKey: 'sk-topen-test-123456', officialDiscountRate: 0.43 },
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
    const base = getPlatformServiceConfigResponse()

    await savePlatformServiceConfig({
      providers: base.providers,
      storage: base.storage,
      catalogRoutes: [
        {
          key: 'nori::nori-gpt',
          type: 'llm',
          displayName: 'Qwen 3.8 Max',
          targetModelKey: 'openlux::qwen3.8-max',
          enabled: true,
          isDefault: true,
          sortOrder: 0,
        },
        {
          key: 'nori::wan3.0',
          type: 'video',
          displayName: '万相 3.0',
          description: '音画同步推荐档位',
          badge: '推荐',
          targetModelKey: 'topenrouter::wan3.0-video',
          enabled: true,
          isDefault: true,
          sortOrder: 2,
          retailMultiplier: 2,
        },
        {
          key: 'nori::seedance2.5-flash',
          type: 'video',
          displayName: 'Seedance 2.5 Flash',
          description: '高性价比快速生成',
          badge: '特惠',
          targetModelKey: 'bopbop::seedance2.5-flash',
          enabled: true,
          sortOrder: 0,
          retailMultiplier: 1.5,
        },
        {
          key: 'nori::norivideo2.5',
          type: 'video',
          displayName: 'Seedance 2.5 旗舰版',
          targetModelKey: 'bopbop::seedance2.5',
          enabled: true,
          sortOrder: 1,
          retailMultiplier: 1,
        },
        {
          key: 'nori::seedance2.0',
          type: 'video',
          displayName: 'Seedance 2.0 (已关闭)',
          targetModelKey: 'bopbop::seedance2.0',
          enabled: false,
          sortOrder: 3,
          retailMultiplier: 1,
        },
      ],
    })

    const result = buildVideoPricingAnnouncement({ viewer: { userId: 'customer-1' }, discountRate: 1.0 })
    expect(result.unit).toBe('元/秒')
    expect(result.isTeamMapped).toBe(false)
    expect(result.columns).toEqual(['480p', '720p', '1080p', '4k'])

    // Sorted by sortOrder ascending, excluding LLM routes and disabled video routes
    expect(result.models.map((m) => m.key)).toEqual([
      'nori::seedance2.5-flash',
      'nori::norivideo2.5',
      'nori::wan3.0',
    ])

    // bopbop::seedance2.5-flash (5s: 480p=1.05, 720p=1.55) * 1.5 / 5
    expect(result.models[0]).toMatchObject({
      key: 'nori::seedance2.5-flash',
      displayName: 'Seedance 2.5 Flash',
      badge: '特惠',
      description: '高性价比快速生成',
      isDefault: false,
      pricesPerSecond: {
        '480p': 0.315,
        '720p': 0.465,
        '1080p': null,
        '4k': null,
      },
    })

    // bopbop::seedance2.5 (5s: 480p=1.55, 720p=2.30, 1080p=4.15, 4k=9.45) * 1.0 / 5
    expect(result.models[1]).toMatchObject({
      key: 'nori::norivideo2.5',
      displayName: 'Seedance 2.5 旗舰版',
      isDefault: false,
      pricesPerSecond: {
        '480p': 0.31,
        '720p': 0.46,
        '1080p': 0.83,
        '4k': 1.89,
      },
    })

    // topenrouter::wan3.0-video (5s: 480p=0.645, 720p=1.29, 1080p=2.58) * 2.0 / 5
    expect(result.models[2]).toMatchObject({
      key: 'nori::wan3.0',
      displayName: '万相 3.0',
      badge: '推荐',
      description: '音画同步推荐档位',
      isDefault: true,
      pricesPerSecond: {
        '480p': 0.258,
        '720p': 0.516,
        '1080p': 1.032,
        '4k': null,
      },
    })

    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('bopbop')
    expect(serialized).not.toContain('topenrouter')
    expect(serialized).not.toContain('kuaizi')
    expect(serialized).not.toContain('openlux')
    expect(serialized).not.toContain('targetModelKey')
    expect(serialized).not.toContain('retailMultiplier')
  })

  it('omits 4k column when no enabled video route supports 4k and applies anti-inversion floor', () => {
    const config = makeTestConfig({
      catalogRoutes: [
        {
          key: 'nori::wan3.0',
          type: 'video',
          displayName: 'Wan 3.0 标准版',
          targetModelKey: 'topenrouter::wan3.0-video',
          enabled: true,
          isDefault: true,
          sortOrder: 0,
          retailMultiplier: 0.4, // below 1.0x -> anti-inversion floor clamps to 1.0x
        },
        {
          key: 'nori::seedance2.5-flash',
          type: 'video',
          displayName: 'Seedance 2.5 Flash',
          targetModelKey: 'bopbop::seedance2.5-flash',
          enabled: true,
          sortOrder: 1,
          retailMultiplier: 1,
        },
      ],
    })

    const result = buildVideoPricingAnnouncement({ config, discountRate: 1.0 })
    expect(result.columns).toEqual(['480p', '720p', '1080p'])
    expect(Object.keys(result.models[0].pricesPerSecond)).toEqual(['480p', '720p', '1080p'])
    expect(result.models[0].pricesPerSecond).toEqual({
      '480p': 0.129,
      '720p': 0.258,
      '1080p': 0.516,
    })
    expect(result.models[1].pricesPerSecond).toEqual({
      '480p': 0.21,
      '720p': 0.31,
      '1080p': null,
    })
  })

  it('computes token-metered video routes with officialDiscountRate from config', () => {
    const config = makeTestConfig({
      providers: [
        { id: 'kuaizi', name: 'Kuaizi API', hasApiKey: true, officialDiscountRate: 0.5 },
      ],
      catalogRoutes: [
        {
          key: 'nori::norivideo2.5',
          type: 'video',
          displayName: 'Seedance 2.5',
          targetModelKey: 'kuaizi::doubao-seedance-2-5-260628',
          enabled: true,
          sortOrder: 0,
          retailMultiplier: 1.2,
        },
      ],
    })

    const result = buildVideoPricingAnnouncement({ config, discountRate: 1.0 })
    expect(result.columns).toEqual(['480p', '720p', '1080p'])
    // 5s 16:9 720p = 108,000 tokens; official 70 * 0.5 * 1.2 = 42 CNY/1M -> 0.108 * 42 / 5 = 0.9072
    expect(result.models[0].pricesPerSecond['720p']).toBeCloseTo(0.9072, 4)
    expect(result.models[0].pricesPerSecond['480p']).toBeGreaterThan(0)
    expect(result.models[0].pricesPerSecond['1080p']).toBeGreaterThan(result.models[0].pricesPerSecond['720p']!)
  })

  it('isolates white-label subaccounts with active teamModelMappings without leaking global upstream routes', () => {
    const config = makeTestConfig({
      catalogRoutes: [
        {
          key: 'nori::wan3.0',
          type: 'video',
          displayName: '全局 Wan 3.0',
          targetModelKey: 'topenrouter::wan3.0-video',
          enabled: true,
          sortOrder: 0,
          retailMultiplier: 1.5,
        },
        {
          key: 'nori::norivideo2.5',
          type: 'video',
          displayName: '全局 Seedance 2.5',
          targetModelKey: 'bopbop::seedance2.5',
          enabled: true,
          sortOrder: 1,
          retailMultiplier: 1,
        },
      ],
      teamModelMappings: {
        'mgr-internal': {
          enabled: true,
          entries: [
            {
              aliasId: 'm_studio_pro',
              type: 'video',
              displayName: '团队专属旗舰视频',
              targetModelKey: 'nori::wan3.0',
              enabled: true,
              sortOrder: 0,
            },
            {
              aliasId: 'm_studio_4k',
              type: 'video',
              displayName: '团队超清直连版',
              targetModelKey: 'bopbop::seedance2.5',
              enabled: true,
              sortOrder: 1,
            },
            {
              aliasId: 'm_studio_hidden',
              type: 'video',
              displayName: '已停用团队通道',
              targetModelKey: 'bopbop::seedance2.0',
              enabled: false,
              sortOrder: 2,
            },
          ],
          subaccountOverrides: {
            'sub-vip': {
              m_studio_pro: { displayName: 'VIP 专属视频引擎' },
              m_studio_4k: { enabled: false },
            },
          },
          updatedAt: null,
          updatedBy: 'mgr-internal',
        },
      },
    })

    const subNormal = buildVideoPricingAnnouncement({
      config,
      viewer: { userId: 'mgr-internal', actorId: 'sub-1', workspaceOwnerId: 'mgr-internal' },
    })
    expect(subNormal.isTeamMapped).toBe(true)
    expect(subNormal.columns).toEqual(['480p', '720p', '1080p', '4k'])
    expect(subNormal.models.map((m) => ({ key: m.key, name: m.displayName }))).toEqual([
      { key: 'team::m_studio_pro', name: '团队专属旗舰视频' },
      { key: 'team::m_studio_4k', name: '团队超清直连版' },
    ])
    // Inherits nori::wan3.0's 1.5x retailMultiplier
    expect(subNormal.models[0].pricesPerSecond['720p']).toBeCloseTo(0.258 * 1.5, 4)
    expect(JSON.stringify(subNormal)).not.toContain('bopbop')
    expect(JSON.stringify(subNormal)).not.toContain('topenrouter')
    expect(JSON.stringify(subNormal)).not.toContain('全局')

    // Per-subaccount override hides m_studio_4k -> drops 4k column cleanly
    const subVip = buildVideoPricingAnnouncement({
      config,
      viewer: { userId: 'mgr-internal', actorId: 'sub-vip', workspaceOwnerId: 'mgr-internal' },
    })
    expect(subVip.isTeamMapped).toBe(true)
    expect(subVip.columns).toEqual(['480p', '720p', '1080p'])
    expect(subVip.models.map((m) => ({ key: m.key, name: m.displayName }))).toEqual([
      { key: 'team::m_studio_pro', name: 'VIP 专属视频引擎' },
    ])

    // Workspace manager still sees global catalogRoutes
    const manager = buildVideoPricingAnnouncement({
      config,
      viewer: { userId: 'mgr-internal', actorId: 'mgr-internal', workspaceOwnerId: 'mgr-internal' },
    })
    expect(manager.isTeamMapped).toBe(false)
    expect(manager.models.map((m) => m.key)).toEqual(['nori::wan3.0', 'nori::norivideo2.5'])
  })

  it('respects customerRouteOverrides for a specific viewer', () => {
    const config = makeTestConfig({
      catalogRoutes: [
        {
          key: 'nori::norivideo2.5',
          type: 'video',
          displayName: 'Seedance 2.5',
          targetModelKey: 'bopbop::seedance2.5',
          enabled: false,
          sortOrder: 0,
          retailMultiplier: 1.5,
        },
      ],
      customerRouteOverrides: {
        'cust-vip': {
          'nori::norivideo2.5': {
            enabled: true,
            displayName: 'VIP Seedance 2.5',
            targetModelKey: 'bopbop::seedance2.5',
          },
        },
      },
    })

    const regular = buildVideoPricingAnnouncement({ config, viewer: { userId: 'cust-normal' } })
    expect(regular.models).toEqual([])

    const vip = buildVideoPricingAnnouncement({ config, viewer: { userId: 'cust-vip' } })
    expect(vip.models).toHaveLength(1)
    expect(vip.models[0]).toMatchObject({
      key: 'nori::norivideo2.5',
      displayName: 'VIP Seedance 2.5',
      pricesPerSecond: {
        '480p': 0.465,
        '720p': 0.69,
        '1080p': 1.245,
        '4k': 2.835,
      },
    })
  })

  it('publishes per-second rates for happywan/happywan-nv and non-divided per-request rates with billingUnit=request for happywan-fixed-nv', () => {
    const config = makeTestConfig({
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
          key: 'nori::happywan-nv',
          type: 'video',
          displayName: 'HappyWan 仅文生',
          targetModelKey: 'bopbop::happywan-nv',
          enabled: true,
          sortOrder: 1,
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
          retailMultiplier: 1.5,
        },
      ],
    })

    const result = buildVideoPricingAnnouncement({ config, discountRate: 1.0 })
    expect(result.columns).toEqual(['480p', '720p', '1080p'])
    expect(result.models).toHaveLength(3)

    // Per-second models divide 5s base by 5 -> exact per-second rate
    expect(result.models[0].billingUnit).toBeUndefined()
    expect(result.models[0].pricesPerSecond).toEqual({
      '480p': 0.24,
      '720p': 0.435,
      '1080p': 0.78,
    })
    expect(result.models[1].billingUnit).toBeUndefined()
    expect(result.models[1].pricesPerSecond).toEqual({
      '480p': 0.144,
      '720p': 0.264,
      '1080p': 0.444,
    })

    // Per-request model must NOT divide by 5 (5.5 * 1.5 = 8.25, NOT 1.65)
    expect(result.models[2]).toMatchObject({
      key: 'nori::happywan-fixed-nv',
      displayName: 'HappyWan 仅文生按条',
      badge: '按条',
      billingUnit: 'request',
      pricesPerSecond: {
        '480p': 8.25,
        '720p': 15,
        '1080p': 25.05,
      },
    })

    // White-label team mapping pointing to happywan-fixed-nv also inherits billingUnit='request' and full flat rate
    const teamConfig = makeTestConfig({
      catalogRoutes: config.catalogRoutes,
      teamModelMappings: {
        'mgr-internal': {
          enabled: true,
          entries: [
            {
              aliasId: 'm_hw_fixed',
              type: 'video',
              displayName: '团队按条极速版',
              targetModelKey: 'nori::happywan-fixed-nv',
              enabled: true,
              sortOrder: 0,
            },
          ],
          subaccountOverrides: {},
          updatedAt: null,
          updatedBy: 'mgr-internal',
        },
      },
    })
    const teamResult = buildVideoPricingAnnouncement({
      config: teamConfig,
      viewer: { userId: 'mgr-internal', actorId: 'sub-1', workspaceOwnerId: 'mgr-internal' },
    })
    expect(teamResult.isTeamMapped).toBe(true)
    expect(teamResult.models).toEqual([
      {
        key: 'team::m_hw_fixed',
        displayName: '团队按条极速版',
        isDefault: false,
        billingUnit: 'request',
        pricesPerSecond: {
          '480p': 8.25,
          '720p': 15,
          '1080p': 25.05,
        },
      },
    ])
    expect(JSON.stringify(teamResult)).not.toContain('bopbop')
    expect(JSON.stringify(teamResult)).not.toContain('happywan-fixed-nv')
  })
})
