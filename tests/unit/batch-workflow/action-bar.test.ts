import { describe, expect, it } from 'vitest'
import {
  STAGE_VERB,
  deriveActionBar,
  deriveStageSummary,
  humanizeStageError,
  type DeriveActionBarInput,
} from '@/components/batch-workflow/action-bar'
import type { BatchItemDTO } from '@/lib/batch-workflow/types'

const item = (overrides: {
  stageOutputs?: Record<string, unknown>
  inputPayload?: Record<string, unknown>
  currentStage?: string
} = {}): BatchItemDTO => ({
  id: 'item-1',
  batchRunId: 'run-1',
  index: 0,
  title: '测试条目',
  currentStage: overrides.currentStage ?? 'script_analysis',
  status: 'waiting_review',
  inputPayload: { sourceType: 'script', ...overrides.inputPayload },
  stageStates: {},
  stageOutputs: overrides.stageOutputs ?? {},
  errorMessage: null,
}) as unknown as BatchItemDTO

const s1 = {
  beats: [
    { beatIndex: 0, sceneHeading: '客厅 · 傍晚' },
    { beatIndex: 1, sceneHeading: '客厅 · 傍晚' },
    { beatIndex: 2, sceneHeading: '主卧 · 清晨' },
  ],
  fullScriptText: '【客厅·傍晚】……',
}
const s2 = { scenes: [{ sceneIndex: 0 }, { sceneIndex: 1 }], estimatedDurationSec: 44.4 }
const s3 = { items: [{ id: 'a-1' }, { id: 'a-2' }, { id: 'a-3' }], readyCount: 1, totalCount: 3, pendingCount: 2, failedCount: 0 }
const s4 = { shots: [{ shotId: 'shot-1' }, { shotId: 'shot-2' }], totalDurationSec: 43.6 }
const s5 = { shots: [{ shotId: 'shot-1' }, { shotId: 'shot-2' }], readyCount: 1, totalCount: 2, pendingCount: 1, failedCount: 0 }

const fullOutputs = { script_analysis: s1, script_rewrite: s2, asset_extraction: s3, storyboard: s4, video_gen: s5 }
const base = (input: Partial<DeriveActionBarInput> & { stage: DeriveActionBarInput['stage'] }): DeriveActionBarInput => ({
  item: item({ stageOutputs: fullOutputs }),
  running: false,
  ...input,
})

describe('STAGE_VERB', () => {
  it('keeps the five student verbs stable', () => {
    expect(STAGE_VERB).toEqual({
      script_analysis: '看懂',
      script_rewrite: '改编',
      asset_extraction: '配图',
      storyboard: '分镜',
      video_gen: '审片',
    })
  })
})

describe('deriveStageSummary', () => {
  it('handles missing item', () => {
    expect(deriveStageSummary('script_analysis', null)).toBe('还没有可执行的条目')
  })

  it('summarizes each stage from saved outputs', () => {
    const it1 = item({ stageOutputs: fullOutputs })
    expect(deriveStageSummary('script_analysis', it1)).toBe('2 个场景 · 3 个节拍')
    expect(deriveStageSummary('script_rewrite', it1)).toBe('2 场 · 约 44 秒')
    expect(deriveStageSummary('asset_extraction', it1)).toBe('3 个资产 · 已出图 1/3')
    expect(deriveStageSummary('storyboard', it1)).toBe('2 个镜头 · 约 44 秒')
    expect(deriveStageSummary('video_gen', it1)).toBe('已出片 1/2 · 1 镜生成中')
  })

  it('appends failure counts when present', () => {
    const it1 = item({
      stageOutputs: {
        ...fullOutputs,
        asset_extraction: { ...s3, failedCount: 1 },
        video_gen: { ...s5, readyCount: 0, pendingCount: 1, failedCount: 1 },
      },
    })
    expect(deriveStageSummary('asset_extraction', it1)).toBe('3 个资产 · 已出图 1/3 · 1 张失败')
    expect(deriveStageSummary('video_gen', it1)).toBe('已出片 0/2 · 1 镜失败')
  })

  it('falls back to idle wording', () => {
    const empty = item({ inputPayload: { pastedScript: '  剧本内容  ' } })
    expect(deriveStageSummary('script_analysis', empty)).toBe('已粘贴剧本 · 还没开始')
    expect(deriveStageSummary('script_rewrite', empty)).toBe('还没开始')
    expect(deriveStageSummary('video_gen', item())).toBe('还没开始')
    const storyboardOnly = item({ stageOutputs: { storyboard: s4 } })
    expect(deriveStageSummary('video_gen', storyboardOnly)).toBe('2 个镜头待出片')
  })
})

