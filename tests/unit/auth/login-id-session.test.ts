import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn(async () => ({})) },
  userBalance: { findUnique: vi.fn() },
  workspaceTeamProfile: { findUnique: vi.fn(async () => null) },
}))

vi.mock('@/lib/prisma', () => ({ prisma: db }))
vi.mock('@/lib/prisma-retry', () => ({ withPrismaRetry: async (run: () => unknown) => run() }))
vi.mock('@next-auth/prisma-adapter', () => ({ PrismaAdapter: () => ({}) }))
vi.mock('bcryptjs', () => ({ default: { compare: vi.fn(async () => true) } }))
vi.mock('@/lib/logging/semantic', () => ({ logAuthAction: vi.fn() }))

import { authOptions } from '@/lib/auth'
import {
  VIDEO_PRICING_DISMISS_STORAGE_KEY,
  clearVideoPricingAnnouncementDismissal,
  readVideoPricingDismissedKey,
  writeVideoPricingDismissedKey,
} from '@/lib/frameos/video-pricing-dismissal'

const accountRow = {
  id: 'user-1',
  name: 'creator-1',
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
  phoneHash: 'phone-hash-1',
  phoneMasked: '138****0000',
  inviteCode: null,
  membershipTier: 'free',
  accessUnlockedAt: new Date('2026-12-01T00:00:00.000Z'),
  accessInviteCode: null,
  inviteIssuerEnabled: false,
  workspaceTeamProfile: { mode: 'personal', seatLimit: 1, teamSeatsFrozen: false },
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.get(key) ?? null
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, String(value))
    },
  }
}

describe('per-login loginId session token & dismissal storage helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.user.findUnique.mockResolvedValue(accountRow)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('mints a new loginId on sign-in, preserves it across update/refresh, and rotates on subsequent sign-in', async () => {
    const firstToken = await authOptions.callbacks.jwt({
      token: {},
      user: { id: 'user-1', sessionVersion: 1 },
    })
    expect(typeof firstToken.loginId).toBe('string')
    expect(firstToken.loginId.length).toBeGreaterThan(0)

    const updatedToken = await authOptions.callbacks.jwt({
      token: { ...firstToken },
      user: undefined,
      trigger: 'update',
    })
    expect(updatedToken.loginId).toBe(firstToken.loginId)

    const refreshedToken = await authOptions.callbacks.jwt({
      token: { ...updatedToken },
      user: undefined,
    })
    expect(refreshedToken.loginId).toBe(firstToken.loginId)

    const nextLoginToken = await authOptions.callbacks.jwt({
      token: { ...refreshedToken },
      user: { id: 'user-1', sessionVersion: 1 },
    })
    expect(typeof nextLoginToken.loginId).toBe('string')
    expect(nextLoginToken.loginId.length).toBeGreaterThan(0)
    expect(nextLoginToken.loginId).not.toBe(firstToken.loginId)
  })

  it('forwards token.loginId onto session.user.loginId and falls back to null when absent', async () => {
    const token = await authOptions.callbacks.jwt({
      token: {},
      user: { id: 'user-1', sessionVersion: 1 },
    })
    const activeSession = await authOptions.callbacks.session({
      session: { user: {} },
      token,
    })
    expect(activeSession.user.loginId).toBe(token.loginId)

    const legacySession = await authOptions.callbacks.session({
      session: { user: {} },
      token: { id: 'user-1', sessionVersion: 1 },
    })
    expect(legacySession.user.loginId).toBeNull()

    const invalidTokenSession = await authOptions.callbacks.session({
      session: { user: {} },
      token: { id: 'user-1', sessionVersion: 1, loginId: 12345 },
    })
    expect(invalidTokenSession.user.loginId).toBeNull()
  })

  it('reads, writes, and clears dismissal key safely in browser and SSR environments', () => {
    expect(VIDEO_PRICING_DISMISS_STORAGE_KEY).toBe('nori:video-pricing-announcement-dismissed')

    // SSR: window is undefined in node test environment
    expect(readVideoPricingDismissedKey()).toBeNull()
    expect(() => writeVideoPricingDismissedKey('login-1:v1')).not.toThrow()
    expect(() => clearVideoPricingAnnouncementDismissal()).not.toThrow()

    // Browser sessionStorage
    const sessionStorage = createMemoryStorage()
    vi.stubGlobal('window', { sessionStorage })

    expect(readVideoPricingDismissedKey()).toBeNull()
    writeVideoPricingDismissedKey('login-1:2026-12-06')
    expect(sessionStorage.getItem(VIDEO_PRICING_DISMISS_STORAGE_KEY)).toBe('login-1:2026-12-06')
    expect(readVideoPricingDismissedKey()).toBe('login-1:2026-12-06')

    clearVideoPricingAnnouncementDismissal()
    expect(readVideoPricingDismissedKey()).toBeNull()
    expect(sessionStorage.getItem(VIDEO_PRICING_DISMISS_STORAGE_KEY)).toBeNull()
  })

  it('swallows sessionStorage access errors cleanly', () => {
    const throwingStorage = {
      getItem: vi.fn(() => {
        throw new Error('SecurityError: blocked')
      }),
      setItem: vi.fn(() => {
        throw new Error('QuotaExceededError: blocked')
      }),
      removeItem: vi.fn(() => {
        throw new Error('SecurityError: blocked')
      }),
    }
    vi.stubGlobal('window', { sessionStorage: throwingStorage })

    expect(readVideoPricingDismissedKey()).toBeNull()
    expect(() => writeVideoPricingDismissedKey('login-1:v1')).not.toThrow()
    expect(() => clearVideoPricingAnnouncementDismissal()).not.toThrow()

    // Also guard when accessing window.sessionStorage getter itself throws
    const restrictedWindow = {}
    Object.defineProperty(restrictedWindow, 'sessionStorage', {
      get() {
        throw new Error('SecurityError: sessionStorage getter blocked')
      },
    })
    vi.stubGlobal('window', restrictedWindow)

    expect(readVideoPricingDismissedKey()).toBeNull()
    expect(() => writeVideoPricingDismissedKey('login-1:v1')).not.toThrow()
    expect(() => clearVideoPricingAnnouncementDismissal()).not.toThrow()
  })
})
