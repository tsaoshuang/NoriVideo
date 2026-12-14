import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetServiceConfigCache } from '@/lib/service-config'
import {
  fixedPlatformModels,
  getPlatformServiceConfigResponse,
  savePlatformServiceConfig,
} from '@/lib/platform-services/config'
import {
  listSelectableModelsForViewer,
  resolveModelKeyForViewer,
} from '@/lib/platform-services/model-selection'
import { buildRuntimeModelSummary } from '@/lib/platform-services/route-pricing-summary'
import { MODEL_PRESETS } from '@/lib/model-provider-contract'
import {
  listNoriBusinessModels,
  normalizeProjectBusinessModelKey,
  resolveNoriModelRoute,
} from '@/lib/nori-model-catalog'
import { listOpenLuxSelectableModels } from '@/lib/providers/openlux/catalog'
import {
  resetOpenLuxPricingSnapshotCache,
  syncOpenLuxPricingSnapshot,
} from '@/lib/providers/openlux/pricing-sync'
import {
  calcRetailText,
  calcText,
  calcUpstreamText,
} from '@/lib/billing/cost'
import { calculateUsageCost } from '@/lib/platform-services/usage-cost'

interface ExpectedGptModelSpec {
  modelId: string
  noriKey: string
  catalogName: string
  displayName: string
  tier: 'mini' | 'fast' | 'standard' | 'pro'
  group: 'Azure-Gpt-4' | 'Azure-Gpt-3' | 'Codex-Gpt-1'
  modelRatio: number
  completionRatio: number
  inputPerMillionCny: number
  outputPerMillionCny: number
}

const GPT_SERIES_SPECS: readonly ExpectedGptModelSpec[] = [
  {
    modelId: 'gpt-5.6-luna',
    noriKey: 'nori::gpt-5.6-luna',
    catalogName: 'OpenLux GPT 5.6 Luna',
    displayName: 'GPT-5.6 Luna',
    tier: 'mini',
    group: 'Azure-Gpt-4',
    modelRatio: 0.1,
    completionRatio: 6,
    inputPerMillionCny: 0.5881,
    outputPerMillionCny: 3.5285,
  },
  {
    modelId: 'gpt-5.6-terra',
    noriKey: 'nori::gpt-5.6-terra',
    catalogName: 'OpenLux GPT 5.6 Terra',
    displayName: 'GPT-5.6 Terra',
    tier: 'standard',
    group: 'Codex-Gpt-1',
    modelRatio: 1,
    completionRatio: 6,
    inputPerMillionCny: 0.4914,
    outputPerMillionCny: 2.9487,
  },
  {
    modelId: 'gpt-5.6-sol',
    noriKey: 'nori::gpt-5.6-sol',
    catalogName: 'OpenLux GPT 5.6 Sol',
    displayName: 'GPT-5.6 Sol',
    tier: 'pro',
    group: 'Codex-Gpt-1',
    modelRatio: 2.5,
    completionRatio: 6,
    inputPerMillionCny: 1.2286,
    outputPerMillionCny: 7.3717,
  },
  {
    modelId: 'gpt-6-luna',
    noriKey: 'nori::gpt-6-luna',
    catalogName: 'OpenLux GPT 6 Luna',
    displayName: 'GPT-6 Luna',
    tier: 'fast',
    group: 'Azure-Gpt-3',
    modelRatio: 0.05,
    completionRatio: 5,
    inputPerMillionCny: 0.147,
    outputPerMillionCny: 0.7351,
  },
  {
    modelId: 'gpt-6-sol',
    noriKey: 'nori::gpt-6-sol',
    catalogName: 'OpenLux GPT 6 Sol',
    displayName: 'GPT-6 Sol',
    tier: 'standard',
    group: 'Codex-Gpt-1',
    modelRatio: 1,
    completionRatio: 5,
    inputPerMillionCny: 0.4914,
    outputPerMillionCny: 2.4572,
  },
  {
    modelId: 'gpt-6.1-terra',
    noriKey: 'nori::gpt-6.1-terra',
    catalogName: 'OpenLux GPT 6.1 Terra',
    displayName: 'GPT-6.1 Terra',
    tier: 'fast',
    group: 'Codex-Gpt-1',
    modelRatio: 0.5,
    completionRatio: 5,
    inputPerMillionCny: 0.2457,
    outputPerMillionCny: 1.2286,
  },
  {
    modelId: 'gpt-6.1-sol',
    noriKey: 'nori::gpt-6.1-sol',
    catalogName: 'OpenLux GPT 6.1 Sol',
    displayName: 'GPT-6.1 Sol',
    tier: 'standard',
    group: 'Codex-Gpt-1',
    modelRatio: 1,
    completionRatio: 5,
    inputPerMillionCny: 0.4914,
    outputPerMillionCny: 2.4572,
  },
  {
    modelId: 'gpt-6.2-sol',
    noriKey: 'nori::gpt-6.2-sol',
    catalogName: 'OpenLux GPT 6.2 Sol',
    displayName: 'GPT-6.2 Sol',
    tier: 'standard',
    group: 'Codex-Gpt-1',
    modelRatio: 1,
    completionRatio: 5,
    inputPerMillionCny: 0.4914,
    outputPerMillionCny: 2.4572,
  },
] as const

