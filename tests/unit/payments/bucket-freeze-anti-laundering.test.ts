import { beforeEach, describe, expect, it, vi } from 'vitest'

type BucketRow = {
  id: string
  userId: string
  sourceType: string
  sourceId: string | null
  initialPoints: number
  remainingPoints: number
  frozenPoints: number
  expiresAt: Date | null
  status: string
  priorityOrder: number
  createdAt: Date
}

type FreezeRow = {
  id: string
  userId: string
  amount: number
  status: string
  metadata: string | null
  bucketAllocations: unknown
}

const state = vi.hoisted(() => ({
  buckets: new Map<string, BucketRow>(),
  freezes: new Map<string, FreezeRow>(),
  balance: {
    userId: 'u_trial',
    balance: 0,
    frozenAmount: 0,
    totalSpent: 0,
  },
  transactions: [] as Array<{ type: string; amount: number; balanceAfter: number; description: string | null }>,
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
    $queryRaw: vi.fn(async (sqlObj: { values?: unknown[] }) => {
      const id = String(sqlObj?.values?.[0] || '')
      const f = state.freezes.get(id)
      return f ? [f] : []
    }),
    userBalance: {
      findUnique: vi.fn(async ({ where }: { where: { userId: string } }) =>
        where.userId === state.balance.userId ? { ...state.balance } : null,
      ),
      upsert: vi.fn(async ({ create, update }: { create: typeof state.balance; update: Record<string, unknown> }) => {
        if (state.balance.balance === 0 && state.transactions.length === 0 && create) {
          state.balance.balance = Number(create.balance || 0)
        } else if (update?.balance !== undefined) {
          state.balance.balance = applyIncDec(state.balance.balance, update.balance)
        }
        return { ...state.balance }
      }),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (data.balance !== undefined) state.balance.balance = applyIncDec(state.balance.balance, data.balance)
        if (data.frozenAmount !== undefined) state.balance.frozenAmount = applyIncDec(state.balance.frozenAmount, data.frozenAmount)
        if (data.totalSpent !== undefined) state.balance.totalSpent = applyIncDec(state.balance.totalSpent, data.totalSpent)
        return { ...state.balance }
      }),
    },
    creditGrantBucket: {
      findMany: vi.fn(async ({ where }: { where?: { userId?: string; status?: string } }) => {
        const list = Array.from(state.buckets.values())
        return list.filter((b) => {
          if (where?.userId && b.userId !== where.userId) return false
          if (where?.status && b.status !== where.status) return false
          if (b.remainingPoints <= 0) return false
          return true
        })
      }),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => state.buckets.get(where.id) || null),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const b = state.buckets.get(where.id)!
        if (data.remainingPoints !== undefined) b.remainingPoints = applyIncDec(b.remainingPoints, data.remainingPoints)
        if (data.frozenPoints !== undefined) b.frozenPoints = applyIncDec(b.frozenPoints, data.frozenPoints)
        if (typeof data.status === 'string') b.status = data.status
        return { ...b }
      }),
    },
    balanceTransaction: {
      findUnique: vi.fn(async () => null),
      upsert: vi.fn(async ({ create }: { create: { type: string; amount: number; balanceAfter: number; description?: string | null } }) => {
        state.transactions.push({
          type: create.type,
          amount: Number(create.amount),
          balanceAfter: Number(create.balanceAfter),
          description: create.description ?? null,
        })
        return create
      }),
      create: vi.fn(async ({ data }: { data: { type: string; amount: number; balanceAfter: number; description?: string | null } }) => {
        state.transactions.push({
          type: data.type,
          amount: Number(data.amount),
          balanceAfter: Number(data.balanceAfter),
          description: data.description ?? null,
        })
        return data
      }),
    },
    balanceFreeze: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => state.freezes.get(where.id) || null),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; status: string }; data: { status: string } }) => {
        const f = state.freezes.get(where.id)
        if (!f || f.status !== where.status) return { count: 0 }
        f.status = data.status
        return { count: 1 }
      }),
    },
    usageCost: {
      create: vi.fn(async () => ({})),
    },
    project: {
      findUnique: vi.fn(async () => ({ userId: 'u_trial' })),
    },
    episode: {
      findUnique: vi.fn(async () => null),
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

import {
  allocateBucketsForFreezeInTx,
  expireDueCreditBuckets,
  rollbackBucketAllocationsInTx,
  settleBucketAllocationsInTx,
} from '@/lib/billing/credit-buckets'
import { rollbackFreeze, confirmChargeWithRecord } from '@/lib/billing/ledger'

describe('bucket freeze anti-laundering across 23:59 -> 00:05 expiry -> 00:06 rollback (Corner Case #4)', () => {
  beforeEach(() => {
    state.buckets.clear()
    state.freezes.clear()
    state.transactions = []
    state.balance = { userId: 'u_trial', balance: 3.0, frozenAmount: 0, totalSpent: 0 }
  })

  it('never launders expired trial credits into permanent balance on post-expiry rollback or partial refund', async () => {
    const expTime = new Date('2026-12-02T00:00:00Z')
    state.buckets.set('bucket_exp', {
      id: 'bucket_exp',
      userId: 'u_trial',
      sourceType: 'signup_trial',
      sourceId: null,
      initialPoints: 300,
      remainingPoints: 300,
      frozenPoints: 0,
      expiresAt: expTime,
      status: 'active',
      priorityOrder: 10,
      createdAt: new Date('2026-11-18T00:00:00Z'),
    })

    // 23:59 user starts a task freezing 200 pts (¥2.00)
    const t2359 = new Date('2026-12-01T23:59:00Z')
    const allocs = await allocateBucketsForFreezeInTx(
      prismaMock.prisma as never,
      'u_trial',
      2.0,
      t2359,
    )
    expect(allocs).toEqual([{ bucketId: 'bucket_exp', points: 200 }])
    state.balance.balance = 1.0
    state.balance.frozenAmount = 2.0

    state.freezes.set('freeze_2359', {
      id: 'freeze_2359',
      userId: 'u_trial',
      amount: 2.0,
      status: 'pending',
      metadata: null,
      bucketAllocations: allocs,
    })

    // 00:05 daily cleanup expires remaining 100 pts (¥1.00) -> balance becomes 0, bucket becomes expiring_frozen
    const t0005 = new Date('2026-12-02T00:05:00Z')
    const expStats = await expireDueCreditBuckets(t0005)
    expect(expStats.expiringFrozen).toBe(1)
    expect(expStats.forfeitedPoints).toBe(100)
    expect(state.balance.balance).toBeCloseTo(0, 6)
    expect(state.buckets.get('bucket_exp')?.remainingPoints).toBe(0)
    expect(state.buckets.get('bucket_exp')?.frozenPoints).toBe(200)
    expect(state.buckets.get('bucket_exp')?.status).toBe('expiring_frozen')

    // 00:06 task fails -> rollbackFreeze called AFTER bucket expiry!
    // Must release frozenAmount to 0 AND forfeit the 200 expired points instead of crediting balance!
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-02T00:06:00Z'))
    let ok = false
    try {
      ok = await rollbackFreeze('freeze_2359')
    } finally {
      vi.useRealTimers()
    }
    expect(ok).toBe(true)
    expect(state.balance.frozenAmount).toBeCloseTo(0, 6)
    expect(state.balance.balance).toBeCloseTo(0, 6) // ZERO laundered permanent balance!
    expect(state.buckets.get('bucket_exp')?.status).toBe('expired')
    expect(state.buckets.get('bucket_exp')?.remainingPoints).toBe(0)
    expect(state.buckets.get('bucket_exp')?.frozenPoints).toBe(0)
    expect(state.transactions.some((t) => t.type === 'subscription_expire' && t.amount === -2)).toBe(true)
  })

  it('preserves permanent bucket points while forfeiting expired bucket surplus on mixed settlement', async () => {
    const expTime = new Date('2026-12-02T00:00:00Z')
    state.buckets.set('bucket_exp', {
      id: 'bucket_exp',
      userId: 'u_trial',
      sourceType: 'subscription_cycle',
      sourceId: null,
      initialPoints: 100,
      remainingPoints: 100,
      frozenPoints: 0,
      expiresAt: expTime,
      status: 'active',
      priorityOrder: 30,
      createdAt: new Date('2026-11-02T00:00:00Z'),
    })
    state.buckets.set('bucket_perm', {
      id: 'bucket_perm',
      userId: 'u_trial',
      sourceType: 'credit_pack',
      sourceId: null,
      initialPoints: 100,
      remainingPoints: 100,
      frozenPoints: 0,
      expiresAt: null,
      status: 'active',
      priorityOrder: 100,
      createdAt: new Date('2026-11-03T00:00:00Z'),
    })
    state.balance = { userId: 'u_trial', balance: 2.0, frozenAmount: 0, totalSpent: 0 }

    // Freeze ¥1.50 (100 from expiring + 50 from permanent) at 23:59
    const allocs = await allocateBucketsForFreezeInTx(
      prismaMock.prisma as never,
      'u_trial',
      1.5,
      new Date('2026-12-01T23:59:00Z'),
    )
    expect(allocs).toEqual([
      { bucketId: 'bucket_exp', points: 100 },
      { bucketId: 'bucket_perm', points: 50 },
    ])
    state.balance.balance = 0.5
    state.balance.frozenAmount = 1.5
    state.freezes.set('freeze_mix', {
      id: 'freeze_mix',
      userId: 'u_trial',
      amount: 1.5,
      status: 'pending',
      metadata: null,
      bucketAllocations: allocs,
    })

    // Settle at 00:06 (after expiry of bucket_exp) for actual cost ¥0.30 (30 pts):
    // bucket_exp consumes 30, remaining 70 EXPIRED -> forfeited (NOT restored to balance!)
    // bucket_perm consumes 0, remaining 50 NOT expired -> restored (¥0.50 restored to balance!)
    const originalNow = Date.now
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-02T00:06:00Z'))
    try {
      await confirmChargeWithRecord(
        'freeze_mix',
        { projectId: 'p1', action: 'gen', apiType: 'image', model: 'nori::nori-image', quantity: 1, unit: 'image' },
        { chargedAmount: 0.3 },
      )
    } finally {
      vi.useRealTimers()
      Date.now = originalNow
    }

    expect(state.balance.frozenAmount).toBeCloseTo(0, 6)
    expect(state.balance.totalSpent).toBeCloseTo(0.3, 6)
    // Balance was 0.50 (permanent remaining) + 0.50 (restored from permanent frozen) = 1.00;
    // The 0.70 unspent from bucket_exp is FORFEITED!
    expect(state.balance.balance).toBeCloseTo(1.0, 6)
    expect(state.buckets.get('bucket_exp')?.status).toBe('expired')
    expect(state.buckets.get('bucket_perm')?.remainingPoints).toBe(100)
  })

  it('handles direct rollbackBucketAllocationsInTx computation deterministically', async () => {
    const expBucket: BucketRow = {
      id: 'b1',
      userId: 'u_trial',
      sourceType: 'signup_trial',
      sourceId: null,
      initialPoints: 50,
      remainingPoints: 0,
      frozenPoints: 50,
      expiresAt: new Date('2026-12-01T00:00:00Z'),
      status: 'expiring_frozen',
      priorityOrder: 10,
      createdAt: new Date('2026-11-17T00:00:00Z'),
    }
    state.buckets.set('b1', expBucket)
    const res = await rollbackBucketAllocationsInTx(
      prismaMock.prisma as never,
      'u_trial',
      [{ bucketId: 'b1', points: 50 }],
      0.5,
      new Date('2026-12-01T00:05:00Z'),
    )
    expect(res).toEqual({ restorableCny: 0, forfeitedCny: 0.5 })
    const settleMixed = await settleBucketAllocationsInTx(
      prismaMock.prisma as never,
      'u_trial',
      [],
      1.0,
      0.2,
      new Date('2026-12-01T00:05:00Z'),
    )
    expect(settleMixed).toEqual({ restorableCny: 0.8, forfeitedCny: 0 })
  })
})
