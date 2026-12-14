import { beforeEach, describe, expect, it, vi } from 'vitest'

type BucketRow = {
  id: string
  userId: string
  sourceType: string
  sourceId: string | null
  initialPoints: number
  remainingPoints: number
  frozenPoints: number
  status: string
}

const state = vi.hoisted(() => ({
  teamProfiles: new Map<string, { userId: string; mode: string }>(),
  users: new Map<string, {
    id: string
    membershipTier: string
    membershipSubscription: null | { tier: string; status: string; currentPeriodEnd: Date }
  }>(),
  activeTasksByUser: new Map<string, number>(),
  buckets: new Map<string, BucketRow>(),
  balances: new Map<string, { userId: string; balance: number; frozenAmount: number; totalSpent: number }>(),
  balanceTxs: [] as Array<{
    userId: string
    type: string
    amount: number
    balanceAfter: number
    description: string
    externalOrderId: string | null
    idempotencyKey: string
  }>,
}))

const prismaMock = vi.hoisted(() => ({
  workspaceTeamProfile: {
    findUnique: vi.fn(async ({ where }: { where: { userId: string } }) =>
      state.teamProfiles.get(where.userId) || null,
    ),
  },
  user: {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
      state.users.get(where.id) || null,
    ),
  },
  task: {
    count: vi.fn(async ({ where }: { where: { userId: string } }) =>
      state.activeTasksByUser.get(where.userId) ?? 0,
    ),
  },
  creditGrantBucket: {
    findMany: vi.fn(async ({ where }: { where: { userId: string; sourceId: string; status: string } }) =>
      Array.from(state.buckets.values()).filter(
        (b) => b.userId === where.userId && b.sourceId === where.sourceId && b.status === where.status,
      ),
    ),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<BucketRow> }) => {
      const existing = state.buckets.get(where.id)!
      const next = { ...existing, ...data }
      state.buckets.set(where.id, next)
      return next
    }),
  },
  userBalance: {
    findUnique: vi.fn(async ({ where }: { where: { userId: string } }) =>
      state.balances.get(where.userId) || null,
    ),
    update: vi.fn(async ({ where, data }: { where: { userId: string }; data: { balance: number } }) => {
      const existing = state.balances.get(where.userId)!
      existing.balance = data.balance
      return { ...existing }
    }),
  },
  balanceTransaction: {
    upsert: vi.fn(async ({ create }: { create: (typeof state.balanceTxs)[number] }) => {
      const exists = state.balanceTxs.find(
        (tx) =>
          tx.userId === create.userId
          && tx.type === create.type
          && tx.idempotencyKey === create.idempotencyKey,
      )
      if (!exists) {
        state.balanceTxs.push(create)
      }
      return exists || create
    }),
  },
}))

vi.mock('@/lib/prisma', () => ({
  prisma: prismaMock,
}))

import { ApiError } from '@/lib/api-errors'
import { revokeOrderCreditBucketsInTx } from '@/lib/billing/credit-buckets'
import { computeConsolidatedLaborTax } from '@/lib/distribution/tax-calc'
import {
  assertWorkspaceBatchSizeAllowed,
  assertWorkspaceConcurrencyAllowed,
} from '@/lib/payments/entitlements'
import { encodeQrMatrix } from '@/lib/qr/encode-qr'

