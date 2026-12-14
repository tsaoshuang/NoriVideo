import { beforeEach, describe, expect, it, vi } from 'vitest'

interface StoredShot {
  shotId: string
  shotIndex: number
  title: string
  durationSec: number
  prompt: string
  referencedAssetIds: string[]
  takes: Array<{ takeIndex: number; taskId?: string | null; status: string; errorMessage?: string | null }>
  selectedTakeIndex: number
}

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
    storyboard?: {
      aspectRatio: string
      totalDurationSec: number
      pacingStyle: string
      videoModelKey: string
      supportsFirstLastFrame: boolean
      allowedDurationRange: { min: number; max: number }
      shots: Array<Record<string, unknown>>
    }
    video_gen?: {
      shots: StoredShot[]
      readyCount: number
      totalCount: number
      pendingCount: number
      failedCount: number
    }
  }
  errorMessage: string | null
  createdAt: Date
  updatedAt: Date
}

interface StoredTask {
  id: string
  status: string
  targetId?: string
  payload?: Record<string, unknown>
  errorMessage?: string | null
  finishedAt?: Date | null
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
}))

const submitMock = vi.hoisted(() => ({ submitTask: vi.fn() }))
const serviceMock = vi.hoisted(() => ({ resolveWorkflowSkill: vi.fn() }))
const llmMock = vi.hoisted(() => ({ runModelGatewayTextCompletion: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/task/submitter', () => submitMock)
vi.mock('@/lib/model-gateway/llm', () => llmMock)
vi.mock('@/lib/billing/service', () => ({
  withTextBilling: async (_u: string, _m: string, _in: number, _out: number, _r: unknown, fn: () => Promise<unknown>) => await fn(),
}))
vi.mock('@/lib/batch-workflow/service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/batch-workflow/service')>()),
  resolveWorkflowSkill: serviceMock.resolveWorkflowSkill,
}))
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
vi.mock('@/lib/llm-client', () => ({ getCompletionContent: (value: { content?: string }) => value?.content ?? '' }))
vi.mock('@/lib/model-capabilities/lookup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/model-capabilities/lookup')>()
  return {
    getCapabilityOptionFields: (type: 'llm' | 'image' | 'video', capabilities?: Record<string, unknown>) =>
      capabilities && Object.keys(capabilities).length > 0
        ? actual.getCapabilityOptionFields(type, capabilities)
        : { duration: [4, 5, 6, 7, 8, 9, 10, 12, 15], resolution: ['480p', '720p', '1080p'] },
    resolveBuiltinCapabilitiesByModelKey: () => ({}),
  }
})

import {
  generateBatchItemVideos,
  runBatchItemStage,
  syncBatchItemTaskStatuses,
} from '@/lib/batch-workflow/executor'
import { WORKFLOW_STAGES, type WorkflowSkillDTO } from '@/lib/batch-workflow/types'

const now = new Date().toISOString()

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