describe('deriveActionBar', () => {
  it('returns no primary for a missing item', () => {
    const state = deriveActionBar({ item: null, stage: 'script_analysis', running: false })
    expect(state.primary).toBeNull()

  })

  it('offers a run action with estimate footnote for idle stages', () => {
    const state = deriveActionBar(base({ stage: 'script_analysis', item: item({ inputPayload: { pastedScript: '剧本' } }), estimate: { seconds: 20, cny: 0.4 } }))
    expect(state.primary).toMatchObject({ kind: 'run', label: '开始看懂', disabled: false })
    expect(state.primary?.footnote).toBe('约 20 秒 · 预估消耗 40 积分')
  })

  it('disables run and explains why when the source is missing', () => {
    const state = deriveActionBar(base({ stage: 'script_analysis', item: item() }))
    expect(state.primary?.kind).toBe('run')
    expect(state.primary?.disabled).toBe(true)
    expect(state.primary?.footnote).toContain('上传参考视频或粘贴剧本')
  })

  it('formats sub-cent estimates honestly', () => {
    const state = deriveActionBar(base({
      stage: 'script_rewrite',
      item: item({ stageOutputs: { script_analysis: s1 } }),
      estimate: { seconds: 0.4, cny: 0.002 },
    }))
    expect(state.primary?.kind).toBe('run')
    expect(state.primary?.footnote).toBe('约 1 秒 · 预估消耗 0.2 积分')
  })

  it('offers approve with the next stage once output exists', () => {
    for (const [stage, label, next] of [
      ['script_analysis', '下一步：改编剧本', 'script_rewrite'],
      ['script_rewrite', '下一步：配图', 'asset_extraction'],
      ['storyboard', '下一步：生成视频', 'video_gen'],
    ] as const) {
      const state = deriveActionBar(base({ stage }))
      expect(state.primary).toMatchObject({ kind: 'approve', label, disabled: false, nextStage: next })
    }
  })

  it('prefers a non-empty draft over saved output', () => {
    const state = deriveActionBar(base({
      stage: 'script_analysis',
      item: item({ inputPayload: { pastedScript: '剧本' } }),
      draft: { beats: [{ beatIndex: 0, sceneHeading: '客厅' }] },
    }))
    expect(state.primary?.kind).toBe('approve')
  })

  it('reports running state with stage-specific footnotes', () => {
    const video = deriveActionBar(base({ stage: 'video_gen', running: true }))
    expect(video.primary).toMatchObject({ label: '审片中…', disabled: true })
    expect(video.primary?.footnote).toBe('任务会持续刷新，完成后自动更新')

    const assets = deriveActionBar(base({ stage: 'asset_extraction', running: true }))
    expect(assets.primary).toMatchObject({ label: '配图中…', kind: 'generate_assets' })
    expect(assets.primary?.footnote).toBe('正在出图，逐格完成后自动点亮')

    const s1Run = deriveActionBar(base({ stage: 'script_analysis', running: true }))
    expect(s1Run.primary?.footnote).toBe('通常 20–60 秒，完成后可复核')

    const s4EstimatedRun = deriveActionBar(base({ stage: 'storyboard', running: true, estimate: { seconds: 150 } }))
    expect(s4EstimatedRun.primary?.footnote).toBe('预计约 2 分 30 秒，完成后可复核')

    const s1PastedRun = deriveActionBar(base({ stage: 'script_analysis', running: true, estimate: { seconds: 2 } }))
    expect(s1PastedRun.primary?.footnote).toBe('预计不到 10 秒，完成后可复核')
  })

  describe('asset_extraction', () => {
    it('starts from an empty asset list', () => {
      const state = deriveActionBar(base({
        stage: 'asset_extraction',
        item: item({ stageOutputs: { script_rewrite: s2 } }),
      }))
      expect(state.primary).toMatchObject({ kind: 'run', label: '开始配图', disabled: false })
    })

    it('blocks extraction without any upstream script', () => {
      const state = deriveActionBar(base({ stage: 'asset_extraction', item: item() }))
      expect(state.primary?.kind).toBe('run')
      expect(state.primary?.disabled).toBe(true)
      expect(state.primary?.footnote).toBeTruthy()
    })

    it('offers to continue missing images, first run phrased as 缺 N 张', () => {
      const fresh = deriveActionBar(base({
        stage: 'asset_extraction',
        item: item({ stageOutputs: { ...fullOutputs, asset_extraction: { ...s3, readyCount: 0, pendingCount: 3 } } }),
      }))
      expect(fresh.primary).toMatchObject({ kind: 'generate_assets', label: '开始出图（缺 3 张）', disabled: false })

      const resumed = deriveActionBar(base({
        stage: 'asset_extraction',
        item: item({ stageOutputs: { ...fullOutputs, asset_extraction: { ...s3, readyCount: 2, pendingCount: 1 } } }),
      }))
      expect(resumed.primary?.label).toBe('继续出图（剩 1 张）')
    })

    it('approves once every asset is ready', () => {
      const state = deriveActionBar(base({
        stage: 'asset_extraction',
        item: item({ stageOutputs: { ...fullOutputs, asset_extraction: { ...s3, readyCount: 3, pendingCount: 0 } } }),
      }))
      expect(state.primary).toMatchObject({ kind: 'approve', label: '下一步：排分镜', nextStage: 'storyboard' })
    })
  })

  describe('video_gen', () => {
    it('blocks generation without a storyboard', () => {
      const state = deriveActionBar(base({ stage: 'video_gen', item: item() }))
      expect(state.primary).toMatchObject({ kind: 'generate_videos', label: '生成视频', disabled: true })
      expect(state.primary?.footnote).toBeTruthy()
    })

    it('labels a fresh run with the full shot count', () => {
      const state = deriveActionBar(base({
        stage: 'video_gen',
        item: item({ stageOutputs: { storyboard: s4 } }),
        estimate: { seconds: 41, cny: 18.4 },
      }))
      expect(state.primary).toMatchObject({ kind: 'generate_videos', label: '生成全部 2 镜', disabled: false })
      expect(state.primary?.footnote).toBe('约 41 秒 · 预估消耗 1,840 积分')
    })

    it('labels a partial run with the remaining count', () => {
      const state = deriveActionBar(base({ stage: 'video_gen' }))
      expect(state.primary?.label).toBe('生成剩余 1 镜')
    })

    it('reports completion with a non-interactive primary', () => {
      const state = deriveActionBar(base({
        stage: 'video_gen',
        item: item({ stageOutputs: { ...fullOutputs, video_gen: { ...s5, readyCount: 2, pendingCount: 0 } } }),
      }))
      expect(state.primary).toMatchObject({ kind: 'none', label: '成片已就绪', disabled: true })
    })
  })
})

