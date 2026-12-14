import { describe, expect, it } from 'vitest'
import {
  DEFAULT_ASSET_IMAGE_CONCURRENCY,
  DEFAULT_ASSET_IMAGE_SECONDS,
  DEFAULT_STAGE_SECONDS,
  DEFAULT_VIDEO_TAKE_CONCURRENCY,
  DEFAULT_VIDEO_TAKE_SECONDS,
  estimateLlmProgress,
  estimateMediaProgress,
  estimateStageActionSeconds,
  expectedStageSeconds,
  expectedTakeSeconds,
  formatCny,
  formatPoints,
  formatPointsFromCny,
  formatRemaining,
  median,
} from '@/lib/batch-workflow/progress-estimate'

describe('estimateLlmProgress', () => {
  it('is linear to 90% at the expected duration', () => {
    expect(estimateLlmProgress(0, 30)).toMatchObject({ percent: 0, overtime: false })
    expect(estimateLlmProgress(15, 30)).toMatchObject({ percent: 45, remainingSec: 15 })
    expect(estimateLlmProgress(30, 30).percent).toBe(90)
  })
  it('creeps but never reaches 100 once overtime', () => {
    const slow = estimateLlmProgress(300, 30)
    expect(slow.overtime).toBe(true)
    expect(slow.remainingSec).toBeNull()
    expect(slow.percent).toBeGreaterThan(90)
    expect(slow.percent).toBeLessThan(100)
  })
  it('keeps a floor on remaining time', () => {
    expect(estimateLlmProgress(29, 30).remainingSec).toBe(5)
  })
})

describe('estimateMediaProgress', () => {
  const now = 1_000_000
  it('counts finished jobs fully and pending jobs partially', () => {
    const view = estimateMediaProgress({ total: 4, done: 2, pending: [{ startedAtMs: now - 30_000 }, { startedAtMs: now }], expectedSec: 60, nowMs: now })
    expect(view.percent).toBe(Math.round(((2 + 0.5) / 4) * 100))
    expect(view.remainingSec).toBe(60)
  })
  it('reports unknown remaining when every job is overdue', () => {
    const view = estimateMediaProgress({ total: 2, done: 0, pending: [{ startedAtMs: now - 200_000 }], expectedSec: 60, nowMs: now })
    expect(view.remainingSec).toBeNull()
    expect(view.overtime).toBe(true)
    expect(view.percent).toBeLessThan(100)
  })
  it('has no ETA when nothing is pending', () => {
    expect(estimateMediaProgress({ total: 3, done: 3, pending: [], expectedSec: 60, nowMs: now }).remainingSec).toBeNull()
  })
  it('caps partial credit and adds queued waves for multi-wave video batches', () => {
    const pending = Array.from({ length: 12 }, () => ({ startedAtMs: now - 30_000 }))
    const view = estimateMediaProgress({ total: 12, done: 0, pending, expectedSec: 60, nowMs: now, concurrency: 4 })
    expect(view.percent).toBe(17)
    expect(view.remainingSec).toBe(150)
    expect(view.overtime).toBe(false)
  })
  it('keeps 105-shot video batches from hitting 90% overtime after 2 minutes', () => {
    const pending = Array.from({ length: 105 }, () => ({ startedAtMs: now - 120_000 }))
    const view = estimateMediaProgress({ total: 105, done: 0, pending, expectedSec: 165, nowMs: now, concurrency: 4 })
    expect(view.percent).toBe(3)
    expect(view.overtime).toBe(false)
    expect(view.remainingSec).toBe(45 + 26 * 165)
  })
  it('accounts for image worker concurrency waves when 20 asset images are queued', () => {
    const pending = Array.from({ length: 20 }, () => ({ startedAtMs: now - 15_000 }))
    const view = estimateMediaProgress({ total: 20, done: 0, pending, expectedSec: 35, nowMs: now, concurrency: 6 })
    expect(view.percent).toBe(13)
    expect(view.remainingSec).toBe(20 + 3 * 35)
    expect(view.overtime).toBe(false)
  })
})

