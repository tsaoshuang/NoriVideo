import type { Job } from 'bullmq'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TASK_TYPE, type TaskJobData } from '@/lib/task/types'

const prismaMock = vi.hoisted(() => ({
  frameosToolboxAsset: {
    findFirst: vi.fn(),
    update: vi.fn(async () => ({})),
  },
  frameosMaterial: {
    findFirst: vi.fn(),
    findMany: vi.fn(async (): Promise<Array<{ id: string; type: string; metadata: unknown }>> => []),
  },
  novelPromotionCharacter: {
    findFirst: vi.fn(async () => ({ id: 'character-1' })),
  },
}))

const utilsMock = vi.hoisted(() => ({
  assertTaskActive: vi.fn(async () => undefined),
  resolveImageSourceFromGeneration: vi.fn(async () => 'https://provider.example/toolbox.png'),
  uploadImageSourceToCos: vi.fn(async () => 'images/toolbox-image.png'),
  toSignedUrlIfCos: vi.fn((value: string) => value),
  withLabelBar: vi.fn(async (value: unknown) => value),
  resolveVideoSourceFromGeneration: vi.fn(async (
    _job: unknown,
    _params: {
      userId: string
      modelId: string
      imageUrl: string
      options: Record<string, unknown> & { prompt?: string; referenceImages?: string[] }
    },
  ) => ({
    url: 'https://provider.example/toolbox.mp4',
    actualVideoTokens: 64000,
    durationSeconds: 6.25,
    resolution: '480p',
    downloadHeaders: { Authorization: 'Bearer provider-token' },
  })),
  uploadVideoSourceToCos: vi.fn(async () => 'video/toolbox-video.mp4'),
}))

const materialMock = vi.hoisted(() => ({
  registerFrameosMaterial: vi.fn(async (input: Record<string, unknown>) => ({
    id: input.type === 'video' ? 'material-video-1' : 'material-image-1',
    ...input,
  })),
}))

const outboundMock = vi.hoisted(() => ({
  normalizeToPublicImageUrlForGeneration: vi.fn(async (value: string) => {
    const index = /(?:reference|ref|image)[-_]?(\d)/.exec(value)?.[1] || '1'
    return `https://public.example/reference-${index}.png`
  }),
  normalizeReferenceImagesForGeneration: vi.fn(async (values: string[]) => (
    values.map((_, index) => `https://public.example/reference-${index + 1}.png`)
  )),
  normalizeToOriginalMediaUrl: vi.fn(async (value: string) => `https://public.example/${value.split('/').pop()}`),
}))

const seedanceCharacterAssetMock = vi.hoisted(() => ({
  ensureSeedanceCharacterAsset: vi.fn(async () => ({
    assetId: 'private-character-1',
    assetUri: 'asset://private-character-1',
    appearanceId: 'appearance-1',
  })),
  ensureSeedanceToolboxReferenceAssets: vi.fn(async () => [
    'asset://private-toolbox-reference-1',
  ]),
}))

const storageMock = vi.hoisted(() => ({
  getObjectBuffer: vi.fn(async () => Buffer.from('video')),
  generateUniqueKey: vi.fn(() => 'voice/custom/project-1/character-1/audition.mp3'),
  uploadObject: vi.fn(async () => 'voice/custom/project-1/character-1/audition.mp3'),
}))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/workers/utils', () => utilsMock)
vi.mock('@/lib/workers/shared', () => ({ reportTaskProgress: vi.fn(async () => undefined) }))
vi.mock('@/lib/frameos/material-service', () => materialMock)
vi.mock('@/lib/media/outbound-image', () => outboundMock)
vi.mock('@/lib/media/service', () => ({
  resolveMediaRef: vi.fn(async () => null),
  mediaUrlFromRef: vi.fn(() => null),
  resolveMediaRefFromLegacyValue: vi.fn(async () => null),
}))
vi.mock('@/lib/novel-promotion/seedance-character-asset', () => seedanceCharacterAssetMock)
vi.mock('@/lib/storage', () => storageMock)
vi.mock('@/lib/canvas/video-operations', () => ({
  enhanceCanvasVideo: vi.fn(async () => ({
    body: Buffer.from('enhanced-video'),
    width: 1280,
    height: 720,
    duration: 6.25,
    fps: 24,
    enhanced: true,
  })),
}))
vi.mock('@/lib/media/video-audio', () => ({
  extractVoiceAudioFromVideo: vi.fn(async () => Buffer.from('audio')),
}))

