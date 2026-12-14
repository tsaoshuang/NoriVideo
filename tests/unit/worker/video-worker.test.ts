import type { Job } from 'bullmq'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TASK_TYPE, type TaskJobData } from '@/lib/task/types'

type WorkerProcessor = (job: Job<TaskJobData>) => Promise<unknown>

type PanelRow = {
  id: string
  videoUrl: string | null
  imageUrl: string | null
  imageMediaId: string | null
  videoPrompt: string | null
  description: string | null
  firstLastFramePrompt: string | null
  srtSegment?: string | null
  shotType?: string | null
  cameraMove?: string | null
  actingNotes?: string | null
  characters?: string | null
  location?: string | null
  props?: string | null
  duration: number | null
}

const workerState = vi.hoisted(() => ({
  processor: null as WorkerProcessor | null,
}))

const reportTaskProgressMock = vi.hoisted(() => vi.fn(async () => undefined))
const withTaskLifecycleMock = vi.hoisted(() =>
  vi.fn(async (job: Job<TaskJobData>, handler: WorkerProcessor) => await handler(job)),
)

const utilsMock = vi.hoisted(() => ({
  assertTaskActive: vi.fn(async () => undefined),
  getProjectModels: vi.fn<(...args: unknown[]) => Promise<{ videoRatio: string; videoResolution?: string }>>(
    async () => ({ videoRatio: '16:9' }),
  ),
  resolveLipSyncVideoSource: vi.fn(async () => 'https://provider.example/lipsync.mp4'),
  resolveVideoSourceFromGeneration: vi.fn<(...args: unknown[]) => Promise<{ url: string; actualVideoTokens?: number; downloadHeaders?: Record<string, string> }>>(async () => ({ url: 'https://provider.example/video.mp4' })),
  toSignedUrlIfCos: vi.fn((url: string | null) => (url ? `https://signed.example/${url}` : null)),
  uploadVideoSourceToCos: vi.fn(async () => 'cos/lip-sync/video.mp4'),
  waitExternalResult: vi.fn(async () => ({ url: 'https://provider.example/fallback-video.mp4', actualVideoTokens: 88000 })),
}))
const arkApiMock = vi.hoisted(() => ({
  arkCreateVideoTask: vi.fn(async () => ({ id: 'ark-fallback-task-1' })),
}))
const configServiceMock = vi.hoisted(() => ({
  getUserWorkflowConcurrencyConfig: vi.fn(async () => ({
    analysis: 5,
    image: 5,
    video: 5,
  })),
}))
const concurrencyGateMock = vi.hoisted(() => ({
  withUserConcurrencyGate: vi.fn(async <T>(input: {
    run: () => Promise<T>
  }) => await input.run()),
}))
const frameosMaterialMock = vi.hoisted(() => ({
  registerFrameosMaterial: vi.fn(async () => ({ id: 'material-video-1' })),
}))
const canvasHandlerMock = vi.hoisted(() => ({
  handleCanvasVideoOperationTask: vi.fn(async () => ({ operation: 'video_superresolve' })),
}))

const prismaMock = vi.hoisted(() => ({
  novelPromotionPanel: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(async () => undefined),
  },
  novelPromotionVoiceLine: {
    findUnique: vi.fn(),
  },
  novelPromotionProject: {
    findUnique: vi.fn(),
  },
}))

vi.mock('bullmq', () => ({
  Queue: class {
    constructor(name: string) {
      void name
    }

    async add() {
      return { id: 'job-1' }
    }

    async getJob() {
      return null
    }
  },
  Worker: class {
    constructor(name: string, processor: WorkerProcessor) {
      void name
      workerState.processor = processor
    }
  },
}))