describe('calibration', () => {
  it('uses calibrated prod defaults', () => {
    expect(DEFAULT_STAGE_SECONDS).toEqual({
      script_analysis: 120,
      script_rewrite: 110,
      asset_extraction: 100,
      storyboard: 150,
      video_gen: 165,
    })
    expect(DEFAULT_ASSET_IMAGE_SECONDS).toBe(35)
    expect(DEFAULT_VIDEO_TAKE_SECONDS).toBe(165)
    expect(DEFAULT_ASSET_IMAGE_CONCURRENCY).toBe(6)
    expect(DEFAULT_VIDEO_TAKE_CONCURRENCY).toBe(4)
  })
  it('uses the median of finished executions and ignores trivial ones', () => {
    const items = [10_000, 50_000, 1_000].map((durationMs) => ({ stageStates: { storyboard: { status: 'completed', durationMs } } })) as never[]
    expect(expectedStageSeconds('storyboard', items)).toBe(30)
  })
  it('falls back to defaults without samples', () => {
    expect(expectedStageSeconds('script_analysis', [])).toBe(DEFAULT_STAGE_SECONDS.script_analysis)
    expect(expectedTakeSeconds([])).toBe(DEFAULT_VIDEO_TAKE_SECONDS)
  })
  it('derives take time from submit→complete', () => {
    const takes = [{ status: 'ready', submittedAt: '2026-11-29T00:00:00Z', completedAt: '2026-11-29T00:01:30Z' }, { status: 'processing', submittedAt: '2026-11-29T00:00:00Z' }]
    expect(expectedTakeSeconds([{ stageOutputs: { video_gen: { shots: [{ takes }] } } }] as never[])).toBe(90)
  })
  it('median handles even counts', () => {
    expect(median([10, 20, 30, 40])).toBe(25)
    expect(median([])).toBeNull()
  })
})

describe('estimateStageActionSeconds', () => {
  it('handles S1 pasted scripts vs video duration and filters pasted sibling samples', () => {
    const pastedSibling = {
      inputPayload: { skipVideoAnalysis: true, pastedScript: '剧本' },
      stageStates: { script_analysis: { status: 'completed', durationMs: 2_500 } },
    }
    const pastedItem = { inputPayload: { pastedScript: '一段剧本文本' } }
    expect(estimateStageActionSeconds({ stage: 'script_analysis', items: [pastedSibling], item: pastedItem })).toBe(2)

    const videoItem120 = { inputPayload: { sourceType: 'video', sourceVideoUrl: 'https://x/v.mp4', sourceVideoDurationSec: 120 } }
    expect(estimateStageActionSeconds({ stage: 'script_analysis', items: [pastedSibling], item: videoItem120 })).toBe(96)
    expect(estimateStageActionSeconds({
      stage: 'script_analysis',
      items: [],
      item: { inputPayload: { sourceType: 'video', sourceVideoUrl: 'https://x/long.mp4', sourceVideoDurationSec: 1200 } },
    })).toBe(360)

    const videoSibling = {
      inputPayload: { sourceType: 'video', sourceVideoUrl: 'https://x/sib.mp4' },
      stageStates: { script_analysis: { status: 'completed', durationMs: 140_000 } },
    }
    expect(estimateStageActionSeconds({ stage: 'script_analysis', items: [pastedSibling, videoSibling], item: videoItem120 })).toBe(140)
    expect(estimateStageActionSeconds({ stage: 'script_analysis', items: [videoSibling], item: pastedItem })).toBe(2)
  })

  it('scales S2 script_rewrite from S1 beats and duration or uses sibling median', () => {
    expect(estimateStageActionSeconds({ stage: 'script_rewrite', items: [] })).toBe(110)
    expect(estimateStageActionSeconds({
      stage: 'script_rewrite',
      items: [],
      item: { stageOutputs: { script_analysis: { beats: Array(6).fill({}), estimatedDurationSec: 45 } } },
    })).toBe(55)
    expect(estimateStageActionSeconds({
      stage: 'script_rewrite',
      items: [],
      item: { stageOutputs: { script_analysis: { beats: Array(20).fill({}), estimatedDurationSec: 150 } } },
    })).toBe(95)
    expect(estimateStageActionSeconds({
      stage: 'script_rewrite',
      items: [],
      item: { stageOutputs: { script_analysis: { beats: Array(54).fill({}), estimatedDurationSec: 360 } } },
    })).toBe(155)
    const sibling = { stageStates: { script_rewrite: { status: 'waiting_review', durationMs: 88_000 } } }
    expect(estimateStageActionSeconds({
      stage: 'script_rewrite',
      items: [sibling],
      item: { stageOutputs: { script_analysis: { beats: Array(54).fill({}), estimatedDurationSec: 360 } } },
    })).toBe(88)
  })

  it('separates S3 image generation from S3 LLM extraction', () => {
    const llmSibling = { stageStates: { asset_extraction: { status: 'completed', durationMs: 105_000 } } }
    const withMissingAssets = {
      stageOutputs: {
        script_rewrite: { scenes: Array(20).fill({}) },
        asset_extraction: { items: Array(10).fill({ status: 'pending' }), totalCount: 10, readyCount: 2 },
      },
    }
    expect(estimateStageActionSeconds({ stage: 'asset_extraction', items: [llmSibling], item: withMissingAssets })).toBe(70)
    expect(estimateStageActionSeconds({ stage: 'asset_extraction', items: [llmSibling], item: withMissingAssets, action: 'generate_assets' })).toBe(70)
    expect(estimateStageActionSeconds({ stage: 'asset_extraction', items: [llmSibling], item: withMissingAssets, action: 'run' })).toBe(105)
    expect(estimateStageActionSeconds({
      stage: 'asset_extraction',
      items: [],
      item: { stageOutputs: { script_rewrite: { scenes: Array(40).fill({}) } } },
    })).toBe(109)
  })

  it('scales S4 storyboard by chunks/waves and blends sibling samples', () => {
    const shortItem = { stageOutputs: { script_rewrite: { scenes: Array(6).fill({}), estimatedDurationSec: 60 } } }
    const longItem = { stageOutputs: { script_rewrite: { scenes: Array(80).fill({}), estimatedDurationSec: 900 } } }
    expect(estimateStageActionSeconds({ stage: 'storyboard', items: [], item: shortItem })).toBe(65)
    expect(estimateStageActionSeconds({ stage: 'storyboard', items: [], item: longItem })).toBe(314)
    const sibling = { stageStates: { storyboard: { status: 'completed', durationMs: 200_000 } } }
    expect(estimateStageActionSeconds({ stage: 'storyboard', items: [sibling], item: longItem })).toBe(257)
  })

  it('scales S5 video_gen across concurrency waves and ignores HTTP dispatch durationMs', () => {
    const fastHttpItem = {
      stageStates: { video_gen: { status: 'running', durationMs: 320 } },
      stageOutputs: { storyboard: { shots: Array(105).fill({}) } },
    }
    expect(estimateStageActionSeconds({ stage: 'video_gen', items: [fastHttpItem], item: fastHttpItem })).toBe(27 * 165)
    const partialS5 = {
      stageOutputs: { video_gen: { totalCount: 105, readyCount: 100 } },
    }
    expect(estimateStageActionSeconds({ stage: 'video_gen', items: [], item: partialS5, takeSeconds: 150 })).toBe(2 * 150)
  })
})

