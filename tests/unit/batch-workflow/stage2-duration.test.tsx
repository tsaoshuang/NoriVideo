// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BUILTIN_WORKFLOW_SKILLS,
  BUILTIN_WORKFLOW_TEMPLATES,
} from '@/lib/batch-workflow/builtin-presets'
import {
  WORKFLOW_TARGET_DURATION_MAX_SEC,
  WORKFLOW_TARGET_DURATION_MIN_SEC,
  normalizeBatchItemInputPayload,
  resolveStage2TargetDuration,
  sanitizeTargetDurationSec,
  type BatchItemDTO,
  type OriginalScriptArtifact,
  type ScriptRewriteStageParams,
} from '@/lib/batch-workflow/types'
import { Stage2ScriptRewriteView } from '@/components/batch-workflow/stages/Stage2ScriptRewriteView'

vi.mock('@/components/ui/icons', () => ({
  AppIcon: ({ name }: { name: string }) => <span data-icon={name} />,
}))

describe('resolveStage2TargetDuration & builtin duration defaults', () => {
  it('follows source duration when targetDurationSec is explicitly null, ignoring inputPayload.durationTargetSec = 30', () => {
    const resolved = resolveStage2TargetDuration({
      stageParams: { targetDurationSec: null },
      inputPayload: { durationTargetSec: 30, sourceVideoDurationSec: 92 },
      s1: { estimatedDurationSec: 78 },
    })
    expect(resolved).toEqual({
      mode: 'follow_source',
      targetSec: 78,
      sourceSec: 78,
    })
  })

  it('falls back to sourceVideoDurationSec when S1 estimatedDurationSec is missing and targetDurationSec is null', () => {
    const resolved = resolveStage2TargetDuration({
      stageParams: { targetDurationSec: null },
      inputPayload: { durationTargetSec: 30, sourceVideoDurationSec: 125 },
      s1: null,
    })
    expect(resolved).toEqual({
      mode: 'follow_source',
      targetSec: 125,
      sourceSec: 125,
    })
  })

  it('computes selected chapter duration when following source on segmented long videos', () => {
    const resolved = resolveStage2TargetDuration({
      stageParams: { targetDurationSec: null, chapterIndices: [2] },
      inputPayload: { durationTargetSec: 30, sourceVideoDurationSec: 1800 },
      s1: {
        estimatedDurationSec: 1800,
        chapters: [
          { chapterIndex: 1, title: '开篇', timecode: '00:00-05:00', startSec: 0, endSec: 300, summary: '', beatStartIndex: 1, beatEndIndex: 10 },
          { chapterIndex: 2, title: '反转', timecode: '05:00-09:30', startSec: 300, endSec: 570, summary: '', beatStartIndex: 11, beatEndIndex: 20 },
        ],
      },
    })
    expect(resolved).toEqual({
      mode: 'follow_source',
      targetSec: 270,
      sourceSec: 270,
    })
  })

  it('honors explicit custom targetDurationSec and clamps to valid bounds (5..3600s)', () => {
    expect(
      resolveStage2TargetDuration({
        stageParams: { targetDurationSec: 95 },
        inputPayload: { durationTargetSec: 30, sourceVideoDurationSec: 46 },
        s1: { estimatedDurationSec: 46 },
      }),
    ).toEqual({ mode: 'explicit', targetSec: 95, sourceSec: 46 })

    expect(sanitizeTargetDurationSec(2)).toBe(WORKFLOW_TARGET_DURATION_MIN_SEC)
    expect(sanitizeTargetDurationSec(9999)).toBe(WORKFLOW_TARGET_DURATION_MAX_SEC)
    expect(sanitizeTargetDurationSec(null)).toBeNull()
    expect(normalizeBatchItemInputPayload({ durationTargetSec: 600 }).durationTargetSec).toBe(600)
  })

  it('sets builtin S2 skills and templates default targetDurationSec to null (follow source)', () => {
    const s2Skills = BUILTIN_WORKFLOW_SKILLS.filter((s) => s.stage === 'script_rewrite')
    expect(s2Skills.length).toBeGreaterThan(0)
    for (const sk of s2Skills) {
      expect(sk.modelPreferences?.defaultStageParams?.targetDurationSec).toBeNull()
    }
    for (const tpl of BUILTIN_WORKFLOW_TEMPLATES) {
      const s2Stage = tpl.stages.find((st) => st.stage === 'script_rewrite')
      expect(s2Stage?.options?.targetDurationSec).toBeNull()
    }
  })
})

