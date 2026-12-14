import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Job } from 'bullmq'
import { TASK_TYPE, type TaskJobData } from '@/lib/task/types'
import { DEFAULT_WORKFLOW_MODEL_CONFIG } from '@/lib/batch-workflow/types'

const handlerState = vi.hoisted(() => ({
  routes: [] as Array<{
    key: string
    type: 'llm' | 'image' | 'video' | 'audio'
    displayName: string
    targetModelKey: string
    enabled: boolean
    sortOrder: number
  }>,
}))

const prismaMock = vi.hoisted(() => ({
  batchRun: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(async () => ({})),
  },
  batchItem: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    updateMany: vi.fn(async () => ({ count: 1 })),
  },
  task: {
    findUnique: vi.fn(async () => null),
    findMany: vi.fn(async () => []),
  },
  user: {
    findMany: vi.fn(async () => [{ id: 'user-1' }]),
    findUnique: vi.fn(async () => ({ id: 'user-1', name: 'Tester' })),
  },
  frameosToolboxAsset: {
    findFirst: vi.fn(),
    findMany: vi.fn(async () => []),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  frameosMaterial: {
    findMany: vi.fn(async (): Promise<Array<Record<string, unknown>>> => []),
  },
  userPreference: {
    findUnique: vi.fn(async () => null),
  },
  novelPromotionProject: {
    findUnique: vi.fn(async () => null),
  },
  canvasNode: {
    findFirst: vi.fn(async () => ({ data: {} })),
    create: vi.fn(async () => ({ id: 'out-node-1' })),
    update: vi.fn(async () => ({})),
  },
  canvas: {
    findFirst: vi.fn(async () => ({ revision: 2 })),
    update: vi.fn(async () => ({ revision: 3 })),
  },
  $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => await fn(prismaMock)),
}))

const utilsMock = vi.hoisted(() => ({
  assertTaskActive: vi.fn(async () => undefined),
  getTaskExistingExternalId: vi.fn(async () => null),
  resolveVideoSourceFromGeneration: vi.fn(),
  uploadVideoSourceToCos: vi.fn(async () => 'cos/bopbop-output.mp4'),
  waitExternalResult: vi.fn(),
}))

const submitMock = vi.hoisted(() => ({
  submitTask: vi.fn<(_input: { payload: Record<string, unknown> }) => Promise<{ taskId: string; async: true }>>(
    async () => ({
      taskId: 'task-s5-bopbop',
      async: true,
    }),
  ),
}))

const storageMock = vi.hoisted(() => ({
  generateUniqueKey: vi.fn((prefix: string, ext: string) => `${prefix}.${ext}`),
  getObjectBuffer: vi.fn(async () => Buffer.from('mock-video-bytes')),
  getSignedObjectUrl: vi.fn(async (key: string) => `https://signed.example/${key}`),
  getSignedUrl: vi.fn((key: string) => `https://signed.example/${key}`),
  uploadObject: vi.fn(async () => undefined),
}))

const mediaRefMock = vi.hoisted(() => ({
  normalizeSeedanceImageReference: vi.fn(async (value: string) => `https://cdn.example/${value.replace(/^\/+/, '')}`),
  normalizeSeedanceMediaReference: vi.fn(async (value: string) => `https://cdn.example/${value.replace(/^\/+/, '')}`),
}))

const videoOperationsMock = vi.hoisted(() => ({
  enhanceCanvasVideo: vi.fn(),
  eraseCanvasVideoRegion: vi.fn(),
  extractCanvasVideoAudio: vi.fn(),
  renderCanvasPlaylistVideo: vi.fn(),
  trimCanvasVideo: vi.fn(async () => ({
    body: Buffer.from('trimmed-segment'),
    width: 720,
    height: 1280,
    duration: 6,
    fps: 24,
  })),
}))

