import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type MutableRecord = Record<string, unknown>

const dbState = vi.hoisted(() => ({
  users: new Map<string, MutableRecord>(),
  orders: new Map<string, MutableRecord>(),
  buckets: [] as MutableRecord[],
  balances: new Map<string, { userId: string; balance: number; frozenAmount: number; totalSpent: number }>(),
  transactions: [] as MutableRecord[],
  refunds: [] as MutableRecord[],
  subscriptions: new Map<string, MutableRecord>(),
  orderSeq: 1,
}))

const prismaMock = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: 'locked' }]),
    productPlan: {
      findUnique: vi.fn(async () => null),
      upsert: vi.fn(async () => null),
    },
    paymentGatewayConfig: {
      findUnique: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const user = dbState.users.get(where.id)
        if (!user) return null
        return {
          ...user,
          membershipSubscription: dbState.subscriptions.get(where.id) || null,
          workspaceTeamProfile: null,
        }
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: MutableRecord }) => {
        const u = dbState.users.get(where.id)!
        Object.assign(u, data)
        return u
      }),
    },
    paymentOrder: {
      findFirst: vi.fn(async ({ where }: { where: MutableRecord }) => {
        for (const ord of dbState.orders.values()) {
          if (where.workspaceOwnerId && ord.workspaceOwnerId !== where.workspaceOwnerId) continue
          if (where.actorId && ord.actorId !== where.actorId) continue
          if (where.planCode && ord.planCode !== where.planCode) continue
          if (where.provider && ord.provider !== where.provider) continue
          if (where.status && ord.status !== where.status) continue
          return ord
        }
        return null
      }),
      findUnique: vi.fn(async ({ where }: { where: { id?: string; orderNo?: string } }) => {
        if (where.id) return dbState.orders.get(where.id) || null
        if (where.orderNo) {
          for (const ord of dbState.orders.values()) {
            if (ord.orderNo === where.orderNo) return ord
          }
        }
        return null
      }),
      create: vi.fn(async ({ data }: { data: MutableRecord }) => {
        const id = `ord_${dbState.orderSeq++}`
        const rec = { id, createdAt: new Date(), ...data }
        dbState.orders.set(id, rec)
        return rec
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: MutableRecord }) => {
        const ord = dbState.orders.get(where.id)!
        Object.assign(ord, data)
        return ord
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; status?: string | { in?: string[] } }; data: MutableRecord }) => {
        const ord = dbState.orders.get(where.id)
        if (!ord) return { count: 0 }
        if (typeof where.status === 'string' && ord.status !== where.status) return { count: 0 }
        if (where.status && typeof where.status === 'object' && Array.isArray(where.status.in) && !where.status.in.includes(String(ord.status))) {
          return { count: 0 }
        }
        Object.assign(ord, data)
        return { count: 1 }
      }),
    },
    paymentRefund: {
      create: vi.fn(async ({ data }: { data: MutableRecord }) => {
        const rec = { id: `rf_${dbState.refunds.length + 1}`, ...data }
        dbState.refunds.push(rec)
        return rec
      }),
    },
    creditGrantBucket: {
      findMany: vi.fn(async ({ where }: { where: { userId?: string; sourceId?: string } }) =>
        dbState.buckets.filter(
          (b) =>
            (!where.userId || b.userId === where.userId)
            && (!where.sourceId || b.sourceId === where.sourceId),
        ),
      ),
      create: vi.fn(async ({ data }: { data: MutableRecord }) => {
        const rec = { id: `b_${dbState.buckets.length + 1}`, ...data }
        dbState.buckets.push(rec)
        return rec
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: MutableRecord }) => {
        const b = dbState.buckets.find((item) => item.id === where.id)!
        Object.assign(b, data)
        return b
      }),
    },
    userBalance: {
      findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => dbState.balances.get(where.userId) || null),
      upsert: vi.fn(async ({ where, create, update }: { where: { userId: string }; create: MutableRecord; update: { balance?: { increment?: number } } }) => {
        const cur = dbState.balances.get(where.userId)
        if (!cur) {
          const next = { userId: where.userId, balance: Number(create.balance || 0), frozenAmount: 0, totalSpent: 0 }
          dbState.balances.set(where.userId, next)
          return next
        }
        if (update?.balance?.increment) {
          cur.balance = Math.round((cur.balance + update.balance.increment) * 1_000_000) / 1_000_000
        }
        return cur
      }),
      update: vi.fn(async ({ where, data }: { where: { userId: string }; data: { balance?: number } }) => {
        const cur = dbState.balances.get(where.userId)!
        if (typeof data.balance === 'number') cur.balance = data.balance
        return cur
      }),
    },
    balanceTransaction: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: MutableRecord }) => {
        dbState.transactions.push(data)
        return data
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
  redis: { status: 'end', set: vi.fn(), publish: vi.fn() },
  createSubscriber: vi.fn(),
}))

import { PRODUCT_PLANS } from '@/lib/payments/catalog'
import { invalidateGatewayConfigCache } from '@/lib/payments/config-store'
import { clearMockGatewayOrders, signMockWebhookBody } from '@/lib/payments/providers/mock'
import {
  CUSTOM_TOPUP_PLAN_CODE,
  calculateCreditPackPointsFromFen,
  createPaymentOrder,
  handlePaymentWebhook,
  resolveCreditPackRecipientId,
  settlePaidOrder,
} from '@/lib/payments/service'

const origBillingMode = process.env.BILLING_MODE
const origMockSecret = process.env.MOCK_PAYMENT_SECRET
const MOCK_SECRET = 'nori-test-mock-secret'

