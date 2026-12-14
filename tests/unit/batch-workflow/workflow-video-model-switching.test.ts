import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WORKFLOW_STAGES, type BatchItemDTO, type BatchRunDTO, type WorkflowSkillDTO } from '@/lib/batch-workflow/types'

const testState = vi.hoisted(() => ({
  db: {
    run: null as Record<string, unknown> | null,
    items: [] as Array<Record<string, unknown>>,
    assets: [] as Array<Record<string, unknown>>,
    tasks: [] as Array<Record<string, unknown>>,
    materials: [] as Array<Record<string, unknown>>,
    novelUpdates: [] as Array<{ where: Record<string, unknown>; data: Record<string, unknown> }>,
    novelProject: { id: 'proj-1', videoRatio: '9:16', analysisModel: 'openlux::legacy-llm', videoModel: 'ark::seedance-old' } as Record<string, unknown>,
    phase1ClaimSnapshots: [] as Array<Record<string, unknown>>,
  },
  runtimeKeyOverrides: {} as Record<string, string>,
  disallowedModelKeys: new Set<string>(),
  modelCaps: {} as Record<string, {
    duration: number[]
    resolution: string[]
    generationMode?: string[]
    firstlastframe?: boolean
    supportGenerateAudio?: boolean
    supportsFirstFrame?: boolean
    supportsAdaptiveAspectRatio?: boolean
    aspectRatio?: string[]
    aspect_ratio?: string[]
  }>,
  submitBehavior: null as null | (() => Promise<{ taskId: string }>),
}))

const prismaMock = vi.hoisted(() => {
  const client = {
    user: {
      findUnique: vi.fn(async () => ({ id: 'ws-1', role: 'admin', status: 'active' })),
      findMany: vi.fn(async () => []),
    },
    novelPromotionProject: {
      findUnique: vi.fn(async () => testState.db.novelProject),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        testState.db.novelUpdates.push({ where, data })
        testState.db.novelProject = { ...testState.db.novelProject, ...data }
        return { count: 1 }
      }),
    },
    workflowSkill: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
    },
    workflowTemplate: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
    },
    batchRun: {
      findFirst: vi.fn(async () => testState.db.run),
      findUnique: vi.fn(async () => testState.db.run),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const next = { ...(testState.db.run || {}), ...data, updatedAt: new Date() }
        testState.db.run = next
        return next
      }),
    },
    batchItem: {
      findUnique: vi.fn(async ({ where }: { where?: { id?: string } }) =>
        testState.db.items.find((it) => !where?.id || it.id === where.id) ?? null,
      ),
      findFirst: vi.fn(async ({ where }: { where?: { id?: string } }) =>
        testState.db.items.find((it) => !where?.id || it.id === where.id) ?? null,
      ),
      findMany: vi.fn(async () => testState.db.items),
      count: vi.fn(async () => 0),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; revision?: number }; data: Record<string, unknown> }) => {
        const idx = testState.db.items.findIndex((it) => it.id === where.id)
        if (idx < 0) return { count: 0 }
        const cur = testState.db.items[idx]
        if (typeof where.revision === 'number' && cur.revision !== where.revision) return { count: 0 }
        const { revision: _ignored, ...patch } = data
        const next = { ...cur, ...patch, revision: Number(cur.revision ?? 0) + 1, updatedAt: new Date() }
        if (patch.stageOutputs) {
          testState.db.phase1ClaimSnapshots.push(structuredClone(patch.stageOutputs as Record<string, unknown>))
        }
        testState.db.items[idx] = next
        return { count: 1 }
      }),
    },
    task: {
      findUnique: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
    frameosMaterial: {
      findMany: vi.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) => {
        const ids = where?.id?.in
        if (!ids) return testState.db.materials
        return testState.db.materials.filter((m) => ids.includes(String(m.id)))
      }),
    },
    frameosToolboxAsset: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `tb-asset-${testState.db.assets.length + 1}`, ...data, updatedAt: new Date() }
        testState.db.assets.push(row)
        return row
      }),
      updateMany: vi.fn(async () => ({ count: 1 })),
      findMany: vi.fn(async () => []),
    },
  }
  return {
    ...client,
    $transaction: vi.fn(async (fn: (tx: typeof client) => Promise<unknown>) => fn(client)),
  }
})