describe('formatting', () => {
  it('formats remaining time in plain Chinese', () => {
    expect(formatRemaining(4)).toBe('不到 10 秒')
    expect(formatRemaining(42)).toBe('约 45 秒')
    expect(formatRemaining(80)).toBe('约 1 分 20 秒')
    expect(formatRemaining(120)).toBe('约 2 分钟')
    expect(formatRemaining(3600)).toBe('约 1 小时')
    expect(formatRemaining(3720)).toBe('约 1 小时')
    expect(formatRemaining(3900)).toBe('约 1 小时 5 分钟')
    expect(formatRemaining(4455)).toBe('约 1 小时 14 分钟')
    expect(formatRemaining(7200)).toBe('约 2 小时')
    expect(formatRemaining(null)).toContain('仍在处理')
  })
  it('formats CNY', () => {
    expect(formatCny(0.05)).toBe('¥0.05')
    expect(formatCny(0.004)).toBe('<¥0.01')
    expect(formatCny(37.6992, { approx: true })).toBe('约 ¥37.70')
    expect(formatCny(null)).toBe('—')
  })
  it('formats user-facing points (1 CNY = 100 积分) cleanly without showing RMB', () => {
    expect(formatPointsFromCny(6.09)).toBe('609 积分')
    expect(formatPointsFromCny(0.36)).toBe('36 积分')
    expect(formatPointsFromCny(0.002)).toBe('0.2 积分')
    expect(formatPointsFromCny(0.00004)).toBe('<0.01 积分')
    expect(formatPointsFromCny(18.4, { approx: true })).toBe('约 1,840 积分')
    expect(formatPointsFromCny(null)).toBe('—')
    expect(formatPoints(1250.5, { unit: false })).toBe('1,250.5')
  })
})
