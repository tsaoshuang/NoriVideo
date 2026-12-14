import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Job } from 'bullmq'
import { TASK_TYPE, type TaskJobData } from '@/lib/task/types'
import type { PlatformServiceConfigResponse } from '@/lib/platform-services/config'
import type { PlatformModelRouteEntry } from '@/lib/service-config'
import { resolveModelKeyForViewer, type ModelViewerContext } from '@/lib/platform-services/model-selection'
import { buildMockRequest } from '../../helpers/request'

const testState = vi.hoisted(() => ({
  userId: 'customer-1',
  routes: [] as PlatformModelRouteEntry[],
  capabilityDefaults: {} as Record<string, Record<string, unknown>>,
  capabilityOverrides: {} as Record<string, Record<string, unknown>>,
  submittedTasks: [] as Array<Record<string, unknown>>,
}))

const prismaMock = vi.hoisted(() => ({
  project: {
    findMany: vi.fn(async () => [{ id: 'project-1', name: 'Project 1', workId: 'work-1' }]),
  },
  user: {
    findMany: vi.fn(async () => [{ id: testState.userId }]),
  },
  userPreference: {
    findUnique: vi.fn(async () => ({
      videoModel: 'nori::norivideo2.5',
      capabilityDefaults: JSON.stringify(testState.capabilityDefaults),
    })),
  },
  novelPromotionProject: {
    findUnique: vi.fn(async () => ({
      videoModel: 'nori::norivideo2.5',
      videoRatio: '16:9',
      capabilityOverrides: JSON.stringify(testState.capabilityOverrides),
    })),
  },
  novelPromotionEpisode: {
    findFirst: vi.fn(async () => ({ id: 'episode-1' })),
  },
  novelPromotionPanel: {
    findFirst: vi.fn(async () => ({
      id: 'panel-1',
      storyboard: { episodeId: 'episode-1' },
      duration: 5,
      description: '主角走进雨夜街角',
      videoPrompt: '主角缓慢走向镜头',
      firstLastFramePrompt: null,
      srtSegment: null,
      shotType: '中景',
      cameraMove: '推进',
    })),
    findMany: vi.fn(async () => []),
  },
  frameosMaterial: {
    findFirst: vi.fn(async () => null),
    findMany: vi.fn(async () => []),
  },
  frameosToolboxAsset: {
    create: vi.fn(async () => ({ id: 'asset-video-1', status: 'pending' })),
    findFirst: vi.fn(async () => ({
      id: 'asset-video-1',
      userId: testState.userId,
      projectId: 'project-1',
      type: 'video',
      bizType: 'video_generation',
      params: {},
    })),
    findUnique: vi.fn(async () => null),
    update: vi.fn(async () => ({ id: 'asset-video-1' })),
    updateMany: vi.fn(async () => ({ count: 1 })),
    upsert: vi.fn(async () => ({ id: 'asset-video-1', status: 'pending' })),
  },
  task: {
    findFirst: vi.fn(async () => null),
    findUnique: vi.fn(async () => null),
  },
  canvasNode: {
    findFirst: vi.fn(async () => null),
    updateMany: vi.fn(async () => ({ count: 1 })),
  },
}))

const submitTaskMock = vi.hoisted(() =>
  vi.fn(async (input: Record<string, unknown>) => {
    testState.submittedTasks.push(input)
    return { taskId: `task-${testState.submittedTasks.length}`, async: true as const }
  }),
)

const generateVideoMock = vi.hoisted(() =>
  vi.fn(async (
    _userId: string,
    _modelId: string,
    _imageUrl: string,
    _options?: Record<string, unknown>,
  ) => ({
    success: true,
    async: false,
    videoUrl: 'https://cdn.example/generated.mp4',
  })),
)

const getProviderConfigMock = vi.hoisted(() =>
  vi.fn(async () => ({
    id: 'kuaizi',
    name: 'Kuaizi',
    apiKey: 'kuaizi-test-key',
    baseUrl: 'https://aiopenapi.kuaizi.cn',
  })),
)

