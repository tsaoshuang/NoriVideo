import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

interface StoredItem {
  id: string
  batchRunId: string
  revision: number
  executionKey: string | null
  index: number
  title: string
  inputPayload: Record<string, unknown>
  currentStage: string
  status: string
  stageStates: Record<string, Record<string, unknown>>
  stageOutputs: {
    storyboard?: Record<string, unknown>
    video_gen?: {
      shots: Array<{
        shotId: string
        durationSec: number
        prompt: string
        takes: Array<{ takeIndex: number; taskId?: string | null; status: string }>
      }>
    }
  }
  errorMessage: string | null
  createdAt: Date
  updatedAt: Date
}

interface StoredTask {
  id: string
  status: string
  targetId: string
  payload: Record<string, unknown>
}

interface StoredAsset {
  id: string
  status: string
  resultUrl: string | null
  materialId: string | null
  errorMessage: string | null
  updatedAt: Date
  [key: string]: unknown
}

const db = vi.hoisted(() => ({
  items: [] as StoredItem[],
  assets: [] as StoredAsset[],
  tasks: [] as StoredTask[],
  run: {} as Record<string, unknown>,
}))

const prismaMock = vi.hoisted(() => ({
  batchRun: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  batchItem: { findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  task: { findUnique: vi.fn(), findMany: vi.fn() },
  user: { findMany: vi.fn() },
  frameosMaterial: { findMany: vi.fn() },
  frameosToolboxAsset: { create: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  projectMember: { findFirst: vi.fn() },
  project: { findFirst: vi.fn() },
}))

const authMock = vi.hoisted(() => ({
  requireUserAuth: vi.fn(),
  isErrorResponse: (v: unknown) => v instanceof Response,
}))
const accessMock = vi.hoisted(() => ({
  getWorkspaceActor: vi.fn(),
  isProjectHiddenFromActor: vi.fn(async () => false),
}))
const submitMock = vi.hoisted(() => ({ submitTask: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/api-auth', () => authMock)
vi.mock('@/lib/collaboration/access', () => accessMock)
vi.mock('@/lib/account/request-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/account/request-context')>()),
  setAccountActorContext: vi.fn(),
}))
vi.mock('@/lib/task/submitter', () => submitMock)
vi.mock('@/lib/platform-services/config', () => ({
  getPlatformServiceConfigResponse: () => ({ models: [], defaults: {} }),
}))
vi.mock('@/lib/platform-services/model-selection', () => ({
  resolveModelKeyForViewer: vi.fn((_c: unknown, key: string) => ({ allowed: true, modelKey: key, runtimeModelKey: key })),
  listSelectableModelsForViewer: vi.fn(() => [{ modelKey: 'nori::wan3.0', runtimeModelKey: 'nori::wan3.0' }]),
}))
vi.mock('@/lib/api-config', () => ({
  resolveModelSelection: vi.fn(async (_u: string, key: string) => ({ modelKey: key })),
}))
vi.mock('@/lib/model-capabilities/lookup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/model-capabilities/lookup')>()
  return {
    getCapabilityOptionFields: (type: 'llm' | 'image' | 'video', capabilities?: Record<string, unknown>) =>
      capabilities && Object.keys(capabilities).length > 0
        ? actual.getCapabilityOptionFields(type, capabilities)
        : { duration: [4, 5, 6, 8, 10, 12, 15], resolution: ['480p', '720p', '1080p'] },
    resolveBuiltinCapabilitiesByModelKey: () => ({}),
  }
})

import { POST as stepPOST } from '@/app/api/batch-workflow/runs/[runId]/items/[itemId]/step/route'
import { POST as videosPOST } from '@/app/api/batch-workflow/runs/[runId]/items/[itemId]/videos/route'
import { WORKFLOW_STAGES } from '@/lib/batch-workflow/types'

const routeContext = { params: Promise.resolve({ runId: 'run-1', itemId: 'item-1' }) }
const now = new Date('2026-12-06T00:00:00.000Z')

function clone<T>(v: T): T {
  return structuredClone(v)
}

function makeShot(index: number) {
  return {
    shotId: `S0${index}`,
    shotIndex: index,
    sceneIndex: 1,
    title: `镜头 ${index}`,
    durationSec: 5,
    shotType: '中景',
    cameraMovement: '固定',
    visualDescription: `画面 ${index}`,
    videoPrompt: `prompt-${index}`,
    referencedAssetIds: [],
    referencedAssetNames: [],
    inputMode: 'text',
    negativeConstraints: '',
  }
}

