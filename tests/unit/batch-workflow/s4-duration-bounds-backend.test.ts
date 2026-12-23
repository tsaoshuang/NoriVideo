import { describe, expect, it } from 'vitest'
import { findBuiltinCapabilities } from '@/lib/model-capabilities/catalog'
import { resolveVideoCapabilitiesSummary } from '@/lib/batch-workflow/executor'
import { inferKnownVideoDurationOptions } from '@/lib/canvas/generator-options'

describe('video model duration bounds across capability catalog & executor summary', () => {
  it('resolves case-insensitive bytestream HappyWan capabilities cleanly', () => {
    const exact = findBuiltinCapabilities('video', 'bytestream', 'Happywan')
    const lower = findBuiltinCapabilities('video', 'bytestream', 'happywan')
    const primeLower = findBuiltinCapabilities('video', 'bytestream', 'happywan-prime')

    expect(exact?.video?.durationOptions?.[0]).toBe(2)
    expect(exact?.video?.durationOptions?.at(-1)).toBe(45)
    expect(lower?.video?.durationOptions).toEqual(exact?.video?.durationOptions)
    expect(primeLower?.video?.durationOptions?.[0]).toBe(2)
    expect(primeLower?.video?.durationOptions?.at(-1)).toBe(45)
  })

  it('resolves exact duration min/max for every major video model family in resolveVideoCapabilitiesSummary', () => {
    const expectations: Array<{ key: string; min: number; max: number; discrete?: number[] }> = [
      // HappyWan (BopBop 4-45s, ByteStream 2-45s)
      { key: 'bopbop::happywan', min: 4, max: 45 },
      { key: 'bopbop::happywan-nv', min: 4, max: 45 },
      { key: 'bopbop::happywan-fixed-nv', min: 4, max: 45 },
      { key: 'bytestream::Happywan', min: 2, max: 45 },
      { key: 'bytestream::Happywan-prime', min: 2, max: 45 },
      { key: 'bytestream::happywan-prime', min: 2, max: 45 },
      // Seedance 2.5 (4-30s)
      { key: 'bopbop::seedance2.5', min: 4, max: 30 },
      { key: 'bopbop::seedance2.5-flash', min: 4, max: 30 },
      { key: 'bytestream::doubao-seedance-2-5', min: 4, max: 30 },
      { key: 'kuaizi::doubao-seedance-2-5-260628', min: 4, max: 30 },
      { key: 'topenrouter::doubao-seedance-2-5-260628', min: 4, max: 30 },
      { key: 'ailink::doubao-seedance-2-5', min: 4, max: 30 },
      { key: 'huimengi::seedance-2.5', min: 4, max: 30 },
      // Wan 3.0 (2-30s)
      { key: 'topenrouter::wan3.0-video', min: 2, max: 30 },
      { key: 'bytestream::wan3.0-video', min: 2, max: 30 },
      { key: 'huimengi::wan3.0-video', min: 2, max: 30 },
      // Seedance 2.0 (4-15s)
      { key: 'bopbop::seedance2.0', min: 4, max: 15 },
      { key: 'kuaizi::doubao-seedance-2-0-260128', min: 4, max: 15 },
      // Kling
      { key: 'kuaizi::kling-v3-omni', min: 3, max: 15 },
      { key: 'fal::fal-ai/kling-video/v3/pro/image-to-video', min: 3, max: 15 },
      { key: 'fal::fal-ai/kling-video/v2.5-turbo/pro/image-to-video', min: 5, max: 10, discrete: [5, 10] },
      // Google Veo
      { key: 'google::veo-3.1-generate-preview', min: 4, max: 8, discrete: [4, 6, 8] },
      { key: 'google::veo-2.0-generate-001', min: 5, max: 8, discrete: [5, 6, 8] },
      // MiniMax & Vidu
      { key: 'minimax::minimax-hailuo-2.3', min: 6, max: 10, discrete: [6, 10] },
      { key: 'minimax::t2v-01', min: 6, max: 6, discrete: [6] },
      { key: 'vidu::viduq3-pro', min: 1, max: 16 },
      { key: 'vidu::vidu2.0', min: 4, max: 8, discrete: [4, 8] },
    ]

    for (const row of expectations) {
      const summary = resolveVideoCapabilitiesSummary(row.key)
      expect(summary.durationRange.min, row.key).toBe(row.min)
      expect(summary.durationRange.max, row.key).toBe(row.max)
      if (row.discrete) {
        expect(summary.durationRange.allowed, row.key).toEqual(row.discrete)
      } else {
        expect(summary.durationRange.allowed.length, row.key).toBe(row.max - row.min + 1)
      }
    }
  })

  it('infers known model duration bounds without truncating HappyWan to 15s and returns null for unknown models', () => {
    expect(inferKnownVideoDurationOptions('nori::happywan-nv')).toHaveLength(42)
    expect(inferKnownVideoDurationOptions('nori::happywan-nv')?.[0]).toBe(4)
    expect(inferKnownVideoDurationOptions('nori::happywan-nv')?.at(-1)).toBe(45)
    expect(inferKnownVideoDurationOptions('nori::happywan-prime')?.[0]).toBe(2)
    expect(inferKnownVideoDurationOptions('nori::happywan-prime')?.at(-1)).toBe(45)
    expect(inferKnownVideoDurationOptions('custom::unknown-model')).toBeNull()
  })
})