describe('Stage2ScriptRewriteView duration pills & custom duration input', () => {
  let host: HTMLDivElement
  let root: Root

  const baseOriginal: OriginalScriptArtifact = {
    sourceMode: 'video_analysis',
    title: '原片测试',
    summary: '原片梗概',
    estimatedDurationSec: 78,
    hookAnalysis: '前 3 秒钩子',
    characters: [],
    locations: [],
    props: [],
    beats: [
      { beatIndex: 1, timecode: '00:00-00:08', sceneHeading: '客厅', visualAction: '开场冲突', dialogue: '台词' },
    ],
    fullScriptText: '完整原剧本',
  }

  const baseItem: BatchItemDTO = {
    id: 'item-dur-1',
    batchRunId: 'run-1',
    revision: 1,
    executionKey: null,
    index: 0,
    title: '78秒原片',
    currentStage: 'script_rewrite',
    status: 'waiting_review',
    inputPayload: {
      sourceType: 'video',
      sourceVideoFileName: 'demo.mp4',
      sourceVideoDurationSec: 78,
      durationTargetSec: 30,
    },
    stageStates: {
      script_analysis: { status: 'approved', skillSlug: 'sa-default', attempt: 1 },
      script_rewrite: { status: 'pending', skillSlug: 'rw-default', attempt: 0 },
      asset_extraction: { status: 'pending', skillSlug: 'ae-default', attempt: 0 },
      storyboard: { status: 'pending', skillSlug: 'sb-default', attempt: 0 },
      video_gen: { status: 'pending', skillSlug: 'vg-default', attempt: 0 },
    },
    stageOutputs: { script_analysis: baseOriginal },
    errorMessage: null,
    hasPendingAsyncTasks: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  }

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('sends explicit targetDurationSec: null when switching from 30s to 跟随原片, and supports custom seconds', async () => {
    const onRunStage = vi.fn(async (_params: ScriptRewriteStageParams) => {})
    await act(async () => {
      root.render(
        <Stage2ScriptRewriteView
          item={baseItem}
          originalArtifact={baseOriginal}
          artifact={null}
          isTrialView={false}
          stageState={baseItem.stageStates.script_rewrite}
          stageParams={{ rewriteIntensity: 'medium', targetDurationSec: 30 }}
          running={false}
          saving={false}
          canManageSkills={false}
          onRunStage={onRunStage}
          onSaveDraft={vi.fn(async () => {})}
          onApproveAndNext={vi.fn(async () => {})}
          onJumpToStage1={vi.fn()}
        />,
      )
    })

    // Follow-source pill displays detected source duration (78s)
    const followBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('.wf-param-pill')).find((b) =>
      b.textContent?.includes('跟随原片'),
    )
    expect(followBtn?.textContent).toContain('78s')

    // Click 跟随原片 -> click primary run button -> must send explicit targetDurationSec: null (NOT undefined, NOT 30)
    await act(async () => {
      followBtn?.click()
    })
    const runBtn = document.querySelector<HTMLButtonElement>('.wf-btn-primary')
    expect(runBtn).not.toBeNull()
    await act(async () => {
      runBtn?.click()
    })
    expect(onRunStage).toHaveBeenCalledWith(
      expect.objectContaining({ targetDurationSec: null }),
      true,
    )

    // Click 自定义 -> enter 95 -> click primary run button -> must send targetDurationSec: 95
    const customBtn = document.querySelector<HTMLButtonElement>('[data-testid="wf-s2-custom-duration-btn"]')
    expect(customBtn).not.toBeNull()
    await act(async () => {
      customBtn?.click()
    })
    const customInput = document.querySelector<HTMLInputElement>('[data-testid="wf-s2-custom-duration-input"]')
    expect(customInput).not.toBeNull()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(customInput, '95')
      customInput!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      runBtn?.click()
    })
    expect(onRunStage).toHaveBeenLastCalledWith(
      expect.objectContaining({ targetDurationSec: 95 }),
      true,
    )
  })
})
