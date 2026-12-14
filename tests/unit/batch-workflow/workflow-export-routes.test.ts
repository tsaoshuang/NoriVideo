import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { TASK_STATUS, TASK_TYPE } from '@/lib/task/types'
import type { BatchItemDTO, WorkflowExportRecord } from '@/lib/batch-workflow/types'

const auth = vi.hoisted(() => ({
  requireUserAuth: vi.fn(),
  isErrorResponse: (value: unknown) => value instanceof Response,
}))
const access = vi.hoisted(() => ({
  getWorkspaceActor: vi.fn(),
  isProjectHiddenFromActor: vi.fn(async () => false),
}))
const service = vi.hoisted(() => ({
  getBatchRunById: vi.fn(),
  mapBatchItemRow: vi.fn((row: { dto: BatchItemDTO }) => row.dto),
}))
const itemStore = vi.hoisted(() => ({
  readBatchItemRow: vi.fn(),
  updateBatchItemWithRetry: vi.fn(),
}))
const submitter = vi.hoisted(() => ({
  submitTask: vi.fn(),
}))
const prismaMock = vi.hoisted(() => ({
  task: {
    findUnique: vi.fn(async () => null),
    findMany: vi.fn(async (): Promise<Array<{ id: string; status: string; progress: number; errorMessage: string | null; result?: unknown }>> => []),
    findFirst: vi.fn(async (): Promise<{ id: string; status: string; progress: number } | null> => null),
    count: vi.fn(async (): Promise<number> => 0),
  },
}))
const rateLimitMock = vi.hoisted(() => ({
  checkRateLimit: vi.fn(async () => ({ limited: false, remaining: 9, retryAfterSeconds: 0 })),
}))
const storageMock = vi.hoisted(() => ({
  getSignedObjectUrl: vi.fn(async (key: string) => `https://cdn.example.com/${key}?sig=1`),
  getObjectBuffer: vi.fn(async () => Buffer.from('zip-bytes')),
  toFetchableUrl: vi.fn((u: string) => u),
}))

vi.mock('@/lib/api-auth', () => auth)
vi.mock('@/lib/collaboration/access', () => access)
vi.mock('@/lib/batch-workflow/service', () => service)
vi.mock('@/lib/batch-workflow/item-store', () => itemStore)
vi.mock('@/lib/task/submitter', () => submitter)
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/rate-limit', () => rateLimitMock)
vi.mock('@/lib/storage', () => storageMock)
vi.mock('@/lib/account/request-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/account/request-context')>()),
  setAccountActorContext: vi.fn(),
}))

import { GET as exportGET, POST as exportPOST } from '@/app/api/batch-workflow/runs/[runId]/items/[itemId]/export/route'
import { GET as downloadGET } from '@/app/api/batch-workflow/runs/[runId]/items/[itemId]/export/download/route'

const routeContext = { params: Promise.resolve({ runId: 'run-1', itemId: 'item-1' }) }