function buildPlatformConfig(): PlatformServiceConfigResponse {
  return {
    sourceFile: 'memory://video-default-audio-test',
    updatedAt: null,
    providers: [
      { id: 'kuaizi', name: 'Kuaizi', baseUrl: 'https://aiopenapi.kuaizi.cn', hasApiKey: true },
      { id: 'bopbop', name: 'BopBop', baseUrl: 'https://bopbop.tv', hasApiKey: true },
      { id: 'custom-vendor', name: 'CustomVendor', baseUrl: 'https://custom.example', hasApiKey: true },
    ],
    models: [
      { modelKey: 'kuaizi::doubao-seedance-2-5-260628', name: 'Seedance 2.5', type: 'video', provider: 'kuaizi', modelId: 'doubao-seedance-2-5-260628' },
      { modelKey: 'kuaizi::kling-v3-omni', name: 'Kling V3 Omni', type: 'video', provider: 'kuaizi', modelId: 'kling-v3-omni' },
      { modelKey: 'kuaizi::happyhorse-1.0-t2v', name: 'HappyHorse T2V', type: 'video', provider: 'kuaizi', modelId: 'happyhorse-1.0-t2v' },
      { modelKey: 'bopbop::seedance2.5', name: 'BopBop Seedance 2.5', type: 'video', provider: 'bopbop', modelId: 'seedance2.5' },
      { modelKey: 'custom-vendor::studio-video-v1', name: 'Custom Studio Video', type: 'video', provider: 'custom-vendor', modelId: 'studio-video-v1' },
    ],
    defaultModels: {
      analysisModel: '',
      characterModel: '',
      locationModel: '',
      storyboardModel: '',
      editModel: '',
      videoModel: 'nori::norivideo2.5',
      audioModel: '',
      lipSyncModel: '',
    },
    catalogRoutes: testState.routes,
    customerRouteOverrides: {},
    businessModels: [],
    modelRouting: {} as PlatformServiceConfigResponse['modelRouting'],
    modelEnabled: {},
    internalModelViewUserIds: ['internal-1'],
    customerVisibleModels: {},
    customerModelOverrides: {},
    customerModelRoutingOverrides: {},
    agentModels: {},
    canvasAgentModelCatalog: { defaultModelKey: '', models: [] },
    storage: {
      type: 'tos',
      endpoint: '',
      publicEndpoint: '',
      cdnDomain: '',
      cdnAuthType: 'none',
      region: 'cn-beijing',
      bucket: '',
      forcePathStyle: false,
      hasAccessKey: false,
      hasSecretKey: false,
      hasCdnAuthKey: false,
    },
  }
}

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/api-auth', () => ({
  isErrorResponse: (value: unknown) => value instanceof Response,
  requireUserAuth: vi.fn(async () => ({
    session: { user: { id: testState.userId, name: 'Tester', role: 'user' } },
  })),
  requireProjectAuthLight: vi.fn(async () => ({
    session: { user: { id: testState.userId, name: 'Tester', role: 'user' } },
  })),
}))
vi.mock('@/lib/platform-services/config', () => ({
  getPlatformServiceConfigResponse: vi.fn(() => buildPlatformConfig()),
}))
vi.mock('@/lib/platform-services/health', () => ({
  getLatestServiceHealth: vi.fn(async () => []),
}))
vi.mock('@/lib/service-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/service-config')>()),
  getServiceLlmConfig: vi.fn(() => ({ catalogRoutes: testState.routes })),
}))
vi.mock('@/lib/api-config', () => ({
  getProviderConfig: getProviderConfigMock,
  getProviderKey: vi.fn((provider: string) => provider.split(':')[0]),
  resolveModelSelection: vi.fn(async (_userId: string, modelKey: string, type: 'video', viewer?: ModelViewerContext) => {
    const resolved = resolveModelKeyForViewer(buildPlatformConfig(), modelKey, type, viewer)
    if (!resolved.allowed) throw new Error(resolved.reason)
    return { modelKey: resolved.runtimeModelKey, provider: resolved.runtimeModelKey.split('::')[0] }
  }),
}))
vi.mock('@/lib/task/submitter', () => ({ submitTask: submitTaskMock }))
vi.mock('@/lib/task/resolve-locale', () => ({ resolveRequiredTaskLocale: vi.fn(() => 'zh') }))
vi.mock('@/lib/task/has-output', () => ({ hasPanelVideoOutput: vi.fn(async () => false) }))
vi.mock('@/lib/task/service', () => ({
  cancelTask: vi.fn(async () => undefined),
  isTaskActive: vi.fn(async () => true),
  trySetTaskExternalId: vi.fn(async () => true),
}))
vi.mock('@/lib/payments/entitlements', () => ({
  assertWorkspaceBatchSizeAllowed: vi.fn(async () => undefined),
}))
vi.mock('@/lib/frameos/workspace-actor', () => ({
  resolveWorkspaceActorScope: vi.fn(async () => ({
    actorId: testState.userId,
    workspaceUserIds: [testState.userId],
    readableProjectIds: ['project-1'],
  })),
}))
vi.mock('@/lib/frameos/material-ownership', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/frameos/material-ownership')>()),
  ownedMaterialScope: vi.fn(() => ({ projectId: 'project-1' })),
}))
vi.mock('@/lib/frameos/reference-media-duration', () => ({
  ensureFrameosReferenceMediaDurations: vi.fn(async <T>(rows: T[]) => rows),
}))
vi.mock('@/lib/canvas/toolbox-node-binding', () => ({
  bindCanvasToolboxTaskToNode: vi.fn(async () => true),
  projectCanvasToolboxSubmissionFailure: vi.fn(async () => undefined),
  projectCanvasToolboxTaskTerminal: vi.fn(async () => undefined),
}))
vi.mock('@/lib/frameos/material-service', () => ({
  registerFrameosMaterial: vi.fn(async () => ({ id: 'mat-video-1' })),
}))
vi.mock('@/lib/media/kuaizi-seedance-image', () => ({
  prepareKuaiziSeedanceImage: vi.fn(async (url: string) => url),
}))
vi.mock('@/lib/media/outbound-image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/media/outbound-image')>()),
  normalizeReferenceImagesForGeneration: vi.fn(async (urls: string[]) => urls),
  normalizeToPublicImageUrlForGeneration: vi.fn(async (url: string) => url),
  normalizeToOriginalMediaUrl: vi.fn(async (url: string) => url),
}))
vi.mock('@/lib/audio/provider', () => ({
  resolveAudioGenerationAvailability: vi.fn(async () => ({ available: false, modes: [] })),
}))
vi.mock('@/lib/model3d/frameos-3d-provider', () => ({
  FRAMEOS_3D_MODEL_KEY: 'frameos3d::frameos-3d-v1',
  getFrameos3DModelAvailability: vi.fn(() => ({
    modelKey: 'frameos3d::frameos-3d-v1',
    name: '3D',
    available: false,
    unavailableReason: 'not configured',
  })),
}))
vi.mock('@/lib/volcengine/video-understanding', () => ({
  getArkVideoUnderstandingConfig: vi.fn(() => ({ configured: false, model: '' })),
}))
vi.mock('@/lib/generator-api', () => ({
  generateImage: vi.fn(),
  generateVideo: generateVideoMock,
}))
vi.mock('@/lib/storage', () => ({
  getSignedUrl: vi.fn((value: string) => value),
  toFetchableUrl: vi.fn((value: string) => value),
  getObjectBuffer: vi.fn(),
  uploadObject: vi.fn(),
}))
vi.mock('@/lib/media-process', () => ({
  processMediaResult: vi.fn(async () => 'video/uploaded.mp4'),
}))
vi.mock('@/lib/workers/shared', () => ({
  reportTaskProgress: vi.fn(async () => undefined),
}))
vi.mock('@/lib/novel-promotion/seedance-asset-ownership', () => ({
  assertSeedanceAssetOwnership: vi.fn(async () => undefined),
}))
vi.mock('@/lib/workers/video-poster-warmup', () => ({
  warmVideoPoster: vi.fn(async () => null),
}))

