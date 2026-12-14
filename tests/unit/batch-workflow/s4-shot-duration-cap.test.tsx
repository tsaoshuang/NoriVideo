// @vitest-environment happy-dom
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { durationOptions } from '@/components/batch-workflow/stages/_helpers'
import { Stage4StoryboardView } from '@/components/batch-workflow/stages/Stage4StoryboardView'
import {
  DEFAULT_WORKFLOW_MAX_SHOT_DURATION_SEC,
  DEFAULT_WORKFLOW_MODEL_CONFIG,
  WORKFLOW_STAGES,
  type AssetsArtifact,
  type BatchItemDTO,
  type BatchStageState,
  type StoryboardArtifact,
  type WorkflowStage,
} from '@/lib/batch-workflow/types'

vi.mock('@/components/ui/icons', () => ({ AppIcon: () => null, Maximize2: () => null }))
vi.mock('@/components/frameos/materials/MaterialPickerDialog', () => ({ MaterialPickerDialog: () => null }))
vi.mock('@/components/ui/ImagePreviewModal', () => ({ default: () => null }))
vi.mock('@/lib/ui/feedback', () => ({ confirmAction: vi.fn(async () => true) }))
vi.mock('@/components/ui/viewport-popover', () => ({
  ViewportPopover: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

const waitingStageState: BatchStageState = {
  status: 'waiting_review',
  skillSlug: 'sb-seedance-fast-commerce',
  skillVersion: 1,
}

function makeItem(): BatchItemDTO {
  return {
    id: 'item-cap-1',
    batchRunId: 'run-cap-1',
    revision: 1,
    index: 0,
    title: '时长上限测试剧目',
    inputPayload: { sourceType: 'pasted_script', pastedScript: '第一场：室内对峙' },
    currentStage: 'storyboard',
    status: 'waiting_review',
    stageStates: {
      ...(Object.fromEntries(WORKFLOW_STAGES.map((stage) => [stage, waitingStageState])) as Record<WorkflowStage, BatchStageState>),
      video_gen: { status: 'pending', skillSlug: 'vg-seedance-25-default', skillVersion: 1 },
    },
    stageOutputs: {},
    errorMessage: null,
    hasPendingAsyncTasks: false,
    createdAt: '2026-12-05T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z',
  }
}

function makeAssets(): AssetsArtifact {
  return {
    styleBible: '写实电影感',
    colorPalette: '暖金对比',
    lightingDirection: '侧逆光',
    items: [],
    readyCount: 0,
    totalCount: 0,
    pendingCount: 0,
    failedCount: 0,
  }
}

function makeStoryboard(durations: number[]): StoryboardArtifact {
  return {
    aspectRatio: '16:9',
    totalDurationSec: durations.reduce((a, b) => a + b, 0),
    pacingStyle: '标准节奏',
    videoModelKey: 'topenrouter::doubao-seedance-2-5-260628',
    supportsFirstLastFrame: true,
    allowedDurationRange: { min: 4, max: 30 },
    shots: durations.map((dur, idx) => ({
      shotId: `shot_${idx + 1}`,
      shotIndex: idx + 1,
      sceneIndex: idx + 1,
      title: `镜头${idx + 1}`,
      durationSec: dur,
      shotType: '中景',
      cameraMovement: '缓推',
      visualDescription: '人物站立对峙',
      videoPrompt: '人物站立对峙，no music, no subtitles',
      referencedAssetIds: [],
      referencedAssetNames: [],
      inputMode: 'text',
      negativeConstraints: '禁止字幕',
    })),
  }
}

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
  descriptor?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('Stage4 custom single-shot duration cap bounded by video model limit', () => {
  let container: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(async () => {
    if (root) {
      const mounted = root
      root = null
      await act(async () => {
        mounted.unmount()
      })
    }
    container.remove()
  })

  it('defaults to 15s (DEFAULT_WORKFLOW_MAX_SHOT_DURATION_SEC), persists explicit 20s/30s/custom overrides, and clamps values > modelMax', async () => {
    const onRunStage = vi.fn(async () => {})
    const onUpdateStageParams = vi.fn(async () => {})
    const onNotify = vi.fn()

    expect(DEFAULT_WORKFLOW_MAX_SHOT_DURATION_SEC).toBe(15)

    root = createRoot(container)
    await act(async () => {
      root!.render(
        <Stage4StoryboardView
          item={makeItem()}
          assetsArtifact={makeAssets()}
          hasUpstreamScript
          artifact={null}
          modelConfig={DEFAULT_WORKFLOW_MODEL_CONFIG}
          videoCapabilities={{ supportsFirstLastFrame: true, minDurationSec: 4, maxDurationSec: 30 }}
          isTrialView={false}
          stageState={waitingStageState}
          running={false}
          saving={false}
          canManageSkills={false}
          onRunStage={onRunStage}
          onUpdateModelConfig={vi.fn(async () => {})}
          onUpdateStageParams={onUpdateStageParams}
          onSaveDraft={vi.fn(async () => {})}
          onApproveAndNext={vi.fn(async () => {})}
          onNotify={onNotify}
        />,
      )
    })

    const pillsWrap = container.querySelector('[data-testid="wf-s4-max-duration-pills"]') as HTMLElement
    expect(pillsWrap).toBeTruthy()
    const pillButtons = Array.from(pillsWrap.querySelectorAll('button'))
    const activeDefault = pillButtons.find((btn) => btn.classList.contains('is-active'))
    expect(activeDefault?.textContent?.trim()).toBe('15s · 默认')
    expect(pillButtons.some((btn) => btn.textContent?.trim() === '30s · 模型上限' && !btn.classList.contains('is-active'))).toBe(true)

    const emptyDesc = container.querySelector('.wf-empty-desc')
    expect(emptyDesc?.textContent).toContain('当前单镜上限 15s')

    // Click preset pill 30s -> MUST persist 30 (NOT null, because null now means 15s default!)
    const btn30 = pillButtons.find((btn) => btn.textContent?.trim() === '30s · 模型上限') as HTMLButtonElement
    expect(btn30).toBeTruthy()
    await act(async () => {
      btn30.click()
    })
    expect(onUpdateStageParams).toHaveBeenLastCalledWith({ maxShotDurationSec: 30 })
    expect(emptyDesc?.textContent).toContain('当前单镜上限 30s')

    // Click preset pill 20s -> persists 20
    const btn20 = pillButtons.find((btn) => btn.textContent?.trim() === '20s') as HTMLButtonElement
    expect(btn20).toBeTruthy()
    await act(async () => {
      btn20.click()
    })
    expect(onUpdateStageParams).toHaveBeenLastCalledWith({ maxShotDurationSec: 20 })

    // Click preset pill 15s -> persists 15
    const btn15 = pillButtons.find((btn) => btn.textContent?.trim() === '15s · 默认') as HTMLButtonElement
    expect(btn15).toBeTruthy()
    await act(async () => {
      btn15.click()
    })
    expect(onUpdateStageParams).toHaveBeenLastCalledWith({ maxShotDurationSec: 15 })

    // Open custom input and set non-preset 18s
    const customBtn = container.querySelector('[data-testid="wf-s4-max-duration-custom-btn"]') as HTMLButtonElement
    await act(async () => {
      customBtn.click()
    })
    const input = container.querySelector('[data-testid="wf-s4-max-duration-input"]') as HTMLInputElement
    expect(input).toBeTruthy()
    expect(input.max).toBe('30')

    await act(async () => {
      setNativeInputValue(input, '18')
    })
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onUpdateStageParams).toHaveBeenLastCalledWith({ maxShotDurationSec: 18 })
    expect(input.value).toBe('18')

    // Generate button forwards custom cap 18s
    expect(emptyDesc?.textContent).toContain('当前单镜上限 18s')
    const genBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('生成分镜提示词'),
    ) as HTMLButtonElement
    await act(async () => {
      genBtn.click()
    })
    expect(onRunStage).toHaveBeenCalledWith(expect.objectContaining({ maxShotDurationSec: 18 }), true)

    // Typing 30 or 45 above model limit (30s) clamps to 30 and persists 30 (NOT null!)
    await act(async () => {
      setNativeInputValue(input, '45')
    })
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(input.value).toBe('30')
    expect(onUpdateStageParams).toHaveBeenLastCalledWith({ maxShotDurationSec: 30 })
    expect(onNotify).toHaveBeenCalledWith(expect.stringContaining('不能超过当前视频模型上限 30s'), 'info')

    // Clearing custom input restores 15s default (persists null)
    await act(async () => {
      setNativeInputValue(input, '')
    })
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onUpdateStageParams).toHaveBeenLastCalledWith({ maxShotDurationSec: null })
    expect(emptyDesc?.textContent).toContain('当前单镜上限 15s')

    // Escape in custom input also restores 15s default (persists null)
    await act(async () => {
      customBtn.click()
    })
    const inputAfterReopen = container.querySelector('[data-testid="wf-s4-max-duration-input"]') as HTMLInputElement
    await act(async () => {
      setNativeInputValue(inputAfterReopen, '22')
    })
    await act(async () => {
      inputAfterReopen.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onUpdateStageParams).toHaveBeenLastCalledWith({ maxShotDurationSec: null })
    expect(emptyDesc?.textContent).toContain('当前单镜上限 15s')
  })

  it('reloads saved 30s, 20s, and custom overrides accurately while defaulting null/unset to 15s (or modelMax if < 15s)', async () => {
    const onRunStage = vi.fn(async () => {})
    const renderWithCap = async (maxDurationSec: number, cap?: number | null) => {
      await act(async () => {
        root!.render(
          <Stage4StoryboardView
            item={makeItem()}
            assetsArtifact={makeAssets()}
            hasUpstreamScript
            artifact={null}
            modelConfig={DEFAULT_WORKFLOW_MODEL_CONFIG}
            videoCapabilities={{ supportsFirstLastFrame: true, minDurationSec: 4, maxDurationSec }}
            isTrialView={false}
            stageState={waitingStageState}
            stageParams={cap === undefined ? undefined : { maxShotDurationSec: cap }}
            running={false}
            saving={false}
            canManageSkills={false}
            onRunStage={onRunStage}
            onUpdateModelConfig={vi.fn(async () => {})}
            onSaveDraft={vi.fn(async () => {})}
            onApproveAndNext={vi.fn(async () => {})}
          />,
        )
      })
    }

    root = createRoot(container)
    // Reload with saved 30s -> 30s · 模型上限 stays active and forwards 30
    await renderWithCap(30, 30)
    let activePill = container.querySelector('[data-testid="wf-s4-max-duration-pills"] button.is-active')
    expect(activePill?.textContent?.trim()).toBe('30s · 模型上限')
    expect(container.querySelector('.wf-empty-desc')?.textContent).toContain('当前单镜上限 30s')

    // Reload with saved 20s -> 20s stays active
    await renderWithCap(30, 20)
    activePill = container.querySelector('[data-testid="wf-s4-max-duration-pills"] button.is-active')
    expect(activePill?.textContent?.trim()).toBe('20s')

    // Reload with custom 18s -> custom input restores 18
    await renderWithCap(30, 18)
    const customInput = container.querySelector('[data-testid="wf-s4-max-duration-input"]') as HTMLInputElement
    expect(customInput?.value).toBe('18')

    // Reload with null -> restores 15s default
    await renderWithCap(30, null)
    activePill = container.querySelector('[data-testid="wf-s4-max-duration-pills"] button.is-active')
    expect(activePill?.textContent?.trim()).toBe('15s · 默认')
    expect(container.querySelector('.wf-empty-desc')?.textContent).toContain('当前单镜上限 15s')

    // Model with native max < 15s (10s) -> unset defaults to 10s · 模型上限
    await renderWithCap(10, undefined)
    activePill = container.querySelector('[data-testid="wf-s4-max-duration-pills"] button.is-active')
    expect(activePill?.textContent?.trim()).toBe('10s · 模型上限')
    expect(container.querySelector('.wf-empty-desc')?.textContent).toContain('当前单镜上限 10s')
  })

  it('clamps saved ceiling when switching to a shorter-duration video model and flattens over-cap draft shots', async () => {
    const onSaveDraft = vi.fn(async () => {})
    const renderView = async (maxDurationSec: number, cap?: number) => {
      await act(async () => {
        root!.render(
          <Stage4StoryboardView
            item={makeItem()}
            assetsArtifact={makeAssets()}
            hasUpstreamScript
            artifact={makeStoryboard([12, 24])}
            modelConfig={DEFAULT_WORKFLOW_MODEL_CONFIG}
            videoCapabilities={{ supportsFirstLastFrame: true, minDurationSec: 4, maxDurationSec }}
            isTrialView={false}
            stageState={waitingStageState}
            stageParams={cap ? { maxShotDurationSec: cap } : undefined}
            running={false}
            saving={false}
            canManageSkills={false}
            onRunStage={vi.fn(async () => {})}
            onUpdateModelConfig={vi.fn(async () => {})}
            onSaveDraft={onSaveDraft}
            onApproveAndNext={vi.fn(async () => {})}
          />,
        )
      })
    }

    root = createRoot(container)
    // User had configured 30s ceiling on 30s model, then switches to 20s model -> clamps to 20s (not 15s)
    await renderView(30, 30)
    let chip = container.querySelector('[data-testid="wf-s4-max-duration-chip"]') as HTMLButtonElement
    expect(chip.textContent).toContain('单镜上限 30s（模型上限）')

    await renderView(20, 30)
    chip = container.querySelector('[data-testid="wf-s4-max-duration-chip"]') as HTMLButtonElement
    expect(chip.textContent).toContain('单镜上限 20s（模型上限）')

    // User had configured 20s ceiling on 30s model, then switches to 15s model -> ceiling clamps to 15s
    await renderView(30, 20)
    chip = container.querySelector('[data-testid="wf-s4-max-duration-chip"]') as HTMLButtonElement
    expect(chip.textContent).toContain('单镜上限 20s / 30s')

    await renderView(15, 20)
    chip = container.querySelector('[data-testid="wf-s4-max-duration-chip"]') as HTMLButtonElement
    expect(chip.textContent).toContain('单镜上限 15s（模型上限）')

    // Open params bar via toolbar chip and clamp the 24s shot down to 15s
    await act(async () => {
      chip.click()
    })
    const clampBtn = container.querySelector('[data-testid="wf-s4-clamp-shots-btn"]') as HTMLButtonElement
    expect(clampBtn).toBeTruthy()
    expect(clampBtn.textContent).toContain('压平超限 1 镜至 15s')
    await act(async () => {
      clampBtn.click()
    })

    // Save clamps everything cleanly and updates allowedDurationRange max to 15
    const saveBtn = container.querySelector('[data-testid="wf-save-draft"]') as HTMLButtonElement
      || Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('保存')) as HTMLButtonElement
    expect(saveBtn).toBeTruthy()
    await act(async () => {
      saveBtn.click()
    })
    expect(onSaveDraft).toHaveBeenCalledTimes(1)
    const saved = (onSaveDraft.mock.calls as unknown[][])[0]?.[0] as StoryboardArtifact
    expect(saved.allowedDurationRange).toEqual({ min: 4, max: 15 })
    expect(saved.shots.map((s) => s.durationSec)).toEqual([12, 15])
  })

  it('includes custom bounds max in shot duration options when not a preset integer', () => {
    expect(durationOptions({ min: 4, max: 18 }, 10)).toEqual([4, 5, 6, 8, 10, 12, 15, 18])
  })
})
