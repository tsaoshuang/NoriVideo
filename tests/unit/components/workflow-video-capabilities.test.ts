import { describe, expect, it } from 'vitest'
import {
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
})