const serviceMock = vi.hoisted(() => ({
  resolveWorkflowSkill: vi.fn(async () => null),
}))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/workers/utils', () => utilsMock)
vi.mock('@/lib/workers/shared', () => ({ reportTaskProgress: vi.fn(async () => undefined) }))
vi.mock('@/lib/storage', () => storageMock)
vi.mock('@/lib/media/seedance-reference', () => mediaRefMock)
vi.mock('@/lib/media/service', () => ({
  resolveMediaRefFromLegacyValue: vi.fn(async () => null),
  resolveStorageKeyFromMediaValue: vi.fn(async (value: string) => value),
}))
vi.mock('@/lib/canvas/video-operations', () => videoOperationsMock)
vi.mock('@/lib/canvas/image-operations', () => ({ upscaleCanvasImage: vi.fn() }))
vi.mock('@/lib/frameos/material-service', () => ({
  registerFrameosMaterial: vi.fn(async () => ({
    id: 'mat-out-1',
    resultUrl: 'https://cdn.example/out.mp4',
  })),
}))
vi.mock('@/lib/canvas/toolbox-node-binding', () => ({
  projectCanvasToolboxTaskTerminal: vi.fn(async () => undefined),
}))
vi.mock('@/lib/canvas/operation-output-nodes', () => ({
  materializeCanvasAsyncOperationResult: vi.fn(async () => ({
    outputNodeId: 'out-node-1',
    canvasRevision: 3,
  })),
}))
vi.mock('@/lib/workers/video-poster-warmup', () => ({
  warmVideoPoster: vi.fn(async () => null),
}))
vi.mock('@/lib/workers/retry-state', () => ({
  workerTaskWillRetry: vi.fn(() => false),
}))
vi.mock('@/lib/novel-promotion/seedance-character-asset', () => ({
  ensureSeedanceCharacterAsset: vi.fn(async () => ({ assetUri: 'asset://unused' })),
}))
vi.mock('@/lib/frameos/reference-media-duration', () => ({
  ensureFrameosReferenceMediaDurations: vi.fn(async <T>(rows: T[]) => rows),
}))
vi.mock('@/lib/task/submitter', () => submitMock)
vi.mock('@/lib/api-config', () => ({
  resolveModelSelection: vi.fn(async (_userId: string, modelKey: string) => ({ modelKey })),
}))
vi.mock('@/lib/platform-services/config', () => ({
  getPlatformServiceConfigResponse: vi.fn(() => ({
    providers: [{ id: 'bopbop', name: 'BopBop API', baseUrl: 'https://bopbop.tv', enabled: true, hasApiKey: true }],
    models: [],
    defaultModels: {
      analysisModel: '',
      characterModel: 'bopbop::gpt-image-2.5',
      locationModel: 'bopbop::gpt-image-2.5',
      storyboardModel: 'bopbop::gpt-image-2.5',
      editModel: '',
      videoModel: 'bopbop::seedance2.5',
      audioModel: '',
      lipSyncModel: '',
    },
    catalogRoutes: handlerState.routes,
    customerRouteOverrides: {},
    businessModels: [],
    modelRouting: {},
    modelEnabled: {},
    internalModelViewUserIds: ['user-1'],
    customerVisibleModels: {},
    customerModelOverrides: {},
    customerModelRoutingOverrides: {},
  })),
}))
vi.mock('@/lib/platform-services/model-selection', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/platform-services/model-selection')>()),
  resolveModelKeyForViewer: vi.fn((_cfg: unknown, key: string) => ({
    allowed: true,
    modelKey: key,
    runtimeModelKey: key,
  })),
  listSelectableModelsForViewer: vi.fn(() => [
    { modelKey: 'bopbop::seedance2.5', runtimeModelKey: 'bopbop::seedance2.5', name: 'BopBop · Seedance 2.5' },
  ]),
}))
vi.mock('@/lib/batch-workflow/service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/batch-workflow/service')>()),
  resolveWorkflowSkill: serviceMock.resolveWorkflowSkill,
}))

import { handleToolboxVideoTask } from '@/lib/workers/handlers/toolbox-video-task-handler'
import { handleCanvasVideoOperationTask } from '@/lib/workers/handlers/canvas-operation-task-handler'
import {
  buildStage5ShotSubmissionPlan,
  resolveImageGenerationOptionsForCapabilities,
  resolveShotVideoInputMode,
  resolveVideoCapabilitiesSummary,
  runBatchItemStage,
} from '@/lib/batch-workflow/executor'
import { resolveBuiltinCapabilitiesByModelKey } from '@/lib/model-capabilities/lookup'

function buildToolboxVideoJob(payload: Record<string, unknown>, taskId = 'task-toolbox-bopbop'): Job<TaskJobData> {
  return {
    data: {
      taskId,
      userId: 'user-1',
      projectId: 'project-1',
      targetType: 'FrameosToolboxAsset',
      targetId: 'asset-video-1',
      type: TASK_TYPE.TOOLBOX_VIDEO,
      locale: 'zh',
      payload,
    },
  } as unknown as Job<TaskJobData>
}

function buildVideoEditOpJob(parameters: Record<string, unknown>, modelKey = 'nori::norivideo2.5'): Job<TaskJobData> {
  return {
    data: {
      taskId: 'task-canvas-op-1',
      userId: 'user-1',
      projectId: 'project-1',
      targetType: 'CanvasNode',
      targetId: 'node-src-1',
      type: TASK_TYPE.CANVAS_VIDEO_OPERATION,
      locale: 'zh',
      payload: {
        operation: 'video_edit',
        engineKey: modelKey,
        canvasId: 'canvas-1',
        sourceNodeId: 'node-src-1',
        sourceStorageKey: 'video/source.mp4',
        modelKey,
        parameters,
      },
    },
  } as unknown as Job<TaskJobData>
}

