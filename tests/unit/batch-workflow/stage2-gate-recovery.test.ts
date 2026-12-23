import { describe, expect, it } from 'vitest'
import {
  applyPendingEditsToDraft,
  canApplyPendingEdit,
  recoverPendingBibleProtection,
  recoverPendingGateState,
  restoreBibleProtectedPropMap,
  type PendingGateEdit,
} from '@/lib/batch-workflow/stage2-gate-recovery'
import type { BatchItemDTO, RewrittenScriptArtifact } from '@/lib/batch-workflow/types'

const baseDraft: RewrittenScriptArtifact = {
  title: '账本风波',
  styleTag: '剧情',
  rewriteSummary: '账本整理',
  changeHighlights: [],
  hookLine3s: '开场',
  conflictArc: { hook: '', escalation: '', twistOrReveal: '', climaxOrDemo: '', ctaOrEnding: '' },
  characters: [],
  estimatedDurationSec: 24,
  fullScriptText: '第1场 客厅\n第2场 书房',
  scenes: [
    { sceneIndex: 1, location: '客厅', beat: '起', visualAction: '咕噜指着账单', dialogue: '咕噜：先看清固定支出。', durationSec: 12 },
    { sceneIndex: 2, location: '书房', beat: '承', visualAction: '大壮合上账本', dialogue: '大壮：我先记一笔。', durationSec: 12 },
  ],
}

describe('stage2-gate-recovery', () => {
  it('validates and applies pending AI edits onto pendingDraft', () => {
    const validEdit: PendingGateEdit = {
      scene: 2,
      field: 'dialogue',
      before: '大壮：我先记一笔。',
      after: '大壮（dialogue）：房租、吃饭、水电我都记清了。',
      reason: '补充具体开支项目',
    }
    const mismatchedEdit: PendingGateEdit = {
      scene: 2,
      field: 'visualAction',
      before: '不存在的动作',
      after: '新的动作',
    }
    expect(canApplyPendingEdit(baseDraft, validEdit)).toBe(true)
    expect(canApplyPendingEdit(baseDraft, mismatchedEdit)).toBe(false)

    const updated = applyPendingEditsToDraft(baseDraft, [validEdit, mismatchedEdit])
    expect(updated.scenes[1].dialogue).toBe('大壮：房租、吃饭、水电我都记清了。')
    expect(updated.scenes[1].visualAction).toBe('大壮合上账本')
    expect(updated.fullScriptText).toContain('房租、吃饭、水电我都记清了')
  })

  it('prefers explicit pendingDraft/pendingEdits and falls back to turns for legacy failed items', () => {
    const directItem = {
      stageOutputs: {
        packageReports: {
          script_rewrite: {
            pendingDraft: baseDraft,
            pendingEdits: [{ scene: 2, field: 'dialogue', before: '大壮：我先记一笔。', after: '大壮：已补全。' }],
          },
        },
      },
    } as unknown as BatchItemDTO
    expect(recoverPendingGateState(directItem).pendingDraft?.title).toBe('账本风波')
    expect(recoverPendingGateState(directItem).pendingEdits).toHaveLength(1)

    const legacyItem = {
      stageOutputs: {
        packageReports: {
          script_rewrite: {
            failure: '定向修订失败（场2 · dialogue）：非目标问题场次，请人工处理。',
            turns: [
              { action: 'batch-workflow.script_rewrite.bible', text: JSON.stringify({ title: '老任务剧本' }), inputHash: 'h1', modelKey: 'm' },
              {
                action: 'batch-workflow.script_rewrite.chunk_1',
                text: JSON.stringify({
                  scenes: [
                    { sceneIndex: 1, location: '客厅', beat: '起', visualAction: '动作1', dialogue: '甲：原台词1', durationSec: 12 },
                    { sceneIndex: 2, location: '书房', beat: '承', visualAction: '动作2', dialogue: '乙：原台词2', durationSec: 12 },
                  ],
                }),
                inputHash: 'h2',
                modelKey: 'm',
              },
              {
                action: 'batch-workflow.script_rewrite.repair_1',
                text: JSON.stringify({
                  edits: [{ scene: 1, field: 'dialogue', before: '甲：原台词1', after: '甲：第一轮已修订1' }],
                }),
                inputHash: 'h3',
                modelKey: 'm',
              },
              {
                action: 'batch-workflow.script_rewrite.repair_2',
                text: JSON.stringify({
                  edits: [{ scene: 2, field: 'dialogue', before: '乙：原台词2', after: '乙：第二轮建议2' }],
                }),
                inputHash: 'h4',
                modelKey: 'm',
              },
            ],
          },
        },
      },
    } as unknown as BatchItemDTO

    const recovered = recoverPendingGateState(legacyItem)
    expect(recovered.pendingDraft?.title).toBe('老任务剧本')
    expect(recovered.pendingDraft?.scenes[0].dialogue).toBe('甲：第一轮已修订1')
    expect(recovered.pendingDraft?.scenes[1].dialogue).toBe('乙：原台词2')
    expect(recovered.pendingEdits).toEqual([
      { scene: 2, field: 'dialogue', before: '乙：原台词2', after: '乙：第二轮建议2' },
    ])
  })

  it('returns null pendingDraft when failed before generating any scenes', () => {
    const g1FailedItem = {
      stageOutputs: {
        packageReports: {
          script_rewrite: {
            failure: 'G1 缺少可核验的证据',
            turns: [{ action: 'batch-workflow.script_rewrite.g1_1', text: '{"checks":[]}', inputHash: 'h1', modelKey: 'm' }],
          },
        },
      },
    } as unknown as BatchItemDTO
    expect(recoverPendingGateState(g1FailedItem)).toEqual({ pendingDraft: null, pendingEdits: [] })
  })

  it('recovers pendingBibleProtection from explicit field or legacy turns and restores propRenameMap', () => {
    const legacyBibleItem = {
      stageOutputs: {
        packageReports: {
          script_rewrite: {
            failure: '总纲商品保护未通过：白棕保温壶 → 保温壶；紫菜虾皮汤料罐 → 紫菜虾米汤料罐。已停止本次改编，请核对原商品。',
            turns: [
              {
                action: 'batch-workflow.script_rewrite.bible',
                text: JSON.stringify({
                  title: '一碗清汤',
                  propRenameMap: {
                    白棕保温壶: '保温壶',
                    紫菜虾皮汤料罐: '紫菜虾米汤料罐',
                  },
                }),
                inputHash: 'h1',
                modelKey: 'm',
              },
            ],
          },
        },
      },
    } as unknown as BatchItemDTO

    const recovered = recoverPendingBibleProtection(legacyBibleItem)
    expect(recovered).not.toBeNull()
    expect(recovered?.violations).toEqual([
      { from: '白棕保温壶', to: '保温壶', matchedName: '白棕保温壶' },
      { from: '紫菜虾皮汤料罐', to: '紫菜虾米汤料罐', matchedName: '紫菜虾皮汤料罐' },
    ])
    const restored = restoreBibleProtectedPropMap(recovered!.bibleRaw, recovered!.protectedNames)
    expect(restored.propRenameMap).toEqual({
      白棕保温壶: '白棕保温壶',
      紫菜虾皮汤料罐: '紫菜虾皮汤料罐',
    })
  })
})
