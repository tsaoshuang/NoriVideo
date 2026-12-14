import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildMockRequest } from '../../../helpers/request'

interface MockUserRow {
  id: string
  name: string | null
  email: string | null
  role: string
  roleLabel: string | null
  accountLayer: string
  billingOrigin: string
  opsScopes: string[] | null
  status: string
  permissions: unknown
  projectLeader: boolean
  sessionVersion: number
  passwordChangeRequired: boolean
  workspaceOwnerId: string | null
  parentAccountId: string | null
  phoneHash: string | null
  phoneMasked: string | null
  phoneEncrypted: string | null
  inviteCode: string | null
  membershipTier: string
  accessUnlockedAt: Date | null
  accessInviteCode: string | null
  inviteIssuerEnabled: boolean
  parentAccount: { id: string; role: string; status: string } | null
  coinCredits: number
  balance: { balance: number } | null
}

interface MockCodeRow {
  id: string
  code: string
  label: string | null
  points: number
  maxUses: number
  usedCount: number
  maxUsesPerUser: number
  status: string
  expiresAt: Date | null
  createdByUserId: string
  createdAt: Date
  updatedAt: Date
}

interface MockRecordRow {
  id: string
  codeId: string
  code: string
  userId: string
  pointsGranted: number
  bucketId: string | null
  redeemedAt: Date
}

const getServerSessionMock = vi.hoisted(() => vi.fn())
const checkRateLimitMock = vi.hoisted(() => vi.fn())

const dbState = vi.hoisted(() => ({
  users: new Map<string, MockUserRow>(),
  codes: new Map<string, MockCodeRow>(),
  records: [] as MockRecordRow[],
  balances: new Map<string, number>(),
  buckets: [] as Array<Record<string, unknown>>,
  transactions: [] as Array<Record<string, unknown>>,
  codeSeq: 1,
  bucketSeq: 1,
  txSeq: 1,
}))

function matchCodeWhere(row: MockCodeRow, where?: Record<string, unknown>): boolean {
  if (!where) return true
  if (typeof where.id === 'string' && row.id !== where.id) return false
  if (typeof where.code === 'string' && row.code !== where.code) return false
  if (typeof where.status === 'string' && row.status !== where.status) return false
  if (where.usedCount && typeof where.usedCount === 'object') {
    const cond = where.usedCount as { lt?: number; lte?: number }
    if (cond.lt !== undefined && !(row.usedCount < cond.lt)) return false
    if (cond.lte !== undefined && !(row.usedCount <= cond.lte)) return false
  }
  if (Array.isArray(where.OR)) {
    const ok = where.OR.some((clause) => {
      if (!clause || typeof clause !== 'object') return false
      const c = clause as Record<string, unknown>
      if ('expiresAt' in c) {
        if (c.expiresAt === null) return row.expiresAt === null
        if (c.expiresAt && typeof c.expiresAt === 'object') {
          const gt = (c.expiresAt as { gt?: Date }).gt
          if (gt) return Boolean(row.expiresAt && row.expiresAt.getTime() > gt.getTime())
        }
      }
      if (c.code && typeof c.code === 'object') {
        return row.code.includes(String((c.code as { contains?: string }).contains || ''))
      }
      if (c.label && typeof c.label === 'object') {
        return Boolean(row.label && row.label.includes(String((c.label as { contains?: string }).contains || '')))
      }
      return false
    })
    if (!ok) return false
  }
  return true
}

