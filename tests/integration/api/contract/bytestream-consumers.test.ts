import { readFileSync } from 'node:fs'
import path from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Job } from 'bullmq'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildMockRequest } from '../../../helpers/request'
import type { PlatformServiceConfigResponse } from '@/lib/platform-services/config'
import type { PlatformModelRouteEntry } from '@/lib/service-config'
import { TASK_TYPE, type TaskJobData } from '@/lib/task/types'

const state = vi.hoisted(() => ({
  userId: 'internal-1',
  routes: [] as PlatformModelRouteEntry[],
  providerConfig: {
    id: 'bytestream',
    name: 'ByteStream',
    apiKey: 'bs-test-key-1',
    baseUrl: 'https://aiapi.bytestream.com.cn',
  },
  submitTaskCalls: [] as Array<Record<string, unknown>>,
}))

const prismaMock = vi.hoisted(() => ({
  project: {
    findMany: vi.fn(async () => [{ id: 'project-1', name: 'Project 1', workId: 'work-1' }]),
  },
  user: {
    findMany: vi.fn(async () => [{ id: 'internal-1' }]),
  },
  userPreference: {
    findUnique: vi.fn(async () => null),
  },
  novelPromotionProject: {
    findUnique: vi.fn(async () => null),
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
  novelPromotionCharacter: {
    findFirst: vi.fn(async () => ({
      id: 'char-1',
      name: '顾沉舟',
      appearances: [{ imageUrl: 'https://cdn.example/char-1.png' }],
    })),
  },
  frameosToolboxAsset: {
    create: vi.fn(async () => ({ id: 'tb-asset-1', status: 'pending' })),
    findFirst: vi.fn(async () => ({
      id: 'tb-asset-1',
      userId: state.userId,
      projectId: 'project-1',
      type: 'video',
      bizType: 'video_generation',
      params: {},
    })),
    findMany: vi.fn(async () => []),
    update: vi.fn(async () => ({ id: 'tb-asset-1' })),
    updateMany: vi.fn(async () => ({ count: 1 })),
    upsert: vi.fn(async () => ({ id: 'tb-asset-1', status: 'pending', externalId: null })),
  },
  frameosMaterial: {
    findFirst: vi.fn(async () => null),
    findMany: vi.fn(async () => []),
  },
}))

const apiConfigMocks = vi.hoisted(() => ({
  resolveModelSelection: vi.fn(async (_userId: string, modelKey: string) => {
    const routed = state.routes.find((entry) => entry.key === modelKey && entry.enabled)
    const effective = routed ? routed.targetModelKey : modelKey
    const separator = effective.indexOf('::')
    return {
      modelKey: effective,
      provider: separator > 0 ? effective.slice(0, separator) : '',
      modelId: separator > 0 ? effective.slice(separator + 2) : effective,
    }
  }),
  getProviderConfig: vi.fn(async () => state.providerConfig),
  getProviderKey: (value: string) => value.split(':')[0],
}))

const submitTaskMock = vi.hoisted(() =>
  vi.fn(async (input: Record<string, unknown>) => {
    state.submitTaskCalls.push(input)
    return { taskId: `task-${state.submitTaskCalls.length}`, async: true as const }
  }),
)

const workerUtilsMock = vi.hoisted(() => ({
  assertTaskActive: vi.fn(async () => undefined),
  getTaskExistingExternalId: vi.fn(async () => null),
  resolveVideoSourceFromGeneration: vi.fn(async (
    _job: unknown,
    _params: {
      userId: string
      modelId: string
      imageUrl: string
      options: Record<string, unknown>
    },
  ) => ({
    url: 'https://cdn.bytestream.com.cn/videos/result.mp4',
    durationSeconds: 5,
    resolution: '720p',
  })),
  uploadVideoSourceToCos: vi.fn(async () => 'video/bytestream-out.mp4'),
}))

const seedanceCharAssetMock = vi.hoisted(() => ({
  ensureSeedanceCharacterAsset: vi.fn(async () => ({
    assetId: 'asset-20260701111803-yqveg',
    assetUri: 'asset://asset-20260701111803-yqveg',
    appearanceId: 'appearance-1',
  })),
}))

function buildPlatformConfig(): PlatformServiceConfigResponse {
  return {
    sourceFile: 'memory://bytestream-consumers-test',
    updatedAt: null,
    providers: [
      { id: 'openlux', name: 'OpenLux', baseUrl: 'https://api.openlux.ai/v1', hasApiKey: true },
      { id: 'kuaizi', name: 'Kuaizi', baseUrl: 'https://aiopenapi.kuaizi.cn', hasApiKey: true },
      { id: 'topenrouter', name: 'TopenRouter', baseUrl: 'https://tp-api.chinadatapay.com:8000', hasApiKey: true },
      { id: 'bytestream', name: 'ByteStream', baseUrl: 'https://aiapi.bytestream.com.cn', hasApiKey: true },
      { id: 'ark', name: '火山方舟 Ark', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', hasApiKey: true },
    ],
    models: [
      { modelKey: 'bytestream::wan3.0-video', name: 'Wan 3.0', type: 'video', provider: 'bytestream', modelId: 'wan3.0-video' },
      { modelKey: 'bytestream::wan3.0-video-prime', name: 'Wan 3.0 Prime', type: 'video', provider: 'bytestream', modelId: 'wan3.0-video-prime' },
      { modelKey: 'bytestream::Happywan', name: 'HappyWan', type: 'video', provider: 'bytestream', modelId: 'Happywan' },
      { modelKey: 'bytestream::Happywan-prime', name: 'HappyWan Prime', type: 'video', provider: 'bytestream', modelId: 'Happywan-prime' },
      { modelKey: 'bytestream::doubao-seedance-2-0', name: 'Seedance 2.0', type: 'video', provider: 'bytestream', modelId: 'doubao-seedance-2-0' },
      { modelKey: 'bytestream::doubao-seedance-2-0-fast', name: 'Seedance 2.0 Fast', type: 'video', provider: 'bytestream', modelId: 'doubao-seedance-2-0-fast' },
      { modelKey: 'bytestream::doubao-seedance-2-0-mini', name: 'Seedance 2.0 Mini', type: 'video', provider: 'bytestream', modelId: 'doubao-seedance-2-0-mini' },
      { modelKey: 'bytestream::doubao-seedance-2-5', name: 'Seedance 2.5', type: 'video', provider: 'bytestream', modelId: 'doubao-seedance-2-5' },
      { modelKey: 'bytestream::doubao-seedance-2-5-flash', name: 'Seedance 2.5 Flash', type: 'video', provider: 'bytestream', modelId: 'doubao-seedance-2-5-flash' },
    ],
    defaultModels: {
      analysisModel: '',
      characterModel: '',
      locationModel: '',
      storyboardModel: '',
      editModel: '',
      videoModel: 'bytestream::doubao-seedance-2-5',
      audioModel: '',
      lipSyncModel: '',
    },
    catalogRoutes: state.routes,
    customerRouteOverrides: {},
    businessModels: [],
    modelRouting: {} as PlatformServiceConfigResponse['modelRouting'],
    modelEnabled: {
      'bytestream::wan3.0-video': true,
      'bytestream::wan3.0-video-prime': true,
      'bytestream::Happywan': true,
      'bytestream::Happywan-prime': true,
      'bytestream::doubao-seedance-2-0': true,
      'bytestream::doubao-seedance-2-0-fast': true,
      'bytestream::doubao-seedance-2-0-mini': true,
      'bytestream::doubao-seedance-2-5': true,
      'bytestream::doubao-seedance-2-5-flash': true,
    },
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

vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    React.createElement('a', { href: typeof href === 'string' ? href : '#' }, children)
  ),
  usePathname: () => '/admin',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/api-auth', () => ({
  isErrorResponse: (value: unknown) => value instanceof Response,
  requireUserAuth: vi.fn(async () => ({
    session: { user: { id: state.userId, name: 'Tester', role: state.userId === 'internal-1' ? 'admin' : 'user' } },
  })),
  requireProjectAuthLight: vi.fn(async () => ({
    session: { user: { id: state.userId, name: 'Tester', role: state.userId === 'internal-1' ? 'admin' : 'user' } },
  })),
}))
vi.mock('@/lib/platform-services/config', () => ({
  getPlatformServiceConfigResponse: vi.fn(() => buildPlatformConfig()),
}))
vi.mock('@/lib/service-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/service-config')>()),
  getServiceLlmConfig: vi.fn(() => ({ catalogRoutes: state.routes })),
}))
vi.mock('@/lib/config-service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config-service')>()),
  getProjectModelConfig: vi.fn(async () => ({
    videoModel: 'bytestream::doubao-seedance-2-5',
    capabilityDefaults: {},
    capabilityOverrides: {},
  })),
}))
vi.mock('@/lib/api-config', () => apiConfigMocks)
vi.mock('@/lib/task/submitter', () => ({ submitTask: submitTaskMock }))
vi.mock('@/lib/task/resolve-locale', () => ({ resolveRequiredTaskLocale: vi.fn(() => 'zh') }))
vi.mock('@/lib/task/has-output', () => ({ hasPanelVideoOutput: vi.fn(async () => false) }))
vi.mock('@/lib/payments/entitlements', () => ({
  assertWorkspaceBatchSizeAllowed: vi.fn(async () => undefined),
}))
vi.mock('@/lib/workers/shared', () => ({ reportTaskProgress: vi.fn(async () => undefined) }))
vi.mock('@/lib/workers/utils', () => workerUtilsMock)
vi.mock('@/lib/workers/retry-state', () => ({ workerTaskWillRetry: vi.fn(() => false) }))
vi.mock('@/lib/workers/video-poster-warmup', () => ({ warmVideoPoster: vi.fn(async () => null) }))
vi.mock('@/lib/frameos/material-service', () => ({
  registerFrameosMaterial: vi.fn(async () => ({ id: 'mat-video-1', metadata: {} })),
}))
vi.mock('@/lib/frameos/material-ownership', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/frameos/material-ownership')>()),
  ownedMaterialScope: vi.fn(() => ({ projectId: 'project-1' })),
}))
vi.mock('@/lib/canvas/toolbox-node-binding', () => ({
  projectCanvasToolboxTaskTerminal: vi.fn(async () => undefined),
}))
vi.mock('@/lib/media/outbound-image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/media/outbound-image')>()),
  normalizeReferenceImagesForGeneration: vi.fn(async (urls: string[]) => urls.map((url) => `https://cdn.example/${url}`)),
  normalizeToPublicImageUrlForGeneration: vi.fn(async (url: string) => `https://cdn.example/${url}`),
  normalizeToOriginalMediaUrl: vi.fn(async (url: string) => `https://cdn.example/${url}`),
}))
vi.mock('@/lib/media/video-audio', () => ({
  extractVoiceAudioFromVideo: vi.fn(async () => Buffer.from('mp3-bytes')),
}))
vi.mock('@/lib/storage', () => ({
  getObjectBuffer: vi.fn(async () => Buffer.from('mp4-bytes')),
  generateUniqueKey: vi.fn((prefix: string, ext: string) => `${prefix}/audition.${ext}`),
  uploadObject: vi.fn(async (_buf: Buffer, key: string) => key),
}))
vi.mock('@/lib/media/service', () => ({
  resolveMediaRefFromLegacyValue: vi.fn(async () => null),
}))
vi.mock('@/lib/novel-promotion/seedance-character-asset', () => seedanceCharAssetMock)

