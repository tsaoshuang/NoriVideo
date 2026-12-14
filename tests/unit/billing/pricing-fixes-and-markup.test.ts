import { afterEach, describe, expect, it, vi } from 'vitest'
import * as serviceConfig from '@/lib/service-config'
import {
  calcImage,
  calcUpstreamVideo,
  calcVideo,
  calcVideoByDuration,
  calcVideoByTokens,
  canonicalizeResolution,
} from '@/lib/billing/cost'
import type { ServiceConfigLlm } from '@/lib/service-config'

function mockServiceLlmConfig(llm: ServiceConfigLlm | undefined) {
  return vi.spyOn(serviceConfig, 'getServiceLlmConfig').mockReturnValue(llm)
}

describe('Pricing fixes & anti-inversion markup engine (B1-B6)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('B1: eliminates zero-margin on wan3.0 & custom nori::m_* routes and never double-marks up Seedance 2.5', () => {
    mockServiceLlmConfig({
      catalogRoutes: [
        {
          key: 'nori::wan3.0',
          type: 'video',
          displayName: '万相 3.0',
          targetModelKey: 'topenrouter::wan3.0-video',
          enabled: true,
          sortOrder: 0,
          retailMultiplier: 2,
        },
        {
          key: 'nori::norivideo2.5',
          type: 'video',
          displayName: '蓝喵电影 2.5',
          targetModelKey: 'topenrouter::doubao-seedance-2-5-260628',
          enabled: true,
          sortOrder: 1,
          retailMultiplier: 2,
        },
        {
          key: 'nori::m_custom1',
          type: 'video',
          displayName: '万相 3.0 Prime',
          targetModelKey: 'topenrouter::wan3.0-video-prime',
          enabled: true,
          sortOrder: 2,
        },
      ],
    })

    // Wan 3.0 720p/5s on TopenRouter (4.3折): upstream ¥1.29 -> retail ¥2.58 (2.0x)
    expect(calcUpstreamVideo('nori::wan3.0', '720p', 1, { duration: 5 })).toBeCloseTo(1.29, 8)
    expect(calcVideo('nori::wan3.0', '720p', 1, { duration: 5 })).toBeCloseTo(2.58, 8)

    // Seedance 2.5 on TopenRouter (7折): upstream 49/M -> retail 98/M (NEVER 4x!)
    expect(calcVideoByTokens('nori::norivideo2.5', 1_000_000, {
      resolution: '720p',
      containsVideoInput: false,
    })).toBeCloseTo(98, 8)

    // Custom nori::m_* without explicit retailMultiplier -> site default 1.0x parity
    expect(calcUpstreamVideo('nori::m_custom1', '720p', 1, { duration: 5 })).toBeCloseTo(2.25, 8)
    expect(calcVideo('nori::m_custom1', '720p', 1, { duration: 5 })).toBeCloseTo(2.25, 8)
  })

  it('B2: enforces token-vs-duration unit consistency on token-metered video routes', () => {
    mockServiceLlmConfig({
      modelRouting: {
        'nori::norivideo2.5': 'topenrouter::doubao-seedance-2-5-260628',
      },
    })

    const costPerMillion = calcVideoByTokens('nori::norivideo2.5', 1_000_000, {
      resolution: '480p',
      containsVideoInput: false,
    })
    expect(costPerMillion).toBeCloseTo(49, 8)

    const withVideoInput = calcVideoByTokens('nori::norivideo2.5', 1_000_000, {
      resolution: '720p',
      containsVideoInput: true,
    })
    expect(withVideoInput).toBeCloseTo(29.4, 8)
  })

  it('B3 + B4: canonicalizes uppercase/lowercase video & image resolutions without throwing', () => {
    expect(canonicalizeResolution('480P')).toBe('480p')
    expect(canonicalizeResolution('720P')).toBe('720p')
    expect(canonicalizeResolution('1080P')).toBe('1080p')
    expect(canonicalizeResolution('1K')).toBe('1k')
    expect(canonicalizeResolution('2K')).toBe('2k')
    expect(canonicalizeResolution('0.5K')).toBe('0.5k')

    mockServiceLlmConfig({
      catalogRoutes: [
        {
          key: 'nori::wan3.0',
          type: 'video',
          displayName: '万相 3.0',
          targetModelKey: 'topenrouter::wan3.0-video',
          enabled: true,
          sortOrder: 0,
          retailMultiplier: 2,
        },
      ],
    })

    // TopenRouter wan3.0 4.3折: 480p/5s = 0.645 -> 2x = 1.29; 720p/7.5s = 1.935 -> 2x = 3.87
    expect(calcVideo('nori::wan3.0', '480P', 1, { duration: 5 })).toBeCloseTo(1.29, 8)
    expect(calcVideoByDuration('nori::wan3.0', 7.5, '720P', 1)).toBeCloseTo(3.87, 8)

    expect(calcImage('huimengi::seedream-5.0-pro', 1, { resolution: '1k' })).toBeCloseTo(0.3, 8)
    expect(calcImage('huimengi::seedream-5.0-pro', 1, { resolution: '1K' })).toBeCloseTo(0.3, 8)
    expect(calcImage('huimengi::qwen-image-3.0-pro', 1, { resolution: '1K' })).toBeCloseTo(0.25, 8)
    expect(calcImage('huimengi::qwen-image-3.0-pro', 1, { resolution: '1k' })).toBeCloseTo(0.25, 8)
  })

  it('B5: enforces 1.0x anti-inversion floor when fixed retail falls below routed upstream cost', () => {
    mockServiceLlmConfig({
      catalogRoutes: [
        {
          key: 'nori::nori-image-mini',
          type: 'image',
          displayName: 'Image Mini',
          targetModelKey: 'openlux::gpt-image-2.6-sunburst-c',
          enabled: true,
          sortOrder: 0,
          pricingMode: 'fixed',
          fixedRetailPrice: { flatCny: 0.05 },
        },
      ],
    })

    // Fixed retail is ¥0.05, routed openlux::gpt-image-2.6-sunburst-c upstream is >= ¥0.10 (static ¥0.60)
    // Floor must clamp to >= upstream * 1.0
    const retail = calcImage('nori::nori-image-mini', 1)
    expect(retail).toBeGreaterThan(0.05)
  })

  it('B6: honors captured __pricingSnapshot during async settlement even after global route mutates', () => {
    // Global route has since switched to topenrouter (¥3.00 / 5s -> ¥6.00 at 2x)
    mockServiceLlmConfig({
      catalogRoutes: [
        {
          key: 'nori::wan3.0',
          type: 'video',
          displayName: '万相 3.0',
          targetModelKey: 'topenrouter::wan3.0-video',
          enabled: true,
          sortOrder: 0,
          retailMultiplier: 2,
        },
      ],
    })

    // Frozen snapshot captured huimengi::wan3.0-video (¥1.80 / 5s -> ¥3.60 at 2x)
    const frozenMetadata = {
      resolution: '720p',
      __pricingSnapshot: {
        businessModelKey: 'nori::wan3.0',
        runtimeModelKey: 'huimengi::wan3.0-video',
        displayName: '万相 3.0',
        retailMultiplier: 2,
        capturedAt: '2026-12-03T00:00:00.000Z',
      },
    }

    // 5s settlement must strictly bill huimengi (¥3.60), NOT mutated topenrouter (¥6.00)
    expect(calcVideoByDuration('nori::wan3.0', 5, '720P', 1, frozenMetadata)).toBeCloseTo(3.6, 8)
    // 7.5s settlement -> ¥3.60 * 1.5 = ¥5.40
    expect(calcVideoByDuration('nori::wan3.0', 7.5, '720P', 1, frozenMetadata)).toBeCloseTo(5.4, 8)
    // Upstream cost also honors the frozen snapshot (¥1.80 / 5s)
    expect(calcUpstreamVideo('nori::wan3.0', '720p', 1, { ...frozenMetadata, duration: 5 })).toBeCloseTo(1.8, 8)
  })
})