describe('humanizeStageError', () => {
  it.each([
    ['Request timed out after 60s', '等太久了'],
    ['上游超时', '等太久了'],
    ['insufficient balance', '积分不够了'],
    ['HTTP 429 Too Many Requests', '现在人多，稍等再试'],
    ['blocked by content policy', '内容没过审，改一下再试'],
    ['fetch failed', '网络不稳'],
    ['upstream 503', '网络不稳'],
    ['JSON parse error', '结果没整理好'],
    ['G1 缺少可核验的证据或检查范围不完整，已停止交付。', '剧本核验未通过，请检查源剧本或改编设定后重试'],
    ['G1 有阻断问题，请核对源稿或总纲后再运行。', '剧本核验未通过，请检查源剧本或改编设定后重试'],
    ['G1 有阻断问题（源事件与人物关系（P1）：源稿缺少关键人物动机），请核对源稿或总纲后再运行。', '剧本核验未通过：源事件与人物关系（P1）：源稿缺少关键人物动机'],
    ['G1 缺少可核验的证据或检查范围不完整（商品与承诺（证据不足）：缺少外部商品资料），已停止交付。', '剧本核验未通过：商品与承诺（证据不足）：缺少外部商品资料'],
    ['定向修订失败（场5 · visualAction）：原文不匹配，请人工处理。', '定向修订失败（场5 · visualAction）：原文不匹配'],
    ['定向修订失败（场1 · dialogue）：涉及受保护商品、价格或承诺篡改，请人工处理。', '定向修订失败（场1 · dialogue）：涉及受保护商品、价格或承诺篡改'],
    ['定向修订未产生有效修订（所有修改均与原文一致），请人工处理。', '定向修订未产生有效修订（所有修改均与原文一致）'],
    ['分阶段审核需要完整源节拍，请缩小选中章节范围。', '剧本核验未通过，请检查源剧本或改编设定后重试'],
    ['总纲商品保护未通过：原商品 → 新商品。已停止本次改编，请核对原商品。', '商品信息核验未通过，请核对原商品名称后重试'],
    ['第 1 段共 6 镜、27 秒，超过本段预算 25 秒。已保留原文，请核对分段和时长。', '部分分段时长超预算，请调优或重试'],
    ['something odd', '出了点问题'],
    ['', '出了点问题'],
    [null, '出了点问题'],
  ])('maps %s -> %s', (raw, expected) => {
    expect(humanizeStageError(raw)).toBe(expected)
  })
})

