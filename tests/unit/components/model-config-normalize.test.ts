import { describe, expect, it } from 'vitest'
import {
  normalizeImageAspectRatioForOptions,
  normalizeImageDraftForModel,
  normalizeVideoAspectRatioForOptions,
  normalizeVideoDraftForModel,
  resolveImageAspectRatioOptions,
  resolveVideoAspectRatioOptions,
} from '@/components/batch-workflow/model-config-normalize'
import { normalizeImageAspectRatio, normalizeWorkflowModelConfig } from '@/lib/batch-workflow/types'

const baseDraft = {
  videoAspectRatio: '16:9',
  videoResolution: '1080p',
  videoDurationSeconds: 12,
  videoInputMode: 'firstlastframe',
  videoGenerateAudio: true,
} as const

describe('normalizeVideoDraftForModel', () => {
  it('keeps every field when the new model supports them', () => {
    const next = normalizeVideoDraftForModel(baseDraft, {
      resolutionOptions: ['720p', '1080p'],
      aspectRatioOptions: ['16:9', '9:16'],
      durationOptions: [4, 8, 12],
      firstLastFrame: true,
      supportGenerateAudio: true,
    })
    expect(next).toEqual(baseDraft)
  })

  it('normalizes aspect ratio, resolution and duration for a weaker model', () => {
    const next = normalizeVideoDraftForModel(baseDraft, {
      resolutionOptions: ['720p'],
      aspectRatioOptions: ['9:16', '1:1'],
      durationOptions: [4, 6, 8],
      firstLastFrame: false,
      supportGenerateAudio: false,
    })
    expect(next.videoResolution).toBe('720p')
    expect(next.videoAspectRatio).toBe('9:16')
    expect(next.videoDurationSeconds).toBe(8)
    expect(next.videoInputMode).toBe('image')
    expect(next.videoGenerateAudio).toBe(false)
  })

  it('prefers 9:16 fallback when adaptive or another unsupported video ratio is normalized', () => {
    const next = normalizeVideoDraftForModel({
      ...baseDraft,
      videoAspectRatio: 'adaptive',
    }, {
      resolutionOptions: ['480p'],
      aspectRatioOptions: ['16:9', '9:16', '1:1'],
      durationOptions: [5],
      firstLastFrame: false,
      supportGenerateAudio: false,
    })
    expect(next.videoAspectRatio).toBe('9:16')
  })

  it('picks the closest supported duration instead of clamping to a range', () => {
    const next = normalizeVideoDraftForModel({ ...baseDraft, videoDurationSeconds: 7 }, {
      resolutionOptions: [],
      aspectRatioOptions: [],
      durationOptions: [4, 10],
      firstLastFrame: true,
      supportGenerateAudio: true,
    })
    expect(next.videoDurationSeconds).toBe(4)
  })

  it('uses conservative defaults for unknown capabilities', () => {
    const next = normalizeVideoDraftForModel(baseDraft, {
      resolutionOptions: [],
      aspectRatioOptions: [],
      durationOptions: [],
      firstLastFrame: false,
      supportGenerateAudio: false,
    })
    expect(next.videoResolution).toBe('1080p')
    expect(next.videoAspectRatio).toBe('16:9')
    expect(next.videoInputMode).toBe('image')
    expect(next.videoGenerateAudio).toBe(false)
  })

  it('matches resolution case-insensitively and prefers 480p fallback when unsupported', () => {
    const matched = normalizeVideoDraftForModel({ ...baseDraft, videoResolution: '480p' }, {
      resolutionOptions: ['480P', '720P', '1080P'],
      aspectRatioOptions: ['16:9'],
      durationOptions: [5, 10],
      firstLastFrame: true,
      supportGenerateAudio: true,
    })
    expect(matched.videoResolution).toBe('480P')

    const fallback = normalizeVideoDraftForModel({ ...baseDraft, videoResolution: '4K' }, {
      resolutionOptions: ['480p', '720p', '1080p'],
      aspectRatioOptions: ['16:9'],
      durationOptions: [5, 10],
      firstLastFrame: true,
      supportGenerateAudio: true,
    })
    expect(fallback.videoResolution).toBe('480p')
  })

  it('clamps out-of-range durations into the safe 4-15s window when options are unknown', () => {
    const next = normalizeVideoDraftForModel({ ...baseDraft, videoDurationSeconds: 40 }, {
      resolutionOptions: [],
      aspectRatioOptions: [],
      durationOptions: [],
      firstLastFrame: true,
      supportGenerateAudio: true,
    })
    expect(next.videoDurationSeconds).toBe(15)
  })

  it('degrades both firstlastframe and image to text when firstFrame is false', () => {
    const fromFlf = normalizeVideoDraftForModel(baseDraft, {
      resolutionOptions: ['480p'],
      aspectRatioOptions: ['9:16'],
      durationOptions: [5],
      firstLastFrame: true,
      firstFrame: false,
      supportGenerateAudio: false,
    })
    expect(fromFlf.videoInputMode).toBe('text')

    const fromImage = normalizeVideoDraftForModel({ ...baseDraft, videoInputMode: 'image' }, {
      resolutionOptions: ['480p'],
      aspectRatioOptions: ['9:16'],
      durationOptions: [5],
      firstLastFrame: false,
      firstFrame: false,
      supportGenerateAudio: false,
    })
    expect(fromImage.videoInputMode).toBe('text')

    const keepsImageWhenSupported = normalizeVideoDraftForModel(baseDraft, {
      resolutionOptions: ['480p'],
      aspectRatioOptions: ['9:16'],
      durationOptions: [5],
      firstLastFrame: false,
      firstFrame: true,
      supportGenerateAudio: false,
    })
    expect(keepsImageWhenSupported.videoInputMode).toBe('image')
  })

  it('respects continuous maxDurationSec and minDurationSec bounds without false clamping to 15', () => {
    const continuousOnly = normalizeVideoDraftForModel({ ...baseDraft, videoDurationSeconds: 20 }, {
      resolutionOptions: [],
      aspectRatioOptions: [],
      durationOptions: [],
      minDurationSec: 2,
      maxDurationSec: 30,
      firstLastFrame: true,
      supportGenerateAudio: true,
    })
    expect(continuousOnly.videoDurationSeconds).toBe(20)

    const extendedDiscrete = normalizeVideoDraftForModel({ ...baseDraft, videoDurationSeconds: 20 }, {
      resolutionOptions: [],
      aspectRatioOptions: [],
      durationOptions: [4, 5, 10, 15],
      minDurationSec: 4,
      maxDurationSec: 25,
      firstLastFrame: true,
      supportGenerateAudio: true,
    })
    expect(extendedDiscrete.videoDurationSeconds).toBe(20)

    const clampedToExtendedMax = normalizeVideoDraftForModel({ ...baseDraft, videoDurationSeconds: 32 }, {
      resolutionOptions: [],
      aspectRatioOptions: [],
      durationOptions: [4, 5, 10, 15],
      minDurationSec: 4,
      maxDurationSec: 25,
      firstLastFrame: true,
      supportGenerateAudio: true,
    })
    expect(clampedToExtendedMax.videoDurationSeconds).toBe(25)
  })

  it('defaults videoGenerateAudio back to true when resetAudioToDefault is enabled and model supports audio', () => {
    const mutedDraft = { ...baseDraft, videoGenerateAudio: false }
    const preserved = normalizeVideoDraftForModel(mutedDraft, {
      resolutionOptions: ['720p'],
      aspectRatioOptions: ['9:16'],
      durationOptions: [5],
      firstLastFrame: true,
      supportGenerateAudio: true,
    })
    expect(preserved.videoGenerateAudio).toBe(false)

    const resetOnAudioModel = normalizeVideoDraftForModel(mutedDraft, {
      resolutionOptions: ['720p'],
      aspectRatioOptions: ['9:16'],
      durationOptions: [5],
      firstLastFrame: true,
      supportGenerateAudio: true,
    }, { resetAudioToDefault: true })
    expect(resetOnAudioModel.videoGenerateAudio).toBe(true)

    const offOnSilentModel = normalizeVideoDraftForModel(baseDraft, {
      resolutionOptions: ['720p'],
      aspectRatioOptions: ['9:16'],
      durationOptions: [5],
      firstLastFrame: false,
      supportGenerateAudio: false,
    }, { resetAudioToDefault: true })
    expect(offOnSilentModel.videoGenerateAudio).toBe(false)
  })
})