function makeSkill(): WorkflowSkillDTO {
  return {
    id: 'skill',
    userId: null,
    isBuiltin: true,
    slug: 'skill',
    name: 'S',
    track: 'short_drama_commerce',
    stage: 'video_gen',
    version: 1,
    parentSkillId: null,
    changeNote: null,
    isDefault: true,
    description: null,
    systemPrompt: '',
    fewShotExamples: [],
    outputSchema: null,
    modelPreferences: {},
    qcRules: null,
    createdAt: now,
    updatedAt: now,
  } as WorkflowSkillDTO
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

function setup(shotCount = 3) {
  const defaultStates = Object.fromEntries(WORKFLOW_STAGES.map((s) => [s, { status: 'completed', skillSlug: '' }]))
  defaultStates.video_gen = { status: 'pending', skillSlug: '' }

  db.items = [{
    id: 'item',
    batchRunId: 'run',
    revision: 0,
    executionKey: null,
    index: 0,
    title: 'Item',
    inputPayload: {},
    currentStage: 'video_gen',
    status: 'queued',
    stageStates: defaultStates,
    stageOutputs: {
      storyboard: {
        aspectRatio: '9:16',
        totalDurationSec: shotCount * 5,
        pacingStyle: '',
        videoModelKey: 'nori::wan3.0',
        supportsFirstLastFrame: true,
        allowedDurationRange: { min: 4, max: 15 },
        shots: Array.from({ length: shotCount }, (_, i) => makeShot(i + 1)),
      },
    },
    errorMessage: null,
    createdAt: new Date(now),
    updatedAt: new Date(now),
  }]
  db.run = {
    id: 'run',
    userId: 'ws',
    createdById: 'ws',
    workId: null,
    projectId: 'p',
    templateId: 't',
    templateSnapshot: {
      id: 't',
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
    title: 'R',
    track: 'short_drama_commerce',
    runMode: 'gated',
    status: 'running',
    totalItems: 1,
    completedItems: 0,
    failedItems: 0,
    createdAt: new Date(now),
    updatedAt: new Date(now),
    items: db.items,
  }
  db.assets = []
  db.tasks = []
  serviceMock.resolveWorkflowSkill.mockResolvedValue(makeSkill())
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(Math, 'random').mockReturnValue(0)
  setup(3)
  prismaMock.batchRun.findFirst.mockImplementation(async () => ({ ...db.run, items: db.items.map(clone) }))
  prismaMock.batchRun.findUnique.mockImplementation(async () => ({ ...db.run, items: db.items.map(clone) }))
  prismaMock.batchRun.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    ...db.run,
    ...data,
    items: db.items.map(clone),
  }))
  prismaMock.batchItem.findUnique.mockImplementation(async () => clone(db.items[0]))
  prismaMock.batchItem.findFirst.mockImplementation(async () => clone(db.items[0]))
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
  prismaMock.frameosToolboxAsset.updateMany.mockImplementation(async ({
    where,
    data,
  }: {
    where: { id: string }
    data: Record<string, unknown>
  }) => {
    const row = db.assets.find((a) => a.id === where.id)
    if (row) Object.assign(row, clone(data))
    return { count: row ? 1 : 0 }
  })
  prismaMock.frameosToolboxAsset.findMany.mockImplementation(async ({ where }: { where?: { id?: { in?: string[] } } }) => {
    const ids = where?.id?.in
    return ids ? db.assets.filter((a) => ids.includes(a.id)).map(clone) : db.assets.map(clone)
  })
  submitMock.submitTask.mockImplementation(async ({ targetId, payload }: { targetId: string; payload: Record<string, unknown> }) => {
    const taskId = `task-${targetId}`
    db.tasks.push({ id: taskId, status: 'queued', targetId, payload, errorMessage: null, finishedAt: null })
    return { taskId }
  })
})

