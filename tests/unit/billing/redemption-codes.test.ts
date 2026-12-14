import { beforeEach, describe, expect, it, vi } from 'vitest'

interface MockUserRow {
  id: string
  name: string | null
  status: string
  phoneMasked: string | null
  phoneEncrypted: string | null
}

interface MockRedemptionCodeRow {
  id: string
  code: string
  label: string | null
  points: number
  maxUses: number
  usedCount: number
  maxUsesPerUser: number
  status: string
  expiresAt: Date | null
  createdByUserId: string
  createdAt: Date
  updatedAt: Date
}

interface MockRedemptionRecordRow {
  id: string
  codeId: string
  code: string
  userId: string
  pointsGranted: number
  bucketId: string | null
  redeemedAt: Date
}

const state = vi.hoisted(() => ({
  users: new Map<string, MockUserRow>(),
  codes: new Map<string, MockRedemptionCodeRow>(),
  records: [] as MockRedemptionRecordRow[],
  inviteCodes: new Set<string>(),
  balances: new Map<string, number>(),
  buckets: [] as Array<Record<string, unknown>>,
  transactions: [] as Array<Record<string, unknown>>,
  userLocks: Promise.resolve(),
  lockCalls: [] as string[],
  codeSeq: 1,
  bucketSeq: 1,
  txSeq: 1,
  forceUserLockSerialization: false,
}))

function matchesCodeWhere(
  row: MockRedemptionCodeRow,
  where?: Record<string, unknown>,
): boolean {
  if (!where) return true
  if (typeof where.id === 'string' && row.id !== where.id) return false
  if (typeof where.code === 'string' && row.code !== where.code) return false
  if (typeof where.status === 'string' && row.status !== where.status) return false

  if (where.usedCount && typeof where.usedCount === 'object') {
    const cond = where.usedCount as { lt?: number; lte?: number }
    if (cond.lt !== undefined && !(row.usedCount < cond.lt)) return false
    if (cond.lte !== undefined && !(row.usedCount <= cond.lte)) return false
  }

  if (Array.isArray(where.OR)) {
    const anyMatch = where.OR.some((clause) => {
      if (!clause || typeof clause !== 'object') return false
      const c = clause as Record<string, unknown>
      if ('expiresAt' in c) {
        if (c.expiresAt === null) return row.expiresAt === null
        if (c.expiresAt && typeof c.expiresAt === 'object') {
          const exp = c.expiresAt as { gt?: Date }
          if (exp.gt) return Boolean(row.expiresAt && row.expiresAt.getTime() > exp.gt.getTime())
        }
      }
      if (c.code && typeof c.code === 'object') {
        const needle = String((c.code as { contains?: string }).contains || '')
        return row.code.includes(needle)
      }
      if (c.label && typeof c.label === 'object') {
        const needle = String((c.label as { contains?: string }).contains || '')
        return Boolean(row.label && row.label.includes(needle))
      }
      return false
    })
    if (!anyMatch) return false
  }

  return true
}