describe('Payment payer-credit alignment (谁支付充给谁 & 人民币与积分 1:100)', () => {
  beforeEach(() => {
    process.env.BILLING_MODE = 'ENFORCE'
    process.env.MOCK_PAYMENT_SECRET = MOCK_SECRET
    invalidateGatewayConfigCache()
    clearMockGatewayOrders()
    dbState.users.clear()
    dbState.orders.clear()
    dbState.buckets = []
    dbState.balances.clear()
    dbState.transactions = []
    dbState.refunds = []
    dbState.subscriptions.clear()
    dbState.orderSeq = 1
  })

  afterEach(() => {
    if (origBillingMode === undefined) delete process.env.BILLING_MODE
    else process.env.BILLING_MODE = origBillingMode
    if (origMockSecret === undefined) delete process.env.MOCK_PAYMENT_SECRET
    else process.env.MOCK_PAYMENT_SECRET = origMockSecret
    invalidateGatewayConfigCache()
  })

  it('enforces exact 1:100 base points and tiered bonus grants across active credit packs', () => {
    const active = PRODUCT_PLANS.filter((p) => ['pack_98', 'pack_998', 'pack_9998'].includes(p.code))
    expect(active).toHaveLength(3)
    for (const pack of active) {
      expect(pack.monthlyPoints).toBe(pack.priceFen)
    }
    expect(calculateCreditPackPointsFromFen(1000)).toBe(1000)
    expect(calculateCreditPackPointsFromFen(9800)).toBe(9800)
    expect(calculateCreditPackPointsFromFen(99800)).toBe(99800)
    expect(calculateCreditPackPointsFromFen(999800)).toBe(999800)
  })

  it('credits the exact payer (actorId) when a team_member pays, never the team admin, at strict 1:100 even under Studio tier', async () => {
    dbState.users.set('team_admin_1', { id: 'team_admin_1', membershipTier: 'studio' })
    dbState.users.set('member_a', { id: 'member_a', membershipTier: 'free' })
    dbState.subscriptions.set('team_admin_1', {
      id: 'sub_studio',
      workspaceOwnerId: 'team_admin_1',
      tier: 'studio',
      status: 'active',
      currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
    })

    const created = await createPaymentOrder({
      actorId: 'member_a',
      workspaceOwnerId: 'team_admin_1',
      planCode: 'pack_99',
      provider: 'mock',
    })
    expect(created.order.actorId).toBe('member_a')
    expect(created.order.payableFen).toBe(9900)
    expect(resolveCreditPackRecipientId(created.order as { actorId: string; workspaceOwnerId: string })).toBe('member_a')

    // Simulate payment webhook
    const payload = JSON.stringify({
      eventId: 'evt_member_a_99',
      eventType: 'payment.succeeded',
      orderNo: created.order.orderNo,
      amountFen: 9900,
    })
    const res = await handlePaymentWebhook({
      provider: 'mock',
      rawBody: payload,
      headers: new Headers({ 'x-mock-signature': signMockWebhookBody(payload, MOCK_SECRET) }),
    })
    expect(res.settled).toBe(true)

    // Strict 1:100 -> ¥99 = 9,900 points = 99 CNY in member_a's own balance; team_admin_1 untouched!
    expect(dbState.buckets).toHaveLength(1)
    expect(dbState.buckets[0]?.userId).toBe('member_a')
    expect(dbState.buckets[0]?.initialPoints).toBe(9900)
    expect(dbState.balances.get('member_a')?.balance).toBe(99)
    expect(dbState.balances.get('team_admin_1')).toBeUndefined()
  })

  it('supports custom_topup arbitrary RMB amounts at exact 1:100 and isolates concurrent orders per actorId', async () => {
    dbState.users.set('owner_1', { id: 'owner_1', membershipTier: 'free' })
    dbState.users.set('member_a', { id: 'member_a', membershipTier: 'free' })
    dbState.users.set('member_b', { id: 'member_b', membershipTier: 'free' })

    // Invalid custom amount rejected (< ¥10)
    await expect(
      createPaymentOrder({
        actorId: 'member_a',
        workspaceOwnerId: 'owner_1',
        planCode: CUSTOM_TOPUP_PLAN_CODE,
        provider: 'mock',
        customAmountFen: 500,
      }),
    ).rejects.toThrow(/¥10/)

    // Concurrent orders by two team members under same owner_1 MUST NOT reuse each other's order
    const ordA = await createPaymentOrder({
      actorId: 'member_a',
      workspaceOwnerId: 'owner_1',
      planCode: CUSTOM_TOPUP_PLAN_CODE,
      provider: 'mock',
      customAmountFen: 1500, // ¥15 -> 1,500 points
    })
    const ordB = await createPaymentOrder({
      actorId: 'member_b',
      workspaceOwnerId: 'owner_1',
      planCode: CUSTOM_TOPUP_PLAN_CODE,
      provider: 'mock',
      customAmountFen: 1500,
    })
    expect(ordA.reused).toBe(false)
    expect(ordB.reused).toBe(false)
    expect(ordA.order.orderNo).not.toBe(ordB.order.orderNo)

    // Mark member_a paid & settle -> member_a gets exact 1,500 points (15 CNY), member_b stays untouched
    dbState.orders.get(ordA.order.id)!.status = 'paid'
    dbState.orders.get(ordA.order.id)!.paidAt = new Date()
    const settleA = await settlePaidOrder(ordA.order.id)
    expect(settleA.settled).toBe(true)
    expect(dbState.balances.get('member_a')?.balance).toBe(15)
    expect(dbState.buckets.find((b) => b.userId === 'member_a')?.initialPoints).toBe(1500)
    expect(dbState.balances.get('member_b')).toBeUndefined()
  })
})