vi.mock('@/lib/redis', () => ({ queueRedis: {} }))
vi.mock('@/lib/workers/shared', () => ({
  reportTaskProgress: reportTaskProgressMock,
  withTaskLifecycle: withTaskLifecycleMock,
}))
vi.mock('@/lib/workers/utils', () => utilsMock)
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/frameos/material-service', () => frameosMaterialMock)
vi.mock('@/lib/workers/handlers/canvas-operation-task-handler', () => canvasHandlerMock)
vi.mock('@/lib/media/outbound-image', () => ({
  normalizeToBase64ForGeneration: vi.fn(async (input: string) => input),
}))
const mediaServiceMock = vi.hoisted(() => ({
  resolveMediaRef: vi.fn(async (mediaId: unknown, legacyValue: unknown) => {
    if (typeof mediaId === 'string' && mediaId) {
      return {
        id: mediaId,
        publicId: 'media-panel-image',
        url: '/m/media-panel-image',
        mimeType: 'image/png',
        sizeBytes: null,
        width: null,
        height: null,
        durationMs: null,
        sha256: null,
        updatedAt: null,
        storageKey: 'images/media-panel-image.png',
      }
    }
    if (typeof legacyValue === 'string' && legacyValue) {
      return {
        id: 'legacy-media',
        publicId: 'legacy-media',
        url: legacyValue,
        mimeType: 'image/png',
        sizeBytes: null,
        width: null,
        height: null,
        durationMs: null,
        sha256: null,
        updatedAt: null,
        storageKey: legacyValue,
      }
    }
    return null
  }),
  mediaUrlFromRef: vi.fn((ref: { url?: string } | null | undefined, fallback: string | null | undefined) => ref?.url || fallback || null),
}))
vi.mock('@/lib/media/service', () => mediaServiceMock)
vi.mock('@/lib/model-capabilities/lookup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/model-capabilities/lookup')>()
  return {
    ...actual,
    resolveBuiltinCapabilitiesByModelKey: vi.fn((type: 'llm' | 'image' | 'video' | 'audio' | 'lipsync', modelKey: string) => {
      if (typeof modelKey === 'string' && modelKey.startsWith('bopbop::')) {
        return actual.resolveBuiltinCapabilitiesByModelKey(type, modelKey)
      }
      return { video: { firstlastframe: true, supportGenerateAudio: true } }
    }),
  }
})
vi.mock('@/lib/service-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/service-config')>()),
  getServiceLlmConfig: vi.fn(() => ({ modelRouting: {
    'nori::seedance2.0-mini': 'kuaizi::doubao-seedance-2-0-mini-260615',
    'nori::norivideo2.5': 'kuaizi::doubao-seedance-2-5-260628',
  } })),
}))
vi.mock('@/lib/api-config', () => ({
  getProviderConfig: vi.fn(async () => ({ apiKey: 'api-key' })),
}))
vi.mock('@/lib/ark-api', () => arkApiMock)
vi.mock('@/lib/config-service', () => configServiceMock)
vi.mock('@/lib/workers/user-concurrency-gate', () => concurrencyGateMock)

function buildPanel(overrides?: Partial<PanelRow>): PanelRow {
  return {
    id: 'panel-1',
    videoUrl: 'cos/base-video.mp4',
    imageUrl: 'cos/panel-image.png',
    imageMediaId: null,
    videoPrompt: 'panel prompt',
    description: 'panel description',
    firstLastFramePrompt: null,
    actingNotes: null,
    characters: null,
    location: null,
    props: null,
    duration: 5,
    ...(overrides || {}),
  }
}

function buildJob(params: {
  type: TaskJobData['type']
  payload?: Record<string, unknown>
  targetType?: string
  targetId?: string
  userId?: string
}): Job<TaskJobData> {
  return {
    data: {
      taskId: 'task-1',
      type: params.type,
      locale: 'zh',
      projectId: 'project-1',
      episodeId: 'episode-1',
      targetType: params.targetType ?? 'NovelPromotionPanel',
      targetId: params.targetId ?? 'panel-1',
      payload: params.payload ?? {},
      userId: params.userId ?? 'user-1',
    },
  } as unknown as Job<TaskJobData>
}

