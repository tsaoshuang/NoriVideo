import { describe, expect, it } from 'vitest'
import { calcVideo } from '@/lib/billing/cost'
import { buildDefaultTaskBillingInfo } from '@/lib/billing/task-policy'
import { isSupportedModelProvider } from '@/lib/model-provider-contract'
import { buildRuntimeModelSummary } from '@/lib/platform-services/route-pricing-summary'
import { clampVideoResolutionForModel, estimateVideoTakeCostCny } from '@/lib/batch-workflow/cost-estimate'
import { TASK_TYPE } from '@/lib/task/types'

describe('BILLING_AND_ADMIN_BUG_TRACKER Batch 1 regressions', () => {
  it('BILL-002: audio runtime summary uses 1s unit matching fixedRetailPrice.flatCny', () => {
    const summary = buildRuntimeModelSummary({
      provider: 'kuaizi',
      modelId: 'seed-audio',
      type: 'audio',
    })
    expect(summary?.sampleUnit).toBe('秒')
    expect(summary?.sampleUpstreamCny).not.toBeNull()
    expect(summary!.sampleUpstreamCny!).toBeLessThan(0.1)
  })

  it('BILL-010: non-integer measured video duration snaps capability check for duration-priced models', () => {
    const cost = calcVideo('topenrouter::wan3.0-video', '720p', 1, {
      resolution: '720p',
      duration: 4.92,
      generateAudio: true,
    })
    expect(cost).toBeGreaterThan(0)
  })

  it('BILL-017: canvas video edit billing includes inputVideoSeconds in pre-freeze metadata', () => {
    const info = buildDefaultTaskBillingInfo(TASK_TYPE.CANVAS_VIDEO_OPERATION, {
      operation: 'video_edit',
      modelKey: 'topenrouter::wan3.0-video',
      parameters: {
        startMs: 0,
        endMs: 6000,
        resolution: '720p',
      },
    })
    expect(info?.billable).toBe(true)
    if (info?.billable) {
      expect(info.metadata?.inputVideoSeconds).toBe(6)
      expect(info.metadata?.containsVideoInput).toBe(true)
    }
  })

  it('BILL-034: REFERENCE_TO_CHARACTER bills as image generation unless extractOnly=true', () => {
    const imageInfo = buildDefaultTaskBillingInfo(TASK_TYPE.REFERENCE_TO_CHARACTER, {
      characterModel: 'openlux::gpt-image-2.5-flare',
      analysisModel: 'openlux::gemini-3.6-flash',
      count: 6,
    })
    expect(imageInfo?.billable).toBe(true)
    if (imageInfo?.billable) {
      expect(imageInfo.apiType).toBe('image')
      expect(imageInfo.quantity).toBe(6)
    }

    const extractOnlyInfo = buildDefaultTaskBillingInfo(TASK_TYPE.REFERENCE_TO_CHARACTER, {
      extractOnly: true,
      characterModel: 'openlux::gpt-image-2.5-flare',
      analysisModel: 'openlux::gemini-3.6-flash',
    })
    expect(extractOnlyInfo?.billable).toBe(true)
    if (extractOnlyInfo?.billable) {
      expect(extractOnlyInfo.apiType).toBe('text')
    }
  })

  it('BILL-037: delisted huimengi and ailink providers are no longer supported providers', () => {
    expect(isSupportedModelProvider('huimengi')).toBe(false)
    expect(isSupportedModelProvider('ailink')).toBe(false)
    expect(isSupportedModelProvider('openlux')).toBe(true)
    expect(isSupportedModelProvider('kuaizi')).toBe(true)
    expect(isSupportedModelProvider('topenrouter')).toBe(true)
  })

  it('BILL-040: clamps default 480p resolution for 720p/1080p-only video models so S5 quote never returns null', () => {
    expect(clampVideoResolutionForModel('kuaizi::happyhorse-1.0-t2v', '480p')).toBe('720p')
    const estimate = estimateVideoTakeCostCny({
      modelKey: 'kuaizi::happyhorse-1.0-t2v',
      resolution: '480p',
      durationSec: 5,
      generateAudio: false,
    })
    expect(estimate).not.toBeNull()
    expect(estimate!).toBeGreaterThan(0)
  })
})