import { calcVideo } from '@/lib/billing/cost'
import { resolveGenerationOptionsForModel } from '@/lib/model-capabilities/lookup'
import { generateKuaiziVideo } from '@/lib/providers/kuaizi/video'
import { resolveVideoSourceFromGeneration } from '@/lib/workers/utils'
import { handleToolboxVideoTask } from '@/lib/workers/handlers/toolbox-video-task-handler'
import { GET as getGenerationConfig } from '@/app/api/frameos/generation-config/route'
import { POST as postToolboxGenerate } from '@/app/api/frameos/toolbox/generate/route'
import { POST as postGenerateVideo } from '@/app/api/novel-promotion/[projectId]/generate-video/route'

const KUAIZI_DEFAULT_ROUTES: PlatformModelRouteEntry[] = [
  {
    key: 'nori::norivideo2.5',
    type: 'video',
    displayName: 'Seedance 2.5',
    targetModelKey: 'kuaizi::doubao-seedance-2-5-260628',
    enabled: true,
    isDefault: true,
    sortOrder: 1,
  },
  {
    key: 'nori::kling-v3',
    type: 'video',
    displayName: 'Kling V3 Omni',
    targetModelKey: 'kuaizi::kling-v3-omni',
    enabled: true,
    sortOrder: 2,
  },
  {
    key: 'nori::happyhorse',
    type: 'video',
    displayName: 'HappyHorse',
    targetModelKey: 'kuaizi::happyhorse-1.0-t2v',
    enabled: true,
    sortOrder: 3,
  },
  {
    key: 'nori::custom-studio',
    type: 'video',
    displayName: 'Custom Studio',
    targetModelKey: 'custom-vendor::studio-video-v1',
    enabled: true,
    sortOrder: 4,
  },
]

