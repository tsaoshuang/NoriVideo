import { describe, expect, it } from 'vitest'
import {
  addUsage,
  buildRunCostSummary,
  buildStageCostPatch,
  computeLlmCostCny,
  estimateAssetImagesCostCny,
  estimateStageCostCny,
  resolveTaskCost,
} from '@/lib/batch-workflow/cost-estimate'
import { DEFAULT_WORKFLOW_MODEL_CONFIG, type BatchItemDTO } from '@/lib/batch-workflow/types'

const config = DEFAULT_WORKFLOW_MODEL_CONFIG

function item(overrides: Record<string, unknown>): BatchItemDTO {
  return { id: 'item-1', stageStates: {}, stageOutputs: {}, ...overrides } as unknown as BatchItemDTO
}

describe('computeLlmCostCny', () => {
  it('prices a catalog text model per million tokens', () => {
    // 1.0x default parity against upstream openlux::qwen3.8-max (4.0096 + 12.0289 = 16.0385)
    expect(computeLlmCostCny('nori::nori-gpt', { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(16.0385)
  })

  it('resolves a bare Ark model id', () => {
    expect(computeLlmCostCny('doubao-seed-2-1-pro-260628', { inputTokens: 1_000_000, outputTokens: 0 })).toBe(8.1)
  })

  it('returns null for unpriced or empty models instead of throwing', () => {
    expect(computeLlmCostCny('nori::does-not-exist', { inputTokens: 10, outputTokens: 10 })).toBeNull()
    expect(computeLlmCostCny('', { inputTokens: 10, outputTokens: 10 })).toBeNull()
  })
})

describe('buildStageCostPatch', () => {
  it('adds the latest cost on top of the previous cumulative total', () => {
    const usage = addUsage(addUsage(undefined, { inputTokens: 500_000, outputTokens: 0 }), { inputTokens: 500_000, outputTokens: 0 })
    expect(usage).toEqual({ inputTokens: 1_000_000, outputTokens: 0, calls: 2 })
    const patch = buildStageCostPatch({ costCnyTotal: 1 }, { usage, modelKey: 'nori::nori-gpt' })
    expect(patch).toMatchObject({ costCny: 4.0096, costCnyTotal: 5.0096 })
  })

  it('uses exact settled chargedCostCny directly when provided (100% wallet parity)', () => {
    const usage = { inputTokens: 16_602, outputTokens: 18_258, calls: 2 }
    const patch = buildStageCostPatch(
      { costCnyTotal: 0.0456 },
      { usage, modelKey: 'nori::nori-deepseek', chargedCostCny: 0.0647 },
    )
    expect(patch).toEqual({ usage, costCny: 0.0647, costCnyTotal: 0.1103 })
  })

  it('keeps usage but omits cost when the model is unpriced', () => {
    const usage = addUsage(undefined, { inputTokens: 10, outputTokens: 10 })
    const patch = buildStageCostPatch(undefined, { usage, modelKey: 'nori::nope' })
    expect(patch).toEqual({ usage })
  })

  it('is empty when no LLM call happened', () => {
    expect(buildStageCostPatch(undefined, {})).toEqual({})
  })
})

describe('resolveTaskCost', () => {
  const base = { billable: true, source: 'task', maxFrozenCost: 7.56 }
  it('uses the settled charge', () => {
    expect(resolveTaskCost({ id: 't', status: 'completed', billingInfo: { ...base, status: 'settled', chargedCost: 6.5 } })).toEqual({ cny: 6.5, basis: 'charged' })
  })
  it('falls back to the frozen quote while a task is running', () => {
    expect(resolveTaskCost({ id: 't', status: 'processing', billingInfo: { ...base, status: 'frozen' } })).toEqual({ cny: 7.56, basis: 'frozen' })
  })
  it('charges nothing for rolled back tasks', () => {
    expect(resolveTaskCost({ id: 't', status: 'failed', billingInfo: { ...base, status: 'rolled_back' } })).toEqual({ cny: 0, basis: 'charged' })
  })
  it('ignores non-billable tasks', () => {
    expect(resolveTaskCost({ id: 't', status: 'completed', billingInfo: { billable: false } })).toBeNull()
    expect(resolveTaskCost({ id: 't', status: 'completed', billingInfo: null })).toBeNull()
  })
})

describe('estimateStageCostCny', () => {
  it('quotes S5 as shots x per-take price (with distinct per-resolution pricing)', () => {
    // Default workflow video model is nori::wan3.0 -> topenrouter::wan3.0-video (4.3折: 480p 5s = ¥0.645, 720p = ¥1.29, 1080p = ¥2.58 at 1.0x)
    const oneShot = item({ stageOutputs: { storyboard: { shots: [{ durationSec: 5 }] } } })
    expect(estimateStageCostCny('video_gen', config, oneShot)).toBeCloseTo(0.645, 6)
    expect(estimateStageCostCny('video_gen', { ...config, videoResolution: '720p' }, oneShot)).toBeCloseTo(1.29, 6)
    expect(estimateStageCostCny('video_gen', { ...config, videoResolution: '1080p' }, oneShot)).toBeCloseTo(2.58, 6)
    expect(estimateStageCostCny('video_gen', config)).toBeCloseTo(0.645 * 6, 4)
  })

  it('keeps S3 LLM-only and quotes missing images separately', () => {
    // Default workflow text is nori::nori-deepseek (openlux::deepseek-v4.1-flash: 0.6014 / 2.4058 at 1.0x), image is nori::nori-image-fast (0.2182 at 1.0x)
    const llmOnly = estimateStageCostCny('asset_extraction', config, item({ stageOutputs: { asset_extraction: { items: [{ status: 'pending' }] } } }))
    expect(llmOnly).toBeCloseTo(5_000 / 1e6 * 0.6014 + 2_500 / 1e6 * 2.4058, 4)
    const two = item({ stageOutputs: { asset_extraction: { items: [{ status: 'pending' }, { status: 'failed' }, { status: 'ready' }] } } })
    expect(estimateAssetImagesCostCny(config, two)).toBeCloseTo(0.2182 * 2, 4)
    expect(estimateAssetImagesCostCny(config, item({ stageOutputs: { asset_extraction: { items: [{ status: 'ready' }] } } }))).toBe(0)
  })

  it('skips S5 shots that already have a take in flight or ready', () => {
    const storyboard = { shots: [{ shotId: 'a', durationSec: 5 }, { shotId: 'b', durationSec: 5 }] }
    const video_gen = { shots: [{ shotId: 'a', takes: [{ status: 'processing' }] }] }
    expect(estimateStageCostCny('video_gen', config, item({ stageOutputs: { storyboard, video_gen } }))).toBeCloseTo(0.645, 6)
  })

  it('returns 0 for S1 script_analysis in pasted_script / skipVideoAnalysis mode, and quotes video mode normally', () => {
    const pastedOutputItem = item({ stageOutputs: { script_analysis: { sourceMode: 'pasted_script' } } })
    const pastedInputItem = item({ inputPayload: { sourceType: 'pasted_script', skipVideoAnalysis: true } })
    const videoItem = item({ stageOutputs: { script_analysis: { sourceMode: 'video_analysis' } } })

    expect(estimateStageCostCny('script_analysis', config, pastedOutputItem)).toBe(0)
    expect(estimateStageCostCny('script_analysis', config, pastedInputItem)).toBe(0)
    expect(estimateStageCostCny('script_analysis', config, videoItem)).toBeGreaterThan(0)
  })

  it('returns null when the video model has no price', () => {
    expect(estimateStageCostCny('video_gen', { ...config, videoModelKey: 'nori::nope' })).toBeNull()
  })
})

describe('buildRunCostSummary', () => {
  it('sums stage LLM cost with settled and frozen media tasks', () => {
    const summary = buildRunCostSummary({
      modelConfig: config,
      items: [item({
        stageStates: {
          script_analysis: { costCnyTotal: 0.3, usage: { inputTokens: 1, outputTokens: 1, calls: 1 }, modelKey: 'x' },
          script_rewrite: { costCnyTotal: 0.1 },
        },
        stageOutputs: {
          asset_extraction: { items: [{ taskId: 'img-1', versions: [{ taskId: 'img-1' }, { taskId: 'img-2' }] }] },
          video_gen: { shots: [{ takes: [{ taskId: 'vid-1' }, { taskId: 'vid-2' }] }] },
        },
      })],
      tasks: [
        { id: 'img-1', status: 'completed', billingInfo: { billable: true, status: 'settled', chargedCost: 0.05, maxFrozenCost: 0.05 } },
        { id: 'img-2', status: 'completed', billingInfo: { billable: true, status: 'settled', chargedCost: 0.05, maxFrozenCost: 0.05 } },
        { id: 'vid-1', status: 'completed', billingInfo: { billable: true, status: 'settled', chargedCost: 7, maxFrozenCost: 7.56 } },
        { id: 'vid-2', status: 'processing', billingInfo: { billable: true, status: 'frozen', maxFrozenCost: 7.56 } },
      ],
    })
    expect(summary.byStage).toMatchObject({ script_analysis: 0.3, script_rewrite: 0.1, asset_extraction: 0.1, video_gen: 14.56 })
    expect(summary.total).toBeCloseTo(15.06, 4)
    expect(summary.pendingCny).toBe(7.56)
    expect(summary.items['item-1'].total).toBeCloseTo(15.06, 4)
    expect(summary.items['item-1'].pendingByStage).toMatchObject({ asset_extraction: 0, video_gen: 7.56 })
    expect(summary.estimates['item-1'].stages.video_gen).not.toBeNull()
    expect(summary.estimates['item-1'].assetImages).not.toBeNull()
  })
})
