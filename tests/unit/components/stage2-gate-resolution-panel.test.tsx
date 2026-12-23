// @vitest-environment happy-dom
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BatchItemDTO, BatchStageState, RewrittenScriptArtifact } from '@/lib/batch-workflow/types'

vi.mock('@/components/ui/icons', () => ({ AppIcon: () => null }))
vi.mock('@/lib/ui/feedback', () => ({
  confirmAction: vi.fn(async () => true),
}))
vi.mock('@/components/batch-workflow/RewriteReviewPanel', () => ({
  RewriteReviewPanel: () => <div data-testid="mock-rewrite-review-panel" />,
}))

import { Stage2ScriptRewriteView } from '@/components/batch-workflow/stages/Stage2ScriptRewriteView'

const oldSavedDraft: RewrittenScriptArtifact = {
  title: '旧版6场稿',
  styleTag: '剧情',
  rewriteSummary: '旧总结',
  changeHighlights: [],
  hookLine3s: '旧钩子',
  conflictArc: { hook: '', escalation: '', twistOrReveal: '', climaxOrDemo: '', ctaOrEnding: '' },
  characters: [],
  estimatedDurationSec: 135,
  fullScriptText: '第1场 客厅\n大壮：旧台词',
  scenes: [
    { sceneIndex: 1, location: '客厅', beat: '起', visualAction: '大壮站在桌前', dialogue: '大壮：旧台词', durationSec: 135 },
  ],
}

const newPendingDraft: RewrittenScriptArtifact = {
  title: '新版9场待裁决稿',
  styleTag: '剧情',
  rewriteSummary: '新总结',
  changeHighlights: [],
  hookLine3s: '新钩子',
  conflictArc: { hook: '', escalation: '', twistOrReveal: '', climaxOrDemo: '', ctaOrEnding: '' },
  characters: [],
  estimatedDurationSec: 116,
  fullScriptText: '第1场 书房\n林小川：新台词',
  scenes: [
    { sceneIndex: 1, location: '书房', beat: '起', visualAction: '林小川翻开账本', dialogue: '林小川：新台词', durationSec: 58 },
    { sceneIndex: 2, location: '阳台', beat: '承', visualAction: '周师傅合上总阀', dialogue: '周师傅：模拟一次', durationSec: 58 },
  ],
}