const prismaMock = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(async () => []),
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => dbState.users.get(where.id) ?? null),
      findMany: vi.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) => {
        const list = Array.from(dbState.users.values())
        if (where?.id?.in) {
          const set = new Set(where.id.in)
          return list.filter((u) => set.has(u.id))
        }
        return list
      }),
    },
    accountPermissionGrant: {
      findMany: vi.fn(async () => []),
    },
    platformAccessInviteCode: {
      findUnique: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
    creditRedemptionCode: {
      count: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) =>
        Array.from(dbState.codes.values()).filter((r) => matchCodeWhere(r, where)).length,
      ),
      findUnique: vi.fn(async ({ where }: { where: { id?: string; code?: string } }) => {
        for (const r of dbState.codes.values()) {
          if (where.id && r.id === where.id) return r
          if (where.code && r.code === where.code) return r
        }
        return null
      }),
      findMany: vi.fn(
        async ({
          where,
          skip = 0,
          take,
        }: {
          where?: Record<string, unknown>
          skip?: number
          take?: number
        } = {}) => {
          let rows = Array.from(dbState.codes.values())
          if (where?.code && typeof where.code === 'object' && 'in' in where.code) {
            const set = new Set((where.code as { in: string[] }).in)
            rows = rows.filter((r) => set.has(r.code))
          } else {
            rows = rows.filter((r) => matchCodeWhere(r, where))
          }
          rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          return rows.slice(skip, take !== undefined ? skip + take : undefined)
        },
      ),
      create: vi.fn(async ({ data }: { data: Omit<MockCodeRow, 'id' | 'createdAt' | 'updatedAt'> }) => {
        const now = new Date()
        const row: MockCodeRow = {
          id: `crc_${dbState.codeSeq++}`,
          ...data,
          createdAt: now,
          updatedAt: now,
        }
        dbState.codes.set(row.id, row)
        return row
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<MockCodeRow> }) => {
        const row = dbState.codes.get(where.id)
        if (!row) throw new Error('Not found')
        const updated = { ...row, ...data, updatedAt: new Date() }
        dbState.codes.set(where.id, updated)
        return updated
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>
          data: { usedCount?: { increment?: number }; status?: string; label?: string | null; maxUses?: number; maxUsesPerUser?: number; expiresAt?: Date | null }
        }) => {
          let count = 0
          for (const row of dbState.codes.values()) {
            if (!matchCodeWhere(row, where)) continue
            if (data.usedCount?.increment) row.usedCount += data.usedCount.increment
            if (data.status !== undefined) row.status = data.status
            if (data.label !== undefined) row.label = data.label
            if (data.maxUses !== undefined) row.maxUses = data.maxUses
            if (data.maxUsesPerUser !== undefined) row.maxUsesPerUser = data.maxUsesPerUser
            if (data.expiresAt !== undefined) row.expiresAt = data.expiresAt
            row.updatedAt = new Date()
            count += 1
          }
          return { count }
        },
      ),
    },
    creditRedemptionRecord: {
      count: vi.fn(async ({ where }: { where?: { codeId?: string; userId?: string } } = {}) =>
        dbState.records.filter(
          (r) => (!where?.codeId || r.codeId === where.codeId) && (!where?.userId || r.userId === where.userId),
        ).length,
      ),
      aggregate: vi.fn(async () => ({
        _count: { _all: dbState.records.length },
        _sum: {
          pointsGranted: dbState.records.reduce((acc, r) => acc + r.pointsGranted, 0),
        },
      })),
      findMany: vi.fn(async ({ where }: { where?: { codeId?: { in?: string[] } } } = {}) => {
        let rows = [...dbState.records]
        if (where?.codeId?.in) {
          const set = new Set(where.codeId.in)
          rows = rows.filter((r) => set.has(r.codeId))
        }
        rows.sort((a, b) => b.redeemedAt.getTime() - a.redeemedAt.getTime())
        return rows
      }),
      create: vi.fn(async ({ data }: { data: MockRecordRow }) => {
        dbState.records.push(data)
        return data
      }),
    },
    creditGrantBucket: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const bucket = { id: `bucket_${dbState.bucketSeq++}`, ...data }
        dbState.buckets.push(bucket)
        return bucket
      }),
    },
    userBalance: {
      findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => ({
        balance: dbState.balances.get(where.userId) ?? 0,
      })),
      upsert: vi.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { userId: string }
          create: { balance: number }
          update: { balance?: { increment?: number } }
        }) => {
          const cur = dbState.balances.get(where.userId)
          const next = cur === undefined ? create.balance : cur + (update.balance?.increment ?? 0)
          dbState.balances.set(where.userId, next)
          return { userId: where.userId, balance: next }
        },
      ),
    },
    balanceTransaction: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `btx_${dbState.txSeq++}`, ...data }
        dbState.transactions.push(row)
        return row
      }),
    },
  }

  return {
    prisma: {
      ...tx,
      $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => await fn(tx),
    },
  }
})

