import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildMockRequest } from '../../../helpers/request'
import type { PlatformServiceConfigResponse } from '@/lib/platform-services/config'
import type { PlatformModelRouteEntry } from '@/lib/service-config'
import { DEFAULT_WORKFLOW_MODEL_CONFIG } from '@/lib/batch-workflow/types'

const state = vi.hoisted(() => ({
  userId: 'internal-1',
  routes: [] as PlatformModelRouteEntry[],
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
  novelPromotionCharacter: {
    findFirst: vi.fn(async () => ({
      id: 'char-1',
      name: '顾沉舟',
      appearances: [{ imageUrl: 'https://cdn.example/char-1.png' }],
    })),
  },
  frameosToolboxAsset: {
    create: vi.fn(async () => ({ id: 'tb-asset-1', status: 'pending' })),
    findFirst: vi.fn(async () => null),
    findMany: vi.fn(async () => []),
    update: vi.fn(async () => ({ id: 'tb-asset-1' })),
    updateMany: vi.fn(async () => ({ count: 1 })),
    upsert: vi.fn(async () => ({ id: 'tb-asset-1', status: 'pending', externalId: null })),
  },
  frameosMaterial: {
    findFirst: vi.fn(async (): Promise<Record<string, unknown> | null> => null),
    findMany: vi.fn(async (): Promise<Array<Record<string, unknown>>> => []),
  },
}))

const submitTaskMock = vi.hoisted(() =>
  vi.fn(async (input: Record<string, unknown>) => {
    state.submitTaskCalls.push(input)
    return { taskId: 'task-consumer-1', async: true as const }
  }),
)

const modelSelectionMock = vi.hoisted(() => ({
  resolveModelSelection: vi.fn(async (_userId: string, modelKey: string) => {
    const routed = state.routes.find((entry) => entry.key === modelKey && entry.enabled)
    return { modelKey: routed ? routed.targetModelKey : modelKey }
  }),
}))