function makeItem(opts?: {
  selectedTakeIndex?: number
  readyTakes?: boolean
  exports?: Partial<Record<'final_mp4' | 'jianying_project' | 'clips_zip', WorkflowExportRecord>>
}): BatchItemDTO {
  const readyTakes = opts?.readyTakes !== false
  const selectedTakeIndex = opts?.selectedTakeIndex ?? 0
  return {
    id: 'item-1',
    batchRunId: 'run-1',
    index: 0,
    title: '暴雨夜短剧',
    inputPayload: { aspectRatio: '9:16' },
    currentStage: 'video_gen',
    status: 'waiting_review',
    revision: 1,
    errorMessage: null,
    hasPendingAsyncTasks: false,
    stageStates: {
      script_analysis: { status: 'approved', skillSlug: 'script_analysis' },
      script_rewrite: { status: 'approved', skillSlug: 'script_rewrite' },
      asset_extraction: { status: 'approved', skillSlug: 'asset_extraction' },
      storyboard: { status: 'approved', skillSlug: 'storyboard' },
      video_gen: { status: 'waiting_review', skillSlug: 'video_gen' },
    },
    stageOutputs: {
      storyboard: {
        aspectRatio: '9:16',
        totalDurationSec: 5,
        pacingStyle: 'fast',
        videoModelKey: 'openlux::seedance-2.0',
        supportsFirstLastFrame: true,
        allowedDurationRange: { min: 4, max: 15 },
        shots: [
          {
            shotId: 'shot-1',
            shotIndex: 1,
            sceneIndex: 1,
            title: '开场镜头',
            durationSec: 5,
            shotType: '特写',
            cameraMovement: '推进',
            inputMode: 'text',
            visualDescription: '暴雨街道',
            dialogue: '谁在外面？',
            onscreenText: '',
            videoPrompt: 'rainy street',
            negativeConstraints: '',
            referencedAssetIds: [],
            referencedAssetNames: [],
          },
        ],
      },
      video_gen: {
        modelKey: 'openlux::seedance-2.0',
        inputMode: 'text',
        aspectRatio: '9:16',
        resolution: '720p',
        generateAudio: true,
        readyCount: readyTakes ? 1 : 0,
        totalCount: 1,
        pendingCount: readyTakes ? 0 : 1,
        failedCount: 0,
        shots: [
          {
            shotId: 'shot-1',
            shotIndex: 1,
            title: '开场镜头',
            durationSec: 5,
            prompt: 'rainy street',
            referencedAssetIds: [],
            selectedTakeIndex,
            takes: readyTakes
              ? [
                {
                  takeIndex: 1,
                  taskId: 't-1',
                  prompt: 'rainy street',
                  modelKey: 'openlux::seedance-2.0',
                  inputMode: 'text',
                  aspectRatio: '9:16',
                  resolution: '720p',
                  durationSec: 5,
                  generateAudio: true,
                  status: 'ready',
                  storageKey: 'videos/shot-1-v1.mp4',
                  videoUrl: '/api/media/videos/shot-1-v1.mp4',
                  submittedAt: '2026-12-03T00:00:00.000Z',
                },
                {
                  takeIndex: 2,
                  taskId: 't-2',
                  prompt: 'rainy street',
                  modelKey: 'openlux::seedance-2.0',
                  inputMode: 'text',
                  aspectRatio: '9:16',
                  resolution: '720p',
                  durationSec: 5,
                  generateAudio: true,
                  status: 'ready',
                  storageKey: 'videos/shot-1-v2.mp4',
                  videoUrl: '/api/media/videos/shot-1-v2.mp4',
                  submittedAt: '2026-12-03T00:01:00.000Z',
                },
              ]
              : [],
          },
        ],
        ...(opts?.exports ? { exports: opts.exports } : {}),
      },
    },
    createdAt: '2026-12-03T00:00:00.000Z',
    updatedAt: '2026-12-03T00:00:00.000Z',
  }
}

