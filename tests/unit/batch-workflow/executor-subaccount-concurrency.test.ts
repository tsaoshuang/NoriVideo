import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveGenerationPayerId } from '@/lib/account/request-context'
import { TASK_TYPE } from '@/lib/task/types'
import { WORKFLOW_STAGES, type WorkflowSkillDTO } from '@/lib/batch-workflow/types'
import { getConcurrencyGateSnapshot } from '@/lib/workers/user-concurrency-gate'

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve
    reject = nextReject
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks() {
  for (let i = 0; i < 12; i += 1) {
    await Promise.resolve()
  }
}

const db = vi.hoisted(() => ({
  items: [] as Array<Record<string, unknown>>,
  run: {} as Record<string, unknown>,
  assets: [] as Array<Record<string, unknown>>,
}))

const prismaMock = vi.hoisted(() => ({
  batchRun: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  batchItem: { findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  task: { findUnique: vi.fn(), findMany: vi.fn() },
  user: { findMany: vi.fn() },
  frameosMaterial: { findFirst: vi.fn(), findMany: vi.fn() },
  frameosToolboxAsset: { create: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
}))

const llmMock = vi.hoisted(() => ({
  runModelGatewayTextCompletion: vi.fn(),
}))

const submitMock = vi.hoisted(() => ({
  submitTask: vi.fn(),
}))

const serviceMock = vi.hoisted(() => ({
  resolveWorkflowSkill: vi.fn(),
}))

const configServiceMock = vi.hoisted(() => ({
  getUserConcurrencyPolicy: vi.fn(async () => ({
    analysis: 5,
    image: 5,
    video: 5,
    voice: 5,
    cap: 10,
  })),
}))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/config-service', () => configServiceMock)
vi.mock('@/lib/model-gateway/llm', () => llmMock)
vi.mock('@/lib/billing/service', () => ({
  withTextBilling: async (
    _u: string,
    _m: string,
    _in: number,
    _out: number,
    _r: unknown,
    fn: () => Promise<unknown>,
  ) => await fn(),
}))
vi.mock('@/lib/task/submitter', () => submitMock)
vi.mock('@/lib/batch-workflow/service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/batch-workflow/service')>()
  return { ...actual, resolveWorkflowSkill: serviceMock.resolveWorkflowSkill }
})
vi.mock('@/lib/volcengine/video-understanding', () => ({ understandStorageVideoWithSkill: vi.fn() }))
vi.mock('@/lib/providers/openlux/video-understanding', () => ({ understandStorageVideoWithGemini: vi.fn() }))
vi.mock('@/lib/platform-services/config', () => ({
  getPlatformServiceConfigResponse: () => ({ models: [], defaults: {} }),
}))
vi.mock('@/lib/platform-services/model-selection', () => ({
  resolveModelKeyForViewer: (_c: unknown, key: string) => ({
    allowed: true,
    modelKey: key || 'nori::nori-deepseek',
    runtimeModelKey: key || 'nori::nori-deepseek',
  }),
  listSelectableModelsForViewer: () => [{
    modelKey: 'nori::nori-deepseek',
    runtimeModelKey: 'nori::nori-deepseek',
  }],
}))
vi.mock('@/lib/api-config', () => ({
  resolveModelSelection: vi.fn(async (_u: string, key: string) => ({ modelKey: key })),
}))
vi.mock('@/lib/llm-client', () => ({
  getCompletionContent: (completion: { choices?: Array<{ message?: { content?: string } }>; content?: string }) =>
    completion?.choices?.[0]?.message?.content ?? completion?.content ?? '',
}))
vi.mock('@/lib/model-capabilities/lookup', () => ({
  getCapabilityOptionFields: () => ({
    duration: [4, 5, 8, 10, 15],
    resolution: ['480p', '720p', '1080p'],
  }),
  resolveBuiltinCapabilitiesByModelKey: () => ({}),
}))

import {
  callWorkflowLlmJson,
  generateBatchItemAssets,
  generateBatchItemVideos,
  runBatchItemStage,
} from '@/lib/batch-workflow/executor'

