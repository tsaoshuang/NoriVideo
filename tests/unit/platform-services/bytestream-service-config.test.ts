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
  PROVIDER_DISPLAY_NAMES,
  listSelectableModelsForViewer,
  providerModelDisplayName,
  resolveModelKeyForViewer,
} from '@/lib/platform-services/model-selection'

describe('bytestream platform-services config, discovery, health, and model selection', () => {
  let tempDir = ''
  let prevServicesFile: string | undefined
  let prevBytestreamKey: string | undefined

  beforeEach(() => {
    prevServicesFile = process.env.NORI_SERVICE_CONFIG
    prevBytestreamKey = process.env.BYTESTREAM_API_KEY
    delete process.env.BYTESTREAM_API_KEY
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'nori-bytestream-svc-'))
    process.env.NORI_SERVICE_CONFIG = path.join(tempDir, 'services.test.json')
    resetServiceConfigCache()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    resetServiceConfigCache()
    if (prevServicesFile === undefined) delete process.env.NORI_SERVICE_CONFIG
    else process.env.NORI_SERVICE_CONFIG = prevServicesFile
    if (prevBytestreamKey === undefined) delete process.env.BYTESTREAM_API_KEY
    else process.env.BYTESTREAM_API_KEY = prevBytestreamKey
    if (tempDir) rmSync(tempDir, { recursive: true, force: true })
  })

  it('registers bytestream defaults, env key fallback, and backfills nori::happywan-prime safely', async () => {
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

    expect(PROVIDER_DISPLAY_NAMES.bytestream).toBe('ByteStream')

    const initial = getPlatformServiceConfigResponse()
    const bytestreamInitial = initial.providers.find((p) => p.id === 'bytestream')
    expect(bytestreamInitial).toEqual({
      id: 'bytestream',
      name: 'ByteStream',
      baseUrl: 'https://aiapi.bytestream.com.cn',
      hasApiKey: false,
    })
    expect(bytestreamInitial).not.toHaveProperty('officialDiscountRate')
    expect(initial.models.filter((m) => m.provider === 'bytestream').map((m) => m.modelId).sort()).toEqual([
      'Happywan',
      'Happywan-prime',
      'doubao-seedance-2-0',
      'doubao-seedance-2-0-fast',
      'doubao-seedance-2-0-mini',
      'doubao-seedance-2-5',
      'doubao-seedance-2-5-flash',
      'wan3.0-video',
      'wan3.0-video-prime',
    ])

    // Existing route targets remain untouched
    expect(initial.catalogRoutes.find((r) => r.key === 'nori::wan3.0')?.targetModelKey).toBe('topenrouter::wan3.0-video')
    expect(initial.catalogRoutes.find((r) => r.key === 'nori::norivideo2.5')?.targetModelKey).toBe('kuaizi::doubao-seedance-2-5-260628')

    // Without API key, enabling a route pointing to bytestream fails closed
    await expect(savePlatformServiceConfig({
      providers: initial.providers.filter((p) => ['openlux', 'kuaizi', 'topenrouter'].includes(p.id)),
      storage: initial.storage,
      catalogRoutes: [
        {
          key: 'nori::happywan-prime',
          type: 'video',
          displayName: 'HappyWan Prime',
          targetModelKey: 'bytestream::Happywan-prime',
          enabled: true,
          sortOrder: 0,
        },
      ],
    })).rejects.toThrow(/API Key/)

    // BYTESTREAM_API_KEY activates bytestream without exposing secret
    process.env.BYTESTREAM_API_KEY = 'bytestream-env-test-secret'
    expect(environmentProviderKey('bytestream')).toBe('bytestream-env-test-secret')

    const saved = await savePlatformServiceConfig({
      providers: [
        { id: 'openlux', name: 'OpenLux API', apiKey: 'sk-olx-test-123456' },
        { id: 'kuaizi', name: 'Kuaizi API', apiKey: 'sk-kz-test-123456' },
        { id: 'topenrouter', name: 'TopenRouter API', apiKey: 'sk-topen-test-123456' },
        { id: 'bytestream', name: 'ByteStream', officialDiscountRate: 0.5 },
      ],
      storage: initial.storage,
      internalModelViewUserIds: ['internal-ops'],
      catalogRoutes: [
        {
          key: 'nori::seedance2.0',
          type: 'video',
          displayName: 'Seedance 2.0',
          targetModelKey: 'bytestream::doubao-seedance-2-0',
          enabled: true,
          isDefault: true,
          sortOrder: 0,
          retailMultiplier: 1.3,
        },
      ],
    })

    // VIDEO_DISCOUNT_PROVIDER_IDS intentionally omits bytestream
    expect(saved.providers.find((p) => p.id === 'bytestream')).toEqual({
      id: 'bytestream',
      name: 'ByteStream',
      baseUrl: 'https://aiapi.bytestream.com.cn',
      hasApiKey: true,
    })

    // Internal viewer sees all 9 ByteStream models directly with exact casing
    const internalVideos = listSelectableModelsForViewer(saved, 'video', { userId: 'internal-ops' })
      .filter((m) => m.modelKey.startsWith('bytestream::'))
    expect(internalVideos.map((m) => m.modelKey).sort()).toEqual([
      'bytestream::Happywan',
      'bytestream::Happywan-prime',
      'bytestream::doubao-seedance-2-0',
      'bytestream::doubao-seedance-2-0-fast',
      'bytestream::doubao-seedance-2-0-mini',
      'bytestream::doubao-seedance-2-5',
      'bytestream::doubao-seedance-2-5-flash',
      'bytestream::wan3.0-video',
      'bytestream::wan3.0-video-prime',
    ])
    expect(providerModelDisplayName('bytestream::Happywan-prime', 'Happywan-prime')).toBe('ByteStream · HappyWan Prime')
    expect(resolveModelKeyForViewer(saved, 'bytestream::Happywan-prime', 'video', { userId: 'internal-ops' })).toEqual({
      allowed: true,
      modelKey: 'bytestream::Happywan-prime',
      runtimeModelKey: 'bytestream::Happywan-prime',
    })
    expect(resolveModelKeyForViewer(saved, 'bytestream::happywan-prime', 'video', { userId: 'internal-ops' }).allowed).toBe(false)

    // Backfilled nori::happywan-prime stays disabled by default until admin enables it
    expect(saved.catalogRoutes.find((r) => r.key === 'nori::happywan-prime')).toMatchObject({
      key: 'nori::happywan-prime',
      type: 'video',
      displayName: 'HappyWan Prime',
      targetModelKey: 'bytestream::Happywan-prime',
      enabled: false,
      pricingMode: 'multiplier',
      retailMultiplier: 1,
    })
    expect(resolveModelKeyForViewer(saved, 'nori::happywan-prime', 'video', { userId: 'cust-1' }).allowed).toBe(false)

    const withHappywanPrimeEnabled = await savePlatformServiceConfig({
      providers: saved.providers,
      storage: saved.storage,
      internalModelViewUserIds: saved.internalModelViewUserIds,
      catalogRoutes: saved.catalogRoutes.map((route) => (
        route.key === 'nori::happywan-prime'
          ? { ...route, enabled: true, retailMultiplier: 1.5 }
          : route
      )),
    })

    expect(listSelectableModelsForViewer(withHappywanPrimeEnabled, 'video', { userId: 'cust-1' })).toContainEqual(
      expect.objectContaining({
        modelKey: 'nori::happywan-prime',
        name: 'HappyWan Prime',
        retailMultiplier: 1.5,
        runtimeModelKey: 'bytestream::Happywan-prime',
      }),
    )
    expect(resolveModelKeyForViewer(withHappywanPrimeEnabled, 'nori::happywan-prime', 'video', { userId: 'cust-1' })).toEqual({
      allowed: true,
      modelKey: 'nori::happywan-prime',
      runtimeModelKey: 'bytestream::Happywan-prime',
    })
  })

  it('discovers all 9 bytestream models without network calls and probes GET /v1/models for health', async () => {
    writeFileSync(process.env.NORI_SERVICE_CONFIG!, JSON.stringify({
      llm: {
        providers: [
          { id: 'bytestream', name: 'ByteStream', apiKey: 'bytestream-probe-test-key' },
        ],
      },
    }))
    resetServiceConfigCache()

    const discovered = await discoverProviderTextModels('bytestream')
    expect(discovered.providerId).toBe('bytestream')
    expect(discovered.availableCount).toBe(9)
    expect(discovered.models.every((m) => m.type === 'video')).toBe(true)

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      object: 'list',
      data: [{ id: 'Happywan' }, { id: 'Happywan-prime' }, { id: 'doubao-seedance-2-0' }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const health = await probeProviderHealth('bytestream', 'admin-1')
    const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit] | undefined
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(call?.[0]).toBe('https://aiapi.bytestream.com.cn/v1/models')
    expect(call?.[1].method).toBeUndefined()
    expect(call?.[1].headers).toEqual({ Authorization: 'Bearer bytestream-probe-test-key' })
    expect(health).toMatchObject({
      targetId: 'bytestream',
      status: 'healthy',
      message: '连接正常，发现 3 个模型',
    })
    expect(persistHealthMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        targetType: 'provider',
        targetId: 'bytestream',
        status: 'healthy',
        details: expect.objectContaining({ probe: 'models', modelCount: 3 }),
      }),
    })
    expect(recordUsageMock).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'bytestream',
      serviceType: 'video',
      operation: 'health-check',
      status: 'success',
    }))
  })

  it('reports unhealthy when bytestream API key is missing without making external network calls', async () => {
    writeFileSync(process.env.NORI_SERVICE_CONFIG!, JSON.stringify({ llm: { providers: [] } }))
    resetServiceConfigCache()

    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const health = await probeProviderHealth('bytestream', 'admin-1')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(health).toMatchObject({
      targetId: 'bytestream',
      status: 'unhealthy',
    })
    expect(recordUsageMock).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'bytestream',
      serviceType: 'video',
      status: 'failed',
      errorCode: 'API_KEY_MISSING',
    }))
  })
})
