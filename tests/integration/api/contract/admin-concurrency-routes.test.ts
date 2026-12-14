import { NextResponse } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ROUTE_CATALOG } from '../../../contracts/route-catalog'
import { buildMockRequest } from '../../../helpers/request'

type MockSessionUser = {
  id: string
  actorId?: string | null
  workspaceOwnerId?: string | null
  role?: string | null
  accountLayer?: string | null
  billingOrigin?: string | null
  workspaceMode?: 'personal' | 'team'
  workspaceSeatLimit?: number
  name?: string | null
}

const authState = vi.hoisted(() => ({
  session: null as { user: MockSessionUser } | null,
}))

const prismaMock = vi.hoisted(() => ({
  user: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    count: vi.fn(),
  },
  userPreference: {
    upsert: vi.fn(),
  },
  creditGrantBucket: {
    groupBy: vi.fn(),
    findMany: vi.fn(),
  },
  paymentOrder: {
    findMany: vi.fn(),
  },
  balanceTransaction: {
    findMany: vi.fn(),
  },
}))

vi.mock('@/lib/redis', () => ({
  redis: { status: 'end' },
}))

vi.mock('@/lib/api-auth', () => {
  const unauthorized = () => NextResponse.json(
    { success: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } },
    { status: 401 },
  )
  const forbidden = (message = 'Forbidden') => NextResponse.json(
    { success: false, error: { code: 'FORBIDDEN', message } },
    { status: 403 },
  )
  return {
    isErrorResponse: (value: unknown) => value instanceof NextResponse,
    forbidden,
    requireAdminAuth: async () => {
      if (!authState.session) return unauthorized()
      const role = authState.session.user.role
      const isStudioPersonal =
        role === 'personal'
        && authState.session.user.workspaceMode === 'team'
        && (authState.session.user.workspaceSeatLimit ?? 1) > 1
      if (role !== 'super_admin' && role !== 'admin' && !isStudioPersonal) {
        return forbidden('仅管理账号可以执行此操作。')
      }
      return { session: authState.session }
    },
    requireSuperAdminAuth: async () => {
      if (!authState.session) return unauthorized()
      if (authState.session.user.role !== 'super_admin') {
        return forbidden('仅平台 Admin 可以管理全局服务配置。')
      }
      return { session: authState.session }
    },
  }
})

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))

const superAdminSession: MockSessionUser = {
  id: 'sa-1',
  actorId: 'sa-1',
  workspaceOwnerId: null,
  role: 'super_admin',
  accountLayer: 'platform_admin',
  billingOrigin: 'platform',
}

const managerASession: MockSessionUser = {
  id: 'mgr-a',
  actorId: 'mgr-a',
  workspaceOwnerId: 'mgr-a',
  role: 'admin',
  accountLayer: 'team_admin',
  billingOrigin: 'b2b_managed',
}

const studioPersonalSession: MockSessionUser = {
  id: 'personal-studio',
  actorId: 'personal-studio',
  workspaceOwnerId: 'personal-studio',
  role: 'personal',
  accountLayer: 'personal_user',
  billingOrigin: 'self_serve',
  workspaceMode: 'team',
  workspaceSeatLimit: 5,
}

const plainPersonalSession: MockSessionUser = {
  id: 'personal-1',
  actorId: 'personal-1',
  workspaceOwnerId: 'personal-1',
  role: 'personal',
  accountLayer: 'personal_user',
  billingOrigin: 'self_serve',
  workspaceMode: 'personal',
  workspaceSeatLimit: 1,
}

const subaccountSession: MockSessionUser = {
  id: 'mgr-a',
  actorId: 'sub-a1',
  workspaceOwnerId: 'mgr-a',
  role: 'writer',
  accountLayer: 'team_member',
  billingOrigin: 'b2b_managed',
}

