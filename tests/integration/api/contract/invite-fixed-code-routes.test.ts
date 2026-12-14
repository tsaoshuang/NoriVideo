import { NextRequest, NextResponse } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface MockUser {
  id: string
  name: string
  role: string
  accountLayer: string
  billingOrigin: string
  parentAccountId: string | null
  phoneHash: string | null
  phoneMasked: string | null
  phoneEncrypted?: string | null
  inviteCode: string | null
  membershipTier: string
  accessUnlockedAt: Date | null
  accessExpiresAt?: Date | null
  accessInviteCode: string | null
  ahaOfferExpiresAt: Date | null
  status: string
  inviteIssuerEnabled: boolean
  inviteIssuerQuota: number | null
  inviteIssuerBonusPoints: number
  inviteIssuerGrantedAt: Date | null
  inviteIssuerGrantedBy: string | null
  createdAt: Date
  lastLoginAt: Date | null
}

interface MockCode {
  id: string
  code: string
  issuerType: string
  issuerUserId: string | null
  fixedOwnerUserId: string | null
  label: string | null
  maxUses: number
  usedCount: number
  bonusPoints: number
  status: string
  redeemedByUserId: string | null
  redeemedAt: Date | null
  expiresAt: Date | null
  trialDurationHours?: number | null
  createdByUserId: string
  createdAt: Date
  updatedAt: Date
}

interface MockRedemption {
  id: string
  codeId: string
  code: string
  issuerType: string
  issuerUserId: string | null
  redeemedByUserId: string
  bonusPoints: number
  expiresAt?: Date | null
  redeemedAt: Date
}

const state = vi.hoisted(() => ({
  actorUserId: 'issuer_a',
  adminAllowed: true,
  users: new Map<string, MockUser>(),
  codes: new Map<string, MockCode>(),
  redemptions: new Map<string, MockRedemption>(),
  balances: new Map<string, { userId: string; balance: number; totalSpent: number }>(),
  transactions: [] as Array<{
    userId: string
    type: string
    amount: number
    taskType: string | null
    description: string | null
    billingMeta: string | null
    createdAt: Date
  }>,
  usages: [] as Array<{
    userId: string
    apiType: string
    action: string
    cost: number
    metadata: string | null
    createdAt: Date
  }>,
  paidOrders: [] as Array<{ actorId: string; status: string; payableFen: number }>,
  buckets: [] as Record<string, unknown>[],
  phoneLedgers: new Map<string, Record<string, unknown>>(),
  auditLogs: [] as Record<string, unknown>[],
  codeSeq: 1,
  redSeq: 1,
}))

