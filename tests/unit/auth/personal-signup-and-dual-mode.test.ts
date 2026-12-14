import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  users: new Map<string, Record<string, unknown>>(),
  phoneLedgers: new Map<string, Record<string, unknown>>(),
  teamProfiles: new Map<string, Record<string, unknown>>(),
  accessCodes: new Map<string, Record<string, unknown>>(),
  buckets: [] as Record<string, unknown>[],
  balances: new Map<string, { balance: number }>(),
  transactions: [] as Record<string, unknown>[],
  routeMethod: 'POST',
  routePathname: '/api/projects',
  sessionUserId: 'sub_1',
  sessionRole: 'writer',
}))

const prismaMock = vi.hoisted(() => {
  const tx = {
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; name?: string; phoneHash?: string; inviteCode?: string } }) => {
        for (const u of state.users.values()) {
          if (where.id && u.id === where.id) return u
          if (where.name && u.name === where.name) return u
          if (where.phoneHash && u.phoneHash === where.phoneHash) return u
          if (where.inviteCode && u.inviteCode === where.inviteCode) return u
        }
        return null
      }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const created = { id: `user_${state.users.size + 1}`, ...data }
        state.users.set(String(created.id), created)
        return created
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const existing = state.users.get(where.id)
        if (!existing) throw new Error('user not found')
        const updated = { ...existing, ...data }
        state.users.set(where.id, updated)
        return updated
      }),
    },
    platformAccessInviteCode: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; code?: string } }) => {
        for (const row of state.accessCodes.values()) {
          if (where.id && row.id === where.id) return row
          if (where.code && row.code === where.code) return row
        }
        return null
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { id?: string; status?: string; usedCount?: { lt: number } }; data: { usedCount?: { increment: number } } }) => {
        let count = 0
        for (const row of state.accessCodes.values()) {
          if (where.id && row.id !== where.id) continue
          if (where.status && row.status !== where.status) continue
          if (where.usedCount?.lt !== undefined && Number(row.usedCount || 0) >= where.usedCount.lt) continue
          if (data.usedCount?.increment) {
            row.usedCount = Number(row.usedCount || 0) + data.usedCount.increment
          }
          count += 1
        }
        return { count }
      }),
    },
    workspaceTeamProfile: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.teamProfiles.set(String(data.userId), data)
        return data
      }),
      findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => {
        const tp = state.teamProfiles.get(where.userId)
        if (!tp) return null
        const owner = state.users.get(where.userId)
        return {
          ...tp,
          user: owner || null,
        }
      }),
    },
    creditGrantBucket: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `bucket_${state.buckets.length + 1}`, ...data }
        state.buckets.push(row)
        return row
      }),
    },
    userBalance: {
      create: vi.fn(async ({ data }: { data: { userId: string; balance: number } }) => {
        state.balances.set(data.userId, { balance: Number(data.balance || 0) })
        return data
      }),
      upsert: vi.fn(async ({ where, create }: { where: { userId: string }; create: { balance: number } }) => {
        const cur = state.balances.get(where.userId)
        if (!cur) {
          const next = { balance: Number(create.balance || 0) }
          state.balances.set(where.userId, next)
          return next
        }
        return cur
      }),
    },
    balanceTransaction: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.transactions.push(data)
        return data
      }),
    },
    phoneEligibilityLedger: {
      findUnique: vi.fn(async ({ where }: { where: { phoneHash: string } }) => state.phoneLedgers.get(where.phoneHash) || null),
      upsert: vi.fn(async ({ where, create, update }: { where: { phoneHash: string }; create: Record<string, unknown>; update: Record<string, unknown> }) => {
        const cur = state.phoneLedgers.get(where.phoneHash)
        const next = cur ? { ...cur, ...update } : { ...create }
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
vi.mock('@/lib/redis', () => ({
  redis: { status: 'end', set: vi.fn(), get: vi.fn(), del: vi.fn() },
}))
vi.mock('@/lib/prisma-retry', () => ({
  withPrismaRetry: async <T>(fn: () => Promise<T>) => await fn(),
}))
vi.mock('next-auth/next', () => ({
  getServerSession: vi.fn(async () => ({
    user: {
      id: state.sessionUserId,
      actorId: state.sessionUserId,
      name: 'member_one',
      role: state.sessionRole,
      status: 'active',
      sessionVersion: 1,
    },
  })),
}))
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers()),
}))
vi.mock('@/lib/account/request-context', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/account/request-context')>()
  return {
    ...original,
    getRouteMethodContext: () => state.routeMethod,
    getRoutePathnameContext: () => state.routePathname,
    setAccountActorContext: vi.fn(),
  }
})

import bcrypt from 'bcryptjs'
import {
  consumeAutoSignInToken,
  registerPersonalUser,
  sendPersonalSmsCode,
  tryNormalizeChinesePhone,
} from '@/lib/auth/personal-signup'
import {
  isPersonalAccessUnlocked,
  redeemPersonalAccessInviteCode,
} from '@/lib/auth/personal-access-gate'
import { requireTeamWorkspaceMode, requireUserAuth, type AuthSession } from '@/lib/api-auth'

