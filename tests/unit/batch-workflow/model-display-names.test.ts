import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlatformServiceConfigResponse } from '@/lib/platform-services/config'
import { DEFAULT_WORKFLOW_MODEL_CONFIG, WORKFLOW_STAGES } from '@/lib/batch-workflow/types'
import { buildMockRequest } from '../../helpers/request'

const authState = vi.hoisted(() => ({
  user: {
    id: 'customer-1',
    actorId: 'customer-1',
    workspaceOwnerId: 'customer-1',
  },
}))
const configMock = vi.hoisted(() => vi.fn())
const defaultsMock = vi.hoisted(() => vi.fn())
const audioAvailabilityMock = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api-auth', () => ({
  isErrorResponse: (value: unknown) => value instanceof Response,
  requireUserAuth: async () => ({ session: { user: authState.user } }),
  requireProjectAuthLight: async () => ({ session: { user: authState.user } }),
}))
vi.mock('@/lib/config-service', () => ({
  getUserModelConfig: defaultsMock,
  getProjectModelConfig: defaultsMock,
}))
vi.mock('@/lib/platform-services/config', () => ({
  getPlatformServiceConfigResponse: configMock,
}))
vi.mock('@/lib/platform-services/health', () => ({
  getLatestServiceHealth: async () => [],
}))
vi.mock('@/lib/audio/provider', () => ({
  resolveAudioGenerationAvailability: audioAvailabilityMock,
}))
vi.mock('@/lib/model3d/frameos-3d-provider', () => ({
  getFrameos3DModelAvailability: () => ({ modelKey: 'nori::model3d', name: 'model3d', available: false }),
}))

import {
  buildViewerModelDisplayNameMap,
  collectBatchRunModelKeys,
  resolveBatchRunModelDisplayNames,
  resolveModelDisplayNameMapForKeys,
} from '@/lib/batch-workflow/model-display-names'
import { mapBatchRunRow } from '@/lib/batch-workflow/service'
import { GET as getGenerationConfig } from '@/app/api/frameos/generation-config/route'

