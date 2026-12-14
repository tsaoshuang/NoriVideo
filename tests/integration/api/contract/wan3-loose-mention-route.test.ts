import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildMockRequest } from '../../../helpers/request'
import type { PlatformServiceConfigResponse } from '@/lib/platform-services/config'
import type { PlatformModelRouteEntry } from '@/lib/service-config'
import { resolveModelKeyForViewer, type ModelViewerContext } from '@/lib/platform-services/model-selection'

const state = vi.hoisted(() => ({
  userId: 'internal-1',
  actorId: 'internal-1',
  workspaceOwnerId: 'internal-1',
  routes: [] as PlatformModelRouteEntry[],
  teamModelMappings: {} as NonNullable<PlatformServiceConfigResponse['teamModelMappings']>,
  submitTaskCalls: [] as Array<Record<string, unknown>>,
}))

const prismaMock = vi.hoisted(() => ({
  project: {
    findMany: vi.fn(async () => [{ id: 'project-1', name: 'Project 1', workId: 'work-1' }]),
  },
  user: {
    findMany: vi.fn(async () => [{ id: state.userId }]),
  },
  userPreference: {
    findUnique: vi.fn(async () => null),
  },
  novelPromotionProject: {
    findUnique: vi.fn(async () => null),
  },
  frameosToolboxAsset: {
    create: vi.fn(async () => ({ id: 'tb-asset-1', status: 'pending' })),
    findFirst: vi.fn(async () => null),
    findMany: vi.fn(async () => []),
    findUnique: vi.fn(async () => null),
    update: vi.fn(async () => ({ id: 'tb-asset-1' })),
    updateMany: vi.fn(async () => ({ count: 1 })),
    upsert: vi.fn(async () => ({ id: 'tb-asset-1', status: 'pending', externalId: null })),
  },
  frameosMaterial: {
    findFirst: vi.fn(async (): Promise<Record<string, unknown> | null> => null),
    findMany: vi.fn(async (): Promise<Array<Record<string, unknown>>> => []),
  },
  task: {
    findFirst: vi.fn(async () => null),
  },
  canvasNode: {
    findFirst: vi.fn(async () => null),
    updateMany: vi.fn(async () => ({ count: 1 })),
  },
}))

const submitTaskMock = vi.hoisted(() =>
  vi.fn(async (input: Record<string, unknown>) => {
    state.submitTaskCalls.push(input)
    return { taskId: 'task-wan3-1', async: true as const }
  }),
)