const submitMock = vi.hoisted(() => ({ submitTask: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/task/submitter', () => submitMock)
vi.mock('@/lib/payments/entitlements', () => ({ assertWorkspaceBatchSizeAllowed: vi.fn(async () => undefined) }))
vi.mock('@/lib/model-gateway/llm', () => ({ runModelGatewayTextCompletion: vi.fn() }))
vi.mock('@/lib/billing/service', () => ({
  withTextBilling: async (_u: string, _m: string, _i: number, _o: number, _r: unknown, fn: () => Promise<unknown>) => await fn(),
}))
vi.mock('@/lib/llm-client', () => ({ getCompletionContent: (val: unknown) => (val as { content?: string })?.content ?? '' }))
vi.mock('@/lib/api-config', () => ({
  resolveModelSelection: vi.fn(async (_u: string, key: string) => {
    if (testState.disallowedModelKeys.has(key)) throw new Error(`unavailable model ${key}`)
    return { modelKey: key }
  }),
}))
vi.mock('@/lib/platform-services/config', () => ({
  getPlatformServiceConfigResponse: vi.fn(() => ({ routes: [], models: [], defaults: {} })),
}))
vi.mock('@/lib/platform-services/model-selection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/platform-services/model-selection')>()
  return {
    ...actual,
    listSelectableModelsForViewer: vi.fn(() => [
      { modelKey: 'ark::doubao-seedance-1-5-pro', name: 'Seedance', available: true },
      { modelKey: 'wan::wan-2.6', name: 'Wan', available: true },
      { modelKey: 'topenrouter::wan3.0-video', name: 'Wan 3.0', available: true },
      { modelKey: 'team::custom-kling', name: 'Team Kling', available: true },
      { modelKey: 'team::wan3-alias', name: 'Team Wan3', available: true },
    ]),
    resolveModelKeyForViewer: vi.fn((_cfg: unknown, rawKey: string, _type: string) => {
      if (testState.disallowedModelKeys.has(rawKey)) {
        return { allowed: false, reason: '模型不可用或已停用', modelKey: rawKey, runtimeModelKey: rawKey }
      }
      return {
        allowed: true,
        modelKey: rawKey,
        runtimeModelKey: testState.runtimeKeyOverrides[rawKey] || rawKey,
      }
    }),
  }
})
vi.mock('@/lib/nori-model-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/nori-model-catalog')>()
  return {
    ...actual,
    resolveRuntimeModelKey: vi.fn((rawKey: string | null | undefined, viewer?: unknown) => {
      const key = typeof rawKey === 'string' ? rawKey.trim() : ''
      if (!key) return ''
      if (testState.runtimeKeyOverrides[key]) return testState.runtimeKeyOverrides[key]
      return actual.resolveRuntimeModelKey(key, viewer as never)
    }),
  }
})
vi.mock('@/lib/model-capabilities/lookup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/model-capabilities/lookup')>()
  return {
    ...actual,
    resolveBuiltinCapabilitiesByModelKey: vi.fn((type: 'llm' | 'image' | 'video', modelKey: string) => {
      if (type !== 'video') return actual.resolveBuiltinCapabilitiesByModelKey(type, modelKey)
      const runtimeKey = testState.runtimeKeyOverrides[modelKey] || modelKey
      const custom = testState.modelCaps[runtimeKey]
      if (!custom) return actual.resolveBuiltinCapabilitiesByModelKey(type, runtimeKey)
      return {
        video: {
          durationOptions: custom.duration,
          resolutionOptions: custom.resolution,
          generationModeOptions: custom.generationMode,
          aspectRatioOptions: custom.aspectRatio || custom.aspect_ratio,
          firstlastframe: custom.firstlastframe,
          supportGenerateAudio: custom.supportGenerateAudio,
        },
      }
    }),
    getCapabilityOptionFields: vi.fn((type: 'llm' | 'image' | 'video', caps?: Record<string, unknown>) => {
      const video = (caps?.video as Record<string, unknown> | undefined) || {}
      if (type === 'video' && (video.durationOptions || video.resolutionOptions || video.aspectRatioOptions || video.generationModeOptions)) {
        return {
          duration: video.durationOptions,
          resolution: video.resolutionOptions,
          ...(video.generationModeOptions ? { generationMode: video.generationModeOptions } : {}),
          ...(video.aspectRatioOptions ? { aspectRatio: video.aspectRatioOptions } : {}),
        }
      }
      return actual.getCapabilityOptionFields(type, caps)
    }),
  }
})
vi.mock('@/lib/canvas/generator-options', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/canvas/generator-options')>()
  return {
    ...actual,
    resolveVideoModelSurfaceFlags: vi.fn((modelKey: string) => {
      const runtimeKey = testState.runtimeKeyOverrides[modelKey] || modelKey
      const custom = testState.modelCaps[runtimeKey]
      if (!custom) return actual.resolveVideoModelSurfaceFlags(runtimeKey)
      const base = actual.resolveVideoModelSurfaceFlags(runtimeKey)
      return {
        ...base,
        ...(typeof custom.supportsFirstFrame === 'boolean' ? { supportsFirstFrame: custom.supportsFirstFrame } : {}),
        ...(typeof custom.supportsAdaptiveAspectRatio === 'boolean'
          ? { supportsAdaptiveAspectRatio: custom.supportsAdaptiveAspectRatio }
          : {}),
      }
    }),
  }
})

import { updateBatchRunModelConfig } from '@/lib/batch-workflow/service'
import {
  generateBatchItemVideos,
  resolveVideoCapabilitiesSummary,
  reviewBatchItemStage,
} from '@/lib/batch-workflow/executor'
import { compileWorkflowVideoPrompt, type SeedanceMentionReference } from '@/lib/novel-promotion/seedance-prompt-assets'