function makeSkill(stage: 'script_rewrite' | 'asset_extraction' | 'video_gen'): WorkflowSkillDTO {
  const now = new Date().toISOString()
  return {
    id: `skill-${stage}`,
    userId: null,
    isBuiltin: true,
    slug: `skill-${stage}`,
    name: stage,
    track: 'short_drama_commerce',
    stage,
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

describe('batch-workflow executor independent subaccount concurrency and quota propagation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    configServiceMock.getUserConcurrencyPolicy.mockImplementation(async () => ({
      analysis: 5,
      image: 5,
      video: 5,
      voice: 5,
      cap: 10,
    }))
    db.assets = []
    db.items = [{
      id: 'item-1',
      batchRunId: 'run-1',
      revision: 0,
      executionKey: null,
      index: 0,
      title: 'Item 1',
      inputPayload: {},
      currentStage: 'script_rewrite',
      status: 'queued',
      stageStates: Object.fromEntries(WORKFLOW_STAGES.map((stage) => [stage, { status: 'pending', skillSlug: '' }])),
      stageOutputs: {
        script_analysis: { fullScriptText: 'source', beats: [] },
        asset_extraction: {
          styleBible: 'cinematic',
          colorPalette: 'warm',
          lightingDirection: 'natural',
          items: [{
            id: 'asset-item-1',
            kind: 'character',
            name: 'Hero',
            description: 'lead',
            imagePrompt: 'hero portrait',
            aspectRatio: '1:1',
            status: 'pending',
            versions: [],
            selectedVersionIndex: -1,
          }],
        },
        storyboard: {
          aspectRatio: '9:16',
          totalDurationSec: 5,
          pacingStyle: '',
          videoModelKey: 'nori::wan3.0',
          supportsFirstLastFrame: true,
          allowedDurationRange: { min: 4, max: 15 },
          shots: [{
            shotId: 'shot-1',
            shotIndex: 1,
            sceneIndex: 1,
            title: 'Shot 1',
            durationSec: 5,
            shotType: '近景',
            cameraMovement: '固定',
            visualDescription: 'desc',
            videoPrompt: 'prompt-1',
            referencedAssetIds: [],
            referencedAssetNames: [],
            inputMode: 'text',
            negativeConstraints: '',
          }],
        },
      },
      errorMessage: null,
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    }]
    db.run = {
      id: 'run-1',
      userId: 'mgr-1',
      createdById: 'sub-1',
      workId: null,
      projectId: 'proj-1',
      templateId: 'tpl-1',
      templateSnapshot: {
        id: 'tpl-1',
        name: 'Tpl',
        slug: 'tpl',
        modelConfig: {
          textModelKey: 'nori::nori-deepseek',
          imageModelKey: 'nori::nori-image-fast',
          videoModelKey: 'nori::wan3.0',
          videoDurationSeconds: 5,
          videoAspectRatio: '9:16',
        },
        stages: WORKFLOW_STAGES.map((stage) => ({
          stage,
          label: stage,
          skillSlug: '',
          gateMode: 'manual_review',
          enabled: true,
        })),
      },
      title: 'Run 1',
      track: 'short_drama_commerce',
      runMode: 'gated',
      status: 'running',
      totalItems: 1,
      completedItems: 0,
      failedItems: 0,
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      updatedAt: new Date('2026-12-01T00:00:00.000Z'),
      items: db.items,
    }
    prismaMock.batchRun.findFirst.mockImplementation(async () => db.run)
    prismaMock.batchRun.findUnique.mockImplementation(async () => db.run)
    prismaMock.batchRun.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...db.run, ...data }))
    prismaMock.batchItem.findFirst.mockImplementation(async () => db.items[0])
    prismaMock.batchItem.findUnique.mockImplementation(async () => db.items[0])
    prismaMock.batchItem.updateMany.mockImplementation(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      if (db.items[0].revision !== where.revision) return { count: 0 }
      const { revision: _rev, ...patch } = data
      void _rev
      Object.assign(db.items[0], patch, { revision: Number(db.items[0].revision) + 1 })
      return { count: 1 }
    })
    prismaMock.task.findUnique.mockResolvedValue(null)
    prismaMock.task.findMany.mockResolvedValue([])
    prismaMock.user.findMany.mockResolvedValue([])
    prismaMock.frameosMaterial.findMany.mockResolvedValue([])
    prismaMock.frameosToolboxAsset.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      const row = { id: `toolbox-${db.assets.length + 1}`, ...data, updatedAt: new Date() }
      db.assets.push(row)
      return row
    })
    prismaMock.frameosToolboxAsset.findMany.mockResolvedValue([])
    prismaMock.frameosToolboxAsset.updateMany.mockResolvedValue({ count: 1 })
    serviceMock.resolveWorkflowSkill.mockImplementation(async ({ stage }: { stage: 'script_rewrite' | 'asset_extraction' | 'video_gen' }) => makeSkill(stage))
  })

  it('callWorkflowLlmJson enforces per-actor analysis concurrency independently between subaccounts and manager', async () => {
    configServiceMock.getUserConcurrencyPolicy.mockImplementation(async (userId?: string) => ({
      analysis: userId === 'sub-1' ? 2 : userId === 'sub-2' ? 1 : 4,
      image: 5,
      video: 5,
      voice: 5,
      cap: 10,
    }))

    const sub1Gates = [deferred<void>(), deferred<void>(), deferred<void>()]
    const sub2Gate = deferred<void>()
    let sub1CallIndex = 0
    let sub1Active = 0
    let sub1Peak = 0
    const startedActions: string[] = []

    llmMock.runModelGatewayTextCompletion.mockImplementation(async (req: { options?: { action?: string } }) => {
      const action = req.options?.action ?? ''
      startedActions.push(action)
      if (action.startsWith('sub1-')) {
        const idx = sub1CallIndex++
        sub1Active += 1
        sub1Peak = Math.max(sub1Peak, sub1Active)
        try {
          await sub1Gates[idx].promise
        } finally {
          sub1Active -= 1
        }
      } else if (action === 'sub2-0') {
        await sub2Gate.promise
      }
      return {
        choices: [{ message: { content: JSON.stringify({ ok: true, action }) }, finish_reason: 'stop' }],
      }
    })

    const sub1Promises = [0, 1, 2].map((i) =>
      callWorkflowLlmJson({
        workspaceOwnerId: 'mgr-1',
        actorId: 'sub-1',
        projectId: 'proj-1',
        action: `sub1-${i}`,
        systemPrompt: 'sys',
        userPrompt: 'usr',
      }),
    )
    const sub2Promise = callWorkflowLlmJson({
      workspaceOwnerId: 'mgr-1',
      actorId: 'sub-2',
      projectId: 'proj-1',
      action: 'sub2-0',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      skipBilling: true,
    })

    await flushMicrotasks()

    expect(sub1Peak).toBe(2)
    expect(startedActions).toContain('sub1-0')
    expect(startedActions).toContain('sub1-1')
    expect(startedActions).not.toContain('sub1-2')
    // sub-2 runs in parallel without being blocked by sub-1's saturated pool
    expect(startedActions).toContain('sub2-0')
    expect(getConcurrencyGateSnapshot()['analysis:sub-1']).toEqual({ active: 2, queued: 1 })
    expect(getConcurrencyGateSnapshot()['analysis:sub-2']).toEqual({ active: 1, queued: 0 })

    sub1Gates[0].resolve()
    await flushMicrotasks()
    expect(startedActions).toContain('sub1-2')

    sub1Gates[1].resolve()
    sub1Gates[2].resolve()
    sub2Gate.resolve()
    const results = await Promise.all([...sub1Promises, sub2Promise])
    expect(results).toHaveLength(4)
    expect(sub1Peak).toBe(2)
    expect(getConcurrencyGateSnapshot()['analysis:sub-1']).toBeUndefined()
    expect(getConcurrencyGateSnapshot()['analysis:sub-2']).toBeUndefined()
  })

  it('callWorkflowLlmJson falls back gracefully to default limit when getUserConcurrencyPolicy is absent and releases gate on error', async () => {
    const originalPolicyFn = configServiceMock.getUserConcurrencyPolicy
    ;(configServiceMock as { getUserConcurrencyPolicy?: unknown }).getUserConcurrencyPolicy = undefined
    try {
      llmMock.runModelGatewayTextCompletion.mockRejectedValueOnce(new Error('upstream down'))
      await expect(callWorkflowLlmJson({
        workspaceOwnerId: 'mgr-1',
        actorId: 'sub-fallback',
        projectId: 'proj-1',
        action: 'fallback-err',
        systemPrompt: 'sys',
        userPrompt: 'usr',
      })).rejects.toThrow()
      expect(getConcurrencyGateSnapshot()['analysis:sub-fallback']).toBeUndefined()
    } finally {
      configServiceMock.getUserConcurrencyPolicy = originalPolicyFn
    }
  })

  it('propagates subaccount quotaUserId and withTaskQuotaContext across WORKFLOW_STAGE_RUN, TOOLBOX_IMAGE, and TOOLBOX_VIDEO submitTask calls', async () => {
    const observedPayers: Array<{ type: string; payerId: string; quotaUserId?: unknown }> = []
    submitMock.submitTask.mockImplementation(async (req: {
      type: string
      userId: string
      targetId: string
      payload?: Record<string, unknown>
    }) => {
      const meta = (req.payload?.meta ?? {}) as Record<string, unknown>
      observedPayers.push({
        type: req.type,
        payerId: resolveGenerationPayerId(req.userId),
        quotaUserId: meta.quotaUserId,
      })
      return { taskId: `task-${req.type}-${req.targetId}` }
    })

    // 1. WORKFLOW_STAGE_RUN
    await runBatchItemStage({
      workspaceOwnerId: 'mgr-1',
      actorId: 'sub-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'script_rewrite',
    })

    // 2. TOOLBOX_IMAGE
    await generateBatchItemAssets({
      workspaceOwnerId: 'mgr-1',
      actorId: 'sub-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
    })

    // 3. TOOLBOX_VIDEO
    await generateBatchItemVideos({
      workspaceOwnerId: 'mgr-1',
      actorId: 'sub-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
    })

    expect(observedPayers).toEqual([
      { type: TASK_TYPE.WORKFLOW_STAGE_RUN, payerId: 'sub-1', quotaUserId: 'sub-1' },
      { type: TASK_TYPE.TOOLBOX_IMAGE, payerId: 'sub-1', quotaUserId: 'sub-1' },
      { type: TASK_TYPE.TOOLBOX_VIDEO, payerId: 'sub-1', quotaUserId: 'sub-1' },
    ])
  })
})