describe('Stage2ScriptRewriteView gate resolution panel visibility with historical draft', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('renders gate resolution panel and old-draft notice even when historical artifact exists and pendingEdits is empty (G3 failure)', async () => {
    const onApproveAndNext = vi.fn(async () => true)
    const onNotify = vi.fn()
    const failedState: BatchStageState = {
      status: 'failed',
      error: 'G3 缺少可核验的证据或检查范围不完整（缺证项：场4），已停止交付。',
    } as BatchStageState
    const item = {
      id: 'item-1',
      inputPayload: { pastedScript: '原剧本' },
      stageStates: { script_rewrite: failedState },
      stageOutputs: {
        script_rewrite: oldSavedDraft,
        packageReports: {
          script_rewrite: {
            skillId: 'sk-1',
            version: 1,
            hash: 'h',
            preloaded: [],
            stagedReview: true,
            events: [],
            issues: [],
            turns: [],
            requests: 6,
            limit: 16,
            instruction: '',
            pendingDraft: newPendingDraft,
            pendingEdits: [],
          },
        },
      },
    } as unknown as BatchItemDTO

    act(() => {
      root.render(
        <Stage2ScriptRewriteView
          item={item}
          originalArtifact={null}
          artifact={oldSavedDraft}
          stageState={failedState}
          running={false}
          saving={false}
          isTrialView={false}
          canManageSkills={false}
          onJumpToStage1={vi.fn()}
          onRunStage={vi.fn(async () => {})}
          onSaveDraft={vi.fn(async () => {})}
          onApproveAndNext={onApproveAndNext}
          onNotify={onNotify}
        />,
      )
    })

    const panel = host.querySelector('[data-testid="wf-s2-gate-resolution-panel"]')
    expect(panel).not.toBeNull()
    expect(panel?.textContent).toContain('已保留 2 场草稿')
    expect(host.querySelector('[data-testid="wf-s2-old-draft-notice"]')?.textContent).toContain(
      '当前页面下方展示的是此前已保存的旧稿；以下为本次新生成并待裁决的新草稿',
    )

    // Waive button works when pendingEdits is empty
    const waiveBtn = host.querySelector('[data-testid="wf-s2-waive-gate"]') as HTMLButtonElement
    expect(waiveBtn).not.toBeNull()
    await act(async () => {
      waiveBtn.click()
    })
    expect(onApproveAndNext).toHaveBeenCalledWith(newPendingDraft, { gateResolution: 'waived' })

    // Load pendingDraft into editor replaces old draft in editor
    const loadBtn = host.querySelector('[data-testid="wf-s2-load-pending-draft"]') as HTMLButtonElement
    expect(loadBtn).not.toBeNull()
    act(() => {
      loadBtn.click()
    })
    expect(onNotify).toHaveBeenCalledWith(expect.stringContaining('已将已生成草稿载入编辑器'), 'success')
  })

  it('renders bible product protection panel when failed at bible stage and triggers restore/waive onRunStage', () => {
    const onRunStage = vi.fn(async () => {})
    const failedState: BatchStageState = {
      status: 'failed',
      error: '总纲商品保护未通过：白棕保温壶 → 保温壶；紫菜虾皮汤料罐 → 紫菜虾米汤料罐。已停止本次改编，请核对原商品。',
    } as BatchStageState
    const item = {
      id: 'item-bible',
      inputPayload: { pastedScript: '原剧本' },
      stageStates: { script_rewrite: failedState },
      stageOutputs: {
        script_rewrite: oldSavedDraft,
        packageReports: {
          script_rewrite: {
            skillId: 'sk-1',
            version: 1,
            hash: 'h',
            preloaded: [],
            events: [],
            issues: [],
            turns: [],
            requests: 2,
            limit: 16,
            instruction: '',
            pendingBibleProtection: {
              bibleRaw: { title: '新剧', propRenameMap: { 白棕保温壶: '保温壶', 紫菜虾皮汤料罐: '紫菜虾米汤料罐' } },
              violations: [
                { from: '白棕保温壶', to: '保温壶', matchedName: '白棕保温壶' },
                { from: '紫菜虾皮汤料罐', to: '紫菜虾米汤料罐', matchedName: '紫菜虾皮汤料罐' },
              ],
              protectedNames: ['白棕保温壶', '紫菜虾皮汤料罐'],
              errorMessage: '总纲商品保护未通过',
            },
          },
        },
      },
    } as unknown as BatchItemDTO

    act(() => {
      root.render(
        <Stage2ScriptRewriteView
          item={item}
          originalArtifact={null}
          artifact={oldSavedDraft}
          stageState={failedState}
          running={false}
          saving={false}
          isTrialView={false}
          canManageSkills={false}
          onJumpToStage1={vi.fn()}
          onRunStage={onRunStage}
          onSaveDraft={vi.fn(async () => {})}
          onApproveAndNext={vi.fn(async () => true)}
          onNotify={vi.fn()}
        />,
      )
    })

    const biblePanel = host.querySelector('[data-testid="wf-s2-bible-protection-panel"]')
    expect(biblePanel).not.toBeNull()
    expect(biblePanel?.textContent).toContain('白棕保温壶')
    expect(biblePanel?.textContent).toContain('紫菜虾皮汤料罐')

    const restoreBtn = host.querySelector('[data-testid="wf-s2-restore-bible-products"]') as HTMLButtonElement
    act(() => {
      restoreBtn.click()
    })
    expect(onRunStage).toHaveBeenCalledWith(
      expect.objectContaining({ bibleProtectionResolution: { mode: 'restore' } }),
      true,
    )

    const checkboxes = Array.from(biblePanel!.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[]
    expect(checkboxes).toHaveLength(2)
    // Uncheck second item (紫菜虾皮汤料罐), keep 白棕保温壶 checked
    act(() => {
      checkboxes[1].click()
    })
    const waiveBtn = host.querySelector('[data-testid="wf-s2-waive-bible-products"]') as HTMLButtonElement
    act(() => {
      waiveBtn.click()
    })
    expect(onRunStage).toHaveBeenCalledWith(
      expect.objectContaining({
        bibleProtectionResolution: { mode: 'waive', exemptProtectedNames: ['白棕保温壶'] },
      }),
      true,
    )
  })

  it('renders isCommerceVideo toggle and candidate props selection when source has props', () => {
    const idleState: BatchStageState = { status: 'idle', attempt: 0 } as unknown as BatchStageState
    const item = {
      id: 'item-1',
      inputPayload: { pastedScript: '原剧本' },
      stageStates: { script_rewrite: idleState },
      stageOutputs: {
        script_analysis: {
          fullScriptText: '林小川拿起这款紫菜虾皮汤料罐展示，点小黄车下单只要19块9。',
          props: [
            { name: '紫菜虾皮汤料罐', description: '带货汤料罐' },
            { name: '白棕保温壶', description: '剧用道具' },
          ],
          beats: [
            {
              beatIndex: 1,
              visualAction: '林小川手拿紫菜虾皮汤料罐和白棕保温壶展示',
              dialogue: '林小川：点击小黄车下单这款紫菜虾皮汤料罐只要19块9！',
              durationSec: 12,
            },
          ],
          estimatedDurationSec: 12,
        },
      },
    } as unknown as BatchItemDTO
    const onRunStage = vi.fn(async () => {})

    act(() => {
      root.render(
        <Stage2ScriptRewriteView
          item={item}
          originalArtifact={null}
          artifact={null}
          stageState={idleState}
          running={false}
          saving={false}
          isTrialView={false}
          canManageSkills={false}
          onJumpToStage1={vi.fn()}
          onRunStage={onRunStage}
          onSaveDraft={vi.fn(async () => {})}
          onApproveAndNext={vi.fn(async () => true)}
          onNotify={vi.fn()}
        />,
      )
    })

    const noBtn = host.querySelector('[data-testid="wf-s2-commerce-no"]') as HTMLButtonElement
    const yesBtn = host.querySelector('[data-testid="wf-s2-commerce-yes"]') as HTMLButtonElement
    expect(noBtn).not.toBeNull()
    expect(yesBtn).not.toBeNull()

    // Click "是 · 带货视频" -> reveals candidate prop selection panel
    act(() => {
      yesBtn.click()
    })
    const commercePanel = host.querySelector('[data-testid="wf-s2-commerce-panel"]')
    expect(commercePanel).not.toBeNull()
    expect(commercePanel?.textContent).toContain('紫菜虾皮汤料罐')
    const propBtn = Array.from(commercePanel!.querySelectorAll('button')).find(b =>
      b.textContent?.includes('紫菜虾皮汤料罐'),
    ) as HTMLButtonElement
    expect(propBtn).toBeDefined()
    act(() => {
      propBtn.click()
    })

    const runBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('开始剧本洗稿')) as HTMLButtonElement
    expect(runBtn).toBeDefined()
    act(() => {
      runBtn.click()
    })
    expect(onRunStage).toHaveBeenCalledWith(
      expect.objectContaining({
        isCommerceVideo: true,
        selectedSourceProducts: expect.arrayContaining(['紫菜虾皮汤料罐']),
      }),
      true,
    )

    // Switch back to "否 · 纯剧情"
    act(() => {
      noBtn.click()
    })
    expect(host.querySelector('[data-testid="wf-s2-commerce-panel"]')).toBeNull()
  })
})