function makePlatformConfig(
  overrides: Partial<PlatformServiceConfigResponse> = {},
): PlatformServiceConfigResponse {
  return {
    sourceFile: 'services.test.json',
    updatedAt: null,
    providers: [
      { id: 'openlux', name: 'OpenLux API', hasApiKey: true },
      { id: 'topenrouter', name: 'TopenRouter API', hasApiKey: true },
      { id: 'bopbop', name: 'BopBop API', hasApiKey: true },
    ],
    models: [
      { provider: 'openlux', modelId: 'deepseek-v4.1-flash', modelKey: 'openlux::deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', type: 'llm' },
      { provider: 'openlux', modelId: 'gpt-image-2.5-sunburst', modelKey: 'openlux::gpt-image-2.5-sunburst', name: 'GPT Image 2.5', type: 'image' },
      { provider: 'topenrouter', modelId: 'wan3.0-video', modelKey: 'topenrouter::wan3.0-video', name: 'Wan 3.0', type: 'video' },
      { provider: 'bopbop', modelId: 'seedance2.0-fast', modelKey: 'bopbop::seedance2.0-fast', name: 'Seedance 2.0 Fast', type: 'video' },
    ],
    defaultModels: {},
    catalogRoutes: [
      {
        key: 'nori::nori-deepseek',
        type: 'llm',
        displayName: 'Nori DeepSeek',
        targetModelKey: 'openlux::deepseek-v4.1-flash',
        enabled: true,
        isDefault: true,
        sortOrder: 0,
      },
      {
        key: 'nori::nori-image-fast',
        type: 'image',
        displayName: 'GPT Image 2.5 Fast',
        targetModelKey: 'openlux::gpt-image-2.5-sunburst',
        enabled: true,
        isDefault: true,
        sortOrder: 1,
      },
      {
        key: 'nori::wan3.0',
        type: 'video',
        displayName: 'Wan 3.0',
        targetModelKey: 'topenrouter::wan3.0-video',
        enabled: true,
        isDefault: true,
        sortOrder: 2,
      },
      {
        key: 'nori::m_disabled_fast',
        type: 'video',
        displayName: '历史高速版（已下架）',
        targetModelKey: 'bopbop::seedance2.0-fast',
        enabled: false,
        sortOrder: 3,
      },
    ],
    customerRouteOverrides: {
      'customer-1': {
        'nori::m_disabled_fast': {
          displayName: '客户专属历史高速版',
          enabled: false,
        },
      },
    },
    businessModels: [],
    modelRouting: {} as PlatformServiceConfigResponse['modelRouting'],
    modelEnabled: {},
    internalModelViewUserIds: ['admin-internal', 'mgr-team'],
    customerVisibleModels: {},
    customerModelOverrides: {},
    customerModelRoutingOverrides: {},
    teamModelMappings: {
      'mgr-team': {
        enabled: true,
        entries: [
          {
            aliasId: 'm_ey0ydtq5',
            type: 'video',
            displayName: 'Seedance 2.0 fast（特价版）',
            targetModelKey: 'bopbop::seedance2.0-fast',
            enabled: true,
            sortOrder: 0,
          },
          {
            aliasId: 'm_disabled_sub',
            type: 'video',
            displayName: '团队已禁用版本',
            targetModelKey: 'bopbop::seedance2.0-fast',
            enabled: false,
            sortOrder: 1,
          },
        ],
        subaccountOverrides: {
          'sub-1': {
            m_disabled_sub: {
              enabled: false,
              displayName: '子账号定制停用别名',
            },
          },
        },
        updatedAt: null,
        updatedBy: 'mgr-team',
      },
    },
    agentModels: {},
    canvasAgentModelCatalog: { defaultModelKey: null, models: [] },
    storage: {
      type: 'tos',
      endpoint: '',
      publicEndpoint: '',
      cdnDomain: '',
      cdnAuthType: 'none',
      region: '',
      bucket: '',
      forcePathStyle: false,
      hasAccessKey: false,
      hasSecretKey: false,
      hasCdnAuthKey: false,
    },
    ...overrides,
  }
}