function buildMockOpenLuxPricingFetch(usdExchangeRate = 6.68274): typeof fetch {
  return (async (url: string | URL | Request) => {
    const u = String(url)
    if (u.endsWith('/api/status')) {
      return new Response(
        JSON.stringify({ success: true, data: { usd_exchange_rate: usdExchangeRate } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (u.endsWith('/api/pricing')) {
      return new Response(
        JSON.stringify({
          success: true,
          group_ratio: {
            default: 1.0,
            'Azure-Gpt-3': 0.22,
            'Azure-Gpt-4': 0.44,
            'Codex-Gpt-1': 0.03677,
          },
          data: GPT_SERIES_SPECS.map((spec) => ({
            model_name: spec.modelId,
            quota_type: 0,
            model_ratio: spec.modelRatio,
            completion_ratio: spec.completionRatio,
            model_price: 0,
            enable_groups: ['default', spec.group],
            available: true,
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    return new Response('Not Found', { status: 404 })
  }) as unknown as typeof fetch
}

describe('OpenLux GPT-5.6 & GPT-6 series catalog, routing, backfill, and pricing parity', () => {
  let tempDir = ''
  let configPath = ''
  let prevServicesFile: string | undefined

  const writeConfig = (config: Record<string, unknown>) => {
    writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8')
    resetServiceConfigCache()
  }

  beforeEach(() => {
    prevServicesFile = process.env.NORI_SERVICE_CONFIG
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'nori-openlux-gpt-'))
    configPath = path.join(tempDir, 'services.test.json')
    process.env.NORI_SERVICE_CONFIG = configPath
    resetServiceConfigCache()
    resetOpenLuxPricingSnapshotCache()
  })

  afterEach(() => {
    resetServiceConfigCache()
    resetOpenLuxPricingSnapshotCache()
    if (prevServicesFile === undefined) delete process.env.NORI_SERVICE_CONFIG
    else process.env.NORI_SERVICE_CONFIG = prevServicesFile
    if (tempDir) rmSync(tempDir, { recursive: true, force: true })
  })

  it('registers all 8 GPT-5.6 / GPT-6 models in OpenLux catalog, fixedPlatformModels, MODEL_PRESETS, and NORI_BUSINESS_MODELS', () => {
    const selectableLlm = listOpenLuxSelectableModels('llm')
    const platformModels = fixedPlatformModels()
    const businessLlms = listNoriBusinessModels('llm')
    const isGpt56Or6 = (modelId: string) => modelId.startsWith('gpt-5.6-') || modelId.startsWith('gpt-6')

    expect(GPT_SERIES_SPECS).toHaveLength(8)
    expect(selectableLlm.filter((m) => isGpt56Or6(m.modelId))).toHaveLength(8)
    expect(platformModels.filter((m) => m.provider === 'openlux' && isGpt56Or6(m.modelId))).toHaveLength(8)
    expect(MODEL_PRESETS.filter((p) => p.provider === 'openlux' && isGpt56Or6(p.modelId))).toHaveLength(8)
    expect(businessLlms.filter((b) => isGpt56Or6(b.modelId))).toHaveLength(8)

    for (const removedId of ['gpt-6-astra', 'gpt-6.2-astra']) {
      expect(selectableLlm.some((m) => m.modelId === removedId)).toBe(false)
      expect(platformModels.some((m) => m.modelKey === `openlux::${removedId}`)).toBe(false)
      expect(MODEL_PRESETS.some((p) => p.modelId === removedId)).toBe(false)
      expect(businessLlms.some((b) => b.key === `nori::${removedId}`)).toBe(false)
    }

    for (const spec of GPT_SERIES_SPECS) {
      expect(selectableLlm.find((m) => m.modelId === spec.modelId)).toMatchObject({
        modelId: spec.modelId,
        name: spec.catalogName,
        modality: 'llm',
        keyGroup: 'default',
        supportsVision: true,
        selectable: true,
      })

      expect(platformModels.find((m) => m.modelKey === `openlux::${spec.modelId}`)).toMatchObject({
        modelId: spec.modelId,
        name: spec.catalogName,
        type: 'llm',
        provider: 'openlux',
        modelKey: `openlux::${spec.modelId}`,
        llmProtocol: 'chat-completions',
      })

      expect(MODEL_PRESETS.find((p) => p.modelId === spec.modelId)).toMatchObject({
        modelId: spec.modelId,
        name: spec.displayName,
        type: 'llm',
        provider: 'openlux',
        capabilityGroup: 'text',
      })

      expect(businessLlms.find((b) => b.key === spec.noriKey)).toMatchObject({
        key: spec.noriKey,
        modelId: spec.modelId,
        customerName: spec.displayName,
        type: 'llm',
        tier: spec.tier,
        suggestedRoute: `openlux::${spec.modelId}`,
      })
    }
  })

  it('auto-backfills all 8 routes into existing v2 catalogRoutes without disturbing nori::nori-gpt default', () => {
    writeConfig({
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
        ],
      },
    })

    const resp = getPlatformServiceConfigResponse()
    const defaultRoute = resp.catalogRoutes.find((r) => r.key === 'nori::nori-gpt')
    expect(defaultRoute).toMatchObject({
      key: 'nori::nori-gpt',
      isDefault: true,
      sortOrder: 0,
      targetModelKey: 'openlux::qwen3.8-max',
      retailMultiplier: 1.2,
    })

    const backfilledGptRoutes = resp.catalogRoutes.filter((r) =>
      r.key.startsWith('nori::gpt-5.6-') || r.key.startsWith('nori::gpt-6'),
    )
    expect(backfilledGptRoutes).toHaveLength(8)
    expect(resp.catalogRoutes.find((r) => r.key === 'nori::gpt-6-astra')).toBeUndefined()
    expect(resp.catalogRoutes.find((r) => r.key === 'nori::gpt-6.2-astra')).toBeUndefined()

    for (const [idx, spec] of GPT_SERIES_SPECS.entries()) {
      const route = resp.catalogRoutes.find((r) => r.key === spec.noriKey)
      expect(route).toMatchObject({
        key: spec.noriKey,
        type: 'llm',
        displayName: spec.displayName,
        targetModelKey: `openlux::${spec.modelId}`,
        enabled: true,
        sortOrder: idx + 1,
        pricingMode: 'multiplier',
        retailMultiplier: 1,
      })
      expect(route?.isDefault).toBeUndefined()
    }

    // Without OpenLux credentials, auto-backfilled routes fail closed (enabled: false)
    writeConfig({
      llm: {
        providers: [
          { id: 'openlux', name: 'OpenLux API', apiKey: '' },
        ],
        catalogRoutes: [
          {
            key: 'nori::nori-gpt',
            type: 'llm',
            displayName: 'Qwen3.8-Max',
            targetModelKey: 'openlux::qwen3.8-max',
            enabled: false,
            sortOrder: 0,
          },
        ],
      },
    })
    const noKeyResp = getPlatformServiceConfigResponse()
    for (const spec of GPT_SERIES_SPECS) {
      expect(noKeyResp.catalogRoutes.find((r) => r.key === spec.noriKey)?.enabled).toBe(false)
    }
  })

  it('maintains static JSON fallback and live OpenLux /api/pricing sync parity across calcUpstreamText, calcText, calcRetailText, and calculateUsageCost', async () => {
    writeConfig({
      llm: {
        providers: [
          { id: 'openlux', name: 'OpenLux API', apiKey: 'sk-olx-test-123', openluxGroupStrategy: 'auto-cheapest' },
        ],
      },
    })

    // 1) Static fallback (before live snapshot sync)
    for (const spec of GPT_SERIES_SPECS) {
      const directKey = `openlux::${spec.modelId}`
      const expectedTotal = spec.inputPerMillionCny + spec.outputPerMillionCny

      expect(calcUpstreamText(directKey, 1_000_000, 0)).toBeCloseTo(spec.inputPerMillionCny, 6)
      expect(calcUpstreamText(directKey, 0, 1_000_000)).toBeCloseTo(spec.outputPerMillionCny, 6)
      expect(calcUpstreamText(spec.noriKey, 1_000_000, 1_000_000)).toBeCloseTo(expectedTotal, 6)
      expect(calcText(spec.noriKey, 1_000_000, 1_000_000)).toBeCloseTo(expectedTotal, 6)
      expect(calcRetailText(spec.noriKey, 1_000_000, 1_000_000, 1.0)).toBeCloseTo(expectedTotal, 6)
      expect(calcRetailText(spec.noriKey, 1_000_000, 1_000_000, 0.9)).toBeCloseTo(expectedTotal * 0.9, 6)
      expect(calculateUsageCost({
        modelKey: spec.noriKey,
        serviceType: 'llm',
        operation: 'chat-completion',
        status: 'success',
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        units: 1,
      })).toBeCloseTo(expectedTotal, 6)

      const staticSummary = buildRuntimeModelSummary({ provider: 'openlux', modelId: spec.modelId, type: 'llm' })
      expect(staticSummary?.costOriginText).toBe('静态成本表 (待同步)')
      expect(staticSummary?.sampleInputCny).toBeCloseTo(spec.inputPerMillionCny, 6)
      expect(staticSummary?.sampleOutputCny).toBeCloseTo(spec.outputPerMillionCny, 6)
    }

    // 2) Live sync via mock OpenLux /api/status (usd_exchange_rate=6.68274) & /api/pricing
    const syncRes = await syncOpenLuxPricingSnapshot({ fetchImpl: buildMockOpenLuxPricingFetch(6.68274) })
    expect(syncRes.ok).toBe(true)
    expect(syncRes.snapshot).not.toBeNull()

    for (const spec of GPT_SERIES_SPECS) {
      const liveEntry = syncRes.snapshot!.models[spec.modelId]
      expect(liveEntry).toMatchObject({
        modelId: spec.modelId,
        modality: 'llm',
        quotaType: 0,
        available: true,
        delisted: false,
        resolvedGroup: spec.group,
        inputPerMillionCny: spec.inputPerMillionCny,
        outputPerMillionCny: spec.outputPerMillionCny,
      })

      const directKey = `openlux::${spec.modelId}`
      const expectedTotal = spec.inputPerMillionCny + spec.outputPerMillionCny
      expect(calcUpstreamText(directKey, 1_000_000, 1_000_000)).toBeCloseTo(expectedTotal, 6)
      expect(calcText(spec.noriKey, 1_000_000, 1_000_000)).toBeCloseTo(expectedTotal, 6)
      expect(calcRetailText(spec.noriKey, 1_000_000, 1_000_000, 1.0)).toBeCloseTo(expectedTotal, 6)
      expect(calculateUsageCost({
        modelKey: spec.noriKey,
        serviceType: 'llm',
        operation: 'chat-completion',
        status: 'success',
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        units: 1,
      })).toBeCloseTo(expectedTotal, 6)

      const liveSummary = buildRuntimeModelSummary({ provider: 'openlux', modelId: spec.modelId, type: 'llm' })
      expect(liveSummary?.costOriginText).toBe(`OpenLux 最低组: ${spec.group}`)
      expect(liveSummary?.sampleInputCny).toBeCloseTo(spec.inputPerMillionCny, 6)
      expect(liveSummary?.sampleOutputCny).toBeCloseTo(spec.outputPerMillionCny, 6)
    }

    // 3) Custom 1.5x retailMultiplier updates calcText/calcRetailText while calculateUsageCost stays 1.0x upstream
    const baseResp = getPlatformServiceConfigResponse()
    await savePlatformServiceConfig({
      providers: baseResp.providers,
      storage: {
        ...baseResp.storage,
        endpoint: 'https://tos-cn-beijing.volces.com',
        publicEndpoint: 'https://tos-cn-beijing.volces.com',
        region: 'cn-beijing',
        bucket: 'lanmiao-assets',
        accessKey: 'ak-test',
        secretKey: 'sk-test',
      },
      catalogRoutes: baseResp.catalogRoutes.map((route) =>
        route.key === 'nori::gpt-6.2-sol'
          ? { ...route, retailMultiplier: 1.5 }
          : route),
    })

    const solUpstream = 0.4914 + 2.4572
    expect(calcUpstreamText('nori::gpt-6.2-sol', 1_000_000, 1_000_000)).toBeCloseTo(solUpstream, 6)
    expect(calcText('nori::gpt-6.2-sol', 1_000_000, 1_000_000)).toBeCloseTo(solUpstream * 1.5, 6)
    expect(calcRetailText('nori::gpt-6.2-sol', 1_000_000, 1_000_000, 0.9)).toBeCloseTo(solUpstream * 1.5 * 0.9, 6)
    expect(calculateUsageCost({
      modelKey: 'nori::gpt-6.2-sol',
      serviceType: 'llm',
      operation: 'chat-completion',
      status: 'success',
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      units: 1,
    })).toBeCloseTo(solUpstream, 6)
  })

  it('supports viewer selection, route resolution, and legacy model key inference without breaking existing fallbacks', () => {
    writeConfig({
      llm: {
        providers: [
          { id: 'openlux', name: 'OpenLux API', apiKey: 'sk-olx-test-123' },
        ],
        internalModelViewUserIds: ['internal-ops'],
      },
    })

    const resp = getPlatformServiceConfigResponse()
    const customerViewer = { userId: 'customer-1' }
    const internalViewer = { userId: 'internal-ops' }

    const customerModels = listSelectableModelsForViewer(resp, 'llm', customerViewer)
    const internalModels = listSelectableModelsForViewer(resp, 'llm', internalViewer)

    for (const spec of GPT_SERIES_SPECS) {
      const directKey = `openlux::${spec.modelId}`

      // Route resolution
      expect(resolveNoriModelRoute(spec.noriKey)).toBe(directKey)

      // Customer viewer sees white-label nori::gpt-* with displayName
      expect(customerModels.find((m) => m.modelKey === spec.noriKey)).toMatchObject({
        modelKey: spec.noriKey,
        modelId: spec.modelId,
        name: spec.displayName,
        runtimeModelKey: directKey,
      })
      expect(resolveModelKeyForViewer(resp, spec.noriKey, 'llm', customerViewer)).toEqual({
        allowed: true,
        modelKey: spec.noriKey,
        runtimeModelKey: directKey,
      })

      // Internal viewer sees direct openlux::gpt-* with OpenLux prefix
      expect(internalModels.find((m) => m.modelKey === directKey)).toMatchObject({
        modelKey: directKey,
        modelId: spec.modelId,
        name: `OpenLux · ${spec.displayName}`,
        runtimeModelKey: directKey,
      })
      expect(resolveModelKeyForViewer(resp, directKey, 'llm', internalViewer)).toEqual({
        allowed: true,
        modelKey: directKey,
        runtimeModelKey: directKey,
      })
      expect(resolveModelKeyForViewer(resp, spec.noriKey, 'llm', internalViewer)).toEqual({
        allowed: true,
        modelKey: directKey,
        runtimeModelKey: directKey,
      })

      // Direct provider key & legacy string inference normalize cleanly
      expect(normalizeProjectBusinessModelKey(directKey, 'llm')).toBe(spec.noriKey)
      expect(normalizeProjectBusinessModelKey(`legacy::${spec.modelId}`, 'llm')).toBe(spec.noriKey)
      expect(normalizeProjectBusinessModelKey(spec.displayName, 'llm')).toBe(spec.noriKey)
    }

    // Legacy fallbacks remain intact
    expect(normalizeProjectBusinessModelKey('legacy::gpt-5.6', 'llm')).toBe('nori::nori-gpt-max')
    expect(normalizeProjectBusinessModelKey('legacy::terra', 'llm')).toBe('nori::nori-gpt-max')
    expect(normalizeProjectBusinessModelKey('anthropic::claude-4-sonnet', 'llm')).toBe('nori::nori-gpt-max')
    expect(normalizeProjectBusinessModelKey('legacy::gpt-5.5', 'llm')).toBe('nori::nori-gemini')
  })
})