describe('resolveImageAspectRatioOptions & resolveVideoAspectRatioOptions', () => {
  it('keeps 16:9 first for gpt-image-2.5* and aliased options while excluding 21:9', () => {
    const direct = resolveImageAspectRatioOptions({ modelKey: 'bopbop::gpt-image-2.5' })
    expect(direct[0]).toBe('16:9')
    expect(direct).not.toContain('21:9')
    expect(direct).toContain('3:2')
    expect(direct).toContain('2:3')

    const aliased = resolveImageAspectRatioOptions({
      modelKey: 'nori::nori-image-fast',
      options: { aspectRatio: ['1:1', '3:2', '2:3', '16:9', '9:16', '4:3', '3:4'] },
    })
    expect(aliased[0]).toBe('16:9')
    expect(aliased).not.toContain('21:9')
    expect(aliased).toContain('3:2')

    const standard = resolveImageAspectRatioOptions({ modelKey: 'nori::nori-image' })
    expect(standard[0]).toBe('16:9')
    expect(standard).toContain('21:9')
  })

  it('keeps 9:16 first for video models and omits adaptive when unsupported', () => {
    const seedance25 = resolveVideoAspectRatioOptions({
      modelKey: 'bopbop::seedance2.5',
      supportsAdaptiveAspectRatio: false,
      options: { aspectRatio: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'] },
    })
    expect(seedance25[0]).toBe('9:16')
    expect(seedance25).not.toContain('adaptive')

    const seedance20 = resolveVideoAspectRatioOptions({
      modelKey: 'bopbop::seedance2.0',
      supportsAdaptiveAspectRatio: true,
      options: { aspectRatio: ['16:9', '9:16', 'adaptive'] },
    })
    expect(seedance20[0]).toBe('9:16')
    expect(seedance20).toContain('adaptive')
  })

  it('normalizes image and video ratios independently for creation vs popover modes', () => {
    const gptRatios = resolveImageAspectRatioOptions({ modelKey: 'bopbop::gpt-image-2.5' })
    expect(normalizeImageAspectRatioForOptions('auto', gptRatios, { allowAuto: false })).toBe('16:9')
    expect(normalizeImageAspectRatioForOptions('auto', gptRatios, { allowAuto: true })).toBe('auto')
    expect(normalizeImageAspectRatioForOptions('21:9', gptRatios, { allowAuto: true })).toBe('16:9')
    expect(normalizeImageAspectRatioForOptions('3:2', gptRatios, { allowAuto: false })).toBe('3:2')

    const videoRatios = resolveVideoAspectRatioOptions({ modelKey: 'bopbop::seedance2.5' })
    expect(normalizeVideoAspectRatioForOptions('adaptive', videoRatios)).toBe('9:16')
    expect(normalizeVideoAspectRatioForOptions('16:9', videoRatios)).toBe('16:9')
  })

  it('normalizes image draft when switching to a stricter image model', () => {
    const next = normalizeImageDraftForModel(
      { imageAspectRatio: '21:9', imageResolution: '2K', imageQuality: 'high' },
      {
        aspectRatioOptions: ['16:9', '1:1', '3:2', '2:3', '9:16', '4:3', '3:4'],
        resolutionOptions: ['1K'],
        qualityOptions: ['low', 'medium'],
      },
      { allowAuto: true },
    )
    expect(next).toEqual({
      imageAspectRatio: '16:9',
      imageResolution: '1K',
      imageQuality: 'low',
    })
  })
})

describe('normalizeImageAspectRatio & workflow modelConfig', () => {
  it('defaults imageAspectRatio to 16:9 and preserves valid image ratios including 3:2/2:3 and explicit auto', () => {
    expect(normalizeImageAspectRatio(undefined)).toBe('16:9')
    expect(normalizeImageAspectRatio('adaptive')).toBe('auto')
    expect(normalizeImageAspectRatio('auto')).toBe('auto')
    expect(normalizeImageAspectRatio('16:9')).toBe('16:9')
    expect(normalizeImageAspectRatio('3:4')).toBe('3:4')
    expect(normalizeImageAspectRatio('3:2')).toBe('3:2')
    expect(normalizeImageAspectRatio('2:3')).toBe('2:3')
    expect(normalizeImageAspectRatio('bogus', '1:1')).toBe('1:1')

    const defaults = normalizeWorkflowModelConfig({})
    expect(defaults.imageAspectRatio).toBe('16:9')
    expect(defaults.videoAspectRatio).toBe('9:16')
    expect(normalizeWorkflowModelConfig({ imageAspectRatio: 'auto' }).imageAspectRatio).toBe('auto')
    expect(normalizeWorkflowModelConfig({ imageAspectRatio: '3:4', videoAspectRatio: '16:9' }).imageAspectRatio).toBe('3:4')
    expect(normalizeWorkflowModelConfig({ imageAspectRatio: '3:4', videoAspectRatio: '16:9' }).videoAspectRatio).toBe('16:9')
  })
})