import {
  normalizeSeedanceImageReference,
  normalizeSeedanceMediaReference,
  readSeedanceAssetUri,
} from '@/lib/media/seedance-reference'
import { getSeedanceAssetsProvider } from '@/lib/volcengine/seedance-assets-provider'
import { BytestreamAssetsClient } from '@/lib/providers/bytestream/assets'
import {
  canvasVideoAspectRatioOptions,
  isBopbopHappywanVideoModelKey,
  isBytestreamHappywanVideoModelKey,
  isBytestreamSeedance20VideoModelKey,
  isBytestreamWanVideoModelKey,
  isSeedance25VideoModelKey,
  resolveVideoModelSurfaceFlags,
} from '@/lib/canvas/generator-options'
import { handleToolboxVideoTask } from '@/lib/workers/handlers/toolbox-video-task-handler'
import { compactControlModelLabel } from '@/components/batch-workflow/workflow-client-utils'
import { POST as postGenerateVideo } from '@/app/api/novel-promotion/[projectId]/generate-video/route'
import { POST as postCharacterAudition } from '@/app/api/novel-promotion/[projectId]/character-audition/route'
import { PROVIDER_DISPLAY_NAMES } from '@/components/admin/platform-admin-services'
import { PlatformAdminServicesPanels } from '@/components/admin/PlatformAdminServicesPanels'

