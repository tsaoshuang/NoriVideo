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
import {
  DEFAULT_WORKFLOW_MODEL_CONFIG,
  WORKFLOW_STAGES,
  type BatchItemDTO,
  type BatchRunDTO,
  type BatchStageState,
  type StoryboardArtifact,
  type VideoGenArtifact,
  type VideoShotTake,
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

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const completedState: BatchStageState = { status: 'completed', skillSlug: 's' }

function makeStoryboard(): StoryboardArtifact {
  return {
    aspectRatio: '9:16',
    totalDurationSec: 15,
    pacingStyle: '快节奏',
    videoModelKey: 'nori::wan3.0',
    supportsFirstLastFrame: true,
    allowedDurationRange: { min: 4, max: 15 },
    shots: [
      { shotId: 'S01', shotIndex: 1, sceneIndex: 1, title: '第一镜开场', durationSec: 5, shotType: '近景', cameraMovement: '固定', visualDescription: 'v1', videoPrompt: 'p1', referencedAssetIds: [], referencedAssetNames: [], inputMode: 'text', negativeConstraints: '' },
      { shotId: 'S02', shotIndex: 2, sceneIndex: 1, title: '第二镜特写', durationSec: 5, shotType: '特写', cameraMovement: '推镜', visualDescription: 'v2', videoPrompt: 'p2', referencedAssetIds: [], referencedAssetNames: [], inputMode: 'text', negativeConstraints: '' },
      { shotId: 'S03', shotIndex: 3, sceneIndex: 1, title: '第三镜收尾', durationSec: 5, shotType: '全景', cameraMovement: '拉镜', visualDescription: 'v3', videoPrompt: 'p3', referencedAssetIds: [], referencedAssetNames: [], inputMode: 'text', negativeConstraints: '' },
    ],
  }
}

function makeVideoArtifact(shotTakes?: Record<string, VideoShotTake[]>): VideoGenArtifact {
  const sb = makeStoryboard()
  return {
    modelKey: 'nori::wan3.0',
    aspectRatio: '9:16',
    resolution: '480p',
    generateAudio: true,
    inputMode: 'text',
    readyCount: 0,
    totalCount: sb.shots.length,
    pendingCount: sb.shots.length,
    failedCount: 0,
    shots: sb.shots.map((shot) => {
      const takes = shotTakes?.[shot.shotId] || []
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
  videoStatus?: BatchStageState['status']
  videoArtifact?: VideoGenArtifact | null
}): BatchItemDTO {
  const stageStates = Object.fromEntries(WORKFLOW_STAGES.map((s) => [s, completedState])) as Record<typeof WORKFLOW_STAGES[number], BatchStageState>
  stageStates.video_gen = {
    status: opts?.videoStatus ?? 'pending',
    skillSlug: '',
    ...(opts?.videoStatus === 'running' ? { taskIds: ['task-s01'] } : {}),
  }
  return {
    id: 'item-1',
    batchRunId: 'run-1',
    revision: opts?.revision ?? 0,
    executionKey: null,
    index: 0,
    title: '第 1 集',
    inputPayload: {},
    currentStage: 'video_gen',
    status: opts?.videoStatus === 'running' ? 'running' : 'queued',
    stageStates,
    stageOutputs: {
      storyboard: makeStoryboard(),
      ...(opts?.videoArtifact !== undefined && opts.videoArtifact !== null ? { video_gen: opts.videoArtifact } : {}),
    },
    errorMessage: null,
    hasPendingAsyncTasks: opts?.videoStatus === 'running',
    createdAt: '2026-12-06T00:00:00.000Z',
    updatedAt: '2026-12-06T00:00:00.000Z',
  }
}

function makeRun(item: BatchItemDTO): BatchRunDTO {
  return {
    id: 'run-1',
    userId: 'ws-1',
    createdById: 'ws-1',
    workId: null,
    projectId: 'proj-1',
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
      modelConfig: DEFAULT_WORKFLOW_MODEL_CONFIG,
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
    title: '测试批次',
    track: 'short_drama_commerce',
    runMode: 'gated',
    status: 'running',
    totalItems: 1,
    completedItems: 0,
    failedItems: 0,
    modelConfig: DEFAULT_WORKFLOW_MODEL_CONFIG,
    items: [item],
    hasPendingAsyncTasks: item.stageStates.video_gen.status === 'running',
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

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('Stage5ScreeningRoomView concurrent per-shot controls', () => {
  it('tracks per-shot submitting state independently so clicking S01 does not lock S02, while guarding same-shot double-click', async () => {
    const s1Gate = deferred<void>()
    const s2Gate = deferred<void>()
    const calls: Array<{ shotIds?: string[] }> = []

    const onGenerateVideos = vi.fn(async (opts?: { shotIds?: string[] }) => {
      calls.push({ shotIds: opts?.shotIds })
      if (opts?.shotIds?.[0] === 'S01') await s1Gate.promise
      if (opts?.shotIds?.[0] === 'S02') await s2Gate.promise
    })

    const item = makeItem({ videoStatus: 'pending', videoArtifact: makeVideoArtifact() })
    await act(async () => {
      root.render(
        <Stage5ScreeningRoomView
          item={item}
          storyboardArtifact={item.stageOutputs.storyboard!}
          artifact={item.stageOutputs.video_gen!}
          stageState={item.stageStates.video_gen}
          running={false}
          materializing={false}
          onGenerateVideos={onGenerateVideos}
          onSelectTake={vi.fn(async () => {})}
          onMaterializeCanvas={vi.fn(async () => {})}
          onJumpToStoryboard={vi.fn()}
        />,
      )
    })

    // Click `立即生成本镜头` on S01
    const playerBtn1 = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('立即生成本镜头'))!
    expect(playerBtn1.disabled).toBe(false)
    await act(async () => {
      playerBtn1.click()
    })
    expect(calls).toEqual([{ shotIds: ['S01'] }])

    // S01 player button & S01 reel buttons are now submitting/disabled, while S02 reel buttons stay enabled!
    const s1Card = container.querySelector<HTMLElement>('[data-shot-id="S01"]')!
    const s2Card = container.querySelector<HTMLElement>('[data-shot-id="S02"]')!
    const s1GenerateBtn = Array.from(s1Card.querySelectorAll('button')).find((b) => b.textContent?.includes('提交中'))!
    expect(s1GenerateBtn.disabled).toBe(true)

    // Attempt rapid duplicate click on S01 -> ignored!
    await act(async () => {
      s1GenerateBtn.click()
    })
    expect(calls).toHaveLength(1)

    // Switch active shot to S02 while S01 is STILL in-flight -> player `立即生成本镜头` is enabled for S02!
    await act(async () => {
      s2Card.click()
    })
    const playerBtn2 = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('立即生成本镜头'))!
    expect(playerBtn2.disabled).toBe(false)

    await act(async () => {
      playerBtn2.click()
    })
    expect(calls).toEqual([{ shotIds: ['S01'] }, { shotIds: ['S02'] }])

    // `生成剩余 1 个镜头` excludes BOTH in-flight S01 and S02 -> only S03 remains
    const remainingBtn = container.querySelector<HTMLButtonElement>('.wf-s5-generate-cta')!
    expect(remainingBtn.disabled).toBe(false)
    expect(remainingBtn.textContent).toContain('生成剩余 1 个镜头')

    await act(async () => {
      s1Gate.resolve()
      s2Gate.resolve()
    })
  })

  it('keeps S02 clickable via `立即生成本镜头` and `重抽` when S01 is already polling (queued take)', async () => {
    const onGenerateVideos = vi.fn(async () => {})
    const artifact = makeVideoArtifact({
      S01: [{ takeIndex: 1, taskId: 'task-s01', status: 'queued', prompt: 'p1', modelKey: 'nori::wan3.0', inputMode: 'text', aspectRatio: '9:16', resolution: '480p', durationSec: 5, generateAudio: true, submittedAt: '2026-12-06T00:00:00.000Z' }],
      S02: [{ takeIndex: 1, taskId: 'task-s02-old', status: 'ready', videoUrl: 'https://cdn.example/s2.mp4', prompt: 'p2', modelKey: 'nori::wan3.0', inputMode: 'text', aspectRatio: '9:16', resolution: '480p', durationSec: 5, generateAudio: true, submittedAt: '2026-12-06T00:00:00.000Z' }],
    })
    const item = makeItem({ videoStatus: 'running', videoArtifact: artifact })

    await act(async () => {
      root.render(
        <Stage5ScreeningRoomView
          item={item}
          storyboardArtifact={item.stageOutputs.storyboard!}
          artifact={artifact}
          stageState={item.stageStates.video_gen}
          running={false}
          materializing={false}
          onGenerateVideos={onGenerateVideos}
          onSelectTake={vi.fn(async () => {})}
          onMaterializeCanvas={vi.fn(async () => {})}
          onJumpToStoryboard={vi.fn()}
        />,
      )
    })

    const s1Reroll = Array.from(container.querySelector('[data-shot-id="S01"]')!.querySelectorAll('button')).find((b) => b.textContent?.includes('重抽'))!
    expect(s1Reroll.disabled).toBe(true)

    const s2Reroll = Array.from(container.querySelector('[data-shot-id="S02"]')!.querySelectorAll('button')).find((b) => b.textContent?.includes('重抽'))!
    expect(s2Reroll.disabled).toBe(false)
    await act(async () => {
      s2Reroll.click()
    })
    expect(onGenerateVideos).toHaveBeenCalledWith({ shotIds: ['S02'], forceRerun: true })

    // S03 is still pending -> click card to select S03 and click `立即生成本镜头`
    await act(async () => {
      container.querySelector<HTMLElement>('[data-shot-id="S03"]')!.click()
    })
    const playerBtn3 = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('立即生成本镜头'))!
    expect(playerBtn3.disabled).toBe(false)
    await act(async () => {
      playerBtn3.click()
    })
    expect(onGenerateVideos).toHaveBeenLastCalledWith({ shotIds: ['S03'], forceRerun: true })
  })
})

describe('BatchWorkflowClient full S5 concurrent per-shot flow', () => {
  it('submits S02 while S01 POST /videos is still pending, merges out-of-order responses without losing S01 or S02, and avoids STAGE_ALREADY_RUNNING toast', async () => {
    const initialRun = makeRun(makeItem({ revision: 0, videoStatus: 'pending', videoArtifact: null }))
    const postS1Deferred = deferred<Response>()
    const postS2Deferred = deferred<Response>()
    const videoPostBodies: Array<Record<string, unknown>> = []

    apiFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/api/batch-workflow/skills')) return jsonResponse({ skills: [] })
      if (url.includes('/api/batch-workflow/templates')) return jsonResponse({ templates: initialRun.templateSnapshot ? [initialRun.templateSnapshot] : [] })
      if (url.includes('/api/frameos/generation-config')) {
        return jsonResponse({
          videoUnderstandingModels: [{ modelKey: 'doubao-seed-2-1-pro', name: 'Seed 2.1', available: true }],
          textModels: [{ modelKey: 'nori::nori-deepseek', name: 'DeepSeek', available: true }],
          imageModels: [{ modelKey: 'nori::nori-image-pro', name: 'Image Pro', available: true }],
          videoModels: [{ modelKey: 'nori::wan3.0', name: 'Wan 3.0', available: true, options: { duration: [4, 5, 8, 10], resolution: ['480p', '720p'] } }],
        })
      }
      if (url === '/api/projects/proj-1') return jsonResponse({ project: { id: 'proj-1', name: '测试短剧' } })
      if (url.includes('/api/batch-workflow/runs?projectId=proj-1')) return jsonResponse({ runs: [initialRun] })
      if (url === '/api/batch-workflow/runs/run-1') return jsonResponse({ run: initialRun })
      if (url === '/api/batch-workflow/runs/run-1/cost') return jsonResponse({ totalCny: 0, items: {}, taskCosts: {} })
      if (url === '/api/batch-workflow/runs/run-1/items/item-1/videos' && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body)) as Record<string, unknown>
        videoPostBodies.push(parsed)
        const shotId = (parsed.shotIds as string[] | undefined)?.[0]
        if (shotId === 'S01') return postS1Deferred.promise
        if (shotId === 'S02') return postS2Deferred.promise
      }
      return jsonResponse({})
    })

    await act(async () => {
      root.render(<BatchWorkflowClient projectId="proj-1" />)
    })
    await flushMicrotasks()

    // Ensure Stage 5 is rendered
    expect(container.querySelector('[data-stage="video_gen"]')).not.toBeNull()

    // Click `立即生成本镜头` on S01
    const s1PlayerBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('立即生成本镜头'))!
    await act(async () => {
      s1PlayerBtn.click()
    })
    await flushMicrotasks()
    expect(videoPostBodies).toHaveLength(1)
    expect(videoPostBodies[0]).toMatchObject({ action: 'generate', shotIds: ['S01'], expectedRevision: 0 })

    // Double-click S01 while S01 POST is pending -> NOT sent twice!
    const s1ReelCard = container.querySelector<HTMLElement>('[data-shot-id="S01"]')!
    const s1SubmittingBtn = Array.from(s1ReelCard.querySelectorAll('button')).find((b) => b.textContent?.includes('提交中'))!
    expect(s1SubmittingBtn.disabled).toBe(true)

    // Click S02 reel card while S01 is STILL pending and click `立即生成本镜头`
    await act(async () => {
      container.querySelector<HTMLElement>('[data-shot-id="S02"]')!.click()
    })
    const s2PlayerBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('立即生成本镜头'))!
    expect(s2PlayerBtn.disabled).toBe(false)

    await act(async () => {
      s2PlayerBtn.click()
    })
    await flushMicrotasks()

    expect(videoPostBodies).toHaveLength(2)
    expect(videoPostBodies[1]).toMatchObject({ action: 'generate', shotIds: ['S02'] })
    expect(container.textContent).not.toContain('该环节正在执行，请稍候')

    // Resolve S01 FIRST with revision=3 (containing both S01 & S02), then resolve S02 SECOND with older revision=2 (containing only S02)
    const runRev3 = makeRun(makeItem({
      revision: 3,
      videoStatus: 'running',
      videoArtifact: makeVideoArtifact({
        S01: [{ takeIndex: 1, taskId: 'task-s01', status: 'queued', prompt: 'p1', modelKey: 'nori::wan3.0', inputMode: 'text', aspectRatio: '9:16', resolution: '480p', durationSec: 5, generateAudio: true, submittedAt: '2026-12-06T00:00:00.000Z' }],
        S02: [{ takeIndex: 1, taskId: 'task-s02', status: 'queued', prompt: 'p2', modelKey: 'nori::wan3.0', inputMode: 'text', aspectRatio: '9:16', resolution: '480p', durationSec: 5, generateAudio: true, submittedAt: '2026-12-06T00:00:00.000Z' }],
      }),
    }))
    const runRev2 = makeRun(makeItem({
      revision: 2,
      videoStatus: 'running',
      videoArtifact: makeVideoArtifact({
        S02: [{ takeIndex: 1, taskId: 'task-s02', status: 'queued', prompt: 'p2', modelKey: 'nori::wan3.0', inputMode: 'text', aspectRatio: '9:16', resolution: '480p', durationSec: 5, generateAudio: true, submittedAt: '2026-12-06T00:00:00.000Z' }],
      }),
    }))

    await act(async () => {
      postS1Deferred.resolve(jsonResponse({ run: runRev3, item: runRev3.items![0], outcome: 'running' }))
    })
    await flushMicrotasks()

    await act(async () => {
      postS2Deferred.resolve(jsonResponse({ run: runRev2, item: runRev2.items![0], outcome: 'running' }))
    })
    await flushMicrotasks()

    // BOTH S01 and S02 must show queued/generating in UI (S02's older rev=2 did NOT overwrite S01!)
    expect(container.querySelector('[data-shot-id="S01"]')!.textContent).toContain('排队中')
    expect(container.querySelector('[data-shot-id="S02"]')!.textContent).toContain('排队中')
    expect(container.querySelector('[data-shot-id="S03"]')!.textContent).toContain('待生成')
    expect(container.textContent).not.toContain('该环节正在执行，请稍候')
  })
})
