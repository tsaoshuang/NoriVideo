import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildMockRequest } from '../../../helpers/request'
import type { PlatformServiceConfigResponse } from '@/lib/platform-services/config'
import type { PlatformModelRouteEntry } from '@/lib/service-config'

const state = vi.hoisted(() => ({
  authenticated: false,
  sessionUser: {
    id: 'user-personal-1',
    actorId: 'user-personal-1',
    workspaceOwnerId: 'user-personal-1',
    role: 'personal',
    permissions: ['read'],
    projectLeader: false,
  },
  routes: [] as PlatformModelRouteEntry[],
  teamModelMappings: {} as PlatformServiceConfigResponse['teamModelMappings'],
}))

function buildConfig(): PlatformServiceConfigResponse {
  return {
    sourceFile: 'memory://contract-test',
    updatedAt: '2026-12-06T06:00:00.000Z',
    providers: [
      { id: 'bopbop', name: 'BopBop API', hasApiKey: true },
      { id: 'topenrouter', name: 'TopenRouter API', hasApiKey: true, officialDiscountRate: 0.43 },
      { id: 'kuaizi', name: 'Kuaizi API', hasApiKey: true },
      { id: 'openlux', name: 'OpenLux API', hasApiKey: true },
    ],
    models: [
      { provider: 'bopbop', modelId: 'seedance2.5', type: 'video', name: 'Seedance 2.5' },
      { provider: 'bopbop', modelId: 'seedance2.5-flash', type: 'video', name: 'Seedance 2.5 Flash' },
      { provider: 'topenrouter', modelId: 'wan3.0-video', type: 'video', name: 'Wan 3.0' },
      { provider: 'openlux', modelId: 'qwen3.8-max', type: 'llm', name: 'Qwen 3.8 Max' },
    ],
    defaultModels: {},
    catalogRoutes: state.routes,
    customerRouteOverrides: {},
    businessModels: [],
    modelRouting: {} as PlatformServiceConfigResponse['modelRouting'],
    modelEnabled: {},
    internalModelViewUserIds: ['mgr-1'],
    customerVisibleModels: {},
    customerModelOverrides: {},
    customerModelRoutingOverrides: {},
    teamModelMappings: state.teamModelMappings,
    agentModels: {},
    canvasAgentModelCatalog: { defaultModelKey: null, models: [] },
    storage: {
      type: 'tos',
      endpoint: 'https://tos-cn-beijing.volces.com',
      publicEndpoint: 'https://tos-cn-beijing.volces.com',
      region: 'cn-beijing',
      bucket: 'test-bucket',
      forcePathStyle: false,
      hasAccessKey: true,
      hasSecretKey: true,
      cdnDomain: '',
      cdnAuthType: 'none',
      hasCdnAuthKey: false,
    },
  }
}

const requireUserAuthMock = vi.hoisted(() => vi.fn(async () => {
  if (!state.authenticated) {
    return new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED' } }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    })
  }
  return { session: { user: { ...state.sessionUser } } }
}))

const getWorkspaceActorMock = vi.hoisted(() => vi.fn((session: { user: typeof state.sessionUser }) => ({
  actorId: session.user.actorId || session.user.id,
  workspaceOwnerId: session.user.workspaceOwnerId || session.user.id,
  isManagement: session.user.role === 'admin' || session.user.role === 'super_admin',
  projectLeader: Boolean(session.user.projectLeader),
  accountPermissions: session.user.permissions || ['read'],
  role: session.user.role || 'personal',
})))

vi.mock('@/lib/api-auth', () => ({
  isErrorResponse: (value: unknown) => value instanceof Response,
  requireUserAuth: requireUserAuthMock,
}))

vi.mock('@/lib/collaboration/access', () => ({
  getWorkspaceActor: getWorkspaceActorMock,
}))

vi.mock('@/lib/platform-services/config', () => ({
  getPlatformServiceConfigResponse: vi.fn(() => buildConfig()),
}))