describe('deriveActionBar v2', () => {
  it('turns a stage error into a retry action with a human summary', () => {
    const state = deriveActionBar(base({
      stage: 'script_rewrite',
      stageError: 'Request timed out',
      estimate: { seconds: 30, cny: 0.05 },
    }))
    expect(state.tone).toBe('error')
    expect(state.summary).toBe('没成功：等太久了')
    expect(state.rawError).toBe('Request timed out')
    expect(state.primary).toMatchObject({ kind: 'retry', label: '再试一次', disabled: false })
    expect(state.primary?.footnote).toBe('约 30 秒 · 预估消耗 5 积分')
    expect(state.secondary).toBeNull()
  })

  it('lets running win over an old error', () => {
    const state = deriveActionBar(base({ stage: 'script_rewrite', running: true, stageError: 'boom' }))
    expect(state.tone).toBe('default')
    expect(state.summary).toBe('改编中…')
  })

  it('offers a redo for stale LLM stages and lets error win over stale', () => {
    const stale = deriveActionBar(base({ stage: 'storyboard', stale: true }))
    expect(stale.summary).toBe('上一步改过，这一步是旧的')
    expect(stale.primary).toMatchObject({ kind: 'run', label: '重做分镜', disabled: false })
    const both = deriveActionBar(base({ stage: 'storyboard', stale: true, stageError: 'x' }))
    expect(both.primary?.kind).toBe('retry')
  })

  it('does not treat a stale stage without output as stale', () => {
    const state = deriveActionBar(base({ stage: 'script_rewrite', item: item({ inputPayload: { pastedScript: '剧本' } }), stale: true }))
    expect(state.primary?.label).toBe('开始改编')
  })

  it('offers 「用这段剧本」 for an un-imported paste', () => {
    const state = deriveActionBar(base({
      stage: 'script_analysis',
      item: item({ inputPayload: { pastedScript: '剧本' } }),
      pendingScriptChars: 320,
    }))
    expect(state.summary).toBe('已粘贴 320 字')
    expect(state.primary).toMatchObject({ kind: 'import_source', label: '用这段剧本', footnote: '跳过看懂，直接改编' })
  })

  it('ignores the paste once S1 has output', () => {
    const state = deriveActionBar(base({ stage: 'script_analysis', pendingScriptChars: 50 }))
    expect(state.primary?.kind).toBe('approve')
  })

  describe('chain', () => {
    it('keeps approve unchained without the chain flag', () => {
      const state = deriveActionBar(base({ stage: 'script_analysis', nextEstimate: { seconds: 30, cny: 0.05 } }))
      expect(state.primary?.kind).toBe('approve')
      expect(state.primary?.chained).toBeUndefined()
      expect(state.secondary).toBeNull()
    })

    it('chains the cheap approvals and foretells the next stage cost', () => {
      const out = { script_analysis: s1 }
      const state = deriveActionBar(base({
        stage: 'script_analysis',
        item: item({ stageOutputs: out }),
        chain: true,
        nextEstimate: { seconds: 30, cny: 0.05 },
      }))
      expect(state.primary).toMatchObject({ kind: 'approve', label: '下一步：改编剧本', chained: true, nextStage: 'script_rewrite' })
      expect(state.primary?.footnote).toBe('约 30 秒 · 预估消耗 5 积分')
    })

    it('chains 配图 only once every image is ready', () => {
      const missing = deriveActionBar(base({ stage: 'asset_extraction', chain: true }))
      expect(missing.primary?.kind).toBe('generate_assets')
      expect(missing.primary?.chained).toBeUndefined()
      const ready = deriveActionBar(base({
        stage: 'asset_extraction',
        chain: true,
        item: item({ stageOutputs: { ...fullOutputs, storyboard: undefined, asset_extraction: { ...s3, readyCount: 3, pendingCount: 0 } } }),
      }))
      expect(ready.primary).toMatchObject({ kind: 'approve', chained: true, nextStage: 'storyboard' })
    })

    it('never chains into video generation', () => {
      const state = deriveActionBar(base({ stage: 'storyboard', chain: true, nextEstimate: { seconds: 41, cny: 18 } }))
      expect(state.primary).toMatchObject({ kind: 'approve', label: '下一步：生成视频' })
      expect(state.primary?.chained).toBeUndefined()
      expect(state.primary?.footnote).toBeUndefined()
    })

    it('only jumps when the next stage already has output', () => {
      const state = deriveActionBar(base({ stage: 'script_analysis', chain: true, nextEstimate: { seconds: 30, cny: 0.05 } }))
      expect(state.primary?.kind).toBe('approve')
      expect(state.primary?.chained).toBeUndefined()
    })

    it('shows cost under the paid image and video actions and formats >= 60s durations cleanly', () => {
      const assets = deriveActionBar(base({ stage: 'asset_extraction', chain: true, estimate: { seconds: 60, cny: 1.2 } }))
      expect(assets.primary?.footnote).toBe('约 1 分钟 · 预估消耗 120 积分')
      const longAssets = deriveActionBar(base({ stage: 'asset_extraction', chain: true, estimate: { seconds: 180, cny: 1.2 } }))
      expect(longAssets.primary?.footnote).toBe('约 3 分钟 · 预估消耗 120 积分')
      const videos = deriveActionBar(base({ stage: 'video_gen', chain: true, estimate: { seconds: 41, cny: 18.4 } }))
      expect(videos.primary?.footnote).toBe('约 41 秒 · 预估消耗 1,840 积分')
      const longVideos = deriveActionBar(base({ stage: 'video_gen', chain: true, estimate: { seconds: 3900, cny: 18.4 } }))
      expect(longVideos.primary?.footnote).toBe('约 1 小时 5 分钟 · 预估消耗 1,840 积分')
    })
  })

  describe('secondary regen', () => {
    it.each(['script_analysis', 'script_rewrite'] as const)('offers 重新生成 for %s with output', (stage) => {
      const state = deriveActionBar(base({ stage, chain: true }))
      expect(state.secondary).toEqual({ kind: 'regen', label: '重新生成' })
    })

    it('hides duplicate bottom-bar secondary regen for storyboard (handled by sticky top split button), idle, running, error, and 配图/审片', () => {
      const bare = item({ inputPayload: { pastedScript: '剧本' } })
      expect(deriveActionBar(base({ stage: 'storyboard', chain: true })).secondary).toBeNull()
      expect(deriveActionBar(base({ stage: 'script_rewrite', item: bare, chain: true })).secondary).toBeNull()
      expect(deriveActionBar(base({ stage: 'script_rewrite', running: true, chain: true })).secondary).toBeNull()
      expect(deriveActionBar(base({ stage: 'script_rewrite', stageError: 'x', chain: true })).secondary).toBeNull()
      expect(deriveActionBar(base({ stage: 'asset_extraction', chain: true })).secondary).toBeNull()
      expect(deriveActionBar(base({ stage: 'video_gen', chain: true })).secondary).toBeNull()
    })
  })

  describe('progress', () => {
    it('counts images while 配图 runs', () => {
      const state = deriveActionBar(base({ stage: 'asset_extraction', running: true }))
      expect(state.summary).toBe('配图中 1/3')
      expect(state.progress).toEqual({ done: 1, total: 3 })
    })

    it('counts videos while 审片 runs', () => {
      const state = deriveActionBar(base({ stage: 'video_gen', running: true }))
      expect(state.progress).toEqual({ done: 1, total: 2 })
    })

    it('is indeterminate for LLM stages and idle otherwise', () => {
      expect(deriveActionBar(base({ stage: 'storyboard', running: true })).progress).toEqual({ done: 0, total: 0 })
      expect(deriveActionBar(base({ stage: 'storyboard' })).progress).toBeNull()
    })
  })
})
