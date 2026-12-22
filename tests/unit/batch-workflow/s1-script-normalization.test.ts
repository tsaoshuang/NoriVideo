import { describe, expect, it } from 'vitest'
import { normalizeStage1OriginalScript } from '@/lib/batch-workflow/executor'
import {
  MAX_RAW_ANALYSIS_TEXT_CHARS,
  truncateRawAnalysisText,
  type BatchItemDTO,
} from '@/lib/batch-workflow/types'

const dummyItem = {
  id: 'item-1',
  batchRunId: 'run-1',
  index: 0,
  title: '冬至',
  currentStage: 'script_analysis',
  status: 'running',
  inputPayload: { sourceType: 'video' },
  stageStates: {},
  stageOutputs: {},
  errorMessage: null,
} as unknown as BatchItemDTO

describe('S1 script normalization & rawAnalysisText truncation', () => {
  it('deterministically builds fullScriptText from beats even when raw.fullScriptText is distorted or abbreviated', () => {
    const artifact = normalizeStage1OriginalScript({
      raw: {
        title: '冬至',
        beats: [
          {
            beatIndex: 1,
            startSec: 0,
            endSec: 6,
            sceneHeading: '书房 · 夜',
            visualAction: '男主翻开《见人识相》。',
            dialogueLines: [
              { speaker: '男主', text: '这本书把人性写透了。', delivery: 'dialogue' },
            ],
          },
          {
            beatIndex: 2,
            startSec: 6,
            endSec: 12,
            sceneHeading: '客厅 · 夜',
            visualAction: '女主推门进来。',
            dialogueLines: [
              { speaker: '女主', text: '别看了，外面下雪了。', delivery: 'dialogue' },
            ],
          },
        ],
        fullScriptText: '模型私自缩写的梗概：男女主在家聊了一本书。',
      },
      rawText: '{}',
      item: dummyItem,
      durationSeconds: 12,
    })

    expect(artifact.fullScriptText).toContain('# 冬至')
    expect(artifact.fullScriptText).toContain('【拍1 · 00:00 - 00:06 · 书房 · 夜】')
    expect(artifact.fullScriptText).toContain('男主：这本书把人性写透了。')
    expect(artifact.fullScriptText).toContain('女主：别看了，外面下雪了。')
    expect(artifact.fullScriptText).not.toContain('模型私自缩写的梗概')
  })

  it('falls back to raw.fullScriptText or rawText when beats is empty', () => {
    const withRawScript = normalizeStage1OriginalScript({
      raw: {
        title: '冬至',
        beats: [],
        fullScriptText: '兜底完整剧本内容',
      },
      rawText: 'raw response text',
      item: dummyItem,
    })
    expect(withRawScript.fullScriptText).toBe('兜底完整剧本内容')

    const withRawText = normalizeStage1OriginalScript({
      raw: { title: '冬至', beats: [] },
      rawText: '  纯文本兜底内容  ',
      item: dummyItem,
    })
    expect(withRawText.fullScriptText).toBe('纯文本兜底内容')
  })

  it('relaxes rawAnalysisText truncation to MAX_RAW_ANALYSIS_TEXT_CHARS and marks truncation explicitly', () => {
    expect(MAX_RAW_ANALYSIS_TEXT_CHARS).toBeGreaterThanOrEqual(100_000)

    const mediumText = '甲'.repeat(35_000)
    expect(truncateRawAnalysisText(mediumText)).toBe(mediumText)

    const artifact = normalizeStage1OriginalScript({
      raw: { title: '长片', beats: [] },
      rawText: mediumText,
      item: dummyItem,
    })
    expect(artifact.rawAnalysisText).toBe(mediumText)

    const oversized = '乙'.repeat(MAX_RAW_ANALYSIS_TEXT_CHARS + 500)
    const truncated = truncateRawAnalysisText(oversized)
    expect(truncated.startsWith('乙'.repeat(MAX_RAW_ANALYSIS_TEXT_CHARS))).toBe(true)
    expect(truncated).toContain('[已截断')
    expect(truncated).toContain(String(oversized.length))
  })
})
