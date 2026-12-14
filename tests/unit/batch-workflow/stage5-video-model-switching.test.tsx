// @vitest-environment happy-dom
import { act } from 'react'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiFetchMock = vi.hoisted(() => vi.fn())
const fetchAllWorksMock = vi.hoisted(() => vi.fn())
const routerMock = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }))

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(''),
}))

vi.mock('@/i18n/navigation', () => ({
  Link: ({ children, ...rest }: { children: ReactNode } & Record<string, unknown>) => <a href="#link" {...rest}>{children}</a>,
  useRouter: () => routerMock,
}))

vi.mock('@/components/frameos/FosShell', () => ({
  FosShell: ({ children }: { children: ReactNode }) => <div data-testid="fos-shell">{children}</div>,
  rememberProjectCreationMode: vi.fn(),
}))

vi.mock('@/components/frameos/works/fetch-all-works', () => ({
  fetchAllWorks: (...args: unknown[]) => fetchAllWorksMock(...args),
}))

vi.mock('@/components/frameos/ViewportDialogLayer', () => ({
  ViewportDialogLayer: ({ children }: { children: ReactNode }) => <div data-testid="dialog-layer">{children}</div>,
}))

vi.mock('@/components/ui/viewport-popover', () => ({
  ViewportPopover: ({ children, ...rest }: { children: ReactNode } & Record<string, unknown>) => (
    <div data-testid="viewport-popover" {...rest}>{children}</div>
  ),
}))

vi.mock('@/components/ui/icons', () => ({
  AppIcon: ({ name }: { name: string }) => <span data-icon={name} />,
  Maximize2: () => <span data-icon="maximize" />,
}))

vi.mock('@/components/media/MediaImage', () => ({
  MediaImage: () => <div data-testid="media-image" />,
}))

vi.mock('@/lib/api-fetch', () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}))

vi.mock('@/lib/ui/feedback', () => ({
  confirmAction: vi.fn(async () => true),
}))

vi.mock('@/lib/projects/change-client', () => ({
  notifyProjectChanged: vi.fn(),
}))

vi.mock('@/lib/frameos/multipart-upload-client', () => ({
  isUploadCancelledError: () => false,
  uploadVideoMaterialWithMultipart: vi.fn(),
}))

vi.mock('@/components/batch-workflow/SkillRefinementDock', () => ({
  SkillRefinementDock: () => null,
}))
vi.mock('@/components/batch-workflow/SkillLibraryModal', () => ({
  SkillLibraryModal: () => null,
}))
vi.mock('@/components/batch-workflow/VisualStylePickerModal', () => ({
  VisualStylePickerModal: () => null,
}))
vi.mock('@/components/batch-workflow/WorkflowActionBar', () => ({
  WorkflowActionBar: () => null,
}))

import { BatchWorkflowClient } from '@/components/batch-workflow/BatchWorkflowClient'
import { Stage5ScreeningRoomView } from '@/components/batch-workflow/stages/Stage5ScreeningRoomView'
import { resolveVideoDisplayName } from '@/components/batch-workflow/stages/video-model-helpers'
import type { GenerationConfigOption } from '@/components/batch-workflow/ModelConfigPopover'
import {
  DEFAULT_WORKFLOW_MODEL_CONFIG,
  WORKFLOW_STAGES,
  type BatchItemDTO,
  type BatchRunDTO,
  type BatchStageState,
  type StoryboardArtifact,
  type VideoGenArtifact,
  type VideoShotTake,
  type WorkflowModelConfig,
} from '@/lib/batch-workflow/types'

