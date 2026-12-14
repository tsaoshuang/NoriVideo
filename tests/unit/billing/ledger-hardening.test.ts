import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Prisma } from '@prisma/client'

type BucketRow = {
  id: string
  userId: string
  sourceType: string
  sourceId: string | null
  initialPoints: number
  remainingPoints: number
  frozenPoints: number
  refundable: boolean
  reclaimable: boolean
  expiresAt: Date | null
  status: string
  priorityOrder: number
  metadata?: unknown
  createdAt: Date
}

type BalanceRow = {
  id: string
  userId: string
  balance: number
  frozenAmount: number
  totalSpent: number
  createdAt: Date
  updatedAt: Date
}

type FreezeRow = {
  id: string
  userId: string
  amount: number
  status: string
  source?: string | null
  taskId?: string | null
  requestId?: string | null
  idempotencyKey?: string | null
  metadata: string | null
  bucketAllocations: unknown
}

type TxRow = {
  id: string
  userId: string
  type: string
  amount: number
  balanceAfter: number
  description: string | null
  relatedId: string | null
  freezeId: string | null
  operatorId?: string | null
  idempotencyKey: string | null
  createdAt: Date
}

const state = vi.hoisted(() => ({
  users: new Map<string, { id: string; role: string; status: string; workspaceOwnerId: string | null; pointMode: string; dailyPointLimit: number | null }>(),
  balances: new Map<string, BalanceRow>(),
  buckets: new Map<string, BucketRow>(),
  freezes: new Map<string, FreezeRow>(),
  transactions: [] as TxRow[],
  locks: [] as string[],
  rawQueries: [] as Array<{ sql: string; values: unknown[] }>,
  bucketSeq: 1,
  txSeq: 1,
}))

const logErrorMock = vi.hoisted(() => vi.fn())