const sampleUsers = [
  {
    id: 'personal-1',
    name: 'Personal Alice',
    role: 'personal',
    roleLabel: null,
    accountLayer: 'personal_user',
    billingOrigin: 'self_serve',
    status: 'active',
    parentAccountId: null,
    workspaceOwnerId: null,
    phoneHash: 'hash-1',
    phoneMasked: '138****0001',
    phoneEncrypted: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    workspaceTeamProfile: { mode: 'personal', seatLimit: 1 },
    preferences: {
      analysisConcurrency: 8,
      imageConcurrency: 5,
      videoConcurrency: 5,
      voiceConcurrency: 5,
      concurrencyCap: 10,
    },
  },
  {
    id: 'mgr-a',
    name: 'Studio Alpha',
    role: 'admin',
    roleLabel: null,
    accountLayer: 'team_admin',
    billingOrigin: 'b2b_managed',
    status: 'active',
    parentAccountId: 'sa-1',
    workspaceOwnerId: null,
    phoneHash: null,
    phoneMasked: null,
    phoneEncrypted: null,
    createdAt: new Date('2026-12-02T00:00:00Z'),
    workspaceTeamProfile: { mode: 'team', seatLimit: 10 },
    preferences: {
      analysisConcurrency: 5,
      imageConcurrency: 5,
      videoConcurrency: 5,
      voiceConcurrency: 5,
      concurrencyCap: 5,
    },
  },
  {
    id: 'sub-a1',
    name: 'Writer A1',
    role: 'writer',
    roleLabel: '编剧',
    accountLayer: 'team_member',
    billingOrigin: 'b2b_managed',
    status: 'active',
    parentAccountId: 'mgr-a',
    workspaceOwnerId: 'mgr-a',
    phoneHash: null,
    phoneMasked: null,
    phoneEncrypted: null,
    createdAt: new Date('2026-12-03T00:00:00Z'),
    workspaceTeamProfile: null,
    preferences: {
      analysisConcurrency: 10,
      imageConcurrency: 8,
      videoConcurrency: 6,
      voiceConcurrency: 5,
      concurrencyCap: 10,
    },
  },
  {
    id: 'sub-b1',
    name: 'Storyboard B1',
    role: 'storyboard',
    roleLabel: '分镜',
    accountLayer: 'team_member',
    billingOrigin: 'b2b_managed',
    status: 'active',
    parentAccountId: 'mgr-b',
    workspaceOwnerId: 'mgr-b',
    phoneHash: null,
    phoneMasked: null,
    phoneEncrypted: null,
    createdAt: new Date('2026-12-04T00:00:00Z'),
    workspaceTeamProfile: null,
    preferences: null,
  },
]

