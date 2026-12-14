import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const persistHealthMock = vi.hoisted(() => vi.fn(async () => ({})))
const recordUsageMock = vi.hoisted(() => vi.fn(async () => ({})))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    serviceHealthCheck: {
      create: persistHealthMock,
      findMany: vi.fn(async () => []),
    },
  },
}))

vi.mock('@/lib/platform-services/usage', () => ({
  recordServiceUsage: recordUsageMock,
}))

vi.mock('@/lib/storage', () => ({
  deleteObject: vi.fn(),
  getObjectBuffer: vi.fn(),
  getSignedObjectUrl: vi.fn(),
  resetStorageProvider: vi.fn(),
  uploadObject: vi.fn(),
}))

import { resetServiceConfigCache } from '@/lib/service-config'
import {
  environmentProviderKey,
  getPlatformServiceConfigResponse,
  savePlatformServiceConfig,
} from '@/lib/platform-services/config'
import { discoverProviderTextModels } from '@/lib/platform-services/discovery'
import { probeProviderHealth } from '@/lib/platform-services/health'
import {
  listSelectableModelsForViewer,
  resolveModelKeyForViewer,
} from '@/lib/platform-services/model-selection'

describe('bopbop platform-services config, discovery, health, and model selection', () => {
  let tempDir = ''
  let prevServicesFile: string | undefined
  let prevBopbopKey: string | undefined

  beforeEach(() => {
    prevServicesFile = process.env.NORI_SERVICE_CONFIG
    prevBopbopKey = process.env.BOPBOP_API_KEY
    delete process.env.BOPBOP_API_KEY
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'nori-bopbop-svc-'))
    process.env.NORI_SERVICE_CONFIG = path.join(tempDir, 'services.test.json')
    resetServiceConfigCache()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    resetServiceConfigCache()
    if (prevServicesFile === undefined) delete process.env.NORI_SERVICE_CONFIG
    else process.env.NORI_SERVICE_CONFIG = prevServicesFile
    if (prevBopbopKey === undefined) delete process.env.BOPBOP_API_KEY
    else process.env.BOPBOP_API_KEY = prevBopbopKey
    if (tempDir) rmSync(tempDir, { recursive: true, force: true })
  })

  it('registers bopbop defaults, env key fallback, and preserves bopbop when base-3 providers are saved', async () => {
    writeFileSync(process.env.NORI_SERVICE_CONFIG!, JSON.stringify({
      llm: {
        providers: [
          { id: 'openlux', name: 'OpenLux', apiKey: 'sk-olx-test-123456' },
          { id: 'kuaizi', name: 'Kuaizi', apiKey: 'sk-kz-test-123456' },
          { id: 'topenrouter', name: 'TopenRouter', apiKey: 'sk-topen-test-123456' },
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

    const initial = getPlatformServiceConfigResponse()
    const bopbopInitial = initial.providers.find((p) => p.id === 'bopbop')
    expect(bopbopInitial).toEqual({
      id: 'bopbop',
      name: 'BopBop API',
      baseUrl: 'https://bopbop.tv',
      hasApiKey: false,
    })
    expect(initial.models.filter((m) => m.provider === 'bopbop').map((m) => m.modelId).sort()).toEqual([
      'gpt-image-2.5',
      'gpt-image-2.5-sunburst',
      'happywan',
      'happywan-fixed-nv',
      'happywan-nv',
      'seedance2.0',
      'seedance2.0-fast',
      'seedance2.0-mini',
      'seedance2.5',
      'seedance2.5-flash',
    ])

    // Without API key, enabling a catalogRoute pointing to bopbop fails closed
    await expect(savePlatformServiceConfig({
      providers: initial.providers.filter((p) => ['openlux', 'kuaizi', 'topenrouter'].includes(p.id)),
      storage: initial.storage,
      catalogRoutes: [
        {
          key: 'nori::seedance2.5-flash',
          type: 'video',
          displayName: 'Seedance 2.5 Flash',
          targetModelKey: 'bopbop::seedance2.5-flash',
          enabled: true,
          sortOrder: 0,
        },
      ],
    })).rejects.toThrow(/API Key/)

    // BOPBOP_API_KEY env fallback activates bopbop without storing secret in config
    process.env.BOPBOP_API_KEY = 'bopbop-env-test-secret'
    expect(environmentProviderKey('bopbop')).toBe('bopbop-env-test-secret')

    const saved = await savePlatformServiceConfig({
      providers: [
        { id: 'openlux', name: 'OpenLux API', apiKey: 'sk-olx-test-123456' },
        { id: 'kuaizi', name: 'Kuaizi API', apiKey: 'sk-kz-test-123456' },
        { id: 'topenrouter', name: 'TopenRouter API', apiKey: 'sk-topen-test-123456' },
      ],
      storage: initial.storage,
      internalModelViewUserIds: ['internal-ops'],
      catalogRoutes: [
        {
          key: 'nori::seedance2.5-flash',
          type: 'video',
          displayName: 'Seedance 2.5 Flash',
          targetModelKey: 'bopbop::seedance2.5-flash',
          enabled: true,
          isDefault: true,
          sortOrder: 0,
          retailMultiplier: 1.5,
        },
        {
          key: 'nori::nori-image-pro',
          type: 'image',
          displayName: 'GPT Image 2.5 Sunburst',
          targetModelKey: 'bopbop::gpt-image-2.5-sunburst',
          enabled: true,
          isDefault: true,
          sortOrder: 0,
        },
      ],
    })

    expect(saved.providers.find((p) => p.id === 'bopbop')).toMatchObject({
      id: 'bopbop',
      baseUrl: 'https://bopbop.tv',
      hasApiKey: true,
    })

    // Internal viewer sees all 10 bopbop models directly
    const internalVideos = listSelectableModelsForViewer(saved, 'video', { userId: 'internal-ops' })
      .filter((m) => m.modelKey.startsWith('bopbop::'))
    expect(internalVideos.map((m) => m.modelKey).sort()).toEqual([
      'bopbop::happywan',
      'bopbop::happywan-fixed-nv',
      'bopbop::happywan-nv',
      'bopbop::seedance2.0',
      'bopbop::seedance2.0-fast',
      'bopbop::seedance2.0-mini',
      'bopbop::seedance2.5',
      'bopbop::seedance2.5-flash',
    ])
    expect(internalVideos.find((m) => m.modelKey === 'bopbop::happywan')?.name).toBe('BopBop · HappyWan 全能')
    expect(internalVideos.find((m) => m.modelKey === 'bopbop::happywan-nv')?.name).toBe('BopBop · HappyWan 仅文生')
    expect(internalVideos.find((m) => m.modelKey === 'bopbop::happywan-fixed-nv')?.name).toBe('BopBop · HappyWan 仅文生按条')
    expect(resolveModelKeyForViewer(saved, 'bopbop::happywan', 'video', { userId: 'internal-ops' })).toEqual({
      allowed: true,
      modelKey: 'bopbop::happywan',
      runtimeModelKey: 'bopbop::happywan',
    })
    const internalImages = listSelectableModelsForViewer(saved, 'image', { userId: 'internal-ops' })
      .filter((m) => m.modelKey.startsWith('bopbop::'))
    expect(internalImages.map((m) => m.modelKey).sort()).toEqual([
      'bopbop::gpt-image-2.5',
      'bopbop::gpt-image-2.5-sunburst',
    ])

    // Backfilled HappyWan customer routes exist in catalogRoutes with enabled: false by default
    expect(saved.catalogRoutes.find((r) => r.key === 'nori::happywan')).toMatchObject({
      key: 'nori::happywan',
      type: 'video',
      displayName: 'HappyWan 全能',
      targetModelKey: 'bopbop::happywan',
      enabled: false,
      pricingMode: 'multiplier',
      retailMultiplier: 1,
    })
    expect(saved.catalogRoutes.find((r) => r.key === 'nori::happywan-nv')).toMatchObject({
      key: 'nori::happywan-nv',
      type: 'video',
      displayName: 'HappyWan 仅文生',
      targetModelKey: 'bopbop::happywan-nv',
      enabled: false,
      pricingMode: 'multiplier',
      retailMultiplier: 1,
    })
    expect(saved.catalogRoutes.find((r) => r.key === 'nori::happywan-fixed-nv')).toMatchObject({
      key: 'nori::happywan-fixed-nv',
      type: 'video',
      displayName: 'HappyWan 仅文生按条',
      targetModelKey: 'bopbop::happywan-fixed-nv',
      enabled: false,
      badge: '按条',
      pricingMode: 'multiplier',
      retailMultiplier: 1,
    })

    // Customer viewer sees enabled catalogRoutes backed by bopbop (disabled HappyWan routes stay hidden)
    expect(listSelectableModelsForViewer(saved, 'video', { userId: 'cust-1' })).toEqual([
      expect.objectContaining({
        modelKey: 'nori::seedance2.5-flash',
        name: 'Seedance 2.5 Flash',
        runtimeModelKey: 'bopbop::seedance2.5-flash',
      }),
    ])
    expect(resolveModelKeyForViewer(saved, 'nori::happywan', 'video', { userId: 'cust-1' }).allowed).toBe(false)
    expect(resolveModelKeyForViewer(saved, 'nori::happywan-fixed-nv', 'video', { userId: 'cust-1' }).allowed).toBe(false)
    expect(resolveModelKeyForViewer(saved, 'nori::nori-image-pro', 'image', { userId: 'cust-1' })).toEqual({
      allowed: true,
      modelKey: 'nori::nori-image-pro',
      runtimeModelKey: 'bopbop::gpt-image-2.5-sunburst',
    })

    // Admin enables HappyWan routes with explicit retailMultiplier -> visible to customers
    const withHappywanEnabled = await savePlatformServiceConfig({
      providers: saved.providers,
      storage: saved.storage,
      internalModelViewUserIds: saved.internalModelViewUserIds,
      catalogRoutes: saved.catalogRoutes.map((route) => (
        route.key === 'nori::happywan-fixed-nv'
          ? { ...route, enabled: true, retailMultiplier: 1.5 }
          : route
      )),
    })
    expect(listSelectableModelsForViewer(withHappywanEnabled, 'video', { userId: 'cust-1' })).toContainEqual(
      expect.objectContaining({
        modelKey: 'nori::happywan-fixed-nv',
        name: 'HappyWan 仅文生按条',
        badge: '按条',
        retailMultiplier: 1.5,
        runtimeModelKey: 'bopbop::happywan-fixed-nv',
      }),
    )
    expect(resolveModelKeyForViewer(withHappywanEnabled, 'nori::happywan-fixed-nv', 'video', { userId: 'cust-1' })).toEqual({
      allowed: true,
      modelKey: 'nori::happywan-fixed-nv',
      runtimeModelKey: 'bopbop::happywan-fixed-nv',
    })
  })

  it('discovers all 10 bopbop models without hitting paid endpoints and probes GET /v1/models for health', async () => {
    writeFileSync(process.env.NORI_SERVICE_CONFIG!, JSON.stringify({
      llm: {
        providers: [
          { id: 'bopbop', name: 'BopBop API', apiKey: 'bopbop-probe-test-key' },
        ],
      },
    }))
    resetServiceConfigCache()

    const discovered = await discoverProviderTextModels('bopbop')
    expect(discovered.providerId).toBe('bopbop')
    expect(discovered.availableCount).toBe(10)
    expect(discovered.models.filter((m) => m.type === 'image')).toHaveLength(2)
    expect(discovered.models.filter((m) => m.type === 'video')).toHaveLength(8)

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      object: 'list',
      data: [{ id: 'seedance2.5' }, { id: 'seedance2.5-flash' }, { id: 'gpt-image-2.5-sunburst' }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const health = await probeProviderHealth('bopbop', 'admin-1')
    const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit] | undefined
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(call?.[0]).toBe('https://bopbop.tv/v1/models')
    expect(call?.[1].method).toBeUndefined()
    expect(call?.[1].headers).toEqual({ Authorization: 'Bearer bopbop-probe-test-key' })
    expect(health).toMatchObject({
      targetId: 'bopbop',
      status: 'healthy',
      message: '连接正常，发现 3 个模型',
    })
    expect(persistHealthMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        targetType: 'provider',
        targetId: 'bopbop',
        status: 'healthy',
        details: expect.objectContaining({ probe: 'models', modelCount: 3 }),
      }),
    })
    expect(recordUsageMock).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'bopbop',
      operation: 'health-check',
      status: 'success',
    }))
  })

  it('reports unhealthy when bopbop API key is missing without making external network calls', async () => {
    writeFileSync(process.env.NORI_SERVICE_CONFIG!, JSON.stringify({ llm: { providers: [] } }))
    resetServiceConfigCache()

    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const health = await probeProviderHealth('bopbop', 'admin-1')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(health).toMatchObject({
      targetId: 'bopbop',
      status: 'unhealthy',
    })
    expect(recordUsageMock).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'bopbop',
      status: 'failed',
      errorCode: 'API_KEY_MISSING',
    }))
  })
})
