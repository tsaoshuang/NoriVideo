import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { Prisma } from '@prisma/client'

type MutableRecord = Record<string, unknown>

const dbState = vi.hoisted(() => ({
  users: new Map<string, MutableRecord>(),
  orders: new Map<string, MutableRecord>(),
  webhookKeys: new Set<string>(),
  webhooks: [] as MutableRecord[],
  refunds: [] as MutableRecord[],
  subscriptions: new Map<string, MutableRecord>(),
  teamProfiles: new Map<string, MutableRecord>(),
  buckets: [] as MutableRecord[],
  balances: new Map<string, { userId: string; balance: number; frozenAmount: number; totalSpent: number }>(),
  transactions: [] as MutableRecord[],
  phoneLedgers: new Map<string, MutableRecord>(),
  subaccountCount: 0,
}))

const prismaMock = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: 'locked' }]),
    paymentOrder: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; orderNo?: string } }) => {
        if (where.id) return dbState.orders.get(where.id) || null
        if (where.orderNo) {
          for (const ord of dbState.orders.values()) {
            if (ord.orderNo === where.orderNo) return ord
          }
        }
        return null
      }),
      findFirst: vi.fn(async ({ where }: { where: { workspaceOwnerId?: string; id?: { not?: string }; status?: string; planCode?: string } }) => {
        for (const ord of dbState.orders.values()) {
          if (where.workspaceOwnerId && ord.workspaceOwnerId !== where.workspaceOwnerId) continue
          if (where.id?.not && ord.id === where.id.not) continue
          if (where.status && ord.status !== where.status) continue
          if (where.planCode && ord.planCode !== where.planCode) continue
          return ord
        }
        return null
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: MutableRecord }) => {
        const ord = dbState.orders.get(where.id)!
        Object.assign(ord, data)
        return ord
      }),
    },
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const user = dbState.users.get(where.id)
        if (!user) return null
        return {
          ...user,
          membershipSubscription: dbState.subscriptions.get(where.id) || null,
          workspaceTeamProfile: dbState.teamProfiles.get(where.id) || null,
        }
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: MutableRecord }) => {
        const user = dbState.users.get(where.id)!
        Object.assign(user, data)
        return user
      }),
      count: vi.fn(async () => dbState.subaccountCount),
    },
    productPlan: {
      findUnique: vi.fn(async () => null),
      upsert: vi.fn(async () => null),
    },
    paymentGatewayConfig: {
      findUnique: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
    paymentWebhookEvent: {
      create: vi.fn(async ({ data }: { data: { provider: string; eventId: string } & MutableRecord }) => {
        const key = `${data.provider}:${data.eventId}`
        if (dbState.webhookKeys.has(key)) {
          throw new Prisma.PrismaClientKnownRequestError('Duplicate event', { code: 'P2002', clientVersion: '6.19.2' })
        }
        dbState.webhookKeys.add(key)
        const rec = { id: `wh_${dbState.webhooks.length + 1}`, ...data }
        dbState.webhooks.push(rec)
        return rec
      }),
      update: vi.fn(async () => ({})),
    },
    paymentRefund: {
      create: vi.fn(async ({ data }: { data: MutableRecord }) => {
        const rec = { id: `rf_${dbState.refunds.length + 1}`, ...data }
        dbState.refunds.push(rec)
        return rec
      }),
    },
    membershipSubscription: {
      findMany: vi.fn(async ({ where }: { where?: { status?: string; currentPeriodEnd?: { lte?: Date }; billingCycle?: string } }) => {
        const now = where?.currentPeriodEnd?.lte
        const list: MutableRecord[] = []
        for (const sub of dbState.subscriptions.values()) {
          if (where?.status && sub.status !== where.status) continue
          if (where?.billingCycle && sub.billingCycle !== where.billingCycle) continue
          if (now && (!(sub.currentPeriodEnd instanceof Date) || sub.currentPeriodEnd.getTime() > now.getTime())) continue
          list.push(sub)
        }
        return list
      }),
      upsert: vi.fn(async ({ where, create, update }: { where: { workspaceOwnerId: string }; create: MutableRecord; update: MutableRecord }) => {
        const existing = dbState.subscriptions.get(where.workspaceOwnerId)
        const next = existing ? { ...existing, ...update } : { id: `sub_${where.workspaceOwnerId}`, ...create }
        dbState.subscriptions.set(where.workspaceOwnerId, next)
        return next
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: MutableRecord }) => {
        for (const [k, sub] of dbState.subscriptions.entries()) {
          if (sub.id === where.id) {
            const next = { ...sub, ...data }
            dbState.subscriptions.set(k, next)
            return next
          }
        }
        return null
      }),
    },
    workspaceTeamProfile: {
      upsert: vi.fn(async ({ where, create, update }: { where: { userId: string }; create: MutableRecord; update: MutableRecord }) => {
        const existing = dbState.teamProfiles.get(where.userId)
        const next = existing ? { ...existing, ...update } : { id: `tp_${where.userId}`, ...create }
        dbState.teamProfiles.set(where.userId, next)
        return next
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { userId: string }; data: MutableRecord }) => {
        const existing = dbState.teamProfiles.get(where.userId)
        if (!existing) return { count: 0 }
        Object.assign(existing, data)
        return { count: 1 }
      }),
    },
    creditGrantBucket: {
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: { data: MutableRecord }) => {
        const rec = { id: `b_${dbState.buckets.length + 1}`, ...data }
        dbState.buckets.push(rec)
        return rec
      }),
    },
    userBalance: {
      upsert: vi.fn(async ({ where, create, update }: { where: { userId: string }; create: MutableRecord; update: { balance?: { increment?: number } } }) => {
        const cur = dbState.balances.get(where.userId)
        if (!cur) {
          const next = { userId: where.userId, balance: Number(create.balance || 0), frozenAmount: 0, totalSpent: 0 }
          dbState.balances.set(where.userId, next)
          return next
        }
        if (update?.balance?.increment) {
          cur.balance += update.balance.increment
        }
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
    phoneEligibilityLedger: {
      findUnique: vi.fn(async ({ where }: { where: { phoneHash: string } }) => dbState.phoneLedgers.get(where.phoneHash) || null),
      upsert: vi.fn(async ({ where, create, update }: { where: { phoneHash: string }; create: MutableRecord; update: MutableRecord }) => {
        const cur = dbState.phoneLedgers.get(where.phoneHash)
        const next = cur ? { ...cur, ...update } : { ...create }
        dbState.phoneLedgers.set(where.phoneHash, next)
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
  redis: { status: 'end', set: vi.fn(), publish: vi.fn() },
  createSubscriber: vi.fn(),
}))

import { generateKeyPairSync } from 'node:crypto'
import { invalidateGatewayConfigCache } from '@/lib/payments/config-store'
import { signAlipayParams, alipayAdapter } from '@/lib/payments/providers/alipay'
import { clearMockGatewayOrders, setMockGatewayOrderState, signMockWebhookBody } from '@/lib/payments/providers/mock'
import {
  OutOfOrderRefundDeferredError,
  handlePaymentWebhook,
  processExpiredSubscriptionsAndGrants,
} from '@/lib/payments/service'

const MOCK_SECRET = 'nori-mock-payment-secret'
const origMockSecret = process.env.MOCK_PAYMENT_SECRET

describe('webhooks, out-of-order refunds, double-pay, studio upgrades & expiry freeze', () => {
  beforeEach(() => {
    process.env.MOCK_PAYMENT_SECRET = MOCK_SECRET
    invalidateGatewayConfigCache()
    dbState.users.clear()
    dbState.orders.clear()
    dbState.webhookKeys.clear()
    dbState.webhooks = []
    dbState.refunds = []
    dbState.subscriptions.clear()
    dbState.teamProfiles.clear()
    dbState.buckets = []
    dbState.balances.clear()
    dbState.transactions = []
    dbState.phoneLedgers.clear()
    dbState.subaccountCount = 0
    clearMockGatewayOrders()
  })

  afterEach(() => {
    if (origMockSecret === undefined) delete process.env.MOCK_PAYMENT_SECRET
    else process.env.MOCK_PAYMENT_SECRET = origMockSecret
    invalidateGatewayConfigCache()
  })

  it('verifies Alipay RSA2 signature and rejects forged webhooks', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    })
    const params: Record<string, string> = {
      app_id: '20210001',
      notify_id: 'evt_ali_1',
      out_trade_no: 'LM20260101',
      trade_no: '20260101999',
      trade_status: 'TRADE_SUCCESS',
      total_amount: '99.00',
      sign_type: 'RSA2',
    }
    params.sign = signAlipayParams(params, privateKey, false)
    const rawBody = new URLSearchParams(params).toString()

    const validRes = await alipayAdapter.verifyWebhook(
      {
        provider: 'alipay',
        enabled: true,
        sandbox: false,
        source: 'database',
        publicConfig: { appId: '20210001' },
        secrets: { privateKey, alipayPublicKey: publicKey },
      },
      rawBody,
      new Headers(),
    )
    expect(validRes.verified).toBe(true)
    expect(validRes.event?.eventType).toBe('payment.succeeded')
    expect(validRes.event?.amountFen).toBe(9900)

    const tamperedBody = rawBody.replace('total_amount=99.00', 'total_amount=0.01')
    const invalidRes = await alipayAdapter.verifyWebhook(
      {
        provider: 'alipay',
        enabled: true,
        sandbox: false,
        source: 'database',
        publicConfig: { appId: '20210001' },
        secrets: { privateKey, alipayPublicKey: publicKey },
      },
      tamperedBody,
      new Headers(),
    )
    expect(invalidRes.verified).toBe(false)
  })

  it('rejects invalid mock signature and deduplicates replayed webhooks', async () => {
    dbState.users.set('u_1', { id: 'u_1', phoneHash: 'ph_1', membershipTier: 'free', ahaOfferUsedAt: null })
    dbState.orders.set('ord_1', {
      id: 'ord_1',
      orderNo: 'LM_STUDIO_1',
      workspaceOwnerId: 'u_1',
      actorId: 'u_1',
      planCode: 'studio_monthly',
      orderKind: 'subscription_new',
      provider: 'mock',
      status: 'pending',
      payableFen: 99900,
      paidAt: null,
    })

    const payload = JSON.stringify({
      eventId: 'evt_studio_1',
      eventType: 'payment.succeeded',
      orderNo: 'LM_STUDIO_1',
      amountFen: 99900,
    })

    const bad = await handlePaymentWebhook({
      provider: 'mock',
      rawBody: payload,
      headers: new Headers({ 'x-mock-signature': 'deadbeef'.repeat(8) }),
    })
    expect(bad.accepted).toBe(false)
    expect(bad.statusCode).toBe(400)

    const validHeaders = new Headers({ 'x-mock-signature': signMockWebhookBody(payload, MOCK_SECRET) })
    const first = await handlePaymentWebhook({ provider: 'mock', rawBody: payload, headers: validHeaders })
    expect(first.accepted).toBe(true)
    expect(first.settled).toBe(true)
    expect(dbState.orders.get('ord_1')?.status).toBe('settled')
    // Corner Case #1: Studio upgrades personal workspace in-place to team mode with 5 seats
    expect(dbState.teamProfiles.get('u_1')?.mode).toBe('team')
    expect(dbState.teamProfiles.get('u_1')?.seatLimit).toBe(5)
    expect(dbState.buckets[0]?.initialPoints).toBe(82000)

    const replay = await handlePaymentWebhook({ provider: 'mock', rawBody: payload, headers: validHeaders })
    expect(replay.accepted).toBe(true)
    expect(replay.duplicate).toBe(true)
    expect(dbState.buckets).toHaveLength(1)
  })

  it('handles Corner Case #11 out-of-order refund arrival before payment.succeeded with ZERO credits granted', async () => {
    dbState.users.set('u_2', { id: 'u_2', membershipTier: 'free' })
    dbState.orders.set('ord_2', {
      id: 'ord_2',
      orderNo: 'LM_OOO_REFUND',
      workspaceOwnerId: 'u_2',
      actorId: 'u_2',
      planCode: 'pro_monthly',
      orderKind: 'subscription_new',
      provider: 'mock',
      status: 'pending',
      payableFen: 29900,
    })

    // Upstream hasn't synchronized yet -> throw deferred error (HTTP 500 trigger retry)
    setMockGatewayOrderState('LM_OOO_REFUND', { status: 'pending' })
    const raw1 = JSON.stringify({ eventId: 'evt_rf_wait', eventType: 'refund.succeeded', orderNo: 'LM_OOO_REFUND', amountFen: 29900 })
    await expect(
      handlePaymentWebhook({
        provider: 'mock',
        rawBody: raw1,
        headers: new Headers({ 'x-mock-signature': signMockWebhookBody(raw1, MOCK_SECRET) }),
      }),
    ).rejects.toBeInstanceOf(OutOfOrderRefundDeferredError)

    // Upstream synced as refunded -> straight paid -> refunded atomic close without granting any points!
    setMockGatewayOrderState('LM_OOO_REFUND', { status: 'refunded', providerTradeNo: 'TR_OOO', paidAmountFen: 29900 })
    const raw2 = JSON.stringify({ eventId: 'evt_rf_done', eventType: 'refund.succeeded', orderNo: 'LM_OOO_REFUND', amountFen: 29900 })
    const res = await handlePaymentWebhook({
      provider: 'mock',
      rawBody: raw2,
      headers: new Headers({ 'x-mock-signature': signMockWebhookBody(raw2, MOCK_SECRET) }),
    })
    expect(res.outOfOrderRefundResolved).toBe(true)
    expect(dbState.orders.get('ord_2')?.status).toBe('refunded')
    expect(dbState.buckets).toHaveLength(0)
    expect(dbState.subscriptions.size).toBe(0)
    expect(dbState.refunds).toHaveLength(1)
  })

  it('auto-refunds concurrent double-pay on exclusive Aha offer (Corner Case #6)', async () => {
    dbState.users.set('u_3', { id: 'u_3', membershipTier: 'creator' })
    dbState.orders.set('ord_aha_ok', {
      id: 'ord_aha_ok',
      orderNo: 'LM_AHA_1',
      workspaceOwnerId: 'u_3',
      actorId: 'u_3',
      planCode: 'creator_aha_monthly',
      orderKind: 'subscription_new',
      provider: 'mock',
      status: 'settled',
      payableFen: 7900,
    })
    dbState.orders.set('ord_aha_dup', {
      id: 'ord_aha_dup',
      orderNo: 'LM_AHA_2',
      workspaceOwnerId: 'u_3',
      actorId: 'u_3',
      planCode: 'creator_aha_monthly',
      orderKind: 'subscription_new',
      provider: 'mock',
      status: 'pending',
      payableFen: 7900,
    })

    const raw = JSON.stringify({
      eventId: 'evt_dup_aha',
      eventType: 'payment.succeeded',
      orderNo: 'LM_AHA_2',
      amountFen: 7900,
    })
    const res = await handlePaymentWebhook({
      provider: 'mock',
      rawBody: raw,
      headers: new Headers({ 'x-mock-signature': signMockWebhookBody(raw, MOCK_SECRET) }),
    })

    expect(res.duplicateAutoRefunded).toBe(true)
    expect(dbState.orders.get('ord_aha_dup')?.status).toBe('refunded')
    expect(dbState.orders.get('ord_aha_dup')?.orderKind).toBe('duplicate_auto_refund')
    expect(dbState.refunds[0]?.amountFen).toBe(7900)
    expect(dbState.buckets).toHaveLength(0)
  })

  it('freezes Studio team seats instead of wiping team when active subaccounts exist on expiry (Corner Case #2)', async () => {
    dbState.users.set('u_studio', { id: 'u_studio', membershipTier: 'studio' })
    dbState.teamProfiles.set('u_studio', { id: 'tp_1', userId: 'u_studio', mode: 'team', seatLimit: 5, teamSeatsFrozen: false })
    dbState.subscriptions.set('u_studio', {
      id: 'sub_studio',
      workspaceOwnerId: 'u_studio',
      tier: 'studio',
      status: 'active',
      billingCycle: 'monthly',
      planCode: 'studio_monthly',
      currentPeriodEnd: new Date('2026-12-01T00:00:00Z'),
    })
    dbState.subaccountCount = 3

    await processExpiredSubscriptionsAndGrants(new Date('2026-12-02T00:00:00Z'))

    expect(dbState.subscriptions.get('u_studio')?.status).toBe('expired')
    expect(dbState.users.get('u_studio')?.membershipTier).toBe('free')
    expect(dbState.teamProfiles.get('u_studio')?.mode).toBe('team')
    expect(dbState.teamProfiles.get('u_studio')?.teamSeatsFrozen).toBe(true)
  })
})