describe('api contract - admin & team concurrency management routes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    authState.session = null
    prismaMock.user.findMany.mockResolvedValue(sampleUsers)
    prismaMock.user.findFirst.mockResolvedValue(null)
    prismaMock.user.findUnique.mockResolvedValue(null)
    prismaMock.user.count.mockResolvedValue(0)
    prismaMock.creditGrantBucket.groupBy.mockResolvedValue([])
    prismaMock.creditGrantBucket.findMany.mockResolvedValue([])
    prismaMock.paymentOrder.findMany.mockResolvedValue([])
    prismaMock.balanceTransaction.findMany.mockResolvedValue([])
    prismaMock.userPreference.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => create)
  })

  it('registers both new concurrency routes in sorted order inside ROUTE_CATALOG', () => {
    const files = ROUTE_CATALOG.map((entry) => entry.routeFile)
    const itemIdx = files.indexOf('src/app/api/admin/accounts/[userId]/concurrency/route.ts')
    const creditsIdx = files.indexOf('src/app/api/admin/accounts/[userId]/credits/route.ts')
    const listIdx = files.indexOf('src/app/api/admin/accounts/concurrency/route.ts')
    const bulkCreditsIdx = files.indexOf('src/app/api/admin/accounts/bulk-credits/route.ts')
    const accountsIdx = files.indexOf('src/app/api/admin/accounts/route.ts')

    expect(itemIdx).toBeGreaterThanOrEqual(0)
    expect(itemIdx).toBeLessThan(creditsIdx)
    expect(bulkCreditsIdx).toBeGreaterThanOrEqual(0)
    expect(listIdx).toBeGreaterThan(bulkCreditsIdx)
    expect(listIdx).toBeLessThan(accountsIdx)
  })

  it('rejects unauthenticated and unauthorized callers on concurrency routes', async () => {
    const listRoute = await import('@/app/api/admin/accounts/concurrency/route')
    const patchRoute = await import('@/app/api/admin/accounts/[userId]/concurrency/route')

    expect((await listRoute.GET(buildMockRequest({ path: '/api/admin/accounts/concurrency', method: 'GET' }), { params: Promise.resolve({}) })).status).toBe(401)
    expect((await patchRoute.PATCH(buildMockRequest({ path: '/api/admin/accounts/sub-a1/concurrency', method: 'PATCH', body: { preset: 'standard_5' } }), { params: Promise.resolve({ userId: 'sub-a1' }) })).status).toBe(401)

    for (const user of [plainPersonalSession, subaccountSession]) {
      authState.session = { user }
      expect((await listRoute.GET(buildMockRequest({ path: '/api/admin/accounts/concurrency', method: 'GET' }), { params: Promise.resolve({}) })).status).toBe(403)
      expect((await patchRoute.PATCH(buildMockRequest({ path: '/api/admin/accounts/sub-a1/concurrency', method: 'PATCH', body: { preset: 'standard_5' } }), { params: Promise.resolve({ userId: 'sub-a1' }) })).status).toBe(403)
    }
  })

  it('allows super_admin to list, filter, and summarize personal, manager, and subaccount users independently', async () => {
    authState.session = { user: superAdminSession }
    prismaMock.user.findMany
      .mockResolvedValueOnce(sampleUsers)
      .mockResolvedValueOnce([{ id: 'mgr-b', name: 'Studio Beta' }])

    const listRoute = await import('@/app/api/admin/accounts/concurrency/route')
    const res = await listRoute.GET(
      buildMockRequest({ path: '/api/admin/accounts/concurrency', method: 'GET' }),
      { params: Promise.resolve({}) },
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.operatorRole).toBe('super_admin')
    expect(body.defaultCap).toBe(10)
    expect(body.defaultConcurrency).toBe(5)
    expect(body.managerConcurrency).toBeNull()
    expect(body.summary).toEqual({
      total: 4,
      customConfigured: 3,
      cappedAt5: 1,
      cappedAt10: 3,
      subaccounts: 2,
      managers: 1,
      personal: 1,
    })
    expect(body.items.map((item: { id: string }) => item.id)).toEqual([
      'personal-1',
      'mgr-a',
      'sub-a1',
      'sub-b1',
    ])
    const subB1 = body.items.find((item: { id: string }) => item.id === 'sub-b1')
    expect(subB1).toMatchObject({
      accountType: 'subaccount',
      managerId: 'mgr-b',
      managerName: 'Studio Beta',
      canEdit: true,
      concurrency: { analysis: 5, image: 5, video: 5, voice: 5, cap: 10 },
    })

    // Filter by accountType + search query
    prismaMock.user.findMany
      .mockResolvedValueOnce(sampleUsers)
      .mockResolvedValueOnce([{ id: 'mgr-b', name: 'Studio Beta' }])
    const filteredRes = await listRoute.GET(
      buildMockRequest({ path: '/api/admin/accounts/concurrency?accountType=subaccount&q=beta', method: 'GET' }),
      { params: Promise.resolve({}) },
    )
    const filteredBody = await filteredRes.json()
    expect(filteredRes.status).toBe(200)
    expect(filteredBody.items).toHaveLength(1)
    expect(filteredBody.items[0].id).toBe('sub-b1')
  })

  it('scopes team admin and Studio personal managers to their own read-only row and direct subaccounts', async () => {
    const listRoute = await import('@/app/api/admin/accounts/concurrency/route')

    authState.session = { user: managerASession }
    prismaMock.user.findMany.mockResolvedValueOnce(sampleUsers)
    const res = await listRoute.GET(
      buildMockRequest({ path: '/api/admin/accounts/concurrency', method: 'GET' }),
      { params: Promise.resolve({}) },
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.items.map((i: { id: string; canEdit: boolean }) => ({ id: i.id, canEdit: i.canEdit }))).toEqual([
      { id: 'mgr-a', canEdit: false },
      { id: 'sub-a1', canEdit: true },
    ])
    expect(body.managerConcurrency).toEqual({ analysis: 5, image: 5, video: 5, voice: 5, cap: 5 })

    // Studio personal workspace owner can also list direct subaccounts
    authState.session = { user: studioPersonalSession }
    prismaMock.user.findMany.mockResolvedValueOnce([
      {
        id: 'personal-studio',
        name: 'Studio Owner',
        role: 'personal',
        roleLabel: null,
        accountLayer: 'personal_user',
        billingOrigin: 'self_serve',
        status: 'active',
        parentAccountId: null,
        workspaceOwnerId: null,
        phoneHash: 'hash-s',
        phoneMasked: '139****9999',
        phoneEncrypted: null,
        createdAt: new Date('2026-12-01T00:00:00Z'),
        workspaceTeamProfile: { mode: 'team', seatLimit: 5 },
        preferences: null,
      },
      {
        id: 'studio-sub-1',
        name: 'Studio Member',
        role: 'writer',
        roleLabel: null,
        accountLayer: 'team_member',
        billingOrigin: 'self_serve',
        status: 'active',
        parentAccountId: 'personal-studio',
        workspaceOwnerId: 'personal-studio',
        phoneHash: null,
        phoneMasked: null,
        phoneEncrypted: null,
        createdAt: new Date('2026-12-02T00:00:00Z'),
        workspaceTeamProfile: null,
        preferences: { concurrencyCap: 5, analysisConcurrency: 5 },
      },
    ])
    const studioRes = await listRoute.GET(
      buildMockRequest({ path: '/api/admin/accounts/concurrency', method: 'GET' }),
      { params: Promise.resolve({}) },
    )
    const studioBody = await studioRes.json()
    expect(studioRes.status).toBe(200)
    expect(studioBody.items.map((i: { id: string; canEdit: boolean }) => ({ id: i.id, canEdit: i.canEdit }))).toEqual([
      { id: 'personal-studio', canEdit: false },
      { id: 'studio-sub-1', canEdit: true },
    ])
  })

  it('supports super_admin 5/10 presets, clamping on cap downgrade, and blocks super_admin targets', async () => {
    authState.session = { user: superAdminSession }
    const patchRoute = await import('@/app/api/admin/accounts/[userId]/concurrency/route')

    // Missing target -> 404
    prismaMock.user.findFirst.mockResolvedValueOnce(null)
    const notFoundRes = await patchRoute.PATCH(
      buildMockRequest({ path: '/api/admin/accounts/missing/concurrency', method: 'PATCH', body: { preset: 'standard_5' } }),
      { params: Promise.resolve({ userId: 'missing' }) },
    )
    expect(notFoundRes.status).toBe(404)

    // Super admin target -> 403
    prismaMock.user.findFirst.mockResolvedValueOnce({ id: 'sa-2', role: 'super_admin', status: 'active', parentAccountId: null, workspaceOwnerId: null, preferences: null })
    const saTargetRes = await patchRoute.PATCH(
      buildMockRequest({ path: '/api/admin/accounts/sa-2/concurrency', method: 'PATCH', body: { preset: 'max_10' } }),
      { params: Promise.resolve({ userId: 'sa-2' }) },
    )
    expect(saTargetRes.status).toBe(403)

    // Preset standard_5 on personal account
    prismaMock.user.findFirst.mockResolvedValueOnce({ id: 'personal-1', role: 'personal', status: 'active', parentAccountId: null, workspaceOwnerId: null, preferences: null })
    const stdRes = await patchRoute.PATCH(
      buildMockRequest({ path: '/api/admin/accounts/personal-1/concurrency', method: 'PATCH', body: { preset: 'standard_5' } }),
      { params: Promise.resolve({ userId: 'personal-1' }) },
    )
    const stdBody = await stdRes.json()
    expect(stdRes.status).toBe(200)
    expect(stdBody.concurrency).toEqual({ analysis: 5, image: 5, video: 5, voice: 5, cap: 5 })
    expect(prismaMock.userPreference.upsert).toHaveBeenCalledWith({
      where: { userId: 'personal-1' },
      update: {
        concurrencyCap: 5,
        analysisConcurrency: 5,
        imageConcurrency: 5,
        videoConcurrency: 5,
        voiceConcurrency: 5,
      },
      create: {
        userId: 'personal-1',
        concurrencyCap: 5,
        analysisConcurrency: 5,
        imageConcurrency: 5,
        videoConcurrency: 5,
        voiceConcurrency: 5,
      },
      select: {
        analysisConcurrency: true,
        imageConcurrency: true,
        videoConcurrency: true,
        voiceConcurrency: true,
        concurrencyCap: true,
      },
    })

    // Preset max_10 on manager account
    prismaMock.user.findFirst.mockResolvedValueOnce({ id: 'mgr-a', role: 'admin', status: 'active', parentAccountId: 'sa-1', workspaceOwnerId: null, preferences: null })
    const maxRes = await patchRoute.PATCH(
      buildMockRequest({ path: '/api/admin/accounts/mgr-a/concurrency', method: 'PATCH', body: { preset: 'max_10' } }),
      { params: Promise.resolve({ userId: 'mgr-a' }) },
    )
    const maxBody = await maxRes.json()
    expect(maxRes.status).toBe(200)
    expect(maxBody.concurrency).toEqual({ analysis: 10, image: 10, video: 10, voice: 10, cap: 10 })

    // Lowering cap from 10 to 5 clamps previously stored channel values automatically
    prismaMock.user.findFirst.mockResolvedValueOnce({
      id: 'sub-a1',
      role: 'writer',
      status: 'active',
      parentAccountId: 'mgr-a',
      workspaceOwnerId: 'mgr-a',
      preferences: {
        analysisConcurrency: 9,
        imageConcurrency: 10,
        videoConcurrency: 4,
        voiceConcurrency: 8,
        concurrencyCap: 10,
      },
    })
    const clampRes = await patchRoute.PATCH(
      buildMockRequest({ path: '/api/admin/accounts/sub-a1/concurrency', method: 'PATCH', body: { cap: 5 } }),
      { params: Promise.resolve({ userId: 'sub-a1' }) },
    )
    const clampBody = await clampRes.json()
    expect(clampRes.status).toBe(200)
    expect(clampBody.concurrency).toEqual({ analysis: 5, image: 5, video: 4, voice: 5, cap: 5 })
    expect(prismaMock.userPreference.upsert).toHaveBeenLastCalledWith({
      where: { userId: 'sub-a1' },
      update: {
        concurrencyCap: 5,
        analysisConcurrency: 5,
        imageConcurrency: 5,
        videoConcurrency: 4,
        voiceConcurrency: 5,
      },
      create: {
        userId: 'sub-a1',
        concurrencyCap: 5,
        analysisConcurrency: 5,
        imageConcurrency: 5,
        videoConcurrency: 4,
        voiceConcurrency: 5,
      },
      select: {
        analysisConcurrency: true,
        imageConcurrency: true,
        videoConcurrency: true,
        voiceConcurrency: true,
        concurrencyCap: true,
      },
    })
  })

  it('enforces team manager isolation (direct subaccount allowed; self-escalation & cross-workspace blocked)', async () => {
    authState.session = { user: managerASession }
    const patchRoute = await import('@/app/api/admin/accounts/[userId]/concurrency/route')

    // Direct subaccount -> allowed
    prismaMock.user.findFirst.mockResolvedValueOnce({
      id: 'sub-a1',
      role: 'writer',
      status: 'active',
      parentAccountId: 'mgr-a',
      workspaceOwnerId: 'mgr-a',
      preferences: null,
    })
    const okRes = await patchRoute.PATCH(
      buildMockRequest({ path: '/api/admin/accounts/sub-a1/concurrency', method: 'PATCH', body: { preset: 'unlocked_5_10', analysis: 8 } }),
      { params: Promise.resolve({ userId: 'sub-a1' }) },
    )
    const okBody = await okRes.json()
    expect(okRes.status).toBe(200)
    expect(okBody.concurrency).toEqual({ analysis: 8, image: 5, video: 5, voice: 5, cap: 10 })

    // Self-escalation -> 403
    prismaMock.user.findFirst.mockResolvedValueOnce({
      id: 'mgr-a',
      role: 'admin',
      status: 'active',
      parentAccountId: 'sa-1',
      workspaceOwnerId: null,
      preferences: null,
    })
    expect((await patchRoute.PATCH(
      buildMockRequest({ path: '/api/admin/accounts/mgr-a/concurrency', method: 'PATCH', body: { preset: 'max_10' } }),
      { params: Promise.resolve({ userId: 'mgr-a' }) },
    )).status).toBe(403)

    // Cross-workspace subaccount -> 403
    prismaMock.user.findFirst.mockResolvedValueOnce({
      id: 'sub-b1',
      role: 'storyboard',
      status: 'active',
      parentAccountId: 'mgr-b',
      workspaceOwnerId: 'mgr-b',
      preferences: null,
    })
    expect((await patchRoute.PATCH(
      buildMockRequest({ path: '/api/admin/accounts/sub-b1/concurrency', method: 'PATCH', body: { preset: 'standard_5' } }),
      { params: Promise.resolve({ userId: 'sub-b1' }) },
    )).status).toBe(403)

    // Personal user -> 403
    prismaMock.user.findFirst.mockResolvedValueOnce({
      id: 'personal-1',
      role: 'personal',
      status: 'active',
      parentAccountId: null,
      workspaceOwnerId: null,
      preferences: null,
    })
    expect((await patchRoute.PATCH(
      buildMockRequest({ path: '/api/admin/accounts/personal-1/concurrency', method: 'PATCH', body: { preset: 'standard_5' } }),
      { params: Promise.resolve({ userId: 'personal-1' }) },
    )).status).toBe(403)
    expect(prismaMock.userPreference.upsert).toHaveBeenCalledTimes(1)
  })

  it('rejects invalid concurrency patch payloads with 400 INVALID_PARAMS', async () => {
    authState.session = { user: superAdminSession }
    const patchRoute = await import('@/app/api/admin/accounts/[userId]/concurrency/route')

    const invalidBodies: unknown[] = [
      {},
      { preset: 'unlimited_99' },
      { cap: 0 },
      { cap: 11 },
      { cap: 5.5 },
      { cap: 5, video: 6 },
      { analysis: 0 },
    ]

    for (const body of invalidBodies) {
      prismaMock.user.findFirst.mockResolvedValueOnce({
        id: 'personal-1',
        role: 'personal',
        status: 'active',
        parentAccountId: null,
        workspaceOwnerId: null,
        preferences: null,
      })
      const res = await patchRoute.PATCH(
        buildMockRequest({ path: '/api/admin/accounts/personal-1/concurrency', method: 'PATCH', body }),
        { params: Promise.resolve({ userId: 'personal-1' }) },
      )
      expect(res.status).toBe(400)
    }
    expect(prismaMock.userPreference.upsert).not.toHaveBeenCalled()
  })

  it('exposes personal account concurrency visibility in personal list and detail routes', async () => {
    authState.session = { user: superAdminSession }
    const personalListRoute = await import('@/app/api/admin/accounts/personal/route')
    const personalDetailRoute = await import('@/app/api/admin/accounts/personal/[userId]/route')

    prismaMock.user.count.mockResolvedValueOnce(1)
    prismaMock.user.findMany.mockResolvedValueOnce([
      {
        id: 'personal-1',
        name: 'Personal Alice',
        status: 'active',
        phoneMasked: '138****0001',
        phoneEncrypted: null,
        inviteCode: 'INV001',
        membershipTier: 'pro',
        ahaOfferExpiresAt: null,
        ahaOfferUsedAt: null,
        createdAt: new Date('2026-12-01T00:00:00Z'),
        lastLoginAt: null,
        balance: { balance: 12, frozenAmount: 0, totalSpent: 3 },
        membershipSubscription: null,
        workspaceTeamProfile: { mode: 'personal', seatLimit: 1 },
        preferences: {
          analysisConcurrency: 9,
          imageConcurrency: 7,
          videoConcurrency: 5,
          voiceConcurrency: 4,
          concurrencyCap: 10,
        },
      },
    ])

    const listRes = await personalListRoute.GET(
      buildMockRequest({ path: '/api/admin/accounts/personal', method: 'GET' }),
      { params: Promise.resolve({}) },
    )
    const listBody = await listRes.json()
    expect(listRes.status).toBe(200)
    expect(listBody.users[0].concurrency).toEqual({
      analysis: 9,
      image: 7,
      video: 5,
      voice: 4,
      cap: 10,
    })
    expect(listBody.users[0].balancePoints).toBe(1200)

    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: 'personal-1',
      name: 'Personal Alice',
      role: 'admin',
      status: 'active',
      phoneMasked: '138****0001',
      phoneEncrypted: null,
      inviteCode: 'INV001',
      membershipTier: 'pro',
      ahaOfferExpiresAt: null,
      ahaOfferUsedAt: null,
      createdAt: new Date('2026-12-01T00:00:00Z'),
      lastLoginAt: null,
      balance: { balance: 12, frozenAmount: 0, totalSpent: 3 },
      membershipSubscription: null,
      workspaceTeamProfile: { mode: 'personal', seatLimit: 1 },
      preferences: {
        analysisConcurrency: 8,
        imageConcurrency: 6,
        videoConcurrency: 5,
        voiceConcurrency: 5,
        concurrencyCap: 5,
      },
    })

    const detailRes = await personalDetailRoute.GET(
      buildMockRequest({ path: '/api/admin/accounts/personal/personal-1', method: 'GET' }),
      { params: Promise.resolve({ userId: 'personal-1' }) },
    )
    const detailBody = await detailRes.json()
    expect(detailRes.status).toBe(200)
    expect(detailBody.user.concurrency).toEqual({
      analysis: 5,
      image: 5,
      video: 5,
      voice: 5,
      cap: 5,
    })
    expect(detailBody.user.phoneEncrypted).toBeUndefined()
    expect(detailBody.user.preferences).toBeUndefined()
  })
})
