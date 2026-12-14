// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Stage1ScriptAnalysisView } from '@/components/batch-workflow/stages/Stage1ScriptAnalysisView'
import { Stage4StoryboardView } from '@/components/batch-workflow/stages/Stage4StoryboardView'
import { Stage5ScreeningRoomView } from '@/components/batch-workflow/stages/Stage5ScreeningRoomView'
import { ModelConfigPopover } from '@/components/batch-workflow/ModelConfigPopover'
import {
  DEFAULT_WORKFLOW_MODEL_CONFIG,
  type BatchItemDTO,
  type BatchStageState,
  type OriginalScriptArtifact,
  type StoryboardArtifact,
  type VideoGenArtifact,
} from '@/lib/batch-workflow/types'

vi.mock('@/components/ui/icons', () => ({ AppIcon: () => null, Maximize2: () => null }))
vi.mock('@/components/frameos/materials/MaterialPickerDialog', () => ({ MaterialPickerDialog: () => null }))
vi.mock('@/lib/ui/feedback', () => ({ confirmAction: vi.fn(async () => true) }))
vi.mock('@/components/ui/viewport-popover', () => ({
  ViewportPopover: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

function item(id: string): BatchItemDTO {
  return {
    id, batchRunId: 'run-1', index: 0, title: id, currentStage: 'script_analysis', status: 'running',
    inputPayload: { sourceType: 'pasted_script', pastedScript: '原始文本' },
    stageStates: { script_analysis: stageState, script_rewrite: stageState, asset_extraction: stageState, storyboard: stageState, video_gen: stageState }, stageOutputs: {},
    errorMessage: null, hasPendingAsyncTasks: false, createdAt: '2026-01-01', updatedAt: '2026-01-01',
  }
}

const stageState: BatchStageState = { status: 'waiting_review', skillSlug: 's1' }
const artifact: OriginalScriptArtifact = {
  sourceMode: 'pasted_script', title: '标题', summary: '梗概', estimatedDurationSec: 5,
  characters: [], locations: [], props: [], fullScriptText: '原始文本',
  beats: [{ beatIndex: 1, sceneHeading: '开场', visualAction: '画面', dialogue: '原对白' }],
}

function videoArtifact(firstStatus: 'ready' | 'queued' | 'failed'): VideoGenArtifact {
  return {
    modelKey: 'model', aspectRatio: '16:9', resolution: '720p', generateAudio: false, inputMode: 'text',
    readyCount: 1, totalCount: 3, pendingCount: 1, failedCount: 0,
    shots: ['one', 'two', 'three'].map((id, index) => ({
      shotId: id, shotIndex: index + 1, title: id, durationSec: 20, prompt: '提示词', referencedAssetIds: [], selectedTakeIndex: 0,
      takes: [{
        takeIndex: 1, prompt: '提示词', modelKey: 'model', inputMode: 'text', aspectRatio: '16:9', resolution: '720p',
        durationSec: 20, generateAudio: false, status: index === 0 ? firstStatus : index === 1 ? 'failed' : 'ready',
        submittedAt: '2026-01-01', videoUrl: (index === 0 && firstStatus !== 'ready') || index === 1 ? null : `https://example.com/${id}.mp4`,
      }],
    })),
  }
}

describe('stage view local state', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.clearAllMocks()
  })

  it('S1 preserves dirty and shows an inline retry after save rejects', async () => {
    const save = vi.fn(async () => { throw new Error('保存冲突') })
    const dirty = vi.fn()
    await act(async () => root.render(<Stage1ScriptAnalysisView
      item={item('a')} artifact={artifact} isTrialView={false} stageState={stageState}
      running={false} saving={false} canManageSkills={false} onRunStage={vi.fn()}
      onSaveDraft={save} onApproveAndNext={vi.fn()} onDirtyChange={dirty} onNotify={vi.fn()}
    />))
    const input = container.querySelector('input:not([type="file"])')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, '用户修改标题')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(container.textContent).toContain('有未保存修改')
    const saveButton = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.includes('保存修改'))!
    await act(async () => saveButton.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(save).toHaveBeenCalledOnce()
    expect(container.textContent).toContain('保存冲突')
    expect(container.textContent).toContain('有未保存修改')
    expect(container.textContent).toContain('重试保存')
    expect(dirty).toHaveBeenLastCalledWith(true)
  })

  it('S1 keeps local dirty state when the parent skips the pre-run flush', async () => {
    const runStage = vi.fn(async () => {})
    const dirty = vi.fn()
    const flush = vi.fn(async () => {})
    const notify = vi.fn()
    const render = (running: boolean, stageArtifact: OriginalScriptArtifact | null = artifact) => {
      const stageItem = item('a')
      stageItem.inputPayload = { sourceType: 'video', sourceVideoUrl: 'local.mp4' }
      return root.render(<Stage1ScriptAnalysisView
      item={stageItem} artifact={stageArtifact} isTrialView={false} stageState={stageState}
      running={running} saving={false} canManageSkills={false} onRunStage={runStage}
      onSaveDraft={vi.fn()} onApproveAndNext={vi.fn()} onDirtyChange={dirty} onNotify={notify}
      onFlushBeforeRun={flush}
    />)
    }
    await act(async () => render(false))
    const sceneInput = Array.from(container.querySelectorAll('input:not([type="file"])')).find((element) => (element as HTMLInputElement).value === '开场')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(sceneInput, '尚未保存的场景')
      sceneInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const rerun = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent?.includes('重新解析'))!
    expect(rerun.disabled).toBe(false)
    await act(async () => rerun.click())
    expect(flush).toHaveBeenCalledOnce()
    expect(notify).not.toHaveBeenCalled()
    expect(runStage).toHaveBeenCalledOnce()
    expect(container.textContent).toContain('有未保存修改')
    await act(async () => render(true))
    await act(async () => render(false, null))
    expect((sceneInput as HTMLInputElement).value).toBe('尚未保存的场景')
    expect(container.textContent).toContain('有未保存修改')
    expect(dirty).toHaveBeenLastCalledWith(true)
  })

  it('S5 disables queued/failed takes and never navigates to unplayable shots', async () => {
    await act(async () => root.render(<Stage5ScreeningRoomView
      item={item('a')} storyboardArtifact={null} artifact={videoArtifact('ready')} stageState={stageState}
      running={false} materializing={false} onGenerateVideos={vi.fn()} onSelectTake={vi.fn()}
      onMaterializeCanvas={vi.fn()} onJumpToStoryboard={vi.fn()} videoCapabilities={{ minDurationSec: 4, maxDurationSec: 8 }}
    />))
    expect(container.textContent).toContain('模型时长 8s')
    expect(container.querySelectorAll('.wf-take-pill:disabled')).toHaveLength(1)
    const previous = container.querySelector('button[aria-label="上一镜"]') as HTMLButtonElement
    expect(previous.disabled).toBe(true)
    const next = container.querySelector('button[aria-label="下一镜"]') as HTMLButtonElement
    await act(async () => next.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(container.textContent).toContain('镜头 03 / 03')
    expect(container.querySelectorAll('.wf-screening-seg:disabled')).toHaveLength(1)
    expect((next as HTMLButtonElement).disabled).toBe(true)
  })

  it('S5 resets editor, current shot and pending playback state on item change', async () => {
    const render = (id: string) => root.render(<Stage5ScreeningRoomView
      item={item(id)} storyboardArtifact={null} artifact={videoArtifact('ready')} stageState={stageState}
      running={false} materializing={false} onGenerateVideos={vi.fn()} onSelectTake={vi.fn()}
      onMaterializeCanvas={vi.fn()} onJumpToStoryboard={vi.fn()}
    />)
    await act(async () => render('a'))
    await act(async () => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('单镜微调'))?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(container.querySelector('.wf-reel-reroll textarea')).not.toBeNull()
    await act(async () => render('b'))
    expect(container.querySelector('.wf-reel-reroll')).toBeNull()
    expect(container.textContent).toContain('镜头 01 / 03')
    const mainPlayer = container.querySelector<HTMLVideoElement>('video.wf-screening-video')
    expect(mainPlayer?.preload).toBe('auto')
    const preloadVideos = container.querySelectorAll<HTMLVideoElement>('video[data-testid="wf-s5-next-shot-preload"]')
    expect(preloadVideos).toHaveLength(1)
    expect(preloadVideos[0].preload).toBe('auto')
    expect(preloadVideos[0].src).toContain('three.mp4')
    expect(Array.from(container.querySelectorAll<HTMLVideoElement>('.wf-shot-reel video')).every((video) => video.preload === 'none')).toBe(true)
  })

  it('S5 keeps the reroll editor and exposes the rejection after generation fails', async () => {
    const generate = vi.fn(async () => { throw new Error('视频提交被拒绝') })
    await act(async () => root.render(<Stage5ScreeningRoomView
      item={item('a')} storyboardArtifact={null} artifact={videoArtifact('ready')} stageState={stageState}
      running={false} materializing={false} onGenerateVideos={generate} onSelectTake={vi.fn()}
      onMaterializeCanvas={vi.fn()} onJumpToStoryboard={vi.fn()}
    />))
    await act(async () => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('单镜微调'))?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await act(async () => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('提交单镜重抽'))?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(generate).toHaveBeenCalledOnce()
    expect(container.textContent).toContain('视频提交被拒绝')
    expect(container.querySelector('.wf-reel-reroll textarea')).not.toBeNull()
  })

  it('S5 replaces a failed main video with an inline retry and remounts it on retry', async () => {
    await act(async () => root.render(<Stage5ScreeningRoomView
      item={item('a')} storyboardArtifact={null} artifact={videoArtifact('ready')} stageState={stageState}
      running={false} materializing={false} onGenerateVideos={vi.fn()} onSelectTake={vi.fn()}
      onMaterializeCanvas={vi.fn()} onJumpToStoryboard={vi.fn()}
    />))
    const player = container.querySelector<HTMLVideoElement>('.wf-screening-video')!
    await act(async () => player.dispatchEvent(new Event('error', { bubbles: true })))
    expect(container.querySelector('.wf-screening-video')).toBeNull()
    expect(container.textContent).toContain('视频加载失败')
    await act(async () => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('重试加载'))?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(container.querySelector('.wf-screening-video')).not.toBeNull()
    expect(container.textContent).not.toContain('重试加载')
  })

  it('S5 exposes inline per-shot duration selector on pending shots and calls onUpdateShotDuration', async () => {
    const onUpdateShotDuration = vi.fn(async () => {})
    const storyboard: StoryboardArtifact = {
      aspectRatio: '9:16',
      totalDurationSec: 5,
      pacingStyle: '快节奏',
      videoModelKey: 'nori::wan3.0',
      supportsFirstLastFrame: true,
      allowedDurationRange: { min: 4, max: 15 },
      shots: [{
        shotId: 'shot-1',
        shotIndex: 1,
        sceneIndex: 1,
        title: '开场镜头',
        durationSec: 5,
        shotType: '特写',
        cameraMovement: '固定',
        visualDescription: '画面',
        videoPrompt: '提示词',
        referencedAssetIds: [],
        referencedAssetNames: [],
        inputMode: 'text',
        negativeConstraints: '',
      }],
    }
    await act(async () => root.render(<Stage5ScreeningRoomView
      item={item('a')} storyboardArtifact={storyboard} artifact={null} stageState={stageState}
      running={false} materializing={false} onGenerateVideos={vi.fn()} onUpdateShotDuration={onUpdateShotDuration}
      onSelectTake={vi.fn()} onMaterializeCanvas={vi.fn()} onJumpToStoryboard={vi.fn()}
      videoCapabilities={{ minDurationSec: 4, maxDurationSec: 15 }}
    />))
    const select = container.querySelector<HTMLSelectElement>('select[aria-label="镜头 1 时长"]')
    expect(select).not.toBeNull()
    expect(select?.value).toBe('5')
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
      setter.call(select, '8')
      select!.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(onUpdateShotDuration).toHaveBeenCalledWith('shot-1', 8)
  })

  it('S5 displays points-only consumption & per-shot estimated points (never ¥) and highlights @assets in blue', async () => {
    const storyboard: StoryboardArtifact = {
      aspectRatio: '9:16',
      totalDurationSec: 21,
      pacingStyle: '快节奏',
      videoModelKey: 'nori::wan3.0',
      supportsFirstLastFrame: true,
      allowedDurationRange: { min: 4, max: 16 },
      shots: [
        {
          shotId: 'shot-spent',
          shotIndex: 1,
          sceneIndex: 1,
          title: '已生成镜头',
          durationSec: 16,
          shotType: '中景',
          cameraMovement: '固定',
          visualDescription: '画面',
          videoPrompt: '[出镜角色] @林小满风衣装、@苏念 位于 @邻里生鲜店收银台。',
          referencedAssetIds: [],
          referencedAssetNames: ['林小满风衣装', '苏念', '邻里生鲜店收银台'],
          inputMode: 'text',
          negativeConstraints: '',
        },
        {
          shotId: 'shot-pending',
          shotIndex: 2,
          sceneIndex: 2,
          title: '待生成镜头',
          durationSec: 5,
          shotType: '近景',
          cameraMovement: '推镜',
          visualDescription: '画面2',
          videoPrompt: '@纪老板 微笑递出 @酸奶桶。',
          referencedAssetIds: [],
          referencedAssetNames: ['纪老板', '酸奶桶'],
          inputMode: 'text',
          negativeConstraints: '',
        },
      ],
    }
    const videoArtifact: VideoGenArtifact = {
      modelKey: 'nori::wan3.0',
      aspectRatio: '9:16',
      resolution: '480p',
      generateAudio: true,
      inputMode: 'text',
      readyCount: 0,
      totalCount: 2,
      pendingCount: 2,
      failedCount: 0,
      shots: [
        {
          shotId: 'shot-spent',
          shotIndex: 1,
          title: '已生成镜头',
          durationSec: 16,
          prompt: '[出镜角色] @林小满风衣装、@苏念 位于 @邻里生鲜店收银台。',
          referencedAssetIds: [],
          takes: [{
            takeIndex: 1,
            prompt: '[出镜角色] @林小满风衣装、@苏念 位于 @邻里生鲜店收银台。',
            modelKey: 'nori::wan3.0',
            inputMode: 'text',
            aspectRatio: '9:16',
            resolution: '480p',
            durationSec: 16,
            generateAudio: true,
            status: 'queued',
            taskId: 'task-spent-1',
            submittedAt: '2026-01-01',
          }],
          selectedTakeIndex: 0,
        },
        {
          shotId: 'shot-pending',
          shotIndex: 2,
          title: '待生成镜头',
          durationSec: 5,
          prompt: '@纪老板 微笑递出 @酸奶桶。',
          referencedAssetIds: [],
          takes: [],
          selectedTakeIndex: -1,
        },
      ],
    }
    await act(async () => root.render(<Stage5ScreeningRoomView
      item={item('a')} storyboardArtifact={storyboard} artifact={videoArtifact} stageState={stageState}
      running={false} materializing={false}
      cost={{
        spentCny: 6.09,
        ownEstimateCny: 1.9,
        actionEstimateCny: 1.9,
        nextEstimateCny: null,
        videoPerShotCny: { 'shot-spent': 6.09, 'shot-pending': 1.9 },
        videoByDurationCny: { 5: 1.9, 16: 6.09 },
        videoAllShotsEstimateCny: 7.99,
      }}
      taskCosts={{ 'task-spent-1': { cny: 6.09, basis: 'frozen' } }}
      onGenerateVideos={vi.fn()} onSelectTake={vi.fn()} onMaterializeCanvas={vi.fn()} onJumpToStoryboard={vi.fn()}
      videoCapabilities={{ minDurationSec: 4, maxDurationSec: 16 }}
    />))
    expect(container.textContent).not.toContain('¥')
    expect(container.textContent).toContain('本步已消耗 609 积分')
    expect(container.textContent).toContain('本镜 609 积分')
    expect(container.textContent).not.toContain('预估 190 积分')
    expect(container.querySelector('[data-testid="wf-shot-estimate-points"]')).toBeNull()
    const marks = Array.from(container.querySelectorAll<HTMLElement>('.wf-prompt-mention-token')).map((m) => m.textContent)
    expect(marks).toEqual(['@林小满风衣装', '@苏念', '@邻里生鲜店收银台', '@纪老板', '@酸奶桶'])
  })

  it('ModelConfigPopover omits global duration slider for video models and defaults to 480p resolution', async () => {
    const onApply = vi.fn(async () => {})
    await act(async () => root.render(<ModelConfigPopover
      kind="video"
      anchorRef={{ current: null }}
      open
      onClose={vi.fn()}
      modelConfig={DEFAULT_WORKFLOW_MODEL_CONFIG}
      models={[{
        modelKey: 'nori::wan3.0',
        name: 'Wan 3.0',
        available: true,
        supportGenerateAudio: true,
        firstLastFrame: true,
        options: { resolutionOptions: ['480p', '720p', '1080p'], aspectRatioOptions: ['9:16', '16:9'], durationOptions: [2, 5, 10] },
      }]}
      onApply={onApply}
    />))
    expect(container.textContent).toContain('清晰度')
    expect(container.textContent).toContain('480p')
    expect(container.textContent).not.toContain('默认单镜时长')
    expect(container.querySelector('input[aria-label="默认单镜时长"]')).toBeNull()
  })

  it('S5 renders each pending shot actual non-preset duration without falling back to 4s and opens enlarged prompt modal', async () => {
    const storyboard: StoryboardArtifact = {
      aspectRatio: '9:16',
      totalDurationSec: 43,
      pacingStyle: '快节奏',
      videoModelKey: 'nori::wan3.0',
      supportsFirstLastFrame: true,
      allowedDurationRange: { min: 4, max: 30 },
      shots: [
        {
          shotId: 's1',
          shotIndex: 1,
          sceneIndex: 1,
          title: '第一镜',
          durationSec: 19,
          shotType: '中景',
          cameraMovement: '固定',
          visualDescription: '第一镜画面',
          videoPrompt: '第一镜提示词 @女主',
          referencedAssetIds: [],
          referencedAssetNames: ['女主'],
          inputMode: 'text',
          negativeConstraints: '',
        },
        {
          shotId: 's2',
          shotIndex: 2,
          sceneIndex: 2,
          title: '第二镜',
          durationSec: 24,
          shotType: '近景',
          cameraMovement: '推镜',
          visualDescription: '第二镜画面',
          videoPrompt: '第二镜提示词 @男主',
          referencedAssetIds: [],
          referencedAssetNames: ['男主'],
          inputMode: 'text',
          negativeConstraints: '',
        },
      ],
    }
    const videoArtifact: VideoGenArtifact = {
      modelKey: 'nori::wan3.0',
      aspectRatio: '9:16',
      resolution: '480p',
      generateAudio: true,
      inputMode: 'text',
      readyCount: 0,
      totalCount: 2,
      pendingCount: 2,
      failedCount: 0,
      shots: [
        { shotId: 's1', shotIndex: 1, title: '第一镜', durationSec: 19, prompt: '第一镜提示词 @女主', referencedAssetIds: [], takes: [], selectedTakeIndex: -1 },
        { shotId: 's2', shotIndex: 2, title: '第二镜', durationSec: 24, prompt: '第二镜提示词 @男主', referencedAssetIds: [], takes: [], selectedTakeIndex: -1 },
      ],
    }

    await act(async () => root.render(<Stage5ScreeningRoomView
      item={item('s5-dur-modal')}
      storyboardArtifact={storyboard}
      artifact={videoArtifact}
      stageState={stageState}
      running={false}
      materializing={false}
      onUpdateShotDuration={vi.fn(async () => {})}
      onGenerateVideos={vi.fn(async () => {})}
      onSelectTake={vi.fn(async () => {})}
      onMaterializeCanvas={vi.fn(async () => {})}
      onJumpToStoryboard={vi.fn()}
      videoCapabilities={{ minDurationSec: 4, maxDurationSec: 30 }}
    />))

    const sel1 = container.querySelector<HTMLSelectElement>('select[aria-label="镜头 1 时长"]')!
    const sel2 = container.querySelector<HTMLSelectElement>('select[aria-label="镜头 2 时长"]')!
    expect(sel1.value).toBe('19')
    expect(sel2.value).toBe('24')
    expect(sel1.style.paddingRight).toBe('24px')

    const editBtns = Array.from(container.querySelectorAll('button')).filter((b) => b.textContent?.includes('单镜微调'))
    await act(async () => editBtns[1].dispatchEvent(new MouseEvent('click', { bubbles: true })))

    const expandBtn = container.querySelector<HTMLButtonElement>('[data-testid="wf-s5-expand-prompt-btn"]')!
    expect(expandBtn).toBeTruthy()
    await act(async () => expandBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })))

    const modal = document.body.querySelector<HTMLElement>('[data-testid="wf-s5-prompt-modal"]')!
    expect(modal).toBeTruthy()
    expect(modal.textContent).toContain('第二镜')
    const modalTextarea = modal.querySelector('textarea')!
    expect(modalTextarea.value).toContain('第二镜提示词')
  })

  it('S4 drives firstlastframe/image dynamically from live videoCapabilities (no one-way artifact lock) and adapts incompatible shots', async () => {
    const onSaveDraft = vi.fn(async () => {})
    const oldStoryboard: StoryboardArtifact = {
      aspectRatio: '9:16',
      totalDurationSec: 20,
      pacingStyle: '快节奏',
      videoModelKey: 'old::model',
      supportsFirstLastFrame: false,
      allowedDurationRange: { min: 4, max: 15 },
      shots: [
        {
          shotId: 'sb-1',
          shotIndex: 1,
          sceneIndex: 1,
          title: '镜头1',
          durationSec: 12,
          shotType: '中景',
          cameraMovement: '固定',
          visualDescription: 'v1',
          videoPrompt: 'p1',
          referencedAssetIds: [],
          referencedAssetNames: [],
          inputMode: 'firstlastframe',
          negativeConstraints: '',
        },
        {
          shotId: 'sb-2',
          shotIndex: 2,
          sceneIndex: 1,
          title: '镜头2',
          durationSec: 8,
          shotType: '特写',
          cameraMovement: '推',
          visualDescription: 'v2',
          videoPrompt: 'p2',
          referencedAssetIds: [],
          referencedAssetNames: [],
          inputMode: 'image',
          negativeConstraints: '',
        },
      ],
    }

    // 1. Even with artifact.supportsFirstLastFrame === false, switching to a FLF-capable model UNLOCKS firstlastframe
    await act(async () => root.render(
      <Stage4StoryboardView
        item={item('s4-unlock')}
        assetsArtifact={null}
        hasUpstreamScript
        artifact={oldStoryboard}
        modelConfig={{ ...DEFAULT_WORKFLOW_MODEL_CONFIG, videoModelKey: 'nori::wan3.0', videoAspectRatio: '16:9' }}
        videoCapabilities={{ supportsFirstLastFrame: true, supportsFirstFrame: true, minDurationSec: 4, maxDurationSec: 15 }}
        isTrialView={false}
        stageState={stageState}
        running={false}
        saving={false}
        canManageSkills={false}
        onRunStage={vi.fn(async () => {})}
        onUpdateModelConfig={vi.fn(async () => {})}
        onSaveDraft={onSaveDraft}
        onApproveAndNext={vi.fn(async () => {})}
      />,
    ))

    const toolbarMeta = container.querySelector('[data-testid="wf-s4-toolbar-meta"]')!
    expect(toolbarMeta.textContent).toContain('16:9')
    expect(toolbarMeta.textContent).toContain('Wan 3.0')

    const shot1ModeSelect = container.querySelector<HTMLSelectElement>('select[aria-label="镜头 1 模式"]')!
    expect(shot1ModeSelect.querySelector<HTMLOptionElement>('option[value="firstlastframe"]')?.disabled).toBe(false)
    expect(shot1ModeSelect.querySelector<HTMLOptionElement>('option[value="image"]')?.disabled).toBe(false)

    // 2. Switching to a text-only model (!supportsFirstFrame && !supportsFirstLastFrame) disables BOTH image & firstlastframe and shows one-click adapt banner
    await act(async () => root.render(
      <Stage4StoryboardView
        item={item('s4-unlock')}
        assetsArtifact={null}
        hasUpstreamScript
        artifact={oldStoryboard}
        modelConfig={{ ...DEFAULT_WORKFLOW_MODEL_CONFIG, videoModelKey: 't2v::only', videoAspectRatio: '1:1' }}
        videoCapabilities={{ supportsFirstLastFrame: false, supportsFirstFrame: false, minDurationSec: 5, maxDurationSec: 10, durationOptions: [5, 10] }}
        isTrialView={false}
        stageState={stageState}
        running={false}
        saving={false}
        canManageSkills={false}
        onRunStage={vi.fn(async () => {})}
        onUpdateModelConfig={vi.fn(async () => {})}
        onSaveDraft={onSaveDraft}
        onApproveAndNext={vi.fn(async () => {})}
      />,
    ))

    expect(shot1ModeSelect.querySelector<HTMLOptionElement>('option[value="firstlastframe"]')?.disabled).toBe(true)
    expect(shot1ModeSelect.querySelector<HTMLOptionElement>('option[value="image"]')?.disabled).toBe(true)
    const banner = container.querySelector('[data-testid="wf-s4-model-compat-banner"]')!
    expect(banner).toBeTruthy()
    expect(banner.textContent).toContain('2 个分镜')

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="wf-s4-adapt-model-btn"]')!.click()
    })
    expect(container.querySelector('[data-testid="wf-s4-model-compat-banner"]')).toBeNull()

    const saveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.includes('保存修改'))!
    await act(async () => {
      saveBtn.click()
    })
    expect(onSaveDraft).toHaveBeenCalledOnce()
    const saved = (onSaveDraft.mock.calls as unknown[][])[0]?.[0] as StoryboardArtifact
    expect(saved.aspectRatio).toBe('1:1')
    expect(saved.shots.map((s) => ({ durationSec: s.durationSec, inputMode: s.inputMode }))).toEqual([
      { durationSec: 10, inputMode: 'text' },
      { durationSec: 10, inputMode: 'text' },
    ])
  })
})