const prismaMock = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: 'locked' }]),
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; phoneHash?: string } }) => {
        if (where.id) return state.users.get(where.id) ?? null
        if (where.phoneHash) {
          for (const u of state.users.values()) {
            if (u.phoneHash === where.phoneHash) return u
          }
        }
        return null
      }),
      findFirst: vi.fn(async ({ where }: { where: { OR?: Array<{ id?: string; name?: string }> } }) => {
        for (const u of state.users.values()) {
          if (where.OR?.some((cond) => (cond.id && u.id === cond.id) || (cond.name && u.name === cond.name))) {
            return u
          }
        }
        return null
      }),
      findMany: vi.fn(async ({ where }: { where?: { id?: { in?: string[] }; OR?: unknown[] } }) => {
        let list = Array.from(state.users.values())
        if (where?.id?.in) {
          const set = new Set(where.id.in)
          list = list.filter((u) => set.has(u.id))
        } else if (where?.OR) {
          list = list.filter((u) => u.inviteIssuerEnabled || u.inviteIssuerGrantedAt !== null)
        }
        return list
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<MockUser> }) => {
        const u = state.users.get(where.id)!
        Object.assign(u, data)
        return u
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { id?: string; accessUnlockedAt?: Date | null }; data: Partial<MockUser> }) => {
        let count = 0
        for (const u of state.users.values()) {
          if (where.id && u.id !== where.id) continue
          if (where.accessUnlockedAt === null && u.accessUnlockedAt !== null) continue
          Object.assign(u, data)
          count += 1
        }
        return { count }
      }),
    },
    platformAccessInviteCode: {
      count: vi.fn(async ({ where }: { where?: Record<string, unknown> }) => {
        let list = Array.from(state.codes.values())
        if (where?.issuerUserId !== undefined) list = list.filter((c) => c.issuerUserId === where.issuerUserId)
        if (where?.fixedOwnerUserId === null) list = list.filter((c) => c.fixedOwnerUserId === null)
        if (
          where?.redeemedByUserId
          && typeof where.redeemedByUserId === 'object'
          && (where.redeemedByUserId as { not?: null }).not === null
        ) {
          list = list.filter((c) => c.redeemedByUserId !== null)
        }
        return list.length
      }),
      findUnique: vi.fn(async ({ where }: { where: { id?: string; code?: string; fixedOwnerUserId?: string } }) => {
        for (const c of state.codes.values()) {
          if (where.id && c.id === where.id) return c
          if (where.code && c.code === where.code) return c
          if (where.fixedOwnerUserId && c.fixedOwnerUserId === where.fixedOwnerUserId) return c
        }
        return null
      }),
      findFirst: vi.fn(async ({ where }: { where: { id?: string; issuerUserId?: string; fixedOwnerUserId?: string | null; redeemedByUserId?: string | null } }) => {
        for (const c of state.codes.values()) {
          if (where.id && c.id !== where.id) continue
          if (where.issuerUserId !== undefined && c.issuerUserId !== where.issuerUserId) continue
          if (where.fixedOwnerUserId !== undefined && c.fixedOwnerUserId !== where.fixedOwnerUserId) continue
          if (where.redeemedByUserId !== undefined && c.redeemedByUserId !== where.redeemedByUserId) continue
          return c
        }
        return null
      }),
      findMany: vi.fn(async ({ where }: { where?: { issuerUserId?: string | { in?: string[] }; issuerType?: string | { not?: string } } } = {}) => {
        let list = Array.from(state.codes.values())
        if (typeof where?.issuerUserId === 'string') {
          list = list.filter((c) => c.issuerUserId === where.issuerUserId)
        } else if (where?.issuerUserId && typeof where.issuerUserId === 'object' && Array.isArray(where.issuerUserId.in)) {
          const set = new Set(where.issuerUserId.in)
          list = list.filter((c) => c.issuerUserId && set.has(c.issuerUserId))
        }
        if (typeof where?.issuerType === 'string') {
          list = list.filter((c) => c.issuerType === where.issuerType)
        } else if (where?.issuerType && typeof where.issuerType === 'object' && where.issuerType.not) {
          const excluded = where.issuerType.not
          list = list.filter((c) => c.issuerType !== excluded)
        }
        return list.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      }),
      create: vi.fn(async ({ data }: { data: Partial<MockCode> & { code: string; createdByUserId: string } }) => {
        if (data.fixedOwnerUserId) {
          for (const existing of state.codes.values()) {
            if (existing.fixedOwnerUserId === data.fixedOwnerUserId) {
              throw Object.assign(new Error('Unique fixedOwnerUserId'), { code: 'P2002' })
            }
          }
        }
        const now = new Date()
        const rec: MockCode = {
          id: `code_${state.codeSeq++}`,
          code: data.code,
          issuerType: data.issuerType ?? 'platform',
          issuerUserId: data.issuerUserId ?? null,
          fixedOwnerUserId: data.fixedOwnerUserId ?? null,
          label: data.label ?? null,
          maxUses: data.maxUses ?? 1,
          usedCount: 0,
          bonusPoints: data.bonusPoints ?? 0,
          status: data.status ?? 'active',
          redeemedByUserId: data.redeemedByUserId ?? null,
          redeemedAt: data.redeemedAt ?? null,
          expiresAt: data.expiresAt ?? null,
          trialDurationHours: data.trialDurationHours ?? null,
          createdByUserId: data.createdByUserId,
          createdAt: now,
          updatedAt: now,
        }
        state.codes.set(rec.id, rec)
        return rec
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<MockCode> }) => {
        const rec = state.codes.get(where.id)!
        Object.assign(rec, data, { updatedAt: new Date() })
        return rec
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: {
            id?: string
            issuerUserId?: string
            issuerType?: string
            fixedOwnerUserId?: string | null
            status?: string | { not?: string }
            redeemedByUserId?: string | null
            usedCount?: { lt: number }
            OR?: Array<{ expiresAt?: null | { gt?: Date } }>
          }
          data: Omit<Partial<MockCode>, 'usedCount'> & { usedCount?: number | { increment: number } }
        }) => {
          let count = 0
          for (const rec of state.codes.values()) {
            if (where.id && rec.id !== where.id) continue
            if (where.issuerUserId !== undefined && rec.issuerUserId !== where.issuerUserId) continue
            if (where.issuerType !== undefined && rec.issuerType !== where.issuerType) continue
            if (where.fixedOwnerUserId === null && rec.fixedOwnerUserId !== null) continue
            if (typeof where.fixedOwnerUserId === 'string' && rec.fixedOwnerUserId !== where.fixedOwnerUserId) continue
            if (typeof where.status === 'string' && rec.status !== where.status) continue
            if (where.status && typeof where.status === 'object' && where.status.not && rec.status === where.status.not) continue
            if (where.redeemedByUserId === null && rec.redeemedByUserId !== null) continue
            if (where.usedCount?.lt !== undefined && rec.usedCount >= where.usedCount.lt) continue
            if (where.OR) {
              const ok = where.OR.some((cond) => {
                if (cond.expiresAt === null) return rec.expiresAt === null
                if (cond.expiresAt?.gt) return Boolean(rec.expiresAt && rec.expiresAt.getTime() > cond.expiresAt.gt.getTime())
                return false
              })
              if (!ok) continue
            }
            if (data.usedCount && typeof data.usedCount === 'object' && 'increment' in data.usedCount) {
              rec.usedCount += data.usedCount.increment
            }
            if (data.status !== undefined) rec.status = data.status
            if (data.redeemedByUserId !== undefined) rec.redeemedByUserId = data.redeemedByUserId
            if (data.redeemedAt !== undefined) rec.redeemedAt = data.redeemedAt
            if (data.maxUses !== undefined) rec.maxUses = data.maxUses
            if (data.bonusPoints !== undefined) rec.bonusPoints = data.bonusPoints
            if (data.label !== undefined) rec.label = data.label
            if (data.expiresAt !== undefined) rec.expiresAt = data.expiresAt
            count += 1
          }
          return { count }
        },
      ),
    },
    platformAccessInviteRedemption: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; redeemedByUserId?: string } }) => {
        for (const r of state.redemptions.values()) {
          if (where.id && r.id === where.id) return r
          if (where.redeemedByUserId && r.redeemedByUserId === where.redeemedByUserId) return r
        }
        return null
      }),
      findMany: vi.fn(async ({ where }: { where?: { issuerUserId?: string | { in?: string[] }; codeId?: { in?: string[] } } } = {}) => {
        let list = Array.from(state.redemptions.values())
        if (typeof where?.issuerUserId === 'string') {
          list = list.filter((r) => r.issuerUserId === where.issuerUserId)
        } else if (where?.issuerUserId && typeof where.issuerUserId === 'object' && Array.isArray(where.issuerUserId.in)) {
          const set = new Set(where.issuerUserId.in)
          list = list.filter((r) => r.issuerUserId && set.has(r.issuerUserId))
        }
        if (where?.codeId && Array.isArray(where.codeId.in)) {
          const set = new Set(where.codeId.in)
          list = list.filter((r) => set.has(r.codeId))
        }
        return list.sort((a, b) => b.redeemedAt.getTime() - a.redeemedAt.getTime())
      }),
      create: vi.fn(async ({ data }: { data: Omit<MockRedemption, 'id'> }) => {
        for (const existing of state.redemptions.values()) {
          if (existing.redeemedByUserId === data.redeemedByUserId) {
            throw Object.assign(new Error('Unique redeemedByUserId'), { code: 'P2002' })
          }
        }
        const row: MockRedemption = {
          id: `red_${state.redSeq++}`,
          ...data,
        }
        state.redemptions.set(row.id, row)
        return row
      }),
    },
    userBalance: {
      findMany: vi.fn(async ({ where }: { where: { userId: { in: string[] } } }) => {
        const set = new Set(where.userId.in)
        return Array.from(state.balances.values()).filter((b) => set.has(b.userId))
      }),
      upsert: vi.fn(async ({ where, create }: { where: { userId: string }; create: { balance: number } }) => {
        if (!state.balances.has(where.userId)) {
          state.balances.set(where.userId, { userId: where.userId, balance: create.balance, totalSpent: 0 })
        }
        return state.balances.get(where.userId)!
      }),
    },
    balanceTransaction: {
      findUnique: vi.fn(async () => null),
      findMany: vi.fn(async ({ where }: { where: { userId: string | { in: string[] }; type?: string; createdAt?: { gte: Date } } }) => {
        const ids = typeof where.userId === 'string' ? new Set([where.userId]) : new Set(where.userId.in)
        return state.transactions.filter(
          (t) =>
            ids.has(t.userId)
            && (!where.type || t.type === where.type)
            && (!where.createdAt?.gte || t.createdAt >= where.createdAt.gte),
        )
      }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data),
    },
    usageCost: {
      findMany: vi.fn(async ({ where }: { where: { userId: string } }) =>
        state.usages.filter((u) => u.userId === where.userId),
      ),
    },
    paymentOrder: {
      groupBy: vi.fn(async () => []),
    },
    creditGrantBucket: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.buckets.push(data)
        return { id: `b_${state.buckets.length}`, ...data }
      }),
    },
    phoneEligibilityLedger: {
      findUnique: vi.fn(async ({ where }: { where: { phoneHash: string } }) => state.phoneLedgers.get(where.phoneHash) ?? null),
      upsert: vi.fn(async ({ where, create, update }: { where: { phoneHash: string }; create: Record<string, unknown>; update: Record<string, unknown> }) => {
        const cur = state.phoneLedgers.get(where.phoneHash)
        const next = cur ? { ...cur, ...update } : { ...create }
        state.phoneLedgers.set(where.phoneHash, next)
        return next
      }),
    },
    opsAuditLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.auditLogs.push(data)
        return data
      }),
    },
  }

  let txChain: Promise<unknown> = Promise.resolve()
  const runTxSerialized = async <T>(fn: (client: typeof tx) => Promise<T>): Promise<T> => {
    const run = async () => {
      const snapUsers = new Map(Array.from(state.users.entries()).map(([k, v]) => [k, { ...v }]))
      const snapCodes = new Map(Array.from(state.codes.entries()).map(([k, v]) => [k, { ...v }]))
      const snapRedemptions = new Map(Array.from(state.redemptions.entries()).map(([k, v]) => [k, { ...v }]))
      const snapBucketsLen = state.buckets.length
      const snapBalances = new Map(Array.from(state.balances.entries()).map(([k, v]) => [k, { ...v }]))
      const snapLedgers = new Map(Array.from(state.phoneLedgers.entries()).map(([k, v]) => [k, { ...v }]))
      try {
        return await fn(tx)
      } catch (err) {
        state.users = snapUsers
        state.codes = snapCodes
        state.redemptions = snapRedemptions
        state.buckets.length = snapBucketsLen
        state.balances = snapBalances
        state.phoneLedgers = snapLedgers
        throw err
      }
    }
    const resultPromise = txChain.then(run, run)
    txChain = resultPromise.then(() => undefined, () => undefined)
    return resultPromise
  }

  return {
    prisma: {
      ...tx,
      $transaction: runTxSerialized,
    },
  }
})

