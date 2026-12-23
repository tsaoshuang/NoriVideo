import { describe, expect, it } from 'vitest'
import {
  findMatchingVideoModel,
  resolveVideoCapabilities as extractVideoCapabilities,
  resolveVideoModelMeta,
} from '@/components/batch-workflow/workflow-client-utils'

describe('workflow video capability defaults', () => {
  it('disables first/last frame for an unknown model', () => {
    const caps = extractVideoCapabilities('missing', [])
    expect(caps.supportsFirstLastFrame).toBe(false)
    expect(caps.supportsFirstFrame).toBe(true)
    expect(caps.minDurationSec).toBe(4)
    expect(caps.maxDurationSec).toBe(15)
    expect(caps.resolutionOptions).toEqual(['480p', '720p', '1080p'])
  })

  it('keeps explicit known capabilities unchanged', () => {
    expect(extractVideoCapabilities('known', [{
      modelKey: 'known', firstLastFrame: true,
      options: { generationModeOptions: ['firstlastframe'], durationOptions: [4, 10] },
    }])).toMatchObject({
      supportsFirstLastFrame: true,
      supportsFirstFrame: true,
      minDurationSec: 4,
      maxDurationSec: 10,
      durationOptions: [4, 10],
    })
    expect(extractVideoCapabilities('known', [{
      modelKey: 'known', firstLastFrame: true,
      options: { generationModeOptions: ['text'] },
    }]).supportsFirstLastFrame).toBe(false)
  })

  it('derives supportsFirstFrame, durationOptions, resolutionOptions, aspectRatioOptions and supportGenerateAudio cleanly', () => {
    const textOnly = extractVideoCapabilities('t2v', [{
      modelKey: 't2v',
      options: { generationModeOptions: ['text'] },
    }])
    expect(textOnly.supportsFirstFrame).toBe(false)

    const normalMode = extractVideoCapabilities('normal-vid', [{
      modelKey: 'normal-vid',
      firstLastFrame: false,
      options: {
        generationModeOptions: ['normal'],
        durationOptions: [4, 5, 10, 15],
        maxDurationSeconds: 20,
        resolutions: ['720p', '1080p', '4k'],
        aspectRatioOptions: ['16:9', '9:16'],
        generateAudio: [true, false],
      },
    }])
    expect(normalMode.supportsFirstFrame).toBe(true)
    expect(normalMode.supportsFirstLastFrame).toBe(false)
    expect(normalMode.minDurationSec).toBe(4)
    expect(normalMode.maxDurationSec).toBe(20)
    expect(normalMode.durationOptions).toEqual([4, 5, 10, 15, 20])
    expect(normalMode.resolutionOptions).toEqual(['720p', '1080p', '4k'])
    expect(normalMode.aspectRatioOptions).toEqual(['9:16', '16:9'])
    expect(normalMode.supportGenerateAudio).toBe(true)

    const rangeOnly = resolveVideoModelMeta({
      modelKey: 'range-vid',
      options: { minDurationSeconds: 3, maxDurationSeconds: 8, supportGenerateAudio: true },
    })
    expect(rangeOnly.minDurationSec).toBe(3)
    expect(rangeOnly.maxDurationSec).toBe(8)
    expect(rangeOnly.durationOptions).toEqual([3, 4, 5, 6, 7, 8])
    expect(rangeOnly.supportGenerateAudio).toBe(true)
  })

  it('resolves HappyWan 45s capabilities via modelAliases, runtimeModelKey, case-insensitive lookup, and known-model fallback', () => {
    const happywan45Options = Array.from({ length: 42 }, (_, idx) => idx + 4)
    const internalModels = [
      {
        modelKey: 'bopbop::happywan-nv',
        runtimeModelKey: 'bopbop::happywan-nv',
        firstLastFrame: false,
        supportGenerateAudio: false,
        options: { duration: happywan45Options, resolution: ['480p', '720p', '1080p'] },
      },
      {
        modelKey: 'bytestream::Happywan-prime',
        runtimeModelKey: 'bytestream::Happywan-prime',
        firstLastFrame: true,
        supportGenerateAudio: true,
        options: { duration: Array.from({ length: 44 }, (_, idx) => idx + 2), resolution: ['480p', '720p', '1080p'] },
      },
    ]
    const aliases = {
      'nori::happywan-nv': 'bopbop::happywan-nv',
      'nori::happywan-promo': 'bopbop::happywan-nv',
      'team::m_happywan_special': 'bopbop::happywan-nv',
    }

    // Internal viewer opening a run with custom/business route key ("HappyWan 特价版")
    const promoCaps = extractVideoCapabilities('nori::happywan-promo', internalModels, aliases)
    expect(promoCaps.minDurationSec).toBe(4)
    expect(promoCaps.maxDurationSec).toBe(45)
    expect(promoCaps.durationOptions).toEqual(happywan45Options)

    const teamCaps = extractVideoCapabilities('team::m_happywan_special', internalModels, aliases)
    expect(teamCaps.minDurationSec).toBe(4)
    expect(teamCaps.maxDurationSec).toBe(45)

    // Case-insensitive match for bytestream::Happywan-prime
    const lowerPrimeHit = findMatchingVideoModel('bytestream::happywan-prime', internalModels)
    expect(lowerPrimeHit?.modelKey).toBe('bytestream::Happywan-prime')
    const lowerPrimeCaps = extractVideoCapabilities('bytestream::happywan-prime', internalModels)
    expect(lowerPrimeCaps.minDurationSec).toBe(2)
    expect(lowerPrimeCaps.maxDurationSec).toBe(45)

    // Even before videoModels finish loading, known model keys resolve accurate bounds (never 15s)
    expect(extractVideoCapabilities('bopbop::happywan-nv', [])).toMatchObject({ minDurationSec: 4, maxDurationSec: 45 })
    expect(extractVideoCapabilities('nori::happywan-nv', [])).toMatchObject({ minDurationSec: 4, maxDurationSec: 45 })
    expect(extractVideoCapabilities('nori::happywan-prime', [])).toMatchObject({ minDurationSec: 2, maxDurationSec: 45 })
    expect(extractVideoCapabilities('nori::norivideo2.5', [])).toMatchObject({ minDurationSec: 4, maxDurationSec: 30 })
    expect(extractVideoCapabilities('nori::wan3.0', [])).toMatchObject({ minDurationSec: 2, maxDurationSec: 30 })
    expect(extractVideoCapabilities('kuaizi::kling-v3-omni', [])).toMatchObject({ minDurationSec: 3, maxDurationSec: 15 })
    expect(extractVideoCapabilities('google::veo-3.1-generate-preview', [])).toMatchObject({
      minDurationSec: 4,
      maxDurationSec: 8,
      durationOptions: [4, 6, 8],
    })
  })
})