const now = new Date('2026-12-10T00:00:00.000Z')

function makeRunRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'run-1',
    userId: 'ws-1',
    createdById: 'ws-1',
    workId: null,
    projectId: 'proj-1',
    templateId: 'tpl-1',
    title: 'Workflow Run',
    track: 'short_drama_commerce',
    runMode: 'gated',
    status: 'running',
    totalItems: 1,
    completedItems: 0,
    failedItems: 0,
    createdAt: now,
    updatedAt: now,
    templateSnapshot: {
      id: 'tpl-1',
      name: 'Default',
      modelConfig: {
        textModelKey: 'openlux::legacy-llm',
        imageModelKey: 'nori::disabled-image',
        videoModelKey: 'ark::doubao-seedance-1-5-pro',
        imageAspectRatio: '16:9',
        imageQuality: '2k',
        videoAspectRatio: '9:16',
        videoResolution: '480p',
        videoDurationSeconds: 5,
        videoGenerateAudio: true,
        videoInputMode: 'text',
      },
      stageParams: { video_gen: {} },
      stages: WORKFLOW_STAGES.map((stage) => ({
        stage,
        label: stage,
        skillSlug: '',
        gateMode: 'manual_review',
        enabled: true,
      })),
    },
    items: [],
    ...overrides,
  }
}

function makeItemRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'item-1',
    batchRunId: 'run-1',
    index: 0,
    revision: 0,
    executionKey: null,
    title: 'Episode 1',
    inputPayload: { pastedScript: 'test script' },
    currentStage: 'video_gen',
    status: 'waiting_review',
    stageStates: Object.fromEntries(WORKFLOW_STAGES.map((stage) => [
      stage,
      { status: stage === 'video_gen' ? 'waiting_review' : 'completed', skillSlug: '' },
    ])),
    stageOutputs: {
      asset_extraction: {
        styleBible: '',
        colorPalette: '',
        lightingDirection: '',
        totalCount: 2,
        readyCount: 2,
        pendingCount: 0,
        failedCount: 0,
        items: [
          {
            id: 'char-1',
            kind: 'character',
            name: '小宇',
            aliases: [],
            prompt: '小宇 portrait',
            materialId: 'mat-char-1',
            status: 'ready',
            versions: [],
            selectedVersionIndex: -1,
          },
          {
            id: 'loc-1',
            kind: 'location',
            name: '老院子',
            aliases: [],
            prompt: '老院子 scene',
            materialId: 'mat-loc-1',
            status: 'ready',
            versions: [],
            selectedVersionIndex: -1,
          },
        ],
      },
      storyboard: {
        aspectRatio: '9:16',
        totalDurationSec: 10,
        pacingStyle: '',
        shots: [
          {
            shotId: 's1',
            shotIndex: 1,
            sceneIndex: 1,
            title: 'Shot 1',
            durationSec: 5,
            shotType: '近景',
            cameraMovement: '固定',
            visualDescription: 'v1',
            videoPrompt: '@小宇 站在 @老院子 门前',
            referencedAssetIds: ['char-1'],
            referencedAssetNames: ['小宇'],
            inputMode: 'text',
            negativeConstraints: '',
          },
          {
            shotId: 's2',
            shotIndex: 2,
            sceneIndex: 1,
            title: 'Shot 2',
            durationSec: 5,
            shotType: '远景',
            cameraMovement: '横摇',
            visualDescription: 'v2',
            videoPrompt: '@老院子 空镜',
            referencedAssetIds: ['loc-1'],
            referencedAssetNames: ['老院子'],
            inputMode: 'text',
            negativeConstraints: '',
          },
        ],
      },
    },
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  testState.runtimeKeyOverrides = {
    'team::custom-kling': 'kling::kling-v2-1',
    'team::wan3-alias': 'topenrouter::wan3.0-video',
    'nori::nori-wan-alias': 'wan::wan-2.6',
  }
  testState.disallowedModelKeys = new Set([
    'openlux::legacy-llm',
    'nori::disabled-image',
    'forbidden::bad-video',
  ])
  testState.modelCaps = {
    'ark::doubao-seedance-1-5-pro': {
      duration: [4, 5, 6, 7, 8, 9, 10, 11, 12],
      resolution: ['480p', '720p', '1080p'],
      firstlastframe: true,
      supportGenerateAudio: true,
      supportsFirstFrame: true,
      supportsAdaptiveAspectRatio: true,
    },
    'kling::kling-v2-1': {
      duration: [5, 10],
      resolution: ['720p', '1080p'],
      firstlastframe: false,
      supportGenerateAudio: false,
      supportsFirstFrame: true,
      supportsAdaptiveAspectRatio: false,
    },
    'topenrouter::wan3.0-video': {
      duration: [5, 8, 10, 15],
      resolution: ['480p', '720p', '1080p'],
      firstlastframe: false,
      supportGenerateAudio: true,
      supportsFirstFrame: true,
      supportsAdaptiveAspectRatio: false,
    },
    'wan::wan-2.6': {
      duration: [5, 10],
      resolution: ['720p', '1080p'],
      firstlastframe: false,
      supportGenerateAudio: true,
      supportsFirstFrame: true,
      supportsAdaptiveAspectRatio: false,
    },
    'textonly::t2v-model': {
      duration: [4, 6],
      resolution: ['720p'],
      firstlastframe: false,
      supportGenerateAudio: false,
      supportsFirstFrame: false,
      supportsAdaptiveAspectRatio: false,
    },
  }
  testState.submitBehavior = null
  testState.db.assets = []
  testState.db.tasks = []
  testState.db.novelUpdates = []
  testState.db.phase1ClaimSnapshots = []
  testState.db.novelProject = {
    id: 'proj-1',
    videoRatio: '9:16',
    analysisModel: 'openlux::legacy-llm',
    imageModel: 'nori::disabled-image',
    videoModel: 'ark::doubao-seedance-1-5-pro',
  }
  testState.db.materials = [
    { id: 'mat-char-1', userId: 'ws-1', type: 'image', title: '小宇', status: 'ready', storageKey: 'cos/xiaoyu.png', resultUrl: null, metadata: {}, deletedAt: null },
    { id: 'mat-loc-1', userId: 'ws-1', type: 'image', title: '老院子', status: 'ready', storageKey: 'cos/yard.png', resultUrl: null, metadata: {}, deletedAt: null },
  ]
  const item = makeItemRow()
  testState.db.items = [item]
  testState.db.run = makeRunRow({ items: [item] })
  submitMock.submitTask.mockImplementation(async ({ targetId }: { targetId: string }) => {
    if (testState.submitBehavior) return await testState.submitBehavior()
    return { taskId: `task-${targetId}` }
  })
})