const prismaMock = vi.hoisted(() => {
  const applyIncDec = (current: number, op: unknown) => {
    if (typeof op === 'number') return op
    if (op && typeof op === 'object') {
      const rec = op as { increment?: number; decrement?: number }
      if (typeof rec.increment === 'number') return Math.round((current + rec.increment) * 1_000_000) / 1_000_000
      if (typeof rec.decrement === 'number') return Math.round((current - rec.decrement) * 1_000_000) / 1_000_000
    }
    return current
  }

  const getOrCreateBalance = (userId: string): BalanceRow => {
    let row = state.balances.get(userId)
    if (!row) {
      row = {
        id: `bal_${userId}`,
        userId,
        balance: 0,
        frozenAmount: 0,
        totalSpent: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
      state.balances.set(userId, row)
    }
    return row
  }

  const tx = {
    $queryRaw: vi.fn(async (sqlObj: { strings?: readonly string[]; values?: unknown[] }) => {
      const sql = (sqlObj?.strings || []).join('?').replace(/\s+/g, ' ').trim()
      const values = sqlObj?.values || []
      state.rawQueries.push({ sql, values })
      if (sql.includes('FROM user ')) {
        state.locks.push(`user:${values.join(',')}`)
        return values
          .map((id) => state.users.get(String(id)))
          .filter((u): u is NonNullable<typeof u> => Boolean(u))
      }
      if (sql.includes('FROM balance_freezes')) {
        state.locks.push(`freeze:${values.join(',')}`)
        const f = state.freezes.get(String(values[0] || ''))
        return f ? [f] : []
      }
      if (sql.includes('FROM user_balances')) {
        state.locks.push(`balance:${values.join(',')}`)
        return values.map((id) => ({ userId: String(id), balance: new Prisma.Decimal(getOrCreateBalance(String(id)).balance) }))
      }
      if (sql.includes('FROM credit_grant_buckets')) {
        state.locks.push(`bucket:${values.join(',')}`)
        return []
      }
      return []
    }),
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => state.users.get(where.id) || null),
      findMany: vi.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) => {
        const ids = where?.id?.in || []
        return ids.map((id) => state.users.get(id)).filter((u): u is NonNullable<typeof u> => Boolean(u))
      }),
    },
    userBalance: {
      findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => {
        const b = state.balances.get(where.userId)
        return b ? { ...b } : null
      }),
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { userId: string } }) => {
        return { ...getOrCreateBalance(where.userId) }
      }),
      create: vi.fn(async ({ data }: { data: { userId: string; balance?: number } }) => {
        const row = getOrCreateBalance(data.userId)
        row.balance = Number(data.balance ?? row.balance)
        return { ...row }
      }),
      upsert: vi.fn(async ({ where, create, update }: { where: { userId: string }; create: { balance?: number }; update: { balance?: unknown } }) => {
        const existing = state.balances.get(where.userId)
        if (!existing) {
          const row = getOrCreateBalance(where.userId)
          row.balance = Number(create.balance ?? 0)
          return { ...row }
        }
        if (update?.balance !== undefined) {
          existing.balance = applyIncDec(existing.balance, update.balance)
        }
        return { ...existing }
      }),
      update: vi.fn(async ({ where, data }: { where: { userId: string }; data: Record<string, unknown> }) => {
        const row = getOrCreateBalance(where.userId)
        if (data.balance !== undefined) row.balance = applyIncDec(row.balance, data.balance)
        if (data.frozenAmount !== undefined) row.frozenAmount = applyIncDec(row.frozenAmount, data.frozenAmount)
        if (data.totalSpent !== undefined) row.totalSpent = applyIncDec(row.totalSpent, data.totalSpent)
        return { ...row }
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { userId: string; balance?: { gte?: unknown } }; data: Record<string, unknown> }) => {
        const row = getOrCreateBalance(where.userId)
        const minNeed = where.balance?.gte !== undefined ? Number(where.balance.gte) : Number.NEGATIVE_INFINITY
        if (row.balance + 1e-9 < minNeed) return { count: 0 }
        if (data.balance !== undefined) row.balance = applyIncDec(row.balance, data.balance)
        if (data.frozenAmount !== undefined) row.frozenAmount = applyIncDec(row.frozenAmount, data.frozenAmount)
        return { count: 1 }
      }),
    },
    creditGrantBucket: {
      findMany: vi.fn(async ({ where, take }: { where?: Record<string, unknown>; take?: number }) => {
        let rows = Array.from(state.buckets.values())
        if (where?.userId) rows = rows.filter((b) => b.userId === where.userId)
        if (typeof where?.status === 'string') rows = rows.filter((b) => b.status === where.status)
        if (where?.id && typeof where.id === 'object' && 'gt' in (where.id as Record<string, unknown>)) {
          const gt = String((where.id as { gt: string }).gt)
          rows = rows.filter((b) => b.id > gt)
        }
        rows.sort((a, b) => a.id.localeCompare(b.id))
        return typeof take === 'number' ? rows.slice(0, take) : rows
      }),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const b = state.buckets.get(where.id)
        return b ? { ...b } : null
      }),
      create: vi.fn(async ({ data }: { data: Omit<BucketRow, 'id' | 'createdAt'> }) => {
        const id = `b_sync_${state.bucketSeq++}`
        const rec: BucketRow = {
          ...data,
          id,
          createdAt: new Date(),
        }
        state.buckets.set(id, rec)
        return { ...rec }
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const b = state.buckets.get(where.id)!
        if (data.remainingPoints !== undefined) b.remainingPoints = applyIncDec(b.remainingPoints, data.remainingPoints)
        if (data.frozenPoints !== undefined) b.frozenPoints = applyIncDec(b.frozenPoints, data.frozenPoints)
        if (typeof data.status === 'string') b.status = data.status
        return { ...b }
      }),
    },
    balanceFreeze: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; idempotencyKey?: string } }) => {
        if (where.id) return state.freezes.get(where.id) || null
        if (where.idempotencyKey) {
          for (const f of state.freezes.values()) {
            if (f.idempotencyKey === where.idempotencyKey) return f
          }
        }
        return null
      }),
      findMany: vi.fn(async ({ where }: { where?: { userId?: { in?: string[] }; status?: string } }) => {
        return Array.from(state.freezes.values()).filter((f) => {
          if (where?.userId?.in && !where.userId.in.includes(f.userId)) return false
          if (where?.status && f.status !== where.status) return false
          return true
        })
      }),
      groupBy: vi.fn(async ({ where }: { where?: { userId?: { in?: string[] }; status?: string } }) => {
        const byUser = new Map<string, number>()
        for (const f of state.freezes.values()) {
          if (where?.userId?.in && !where.userId.in.includes(f.userId)) continue
          if (where?.status && f.status !== where.status) continue
          byUser.set(f.userId, (byUser.get(f.userId) || 0) + f.amount)
        }
        return Array.from(byUser.entries()).map(([userId, amount]) => ({ userId, _sum: { amount } }))
      }),
      create: vi.fn(async ({ data }: { data: FreezeRow }) => {
        state.freezes.set(data.id, { ...data })
        return data
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; status: string }; data: { status?: string; amount?: unknown; bucketAllocations?: unknown } }) => {
        const f = state.freezes.get(where.id)
        if (!f || f.status !== where.status) return { count: 0 }
        if (typeof data.status === 'string') f.status = data.status
        if (data.amount !== undefined) f.amount = applyIncDec(f.amount, data.amount)
        if (data.bucketAllocations !== undefined) f.bucketAllocations = data.bucketAllocations
        return { count: 1 }
      }),
    },
    balanceTransaction: {
      findUnique: vi.fn(async ({ where }: { where: { userId_type_idempotencyKey?: { userId: string; type: string; idempotencyKey: string } } }) => {
        const key = where?.userId_type_idempotencyKey
        if (!key) return null
        return state.transactions.find(
          (t) => t.userId === key.userId && t.type === key.type && t.idempotencyKey === key.idempotencyKey,
        ) || null
      }),
      findFirst: vi.fn(async ({ where }: { where: { userId?: string; type?: string; idempotencyKey?: string } }) => {
        return state.transactions.find((t) =>
          (!where.userId || t.userId === where.userId)
          && (!where.type || t.type === where.type)
          && (!where.idempotencyKey || t.idempotencyKey === where.idempotencyKey),
        ) || null
      }),
      findMany: vi.fn(async ({ where }: { where?: { freezeId?: string; type?: string; userId?: { in?: string[] }; idempotencyKey?: { in?: string[] } } }) => {
        return state.transactions.filter((t) => {
          if (where?.freezeId && t.freezeId !== where.freezeId) return false
          if (where?.type && t.type !== where.type) return false
          if (where?.userId?.in && !where.userId.in.includes(t.userId)) return false
          if (where?.idempotencyKey?.in && (!t.idempotencyKey || !where.idempotencyKey.in.includes(t.idempotencyKey))) return false
          return true
        })
      }),
      groupBy: vi.fn(async ({ where }: { where?: { userId?: { in?: string[] }; type?: string } }) => {
        const byUser = new Map<string, number>()
        for (const t of state.transactions) {
          if (where?.userId?.in && !where.userId.in.includes(t.userId)) continue
          if (where?.type && t.type !== where.type) continue
          byUser.set(t.userId, (byUser.get(t.userId) || 0) + t.amount)
        }
        return Array.from(byUser.entries()).map(([userId, amount]) => ({ userId, _sum: { amount } }))
      }),
      create: vi.fn(async ({ data }: { data: Omit<TxRow, 'id' | 'createdAt'> }) => {
        const rec: TxRow = { ...data, id: `tx_${state.txSeq++}`, createdAt: new Date() }
        state.transactions.push(rec)
        return rec
      }),
      createMany: vi.fn(async ({ data }: { data: Array<Omit<TxRow, 'id' | 'createdAt'>> }) => {
        for (const item of data) {
          state.transactions.push({ ...item, id: `tx_${state.txSeq++}`, createdAt: new Date() })
        }
        return { count: data.length }
      }),
      upsert: vi.fn(async ({ where, create }: { where: { userId_type_idempotencyKey: { userId: string; type: string; idempotencyKey: string } }; create: Omit<TxRow, 'id' | 'createdAt'> }) => {
        const k = where.userId_type_idempotencyKey
        const existing = state.transactions.find(
          (t) => t.userId === k.userId && t.type === k.type && t.idempotencyKey === k.idempotencyKey,
        )
        if (existing) return existing
        const rec: TxRow = { ...create, id: `tx_${state.txSeq++}`, createdAt: new Date() }
        state.transactions.push(rec)
        return rec
      }),
    },
    project: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id })),
    },
    usageCost: {
      create: vi.fn(async () => ({})),
    },
  }

  return {
    prisma: {
      ...tx,
      $transaction: vi.fn(async <T>(fn: (client: typeof tx) => Promise<T>) => await fn(tx)),
    },
  }
})