vi.mock('@/lib/prisma', () => prismaMock)
vi.mock('@/lib/rate-limit', () => ({
  AUTH_LOGIN_LIMIT: { maxRequests: 30, windowSec: 60 },
  checkRateLimit: vi.fn(async () => ({ limited: false, retryAfterSeconds: 0 })),
  getClientIp: () => '127.0.0.1',
}))
vi.mock('@/lib/api-auth', () => ({
  isErrorResponse: (val: unknown) => val instanceof NextResponse,
  forbidden: (message: string) => NextResponse.json({ error: { code: 'FORBIDDEN', message } }, { status: 403 }),
  requireSuperAdminAuth: vi.fn(async () => {
    if (!state.adminAllowed) {
      return NextResponse.json({ error: { code: 'FORBIDDEN', message: 'Forbidden' } }, { status: 403 })
    }
    return {
      session: {
        user: {
          id: 'super_admin_1',
          actorId: 'super_admin_1',
          role: 'super_admin',
          accountLayer: 'platform_admin',
        },
      },
    }
  }),
  requireUserAuth: vi.fn(async () => {
    const u = state.users.get(state.actorUserId)
    return {
      session: {
        user: {
          id: state.actorUserId,
          actorId: state.actorUserId,
          role: u?.role || 'personal',
          accountLayer: u?.accountLayer || 'personal_user',
          billingOrigin: u?.billingOrigin || 'self_serve',
          inviteIssuerEnabled: Boolean(u?.inviteIssuerEnabled),
          accessUnlocked: true,
        },
      },
    }
  }),
}))