const prismaMock = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(async (query: { values?: unknown[] }) => {
      const ids = Array.isArray(query?.values) ? query.values.map(String) : []
      state.lockCalls.push(ids.join(','))
      return ids.map((id) => ({ id }))
    }),
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => state.users.get(where.id) ?? null),
      findMany: vi.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) => {
        const list = Array.from(state.users.values())
        if (where?.id?.in) {
          const set = new Set(where.id.in)
          return list.filter((u) => set.has(u.id))
        }
        return list
      }),
    },
    platformAccessInviteCode: {
      findUnique: vi.fn(async ({ where }: { where: { code?: string } }) =>
        where.code && state.inviteCodes.has(where.code) ? { id: `inv_${where.code}` } : null,
      ),
      findMany: vi.fn(async ({ where }: { where?: { code?: { in?: string[] } } }) => {
        const wanted = where?.code?.in ?? []
        return wanted.filter((c) => state.inviteCodes.has(c)).map((code) => ({ code }))
      }),
    },
    creditRedemptionCode: {
      count: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) => {
        return Array.from(state.codes.values()).filter((row) => matchesCodeWhere(row, where)).length
      }),
      findUnique: vi.fn(async ({ where }: { where: { id?: string; code?: string } }) => {
        for (const row of state.codes.values()) {
          if (where.id && row.id === where.id) return row
          if (where.code && row.code === where.code) return row
        }
        return null
      }),
      findMany: vi.fn(
        async ({
          where,
          skip = 0,
          take,
        }: {
          where?: Record<string, unknown>
          skip?: number
          take?: number
        } = {}) => {
          let rows = Array.from(state.codes.values())
          if (where?.code && typeof where.code === 'object' && 'in' in where.code) {
            const set = new Set((where.code as { in: string[] }).in)
            rows = rows.filter((r) => set.has(r.code))
          } else {
            rows = rows.filter((r) => matchesCodeWhere(r, where))
          }
          rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          const sliced = rows.slice(skip, take !== undefined ? skip + take : undefined)
          return sliced
        },
      ),
      create: vi.fn(async ({ data }: { data: Omit<MockRedemptionCodeRow, 'id' | 'createdAt' | 'updatedAt'> }) => {
        for (const existing of state.codes.values()) {
          if (existing.code === data.code) {
            throw new Error(`Duplicate code ${data.code}`)
          }
        }
        const now = new Date()
        const row: MockRedemptionCodeRow = {
          id: `crc_${state.codeSeq++}`,
          ...data,
          createdAt: now,
          updatedAt: now,
        }
        state.codes.set(row.id, row)
        return row
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<MockRedemptionCodeRow> }) => {
        const existing = state.codes.get(where.id)
        if (!existing) throw new Error('Not found')
        const updated: MockRedemptionCodeRow = {
          ...existing,
          ...data,
          updatedAt: new Date(),
        }
        state.codes.set(where.id, updated)
        return updated
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>
          data: { usedCount?: { increment?: number }; status?: string; label?: string | null; maxUses?: number; maxUsesPerUser?: number; expiresAt?: Date | null }
        }) => {
          let count = 0
          for (const row of state.codes.values()) {
            if (!matchesCodeWhere(row, where)) continue
            if (data.usedCount?.increment) row.usedCount += data.usedCount.increment
            if (data.status !== undefined) row.status = data.status
            if (data.label !== undefined) row.label = data.label
            if (data.maxUses !== undefined) row.maxUses = data.maxUses
            if (data.maxUsesPerUser !== undefined) row.maxUsesPerUser = data.maxUsesPerUser
            if (data.expiresAt !== undefined) row.expiresAt = data.expiresAt
            row.updatedAt = new Date()
            count += 1
          }
          return { count }
        },
      ),
    },
    creditRedemptionRecord: {
      count: vi.fn(async ({ where }: { where?: { codeId?: string; userId?: string } } = {}) => {
        return state.records.filter(
          (r) => (!where?.codeId || r.codeId === where.codeId) && (!where?.userId || r.userId === where.userId),
        ).length
      }),
      aggregate: vi.fn(async () => ({
        _count: { _all: state.records.length },
        _sum: {
          pointsGranted: state.records.reduce((acc, rec) => acc + rec.pointsGranted, 0),
        },
      })),
      findMany: vi.fn(
        async ({
          where,
          take,
        }: {
          where?: { codeId?: { in?: string[] } }
          take?: number
        } = {}) => {
          let rows = [...state.records]
          if (where?.codeId?.in) {
            const set = new Set(where.codeId.in)
            rows = rows.filter((r) => set.has(r.codeId))
          }
          rows.sort((a, b) => b.redeemedAt.getTime() - a.redeemedAt.getTime())
          return take !== undefined ? rows.slice(0, take) : rows
        },
      ),
      create: vi.fn(async ({ data }: { data: MockRedemptionRecordRow }) => {
        state.records.push(data)
        return data
      }),
    },
    creditGrantBucket: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const bucket = { id: `bucket_${state.bucketSeq++}`, ...data }
        state.buckets.push(bucket)
        return bucket
      }),
    },
    userBalance: {
      upsert: vi.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { userId: string }
          create: { balance: number }
          update: { balance?: { increment?: number } }
        }) => {
          const existing = state.balances.get(where.userId)
          const nextBalance = existing === undefined
            ? create.balance
            : existing + (update.balance?.increment ?? 0)
          state.balances.set(where.userId, nextBalance)
          return { userId: where.userId, balance: nextBalance }
        },
      ),
    },
    balanceTransaction: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `btx_${state.txSeq++}`, ...data }
        state.transactions.push(row)
        return row
      }),
    },
  }

  return {
    prisma: {
      ...tx,
      $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => {
        const run = async () => {
          const snapshotCodes = new Map(
            Array.from(state.codes.entries()).map(([k, v]) => [k, { ...v }]),
          )
          const snapshotRecords = [...state.records]
          const snapshotBalances = new Map(state.balances)
          const snapshotBuckets = [...state.buckets]
          const snapshotTransactions = [...state.transactions]
          try {
            return await fn(tx)
          } catch (error) {
            state.codes = snapshotCodes
            state.records = snapshotRecords
            state.balances = snapshotBalances
            state.buckets = snapshotBuckets
            state.transactions = snapshotTransactions
            throw error
          }
        }

        if (state.forceUserLockSerialization) {
          const queued = state.userLocks.then(run, run)
          state.userLocks = queued.then(
            () => undefined,
            () => undefined,
          )
          return queued
        }
        return run()
      },
    },
  }
})