vi.mock('@/lib/prisma', () => prismaMock)
vi.mock('@/lib/logging/core', () => ({
  logInfo: vi.fn(),
  logWarn: vi.fn(),
  logError: logErrorMock,
}))

import {
  allocateAccountPoints,
  allocateAccountPointsBulk,
  reclaimAccountPoints,
} from '@/lib/billing/credit-ledger'
import {
  expireDueCreditBuckets,
  settleBucketAllocationsInTx,
} from '@/lib/billing/credit-buckets'
import {
  confirmChargeWithRecord,
  freezeBalance,
  increasePendingFreezeAmount,
  rollbackFreeze,
} from '@/lib/billing/ledger'
import { DailyLimitExceededError } from '@/lib/billing/errors'

describe('billing ledger hardening (BILL-004, BILL-008, BILL-009, BILL-024, B2, B6)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.users.clear()
    state.balances.clear()
    state.buckets.clear()
    state.freezes.clear()
    state.transactions = []
    state.locks = []
    state.rawQueries = []
    state.bucketSeq = 1
    state.txSeq = 1
  })

  it('BILL-004: allocateAccountPoints syncs buckets FIFO (earliest expiry first) and reclaim preserves expiresAt without laundering', async () => {
    const expSoon = new Date('2026-12-10T00:00:00Z')
    state.users.set('mgr', { id: 'mgr', role: 'admin', status: 'active', workspaceOwnerId: null, pointMode: 'unlimited', dailyPointLimit: null })
    state.users.set('sub', { id: 'sub', role: 'member', status: 'active', workspaceOwnerId: 'mgr', pointMode: 'allocated', dailyPointLimit: null })
    state.balances.set('mgr', { id: 'bm', userId: 'mgr', balance: 15, frozenAmount: 0, totalSpent: 0, createdAt: new Date(), updatedAt: new Date() })
    state.balances.set('sub', { id: 'bs', userId: 'sub', balance: 0, frozenAmount: 0, totalSpent: 0, createdAt: new Date(), updatedAt: new Date() })

    state.buckets.set('b_perm', {
      id: 'b_perm', userId: 'mgr', sourceType: 'credit_pack', sourceId: 'ord_perm',
      initialPoints: 1000, remainingPoints: 1000, frozenPoints: 0, refundable: false, reclaimable: false,
      expiresAt: null, status: 'active', priorityOrder: 100, createdAt: new Date('2026-11-01T00:00:00Z'),
    })
    state.buckets.set('b_cycle', {
      id: 'b_cycle', userId: 'mgr', sourceType: 'subscription_cycle', sourceId: 'ord_sub',
      initialPoints: 500, remainingPoints: 500, frozenPoints: 0, refundable: false, reclaimable: false,
      expiresAt: expSoon, status: 'active', priorityOrder: 30, createdAt: new Date('2026-11-02T00:00:00Z'),
    })

    // Allocate 600 pts: must take all 500 expiring pts first, then 100 permanent pts
    await allocateAccountPoints('mgr', 'sub', 600, { operatorId: 'mgr', idempotencyKey: 'alloc-1' })

    expect(state.buckets.get('b_cycle')?.remainingPoints).toBe(0)
    expect(state.buckets.get('b_cycle')?.status).toBe('depleted')
    expect(state.buckets.get('b_perm')?.remainingPoints).toBe(900)

    const subBuckets = Array.from(state.buckets.values()).filter((b) => b.userId === 'sub')
    expect(subBuckets).toHaveLength(2)
    const subExpiring = subBuckets.find((b) => b.sourceType === 'subscription_cycle')!
    const subPerm = subBuckets.find((b) => b.sourceType === 'credit_pack')!
    expect(subExpiring.remainingPoints).toBe(500)
    expect(subExpiring.expiresAt?.toISOString()).toBe(expSoon.toISOString())
    expect(subExpiring.reclaimable).toBe(true)
    expect(subPerm.remainingPoints).toBe(100)
    expect(subPerm.expiresAt).toBeNull()

    // Reclaim 200 pts back: takes earliest-expiring from sub, preserves expSoon on mgr (cannot launder into permanent!)
    await reclaimAccountPoints('mgr', 'sub', 200, { operatorId: 'mgr', idempotencyKey: 'reclaim-1' })
    const mgrReclaimed = Array.from(state.buckets.values()).find(
      (b) => b.userId === 'mgr' && b.id !== 'b_perm' && b.id !== 'b_cycle',
    )!
    expect(mgrReclaimed.remainingPoints).toBe(200)
    expect(mgrReclaimed.sourceType).toBe('subscription_cycle')
    expect(mgrReclaimed.expiresAt?.toISOString()).toBe(expSoon.toISOString())
    expect(mgrReclaimed.reclaimable).toBe(true)
  })

  it('BILL-004: allocateAccountPointsBulk syncs expiring buckets FIFO across multiple targets', async () => {
    const exp = new Date('2026-12-20T00:00:00Z')
    state.users.set('mgr', { id: 'mgr', role: 'admin', status: 'active', workspaceOwnerId: null, pointMode: 'unlimited', dailyPointLimit: null })
    state.users.set('s1', { id: 's1', role: 'member', status: 'active', workspaceOwnerId: 'mgr', pointMode: 'allocated', dailyPointLimit: null })
    state.users.set('s2', { id: 's2', role: 'member', status: 'active', workspaceOwnerId: 'mgr', pointMode: 'allocated', dailyPointLimit: null })
    state.balances.set('mgr', { id: 'bm', userId: 'mgr', balance: 5, frozenAmount: 0, totalSpent: 0, createdAt: new Date(), updatedAt: new Date() })
    state.buckets.set('b_exp', {
      id: 'b_exp', userId: 'mgr', sourceType: 'subscription_cycle', sourceId: null,
      initialPoints: 500, remainingPoints: 500, frozenPoints: 0, refundable: false, reclaimable: false,
      expiresAt: exp, status: 'active', priorityOrder: 30, createdAt: new Date('2026-11-01T00:00:00Z'),
    })

    await allocateAccountPointsBulk({
      operatorId: 'mgr',
      targetUserIds: ['s1', 's2'],
      points: 200,
      idempotencyKey: 'bulk-1',
    })

    expect(state.buckets.get('b_exp')?.remainingPoints).toBe(100)
    const s1Bucket = Array.from(state.buckets.values()).find((b) => b.userId === 's1')!
    const s2Bucket = Array.from(state.buckets.values()).find((b) => b.userId === 's2')!
    expect(s1Bucket.remainingPoints).toBe(200)
    expect(s1Bucket.expiresAt?.toISOString()).toBe(exp.toISOString())
    expect(s2Bucket.remainingPoints).toBe(200)
    expect(s2Bucket.expiresAt?.toISOString()).toBe(exp.toISOString())
  })

  it('BILL-008 & B6: settleBucketAllocationsInTx zeros unallocated remainingPoints on expired bucket and expireDueCreditBuckets sweeps expiring_frozen + >20 pages', async () => {
    state.users.set('u1', { id: 'u1', role: 'personal', status: 'active', workspaceOwnerId: null, pointMode: 'unlimited', dailyPointLimit: null })
    state.balances.set('u1', { id: 'b1', userId: 'u1', balance: 1.0, frozenAmount: 2.0, totalSpent: 0, createdAt: new Date(), updatedAt: new Date() })
    const exp = new Date('2026-12-01T00:00:00Z')
    state.buckets.set('b_partial', {
      id: 'b_partial', userId: 'u1', sourceType: 'subscription_cycle', sourceId: null,
      initialPoints: 300, remainingPoints: 100, frozenPoints: 200, refundable: false, reclaimable: false,
      expiresAt: exp, status: 'active', priorityOrder: 30, createdAt: new Date('2026-11-01T00:00:00Z'),
    })

    // Settle 50 pts (¥0.50) after expiry -> remaining unallocated 100 pts MUST be zeroed & deducted idempotently!
    const settleRes = await settleBucketAllocationsInTx(
      prismaMock.prisma as never,
      'u1',
      [{ bucketId: 'b_partial', points: 200 }],
      2.0,
      0.5,
      new Date('2026-12-01T00:05:00Z'),
    )
    expect(settleRes).toEqual({ restorableCny: 0, forfeitedCny: 1.5 })
    expect(state.buckets.get('b_partial')?.remainingPoints).toBe(0)
    expect(state.buckets.get('b_partial')?.frozenPoints).toBe(0)
    expect(state.buckets.get('b_partial')?.status).toBe('expired')
    expect(state.balances.get('u1')?.balance).toBeCloseTo(0, 6)
    const expireTx = state.transactions.find((t) => t.idempotencyKey === 'bucket_expire:b_partial')
    expect(expireTx).toBeTruthy()
    expect(expireTx?.description).toContain('（-100 积分，非任务扣费）')

    // Now seed a stuck expiring_frozen bucket with leaked remainingPoints AND 4,250 active due buckets (>20 pages of 200)
    state.buckets.clear()
    state.transactions = []
    state.balances.set('u1', { id: 'b1', userId: 'u1', balance: 50, frozenAmount: 0, totalSpent: 0, createdAt: new Date(), updatedAt: new Date() })
    state.buckets.set('a_stuck_frozen', {
      id: 'a_stuck_frozen', userId: 'u1', sourceType: 'subscription_cycle', sourceId: null,
      initialPoints: 200, remainingPoints: 50, frozenPoints: 100, refundable: false, reclaimable: false,
      expiresAt: exp, status: 'expiring_frozen', priorityOrder: 30, createdAt: new Date('2026-11-01T00:00:00Z'),
    })
    for (let i = 0; i < 4250; i += 1) {
      const id = `z_${String(i).padStart(5, '0')}`
      state.buckets.set(id, {
        id, userId: 'u1', sourceType: 'subscription_cycle', sourceId: null,
        initialPoints: 1, remainingPoints: 1, frozenPoints: 0, refundable: false, reclaimable: false,
        expiresAt: exp, status: 'active', priorityOrder: 30, createdAt: new Date('2026-11-01T00:00:00Z'),
      })
    }

    const stats = await expireDueCreditBuckets(new Date('2026-12-01T00:10:00Z'))
    expect(stats.scanned).toBe(4251)
    expect(stats.expiringFrozen).toBe(1)
    expect(stats.expired).toBe(4250)
    expect(state.buckets.get('a_stuck_frozen')?.remainingPoints).toBe(0)
    expect(state.buckets.get('a_stuck_frozen')?.status).toBe('expiring_frozen')
    expect(state.buckets.get('z_04249')?.status).toBe('expired')
  })

  it('BILL-008: freezeBalance lazily expires due buckets before checking balance / allocating (eliminates 24h expired-spend window)', async () => {
    const yesterday = new Date(Date.now() - 60_000)
    state.users.set('u1', { id: 'u1', role: 'personal', status: 'active', workspaceOwnerId: null, pointMode: 'unlimited', dailyPointLimit: null })
    state.balances.set('u1', { id: 'b1', userId: 'u1', balance: 2.0, frozenAmount: 0, totalSpent: 0, createdAt: new Date(), updatedAt: new Date() })
    state.buckets.set('b_expired', {
      id: 'b_expired', userId: 'u1', sourceType: 'signup_trial', sourceId: null,
      initialPoints: 200, remainingPoints: 200, frozenPoints: 0, refundable: false, reclaimable: false,
      expiresAt: yesterday, status: 'active', priorityOrder: 10, createdAt: new Date('2026-11-01T00:00:00Z'),
    })

    const freezeId = await freezeBalance('u1', 1.0, { source: 'task' })
    expect(freezeId).toBeNull()
    expect(state.balances.get('u1')?.balance).toBeCloseTo(0, 6)
    expect(state.buckets.get('b_expired')?.status).toBe('expired')
    expect(state.buckets.get('b_expired')?.remainingPoints).toBe(0)
  })

  it('BILL-009: confirmChargeWithRecord & rollbackFreeze enforce canonical lock order (user -> freeze -> balance -> bucket) and retry P2034/1213 deadlocks', async () => {
    state.users.set('u_z', { id: 'u_z', role: 'member', status: 'active', workspaceOwnerId: 'u_a', pointMode: 'unlimited', dailyPointLimit: null })
    state.users.set('u_a', { id: 'u_a', role: 'admin', status: 'active', workspaceOwnerId: null, pointMode: 'unlimited', dailyPointLimit: null })
    state.balances.set('u_z', { id: 'bz', userId: 'u_z', balance: 0, frozenAmount: 2, totalSpent: 0, createdAt: new Date(), updatedAt: new Date() })
    state.balances.set('u_a', { id: 'ba', userId: 'u_a', balance: 8, frozenAmount: 0, totalSpent: 0, createdAt: new Date(), updatedAt: new Date() })
    state.buckets.set('b_2', {
      id: 'b_2', userId: 'u_z', sourceType: 'credit_pack', sourceId: null,
      initialPoints: 100, remainingPoints: 0, frozenPoints: 100, refundable: false, reclaimable: false,
      expiresAt: null, status: 'active', priorityOrder: 100, createdAt: new Date(),
    })
    state.buckets.set('b_1', {
      id: 'b_1', userId: 'u_z', sourceType: 'credit_pack', sourceId: null,
      initialPoints: 100, remainingPoints: 0, frozenPoints: 100, refundable: false, reclaimable: false,
      expiresAt: null, status: 'active', priorityOrder: 100, createdAt: new Date(),
    })
    state.freezes.set('f_order', {
      id: 'f_order', userId: 'u_z', amount: 2.0, status: 'pending', metadata: null,
      bucketAllocations: [{ bucketId: 'b_2', points: 100 }, { bucketId: 'b_1', points: 100 }],
    })

    // Simulate transient MySQL 1213 deadlock on confirmChargeWithRecord attempt 0
    const deadlock1213 = Object.assign(new Error('Deadlock found when trying to get lock; try restarting transaction'), {
      code: 'P2010',
      meta: { code: '1213' },
    })
    prismaMock.prisma.$transaction.mockRejectedValueOnce(deadlock1213)

    state.locks = []
    const confirmed = await confirmChargeWithRecord(
      'f_order',
      { projectId: 'p1', action: 'img', apiType: 'image', model: 'm1', quantity: 1, unit: 'image' },
      { chargedAmount: 1.5 },
    )
    expect(confirmed).toBe(true)
    expect(prismaMock.prisma.$transaction).toHaveBeenCalledTimes(2)
    // Verify canonical order: user -> balance_freezes -> user_balances -> credit_grant_buckets (sorted b_1,b_2)
    expect(state.locks).toEqual([
      'user:u_z',
      'freeze:f_order',
      'balance:u_z',
      'user:u_z',
      'balance:u_z',
      'bucket:b_1,b_2',
    ])
    expect(state.balances.get('u_z')?.balance).toBeCloseTo(0.5, 6)
    expect(state.balances.get('u_z')?.frozenAmount).toBeCloseTo(0, 6)
    expect(state.balances.get('u_z')?.totalSpent).toBeCloseTo(1.5, 6)

    // Verify bounded P2034 retry gives up after 3 attempts (2 retries)
    const p2034 = Object.assign(new Error('Transaction failed due to a write conflict or a deadlock'), { code: 'P2034' })
    prismaMock.prisma.$transaction
      .mockRejectedValueOnce(p2034)
      .mockRejectedValueOnce(p2034)
      .mockRejectedValueOnce(p2034)
    await expect(
      allocateAccountPoints('u_a', 'u_z', 100, { operatorId: 'u_a', idempotencyKey: 'deadlock-fail' }),
    ).rejects.toMatchObject({ code: 'P2034' })
  })

  it('B2: rollbackFreeze reverts auto-allocated funds & synced buckets from member back to manager without touching member own expiring bucket', async () => {
    const memberExp = new Date('2026-12-08T00:00:00Z')
    state.users.set('mgr', { id: 'mgr', role: 'admin', status: 'active', workspaceOwnerId: null, pointMode: 'unlimited', dailyPointLimit: null })
    state.users.set('child', { id: 'child', role: 'member', status: 'active', workspaceOwnerId: 'mgr', pointMode: 'unlimited', dailyPointLimit: null })
    state.balances.set('mgr', { id: 'bm', userId: 'mgr', balance: 10, frozenAmount: 0, totalSpent: 0, createdAt: new Date(), updatedAt: new Date() })
    state.balances.set('child', { id: 'bc', userId: 'child', balance: 2, frozenAmount: 0, totalSpent: 0, createdAt: new Date(), updatedAt: new Date() })

    state.buckets.set('b_mgr_perm', {
      id: 'b_mgr_perm', userId: 'mgr', sourceType: 'credit_pack', sourceId: 'ord_m',
      initialPoints: 1000, remainingPoints: 1000, frozenPoints: 0, refundable: false, reclaimable: false,
      expiresAt: null, status: 'active', priorityOrder: 100, createdAt: new Date('2026-11-01T00:00:00Z'),
    })
    state.buckets.set('b_child_exp', {
      id: 'b_child_exp', userId: 'child', sourceType: 'signup_trial', sourceId: null,
      initialPoints: 200, remainingPoints: 200, frozenPoints: 0, refundable: false, reclaimable: false,
      expiresAt: memberExp, status: 'active', priorityOrder: 10, createdAt: new Date('2026-11-02T00:00:00Z'),
    })

    // Freeze ¥5.00 on child -> uses ¥2.00 own expiring + ¥3.00 auto_allocate from mgr
    const freezeId = await freezeBalance('child', 5.0, { source: 'task' })
    expect(freezeId).toEqual(expect.any(String))
    expect(state.balances.get('mgr')?.balance).toBeCloseTo(7.0, 6)
    expect(state.balances.get('child')?.balance).toBeCloseTo(0, 6)
    expect(state.balances.get('child')?.frozenAmount).toBeCloseTo(5.0, 6)

    // Rollback freeze on failure -> child keeps ¥2.00 expiring bucket, mgr gets ¥3.00 permanent bucket & balance back!
    state.locks = []
    const ok = await rollbackFreeze(freezeId!)
    expect(ok).toBe(true)
    expect(state.balances.get('child')?.balance).toBeCloseTo(2.0, 6)
    expect(state.balances.get('child')?.frozenAmount).toBeCloseTo(0, 6)
    expect(state.balances.get('mgr')?.balance).toBeCloseTo(10.0, 6)

    // Member's own expiring bucket stays intact (not laundered or stolen to pay manager!)
    expect(state.buckets.get('b_child_exp')?.remainingPoints).toBe(200)
    expect(state.buckets.get('b_child_exp')?.expiresAt?.toISOString()).toBe(memberExp.toISOString())

    // Manager active bucket sum = 1000 pts (700 remaining in b_mgr_perm + 300 reverted permanent bucket)
    const mgrActivePts = Array.from(state.buckets.values())
      .filter((b) => b.userId === 'mgr' && b.status === 'active')
      .reduce((sum, b) => sum + b.remainingPoints, 0)
    expect(mgrActivePts).toBe(1000)

    // Paired auto_allocate_revert_out / in transactions exist
    expect(state.transactions.some((t) => t.type === 'auto_allocate_revert_out' && t.userId === 'child' && t.amount === -3)).toBe(true)
    expect(state.transactions.some((t) => t.type === 'auto_allocate_revert_in' && t.userId === 'mgr' && t.amount === 3)).toBe(true)
    // Lock order starts with sorted [child, mgr]
    expect(state.locks[0]).toBe('user:child,mgr')
  })

  it('B2 rare edge case: reverts available balance when member balance < revert amount and logs uncollectedRevertCny', async () => {
    state.users.set('mgr', { id: 'mgr', role: 'admin', status: 'active', workspaceOwnerId: null, pointMode: 'unlimited', dailyPointLimit: null })
    state.users.set('child', { id: 'child', role: 'member', status: 'active', workspaceOwnerId: 'mgr', pointMode: 'unlimited', dailyPointLimit: null })
    state.balances.set('mgr', { id: 'bm', userId: 'mgr', balance: 5, frozenAmount: 0, totalSpent: 0, createdAt: new Date(), updatedAt: new Date() })
    state.balances.set('child', { id: 'bc', userId: 'child', balance: -2, frozenAmount: 3, totalSpent: 0, createdAt: new Date(), updatedAt: new Date() })
    state.freezes.set('f_short', {
      id: 'f_short', userId: 'child', amount: 3, status: 'pending', metadata: null, bucketAllocations: null,
    })
    state.transactions.push({
      id: 'tx_aa', userId: 'child', type: 'auto_allocate_in', amount: 3, balanceAfter: 3,
      description: null, relatedId: 'mgr', freezeId: 'f_short', idempotencyKey: null, createdAt: new Date(),
    })

    const ok = await rollbackFreeze('f_short')
    expect(ok).toBe(true)
    // Restoring 3 onto -2 leaves only 1 available -> reverts 1 to mgr, logs uncollectedRevertCny: 2
    expect(state.balances.get('child')?.balance).toBeCloseTo(0, 6)
    expect(state.balances.get('mgr')?.balance).toBeCloseTo(6, 6)
    expect(logErrorMock).toHaveBeenCalledWith(
      '[Billing] auto_allocate revert short due to insufficient member balance',
      expect.objectContaining({
        freezeId: 'f_short',
        intendedRevertCny: 3,
        actualRevertCny: 1,
        uncollectedRevertCny: 2,
      }),
    )
  })

  it('BILL-024: increasePendingFreezeAmount enforces assertDailyLimit before expanding freeze', async () => {
    state.users.set('u1', { id: 'u1', role: 'personal', status: 'active', workspaceOwnerId: null, pointMode: 'unlimited', dailyPointLimit: 200 })
    state.balances.set('u1', { id: 'b1', userId: 'u1', balance: 10, frozenAmount: 1.5, totalSpent: 0, createdAt: new Date(), updatedAt: new Date() })
    state.freezes.set('f_limit', {
      id: 'f_limit', userId: 'u1', amount: 1.5, status: 'pending', metadata: null, bucketAllocations: null,
    })

    // Already 150 pts pending, daily limit 200 pts -> adding ¥1.00 (100 pts) hits 250 > 200 -> throws DailyLimitExceededError!
    await expect(increasePendingFreezeAmount('f_limit', 1.0)).rejects.toBeInstanceOf(DailyLimitExceededError)
    expect(state.freezes.get('f_limit')?.amount).toBe(1.5)
    expect(state.balances.get('u1')?.frozenAmount).toBe(1.5)

    // Adding ¥0.50 (50 pts) hits 200 <= 200 -> succeeds!
    await expect(increasePendingFreezeAmount('f_limit', 0.5)).resolves.toBe(true)
    expect(state.freezes.get('f_limit')?.amount).toBeCloseTo(2.0, 6)
  })
})