function buildToolboxVideoJob(payload: Record<string, unknown>): Job<TaskJobData> {
  return {
    data: {
      taskId: 'task-bs-1',
      userId: state.userId,
      projectId: 'project-1',
      targetType: 'FrameosToolboxAsset',
      targetId: 'tb-asset-1',
      type: TASK_TYPE.TOOLBOX_VIDEO,
      locale: 'zh',
      payload,
    },
  } as unknown as Job<TaskJobData>
}

describe('bytestream consumer contracts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.userId = 'internal-1'
    state.routes = []
    state.submitTaskCalls = []
    state.providerConfig = {
      id: 'bytestream',
      name: 'ByteStream',
      apiKey: 'bs-test-key-1',
      baseUrl: 'https://aiapi.bytestream.com.cn',
    }
    prismaMock.frameosToolboxAsset.findFirst.mockResolvedValue({
      id: 'tb-asset-1',
      userId: state.userId,
      projectId: 'project-1',
      type: 'video',
      bizType: 'video_generation',
      params: {},
    })
  })

  it('validates asset:// URIs for bytestream Seedance models and rejects non-Seedance models', async () => {
    for (const modelKey of [
      'bytestream::doubao-seedance-2-0',
      'bytestream::doubao-seedance-2-0-fast',
      'bytestream::doubao-seedance-2-0-mini',
      'bytestream::doubao-seedance-2-5',
      'bytestream::doubao-seedance-2-5-flash',
    ]) {
      expect(readSeedanceAssetUri('asset://asset-20260701111803-yqveg', modelKey)).toBe('asset://asset-20260701111803-yqveg')
      expect(readSeedanceAssetUri('asset://char_01', modelKey)).toBe('asset://char_01')
      expect(readSeedanceAssetUri('https://cdn.example/a.png', modelKey)).toBeNull()
      expect(() => readSeedanceAssetUri('asset://bad/path', modelKey)).toThrow('SEEDANCE_ASSET_URI_INVALID')
      expect(() => readSeedanceAssetUri('asset://', modelKey)).toThrow('SEEDANCE_ASSET_URI_INVALID')
    }

    for (const nonSeedance of [
      'bytestream::Happywan',
      'bytestream::Happywan-prime',
      'bytestream::wan3.0-video',
      'bytestream::wan3.0-video-prime',
    ]) {
      expect(() => readSeedanceAssetUri('asset://asset-123', nonSeedance)).toThrow('SEEDANCE_ASSET_PROVIDER_UNSUPPORTED')
    }

    expect(await normalizeSeedanceImageReference('asset://asset-20260701111803-yqveg', 'bytestream::doubao-seedance-2-5'))
      .toBe('asset://asset-20260701111803-yqveg')
    expect(await normalizeSeedanceMediaReference('asset://asset-20260701111803-yqveg', 'bytestream::doubao-seedance-2-0'))
      .toBe('asset://asset-20260701111803-yqveg')
  })

  it('selects BytestreamAssetsClient with isolated bytestream scope digest', async () => {
    const first = await getSeedanceAssetsProvider({
      userId: 'internal-1',
      projectId: 'project-1',
      modelKey: 'bytestream::doubao-seedance-2-5',
    })
    expect(first.client).toBeInstanceOf(BytestreamAssetsClient)
    expect(first.projectName).toBe('')
    expect(first.scope).toMatch(/^bytestream:[a-f0-9]{64}$/)
    expect(first.scope).not.toContain('bs-test-key-1')

    state.providerConfig = {
      ...state.providerConfig,
      apiKey: 'bs-test-key-2',
    }
    const second = await getSeedanceAssetsProvider({
      userId: 'internal-1',
      projectId: 'project-1',
      modelKey: 'bytestream::doubao-seedance-2-0',
    })
    expect(second.scope).toMatch(/^bytestream:[a-f0-9]{64}$/)
    expect(second.scope).not.toBe(first.scope)

    state.providerConfig = {
      ...state.providerConfig,
      baseUrl: 'https://custom-gateway.bytestream.com.cn',
    }
    const third = await getSeedanceAssetsProvider({
      userId: 'internal-1',
      projectId: 'project-1',
      modelKey: 'bytestream::doubao-seedance-2-5-flash',
    })
    expect(third.scope).not.toBe(second.scope)

    vi.clearAllMocks()
    await expect(getSeedanceAssetsProvider({
      userId: 'internal-1',
      projectId: 'project-1',
      modelKey: 'bytestream::Happywan',
    })).rejects.toThrow('SEEDANCE_ASSETS_PROVIDER_UNSUPPORTED')
    expect(apiConfigMocks.getProviderConfig).not.toHaveBeenCalled()
  })

  it('resolves capability surface flags for ByteStream HappyWan, Seedance 2.0/2.5, Wan3, and preserves BopBop HappyWan emptiness', () => {
    expect(isBytestreamHappywanVideoModelKey('bytestream::Happywan')).toBe(true)
    expect(isBytestreamHappywanVideoModelKey('bytestream::Happywan-prime')).toBe(true)
    expect(isBytestreamHappywanVideoModelKey('bytestream::happywan')).toBe(true)
    expect(isBytestreamHappywanVideoModelKey('bopbop::happywan')).toBe(false)

    expect(isBytestreamSeedance20VideoModelKey('bytestream::doubao-seedance-2-0')).toBe(true)
    expect(isBytestreamSeedance20VideoModelKey('bytestream::doubao-seedance-2-0-fast')).toBe(true)
    expect(isBytestreamSeedance20VideoModelKey('bytestream::doubao-seedance-2-0-mini')).toBe(true)
    expect(isBytestreamSeedance20VideoModelKey('bytestream::doubao-seedance-2-5')).toBe(false)

    expect(isBytestreamWanVideoModelKey('bytestream::wan3.0-video')).toBe(true)
    expect(isBytestreamWanVideoModelKey('bytestream::wan3.0-video-prime')).toBe(true)
    expect(isBytestreamWanVideoModelKey('bytestream::Happywan')).toBe(false)

    expect(isSeedance25VideoModelKey('bytestream::doubao-seedance-2-5')).toBe(true)
    expect(isSeedance25VideoModelKey('bytestream::doubao-seedance-2-5-flash')).toBe(true)
    expect(isSeedance25VideoModelKey('bytestream::doubao-seedance-2-0')).toBe(false)
    expect(isSeedance25VideoModelKey('bytestream::Happywan-prime')).toBe(false)

    for (const key of ['bytestream::Happywan', 'bytestream::Happywan-prime', 'nori::happywan-prime']) {
      expect(resolveVideoModelSurfaceFlags(key)).toEqual({
        supportsOmniReferenceTaskMode: true,
        omniReferenceTaskModes: ['auto', 'reference', 'edit', 'extend'],
        supportsAdaptiveAspectRatio: true,
        supportsAudioOnlyReference: true,
        supportsFirstFrame: true,
      })
      expect(canvasVideoAspectRatioOptions(key, 'text')).toContain('adaptive')
      expect(canvasVideoAspectRatioOptions(key, 'firstlastframe')).toEqual(['adaptive'])
    }

    for (const bopHw of ['bopbop::happywan', 'bopbop::happywan-nv', 'bopbop::happywan-fixed-nv']) {
      expect(isBopbopHappywanVideoModelKey(bopHw)).toBe(true)
      expect(resolveVideoModelSurfaceFlags(bopHw)).toEqual({
        supportsOmniReferenceTaskMode: false,
        omniReferenceTaskModes: [],
        supportsAdaptiveAspectRatio: false,
        supportsAudioOnlyReference: false,
        supportsFirstFrame: false,
      })
      expect(canvasVideoAspectRatioOptions(bopHw, 'text')).not.toContain('adaptive')
    }

    for (const key of [
      'bytestream::doubao-seedance-2-0',
      'bytestream::doubao-seedance-2-0-fast',
      'bytestream::doubao-seedance-2-0-mini',
      'bytestream::wan3.0-video',
      'bytestream::wan3.0-video-prime',
    ]) {
      expect(resolveVideoModelSurfaceFlags(key)).toEqual({
        supportsOmniReferenceTaskMode: false,
        omniReferenceTaskModes: [],
        supportsAdaptiveAspectRatio: true,
        supportsAudioOnlyReference: true,
        supportsFirstFrame: true,
      })
      expect(canvasVideoAspectRatioOptions(key, 'text')).toContain('adaptive')
    }

    for (const key of ['bytestream::doubao-seedance-2-5', 'bytestream::doubao-seedance-2-5-flash']) {
      expect(resolveVideoModelSurfaceFlags(key)).toEqual({
        supportsOmniReferenceTaskMode: true,
        omniReferenceTaskModes: ['auto', 'edit', 'extend'],
        supportsAdaptiveAspectRatio: true,
        supportsAudioOnlyReference: true,
        supportsFirstFrame: true,
      })
      expect(canvasVideoAspectRatioOptions(key, 'text')).toContain('adaptive')
    }
  })

  it('handles ByteStream HappyWan task modes, private Seedance character auditions, and retry boundaries in toolbox worker', async () => {
    // 1. HappyWan reference mode works with images/audios only (without referenceVideos)
    await handleToolboxVideoTask(buildToolboxVideoJob({
      prompt: '主角站在雨夜街头微笑',
      videoModel: 'bytestream::Happywan-prime',
      inputMode: 'text',
      omniReferenceTaskType: 'reference',
      referenceImages: ['images/hero.png'],
      referenceAudios: ['audio/voice.mp3'],
      duration: 45,
      resolution: '1080p',
      aspectRatio: '16:9',
    }))
    const refReq = workerUtilsMock.resolveVideoSourceFromGeneration.mock.calls.at(-1)![1]
    expect(refReq.options.omniReferenceTaskType).toBe('reference')
    expect(refReq.options.aspectRatio).toBe('16:9')
    expect(refReq.options.duration).toBe(45)
    expect(refReq.options).not.toHaveProperty('promptExtend')

    // 2. HappyWan edit/extend require video and force adaptive ratio
    await handleToolboxVideoTask(buildToolboxVideoJob({
      prompt: '改成冷色调霓虹质感',
      videoModel: 'bytestream::Happywan',
      inputMode: 'text',
      omniReferenceTaskType: 'edit',
      referenceVideos: ['videos/clip.mp4'],
      duration: 12,
      resolution: '720p',
      aspectRatio: '16:9',
    }))
    const editReq = workerUtilsMock.resolveVideoSourceFromGeneration.mock.calls.at(-1)![1]
    expect(editReq.options.omniReferenceTaskType).toBe('edit')
    expect(editReq.options.aspectRatio).toBe('adaptive')
    expect(editReq.options.duration).toBe(12)

    await handleToolboxVideoTask(buildToolboxVideoJob({
      prompt: '继续往后延长镜头',
      videoModel: 'bytestream::Happywan-prime',
      inputMode: 'text',
      omniReferenceTaskType: 'extend',
      referenceVideos: ['videos/clip.mp4'],
      duration: 10,
      resolution: '1080p',
      aspectRatio: '16:9',
    }))
    const extendReq = workerUtilsMock.resolveVideoSourceFromGeneration.mock.calls.at(-1)![1]
    expect(extendReq.options.omniReferenceTaskType).toBe('extend')
    expect(extendReq.options.aspectRatio).toBe('adaptive')
    expect(extendReq.options.duration).toBe(10)

    await handleToolboxVideoTask(buildToolboxVideoJob({
      prompt: '首尾帧平稳过渡',
      videoModel: 'bytestream::Happywan',
      inputMode: 'firstlastframe',
      referenceImages: ['images/start.png', 'images/end.png'],
      referenceImageRoles: ['FIRST_FRAME', 'LAST_FRAME'],
      referenceMaterials: [
        { materialId: 'mat-1', role: 'FIRST_FRAME' },
        { materialId: 'mat-2', role: 'LAST_FRAME' },
      ],
      duration: 6,
      resolution: '720p',
      aspectRatio: '16:9',
    }))
    const flfReq = workerUtilsMock.resolveVideoSourceFromGeneration.mock.calls.at(-1)![1]
    expect(flfReq.imageUrl).toBe('https://cdn.example/images/start.png')
    expect(flfReq.options.lastFrameImageUrl).toBe('https://cdn.example/images/end.png')
    expect(flfReq.options.generationMode).toBe('firstlastframe')
    expect(flfReq.options).not.toHaveProperty('promptExtend')

    await handleToolboxVideoTask(buildToolboxVideoJob({
      prompt: 'Wan 3.0 默认关闭提示词扩写',
      videoModel: 'bytestream::wan3.0-video',
      inputMode: 'text',
      duration: 5,
      resolution: '720p',
      aspectRatio: '16:9',
    }))
    const wanReq = workerUtilsMock.resolveVideoSourceFromGeneration.mock.calls.at(-1)![1]
    expect(wanReq.options.promptExtend).toBe(false)

    await handleToolboxVideoTask(buildToolboxVideoJob({
      prompt: '只传图但误选 edit 模式',
      videoModel: 'bytestream::Happywan',
      inputMode: 'text',
      omniReferenceTaskType: 'edit',
      referenceImages: ['images/hero.png'],
      duration: 8,
      resolution: '720p',
      aspectRatio: '9:16',
    }))
    const editNoVideoReq = workerUtilsMock.resolveVideoSourceFromGeneration.mock.calls.at(-1)![1]
    expect(editNoVideoReq.options.omniReferenceTaskType).toBeUndefined()
    expect(editNoVideoReq.options.aspectRatio).toBe('9:16')

    // 3. HappyWan bypasses Seedance 2.5 TaskTypeConstraint retry while bytestream Seedance 2.5 retries once
    workerUtilsMock.resolveVideoSourceFromGeneration.mockRejectedValueOnce(
      new Error('TaskTypeConstraint: Seedance identified your task as video edit and duration must be -1'),
    )
    await expect(handleToolboxVideoTask(buildToolboxVideoJob({
      prompt: '视频参考',
      videoModel: 'bytestream::Happywan',
      inputMode: 'text',
      referenceVideos: ['videos/clip.mp4'],
      duration: 6,
      resolution: '720p',
      aspectRatio: '16:9',
    }))).rejects.toThrow(/TaskTypeConstraint/)

    workerUtilsMock.resolveVideoSourceFromGeneration
      .mockRejectedValueOnce(new Error('TaskTypeConstraint: Seedance identified your task as video edit and duration must be -1'))
      .mockResolvedValueOnce({
        url: 'https://cdn.bytestream.com.cn/videos/retried.mp4',
        durationSeconds: 6,
        resolution: '720p',
      })
    await handleToolboxVideoTask(buildToolboxVideoJob({
      prompt: '视频参考',
      videoModel: 'bytestream::doubao-seedance-2-5',
      inputMode: 'text',
      referenceVideos: ['videos/clip.mp4'],
      duration: 6,
      resolution: '720p',
      aspectRatio: '16:9',
    }))
    const retryReq = workerUtilsMock.resolveVideoSourceFromGeneration.mock.calls.at(-1)![1]
    expect(retryReq.options.omniReferenceTaskType).toBe('edit')
    expect(retryReq.options.aspectRatio).toBe('adaptive')

    // 4. ByteStream Seedance character audition resolves private asset:// URI
    prismaMock.frameosToolboxAsset.findFirst.mockResolvedValueOnce({
      id: 'tb-asset-1',
      userId: state.userId,
      projectId: 'project-1',
      type: 'video',
      bizType: 'character_audition',
      params: { characterId: 'char-1' },
    })
    await handleToolboxVideoTask(buildToolboxVideoJob({
      prompt: '@顾沉舟 说出开场白',
      videoModel: 'bytestream::doubao-seedance-2-5-flash',
      inputMode: 'reference',
      referenceImages: ['images/char-1.png'],
      referenceImageNames: ['顾沉舟'],
      duration: 5,
      resolution: '720p',
    }))
    expect(seedanceCharAssetMock.ensureSeedanceCharacterAsset).toHaveBeenCalledWith(expect.objectContaining({
      characterId: 'char-1',
      modelKey: 'bytestream::doubao-seedance-2-5-flash',
    }))
    const auditionReq = workerUtilsMock.resolveVideoSourceFromGeneration.mock.calls.at(-1)![1]
    expect(auditionReq.options.referenceImages).toEqual(['asset://asset-20260701111803-yqveg'])
  })

  it('formats compactControlModelLabel for ByteStream prefixes and HappyWan variants', () => {
    expect(compactControlModelLabel('ByteStream · Happywan')).toBe('HappyWan')
    expect(compactControlModelLabel('ByteStream · Happywan-prime')).toBe('HappyWan Prime')
    expect(compactControlModelLabel('bytestream | Happywan-prime')).toBe('HappyWan Prime')
    expect(compactControlModelLabel('bytestream / Happywan')).toBe('HappyWan')
    expect(compactControlModelLabel('ByteStream · doubao-seedance-2-5')).toBe('Seedance 2.5')
    expect(compactControlModelLabel('ByteStream · doubao-seedance-2-0')).toBe('Seedance 2.0')
    expect(compactControlModelLabel('ByteStream · wan3.0-video')).toBe('Wan 3.0')
    expect(compactControlModelLabel('定制高清视频 2.5')).toBe('定制高清视频 2.5')
  })

  it('validates ByteStream models on character-audition and generate-video routes', async () => {
    const reqContext = { params: Promise.resolve({ projectId: 'project-1' }) }

    for (const modelKey of [
      'bytestream::doubao-seedance-2-0',
      'bytestream::doubao-seedance-2-0-fast',
      'bytestream::doubao-seedance-2-0-mini',
      'bytestream::doubao-seedance-2-5',
      'bytestream::doubao-seedance-2-5-flash',
    ]) {
      state.submitTaskCalls = []
      const res = await postCharacterAudition(
        buildMockRequest({
          method: 'POST',
          path: '/api/novel-promotion/project-1/character-audition',
          body: { characterId: 'char-1', videoModel: modelKey, prompt: '试镜台词', locale: 'zh' },
        }),
        reqContext,
      )
      expect(res.status).toBe(200)
      const payload = state.submitTaskCalls[0].payload as Record<string, unknown>
      expect(payload.generateAudio).toBe(true)
      expect((payload.generationOptions as Record<string, unknown>).generateAudio).toBe(true)
    }

    for (const rejectedAuditionModel of [
      'bytestream::Happywan',
      'bytestream::Happywan-prime',
      'bytestream::wan3.0-video',
    ]) {
      const res = await postCharacterAudition(
        buildMockRequest({
          method: 'POST',
          path: '/api/novel-promotion/project-1/character-audition',
          body: { characterId: 'char-1', videoModel: rejectedAuditionModel, prompt: '试镜台词', locale: 'zh' },
        }),
        reqContext,
      )
      expect(res.status).toBe(400)
    }

    for (const { modelKey, generationOptions } of [
      { modelKey: 'bytestream::doubao-seedance-2-0', generationOptions: { resolution: '1080p', duration: 8 } },
      { modelKey: 'bytestream::doubao-seedance-2-5', generationOptions: { resolution: '1080p', duration: 15 } },
      { modelKey: 'bytestream::doubao-seedance-2-5-flash', generationOptions: { resolution: '720p', duration: 10 } },
      { modelKey: 'bytestream::Happywan', generationOptions: { resolution: '1080p', duration: 45 } },
      { modelKey: 'bytestream::Happywan-prime', generationOptions: { resolution: '720p', duration: 2 } },
      { modelKey: 'bytestream::wan3.0-video', generationOptions: { resolution: '1080p', duration: 20 } },
    ]) {
      state.submitTaskCalls = []
      const res = await postGenerateVideo(
        buildMockRequest({
          method: 'POST',
          path: '/api/novel-promotion/project-1/generate-video',
          body: {
            storyboardId: 'sb-1',
            panelIndex: 0,
            videoModel: modelKey,
            generationOptions,
            locale: 'zh',
          },
        }),
        reqContext,
      )
      expect(res.status).toBe(200)
      const payload = state.submitTaskCalls[0].payload as Record<string, unknown>
      expect((payload.generationOptions as Record<string, unknown>).generateAudio).toBe(true)
    }

    state.submitTaskCalls = []
    const flfRes = await postGenerateVideo(
      buildMockRequest({
        method: 'POST',
        path: '/api/novel-promotion/project-1/generate-video',
        body: {
          storyboardId: 'sb-1',
          panelIndex: 0,
          videoModel: 'bytestream::doubao-seedance-2-5',
          firstLastFrame: {
            flModel: 'bytestream::Happywan-prime',
            lastFrameImageUrl: 'https://cdn.example/last.png',
          },
          generationOptions: { resolution: '1080p', duration: 12 },
          locale: 'zh',
        },
      }),
      reqContext,
    )
    expect(flfRes.status).toBe(200)

    state.routes = [{
      key: 'nori::happywan-prime',
      type: 'video',
      displayName: 'HappyWan Prime',
      targetModelKey: 'bytestream::Happywan-prime',
      enabled: true,
      sortOrder: 1,
    }]
    state.userId = 'customer-1'
    state.submitTaskCalls = []
    const routedRes = await postGenerateVideo(
      buildMockRequest({
        method: 'POST',
        path: '/api/novel-promotion/project-1/generate-video',
        body: {
          storyboardId: 'sb-1',
          panelIndex: 0,
          videoModel: 'nori::happywan-prime',
          generationOptions: { resolution: '1080p', duration: 45 },
          locale: 'zh',
        },
      }),
      reqContext,
    )
    expect(routedRes.status).toBe(200)
    state.userId = 'internal-1'

    for (const { modelKey, generationOptions } of [
      { modelKey: 'bytestream::doubao-seedance-2-5-flash', generationOptions: { resolution: '1080p', duration: 5 } },
      { modelKey: 'bytestream::doubao-seedance-2-0-fast', generationOptions: { resolution: '1080p', duration: 5 } },
      { modelKey: 'bytestream::doubao-seedance-2-0', generationOptions: { resolution: '720p', duration: 2 } },
      { modelKey: 'bytestream::doubao-seedance-2-5', generationOptions: { resolution: '720p', duration: 31 } },
    ]) {
      const res = await postGenerateVideo(
        buildMockRequest({
          method: 'POST',
          path: '/api/novel-promotion/project-1/generate-video',
          body: {
            storyboardId: 'sb-1',
            panelIndex: 0,
            videoModel: modelKey,
            generationOptions,
            locale: 'zh',
          },
        }),
        reqContext,
      )
      expect(res.status).toBe(400)
    }
  })

  it('exposes clean ByteStream admin provider metadata and FosProductionShot character voice regex support', () => {
    expect(PROVIDER_DISPLAY_NAMES.bytestream).toBe('ByteStream')

    const html = renderToStaticMarkup(
      React.createElement(PlatformAdminServicesPanels, {
        section: 'providers',
        config: buildPlatformConfig(),
        usage: null,
        modelViewUsers: [],
        runtimeModelSummaries: {},
        openluxSnapshot: null,
        syncingOpenLux: false,
        rangeDays: 7,
        healthMap: new Map(),
        usageByProvider: new Map(),
        providerSecrets: {},
        openluxGroupSecrets: {},
        storageAccessKey: '',
        storageSecretKey: '',
        storageCdnAuthKey: '',
        probing: '',
        markConfig: vi.fn(),
        updateProvider: vi.fn(),
        setProviderSecrets: vi.fn(),
        setOpenluxGroupSecrets: vi.fn(),
        setStorageAccessKey: vi.fn(),
        setStorageSecretKey: vi.fn(),
        setStorageCdnAuthKey: vi.fn(),
        setDirty: vi.fn(),
        setRangeDays: vi.fn(),
        probe: vi.fn(),
        onSyncOpenLux: vi.fn(),
      }),
    )
    expect(html).toContain('is-bytestream')
    expect(html).toContain('视频服务（Wan 3.0 / HappyWan / Seedance 2.0 &amp; 2.5）')
    expect(html).toContain('<span>视频</span><span>首尾帧</span><span>多模态参考</span>')

    const css = readFileSync(path.join(process.cwd(), 'src/components/admin/admin-console.css'), 'utf8')
    expect(css).toContain('.nori-admin .nori-admin-provider.is-bytestream::before { background: var(--fos-hue-video); }')

    const shotSource = readFileSync(path.join(process.cwd(), 'src/components/frameos/views/FosProductionShot.tsx'), 'utf8')
    const regexMatch = shotSource.match(/const supportsCharacterReferenceAudio =[\s\S]*?(\/\^[^/]+\/i)\.test\(modelKey\)/)
    expect(regexMatch).not.toBeNull()
    const regex = new RegExp(regexMatch![1].slice(1, -2), 'i')
    expect(regex.test('bytestream::doubao-seedance-2-0')).toBe(true)
    expect(regex.test('bytestream::doubao-seedance-2-0-fast')).toBe(true)
    expect(regex.test('bytestream::doubao-seedance-2-0-mini')).toBe(true)
    expect(regex.test('bytestream::doubao-seedance-2-5')).toBe(true)
    expect(regex.test('bytestream::doubao-seedance-2-5-flash')).toBe(true)
    expect(regex.test('topenrouter::doubao-seedance-2-0')).toBe(true)
    expect(regex.test('bytestream::Happywan')).toBe(false)
  })
})