import { hashPhone } from '@/lib/auth/personal-signup'
import { GET as getInvitesOverview } from '@/app/api/invites/overview/route'
import { GET as getInvitesCodes, PATCH as patchInvitesCodes, POST as postInvitesCodes } from '@/app/api/invites/codes/route'
import { PATCH as patchInviteCodeById } from '@/app/api/invites/codes/[id]/route'
import { GET as getInviteCodeUsage } from '@/app/api/invites/codes/[id]/usage/route'
import { GET as getReferralPreview } from '@/app/api/referral/preview/route'
import { POST as postUnlockAccess } from '@/app/api/auth/unlock-access/route'
import { GET as getAdminIssuers, POST as postAdminIssuers } from '@/app/api/admin/invite-issuers/route'
import { POST as postAdminAccessCode, PATCH as patchAdminAccessCode } from '@/app/api/admin/access-codes/route'
import { PATCH as patchStudentAccess } from '@/app/api/invites/students/[studentUserId]/access/route'

const routeCtx = { params: Promise.resolve({}) }

function seedUser(partial: Partial<MockUser> & { id: string; name: string }) {
  const now = new Date('2026-12-01T00:00:00Z')
  const user: MockUser = {
    role: 'personal',
    accountLayer: 'personal_user',
    billingOrigin: 'self_serve',
    parentAccountId: null,
    phoneHash: null,
    phoneMasked: null,
    inviteCode: null,
    membershipTier: 'free',
    accessUnlockedAt: now,
    accessExpiresAt: null,
    accessInviteCode: null,
    ahaOfferExpiresAt: null,
    status: 'active',
    inviteIssuerEnabled: false,
    inviteIssuerQuota: null,
    inviteIssuerBonusPoints: 0,
    inviteIssuerGrantedAt: null,
    inviteIssuerGrantedBy: null,
    createdAt: now,
    lastLoginAt: now,
    ...partial,
  }
  state.users.set(user.id, user)
  return user
}

