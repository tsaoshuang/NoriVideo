import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dbState = vi.hoisted(() => ({
  users: new Map<string, any>(),
  orders: new Map<string, any>(),
  buckets: [] as any[],
  balances: new Map<string, any>(),
  transactions: [] as any[],
  subscriptions: new Map<string, any>(),
  orderSeq: 1,
}))

const prismaMock = vi.hoisted(() => {
  const tx: any = {
    $queryRaw: vi.fn(async () => [{ id: 'locked' }]),
    productPlan: {
      upsert: vi.fn(async ({ create }: any) => create),
      findUnique: vi.fn(async () => null),
    },
    paymentGatewayConfig: {
      findUnique: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
    user: {
      findUnique: vi.fn(async ({ where }: any) => {
        const u = dbState.users.get(where.id)
        if (!u) return null
        return {
          ...u,
          membershipSubscription: dbState.subscriptions.get(where.id) || null,
          workspaceTeamProfile: null,
        }
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const u = dbState.users.get(where.id)
        if (!u) throw new Error('User not found')
        Object.assign(u, data)
        return u
      }),
    },
    membershipSubscription: {
      findUnique: vi.fn(async ({ where }: any) => dbState.subscriptions.get(where.workspaceOwnerId) || null),
      upsert: vi.fn(async ({ where, create, update }: any) => {
        const existing = dbState.subscriptions.get(where.workspaceOwnerId)
        const next = existing ? { ...existing, ...update } : { id: `sub_${where.workspaceOwnerId}`, ...create }
        dbState.subscriptions.set(where.workspaceOwnerId, next)
        return next
      }),
    },
    paymentOrder: {
      findFirst: vi.fn(async () => null),
      findUnique: vi.fn(async ({ where }: any) => {
        if (where.id) return Array.from(dbState.orders.values()).find((o) => o.id === where.id) || null
        if (where.orderNo) return dbState.orders.get(where.orderNo) || null
        return null
      }),
      create: vi.fn(async ({ data }: any) => {
        const rec = { id: `ord_${dbState.orderSeq++}`, createdAt: new Date(), updatedAt: new Date(), ...data }
        dbState.orders.set(rec.orderNo, rec)
        return rec
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const found = Array.from(dbState.orders.values()).find((o) => o.id === where.id)
        if (!found) throw new Error('Order not found')
        Object.assign(found, data)
        return found
      }),
    },
    creditGrantBucket: {
      findFirst: vi.fn(async ({ where }: any) => {
        if (where?.idempotencyKey) return dbState.buckets.find((b) => b.idempotencyKey === where.idempotencyKey) || null
        return null
      }),
      findMany: vi.fn(async ({ where }: any) => dbState.buckets.filter((b) => (!where?.userId || b.userId === where.userId))),
      create: vi.fn(async ({ data }: any) => {
        const rec = { id: `bkt_${dbState.buckets.length + 1}`, createdAt: new Date(), ...data }
        dbState.buckets.push(rec)
        return rec
      }),
    },
    userBalance: {
      findUnique: vi.fn(async ({ where }: any) => dbState.balances.get(where.userId) || null),
      upsert: vi.fn(async ({ where, create, update }: any) => {
        const existing = dbState.balances.get(where.userId)
        if (!existing) {
          const rec = { userId: where.userId, balance: Number(create.balance ?? 0), frozenAmount: 0, totalSpent: 0 }
          dbState.balances.set(where.userId, rec)
          return rec
        }
        const inc = typeof update?.balance?.increment === 'number' ? update.balance.increment : 0
        existing.balance = Number(existing.balance) + inc
        return existing
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const existing = dbState.balances.get(where.userId)
        if (!existing) throw new Error('Balance not found')
        Object.assign(existing, data)
        return existing
      }),
    },
    balanceTransaction: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: any) => {
        dbState.transactions.push(data)
        return data
      }),
      upsert: vi.fn(async ({ create }: any) => {
        dbState.transactions.push(create)
        return create
      }),
    },
    paymentWebhookEvent: {
      create: vi.fn(async ({ data }: any) => ({ id: `wh_${Date.now()}`, ...data })),
      update: vi.fn(async () => ({})),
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

import { encodeQrMatrix } from '@/lib/qr/encode-qr'
import { resolveActiveMembershipDiscountRate } from '@/lib/billing/service'
import { MEMBERSHIP_TIER_POLICIES, listActiveProductPlans } from '@/lib/payments/catalog'
import { invalidateGatewayConfigCache } from '@/lib/payments/config-store'
import { clearMockGatewayOrders, signMockWebhookBody } from '@/lib/payments/providers/mock'
import {
  CUSTOM_TOPUP_PLAN_CODE,
  PACK_98_PLAN_CODE,
  PACK_998_PLAN_CODE,
  PACK_9998_PLAN_CODE,
  createPaymentOrder,
  handlePaymentWebhook,
  resolveRechargeMembershipGrant,
} from '@/lib/payments/service'

const origBillingMode = process.env.BILLING_MODE
const origMockSecret = process.env.MOCK_PAYMENT_SECRET
const MOCK_SECRET = 'nori-test-mock-secret'

async function settleMockOrder(orderNo: string, amountFen: number, eventId: string) {
  const payload = JSON.stringify({
    eventId,
    eventType: 'payment.succeeded',
    orderNo,
    amountFen,
  })
  return await handlePaymentWebhook({
    provider: 'mock',
    rawBody: payload,
    headers: new Headers({ 'x-mock-signature': signMockWebhookBody(payload, MOCK_SECRET) }),
  })
}

describe('QR encoder extended capacity (Versions 11..20 for long payment URLs)', () => {
  it('encodes 216-byte Lakala checkout URLs into a valid Version 11 QR matrix without throwing', () => {
    const lakalaUrl = `https://pay.lakala.com/r/0000?pageStyle%3DV2%26token%3DCCSSD${'A'.repeat(156)}`
    expect(lakalaUrl.length).toBe(216)
    const { version, size, modules } = encodeQrMatrix(lakalaUrl)
    expect(version).toBe(11)
    expect(size).toBe(61)
    expect(modules).toHaveLength(61)
    for (let i = 0; i < 7; i += 1) {
      expect(modules[0][i]).toBe(true)
      expect(modules[6][i]).toBe(true)
      expect(modules[0][size - 7 + i]).toBe(true)
      expect(modules[size - 7][i]).toBe(true)
    }
  })

  it('encodes long URLs up to 650 bytes cleanly across Versions 12..20', () => {
    const midUrl = `https://pay.example.com/checkout?token=${'x'.repeat(400)}`
    const mid = encodeQrMatrix(midUrl)
    expect(mid.version).toBeGreaterThanOrEqual(15)
    expect(mid.size).toBe(mid.version * 4 + 17)

    const longUrl = `https://pay.example.com/checkout?token=${'y'.repeat(610)}`
    const max = encodeQrMatrix(longUrl)
    expect(max.version).toBe(20)
    expect(max.size).toBe(97)
  })
})

describe('Unified 1.0x pricing & three-tier credit packs (¥98 / ¥998 / ¥9,998)', () => {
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

  it('enforces uniform 1.0x pricing across all accounts regardless of historical vip_90/vip_95 subscriptions', async () => {
    dbState.users.set('u_vip90', { id: 'u_vip90', membershipTier: 'vip_90' })
    dbState.subscriptions.set('u_vip90', {
      id: 'sub_old_vip90',
      workspaceOwnerId: 'u_vip90',
      tier: 'vip_90',
      status: 'active',
      discountRate: 0.9,
      currentPeriodEnd: new Date('2099-12-31T00:00:00Z'),
    })
    dbState.users.set('u_free', { id: 'u_free', membershipTier: 'free' })

    expect(await resolveActiveMembershipDiscountRate('u_vip90')).toBe(1.0)
    expect(await resolveActiveMembershipDiscountRate('u_free')).toBe(1.0)
    for (const policy of Object.values(MEMBERSHIP_TIER_POLICIES)) {
      expect(policy.discountRate).toBe(1.0)
      expect(policy.allow1080p).toBe(true)
      expect(policy.allowIntlModels).toBe(true)
      expect(policy.watermarkFree).toBe(true)
      expect(policy.maxConcurrency).toBe(20)
      expect(policy.maxBatchSize).toBe(50)
    }

    const activeCodes = listActiveProductPlans().map((p) => p.code)
    expect(activeCodes).toEqual(['pack_98', 'pack_998', 'pack_9998', 'custom_topup'])
  })

  it('settles pack_98 (9,800), pack_998 (103,800), pack_9998 (1,079,800), and custom ¥150 (15,000) without creating any discount membership', async () => {
    dbState.users.set('u1', { id: 'u1', membershipTier: 'free' })
    dbState.users.set('u2', { id: 'u2', membershipTier: 'free' })
    dbState.users.set('u3', { id: 'u3', membershipTier: 'free' })
    dbState.users.set('u4', { id: 'u4', membershipTier: 'free' })

    // 1. pack_98 -> 9,800 permanent points
    const o98 = await createPaymentOrder({
      actorId: 'u1',
      workspaceOwnerId: 'u1',
      planCode: PACK_98_PLAN_CODE,
      provider: 'mock',
    })
    expect(o98.order.payableFen).toBe(9800)
    const r98 = await settleMockOrder(o98.order.orderNo, 9800, 'evt_pack_98')
    expect(r98.settled).toBe(true)
    expect(dbState.buckets.find((b) => b.userId === 'u1')).toMatchObject({ initialPoints: 9800, expiresAt: null })
    expect(dbState.balances.get('u1')?.balance).toBe(98)
    expect(dbState.subscriptions.get('u1')).toBeUndefined()

    // 2. pack_998 -> 99,800 + 4,000 = 103,800 permanent points
    const o998 = await createPaymentOrder({
      actorId: 'u2',
      workspaceOwnerId: 'u2',
      planCode: PACK_998_PLAN_CODE,
      provider: 'mock',
    })
    expect(o998.order.payableFen).toBe(99800)
    const r998 = await settleMockOrder(o998.order.orderNo, 99800, 'evt_pack_998')
    expect(r998.settled).toBe(true)
    expect(dbState.buckets.find((b) => b.userId === 'u2')).toMatchObject({ initialPoints: 103800, expiresAt: null })
    expect(dbState.balances.get('u2')?.balance).toBe(1038)
    expect(dbState.subscriptions.get('u2')).toBeUndefined()
    expect(dbState.transactions.find((t) => t.userId === 'u2')?.description).toContain('99,800 + 加赠 4,000')

    // 3. pack_9998 -> 999,800 + 80,000 = 1,079,800 permanent points
    const o9998 = await createPaymentOrder({
      actorId: 'u3',
      workspaceOwnerId: 'u3',
      planCode: PACK_9998_PLAN_CODE,
      provider: 'mock',
    })
    expect(o9998.order.payableFen).toBe(999800)
    const r9998 = await settleMockOrder(o9998.order.orderNo, 999800, 'evt_pack_9998')
    expect(r9998.settled).toBe(true)
    expect(dbState.buckets.find((b) => b.userId === 'u3')).toMatchObject({ initialPoints: 1079800, expiresAt: null })
    expect(dbState.balances.get('u3')?.balance).toBe(10798)
    expect(dbState.subscriptions.get('u3')).toBeUndefined()

    // 4. Custom ¥150 -> exact 15,000 permanent points, zero bonus, no membership upgrade
    expect(resolveRechargeMembershipGrant({ code: CUSTOM_TOPUP_PLAN_CODE, kind: 'credit_pack', tier: 'pack', discountRate: 1.0 }, 500_000)).toBeNull()
    const oCustom = await createPaymentOrder({
      actorId: 'u4',
      workspaceOwnerId: 'u4',
      planCode: CUSTOM_TOPUP_PLAN_CODE,
      customAmountFen: 15_000,
      provider: 'mock',
    })
    const rCustom = await settleMockOrder(oCustom.order.orderNo, 15_000, 'evt_custom_150')
    expect(rCustom.settled).toBe(true)
    expect(dbState.buckets.find((b) => b.userId === 'u4')).toMatchObject({ initialPoints: 15000, expiresAt: null })
    expect(dbState.balances.get('u4')?.balance).toBe(150)
    expect(dbState.subscriptions.get('u4')).toBeUndefined()
  })
})

describe('User-facing billing UI contract (three-tier packs, zero membership/discount leftovers, WeCom QR)', () => {
  it('removes all VIP / 95折 / 9折 / supplier clutter and wires pack_98 / pack_998 / pack_9998 + SupportGroupQrCard', () => {
    const billingUi = readFileSync(path.join(process.cwd(), 'src/components/billing/BillingCenterClient.tsx'), 'utf8')
    const paywallUi = readFileSync(path.join(process.cwd(), 'src/components/billing/GlobalPaywallModal.tsx'), 'utf8')
    const shellUi = readFileSync(path.join(process.cwd(), 'src/components/frameos/FosShell.tsx'), 'utf8')

    for (const src of [billingUi, paywallUi]) {
      expect(src).not.toContain('拉卡拉')
      expect(src).not.toContain('默认支付渠道')
      expect(src).not.toContain('按月订阅')
      expect(src).not.toContain('按年订阅')
      expect(src).not.toContain('95折')
      expect(src).not.toContain('95 折')
      expect(src).not.toContain('9折')
      expect(src).not.toContain('9 折')
      expect(src).not.toContain('VIP')
      expect(src).not.toContain('vip_1000_95')
      expect(src).not.toContain('vip_5000_90')
      expect(src).toContain('QrCodeCanvas')
      expect(src).toContain('pack_98')
      expect(src).toContain('pack_998')
      expect(src).toContain('pack_9998')
      expect(src).toContain('SupportGroupQrCard')
    }

    expect(shellUi).not.toContain('95折')
    expect(shellUi).not.toContain('9折')
    expect(shellUi).not.toContain('会员与充值')
    expect(shellUi).toContain('算力充值')
    expect(shellUi).toContain('SupportGroupQrCard')
  })
})