function jsonResponse(body: unknown, ok = true, status?: number): Response {
  return {
    ok,
    status: status ?? (ok ? 200 : 500),
    clone() {
      return jsonResponse(body, ok, status)
    },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function setSelectValue(select: HTMLSelectElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')
  descriptor?.set?.call(select, value)
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

const completedState: BatchStageState = { status: 'completed', skillSlug: 's' }

const VIDEO_MODELS: GenerationConfigOption[] = [
  {
    modelKey: 'nori::wan3.0',
    name: 'Wan 3.0',
    available: true,
    configured: true,
    firstLastFrame: true,
    supportsFirstFrame: true,
    supportGenerateAudio: true,
    options: {
      aspectRatio: ['9:16', '16:9'],
      resolution: ['480p', '720p', '1080p'],
      duration: [4, 5, 8, 10, 15],
      generationMode: ['text', 'image', 'firstlastframe'],
    },
  },
  {
    modelKey: 'kuaizi::kling-v2',
    name: 'Kuaizi · 可灵 v2',
    available: true,
    configured: true,
    firstLastFrame: false,
    supportsFirstFrame: true,
    supportGenerateAudio: false,
    options: {
      aspectRatio: ['16:9', '1:1'],
      resolution: ['720p', '1080p'],
      duration: [5, 10],
    },
  },
  {
    modelKey: 'topenrouter::seedance-t2v',
    name: 'Seedance T2V',
    available: true,
    configured: true,
    firstLastFrame: false,
    supportsFirstFrame: false,
    supportGenerateAudio: true,
    options: {
      aspectRatio: ['9:16', '16:9'],
      resolution: ['720p'],
      duration: [4, 6, 8],
      generationMode: ['text'],
    },
  },
  {
    modelKey: 'bopbop::unconfigured',
    name: 'BopBop Pro',
    available: false,
    configured: false,
    options: {
      aspectRatio: ['16:9'],
      resolution: ['720p'],
      duration: [5],
    },
  },
]

function makeStoryboard(): StoryboardArtifact {
  return {
    aspectRatio: '9:16',
    totalDurationSec: 13,
    pacingStyle: '快节奏',
    videoModelKey: 'nori::wan3.0',
    supportsFirstLastFrame: true,
    allowedDurationRange: { min: 4, max: 15 },
    shots: [
      {
        shotId: 'S01', shotIndex: 1, sceneIndex: 1, title: '开场冲突', durationSec: 8,
        shotType: '中景', cameraMovement: '固定', visualDescription: 'v1', videoPrompt: '第一镜提示词',
        referencedAssetIds: [], referencedAssetNames: [], inputMode: 'firstlastframe', negativeConstraints: '',
      },
      {
        shotId: 'S02', shotIndex: 2, sceneIndex: 1, title: '反打特写', durationSec: 5,
        shotType: '特写', cameraMovement: '推', visualDescription: 'v2', videoPrompt: '第二镜提示词',
        referencedAssetIds: [], referencedAssetNames: [], inputMode: 'text', negativeConstraints: '',
      },
    ],
  }
}

function makeReadyTake(overrides?: Partial<VideoShotTake>): VideoShotTake {
  return {
    takeIndex: 1,
    taskId: 'task-1',
    prompt: '第一镜提示词',
    modelKey: 'nori::wan3.0',
    inputMode: 'text',
    aspectRatio: '9:16',
    resolution: '480p',
    durationSec: 8,
    generateAudio: true,
    status: 'ready',
    videoUrl: 'https://cdn.example.com/s1.mp4',
    submittedAt: '2026-12-06T00:00:00.000Z',
    ...overrides,
  }
}

function makeVideoArtifact(takesByShot?: Record<string, VideoShotTake[]>): VideoGenArtifact {
  const sb = makeStoryboard()
  return {
    modelKey: 'nori::wan3.0',
    aspectRatio: '9:16',
    resolution: '480p',
    generateAudio: true,
    inputMode: 'text',
    readyCount: 2,
    totalCount: 2,
    pendingCount: 0,
    failedCount: 0,
    shots: sb.shots.map((shot) => {
      const takes = takesByShot?.[shot.shotId] ?? [makeReadyTake({ prompt: shot.videoPrompt })]
      return {
        shotId: shot.shotId,
        shotIndex: shot.shotIndex,
        title: shot.title,
        durationSec: shot.durationSec,
        prompt: shot.videoPrompt,
        referencedAssetIds: [],
        takes,
        selectedTakeIndex: takes.length > 0 ? takes.length - 1 : -1,
      }
    }),
  }
}

function makeItem(opts?: {
  revision?: number
  videoArtifact?: VideoGenArtifact | null
}): BatchItemDTO {
  const stageStates = Object.fromEntries(WORKFLOW_STAGES.map((s) => [s, completedState])) as Record<typeof WORKFLOW_STAGES[number], BatchStageState>
  stageStates.video_gen = { status: 'waiting_review', skillSlug: '' }
  return {
    id: 'item-1',
    batchRunId: 'run-wvm',
    revision: opts?.revision ?? 2,
    executionKey: null,
    index: 0,
    title: '第 1 集',
    inputPayload: {},
    currentStage: 'video_gen',
    status: 'waiting_review',
    stageStates,
    stageOutputs: {
      storyboard: makeStoryboard(),
      ...(opts?.videoArtifact !== undefined && opts.videoArtifact !== null ? { video_gen: opts.videoArtifact } : {}),
    },
    errorMessage: null,
    hasPendingAsyncTasks: false,
    createdAt: '2026-12-06T00:00:00.000Z',
    updatedAt: '2026-12-06T00:00:00.000Z',
  }
}

function makeRun(item: BatchItemDTO, modelConfigPatch?: Partial<WorkflowModelConfig>): BatchRunDTO {
  const modelConfig: WorkflowModelConfig = {
    ...DEFAULT_WORKFLOW_MODEL_CONFIG,
    textModelKey: 'openlux::legacy-text-key',
    imageModelKey: 'openlux::legacy-image-key',
    videoModelKey: 'nori::wan3.0',
    videoAspectRatio: '9:16',
    videoResolution: '480p',
    videoDurationSeconds: 8,
    videoInputMode: 'firstlastframe',
    videoGenerateAudio: true,
    ...modelConfigPatch,
  }
  return {
    id: 'run-wvm',
    userId: 'ws-1',
    createdById: 'ws-1',
    workId: null,
    projectId: 'proj-wvm-1',
    templateId: 'tpl-1',
    templateSnapshot: {
      id: 'tpl-1',
      userId: null,
      isBuiltin: true,
      name: '短剧',
      slug: 'short-drama',
      track: 'short_drama_commerce',
      description: '模板',
      isDefault: true,
      modelConfig,
      stageParams: {},
      stages: WORKFLOW_STAGES.map((stage) => ({
        stage,
        label: stage,
        skillSlug: '',
        gateMode: 'manual_review',
        enabled: true,
      })),
      createdAt: '2026-12-06T00:00:00.000Z',
      updatedAt: '2026-12-06T00:00:00.000Z',
    },
    title: '模型切换批次',
    track: 'short_drama_commerce',
    runMode: 'gated',
    status: 'running',
    totalItems: 1,
    completedItems: 0,
    failedItems: 0,
    modelConfig,
    items: [item],
    hasPendingAsyncTasks: false,
    createdAt: '2026-12-06T00:00:00.000Z',
    updatedAt: '2026-12-06T00:00:00.000Z',
  }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  apiFetchMock.mockReset()
  fetchAllWorksMock.mockReset()
  routerMock.push.mockReset()
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe('Stage 5 & BatchWorkflowClient video model switching', () => {
  it('Stage 5 switcher renders live metadata, disables unconfigured models, normalizes patched fields, and supports per-shot model override in 单镜微调', async () => {
    const onUpdateModelConfig = vi.fn(async () => {})
    const onGenerateVideos = vi.fn(async () => {})
    const activeModelConfig: WorkflowModelConfig = {
      ...DEFAULT_WORKFLOW_MODEL_CONFIG,
      videoModelKey: 'nori::wan3.0',
      videoAspectRatio: '9:16',
      videoResolution: '480p',
      videoDurationSeconds: 8,
      videoGenerateAudio: true,
      videoInputMode: 'firstlastframe',
    }
    const artifact = makeVideoArtifact({
      S01: [
        makeReadyTake({ takeIndex: 1, modelKey: 'nori::wan3.0', aspectRatio: '9:16', resolution: '480p' }),
        makeReadyTake({ takeIndex: 2, modelKey: 'kuaizi::kling-v2', aspectRatio: '16:9', resolution: '720p', videoUrl: 'https://cdn.example.com/s1-v2.mp4' }),
      ],
      S02: [makeReadyTake({ takeIndex: 1, modelKey: 'nori::wan3.0', aspectRatio: '9:16', resolution: '480p' })],
    })

    await act(async () => {
      root.render(
        <Stage5ScreeningRoomView
          item={makeItem({ videoArtifact: artifact })}
          storyboardArtifact={makeStoryboard()}
          artifact={artifact}
          stageState={completedState}
          running={false}
          materializing={false}
          videoModels={VIDEO_MODELS}
          modelConfig={activeModelConfig}
          onUpdateModelConfig={onUpdateModelConfig}
          onGenerateVideos={onGenerateVideos}
          onSelectTake={vi.fn(async () => {})}
          onMaterializeCanvas={vi.fn(async () => {})}
          onJumpToStoryboard={vi.fn()}
        />,
      )
    })

    // Toolbar displays live workflow metadata
    const toolbarMeta = container.querySelector('[data-testid="wf-s5-toolbar-meta"]')!
    expect(toolbarMeta.textContent).toContain('Wan 3.0')
    expect(toolbarMeta.textContent).toContain('9:16')
    expect(toolbarMeta.textContent).toContain('480p')
    expect(toolbarMeta.textContent).toContain('8s')
    expect(toolbarMeta.textContent).toContain('首尾帧')

    // Unconfigured model option is disabled with readable label
    const switcher = container.querySelector<HTMLSelectElement>('[data-testid="wf-s5-video-model-select"]')!
    const disabledOpt = switcher.querySelector<HTMLOptionElement>('option[value="bopbop::unconfigured"]')!
    expect(disabledOpt.disabled).toBe(true)
    expect(disabledOpt.textContent).toContain('未配置')

    // Mixed-model take badges on S01 pills
    const s1Card = container.querySelector<HTMLElement>('[data-shot-id="S01"]')!
    const takeBadges = Array.from(s1Card.querySelectorAll('[data-testid="wf-take-model-badge"]')).map((el) => el.textContent)
    expect(takeBadges).toEqual(['Wan 3.0', '可灵 v2'])

    // mediaRatioClass prioritizes selected take's aspectRatio (16:9 -> landscape, NOT portrait!)
    const viewport = container.querySelector<HTMLElement>('.wf-screening-viewport')!
    expect(viewport.classList.contains('is-portrait')).toBe(false)

    // Switch workflow video model in Stage 5 to kuaizi::kling-v2 -> normalizes ratio/res/duration/mode/audio
    await act(async () => {
      setSelectValue(switcher, 'kuaizi::kling-v2')
    })
    expect(onUpdateModelConfig).toHaveBeenCalledWith({
      videoModelKey: 'kuaizi::kling-v2',
      videoAspectRatio: '16:9',
      videoResolution: '720p',
      videoDurationSeconds: 10,
      videoInputMode: 'image',
      videoGenerateAudio: false,
    })

    // Open 单镜微调 on S01 and test per-shot model override + live capability adaptation
    const editBtn = Array.from(s1Card.querySelectorAll('button')).find((b) => b.textContent?.includes('单镜微调'))!
    await act(async () => {
      editBtn.click()
    })

    const shotModelSelect = s1Card.querySelector<HTMLSelectElement>('[data-testid="wf-s5-shot-model-select"]')!
    expect(shotModelSelect.value).toBe('')
    expect(shotModelSelect.options[0].textContent).toContain('跟随工作流当前模型 (Wan 3.0)')

    // Switch per-shot model to text-only Seedance T2V -> disables image & firstlastframe pills and clamps durationOptions [4, 6, 8]
    await act(async () => {
      setSelectValue(shotModelSelect, 'topenrouter::seedance-t2v')
    })
    const modePills = Array.from(s1Card.querySelectorAll<HTMLButtonElement>('[data-testid="wf-s5-shot-input-mode-pills"] button'))
    expect(modePills.find((b) => b.textContent === '图生视频')?.disabled).toBe(true)
    expect(modePills.find((b) => b.textContent === '首尾帧')?.disabled).toBe(true)
    expect(modePills.find((b) => b.textContent === '全能参考')?.classList.contains('is-active')).toBe(true)

    const shotDurSelect = s1Card.querySelector<HTMLSelectElement>('[data-testid="wf-s5-shot-duration-select"]')!
    expect(Array.from(shotDurSelect.options).map((o) => o.value)).toEqual(['4', '6', '8'])

    const submitShotBtn = Array.from(s1Card.querySelectorAll('button')).find((b) => b.textContent?.includes('提交单镜重抽'))!
    await act(async () => {
      submitShotBtn.click()
    })
    expect(onGenerateVideos).toHaveBeenCalledWith(expect.objectContaining({
      shotIds: ['S01'],
      forceRerun: true,
      shotOverrides: {
        S01: {
          videoModelKey: 'topenrouter::seedance-t2v',
          durationSeconds: 8,
          prompt: '第一镜提示词',
          inputMode: 'text',
          generateAudio: true,
        },
      },
    }))
  })

  it('Stage 5 renders stale/mixed model banner with quick CTAs for rerolling stale-model shots or all shots', async () => {
    const onGenerateVideos = vi.fn(async () => {})
    const mixedArtifact = makeVideoArtifact({
      S01: [makeReadyTake({ takeIndex: 1, modelKey: 'kuaizi::kling-v2', aspectRatio: '16:9' })],
      S02: [makeReadyTake({ takeIndex: 1, modelKey: 'nori::wan3.0', aspectRatio: '9:16' })],
    })
    const liveConfig: WorkflowModelConfig = {
      ...DEFAULT_WORKFLOW_MODEL_CONFIG,
      videoModelKey: 'kuaizi::kling-v2',
      videoAspectRatio: '16:9',
      videoResolution: '720p',
      videoDurationSeconds: 5,
      videoInputMode: 'image',
      videoGenerateAudio: false,
    }

    await act(async () => {
      root.render(
        <Stage5ScreeningRoomView
          item={makeItem({ videoArtifact: mixedArtifact })}
          storyboardArtifact={makeStoryboard()}
          artifact={mixedArtifact}
          stageState={completedState}
          running={false}
          materializing={false}
          videoModels={VIDEO_MODELS}
          modelConfig={liveConfig}
          onUpdateModelConfig={vi.fn(async () => {})}
          onGenerateVideos={onGenerateVideos}
          onSelectTake={vi.fn(async () => {})}
          onMaterializeCanvas={vi.fn(async () => {})}
          onJumpToStoryboard={vi.fn()}
        />,
      )
    })

    const banner = container.querySelector('[data-testid="wf-s5-stale-model-banner"]')!
    expect(banner).toBeTruthy()
    expect(banner.textContent).toContain('当前已切换至 可灵 v2')

    const rerollStaleBtn = container.querySelector<HTMLButtonElement>('[data-testid="wf-s5-reroll-stale-only"]')!
    expect(rerollStaleBtn).toBeTruthy()
    await act(async () => {
      rerollStaleBtn.click()
    })
    expect(onGenerateVideos).toHaveBeenCalledWith({ shotIds: ['S02'], forceRerun: true })

    const rerollAllBtn = container.querySelector<HTMLButtonElement>('[data-testid="wf-s5-reroll-all-live-model"]')!
    await act(async () => {
      rerollAllBtn.click()
    })
    expect(onGenerateVideos).toHaveBeenLastCalledWith({ forceRerun: true })
  })

  it('BatchWorkflowClient sends partial modelConfig patch (no untouched text/image keys), shows switch toast, and forwards shotOverrides.videoModelKey', async () => {
    const initialArtifact = makeVideoArtifact()
    let currentRun = makeRun(makeItem({ revision: 4, videoArtifact: initialArtifact }))
    const patchBodies: Array<Record<string, unknown>> = []
    const videoPostBodies: Array<Record<string, unknown>> = []

    apiFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/api/batch-workflow/skills')) return jsonResponse({ skills: [] })
      if (url.includes('/api/batch-workflow/templates')) return jsonResponse({ templates: [currentRun.templateSnapshot] })
      if (url.includes('/api/frameos/generation-config')) {
        return jsonResponse({
          videoUnderstandingModels: [{ modelKey: 'doubao-seed-2-1-pro', name: 'Seed 2.1', available: true }],
          textModels: [{ modelKey: 'nori::nori-deepseek', name: 'DeepSeek', available: true }],
          imageModels: [{ modelKey: 'nori::nori-image-pro', name: 'Image Pro', available: true }],
          videoModels: VIDEO_MODELS,
        })
      }
      if (url.startsWith('/api/projects/')) return jsonResponse({ project: { id: 'proj-wvm-client', name: '模型切换测试' } })
      if (url.includes('/api/batch-workflow/runs?projectId=')) return jsonResponse({ runs: [currentRun] })
      if (url === '/api/batch-workflow/runs/run-wvm' && (!init?.method || init.method === 'GET')) {
        return jsonResponse({ run: currentRun })
      }
      if (url === '/api/batch-workflow/runs/run-wvm' && init?.method === 'PATCH') {
        const parsed = JSON.parse(String(init.body)) as Record<string, unknown>
        patchBodies.push(parsed)
        currentRun = {
          ...currentRun,
          modelConfig: {
            ...currentRun.modelConfig,
            ...(parsed.modelConfig as Partial<WorkflowModelConfig>),
          },
        }
        return jsonResponse({ run: currentRun })
      }
      if (url === '/api/batch-workflow/runs/run-wvm/cost') return jsonResponse({ totalCny: 0, items: {}, taskCosts: {} })
      if (url === '/api/batch-workflow/runs/run-wvm/items/item-1/videos' && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body)) as Record<string, unknown>
        videoPostBodies.push(parsed)
        return jsonResponse({ run: currentRun, item: currentRun.items![0], outcome: 'running' })
      }
      return jsonResponse({})
    })

    await act(async () => {
      root.render(<BatchWorkflowClient projectId="proj-wvm-client" />)
    })
    await flushMicrotasks()

    const switcher = container.querySelector<HTMLSelectElement>('[data-testid="wf-s5-video-model-select"]')!
    expect(switcher).not.toBeNull()

    await act(async () => {
      setSelectValue(switcher, 'kuaizi::kling-v2')
    })
    await flushMicrotasks()

    expect(patchBodies).toHaveLength(1)
    expect(patchBodies[0]).toEqual({
      expectedRevision: 4,
      modelConfig: {
        videoModelKey: 'kuaizi::kling-v2',
        videoAspectRatio: '16:9',
        videoResolution: '720p',
        videoDurationSeconds: 10,
        videoInputMode: 'image',
        videoGenerateAudio: false,
      },
    })
    // Must NEVER include untouched textModelKey / imageModelKey
    expect((patchBodies[0].modelConfig as Record<string, unknown>).textModelKey).toBeUndefined()
    expect((patchBodies[0].modelConfig as Record<string, unknown>).imageModelKey).toBeUndefined()
    expect(container.textContent).toContain('已切换视频模型为 可灵 v2')

    // Now test per-shot videoModelKey override forwarding to POST /videos
    const s1Card = container.querySelector<HTMLElement>('[data-shot-id="S01"]')!
    const editBtn = Array.from(s1Card.querySelectorAll('button')).find((b) => b.textContent?.includes('单镜微调'))!
    await act(async () => {
      editBtn.click()
    })
    const shotModelSelect = s1Card.querySelector<HTMLSelectElement>('[data-testid="wf-s5-shot-model-select"]')!
    // Following workflow model (now kuaizi::kling-v2) initially disables firstlastframe
    const flfBtnBefore = Array.from(s1Card.querySelectorAll<HTMLButtonElement>('[data-testid="wf-s5-shot-input-mode-pills"] button'))
      .find((b) => b.textContent === '首尾帧')!
    expect(flfBtnBefore.disabled).toBe(true)

    // Override per-shot model back to nori::wan3.0 -> unlocks firstlastframe & 8s inside 单镜微调!
    await act(async () => {
      setSelectValue(shotModelSelect, 'nori::wan3.0')
    })
    const flfBtnAfter = Array.from(s1Card.querySelectorAll<HTMLButtonElement>('[data-testid="wf-s5-shot-input-mode-pills"] button'))
      .find((b) => b.textContent === '首尾帧')!
    expect(flfBtnAfter.disabled).toBe(false)
    await act(async () => {
      flfBtnAfter.click()
    })
    const shotDurSelect = s1Card.querySelector<HTMLSelectElement>('[data-testid="wf-s5-shot-duration-select"]')!
    await act(async () => {
      setSelectValue(shotDurSelect, '8')
    })

    const submitShotBtn = Array.from(s1Card.querySelectorAll('button')).find((b) => b.textContent?.includes('提交单镜重抽'))!
    await act(async () => {
      submitShotBtn.click()
    })
    await flushMicrotasks()

    expect(videoPostBodies).toHaveLength(1)
    expect(videoPostBodies[0]).toMatchObject({
      action: 'generate',
      shotIds: ['S01'],
      forceRerun: true,
      expectedRevision: 4,
      shotOverrides: {
        S01: {
          videoModelKey: 'nori::wan3.0',
          durationSeconds: 8,
          prompt: '第一镜提示词',
          inputMode: 'firstlastframe',
        },
      },
    })

    // Re-open 单镜微调, override then switch back to 跟随工作流当前模型 -> omits videoModelKey
    await act(async () => {
      Array.from(s1Card.querySelectorAll('button')).find((b) => b.textContent?.includes('单镜微调'))!.click()
    })
    const shotModelSelect2 = s1Card.querySelector<HTMLSelectElement>('[data-testid="wf-s5-shot-model-select"]')!
    await act(async () => {
      setSelectValue(shotModelSelect2, 'nori::wan3.0')
    })
    await act(async () => {
      setSelectValue(shotModelSelect2, '')
    })
    await act(async () => {
      Array.from(s1Card.querySelectorAll('button')).find((b) => b.textContent?.includes('提交单镜重抽'))!.click()
    })
    await flushMicrotasks()

    expect(videoPostBodies).toHaveLength(2)
    expect((videoPostBodies[1].shotOverrides as Record<string, Record<string, unknown>>).S01.videoModelKey).toBeUndefined()
    expect((videoPostBodies[1].shotOverrides as Record<string, Record<string, unknown>>).S01.inputMode).toBe('image')
    expect((videoPostBodies[1].shotOverrides as Record<string, Record<string, unknown>>).S01.generateAudio).toBe(false)
  })

  it('Stage 5 单镜微调 defaults audio ON for audio-capable models, disables for non-audio models, resets ON when switching back, and allows explicit mute', async () => {
    const onGenerateVideos = vi.fn(async () => {})
    const staleMutedConfig: WorkflowModelConfig = {
      ...DEFAULT_WORKFLOW_MODEL_CONFIG,
      videoModelKey: 'nori::wan3.0',
      videoAspectRatio: '9:16',
      videoResolution: '480p',
      videoDurationSeconds: 5,
      videoGenerateAudio: false,
      videoInputMode: 'text',
    }
    const artifact = makeVideoArtifact()

    await act(async () => {
      root.render(
        <Stage5ScreeningRoomView
          item={makeItem({ videoArtifact: artifact })}
          storyboardArtifact={makeStoryboard()}
          artifact={artifact}
          stageState={completedState}
          running={false}
          materializing={false}
          videoModels={VIDEO_MODELS}
          modelConfig={staleMutedConfig}
          onUpdateModelConfig={vi.fn(async () => {})}
          onGenerateVideos={onGenerateVideos}
          onSelectTake={vi.fn(async () => {})}
          onMaterializeCanvas={vi.fn(async () => {})}
          onJumpToStoryboard={vi.fn()}
        />,
      )
    })

    const s1Card = container.querySelector<HTMLElement>('[data-shot-id="S01"]')!
    await act(async () => {
      Array.from(s1Card.querySelectorAll('button')).find((b) => b.textContent?.includes('单镜微调'))!.click()
    })

    const audioToggle = s1Card.querySelector<HTMLInputElement>('[data-testid="wf-s5-shot-audio-toggle"]')!
    expect(audioToggle).not.toBeNull()
    expect(audioToggle.disabled).toBe(false)
    // Must default ON even when stale modelConfig.videoGenerateAudio was false
    expect(audioToggle.checked).toBe(true)

    // Switch shot model to non-audio Kling -> disables and unchecks
    const shotModelSelect = s1Card.querySelector<HTMLSelectElement>('[data-testid="wf-s5-shot-model-select"]')!
    await act(async () => {
      setSelectValue(shotModelSelect, 'kuaizi::kling-v2')
    })
    expect(audioToggle.disabled).toBe(true)
    expect(audioToggle.checked).toBe(false)

    // Switch shot model to audio-capable Seedance T2V -> resets ON automatically!
    await act(async () => {
      setSelectValue(shotModelSelect, 'topenrouter::seedance-t2v')
    })
    expect(audioToggle.disabled).toBe(false)
    expect(audioToggle.checked).toBe(true)

    // Explicitly toggle OFF on audio-capable model and submit
    await act(async () => {
      audioToggle.click()
    })
    expect(audioToggle.checked).toBe(false)

    await act(async () => {
      Array.from(s1Card.querySelectorAll('button')).find((b) => b.textContent?.includes('提交单镜重抽'))!.click()
    })
    expect(onGenerateVideos).toHaveBeenCalledWith(expect.objectContaining({
      shotIds: ['S01'],
      forceRerun: true,
      shotOverrides: {
        S01: expect.objectContaining({
          videoModelKey: 'topenrouter::seedance-t2v',
          generateAudio: false,
        }),
      },
    }))
  })

  it('Stage 5 单镜微调 keeps audio enabled while videoModels is loading for non-BopBop models and disables for bopbop::*', async () => {
    const artifact = makeVideoArtifact()
    const nonBopbopConfig: WorkflowModelConfig = {
      ...DEFAULT_WORKFLOW_MODEL_CONFIG,
      videoModelKey: 'nori::wan3.0',
      videoAspectRatio: '9:16',
      videoResolution: '480p',
      videoDurationSeconds: 5,
      videoGenerateAudio: true,
      videoInputMode: 'text',
    }

    await act(async () => {
      root.render(
        <Stage5ScreeningRoomView
          item={makeItem({ videoArtifact: artifact })}
          storyboardArtifact={makeStoryboard()}
          artifact={artifact}
          stageState={completedState}
          running={false}
          materializing={false}
          videoModels={[]}
          videoCapabilities={{ supportGenerateAudio: false }}
          modelConfig={nonBopbopConfig}
          onUpdateModelConfig={vi.fn(async () => {})}
          onGenerateVideos={vi.fn(async () => {})}
          onSelectTake={vi.fn(async () => {})}
          onMaterializeCanvas={vi.fn(async () => {})}
          onJumpToStoryboard={vi.fn()}
        />,
      )
    })

    const s1Card = container.querySelector<HTMLElement>('[data-shot-id="S01"]')!
    await act(async () => {
      Array.from(s1Card.querySelectorAll('button')).find((b) => b.textContent?.includes('单镜微调'))!.click()
    })

    const audioToggle = s1Card.querySelector<HTMLInputElement>('[data-testid="wf-s5-shot-audio-toggle"]')!
    expect(audioToggle).not.toBeNull()
    expect(audioToggle.disabled).toBe(false)
    expect(audioToggle.checked).toBe(true)

    const bopbopConfig: WorkflowModelConfig = {
      ...nonBopbopConfig,
      videoModelKey: 'bopbop::seedance2.5',
      videoGenerateAudio: false,
    }
    await act(async () => {
      root.render(
        <Stage5ScreeningRoomView
          item={makeItem({ videoArtifact: artifact })}
          storyboardArtifact={makeStoryboard()}
          artifact={artifact}
          stageState={completedState}
          running={false}
          materializing={false}
          videoModels={[]}
          videoCapabilities={{ supportGenerateAudio: false }}
          modelConfig={bopbopConfig}
          onUpdateModelConfig={vi.fn(async () => {})}
          onGenerateVideos={vi.fn(async () => {})}
          onSelectTake={vi.fn(async () => {})}
          onMaterializeCanvas={vi.fn(async () => {})}
          onJumpToStoryboard={vi.fn()}
        />,
      )
    })

    expect(s1Card.querySelector<HTMLInputElement>('[data-testid="wf-s5-shot-audio-toggle"]')!.disabled).toBe(true)
    expect(s1Card.querySelector<HTMLInputElement>('[data-testid="wf-s5-shot-audio-toggle"]')!.checked).toBe(false)
  })

  it('resolves team::m_* display names across Stage 5 take badges, screening bar, toolbar meta, reroll select, and never leaks raw alias hashes', async () => {
    expect(resolveVideoDisplayName('team::m_ey0ydtq5', [], { 'team::m_ey0ydtq5': 'Seedance 2.0 fast（特价版）' })).toBe('Seedance 2.0 fast（特价版）')
    expect(resolveVideoDisplayName('team::m_ey0ydtq5', [])).toBe('团队自定义模型')
    expect(resolveVideoDisplayName('m_ey0ydtq5', [])).toBe('团队自定义模型')

    const teamConfig: WorkflowModelConfig = {
      ...DEFAULT_WORKFLOW_MODEL_CONFIG,
      videoModelKey: 'team::m_ey0ydtq5',
      videoAspectRatio: '9:16',
      videoResolution: '480p',
      videoDurationSeconds: 5,
      videoGenerateAudio: true,
      videoInputMode: 'text',
    }
    const artifact = makeVideoArtifact({
      S01: [
        makeReadyTake({ takeIndex: 1, modelKey: 'team::m_ey0ydtq5' }),
        makeReadyTake({ takeIndex: 2, modelKey: 'team::m_unmapped99', videoUrl: 'https://cdn.example.com/s1-v2.mp4' }),
      ],
      S02: [makeReadyTake({ takeIndex: 1, modelKey: 'team::m_ey0ydtq5' })],
    })
    artifact.modelKey = 'team::m_ey0ydtq5'
    // Select take 0 (team::m_ey0ydtq5) so wf-screening-now reflects it
    artifact.shots[0].selectedTakeIndex = 0

    await act(async () => {
      root.render(
        <Stage5ScreeningRoomView
          item={makeItem({ videoArtifact: artifact })}
          storyboardArtifact={makeStoryboard()}
          artifact={artifact}
          stageState={completedState}
          running={false}
          materializing={false}
          videoModels={VIDEO_MODELS}
          modelDisplayNames={{ 'team::m_ey0ydtq5': 'Seedance 2.0 fast（特价版）' }}
          modelConfig={teamConfig}
          onUpdateModelConfig={vi.fn(async () => {})}
          onGenerateVideos={vi.fn(async () => {})}
          onSelectTake={vi.fn(async () => {})}
          onMaterializeCanvas={vi.fn(async () => {})}
          onJumpToStoryboard={vi.fn()}
        />,
      )
    })

    const toolbarMeta = container.querySelector('[data-testid="wf-s5-toolbar-meta"]')!
    expect(toolbarMeta.textContent).toContain('Seedance 2.0 fast（特价版）')
    expect(toolbarMeta.textContent).not.toContain('m_ey0ydtq5')

    const switcher = container.querySelector<HTMLSelectElement>('[data-testid="wf-s5-video-model-select"]')!
    expect(switcher.options[0].textContent).toBe('Seedance 2.0 fast（特价版）（当前）')
    expect(switcher.textContent).not.toContain('m_ey0ydtq5')

    const screeningNow = container.querySelector('.wf-screening-now')!
    expect(screeningNow.textContent).toContain('Seedance 2.0 fast（特价版）')
    expect(screeningNow.textContent).not.toContain('m_ey0ydtq5')

    const s1Card = container.querySelector<HTMLElement>('[data-shot-id="S01"]')!
    const badges = Array.from(s1Card.querySelectorAll<HTMLElement>('[data-testid="wf-take-model-badge"]'))
    expect(badges.map((el) => el.textContent)).toEqual(['Seedance 2.0 fast（特价版）', '团队自定义模型'])
    expect(badges[0].className).toContain('max-w-[160px]')
    expect(badges[0].getAttribute('title')).toBe('Seedance 2.0 fast（特价版）')
    expect(s1Card.textContent).not.toContain('m_ey0ydtq5')
    expect(s1Card.textContent).not.toContain('m_unmapped99')

    await act(async () => {
      Array.from(s1Card.querySelectorAll('button')).find((b) => b.textContent?.includes('单镜微调'))!.click()
    })

    const rerollControls = s1Card.querySelector<HTMLElement>('[data-testid="wf-s5-shot-reroll-controls"]')!
    expect(rerollControls.className).toContain('wf-s5-reroll-grid')
    expect(rerollControls.querySelectorAll('.wf-s5-reroll-row').length).toBeGreaterThanOrEqual(4)
    expect(rerollControls.querySelectorAll('.wf-s5-reroll-label').length).toBeGreaterThanOrEqual(4)
    expect(rerollControls.querySelectorAll('.wf-s5-reroll-control').length).toBeGreaterThanOrEqual(4)

    const shotModelSelect = s1Card.querySelector<HTMLSelectElement>('[data-testid="wf-s5-shot-model-select"]')!
    expect(shotModelSelect.options[0].textContent).toBe('跟随工作流当前模型 (Seedance 2.0 fast（特价版）)')
    expect(shotModelSelect.textContent).not.toContain('m_ey0ydtq5')

    // Even when modelDisplayNames is completely absent, raw team::m_* MUST NOT render raw m_ey0ydtq5
    await act(async () => {
      root.render(
        <Stage5ScreeningRoomView
          item={makeItem({ videoArtifact: artifact })}
          storyboardArtifact={makeStoryboard()}
          artifact={artifact}
          stageState={completedState}
          running={false}
          materializing={false}
          videoModels={VIDEO_MODELS}
          modelConfig={teamConfig}
          onUpdateModelConfig={vi.fn(async () => {})}
          onGenerateVideos={vi.fn(async () => {})}
          onSelectTake={vi.fn(async () => {})}
          onMaterializeCanvas={vi.fn(async () => {})}
          onJumpToStoryboard={vi.fn()}
        />,
      )
    })
    expect(container.textContent).not.toContain('m_ey0ydtq5')
    expect(container.textContent).not.toContain('m_unmapped99')
    expect(container.querySelector('[data-testid="wf-s5-toolbar-meta"]')!.textContent).toContain('团队自定义模型')
  })

  it('BatchWorkflowClient merges generation-config and activeRun modelDisplayNames so top strip and Stage 5 resolve team::m_ey0ydtq5 cleanly', async () => {
    const artifact = makeVideoArtifact({
      S01: [makeReadyTake({ takeIndex: 1, modelKey: 'team::m_ey0ydtq5' })],
      S02: [makeReadyTake({ takeIndex: 1, modelKey: 'team::m_from_gen_cfg' })],
    })
    artifact.modelKey = 'team::m_ey0ydtq5'
    const baseRun = makeRun(makeItem({ revision: 3, videoArtifact: artifact }), {
      videoModelKey: 'team::m_ey0ydtq5',
    })
    const currentRun = {
      ...baseRun,
      modelDisplayNames: {
        'team::m_ey0ydtq5': 'Seedance 2.0 fast（特价版）',
      },
    }

    apiFetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/api/batch-workflow/skills')) return jsonResponse({ skills: [] })
      if (url.includes('/api/batch-workflow/templates')) return jsonResponse({ templates: [currentRun.templateSnapshot] })
      if (url.includes('/api/frameos/generation-config')) {
        return jsonResponse({
          videoUnderstandingModels: [{ modelKey: 'doubao-seed-2-1-pro', name: 'Seed 2.1', available: true }],
          textModels: [{ modelKey: 'nori::nori-deepseek', name: 'DeepSeek', available: true }],
          imageModels: [{ modelKey: 'nori::nori-image-pro', name: 'Image Pro', available: true }],
          videoModels: VIDEO_MODELS,
          modelDisplayNames: {
            'team::m_from_gen_cfg': '团队可灵专线',
          },
        })
      }
      if (url.startsWith('/api/projects/')) return jsonResponse({ project: { id: 'proj-wvm-alias-display', name: '别名解析测试' } })
      if (url.includes('/api/batch-workflow/runs?projectId=')) return jsonResponse({ runs: [currentRun] })
      if (url === '/api/batch-workflow/runs/run-wvm') return jsonResponse({ run: currentRun })
      if (url === '/api/batch-workflow/runs/run-wvm/cost') return jsonResponse({ totalCny: 0, items: {}, taskCosts: {} })
      return jsonResponse({})
    })

    await act(async () => {
      root.render(<BatchWorkflowClient projectId="proj-wvm-alias-display" />)
    })
    await flushMicrotasks()

    const topVideoChip = container.querySelector('[data-testid="wf-control-video"]')!
    expect(topVideoChip.textContent).toContain('Seedance 2.0 fast（特价版）')
    expect(topVideoChip.textContent).not.toContain('m_ey0ydtq5')

    expect(container.querySelector('[data-testid="wf-s5-toolbar-meta"]')!.textContent).toContain('Seedance 2.0 fast（特价版）')
    const allBadges = Array.from(container.querySelectorAll('[data-testid="wf-take-model-badge"]')).map((el) => el.textContent)
    expect(allBadges).toContain('Seedance 2.0 fast（特价版）')
    expect(allBadges).toContain('团队可灵专线')
    expect(container.textContent).not.toContain('m_ey0ydtq5')
    expect(container.textContent).not.toContain('m_from_gen_cfg')
  })
})