describe('workflow export routes & fingerprint cache', () => {
  let currentItem: BatchItemDTO

  beforeEach(() => {
    vi.clearAllMocks()
    currentItem = makeItem()
    auth.requireUserAuth.mockResolvedValue({ session: { user: { id: 'u-1' } } })
    access.getWorkspaceActor.mockReturnValue({ actorId: 'u-1', workspaceOwnerId: 'ws-1' })
    access.isProjectHiddenFromActor.mockResolvedValue(false)
    service.getBatchRunById.mockResolvedValue({ id: 'run-1', projectId: 'proj-1', title: '批次1' })
    itemStore.readBatchItemRow.mockImplementation(async () => ({
      id: currentItem.id,
      batchRunId: currentItem.batchRunId,
      dto: currentItem,
    }))
    itemStore.updateBatchItemWithRetry.mockImplementation(async (_itemId: string, updater: (latest: { dto: BatchItemDTO }) => { stageOutputs?: BatchItemDTO['stageOutputs'] } | null) => {
      const patch = updater({ dto: currentItem })
      if (patch?.stageOutputs) {
        currentItem = { ...currentItem, stageOutputs: patch.stageOutputs }
      }
      return { id: currentItem.id, batchRunId: currentItem.batchRunId, dto: currentItem }
    })
    submitter.submitTask.mockResolvedValue({ taskId: 'export-task-1', deduped: false, status: 'queued' })
  })

  it('rejects POST with 400 when there are no ready video clips', async () => {
    currentItem = makeItem({ readyTakes: false })
    const req = new NextRequest('http://localhost/api/batch-workflow/runs/run-1/items/item-1/export', {
      method: 'POST',
      body: JSON.stringify({ kind: 'final_mp4' }),
    })
    const res = await exportPOST(req, routeContext)
    expect(res.status).toBe(400)
    expect(submitter.submitTask).not.toHaveBeenCalled()
  })

  it('enqueues WORKFLOW_EXPORT on first POST, deduplicates in-flight, caches ready, and marks stale after switching selectedTakeIndex', async () => {
    // 1. First POST enqueues a new export task
    const req1 = new NextRequest('http://localhost/api/batch-workflow/runs/run-1/items/item-1/export', {
      method: 'POST',
      body: JSON.stringify({ kind: 'final_mp4', burnSubtitles: false }),
    })
    const res1 = await exportPOST(req1, routeContext)
    expect(res1.status).toBe(200)
    const body1 = await res1.json()
    expect(body1.cached).toBe(false)
    expect(body1.taskId).toBe('export-task-1')
    expect(submitter.submitTask).toHaveBeenCalledTimes(1)
    expect(submitter.submitTask).toHaveBeenCalledWith(expect.objectContaining({
      type: TASK_TYPE.WORKFLOW_EXPORT,
      projectId: 'proj-1',
      maxAttempts: 1,
    }))

    // 2. Repeated POST while queued/processing returns deduped without re-submitting
    prismaMock.task.findFirst.mockResolvedValueOnce({
      id: 'export-task-1',
      status: TASK_STATUS.PROCESSING,
      progress: 42,
    })
    const req2 = new NextRequest('http://localhost/api/batch-workflow/runs/run-1/items/item-1/export', {
      method: 'POST',
      body: JSON.stringify({ kind: 'final_mp4', burnSubtitles: false }),
    })
    const res2 = await exportPOST(req2, routeContext)
    const body2 = await res2.json()
    expect(body2.cached).toBe(false)
    expect(body2.deduped).toBe(true)
    expect(body2.record.progress).toBe(42)
    expect(submitter.submitTask).toHaveBeenCalledTimes(1)

    // 2b. ADM-018: forceRerun while active is rejected with 409 CONFLICT
    prismaMock.task.findFirst.mockResolvedValueOnce({
      id: 'export-task-1',
      status: TASK_STATUS.PROCESSING,
      progress: 65,
    })
    const reqForce = new NextRequest('http://localhost/api/batch-workflow/runs/run-1/items/item-1/export', {
      method: 'POST',
      body: JSON.stringify({ kind: 'final_mp4', burnSubtitles: false, forceRerun: true }),
    })
    const resForce = await exportPOST(reqForce, routeContext)
    expect(resForce.status).toBe(409)
    expect(submitter.submitTask).toHaveBeenCalledTimes(1)

    // 3. Mark export ready -> repeated POST returns cached: true without re-enqueuing
    const existingRecord = currentItem.stageOutputs.video_gen!.exports!.final_mp4!
    currentItem.stageOutputs.video_gen!.exports!.final_mp4 = {
      ...existingRecord,
      status: 'ready',
      progress: 100,
      storageKey: 'workflow-exports/ws-1/item-1/export-task-1.mp4',
      fileName: '暴雨夜短剧_完整成片.mp4',
      fileSizeBytes: 2_400_000,
      durationMs: 5_000,
      completedAt: '2026-12-03T00:05:00.000Z',
    }
    const req3 = new NextRequest('http://localhost/api/batch-workflow/runs/run-1/items/item-1/export', {
      method: 'POST',
      body: JSON.stringify({ kind: 'final_mp4', burnSubtitles: false }),
    })
    const res3 = await exportPOST(req3, routeContext)
    const body3 = await res3.json()
    expect(body3.cached).toBe(true)
    expect(body3.downloadUrl).toContain('/export/download?kind=final_mp4')
    expect(submitter.submitTask).toHaveBeenCalledTimes(1)

    // 4. Switch shot 1 selectedTakeIndex from 0 -> 1 => GET reports stale: true and POST re-enqueues
    currentItem.stageOutputs.video_gen!.shots[0].selectedTakeIndex = 1
    const getRes = await exportGET(
      new NextRequest('http://localhost/api/batch-workflow/runs/run-1/items/item-1/export'),
      routeContext,
    )
    const getBody = await getRes.json()
    expect(getBody.readyClipCount).toBe(1)
    expect(getBody.hasDialogueSubtitles).toBe(true)
    expect(getBody.exports.final_mp4.stale).toBe(true)

    submitter.submitTask.mockResolvedValueOnce({ taskId: 'export-task-2', deduped: false, status: 'queued' })
    const req4 = new NextRequest('http://localhost/api/batch-workflow/runs/run-1/items/item-1/export', {
      method: 'POST',
      body: JSON.stringify({ kind: 'final_mp4', burnSubtitles: false }),
    })
    const res4 = await exportPOST(req4, routeContext)
    const body4 = await res4.json()
    expect(body4.cached).toBe(false)
    expect(body4.taskId).toBe('export-task-2')
    expect(submitter.submitTask).toHaveBeenCalledTimes(2)
  })

  it('redirects GET /export/download to a signed attachment URL with UTF-8 filename header', async () => {
    currentItem = makeItem({
      exports: {
        jianying_project: {
          kind: 'jianying_project',
          taskId: 'export-jy-1',
          status: 'ready',
          progress: 100,
          fingerprint: 'fp-1',
          storageKey: 'workflow-exports/ws-1/item-1/export-jy-1_jianying.zip',
          fileName: '暴雨夜短剧_剪映工程.zip',
          fileSizeBytes: 5_000_000,
          durationMs: 5_000,
          clipCount: 1,
          createdAt: '2026-12-03T00:00:00.000Z',
          completedAt: '2026-12-03T00:01:00.000Z',
        },
      },
    })

    const req = new NextRequest(
      'http://localhost/api/batch-workflow/runs/run-1/items/item-1/export/download?kind=jianying_project',
    )
    const res = await downloadGET(req, routeContext)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toContain('workflow-exports/ws-1/item-1/export-jy-1_jianying.zip')
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename*=UTF-8''${encodeURIComponent('暴雨夜短剧_剪映工程.zip')}`,
    )
    expect(storageMock.getSignedObjectUrl).toHaveBeenCalledWith(
      'workflow-exports/ws-1/item-1/export-jy-1_jianying.zip',
      600,
      expect.objectContaining({
        responseContentType: 'application/zip',
      }),
    )
  })

  it('rejects GET /export/download with 403 when storageKey escapes workspace/item prefix (ADM-015)', async () => {
    currentItem = makeItem({
      exports: {
        final_mp4: {
          kind: 'final_mp4',
          taskId: 'export-evil-1',
          status: 'ready',
          progress: 100,
          fingerprint: 'fp-evil',
          storageKey: 'workflow-exports/other-tenant/item-9/secret.mp4',
          fileName: 'stolen.mp4',
          createdAt: '2026-12-03T00:00:00.000Z',
          completedAt: '2026-12-03T00:01:00.000Z',
        },
      },
    })

    const req = new NextRequest(
      'http://localhost/api/batch-workflow/runs/run-1/items/item-1/export/download?kind=final_mp4',
    )
    const res = await downloadGET(req, routeContext)
    expect(res.status).toBe(403)
    expect(storageMock.getSignedObjectUrl).not.toHaveBeenCalled()
  })

  it('hydrates ready status from liveTask COMPLETED result in GET /export (ADM-020)', async () => {
    currentItem = makeItem({
      exports: {
        final_mp4: {
          kind: 'final_mp4',
          taskId: 'export-done-1',
          status: 'queued',
          progress: 0,
          fingerprint: 'fp-done',
          storageKey: null,
          createdAt: '2026-12-03T00:00:00.000Z',
        },
      },
    })
    prismaMock.task.findMany.mockResolvedValueOnce([
      {
        id: 'export-done-1',
        status: TASK_STATUS.COMPLETED,
        progress: 100,
        errorMessage: null,
        result: {
          storageKey: 'workflow-exports/ws-1/item-1/export-done-1.mp4',
          fileName: '暴雨夜短剧_完整成片.mp4',
          fileSizeBytes: 123456,
          durationMs: 5000,
          clipCount: 1,
        },
      },
    ])

    const getRes = await exportGET(
      new NextRequest('http://localhost/api/batch-workflow/runs/run-1/items/item-1/export'),
      routeContext,
    )
    expect(getRes.status).toBe(200)
    const getBody = await getRes.json()
    expect(getBody.exports.final_mp4.status).toBe('ready')
    expect(getBody.exports.final_mp4.progress).toBe(100)
    expect(getBody.exports.final_mp4.downloadUrl).toContain('/export/download?kind=final_mp4')
  })
})