describe('10s personal signup, privacy nicknames, PhoneEligibilityLedger & dual-mode guards', () => {
  beforeEach(() => {
    state.users.clear()
    state.phoneLedgers.clear()
    state.teamProfiles.clear()
    state.accessCodes.clear()
    state.buckets = []
    state.balances.clear()
    state.transactions = []
    state.routeMethod = 'POST'
    state.routePathname = '/api/projects'
    state.sessionUserId = 'sub_1'
    state.sessionRole = 'writer'
  })

  it('registers personal accounts locked until invite unlock, then grants 300 trial points on valid code', async () => {
    state.accessCodes.set('ac_1', {
      id: 'ac_1',
      code: 'LM2026VIP',
      label: '首批种子邀请码',
      maxUses: 10,
      usedCount: 0,
      bonusPoints: 300,
      status: 'active',
      expiresAt: null,
    })

    const phone = '13812345678'
    const sms = await sendPersonalSmsCode({ phone, purpose: 'register' })
    expect(sms.phoneMasked).toBe('138****5678')
    expect(sms.sandboxPreviewCode).toMatch(/^\d{6}$/)

    const reg = await registerPersonalUser({
      phone,
      smsCode: sms.sandboxPreviewCode!,
    })

    // Privacy check: nickname never embeds any 4 consecutive digits from phone!
    expect(reg.user.name).toMatch(/^创作者_[0-9A-F]{4,8}$/)
    expect(reg.user.name).not.toContain('5678')
    expect(reg.user.name).not.toContain('138')
    // v3.1 + ¥980 access gate: starts locked with 0 trial points until unlocked with invite code
    expect(reg.user.inviteCode).toMatch(/^M[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{7}$/)
    expect(reg.accessUnlocked).toBe(false)
    expect(reg.trialPointsGranted).toBe(0)
    expect(state.buckets).toHaveLength(0)

    const createdUser = state.users.get(reg.user.id)!
    expect(createdUser.role).toBe('personal')
    expect(createdUser.accountLayer).toBe('personal_user')
    expect(createdUser.billingOrigin).toBe('self_serve')
    expect(createdUser.accessUnlockedAt).toBeNull()
    expect(isPersonalAccessUnlocked(createdUser)).toBe(false)
    expect(state.teamProfiles.get(reg.user.id)?.mode).toBe('personal')
    expect(state.teamProfiles.get(reg.user.id)?.seatLimit).toBe(1)

    // Locked personal user is blocked from POST /api/projects with 403 PERSONAL_ACCESS_LOCKED
    createdUser.sessionVersion = 1
    state.sessionUserId = reg.user.id
    state.sessionRole = 'personal'
    state.routeMethod = 'POST'
    state.routePathname = '/api/projects'
    const lockedRes = await requireUserAuth()
    expect(lockedRes).toBeInstanceOf(Response)
    if (lockedRes instanceof Response) {
      expect(lockedRes.status).toBe(403)
      const json = (await lockedRes.json()) as { code?: string }
      expect(json.code).toBe('PERSONAL_ACCESS_LOCKED')
    }

    // Unlock endpoint itself (/api/auth/unlock-access) remains accessible for locked users
    state.routePathname = '/api/auth/unlock-access'
    const unlockRouteAuth = await requireUserAuth()
    expect('session' in unlockRouteAuth).toBe(true)

    // Redeeming a valid platform invite code unlocks workspace + grants 300 trial points
    const unlocked = await redeemPersonalAccessInviteCode({
      userId: reg.user.id,
      rawCode: 'lm2026vip',
    })
    expect(unlocked.accessUnlocked).toBe(true)
    expect(unlocked.codeSource).toBe('platform_access')
    expect(unlocked.unlockedByCode).toBe('LM2026VIP')
    expect(unlocked.trialPointsGranted).toBe(300)
    expect(state.buckets).toHaveLength(1)
    expect(state.buckets[0]?.sourceType).toBe('signup_trial')
    expect(state.accessCodes.get('ac_1')?.usedCount).toBe(1)

    // Now POST /api/projects succeeds!
    state.routePathname = '/api/projects'
    const unlockedAuth = await requireUserAuth()
    expect('session' in unlockedAuth).toBe(true)

    // Auto sign-in token is single-use
    const userId = await consumeAutoSignInToken(reg.autoSignInToken)
    expect(userId).toBe(reg.user.id)
    expect(await consumeAutoSignInToken(reg.autoSignInToken)).toBeNull()
  })

  it('prevents re-claiming 300 trial points on unlock for a previously granted phoneHash', async () => {
    state.accessCodes.set('ac_unlim', {
      id: 'ac_unlim',
      code: 'LMUNLIM01',
      label: '不限次邀请码',
      maxUses: 0,
      usedCount: 0,
      bonusPoints: 300,
      status: 'active',
      expiresAt: null,
    })

    const phone = '13987654321'
    const sms1 = await sendPersonalSmsCode({ phone, purpose: 'register' })
    const reg1 = await registerPersonalUser({ phone, smsCode: sms1.sandboxPreviewCode! })
    const unlock1 = await redeemPersonalAccessInviteCode({ userId: reg1.user.id, rawCode: 'LMUNLIM01' })
    expect(unlock1.trialPointsGranted).toBe(300)

    const u1 = state.users.get(reg1.user.id)!
    const ledgerKey = String(u1.phoneHash)
    expect(state.phoneLedgers.get(ledgerKey)?.signupTrialGrantedAt).toBeTruthy()

    // Simulate deleted account re-registering with same phone -> can unlock, but gets 0 duplicate trial points
    u1.status = 'deleted'
    u1.phoneHash = 'old_deleted_hash'

    const sms2 = await sendPersonalSmsCode({ phone: '13987654322', purpose: 'register' })
    const reg2 = await registerPersonalUser({ phone: '13987654322', smsCode: sms2.sandboxPreviewCode! })
    const u2 = state.users.get(reg2.user.id)!
    // Point u2 at the previously rewarded phoneHash ledger
    state.phoneLedgers.set(String(u2.phoneHash), {
      phoneHash: u2.phoneHash,
      firstUserId: 'previous_user',
      signupTrialGrantedAt: new Date(),
    })
    const unlock2 = await redeemPersonalAccessInviteCode({ userId: reg2.user.id, rawCode: 'LMUNLIM01' })
    expect(unlock2.accessUnlocked).toBe(true)
    expect(unlock2.trialPointsGranted).toBe(0)
  })

  it('blocks personal workspace users with 403 TEAM_MODE_REQUIRED in requireTeamWorkspaceMode', () => {
    const personalSession = {
      user: {
        id: 'u_p',
        workspaceMode: 'personal',
      },
    } as AuthSession

    expect(() => requireTeamWorkspaceMode(personalSession)).toThrowError(/团队版/)

    const teamSession = {
      user: {
        id: 'u_t',
        workspaceMode: 'team',
      },
    } as AuthSession
    expect(() => requireTeamWorkspaceMode(teamSession)).not.toThrow()
  })

  it('allows GET reads while blocking POST writes with 403 TEAM_SUBSCRIPTION_EXPIRED when subaccount team is frozen (Corner Case #2)', async () => {
    state.users.set('owner_studio', { id: 'owner_studio', role: 'admin', status: 'active' })
    state.users.set('sub_1', {
      id: 'sub_1',
      name: 'member_one',
      role: 'writer',
      status: 'active',
      sessionVersion: 1,
      passwordChangeRequired: false,
      permissions: ['read', 'canvasWrite'],
      workspaceOwnerId: 'owner_studio',
      parentAccountId: 'owner_studio',
      coinCredits: 0,
      balance: { balance: 10 },
      parentAccount: { id: 'owner_studio', role: 'admin', status: 'active' },
    })
    state.teamProfiles.set('owner_studio', {
      userId: 'owner_studio',
      mode: 'team',
      seatLimit: 5,
      teamSeatsFrozen: true,
    })

    // GET succeeds (read-only allowed to preserve wallet/work visibility)
    state.routeMethod = 'GET'
    const getRes = await requireUserAuth()
    expect('session' in getRes).toBe(true)

    // POST rejected with 403 TEAM_SUBSCRIPTION_EXPIRED
    state.routeMethod = 'POST'
    const postRes = await requireUserAuth()
    expect(postRes).toBeInstanceOf(Response)
    if (postRes instanceof Response) {
      expect(postRes.status).toBe(403)
      const json = (await postRes.json()) as { code?: string }
      expect(json.code).toBe('TEAM_SUBSCRIPTION_EXPIRED')
    }
  })

  it('supports optional password at personal signup and validates password length before consuming SMS code', async () => {
    expect(tryNormalizeChinesePhone('13812345678')).toBe('13812345678')
    expect(tryNormalizeChinesePhone('+86 138-1234-5678')).toBe('13812345678')
    expect(tryNormalizeChinesePhone('team_writer_01')).toBeNull()

    const phone = '13712345678'
    const sms = await sendPersonalSmsCode({ phone, purpose: 'register' })
    expect(sms.sandboxPreviewCode).toMatch(/^\d{6}$/)

    // Too-short password fails BEFORE consuming the SMS code
    await expect(
      registerPersonalUser({
        phone,
        smsCode: sms.sandboxPreviewCode!,
        password: 'short',
        inviteCode: 'M2345678',
      }),
    ).rejects.toThrowError(/8–128/)

    // Same SMS code still works immediately with a valid 8+ char password + invite code
    const reg = await registerPersonalUser({
      phone,
      smsCode: sms.sandboxPreviewCode!,
      password: 'MyStrongPassword2026',
      inviteCode: 'M2345678',
    })
    expect(reg.hasPassword).toBe(true)
    expect(reg.referralCodePending).toBe('M2345678')

    const stored = state.users.get(reg.user.id)
    expect(typeof stored?.password).toBe('string')
    expect(stored?.password).not.toBe('MyStrongPassword2026')
    expect(await bcrypt.compare('MyStrongPassword2026', String(stored?.password))).toBe(true)
  })
})
