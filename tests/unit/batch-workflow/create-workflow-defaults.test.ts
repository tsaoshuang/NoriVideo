import { describe, expect, it } from 'vitest'
import {
  CREATE_WORKFLOW_DEFAULT_VIDEO_RESOLUTION,
  DEFAULT_WORKFLOW_MODEL_CONFIG,
  PREFERRED_CREATE_WORKFLOW_VIDEO_MODEL_KEYS,
  pickCreateWorkflowDefaultVideoModelKey,
} from '@/lib/batch-workflow/types'

describe('Create video workflow default resolution & Wan 3.0 model selection', () => {
  it('defaults workflow image/video aspect ratios separately (image 16:9, video 9:16) and video resolution to 480p', () => {
    expect(CREATE_WORKFLOW_DEFAULT_VIDEO_RESOLUTION).toBe('480p')
    expect(DEFAULT_WORKFLOW_MODEL_CONFIG.imageAspectRatio).toBe('16:9')
    expect(DEFAULT_WORKFLOW_MODEL_CONFIG.videoAspectRatio).toBe('9:16')
    expect(DEFAULT_WORKFLOW_MODEL_CONFIG.videoResolution).toBe('480p')
    expect(PREFERRED_CREATE_WORKFLOW_VIDEO_MODEL_KEYS[0]).toBe('nori::wan3.0')
    expect(PREFERRED_CREATE_WORKFLOW_VIDEO_MODEL_KEYS.some((key) => key.startsWith('huimengi::'))).toBe(false)
  })

  it('prefers Wan 3.0 customer model (nori::wan3.0) when available in catalog', () => {
    const models = [
      { modelKey: 'nori::norivideo2.5', name: 'Seedance 2.5', available: true },
      { modelKey: 'nori::wan3.0', name: 'Wan 3.0', available: true },
    ]
    expect(pickCreateWorkflowDefaultVideoModelKey(models, 'nori::norivideo2.5')).toBe('nori::wan3.0')
  })

  it('prefers internal topenrouter::wan3.0-video when customer alias is absent', () => {
    const models = [
      { modelKey: 'topenrouter::doubao-seedance-2-5-260628', name: 'Seedance 2.5', available: true },
      { modelKey: 'topenrouter::wan3.0-video', name: 'Wan 3.0 Video', available: true },
    ]
    expect(pickCreateWorkflowDefaultVideoModelKey(models, 'topenrouter::doubao-seedance-2-5-260628')).toBe('topenrouter::wan3.0-video')
  })

  it('matches Wan 3.0 by display name when team mapping uses a custom modelKey', () => {
    const models = [
      { modelKey: 'custom::seedance', name: 'Seedance 2.5', available: true },
      { modelKey: 'custom::wan-team', name: 'Wan3.0 高速版', available: true },
    ]
    expect(pickCreateWorkflowDefaultVideoModelKey(models, 'custom::seedance')).toBe('custom::wan-team')
  })

  it('falls back gracefully to fallbackPreferred or first available model when Wan 3.0 is unavailable', () => {
    const teamSeedanceOnly = [
      { modelKey: 'nori::wan3.0', name: 'Wan 3.0', available: false },
      { modelKey: 'topenrouter::doubao-seedance-2-5-260628', name: 'Seedance 2.5', available: true },
    ]
    expect(
      pickCreateWorkflowDefaultVideoModelKey(teamSeedanceOnly, 'topenrouter::doubao-seedance-2-5-260628'),
    ).toBe('topenrouter::doubao-seedance-2-5-260628')

    expect(pickCreateWorkflowDefaultVideoModelKey([])).toBe('nori::wan3.0')
  })
})
