import { NextResponse } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildMockRequest } from '../../../helpers/request'

type MockSessionUser = {
  id: string
  actorId?: string | null
  workspaceOwnerId?: string | null
  role?: string | null
  name?: string | null
  email?: string | null
}

const authState = vi.hoisted(() => ({
  session: {
    user: {
      id: 'user-1',
      actorId: 'user-1',
      workspaceOwnerId: 'user-1',
      role: 'admin',
      name: 'Owner',
      email: 'owner@example.com',
    } as MockSessionUser,
  } as { user: MockSessionUser } | null,
}))

const prismaMock = vi.hoisted(() => ({
  userPreference: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
  },
}))

const configMock = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api-auth', () => ({
  isErrorResponse: (value: unknown) => value instanceof NextResponse,
  requireUserAuth: async () => {
    if (!authState.session) {
      return NextResponse.json(
        { success: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } },
        { status: 401 },
      )
    }
    return { session: authState.session }
  },
}))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/platform-services/config', () => ({ getPlatformServiceConfigResponse: configMock }))

const context = { params: Promise.resolve({}) }

function setUserSession(user: MockSessionUser) {
  authState.session = { user }
}

describe('platform-controlled user API config', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    setUserSession({
      id: 'user-1',
      actorId: 'user-1',
      workspaceOwnerId: 'user-1',
      role: 'admin',
      name: 'Owner',
      email: 'owner@example.com',
    })
    prismaMock.userPreference.findUnique.mockResolvedValue({
      analysisModel: 'hfsy::legacy',
      analysisConcurrency: 3,
      imageConcurrency: 5,
      videoConcurrency: 5,
      voiceConcurrency: 5,
      concurrencyCap: 10,
    })
    prismaMock.userPreference.upsert.mockResolvedValue({})
    configMock.mockReturnValue({
      providers: [
        { id: 'deepseek', name: 'DeepSeek', hasApiKey: true },
        { id: 'openlux', name: 'OpenLux', hasApiKey: false },
        { id: 'kuaizi', name: 'Kuaizi', hasApiKey: true },
        { id: 'huimengi', name: 'HuiMeng', hasApiKey: false },
      ],
      models: [
        { modelId: 'deepseek-chat', name: 'DeepSeek Chat', provider: 'deepseek', type: 'llm' },
        { modelId: 'gpt-image-2.5-sunburst', name: 'Internal image alias', provider: 'openlux', type: 'image' },
        { modelId: 'doubao-seedance-2-5-260628', name: 'Internal video alias', provider: 'kuaizi', type: 'video' },
        { modelId: 'speech-2.8-hd', name: 'Internal speech alias', provider: 'kuaizi', type: 'audio' },
      ],
      defaultModels: { analysisModel: 'nori::nori-gpt' },
      catalogRoutes: [
        { key: 'nori::nori-gpt', type: 'llm', displayName: 'Nori GPT', targetModelKey: 'deepseek::deepseek-chat', enabled: true, sortOrder: 0, isDefault: true },
        { key: 'nori::nori-image', type: 'image', displayName: 'GPT Image 2.5', targetModelKey: 'openlux::gpt-image-2.5-sunburst', enabled: true, sortOrder: 1 },
        { key: 'nori::norivideo2.5', type: 'video', displayName: 'Seedance 2.5', targetModelKey: 'kuaizi::doubao-seedance-2-5-260628', enabled: true, sortOrder: 2 },
        { key: 'nori::nori-audio', type: 'audio', displayName: 'Nori Audio', targetModelKey: 'kuaizi::speech-2.8-hd', enabled: false, sortOrder: 3 },
      ],
      customerRouteOverrides: {},
      businessModels: [
        { key: 'nori::nori-gpt', name: 'nori-gpt', customerName: 'Nori GPT', description: '', type: 'llm', tier: 'standard' },
        { key: 'nori::nori-image', name: 'nori-image', customerName: 'GPT Image 2.5', description: '', type: 'image', tier: 'standard' },
        { key: 'nori::norivideo2.5', name: 'LanMiaoTV 2.5', customerName: 'Seedance 2.5', description: '', type: 'video', tier: 'pro' },
        { key: 'nori::nori-audio', name: 'nori-audio', customerName: 'Nori Audio', description: '', type: 'audio', tier: 'standard' },
      ],
      modelRouting: {
        'nori::nori-gpt': 'deepseek::deepseek-chat',
        'nori::nori-image': 'openlux::gpt-image-2.5-sunburst',
        'nori::norivideo2.5': 'kuaizi::doubao-seedance-2-5-260628',
        'nori::nori-audio': 'kuaizi::speech-2.8-hd',
      },
      customerVisibleModels: {
        'nori::nori-gpt': true,
        'nori::nori-image': true,
        'nori::norivideo2.5': true,
        'nori::nori-audio': false,
      },
      internalModelViewUserIds: [],
      customerModelOverrides: {},
      customerModelRoutingOverrides: {},
    })
  })

  it('returns white-labeled configured models, owner permissions, and concurrency policy', async () => {
    const route = await import('@/app/api/user/api-config/route')
    const response = await route.GET(buildMockRequest({ path: '/api/user/api-config', method: 'GET' }), context)
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.models.every((model: { provider: string; modelKey: string; modelId: string; name: string }) => (
      model.provider === 'nori' && model.modelKey === `nori::${model.modelId}` && model.name.length > 0
    ))).toBe(true)
    expect(body.models.some((model: { modelKey: string; name: string }) => model.modelKey === 'nori::nori-gpt' && model.name === 'Nori GPT')).toBe(true)
    expect(body.defaultModels.analysisModel).toBe('nori::nori-gpt')
    expect(body.defaultModels.audioModel).toBe('')
    expect(body.workflowConcurrency).toEqual({ analysis: 3, image: 5, video: 5 })
    expect(body.workflowConcurrencyPolicy).toEqual({ analysis: 3, image: 5, video: 5, voice: 5, cap: 10 })
    expect(body.canEditWorkspaceModels).toBe(true)
    expect(body.canEditWorkflowConcurrency).toBe(true)
    expect(JSON.stringify(body)).not.toContain('legacy-secret')
    expect(JSON.stringify(body)).not.toContain('deepseek-chat')
  })

  it('rejects provider and model writes', async () => {
    const route = await import('@/app/api/user/api-config/route')
    const response = await route.PUT(buildMockRequest({ path: '/api/user/api-config', method: 'PUT', body: { providers: [{ id: 'ark', apiKey: 'legacy-secret' }] } }), context)
    expect(response.status).toBe(403)
    expect(prismaMock.userPreference.upsert).not.toHaveBeenCalled()
  })

  it('stores a valid text default without inventing a media price', async () => {
    const route = await import('@/app/api/user/api-config/route')
    const response = await route.PUT(buildMockRequest({ path: '/api/user/api-config', method: 'PUT', body: { defaultModels: { analysisModel: 'nori::nori-gpt' }, workflowConcurrency: { analysis: 3 } } }), context)
    expect(response.status).toBe(200)
    expect(prismaMock.userPreference.upsert).toHaveBeenCalled()
  })

  it('rejects media models missing from the configured and priced catalog', async () => {
    const route = await import('@/app/api/user/api-config/route')
    const response = await route.PUT(buildMockRequest({ path: '/api/user/api-config', method: 'PUT', body: { defaultModels: { videoModel: 'kuaizi::unpriced-video' }, workflowConcurrency: { analysis: 3 } } }), context)
    expect(response.status).toBe(400)
    expect(prismaMock.userPreference.upsert).not.toHaveBeenCalled()
  })

  it('stores a valid routed media default and concurrency without provider credentials', async () => {
    const route = await import('@/app/api/user/api-config/route')
    const response = await route.PUT(buildMockRequest({ path: '/api/user/api-config', method: 'PUT', body: { defaultModels: { videoModel: 'nori::norivideo2.5' }, workflowConcurrency: { analysis: 3 } } }), context)
    expect(response.status).toBe(200)
    const call = prismaMock.userPreference.upsert.mock.calls[0][0]
    expect(call.where).toEqual({ userId: 'user-1' })
    expect(call.update).toEqual({ videoModel: 'nori::norivideo2.5', analysisConcurrency: 3 })
  })

  it('rejects a disabled capability and a direct upstream default', async () => {
    const route = await import('@/app/api/user/api-config/route')
    for (const videoModel of ['nori::nori-music', 'kuaizi::doubao-seedance-2-5-260628']) {
      const response = await route.PUT(buildMockRequest({ path: '/api/user/api-config', method: 'PUT', body: { defaultModels: { videoModel } } }), context)
      expect(response.status).toBe(400)
    }
    expect(prismaMock.userPreference.upsert).not.toHaveBeenCalled()
  })

  it('reads subaccount independent concurrency policy while inheriting workspace models', async () => {
    setUserSession({
      id: 'user-1',
      actorId: 'sub-1',
      workspaceOwnerId: 'user-1',
      role: 'writer',
      name: 'Subaccount Writer',
    })
    prismaMock.userPreference.findUnique.mockImplementation(async ({ where }: { where: { userId: string } }) => {
      if (where.userId === 'user-1') {
        return {
          analysisModel: 'nori::nori-gpt',
          videoModel: 'nori::norivideo2.5',
          capabilityDefaults: JSON.stringify({ 'nori::norivideo2.5': { resolution: '720p' } }),
          analysisConcurrency: 2,
          imageConcurrency: 2,
          videoConcurrency: 2,
          voiceConcurrency: 2,
          concurrencyCap: 5,
        }
      }
      if (where.userId === 'sub-1') {
        return {
          analysisConcurrency: 9,
          imageConcurrency: 7,
          videoConcurrency: 6,
          voiceConcurrency: 8,
          concurrencyCap: 10,
        }
      }
      return null
    })

    const route = await import('@/app/api/user/api-config/route')
    const response = await route.GET(buildMockRequest({ path: '/api/user/api-config', method: 'GET' }), context)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.defaultModels.analysisModel).toBe('nori::nori-gpt')
    expect(body.defaultModels.videoModel).toBe('nori::norivideo2.5')
    expect(body.capabilityDefaults).toEqual({ 'nori::norivideo2.5': { resolution: '720p' } })
    expect(body.workflowConcurrency).toEqual({ analysis: 9, image: 7, video: 6 })
    expect(body.workflowConcurrencyPolicy).toEqual({ analysis: 9, image: 7, video: 6, voice: 8, cap: 10 })
    expect(body.canEditWorkspaceModels).toBe(false)
    expect(body.canEditWorkflowConcurrency).toBe(true)
  })

  it('allows subaccount to update only its own concurrency row without touching workspace owner', async () => {
    setUserSession({
      id: 'user-1',
      actorId: 'sub-1',
      workspaceOwnerId: 'user-1',
      role: 'storyboard',
      name: 'Subaccount Storyboard',
    })
    prismaMock.userPreference.findUnique.mockResolvedValue({ concurrencyCap: 10 })

    const route = await import('@/app/api/user/api-config/route')
    const response = await route.PUT(
      buildMockRequest({
        path: '/api/user/api-config',
        method: 'PUT',
        body: { workflowConcurrency: { analysis: 9, image: 8, video: 7, voice: 6 } },
      }),
      context,
    )

    expect(response.status).toBe(200)
    expect(prismaMock.userPreference.upsert).toHaveBeenCalledTimes(1)
    expect(prismaMock.userPreference.upsert).toHaveBeenCalledWith({
      where: { userId: 'sub-1' },
      update: {
        analysisConcurrency: 9,
        imageConcurrency: 8,
        videoConcurrency: 7,
        voiceConcurrency: 6,
      },
      create: {
        userId: 'sub-1',
        analysisConcurrency: 9,
        imageConcurrency: 8,
        videoConcurrency: 7,
        voiceConcurrency: 6,
      },
    })
  })

  it('blocks subaccount from modifying workspace defaultModels or capabilityDefaults', async () => {
    setUserSession({
      id: 'user-1',
      actorId: 'sub-1',
      workspaceOwnerId: 'user-1',
      role: 'writer',
    })
    const route = await import('@/app/api/user/api-config/route')

    const resModels = await route.PUT(
      buildMockRequest({
        path: '/api/user/api-config',
        method: 'PUT',
        body: { defaultModels: { analysisModel: 'nori::nori-gpt' }, workflowConcurrency: { analysis: 4 } },
      }),
      context,
    )
    expect(resModels.status).toBe(403)

    const resCaps = await route.PUT(
      buildMockRequest({
        path: '/api/user/api-config',
        method: 'PUT',
        body: { capabilityDefaults: { 'nori::norivideo2.5': { resolution: '720p' } } },
      }),
      context,
    )
    expect(resCaps.status).toBe(403)

    const resEmpty = await route.PUT(
      buildMockRequest({
        path: '/api/user/api-config',
        method: 'PUT',
        body: {},
      }),
      context,
    )
    expect(resEmpty.status).toBe(400)
    expect(prismaMock.userPreference.upsert).not.toHaveBeenCalled()
  })

  it('enforces admin-configured concurrencyCap for subaccounts and owners', async () => {
    setUserSession({
      id: 'user-1',
      actorId: 'sub-1',
      workspaceOwnerId: 'user-1',
      role: 'writer',
    })
    prismaMock.userPreference.findUnique.mockResolvedValue({ concurrencyCap: 5, analysisConcurrency: 5 })

    const route = await import('@/app/api/user/api-config/route')
    const blockedRes = await route.PUT(
      buildMockRequest({
        path: '/api/user/api-config',
        method: 'PUT',
        body: { workflowConcurrency: { analysis: 6 } },
      }),
      context,
    )
    const blockedBody = await blockedRes.json()
    expect(blockedRes.status).toBe(400)
    expect(blockedBody.error.details.field).toBe('workflowConcurrency.analysis')
    expect(blockedBody.error.message).toContain('1 至 5')
    expect(prismaMock.userPreference.upsert).not.toHaveBeenCalled()

    const allowedRes = await route.PUT(
      buildMockRequest({
        path: '/api/user/api-config',
        method: 'PUT',
        body: { workflowConcurrency: { analysis: 5, image: 5, video: 5 } },
      }),
      context,
    )
    expect(allowedRes.status).toBe(200)
  })
})
