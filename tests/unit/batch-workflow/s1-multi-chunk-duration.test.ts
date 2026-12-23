import { describe, expect, it, vi } from 'vitest'
import { splitScriptTextIntoChunks, standardizePastedScriptWithLlm } from '@/lib/batch-workflow/s1-text-script'
import type { WorkflowSkillDTO } from '@/lib/batch-workflow/types'

const skill = {
  id: 's1-skill',
  slug: 'sa-test',
  name: 'S1 测试',
  stage: 'script_analysis',
  version: 1,
  systemPrompt: '拆解剧本',
  fewShotExamples: [],
} as unknown as WorkflowSkillDTO

describe('S1 multi-chunk total duration aggregation', () => {
  it('uses full-script beat sum (175s) instead of chunk 1 partial estimatedDurationSec (61s) when merging 3 chunks', async () => {
    const chunk1Script = Array.from({ length: 10 }, (_, i) => {
      const s = i * 6
      const e = s + 6
      return `00:${String(s).padStart(2, '0')} - 00:${String(e).padStart(2, '0')} 客厅 甲：第一段台词内容${i + 1}${'甲'.repeat(210)}`
    }).join('\n')
    const chunk2Script = Array.from({ length: 10 }, (_, i) => {
      const s = 60 + i * 6
      const e = s + 6
      return `01:${String(s - 60).padStart(2, '0')} - 01:${String(e - 60).padStart(2, '0')} 书房 乙：第二段台词内容${i + 1}${'乙'.repeat(210)}`
    }).join('\n')
    const chunk3Script = Array.from({ length: 10 }, (_, i) => {
      const s = 120 + i * 5.5
      const e = s + 5.5
      return `02:${String(Math.floor(s - 120)).padStart(2, '0')} - 02:${String(Math.floor(e - 120)).padStart(2, '0')} 阳台 甲：第三段台词内容${i + 1}${'丙'.repeat(210)}`
    }).join('\n')
    const fullPasted = [chunk1Script, chunk2Script, chunk3Script].join('\n')
    expect(splitScriptTextIntoChunks(fullPasted)).toHaveLength(3)

    const callLlmJson = vi.fn(async ({ action }: { action: string }) => {
      if (action.endsWith('text_chunk_1')) {
        return {
          modelKey: 'm1',
          json: {
            title: '三段长剧',
            estimatedDurationSec: 61,
            beats: Array.from({ length: 10 }, (_, i) => ({
              beatIndex: i + 1,
              startSec: i * 6,
              endSec: (i + 1) * 6,
              location: '客厅',
              visualAction: `第一段台词内容${i + 1}${'甲'.repeat(210)}`,
              dialogue: `甲：第一段台词${i + 1}`,
            })),
          },
        }
      }
      if (action.endsWith('text_chunk_2')) {
        return {
          modelKey: 'm1',
          json: {
            title: '三段长剧',
            estimatedDurationSec: 60,
            beats: Array.from({ length: 10 }, (_, i) => ({
              beatIndex: i + 1,
              startSec: 60 + i * 6,
              endSec: 66 + i * 6,
              location: '书房',
              visualAction: `第二段台词内容${i + 1}${'乙'.repeat(210)}`,
              dialogue: `乙：第二段台词${i + 1}`,
            })),
          },
        }
      }
      return {
        modelKey: 'm1',
        json: {
          title: '三段长剧',
          estimatedDurationSec: 55,
          beats: Array.from({ length: 10 }, (_, i) => ({
            beatIndex: i + 1,
            startSec: 120 + i * 5.5,
            endSec: 125.5 + i * 5.5,
            location: '阳台',
            visualAction: `第三段台词内容${i + 1}${'丙'.repeat(210)}`,
            dialogue: `甲：第三段台词${i + 1}`,
          })),
        },
      }
    })

    const res = await standardizePastedScriptWithLlm({
      pastedScript: fullPasted,
      skill,
      callLlmJson,
    })

    expect(callLlmJson.mock.calls.length).toBeGreaterThanOrEqual(3)
    expect(res.beats).toHaveLength(30)
    expect(res.estimatedDurationSec).toBe(175)
  })

  it('keeps explicit durationTargetSec and single-chunk fallback intact', async () => {
    const callLlmJson = vi.fn().mockResolvedValue({
      modelKey: 'm1',
      json: {
        title: '单段剧本',
        estimatedDurationSec: 42,
        beats: [
          { beatIndex: 1, location: '客厅', visualAction: '开门', dialogue: '甲：你好' },
        ],
      },
    })

    const singleRes = await standardizePastedScriptWithLlm({
      pastedScript: '客厅 甲：你好',
      skill,
      callLlmJson,
    })
    expect(singleRes.estimatedDurationSec).toBe(42)

    const explicitRes = await standardizePastedScriptWithLlm({
      pastedScript: '客厅 甲：你好',
      skill,
      durationTargetSec: 90,
      callLlmJson,
    })
    expect(explicitRes.estimatedDurationSec).toBe(90)
  })
})