function makeReq(path: string, body: Record<string, unknown>) {
  return new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(Math, 'random').mockReturnValue(0)
  authMock.requireUserAuth.mockResolvedValue({
    session: { user: { id: 'u-1', role: 'owner', permissions: ['admin'] } },
  })
  accessMock.getWorkspaceActor.mockReturnValue({ actorId: 'u-1', workspaceOwnerId: 'ws-1' })

  const stageStates = Object.fromEntries(WORKFLOW_STAGES.map((s) => [s, { status: 'completed', skillSlug: '' }]))
  stageStates.video_gen = { status: 'pending', skillSlug: '' }

  db.items = [{
    id: 'item-1',
    batchRunId: 'run-1',
    revision: 0,
    executionKey: null,
    index: 0,
    title: '第 1 集',
    inputPayload: {},
    currentStage: 'video_gen',
    status: 'queued',
    stageStates,
    stageOutputs: {
      storyboard: {
        aspectRatio: '9:16',
        totalDurationSec: 15,
        pacingStyle: '快节奏',
        videoModelKey: 'nori::wan3.0',
        supportsFirstLastFrame: true,
        allowedDurationRange: { min: 4, max: 15 },
        shots: [makeShot(1), makeShot(2), makeShot(3)],
      },
    },
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
  }]
  db.run = {
    id: 'run-1',
    userId: 'ws-1',
    createdById: 'ws-1',
    workId: null,
    projectId: 'proj-1',
    templateId: 'tpl-1',
    templateSnapshot: {
      id: 'tpl-1',
      name: '短剧',
      slug: 'tpl',
      modelConfig: { videoModelKey: 'nori::wan3.0', videoDurationSeconds: 5, videoAspectRatio: '9:16' },
      stageParams: { video_gen: { resolution: '480p' } },
      stages: WORKFLOW_STAGES.map((stage) => ({
        stage,
        label: stage,
        skillSlug: '',
        gateMode: 'manual_review',
        enabled: true,
      })),
    },
    title: '批次 1',
    track: 'short_drama_commerce',
    runMode: 'gated',
    status: 'running',
    totalItems: 1,
    completedItems: 0,
    failedItems: 0,
    createdAt: now,
    updatedAt: now,
    items: db.items,
  }
  db.assets = []
  db.tasks = []

  prismaMock.batchRun.findFirst.mockImplementation(async () => ({ ...db.run, items: db.items.map(clone) }))
  prismaMock.batchRun.findUnique.mockImplementation(async () => ({ ...db.run, items: db.items.map(clone) }))
  prismaMock.batchRun.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    ...db.run,
    ...data,
    items: db.items.map(clone),
  }))
  prismaMock.batchItem.findFirst.mockImplementation(async () => clone(db.items[0]))
  prismaMock.batchItem.findUnique.mockImplementation(async () => clone(db.items[0]))
  prismaMock.batchItem.updateMany.mockImplementation(async ({
    where,
    data,
  }: {
    where: { revision: number }
    data: Record<string, unknown>
  }) => {
    const row = db.items[0]
    if (!row || (row.revision ?? 0) !== where.revision) return { count: 0 }
    const patch = { ...data }
    delete patch.revision
    Object.assign(row, clone(patch), { revision: (row.revision ?? 0) + 1, updatedAt: new Date() })
    return { count: 1 }
  })
  prismaMock.task.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => db.tasks.find((t) => t.id === where.id) ?? null)
  prismaMock.task.findMany.mockImplementation(async ({ where }: { where?: { id?: { in?: string[] } } }) => {
    const ids = where?.id?.in
    return ids ? db.tasks.filter((t) => ids.includes(t.id)) : db.tasks
  })
  prismaMock.user.findMany.mockResolvedValue([])
  prismaMock.frameosMaterial.findMany.mockResolvedValue([])
  prismaMock.frameosToolboxAsset.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    const row: StoredAsset = {
      id: `tb-${db.assets.length + 1}`,
      ...clone(data),
      status: 'pending',
      resultUrl: null,
      materialId: null,
      errorMessage: null,
      updatedAt: new Date(),
    }
    db.assets.push(row)
    return clone(row)
  })
  prismaMock.frameosToolboxAsset.updateMany.mockResolvedValue({ count: 1 })
  prismaMock.frameosToolboxAsset.findMany.mockResolvedValue([])
  submitMock.submitTask.mockImplementation(async ({ targetId, payload }: { targetId: string; payload: Record<string, unknown> }) => {
    await new Promise((r) => setTimeout(r, 10))
    const taskId = `task-${targetId}`
    db.tasks.push({ id: taskId, status: 'queued', targetId, payload })
    return { taskId }
  })
})

