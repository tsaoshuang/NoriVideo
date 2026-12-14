// @vitest-environment happy-dom
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

const state = vi.hoisted(() => ({
  users: new Map<string, Record<string, unknown>>(),
  routeMethod: 'POST',
  routePathname: '/api/projects',
  sessionUserId: 'personal_1',
  sessionRole: 'personal',
  lastFindUniqueSelect: null as Record<string, unknown> | null,
  routerRefresh: vi.fn(),
  sessionUpdate: vi.fn(async () => null as { user?: { accessUnlocked?: boolean } } | null),
  clientSession: {
    data: {
      user: {
        id: 'personal_1',
        name: '创作者_A',
        role: 'personal',
        accountLayer: 'personal_user',
        accessUnlocked: false,
        accessExpiresAt: null as string | null,
        accessInviteCode: null as string | null,
        phoneMasked: '138****0001',
      },
    },
    status: 'authenticated' as const,
    update: async () => await state.sessionUpdate(),
  },
}))

const prismaMock = vi.hoisted(() => ({
  user: {
    findUnique: vi.fn(async ({ where, select }: { where: { id?: string }; select?: Record<string, unknown> }) => {
      state.lastFindUniqueSelect = select ?? null
      if (!where.id) return null
      return state.users.get(where.id) ?? null
    }),
    update: vi.fn(async () => ({})),
  },
  workspaceTeamProfile: {
    findUnique: vi.fn(async () => null),
  },
  accountPermissionGrant: {
    findMany: vi.fn(async () => []),
  },
  userBalance: {
    findUnique: vi.fn(async () => null),
  },
}))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/prisma-retry', () => ({ withPrismaRetry: async <T>(run: () => Promise<T>) => await run() }))
vi.mock('@/lib/redis', () => ({ redis: { status: 'end', set: vi.fn(), get: vi.fn(), del: vi.fn() } }))
vi.mock('@next-auth/prisma-adapter', () => ({ PrismaAdapter: () => ({}) }))
vi.mock('bcryptjs', () => ({ default: { compare: vi.fn(async () => true) } }))
vi.mock('@/lib/logging/semantic', () => ({ logAuthAction: vi.fn() }))
vi.mock('@/lib/test-mode', () => ({
  isTestModeEnabled: () => false,
  getOrCreateTestModeSession: vi.fn(async () => null),
}))
vi.mock('next-auth/next', () => ({
  getServerSession: vi.fn(async () => ({
    user: {
      id: state.sessionUserId,
      actorId: state.sessionUserId,
      name: '创作者_A',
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
vi.mock('next-auth/react', () => ({
  useSession: () => state.clientSession,
  signOut: vi.fn(),
}))
vi.mock('next-intl', () => ({
  useLocale: () => 'zh',
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/zh/works',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: state.routerRefresh }),
}))
vi.mock('@/components/brand/NoriBrandMark', () => ({
  NoriBrandMark: () => null,
}))
vi.mock('@/components/ui/icons', () => ({
  AlertCircle: () => null,
  AppIcon: ({ name }: { name: string }) => createElement('span', { 'data-icon': name }),
  ArrowRight: () => null,
  CheckCircle2: () => null,
  Clapperboard: () => null,
  Clock3: () => null,
  Film: () => null,
  KeyRound: () => null,
  Loader2: () => null,
  ShieldCheck: () => null,
  Sparkles: () => null,
}))
vi.mock('@/lib/billing/client', () => ({
  notifyBalanceChanged: vi.fn(),
}))
vi.mock('@/lib/frameos/video-pricing-dismissal', () => ({
  clearVideoPricingAnnouncementDismissal: vi.fn(),
}))

import { authOptions } from '@/lib/auth'
import { requireUserAuth } from '@/lib/api-auth'
import { PersonalAccessGateModal } from '@/components/billing/PersonalAccessGateModal'

function makePersonalUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 'personal_1',
    name: '创作者_A',
    email: null,
    role: 'personal',
    roleLabel: '个人创作者',
    accountLayer: 'personal_user',
    billingOrigin: 'self_serve',
    opsScopes: [],
    status: 'active',
    permissions: null,
    projectLeader: false,
    sessionVersion: 1,
    passwordChangeRequired: false,
    workspaceOwnerId: null,
    parentAccountId: null,
    parentAccount: null,
    coinCredits: 0,
    balance: { balance: 3 },
    phoneHash: 'phone_hash_personal_1',
    phoneMasked: '138****0001',
    inviteCode: 'MOWN1234',
    membershipTier: 'free',
    accessUnlockedAt: new Date('2026-12-01T00:00:00.000Z'),
    accessExpiresAt: null as Date | null,
    accessInviteCode: 'LMTRIAL1',
    inviteIssuerEnabled: false,
    workspaceTeamProfile: { mode: 'personal', seatLimit: 1, teamSeatsFrozen: false },
    ...overrides,
  }
}

async function flushUi() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('Per-student accessExpiresAt enforcement across api-auth, NextAuth callbacks, and PersonalAccessGateModal', () => {
  let container: HTMLDivElement | null = null
  let root: Root | null = null

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-09T12:00:00.000Z'))

    state.users.clear()
    state.routeMethod = 'POST'
    state.routePathname = '/api/projects'
    state.sessionUserId = 'personal_1'
    state.sessionRole = 'personal'
    state.lastFindUniqueSelect = null
    state.sessionUpdate.mockResolvedValue(null)
    state.clientSession = {
      data: {
        user: {
          id: 'personal_1',
          name: '创作者_A',
          role: 'personal',
          accountLayer: 'personal_user',
          accessUnlocked: false,
          accessExpiresAt: null,
          accessInviteCode: null,
          phoneMasked: '138****0001',
        },
      },
      status: 'authenticated',
      update: async () => await state.sessionUpdate(),
    }
  })

  afterEach(async () => {
    vi.useRealTimers()
    if (root) {
      await act(async () => {
        root?.unmount()
      })
      root = null
    }
    if (container) {
      container.remove()
      container = null
    }
  })

  it('api-auth blocks writes with PERSONAL_ACCESS_EXPIRED for expired trials and unlocks immediately on extend, permanent, paid tier, or non-personal roles', async () => {
    // 1. Never-unlocked personal user -> PERSONAL_ACCESS_LOCKED
    state.users.set('personal_1', makePersonalUser({
      accessUnlockedAt: null,
      accessExpiresAt: null,
      accessInviteCode: null,
    }))
    const lockedRes = await requireUserAuth()
    expect(state.lastFindUniqueSelect).toMatchObject({ accessExpiresAt: true })
    expect(lockedRes).toBeInstanceOf(NextResponse)
    if (lockedRes instanceof NextResponse) {
      expect(lockedRes.status).toBe(403)
      const json = (await lockedRes.json()) as { code?: string; accessUnlocked?: boolean }
      expect(json.code).toBe('PERSONAL_ACCESS_LOCKED')
      expect(json.accessUnlocked).toBe(false)
    }

    // 2. Expired trial student -> POST blocked with PERSONAL_ACCESS_EXPIRED, GET read-only allowed, /api/auth/ allowed
    const expiredAt = new Date('2026-12-09T11:59:00.000Z')
    state.users.set('personal_1', makePersonalUser({
      accessUnlockedAt: new Date('2026-12-02T11:59:00.000Z'),
      accessExpiresAt: expiredAt,
    }))
    const expiredPost = await requireUserAuth()
    expect(expiredPost).toBeInstanceOf(NextResponse)
    if (expiredPost instanceof NextResponse) {
      expect(expiredPost.status).toBe(403)
      const json = (await expiredPost.json()) as {
        code?: string
        message?: string
        accessUnlocked?: boolean
        accessExpiresAt?: string | null
      }
      expect(json.code).toBe('PERSONAL_ACCESS_EXPIRED')
      expect(json.accessUnlocked).toBe(false)
      expect(json.accessExpiresAt).toBe(expiredAt.toISOString())
      expect(json.message).toContain('单人试用权限已到期')
    }

    state.routeMethod = 'GET'
    const expiredGet = await requireUserAuth()
    expect(expiredGet).not.toBeInstanceOf(NextResponse)
    if (!(expiredGet instanceof NextResponse)) {
      expect(expiredGet.session.user.accessUnlocked).toBe(false)
      expect(expiredGet.session.user.accessExpiresAt).toBe(expiredAt.toISOString())
    }

    state.routeMethod = 'POST'
    state.routePathname = '/api/auth/unlock-access'
    const authRouteRes = await requireUserAuth()
    expect(authRouteRes).not.toBeInstanceOf(NextResponse)
    state.routePathname = '/api/projects'

    // 3. Issuer extends deadline into future -> writes immediately succeed
    const extendedAt = new Date('2026-12-16T12:00:00.000Z')
    state.users.set('personal_1', makePersonalUser({
      accessExpiresAt: extendedAt,
    }))
    const extendedRes = await requireUserAuth()
    expect(extendedRes).not.toBeInstanceOf(NextResponse)
    if (!(extendedRes instanceof NextResponse)) {
      expect(extendedRes.session.user.accessUnlocked).toBe(true)
      expect(extendedRes.session.user.accessExpiresAt).toBe(extendedAt.toISOString())
    }

    // 4. Issuer sets student permanent (accessExpiresAt = null) -> writes immediately succeed
    state.users.set('personal_1', makePersonalUser({
      accessExpiresAt: null,
    }))
    const permanentRes = await requireUserAuth()
    expect(permanentRes).not.toBeInstanceOf(NextResponse)
    if (!(permanentRes instanceof NextResponse)) {
      expect(permanentRes.session.user.accessUnlocked).toBe(true)
      expect(permanentRes.session.user.accessExpiresAt).toBeNull()
    }

    // 5. Paid membership overrides expired trial
    state.users.set('personal_1', makePersonalUser({
      membershipTier: 'creator',
      accessExpiresAt: expiredAt,
    }))
    const paidRes = await requireUserAuth()
    expect(paidRes).not.toBeInstanceOf(NextResponse)
    if (!(paidRes instanceof NextResponse)) {
      expect(paidRes.session.user.accessUnlocked).toBe(true)
    }

    // 6. Non-personal roles (team_admin / super_admin) are never locked by accessExpiresAt
    state.users.set('admin_1', makePersonalUser({
      id: 'admin_1',
      role: 'admin',
      accountLayer: 'team_admin',
      billingOrigin: 'b2b_managed',
      phoneHash: null,
      phoneMasked: null,
      accessUnlockedAt: null,
      accessExpiresAt: expiredAt,
    }))
    state.sessionUserId = 'admin_1'
    state.sessionRole = 'admin'
    const teamAdminRes = await requireUserAuth()
    expect(teamAdminRes).not.toBeInstanceOf(NextResponse)
    if (!(teamAdminRes instanceof NextResponse)) {
      expect(teamAdminRes.session.user.accessUnlocked).toBe(true)
    }
  })

  it('auth.ts jwt & session callbacks recompute accessUnlocked on expiry, wall-clock passage, and permanent renewal', async () => {
    const initialFuture = new Date('2026-12-09T12:30:00.000Z')
    state.users.set('personal_1', makePersonalUser({
      accessUnlockedAt: new Date('2026-12-09T11:30:00.000Z'),
      accessExpiresAt: initialFuture,
    }))

    // Mint JWT while trial is still active (12:00 < 12:30)
    const activeToken = await authOptions.callbacks.jwt({
      token: {},
      user: { id: 'personal_1', sessionVersion: 1 },
    })
    expect(state.lastFindUniqueSelect).toMatchObject({ accessExpiresAt: true })
    expect(activeToken.accessUnlocked).toBe(true)
    expect(activeToken.accessUnlockedAt).toBe('2026-12-09T11:30:00.000Z')
    expect(activeToken.accessExpiresAt).toBe(initialFuture.toISOString())

    const activeSession = await authOptions.callbacks.session({
      session: { user: {} },
      token: { ...activeToken },
    })
    expect(activeSession.user.accessUnlocked).toBe(true)
    expect(activeSession.user.accessExpiresAt).toBe(initialFuture.toISOString())

    // Wall-clock crosses 12:30 without re-minting token -> session callback dynamically locks!
    vi.setSystemTime(new Date('2026-12-09T12:31:00.000Z'))
    const wallClockExpiredSession = await authOptions.callbacks.session({
      session: { user: {} },
      token: { ...activeToken },
    })
    expect(wallClockExpiredSession.user.accessUnlocked).toBe(false)
    expect(wallClockExpiredSession.user.accessExpiresAt).toBe(initialFuture.toISOString())

    // Paid membership token is NOT locked by wall-clock expiry in session callback
    const paidExpiredTokenSession = await authOptions.callbacks.session({
      session: { user: {} },
      token: { ...activeToken, membershipTier: 'creator' },
    })
    expect(paidExpiredTokenSession.user.accessUnlocked).toBe(true)

    // Subsequent jwt refresh sees expired DB row -> token.accessUnlocked = false
    const expiredJwt = await authOptions.callbacks.jwt({
      token: { ...activeToken },
      user: undefined,
    })
    expect(expiredJwt.accessUnlocked).toBe(false)

    // Issuer sets student permanent -> jwt update() recomputes accessUnlocked = true, accessExpiresAt = null
    state.users.set('personal_1', makePersonalUser({
      accessUnlockedAt: new Date('2026-12-09T11:30:00.000Z'),
      accessExpiresAt: null,
    }))
    const renewedJwt = await authOptions.callbacks.jwt({
      token: { ...expiredJwt },
      user: undefined,
      trigger: 'update',
    })
    expect(renewedJwt.accessUnlocked).toBe(true)
    expect(renewedJwt.accessExpiresAt).toBeNull()

    const renewedSession = await authOptions.callbacks.session({
      session: { user: {} },
      token: { ...renewedJwt },
    })
    expect(renewedSession.user.accessUnlocked).toBe(true)
    expect(renewedSession.user.accessExpiresAt).toBeNull()
  })

  it('PersonalAccessGateModal displays expired trial banner with refresh button and keeps normal invite form for never-unlocked users', async () => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    // 1. Never-unlocked user -> shows invite code form, no expired banner
    await act(async () => {
      root!.render(createElement(PersonalAccessGateModal))
    })
    await flushUi()
    expect(container.querySelector('[data-testid="access-gate-invite-input"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="access-gate-expired-banner"]')).toBeNull()

    // 2. Expired trial user -> shows expired banner + refresh button
    state.clientSession = {
      ...state.clientSession,
      data: {
        user: {
          ...state.clientSession.data.user,
          accessUnlocked: false,
          accessInviteCode: 'LMTRIAL1',
          accessExpiresAt: '2026-12-09T11:00:00.000Z',
        },
      },
    }
    state.sessionUpdate.mockResolvedValueOnce({ user: { accessUnlocked: false } })

    await act(async () => {
      root!.render(createElement(PersonalAccessGateModal))
    })
    await flushUi()

    const banner = container.querySelector('[data-testid="access-gate-expired-banner"]')
    expect(banner).not.toBeNull()
    expect(banner?.textContent).toContain('LMTRIAL1')
    expect(banner?.textContent).toContain('到期，可联系邀请人延长使用期限或设为永久，也可开通会员立即继续使用。')
    expect(container.querySelector('[data-testid="access-gate-invite-input"]')).toBeNull()

    const refreshBtn = container.querySelector('[data-testid="access-gate-refresh-btn"]') as HTMLButtonElement
    expect(refreshBtn).not.toBeNull()
    expect(refreshBtn.textContent).toContain('我已续期，刷新权限')

    // Click while still expired -> shows pending-update error & calls update() + router.refresh()
    await act(async () => {
      refreshBtn.click()
    })
    await flushUi()
    expect(state.sessionUpdate).toHaveBeenCalledTimes(1)
    expect(state.routerRefresh).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-testid="access-gate-error"]')?.textContent).toContain('权限尚未更新')

    // After issuer renews, update() yields unlocked session -> modal disappears cleanly
    state.sessionUpdate.mockImplementationOnce(async () => {
      state.clientSession = {
        ...state.clientSession,
        data: {
          user: {
            ...state.clientSession.data.user,
            accessUnlocked: true,
            accessExpiresAt: null,
          },
        },
      }
      return { user: { accessUnlocked: true } }
    })
    await act(async () => {
      refreshBtn.click()
    })
    await flushUi()
    await act(async () => {
      root!.render(createElement(PersonalAccessGateModal))
    })
    await flushUi()
    expect(container.querySelector('[data-testid="personal-access-gate-modal"]')).toBeNull()
  })
})