describe('Polish Pass: QR, Refund Buckets, Entitlements & Tax Calc', () => {
  beforeEach(() => {
    state.teamProfiles.clear()
    state.users.clear()
    state.activeTasksByUser.clear()
    state.buckets.clear()
    state.balances.clear()
    state.balanceTxs.length = 0
  })

  describe('encodeQrMatrix (zero-dependency ISO/IEC 18004)', () => {
    it('encodes short and longer URLs deterministically with valid finder patterns', () => {
      const shortQr = encodeQrMatrix('https://lanmiao.tv/zh?ref=R123456')
      const repeatQr = encodeQrMatrix('https://lanmiao.tv/zh?ref=R123456')
      const longQr = encodeQrMatrix('weixin://wxpay/bizpayurl?pr=mock99887766554433221100aabbccddeeff&m=test')

      expect(shortQr.version).toBeGreaterThanOrEqual(1)
      expect(shortQr.version).toBeLessThanOrEqual(10)
      expect(shortQr.size).toBe(17 + 4 * shortQr.version)
      expect(shortQr.modules).toHaveLength(shortQr.size)
      for (const row of shortQr.modules) {
        expect(row).toHaveLength(shortQr.size)
      }
      expect(shortQr.modules).toEqual(repeatQr.modules)
      expect(longQr.version).toBeGreaterThanOrEqual(shortQr.version)
      expect(longQr.size).toBe(17 + 4 * longQr.version)

      const assertFinderAt = (modules: boolean[][], row0: number, col0: number) => {
        for (let r = 0; r < 7; r += 1) {
          for (let c = 0; c < 7; c += 1) {
            const onBorder = r === 0 || r === 6 || c === 0 || c === 6
            const inCenter = r >= 2 && r <= 4 && c >= 2 && c <= 4
            expect(modules[row0 + r][col0 + c]).toBe(onBorder || inCenter)
          }
        }
      }

      assertFinderAt(shortQr.modules, 0, 0)
      assertFinderAt(shortQr.modules, 0, shortQr.size - 7)
      assertFinderAt(shortQr.modules, shortQr.size - 7, 0)
    })

    it('throws cleanly when payload exceeds Version 20 ECC-M byte capacity', () => {
      expect(() => encodeQrMatrix('a'.repeat(800))).toThrow(/exceeds supported Version 20 capacity/i)
    })
  })

  describe('revokeOrderCreditBucketsInTx (Corner Case #4)', () => {
    it('zeroes remaining points, preserves frozen buckets as expiring_frozen, and clamps balance >= 0', async () => {
      state.buckets.set('b_unfrozen', {
        id: 'b_unfrozen',
        userId: 'u_refund',
        sourceType: 'subscription_cycle',
        sourceId: 'ord_1',
        initialPoints: 8000,
        remainingPoints: 5000,
        frozenPoints: 0,
        status: 'active',
      })
      state.buckets.set('b_frozen', {
        id: 'b_frozen',
        userId: 'u_refund',
        sourceType: 'credit_pack',
        sourceId: 'ord_1',
        initialPoints: 2000,
        remainingPoints: 1000,
        frozenPoints: 1000,
        status: 'active',
      })
      // User balance only has 35 CNY (3500 pts) left while order had 6000 remaining pts (60 CNY)
      state.balances.set('u_refund', {
        userId: 'u_refund',
        balance: 35,
        frozenAmount: 10,
        totalSpent: 40,
      })

      const res = await revokeOrderCreditBucketsInTx(prismaMock as never, {
        userId: 'u_refund',
        orderId: 'ord_1',
        orderNo: 'LM_ORD_001',
      })

      expect(res.revokedPoints).toBe(6000)
      expect(res.revokedCny).toBe(35)
      expect(state.buckets.get('b_unfrozen')).toMatchObject({
        remainingPoints: 0,
        frozenPoints: 0,
        status: 'expired',
      })
      expect(state.buckets.get('b_frozen')).toMatchObject({
        remainingPoints: 0,
        frozenPoints: 1000,
        status: 'expiring_frozen',
      })
      expect(state.balances.get('u_refund')?.balance).toBe(0)
      expect(state.balanceTxs).toHaveLength(1)
      expect(state.balanceTxs[0]).toMatchObject({
        userId: 'u_refund',
        type: 'refund_revoke',
        amount: -35,
        balanceAfter: 0,
        externalOrderId: 'ord_1',
        idempotencyKey: 'refund_revoke:LM_ORD_001',
      })
    })
  })

  describe('Membership personal-workspace entitlements', () => {
    it('does not block personal free-tier workspaces with artificial concurrency or batch limits', async () => {
      state.teamProfiles.set('u_free', { userId: 'u_free', mode: 'personal' })
      state.users.set('u_free', {
        id: 'u_free',
        membershipTier: 'free',
        membershipSubscription: null,
      })
      state.activeTasksByUser.set('u_free', 5)

      await expect(assertWorkspaceBatchSizeAllowed('u_free', 10)).resolves.toBeUndefined()
      await expect(assertWorkspaceConcurrencyAllowed('u_free')).resolves.toBeUndefined()
    })

    it('skips personal membership limits for B2B team workspaces', async () => {
      state.teamProfiles.set('u_b2b', { userId: 'u_b2b', mode: 'team' })
      state.users.set('u_b2b', {
        id: 'u_b2b',
        membershipTier: 'free',
        membershipSubscription: null,
      })
      state.activeTasksByUser.set('u_b2b', 50)

      await expect(assertWorkspaceBatchSizeAllowed('u_b2b', 100)).resolves.toBeUndefined()
      await expect(assertWorkspaceConcurrencyAllowed('u_b2b')).resolves.toBeUndefined()
    })
  })

  describe('computeConsolidatedLaborTax (pure shared tax module)', () => {
    it('returns 0 tax up to 800 CNY and applies marginal natural-month consolidation', () => {
      const exempt = computeConsolidatedLaborTax({
        priorMonthGrossCny: 0,
        priorMonthTaxCny: 0,
        requestGrossCny: 800,
      })
      expect(exempt.taxCny).toBe(0)
      expect(exempt.netCny).toBe(800)

      const secondDraw = computeConsolidatedLaborTax({
        priorMonthGrossCny: 800,
        priorMonthTaxCny: 0,
        requestGrossCny: 1200,
      })
      // Cumulative 2000 CNY -> (2000 - 800) * 20% = 240 CNY
      expect(secondDraw.cumulativeGrossCny).toBe(2000)
      expect(secondDraw.taxCny).toBe(240)
      expect(secondDraw.netCny).toBe(960)
    })
  })
})