function buildPlatformConfig(): PlatformServiceConfigResponse {
  return {
    sourceFile: 'memory://test',
    updatedAt: null,
    providers: [
      { id: 'topenrouter', name: 'TopenRouter', baseUrl: 'https://tp-api.chinadatapay.com:8000', hasApiKey: true },
      { id: 'bopbop', name: 'BopBop API', baseUrl: 'https://bopbop.tv', hasApiKey: true },
    ],
    models: [
      { modelKey: 'topenrouter::wan3.0-video', name: 'Wan 3.0', type: 'video', provider: 'topenrouter', modelId: 'wan3.0-video' },
      { modelKey: 'topenrouter::wan3.0-video-prime', name: 'Wan 3.0 Prime', type: 'video', provider: 'topenrouter', modelId: 'wan3.0-video-prime' },
      { modelKey: 'bopbop::seedance2.5', name: 'Seedance 2.5', type: 'video', provider: 'bopbop', modelId: 'seedance2.5' },
    ],
    defaultModels: {
      analysisModel: '',
      characterModel: '',
      locationModel: '',
      storyboardModel: '',
      editModel: '',
      videoModel: 'topenrouter::wan3.0-video',
      audioModel: '',
      lipSyncModel: '',
    },
    catalogRoutes: state.routes,
    customerRouteOverrides: {},
    teamModelMappings: state.teamModelMappings,
    businessModels: [],
    modelRouting: {} as PlatformServiceConfigResponse['modelRouting'],
    modelEnabled: {
      'topenrouter::wan3.0-video': true,
      'topenrouter::wan3.0-video-prime': true,
      'bopbop::seedance2.5': true,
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
    session: {
      user: {
        id: state.userId,
        actorId: state.actorId,
        workspaceOwnerId: state.workspaceOwnerId,
        name: 'Tester',
        role: state.userId === 'internal-1' ? 'admin' : 'user',
      },
    },
  })),
  requireProjectAuthLight: vi.fn(async (projectId: string) => ({
    session: {
      user: {
        id: state.userId,
        actorId: state.actorId,
        workspaceOwnerId: state.workspaceOwnerId,
        name: 'Tester',
        role: state.userId === 'internal-1' ? 'admin' : 'user',
      },
    },
    project: { id: projectId, userId: state.workspaceOwnerId, workId: 'work-1' },
  })),
}))
vi.mock('@/lib/platform-services/config', () => ({
  getPlatformServiceConfigResponse: vi.fn(() => buildPlatformConfig()),
}))
vi.mock('@/lib/platform-services/health', () => ({
  getLatestServiceHealth: vi.fn(async () => []),
}))
vi.mock('@/lib/api-config', () => ({
  resolveModelSelection: vi.fn(async (_userId: string, modelKey: string, type: 'video', viewer?: ModelViewerContext) => {
    const resolved = resolveModelKeyForViewer(buildPlatformConfig(), modelKey, type, viewer)
    if (!resolved.allowed) throw new Error(resolved.reason)
    return { modelKey: resolved.runtimeModelKey, provider: resolved.runtimeModelKey.split('::')[0] }
  }),
}))
vi.mock('@/lib/config-service', () => ({
  getUserModelConfig: vi.fn(async () => ({
    analysisModel: null,
    characterModel: null,
    locationModel: null,
    editModel: null,
    storyboardModel: null,
    videoModel: 'nori::wan3.0',
    audioModel: null,
    videoRatio: '9:16',
    videoResolution: '480p',
  })),
  getProjectModelConfig: vi.fn(async () => ({
    analysisModel: null,
    characterModel: null,
    locationModel: null,
    editModel: null,
    storyboardModel: null,
    videoModel: 'nori::wan3.0',
    audioModel: null,
    videoRatio: '9:16',
    videoResolution: '480p',
  })),
  resolveProjectModelCapabilityGenerationOptions: vi.fn(async () => ({})),
}))
vi.mock('@/lib/task/resolve-locale', () => ({
  resolveRequiredTaskLocale: vi.fn(() => 'zh'),
}))
vi.mock('@/lib/task/submitter', () => ({
  submitTask: submitTaskMock,
}))
vi.mock('@/lib/task/service', () => ({
  cancelTask: vi.fn(async () => undefined),
}))
vi.mock('@/lib/frameos/workspace-actor', () => ({
  resolveWorkspaceActorScope: vi.fn(async () => ({
    actorId: state.actorId,
    workspaceUserIds: [state.workspaceOwnerId, state.actorId],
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
  FRAMEOS_3D_MODEL_KEY: 'tencent::hunyuan-3d',
  getFrameos3DModelAvailability: vi.fn(() => ({
    modelKey: 'tencent::hunyuan-3d',
    name: '3D',
    available: false,
    unavailableReason: 'not configured',
  })),
  normalizeFrameos3DTopology: vi.fn(() => 'standard'),
  normalizeFrameos3DPose: vi.fn(() => 'none'),
}))
vi.mock('@/lib/volcengine/video-understanding', () => ({
  getArkVideoUnderstandingConfig: vi.fn(() => ({ configured: false, model: '' })),
}))

import { GET as getGenerationConfig } from '@/app/api/frameos/generation-config/route'
import { POST as postToolboxGenerate } from '@/app/api/frameos/toolbox/generate/route'

const DEFAULT_ROUTES: PlatformModelRouteEntry[] = [
  {
    key: 'nori::wan3.0',
    type: 'video',
    displayName: 'Wan 3.0',
    targetModelKey: 'topenrouter::wan3.0-video',
    enabled: true,
    isDefault: true,
    sortOrder: 1,
  },
  {
    key: 'nori::m_wan3_alias',
    type: 'video',
    displayName: 'Custom Wan 3 Alias',
    targetModelKey: 'topenrouter::wan3.0-video-prime',
    enabled: true,
    isDefault: false,
    sortOrder: 2,
  },
  {
    key: 'nori::norivideo2.5',
    type: 'video',
    displayName: 'Seedance 2.5',
    targetModelKey: 'bopbop::seedance2.5',
    enabled: true,
    isDefault: false,
    sortOrder: 3,
  },
]

describe('Wan 3.0 loose @mention route and generation-config contract', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.userId = 'internal-1'
    state.actorId = 'internal-1'
    state.workspaceOwnerId = 'internal-1'
    state.routes = [...DEFAULT_ROUTES]
    state.teamModelMappings = {}
    state.submitTaskCalls = []
    prismaMock.frameosMaterial.findFirst.mockResolvedValue(null)
    prismaMock.frameosMaterial.findMany.mockResolvedValue([])
  })

  it('allows free @ text without 400 for topenrouter::wan3.0-video and nori::wan3.0 while attaching connected media', async () => {
    const directRes = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        type: 'video',
        title: 'Wan 3 自由 @ 文本',
        prompt: '@路人甲 在雨夜街角喝咖啡',
        modelKey: 'topenrouter::wan3.0-video',
        inputMode: 'text',
        referenceMaterialIds: [],
        options: { aspectRatio: '9:16', resolution: '480p', duration: 5, generateAudio: true },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(directRes.status).toBe(200)
    expect(submitTaskMock).toHaveBeenCalledWith(expect.objectContaining({
      payload: expect.objectContaining({
        prompt: '@路人甲 在雨夜街角喝咖啡',
        videoModel: 'topenrouter::wan3.0-video',
        referenceSyntax: 'wan',
        referenceImages: [],
      }),
    }))

    state.userId = 'customer-1'
    state.actorId = 'customer-1'
    state.workspaceOwnerId = 'customer-1'
    prismaMock.frameosMaterial.findMany.mockResolvedValueOnce([
      { id: 'mat-hero', title: '苏晚卿', type: 'image', storageKey: 'images/su.png', resultUrl: null, metadata: null },
    ])

    const customerRes = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        type: 'video',
        title: 'Wan 3 带参考图与自由 @',
        prompt: '@苏晚卿 和 @未知路人 在庭院散步',
        modelKey: 'nori::wan3.0',
        inputMode: 'text',
        referenceMaterialIds: ['mat-hero'],
        options: { aspectRatio: '9:16', resolution: '480p', duration: 5, generateAudio: false },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(customerRes.status).toBe(200)
    expect(submitTaskMock).toHaveBeenLastCalledWith(expect.objectContaining({
      payload: expect.objectContaining({
        prompt: '@苏晚卿 和 @未知路人 在庭院散步',
        videoModel: 'nori::wan3.0',
        referenceSyntax: 'wan',
        referenceImages: ['images/su.png'],
        referenceMaterialIds: ['mat-hero'],
      }),
    }))
  })

  it('keeps strict @mention 400 validation active for Seedance video models', async () => {
    state.userId = 'customer-1'
    state.actorId = 'customer-1'
    state.workspaceOwnerId = 'customer-1'

    const seedanceRes = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        type: 'video',
        title: 'Seedance 悬空 @',
        prompt: '@路人甲 在雨夜街角喝咖啡',
        modelKey: 'nori::norivideo2.5',
        inputMode: 'text',
        referenceMaterialIds: [],
        options: { aspectRatio: '9:16', resolution: '720p', duration: 5 },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    const body = await seedanceRes.json() as { message?: string }

    expect(seedanceRes.status).toBe(400)
    expect(body.message).toContain('@路人甲')
    expect(submitTaskMock).not.toHaveBeenCalled()
  })

  it('exposes referenceSyntax for wan3 and seedance including nori::m_* and team::m_* aliases without leaking runtimeModelKey', async () => {
    state.teamModelMappings = {
      'manager-1': {
        enabled: true,
        entries: [
          {
            aliasId: 'm_sub_wan3',
            type: 'video',
            displayName: '团队 Wan3 专线',
            targetModelKey: 'nori::m_wan3_alias',
            enabled: true,
            sortOrder: 1,
          },
          {
            aliasId: 'm_sub_seedance',
            type: 'video',
            displayName: '团队 Seedance 专线',
            targetModelKey: 'nori::norivideo2.5',
            enabled: true,
            sortOrder: 2,
          },
        ],
        subaccountOverrides: {},
        updatedAt: null,
        updatedBy: null,
      },
    }

    // 1. Standard customer viewer sees nori::* routes with referenceSyntax and NO runtimeModelKey
    state.userId = 'customer-1'
    state.actorId = 'customer-1'
    state.workspaceOwnerId = 'customer-1'
    const customerRes = await getGenerationConfig(
      buildMockRequest({ method: 'GET', path: '/api/frameos/generation-config' }),
      { params: Promise.resolve({}) },
    )
    expect(customerRes.status).toBe(200)
    const customerBody = await customerRes.json() as { videoModels: Array<Record<string, unknown>> }
    const customerWan = customerBody.videoModels.find((m) => m.modelKey === 'nori::wan3.0')
    const customerAliasWan = customerBody.videoModels.find((m) => m.modelKey === 'nori::m_wan3_alias')
    const customerSeedance = customerBody.videoModels.find((m) => m.modelKey === 'nori::norivideo2.5')
    expect(customerWan).toMatchObject({ modelKey: 'nori::wan3.0', referenceSyntax: 'wan' })
    expect(customerAliasWan).toMatchObject({ modelKey: 'nori::m_wan3_alias', referenceSyntax: 'wan' })
    expect(customerSeedance).toMatchObject({ modelKey: 'nori::norivideo2.5', referenceSyntax: 'seedance' })
    expect(customerWan).not.toHaveProperty('runtimeModelKey')
    expect(customerAliasWan).not.toHaveProperty('runtimeModelKey')
    expect(customerSeedance).not.toHaveProperty('runtimeModelKey')

    // 2. Team sub-account sees team::m_* aliases with resolved referenceSyntax and NO runtimeModelKey,
    // and can also submit free @ text to team::m_sub_wan3 without 400.
    state.userId = 'manager-1'
    state.actorId = 'sub-1'
    state.workspaceOwnerId = 'manager-1'
    const teamRes = await getGenerationConfig(
      buildMockRequest({ method: 'GET', path: '/api/frameos/generation-config' }),
      { params: Promise.resolve({}) },
    )
    expect(teamRes.status).toBe(200)
    const teamBody = await teamRes.json() as { videoModels: Array<Record<string, unknown>> }
    const teamWan = teamBody.videoModels.find((m) => m.modelKey === 'team::m_sub_wan3')
    const teamSeedance = teamBody.videoModels.find((m) => m.modelKey === 'team::m_sub_seedance')
    expect(teamWan).toMatchObject({ modelKey: 'team::m_sub_wan3', referenceSyntax: 'wan' })
    expect(teamSeedance).toMatchObject({ modelKey: 'team::m_sub_seedance', referenceSyntax: 'seedance' })
    expect(teamWan).not.toHaveProperty('runtimeModelKey')
    expect(teamSeedance).not.toHaveProperty('runtimeModelKey')

    const teamSubmitRes = await postToolboxGenerate(buildMockRequest({
      method: 'POST',
      path: '/api/frameos/toolbox/generate',
      body: {
        projectId: 'project-1',
        workId: 'work-1',
        locale: 'zh',
        type: 'video',
        title: '团队别名 Wan3 自由 @',
        prompt: '@未知角色 推门走进房间',
        modelKey: 'team::m_sub_wan3',
        inputMode: 'text',
        referenceMaterialIds: [],
        options: { aspectRatio: '9:16', resolution: '480p', duration: 5, generateAudio: false },
      },
    }), { params: Promise.resolve({ projectId: 'project-1' }) })
    expect(teamSubmitRes.status).toBe(200)
    expect(submitTaskMock).toHaveBeenLastCalledWith(expect.objectContaining({
      payload: expect.objectContaining({
        videoModel: 'team::m_sub_wan3',
        referenceSyntax: 'wan',
        prompt: '@未知角色 推门走进房间',
      }),
    }))
  })
})