describe('worker video processor behavior', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    workerState.processor = null

    prismaMock.novelPromotionPanel.findUnique.mockResolvedValue(buildPanel())
    prismaMock.novelPromotionPanel.findFirst.mockResolvedValue(buildPanel())
    prismaMock.novelPromotionVoiceLine.findUnique.mockResolvedValue({
      id: 'line-1',
      audioUrl: 'cos/line-1.mp3',
      audioDuration: 1200,
    })
    prismaMock.novelPromotionProject.findUnique.mockResolvedValue(null)

    const mod = await import('@/lib/workers/video.worker')
    mod.createVideoWorker()
  })

  it('VIDEO_PANEL: 缺少 payload.videoModel 时显式失败', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    const job = buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {},
    })

    await expect(processor!(job)).rejects.toThrow('VIDEO_MODEL_REQUIRED: payload.videoModel is required')
  })

  it('VIDEO_PANEL: 透传异步轮询返回的下载头到 COS 上传', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    utilsMock.resolveVideoSourceFromGeneration.mockResolvedValueOnce({
      url: 'https://provider.example/video.mp4',
      downloadHeaders: {
        Authorization: 'Bearer oa-key',
      },
    })

    const job = buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'openai-compatible:oa-1::sora-2',
        generationOptions: {
          duration: 8,
          resolution: '720p',
        },
      },
    })

    await processor!(job)

    expect(utilsMock.uploadVideoSourceToCos).toHaveBeenCalledWith(
      'https://provider.example/video.mp4',
      'panel-video',
      'panel-1',
      {
        Authorization: 'Bearer oa-key',
      },
    )
    expect(frameosMaterialMock.registerFrameosMaterial).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1',
      projectId: 'project-1',
      type: 'video',
      source: 'production',
      storageKey: 'cos/lip-sync/video.mp4',
      metadata: expect.objectContaining({
        taskId: 'task-1',
        originType: 'panel-video',
        originId: 'panel-1',
      }),
    }))
  })

  it('VIDEO_PANEL: 将 Ark 返回的实际视频 token 用量透传到任务结果', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    utilsMock.resolveVideoSourceFromGeneration.mockResolvedValueOnce({
      url: 'https://provider.example/video.mp4',
      actualVideoTokens: 108000,
    })

    const job = buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'ark::doubao-seedance-2-0-260128',
        generationOptions: {
          duration: 5,
          resolution: '720p',
        },
      },
    })

    const result = await processor!(job) as { panelId: string; videoUrl: string; actualVideoTokens: number }
    expect(result).toEqual({
      panelId: 'panel-1',
      videoUrl: 'cos/lip-sync/video.mp4',
      actualVideoTokens: 108000,
    })
  })

  it('VIDEO_PANEL: canonicalizes the project 4K default to the official Seedance 4k request value', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()
    utilsMock.getProjectModels.mockResolvedValueOnce({
      videoRatio: '16:9',
      videoResolution: '4K',
    })

    const job = buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'ark::doubao-seedance-2-0-260128',
      },
    })

    await processor!(job)

    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        options: expect.objectContaining({
          resolution: '4k',
        }),
      }),
    )
  })

  it('VIDEO_PANEL: uses panel recommended duration instead of a fixed default payload duration', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    prismaMock.novelPromotionPanel.findUnique.mockResolvedValueOnce(buildPanel({
      duration: 7,
      srtSegment: '小兔子说别怕，我来帮你，然后伸出树叶救起萤火虫。',
      videoPrompt: '小兔子伸出树叶救起萤火虫，镜头轻轻跟随',
    } as Partial<PanelRow>))

    const job = buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'ark::doubao-seedance-1-0-pro-fast-251015',
        generationOptions: {
          duration: 2,
          resolution: '720p',
        },
      },
    })

    await processor!(job)

    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        options: expect.objectContaining({
          duration: 7,
          resolution: '720p',
        }),
      }),
    )
  })

  it('VIDEO_PANEL: Agent no-music prompt forces Seedance generateAudio=false even when the payload requested audio', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    prismaMock.novelPromotionPanel.findUnique.mockResolvedValueOnce(buildPanel({
      duration: 8,
      videoPrompt: '【Agent 视频分镜提示词】禁止生成背景音乐。Ava 英文口型同步说台词，Dr. Grayson 冷静回应。',
      srtSegment: 'Ava says: Please help me.',
    } as Partial<PanelRow>))

    const job = buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'ark::doubao-seedance-2-0-260128',
        generationOptions: {
          duration: 5,
          resolution: '720p',
          generateAudio: true,
        },
      },
    })

    await processor!(job)

    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        options: expect.objectContaining({
          duration: 8,
          resolution: '720p',
          generateAudio: false,
        }),
      }),
    )
  })

  it('VIDEO_PANEL: resolves imageMediaId when the legacy imageUrl field is empty', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    prismaMock.novelPromotionPanel.findUnique.mockResolvedValueOnce(buildPanel({
      imageUrl: null,
      imageMediaId: 'media-panel-1',
      duration: 6,
    }))

    const job = buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'ark::doubao-seedance-2-0-260128',
        generationOptions: {
          resolution: '720p',
        },
      },
    })

    await processor!(job)

    expect(mediaServiceMock.resolveMediaRef).toHaveBeenCalledWith('media-panel-1', null)
    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        imageUrl: 'https://signed.example//m/media-panel-image',
        options: expect.objectContaining({
          duration: 6,
          resolution: '720p',
        }),
      }),
    )
  })

  it('VIDEO_PANEL: Seedance can generate directly from video prompt and asset references without a panel image', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    prismaMock.novelPromotionPanel.findUnique.mockResolvedValueOnce(buildPanel({
      imageUrl: null,
      imageMediaId: null,
      duration: 8,
      videoPrompt: '场景：现代美国私立医院。\n剧情片段：Ava 请求 Dr. Grayson 帮外婆安排手术。',
    }))

    const job = buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'ark::doubao-seedance-2-0-260128',
        generationOptions: {
          resolution: '720p',
        },
      },
    })

    await processor!(job)

    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        imageUrl: '',
        options: expect.objectContaining({
          prompt: expect.stringContaining('Ava 请求 Dr. Grayson'),
          duration: 8,
          resolution: '720p',
        }),
      }),
    )
  })

  it.each(['nori::seedance2.0-mini', 'nori::norivideo2.5'])('VIDEO_PANEL: %s preserves provider asset references', async (videoModel) => {
    const assetUri = 'asset://1800657071180349888'
    prismaMock.novelPromotionProject.findUnique.mockResolvedValue({ characters: [], locations: [] })
    prismaMock.novelPromotionPanel.findUnique.mockResolvedValueOnce(buildPanel({
      imageUrl: null, imageMediaId: null,
      actingNotes: JSON.stringify({ _seedanceReferenceAssets: [
        { kind: 'character', name: 'Hero', imageUrl: assetUri, role: 'reference_image' },
      ] }),
    }))
    await workerState.processor!(buildJob({
      type: TASK_TYPE.VIDEO_PANEL, payload: { videoModel, generationOptions: { resolution: '720p' } },
    }))
    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      imageUrl: '', options: expect.objectContaining({ referenceImages: [assetUri] }),
    }))
  })

  it('VIDEO_PANEL: compiles ordered @ assets and uses only Seedance reference-image mode', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    prismaMock.novelPromotionProject.findUnique.mockResolvedValueOnce({
      characters: [],
      locations: [],
    })
    prismaMock.novelPromotionPanel.findUnique.mockResolvedValueOnce(buildPanel({
      videoPrompt: [
        'S01-SEG01',
        '陆府小院',
        '◎ 参考资产',
        '◈ 视频提示词',
        '开场状态：',
        '环境：@陆府小院，夜。',
        '@苏晚卿：位于院门内侧。',
        '灯光：冷青月光。',
        '',
        'Shot 1',
        'duration: 3.0s',
        '镜头：近景，缓慢推近。',
        '画面：@苏晚卿抬眼看向院门。',
        '光影：高反差侧光。',
        '<风声>',
        '【本分镜负面要求】 不要字幕。',
      ].join('\n'),
      actingNotes: JSON.stringify({
        _seedanceReferenceAssets: [
          { kind: 'character', name: '苏晚卿', imageUrl: 'cos/char-su.png', role: 'reference_image' },
          { kind: 'location', name: '陆府小院', imageUrl: 'cos/location-lu.png', role: 'reference_image' },
        ],
        _frameosPanelMetadata: {
          panel_id: 'frameos-panel-body-only',
          source_text: '苏晚卿抬眼看向院门。',
        },
      }),
    }))

    const job = buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'ark::doubao-seedance-2-0-260128',
        generationOptions: { resolution: '720p' },
      },
    })

    await processor!(job)

    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        imageUrl: '',
        options: expect.objectContaining({
          prompt: [
            '图1（@图片1）是角色苏晚卿，后文出现 图1（苏晚卿） 时必须始终指代该资产，图2（@图片2）是场景陆府小院，后文出现 图2（陆府小院） 时必须始终指代该资产',
            '开场状态：',
            '环境：图2（陆府小院），夜。',
            '图1（苏晚卿）：位于院门内侧。',
            '灯光：冷青月光。',
            '',
            'Shot 1',
            'duration: 3.0s',
            '镜头：近景，缓慢推近。',
            '画面：图1（苏晚卿）抬眼看向院门。',
            '光影：高反差侧光。',
            '<风声>',
          ].join('\n'),
          referenceImages: [
            'https://signed.example/cos/char-su.png',
            'https://signed.example/cos/location-lu.png',
          ],
        }),
      }),
    )
  })

  it('VIDEO_PANEL: injects a bound character voice as Seedance reference_audio even without asset reference images', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    prismaMock.novelPromotionProject.findUnique.mockResolvedValue({
      characters: [{
        name: '苏晚卿',
        customVoiceUrl: 'https://assets.example/su-wanqing-voice.wav',
        appearances: [],
      }],
      locations: [],
    })
    prismaMock.novelPromotionPanel.findUnique.mockResolvedValueOnce(buildPanel({
      characters: JSON.stringify(['苏晚卿']),
      actingNotes: JSON.stringify({
        _frameosPanelMetadata: {
          voice_refs: [{ speaker: '苏晚卿', source_text: '别过来。' }],
        },
      }),
    }))

    const job = buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'ark::doubao-seedance-2-0-260128',
        generationOptions: {
          resolution: '720p',
          generateAudio: false,
        },
      },
    })

    await processor!(job)

    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        imageUrl: '',
        options: expect.objectContaining({
          referenceImages: ['https://signed.example/cos/panel-image.png'],
          audios: ['https://assets.example/su-wanqing-voice.wav'],
          generateAudio: true,
        }),
      }),
    )
  })

  it('VIDEO_PANEL: defaults generateAudio=true on audio-capable models even without voice references, while respecting explicit false', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    await processor!(buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'kuaizi::doubao-seedance-2-5-260628',
        generationOptions: {
          resolution: '720p',
          duration: 5,
        },
      },
    }))
    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        options: expect.objectContaining({
          generateAudio: true,
        }),
      }),
    )

    await processor!(buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'kuaizi::doubao-seedance-2-5-260628',
        generationOptions: {
          resolution: '720p',
          duration: 5,
          generateAudio: false,
        },
      },
    }))
    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        options: expect.objectContaining({
          generateAudio: false,
        }),
      }),
    )
  })

  it('VIDEO_PANEL: appends persisted FrameOS metadata to default panel video prompt', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    prismaMock.novelPromotionPanel.findUnique.mockResolvedValueOnce(buildPanel({
      duration: 8,
      videoPrompt: 'Close shot, Hero speaks while lifting the brass key.',
      actingNotes: JSON.stringify({
        _frameosPanelMetadata: {
          panel_id: 'frameos-panel-1',
          panel_number: 1,
          source_text: 'Hero raises the brass key and speaks.',
          source_anchor: { start: 'Hero raises', end: 'speaks.' },
          referenced_assets: { characters: ['Hero'], location: 'Old Town', props: ['brass_key'] },
          continuity_notes: 'Hero keeps the brass key in the right hand.',
          voice_refs: [{ speaker: 'Hero', source_text: 'We start here.' }],
          visual_style: 'grounded workshop realism',
          visual_style_description: 'Natural light and stable composition.',
        },
      }),
    }))

    const job = buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'ark::doubao-seedance-2-0-260128',
        generationOptions: {
          resolution: '720p',
        },
      },
    })

    await processor!(job)

    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        options: expect.objectContaining({
          prompt: expect.stringContaining('FrameOS production evidence for this panel'),
        }),
      }),
    )
    const videoRequest = utilsMock.resolveVideoSourceFromGeneration.mock.calls[0]?.[1] as {
      options?: { prompt?: string }
    }
    expect(videoRequest.options?.prompt).toContain('"source_anchor"')
    expect(videoRequest.options?.prompt).toContain('"referenced_assets"')
    expect(videoRequest.options?.prompt).toContain('"voice_refs"')
    expect(videoRequest.options?.prompt).toContain('Hero keeps the brass key in the right hand.')
  })

  it('VIDEO_PANEL: custom payload prompt is not expanded with FrameOS metadata', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    prismaMock.novelPromotionPanel.findUnique.mockResolvedValueOnce(buildPanel({
      videoPrompt: 'panel prompt',
      actingNotes: JSON.stringify({
        _frameosPanelMetadata: {
          source_text: 'metadata source',
          voice_refs: [{ speaker: 'Hero', source_text: 'metadata line' }],
        },
      }),
    }))

    const job = buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'ark::doubao-seedance-2-0-260128',
        customPrompt: 'manual retry prompt',
        generationOptions: {
          resolution: '720p',
        },
      },
    })

    await processor!(job)

    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        options: expect.objectContaining({
          prompt: 'manual retry prompt',
        }),
      }),
    )
  })

  it('VIDEO_PANEL: propagates a Kuaizi-routed Seedance moderation failure without an Ark fallback', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    utilsMock.resolveVideoSourceFromGeneration.mockRejectedValueOnce(
      new Error('InputImageSensitiveContentDetected.PrivacyInformation: input image may contain real person'),
    )
    prismaMock.novelPromotionPanel.findUnique.mockResolvedValueOnce(buildPanel({
      duration: 9,
      videoPrompt: '【Agent 视频分镜提示词】本分镜使用资产：角色=Ava；场景=现代美国私立医院。本 panel 动作/台词：0-9s：Ava 英文口型同步说台词。',
    }))

    const job = buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'kuaizi::doubao-seedance-2-0-260128',
        generationOptions: {
          duration: 5,
          resolution: '720p',
          generateAudio: false,
        },
      },
    })

    await expect(processor!(job)).rejects.toThrow('InputImageSensitiveContentDetected.PrivacyInformation')
    expect(arkApiMock.arkCreateVideoTask).not.toHaveBeenCalled()
    expect(utilsMock.waitExternalResult).not.toHaveBeenCalled()
  })

  it('LIP_SYNC: 缺少 panel 时显式失败', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    prismaMock.novelPromotionPanel.findUnique.mockResolvedValueOnce(null)
    const job = buildJob({
      type: TASK_TYPE.LIP_SYNC,
      payload: { voiceLineId: 'line-1' },
      targetId: 'panel-missing',
    })

    await expect(processor!(job)).rejects.toThrow('Lip-sync panel not found')
  })

  it('LIP_SYNC: 正常路径写回 lipSyncVideoUrl 并清理 lipSyncTaskId', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    const job = buildJob({
      type: TASK_TYPE.LIP_SYNC,
      payload: {
        voiceLineId: 'line-1',
        lipSyncModel: 'fal::lipsync-model',
      },
      targetId: 'panel-1',
    })

    const result = await processor!(job) as { panelId: string; voiceLineId: string; lipSyncVideoUrl: string }
    expect(result).toEqual({
      panelId: 'panel-1',
      voiceLineId: 'line-1',
      lipSyncVideoUrl: 'cos/lip-sync/video.mp4',
    })

    expect(utilsMock.resolveLipSyncVideoSource).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: 'user-1',
        modelKey: 'fal::lipsync-model',
        audioDurationMs: 1200,
        videoDurationMs: 5000,
      }),
    )

    expect(prismaMock.novelPromotionPanel.update).toHaveBeenCalledWith({
      where: { id: 'panel-1' },
      data: {
        lipSyncVideoUrl: 'cos/lip-sync/video.mp4',
        lipSyncTaskId: null,
      },
    })
  })

  it('未知任务类型: 显式报错', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    const unsupportedJob = buildJob({
      type: TASK_TYPE.AI_CREATE_CHARACTER,
    })

    await expect(processor!(unsupportedJob)).rejects.toThrow('Unsupported video task type')
  })

  it('CANVAS_VIDEO_OPERATION: 交给可恢复的本地处理任务 handler', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()
    const job = buildJob({ type: TASK_TYPE.CANVAS_VIDEO_OPERATION })
    await processor!(job)
    expect(canvasHandlerMock.handleCanvasVideoOperationTask).toHaveBeenCalledWith(job)
  })

  it('VIDEO_PANEL: Wan 模型默认关闭 promptExtend，支持显式开启与关闭，Seedance 不透传该字段', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    await processor!(buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'topenrouter::wan3.0-video',
        generationOptions: { resolution: '720p' },
      },
    }))
    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        modelId: 'topenrouter::wan3.0-video',
        options: expect.objectContaining({ promptExtend: false }),
      }),
    )

    await processor!(buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'nori::wan3.0',
        generationOptions: { resolution: '720p', promptExtend: true },
      },
    }))
    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        modelId: 'nori::wan3.0',
        options: expect.objectContaining({ promptExtend: true }),
      }),
    )

    await processor!(buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'nori::wan3.0',
        generationOptions: { resolution: '720p', promptExtend: false },
      },
    }))
    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        modelId: 'nori::wan3.0',
        options: expect.objectContaining({ promptExtend: false }),
      }),
    )

    await processor!(buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'ark::doubao-seedance-2-0-260128',
        generationOptions: { resolution: '720p' },
      },
    }))
    const seedanceArgs = utilsMock.resolveVideoSourceFromGeneration.mock.calls.at(-1)?.[1] as {
      options: Record<string, unknown>
    }
    expect(seedanceArgs.options).not.toHaveProperty('promptExtend')
  })

  it('VIDEO_PANEL: bopbop::seedance2.5 omits generateAudio even with voice ref audio, routes panel image via referenceImages (imageUrl=""), strips adaptive/-1, and rejects firstLastFrame', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    prismaMock.novelPromotionProject.findUnique.mockResolvedValue({
      characters: [{
        name: '苏晚卿',
        customVoiceUrl: 'https://assets.example/su-wanqing-voice.wav',
        appearances: [],
      }],
      locations: [],
    })
    prismaMock.novelPromotionPanel.findUnique.mockResolvedValueOnce(buildPanel({
      duration: -1,
      characters: JSON.stringify(['苏晚卿']),
      actingNotes: JSON.stringify({
        _frameosPanelMetadata: {
          voice_refs: [{ speaker: '苏晚卿', source_text: '别过来。' }],
        },
      }),
    }))
    utilsMock.getProjectModels.mockResolvedValueOnce({
      videoRatio: 'adaptive',
      videoResolution: '720p',
    })

    await processor!(buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'bopbop::seedance2.5',
        generationOptions: {
          resolution: '720p',
          duration: -1,
          generateAudio: true,
        },
      },
    }))

    const withVoiceCall = utilsMock.resolveVideoSourceFromGeneration.mock.calls.at(-1)?.[1] as {
      modelId: string
      imageUrl: string
      options: Record<string, unknown>
    }
    expect(withVoiceCall.modelId).toBe('bopbop::seedance2.5')
    expect(withVoiceCall.imageUrl).toBe('')
    expect(withVoiceCall.options.referenceImages).toEqual(['https://signed.example/cos/panel-image.png'])
    expect(withVoiceCall.options.audios).toEqual(['https://assets.example/su-wanqing-voice.wav'])
    expect(withVoiceCall.options.resolution).toBe('720p')
    expect(withVoiceCall.options).not.toHaveProperty('generateAudio')
    expect(withVoiceCall.options).not.toHaveProperty('aspectRatio')
    expect(withVoiceCall.options).not.toHaveProperty('lastFrameImageUrl')
    if ('duration' in withVoiceCall.options) {
      expect(withVoiceCall.options.duration).not.toBe(-1)
      expect(Number(withVoiceCall.options.duration)).toBeGreaterThanOrEqual(4)
    }

    // Panel with only panel.imageUrl (no character voice/ref assets) must still use referenceImages + imageUrl: ''
    prismaMock.novelPromotionProject.findUnique.mockResolvedValueOnce(null)
    prismaMock.novelPromotionPanel.findUnique.mockResolvedValueOnce(buildPanel({
      characters: null,
      actingNotes: null,
    }))
    await processor!(buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'bopbop::seedance2.5',
        generationOptions: {
          resolution: '720p',
          duration: 5,
        },
      },
    }))

    const imageOnlyCall = utilsMock.resolveVideoSourceFromGeneration.mock.calls.at(-1)?.[1] as {
      imageUrl: string
      options: Record<string, unknown>
    }
    expect(imageOnlyCall.imageUrl).toBe('')
    expect(imageOnlyCall.options.referenceImages).toEqual(['https://signed.example/cos/panel-image.png'])
    expect(imageOnlyCall.options).not.toHaveProperty('generateAudio')

    // firstLastFrame must reject cleanly for bopbop
    await expect(processor!(buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      payload: {
        videoModel: 'bopbop::seedance2.5',
        firstLastFrame: {
          flModel: 'bopbop::seedance2.5',
          lastFrameStoryboardId: 'sb-1',
          lastFramePanelIndex: 1,
        },
      },
    }))).rejects.toThrow(/VIDEO_FIRSTLASTFRAME_MODEL_UNSUPPORTED/)
  })

  it('VIDEO_PANEL: uses subaccount payload.meta.quotaUserId independently of manager userId for video concurrency', async () => {
    const processor = workerState.processor
    expect(processor).toBeTruthy()

    configServiceMock.getUserWorkflowConcurrencyConfig.mockImplementation(async (userId?: string) => (
      userId === 'sub-1'
        ? { analysis: 5, image: 5, video: 8 }
        : { analysis: 5, image: 5, video: 5 }
    ))

    const subJob = buildJob({
      type: TASK_TYPE.VIDEO_PANEL,
      userId: 'user-1',
      payload: {
        videoModel: 'openai-compatible:oa-1::sora-2',
        meta: { quotaUserId: 'sub-1' },
      },
    })
    await processor!(subJob)

    expect(configServiceMock.getUserWorkflowConcurrencyConfig).toHaveBeenCalledWith('sub-1')
    expect(configServiceMock.getUserWorkflowConcurrencyConfig).not.toHaveBeenCalledWith('user-1')
    expect(concurrencyGateMock.withUserConcurrencyGate).toHaveBeenCalledWith(expect.objectContaining({
      scope: 'video',
      userId: 'sub-1',
      limit: 8,
    }))
  })
})