vi.mock('next-auth/next', () => ({ getServerSession: getServerSessionMock }))
vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers()) }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/prisma', () => prismaMock)
vi.mock('@/lib/prisma-retry', () => ({
  withPrismaRetry: vi.fn(async (op: () => Promise<unknown>) => await op()),
}))
vi.mock('@/lib/test-mode', () => ({
  isTestModeEnabled: vi.fn(() => false),
  getOrCreateTestModeSession: vi.fn(),
}))
vi.mock('@/lib/logging/core', () => ({
  logInfo: vi.fn(),
  logWarn: vi.fn(),
  logError: vi.fn(),
  createScopedLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    event: vi.fn(),
  }),
}))
vi.mock('@/lib/rate-limit', async () => {
  const actual = await vi.importActual<typeof import('@/lib/rate-limit')>('@/lib/rate-limit')
  return {
    ...actual,
    checkRateLimit: checkRateLimitMock,
  }
})

function makeUserRow(overrides: Partial<MockUserRow> & { id: string; role: string }): MockUserRow {
  return {
    name: '测试用户',
    email: null,
    roleLabel: null,
    accountLayer: 'personal_user',
    billingOrigin: 'self_serve',
    opsScopes: null,
    status: 'active',
    permissions: null,
    projectLeader: false,
    sessionVersion: 1,
    passwordChangeRequired: false,
    workspaceOwnerId: null,
    parentAccountId: null,
    phoneHash: null,
    phoneMasked: '138****0000',
    phoneEncrypted: null,
    inviteCode: null,
    membershipTier: 'free',
    accessUnlockedAt: new Date('2026-12-01T00:00:00Z'),
    accessInviteCode: 'LMBASE01',
    inviteIssuerEnabled: false,
    parentAccount: null,
    coinCredits: 0,
    balance: { balance: 0 },
    ...overrides,
  }
}

function setSessionUser(user: MockUserRow | null) {
  if (!user) {
    getServerSessionMock.mockResolvedValue(null)
    return
  }
  getServerSessionMock.mockResolvedValue({
    user: {
      id: user.id,
      actorId: user.id,
      name: user.name,
      role: user.role,
      status: user.status,
      sessionVersion: user.sessionVersion,
    },
  })
}

const emptyCtx = { params: Promise.resolve({}) }