function buildWorkerJob(payload: Record<string, unknown> = {}): Job<TaskJobData> {
  return {
    data: {
      taskId: 'task-worker-1',
      type: TASK_TYPE.TOOLBOX_VIDEO,
      locale: 'zh',
      projectId: 'project-1',
      episodeId: 'episode-1',
      targetType: 'FrameosToolboxAsset',
      targetId: 'asset-video-1',
      payload,
      userId: testState.userId,
    },
  } as unknown as Job<TaskJobData>
}

describe('video generation default-audio-ON enforcement', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    testState.userId = 'customer-1'
    testState.routes = [...KUAIZI_DEFAULT_ROUTES]
    testState.capabilityDefaults = {}
    testState.capabilityOverrides = {}
    testState.submittedTasks = []
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('defaults generate_audio=true for Kuaizi Kling and Seedance when omitted while preserving explicit false', async () => {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => (
      url.includes('/kling/') || url.includes('/happyhorse/')
        ? new Response(JSON.stringify({ code: 0, data: { task_id: 'kz-task-1' } }), { status: 200 })
        : new Response(JSON.stringify({ id: 'kz-seedance-1' }), { status: 200 })
    ))
    vi.stubGlobal('fetch', fetchMock)

    await generateKuaiziVideo({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'kling audio default',
      options: { provider: 'kuaizi', modelId: 'kling-v3-omni', modelKey: 'kuaizi::kling-v3-omni', duration: 5 },
    })
    await generateKuaiziVideo({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'seedance audio default',
      options: { provider: 'kuaizi', modelId: 'doubao-seedance-2-5-260628', modelKey: 'kuaizi::doubao-seedance-2-5-260628', resolution: '720p', duration: 5 },
    })
    await generateKuaiziVideo({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'seedance muted explicitly',
      options: { provider: 'kuaizi', modelId: 'doubao-seedance-2-5-260628', modelKey: 'kuaizi::doubao-seedance-2-5-260628', resolution: '720p', duration: 5, generateAudio: false },
    })
    await generateKuaiziVideo({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'happyhorse silent model',
      options: { provider: 'kuaizi', modelId: 'happyhorse-1.0-t2v', modelKey: 'kuaizi::happyhorse-1.0-t2v', resolution: '720p' },
    })

    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({ generate_audio: true })
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toMatchObject({ generate_audio: true })
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toMatchObject({ generate_audio: false })
    expect(JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body))).not.toHaveProperty('generate_audio')
  })

  it('auto-fills generateAudio=true in resolveGenerationOptionsForModel even when requireAllFields=false or generateAudioOptions is omitted', () => {
    const withReversedOptions = resolveGenerationOptionsForModel({
      modelType: 'video',
      modelKey: 'vidu::viduq2-pro',
      capabilities: {
        video: {
          generationModeOptions: ['normal', 'firstlastframe'],
          generateAudioOptions: [false, true],
          durationOptions: [5, 10],
          resolutionOptions: ['720p', '1080p'],
          supportGenerateAudio: true,
        },
      },
      requireAllFields: false,
    })
    expect(withReversedOptions.issues).toEqual([])
    expect(withReversedOptions.options.generateAudio).toBe(true)

    const supportFlagOnly = resolveGenerationOptionsForModel({
      modelType: 'video',
      modelKey: 'custom::audio-video',
      capabilities: {
        video: {
          durationOptions: [5],
          supportGenerateAudio: true,
        },
      },
      requireAllFields: false,
    })
    expect(supportFlagOnly.issues).toEqual([])
    expect(supportFlagOnly.options.generateAudio).toBe(true)

    const explicitMute = resolveGenerationOptionsForModel({
      modelType: 'video',
      modelKey: 'vidu::viduq2-pro',
      capabilities: {
        video: {
          generateAudioOptions: [false, true],
          supportGenerateAudio: true,
        },
      },
      runtimeSelections: { generateAudio: false },
      requireAllFields: false,
    })
    expect(explicitMute.issues).toEqual([])
    expect(explicitMute.options.generateAudio).toBe(false)

    const unsupported = resolveGenerationOptionsForModel({
      modelType: 'video',
      modelKey: 'bopbop::seedance2.5',
      capabilities: {
        video: {
          generationModeOptions: ['normal'],
          durationOptions: [4, 5],
          resolutionOptions: ['720p'],
          supportGenerateAudio: false,
        },
      },
      requireAllFields: false,
    })
    expect(unsupported.issues).toEqual([])
    expect(unsupported.options).not.toHaveProperty('generateAudio')
  })

  it('prices Vidu models at audio-enabled tier by default when generateAudio is omitted', () => {
    expect(calcVideo('vidu::viduq2-pro', '540p', 1, { resolution: '540p', duration: 1 })).toBeCloseTo(0.71875, 8)
    expect(calcVideo('vidu::viduq2-pro', '540p', 1, { resolution: '540p', duration: 1, generateAudio: false })).toBeCloseTo(0.25, 8)
    expect(calcVideo('vidu::viduq2-pro-fast', '720p', 1, { resolution: '720p', duration: 1 })).toBeCloseTo(0.71875, 8)
    expect(calcVideo('vidu::viduq2-turbo', '540p', 1, { resolution: '540p', duration: 1 })).toBeCloseTo(0.65625, 8)
  })

  it('defaults generateAudio=true in resolveVideoSourceFromGeneration and handleToolboxVideoTask while blocking bopbop', async () => {
    await resolveVideoSourceFromGeneration(buildWorkerJob(), {
      userId: 'customer-1',
      modelId: 'nori::norivideo2.5',
      imageUrl: '',
      options: { prompt: '雨夜镜头', resolution: '720p', duration: 5 },
    })
    expect(generateVideoMock).toHaveBeenLastCalledWith(
      'customer-1',
      'nori::norivideo2.5',
      '',
      expect.objectContaining({ generateAudio: true }),
    )

    await handleToolboxVideoTask(buildWorkerJob({
      prompt: '工具箱省略声音开关',
      videoModel: 'nori::norivideo2.5',
      inputMode: 'text',
      resolution: '720p',
      duration: 5,
      aspectRatio: '16:9',
    }))
    expect(generateVideoMock).toHaveBeenLastCalledWith(
      'customer-1',
      'nori::norivideo2.5',
      '',
      expect.objectContaining({ generateAudio: true }),
    )

    testState.routes = [{
      key: 'nori::norivideo2.5',
      type: 'video',
      displayName: 'Seedance 2.5',
      targetModelKey: 'bopbop::seedance2.5',
      enabled: true,
      isDefault: true,
      sortOrder: 1,
    }]
    await resolveVideoSourceFromGeneration(buildWorkerJob(), {
      userId: 'customer-1',
      modelId: 'nori::norivideo2.5',
      imageUrl: '',
      options: { prompt: 'bopbop routed test', resolution: '720p', duration: 5 },
    })
    const bopbopOpts = generateVideoMock.mock.calls.at(-1)?.[3]
    expect(bopbopOpts).toBeDefined()
    expect(bopbopOpts).not.toHaveProperty('generateAudio')
  })

  it('defaults generateAudio=true on /api/frameos/toolbox/generate and /api/novel-promotion/[projectId]/generate-video while omitting for bopbop', async () => {
    const toolboxRes = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        type: 'video',
        title: '默认开启声音',
        prompt: '雨夜霓虹街道',
        modelKey: 'nori::norivideo2.5',
        inputMode: 'text',
        options: { resolution: '720p', duration: 5, aspectRatio: '16:9' },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(toolboxRes.status).toBe(200)
    expect(testState.submittedTasks.at(-1)?.payload).toMatchObject({
      generateAudio: true,
      generationOptions: expect.objectContaining({ generateAudio: true }),
    })

    const toolboxMutedRes = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        type: 'video',
        title: '显式关闭声音',
        prompt: '雨夜霓虹街道',
        modelKey: 'nori::norivideo2.5',
        inputMode: 'text',
        options: { resolution: '720p', duration: 5, aspectRatio: '16:9', generateAudio: false },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(toolboxMutedRes.status).toBe(200)
    expect(testState.submittedTasks.at(-1)?.payload).toMatchObject({
      generateAudio: false,
      generationOptions: expect.objectContaining({ generateAudio: false }),
    })

    const panelRes = await postGenerateVideo(buildMockRequest({
      method: 'POST',
      path: '/api/novel-promotion/project-1/generate-video',
      body: {
        locale: 'zh',
        storyboardId: 'storyboard-1',
        panelIndex: 0,
        videoModel: 'nori::norivideo2.5',
        generationOptions: { resolution: '720p' },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(panelRes.status).toBe(200)
    expect(testState.submittedTasks.at(-1)?.payload).toMatchObject({
      generationOptions: expect.objectContaining({ generateAudio: true }),
    })

    testState.routes = [{
      key: 'nori::norivideo2.5',
      type: 'video',
      displayName: 'Seedance 2.5',
      targetModelKey: 'bopbop::seedance2.5',
      enabled: true,
      isDefault: true,
      sortOrder: 1,
    }]
    const bopbopPanelRes = await postGenerateVideo(buildMockRequest({
      method: 'POST',
      path: '/api/novel-promotion/project-1/generate-video',
      body: {
        locale: 'zh',
        storyboardId: 'storyboard-1',
        panelIndex: 0,
        videoModel: 'nori::norivideo2.5',
        generationOptions: { resolution: '720p' },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(bopbopPanelRes.status).toBe(200)
    const bopbopGenOpts = (testState.submittedTasks.at(-1)?.payload as Record<string, unknown>)?.generationOptions as Record<string, unknown>
    expect(bopbopGenOpts).not.toHaveProperty('generateAudio')
  })

  it('reports supportGenerateAudio accurately in /api/frameos/generation-config for cataloged audio, cataloged silent, and custom video models', async () => {
    const res = await getGenerationConfig(
      buildMockRequest({ method: 'GET', path: '/api/frameos/generation-config' }),
      { params: Promise.resolve({}) },
    )
    expect(res.status).toBe(200)
    const body = await res.json() as { videoModels: Array<{ modelKey: string; supportGenerateAudio: boolean }> }
    const byKey = new Map(body.videoModels.map((item) => [item.modelKey, item.supportGenerateAudio]))

    expect(byKey.get('nori::norivideo2.5')).toBe(true)
    expect(byKey.get('nori::kling-v3')).toBe(true)
    expect(byKey.get('nori::happyhorse')).toBe(false)
    expect(byKey.get('nori::custom-studio')).toBe(true)
  })
})
