import { NextRequest, NextResponse } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface MockAccessCodeRow {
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

interface MockRedemptionRow {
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

interface MockUserRow {
  id: string
  name?: string | null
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
  inviteIssuerEnabled?: boolean
  inviteIssuerQuota?: number | null
  inviteIssuerBonusPoints?: number
}

const state = vi.hoisted(() => ({
  adminMode: 'super_admin' as 'super_admin' | 'forbidden',
  actorUserId: 'personal_1',
  users: new Map<string, MockUserRow>(),
  accessCodes: new Map<string, MockAccessCodeRow>(),
  redemptions: new Map<string, MockRedemptionRow>(),
  buckets: [] as Record<string, unknown>[],
  balances: new Map<string, number>(),
  phoneLedgers: new Map<string, Record<string, unknown>>(),
  resolvedShareCode: null as { code: string; referrerUserId: string; purpose: string } | null,
  boundReferralCodes: [] as string[],
}))

const prismaMock = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: 'locked' }]),
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string } }) => {
        return where.id ? state.users.get(where.id) ?? null : null
      }),
      findMany: vi.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) => {
        const list = Array.from(state.users.values())
        if (where?.id?.in) {
          const ids = new Set(where.id.in)
          return list.filter((u) => ids.has(u.id))
        }
        return list
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<MockUserRow> }) => {
        const row = state.users.get(where.id)
        if (!row) throw new Error('User not found')
        const updated = { ...row, ...data }
        state.users.set(where.id, updated)
        return updated
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { id?: string; accessUnlockedAt?: Date | null }; data: Partial<MockUserRow> }) => {
        let count = 0
        for (const row of state.users.values()) {
          if (where.id && row.id !== where.id) continue
          if (where.accessUnlockedAt === null && row.accessUnlockedAt !== null) continue
          Object.assign(row, data)
          count += 1
        }
        return { count }
      }),
    },
    platformAccessInviteCode: {
      count: vi.fn(async ({ where }: { where?: { issuerUserId?: string; fixedOwnerUserId?: string | null; redeemedByUserId?: { not?: null } } }) => {
        let list = Array.from(state.accessCodes.values())
        if (where?.issuerUserId !== undefined) list = list.filter((c) => c.issuerUserId === where.issuerUserId)
        if (where?.fixedOwnerUserId === null) list = list.filter((c) => c.fixedOwnerUserId === null)
        if (where?.redeemedByUserId && typeof where.redeemedByUserId === 'object' && where.redeemedByUserId.not === null) {
          list = list.filter((c) => c.redeemedByUserId !== null)
        }
        return list.length
      }),
      findMany: vi.fn(async ({ where }: { where?: { issuerType?: string | { not?: string } } } = {}) => {
        let list = Array.from(state.accessCodes.values())
        if (typeof where?.issuerType === 'string') {
          list = list.filter((r) => r.issuerType === where.issuerType)
        } else if (where?.issuerType && typeof where.issuerType === 'object' && where.issuerType.not) {
          const excluded = where.issuerType.not
          list = list.filter((r) => r.issuerType !== excluded)
        }
        return list
      }),
      findFirst: vi.fn(async ({ where }: { where: { id?: string; issuerUserId?: string | null; fixedOwnerUserId?: string | null; redeemedByUserId?: string | null } }) => {
        for (const row of state.accessCodes.values()) {
          if (where.id && row.id !== where.id) continue
          if (where.issuerUserId !== undefined && row.issuerUserId !== where.issuerUserId) continue
          if (where.fixedOwnerUserId !== undefined && row.fixedOwnerUserId !== where.fixedOwnerUserId) continue
          if (where.redeemedByUserId !== undefined && row.redeemedByUserId !== where.redeemedByUserId) continue
          return row
        }
        return null
      }),
      findUnique: vi.fn(async ({ where }: { where: { id?: string; code?: string; fixedOwnerUserId?: string } }) => {
        for (const row of state.accessCodes.values()) {
          if (where.id && row.id === where.id) return row
          if (where.code && row.code === where.code) return row
          if (where.fixedOwnerUserId && row.fixedOwnerUserId === where.fixedOwnerUserId) return row
        }
        return null
      }),
      create: vi.fn(async ({ data }: { data: Partial<MockAccessCodeRow> & { code: string; createdByUserId: string } }) => {
        if (data.fixedOwnerUserId) {
          for (const existing of state.accessCodes.values()) {
            if (existing.fixedOwnerUserId === data.fixedOwnerUserId) {
              throw Object.assign(new Error('Unique fixedOwnerUserId'), { code: 'P2002' })
            }
          }
        }
        const now = new Date()
        const row: MockAccessCodeRow = {
          id: `pac_${state.accessCodes.size + 1}`,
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
        state.accessCodes.set(row.id, row)
        return row
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<MockAccessCodeRow> }) => {
        const row = state.accessCodes.get(where.id)
        if (!row) throw new Error('Code not found')
        const updated = { ...row, ...data, updatedAt: new Date() }
        state.accessCodes.set(where.id, updated)
        return updated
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
          data: {
            usedCount?: { increment: number }
            status?: string
            redeemedByUserId?: string | null
            redeemedAt?: Date | null
            maxUses?: number
            bonusPoints?: number
            label?: string | null
            expiresAt?: Date | null
          }
        }) => {
          let count = 0
          for (const row of state.accessCodes.values()) {
            if (where.id && row.id !== where.id) continue
            if (where.issuerUserId !== undefined && row.issuerUserId !== where.issuerUserId) continue
            if (where.issuerType !== undefined && row.issuerType !== where.issuerType) continue
            if (where.fixedOwnerUserId === null && row.fixedOwnerUserId !== null) continue
            if (typeof where.fixedOwnerUserId === 'string' && row.fixedOwnerUserId !== where.fixedOwnerUserId) continue
            if (typeof where.status === 'string' && row.status !== where.status) continue
            if (where.status && typeof where.status === 'object' && where.status.not && row.status === where.status.not) continue
            if (where.redeemedByUserId === null && row.redeemedByUserId !== null) continue
            if (where.usedCount?.lt !== undefined && row.usedCount >= where.usedCount.lt) continue
            if (where.OR) {
              const ok = where.OR.some((cond) => {
                if (cond.expiresAt === null) return row.expiresAt === null
                if (cond.expiresAt?.gt) return Boolean(row.expiresAt && row.expiresAt.getTime() > cond.expiresAt.gt.getTime())
                return false
              })
              if (!ok) continue
            }
            if (data.usedCount?.increment) {
              row.usedCount += data.usedCount.increment
            }
            if (data.status !== undefined) row.status = data.status
            if (data.redeemedByUserId !== undefined) row.redeemedByUserId = data.redeemedByUserId
            if (data.redeemedAt !== undefined) row.redeemedAt = data.redeemedAt
            if (data.maxUses !== undefined) row.maxUses = data.maxUses
            if (data.bonusPoints !== undefined) row.bonusPoints = data.bonusPoints
            if (data.label !== undefined) row.label = data.label
            if (data.expiresAt !== undefined) row.expiresAt = data.expiresAt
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
      findMany: vi.fn(async ({ where }: { where?: { codeId?: { in?: string[] } } } = {}) => {
        let list = Array.from(state.redemptions.values())
        if (where?.codeId?.in) {
          const set = new Set(where.codeId.in)
          list = list.filter((r) => set.has(r.codeId))
        }
        return list
      }),
      create: vi.fn(async ({ data }: { data: Omit<MockRedemptionRow, 'id'> }) => {
        for (const existing of state.redemptions.values()) {
          if (existing.redeemedByUserId === data.redeemedByUserId) {
            throw Object.assign(new Error('Unique redeemedByUserId'), { code: 'P2002' })
          }
        }
        const row: MockRedemptionRow = {
          id: `red_${state.redemptions.size + 1}`,
          ...data,
        }
        state.redemptions.set(row.id, row)
        return row
      }),
    },
    creditGrantBucket: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.buckets.push(data)
        return { id: `bucket_${state.buckets.length}`, ...data }
      }),
    },
    userBalance: {
      upsert: vi.fn(async ({ where, create }: { where: { userId: string }; create: { balance: number } }) => {
        if (!state.balances.has(where.userId)) {
          state.balances.set(where.userId, create.balance)
        }
        return { userId: where.userId, balance: state.balances.get(where.userId) }
      }),
    },
    balanceTransaction: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data),
    },
    phoneEligibilityLedger: {
      findUnique: vi.fn(async ({ where }: { where: { phoneHash: string } }) => state.phoneLedgers.get(where.phoneHash) ?? null),
      upsert: vi.fn(async ({ where, create, update }: { where: { phoneHash: string }; create: Record<string, unknown>; update: Record<string, unknown> }) => {
        const existing = state.phoneLedgers.get(where.phoneHash)
        const next = existing ? { ...existing, ...update } : { ...create }
        state.phoneLedgers.set(where.phoneHash, next)
        return next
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

vi.mock('@/lib/prisma', () => prismaMock)
vi.mock('@/lib/rate-limit', () => ({
  AUTH_LOGIN_LIMIT: { maxRequests: 30, windowSec: 60 },
  checkRateLimit: vi.fn(async () => ({ limited: false })),
  getClientIp: () => '127.0.0.1',
}))
vi.mock('@/lib/api-auth', () => ({
  isErrorResponse: (val: unknown) => val instanceof NextResponse,
  requireSuperAdminAuth: vi.fn(async () => {
    if (state.adminMode === 'forbidden') {
      return NextResponse.json({ error: { code: 'FORBIDDEN', message: 'Forbidden' } }, { status: 403 })
    }
    return {
      session: {
        user: {
          id: 'super_admin_1',
          actorId: 'super_admin_1',
          role: 'super_admin',
        },
      },
    }
  }),
  requireUserAuth: vi.fn(async () => ({
    session: {
      user: {
        id: state.actorUserId,
        actorId: state.actorUserId,
        role: 'personal',
        accountLayer: 'personal_user',
      },
    },
  })),
}))
vi.mock('@/lib/distribution/codes', () => ({
  resolveActiveReferralCode: vi.fn(async (code: string) => {
    if (state.resolvedShareCode && state.resolvedShareCode.code === code) {
      return state.resolvedShareCode
    }
    return null
  }),
}))
vi.mock('@/lib/distribution/attribution', () => ({
  bindOrOverrideAttributionBeforePayment: vi.fn(async ({ rawCode }: { rawCode: string }) => {
    state.boundReferralCodes.push(rawCode)
  }),
}))

import { GET as getAdminAccessCodes, POST as postAdminAccessCode, PATCH as patchAdminAccessCode } from '@/app/api/admin/access-codes/route'
import { POST as postUnlockAccess } from '@/app/api/auth/unlock-access/route'
import {
  ensureFixedInviteCodeForIssuer,
  isPersonalAccessUnlocked,
  previewUniqueAccessInviteCode,
  redeemPersonalAccessInviteCode,
  resolveInvitedStudentAccessStatus,
  updateIssuerFixedInviteCode,
} from '@/lib/auth/personal-access-gate'
import { decryptPhone, resolveAdminPhone, tryEncryptPhone } from '@/lib/auth/personal-signup'

const routeCtx = { params: Promise.resolve({}) }

describe('Personal ¥980 access gate unlock API & :8080 admin access-codes API', () => {
  beforeEach(() => {
    state.adminMode = 'super_admin'
    state.actorUserId = 'personal_1'
    state.users.clear()
    state.accessCodes.clear()
    state.redemptions.clear()
    state.buckets = []
    state.balances.clear()
    state.phoneLedgers.clear()
    state.resolvedShareCode = null
    state.boundReferralCodes = []

    state.users.set('personal_1', {
      id: 'personal_1',
      role: 'personal',
      accountLayer: 'personal_user',
      billingOrigin: 'self_serve',
      parentAccountId: null,
      phoneHash: 'hash_personal_1',
      phoneMasked: '138****1111',
      inviteCode: 'MOWN1234',
      membershipTier: 'free',
      accessUnlockedAt: null,
      accessInviteCode: null,
      ahaOfferExpiresAt: null,
      status: 'active',
    })
  })

  it('never locks B2B team_admin, team_member, platform_admin, or paid personal subscribers', () => {
    expect(isPersonalAccessUnlocked({ role: 'super_admin', accessUnlockedAt: null })).toBe(true)
    expect(isPersonalAccessUnlocked({ role: 'admin', accountLayer: 'team_admin', billingOrigin: 'b2b_managed', accessUnlockedAt: null })).toBe(true)
    expect(isPersonalAccessUnlocked({ role: 'writer', accountLayer: 'team_member', parentAccountId: 'mgr_1', accessUnlockedAt: null })).toBe(true)
    expect(isPersonalAccessUnlocked({ role: 'personal', accountLayer: 'personal_user', membershipTier: 'creator', accessUnlockedAt: null })).toBe(true)
    expect(isPersonalAccessUnlocked({ role: 'personal', accountLayer: 'personal_user', membershipTier: 'free', accessUnlockedAt: null })).toBe(false)
    expect(isPersonalAccessUnlocked({ role: 'personal', accountLayer: 'personal_user', membershipTier: 'free', accessUnlockedAt: new Date() })).toBe(true)
  })

  it('guards /api/admin/access-codes to super_admin and supports create, list, disable & redeem lifecycle', async () => {
    state.adminMode = 'forbidden'
    const denied = await getAdminAccessCodes(new NextRequest('http://localhost:8080/api/admin/access-codes'), routeCtx)
    expect(denied.status).toBe(403)

    state.adminMode = 'super_admin'
    // 1) Create a 1-use custom code
    const createRes = await postAdminAccessCode(
      new NextRequest('http://localhost:8080/api/admin/access-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: 'VIP980TEST',
          label: '限量单次内测码',
          maxUses: 1,
          bonusPoints: 300,
        }),
      }),
      routeCtx,
    )
    expect(createRes.status).toBe(201)
    const createJson = (await createRes.json()) as { code: { id: string; code: string } }
    expect(createJson.code.code).toBe('VIP980TEST')

    // 2) Create an auto-generated LM... code
    const autoRes = await postAdminAccessCode(
      new NextRequest('http://localhost:8080/api/admin/access-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: '自动生成批次', maxUses: 20 }),
      }),
      routeCtx,
    )
    expect(autoRes.status).toBe(201)
    const autoJson = (await autoRes.json()) as { code: { id: string; code: string } }
    expect(autoJson.code.code).toMatch(/^LM[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/)

    // 3) Disable the auto code, verify locked user gets 409 ACCESS_INVITE_DISABLED
    const disableRes = await patchAdminAccessCode(
      new NextRequest('http://localhost:8080/api/admin/access-codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: autoJson.code.id, status: 'disabled' }),
      }),
      routeCtx,
    )
    expect(disableRes.status).toBe(200)

    const disabledAttempt = await postUnlockAccess(
      new NextRequest('http://localhost:3000/api/auth/unlock-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: autoJson.code.code }),
      }),
      routeCtx,
    )
    expect(disabledAttempt.status).toBe(409)

    // 4) Redeem VIP980TEST as personal_1 -> 200 unlocked + 300 pts
    const unlockOk = await postUnlockAccess(
      new NextRequest('http://localhost:3000/api/auth/unlock-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'vip980test' }),
      }),
      routeCtx,
    )
    expect(unlockOk.status).toBe(200)
    const unlockJson = (await unlockOk.json()) as {
      accessUnlocked: boolean
      unlockedByCode: string
      trialPointsGranted: number
    }
    expect(unlockJson.accessUnlocked).toBe(true)
    expect(unlockJson.unlockedByCode).toBe('VIP980TEST')
    expect(unlockJson.trialPointsGranted).toBe(300)

    // 5) Second user trying to use the exhausted 1-use VIP980TEST gets 409 ACCESS_INVITE_EXHAUSTED
    state.users.set('personal_2', {
      ...state.users.get('personal_1')!,
      id: 'personal_2',
      phoneHash: 'hash_personal_2',
      accessUnlockedAt: null,
      accessInviteCode: null,
    })
    state.actorUserId = 'personal_2'
    const exhaustedAttempt = await postUnlockAccess(
      new NextRequest('http://localhost:3000/api/auth/unlock-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'VIP980TEST' }),
      }),
      routeCtx,
    )
    expect(exhaustedAttempt.status).toBe(409)
  })

  it('rejects ordinary M-prefix user share codes, team codes, and self-issued whitelisted codes while accepting whitelisted unique codes', async () => {
    // 1) Ordinary M-prefix share code MUST NOT bypass ¥980 access gate
    state.resolvedShareCode = { code: 'MFRIEND99', referrerUserId: 'referrer_99', purpose: 'USER_SHARE' }
    const ordinaryShareAttempt = await postUnlockAccess(
      new NextRequest('http://localhost:3000/api/auth/unlock-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'MFRIEND99' }),
      }),
      routeCtx,
    )
    expect(ordinaryShareAttempt.status).toBe(400)

    // 2) Team invite code T... rejected with helpful 400
    const teamAttempt = await postUnlockAccess(
      new NextRequest('http://localhost:3000/api/auth/unlock-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'TABC1234' }),
      }),
      routeCtx,
    )
    expect(teamAttempt.status).toBe(400)

    // 3) Self-issued whitelisted unique code rejected with 409 SELF_INVITE_FORBIDDEN
    state.accessCodes.set('pac_self', {
      id: 'pac_self',
      code: 'LMSELF0001',
      issuerType: 'whitelisted_issuer',
      issuerUserId: 'personal_1',
      fixedOwnerUserId: null,
      label: '自发测试',
      maxUses: 1,
      usedCount: 0,
      bonusPoints: 300,
      status: 'active',
      redeemedByUserId: null,
      redeemedAt: null,
      expiresAt: null,
      createdByUserId: 'personal_1',
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const selfAttempt = await postUnlockAccess(
      new NextRequest('http://localhost:3000/api/auth/unlock-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'LMSELF0001' }),
      }),
      routeCtx,
    )
    expect(selfAttempt.status).toBe(409)

    // 4) Valid whitelisted issuer unique code unlocks, locks redeemedByUserId, and grants trial points
    state.accessCodes.set('pac_wl', {
      id: 'pac_wl',
      code: 'LMTEACH001',
      issuerType: 'whitelisted_issuer',
      issuerUserId: 'teacher_1',
      fixedOwnerUserId: null,
      label: '第12期-学员1',
      maxUses: 1,
      usedCount: 0,
      bonusPoints: 300,
      status: 'active',
      redeemedByUserId: null,
      redeemedAt: null,
      expiresAt: null,
      createdByUserId: 'teacher_1',
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const ok = await postUnlockAccess(
      new NextRequest('http://localhost:3000/api/auth/unlock-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'LMTEACH001' }),
      }),
      routeCtx,
    )
    expect(ok.status).toBe(200)
    const okJson = (await ok.json()) as { codeSource: string; trialPointsGranted: number }
    expect(okJson.codeSource).toBe('whitelisted_issuer')
    expect(okJson.trialPointsGranted).toBe(300)
    expect(state.accessCodes.get('pac_wl')?.status).toBe('redeemed')
    expect(state.accessCodes.get('pac_wl')?.redeemedByUserId).toBe('personal_1')
  })

  it('partitions /api/admin/access-codes list into platformCodes and whitelistedCodes without duplicates', async () => {
    state.accessCodes.set('pac_adm', {
      id: 'pac_adm',
      code: 'LMADMIN01',
      issuerType: 'platform',
      issuerUserId: null,
      fixedOwnerUserId: null,
      label: '官方码',
      maxUses: 10,
      usedCount: 2,
      bonusPoints: 300,
      status: 'active',
      redeemedByUserId: null,
      redeemedAt: null,
      expiresAt: null,
      createdByUserId: 'super_admin_1',
      createdAt: new Date('2026-12-05T10:00:00Z'),
      updatedAt: new Date('2026-12-05T10:00:00Z'),
    })
    state.accessCodes.set('pac_wl_1', {
      id: 'pac_wl_1',
      code: 'LMWL00001',
      issuerType: 'whitelisted_issuer',
      issuerUserId: 'teacher_1',
      fixedOwnerUserId: null,
      label: '开白学员1',
      maxUses: 1,
      usedCount: 1,
      bonusPoints: 0,
      status: 'redeemed',
      redeemedByUserId: 'personal_1',
      redeemedAt: new Date('2026-12-05T11:00:00Z'),
      expiresAt: null,
      createdByUserId: 'teacher_1',
      createdAt: new Date('2026-12-05T10:30:00Z'),
      updatedAt: new Date('2026-12-05T11:00:00Z'),
    })

    const res = await getAdminAccessCodes(new NextRequest('http://localhost:8080/api/admin/access-codes'), routeCtx)
    expect(res.status).toBe(200)
    const json = (await res.json()) as {
      summary: { totalCodes: number; activeCodes: number; redeemedCodes: number; totalRedemptions: number }
      platformSummary: { totalCodes: number; activeCodes: number; redeemedCodes: number; totalRedemptions: number }
      whitelistedSummary: { totalCodes: number; activeCodes: number; redeemedCodes: number; totalRedemptions: number }
      platformCodes: Array<{ code: string; issuerType: string }>
      whitelistedCodes: Array<{ code: string; issuerType: string }>
      codes: Array<{ code: string }>
    }

    expect(json.platformCodes.map((c) => c.code)).toEqual(['LMADMIN01'])
    expect(json.whitelistedCodes.map((c) => c.code)).toEqual(['LMWL00001'])
    expect(json.codes).toHaveLength(2)
    expect(json.platformSummary).toEqual({
      totalCodes: 1,
      activeCodes: 1,
      redeemedCodes: 0,
      totalRedemptions: 2,
    })
    expect(json.whitelistedSummary).toEqual({
      totalCodes: 1,
      activeCodes: 0,
      redeemedCodes: 1,
      totalRedemptions: 1,
    })
    expect(json.summary).toEqual({
      totalCodes: 2,
      activeCodes: 1,
      redeemedCodes: 1,
      totalRedemptions: 3,
    })
  })

  it('encrypts/decrypts full 11-digit phones for admin views and falls back to phoneMasked for legacy accounts', async () => {
    const prevSecret = process.env.NEXTAUTH_SECRET
    process.env.NEXTAUTH_SECRET = 'test_admin_phone_secret_1234567890'
    try {
      const cipher = tryEncryptPhone('13912345678')
      expect(cipher).toBeTruthy()
      expect(decryptPhone(cipher)).toBe('13912345678')
      expect(resolveAdminPhone({ phoneEncrypted: cipher, phoneMasked: '139****5678' })).toBe('13912345678')
      expect(resolveAdminPhone({ phoneEncrypted: null, phoneMasked: '138****1111' })).toBe('138****1111')

      state.users.set('teacher_1', {
        id: 'teacher_1',
        name: '王老师',
        role: 'personal',
        accountLayer: 'personal_user',
        billingOrigin: 'self_serve',
        parentAccountId: null,
        phoneHash: 'hash_teacher_1',
        phoneMasked: '139****5678',
        phoneEncrypted: cipher,
        inviteCode: null,
        membershipTier: 'free',
        accessUnlockedAt: new Date(),
        accessInviteCode: null,
        ahaOfferExpiresAt: null,
        status: 'active',
      })
      state.accessCodes.set('pac_wl_unmasked', {
        id: 'pac_wl_unmasked',
        code: 'LMWL99999',
        issuerType: 'whitelisted_issuer',
        issuerUserId: 'teacher_1',
        fixedOwnerUserId: null,
        label: '批次A',
        maxUses: 1,
        usedCount: 1,
        bonusPoints: 0,
        status: 'redeemed',
        redeemedByUserId: 'personal_1',
        redeemedAt: new Date('2026-12-05T11:30:00Z'),
        expiresAt: null,
        createdByUserId: 'teacher_1',
        createdAt: new Date('2026-12-05T11:00:00Z'),
        updatedAt: new Date('2026-12-05T11:30:00Z'),
      })

      const res = await getAdminAccessCodes(new NextRequest('http://localhost:8080/api/admin/access-codes'), routeCtx)
      expect(res.status).toBe(200)
      const json = (await res.json()) as {
        whitelistedCodes: Array<{
          code: string
          issuerPhoneMasked: string | null
          redeemedByPhoneMasked: string | null
        }>
      }
      expect(json.whitelistedCodes[0]).toMatchObject({
        code: 'LMWL99999',
        issuerPhoneMasked: '13912345678',
        redeemedByPhoneMasked: '138****1111',
      })
    } finally {
      if (prevSecret === undefined) delete process.env.NEXTAUTH_SECRET
      else process.env.NEXTAUTH_SECRET = prevSecret
    }
  })

  it('supports fixed reusable code multi-user redemption, PlatformAccessInviteRedemption attribution, expiry validation, and admin edits after usedCount > 0', async () => {
    state.users.set('issuer_fixed', {
      id: 'issuer_fixed',
      name: '张老师',
      role: 'personal',
      accountLayer: 'personal_user',
      billingOrigin: 'self_serve',
      parentAccountId: null,
      phoneHash: 'hash_issuer_fixed',
      phoneMasked: '139****0000',
      inviteCode: null,
      membershipTier: 'free',
      accessUnlockedAt: new Date(),
      accessInviteCode: null,
      ahaOfferExpiresAt: null,
      status: 'active',
      inviteIssuerEnabled: true,
      inviteIssuerQuota: 5,
      inviteIssuerBonusPoints: 200,
    })

    // Seed 2 legacy redeemed codes + 1 active unused legacy code
    state.accessCodes.set('legacy_used_1', {
      id: 'legacy_used_1',
      code: 'LMOLDUSED1',
      issuerType: 'whitelisted_issuer',
      issuerUserId: 'issuer_fixed',
      fixedOwnerUserId: null,
      label: '历史已用1',
      maxUses: 1,
      usedCount: 1,
      bonusPoints: 0,
      status: 'redeemed',
      redeemedByUserId: 'old_stu_1',
      redeemedAt: new Date('2026-12-01T00:00:00Z'),
      expiresAt: null,
      createdByUserId: 'issuer_fixed',
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-01T00:00:00Z'),
    })
    state.accessCodes.set('legacy_used_2', {
      id: 'legacy_used_2',
      code: 'LMOLDUSED2',
      issuerType: 'whitelisted_issuer',
      issuerUserId: 'issuer_fixed',
      fixedOwnerUserId: null,
      label: '历史已用2',
      maxUses: 1,
      usedCount: 1,
      bonusPoints: 0,
      status: 'redeemed',
      redeemedByUserId: 'old_stu_2',
      redeemedAt: new Date('2026-12-01T00:00:00Z'),
      expiresAt: null,
      createdByUserId: 'issuer_fixed',
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-01T00:00:00Z'),
    })
    state.accessCodes.set('legacy_unused_1', {
      id: 'legacy_unused_1',
      code: 'LMOLDWAIT1',
      issuerType: 'whitelisted_issuer',
      issuerUserId: 'issuer_fixed',
      fixedOwnerUserId: null,
      label: '历史未用',
      maxUses: 1,
      usedCount: 0,
      bonusPoints: 0,
      status: 'active',
      redeemedByUserId: null,
      redeemedAt: null,
      expiresAt: null,
      createdByUserId: 'issuer_fixed',
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-01T00:00:00Z'),
    })

    // Ensuring fixed code disables unused legacy code and subtracts legacyRedeemedCount (5 - 2 = 3)
    const fixed = await ensureFixedInviteCodeForIssuer({ issuerUserId: 'issuer_fixed' })
    expect(fixed.fixedOwnerUserId).toBe('issuer_fixed')
    expect(fixed.maxUses).toBe(3)
    expect(fixed.bonusPoints).toBe(200)
    expect(state.accessCodes.get('legacy_unused_1')?.status).toBe('disabled')

    // Multi-user redemption on the same fixed code
    state.users.set('personal_2', {
      ...state.users.get('personal_1')!,
      id: 'personal_2',
      phoneHash: 'hash_personal_2',
      accessUnlockedAt: null,
      accessInviteCode: null,
    })

    const r1 = await redeemPersonalAccessInviteCode({ userId: 'personal_1', rawCode: fixed.code })
    const r2 = await redeemPersonalAccessInviteCode({ userId: 'personal_2', rawCode: fixed.code })
    expect(r1.accessUnlocked).toBe(true)
    expect(r1.trialPointsGranted).toBe(200)
    expect(r2.accessUnlocked).toBe(true)
    expect(r2.trialPointsGranted).toBe(200)
    expect(state.redemptions.size).toBe(2)

    const fixedRow = state.accessCodes.get(fixed.id)!
    expect(fixedRow.usedCount).toBe(2)
    expect(fixedRow.status).toBe('active')
    expect(fixedRow.redeemedByUserId).toBeNull()

    // Issuer self-service expiry update + pause/resume validation
    await expect(
      updateIssuerFixedInviteCode({ issuerUserId: 'issuer_fixed', expiresInHours: 0 }),
    ).rejects.toThrow()
    await expect(
      updateIssuerFixedInviteCode({ issuerUserId: 'issuer_fixed', expiresAt: '2020-01-01T00:00:00Z' }),
    ).rejects.toThrow()

    const paused = await updateIssuerFixedInviteCode({ issuerUserId: 'issuer_fixed', status: 'disabled', expiresInHours: 24 })
    expect(paused.status).toBe('disabled')
    expect((await previewUniqueAccessInviteCode(fixed.code)).valid).toBe(false)

    const resumed = await updateIssuerFixedInviteCode({ issuerUserId: 'issuer_fixed', status: 'active', expiresAt: null })
    expect(resumed.status).toBe('active')
    expect(resumed.expiresAt).toBeNull()
    expect((await previewUniqueAccessInviteCode(fixed.code)).valid).toBe(true)

    // Admin PATCH can update fixed code status/maxUses/bonusPoints even when usedCount > 0, while blocking legacy redeemed single-use
    const adminEditRes = await patchAdminAccessCode(
      new NextRequest('http://localhost:8080/api/admin/access-codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: fixed.id,
          status: 'disabled',
          maxUses: 10,
          bonusPoints: 500,
          label: '训练营固定码',
        }),
      }),
      routeCtx,
    )
    expect(adminEditRes.status).toBe(200)
    const adminEditJson = (await adminEditRes.json()) as {
      code: { status: string; maxUses: number; bonusPoints: number; label: string; fixedOwnerUserId: string }
    }
    expect(adminEditJson.code).toMatchObject({
      status: 'disabled',
      maxUses: 10,
      bonusPoints: 500,
      label: '训练营固定码',
      fixedOwnerUserId: 'issuer_fixed',
    })

    const legacyBlockedRes = await patchAdminAccessCode(
      new NextRequest('http://localhost:8080/api/admin/access-codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'legacy_used_1', status: 'active' }),
      }),
      routeCtx,
    )
    expect(legacyBlockedRes.status).toBe(409)

    // Admin GET list reflects fixedOwnerUserId + accurate redeemedCount
    const listRes = await getAdminAccessCodes(new NextRequest('http://localhost:8080/api/admin/access-codes'), routeCtx)
    const listJson = (await listRes.json()) as {
      whitelistedCodes: Array<{ id: string; fixedOwnerUserId: string | null; redeemedCount: number }>
    }
    const fixedListed = listJson.whitelistedCodes.find((c) => c.id === fixed.id)
    expect(fixedListed?.fixedOwnerUserId).toBe('issuer_fixed')
    expect(fixedListed?.redeemedCount).toBe(2)
  })

  it('enforces per-code trialDurationHours, accessExpiresAt gate & ACCESS_TRIAL_EXPIRED, resolveInvitedStudentAccessStatus, and admin student expiry overrides', async () => {
    const now = new Date('2026-12-09T12:00:00.000Z')
    expect(
      resolveInvitedStudentAccessStatus({ membershipTier: 'creator', accessUnlockedAt: null, accessExpiresAt: new Date(now.getTime() - 1000) }, now),
    ).toBe('paid')
    expect(
      resolveInvitedStudentAccessStatus({ membershipTier: 'free', accessUnlockedAt: null, accessExpiresAt: null }, now),
    ).toBe('locked')
    expect(
      resolveInvitedStudentAccessStatus({ membershipTier: 'free', accessUnlockedAt: now, accessExpiresAt: null }, now),
    ).toBe('permanent')
    expect(
      resolveInvitedStudentAccessStatus({ membershipTier: 'free', accessUnlockedAt: now, accessExpiresAt: new Date(now.getTime() - 1) }, now),
    ).toBe('expired')
    expect(
      resolveInvitedStudentAccessStatus({ membershipTier: 'free', accessUnlockedAt: now, accessExpiresAt: 'invalid-date' }, now),
    ).toBe('expired')
    expect(
      resolveInvitedStudentAccessStatus({ membershipTier: 'free', accessUnlockedAt: now, accessExpiresAt: new Date(now.getTime() + 2 * 86_400_000) }, now),
    ).toBe('expiring_soon')
    expect(
      resolveInvitedStudentAccessStatus({ membershipTier: 'free', accessUnlockedAt: now, accessExpiresAt: new Date(now.getTime() + 5 * 86_400_000) }, now),
    ).toBe('trial_active')

    // isPersonalAccessUnlocked respects accessExpiresAt for free personal_user, while paid/team bypass
    expect(
      isPersonalAccessUnlocked({ role: 'personal', accountLayer: 'personal_user', membershipTier: 'free', accessUnlockedAt: now, accessExpiresAt: new Date(now.getTime() - 1000) }, now),
    ).toBe(false)
    expect(
      isPersonalAccessUnlocked({ role: 'personal', accountLayer: 'personal_user', membershipTier: 'free', accessUnlockedAt: now, accessExpiresAt: 'bad-date' }, now),
    ).toBe(false)
    expect(
      isPersonalAccessUnlocked({ role: 'personal', accountLayer: 'personal_user', membershipTier: 'free', accessUnlockedAt: now, accessExpiresAt: new Date(now.getTime() + 1000) }, now),
    ).toBe(true)
    expect(
      isPersonalAccessUnlocked({ role: 'personal', accountLayer: 'personal_user', membershipTier: 'pro', accessUnlockedAt: now, accessExpiresAt: new Date(now.getTime() - 1000) }, now),
    ).toBe(true)
    expect(
      isPersonalAccessUnlocked({ role: 'admin', accountLayer: 'team_admin', accessUnlockedAt: now, accessExpiresAt: new Date(now.getTime() - 1000) }, now),
    ).toBe(true)

    // Invalid trialDurationHours / trialDurationDays rejected
    const badTrialRes = await postAdminAccessCode(
      new NextRequest('http://localhost:8080/api/admin/access-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'BADTRIAL1', trialDurationHours: 0 }),
      }),
      routeCtx,
    )
    expect(badTrialRes.status).toBe(400)

    // Create 24h trial code + backup permanent code
    const createTrialRes = await postAdminAccessCode(
      new NextRequest('http://localhost:8080/api/admin/access-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'TRIAL24H', label: '24小时体验码', maxUses: 10, bonusPoints: 100, trialDurationHours: 24 }),
      }),
      routeCtx,
    )
    expect(createTrialRes.status).toBe(201)
    const trialCodeJson = (await createTrialRes.json()) as { code: { id: string; code: string; trialDurationHours: number | null } }
    expect(trialCodeJson.code.trialDurationHours).toBe(24)

    await postAdminAccessCode(
      new NextRequest('http://localhost:8080/api/admin/access-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'BACKUPPERM', maxUses: 10, trialDurationDays: 0 }),
      }),
      routeCtx,
    )

    // Preview reports trialDurationHours
    const previewTrial = await previewUniqueAccessInviteCode('TRIAL24H')
    expect(previewTrial.valid).toBe(true)
    expect(previewTrial.trialDurationHours).toBe(24)

    // Redeem sets User.accessExpiresAt and PlatformAccessInviteRedemption.expiresAt
    const beforeMs = Date.now()
    const unlockRes = await postUnlockAccess(
      new NextRequest('http://localhost:3000/api/auth/unlock-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'TRIAL24H' }),
      }),
      routeCtx,
    )
    expect(unlockRes.status).toBe(200)
    const unlockJson = (await unlockRes.json()) as {
      accessUnlocked: boolean
      accessExpiresAt: string | null
      trialDurationHours: number | null
    }
    expect(unlockJson.accessUnlocked).toBe(true)
    expect(unlockJson.trialDurationHours).toBe(24)
    expect(unlockJson.accessExpiresAt).toBeTruthy()

    const redeemedUser = state.users.get('personal_1')!
    expect(redeemedUser.accessExpiresAt).toBeInstanceOf(Date)
    const expMs = redeemedUser.accessExpiresAt!.getTime()
    expect(expMs).toBeGreaterThanOrEqual(beforeMs + 23.9 * 3600_000)
    expect(expMs).toBeLessThanOrEqual(Date.now() + 24.1 * 3600_000)

    const redemptionRec = Array.from(state.redemptions.values()).find((r) => r.redeemedByUserId === 'personal_1')
    expect(redemptionRec?.expiresAt?.getTime()).toBe(expMs)

    // Simulate trial expiry: cannot unlock again with another invite code -> 409 ACCESS_TRIAL_EXPIRED
    redeemedUser.accessExpiresAt = new Date(Date.now() - 60_000)
    expect(isPersonalAccessUnlocked(redeemedUser)).toBe(false)
    const reUnlockExpired = await postUnlockAccess(
      new NextRequest('http://localhost:3000/api/auth/unlock-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'BACKUPPERM' }),
      }),
      routeCtx,
    )
    expect(reUnlockExpired.status).toBe(409)
    const errPayload = (await reUnlockExpired.json()) as {
      code?: string
      message?: string
      error?: { code?: string; details?: { code?: string } }
    }
    expect(errPayload.code).toBe('ACCESS_TRIAL_EXPIRED')
    expect(errPayload.error?.details?.code).toBe('ACCESS_TRIAL_EXPIRED')
    expect(errPayload.message).toContain('试用权限已到期')

    // Admin extends student by 7 days via PATCH /api/admin/access-codes
    const adminExtendRes = await patchAdminAccessCode(
      new NextRequest('http://localhost:8080/api/admin/access-codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentUserId: 'personal_1', expiresInDays: 7 }),
      }),
      routeCtx,
    )
    expect(adminExtendRes.status).toBe(200)
    const adminExtendJson = (await adminExtendRes.json()) as {
      student: { studentUserId: string; accessStatus: string; accessExpiresAt: string | null }
    }
    expect(adminExtendJson.student.studentUserId).toBe('personal_1')
    expect(adminExtendJson.student.accessStatus).toBe('trial_active')
    expect(isPersonalAccessUnlocked(state.users.get('personal_1')!)).toBe(true)

    // Admin sets student permanent -> accessExpiresAt becomes null
    const adminPermRes = await patchAdminAccessCode(
      new NextRequest('http://localhost:8080/api/admin/access-codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentUserId: 'personal_1', permanent: true }),
      }),
      routeCtx,
    )
    expect(adminPermRes.status).toBe(200)
    const adminPermJson = (await adminPermRes.json()) as {
      student: { accessStatus: string; accessExpiresAt: string | null }
    }
    expect(adminPermJson.student.accessStatus).toBe('permanent')
    expect(adminPermJson.student.accessExpiresAt).toBeNull()
    expect(state.users.get('personal_1')?.accessExpiresAt).toBeNull()

    // Admin sets expire_now -> immediately expired & locked
    const adminExpireNowRes = await patchAdminAccessCode(
      new NextRequest('http://localhost:8080/api/admin/access-codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentUserId: 'personal_1', action: 'expire_now' }),
      }),
      routeCtx,
    )
    expect(adminExpireNowRes.status).toBe(200)
    const adminExpireNowJson = (await adminExpireNowRes.json()) as {
      student: { accessStatus: string; accessExpiresAt: string | null }
    }
    expect(adminExpireNowJson.student.accessStatus).toBe('expired')
    expect(isPersonalAccessUnlocked(state.users.get('personal_1')!)).toBe(false)

    // Non-personal target rejected with 400
    state.users.set('b2b_admin_1', {
      id: 'b2b_admin_1',
      role: 'admin',
      accountLayer: 'team_admin',
      billingOrigin: 'b2b_managed',
      parentAccountId: 'super_admin_1',
      phoneHash: null,
      phoneMasked: null,
      inviteCode: null,
      membershipTier: 'free',
      accessUnlockedAt: null,
      accessExpiresAt: null,
      accessInviteCode: null,
      ahaOfferExpiresAt: null,
      status: 'active',
    })
    const nonPersonalRes = await patchAdminAccessCode(
      new NextRequest('http://localhost:8080/api/admin/access-codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentUserId: 'b2b_admin_1', permanent: true }),
      }),
      routeCtx,
    )
    expect(nonPersonalRes.status).toBe(400)

    // Admin updates code trialDurationDays -> 720h
    const patchCodeTrialRes = await patchAdminAccessCode(
      new NextRequest('http://localhost:8080/api/admin/access-codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: trialCodeJson.code.id, trialDurationDays: 30 }),
      }),
      routeCtx,
    )
    expect(patchCodeTrialRes.status).toBe(200)
    const patchCodeTrialJson = (await patchCodeTrialRes.json()) as { code: { trialDurationHours: number | null } }
    expect(patchCodeTrialJson.code.trialDurationHours).toBe(720)

    // GET /api/admin/access-codes exposes redeemedByAccessExpiresAt / redeemedByAccessStatus / redeemedByMembershipTier
    state.accessCodes.set('pac_single_redeemed', {
      id: 'pac_single_redeemed',
      code: 'LMSINGLE1',
      issuerType: 'platform',
      issuerUserId: null,
      fixedOwnerUserId: null,
      label: '单码测试',
      maxUses: 1,
      usedCount: 1,
      bonusPoints: 0,
      status: 'redeemed',
      redeemedByUserId: 'personal_1',
      redeemedAt: new Date('2026-12-08T00:00:00Z'),
      expiresAt: null,
      trialDurationHours: 24,
      createdByUserId: 'super_admin_1',
      createdAt: new Date('2026-12-08T00:00:00Z'),
      updatedAt: new Date('2026-12-08T00:00:00Z'),
    })
    const listAdminRes = await getAdminAccessCodes(
      new NextRequest('http://localhost:8080/api/admin/access-codes'),
      routeCtx,
    )
    expect(listAdminRes.status).toBe(200)
    const listAdminJson = (await listAdminRes.json()) as {
      platformCodes: Array<{
        code: string
        redeemedByUserId: string | null
        redeemedByAccessStatus: string | null
        redeemedByAccessExpiresAt: string | null
        redeemedByMembershipTier: string | null
      }>
    }
    const singleRow = listAdminJson.platformCodes.find((c) => c.code === 'LMSINGLE1')!
    expect(singleRow).toMatchObject({
      redeemedByUserId: 'personal_1',
      redeemedByAccessStatus: 'expired',
      redeemedByMembershipTier: 'free',
    })
    expect(singleRow.redeemedByAccessExpiresAt).toBeTruthy()
  })
})
