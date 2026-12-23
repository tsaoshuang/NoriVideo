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
})