describe('bopbop video workers and workflow handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    handlerState.routes = []
    prismaMock.frameosToolboxAsset.findFirst.mockResolvedValue({
      id: 'asset-video-1',
      userId: 'user-1',
      projectId: 'project-1',
      type: 'video',
      bizType: 'video_generation',
      canvasId: null,
      nodeId: null,
      params: {},
    })
    prismaMock.frameosToolboxAsset.create.mockResolvedValue({
      id: 'toolbox-asset-s5-1',
    })
    prismaMock.frameosToolboxAsset.update.mockResolvedValue({
      id: 'asset-video-1',
      resultUrl: 'https://cdn.example/out.mp4',
      storageKey: 'cos/bopbop-output.mp4',
      params: {},
    })
    utilsMock.resolveVideoSourceFromGeneration.mockResolvedValue({
      url: 'https://bopbop.tv/videos/result.mp4',
      durationSeconds: 5,
      resolution: '720p',
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(Buffer.from('edited-mp4'), { status: 200 })))
  })

  describe('handleToolboxVideoTask for bopbop::seedance*', () => {
    it('routes image-referenced bopbop submission via referenceImages (no first_frame imageUrl) and omits generateAudio', async () => {
      const job = buildToolboxVideoJob({
        prompt: '让角色微笑挥手',
        videoModel: 'bopbop::seedance2.5',
        modelId: 'bopbop::seedance2.5',
        inputMode: 'image',
        referenceImages: ['images/hero.png'],
        duration: 8,
        resolution: '720p',
        aspectRatio: '16:9',
        generateAudio: false,
      })

      await handleToolboxVideoTask(job)

      expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledTimes(1)
      const [, req] = utilsMock.resolveVideoSourceFromGeneration.mock.calls[0]
      expect(req.imageUrl).toBe('')
      expect(req.options.referenceImages).toEqual(['https://cdn.example/images/hero.png'])
      expect(req.options.generationMode).toBe('normal')
      expect(req.options.duration).toBe(8)
      expect(req.options.aspectRatio).toBe('16:9')
      expect('generateAudio' in req.options).toBe(false)
    })

    it('submits bopbop::seedance2.5 edit with 1 video, 0 image/audio, 720p and omits aspectRatio and generateAudio', async () => {
      const job = buildToolboxVideoJob({
        prompt: '把视频改成赛博朋克夜景',
        videoModel: 'bopbop::seedance2.5',
        inputMode: 'text',
        omniReferenceTaskType: 'edit',
        referenceVideos: ['videos/clip.mp4'],
        duration: 10,
        resolution: '720p',
        aspectRatio: 'adaptive',
        generateAudio: false,
      })

      await handleToolboxVideoTask(job)

      expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledTimes(1)
      const [, req] = utilsMock.resolveVideoSourceFromGeneration.mock.calls[0]
      expect(req.options.omniReferenceTaskType).toBe('edit')
      expect(req.options.videos).toEqual(['https://cdn.example/videos/clip.mp4'])
      expect(req.options.resolution).toBe('720p')
      expect('aspectRatio' in req.options).toBe(false)
      expect('generateAudio' in req.options).toBe(false)
    })

    it('rejects bopbop::seedance2.5 edit with extra images/audios, 1080p, extend, or firstlastframe', async () => {
      await expect(handleToolboxVideoTask(buildToolboxVideoJob({
        prompt: 'edit with image',
        videoModel: 'bopbop::seedance2.5',
        inputMode: 'text',
        omniReferenceTaskType: 'edit',
        referenceVideos: ['videos/a.mp4'],
        referenceImages: ['images/a.png'],
        resolution: '720p',
      }))).rejects.toThrow(/BOPBOP_VIDEO_EDIT_INVALID_REFERENCES/)

      await expect(handleToolboxVideoTask(buildToolboxVideoJob({
        prompt: 'edit 1080p',
        videoModel: 'bopbop::seedance2.5',
        inputMode: 'text',
        omniReferenceTaskType: 'edit',
        referenceVideos: ['videos/a.mp4'],
        resolution: '1080p',
      }))).rejects.toThrow(/BOPBOP_VIDEO_EDIT_RESOLUTION_UNSUPPORTED/)

      await expect(handleToolboxVideoTask(buildToolboxVideoJob({
        prompt: 'extend clip',
        videoModel: 'bopbop::seedance2.5',
        inputMode: 'text',
        omniReferenceTaskType: 'extend',
        referenceVideos: ['videos/a.mp4'],
        resolution: '720p',
      }))).rejects.toThrow(/BOPBOP_SEEDANCE_TASK_MODE_UNSUPPORTED/)

      await expect(handleToolboxVideoTask(buildToolboxVideoJob({
        prompt: 'first last frame',
        videoModel: 'bopbop::seedance2.5',
        inputMode: 'firstlastframe',
        referenceImages: ['a.png', 'b.png'],
        referenceImageRoles: ['FIRST_FRAME', 'LAST_FRAME'],
        referenceMaterials: [
          { materialId: 'm1', role: 'FIRST_FRAME' },
          { materialId: 'm2', role: 'LAST_FRAME' },
        ],
      }))).rejects.toThrow(/BOPBOP_VIDEO_FIRST_LAST_FRAME_UNSUPPORTED/)

      expect(utilsMock.resolveVideoSourceFromGeneration).not.toHaveBeenCalled()
    })

    it('rejects edit on seedance2.5-flash and forbids 1080p/4k video refs and invalid duration on seedance2.0', async () => {
      await expect(handleToolboxVideoTask(buildToolboxVideoJob({
        prompt: 'edit flash',
        videoModel: 'bopbop::seedance2.5-flash',
        inputMode: 'text',
        omniReferenceTaskType: 'edit',
        referenceVideos: ['videos/a.mp4'],
        resolution: '720p',
      }))).rejects.toThrow(/BOPBOP_SEEDANCE_TASK_MODE_UNSUPPORTED/)

      await expect(handleToolboxVideoTask(buildToolboxVideoJob({
        prompt: 'video ref 1080p',
        videoModel: 'bopbop::seedance2.0',
        inputMode: 'text',
        referenceVideos: ['videos/a.mp4'],
        resolution: '1080p',
        duration: 5,
      }))).rejects.toThrow(/BOPBOP_VIDEO_REFERENCE_RESOLUTION_FORBIDDEN/)

      await expect(handleToolboxVideoTask(buildToolboxVideoJob({
        prompt: 'auto dur',
        videoModel: 'bopbop::seedance2.0',
        inputMode: 'text',
        resolution: '720p',
        duration: -1,
      }))).rejects.toThrow(/BOPBOP_VIDEO_DURATION_UNSUPPORTED/)
    })

    it('bypasses classifySeedanceReferenceRetry for bopbop while preserving retry for legacy kuaizi Seedance 2.5', async () => {
      utilsMock.resolveVideoSourceFromGeneration.mockRejectedValueOnce(
        new Error('TaskTypeConstraint: Seedance identified your task as video edit and duration must be -1'),
      )

      await expect(handleToolboxVideoTask(buildToolboxVideoJob({
        prompt: 'reference video',
        videoModel: 'bopbop::seedance2.5',
        inputMode: 'text',
        referenceVideos: ['videos/a.mp4'],
        resolution: '720p',
        duration: 6,
      }))).rejects.toThrow(/TaskTypeConstraint/)
      expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledTimes(1)

      vi.clearAllMocks()
      prismaMock.frameosToolboxAsset.findFirst.mockResolvedValue({
        id: 'asset-video-1',
        userId: 'user-1',
        projectId: 'project-1',
        type: 'video',
        bizType: 'video_generation',
        canvasId: null,
        nodeId: null,
        params: {},
      })
      utilsMock.resolveVideoSourceFromGeneration
        .mockRejectedValueOnce(new Error('TaskTypeConstraint: Seedance identified your task as video edit and duration must be -1'))
        .mockResolvedValueOnce({ url: 'https://kuaizi.example/retried.mp4', durationSeconds: 6 })

      await handleToolboxVideoTask(buildToolboxVideoJob({
        prompt: 'reference video',
        videoModel: 'kuaizi::doubao-seedance-2-5-260628',
        inputMode: 'text',
        referenceVideos: ['videos/a.mp4'],
        resolution: '720p',
        duration: 6,
      }))
      expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledTimes(2)
      expect(utilsMock.resolveVideoSourceFromGeneration.mock.calls[1][1].options).toMatchObject({
        omniReferenceTaskType: 'edit',
        aspectRatio: 'adaptive',
      })
    })

    it('supports 4–45s and 1080p + video references on bopbop::happywan while keeping seedance2.5 capped at 30s', async () => {
      await handleToolboxVideoTask(buildToolboxVideoJob({
        prompt: '主角穿过霓虹街头',
        videoModel: 'bopbop::happywan',
        inputMode: 'text',
        referenceImages: ['images/hero.png'],
        referenceVideos: ['videos/ref.mp4'],
        duration: 45,
        resolution: '1080p',
        aspectRatio: '16:9',
        generateAudio: false,
      }))

      expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledTimes(1)
      const [, req] = utilsMock.resolveVideoSourceFromGeneration.mock.calls[0]
      expect(req.options.duration).toBe(45)
      expect(req.options.resolution).toBe('1080p')
      expect(req.options.aspectRatio).toBe('16:9')
      expect(req.options.videos).toEqual(['https://cdn.example/videos/ref.mp4'])
      expect(req.options.referenceImages).toEqual(['https://cdn.example/images/hero.png'])
      expect('generateAudio' in req.options).toBe(false)

      await expect(handleToolboxVideoTask(buildToolboxVideoJob({
        prompt: 'exceeds happywan 45s',
        videoModel: 'bopbop::happywan',
        inputMode: 'text',
        resolution: '720p',
        duration: 46,
      }))).rejects.toThrow(/BOPBOP_VIDEO_DURATION_UNSUPPORTED/)

      await expect(handleToolboxVideoTask(buildToolboxVideoJob({
        prompt: 'below happywan 4s',
        videoModel: 'bopbop::happywan',
        inputMode: 'text',
        resolution: '720p',
        duration: 3,
      }))).rejects.toThrow(/BOPBOP_VIDEO_DURATION_UNSUPPORTED/)

      await expect(handleToolboxVideoTask(buildToolboxVideoJob({
        prompt: 'edit unsupported on happywan',
        videoModel: 'bopbop::happywan',
        inputMode: 'text',
        omniReferenceTaskType: 'edit',
        referenceVideos: ['videos/a.mp4'],
        resolution: '720p',
      }))).rejects.toThrow(/BOPBOP_SEEDANCE_TASK_MODE_UNSUPPORTED/)

      await expect(handleToolboxVideoTask(buildToolboxVideoJob({
        prompt: 'seedance2.5 still capped at 30s',
        videoModel: 'bopbop::seedance2.5',
        inputMode: 'text',
        resolution: '720p',
        duration: 31,
      }))).rejects.toThrow(/BOPBOP_VIDEO_DURATION_UNSUPPORTED/)

      expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledTimes(1)
    })

    it('supports 45s on happywan-nv / happywan-fixed-nv and rejects video references', async () => {
      for (const modelId of ['bopbop::happywan-nv', 'bopbop::happywan-fixed-nv'] as const) {
        await handleToolboxVideoTask(buildToolboxVideoJob({
          prompt: '纯图音生成长镜头',
          videoModel: modelId,
          inputMode: 'text',
          referenceImages: ['images/hero.png'],
          duration: 45,
          resolution: '1080p',
          aspectRatio: '9:16',
        }))
        const [, req] = utilsMock.resolveVideoSourceFromGeneration.mock.calls.at(-1)!
        expect(req.options.duration).toBe(45)
        expect(req.options.resolution).toBe('1080p')

        await expect(handleToolboxVideoTask(buildToolboxVideoJob({
          prompt: 'nv cannot take video ref',
          videoModel: modelId,
          inputMode: 'text',
          referenceVideos: ['videos/a.mp4'],
          duration: 10,
          resolution: '720p',
        }))).rejects.toThrow(/BOPBOP_VIDEO_REFERENCE_VIDEOS_LIMIT/)
      }
    })
  })

  describe('handleCanvasVideoOperationTask video_edit for bopbop', () => {
    it('submits clean video_edit for routed bopbop::seedance2.5 without aspectRatio, ratio, generateAudio, images, or audios', async () => {
      handlerState.routes = [{
        key: 'nori::norivideo2.5',
        type: 'video',
        displayName: 'Seedance 2.5',
        targetModelKey: 'bopbop::seedance2.5',
        enabled: true,
        sortOrder: 1,
      }]
      await handleCanvasVideoOperationTask(buildVideoEditOpJob({
        startMs: 0,
        endMs: 6_000,
        prompt: '将背景改为雪景',
        generateAudio: true,
        references: [],
      }))

      expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledTimes(1)
      const [, req] = utilsMock.resolveVideoSourceFromGeneration.mock.calls[0]
      expect(req.options.omniReferenceTaskType).toBe('edit')
      expect(req.options.resolution).toBe('720p')
      expect(req.options.duration).toBe(6)
      expect(req.options.videos).toHaveLength(1)
      expect('aspectRatio' in req.options).toBe(false)
      expect('ratio' in req.options).toBe(false)
      expect('generateAudio' in req.options).toBe(false)
      expect('referenceImages' in req.options).toBe(false)
      expect('audios' in req.options).toBe(false)
    })

    it('rejects non-edit bopbop routes or extra image/audio references before trimming', async () => {
      handlerState.routes = [{
        key: 'nori::norivideo2.5',
        type: 'video',
        displayName: 'Seedance 2.5 Flash',
        targetModelKey: 'bopbop::seedance2.5-flash',
        enabled: true,
        sortOrder: 1,
      }]
      await expect(handleCanvasVideoOperationTask(buildVideoEditOpJob({
        startMs: 0,
        endMs: 5_000,
        prompt: 'edit',
      }))).rejects.toThrow(/BOPBOP_SEEDANCE_TASK_MODE_UNSUPPORTED/)

      handlerState.routes = [{
        key: 'nori::norivideo2.5',
        type: 'video',
        displayName: 'Seedance 2.5',
        targetModelKey: 'bopbop::seedance2.5',
        enabled: true,
        sortOrder: 1,
      }]
      await expect(handleCanvasVideoOperationTask(buildVideoEditOpJob({
        startMs: 0,
        endMs: 5_000,
        prompt: 'edit',
        references: [{ id: 'ref-1', title: '图1', type: 'image', materialId: 'mat-ref-1' }],
      }))).rejects.toThrow(/BOPBOP_VIDEO_EDIT_NON_VIDEO_REFERENCES_FORBIDDEN/)

      expect(videoOperationsMock.trimCanvasVideo).not.toHaveBeenCalled()
    })
  })

  describe('batch-workflow executor helpers & S5 submission for bopbop', () => {
    it('resolves capability summaries & S3/S5 mode clamping for bopbop image and video models', () => {
      const caps25 = resolveVideoCapabilitiesSummary('bopbop::seedance2.5')
      expect(caps25.supportsFirstLastFrame).toBe(false)
      expect(caps25.supportsFirstFrame).toBe(false)
      expect(caps25.supportsAdaptiveAspectRatio).toBe(false)
      expect(caps25.supportsGenerateAudio).toBe(false)
      expect(caps25.durationRange).toMatchObject({ min: 4, max: 30 })

      const caps20 = resolveVideoCapabilitiesSummary('bopbop::seedance2.0')
      expect(caps20.supportsFirstFrame).toBe(false)
      expect(caps20.supportsAdaptiveAspectRatio).toBe(true)
      expect(caps20.supportsGenerateAudio).toBe(false)
      expect(caps20.durationRange).toMatchObject({ min: 4, max: 15 })

      const gpt25Caps = resolveBuiltinCapabilitiesByModelKey('image', 'bopbop::gpt-image-2.5')
      expect(resolveImageGenerationOptionsForCapabilities({
        modelKey: 'bopbop::gpt-image-2.5',
        capabilities: gpt25Caps,
        preferredResolution: '2K',
        aspectRatio: '21:9',
      })).toEqual({
        aspectRatio: '16:9',
        resolution: '1K',
      })

      const sunburstCaps = resolveBuiltinCapabilitiesByModelKey('image', 'bopbop::gpt-image-2.5-sunburst')
      expect(resolveImageGenerationOptionsForCapabilities({
        modelKey: 'bopbop::gpt-image-2.5-sunburst',
        capabilities: sunburstCaps,
        preferredResolution: '4K',
        aspectRatio: '16:9',
      })).toEqual({
        aspectRatio: '16:9',
        resolution: '4K',
      })

      expect(resolveShotVideoInputMode({
        requested: 'image',
        supportsFirstLastFrame: false,
        supportsFirstFrame: false,
        imageCount: 1,
        videoCount: 0,
        audioCount: 0,
      })).toBe('text')

      const hwCaps = resolveVideoCapabilitiesSummary('bopbop::happywan')
      expect(hwCaps.supportsFirstLastFrame).toBe(false)
      expect(hwCaps.supportsFirstFrame).toBe(false)
      expect(hwCaps.supportsAdaptiveAspectRatio).toBe(false)
      expect(hwCaps.supportsGenerateAudio).toBe(false)
      expect(hwCaps.durationRange).toMatchObject({ min: 4, max: 45 })
      expect(hwCaps.resolutionOptions).toEqual(['480p', '720p', '1080p'])
      expect(hwCaps.maxImages).toBe(50)
      expect(hwCaps.maxVideos).toBe(10)
      expect(hwCaps.maxAudios).toBe(10)

      for (const nvModel of ['bopbop::happywan-nv', 'bopbop::happywan-fixed-nv'] as const) {
        const nvCaps = resolveVideoCapabilitiesSummary(nvModel)
        expect(nvCaps.supportsFirstLastFrame).toBe(false)
        expect(nvCaps.supportsFirstFrame).toBe(false)
        expect(nvCaps.supportsAdaptiveAspectRatio).toBe(false)
        expect(nvCaps.supportsGenerateAudio).toBe(false)
        expect(nvCaps.durationRange).toMatchObject({ min: 4, max: 45 })
        expect(nvCaps.maxVideos).toBe(0)
      }
    })

    it('keeps 1080p when video refs exist on bopbop::happywan, downgrades Seedance 2.5, and strips video refs on happywan-nv/fixed-nv', () => {
      const matById = new Map([
        ['mat-vid-1', {
          id: 'mat-vid-1',
          type: 'video',
          title: '动作参考',
          metadata: { durationSeconds: 5 },
          storageKey: 'videos/ref.mp4',
          resultUrl: null,
        }],
      ])
      const shot = {
        shotId: 'shot_hw_1',
        shotIndex: 1,
        sceneIndex: 1,
        title: '长镜头',
        shotType: '全景',
        cameraMovement: '推进',
        visualDescription: '主角穿过雨夜长廊',
        videoPrompt: '主角穿过雨夜长廊',
        durationSec: 45,
        inputMode: 'text' as const,
        referencedAssetIds: [],
        referencedAssetNames: [],
        negativeConstraints: '',
      }

      const happywanPlan = buildStage5ShotSubmissionPlan({
        shot,
        s3Items: [],
        matById,
        videoCaps: resolveVideoCapabilitiesSummary('bopbop::happywan'),
        defaultInputMode: 'text',
        generateAudio: false,
        itemReferenceMaterialIds: ['mat-vid-1'],
        videoModelKey: 'bopbop::happywan',
        aspectRatio: '16:9',
        resolution: '1080p',
      })
      expect(happywanPlan.shotResolution).toBe('1080p')
      expect(happywanPlan.shotDuration).toBe(45)
      expect(happywanPlan.finalVideoEntries).toHaveLength(1)

      const seedancePlan = buildStage5ShotSubmissionPlan({
        shot,
        s3Items: [],
        matById,
        videoCaps: resolveVideoCapabilitiesSummary('bopbop::seedance2.5'),
        defaultInputMode: 'text',
        generateAudio: false,
        itemReferenceMaterialIds: ['mat-vid-1'],
        videoModelKey: 'bopbop::seedance2.5',
        aspectRatio: '16:9',
        resolution: '1080p',
      })
      expect(seedancePlan.shotResolution).toBe('720p')
      expect(seedancePlan.shotDuration).toBe(30)
      expect(seedancePlan.finalVideoEntries).toHaveLength(1)

      for (const nvModel of ['bopbop::happywan-nv', 'bopbop::happywan-fixed-nv'] as const) {
        const nvPlan = buildStage5ShotSubmissionPlan({
          shot,
          s3Items: [],
          matById,
          videoCaps: resolveVideoCapabilitiesSummary(nvModel),
          defaultInputMode: 'text',
          generateAudio: false,
          itemReferenceMaterialIds: ['mat-vid-1'],
          videoModelKey: nvModel,
          aspectRatio: '16:9',
          resolution: '1080p',
        })
        expect(nvPlan.finalVideoEntries).toHaveLength(0)
        expect(nvPlan.shotResolution).toBe('1080p')
        expect(nvPlan.shotDuration).toBe(45)
      }
    })

    it('submits S5 video task for bopbop::seedance2.5 with inputMode=text, non-adaptive ratio, and omitted generateAudio', async () => {
      prismaMock.frameosMaterial.findMany.mockResolvedValue([
        {
          id: 'mat-char-1',
          type: 'image',
          title: '女主小夏',
          storageKey: 'assets/xiaoxia.png',
          resultUrl: null,
          metadata: { assetCategory: 'character' },
        },
      ])

      const modelConfig = {
        ...DEFAULT_WORKFLOW_MODEL_CONFIG,
        videoModelKey: 'bopbop::seedance2.5',
        videoAspectRatio: 'adaptive' as const,
        videoResolution: '720p',
        videoGenerateAudio: true,
        videoInputMode: 'image' as const,
      }

      const stageOutputs = {
        asset_extraction: {
          items: [
            {
              id: 'asset-xiaoxia',
              kind: 'character',
              name: '小夏',
              aliases: [],
              description: '年轻女主',
              imagePrompt: '少女定妆',
              aspectRatio: '3:4',
              status: 'ready',
              imageUrl: null,
              storageKey: 'assets/xiaoxia.png',
              materialId: 'mat-char-1',
              versions: [],
              selectedVersionIndex: 0,
            },
          ],
          readyCount: 1,
          totalCount: 1,
          pendingCount: 0,
          failedCount: 0,
        },
        storyboard: {
          aspectRatio: '9:16',
          videoModelKey: 'bopbop::seedance2.5',
          supportsFirstLastFrame: false,
          allowedDurations: [5, 8],
          shots: [
            {
              shotId: 'shot_1',
              shotIndex: 1,
              title: '开场特写',
              visualDescription: '小夏在清晨雨中回头',
              videoPrompt: '@小夏 在清晨细雨中微笑回头',
              durationSec: 5,
              inputMode: 'image',
              referencedAssetIds: ['asset-xiaoxia'],
              referencedAssetNames: ['小夏'],
            },
          ],
        },
      }
      const itemRow = {
        id: 'item-1',
        batchRunId: 'run-1',
        index: 0,
        itemIndex: 0,
        revision: 0,
        title: '第一集',
        status: 'running',
        currentStage: 'video_gen',
        errorMessage: null,
        executionKey: null,
        executionRevision: 1,
        inputPayload: { aspectRatio: '9:16', sourceScript: '测试剧本' },
        stageStates: {
          script_analysis: { status: 'done', locked: true, updatedAt: '', error: null },
          script_rewrite: { status: 'done', locked: true, updatedAt: '', error: null },
          asset_extraction: { status: 'done', locked: true, updatedAt: '', error: null },
          storyboard: { status: 'done', locked: true, updatedAt: '', error: null },
          video_gen: { status: 'pending', locked: false, updatedAt: '', error: null },
        },
        stageOutputs,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
      const templateSnapshot = {
        modelConfig,
        stages: [
          {
            stage: 'video_gen' as const,
            label: '视频生成',
            skillSlug: '',
            gateMode: 'auto' as const,
            enabled: true,
            options: {},
          },
        ],
      }
      let activeItemRow = {
        ...itemRow,
      }
      const buildRunRow = () => ({
        id: 'run-1',
        userId: 'user-1',
        createdById: 'user-1',
        workId: null,
        workspaceOwnerId: 'user-1',
        projectId: 'project-1',
        templateId: 'tpl-1',
        title: '批量测试',
        track: 'story_to_video',
        runMode: 'auto',
        executionMode: 'auto',
        status: 'running',
        totalItems: 1,
        completedItems: 0,
        failedItems: 0,
        modelConfig,
        templateSnapshot,
        items: [activeItemRow],
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      prismaMock.batchRun.findFirst.mockImplementation(async () => buildRunRow())
      prismaMock.batchRun.findUnique.mockImplementation(async () => buildRunRow())
      prismaMock.batchRun.update.mockImplementation(async () => buildRunRow())
      prismaMock.batchItem.findFirst.mockImplementation(async () => activeItemRow)
      prismaMock.batchItem.findUnique.mockImplementation(async () => activeItemRow)
      prismaMock.batchItem.updateMany.mockImplementation(async (args?: { data?: Record<string, unknown> }) => {
        if (args?.data) {
          const { revision: revPatch, ...rest } = args.data
          const nextRev =
            revPatch && typeof revPatch === 'object' && 'increment' in (revPatch as Record<string, unknown>)
              ? (activeItemRow.revision ?? 0) + Number((revPatch as { increment?: number }).increment || 1)
              : typeof revPatch === 'number'
                ? revPatch
                : activeItemRow.revision + 1
          activeItemRow = { ...activeItemRow, ...rest, revision: nextRev } as typeof itemRow
        }
        return { count: 1 }
      })

      const result = await runBatchItemStage({
        workspaceOwnerId: 'user-1',
        actorId: 'user-1',
        batchRunId: 'run-1',
        itemId: 'item-1',
        stage: 'video_gen',
        locale: 'zh',
      })

      expect(result.outcome).toBe('running')
      expect(result.item.stageOutputs.video_gen?.generateAudio).toBe(false)
      expect(result.item.stageOutputs.video_gen?.aspectRatio).toBe('9:16')
      expect(submitMock.submitTask).toHaveBeenCalledTimes(1)
      const submittedPayload = submitMock.submitTask.mock.calls[0][0].payload
      expect(submittedPayload.inputMode).toBe('text')
      expect(submittedPayload.aspectRatio).toBe('9:16')
      expect('generateAudio' in submittedPayload).toBe(false)
      const genOpts = submittedPayload.generationOptions as Record<string, unknown>
      expect('generateAudio' in genOpts).toBe(false)
      expect(genOpts.aspectRatio).toBe('9:16')
    })
  })
})