import { handleToolboxImageTask } from '@/lib/workers/handlers/toolbox-image-task-handler'
import { handleToolboxVideoTask } from '@/lib/workers/handlers/toolbox-video-task-handler'
import { enhanceCanvasVideo } from '@/lib/canvas/video-operations'

function buildJob(type: TaskJobData['type'], payload: Record<string, unknown>): Job<TaskJobData> {
  return {
    data: {
      taskId: `task-${type}`,
      type,
      locale: 'zh',
      projectId: 'project-1',
      targetType: 'FrameosToolboxAsset',
      targetId: `asset-${type}`,
      payload: { ownerName: '资产师甲', ...payload },
      userId: 'user-1',
    },
  } as unknown as Job<TaskJobData>
}

describe('toolbox task handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.frameosToolboxAsset.findFirst.mockImplementation(async ({ where }: { where: { id: string; type: string } }) => ({
      id: where.id,
      type: where.type,
    }))
    prismaMock.frameosMaterial.findFirst.mockResolvedValue({ id: 'material-image-1' })
    prismaMock.frameosMaterial.findMany.mockResolvedValue([])
  })

  it('generates an image, registers it as a named toolbox material, and persists the link', async () => {
    const job = buildJob(TASK_TYPE.TOOLBOX_IMAGE, {
      title: '雨夜街巷',
      prompt: 'cinematic rainy alley',
      imageModel: 'image-provider::model-1',
      assetCategory: 'location',
      referenceImages: ['images/reference-a.png'],
      aspectRatio: '9:16',
      resolution: '2K',
      quality: 'high',
    })

    const result = await handleToolboxImageTask(job)

    expect(result).toEqual({
      assetId: 'asset-toolbox_image',
      materialId: 'material-image-1',
      imageUrl: 'images/toolbox-image.png',
    })
    expect(utilsMock.resolveImageSourceFromGeneration).toHaveBeenCalledWith(job, expect.objectContaining({
      modelId: 'image-provider::model-1',
      prompt: 'cinematic rainy alley',
      options: {
        referenceImages: ['images/reference-a.png'],
        aspectRatio: '9:16',
        resolution: '2K',
        quality: 'high',
      },
    }))
    expect(materialMock.registerFrameosMaterial).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1',
      projectId: 'project-1',
      ownerName: '资产师甲',
      title: '雨夜街巷',
      type: 'image',
      source: 'toolbox',
      storageKey: 'images/toolbox-image.png',
      metadata: expect.objectContaining({ assetCategory: 'location' }),
    }))
    expect(prismaMock.frameosMaterial.findFirst).toHaveBeenCalledWith({
      where: {
        userId: 'user-1',
        storageKey: 'images/toolbox-image.png',
        deletedAt: null,
      },
      orderBy: { createdAt: 'desc' },
    })
    expect(prismaMock.frameosToolboxAsset.update).toHaveBeenLastCalledWith({
      where: { id: 'asset-toolbox_image' },
      data: {
        status: 'ready',
        resultUrl: 'images/toolbox-image.png',
        materialId: 'material-image-1',
        errorMessage: null,
      },
    })
  })

  it('passes an image-edit mask independently from the single source image', async () => {
    const job = buildJob(TASK_TYPE.TOOLBOX_IMAGE, {
      title: '局部重绘结果',
      prompt: '只替换蒙版覆盖的窗户区域',
      imageModel: 'openai-compatible:oa-1::gpt-image-1',
      processType: 'image_edit',
      editMode: 'inpaint',
      referenceImages: ['images/source.png'],
      maskImage: 'images/source-mask.png',
      maskMaterialId: 'material-mask-1',
    })

    await handleToolboxImageTask(job)

    expect(utilsMock.resolveImageSourceFromGeneration).toHaveBeenCalledWith(job, expect.objectContaining({
      modelId: 'openai-compatible:oa-1::gpt-image-1',
      prompt: '只替换蒙版覆盖的窗户区域',
      options: expect.objectContaining({
        referenceImages: ['images/source.png'],
        editMode: 'inpaint',
        maskImage: 'images/source-mask.png',
      }),
    }))

    const generationCall = utilsMock.resolveImageSourceFromGeneration.mock.calls[0] as unknown as [
      unknown,
      { options?: { referenceImages?: string[]; maskImage?: string } },
    ] | undefined
    const generationOptions = generationCall?.[1].options
    expect(generationOptions?.referenceImages).toEqual(['images/source.png'])
    expect(generationOptions?.referenceImages).not.toContain('images/source-mask.png')
    expect(generationOptions?.maskImage).toBe('images/source-mask.png')
    expect(materialMock.registerFrameosMaterial).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({
        processType: 'image_edit',
        maskMaterialId: 'material-mask-1',
      }),
    }))
  })

  it('compiles @ material mentions and submits first/last frames in their selected order', async () => {
    const job = buildJob(TASK_TYPE.TOOLBOX_VIDEO, {
      title: '雨夜推镜',
      prompt: '@苏晚卿 从门边跑向 @柴房',
      videoModel: 'ark::doubao-seedance-2-0',
      assetCategory: 'shot',
      inputMode: 'firstlastframe',
      referenceImages: ['images/ref-1.png', 'images/ref-2.png'],
      referenceMaterialIds: ['material-start', 'material-end'],
      referenceMaterials: [
        { materialId: 'material-start', role: 'FIRST_FRAME' },
        { materialId: 'material-end', role: 'LAST_FRAME' },
      ],
      referenceImageRoles: ['FIRST_FRAME', 'LAST_FRAME'],
      referenceNames: ['苏晚卿', '柴房'],
      duration: 5,
      fps: 24,
      resolution: '1080p',
      aspectRatio: '9:16',
      generateAudio: true,
    })

    const result = await handleToolboxVideoTask(job)

    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledWith(job, {
      userId: 'user-1',
      modelId: 'ark::doubao-seedance-2-0',
      imageUrl: 'https://public.example/reference-1.png',
      options: expect.objectContaining({
        prompt: '苏晚卿 从门边跑向 柴房',
        lastFrameImageUrl: 'https://public.example/reference-2.png',
        duration: 5,
        fps: 24,
        resolution: '1080p',
        aspectRatio: '9:16',
        generateAudio: true,
        generationMode: 'firstlastframe',
      }),
    })
    expect(utilsMock.uploadVideoSourceToCos).toHaveBeenCalledWith(
      'https://provider.example/toolbox.mp4',
      'toolbox-video',
      'asset-toolbox_video',
      { Authorization: 'Bearer provider-token' },
    )
    expect(materialMock.registerFrameosMaterial).toHaveBeenCalledWith(expect.objectContaining({
      ownerName: '资产师甲',
      title: '雨夜推镜',
      type: 'video',
      source: 'toolbox',
      storageKey: 'video/toolbox-video.mp4',
      metadata: expect.objectContaining({
        assetCategory: 'shot',
        referenceNames: ['苏晚卿', '柴房'],
      }),
    }))
    expect(result).toEqual({
      assetId: 'asset-toolbox_video',
      materialId: 'material-video-1',
      videoUrl: 'video/toolbox-video.mp4',
      actualVideoTokens: 64000,
      durationSeconds: 6.25,
      resolution: '480p',
    })
  })

  it('upscales after generation while retaining the billed model resolution', async () => {
    const job = buildJob(TASK_TYPE.TOOLBOX_VIDEO, {
      title: '自动超分镜头',
      prompt: '雨夜推镜',
      videoModel: 'kuaizi::doubao-seedance-2-5-260628',
      resolution: '480p',
      superresolveTarget: '720p',
    })
    storageMock.uploadObject.mockResolvedValueOnce('toolbox-video-superresolved/user-1/task-toolbox_video.mp4')

    const result = await handleToolboxVideoTask(job)

    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledWith(job, expect.objectContaining({
      options: expect.objectContaining({ resolution: '480p' }),
    }))
    expect(enhanceCanvasVideo).toHaveBeenCalledWith(Buffer.from('video'), { target: '720p', allowNoop: true }, expect.any(Object))
    expect(storageMock.uploadObject).toHaveBeenCalledWith(
      Buffer.from('enhanced-video'),
      'toolbox-video-superresolved/user-1/task-toolbox_video.mp4',
      1,
      'video/mp4',
    )
    expect(result).toMatchObject({
      videoUrl: 'toolbox-video-superresolved/user-1/task-toolbox_video.mp4',
      resolution: '480p',
      outputResolution: '720p',
      width: 1280,
      height: 720,
    })
    expect(materialMock.registerFrameosMaterial).toHaveBeenCalledWith(expect.objectContaining({
      storageKey: 'toolbox-video-superresolved/user-1/task-toolbox_video.mp4',
      metadata: expect.objectContaining({ resolution: '480p', outputResolution: '720p' }),
    }))
  })

  it('keeps the generated video when automatic superresolution is already satisfied', async () => {
    vi.mocked(enhanceCanvasVideo).mockResolvedValueOnce({
      body: Buffer.from('video'),
      width: 1280,
      height: 720,
      duration: 6.25,
      fps: 24,
      enhanced: false,
    })
    const job = buildJob(TASK_TYPE.TOOLBOX_VIDEO, {
      prompt: '高清雨夜推镜',
      videoModel: 'kuaizi::doubao-seedance-2-5-260628',
      resolution: '720p',
      superresolveTarget: '720p',
    })

    const result = await handleToolboxVideoTask(job)

    expect(storageMock.uploadObject).not.toHaveBeenCalled()
    expect(materialMock.registerFrameosMaterial).toHaveBeenCalledWith(expect.objectContaining({
      storageKey: 'video/toolbox-video.mp4',
      metadata: expect.objectContaining({ superresolveSkipped: 'already_meets_target' }),
    }))
    expect(result).toMatchObject({ videoUrl: 'video/toolbox-video.mp4', superresolveSkipped: 'already_meets_target' })
    expect(result).not.toHaveProperty('outputResolution')
  })

  it('declares material categories and protects quoted dialogue in video prompts', async () => {
    prismaMock.frameosMaterial.findMany.mockResolvedValue([
      { id: 'material-officer', type: 'image', metadata: { assetCategory: 'character' } },
      { id: 'material-desert', type: 'image', metadata: { assetCategory: 'location' } },
    ])
    const job = buildJob(TASK_TYPE.TOOLBOX_VIDEO, {
      title: '种棉花',
      prompt: '@外军军官在@荒漠沙地种棉花，@外军军官说“@荒漠沙地很不错”',
      videoModel: 'hfsy::doubao-seedance-2-0',
      inputMode: 'text',
      referenceImages: ['images/officer.png', 'images/desert.png'],
      referenceMaterialIds: ['material-officer', 'material-desert'],
      referenceMaterials: [
        { materialId: 'material-officer', role: 'REF' },
        { materialId: 'material-desert', role: 'REF' },
      ],
      referenceNames: ['外军军官', '荒漠沙地'],
      referenceImageNames: ['外军军官', '荒漠沙地'],
      referenceImageMentionNames: [['外军军官'], ['荒漠沙地']],
      duration: 5,
      resolution: '720p',
      aspectRatio: '16:9',
    })

    await handleToolboxVideoTask(job)

    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledWith(job, expect.objectContaining({
      options: expect.objectContaining({
        prompt: '图1（@图片1）是角色外军军官，后文出现 图1（外军军官） 时必须始终指代该资产，图2（@图片2）是场景荒漠沙地，后文出现 图2（荒漠沙地） 时必须始终指代该资产\n图1（外军军官）在图2（荒漠沙地）种棉花，图1（外军军官）说“@荒漠沙地很不错”',
      }),
    }))
  })

  it('uses payload referenceImageKinds (角色/场景/道具) on Seedance while keeping Wan 3.0 prompts natural without 图1 declarations', async () => {
    prismaMock.frameosMaterial.findMany.mockResolvedValue([
      { id: 'mat-char', type: 'image', metadata: null },
      { id: 'mat-prop', type: 'image', metadata: null },
    ])
    const basePayload = {
      title: '洗车店冲突',
      prompt: '平视拍 @小宇-名牌便装，@黑色豪车 猛地发动。',
      inputMode: 'text',
      referenceImages: ['images/xiaoyu.png', 'images/car.png'],
      referenceMaterialIds: ['mat-char', 'mat-prop'],
      referenceMaterials: [
        { materialId: 'mat-char', role: 'REF' },
        { materialId: 'mat-prop', role: 'REF' },
      ],
      referenceNames: ['小宇-名牌便装', '黑色豪车'],
      referenceImageNames: ['小宇-名牌便装', '黑色豪车'],
      referenceImageMentionNames: [['小宇-名牌便装'], ['黑色豪车']],
      referenceImageKinds: ['character', 'prop'],
      duration: 13,
      resolution: '480p',
      aspectRatio: '9:16',
    }

    const seedanceJob = buildJob(TASK_TYPE.TOOLBOX_VIDEO, {
      ...basePayload,
      videoModel: 'hfsy::doubao-seedance-2-0',
    })
    await handleToolboxVideoTask(seedanceJob)
    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledWith(seedanceJob, expect.objectContaining({
      options: expect.objectContaining({
        prompt: '图1（@图片1）是角色小宇-名牌便装，后文出现 图1（小宇-名牌便装） 时必须始终指代该资产，图2（@图片2）是道具黑色豪车，后文出现 图2（黑色豪车） 时必须始终指代该资产\n平视拍 图1（小宇-名牌便装），图2（黑色豪车） 猛地发动。',
      }),
    }))

    const wanJob = buildJob(TASK_TYPE.TOOLBOX_VIDEO, {
      ...basePayload,
      prompt: '平视拍 @小宇-名牌便装，@黑色豪车 猛地发动，路过 @未知路人。',
      videoModel: 'nori::wan3.0',
    })
    await handleToolboxVideoTask(wanJob)
    const wanCall = utilsMock.resolveVideoSourceFromGeneration.mock.calls.at(-1)?.[1] as {
      options?: { prompt?: string; referenceImages?: string[] }
    }
    expect(wanCall?.options?.prompt).toBe('平视拍 小宇-名牌便装，黑色豪车 猛地发动，路过 未知路人。')
    expect(wanCall?.options?.prompt).not.toContain('图1')
    expect(wanCall?.options?.prompt).not.toContain('@')
    expect(wanCall?.options?.referenceImages).toEqual([
      'https://public.example/reference-1.png',
      'https://public.example/reference-1.png',
    ])
  })

  it('passes normalized image, video, and audio references to all-reference video generation', async () => {
    const job = buildJob(TASK_TYPE.TOOLBOX_VIDEO, {
      title: '全能参考镜头',
      prompt: '@苏晚卿 模仿 @奔跑动作 穿过雨夜，保留 @雨声',
      videoModel: 'hfsy::doubao-seedance-2-0',
      inputMode: 'text',
      referenceImages: ['images/su.png'],
      referenceVideos: ['video/run.mp4'],
      referenceAudios: ['voice/rain.wav'],
      referenceNames: ['奔跑动作', '雨声', '苏晚卿'],
      referenceImageNames: ['苏晚卿'],
      referenceVideoNames: ['奔跑动作'],
      referenceAudioNames: ['雨声'],
      duration: 6,
      resolution: '1080p',
      aspectRatio: '9:16',
    })

    await handleToolboxVideoTask(job)

    expect(outboundMock.normalizeToOriginalMediaUrl).toHaveBeenNthCalledWith(1, 'video/run.mp4')
    expect(outboundMock.normalizeToOriginalMediaUrl).toHaveBeenNthCalledWith(2, 'voice/rain.wav')
    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledWith(job, {
      userId: 'user-1',
      modelId: 'hfsy::doubao-seedance-2-0',
      imageUrl: '',
      options: {
        prompt: '图1（@图片1）是资产苏晚卿，后文出现 图1（苏晚卿） 时必须始终指代该资产，视频1是参考视频奔跑动作，音频1是雨声的声音\n图1（苏晚卿） 模仿 视频1 穿过雨夜，保留 音频1',
        referenceImages: ['https://public.example/reference-1.png'],
        videos: ['https://public.example/run.mp4'],
        audios: ['https://public.example/rain.wav'],
        duration: 6,
        resolution: '1080p',
        aspectRatio: '9:16',
        generationMode: 'normal',
      },
    })
    expect(materialMock.registerFrameosMaterial).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({
        referenceNames: ['奔跑动作', '雨声', '苏晚卿'],
        referenceImageNames: ['苏晚卿'],
        referenceVideoNames: ['奔跑动作'],
        referenceAudioNames: ['雨声'],
      }),
    }))
  })

  it('registers a character audition image with CreateAsset and submits its private asset URI', async () => {
    prismaMock.frameosToolboxAsset.findFirst.mockResolvedValueOnce({
      id: 'asset-toolbox_video',
      type: 'video',
      bizType: 'character_audition',
      params: { characterId: 'character-1' },
    })
    const job = buildJob(TASK_TYPE.TOOLBOX_VIDEO, {
      title: '苏晚卿 · Seedance 试镜',
      prompt: '@苏晚卿 用克制而坚定的声音说出台词。',
      videoModel: 'nori::seedance2.0',
      inputMode: 'reference',
      referenceImages: ['images/real-person.png'],
      referenceImageNames: ['苏晚卿'],
      duration: 5,
      resolution: '720p',
      generateAudio: true,
    })

    const result = await handleToolboxVideoTask(job)

    expect(seedanceCharacterAssetMock.ensureSeedanceCharacterAsset).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1',
      projectId: 'project-1',
      characterId: 'character-1',
    }))
    expect(outboundMock.normalizeReferenceImagesForGeneration).not.toHaveBeenCalled()
    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledWith(job, expect.objectContaining({
      modelId: 'nori::seedance2.0',
      imageUrl: '',
      options: expect.objectContaining({
        referenceImages: ['asset://private-character-1'],
        generateAudio: true,
      }),
    }))
    expect(result).toMatchObject({
      videoUrl: 'video/toolbox-video.mp4',
      audioUrl: 'voice/custom/project-1/character-1/audition.mp3',
    })
  })

  it('propagates a privacy rejection instead of retrying with legacy CreateAsset references', async () => {
    utilsMock.resolveVideoSourceFromGeneration.mockRejectedValueOnce(new Error(
      'InputImageSensitiveContentDetected.PrivacyInformation',
    ))
    const job = buildJob(TASK_TYPE.TOOLBOX_VIDEO, {
      title: '真人参考视频',
      prompt: '@演员 面向镜头自然说话',
      videoModel: 'nori::seedance2.0',
      inputMode: 'image',
      referenceImages: ['images/real-person.png'],
      referenceImageNames: ['演员'],
      referenceMaterialIds: ['material-real-person'],
      duration: 8,
      resolution: '720p',
      generateAudio: true,
    })

    await expect(handleToolboxVideoTask(job)).rejects.toThrow(
      'InputImageSensitiveContentDetected.PrivacyInformation',
    )

    expect(seedanceCharacterAssetMock.ensureSeedanceToolboxReferenceAssets).not.toHaveBeenCalled()
    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenCalledTimes(1)
    expect(prismaMock.frameosToolboxAsset.update).toHaveBeenLastCalledWith({
      where: { id: 'asset-toolbox_video' },
      data: {
        status: 'failed',
        errorMessage: 'InputImageSensitiveContentDetected.PrivacyInformation',
      },
    })
  })

  it('registers a regenerated image as a new material for the new asset only', async () => {
    const job = {
      data: {
        taskId: 'task-regenerated-image',
        type: TASK_TYPE.TOOLBOX_IMAGE,
        locale: 'zh',
        projectId: 'project-1',
        targetType: 'FrameosToolboxAsset',
        targetId: 'asset-regenerated-image',
        payload: {
          ownerName: '资产师甲',
          title: '雨夜街道（改）',
          prompt: 'edited prompt',
          imageModel: 'image-provider::model-1',
          assetCategory: 'location',
        },
        userId: 'user-1',
      },
    } as unknown as Job<TaskJobData>

    const result = await handleToolboxImageTask(job)

    expect(materialMock.registerFrameosMaterial).toHaveBeenCalledTimes(1)
    expect(materialMock.registerFrameosMaterial).toHaveBeenCalledWith(expect.objectContaining({
      title: '雨夜街道（改）',
      storageKey: 'images/toolbox-image.png',
      metadata: expect.objectContaining({
        originType: 'toolbox-image',
        originId: 'asset-regenerated-image',
        targetId: 'asset-regenerated-image',
      }),
    }))
    expect(result).toMatchObject({ assetId: 'asset-regenerated-image' })
    const updateCalls = prismaMock.frameosToolboxAsset.update.mock.calls as unknown as Array<[
      { where: { id: string } },
    ]>
    expect(updateCalls.every(([call]) => call.where.id === 'asset-regenerated-image')).toBe(true)
    expect(prismaMock.frameosToolboxAsset.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'asset-source-image' } }),
    )
  })

  it('fails only the regenerated image asset and never touches the source asset', async () => {
    utilsMock.resolveImageSourceFromGeneration.mockRejectedValueOnce(new Error('provider unavailable'))
    const job = {
      data: {
        taskId: 'task-regenerated-failure',
        type: TASK_TYPE.TOOLBOX_IMAGE,
        locale: 'zh',
        projectId: 'project-1',
        targetType: 'FrameosToolboxAsset',
        targetId: 'asset-regenerated-image',
        payload: {
          title: '雨夜街道（改）',
          prompt: 'edited prompt',
          imageModel: 'image-provider::model-1',
        },
        userId: 'user-1',
      },
    } as unknown as Job<TaskJobData>

    await expect(handleToolboxImageTask(job)).rejects.toThrow('provider unavailable')

    expect(prismaMock.frameosToolboxAsset.update).toHaveBeenLastCalledWith({
      where: { id: 'asset-regenerated-image' },
      data: { status: 'failed', errorMessage: 'provider unavailable' },
    })
    const updateCalls = prismaMock.frameosToolboxAsset.update.mock.calls as unknown as Array<[
      { where: { id: string } },
    ]>
    expect(updateCalls.every(([call]) => call.where.id === 'asset-regenerated-image')).toBe(true)
    expect(materialMock.registerFrameosMaterial).not.toHaveBeenCalled()
  })

  it('marks a video asset failed when a first/last-frame input is incomplete', async () => {
    outboundMock.normalizeReferenceImagesForGeneration.mockResolvedValueOnce([
      'https://public.example/reference-1.png',
    ])
    const job = buildJob(TASK_TYPE.TOOLBOX_VIDEO, {
      prompt: 'camera pushes forward',
      videoModel: 'ark::doubao-seedance-2-0',
      inputMode: 'firstlastframe',
      referenceImages: ['images/start.png'],
      referenceMaterialIds: ['material-start', 'material-end'],
      referenceMaterials: [
        { materialId: 'material-start', role: 'FIRST_FRAME' },
        { materialId: 'material-end', role: 'LAST_FRAME' },
      ],
      referenceImageRoles: ['FIRST_FRAME', 'LAST_FRAME'],
      referenceNames: ['起始画面'],
    })

    await expect(handleToolboxVideoTask(job)).rejects.toThrow('First/last frame mode requires two images')
    expect(prismaMock.frameosToolboxAsset.update).toHaveBeenLastCalledWith({
      where: { id: 'asset-toolbox_video' },
      data: {
        status: 'failed',
        errorMessage: 'First/last frame mode requires two images',
      },
    })
    expect(materialMock.registerFrameosMaterial).not.toHaveBeenCalled()
  })

  it('defaults promptExtend to false for Wan toolbox video tasks, preserves explicit true/false, and omits it on non-Wan models', async () => {
    for (const videoModel of ['nori::wan3.0', 'topenrouter::wan3.0-video-prime', 'huimengi::wan3.0-video-value']) {
      const job = buildJob(TASK_TYPE.TOOLBOX_VIDEO, {
        title: `Wan 扩写测试 ${videoModel}`,
        prompt: '雨水落青石板，镜头缓慢推进。',
        videoModel,
        inputMode: 'text',
        duration: 5,
        resolution: '720p',
        aspectRatio: '9:16',
      })
      await handleToolboxVideoTask(job)
      expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenLastCalledWith(
        job,
        expect.objectContaining({
          modelId: videoModel,
          options: expect.objectContaining({
            promptExtend: false,
          }),
        }),
      )
    }

    const explicitTrueJob = buildJob(TASK_TYPE.TOOLBOX_VIDEO, {
      title: 'Wan 显式开启扩写',
      prompt: '人物缓慢走过长廊。',
      videoModel: 'nori::wan3.0',
      inputMode: 'text',
      promptExtend: true,
    })
    await handleToolboxVideoTask(explicitTrueJob)
    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenLastCalledWith(
      explicitTrueJob,
      expect.objectContaining({
        options: expect.objectContaining({
          promptExtend: true,
        }),
      }),
    )

    const flfOverrideJob = buildJob(TASK_TYPE.TOOLBOX_VIDEO, {
      title: 'Wan 首尾帧关闭扩写',
      prompt: '人物缓慢转头。',
      videoModel: 'nori::wan3.0',
      inputMode: 'firstlastframe',
      referenceImages: ['images/start.png', 'images/end.png'],
      referenceMaterialIds: ['mat-start', 'mat-end'],
      referenceMaterials: [
        { materialId: 'mat-start', role: 'FIRST_FRAME' },
        { materialId: 'mat-end', role: 'LAST_FRAME' },
      ],
      referenceImageRoles: ['FIRST_FRAME', 'LAST_FRAME'],
      generationOptions: { prompt_extend: false },
    })
    await handleToolboxVideoTask(flfOverrideJob)
    expect(utilsMock.resolveVideoSourceFromGeneration).toHaveBeenLastCalledWith(
      flfOverrideJob,
      expect.objectContaining({
        options: expect.objectContaining({
          promptExtend: false,
          generationMode: 'firstlastframe',
        }),
      }),
    )

    const seedanceJob = buildJob(TASK_TYPE.TOOLBOX_VIDEO, {
      title: 'Seedance 不附带 promptExtend',
      prompt: '城市夜景延时',
      videoModel: 'topenrouter::doubao-seedance-2-5-260628',
      inputMode: 'text',
    })
    await handleToolboxVideoTask(seedanceJob)
    const seedanceCall = (utilsMock.resolveVideoSourceFromGeneration.mock.calls.at(-1) as unknown[] | undefined)?.[1] as {
      options: Record<string, unknown>
    }
    expect(seedanceCall.options).not.toHaveProperty('promptExtend')
    expect(seedanceCall.options.generateAudio).toBe(true)

    const mutedJob = buildJob(TASK_TYPE.TOOLBOX_VIDEO, {
      title: '显式关闭声音',
      prompt: '城市夜景延时',
      videoModel: 'kuaizi::doubao-seedance-2-5-260628',
      inputMode: 'text',
      generateAudio: false,
    })
    await handleToolboxVideoTask(mutedJob)
    const mutedCall = (utilsMock.resolveVideoSourceFromGeneration.mock.calls.at(-1) as unknown[] | undefined)?.[1] as {
      options: Record<string, unknown>
    }
    expect(mutedCall.options.generateAudio).toBe(false)
  })
})