describe('Contract: Fixed Whitelist Invite Code API Routes', () => {
  beforeEach(() => {
    state.actorUserId = 'issuer_a'
    state.adminAllowed = true
    state.users.clear()
    state.codes.clear()
    state.redemptions.clear()
    state.balances.clear()
    state.transactions = []
    state.usages = []
    state.paidOrders = []
    state.buckets = []
    state.phoneLedgers.clear()
    state.auditLogs = []
    state.codeSeq = 1
    state.redSeq = 1
    vi.clearAllMocks()

    seedUser({
      id: 'issuer_a',
      name: '开白导师A',
      phoneHash: hashPhone('13911110000'),
      phoneMasked: '139****0000',
      inviteIssuerEnabled: true,
      inviteIssuerQuota: 5,
      inviteIssuerBonusPoints: 200,
      inviteIssuerGrantedAt: new Date('2026-12-01T00:00:00Z'),
    })
    seedUser({
      id: 'issuer_b',
      name: '开白导师B',
      inviteIssuerEnabled: true,
    })
    seedUser({
      id: 'stu_1',
      name: '学员Alice',
      phoneHash: hashPhone('13800000001'),
      phoneMasked: '138****0001',
      accessUnlockedAt: null,
    })
    seedUser({
      id: 'stu_2',
      name: '学员Bob',
      phoneHash: hashPhone('13800000002'),
      phoneMasked: '138****0002',
      accessUnlockedAt: null,
    })
    seedUser({
      id: 'stu_3',
      name: '学员Carol',
      phoneHash: hashPhone('13800000003'),
      phoneMasked: '138****0003',
      accessUnlockedAt: null,
    })
  })

  it('GET /api/invites/overview lazily provisions 1 fixed code and disables unused legacy single-use codes', async () => {
    state.codes.set('legacy_unused', {
      id: 'legacy_unused',
      code: 'LMLEGACY01',
      issuerType: 'whitelisted_issuer',
      issuerUserId: 'issuer_a',
      fixedOwnerUserId: null,
      label: '作废旧码',
      maxUses: 1,
      usedCount: 0,
      bonusPoints: 0,
      status: 'active',
      redeemedByUserId: null,
      redeemedAt: null,
      expiresAt: null,
      createdByUserId: 'issuer_a',
      createdAt: new Date('2026-11-20T00:00:00Z'),
      updatedAt: new Date('2026-11-20T00:00:00Z'),
    })

    const res = await getInvitesOverview(new NextRequest('http://localhost:3000/api/invites/overview?range=month'), routeCtx)
    expect(res.status).toBe(200)
    const json = (await res.json()) as {
      success: boolean
      overview: {
        canIssue: boolean
        quota: number | null
        remainingQuota: number | null
        fixedCode: {
          id: string
          code: string
          fixedOwnerUserId: string
          maxUses: number
          usedCount: number
          bonusPoints: number
          status: string
          expiresAt: string | null
          isExpired: boolean
        }
      }
    }

    expect(json.success).toBe(true)
    expect(json.overview.canIssue).toBe(true)
    expect(json.overview.quota).toBe(5)
    expect(json.overview.remainingQuota).toBe(5)
    expect(json.overview.fixedCode).toMatchObject({
      fixedOwnerUserId: 'issuer_a',
      maxUses: 5,
      usedCount: 0,
      bonusPoints: 200,
      status: 'active',
      expiresAt: null,
      isExpired: false,
    })
    expect(state.codes.get('legacy_unused')?.status).toBe('disabled')

    // Calling overview + POST again keeps the exact same single fixedCode
    const postRes = await postInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: '春季训练营' }),
      }),
      routeCtx,
    )
    expect(postRes.status).toBe(201)
    const postJson = (await postRes.json()) as {
      fixedCode: { id: string; code: string; label: string }
      codes: Array<{ id: string; code: string }>
    }
    expect(postJson.fixedCode.id).toBe(json.overview.fixedCode.id)
    expect(postJson.fixedCode.code).toBe(json.overview.fixedCode.code)
    expect(postJson.fixedCode.label).toBe('春季训练营')
    expect(postJson.codes).toHaveLength(1)
  })

  it('PATCH /api/invites/codes & /[id] supports expiry, pause/resume, label updates and rejects self-escalation', async () => {
    const ovRes = await getInvitesOverview(new NextRequest('http://localhost:3000/api/invites/overview'), routeCtx)
    const { overview } = (await ovRes.json()) as { overview: { fixedCode: { id: string; code: string } } }
    const fixedId = overview.fixedCode.id

    // 1) Self-escalation attempt (maxUses / quota / bonusPoints) -> 403
    for (const payload of [{ maxUses: 999 }, { quota: 500 }, { bonusPoints: 9999 }]) {
      const res = await patchInvitesCodes(
        new NextRequest('http://localhost:3000/api/invites/codes', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
        routeCtx,
      )
      expect(res.status).toBe(403)
    }
    expect(state.codes.get(fixedId)?.maxUses).toBe(5)
    expect(state.codes.get(fixedId)?.bonusPoints).toBe(200)

    // 2) Invalid expiry inputs -> 400
    const badHours = await patchInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expiresInHours: 0 }),
      }),
      routeCtx,
    )
    expect(badHours.status).toBe(400)

    const pastDate = await patchInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expiresAt: '2020-01-01T00:00:00.000Z' }),
      }),
      routeCtx,
    )
    expect(pastDate.status).toBe(400)

    // 3) Valid 24h expiry + pause + resume + permanent via PATCH /api/invites/codes and /[id]
    const setHoursRes = await patchInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expiresInHours: 24, label: '24小时限时链接' }),
      }),
      routeCtx,
    )
    expect(setHoursRes.status).toBe(200)
    const setHoursJson = (await setHoursRes.json()) as {
      fixedCode: { expiresAt: string | null; label: string; isExpired: boolean }
    }
    expect(setHoursJson.fixedCode.expiresAt).toBeTruthy()
    expect(setHoursJson.fixedCode.isExpired).toBe(false)
    expect(setHoursJson.fixedCode.label).toBe('24小时限时链接')

    const pauseByIdRes = await patchInviteCodeById(
      new NextRequest(`http://localhost:3000/api/invites/codes/${fixedId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'disable' }),
      }),
      { params: Promise.resolve({ id: fixedId }) },
    )
    expect(pauseByIdRes.status).toBe(200)
    expect(((await pauseByIdRes.json()) as { fixedCode: { status: string } }).fixedCode.status).toBe('disabled')

    const enableByIdRes = await patchInviteCodeById(
      new NextRequest(`http://localhost:3000/api/invites/codes/${fixedId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'enable' }),
      }),
      { params: Promise.resolve({ id: fixedId }) },
    )
    expect(enableByIdRes.status).toBe(200)
    expect(((await enableByIdRes.json()) as { fixedCode: { status: string } }).fixedCode.status).toBe('active')

    const permanentByIdRes = await patchInviteCodeById(
      new NextRequest(`http://localhost:3000/api/invites/codes/${fixedId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set_expiry', expiresAt: null }),
      }),
      { params: Promise.resolve({ id: fixedId }) },
    )
    expect(permanentByIdRes.status).toBe(200)
    expect(((await permanentByIdRes.json()) as { fixedCode: { expiresAt: string | null } }).fixedCode.expiresAt).toBeNull()

    // 4) Legacy single-use redeemed code still blocks action=disable with 409
    state.codes.set('legacy_redeemed_single', {
      id: 'legacy_redeemed_single',
      code: 'LMOLDREDEEM1',
      issuerType: 'whitelisted_issuer',
      issuerUserId: 'issuer_a',
      fixedOwnerUserId: null,
      label: null,
      maxUses: 1,
      usedCount: 1,
      bonusPoints: 0,
      status: 'redeemed',
      redeemedByUserId: 'old_stu',
      redeemedAt: new Date('2026-11-25T00:00:00Z'),
      expiresAt: null,
      createdByUserId: 'issuer_a',
      createdAt: new Date('2026-11-25T00:00:00Z'),
      updatedAt: new Date('2026-11-25T00:00:00Z'),
    })
    const blockLegacyDisable = await patchInviteCodeById(
      new NextRequest('http://localhost:3000/api/invites/codes/legacy_redeemed_single', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'disable' }),
      }),
      { params: Promise.resolve({ id: 'legacy_redeemed_single' }) },
    )
    expect(blockLegacyDisable.status).toBe(409)
  })

  it('supports multi-user redemption on 1 fixed code, search, per-user usage drilldown, and accurate /api/referral/preview', async () => {
    const ovRes = await getInvitesOverview(new NextRequest('http://localhost:3000/api/invites/overview'), routeCtx)
    const { overview } = (await ovRes.json()) as { overview: { fixedCode: { id: string; code: string } } }
    const fixedCode = overview.fixedCode.code
    const fixedId = overview.fixedCode.id

    // Preview while active
    const previewOk = await getReferralPreview(
      new NextRequest(`http://localhost:3000/api/referral/preview?code=${fixedCode}`),
      routeCtx,
    )
    expect(previewOk.status).toBe(200)
    expect(await previewOk.json()).toMatchObject({
      success: true,
      valid: true,
      namespace: 'INVITE_CODE',
      code: fixedCode,
      bonusPoints: 200,
    })

    // Multi-user unlock via POST /api/auth/unlock-access
    for (const uid of ['stu_1', 'stu_2', 'stu_3']) {
      state.actorUserId = uid
      const unlockRes = await postUnlockAccess(
        new NextRequest('http://localhost:3000/api/auth/unlock-access', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: fixedCode.toLowerCase() }),
        }),
        routeCtx,
      )
      expect(unlockRes.status).toBe(200)
      const unlockJson = (await unlockRes.json()) as { accessUnlocked: boolean; trialPointsGranted: number }
      expect(unlockJson.accessUnlocked).toBe(true)
      expect(unlockJson.trialPointsGranted).toBe(200)
    }

    expect(state.codes.get(fixedId)?.usedCount).toBe(3)
    expect(state.codes.get(fixedId)?.status).toBe('active')
    expect(state.codes.get(fixedId)?.redeemedByUserId).toBeNull()
    expect(state.redemptions.size).toBe(3)

    // Seed different usage metrics for stu_1 and stu_2
    const now = new Date()
    state.transactions.push(
      { userId: 'stu_1', type: 'consume', amount: -12, taskType: 'video', description: 'v1', billingMeta: null, createdAt: now },
      { userId: 'stu_2', type: 'consume', amount: -34.5, taskType: 'image', description: 'i2', billingMeta: null, createdAt: now },
    )
    state.usages.push(
      { userId: 'stu_1', apiType: 'video', action: 'vid', cost: 12, metadata: null, createdAt: now },
      { userId: 'stu_2', apiType: 'image', action: 'img', cost: 34.5, metadata: null, createdAt: now },
    )

    // List + search by nickname
    state.actorUserId = 'issuer_a'
    const searchRes = await getInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes?range=month&q=Bob'),
      routeCtx,
    )
    expect(searchRes.status).toBe(200)
    const searchJson = (await searchRes.json()) as {
      fixedCode: { usedCount: number; maxUses: number }
      items: Array<{
        redemptionId: string
        codeId: string
        redeemedByUserId: string
        invitedAccount: { nicknameMasked: string; totalConsumedPoints: number }
      }>
      total: number
    }
    expect(searchJson.fixedCode.usedCount).toBe(3)
    expect(searchJson.total).toBe(1)
    expect(searchJson.items[0].invitedAccount.nicknameMasked).toBe('学员Bob')
    expect(searchJson.items[0].invitedAccount.totalConsumedPoints).toBe(3450)

    // Usage breakdown per student on the shared fixed code
    const bobUsageRes = await getInviteCodeUsage(
      new NextRequest(
        `http://localhost:3000/api/invites/codes/${fixedId}/usage?days=14&userId=stu_2&redemptionId=${searchJson.items[0].redemptionId}`,
      ),
      { params: Promise.resolve({ id: fixedId }) },
    )
    expect(bobUsageRes.status).toBe(200)
    const bobUsageJson = (await bobUsageRes.json()) as {
      account: { userId: string; totalConsumedPoints: number }
      byType: Array<{ category: string; points: number }>
    }
    expect(bobUsageJson.account.userId).toBe('stu_2')
    expect(bobUsageJson.account.totalConsumedPoints).toBe(3450)
    expect(bobUsageJson.byType[0]).toMatchObject({ category: 'image', points: 3450 })

    // Preview while paused -> invalid
    await patchInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'disabled' }),
      }),
      routeCtx,
    )
    const previewPaused = await getReferralPreview(
      new NextRequest(`http://localhost:3000/api/referral/preview?code=${fixedCode}`),
      routeCtx,
    )
    expect(((await previewPaused.json()) as { valid: boolean }).valid).toBe(false)

    // Preview while expired -> invalid
    await patchInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'active' }),
      }),
      routeCtx,
    )
    state.codes.get(fixedId)!.expiresAt = new Date(Date.now() - 60_000)
    const previewExpired = await getReferralPreview(
      new NextRequest(`http://localhost:3000/api/referral/preview?code=${fixedCode}`),
      routeCtx,
    )
    expect(((await previewExpired.json()) as { valid: boolean }).valid).toBe(false)
  })

  it('syncs fixed code across /api/admin/invite-issuers and allows admin /api/admin/access-codes edits with usedCount > 0', async () => {
    const futureIso = new Date(Date.now() + 7 * 86_400_000).toISOString()
    const grantRes = await postAdminIssuers(
      new NextRequest('http://localhost:8080/api/admin/invite-issuers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: '13911110000',
          enabled: true,
          quota: 10,
          bonusPoints: 300,
          expiresAt: futureIso,
        }),
      }),
      routeCtx,
    )
    expect(grantRes.status).toBe(200)
    const grantJson = (await grantRes.json()) as {
      issuer: {
        fixedCode: { id: string; code: string; maxUses: number; bonusPoints: number; status: string; expiresAt: string }
      }
    }
    expect(grantJson.issuer.fixedCode).toMatchObject({
      maxUses: 10,
      bonusPoints: 300,
      status: 'active',
    })

    // GET /api/admin/invite-issuers attaches fixedCode to each issuer row
    const listIssuersRes = await getAdminIssuers(new NextRequest('http://localhost:8080/api/admin/invite-issuers'), routeCtx)
    expect(listIssuersRes.status).toBe(200)
    const listIssuersJson = (await listIssuersRes.json()) as {
      issuers: Array<{ userId: string; fixedCode: { code: string; maxUses: number } | null }>
    }
    const rowA = listIssuersJson.issuers.find((i) => i.userId === 'issuer_a')
    expect(rowA?.fixedCode?.code).toBe(grantJson.issuer.fixedCode.code)
    expect(rowA?.fixedCode?.maxUses).toBe(10)

    // Redeem once so usedCount > 0, then Admin edits maxUses/bonusPoints/status via PATCH /api/admin/access-codes
    state.actorUserId = 'stu_1'
    await postUnlockAccess(
      new NextRequest('http://localhost:3000/api/auth/unlock-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: grantJson.issuer.fixedCode.code }),
      }),
      routeCtx,
    )

    const adminPatchRes = await patchAdminAccessCode(
      new NextRequest('http://localhost:8080/api/admin/access-codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: grantJson.issuer.fixedCode.id,
          status: 'disabled',
          maxUses: 20,
          bonusPoints: 600,
        }),
      }),
      routeCtx,
    )
    expect(adminPatchRes.status).toBe(200)
    const adminPatchJson = (await adminPatchRes.json()) as {
      code: { status: string; maxUses: number; bonusPoints: number; usedCount: number }
    }
    expect(adminPatchJson.code).toMatchObject({
      status: 'disabled',
      maxUses: 20,
      bonusPoints: 600,
      usedCount: 1,
    })

    // Revoking issuer via /api/admin/invite-issuers disables fixed code and blocks preview
    await patchAdminAccessCode(
      new NextRequest('http://localhost:8080/api/admin/access-codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: grantJson.issuer.fixedCode.id, status: 'active' }),
      }),
      routeCtx,
    )
    const revokeRes = await postAdminIssuers(
      new NextRequest('http://localhost:8080/api/admin/invite-issuers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: 'issuer_a',
          enabled: false,
        }),
      }),
      routeCtx,
    )
    expect(revokeRes.status).toBe(200)
    const revokeJson = (await revokeRes.json()) as { issuer: { fixedCode: { status: string } } }
    expect(revokeJson.issuer.fixedCode.status).toBe('disabled')

    const previewAfterRevoke = await getReferralPreview(
      new NextRequest(`http://localhost:3000/api/referral/preview?code=${grantJson.issuer.fixedCode.code}`),
      routeCtx,
    )
    expect(((await previewAfterRevoke.json()) as { valid: boolean }).valid).toBe(false)
  })

  it('supports per-code trialDurationHours/Days across admin/issuer/preview routes, student filtering, and PATCH /api/invites/students/[studentUserId]/access with Zero-IDOR', async () => {
    // 1) Admin grants whitelist with trialDurationDays: 7 -> fixedCode.trialDurationHours === 168
    const grantRes = await postAdminIssuers(
      new NextRequest('http://localhost:8080/api/admin/invite-issuers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: '13911110000',
          enabled: true,
          quota: 10,
          trialDurationDays: 7,
        }),
      }),
      routeCtx,
    )
    expect(grantRes.status).toBe(200)
    const grantJson = (await grantRes.json()) as {
      issuer: { fixedCode: { id: string; code: string; trialDurationHours: number | null } }
    }
    expect(grantJson.issuer.fixedCode.trialDurationHours).toBe(168)

    // Preview exposes trialDurationHours
    const previewRes = await getReferralPreview(
      new NextRequest(`http://localhost:3000/api/referral/preview?code=${grantJson.issuer.fixedCode.code}`),
      routeCtx,
    )
    expect(previewRes.status).toBe(200)
    expect(await previewRes.json()).toMatchObject({
      success: true,
      valid: true,
      trialDurationHours: 168,
    })

    // 2) Issuer updates fixed code trialDurationHours to 24h -> stu_1 redeems with 24h expiry
    state.actorUserId = 'issuer_a'
    const patchTrialRes = await patchInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trialDurationHours: 24 }),
      }),
      routeCtx,
    )
    expect(patchTrialRes.status).toBe(200)
    expect(((await patchTrialRes.json()) as { fixedCode: { trialDurationHours: number | null } }).fixedCode.trialDurationHours).toBe(24)

    state.actorUserId = 'stu_1'
    const unlock1Res = await postUnlockAccess(
      new NextRequest('http://localhost:3000/api/auth/unlock-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: grantJson.issuer.fixedCode.code }),
      }),
      routeCtx,
    )
    expect(unlock1Res.status).toBe(200)
    const unlock1Json = (await unlock1Res.json()) as {
      accessUnlocked: boolean
      accessExpiresAt: string | null
      trialDurationHours: number | null
    }
    expect(unlock1Json.trialDurationHours).toBe(24)
    expect(unlock1Json.accessExpiresAt).toBeTruthy()

    // Issuer changes fixed code back to permanent (null) -> stu_2 redeems permanently
    state.actorUserId = 'issuer_a'
    await patchInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trialDurationHours: null }),
      }),
      routeCtx,
    )
    state.actorUserId = 'stu_2'
    const unlock2Res = await postUnlockAccess(
      new NextRequest('http://localhost:3000/api/auth/unlock-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: grantJson.issuer.fixedCode.code }),
      }),
      routeCtx,
    )
    const unlock2Json = (await unlock2Res.json()) as { accessExpiresAt: string | null; trialDurationHours: number | null }
    expect(unlock2Json.trialDurationHours).toBeNull()
    expect(unlock2Json.accessExpiresAt).toBeNull()

    // 3) GET /api/invites/codes filters by accessStatus & roleFilter and returns accessSummary
    state.actorUserId = 'issuer_a'
    const filteredSoon = await getInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes?accessStatus=expiring_soon&roleFilter=student'),
      routeCtx,
    )
    expect(filteredSoon.status).toBe(200)
    const filteredSoonJson = (await filteredSoon.json()) as {
      accessSummary: { totalStudents: number; expiringSoonCount: number; permanentCount: number }
      items: Array<{ redeemedByUserId: string; account: { accessStatus: string } }>
    }
    expect(filteredSoonJson.accessSummary).toMatchObject({
      totalStudents: 2,
      expiringSoonCount: 1,
      permanentCount: 1,
    })
    expect(filteredSoonJson.items).toHaveLength(1)
    expect(filteredSoonJson.items[0].redeemedByUserId).toBe('stu_1')
    expect(filteredSoonJson.items[0].account.accessStatus).toBe('expiring_soon')

    // 4) PATCH /api/invites/students/[studentUserId]/access: Zero-IDOR + expiry updates
    state.actorUserId = 'issuer_b'
    const idorStudentRes = await patchStudentAccess(
      new NextRequest('http://localhost:3000/api/invites/students/stu_1/access', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ permanent: true }),
      }),
      { params: Promise.resolve({ studentUserId: 'stu_1' }) },
    )
    expect(idorStudentRes.status).toBe(403)

    state.actorUserId = 'stu_1'
    const nonIssuerRes = await patchStudentAccess(
      new NextRequest('http://localhost:3000/api/invites/students/stu_1/access', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ permanent: true }),
      }),
      { params: Promise.resolve({ studentUserId: 'stu_1' }) },
    )
    expect(nonIssuerRes.status).toBe(403)

    state.actorUserId = 'issuer_a'
    const extendRes = await patchStudentAccess(
      new NextRequest('http://localhost:3000/api/invites/students/stu_1/access', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expiresInDays: 30 }),
      }),
      { params: Promise.resolve({ studentUserId: 'stu_1' }) },
    )
    expect(extendRes.status).toBe(200)
    const extendJson = (await extendRes.json()) as {
      success: boolean
      student: { studentUserId: string; accessStatus: string; accessExpiresAt: string | null }
    }
    expect(extendJson.success).toBe(true)
    expect(extendJson.student.accessStatus).toBe('trial_active')

    const permRes = await patchStudentAccess(
      new NextRequest('http://localhost:3000/api/invites/students/stu_1/access', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ permanent: true }),
      }),
      { params: Promise.resolve({ studentUserId: 'stu_1' }) },
    )
    expect(permRes.status).toBe(200)
    expect(((await permRes.json()) as { student: { accessStatus: string; accessExpiresAt: string | null } }).student).toMatchObject({
      accessStatus: 'permanent',
      accessExpiresAt: null,
    })

    // 5) Admin POST /api/admin/access-codes with trialDurationDays & PATCH /api/admin/access-codes with studentUserId
    const adminCreateRes = await postAdminAccessCode(
      new NextRequest('http://localhost:8080/api/admin/access-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'ADM3DAY', maxUses: 5, trialDurationDays: 3 }),
      }),
      routeCtx,
    )
    expect(adminCreateRes.status).toBe(201)
    expect(((await adminCreateRes.json()) as { code: { trialDurationHours: number | null } }).code.trialDurationHours).toBe(72)

    const adminStudentRes = await patchAdminAccessCode(
      new NextRequest('http://localhost:8080/api/admin/access-codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentUserId: 'stu_1', action: 'expire_now' }),
      }),
      routeCtx,
    )
    expect(adminStudentRes.status).toBe(200)
    expect(((await adminStudentRes.json()) as { student: { accessStatus: string } }).student.accessStatus).toBe('expired')

    // Admin GET /api/admin/invite-issuers includes fixedCode.trialDurationHours and student.accessStatus
    const adminIssuersRes = await getAdminIssuers(new NextRequest('http://localhost:8080/api/admin/invite-issuers'), routeCtx)
    expect(adminIssuersRes.status).toBe(200)
    const adminIssuersJson = (await adminIssuersRes.json()) as {
      issuers: Array<{
        userId: string
        fixedCode: { trialDurationHours: number | null } | null
        students: Array<{ userId: string; accessStatus: string }>
      }>
    }
    const issuerRow = adminIssuersJson.issuers.find((i) => i.userId === 'issuer_a')!
    expect(issuerRow.fixedCode?.trialDurationHours).toBeNull()
    expect(issuerRow.students.find((s) => s.userId === 'stu_1')?.accessStatus).toBe('expired')
    expect(issuerRow.students.find((s) => s.userId === 'stu_2')?.accessStatus).toBe('permanent')
  })
})