function buildPlatformConfig(): PlatformServiceConfigResponse {
  return {
    sourceFile: 'memory://test',
    updatedAt: null,
    providers: [
      { id: 'openlux', name: 'OpenLux', baseUrl: 'https://api.openlux.ai/v1', hasApiKey: true },
      { id: 'kuaizi', name: 'Kuaizi', baseUrl: 'https://aiopenapi.kuaizi.cn', hasApiKey: true },
      { id: 'topenrouter', name: 'TopenRouter', baseUrl: 'https://tp-api.chinadatapay.com:8000', hasApiKey: true },
      { id: 'ark', name: '火山方舟 Ark', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', hasApiKey: true },
      { id: 'bopbop', name: 'BopBop API', baseUrl: 'https://bopbop.tv', hasApiKey: true },
    ],
    models: [
      { modelKey: 'bopbop::gpt-image-2.5', name: 'GPT Image 2.5', type: 'image', provider: 'bopbop', modelId: 'gpt-image-2.5' },
      { modelKey: 'bopbop::gpt-image-2.5-sunburst', name: 'GPT Image 2.5 Sunburst', type: 'image', provider: 'bopbop', modelId: 'gpt-image-2.5-sunburst' },
      { modelKey: 'bopbop::seedance2.0', name: 'Seedance 2.0', type: 'video', provider: 'bopbop', modelId: 'seedance2.0' },
      { modelKey: 'bopbop::seedance2.0-fast', name: 'Seedance 2.0 Fast', type: 'video', provider: 'bopbop', modelId: 'seedance2.0-fast' },
      { modelKey: 'bopbop::seedance2.0-mini', name: 'Seedance 2.0 Mini', type: 'video', provider: 'bopbop', modelId: 'seedance2.0-mini' },
      { modelKey: 'bopbop::seedance2.5', name: 'Seedance 2.5', type: 'video', provider: 'bopbop', modelId: 'seedance2.5' },
      { modelKey: 'bopbop::seedance2.5-flash', name: 'Seedance 2.5 Flash', type: 'video', provider: 'bopbop', modelId: 'seedance2.5-flash' },
      { modelKey: 'bopbop::happywan', name: 'HappyWan 全能', type: 'video', provider: 'bopbop', modelId: 'happywan' },
      { modelKey: 'bopbop::happywan-nv', name: 'HappyWan 仅文生', type: 'video', provider: 'bopbop', modelId: 'happywan-nv' },
      { modelKey: 'bopbop::happywan-fixed-nv', name: 'HappyWan 仅文生按条', type: 'video', provider: 'bopbop', modelId: 'happywan-fixed-nv' },
      { modelKey: 'kuaizi::doubao-seedance-2-5-260628', name: 'Kuaizi Seedance 2.5', type: 'video', provider: 'kuaizi', modelId: 'doubao-seedance-2-5-260628' },
    ],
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
    catalogRoutes: state.routes,
    customerRouteOverrides: {},
    businessModels: [],
    modelRouting: {} as PlatformServiceConfigResponse['modelRouting'],
    modelEnabled: {
      'bopbop::gpt-image-2.5': true,
      'bopbop::gpt-image-2.5-sunburst': true,
      'bopbop::seedance2.0': true,
      'bopbop::seedance2.0-fast': true,
      'bopbop::seedance2.0-mini': true,
      'bopbop::seedance2.5': true,
      'bopbop::seedance2.5-flash': true,
      'bopbop::happywan': true,
      'bopbop::happywan-nv': true,
      'bopbop::happywan-fixed-nv': true,
      'kuaizi::doubao-seedance-2-5-260628': true,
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
vi.mock('@/lib/platform-services/health', () => ({
  getLatestServiceHealth: vi.fn(async () => []),
}))
vi.mock('@/lib/api-config', () => modelSelectionMock)
vi.mock('@/lib/task/submitter', () => ({
  submitTask: submitTaskMock,
}))
vi.mock('@/lib/task/service', () => ({
  cancelTask: vi.fn(async () => undefined),
}))
vi.mock('@/lib/frameos/workspace-actor', () => ({
  resolveWorkspaceActorScope: vi.fn(async () => ({
    actorId: 'internal-1',
    workspaceUserIds: ['internal-1'],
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
vi.mock('@/lib/audio/provider', () => ({
  resolveAudioGenerationAvailability: vi.fn(async () => ({ available: false, modes: [] })),
}))
vi.mock('@/lib/model3d/frameos-3d-provider', () => ({
  getFrameos3DModelAvailability: vi.fn(() => ({
    modelKey: 'tencent::hunyuan-3d',
    name: '3D',
    available: false,
    unavailableReason: 'not configured',
  })),
}))
vi.mock('@/lib/volcengine/video-understanding', () => ({
  getArkVideoUnderstandingConfig: vi.fn(() => ({ configured: false, model: '' })),
}))
vi.mock('@/components/ui/viewport-popover', () => ({
  ViewportPopover: ({ children }: { children: React.ReactNode }) => (
    React.createElement('div', { 'data-testid': 'popover' }, children)
  ),
}))

import { GET as getGenerationConfig } from '@/app/api/frameos/generation-config/route'
import { POST as postCharacterAudition } from '@/app/api/novel-promotion/[projectId]/character-audition/route'
import { POST as postToolboxGenerate } from '@/app/api/frameos/toolbox/generate/route'
import { ModelConfigPopover } from '@/components/batch-workflow/ModelConfigPopover'
import {
  BOPBOP_GPT_IMAGE_ASPECT_RATIOS,
  canvasImageAspectRatioOptions,
  canvasVideoAspectRatioOptions,
  isBopbopModelKey,
  isBopbopSeedanceVideoModelKey,
  normalizeCanvasImageGenerationOptions,
  normalizeCanvasVideoGenerationOptions,
  resolveVideoModelSurfaceFlags,
} from '@/lib/canvas/generator-options'

describe('bopbop consumer API and generator-option contracts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.userId = 'internal-1'
    state.routes = []
    state.submitTaskCalls = []
    prismaMock.frameosMaterial.findFirst.mockResolvedValue(null)
    prismaMock.frameosMaterial.findMany.mockResolvedValue([])
  })

  it('decouples Seedance 2.5 surface flags from adaptive ratio, extend mode, and first-frame across generator-options', () => {
    expect(resolveVideoModelSurfaceFlags('bopbop::seedance2.5')).toEqual({
      supportsOmniReferenceTaskMode: true,
      omniReferenceTaskModes: ['auto', 'edit'],
      supportsAdaptiveAspectRatio: false,
      supportsAudioOnlyReference: false,
      supportsFirstFrame: false,
    })
    expect(resolveVideoModelSurfaceFlags('bopbop::seedance2.5-flash')).toEqual({
      supportsOmniReferenceTaskMode: false,
      omniReferenceTaskModes: [],
      supportsAdaptiveAspectRatio: false,
      supportsAudioOnlyReference: false,
      supportsFirstFrame: false,
    })
    expect(resolveVideoModelSurfaceFlags('bopbop::seedance2.0')).toEqual({
      supportsOmniReferenceTaskMode: false,
      omniReferenceTaskModes: [],
      supportsAdaptiveAspectRatio: true,
      supportsAudioOnlyReference: false,
      supportsFirstFrame: false,
    })
    expect(resolveVideoModelSurfaceFlags('kuaizi::doubao-seedance-2-5-260628')).toEqual({
      supportsOmniReferenceTaskMode: true,
      omniReferenceTaskModes: ['auto', 'edit', 'extend'],
      supportsAdaptiveAspectRatio: true,
      supportsAudioOnlyReference: true,
      supportsFirstFrame: true,
    })

    expect(canvasVideoAspectRatioOptions('bopbop::seedance2.5', 'text')).not.toContain('adaptive')
    expect(canvasVideoAspectRatioOptions('bopbop::seedance2.5-flash', 'text')).not.toContain('adaptive')
    expect(canvasVideoAspectRatioOptions('bopbop::seedance2.0', 'text')).toContain('adaptive')
    expect(canvasVideoAspectRatioOptions('nori::norivideo2.5', 'text', false)).not.toContain('adaptive')

    for (const hwKey of ['bopbop::happywan', 'bopbop::happywan-nv', 'bopbop::happywan-fixed-nv'] as const) {
      expect(isBopbopModelKey(hwKey)).toBe(true)
      expect(isBopbopSeedanceVideoModelKey(hwKey)).toBe(false)
      expect(resolveVideoModelSurfaceFlags(hwKey)).toEqual({
        supportsOmniReferenceTaskMode: false,
        omniReferenceTaskModes: [],
        supportsAdaptiveAspectRatio: false,
        supportsAudioOnlyReference: false,
        supportsFirstFrame: false,
      })
      expect(canvasVideoAspectRatioOptions(hwKey, 'text')).not.toContain('adaptive')
    }
    expect(normalizeCanvasVideoGenerationOptions({ duration: 45 }, 'text').duration).toBe(45)
    expect(() => normalizeCanvasVideoGenerationOptions({ duration: 46 }, 'text')).toThrow(/4–45/)

    expect(canvasImageAspectRatioOptions('bopbop::gpt-image-2.5')).toEqual(BOPBOP_GPT_IMAGE_ASPECT_RATIOS)
    expect(canvasImageAspectRatioOptions('bopbop::gpt-image-2.5')).not.toContain('21:9')
    expect(normalizeCanvasImageGenerationOptions({ aspectRatio: '3:2' }, { modelKey: 'bopbop::gpt-image-2.5' }).aspectRatio).toBe('3:2')
    expect(() => normalizeCanvasImageGenerationOptions({ aspectRatio: '21:9' }, { modelKey: 'bopbop::gpt-image-2.5' })).toThrow(/图片比例/)
  })

  it('exposes decoupled bopbop capabilities and options from /api/frameos/generation-config, including Nori routes pointing to bopbop', async () => {
    state.routes = [
      {
        key: 'nori::norivideo2.5',
        type: 'video',
        displayName: 'Seedance 2.5',
        targetModelKey: 'bopbop::seedance2.5',
        enabled: true,
        isDefault: true,
        sortOrder: 1,
      },
      {
        key: 'nori::happywan',
        type: 'video',
        displayName: 'HappyWan 全能',
        targetModelKey: 'bopbop::happywan',
        enabled: true,
        sortOrder: 2,
      },
      {
        key: 'nori::happywan-fixed-nv',
        type: 'video',
        displayName: 'HappyWan 仅文生按条',
        targetModelKey: 'bopbop::happywan-fixed-nv',
        enabled: true,
        sortOrder: 3,
      },
    ]
    const response = await getGenerationConfig(
      buildMockRequest({ method: 'GET', path: '/api/frameos/generation-config' }),
      { params: Promise.resolve({}) },
    )
    expect(response.status).toBe(200)
    const body = await response.json() as {
      imageModels: Array<Record<string, unknown>>
      videoModels: Array<Record<string, unknown>>
    }

    const gptImage25 = body.imageModels.find((m) => m.modelKey === 'bopbop::gpt-image-2.5')
    const gptImageSunburst = body.imageModels.find((m) => m.modelKey === 'bopbop::gpt-image-2.5-sunburst')
    expect(gptImage25).toMatchObject({
      supportsInpaint: false,
      options: {
        resolution: ['1K'],
        aspectRatio: ['1:1', '3:2', '2:3', '16:9', '9:16', '4:3', '3:4'],
      },
    })
    expect(gptImageSunburst).toMatchObject({
      supportsInpaint: false,
      options: {
        resolution: ['1K', '2K', '4K'],
        aspectRatio: ['1:1', '3:2', '2:3', '16:9', '9:16', '4:3', '3:4'],
      },
    })

    const seedance25 = body.videoModels.find((m) => m.modelKey === 'bopbop::seedance2.5')
    expect(seedance25).toMatchObject({
      firstLastFrame: false,
      supportGenerateAudio: false,
      supportsFirstFrame: false,
      supportsOmniReferenceTaskMode: true,
      omniReferenceTaskModes: ['auto', 'edit'],
      supportsAdaptiveAspectRatio: false,
      supportsAudioOnlyReference: false,
    })
    const s25Opts = seedance25?.options as { duration?: number[]; aspectRatio?: string[] }
    expect(s25Opts.aspectRatio).not.toContain('adaptive')
    expect(s25Opts.duration).not.toContain(-1)
    expect(Math.min(...(s25Opts.duration || []))).toBe(4)
    expect(Math.max(...(s25Opts.duration || []))).toBe(30)

    const seedance25Flash = body.videoModels.find((m) => m.modelKey === 'bopbop::seedance2.5-flash')
    expect(seedance25Flash).toMatchObject({
      firstLastFrame: false,
      supportGenerateAudio: false,
      supportsFirstFrame: false,
      supportsOmniReferenceTaskMode: false,
      omniReferenceTaskModes: [],
      supportsAdaptiveAspectRatio: false,
    })

    const seedance20 = body.videoModels.find((m) => m.modelKey === 'bopbop::seedance2.0')
    expect(seedance20).toMatchObject({
      firstLastFrame: false,
      supportGenerateAudio: false,
      supportsFirstFrame: false,
      supportsOmniReferenceTaskMode: false,
      supportsAdaptiveAspectRatio: true,
    })
    const s20Opts = seedance20?.options as { duration?: number[]; aspectRatio?: string[] }
    expect(s20Opts.aspectRatio).toContain('adaptive')
    expect(s20Opts.duration).not.toContain(-1)
    expect(Math.max(...(s20Opts.duration || []))).toBe(15)

    for (const hwKey of ['bopbop::happywan', 'bopbop::happywan-nv', 'bopbop::happywan-fixed-nv'] as const) {
      const hw = body.videoModels.find((m) => m.modelKey === hwKey)
      expect(hw).toMatchObject({
        firstLastFrame: false,
        supportGenerateAudio: false,
        supportsFirstFrame: false,
        supportsOmniReferenceTaskMode: false,
        omniReferenceTaskModes: [],
        supportsAdaptiveAspectRatio: false,
        supportsAudioOnlyReference: false,
      })
      const hwOpts = hw?.options as { duration?: number[]; aspectRatio?: string[]; resolution?: string[] }
      expect(hwOpts.aspectRatio).toEqual(['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'])
      expect(hwOpts.aspectRatio).not.toContain('adaptive')
      expect(hwOpts.resolution).toEqual(['480p', '720p', '1080p'])
      expect(Math.min(...(hwOpts.duration || []))).toBe(4)
      expect(Math.max(...(hwOpts.duration || []))).toBe(45)
      const hwSchema = hw?.inputSchema as { image?: { max?: number }; video?: { max?: number }; audio?: { max?: number } }
      expect(hwSchema.image?.max).toBe(50)
      expect(hwSchema.audio?.max).toBe(10)
      expect(hwSchema.video?.max).toBe(hwKey === 'bopbop::happywan' ? 10 : 0)
    }

    const legacy25 = body.videoModels.find((m) => m.modelKey === 'kuaizi::doubao-seedance-2-5-260628')
    expect(legacy25).toMatchObject({
      supportGenerateAudio: true,
      supportsFirstFrame: true,
      supportsOmniReferenceTaskMode: true,
      omniReferenceTaskModes: ['auto', 'edit', 'extend'],
      supportsAdaptiveAspectRatio: true,
      supportsAudioOnlyReference: true,
    })

    // Customer viewer sees nori::norivideo2.5 routed to bopbop::seedance2.5 and inherits bopbop flags cleanly.
    state.userId = 'customer-1'
    const customerRes = await getGenerationConfig(
      buildMockRequest({ method: 'GET', path: '/api/frameos/generation-config' }),
      { params: Promise.resolve({}) },
    )
    expect(customerRes.status).toBe(200)
    const customerBody = await customerRes.json() as { videoModels: Array<Record<string, unknown>> }
    const customerS25 = customerBody.videoModels.find((m) => m.modelKey === 'nori::norivideo2.5')
    expect(customerS25).toMatchObject({
      firstLastFrame: false,
      supportGenerateAudio: false,
      supportsFirstFrame: false,
      supportsOmniReferenceTaskMode: true,
      omniReferenceTaskModes: ['auto', 'edit'],
      supportsAdaptiveAspectRatio: false,
      supportsAudioOnlyReference: false,
    })

    const customerHw = customerBody.videoModels.find((m) => m.modelKey === 'nori::happywan')
    expect(customerHw).toMatchObject({
      firstLastFrame: false,
      supportGenerateAudio: false,
      supportsFirstFrame: false,
      supportsOmniReferenceTaskMode: false,
      omniReferenceTaskModes: [],
      supportsAdaptiveAspectRatio: false,
      supportsAudioOnlyReference: false,
    })
    const customerHwOpts = customerHw?.options as { duration?: number[]; aspectRatio?: string[] }
    expect(customerHwOpts.aspectRatio).not.toContain('adaptive')
    expect(Math.max(...(customerHwOpts.duration || []))).toBe(45)

    const customerHwFixed = customerBody.videoModels.find((m) => m.modelKey === 'nori::happywan-fixed-nv')
    expect(customerHwFixed).toMatchObject({
      firstLastFrame: false,
      supportGenerateAudio: false,
      supportsFirstFrame: false,
      supportsAdaptiveAspectRatio: false,
      inputSchema: expect.objectContaining({
        video: expect.objectContaining({ max: 0 }),
      }),
    })
  })

  it('gates generateAudio in character-audition route based on runtime capabilities', async () => {
    const reqContext = { params: Promise.resolve({ projectId: 'project-1' }) }

    const bopbopRes = await postCharacterAudition(
      buildMockRequest({
        method: 'POST',
        path: '/api/novel-promotion/project-1/character-audition',
        body: { characterId: 'char-1', videoModel: 'bopbop::seedance2.5', prompt: '角色试镜台词', locale: 'zh' },
      }),
      reqContext,
    )
    expect(bopbopRes.status).toBe(200)
    const bopbopTask = state.submitTaskCalls[0].payload as Record<string, unknown>
    expect('generateAudio' in bopbopTask).toBe(false)
    expect('generateAudio' in (bopbopTask.generationOptions as Record<string, unknown>)).toBe(false)

    state.submitTaskCalls = []
    const kuaiziRes = await postCharacterAudition(
      buildMockRequest({
        method: 'POST',
        path: '/api/novel-promotion/project-1/character-audition',
        body: { characterId: 'char-1', videoModel: 'kuaizi::doubao-seedance-2-5-260628', prompt: '角色试镜台词', locale: 'zh' },
      }),
      reqContext,
    )
    expect(kuaiziRes.status).toBe(200)
    const kuaiziTask = state.submitTaskCalls[0].payload as Record<string, unknown>
    expect(kuaiziTask.generateAudio).toBe(true)
    expect((kuaiziTask.generationOptions as Record<string, unknown>).generateAudio).toBe(true)
  })

  it('enforces bopbop GPT Image ratio, resolution, and inpaint boundaries on /api/frameos/toolbox/generate', async () => {
    const okRes = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: '水墨山水图',
        type: 'image',
        modelKey: 'bopbop::gpt-image-2.5',
        prompt: '水墨山水画',
        options: { aspectRatio: '3:2', resolution: '1K' },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(okRes.status).toBe(200)

    const badRatioRes = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: '超宽幅',
        type: 'image',
        modelKey: 'bopbop::gpt-image-2.5',
        prompt: '超宽幅',
        options: { aspectRatio: '21:9', resolution: '1K' },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(badRatioRes.status).toBe(400)

    const badResRes = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: '不支持2K',
        type: 'image',
        modelKey: 'bopbop::gpt-image-2.5',
        prompt: '不支持2K',
        options: { aspectRatio: '16:9', resolution: '2K' },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(badResRes.status).toBe(400)

    const sunburstOk = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: '高清海报',
        type: 'image',
        modelKey: 'bopbop::gpt-image-2.5-sunburst',
        prompt: '高清海报',
        options: { aspectRatio: '2:3', resolution: '4K' },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(sunburstOk.status).toBe(200)

    prismaMock.frameosMaterial.findFirst.mockResolvedValue({
      id: 'mask-1',
      type: 'image',
      status: 'ready',
      storageKey: 'masks/m.png',
    })
    const inpaintRes = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: '重绘局部',
        type: 'image',
        modelKey: 'bopbop::gpt-image-2.5',
        processType: 'image_edit',
        maskMaterialId: 'mask-1',
        referenceMaterialIds: ['img-1'],
        prompt: '重绘局部',
        options: { aspectRatio: '1:1', resolution: '1K' },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(inpaintRes.status).toBe(400)
  })

  it('enforces bopbop Seedance edit, adaptive, generateAudio, and inputMode=image rules on /api/frameos/toolbox/generate', async () => {
    prismaMock.frameosMaterial.findMany.mockResolvedValue([
      {
        id: 'vid-1',
        type: 'video',
        title: '原视频',
        storageKey: 'videos/src.mp4',
        resultUrl: null,
        status: 'ready',
        metadata: { durationSeconds: 6 },
      },
    ])

    const editOk = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: '视频重绘',
        type: 'video',
        modelKey: 'bopbop::seedance2.5',
        inputMode: 'text',
        referenceMaterialIds: ['vid-1'],
        prompt: '把主体变成蓝色机械风格',
        options: {
          omniReferenceTaskType: 'edit',
          aspectRatio: 'adaptive',
          resolution: '720p',
          duration: 6,
          generateAudio: false,
        },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(editOk.status).toBe(200)
    const editPayload = state.submitTaskCalls[0].payload as Record<string, unknown>
    expect('aspectRatio' in editPayload).toBe(false)
    expect('generateAudio' in editPayload).toBe(false)
    expect('aspectRatio' in (editPayload.generationOptions as Record<string, unknown>)).toBe(false)
    expect('generateAudio' in (editPayload.generationOptions as Record<string, unknown>)).toBe(false)

    const extendRejected = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: '延长镜头',
        type: 'video',
        modelKey: 'bopbop::seedance2.5',
        inputMode: 'text',
        referenceMaterialIds: ['vid-1'],
        prompt: '延长镜头',
        options: { omniReferenceTaskType: 'extend', resolution: '720p', duration: 6 },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(extendRejected.status).toBe(400)

    const flashEditRejected = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: 'Flash编辑拒绝',
        type: 'video',
        modelKey: 'bopbop::seedance2.5-flash',
        inputMode: 'text',
        referenceMaterialIds: ['vid-1'],
        prompt: '编辑视频',
        options: { omniReferenceTaskType: 'edit', resolution: '720p', duration: 6 },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(flashEditRejected.status).toBe(400)

    const seedance20VideoRef1080pRejected = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: '2.0 1080p视频参考拒绝',
        type: 'video',
        modelKey: 'bopbop::seedance2.0',
        inputMode: 'text',
        referenceMaterialIds: ['vid-1'],
        prompt: '参考视频生成',
        options: { aspectRatio: 'adaptive', resolution: '1080p', duration: 6 },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(seedance20VideoRef1080pRejected.status).toBe(400)

    const audioRejected = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: '纯文生视频',
        type: 'video',
        modelKey: 'bopbop::seedance2.5',
        inputMode: 'text',
        prompt: '纯文生视频',
        options: { aspectRatio: '16:9', resolution: '720p', duration: 5, generateAudio: true },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(audioRejected.status).toBe(400)

    state.userId = 'customer-1'
    state.routes = [{
      key: 'nori::norivideo2.5',
      type: 'video',
      displayName: 'Seedance 2.5',
      targetModelKey: 'bopbop::seedance2.5',
      enabled: true,
      sortOrder: 1,
    }]
    const routedAudioRejected = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: '路由能力校验',
        type: 'video',
        modelKey: 'nori::norivideo2.5',
        inputMode: 'text',
        prompt: '路由至bopbop时拒绝音频',
        options: { aspectRatio: '16:9', resolution: '720p', duration: 5, generateAudio: true },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(routedAudioRejected.status).toBe(400)
    state.userId = 'internal-1'

    prismaMock.frameosMaterial.findMany.mockResolvedValue([
      {
        id: 'img-1',
        type: 'image',
        title: '角色图',
        storageKey: 'images/hero.png',
        resultUrl: null,
        status: 'ready',
        metadata: {},
      },
    ])
    state.submitTaskCalls = []
    const imageModeNormalized = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: '图生转全能参考',
        type: 'video',
        modelKey: 'bopbop::seedance2.5',
        inputMode: 'image',
        referenceMaterialIds: ['img-1'],
        prompt: '图生视频转全能参考',
        options: { aspectRatio: '16:9', resolution: '720p', duration: 5, generateAudio: false },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(imageModeNormalized.status).toBe(200)
    expect((state.submitTaskCalls[0].payload as Record<string, unknown>).inputMode).toBe('text')
  })

  it('enforces HappyWan 4–45s duration, 1080p video ref permission, and capability boundaries on /api/frameos/toolbox/generate', async () => {
    prismaMock.frameosMaterial.findMany.mockResolvedValue([
      {
        id: 'vid-1',
        type: 'video',
        title: '运镜参考',
        storageKey: 'videos/src.mp4',
        resultUrl: null,
        status: 'ready',
        metadata: { durationSeconds: 6 },
      },
    ])

    const hwOk = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: 'HappyWan 45秒高清视频参考',
        type: 'video',
        modelKey: 'bopbop::happywan',
        inputMode: 'text',
        referenceMaterialIds: ['vid-1'],
        prompt: '主角穿过长街',
        options: { aspectRatio: '16:9', resolution: '1080p', duration: 45, generateAudio: false },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(hwOk.status).toBe(200)
    const hwPayload = state.submitTaskCalls[0].payload as Record<string, unknown>
    expect(hwPayload.duration).toBe(45)
    expect(hwPayload.resolution).toBe('1080p')
    expect('generateAudio' in hwPayload).toBe(false)

    state.userId = 'customer-1'
    state.routes = [
      {
        key: 'nori::happywan-fixed-nv',
        type: 'video',
        displayName: 'HappyWan 仅文生按条',
        targetModelKey: 'bopbop::happywan-fixed-nv',
        enabled: true,
        sortOrder: 1,
      },
    ]
    state.submitTaskCalls = []
    prismaMock.frameosMaterial.findMany.mockResolvedValue([])
    const customerFixedOk = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: 'HappyWan 按条 45s',
        type: 'video',
        modelKey: 'nori::happywan-fixed-nv',
        inputMode: 'text',
        prompt: '纯文生 45 秒镜头',
        options: { aspectRatio: '9:16', resolution: '1080p', duration: 45 },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(customerFixedOk.status).toBe(200)
    expect((state.submitTaskCalls[0].payload as Record<string, unknown>).duration).toBe(45)

    state.userId = 'internal-1'
    prismaMock.frameosMaterial.findMany.mockResolvedValue([
      {
        id: 'vid-1',
        type: 'video',
        title: '运镜参考',
        storageKey: 'videos/src.mp4',
        resultUrl: null,
        status: 'ready',
        metadata: { durationSeconds: 6 },
      },
    ])

    const hwOver45Rejected = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: '超45秒',
        type: 'video',
        modelKey: 'bopbop::happywan',
        inputMode: 'text',
        prompt: '超时长',
        options: { aspectRatio: '16:9', resolution: '720p', duration: 46 },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(hwOver45Rejected.status).toBe(400)

    const hwAdaptiveRejected = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: '自适应比例',
        type: 'video',
        modelKey: 'bopbop::happywan',
        inputMode: 'text',
        prompt: '自适应比例',
        options: { aspectRatio: 'adaptive', resolution: '720p', duration: 10 },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(hwAdaptiveRejected.status).toBe(400)

    const hwFlfRejected = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: '首尾帧',
        type: 'video',
        modelKey: 'bopbop::happywan',
        inputMode: 'firstlastframe',
        prompt: '首尾帧',
        options: { aspectRatio: '16:9', resolution: '720p', duration: 10 },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(hwFlfRejected.status).toBe(400)

    const hwAudioRejected = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: '开启声音',
        type: 'video',
        modelKey: 'bopbop::happywan',
        inputMode: 'text',
        prompt: '开启声音',
        options: { aspectRatio: '16:9', resolution: '720p', duration: 10, generateAudio: true },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(hwAudioRejected.status).toBe(400)

    const hwEditRejected = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: '编辑模式',
        type: 'video',
        modelKey: 'bopbop::happywan',
        inputMode: 'text',
        referenceMaterialIds: ['vid-1'],
        prompt: '编辑模式',
        options: { omniReferenceTaskType: 'edit', aspectRatio: '16:9', resolution: '720p', duration: 10 },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(hwEditRejected.status).toBe(400)

    const hwNvVideoRefRejected = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: 'NV传视频',
        type: 'video',
        modelKey: 'bopbop::happywan-nv',
        inputMode: 'text',
        referenceMaterialIds: ['vid-1'],
        prompt: 'NV传视频',
        options: { aspectRatio: '16:9', resolution: '720p', duration: 10 },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(hwNvVideoRefRejected.status).toBe(400)

    const seedanceOver30Rejected = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        title: 'Seedance超30秒',
        type: 'video',
        modelKey: 'bopbop::seedance2.5',
        inputMode: 'text',
        prompt: '超30秒',
        options: { aspectRatio: '16:9', resolution: '720p', duration: 31 },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(seedanceOver30Rejected.status).toBe(400)
  })

  it('renders ModelConfigPopover with decoupled adaptive ratio, 3:2/2:3 ratios (no 21:9), and disabled first-frame for bopbop models', () => {
    const noopRef = { current: null }
    const video25Html = renderToStaticMarkup(
      React.createElement(ModelConfigPopover, {
        kind: 'video',
        anchorRef: noopRef,
        open: true,
        onClose: () => undefined,
        modelConfig: {
          ...DEFAULT_WORKFLOW_MODEL_CONFIG,
          videoModelKey: 'bopbop::seedance2.5',
          videoAspectRatio: '9:16',
          videoInputMode: 'text',
        },
        models: [
          {
            modelKey: 'bopbop::seedance2.5',
            name: 'Seedance 2.5',
            available: true,
            configured: true,
            firstLastFrame: false,
            supportGenerateAudio: false,
            supportsFirstFrame: false,
            supportsAdaptiveAspectRatio: false,
            options: {
              aspectRatio: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'],
              resolution: ['480p', '720p', '1080p', '4k'],
            },
          },
        ],
        onApply: () => undefined,
      }),
    )
    expect(video25Html).not.toContain('自适应')
    expect(video25Html).toContain('仅支持全能参考')
    expect(video25Html).toContain('当前所选视频模型暂不支持同步生成声音')

    const happywanHtml = renderToStaticMarkup(
      React.createElement(ModelConfigPopover, {
        kind: 'video',
        anchorRef: noopRef,
        open: true,
        onClose: () => undefined,
        modelConfig: {
          ...DEFAULT_WORKFLOW_MODEL_CONFIG,
          videoModelKey: 'bopbop::happywan',
          videoAspectRatio: '9:16',
          videoInputMode: 'text',
        },
        models: [
          {
            modelKey: 'bopbop::happywan',
            name: 'HappyWan 全能',
            available: true,
            configured: true,
            firstLastFrame: false,
            supportGenerateAudio: false,
            supportsFirstFrame: false,
            supportsAdaptiveAspectRatio: false,
            options: {
              aspectRatio: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'],
              resolution: ['480p', '720p', '1080p'],
              duration: Array.from({ length: 42 }, (_, idx) => idx + 4),
            },
          },
        ],
        onApply: () => undefined,
      }),
    )
    expect(happywanHtml).not.toContain('自适应')
    expect(happywanHtml).toContain('仅支持全能参考')
    expect(happywanHtml).toContain('当前所选视频模型暂不支持同步生成声音')

    const gpt25Html = renderToStaticMarkup(
      React.createElement(ModelConfigPopover, {
        kind: 'image',
        anchorRef: noopRef,
        open: true,
        onClose: () => undefined,
        modelConfig: {
          ...DEFAULT_WORKFLOW_MODEL_CONFIG,
          imageModelKey: 'bopbop::gpt-image-2.5',
          imageAspectRatio: 'auto',
          imageResolution: '1K',
        },
        models: [
          {
            modelKey: 'bopbop::gpt-image-2.5',
            name: 'GPT Image 2.5',
            available: true,
            configured: true,
            supportsInpaint: false,
            options: {
              aspectRatio: ['1:1', '3:2', '2:3', '16:9', '9:16', '4:3', '3:4'],
              resolution: ['1K'],
            },
          },
        ],
        onApply: () => undefined,
      }),
    )
    expect(gpt25Html).toContain('>3:2<')
    expect(gpt25Html).toContain('>2:3<')
    expect(gpt25Html).not.toContain('>21:9<')
    expect(gpt25Html).not.toContain('>2K<')
  })
})