describe('workflow video model switching contracts', () => {
  it('validates only changed model keys in updateBatchRunModelConfig and clamps team::*/nori::* video fields cleanly', async () => {
    const updated = await updateBatchRunModelConfig({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      runId: 'run-1',
      modelConfig: {
        // Unchanged cross-role legacy/disabled keys must NOT trigger 403 or get rewritten
        textModelKey: 'openlux::legacy-llm',
        imageModelKey: 'nori::disabled-image',
        // Only videoModelKey + video params changed to a team::* alias resolving to kling::kling-v2-1
        videoModelKey: 'team::custom-kling',
        videoAspectRatio: 'adaptive',
        videoResolution: '480p',
        videoDurationSeconds: 7,
        videoGenerateAudio: true,
        videoInputMode: 'firstlastframe',
      },
    })

    expect(updated.modelConfig).toMatchObject({
      textModelKey: 'openlux::legacy-llm',
      imageModelKey: 'nori::disabled-image',
      videoModelKey: 'team::custom-kling',
      videoAspectRatio: '9:16', // clamped because supportsAdaptiveAspectRatio === false
      videoResolution: '720p', // clamped because kling-v2-1 only supports ['720p', '1080p']
      videoDurationSeconds: 5, // closest to 7 among [5, 10]
      videoGenerateAudio: false, // clamped because supportGenerateAudio === false
      videoInputMode: 'image', // downgraded firstlastframe -> image because supportsFirstLastFrame === false & supportsFirstFrame === true
    })

    // team::* videoModelKey must never write team::* or unrelated text/image defaults to novelPromotionProject
    expect(testState.db.novelUpdates.some((u) => 'videoModel' in u.data)).toBe(false)
    expect(testState.db.novelUpdates.some((u) => 'analysisModel' in u.data)).toBe(false)
    expect(testState.db.novelProject.videoModel).toBe('ark::doubao-seedance-1-5-pro')
    expect(testState.db.novelProject.analysisModel).toBe('openlux::legacy-llm')

    // Downgrades image -> text when switching to a text-only model (!supportsFirstFrame)
    const downgradedTextOnly = await updateBatchRunModelConfig({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      runId: 'run-1',
      modelConfig: {
        videoModelKey: 'textonly::t2v-model',
        videoInputMode: 'image',
        videoDurationSeconds: 9,
      },
    })
    expect(downgradedTextOnly.modelConfig.videoInputMode).toBe('text')
    expect(downgradedTextOnly.modelConfig.videoDurationSeconds).toBe(6)

    // Standard videoModelKey change syncs ONLY videoModel to novelPromotionProject (not analysisModel/imageModel)
    await updateBatchRunModelConfig({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      runId: 'run-1',
      modelConfig: {
        videoModelKey: 'wan::wan-2.6',
        videoResolution: '720p',
        videoDurationSeconds: 10,
      },
    })
    expect(testState.db.novelUpdates.at(-1)?.data).toMatchObject({ videoModel: 'wan::wan-2.6' })
    expect(testState.db.novelUpdates.at(-1)?.data).not.toHaveProperty('analysisModel')
    expect(testState.db.novelProject.videoModel).toBe('wan::wan-2.6')
  })

  it('stamps per-shot shotOverrides[shotId].videoModelKey capabilities onto placeholderTake, submitted task, and final take cleanly', async () => {
    const result = await generateBatchItemVideos({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      shotIds: ['s1', 's2'],
      stageParamsOverride: {
        videoModelKey: 'textonly::t2v-model',
        aspectRatio: '16:9',
        resolution: '480p',
        durationSeconds: 7,
      },
      shotOverrides: {
        s1: {
          videoModelKey: 'team::wan3-alias',
          prompt: '@小宇 推门而入',
          durationSeconds: 9,
          inputMode: 'firstlastframe',
        },
        s2: {
          inputMode: 'image',
          durationSeconds: 9,
        },
      },
    })

    expect(result.outcome).toBe('running')
    expect(submitMock.submitTask).toHaveBeenCalledTimes(2)

    // Phase 1 placeholderTake for s1 MUST already hold team::wan3-alias + clamped duration 8 + wan-compiled prompt
    const claimedOutputs = testState.db.phase1ClaimSnapshots[0] as {
      video_gen?: { shots: Array<{ shotId: string; takes: Array<Record<string, unknown>> }> }
    }
    const s1Placeholder = claimedOutputs.video_gen?.shots.find((s) => s.shotId === 's1')?.takes.at(-1)
    const s2Placeholder = claimedOutputs.video_gen?.shots.find((s) => s.shotId === 's2')?.takes.at(-1)

    expect(s1Placeholder).toMatchObject({
      modelKey: 'team::wan3-alias',
      durationSec: 8, // clamped closest to 9 in [5, 8, 10, 15]
      inputMode: 'image', // firstlastframe -> image (1 image ref & wan3 !firstlastframe)
      resolution: '480p',
      aspectRatio: '16:9',
      generateAudio: true,
      prompt: '小宇 推门而入',
    })
    expect(s2Placeholder).toMatchObject({
      modelKey: 'textonly::t2v-model',
      durationSec: 6, // clamped closest to 9 in [4, 6]
      inputMode: 'text', // image -> text because textonly::t2v-model lacks firstFrame support
      resolution: '720p', // textonly supports ['720p']
      generateAudio: false,
    })

    // Submitted tasks & final takes MUST match placeholderTakes
    const finalS1Take = result.item.stageOutputs.video_gen?.shots.find((s) => s.shotId === 's1')?.takes.at(-1)
    const finalS2Take = result.item.stageOutputs.video_gen?.shots.find((s) => s.shotId === 's2')?.takes.at(-1)
    expect(finalS1Take).toMatchObject({
      modelKey: s1Placeholder?.modelKey,
      durationSec: s1Placeholder?.durationSec,
      inputMode: s1Placeholder?.inputMode,
      resolution: s1Placeholder?.resolution,
      generateAudio: s1Placeholder?.generateAudio,
      prompt: s1Placeholder?.prompt,
    })
    expect(finalS2Take).toMatchObject({
      modelKey: s2Placeholder?.modelKey,
      durationSec: s2Placeholder?.durationSec,
      inputMode: s2Placeholder?.inputMode,
      resolution: s2Placeholder?.resolution,
      generateAudio: s2Placeholder?.generateAudio,
    })

    // Verify submitted task payloads correspond to respective models
    const callsByPrompt = new Map(
      submitMock.submitTask.mock.calls.map((c) => [String(c[0].payload.videoModel), c[0].payload]),
    )
    expect(callsByPrompt.get('team::wan3-alias')).toMatchObject({
      videoModel: 'team::wan3-alias',
      duration: 8,
      resolution: '480p',
      referenceSyntax: 'wan',
      prompt: '小宇 推门而入',
    })
    expect(callsByPrompt.get('textonly::t2v-model')).toMatchObject({
      videoModel: 'textonly::t2v-model',
      resolution: '720p',
      generateAudio: false,
    })
  })

  it('updates VideoGenArtifact header cleanly on workflow model switches while preserving per-take modelKey and rolling back header on total submission failure', async () => {
    // Seed existing mixed-take ready artifact on Seedance
    const seededItem = makeItemRow({
      stageOutputs: {
        ...((testState.db.items[0] as Record<string, unknown>).stageOutputs as Record<string, unknown>),
        video_gen: {
          modelKey: 'ark::doubao-seedance-1-5-pro',
          aspectRatio: '9:16',
          resolution: '480p',
          generateAudio: true,
          inputMode: 'text',
          readyCount: 2,
          totalCount: 2,
          pendingCount: 0,
          failedCount: 0,
          shots: [
            {
              shotId: 's1',
              shotIndex: 1,
              title: 'Shot 1',
              durationSec: 5,
              prompt: '@小宇 站在 @老院子 门前',
              referencedAssetIds: ['char-1', 'loc-1'],
              takes: [{
                takeIndex: 1, taskId: 'old-t1', assetId: 'old-a1', materialId: 'mat-v1',
                videoUrl: 'https://cdn/old1.mp4', storageKey: 'old1.mp4', posterUrl: null,
                prompt: 'p1', modelKey: 'ark::doubao-seedance-1-5-pro', inputMode: 'text',
                aspectRatio: '9:16', resolution: '480p', durationSec: 5, generateAudio: true,
                status: 'ready', errorMessage: null, submittedAt: now.toISOString(), completedAt: now.toISOString(),
              }],
              selectedTakeIndex: 0,
            },
            {
              shotId: 's2',
              shotIndex: 2,
              title: 'Shot 2',
              durationSec: 5,
              prompt: '@老院子 空镜',
              referencedAssetIds: ['loc-1'],
              takes: [{
                takeIndex: 1, taskId: 'old-t2', assetId: 'old-a2', materialId: 'mat-v2',
                videoUrl: 'https://cdn/old2.mp4', storageKey: 'old2.mp4', posterUrl: null,
                prompt: 'p2', modelKey: 'ark::doubao-seedance-1-5-pro', inputMode: 'text',
                aspectRatio: '9:16', resolution: '480p', durationSec: 5, generateAudio: true,
                status: 'ready', errorMessage: null, submittedAt: now.toISOString(), completedAt: now.toISOString(),
              }],
              selectedTakeIndex: 0,
            },
          ],
        },
      },
    })
    testState.db.items = [seededItem]
    testState.db.run = makeRunRow({ items: [seededItem] })

    // 1. Single-shot override ONLY -> header remains Seedance, s1 gets Wan take
    const perShotOnly = await generateBatchItemVideos({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      shotIds: ['s1'],
      shotOverrides: { s1: { videoModelKey: 'wan::wan-2.6' } },
    })
    expect(perShotOnly.item.stageOutputs.video_gen?.modelKey).toBe('ark::doubao-seedance-1-5-pro')
    expect(perShotOnly.item.stageOutputs.video_gen?.shots[0].takes.at(-1)?.modelKey).toBe('wan::wan-2.6')
    expect(perShotOnly.item.stageOutputs.video_gen?.shots[0].takes[0].modelKey).toBe('ark::doubao-seedance-1-5-pro')

    // Clear active queued take on s1 before testing workflow-level switch failure rollback
    testState.db.items[0] = makeItemRow({
      stageOutputs: {
        ...((seededItem as Record<string, unknown>).stageOutputs as Record<string, unknown>),
      },
    })
    // 2. Workflow model switched to kling, but submitTask fails -> throws & rolls header back to Seedance in DB
    testState.submitBehavior = async () => {
      throw new Error('upstream timeout')
    }
    await expect(
      generateBatchItemVideos({
        workspaceOwnerId: 'ws-1',
        actorId: 'ws-1',
        batchRunId: 'run-1',
        itemId: 'item-1',
        shotIds: ['s1'],
        stageParamsOverride: { videoModelKey: 'team::custom-kling', resolution: '720p' },
      }),
    ).rejects.toThrow('upstream timeout')
    const persistedAfterFail = testState.db.items[0].stageOutputs as { video_gen?: { modelKey?: string } }
    expect(persistedAfterFail.video_gen?.modelKey).toBe('ark::doubao-seedance-1-5-pro')

    // 3. Clean workflow model switch to wan::wan-2.6 -> updates VideoGenArtifact header & keeps s2 old Seedance take
    testState.submitBehavior = null
    const cleanSwitch = await generateBatchItemVideos({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      shotIds: ['s1'],
      stageParamsOverride: { videoModelKey: 'wan::wan-2.6', aspectRatio: '16:9', resolution: '1080p', generateAudio: true },
    })
    expect(cleanSwitch.item.stageOutputs.video_gen).toMatchObject({
      modelKey: 'wan::wan-2.6',
      aspectRatio: '16:9',
      resolution: '1080p',
      generateAudio: true,
    })
    expect(cleanSwitch.item.stageOutputs.video_gen?.shots[0].takes.at(-1)?.modelKey).toBe('wan::wan-2.6')
    expect(cleanSwitch.item.stageOutputs.video_gen?.shots[1].takes[0].modelKey).toBe('ark::doubao-seedance-1-5-pro')
  })

  it('respects referenceSyntax="seedance" on Wan models without double-compiling and resolves (图1)/@Image1/@图片1 cleanly', async () => {
    // Make s1 reference both char-1 and loc-1 for Seedance header/body test
    const curOutputs = testState.db.items[0].stageOutputs as { storyboard: { shots: Array<Record<string, unknown>> } }
    curOutputs.storyboard.shots[0].referencedAssetIds = ['char-1', 'loc-1']

    // End-to-end Stage5 submission with explicit referenceSyntax='seedance' on a Wan3 model
    await generateBatchItemVideos({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      shotIds: ['s1'],
      stageParamsOverride: {
        videoModelKey: 'topenrouter::wan3.0-video',
        referenceSyntax: 'seedance',
      },
    })
    const payload = submitMock.submitTask.mock.calls[0][0].payload
    expect(payload.referenceSyntax).toBe('seedance')
    expect(payload.prompt).toContain('图1（@图片1）是角色小宇')
    expect(payload.prompt).toContain('图1（小宇） 站在 图2（老院子） 门前')

    // Re-compiling payload.prompt in toolbox-video-task-handler style MUST be idempotent
    const refs: SeedanceMentionReference[] = [
      { type: 'image', index: 1, names: ['小宇'], kind: 'character' },
      { type: 'image', index: 2, names: ['老院子'], kind: 'location' },
    ]
    const recompiled = compileWorkflowVideoPrompt(String(payload.prompt), refs, {
      mediaReferences: true,
      referenceSyntax: payload.referenceSyntax,
    })
    expect(recompiled.prompt).toBe(payload.prompt)
    expect(recompiled.unresolved).toEqual([])

    // Literal (图1)/@Image1/@图片2 in both wan and seedance modes (dialogue mention is never substituted)
    const rawMixed = '小宇(图1) 在 @图片2 门口对 @Image1 说："不要删对话中的@Image1" (@图2)'
    const wanCompiled = compileWorkflowVideoPrompt(rawMixed, refs, { mediaReferences: true, referenceSyntax: 'wan' })
    expect(wanCompiled.prompt).toBe('小宇 在 老院子 门口对 小宇 说："不要删对话中的Image1" 老院子')
    expect(wanCompiled.unresolved).toEqual([])

    const seedanceCompiled = compileWorkflowVideoPrompt(rawMixed, refs, { mediaReferences: true, referenceSyntax: 'seedance' })
    expect(seedanceCompiled.prompt).toContain('图1（小宇） 在 图2（老院子） 门口对 图1（小宇） 说："不要删对话中的@Image1" 图2（老院子）')
    expect(seedanceCompiled.unresolved).toEqual([])
    // Second pass in Seedance mode stays identical
    const seedanceSecond = compileWorkflowVideoPrompt(seedanceCompiled.prompt, refs, { mediaReferences: true, referenceSyntax: 'seedance' })
    expect(seedanceSecond.prompt).toBe(seedanceCompiled.prompt)
  })

  it('downgrades both image and firstlastframe to text in reviewBatchItemStage save_draft when model lacks first-frame support', async () => {
    const runRow = testState.db.run as Record<string, unknown>
    const tpl = runRow.templateSnapshot as Record<string, unknown>
    tpl.modelConfig = {
      ...(tpl.modelConfig as Record<string, unknown>),
      videoModelKey: 'textonly::t2v-model',
    }
    const itemRow = testState.db.items[0] as Record<string, unknown>
    itemRow.stageStates = {
      ...(itemRow.stageStates as Record<string, unknown>),
      storyboard: { status: 'waiting_review', skillSlug: '' },
    }

    const saved = await reviewBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'storyboard',
      action: 'save_draft',
      expectedRevision: 0,
      editedOutput: {
        aspectRatio: '9:16',
        totalDurationSec: 12,
        pacingStyle: '',
        shots: [
          {
            shotId: 's1',
            shotIndex: 1,
            sceneIndex: 1,
            title: 'S1',
            durationSec: 5,
            shotType: '近景',
            cameraMovement: '固定',
            visualDescription: 'v1',
            videoPrompt: '@小宇 站立',
            referencedAssetIds: ['char-1'],
            referencedAssetNames: ['小宇'],
            inputMode: 'image',
            negativeConstraints: '',
          },
          {
            shotId: 's2',
            shotIndex: 2,
            sceneIndex: 1,
            title: 'S2',
            durationSec: 5,
            shotType: '远景',
            cameraMovement: '推镜',
            visualDescription: 'v2',
            videoPrompt: '@老院子 空镜',
            referencedAssetIds: ['loc-1'],
            referencedAssetNames: ['老院子'],
            inputMode: 'firstlastframe',
            negativeConstraints: '',
          },
        ],
      },
    })

    const savedS4 = saved.item.stageOutputs.storyboard
    expect(savedS4?.shots[0].inputMode).toBe('text')
    expect(savedS4?.shots[1].inputMode).toBe('text')
    expect(savedS4?.shots[0].durationSec).toBe(4) // clamped to textonly::t2v-model [4, 6]
  })

  it('resets videoGenerateAudio to true when switching from a non-audio model to an audio-capable model (service + executor)', async () => {
    testState.modelCaps['kuaizi::kling-v2'] = {
      duration: [5, 10],
      resolution: ['720p', '1080p'],
      firstlastframe: false,
      supportGenerateAudio: false,
      supportsFirstFrame: true,
      aspectRatio: ['16:9'],
    }
    testState.modelCaps['nori::wan3.0'] = {
      duration: [4, 5, 8, 10],
      resolution: ['480p', '720p'],
      firstlastframe: true,
      supportGenerateAudio: true,
      supportsFirstFrame: true,
      aspectRatio: ['9:16', '16:9'],
    }
    const runRow = testState.db.run as Record<string, unknown>
    const tpl = runRow.templateSnapshot as Record<string, unknown>
    tpl.modelConfig = {
      ...(tpl.modelConfig as Record<string, unknown>),
      videoModelKey: 'kuaizi::kling-v2',
      videoAspectRatio: '16:9',
      videoResolution: '720p',
      videoDurationSeconds: 5,
      videoInputMode: 'image',
      videoGenerateAudio: false,
    }

    // 1. Per-shot override on a non-audio run defaults generateAudio: true on audio-capable override model unless explicitly false
    await generateBatchItemVideos({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      shotIds: ['s1', 's2'],
      shotOverrides: {
        s1: { videoModelKey: 'nori::wan3.0' },
        s2: { videoModelKey: 'nori::wan3.0', generateAudio: false },
      },
    })
    expect(submitMock.submitTask).toHaveBeenCalledTimes(2)
    const p1 = submitMock.submitTask.mock.calls[0][0].payload
    const p2 = submitMock.submitTask.mock.calls[1][0].payload
    expect(p1.generateAudio).toBe(true)
    expect(p2.generateAudio).toBe(false)

    // 2. stageParamsOverride.videoModelKey overriding non-audio run defaults generateAudio: true too
    submitMock.submitTask.mockClear()
    delete (testState.db.items[0].stageOutputs as Record<string, unknown>).video_gen
    await generateBatchItemVideos({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      shotIds: ['s1'],
      stageParamsOverride: { videoModelKey: 'nori::wan3.0' },
    })
    expect(submitMock.submitTask.mock.calls[0][0].payload.generateAudio).toBe(true)

    // 3. updateBatchRunModelConfig switching from non-audio model to audio-capable model resets videoGenerateAudio: true
    // even if caller omits videoGenerateAudio or passes stale false from non-audio model
    const updatedToAudio = await updateBatchRunModelConfig({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      runId: 'run-1',
      modelConfig: { videoModelKey: 'nori::wan3.0', videoGenerateAudio: false },
    })
    expect(updatedToAudio.modelConfig.videoGenerateAudio).toBe(true)

    // 4. Staying on the SAME audio-capable model and explicitly setting videoGenerateAudio: false keeps false
    const explicitlyMuted = await updateBatchRunModelConfig({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      runId: 'run-1',
      modelConfig: { videoModelKey: 'nori::wan3.0', videoGenerateAudio: false },
    })
    expect(explicitlyMuted.modelConfig.videoGenerateAudio).toBe(false)
  })

  it('excludes uncataloged bopbop::* from audio support and clamps per-shot override aspectRatio to target model options', async () => {
    expect(resolveVideoCapabilitiesSummary('bopbop::unlisted-video').supportsGenerateAudio).toBe(false)

    testState.modelCaps['ark::doubao-seedance-1-5-pro'] = {
      duration: [5, 10],
      resolution: ['480p', '720p'],
      firstlastframe: true,
      supportGenerateAudio: true,
      supportsFirstFrame: true,
      aspectRatio: ['21:9', '16:9', '9:16'],
    }
    testState.modelCaps['kuaizi::kling-v2'] = {
      duration: [5, 10],
      resolution: ['720p', '1080p'],
      firstlastframe: false,
      supportGenerateAudio: false,
      supportsFirstFrame: true,
      aspectRatio: ['16:9'],
    }
    const runRow = testState.db.run as Record<string, unknown>
    const tpl = runRow.templateSnapshot as Record<string, unknown>
    tpl.modelConfig = {
      ...(tpl.modelConfig as Record<string, unknown>),
      videoModelKey: 'ark::doubao-seedance-1-5-pro',
      videoAspectRatio: '21:9',
      videoResolution: '480p',
      videoDurationSeconds: 5,
      videoInputMode: 'image',
      videoGenerateAudio: true,
    }

    const result = await generateBatchItemVideos({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      shotIds: ['s1'],
      shotOverrides: {
        s1: { videoModelKey: 'kuaizi::kling-v2' },
      },
    })
    expect(submitMock.submitTask).toHaveBeenCalledTimes(1)
    const shotPayload = submitMock.submitTask.mock.calls[0][0].payload
    expect(shotPayload.videoModel).toBe('kuaizi::kling-v2')
    expect(shotPayload.aspectRatio).toBe('16:9')
    expect(shotPayload.generateAudio).toBe(false)
    expect(result.item.stageOutputs.video_gen?.shots.find((s) => s.shotId === 's1')?.takes.at(-1)).toMatchObject({
      modelKey: 'kuaizi::kling-v2',
      aspectRatio: '16:9',
      generateAudio: false,
    })
  })
})
