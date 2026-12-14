import { generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type MutableRecord = Record<string, unknown>

const dbState = vi.hoisted(() => ({
  users: new Map<string, MutableRecord>(),
  orders: new Map<string, MutableRecord>(),
  buckets: [] as MutableRecord[],
  balances: new Map<string, { userId: string; balance: number; frozenAmount: number; totalSpent: number }>(),
  transactions: [] as MutableRecord[],
  subscriptions: new Map<string, MutableRecord>(),
  locks: [] as string[],
  bucketUpdates: [] as MutableRecord[],
  balanceUpdates: [] as MutableRecord[],
  orderSeq: 1,
}))

const prismaMock = vi.hoisted(() => {
  const applyIncDec = (current: number, op: unknown) => {
    if (typeof op === 'number') return op
    if (op && typeof op === 'object') {
      const rec = op as { increment?: number; decrement?: number }
      if (typeof rec.increment === 'number') return current + rec.increment
      if (typeof rec.decrement === 'number') return current - rec.decrement
    }
    return current
  }

  const tx = {
    $queryRaw: vi.fn(async (sqlObj: { strings?: readonly string[]; values?: unknown[] }) => {
      const sql = (sqlObj?.strings || []).join('?').replace(/\s+/g, ' ').trim()
      dbState.locks.push(`${sql}:${(sqlObj?.values || []).join(',')}`)
      return [{ id: 'locked' }]
    }),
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
    membershipSubscription: {
      findUnique: vi.fn(async ({ where }: { where: { workspaceOwnerId: string } }) => dbState.subscriptions.get(where.workspaceOwnerId) || null),
      upsert: vi.fn(async ({ where, create, update }: { where: { workspaceOwnerId: string }; create: MutableRecord; update: MutableRecord }) => {
        const existing = dbState.subscriptions.get(where.workspaceOwnerId)
        const next = existing ? { ...existing, ...update } : { id: `sub_${where.workspaceOwnerId}`, ...create }
        dbState.subscriptions.set(where.workspaceOwnerId, next)
        return next
      }),
    },
    paymentOrder: {
      findFirst: vi.fn(async () => null),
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
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    creditGrantBucket: {
      findMany: vi.fn(async ({ where }: { where?: { userId?: string; sourceType?: string; status?: string } }) =>
        dbState.buckets.filter(
          (b) =>
            (!where?.userId || b.userId === where.userId)
            && (!where?.sourceType || b.sourceType === where.sourceType)
            && (!where?.status || b.status === where.status),
        ),
      ),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => dbState.buckets.find((b) => b.id === where.id) || null),
      create: vi.fn(async ({ data }: { data: MutableRecord }) => {
        const rec = { id: `b_${dbState.buckets.length + 1}`, createdAt: new Date(), ...data }
        dbState.buckets.push(rec)
        return rec
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: MutableRecord }) => {
        dbState.bucketUpdates.push({ id: where.id, data })
        const b = dbState.buckets.find((item) => item.id === where.id)!
        if (data.remainingPoints !== undefined) b.remainingPoints = applyIncDec(Number(b.remainingPoints), data.remainingPoints)
        if (typeof data.status === 'string') b.status = data.status
        if (data.expiresAt !== undefined) b.expiresAt = data.expiresAt
        return b
      }),
    },
    userBalance: {
      findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => dbState.balances.get(where.userId) || null),
      upsert: vi.fn(async ({ where, create, update }: { where: { userId: string }; create: MutableRecord; update: { balance?: unknown } }) => {
        const cur = dbState.balances.get(where.userId)
        if (!cur) {
          const next = { userId: where.userId, balance: Number(create.balance || 0), frozenAmount: 0, totalSpent: 0 }
          dbState.balances.set(where.userId, next)
          return next
        }
        if (update?.balance !== undefined) {
          cur.balance = Math.round(applyIncDec(cur.balance, update.balance) * 1_000_000) / 1_000_000
        }
        return cur
      }),
      update: vi.fn(async ({ where, data }: { where: { userId: string }; data: MutableRecord }) => {
        dbState.balanceUpdates.push({ userId: where.userId, data })
        const cur = dbState.balances.get(where.userId)!
        if (data.balance !== undefined) {
          cur.balance = Math.round(applyIncDec(cur.balance, data.balance) * 1_000_000) / 1_000_000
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
      upsert: vi.fn(async ({ create }: { create: MutableRecord }) => {
        dbState.transactions.push(create)
        return create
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

import { ApiError } from '@/lib/api-errors'
import { invalidateGatewayConfigCache } from '@/lib/payments/config-store'
import { wechatAdapter } from '@/lib/payments/providers/wechat'
import { alipayAdapter } from '@/lib/payments/providers/alipay'
import { createPaymentOrder, settlePaidOrder } from '@/lib/payments/service'

const origBillingMode = process.env.BILLING_MODE
const origAlipayKey = process.env.ALIPAY_PRIVATE_KEY
const origAlipayPubKey = process.env.ALIPAY_PUBLIC_KEY
const origAlipayAppId = process.env.ALIPAY_APP_ID

describe('payments R6-01, R7-01, and BILL-009 rollover hardening', () => {
  beforeEach(() => {
    process.env.BILLING_MODE = 'ENFORCE'
    invalidateGatewayConfigCache()
    dbState.users.clear()
    dbState.orders.clear()
    dbState.buckets = []
    dbState.balances.clear()
    dbState.transactions = []
    dbState.subscriptions.clear()
    dbState.locks = []
    dbState.bucketUpdates = []
    dbState.balanceUpdates = []
    dbState.orderSeq = 1
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    if (origBillingMode === undefined) delete process.env.BILLING_MODE
    else process.env.BILLING_MODE = origBillingMode
    if (origAlipayKey === undefined) delete process.env.ALIPAY_PRIVATE_KEY
    else process.env.ALIPAY_PRIVATE_KEY = origAlipayKey
    if (origAlipayPubKey === undefined) delete process.env.ALIPAY_PUBLIC_KEY
    else process.env.ALIPAY_PUBLIC_KEY = origAlipayPubKey
    if (origAlipayAppId === undefined) delete process.env.ALIPAY_APP_ID
    else process.env.ALIPAY_APP_ID = origAlipayAppId
    invalidateGatewayConfigCache()
  })

  it('R6-01: wechat and alipay adapters throw ApiError(EXTERNAL_ERROR) on timeout and connection failure', async () => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    })

    const timeoutErr = new DOMException('The operation timed out.', 'TimeoutError')
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      throw timeoutErr
    }))

    await expect(
      wechatAdapter.createCharge(
        {
          provider: 'wechat',
          enabled: true,
          sandbox: false,
          source: 'database',
          publicConfig: { appId: 'wx1', mchId: 'm1', serialNo: 's1' },
          secrets: { privateKey },
        },
        {
          orderNo: 'ORD_WX',
          amountFen: 100,
          subject: 'test',
          channel: 'native',
          notifyUrl: 'https://lanmiaoai.com/cb',
          expiresAt: new Date(Date.now() + 60_000),
        },
      ),
    ).rejects.toMatchObject({
      name: 'ApiError',
      code: 'EXTERNAL_ERROR',
      status: 502,
    })

    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    }))

    let caughtAli: unknown = null
    try {
      await alipayAdapter.queryOrder(
        {
          provider: 'alipay',
          enabled: true,
          sandbox: false,
          source: 'database',
          publicConfig: { appId: 'ali1', gatewayUrl: 'https://openapi.alipay.com/gateway.do' },
          secrets: { privateKey },
        },
        'ORD_ALI',
      )
    } catch (error) {
      caughtAli = error
    }
    expect(caughtAli).toBeInstanceOf(ApiError)
    expect((caughtAli as ApiError).code).toBe('EXTERNAL_ERROR')
  })

  it('R7-01: createPaymentOrder validates returnUrl same-origin and falls back on evil/cross-origin URLs', async () => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    })
    process.env.ALIPAY_APP_ID = '20210001'
    process.env.ALIPAY_PRIVATE_KEY = privateKey
    process.env.ALIPAY_PUBLIC_KEY = privateKey
    invalidateGatewayConfigCache()

    dbState.users.set('u1', { id: 'u1', membershipTier: 'free' })

    const readReturnUrlFromCheckout = (checkoutUrl: string) => {
      const parsed = new URL(checkoutUrl)
      return parsed.searchParams.get('return_url')
    }

    // 1. Same-origin absolute URL accepted
    const sameOrigin = await createPaymentOrder({
      actorId: 'u1',
      workspaceOwnerId: 'u1',
      planCode: 'pack_98',
      provider: 'alipay',
      origin: 'https://lanmiaoai.com',
      returnUrl: 'https://lanmiaoai.com/zh/billing?tab=orders',
    })
    expect(readReturnUrlFromCheckout(String(sameOrigin.order.checkoutUrl))).toBe(
      'https://lanmiaoai.com/zh/billing?tab=orders',
    )

    // 2. Safe relative path resolved against origin
    const relPath = await createPaymentOrder({
      actorId: 'u1',
      workspaceOwnerId: 'u1',
      planCode: 'pack_998',
      provider: 'alipay',
      origin: 'https://lanmiaoai.com',
      returnUrl: '/zh/billing?done=1',
    })
    expect(readReturnUrlFromCheckout(String(relPath.order.checkoutUrl))).toBe(
      'https://lanmiaoai.com/zh/billing?done=1',
    )

    // 3. Cross-origin / protocol-relative / javascript / userinfo URLs fall back to default
    const badUrls = [
      'https://evil.attacker.tld/steal',
      'https://lanmiaoai.com.evil.tld/phish',
      'http://lanmiaoai.com/downgrade',
      '//evil.attacker.tld/phish',
      'javascript:alert(1)',
      'https://user:pass@lanmiaoai.com/billing',
    ]
    for (const bad of badUrls) {
      const res = await createPaymentOrder({
        actorId: 'u1',
        workspaceOwnerId: 'u1',
        planCode: 'custom_topup',
        customAmountFen: 1500,
        provider: 'alipay',
        origin: 'https://lanmiaoai.com',
        returnUrl: bad,
      })
      const actual = readReturnUrlFromCheckout(String(res.order.checkoutUrl))
      expect(actual).toBe(`https://lanmiaoai.com/billing?orderNo=${encodeURIComponent(String(res.order.orderNo))}`)
    }
  })

  it('BILL-009: applyRolloverCapInTx acquires canonical locks and uses atomic decrement on bucket & userBalance', async () => {
    dbState.users.set('u_sub', { id: 'u_sub', membershipTier: 'creator' })
    dbState.balances.set('u_sub', { userId: 'u_sub', balance: 50, frozenAmount: 0, totalSpent: 0 })
    dbState.buckets.push({
      id: 'b_old_cycle',
      userId: 'u_sub',
      sourceType: 'subscription_cycle',
      sourceId: 'ord_prev',
      initialPoints: 5000,
      remainingPoints: 5000,
      frozenPoints: 0,
      expiresAt: new Date('2099-01-01T00:00:00Z'),
      status: 'active',
      priorityOrder: 30,
      createdAt: new Date('2026-11-01T00:00:00Z'),
    })
    dbState.orders.set('ord_upg', {
      id: 'ord_upg',
      orderNo: 'LM_UPG_1',
      workspaceOwnerId: 'u_sub',
      actorId: 'u_sub',
      planCode: 'pro_monthly',
      orderKind: 'subscription_upgrade',
      provider: 'mock',
      status: 'paid',
      payableFen: 29900,
      prorationCreditFen: 0,
      paidAt: new Date('2026-12-05T00:00:00Z'),
    })

    const res = await settlePaidOrder('ord_upg')
    expect(res.settled).toBe(true)

    expect(dbState.bucketUpdates[0]?.data).toMatchObject({
      remainingPoints: { decrement: 5000 },
      status: 'expired',
    })
    expect(dbState.balanceUpdates[0]?.data).toEqual({ balance: { decrement: 50 } })
    expect(dbState.locks.some((l) => l.includes('FROM user_balances'))).toBe(true)
    expect(dbState.locks.some((l) => l.includes('FROM credit_grant_buckets'))).toBe(true)
    expect(dbState.transactions.some((t) => t.type === 'subscription_expire' && String(t.description).includes('非任务扣费'))).toBe(true)
  })
})