describe('api contract - GET /api/frameos/video-pricing-announcement', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.authenticated = false
    state.sessionUser = {
      id: 'user-personal-1',
      actorId: 'user-personal-1',
      workspaceOwnerId: 'user-personal-1',
      role: 'personal',
      permissions: ['read'],
      projectLeader: false,
    }
    state.teamModelMappings = {}
    state.routes = [
      {
        key: 'nori::nori-gpt',
        type: 'llm',
        displayName: 'Qwen 3.8 Max',
        targetModelKey: 'openlux::qwen3.8-max',
        enabled: true,
        sortOrder: 0,
      },
      {
        key: 'nori::norivideo2.5',
        type: 'video',
        displayName: 'Seedance 2.5',
        badge: '旗舰',
        description: '高质量多模态视频生成',
        targetModelKey: 'bopbop::seedance2.5',
        enabled: true,
        isDefault: true,
        sortOrder: 0,
        retailMultiplier: 1.2,
      },
      {
        key: 'nori::wan3.0',
        type: 'video',
        displayName: 'Wan 3.0',
        targetModelKey: 'topenrouter::wan3.0-video',
        enabled: true,
        sortOrder: 1,
        retailMultiplier: 1,
      },
    ]
  })

  it('rejects unauthenticated callers with 401', async () => {
    const { GET } = await import('@/app/api/frameos/video-pricing-announcement/route')
    const req = buildMockRequest({ path: '/api/frameos/video-pricing-announcement', method: 'GET' })
    const res = await GET(req, { params: Promise.resolve({}) })

    expect(res.status).toBe(401)
    expect(requireUserAuthMock).toHaveBeenCalledTimes(1)
    expect(getWorkspaceActorMock).not.toHaveBeenCalled()
  })

  it('returns standard Admin retail per-second video pricing without leaking upstream providers or targetModelKey', async () => {
    state.authenticated = true
    const { GET } = await import('@/app/api/frameos/video-pricing-announcement/route')
    const req = buildMockRequest({ path: '/api/frameos/video-pricing-announcement', method: 'GET' })
    const res = await GET(req, { params: Promise.resolve({}) })
    const body = await res.json() as {
      success: boolean
      unit: string
      columns: string[]
      isTeamMapped: boolean
      models: Array<{
        key: string
        displayName: string
        badge?: string
        description?: string
        isDefault: boolean
        pricesPerSecond: Record<string, number | null>
      }>
    }

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(getWorkspaceActorMock).toHaveBeenCalledWith({
      user: expect.objectContaining({ id: 'user-personal-1' }),
    })

    expect(body).toMatchObject({
      success: true,
      unit: '元/秒',
      columns: ['480p', '720p', '1080p', '4k'],
      isTeamMapped: false,
    })
    expect(body.models).toEqual([
      {
        key: 'nori::norivideo2.5',
        displayName: 'Seedance 2.5',
        badge: '旗舰',
        description: '高质量多模态视频生成',
        isDefault: true,
        pricesPerSecond: {
          '480p': 0.372,
          '720p': 0.552,
          '1080p': 0.996,
          '4k': 2.268,
        },
      },
      {
        key: 'nori::wan3.0',
        displayName: 'Wan 3.0',
        isDefault: false,
        pricesPerSecond: {
          '480p': 0.129,
          '720p': 0.258,
          '1080p': 0.516,
          '4k': null,
        },
      },
    ])

    const rawJson = JSON.stringify(body)
    expect(rawJson).not.toContain('bopbop')
    expect(rawJson).not.toContain('topenrouter')
    expect(rawJson).not.toContain('kuaizi')
    expect(rawJson).not.toContain('openlux')
    expect(rawJson).not.toContain('targetModelKey')
    expect(rawJson).not.toContain('runtimeModelKey')
    expect(rawJson).not.toContain('officialDiscountRate')
    expect(rawJson).not.toContain('retailMultiplier')
  })

  it('serves team-mapped white-label pricing for mapped subaccounts without leaking global routes', async () => {
    state.authenticated = true
    state.sessionUser = {
      id: 'sub-user-1',
      actorId: 'sub-user-1',
      workspaceOwnerId: 'mgr-1',
      role: 'writer',
      permissions: ['read'],
      projectLeader: false,
    }
    state.teamModelMappings = {
      'mgr-1': {
        enabled: true,
        entries: [
          {
            aliasId: 'm_white_video',
            type: 'video',
            displayName: '白牌视频极速版',
            targetModelKey: 'bopbop::seedance2.5-flash',
            enabled: true,
            sortOrder: 0,
          },
        ],
        subaccountOverrides: {},
        updatedAt: null,
        updatedBy: 'mgr-1',
      },
    }

    const { GET } = await import('@/app/api/frameos/video-pricing-announcement/route')
    const req = buildMockRequest({ path: '/api/frameos/video-pricing-announcement', method: 'GET' })
    const res = await GET(req, { params: Promise.resolve({}) })
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(getWorkspaceActorMock).toHaveBeenCalledWith({
      user: expect.objectContaining({
        id: 'sub-user-1',
        workspaceOwnerId: 'mgr-1',
      }),
    })
    expect(body).toMatchObject({
      success: true,
      unit: '元/秒',
      columns: ['480p', '720p', '1080p'],
      isTeamMapped: true,
      models: [
        {
          key: 'team::m_white_video',
          displayName: '白牌视频极速版',
          isDefault: false,
          pricesPerSecond: {
            '480p': 0.21,
            '720p': 0.31,
            '1080p': null,
          },
        },
      ],
    })

    const rawJson = JSON.stringify(body)
    expect(rawJson).not.toContain('bopbop')
    expect(rawJson).not.toContain('topenrouter')
    expect(rawJson).not.toContain('seedance2.5-flash')
  })
})