describe('credit redemption code API route contracts', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    dbState.users.clear()
    dbState.codes.clear()
    dbState.records = []
    dbState.balances.clear()
    dbState.buckets = []
    dbState.transactions = []
    dbState.codeSeq = 1
    dbState.bucketSeq = 1
    dbState.txSeq = 1

    const rateLimitActual = await vi.importActual<typeof import('@/lib/rate-limit')>('@/lib/rate-limit')
    rateLimitActual.resetRateLimitFallbackStateForTests()
    checkRateLimitMock.mockImplementation(async () => ({
      limited: false,
      remaining: 14,
      retryAfterSeconds: 0,
    }))

    dbState.users.set(
      'sa_1',
      makeUserRow({
        id: 'sa_1',
        name: '平台 Admin',
        role: 'super_admin',
        accountLayer: 'platform_admin',
        billingOrigin: 'b2b_managed',
      }),
    )
    dbState.users.set(
      'personal_1',
      makeUserRow({
        id: 'personal_1',
        name: '个人创作者',
        role: 'personal',
        accountLayer: 'personal_user',
      }),
    )
    dbState.users.set(
      'issuer_1',
      makeUserRow({
        id: 'issuer_1',
        name: '开白讲师',
        role: 'personal',
        accountLayer: 'personal_user',
        inviteIssuerEnabled: true,
      }),
    )
    dbState.users.set(
      'team_admin_1',
      makeUserRow({
        id: 'team_admin_1',
        name: '企业管理员',
        role: 'admin',
        accountLayer: 'team_admin',
        billingOrigin: 'b2b_managed',
      }),
    )
    dbState.users.set(
      'member_1',
      makeUserRow({
        id: 'member_1',
        name: '团队成员',
        role: 'writer',
        accountLayer: 'team_member',
        billingOrigin: 'b2b_managed',
        workspaceOwnerId: 'team_admin_1',
        parentAccountId: 'team_admin_1',
        parentAccount: { id: 'team_admin_1', role: 'admin', status: 'active' },
      }),
    )
    dbState.users.set(
      'locked_1',
      makeUserRow({
        id: 'locked_1',
        name: '未解锁个人用户',
        role: 'personal',
        accountLayer: 'personal_user',
        accessUnlockedAt: null,
      }),
    )
  })

  it('strictly restricts GET/POST/PATCH /api/admin/redemption-codes to super_admin only', async () => {
    const adminRoute = await import('@/app/api/admin/redemption-codes/route')

    // Unauthenticated -> 401
    setSessionUser(null)
    const unauth = await adminRoute.GET(
      buildMockRequest({ path: '/api/admin/redemption-codes', method: 'GET' }),
      emptyCtx,
    )
    expect(unauth.status).toBe(401)

    // personal_user, whitelisted issuer, B2B team admin, and team_member -> all 403 across GET/POST/PATCH
    for (const userId of ['personal_1', 'issuer_1', 'team_admin_1', 'member_1']) {
      setSessionUser(dbState.users.get(userId)!)
      const g = await adminRoute.GET(
        buildMockRequest({ path: '/api/admin/redemption-codes', method: 'GET' }),
        emptyCtx,
      )
      const p = await adminRoute.POST(
        buildMockRequest({
          path: '/api/admin/redemption-codes',
          method: 'POST',
          body: { points: 100 },
        }),
        emptyCtx,
      )
      const u = await adminRoute.PATCH(
        buildMockRequest({
          path: '/api/admin/redemption-codes',
          method: 'PATCH',
          body: { id: 'crc_1', status: 'disabled' },
        }),
        emptyCtx,
      )
      expect([g.status, p.status, u.status]).toEqual([403, 403, 403])
    }

    // super_admin succeeds for POST, GET, PATCH
    setSessionUser(dbState.users.get('sa_1')!)
    const postRes = await adminRoute.POST(
      buildMockRequest({
        path: '/api/admin/redemption-codes',
        method: 'POST',
        body: {
          code: 'RCADMIN2026',
          label: '大客户充值码',
          points: 2500,
          maxUses: 3,
          maxUsesPerUser: 1,
          count: 1,
        },
      }),
      emptyCtx,
    )
    expect(postRes.status).toBe(201)
    const postJson = (await postRes.json()) as {
      success: boolean
      codes: Array<{ id: string; code: string; points: number; maxUses: number }>
    }
    expect(postJson.success).toBe(true)
    expect(postJson.codes[0]).toMatchObject({
      code: 'RCADMIN2026',
      points: 2500,
      maxUses: 3,
    })

    const getRes = await adminRoute.GET(
      buildMockRequest({
        path: '/api/admin/redemption-codes',
        method: 'GET',
        query: { q: 'RCADMIN', status: 'active', page: 1, pageSize: 10 },
      }),
      emptyCtx,
    )
    expect(getRes.status).toBe(200)
    expect(getRes.headers.get('cache-control')).toBe('private, no-store, max-age=0')
    const getJson = (await getRes.json()) as {
      success: boolean
      summary: { totalCodes: number; activeCodes: number }
      codes: Array<{ code: string }>
      total: number
    }
    expect(getJson.success).toBe(true)
    expect(getJson.summary).toMatchObject({ totalCodes: 1, activeCodes: 1 })
    expect(getJson.codes[0].code).toBe('RCADMIN2026')
    expect(getJson.total).toBe(1)

    const patchRes = await adminRoute.PATCH(
      buildMockRequest({
        path: '/api/admin/redemption-codes',
        method: 'PATCH',
        body: { id: postJson.codes[0].id, status: 'disabled', maxUses: 5 },
      }),
      emptyCtx,
    )
    expect(patchRes.status).toBe(200)
    const patchJson = (await patchRes.json()) as {
      success: boolean
      code: { status: string; maxUses: number }
    }
    expect(patchJson.success).toBe(true)
    expect(patchJson.code).toMatchObject({ status: 'disabled', maxUses: 5 })
  })

  it('enforces auth, role restrictions, walletUserId resolution, rate limit, and redemption contract on POST /api/billing/redeem-code', async () => {
    const adminRoute = await import('@/app/api/admin/redemption-codes/route')
    const redeemRoute = await import('@/app/api/billing/redeem-code/route')

    // Admin creates a multi-use code
    setSessionUser(dbState.users.get('sa_1')!)
    await adminRoute.POST(
      buildMockRequest({
        path: '/api/admin/redemption-codes',
        method: 'POST',
        body: {
          code: 'RCUSER888',
          points: 800,
          maxUses: 10,
          maxUsesPerUser: 1,
        },
      }),
      emptyCtx,
    )

    // 1) Unauthenticated -> 401
    setSessionUser(null)
    const unauth = await redeemRoute.POST(
      buildMockRequest({
        path: '/api/billing/redeem-code',
        method: 'POST',
        body: { code: 'RCUSER888' },
      }),
      emptyCtx,
    )
    expect(unauth.status).toBe(401)

    // 2) super_admin -> 403
    setSessionUser(dbState.users.get('sa_1')!)
    const superAdminRes = await redeemRoute.POST(
      buildMockRequest({
        path: '/api/billing/redeem-code',
        method: 'POST',
        body: { code: 'RCUSER888' },
      }),
      emptyCtx,
    )
    expect(superAdminRes.status).toBe(403)

    // 3) Locked personal user -> 403 PERSONAL_ACCESS_LOCKED
    setSessionUser(dbState.users.get('locked_1')!)
    const lockedRes = await redeemRoute.POST(
      buildMockRequest({
        path: '/api/billing/redeem-code',
        method: 'POST',
        body: { code: 'RCUSER888' },
      }),
      emptyCtx,
    )
    expect(lockedRes.status).toBe(403)

    // 4) Personal user redeems -> 200 and rate-limit invoked with IP + walletUserId
    setSessionUser(dbState.users.get('personal_1')!)
    const okRes = await redeemRoute.POST(
      buildMockRequest({
        path: '/api/billing/redeem-code',
        method: 'POST',
        headers: { 'x-real-ip': '203.0.113.9' },
        body: { code: 'rcuser888' },
      }),
      emptyCtx,
    )
    expect(okRes.status).toBe(200)
    const okJson = (await okRes.json()) as {
      success: boolean
      code: string
      pointsGranted: number
      balanceAfterCny: number
      balanceAfterPoints: number
    }
    expect(okJson).toMatchObject({
      success: true,
      code: 'RCUSER888',
      pointsGranted: 800,
      balanceAfterCny: 8,
      balanceAfterPoints: 800,
    })
    expect(checkRateLimitMock).toHaveBeenCalledWith(
      'billing:redeem-code',
      '203.0.113.9:personal_1',
      { windowSeconds: 60, maxRequests: 15 },
    )

    // 5) Team member credits their own actor wallet (member_1), NOT team_admin_1
    setSessionUser(dbState.users.get('member_1')!)
    const memberRes = await redeemRoute.POST(
      buildMockRequest({
        path: '/api/billing/redeem-code',
        method: 'POST',
        headers: { 'x-real-ip': '203.0.113.10' },
        body: { code: 'RCUSER888' },
      }),
      emptyCtx,
    )
    expect(memberRes.status).toBe(200)
    expect(dbState.balances.get('member_1')).toBe(8)
    expect(dbState.balances.get('team_admin_1')).toBeUndefined()

    // 6) LM invite code hint -> 400
    const inviteHintRes = await redeemRoute.POST(
      buildMockRequest({
        path: '/api/billing/redeem-code',
        method: 'POST',
        body: { code: 'LM99998888' },
      }),
      emptyCtx,
    )
    expect(inviteHintRes.status).toBe(400)
    const hintJson = (await inviteHintRes.json()) as { error: { message: string } }
    expect(hintJson.error.message).toBe('该码不是积分兑换码，如需使用邀请码请前往准入弹窗或邀请入口核销。')

    // 7) Rate limit exceeded -> 429 RATE_LIMIT
    checkRateLimitMock.mockResolvedValueOnce({
      limited: true,
      remaining: 0,
      retryAfterSeconds: 42,
    })
    const limitedRes = await redeemRoute.POST(
      buildMockRequest({
        path: '/api/billing/redeem-code',
        method: 'POST',
        body: { code: 'RCUSER888' },
      }),
      emptyCtx,
    )
    expect(limitedRes.status).toBe(429)
    const limitedJson = (await limitedRes.json()) as { error: { code: string } }
    expect(limitedJson.error.code).toBe('RATE_LIMIT')
  })
})