describe('Batch Workflow S5 concurrent per-shot HTTP contract', () => {
  it('POST /step accepts concurrent targeted shotIds (S01 + S02) with stale client revision and rejects duplicate same-shot with 409 STAGE_ALREADY_RUNNING', async () => {
    const [res1, res2] = await Promise.all([
      stepPOST(makeReq('/api/batch-workflow/runs/run-1/items/item-1/step', {
        stage: 'video_gen',
        shotIds: ['S01'],
        forceRerun: true,
        expectedRevision: 0,
      }), routeContext),
      stepPOST(makeReq('/api/batch-workflow/runs/run-1/items/item-1/step', {
        stage: 'video_gen',
        shotIds: ['S02'],
        forceRerun: true,
        expectedRevision: 0,
      }), routeContext),
    ])

    expect(res1.status).toBe(200)
    expect(res2.status).toBe(200)
    const body1 = await res1.json()
    const body2 = await res2.json()
    expect(body1).toMatchObject({ queued: true, stage: 'video_gen', outcome: 'running' })
    expect(body2).toMatchObject({ queued: true, stage: 'video_gen', outcome: 'running' })

    const s5 = db.items[0].stageOutputs.video_gen!
    expect(s5.shots[0].takes).toHaveLength(1)
    expect(s5.shots[1].takes).toHaveLength(1)
    expect(s5.shots[0].takes[0].status).toBe('queued')
    expect(s5.shots[1].takes[0].status).toBe('queued')
    expect(db.items[0].stageStates.video_gen.taskIds).toHaveLength(2)

    const dupRes = await stepPOST(makeReq('/api/batch-workflow/runs/run-1/items/item-1/step', {
      stage: 'video_gen',
      shotIds: ['S01'],
      forceRerun: true,
      expectedRevision: 0,
    }), routeContext)
    expect(dupRes.status).toBe(409)
    await expect(dupRes.json()).resolves.toMatchObject({ code: 'STAGE_ALREADY_RUNNING' })

    const fullRes = await stepPOST(makeReq('/api/batch-workflow/runs/run-1/items/item-1/step', {
      stage: 'video_gen',
      expectedRevision: db.items[0].revision,
    }), routeContext)
    expect(fullRes.status).toBe(409)
    await expect(fullRes.json()).resolves.toMatchObject({ code: 'STAGE_ALREADY_RUNNING' })
  })

  it('POST /videos merges concurrent S01 and S02 with shotOverrides and rejects invalid shotOverrides', async () => {
    const [res1, res2] = await Promise.all([
      videosPOST(makeReq('/api/batch-workflow/runs/run-1/items/item-1/videos', {
        action: 'generate',
        shotIds: ['S01'],
        shotOverrides: { S01: { prompt: 'custom-1', durationSeconds: 8 } },
        forceRerun: true,
        expectedRevision: 0,
      }), routeContext),
      videosPOST(makeReq('/api/batch-workflow/runs/run-1/items/item-1/videos', {
        action: 'generate',
        shotIds: ['S02'],
        shotOverrides: { S02: { prompt: 'custom-2', durationSeconds: 10 } },
        forceRerun: true,
        expectedRevision: 0,
      }), routeContext),
    ])

    expect(res1.status).toBe(200)
    expect(res2.status).toBe(200)
    expect(submitMock.submitTask).toHaveBeenCalledTimes(2)
    const s5 = db.items[0].stageOutputs.video_gen!
    expect(s5.shots[0]).toMatchObject({ durationSec: 8, prompt: 'custom-1' })
    expect(s5.shots[1]).toMatchObject({ durationSec: 10, prompt: 'custom-2' })
    expect(s5.shots[0].takes[0].taskId).toBeTruthy()
    expect(s5.shots[1].takes[0].taskId).toBeTruthy()

    const badRes = await stepPOST(makeReq('/api/batch-workflow/runs/run-1/items/item-1/step', {
      stage: 'video_gen',
      shotIds: ['S03'],
      shotOverrides: { S01: { prompt: 'mismatch' } },
    }), routeContext)
    expect(badRes.status).toBe(400)
  })
})
