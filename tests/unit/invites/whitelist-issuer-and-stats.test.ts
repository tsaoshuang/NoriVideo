import { NextRequest, NextResponse } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface MockUser {
  id: string
  name: string
  role: string
  roleLabel?: string | null
  accountLayer: string
  workspaceOwnerId?: string | null
  billingOrigin: string
  parentAccountId: string | null
  phoneHash: string | null
  phoneMasked: string | null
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

interface MockTx {
  id?: string
  userId: string
  type: string
  amount: number
  taskType: string | null
  description: string | null
  billingMeta: string | null
  createdAt: Date
}

interface MockUsage {
  userId: string
  apiType: string
  action: string
  cost: number
  metadata: string | null
  createdAt: Date
}

const state = vi.hoisted(() => ({
  currentUserId: 'issuer_1',
  currentRole: 'personal',
  users: new Map<string, MockUser>(),
  codes: new Map<string, MockCode>(),
  redemptions: new Map<string, MockRedemption>(),
  balances: new Map<string, { userId: string; balance: number; totalSpent: number }>(),
  transactions: [] as MockTx[],
  usages: [] as MockUsage[],
  paidOrders: [] as Array<{ actorId: string; status: string; payableFen: number }>,
  auditLogs: [] as Record<string, unknown>[],
  buckets: [] as Record<string, unknown>[],
  phoneLedgers: new Map<string, Record<string, unknown>>(),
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
      findMany: vi.fn(async ({ where }: { where?: { id?: { in?: string[] }; role?: { not?: string }; status?: { not?: string }; OR?: unknown[] } }) => {
        let list = Array.from(state.users.values())
        if (where?.id?.in) {
          const set = new Set(where.id.in)
          list = list.filter((u) => set.has(u.id))
        } else if (where?.OR) {
          list = list.filter((u) => u.inviteIssuerEnabled || u.inviteIssuerGrantedAt !== null)
        }
        if (where?.role?.not) {
          list = list.filter((u) => u.role !== where.role!.not)
        }
        if (where?.status?.not) {
          list = list.filter((u) => u.status !== where.status!.not)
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
        if (where?.status) list = list.filter((c) => c.status === where.status)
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
      findMany: vi.fn(async ({ where }: { where?: { issuerUserId?: string | { in?: string[] }; redeemedByUserId?: { in?: string[] }; status?: string } }) => {
        let list = Array.from(state.codes.values())
        if (typeof where?.issuerUserId === 'string') {
          list = list.filter((c) => c.issuerUserId === where.issuerUserId)
        } else if (where?.issuerUserId && typeof where.issuerUserId === 'object' && Array.isArray(where.issuerUserId.in)) {
          const set = new Set(where.issuerUserId.in)
          list = list.filter((c) => c.issuerUserId && set.has(c.issuerUserId))
        }
        if (where?.redeemedByUserId && Array.isArray(where.redeemedByUserId.in)) {
          const set = new Set(where.redeemedByUserId.in)
          list = list.filter((c) => c.redeemedByUserId && set.has(c.redeemedByUserId))
        }
        if (where?.status) list = list.filter((c) => c.status === where.status)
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
          bonusPoints: data.bonusPoints ?? 300,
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
            status?: string
            redeemedByUserId?: string | null
            usedCount?: { lt: number }
            OR?: Array<{ expiresAt?: null | { gt?: Date } }>
          }
          data: {
            status?: string
            usedCount?: { increment: number }
            redeemedByUserId?: string | null
            redeemedAt?: Date | null
          }
        }) => {
          let count = 0
          for (const rec of state.codes.values()) {
            if (where.id && rec.id !== where.id) continue
            if (where.issuerUserId !== undefined && rec.issuerUserId !== where.issuerUserId) continue
            if (where.issuerType !== undefined && rec.issuerType !== where.issuerType) continue
            if (where.fixedOwnerUserId === null && rec.fixedOwnerUserId !== null) continue
            if (typeof where.fixedOwnerUserId === 'string' && rec.fixedOwnerUserId !== where.fixedOwnerUserId) continue
            if (where.status && rec.status !== where.status) continue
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
            if (data.usedCount?.increment) rec.usedCount += data.usedCount.increment
            if (data.status !== undefined) rec.status = data.status
            if (data.redeemedByUserId !== undefined) rec.redeemedByUserId = data.redeemedByUserId
            if (data.redeemedAt !== undefined) rec.redeemedAt = data.redeemedAt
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
      findMany: vi.fn(async ({ where }: { where?: { issuerUserId?: string | { in?: string[] }; redeemedByUserId?: { in?: string[] }; codeId?: { in?: string[] } } } = {}) => {
        let list = Array.from(state.redemptions.values())
        if (typeof where?.issuerUserId === 'string') {
          list = list.filter((r) => r.issuerUserId === where.issuerUserId)
        } else if (where?.issuerUserId && typeof where.issuerUserId === 'object' && Array.isArray(where.issuerUserId.in)) {
          const set = new Set(where.issuerUserId.in)
          list = list.filter((r) => r.issuerUserId && set.has(r.issuerUserId))
        }
        if (where?.redeemedByUserId && Array.isArray(where.redeemedByUserId.in)) {
          const set = new Set(where.redeemedByUserId.in)
          list = list.filter((r) => set.has(r.redeemedByUserId))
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
      groupBy: vi.fn(async ({ where }: { where: { actorId: { in: string[] }; status: string } }) => {
        const set = new Set(where.actorId.in)
        const map = new Map<string, { fen: number; count: number }>()
        for (const o of state.paidOrders) {
          if (o.status !== where.status || !set.has(o.actorId)) continue
          const cur = map.get(o.actorId) || { fen: 0, count: 0 }
          cur.fen += o.payableFen
          cur.count += 1
          map.set(o.actorId, cur)
        }
        return Array.from(map.entries()).map(([actorId, agg]) => ({
          actorId,
          _sum: { payableFen: agg.fen },
          _count: { id: agg.count },
        }))
      }),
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
vi.mock('@/lib/api-auth', () => ({
  isErrorResponse: (val: unknown) => val instanceof NextResponse,
  forbidden: (message: string) => NextResponse.json({ error: { code: 'FORBIDDEN', message } }, { status: 403 }),
  requireSuperAdminAuth: vi.fn(async () => ({
    session: {
      user: {
        id: 'super_admin_1',
        actorId: 'super_admin_1',
        role: 'super_admin',
        accountLayer: 'platform_admin',
      },
    },
  })),
  requireUserAuth: vi.fn(async () => {
    const u = state.users.get(state.currentUserId)
    return {
      session: {
        user: {
          id: state.currentUserId,
          actorId: state.currentUserId,
          role: u?.role || state.currentRole,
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
import {
  previewUniqueAccessInviteCode,
  redeemPersonalAccessInviteCode,
  setInvitedStudentAccessExpiry,
} from '@/lib/auth/personal-access-gate'
import { GET as getAdminIssuers, POST as postAdminIssuers } from '@/app/api/admin/invite-issuers/route'
import { GET as getAdminConsumptionLedger } from '@/app/api/admin/accounts/consumption-ledger/route'
import { GET as getInvitesOverview } from '@/app/api/invites/overview/route'
import { GET as getInvitesCodes, PATCH as patchInvitesCodes, POST as postInvitesCodes } from '@/app/api/invites/codes/route'
import { PATCH as patchInviteCode } from '@/app/api/invites/codes/[id]/route'
import { GET as getInviteCodeUsage } from '@/app/api/invites/codes/[id]/usage/route'
import { GET as getInvitesExport } from '@/app/api/invites/export/route'

const routeCtx = { params: Promise.resolve({}) }

function seedUser(partial: Partial<MockUser> & { id: string; name: string }) {
  const now = new Date('2026-12-01T00:00:00Z')
  const user: MockUser = {
    role: 'personal',
    roleLabel: null,
    accountLayer: 'personal_user',
    workspaceOwnerId: null,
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
    inviteIssuerBonusPoints: 300,
    inviteIssuerGrantedAt: null,
    inviteIssuerGrantedBy: null,
    createdAt: now,
    lastLoginAt: now,
    ...partial,
  }
  state.users.set(user.id, user)
  return user
}

describe('Admin whitelist invite issuer, unique one-code-per-account CAS & consumption ledger', () => {
  beforeEach(() => {
    state.currentUserId = 'issuer_1'
    state.currentRole = 'personal'
    state.users.clear()
    state.codes.clear()
    state.redemptions.clear()
    state.balances.clear()
    state.transactions = []
    state.usages = []
    state.paidOrders = []
    state.auditLogs = []
    state.buckets = []
    state.phoneLedgers.clear()
    state.codeSeq = 1
    state.redSeq = 1
    vi.clearAllMocks()

    seedUser({
      id: 'issuer_1',
      name: '创作者_老师A',
      phoneHash: hashPhone('17601426829'),
      phoneMasked: '176****6829',
    })
    seedUser({
      id: 'issuer_2',
      name: '创作者_老师B',
      inviteIssuerEnabled: true,
    })
    seedUser({
      id: 'ordinary_user',
      name: '普通散户',
      inviteCode: 'MORD1234',
    })
    seedUser({
      id: 'student_1',
      name: '学员_1',
      phoneHash: hashPhone('13800001111'),
      phoneMasked: '138****1111',
      accessUnlockedAt: null,
    })
    seedUser({
      id: 'student_2',
      name: '学员_2',
      phoneHash: hashPhone('13800002222'),
      phoneMasked: '138****2222',
      accessUnlockedAt: null,
    })
  })

  it('blocks non-whitelisted ordinary users with 403 on all /api/invites/* endpoints', async () => {
    state.currentUserId = 'ordinary_user'

    const ov = await getInvitesOverview(new NextRequest('http://localhost:3000/api/invites/overview'), routeCtx)
    expect(ov.status).toBe(403)

    const list = await getInvitesCodes(new NextRequest('http://localhost:3000/api/invites/codes'), routeCtx)
    expect(list.status).toBe(403)

    const create = await postInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count: 1 }),
      }),
      routeCtx,
    )
    expect(create.status).toBe(403)
  })

  it('grants whitelist via 11-digit phone hash, provisions 1 fixed reusable code, disables legacy unused codes, and revokes with read-only history', async () => {
    // Seed 1 legacy unredeemed code that MUST be disabled upon granting whitelist
    state.codes.set('legacy_unused_1', {
      id: 'legacy_unused_1',
      code: 'LMOLDUNUSED1',
      issuerType: 'whitelisted_issuer',
      issuerUserId: 'issuer_1',
      fixedOwnerUserId: null,
      label: '旧单次码',
      maxUses: 1,
      usedCount: 0,
      bonusPoints: 0,
      status: 'active',
      redeemedByUserId: null,
      redeemedAt: null,
      expiresAt: null,
      createdByUserId: 'issuer_1',
      createdAt: new Date('2026-11-30T00:00:00Z'),
      updatedAt: new Date('2026-11-30T00:00:00Z'),
    })

    // 1) Admin grants whitelist to issuer_1 using raw 11-digit phone
    const grantRes = await postAdminIssuers(
      new NextRequest('http://localhost:8080/api/admin/invite-issuers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: '17601426829',
          enabled: true,
          quota: 3,
          bonusPoints: 350,
        }),
      }),
      routeCtx,
    )
    expect(grantRes.status).toBe(200)
    const grantJson = (await grantRes.json()) as {
      issuer: { fixedCode: { id: string; code: string; maxUses: number; bonusPoints: number; status: string } }
    }
    expect(state.users.get('issuer_1')?.inviteIssuerEnabled).toBe(true)
    expect(state.users.get('issuer_1')?.inviteIssuerQuota).toBe(3)
    expect(state.auditLogs).toHaveLength(1)
    expect(state.codes.get('legacy_unused_1')?.status).toBe('disabled')
    expect(grantJson.issuer.fixedCode).toMatchObject({
      maxUses: 3,
      bonusPoints: 350,
      status: 'active',
    })

    // 2) Whitelisted issuer POST /api/invites/codes ensures/updates the SAME single fixed code (no batch minting)
    state.currentUserId = 'issuer_1'
    const batchRes = await postInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count: 2, label: '第12期训练营' }),
      }),
      routeCtx,
    )
    expect(batchRes.status).toBe(201)
    const batchJson = (await batchRes.json()) as {
      fixedCode: { code: string; maxUses: number; bonusPoints: number; label: string }
      codes: Array<{ code: string; label: string; maxUses: number; bonusPoints: number }>
    }
    expect(batchJson.codes).toHaveLength(1)
    expect(batchJson.fixedCode.code).toBe(grantJson.issuer.fixedCode.code)
    expect(batchJson.codes[0].maxUses).toBe(3)
    expect(batchJson.codes[0].bonusPoints).toBe(350)
    expect(batchJson.codes[0].label).toBe('第12期训练营')

    // 3) Attempting self-escalation via PATCH /api/invites/codes is blocked with 403
    const escalateRes = await patchInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxUses: 999, bonusPoints: 5000 }),
      }),
      routeCtx,
    )
    expect(escalateRes.status).toBe(403)

    // 4) Admin revokes issuer_1 with disableUnusedOnRevoke=true -> disables fixedCode too
    const revokeRes = await postAdminIssuers(
      new NextRequest('http://localhost:8080/api/admin/invite-issuers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: 'issuer_1',
          enabled: false,
          disableUnusedOnRevoke: true,
        }),
      }),
      routeCtx,
    )
    expect(revokeRes.status).toBe(200)
    const revokeJson = (await revokeRes.json()) as { issuer: { disabledUnusedCount: number; fixedCode: { status: string } } }
    expect(revokeJson.issuer.disabledUnusedCount).toBe(1)
    expect(revokeJson.issuer.fixedCode.status).toBe('disabled')

    // 5) Revoked issuer retains READ-ONLY access to historical overview, while POST/PATCH is 403
    const readAfterRevoke = await getInvitesOverview(new NextRequest('http://localhost:3000/api/invites/overview'), routeCtx)
    expect(readAfterRevoke.status).toBe(200)
    const ovJson = (await readAfterRevoke.json()) as { overview: { canIssue: boolean; disabledCount: number } }
    expect(ovJson.overview.canIssue).toBe(false)
    expect(ovJson.overview.disabledCount).toBeGreaterThanOrEqual(2)

    const writeAfterRevoke = await postInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count: 1 }),
      }),
      routeCtx,
    )
    expect(writeAfterRevoke.status).toBe(403)
  })

  it('supports multi-user fixed-code redemption, enforces quota cap CAS under concurrent race, and exposes accurate public preview', async () => {
    state.users.get('issuer_1')!.inviteIssuerEnabled = true
    state.users.get('issuer_1')!.inviteIssuerQuota = 1
    const createRes = await postInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: '限额1人固定码' }),
      }),
      routeCtx,
    )
    const { fixedCode } = (await createRes.json()) as { fixedCode: { id: string; code: string; maxUses: number } }
    expect(fixedCode.maxUses).toBe(1)

    // Preview before redemption -> valid
    const previewBefore = await previewUniqueAccessInviteCode(fixedCode.code)
    expect(previewBefore.valid).toBe(true)
    expect(previewBefore.namespace).toBe('INVITE_CODE')

    // Concurrent race between student_1 and student_2 when quota=1 -> only 1 succeeds
    const [r1, r2] = await Promise.allSettled([
      redeemPersonalAccessInviteCode({ userId: 'student_1', rawCode: fixedCode.code }),
      redeemPersonalAccessInviteCode({ userId: 'student_2', rawCode: fixedCode.code }),
    ])
    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled')
    const rejected = [r1, r2].filter((r) => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)

    // Preview after quota exhausted -> invalid with clear exhausted reason
    const previewAfter = await previewUniqueAccessInviteCode(fixedCode.code)
    expect(previewAfter.valid).toBe(false)
    expect(previewAfter.reason).toContain('名额已用完')

    // Raising quota to unlimited allows student_2 to redeem the exact same fixed code
    await postAdminIssuers(
      new NextRequest('http://localhost:8080/api/admin/invite-issuers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'issuer_1', enabled: true, quota: null }),
      }),
      routeCtx,
    )
    const previewExpanded = await previewUniqueAccessInviteCode(fixedCode.code)
    expect(previewExpanded.valid).toBe(true)

    const winnerId = state.users.get('student_1')?.accessUnlockedAt ? 'student_2' : 'student_1'
    const secondRedeem = await redeemPersonalAccessInviteCode({ userId: winnerId, rawCode: fixedCode.code })
    expect(secondRedeem.alreadyUnlocked).toBe(false)
    expect(secondRedeem.accessUnlocked).toBe(true)
    expect(state.codes.get(fixedCode.id)?.usedCount).toBe(2)
    expect(state.redemptions.size).toBe(2)
  })

  it('aggregates multi-user fixed-code consumption without N+1, filters internal transactions, blocks Zero-IDOR cross-issuer access, and exports BOM CSV', async () => {
    state.users.get('issuer_1')!.inviteIssuerEnabled = true
    const createRes = await postInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: '=FORMULA_TEST' }),
      }),
      routeCtx,
    )
    const { codes } = (await createRes.json()) as { codes: Array<{ id: string; code: string }> }
    const codeId = codes[0].id
    const fixedCode = codes[0].code

    // Both student_1 and student_2 redeem the SAME fixed code
    await redeemPersonalAccessInviteCode({ userId: 'student_1', rawCode: fixedCode })
    await redeemPersonalAccessInviteCode({ userId: 'student_2', rawCode: fixedCode })
    state.balances.set('student_1', { userId: 'student_1', balance: 57.2, totalSpent: 42.8 })
    state.balances.set('student_2', { userId: 'student_2', balance: 90, totalSpent: 10 })

    const now = new Date()
    const twoMonthsAgo = new Date(now.getTime() - 65 * 86_400_000)
    state.transactions.push(
      // Real visible consume in current month: ¥19.50 -> 1,950 points
      { userId: 'student_1', type: 'consume', amount: -19.5, taskType: 'video_gen', description: 'seedance video', billingMeta: null, createdAt: now },
      // Real visible consume 2 months ago: ¥23.30 -> 2,330 points
      { userId: 'student_1', type: 'consume', amount: -23.3, taskType: 'image_gen', description: 'character image', billingMeta: null, createdAt: twoMonthsAgo },
      // Student_2 consume: ¥10.00 -> 1,000 points
      { userId: 'student_2', type: 'consume', amount: -10, taskType: 'image_gen', description: 's2 image', billingMeta: null, createdAt: now },
      // Internal/hidden record that MUST be filtered out!
      { userId: 'student_1', type: 'consume', amount: -999, taskType: 'NORI_AGENT_INTERNAL', description: 'super_agent 自动创作模式', billingMeta: null, createdAt: now },
    )
    state.paidOrders.push({ actorId: 'student_1', status: 'settled', payableFen: 9900 })
    state.usages.push(
      { userId: 'student_1', apiType: 'video', action: 'generate_video', cost: 19.5, metadata: null, createdAt: now },
      { userId: 'student_1', apiType: 'image', action: 'generate_image', cost: 23.3, metadata: null, createdAt: twoMonthsAgo },
      { userId: 'student_1', apiType: 'text', action: 'NORI_AGENT_PLAN', cost: 888, metadata: null, createdAt: now },
      { userId: 'student_2', apiType: 'image', action: 'generate_image', cost: 10, metadata: null, createdAt: now },
    )

    // 1) Overview & list check (student_1 total=42.80 / 4,280 pts; month=19.50 / 1,950 pts; paid=99.00; remaining=5,720 pts)
    const listRes = await getInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes?range=month'),
      routeCtx,
    )
    expect(listRes.status).toBe(200)
    const listJson = (await listRes.json()) as {
      fixedCode: { id: string; code: string; usedCount: number }
      items: Array<{
        id: string
        redemptionId: string | null
        codeId: string
        code: string
        redeemedByUserId: string
        account: {
          totalConsumedPoints: number
          totalConsumedCny: number
          periodConsumedPoints: number
          totalPaidCny: number
          remainingPoints: number
        }
      }>
    }
    expect(listJson.fixedCode.usedCount).toBe(2)
    expect(listJson.items).toHaveLength(2)
    const s1Row = listJson.items.find((i) => i.redeemedByUserId === 'student_1')!
    expect(s1Row.account.totalConsumedPoints).toBe(4280)
    expect(s1Row.account.totalConsumedCny).toBe(42.8)
    expect(s1Row.account.periodConsumedPoints).toBe(1950)
    expect(s1Row.account.totalPaidCny).toBe(99)
    expect(s1Row.account.remainingPoints).toBe(5720)

    // 2) Admin overview also aggregates issuer_1's combined students consumption accurately (42.8 + 10 = 52.8)
    const adminListRes = await getAdminIssuers(new NextRequest('http://localhost:8080/api/admin/invite-issuers'), routeCtx)
    expect(adminListRes.status).toBe(200)
    const adminJson = (await adminListRes.json()) as {
      issuers: Array<{
        userId: string
        totalConsumedCny: number
        totalPaidCny: number
        fixedCode: { code: string; usedCount: number } | null
      }>
    }
    const issuerRow = adminJson.issuers.find((i) => i.userId === 'issuer_1')
    expect(issuerRow?.totalConsumedCny).toBe(52.8)
    expect(issuerRow?.totalPaidCny).toBe(99)
    expect(issuerRow?.fixedCode?.code).toBe(fixedCode)
    expect(issuerRow?.fixedCode?.usedCount).toBe(2)

    // 3) Usage breakdown via codeId + userId/redemptionId resolves individual student accurately
    const ownUsage = await getInviteCodeUsage(
      new NextRequest(`http://localhost:3000/api/invites/codes/${codeId}/usage?days=14&userId=student_1&redemptionId=${s1Row.redemptionId}`),
      { params: Promise.resolve({ id: codeId }) },
    )
    expect(ownUsage.status).toBe(200)
    const usageJson = (await ownUsage.json()) as { byType: Array<{ category: string; points: number }> }
    expect(usageJson.byType.find((b) => b.category === 'video')?.points).toBe(1950)
    expect(usageJson.byType.find((b) => b.category === 'image')?.points).toBe(2330)

    const s2Usage = await getInviteCodeUsage(
      new NextRequest(`http://localhost:3000/api/invites/codes/${codeId}/usage?days=14&userId=student_2`),
      { params: Promise.resolve({ id: codeId }) },
    )
    expect(s2Usage.status).toBe(200)
    const s2UsageJson = (await s2Usage.json()) as { byType: Array<{ category: string; points: number }> }
    expect(s2UsageJson.byType.find((b) => b.category === 'image')?.points).toBe(1000)

    // 4) Zero-IDOR: issuer_2 CANNOT inspect or mutate issuer_1's fixed invite code or students!
    state.currentUserId = 'issuer_2'
    const idorUsage = await getInviteCodeUsage(
      new NextRequest(`http://localhost:3000/api/invites/codes/${codeId}/usage?userId=student_1`),
      { params: Promise.resolve({ id: codeId }) },
    )
    expect(idorUsage.status).toBe(404)

    const idorPatch = await patchInviteCode(
      new NextRequest(`http://localhost:3000/api/invites/codes/${codeId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'disable' }),
      }),
      { params: Promise.resolve({ id: codeId }) },
    )
    expect(idorPatch.status).toBe(404)

    // 5) CSV Export includes UTF-8 BOM, formula-injection guard, and both students
    state.currentUserId = 'issuer_1'
    const csvRes = await getInvitesExport(new NextRequest('http://localhost:3000/api/invites/export?range=month'), routeCtx)
    expect(csvRes.status).toBe(200)
    const csvBytes = new Uint8Array(await csvRes.arrayBuffer())
    expect(Array.from(csvBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf])
    const csvText = new TextDecoder('utf-8', { ignoreBOM: true }).decode(csvBytes)
    expect(csvText.startsWith('\uFEFF')).toBe(true)
    expect(csvText).toContain("'=FORMULA_TEST")
    expect(csvText).toContain('4280')
    expect(csvText).toContain('42.80')
    expect(csvText).toContain('学员_2')
  })

  it('defaults newly whitelisted issuer bonusPoints to 0 and separates user own consumption vs issuer students consumption in admin dual-view ledger', async () => {
    // 1) Admin grants whitelist WITHOUT specifying bonusPoints -> must default to 0 (not legacy 300!)
    const grantRes = await postAdminIssuers(
      new NextRequest('http://localhost:8080/api/admin/invite-issuers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: '17601426829', enabled: true, quota: 10 }),
      }),
      routeCtx,
    )
    expect(grantRes.status).toBe(200)
    const grantJson = (await grantRes.json()) as { issuer: { bonusPoints: number } }
    expect(grantJson.issuer.bonusPoints).toBe(0)
    expect(state.users.get('issuer_1')?.inviteIssuerBonusPoints).toBe(0)

    // Issuer generates 1 code -> inherits 0 bonus points
    state.currentUserId = 'issuer_1'
    const codeRes = await postInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count: 1, label: '训练营 #1' }),
      }),
      routeCtx,
    )
    expect(codeRes.status).toBe(201)
    const codeJson = (await codeRes.json()) as { codes: Array<{ id: string; code: string; bonusPoints: number }> }
    expect(codeJson.codes[0].bonusPoints).toBe(0)

    // Bind student_1 to issuer_1's code and book 21.23 CNY (2,123 points) consumption ONLY on student_1
    const codeRow = state.codes.get(codeJson.codes[0].id)!
    codeRow.status = 'redeemed'
    codeRow.usedCount = 1
    codeRow.redeemedByUserId = 'student_1'
    codeRow.redeemedAt = new Date()
    state.users.get('student_1')!.accessInviteCode = codeRow.code
    state.balances.set('issuer_1', { userId: 'issuer_1', balance: 4, totalSpent: 0 })
    state.balances.set('student_1', { userId: 'student_1', balance: 78.77, totalSpent: 21.23 })
    state.transactions.push({
      id: 'tx_s1',
      userId: 'student_1',
      type: 'consume',
      amount: -21.23,
      taskType: 'video_gen',
      description: '视频生成',
      billingMeta: null,
      createdAt: new Date(),
    })

    // 2) Admin dual-view consumption ledger cleanly separates View 1 (own user consumption) and View 2 (issuer + each student)
    const ledgerRes = await getAdminConsumptionLedger(
      new NextRequest('http://localhost:8080/api/admin/accounts/consumption-ledger?range=all'),
      routeCtx,
    )
    expect(ledgerRes.status).toBe(200)
    const ledgerJson = (await ledgerRes.json()) as {
      userLedger: {
        users: Array<{
          userId: string
          totalConsumedPoints: number
          invitedByName: string | null
          accessInviteCode: string | null
        }>
      }
      issuerLedger: {
        issuers: Array<{
          userId: string
          ownConsumedPoints: number
          totalConsumedPoints: number
          students: Array<{ userId: string; code: string; totalConsumedPoints: number }>
        }>
      }
    }

    const studentLedgerRow = ledgerJson.userLedger.users.find((u) => u.userId === 'student_1')
    const issuerUserRow = ledgerJson.userLedger.users.find((u) => u.userId === 'issuer_1')
    expect(studentLedgerRow?.totalConsumedPoints).toBe(2123)
    expect(studentLedgerRow?.invitedByName).toBe('创作者_老师A')
    expect(studentLedgerRow?.accessInviteCode).toBe(codeRow.code)
    expect(issuerUserRow?.totalConsumedPoints).toBe(0)

    const issuerGroup = ledgerJson.issuerLedger.issuers.find((i) => i.userId === 'issuer_1')
    expect(issuerGroup?.ownConsumedPoints).toBe(0)
    expect(issuerGroup?.totalConsumedPoints).toBe(2123)
    expect(issuerGroup?.students).toHaveLength(1)
    expect(issuerGroup?.students[0]).toMatchObject({
      userId: 'student_1',
      code: codeRow.code,
      totalConsumedPoints: 2123,
    })
  })

  it('rolls up sub-agent ledgers (multi-level) into root issuer overview, codes list, CSV export, and authorized usage breakdown without double counting', async () => {
    // Seed a downstream student invited by student_1 (who becomes a whitelisted sub-agent under issuer_1)
    seedUser({
      id: 'sub_student_1',
      name: '二级学员_1',
      phoneHash: hashPhone('13900001111'),
      phoneMasked: '139****1111',
      accessUnlockedAt: null,
    })

    // 1) Root issuer_1 is whitelisted and invites student_1
    state.users.get('issuer_1')!.inviteIssuerEnabled = true
    state.currentUserId = 'issuer_1'
    const rootCodeRes = await postInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count: 1, label: '代理招募 #1' }),
      }),
      routeCtx,
    )
    const rootCodeJson = (await rootCodeRes.json()) as { codes: Array<{ id: string; code: string }> }
    await redeemPersonalAccessInviteCode({ userId: 'student_1', rawCode: rootCodeJson.codes[0].code })

    // 2) Admin whitelists student_1 -> student_1 becomes issuer_1's sub-agent and invites sub_student_1
    state.users.get('student_1')!.inviteIssuerEnabled = true
    state.users.get('student_1')!.inviteIssuerGrantedAt = new Date()
    state.currentUserId = 'student_1'
    const subCodeRes = await postInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count: 1, label: '二级班 #1' }),
      }),
      routeCtx,
    )
    const subCodeJson = (await subCodeRes.json()) as { codes: Array<{ id: string; code: string }> }
    const subCodeId = subCodeJson.codes[0].id
    await redeemPersonalAccessInviteCode({ userId: 'sub_student_1', rawCode: subCodeJson.codes[0].code })

    // 3) Book consumption & recharge on BOTH student_1 (agent own: 10 CNY = 1000 pts) and sub_student_1 (downstream: 25.5 CNY = 2550 pts)
    const now = new Date()
    state.balances.set('student_1', { userId: 'student_1', balance: 40, totalSpent: 10 })
    state.balances.set('sub_student_1', { userId: 'sub_student_1', balance: 74.5, totalSpent: 25.5 })
    state.transactions.push(
      { userId: 'student_1', type: 'consume', amount: -10, taskType: 'toolbox_video', description: 'workflow video', billingMeta: null, createdAt: now },
      { userId: 'sub_student_1', type: 'consume', amount: -25.5, taskType: 'toolbox_video', description: 'workflow video', billingMeta: null, createdAt: now },
    )
    state.usages.push(
      { userId: 'sub_student_1', apiType: 'video', action: 'toolbox_video', cost: 25.5, metadata: null, createdAt: now },
    )
    state.paidOrders.push(
      { actorId: 'student_1', status: 'settled', payableFen: 5000 },
      { actorId: 'sub_student_1', status: 'settled', payableFen: 10000 },
    )

    // 4) Root issuer_1 views overview -> sees direct (1000 pts), indirect sub-agent (2550 pts), combined team (3550 pts), and full subAgents ledger
    state.currentUserId = 'issuer_1'
    const ovRes = await getInvitesOverview(
      new NextRequest('http://localhost:3000/api/invites/overview?range=month'),
      routeCtx,
    )
    expect(ovRes.status).toBe(200)
    const { overview } = (await ovRes.json()) as {
      overview: {
        directConsumedPoints: number
        indirectConsumedPoints: number
        totalConsumedPoints: number
        directPaidCny: number
        indirectPaidCny: number
        totalPaidCny: number
        subAgentCount: number
        indirectRedeemedCount: number
        totalTeamRedeemedCount: number
        subAgents: Array<{
          userId: string
          depth: number
          ownConsumedPoints: number
          downstreamConsumedPoints: number
          teamConsumedPoints: number
          students: Array<{ userId: string; codeId: string; totalConsumedPoints: number }>
        }>
      }
    }
    expect(overview.directConsumedPoints).toBe(1000)
    expect(overview.indirectConsumedPoints).toBe(2550)
    expect(overview.totalConsumedPoints).toBe(3550)
    expect(overview.directPaidCny).toBe(50)
    expect(overview.indirectPaidCny).toBe(100)
    expect(overview.totalPaidCny).toBe(150)
    expect(overview.subAgentCount).toBe(1)
    expect(overview.indirectRedeemedCount).toBe(1)
    expect(overview.totalTeamRedeemedCount).toBe(2)
    expect(overview.subAgents).toHaveLength(1)
    expect(overview.subAgents[0]).toMatchObject({
      userId: 'student_1',
      depth: 1,
      ownConsumedPoints: 1000,
      downstreamConsumedPoints: 2550,
      teamConsumedPoints: 3550,
    })
    expect(overview.subAgents[0].students).toHaveLength(1)
    expect(overview.subAgents[0].students[0]).toMatchObject({
      userId: 'sub_student_1',
      codeId: subCodeId,
      totalConsumedPoints: 2550,
    })

    // 5) Root issuer_1's codes list attaches subAgent summary onto student_1's code row
    const listRes = await getInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes?range=month'),
      routeCtx,
    )
    const listJson = (await listRes.json()) as {
      items: Array<{ subAgent: { downstreamUserCount: number; downstreamConsumedPoints: number; teamConsumedPoints: number } | null }>
    }
    expect(listJson.items[0].subAgent).toMatchObject({
      downstreamUserCount: 1,
      downstreamConsumedPoints: 2550,
      teamConsumedPoints: 3550,
    })

    // 6) Root issuer_1 CAN view sub-agent's student usage breakdown (by redemptionId/userId); unrelated issuer_2 is STILL blocked with 404
    const rootSubUsage = await getInviteCodeUsage(
      new NextRequest(`http://localhost:3000/api/invites/codes/${subCodeId}/usage?days=14&userId=sub_student_1`),
      { params: Promise.resolve({ id: subCodeId }) },
    )
    expect(rootSubUsage.status).toBe(200)
    const rootSubUsageJson = (await rootSubUsage.json()) as { byType: Array<{ category: string; points: number }> }
    expect(rootSubUsageJson.byType.find((b) => b.category === 'video')?.points).toBe(2550)

    state.currentUserId = 'issuer_2'
    const idorSubUsage = await getInviteCodeUsage(
      new NextRequest(`http://localhost:3000/api/invites/codes/${subCodeId}/usage?days=14&userId=sub_student_1`),
      { params: Promise.resolve({ id: subCodeId }) },
    )
    expect(idorSubUsage.status).toBe(404)

    // 7) CSV export for root issuer_1 includes both direct agent row and downstream student row
    state.currentUserId = 'issuer_1'
    const csvRes = await getInvitesExport(new NextRequest('http://localhost:3000/api/invites/export?range=month'), routeCtx)
    const csvText = new TextDecoder('utf-8', { ignoreBOM: true }).decode(new Uint8Array(await csvRes.arrayBuffer()))
    expect(csvText).toContain('二级代理下级')
    expect(csvText).toContain('二级学员_1')
    expect(csvText).toContain('2550')
  })

  it('ensures only 1 fixed invite code under concurrent GET overview + POST /api/invites/codes requests', async () => {
    state.users.get('issuer_1')!.inviteIssuerEnabled = true
    state.currentUserId = 'issuer_1'

    const [ovRes, postResA, postResB] = await Promise.all([
      getInvitesOverview(new NextRequest('http://localhost:3000/api/invites/overview'), routeCtx),
      postInvitesCodes(
        new NextRequest('http://localhost:3000/api/invites/codes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ count: 1 }),
        }),
        routeCtx,
      ),
      postInvitesCodes(
        new NextRequest('http://localhost:3000/api/invites/codes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ count: 1 }),
        }),
        routeCtx,
      ),
    ])

    expect(ovRes.status).toBe(200)
    expect(postResA.status).toBe(201)
    expect(postResB.status).toBe(201)
    const ovJson = (await ovRes.json()) as { overview: { fixedCode: { id: string; code: string } } }
    const jsonA = (await postResA.json()) as { fixedCode: { id: string; code: string }; codes: Array<{ id: string; code: string }> }
    const jsonB = (await postResB.json()) as { fixedCode: { id: string; code: string }; codes: Array<{ id: string; code: string }> }

    expect(jsonA.codes).toHaveLength(1)
    expect(jsonB.codes).toHaveLength(1)
    expect(jsonA.fixedCode.code).toBe(ovJson.overview.fixedCode.code)
    expect(jsonB.fixedCode.code).toBe(jsonA.fixedCode.code)
    expect(state.codes.size).toBe(1)
  })

  it('separates team workspaces from personal creators in admin consumption-ledger and paginates each slice cleanly', async () => {
    const now = new Date()
    seedUser({
      id: 'team_owner_1',
      name: '团队老板A',
      role: 'admin',
      accountLayer: 'team_admin',
      workspaceOwnerId: null,
    })
    seedUser({
      id: 'team_member_1',
      name: '分镜员小王',
      role: 'storyboard',
      roleLabel: '组长',
      accountLayer: 'team_member',
      workspaceOwnerId: 'team_owner_1',
    })
    seedUser({
      id: 'team_owner_2',
      name: '团队老板B',
      role: 'admin',
      accountLayer: 'team_admin',
      workspaceOwnerId: 'team_owner_2', // self-id must normalize as team owner, not sub-member
    })

    state.transactions.push(
      { userId: 'team_owner_1', type: 'consume', amount: -30, taskType: 'video', description: 'owner vid', billingMeta: null, createdAt: now },
      { userId: 'team_member_1', type: 'consume', amount: -12.5, taskType: 'image', description: 'member img', billingMeta: null, createdAt: now },
      { userId: 'ordinary_user', type: 'consume', amount: -8, taskType: 'text', description: 'personal txt', billingMeta: null, createdAt: now },
    )
    state.balances.set('team_owner_1', { userId: 'team_owner_1', balance: 200, totalSpent: 30 })
    state.balances.set('team_member_1', { userId: 'team_member_1', balance: 5, totalSpent: 12.5 })
    state.balances.set('ordinary_user', { userId: 'ordinary_user', balance: 42, totalSpent: 8 })
    state.paidOrders.push(
      { actorId: 'team_owner_1', status: 'settled', payableFen: 10000 },
      { actorId: 'ordinary_user', status: 'settled', payableFen: 5000 },
    )

    // Page 1 of personal (pageSize=2 across 5 personal users seeded in beforeEach), page 1 of teams (pageSize=1 across 2 teams)
    const page1Res = await getAdminConsumptionLedger(
      new NextRequest('http://localhost:8080/api/admin/accounts/consumption-ledger?range=all&teamPage=1&teamPageSize=1&personalPage=1&personalPageSize=2'),
      routeCtx,
    )
    expect(page1Res.status).toBe(200)
    const p1 = (await page1Res.json()) as {
      reconciliation: {
        all: { totalConsumedPoints: number; totalUsers: number }
        team: { totalTeams: number; totalMembers: number; totalConsumedPoints: number; ownerConsumedPoints: number; membersConsumedPoints: number }
        personal: { totalUsers: number; totalConsumedPoints: number }
      }
      teamLedger: {
        pagination: { page: number; pageSize: number; total: number; totalPages: number }
        items: Array<{ ownerUserId: string; ownerConsumedPoints: number; membersConsumedPoints: number; totalConsumedPoints: number; members: Array<{ userId: string }> }>
      }
      personalLedger: {
        pagination: { page: number; pageSize: number; total: number; totalPages: number }
        items: Array<{ userId: string; isTeamAccount: boolean }>
      }
    }

    expect(p1.reconciliation.team).toMatchObject({
      totalTeams: 2,
      totalMembers: 1,
      ownerConsumedPoints: 3000,
      membersConsumedPoints: 1250,
      totalConsumedPoints: 4250,
    })
    expect(p1.reconciliation.personal).toMatchObject({
      totalUsers: 5,
      totalConsumedPoints: 800,
    })
    expect(p1.reconciliation.all.totalConsumedPoints).toBe(5050)
    expect(p1.teamLedger.pagination).toEqual({ page: 1, pageSize: 1, total: 2, totalPages: 2 })
    expect(p1.teamLedger.items).toHaveLength(1)
    expect(p1.teamLedger.items[0]).toMatchObject({
      ownerUserId: 'team_owner_1',
      ownerConsumedPoints: 3000,
      membersConsumedPoints: 1250,
      totalConsumedPoints: 4250,
    })
    expect(p1.teamLedger.items[0].members.map((m) => m.userId)).toEqual(['team_member_1'])

    // Personal slice contains ONLY personal users, paged to 2 items per page (total 5 -> 3 pages)
    expect(p1.personalLedger.pagination).toEqual({ page: 1, pageSize: 2, total: 5, totalPages: 3 })
    expect(p1.personalLedger.items).toHaveLength(2)
    expect(p1.personalLedger.items.every((u) => !u.isTeamAccount)).toBe(true)

    // Searching by member name finds parent team AND preserves full team total + marks matchedByMember
    const memberSearchRes = await getAdminConsumptionLedger(
      new NextRequest('http://localhost:8080/api/admin/accounts/consumption-ledger?range=all&q=%E5%88%86%E9%95%9C%E5%91%98%E5%B0%8F%E7%8E%8B'),
      routeCtx,
    )
    const memberSearchJson = (await memberSearchRes.json()) as {
      teamLedger: { items: Array<{ ownerUserId: string; matchedByMember: boolean; totalConsumedPoints: number }> }
      personalLedger: { items: unknown[] }
    }
    expect(memberSearchJson.teamLedger.items).toHaveLength(1)
    expect(memberSearchJson.teamLedger.items[0]).toMatchObject({
      ownerUserId: 'team_owner_1',
      matchedByMember: true,
      totalConsumedPoints: 4250,
    })
    expect(memberSearchJson.personalLedger.items).toHaveLength(0)
  })

  it('supports issuer trialDurationDays, /api/invites/codes accessStatus + roleFilter + accessSummary, and strict Zero-IDOR setInvitedStudentAccessExpiry', async () => {
    const now = new Date()
    state.users.get('issuer_1')!.inviteIssuerEnabled = true
    state.currentUserId = 'issuer_1'

    // 1) Issuer sets fixed code trial duration to 7 days
    const setTrialRes = await patchInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trialDurationDays: 7 }),
      }),
      routeCtx,
    )
    expect(setTrialRes.status).toBe(200)
    const setTrialJson = (await setTrialRes.json()) as { fixedCode: { code: string; trialDurationHours: number | null } }
    expect(setTrialJson.fixedCode.trialDurationHours).toBe(168)

    // Seed 5 students covering permanent, trial_active (>3d), expiring_soon (<=3d), expired, paid, plus 1 sub-agent + 1 downstream student
    seedUser({ id: 'stu_perm', name: '永久学员', phoneMasked: '138****0001', accessUnlockedAt: null })
    seedUser({ id: 'stu_trial', name: '试用学员', phoneMasked: '138****0002', accessUnlockedAt: null })
    seedUser({ id: 'stu_soon', name: '将到期学员', phoneMasked: '138****0003', accessUnlockedAt: null })
    seedUser({ id: 'stu_exp', name: '已过期学员', phoneMasked: '138****0004', accessUnlockedAt: null })
    seedUser({ id: 'stu_paid', name: '已付费学员', phoneMasked: '138****0005', accessUnlockedAt: null })
    seedUser({ id: 'stu_agent', name: '下级代理甲', phoneMasked: '138****0006', accessUnlockedAt: null })
    seedUser({ id: 'stu_sub_child', name: '二级下线学员', phoneMasked: '138****0007', accessUnlockedAt: null })

    for (const uid of ['stu_perm', 'stu_trial', 'stu_soon', 'stu_exp', 'stu_paid', 'stu_agent']) {
      await redeemPersonalAccessInviteCode({ userId: uid, rawCode: setTrialJson.fixedCode.code })
    }

    // stu_agent becomes enabled sub-agent and invites stu_sub_child
    state.users.get('stu_agent')!.inviteIssuerEnabled = true
    state.users.get('stu_agent')!.inviteIssuerGrantedAt = now
    state.users.get('stu_agent')!.accessExpiresAt = null
    state.currentUserId = 'stu_agent'
    const subCodeRes = await postInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trialDurationHours: 24 }),
      }),
      routeCtx,
    )
    const subCodeJson = (await subCodeRes.json()) as { fixedCode: { code: string } }
    await redeemPersonalAccessInviteCode({ userId: 'stu_sub_child', rawCode: subCodeJson.fixedCode.code })

    // Adjust dates to test every accessStatus bucket cleanly
    state.users.get('stu_perm')!.accessExpiresAt = null
    state.users.get('stu_trial')!.accessExpiresAt = new Date(now.getTime() + 10 * 86_400_000)
    state.users.get('stu_soon')!.accessExpiresAt = new Date(now.getTime() + 2 * 86_400_000)
    state.users.get('stu_exp')!.accessExpiresAt = new Date(now.getTime() - 60_000)
    state.users.get('stu_paid')!.membershipTier = 'creator'
    state.users.get('stu_paid')!.accessExpiresAt = new Date(now.getTime() - 60_000)

    state.currentUserId = 'issuer_1'
    const allRes = await getInvitesCodes(new NextRequest('http://localhost:3000/api/invites/codes?range=month'), routeCtx)
    expect(allRes.status).toBe(200)
    const allJson = (await allRes.json()) as {
      accessSummary: {
        totalStudents: number
        permanentCount: number
        trialActiveCount: number
        expiringSoonCount: number
        expiredCount: number
        paidCount: number
        subAgentCount: number
      }
      items: Array<{
        redeemedByUserId: string
        account: { accessUnlockedAt: string | null; accessExpiresAt: string | null; accessStatus: string }
      }>
    }
    expect(allJson.accessSummary).toEqual({
      totalStudents: 6,
      permanentCount: 2, // stu_perm + stu_agent
      trialActiveCount: 2, // stu_trial + stu_soon
      expiringSoonCount: 1, // stu_soon
      expiredCount: 1, // stu_exp
      paidCount: 1, // stu_paid
      subAgentCount: 1, // stu_agent
    })
    const expItem = allJson.items.find((i) => i.redeemedByUserId === 'stu_exp')!
    expect(expItem.account.accessUnlockedAt).toBeTruthy()
    expect(expItem.account.accessExpiresAt).toBeTruthy()
    expect(expItem.account.accessStatus).toBe('expired')

    // Filtering: accessStatus=trial_active returns BOTH trial_active and expiring_soon
    const trialRes = await getInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes?accessStatus=trial_active'),
      routeCtx,
    )
    const trialJson = (await trialRes.json()) as {
      accessSummary: { totalStudents: number }
      items: Array<{ redeemedByUserId: string }>
    }
    expect(trialJson.accessSummary.totalStudents).toBe(6)
    expect(trialJson.items.map((i) => i.redeemedByUserId).sort()).toEqual(['stu_soon', 'stu_trial'])

    // accessStatus=expiring_soon narrows to <= 3 days
    const soonRes = await getInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes?accessStatus=expiring_soon'),
      routeCtx,
    )
    const soonJson = (await soonRes.json()) as { items: Array<{ redeemedByUserId: string }> }
    expect(soonJson.items.map((i) => i.redeemedByUserId)).toEqual(['stu_soon'])

    // roleFilter=sub_agent & roleFilter=student + search combination
    const agentOnlyRes = await getInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes?roleFilter=sub_agent'),
      routeCtx,
    )
    expect(((await agentOnlyRes.json()) as { items: Array<{ redeemedByUserId: string }> }).items.map((i) => i.redeemedByUserId)).toEqual(['stu_agent'])

    const studentPermRes = await getInvitesCodes(
      new NextRequest('http://localhost:3000/api/invites/codes?accessStatus=permanent&roleFilter=student'),
      routeCtx,
    )
    expect(((await studentPermRes.json()) as { items: Array<{ redeemedByUserId: string }> }).items.map((i) => i.redeemedByUserId)).toEqual(['stu_perm'])

    // Sub-agent overview student row & admin consumption ledger also expose accessStatus
    const ovRes = await getInvitesOverview(new NextRequest('http://localhost:3000/api/invites/overview'), routeCtx)
    const ovJson = (await ovRes.json()) as {
      overview: {
        subAgents: Array<{ students: Array<{ userId: string; accessStatus: string; accessExpiresAt: string | null }> }>
      }
    }
    expect(ovJson.overview.subAgents[0].students[0]).toMatchObject({
      userId: 'stu_sub_child',
      accessStatus: 'expiring_soon',
    })
    expect(ovJson.overview.subAgents[0].students[0].accessExpiresAt).toBeTruthy()

    const ledgerRes = await getAdminConsumptionLedger(
      new NextRequest('http://localhost:8080/api/admin/accounts/consumption-ledger?range=all'),
      routeCtx,
    )
    const ledgerJson = (await ledgerRes.json()) as {
      userLedger: { users: Array<{ userId: string; accessStatus: string }> }
    }
    expect(ledgerJson.userLedger.users.find((u) => u.userId === 'stu_exp')?.accessStatus).toBe('expired')

    // Zero-IDOR check on setInvitedStudentAccessExpiry:
    // 1) issuer_2 cannot mutate issuer_1's student
    await expect(
      setInvitedStudentAccessExpiry({ issuerUserId: 'issuer_2', studentUserId: 'stu_exp', permanent: true }),
    ).rejects.toThrow(/本人直接邀请/)
    // 2) issuer_1 cannot mutate sub-agent's downstream student (not direct attribution!)
    await expect(
      setInvitedStudentAccessExpiry({ issuerUserId: 'issuer_1', studentUserId: 'stu_sub_child', permanent: true }),
    ).rejects.toThrow(/本人直接邀请/)
    // 3) expiresInDays: 0 throws friendly message
    await expect(
      setInvitedStudentAccessExpiry({ issuerUserId: 'issuer_1', studentUserId: 'stu_exp', expiresInDays: 0 }),
    ).rejects.toThrow(/1–3650/)
    // 4) issuer_1 can extend stu_exp and set permanent
    const extended = await setInvitedStudentAccessExpiry({
      issuerUserId: 'issuer_1',
      studentUserId: 'stu_exp',
      expiresInDays: 14,
    })
    expect(extended.accessStatus).toBe('trial_active')
    const madePerm = await setInvitedStudentAccessExpiry({
      issuerUserId: 'issuer_1',
      studentUserId: 'stu_exp',
      permanent: true,
    })
    expect(madePerm.accessStatus).toBe('permanent')
    expect(madePerm.accessExpiresAt).toBeNull()

    // 5) Legacy platformAccessInviteCode direct attribution works too
    seedUser({ id: 'legacy_stu', name: '老码学员', accessUnlockedAt: null })
    state.codes.set('legacy_direct', {
      id: 'legacy_direct',
      code: 'LMLEGDIRECT',
      issuerType: 'whitelisted_issuer',
      issuerUserId: 'issuer_1',
      fixedOwnerUserId: null,
      label: null,
      maxUses: 1,
      usedCount: 1,
      bonusPoints: 0,
      status: 'redeemed',
      redeemedByUserId: 'legacy_stu',
      redeemedAt: now,
      expiresAt: null,
      trialDurationHours: null,
      createdByUserId: 'issuer_1',
      createdAt: now,
      updatedAt: now,
    })
    const legacyExtend = await setInvitedStudentAccessExpiry({
      issuerUserId: 'issuer_1',
      studentUserId: 'legacy_stu',
      expiresInHours: 24,
    })
    expect(legacyExtend.accessStatus).toBe('expiring_soon')
  })
})