describe('batch-workflow model display-name resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.user = {
      id: 'customer-1',
      actorId: 'customer-1',
      workspaceOwnerId: 'customer-1',
    }
    configMock.mockReturnValue(makePlatformConfig())
    defaultsMock.mockResolvedValue({
      analysisModel: null,
      characterModel: 'nori::nori-image-fast',
      locationModel: null,
      editModel: null,
      storyboardModel: null,
      videoModel: 'nori::wan3.0',
      audioModel: null,
      videoRatio: '9:16',
      videoResolution: '480p',
    })
    audioAvailabilityMock.mockResolvedValue({
      modes: ['tts'],
      available: false,
      unavailableReason: 'not under test',
      runtimeModelKey: null,
    })
  })

  it('collectBatchRunModelKeys gathers unique keys across modelConfig, storyboard, video_gen, shots, and takes', () => {
    const keys = collectBatchRunModelKeys({
      modelConfig: {
        textModelKey: ' nori::nori-deepseek ',
        imageModelKey: 'nori::nori-image-fast',
        videoModelKey: 'team::m_ey0ydtq5',
      },
      items: [
        {
          stageOutputs: {
            storyboard: {
              aspectRatio: '9:16',
              totalDurationSec: 5,
              pacingStyle: '',
              videoModelKey: 'nori::wan3.0',
              supportsFirstLastFrame: false,
              allowedDurationRange: { min: 4, max: 15 },
              shots: [],
            },
            video_gen: {
              modelKey: 'team::m_ey0ydtq5',
              aspectRatio: '9:16',
              resolution: '480p',
              generateAudio: true,
              inputMode: 'text',
              readyCount: 1,
              totalCount: 1,
              pendingCount: 0,
              failedCount: 0,
              shots: [
                {
                  shotId: 's1',
                  shotIndex: 1,
                  title: 'S1',
                  durationSec: 5,
                  prompt: 'p',
                  referencedAssetIds: [],
                  selectedTakeIndex: 0,
                  // Legacy/override field present on some historical shots
                  videoModelKey: 'nori::m_disabled_fast',
                  takes: [
                    {
                      takeIndex: 0,
                      prompt: 'p',
                      modelKey: 'team::m_ey0ydtq5',
                      inputMode: 'text',
                      aspectRatio: '9:16',
                      resolution: '480p',
                      durationSec: 5,
                      generateAudio: true,
                      status: 'ready',
                      submittedAt: '2026-12-10T00:00:00.000Z',
                    },
                    {
                      takeIndex: 1,
                      prompt: 'p',
                      modelKey: 'bopbop::seedance2.0-fast',
                      inputMode: 'text',
                      aspectRatio: '9:16',
                      resolution: '480p',
                      durationSec: 5,
                      generateAudio: true,
                      status: 'ready',
                      submittedAt: '2026-12-10T00:00:00.000Z',
                    },
                  ],
                } as never,
              ],
            },
          },
        },
      ],
    })

    expect(keys).toEqual([
      'nori::nori-deepseek',
      'nori::nori-image-fast',
      'team::m_ey0ydtq5',
      'nori::wan3.0',
      'nori::m_disabled_fast',
      'bopbop::seedance2.0-fast',
    ])
  })

  it('allows cross-workspace admin/internal viewer to resolve team::m_ey0ydtq5 cleanly without leaking targetModelKey', () => {
    const config = makePlatformConfig()
    const adminViewer = {
      userId: 'admin-internal',
      actorId: 'admin-internal',
      workspaceOwnerId: 'admin-internal',
    }
    const runPayload = {
      modelConfig: {
        ...DEFAULT_WORKFLOW_MODEL_CONFIG,
        videoModelKey: 'team::m_ey0ydtq5',
      },
      items: [
        {
          stageOutputs: {
            video_gen: {
              modelKey: 'team::m_ey0ydtq5',
              aspectRatio: '9:16' as const,
              resolution: '480p',
              generateAudio: true,
              inputMode: 'text' as const,
              readyCount: 1,
              totalCount: 1,
              pendingCount: 0,
              failedCount: 0,
              shots: [
                {
                  shotId: 's1',
                  shotIndex: 1,
                  title: 'S1',
                  durationSec: 5,
                  prompt: 'p',
                  referencedAssetIds: [],
                  selectedTakeIndex: 0,
                  takes: [
                    {
                      takeIndex: 0,
                      prompt: 'p',
                      modelKey: 'team::m_ey0ydtq5',
                      inputMode: 'text' as const,
                      aspectRatio: '9:16' as const,
                      resolution: '480p',
                      durationSec: 5,
                      generateAudio: true,
                      status: 'ready' as const,
                      submittedAt: '2026-12-10T00:00:00.000Z',
                    },
                  ],
                },
              ],
            },
          },
        },
      ],
    }

    const runMap = resolveBatchRunModelDisplayNames(
      runPayload,
      {
        runWorkspaceOwnerId: 'other-or-stale-owner',
        runCreatedById: 'sub-1',
        viewer: adminViewer,
      },
      config,
    )
    expect(runMap['team::m_ey0ydtq5']).toBe('Seedance 2.0 fast（特价版）')
    expect(runMap['nori::wan3.0']).toBeUndefined()
    expect(runMap['nori::nori-deepseek']).toBe('OpenLux · DeepSeek V4.1 Flash')

    const viewerMap = buildViewerModelDisplayNameMap(config, adminViewer)
    expect(viewerMap['team::m_ey0ydtq5']).toBe('Seedance 2.0 fast（特价版）')
    expect(viewerMap['bopbop::seedance2.0-fast']).toBe('BopBop · Seedance 2.0 Fast')
    expect(viewerMap['nori::m_disabled_fast']).toBe('BopBop · Seedance 2.0 Fast')
  })

  it('resolves disabled team::m_* alias for sub-account using subaccountOverrides[subId][aliasId].displayName', () => {
    const config = makePlatformConfig({
      teamModelMappings: {
        'mgr-team': {
          ...makePlatformConfig().teamModelMappings!['mgr-team'],
          enabled: false,
        },
      },
    })
    const subViewer = {
      userId: 'mgr-team',
      actorId: 'sub-1',
      workspaceOwnerId: 'mgr-team',
    }

    const runMap = resolveBatchRunModelDisplayNames(
      {
        modelConfig: {
          ...DEFAULT_WORKFLOW_MODEL_CONFIG,
          videoModelKey: 'team::m_disabled_sub',
        },
      },
      {
        runWorkspaceOwnerId: 'mgr-team',
        runCreatedById: 'sub-1',
        viewer: subViewer,
      },
      config,
    )
    expect(runMap['team::m_disabled_sub']).toBe('子账号定制停用别名')

    const viewerMap = buildViewerModelDisplayNameMap(config, subViewer)
    expect(viewerMap['team::m_disabled_sub']).toBe('子账号定制停用别名')
    expect(viewerMap['team::m_ey0ydtq5']).toBe('Seedance 2.0 fast（特价版）')
  })

  it('never leaks upstream targetModelKey (bopbop::seedance2.0-fast) or raw provider names to non-internal customers', async () => {
    const config = makePlatformConfig()
    const customerViewer = {
      userId: 'customer-1',
      actorId: 'customer-1',
      workspaceOwnerId: 'customer-1',
    }

    const runMap = resolveBatchRunModelDisplayNames(
      {
        modelConfig: {
          ...DEFAULT_WORKFLOW_MODEL_CONFIG,
          videoModelKey: 'team::m_ey0ydtq5',
        },
        items: [
          {
            stageOutputs: {
              video_gen: {
                modelKey: 'nori::m_disabled_fast',
                aspectRatio: '9:16',
                resolution: '480p',
                generateAudio: true,
                inputMode: 'text',
                readyCount: 1,
                totalCount: 1,
                pendingCount: 0,
                failedCount: 0,
                shots: [
                  {
                    shotId: 's1',
                    shotIndex: 1,
                    title: 'S1',
                    durationSec: 5,
                    prompt: 'p',
                    referencedAssetIds: [],
                    selectedTakeIndex: 0,
                    takes: [
                      {
                        takeIndex: 0,
                        prompt: 'p',
                        modelKey: 'team::m_ey0ydtq5',
                        inputMode: 'text',
                        aspectRatio: '9:16',
                        resolution: '480p',
                        durationSec: 5,
                        generateAudio: true,
                        status: 'ready',
                        submittedAt: '2026-12-10T00:00:00.000Z',
                      },
                      {
                        takeIndex: 1,
                        prompt: 'p',
                        modelKey: 'bopbop::seedance2.0-fast',
                        inputMode: 'text',
                        aspectRatio: '9:16',
                        resolution: '480p',
                        durationSec: 5,
                        generateAudio: true,
                        status: 'ready',
                        submittedAt: '2026-12-10T00:00:00.000Z',
                      },
                      {
                        takeIndex: 2,
                        prompt: 'p',
                        modelKey: 'team::m_unknown_gone',
                        inputMode: 'text',
                        aspectRatio: '9:16',
                        resolution: '480p',
                        durationSec: 5,
                        generateAudio: true,
                        status: 'ready',
                        submittedAt: '2026-12-10T00:00:00.000Z',
                      },
                    ],
                  },
                ],
              },
            },
          },
        ],
      },
      {
        runWorkspaceOwnerId: 'mgr-team',
        runCreatedById: 'sub-1',
        viewer: customerViewer,
      },
      config,
    )

    expect(runMap['team::m_ey0ydtq5']).toBe('Seedance 2.0 fast（特价版）')
    expect(runMap['nori::m_disabled_fast']).toBe('客户专属历史高速版')
    expect(runMap['bopbop::seedance2.0-fast']).toBe('客户专属历史高速版')
    expect(runMap['team::m_unknown_gone']).toBeUndefined()
    for (const value of Object.values(runMap)) {
      expect(value).not.toMatch(/bopbop/i)
      expect(value).not.toContain('m_unknown_gone')
    }

    const viewerMap = buildViewerModelDisplayNameMap(config, customerViewer)
    expect(viewerMap['nori::m_disabled_fast']).toBe('客户专属历史高速版')
    expect(viewerMap['bopbop::seedance2.0-fast']).toBeUndefined()
    expect(viewerMap['team::m_ey0ydtq5']).toBeUndefined()
    expect(JSON.stringify(viewerMap)).not.toMatch(/bopbop/i)

    const res = await getGenerationConfig(
      buildMockRequest({ method: 'GET', path: '/api/frameos/generation-config' }),
      { params: Promise.resolve({}) },
    )
    expect(res.status).toBe(200)
    const body = await res.json() as { modelDisplayNames: Record<string, string> }
    expect(body.modelDisplayNames).toEqual(viewerMap)
    expect(body.modelDisplayNames['bopbop::seedance2.0-fast']).toBeUndefined()
    expect(JSON.stringify(body.modelDisplayNames)).not.toMatch(/bopbop/i)
  })

  it('never leaks raw opaque alias IDs when catalog/team entries are missing, and catches config errors in resolveBatchRunModelDisplayNames', () => {
    const config = makePlatformConfig({ teamModelMappings: {} })
    const map = resolveModelDisplayNameMapForKeys(config, [
      'team::m_ey0ydtq5',
      'nori::m_deleted_route',
      'bopbop::custom-unrouted',
    ])
    expect(map['team::m_ey0ydtq5']).toBeUndefined()
    expect(map['nori::m_deleted_route']).toBeUndefined()
    expect(map['bopbop::custom-unrouted']).toBe('custom-unrouted')

    configMock.mockImplementationOnce(() => {
      throw new Error('config file missing')
    })
    expect(
      resolveBatchRunModelDisplayNames({
        modelConfig: { videoModelKey: 'team::m_ey0ydtq5' },
      }),
    ).toEqual({})
  })

  it('attaches modelDisplayNames inside mapBatchRunRow and omits it cleanly when empty', () => {
    const baseRow = {
      id: 'run-1',
      userId: 'mgr-team',
      createdById: 'sub-1',
      workId: null,
      projectId: 'proj-1',
      templateId: 'tpl-1',
      templateSnapshot: {
        id: 'tpl-1',
        slug: 'tpl',
        name: 'Tpl',
        track: 'short_drama_commerce',
        stages: WORKFLOW_STAGES.map((stage) => ({
          stage,
          label: stage,
          skillSlug: '',
          gateMode: 'manual_review',
          enabled: true,
        })),
        modelConfig: {
          ...DEFAULT_WORKFLOW_MODEL_CONFIG,
          videoModelKey: 'team::m_ey0ydtq5',
        },
      },
      title: 'Run 1',
      track: 'short_drama_commerce',
      runMode: 'gated',
      status: 'waiting_review',
      totalItems: 1,
      completedItems: 0,
      failedItems: 0,
      createdAt: new Date('2026-12-10T00:00:00.000Z'),
      updatedAt: new Date('2026-12-10T00:00:00.000Z'),
    }

    const mapped = mapBatchRunRow(baseRow)
    expect(mapped.modelDisplayNames).toMatchObject({
      'team::m_ey0ydtq5': 'Seedance 2.0 fast（特价版）',
      'nori::nori-deepseek': 'Nori DeepSeek',
      'nori::nori-image-fast': 'GPT Image 2.5 Fast',
    })
    expect(JSON.stringify(mapped.modelDisplayNames)).not.toMatch(/bopbop/i)

    configMock.mockImplementationOnce(() => {
      throw new Error('ENOENT')
    })
    const mappedWithoutConfig = mapBatchRunRow(baseRow)
    expect('modelDisplayNames' in mappedWithoutConfig).toBe(false)
  })
})