describe('S5 concurrent per-shot video generation', () => {
  it('allows S02 via /step and /videos while S01 is already running without STAGE_ALREADY_RUNNING', async () => {
    const first = await generateBatchItemVideos({
      workspaceOwnerId: 'ws',
      actorId: 'ws',
      batchRunId: 'run',
      itemId: 'item',
      shotIds: ['S01'],
      forceRerun: true,
      expectedRevision: 0,
    })
    expect(first.outcome).toBe('running')
    expect(first.item.stageStates.video_gen.status).toBe('running')
    const s1TaskId = first.item.stageOutputs.video_gen?.shots[0].takes[0].taskId
    expect(s1TaskId).toBeTruthy()

    const second = await runBatchItemStage({
      workspaceOwnerId: 'ws',
      actorId: 'ws',
      batchRunId: 'run',
      itemId: 'item',
      stage: 'video_gen',
      shotIds: ['S02'],
      forceRerun: true,
      expectedRevision: first.item.revision,
    })
    expect(second.outcome).toBe('running')
    expect(submitMock.submitTask).toHaveBeenCalledTimes(2)

    const s5 = second.item.stageOutputs.video_gen!
    expect(s5.shots[0].takes).toHaveLength(1)
    expect(s5.shots[0].takes[0]).toMatchObject({ status: 'queued', taskId: s1TaskId })
    expect(s5.shots[1].takes).toHaveLength(1)
    expect(s5.shots[1].takes[0]).toMatchObject({ status: 'queued' })
    expect(s5.shots[2].takes).toHaveLength(0)
    expect(second.item.stageStates.video_gen.taskIds).toEqual(
      expect.arrayContaining([s1TaskId, s5.shots[1].takes[0].taskId]),
    )
  })

  it('atomically merges simultaneous back-to-back submissions for S01, S02, S03 under staggered CAS races and settles cleanly on sync', async () => {
    submitMock.submitTask.mockImplementation(async ({ targetId, payload }: { targetId: string; payload: { prompt: string } }) => {
      const delayMs = payload.prompt.includes('prompt-1') ? 35 : payload.prompt.includes('prompt-2') ? 15 : 2
      await new Promise((r) => setTimeout(r, delayMs))
      const taskId = `task-${targetId}`
      db.tasks.push({ id: taskId, status: 'queued', targetId, payload, errorMessage: null, finishedAt: null })
      return { taskId }
    })

    const results = await Promise.all([
      generateBatchItemVideos({ workspaceOwnerId: 'ws', actorId: 'ws', batchRunId: 'run', itemId: 'item', shotIds: ['S01'], forceRerun: true, expectedRevision: 0 }),
      generateBatchItemVideos({ workspaceOwnerId: 'ws', actorId: 'ws', batchRunId: 'run', itemId: 'item', shotIds: ['S02'], forceRerun: true, expectedRevision: 0 }),
      generateBatchItemVideos({ workspaceOwnerId: 'ws', actorId: 'ws', batchRunId: 'run', itemId: 'item', shotIds: ['S03'], forceRerun: true, expectedRevision: 0 }),
    ])

    expect(submitMock.submitTask).toHaveBeenCalledTimes(3)
    expect(db.assets).toHaveLength(3)
    expect(results.every((r) => r.outcome === 'running')).toBe(true)

    const latestS5 = db.items[0].stageOutputs.video_gen!
    expect(latestS5.shots[0].takes).toHaveLength(1)
    expect(latestS5.shots[1].takes).toHaveLength(1)
    expect(latestS5.shots[2].takes).toHaveLength(1)
    const takeTaskIds = latestS5.shots.map((s) => s.takes[0].taskId!)
    expect(takeTaskIds.every((id) => Boolean(id))).toBe(true)
    expect(new Set(takeTaskIds).size).toBe(3)
    expect(db.items[0].stageStates.video_gen.taskIds).toEqual(expect.arrayContaining(takeTaskIds))
    expect(db.items[0].stageStates.video_gen.historicalTaskIds).toEqual(expect.arrayContaining(takeTaskIds))
    expect(db.items[0].stageStates.video_gen.status).toBe('running')

    db.assets[0].status = 'ready'
    db.assets[0].resultUrl = 'tos://s01.mp4'
    db.assets[0].materialId = 'mat-s01'
    db.tasks[0].status = 'completed'
    const midSync = await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws', batchRunId: 'run', itemId: 'item' })
    expect(midSync.changed).toBe(true)
    expect(midSync.hasPendingAsyncTasks).toBe(true)
    expect(db.items[0].stageStates.video_gen.status).toBe('running')
    expect(db.items[0].stageOutputs.video_gen!.shots.find((s) => s.shotId === 'S01')!.takes[0].status).toBe('ready')

    for (const a of db.assets.slice(1)) {
      a.status = 'ready'
      a.resultUrl = `tos://${a.id}.mp4`
      a.materialId = `mat-${a.id}`
    }
    for (const t of db.tasks.slice(1)) t.status = 'completed'
    const finalSync = await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws', batchRunId: 'run', itemId: 'item' })
    expect(finalSync.changed).toBe(true)
    expect(finalSync.hasPendingAsyncTasks).toBe(false)
    expect(db.items[0].stageStates.video_gen.status).toBe('waiting_review')
    expect(db.items[0].stageOutputs.video_gen!.readyCount).toBe(3)
  })

  it('prevents duplicate double-click on the SAME shot (both concurrent & sequential) while preserving full-stage STAGE_ALREADY_RUNNING', async () => {
    submitMock.submitTask.mockImplementation(async ({ targetId }: { targetId: string }) => {
      await new Promise((r) => setTimeout(r, 20))
      const taskId = `task-${targetId}`
      db.tasks.push({ id: taskId, status: 'queued', targetId })
      return { taskId }
    })

    const [first, duplicate] = await Promise.allSettled([
      generateBatchItemVideos({ workspaceOwnerId: 'ws', actorId: 'ws', batchRunId: 'run', itemId: 'item', shotIds: ['S01'], forceRerun: true, expectedRevision: 0 }),
      generateBatchItemVideos({ workspaceOwnerId: 'ws', actorId: 'ws', batchRunId: 'run', itemId: 'item', shotIds: ['S01'], forceRerun: true, expectedRevision: 0 }),
    ])

    expect([first.status, duplicate.status].sort()).toEqual(['fulfilled', 'rejected'])
    const rejected = [first, duplicate].find((r): r is PromiseRejectedResult => r.status === 'rejected')!
    expect(rejected.reason).toMatchObject({ code: 'STAGE_ALREADY_RUNNING' })
    expect(submitMock.submitTask).toHaveBeenCalledTimes(1)

    await expect(
      generateBatchItemVideos({ workspaceOwnerId: 'ws', actorId: 'ws', batchRunId: 'run', itemId: 'item', shotIds: ['S01'], forceRerun: true }),
    ).rejects.toMatchObject({ code: 'STAGE_ALREADY_RUNNING' })

    await expect(
      runBatchItemStage({ workspaceOwnerId: 'ws', actorId: 'ws', batchRunId: 'run', itemId: 'item', stage: 'video_gen' }),
    ).rejects.toMatchObject({ code: 'STAGE_ALREADY_RUNNING' })
  })

  it('resolves stale expectedRevision caused by S01/sync safely for S02, but rejects STALE_REVISION if target shot vanished or storyboard is running', async () => {
    await generateBatchItemVideos({
      workspaceOwnerId: 'ws',
      actorId: 'ws',
      batchRunId: 'run',
      itemId: 'item',
      shotIds: ['S01'],
      forceRerun: true,
      expectedRevision: 0,
    })
    db.tasks[0].status = 'processing'
    await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws', batchRunId: 'run', itemId: 'item' })
    expect(db.items[0].revision).toBeGreaterThanOrEqual(3)

    const s2Res = await runBatchItemStage({
      workspaceOwnerId: 'ws',
      actorId: 'ws',
      batchRunId: 'run',
      itemId: 'item',
      stage: 'video_gen',
      shotIds: ['S02'],
      forceRerun: true,
      expectedRevision: 0,
    })
    expect(s2Res.outcome).toBe('running')
    expect(s2Res.item.stageOutputs.video_gen?.shots[1].takes[0].status).toBe('queued')

    db.items[0].stageOutputs.storyboard!.shots = db.items[0].stageOutputs.storyboard!.shots.filter((s) => s.shotId !== 'S03')
    await expect(
      runBatchItemStage({
        workspaceOwnerId: 'ws',
        actorId: 'ws',
        batchRunId: 'run',
        itemId: 'item',
        stage: 'video_gen',
        shotIds: ['S03'],
        forceRerun: true,
        expectedRevision: 0,
      }),
    ).rejects.toMatchObject({ code: 'STALE_REVISION' })

    db.items[0].stageOutputs.storyboard!.shots.push(makeShot(3))
    db.items[0].stageStates.storyboard = { status: 'running', skillSlug: 'sb' }
    await expect(
      runBatchItemStage({
        workspaceOwnerId: 'ws',
        actorId: 'ws',
        batchRunId: 'run',
        itemId: 'item',
        stage: 'video_gen',
        shotIds: ['S03'],
        forceRerun: true,
        expectedRevision: 0,
      }),
    ).rejects.toMatchObject({ code: 'STALE_REVISION' })
  })

  it('isolates S02 submission failure without corrupting active S01 running state', async () => {
    await generateBatchItemVideos({
      workspaceOwnerId: 'ws',
      actorId: 'ws',
      batchRunId: 'run',
      itemId: 'item',
      shotIds: ['S01'],
      forceRerun: true,
    })
    submitMock.submitTask.mockRejectedValueOnce(new Error('余额不足'))

    await expect(
      generateBatchItemVideos({
        workspaceOwnerId: 'ws',
        actorId: 'ws',
        batchRunId: 'run',
        itemId: 'item',
        shotIds: ['S02'],
        forceRerun: true,
      }),
    ).rejects.toMatchObject({ code: 'EXTERNAL_ERROR' })

    expect(db.items[0].stageStates.video_gen.status).toBe('running')
    expect(db.items[0].stageOutputs.video_gen!.shots[0].takes[0].status).toBe('queued')
    expect(db.items[0].stageOutputs.video_gen!.shots[1].takes[0]).toMatchObject({
      status: 'failed',
      errorMessage: '余额不足',
    })
  })
})