vi.mock('@/lib/prisma', () => prismaMock)

import { ApiError } from '@/lib/api-errors'
import { tryEncryptPhone } from '@/lib/auth/personal-signup'
import {
  createCreditRedemptionCodes,
  generateRedemptionCode,
  listCreditRedemptionCodes,
  normalizeRedemptionCode,
  redeemCreditCode,
  updateCreditRedemptionCode,
} from '@/lib/billing/redemption-codes'

describe('credit redemption codes service', () => {
  beforeEach(() => {
    state.users.clear()
    state.codes.clear()
    state.records = []
    state.inviteCodes.clear()
    state.balances.clear()
    state.buckets = []
    state.transactions = []
    state.userLocks = Promise.resolve()
    state.lockCalls = []
    state.codeSeq = 1
    state.bucketSeq = 1
    state.txSeq = 1
    state.forceUserLockSerialization = false
    vi.clearAllMocks()

    state.users.set('sa_1', {
      id: 'sa_1',
      name: '平台管理员',
      status: 'active',
      phoneMasked: '139****0000',
      phoneEncrypted: null,
    })
    state.users.set('user_1', {
      id: 'user_1',
      name: '创作者A',
      status: 'active',
      phoneMasked: '138****1111',
      phoneEncrypted: null,
    })
    state.users.set('user_2', {
      id: 'user_2',
      name: '创作者B',
      status: 'active',
      phoneMasked: '138****2222',
      phoneEncrypted: null,
    })
  })

  it('normalizes and generates unambiguous RC codes', () => {
    expect(normalizeRedemptionCode('  rc-vip_01!@#  ')).toBe('RC-VIP_01')
    expect(normalizeRedemptionCode('A'.repeat(40))).toHaveLength(32)
    expect(normalizeRedemptionCode(null)).toBe('')

    const generated = generateRedemptionCode()
    expect(generated).toMatch(/^RC[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/)
    expect(generated).not.toMatch(/[01OIL]/)
  })

  it('creates single custom codes, batch RC codes, and validates inputs cleanly', async () => {
    const futureIso = new Date(Date.now() + 7 * 86_400_000).toISOString()

    // Single custom code
    const [custom] = await createCreditRedemptionCodes({
      code: ' vip-2026_1 ',
      label: 'VIP 补偿',
      points: 1000,
      maxUses: 5,
      maxUsesPerUser: 2,
      count: 1,
      expiresAt: futureIso,
      operatorId: 'sa_1',
    })
    expect(custom.code).toBe('VIP-2026_1')
    expect(custom.points).toBe(1000)
    expect(custom.maxUses).toBe(5)
    expect(custom.maxUsesPerUser).toBe(2)
    expect(custom.status).toBe('active')
    expect(custom.isExpired).toBe(false)
    expect(custom.createdByName).toBe('平台管理员')

    // Batch generation (unlimited uses)
    const batch = await createCreditRedemptionCodes({
      label: '批量福利码',
      points: 500,
      maxUses: 0,
      maxUsesPerUser: 0,
      count: 5,
      expiresAt: null,
      operatorId: 'sa_1',
    })
    expect(batch).toHaveLength(5)
    expect(new Set(batch.map((c) => c.code)).size).toBe(5)
    for (const item of batch) {
      expect(item.code).toMatch(/^RC[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/)
      expect(item.maxUses).toBe(0)
      expect(item.maxUsesPerUser).toBe(0)
      expect(item.expiresAt).toBeNull()
    }

    // Reject custom code when count > 1
    await expect(
      createCreditRedemptionCodes({
        code: 'CUSTOM01',
        points: 100,
        count: 2,
        operatorId: 'sa_1',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' })

    // Reject duplicate custom code
    await expect(
      createCreditRedemptionCodes({
        code: 'VIP-2026_1',
        points: 100,
        operatorId: 'sa_1',
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    // Reject collision with existing LM invite code
    state.inviteCodes.add('LMCOLLIDE1')
    await expect(
      createCreditRedemptionCodes({
        code: 'LMCOLLIDE1',
        points: 100,
        operatorId: 'sa_1',
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    // Reject invalid numeric bounds & invalid/past dates
    await expect(
      createCreditRedemptionCodes({ points: 0, operatorId: 'sa_1' }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
    await expect(
      createCreditRedemptionCodes({ points: 10_000_001, operatorId: 'sa_1' }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
    await expect(
      createCreditRedemptionCodes({ points: 100.5, operatorId: 'sa_1' }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
    await expect(
      createCreditRedemptionCodes({ points: 100, count: 101, operatorId: 'sa_1' }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
    await expect(
      createCreditRedemptionCodes({ points: 100, maxUses: -1, operatorId: 'sa_1' }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
    await expect(
      createCreditRedemptionCodes({ points: 100, maxUsesPerUser: 1001, operatorId: 'sa_1' }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
    await expect(
      createCreditRedemptionCodes({ points: 100, expiresAt: 'not-a-date', operatorId: 'sa_1' }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
    await expect(
      createCreditRedemptionCodes({
        points: 100,
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
        operatorId: 'sa_1',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
  })

  it('redeems atomically via grantCreditBucketInTx, sets bucket & ledger fields, and converts CNY/points', async () => {
    const [created] = await createCreditRedemptionCodes({
      code: 'RCGIFT1000',
      label: '内测赠分',
      points: 1000,
      maxUses: 2,
      maxUsesPerUser: 1,
      operatorId: 'sa_1',
    })

    const result = await redeemCreditCode({
      userId: 'user_1',
      rawCode: '  rcgift1000 ',
    })

    expect(result.code).toBe('RCGIFT1000')
    expect(result.pointsGranted).toBe(1000)
    expect(result.balanceAfterCny).toBe(10)
    expect(result.balanceAfterPoints).toBe(1000)
    expect(typeof result.redeemedAt).toBe('string')

    expect(state.balances.get('user_1')).toBe(10)
    expect(state.buckets).toHaveLength(1)
    expect(state.buckets[0]).toMatchObject({
      userId: 'user_1',
      sourceType: 'admin_grant',
      initialPoints: 1000,
      remainingPoints: 1000,
      refundable: false,
      reclaimable: false,
      expiresAt: null,
      metadata: {
        redemptionCodeId: created.id,
        redemptionCode: 'RCGIFT1000',
      },
    })
    expect(state.transactions).toHaveLength(1)
    expect(state.transactions[0]).toMatchObject({
      userId: 'user_1',
      type: 'recharge',
      amount: 10,
      balanceAfter: 10,
      relatedId: 'bucket_1',
    })
    expect(String(state.transactions[0].idempotencyKey)).toMatch(/^redeem_code:/)
    expect(state.records).toHaveLength(1)
    expect(state.records[0]).toMatchObject({
      codeId: created.id,
      code: 'RCGIFT1000',
      userId: 'user_1',
      pointsGranted: 1000,
      bucketId: 'bucket_1',
    })
    expect(state.lockCalls).toContain('user_1')
  })

  it('enforces maxUses cap and atomic CAS conflict on concurrent multi-user redemption', async () => {
    state.forceUserLockSerialization = true
    const [singleUse] = await createCreditRedemptionCodes({
      code: 'RCSINGLE01',
      points: 300,
      maxUses: 1,
      maxUsesPerUser: 1,
      operatorId: 'sa_1',
    })

    // Simulate concurrent execution where both users pass precheck before entering $transaction CAS
    let precheckSeenCount = 0
    const origFindUnique = prismaMock.prisma.creditRedemptionCode.findUnique
    let releasePrecheck!: () => void
    const precheckBarrier = new Promise<void>((resolve) => {
      releasePrecheck = resolve
    })
    origFindUnique.mockImplementationOnce(async () => {
      precheckSeenCount += 1
      if (precheckSeenCount === 2) releasePrecheck()
      await precheckBarrier
      return state.codes.get(singleUse.id) ?? null
    })
    origFindUnique.mockImplementationOnce(async () => {
      precheckSeenCount += 1
      if (precheckSeenCount === 2) releasePrecheck()
      await precheckBarrier
      return state.codes.get(singleUse.id) ?? null
    })

    const [r1, r2] = await Promise.allSettled([
      redeemCreditCode({ userId: 'user_1', rawCode: 'RCSINGLE01' }),
      redeemCreditCode({ userId: 'user_2', rawCode: 'RCSINGLE01' }),
    ])

    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled')
    const rejected = [r1, r2].filter((r) => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    const err = (rejected[0] as PromiseRejectedResult).reason as ApiError
    expect(err.code).toBe('CONFLICT')
    expect(err.details?.code).toBe('CODE_EXHAUSTED_OR_INVALID')
    expect(state.records).toHaveLength(1)
    expect(state.codes.get(singleUse.id)?.usedCount).toBe(1)
  })

  it('enforces maxUsesPerUser including concurrent same-user serialization and supports unlimited 0 caps', async () => {
    state.forceUserLockSerialization = true
    await createCreditRedemptionCodes({
      code: 'RCPERUSER1',
      points: 200,
      maxUses: 10,
      maxUsesPerUser: 1,
      operatorId: 'sa_1',
    })

    const [first, second] = await Promise.allSettled([
      redeemCreditCode({ userId: 'user_1', rawCode: 'RCPERUSER1' }),
      redeemCreditCode({ userId: 'user_1', rawCode: 'RCPERUSER1' }),
    ])
    expect([first, second].filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rej = [first, second].find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect((rej.reason as ApiError).details?.code).toBe('CODE_USER_LIMIT_REACHED')

    // Second user can still redeem the same code
    const user2Res = await redeemCreditCode({ userId: 'user_2', rawCode: 'RCPERUSER1' })
    expect(user2Res.pointsGranted).toBe(200)

    // Unlimited code (maxUses=0, maxUsesPerUser=0) allows multiple redemptions by same user
    await createCreditRedemptionCodes({
      code: 'RCUNLIM00',
      points: 50,
      maxUses: 0,
      maxUsesPerUser: 0,
      operatorId: 'sa_1',
    })
    await redeemCreditCode({ userId: 'user_1', rawCode: 'RCUNLIM00' })
    const secondUnlimited = await redeemCreditCode({ userId: 'user_1', rawCode: 'RCUNLIM00' })
    expect(secondUnlimited.balanceAfterPoints).toBe(300)
  })

  it('rejects disabled, expired, inactive-user, and LM invite-code entries with clear errors', async () => {
    const [disabledCode] = await createCreditRedemptionCodes({
      code: 'RCDISABLED',
      points: 100,
      operatorId: 'sa_1',
    })
    await updateCreditRedemptionCode({ id: disabledCode.id, status: 'disabled' })
    await expect(
      redeemCreditCode({ userId: 'user_1', rawCode: 'RCDISABLED' }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      details: expect.objectContaining({ code: 'REDEMPTION_CODE_DISABLED' }),
    })

    // Seed expired code
    state.codes.set('crc_exp', {
      id: 'crc_exp',
      code: 'RCEXPIRED1',
      label: null,
      points: 100,
      maxUses: 10,
      usedCount: 0,
      maxUsesPerUser: 1,
      status: 'active',
      expiresAt: new Date(Date.now() - 10_000),
      createdByUserId: 'sa_1',
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await expect(
      redeemCreditCode({ userId: 'user_1', rawCode: 'RCEXPIRED1' }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      details: expect.objectContaining({ code: 'REDEMPTION_CODE_EXPIRED' }),
    })

    // LM invite code helpful error
    await expect(
      redeemCreditCode({ userId: 'user_1', rawCode: 'LMABCDEF23' }),
    ).rejects.toMatchObject({
      code: 'INVALID_PARAMS',
      message: '该码不是积分兑换码，如需使用邀请码请前往准入弹窗或邀请入口核销。',
    })

    // Inactive user rejected
    state.users.get('user_1')!.status = 'disabled'
    await expect(
      redeemCreditCode({ userId: 'user_1', rawCode: 'RCEXPIRED1' }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
  })

  it('prevents lowering maxUses below usedCount and lists summary + batch recentRedemptions without N+1', async () => {
    const prevSecret = process.env.NEXTAUTH_SECRET
    process.env.NEXTAUTH_SECRET = 'test_redemption_phone_secret_123456'
    try {
      state.users.get('sa_1')!.phoneEncrypted = tryEncryptPhone('13912345678')
      state.users.get('user_1')!.phoneEncrypted = tryEncryptPhone('13800001111')

      const [codeA] = await createCreditRedemptionCodes({
        code: 'RCLIST0001',
        label: '活动批次A',
        points: 100,
        maxUses: 10,
        maxUsesPerUser: 10,
        operatorId: 'sa_1',
      })
      const [codeB] = await createCreditRedemptionCodes({
        code: 'RCLIST0002',
        label: '活动批次B',
        points: 200,
        maxUses: 5,
        operatorId: 'sa_1',
      })
      await updateCreditRedemptionCode({ id: codeB.id, status: 'disabled' })

      // 6 redemptions on codeA (recentRedemptions should keep top 5 newest)
      for (let i = 0; i < 6; i += 1) {
        await redeemCreditCode({ userId: 'user_1', rawCode: 'RCLIST0001' })
        state.records[state.records.length - 1].redeemedAt = new Date(Date.now() + i * 1000)
      }

      // Reject lowering maxUses < usedCount (6)
      await expect(
        updateCreditRedemptionCode({ id: codeA.id, maxUses: 5 }),
      ).rejects.toMatchObject({
        code: 'INVALID_PARAMS',
        message: expect.stringContaining('已兑换次数已超过目标上限'),
      })

      // Allowed: maxUses >= usedCount or 0 (unlimited)
      const updated = await updateCreditRedemptionCode({ id: codeA.id, maxUses: 6, label: '已更新备注' })
      expect(updated.maxUses).toBe(6)
      expect(updated.label).toBe('已更新备注')

      vi.clearAllMocks()
      const listed = await listCreditRedemptionCodes({ q: 'RCLIST', status: 'active', page: 1, pageSize: 20 })
      expect(listed.summary).toEqual({
        totalCodes: 2,
        activeCodes: 1,
        totalRedemptions: 6,
        totalPointsGranted: 600,
      })
      expect(listed.total).toBe(1)
      expect(listed.codes).toHaveLength(1)
      expect(listed.codes[0].code).toBe('RCLIST0001')
      expect(listed.codes[0].createdByPhoneMasked).toBe('13912345678')
      expect(listed.codes[0].recentRedemptions).toHaveLength(5)
      expect(listed.codes[0].recentRedemptions[0].userPhoneMasked).toBe('13800001111')
      expect(prismaMock.prisma.creditRedemptionRecord.findMany).toHaveBeenCalledTimes(1)
      expect(prismaMock.prisma.user.findMany).toHaveBeenCalledTimes(1)
    } finally {
      if (prevSecret === undefined) delete process.env.NEXTAUTH_SECRET
      else process.env.NEXTAUTH_SECRET = prevSecret
    }
  })
})
