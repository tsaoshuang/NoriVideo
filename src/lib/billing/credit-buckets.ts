import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { cnyToPoints, pointsToCny } from './credit-policy'
import { roundMoney, toMoneyNumber } from './money'

export type CreditBucketSourceType =
  | 'signup_trial'
  | 'referral_bonus'
  | 'subscription_cycle'
  | 'credit_pack'
  | 'admin_grant'

export interface BucketAllocation {
  bucketId: string
  points: number
}

export const BUCKET_PRIORITY: Record<CreditBucketSourceType, number> = {
  signup_trial: 10,
  referral_bonus: 20,
  subscription_cycle: 30,
  credit_pack: 100,
  admin_grant: 110,
}

const POINTS_SCALE = 4
const POINTS_EPSILON = 1e-6

export function roundPoints(value: number): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return 0
  const factor = 10 ** POINTS_SCALE
  return Math.round(Math.max(0, num) * factor) / factor
}

function resolveBucketTransactionType(sourceType: CreditBucketSourceType): string {
  switch (sourceType) {
    case 'signup_trial':
      return 'signup_trial'
    case 'referral_bonus':
      return 'referral_bonus'
    case 'subscription_cycle':
      return 'subscription_grant'
    case 'credit_pack':
    case 'admin_grant':
    default:
      return 'recharge'
  }
}

export function parseBucketAllocations(raw: unknown): BucketAllocation[] {
  if (!raw) return []
  let parsed = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      return []
    }
  }
  if (!Array.isArray(parsed)) return []
  const normalized: BucketAllocation[] = []
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const bucketId = typeof rec.bucketId === 'string' ? rec.bucketId.trim() : ''
    const points = roundPoints(Number(rec.points))
    if (bucketId && points > POINTS_EPSILON) {
      normalized.push({ bucketId, points })
    }
  }
  return normalized
}

export function mergeBucketAllocations(
  base: BucketAllocation[],
  extra: BucketAllocation[],
): BucketAllocation[] {
  const merged = new Map<string, number>()
  for (const entry of [...base, ...extra]) {
    merged.set(entry.bucketId, roundPoints((merged.get(entry.bucketId) || 0) + entry.points))
  }
  return Array.from(merged.entries())
    .filter(([, pts]) => pts > POINTS_EPSILON)
    .map(([bucketId, points]) => ({ bucketId, points }))
}

export function hasBucketDelegate(tx: unknown): boolean {
  const candidate = (tx as { creditGrantBucket?: { findMany?: unknown } } | null | undefined)?.creditGrantBucket
  return typeof candidate?.findMany === 'function'
}

export async function lockUsersForBillingInTx(
  tx: Prisma.TransactionClient,
  userIds: string[],
): Promise<void> {
  if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw !== 'function') {
    return
  }
  const orderedIds = Array.from(
    new Set(userIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)),
  ).sort()
  if (orderedIds.length === 0) return
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM user WHERE id IN (${Prisma.join(orderedIds)}) ORDER BY id FOR UPDATE`,
  )
}

export async function lockUserBalancesForBillingInTx(
  tx: Prisma.TransactionClient,
  userIds: string[],
): Promise<void> {
  if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw !== 'function') {
    return
  }
  const orderedIds = Array.from(
    new Set(userIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)),
  ).sort()
  if (orderedIds.length === 0) return
  await tx.$queryRaw(
    Prisma.sql`SELECT userId FROM user_balances WHERE userId IN (${Prisma.join(orderedIds)}) ORDER BY userId FOR UPDATE`,
  )
}

export async function lockCreditBucketsForUpdateInTx(
  tx: Prisma.TransactionClient,
  bucketIds: string[],
): Promise<void> {
  if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw !== 'function') {
    return
  }
  const orderedIds = Array.from(
    new Set(bucketIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)),
  ).sort()
  if (orderedIds.length === 0) return
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM credit_grant_buckets WHERE id IN (${Prisma.join(orderedIds)}) ORDER BY id FOR UPDATE`,
  )
}

function parseBucketMetadataRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return raw as Record<string, unknown>
}

async function deductExpiredUnallocatedBucketInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  bucketId: string,
  remainingPts: number,
): Promise<number> {
  const normalizedPts = roundPoints(remainingPts)
  if (normalizedPts <= POINTS_EPSILON) return 0

  const hasFindUniqueTx = typeof (tx as { balanceTransaction?: { findUnique?: unknown } }).balanceTransaction?.findUnique === 'function'
  if (hasFindUniqueTx) {
    const existing = await tx.balanceTransaction.findUnique({
      where: {
        userId_type_idempotencyKey: {
          userId,
          type: 'subscription_expire',
          idempotencyKey: `bucket_expire:${bucketId}`,
        },
      },
      select: { id: true },
    })
    if (existing) {
      return 0
    }
  }

  const balanceRow = typeof (tx as { userBalance?: { findUnique?: unknown } }).userBalance?.findUnique === 'function'
    ? await tx.userBalance.findUnique({ where: { userId } })
    : null
  const currentBalance = balanceRow ? toMoneyNumber(balanceRow.balance) : 0
  const deductCny = roundMoney(Math.min(Math.max(0, currentBalance), pointsToCny(normalizedPts)), 6)
  let balanceAfter = roundMoney(Math.max(0, currentBalance - deductCny), 6)

  if (balanceRow && deductCny > 0 && typeof (tx as { userBalance?: { update?: unknown } }).userBalance?.update === 'function') {
    const updated = await tx.userBalance.update({
      where: { userId },
      data: { balance: { decrement: deductCny } },
    })
    if (updated && updated.balance !== undefined) {
      balanceAfter = roundMoney(Math.max(0, toMoneyNumber(updated.balance)), 6)
    }
  }

  if (deductCny > 0) {
    const description = `周期/体验积分到期清零（-${normalizedPts} 积分，非任务扣费）`
    if (typeof (tx as { balanceTransaction?: { upsert?: unknown } }).balanceTransaction?.upsert === 'function') {
      await tx.balanceTransaction.upsert({
        where: {
          userId_type_idempotencyKey: {
            userId,
            type: 'subscription_expire',
            idempotencyKey: `bucket_expire:${bucketId}`,
          },
        },
        create: {
          userId,
          type: 'subscription_expire',
          amount: -deductCny,
          balanceAfter,
          description,
          relatedId: bucketId,
          idempotencyKey: `bucket_expire:${bucketId}`,
        },
        update: {},
      })
    } else if (typeof (tx as { balanceTransaction?: { create?: unknown } }).balanceTransaction?.create === 'function') {
      await tx.balanceTransaction.create({
        data: {
          userId,
          type: 'subscription_expire',
          amount: -deductCny,
          balanceAfter,
          description,
          relatedId: bucketId,
          idempotencyKey: `bucket_expire:${bucketId}`,
        },
      })
    }
  }

  return deductCny
}

async function expireBucketByIdInTx(
  tx: Prisma.TransactionClient,
  bucketId: string,
  now: Date,
): Promise<{ expired: number; expiringFrozen: number; forfeitedPoints: number }> {
  const bucket = await tx.creditGrantBucket.findUnique({ where: { id: bucketId } })
  if (!bucket) return { expired: 0, expiringFrozen: 0, forfeitedPoints: 0 }
  if (bucket.status !== 'active' && bucket.status !== 'expiring_frozen') {
    return { expired: 0, expiringFrozen: 0, forfeitedPoints: 0 }
  }
  if (!bucket.expiresAt || bucket.expiresAt.getTime() > now.getTime()) {
    return { expired: 0, expiringFrozen: 0, forfeitedPoints: 0 }
  }

  const remainingPts = roundPoints(toMoneyNumber(bucket.remainingPoints))
  const frozenPts = roundPoints(toMoneyNumber(bucket.frozenPoints))
  const nextStatus = frozenPts > POINTS_EPSILON ? 'expiring_frozen' : 'expired'

  if (bucket.status === nextStatus && remainingPts <= POINTS_EPSILON) {
    return { expired: 0, expiringFrozen: 0, forfeitedPoints: 0 }
  }

  await tx.creditGrantBucket.update({
    where: { id: bucket.id },
    data: {
      ...(remainingPts > POINTS_EPSILON ? { remainingPoints: { decrement: remainingPts } } : {}),
      status: nextStatus,
    },
  })

  if (remainingPts > POINTS_EPSILON) {
    await deductExpiredUnallocatedBucketInTx(tx, bucket.userId, bucket.id, remainingPts)
  }

  return {
    expired: nextStatus === 'expired' ? 1 : 0,
    expiringFrozen: nextStatus === 'expiring_frozen' ? 1 : 0,
    forfeitedPoints: remainingPts > POINTS_EPSILON ? remainingPts : 0,
  }
}

export async function grantCreditBucketInTx(
  tx: Prisma.TransactionClient,
  params: {
    userId: string
    sourceType: CreditBucketSourceType
    sourceId?: string | null
    points: number
    expiresAt?: Date | null
    refundable?: boolean
    reclaimable?: boolean
    idempotencyKey?: string | null
    description?: string | null
    operatorId?: string | null
    externalOrderId?: string | null
    metadata?: Record<string, unknown>
  },
) {
  await lockUsersForBillingInTx(tx, [params.userId])
  const points = roundPoints(params.points)
  const txType = resolveBucketTransactionType(params.sourceType)

  if (params.idempotencyKey) {
    const existing = await tx.balanceTransaction.findUnique({
      where: {
        userId_type_idempotencyKey: {
          userId: params.userId,
          type: txType,
          idempotencyKey: params.idempotencyKey,
        },
      },
      select: { id: true, balanceAfter: true },
    })
    if (existing) {
      return {
        bucket: null,
        idempotent: true,
        pointsAdded: 0,
        amountCny: 0,
        balanceAfter: toMoneyNumber(existing.balanceAfter),
      }
    }
  }

  if (points <= 0) {
    const current = await tx.userBalance.upsert({
      where: { userId: params.userId },
      create: { userId: params.userId, balance: 0, frozenAmount: 0, totalSpent: 0 },
      update: {},
    })
    return {
      bucket: null,
      idempotent: false,
      pointsAdded: 0,
      amountCny: 0,
      balanceAfter: toMoneyNumber(current.balance),
    }
  }

  const amountCny = roundMoney(pointsToCny(points), 6)
  const priorityOrder = BUCKET_PRIORITY[params.sourceType] ?? 100

  const bucket = await tx.creditGrantBucket.create({
    data: {
      userId: params.userId,
      sourceType: params.sourceType,
      sourceId: params.sourceId ?? null,
      initialPoints: points,
      remainingPoints: points,
      frozenPoints: 0,
      refundable: params.refundable ?? false,
      reclaimable: params.reclaimable ?? false,
      expiresAt: params.expiresAt ?? null,
      status: 'active',
      priorityOrder,
      ...(params.metadata ? { metadata: params.metadata as Prisma.InputJsonValue } : {}),
    },
  })

  const updatedBalance = await tx.userBalance.upsert({
    where: { userId: params.userId },
    create: {
      userId: params.userId,
      balance: amountCny,
      frozenAmount: 0,
      totalSpent: 0,
    },
    update: {
      balance: { increment: amountCny },
    },
  })

  const balanceAfter = toMoneyNumber(updatedBalance.balance)

  await tx.balanceTransaction.create({
    data: {
      userId: params.userId,
      type: txType,
      amount: amountCny,
      balanceAfter,
      description: params.description ?? `${params.sourceType} (+${points} 积分)`,
      relatedId: bucket.id,
      operatorId: params.operatorId ?? null,
      externalOrderId: params.externalOrderId ?? null,
      idempotencyKey: params.idempotencyKey ?? null,
    },
  })

  return {
    bucket,
    idempotent: false,
    pointsAdded: points,
    amountCny,
    balanceAfter,
  }
}

/**
 * Allocate active, unexpired buckets FIFO by earliest expiry (expiring buckets
 * first, permanent null-expiry buckets last) then priorityOrder.
 * Returns `null` when the user has no active buckets (backwards-compatible with
 * legacy un-bucketed wallets and existing unit-test Prisma mocks).
 */
export async function allocateBucketsForFreezeInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  amountCny: number,
  now = new Date(),
): Promise<BucketAllocation[] | null> {
  if (!hasBucketDelegate(tx)) {
    return null
  }

  const neededPoints = roundPoints(cnyToPoints(Math.max(0, Number(amountCny) || 0)))
  if (neededPoints <= POINTS_EPSILON) {
    return null
  }

  await lockUsersForBillingInTx(tx, [userId])

  const candidates = await tx.creditGrantBucket.findMany({
    where: {
      userId,
      status: 'active',
      remainingPoints: { gt: 0 },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    orderBy: [{ priorityOrder: 'asc' }, { createdAt: 'asc' }],
  })

  const validCandidates = (Array.isArray(candidates) ? candidates : []).filter((b) =>
    b.userId === userId
    && b.status === 'active'
    && roundPoints(toMoneyNumber(b.remainingPoints)) > POINTS_EPSILON
    && (!b.expiresAt || new Date(b.expiresAt).getTime() > now.getTime()),
  )

  if (validCandidates.length === 0) {
    return null
  }

  await lockCreditBucketsForUpdateInTx(tx, validCandidates.map((b) => b.id))

  const sorted = [...validCandidates].sort((a, b) => {
    const expA = a.expiresAt ? new Date(a.expiresAt).getTime() : Number.POSITIVE_INFINITY
    const expB = b.expiresAt ? new Date(b.expiresAt).getTime() : Number.POSITIVE_INFINITY
    if (expA !== expB) return expA - expB
    if (a.priorityOrder !== b.priorityOrder) return a.priorityOrder - b.priorityOrder
    return (a.createdAt ? new Date(a.createdAt).getTime() : 0) - (b.createdAt ? new Date(b.createdAt).getTime() : 0)
  })

  let remainingNeed = neededPoints
  const allocations: BucketAllocation[] = []

  for (const bucket of sorted) {
    if (remainingNeed <= POINTS_EPSILON) break
    const fresh = typeof tx.creditGrantBucket.findUnique === 'function'
      ? await tx.creditGrantBucket.findUnique({ where: { id: bucket.id } })
      : bucket
    if (!fresh || fresh.userId !== userId || fresh.status !== 'active') continue
    if (fresh.expiresAt && new Date(fresh.expiresAt).getTime() <= now.getTime()) continue
    const available = roundPoints(toMoneyNumber(fresh.remainingPoints))
    if (available <= POINTS_EPSILON) continue
    const take = roundPoints(Math.min(available, remainingNeed))
    if (take <= POINTS_EPSILON) continue

    await tx.creditGrantBucket.update({
      where: { id: fresh.id },
      data: {
        remainingPoints: { decrement: take },
        frozenPoints: { increment: take },
      },
    })

    allocations.push({ bucketId: fresh.id, points: take })
    remainingNeed = roundPoints(remainingNeed - take)
  }

  return allocations.length > 0 ? allocations : null
}

export async function settleBucketAllocationsInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  allocations: BucketAllocation[],
  freezeAmountCny: number,
  chargedAmountCny: number,
  now = new Date(),
): Promise<{ restorableCny: number; forfeitedCny: number }> {
  const safeRefundCny = roundMoney(Math.max(0, freezeAmountCny - chargedAmountCny), 6)
  if (!allocations.length || !hasBucketDelegate(tx)) {
    return { restorableCny: safeRefundCny, forfeitedCny: 0 }
  }

  await lockUsersForBillingInTx(tx, [userId])
  await lockUserBalancesForBillingInTx(tx, [userId])
  await lockCreditBucketsForUpdateInTx(tx, allocations.map((a) => a.bucketId))

  const chargedPts = roundPoints(cnyToPoints(Math.max(0, chargedAmountCny)))
  let remainToConsumePts = chargedPts
  let expiredForfeitedPts = 0

  for (const alloc of allocations) {
    const bucket = await tx.creditGrantBucket.findUnique({ where: { id: alloc.bucketId } })
    const consumedFromBucket = roundPoints(Math.min(alloc.points, remainToConsumePts))
    const refundedFromBucket = roundPoints(Math.max(0, alloc.points - consumedFromBucket))
    remainToConsumePts = roundPoints(Math.max(0, remainToConsumePts - consumedFromBucket))

    if (!bucket || bucket.userId !== userId) {
      continue
    }

    const isExpired =
      bucket.status === 'expiring_frozen'
      || bucket.status === 'expired'
      || Boolean(bucket.expiresAt && new Date(bucket.expiresAt).getTime() <= now.getTime())
    const currentRemaining = roundPoints(toMoneyNumber(bucket.remainingPoints))
    const currentFrozen = roundPoints(toMoneyNumber(bucket.frozenPoints))
    const frozenDecrement = roundPoints(Math.min(currentFrozen, alloc.points))
    const newFrozen = roundPoints(Math.max(0, currentFrozen - frozenDecrement))

    if (refundedFromBucket > POINTS_EPSILON && isExpired) {
      expiredForfeitedPts = roundPoints(expiredForfeitedPts + refundedFromBucket)
    }

    if (isExpired && currentRemaining > POINTS_EPSILON) {
      await deductExpiredUnallocatedBucketInTx(tx, userId, bucket.id, currentRemaining)
    }

    const restoreToBucket = isExpired ? 0 : refundedFromBucket
    const newRemaining = isExpired ? 0 : roundPoints(currentRemaining + restoreToBucket)
    let nextStatus = bucket.status
    if (isExpired) {
      nextStatus = newFrozen > POINTS_EPSILON ? 'expiring_frozen' : 'expired'
    } else if (newRemaining <= POINTS_EPSILON && newFrozen <= POINTS_EPSILON) {
      nextStatus = 'depleted'
    } else {
      nextStatus = 'active'
    }

    await tx.creditGrantBucket.update({
      where: { id: bucket.id },
      data: {
        ...(isExpired
          ? (currentRemaining > POINTS_EPSILON ? { remainingPoints: { decrement: currentRemaining } } : {})
          : (restoreToBucket > POINTS_EPSILON ? { remainingPoints: { increment: restoreToBucket } } : {})),
        ...(frozenDecrement > POINTS_EPSILON ? { frozenPoints: { decrement: frozenDecrement } } : {}),
        status: nextStatus,
      },
    })
  }

  const forfeitedCny = roundMoney(Math.min(safeRefundCny, pointsToCny(expiredForfeitedPts)), 6)
  const restorableCny = roundMoney(Math.max(0, safeRefundCny - forfeitedCny), 6)
  return { restorableCny, forfeitedCny }
}

export async function rollbackBucketAllocationsInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  allocations: BucketAllocation[],
  freezeAmountCny: number,
  now = new Date(),
): Promise<{ restorableCny: number; forfeitedCny: number }> {
  return await settleBucketAllocationsInTx(tx, userId, allocations, freezeAmountCny, 0, now)
}

export async function recordExpiredForfeitureTxInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  forfeitedCny: number,
  balanceAfterCny: number,
  freezeId: string,
) {
  const normalized = roundMoney(Math.max(0, forfeitedCny), 6)
  if (normalized <= 0) return
  if (typeof (tx as { balanceTransaction?: { create?: unknown } }).balanceTransaction?.create !== 'function') {
    return
  }
  const forfeitedPoints = roundPoints(cnyToPoints(normalized))
  await tx.balanceTransaction.create({
    data: {
      userId,
      type: 'subscription_expire',
      amount: -normalized,
      balanceAfter: roundMoney(Math.max(0, balanceAfterCny), 6),
      description: `周期积分在任务冻结期间到期清零（-${forfeitedPoints} 积分，非任务扣费）`,
      relatedId: freezeId,
      freezeId,
      idempotencyKey: `freeze_expire:${freezeId}`,
    },
  })
}

export async function expireUserDueBucketsInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  now = new Date(),
): Promise<{ expired: number; expiringFrozen: number; forfeitedPoints: number }> {
  if (!hasBucketDelegate(tx)) {
    return { expired: 0, expiringFrozen: 0, forfeitedPoints: 0 }
  }

  await lockUsersForBillingInTx(tx, [userId])

  const candidates = await tx.creditGrantBucket.findMany({
    where: {
      userId,
      OR: [
        { status: 'active' },
        {
          status: 'expiring_frozen',
          OR: [{ remainingPoints: { gt: 0 } }, { frozenPoints: { lte: 0 } }],
        },
      ],
      expiresAt: { lte: now },
    },
    orderBy: { id: 'asc' },
  })

  const due = (Array.isArray(candidates) ? candidates : []).filter((b) =>
    b.userId === userId
    && (b.status === 'active' || b.status === 'expiring_frozen')
    && Boolean(b.expiresAt && new Date(b.expiresAt).getTime() <= now.getTime())
    && (roundPoints(toMoneyNumber(b.remainingPoints)) > POINTS_EPSILON || roundPoints(toMoneyNumber(b.frozenPoints)) <= POINTS_EPSILON),
  )

  if (due.length === 0) {
    return { expired: 0, expiringFrozen: 0, forfeitedPoints: 0 }
  }

  await lockUserBalancesForBillingInTx(tx, [userId])
  await lockCreditBucketsForUpdateInTx(tx, due.map((b) => b.id))

  let expired = 0
  let expiringFrozen = 0
  let forfeitedPoints = 0
  const sortedDueIds = Array.from(new Set(due.map((b) => b.id))).sort()
  for (const bucketId of sortedDueIds) {
    const res = await expireBucketByIdInTx(tx, bucketId, now)
    expired += res.expired
    expiringFrozen += res.expiringFrozen
    forfeitedPoints = roundPoints(forfeitedPoints + res.forfeitedPoints)
  }

  return { expired, expiringFrozen, forfeitedPoints }
}

export async function syncBucketsForTransferInTx(
  tx: Prisma.TransactionClient,
  params: {
    operation: 'allocate' | 'reclaim' | 'auto_allocate' | 'auto_allocate_revert'
    sourceUserId: string
    targetUserId: string
    points: number
    note?: string | null
    freezeId?: string | null
    now?: Date
    skipUserLock?: boolean
  },
): Promise<{ syncedPoints: number }> {
  if (!hasBucketDelegate(tx) || typeof tx.creditGrantBucket?.create !== 'function') {
    return { syncedPoints: 0 }
  }

  const neededPoints = roundPoints(params.points)
  if (neededPoints <= POINTS_EPSILON) {
    return { syncedPoints: 0 }
  }

  const now = params.now ?? new Date()
  if (!params.skipUserLock) {
    await lockUsersForBillingInTx(tx, [params.sourceUserId, params.targetUserId])
  }

  const candidates = await tx.creditGrantBucket.findMany({
    where: {
      userId: params.sourceUserId,
      status: 'active',
      remainingPoints: { gt: 0 },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    orderBy: [{ priorityOrder: 'asc' }, { createdAt: 'asc' }],
  })

  const validCandidates = (Array.isArray(candidates) ? candidates : []).filter((b) =>
    b.userId === params.sourceUserId
    && b.status === 'active'
    && roundPoints(toMoneyNumber(b.remainingPoints)) > POINTS_EPSILON
    && (!b.expiresAt || new Date(b.expiresAt).getTime() > now.getTime()),
  )

  if (validCandidates.length === 0) {
    return { syncedPoints: 0 }
  }

  await lockCreditBucketsForUpdateInTx(tx, validCandidates.map((b) => b.id))

  const sorted = [...validCandidates].sort((a, b) => {
    if (params.operation === 'auto_allocate_revert' && params.freezeId) {
      const aMatch = parseBucketMetadataRecord((a as { metadata?: unknown }).metadata)?.autoAllocateFreezeId === params.freezeId ? 0 : 1
      const bMatch = parseBucketMetadataRecord((b as { metadata?: unknown }).metadata)?.autoAllocateFreezeId === params.freezeId ? 0 : 1
      if (aMatch !== bMatch) return aMatch - bMatch
    }
    const expA = a.expiresAt ? new Date(a.expiresAt).getTime() : Number.POSITIVE_INFINITY
    const expB = b.expiresAt ? new Date(b.expiresAt).getTime() : Number.POSITIVE_INFINITY
    if (expA !== expB) return expA - expB
    if (a.priorityOrder !== b.priorityOrder) return a.priorityOrder - b.priorityOrder
    return (a.createdAt ? new Date(a.createdAt).getTime() : 0) - (b.createdAt ? new Date(b.createdAt).getTime() : 0)
  })

  let remainingNeed = neededPoints
  let syncedPoints = 0

  for (const bucket of sorted) {
    if (remainingNeed <= POINTS_EPSILON) break
    const fresh = typeof tx.creditGrantBucket.findUnique === 'function'
      ? await tx.creditGrantBucket.findUnique({ where: { id: bucket.id } })
      : bucket
    if (!fresh || fresh.userId !== params.sourceUserId || fresh.status !== 'active') continue
    if (fresh.expiresAt && new Date(fresh.expiresAt).getTime() <= now.getTime()) continue

    const available = roundPoints(toMoneyNumber(fresh.remainingPoints))
    if (available <= POINTS_EPSILON) continue
    const take = roundPoints(Math.min(available, remainingNeed))
    if (take <= POINTS_EPSILON) continue

    const currentFrozen = roundPoints(toMoneyNumber(fresh.frozenPoints))
    const nextRemaining = roundPoints(available - take)
    const nextStatus = nextRemaining <= POINTS_EPSILON && currentFrozen <= POINTS_EPSILON ? 'depleted' : 'active'

    await tx.creditGrantBucket.update({
      where: { id: fresh.id },
      data: {
        remainingPoints: { decrement: take },
        status: nextStatus,
      },
    })

    const existingMeta = parseBucketMetadataRecord((fresh as { metadata?: unknown }).metadata)
    const nextMeta: Record<string, unknown> = { ...(existingMeta || {}) }
    if (params.operation === 'auto_allocate' && params.freezeId) {
      nextMeta.autoAllocateFreezeId = params.freezeId
    } else if (params.operation === 'auto_allocate_revert') {
      delete nextMeta.autoAllocateFreezeId
    }
    nextMeta.transferredFromBucketId = fresh.id
    nextMeta.transferOperation = params.operation
    if (params.note?.trim()) {
      nextMeta.note = params.note.trim()
    }

    await tx.creditGrantBucket.create({
      data: {
        userId: params.targetUserId,
        sourceType: fresh.sourceType,
        sourceId: fresh.sourceId ?? null,
        initialPoints: take,
        remainingPoints: take,
        frozenPoints: 0,
        refundable: false,
        reclaimable: true,
        expiresAt: fresh.expiresAt ?? null,
        status: 'active',
        priorityOrder: fresh.priorityOrder,
        metadata: nextMeta as Prisma.InputJsonValue,
      },
    })

    syncedPoints = roundPoints(syncedPoints + take)
    remainingNeed = roundPoints(remainingNeed - take)
  }

  return { syncedPoints }
}

export async function expireDueCreditBuckets(now = new Date()) {
  if (typeof prisma.creditGrantBucket?.findMany !== 'function') {
    return { scanned: 0, expired: 0, expiringFrozen: 0, forfeitedPoints: 0 }
  }

  let scanned = 0
  let expired = 0
  let expiringFrozen = 0
  let forfeitedPoints = 0
  let lastBucketId: string | null = null

  // BILL-008 & BILL-060: Cursor-paginated expiry up to 200 pages (40,000 rows) sweeping both
  // active buckets and any expiring_frozen buckets with positive remainingPoints or zero frozenPoints.
  for (let page = 0; page < 200; page += 1) {
    const dueBuckets: Array<{ id: string; userId: string }> = await prisma.creditGrantBucket.findMany({
      where: {
        OR: [
          { status: 'active' },
          {
            status: 'expiring_frozen',
            OR: [{ remainingPoints: { gt: 0 } }, { frozenPoints: { lte: 0 } }],
          },
        ],
        expiresAt: { lte: now },
        ...(lastBucketId ? { id: { gt: lastBucketId } } : {}),
      },
      orderBy: { id: 'asc' },
      take: 200,
      select: { id: true, userId: true },
    })
    if (dueBuckets.length === 0) break
    scanned += dueBuckets.length
    lastBucketId = dueBuckets[dueBuckets.length - 1]?.id || null

    for (const candidate of dueBuckets) {
      try {
        await prisma.$transaction(async (tx) => {
          await lockUsersForBillingInTx(tx, [candidate.userId])
          await lockUserBalancesForBillingInTx(tx, [candidate.userId])
          await lockCreditBucketsForUpdateInTx(tx, [candidate.id])
          const res = await expireBucketByIdInTx(tx, candidate.id, now)
          expired += res.expired
          expiringFrozen += res.expiringFrozen
          forfeitedPoints = roundPoints(forfeitedPoints + res.forfeitedPoints)
        })
      } catch {
        // Isolate single-bucket DB error so remaining buckets continue expiring
      }
    }
    if (dueBuckets.length < 200) break
  }

  return {
    scanned,
    expired,
    expiringFrozen,
    forfeitedPoints,
  }
}

export async function getUserCreditBucketsSummary(userId: string, now = new Date()) {
  if (typeof prisma.creditGrantBucket?.findMany !== 'function') {
    return {
      buckets: [],
      expiringPoints: 0,
      permanentPoints: 0,
      frozenPoints: 0,
      nextExpiringBucket: null as null | { id: string; points: number; expiresAt: string; sourceType: string },
    }
  }

  const rows = await prisma.creditGrantBucket.findMany({
    where: {
      userId,
      status: { in: ['active', 'expiring_frozen'] },
    },
    orderBy: [{ expiresAt: 'asc' }, { priorityOrder: 'asc' }],
  })

  let expiringPoints = 0
  let permanentPoints = 0
  let frozenPoints = 0
  let nextExpiringBucket: { id: string; points: number; expiresAt: string; sourceType: string } | null = null

  const buckets = rows.map((row) => {
    const remaining = roundPoints(toMoneyNumber(row.remainingPoints))
    const frozen = roundPoints(toMoneyNumber(row.frozenPoints))
    const initial = roundPoints(toMoneyNumber(row.initialPoints))
    frozenPoints = roundPoints(frozenPoints + frozen)
    const isExpired = Boolean(row.expiresAt && row.expiresAt.getTime() <= now.getTime())
    if (!isExpired && row.status === 'active' && remaining > 0) {
      if (row.expiresAt) {
        expiringPoints = roundPoints(expiringPoints + remaining)
        if (!nextExpiringBucket || row.expiresAt.getTime() < new Date(nextExpiringBucket.expiresAt).getTime()) {
          nextExpiringBucket = {
            id: row.id,
            points: remaining,
            expiresAt: row.expiresAt.toISOString(),
            sourceType: row.sourceType,
          }
        }
      } else {
        permanentPoints = roundPoints(permanentPoints + remaining)
      }
    }
    return {
      id: row.id,
      sourceType: row.sourceType,
      sourceId: row.sourceId,
      initialPoints: initial,
      remainingPoints: remaining,
      frozenPoints: frozen,
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      status: row.status,
      priorityOrder: row.priorityOrder,
    }
  })

  return {
    buckets,
    expiringPoints,
    permanentPoints,
    frozenPoints,
    nextExpiringBucket,
  }
}

/**
 * Revoke unconsumed `remainingPoints` on active buckets granted by a refunded order,
 * preserving any in-flight `frozenPoints` via `expiring_frozen` so Corner Case #4 holds.
 */
export async function revokeOrderCreditBucketsInTx(
  tx: Prisma.TransactionClient,
  params: { userId: string; orderId: string; orderNo: string },
) {
  if (!hasBucketDelegate(tx)) {
    return { revokedPoints: 0, revokedCny: 0 }
  }

  await lockUsersForBillingInTx(tx, [params.userId])
  await lockUserBalancesForBillingInTx(tx, [params.userId])

  const orderBuckets = await tx.creditGrantBucket.findMany({
    where: {
      userId: params.userId,
      sourceId: params.orderId,
      status: 'active',
    },
  })
  if (orderBuckets.length === 0) {
    return { revokedPoints: 0, revokedCny: 0 }
  }

  await lockCreditBucketsForUpdateInTx(tx, orderBuckets.map((b) => b.id))

  let totalRevokedPoints = 0
  for (const bucket of orderBuckets) {
    const fresh = typeof tx.creditGrantBucket.findUnique === 'function'
      ? await tx.creditGrantBucket.findUnique({ where: { id: bucket.id } })
      : bucket
    if (!fresh || fresh.status !== 'active') continue
    const remainingPts = roundPoints(toMoneyNumber(fresh.remainingPoints))
    const frozenPts = roundPoints(toMoneyNumber(fresh.frozenPoints))
    totalRevokedPoints = roundPoints(totalRevokedPoints + remainingPts)
    await tx.creditGrantBucket.update({
      where: { id: fresh.id },
      data: {
        ...(remainingPts > POINTS_EPSILON ? { remainingPoints: { decrement: remainingPts } } : {}),
        status: frozenPts > POINTS_EPSILON ? 'expiring_frozen' : 'expired',
      },
    })
  }

  if (totalRevokedPoints <= POINTS_EPSILON) {
    return { revokedPoints: 0, revokedCny: 0 }
  }

  const balanceRow = typeof tx.userBalance?.findUnique === 'function'
    ? await tx.userBalance.findUnique({ where: { userId: params.userId } })
    : null
  const currentBalance = balanceRow ? toMoneyNumber(balanceRow.balance) : 0
  const deductCny = roundMoney(Math.min(currentBalance, pointsToCny(totalRevokedPoints)), 6)
  let balanceAfter = roundMoney(Math.max(0, currentBalance - deductCny), 6)

  if (balanceRow && deductCny > 0 && typeof tx.userBalance?.update === 'function') {
    const updatedBalance = await tx.userBalance.update({
      where: { userId: params.userId },
      data: { balance: { decrement: deductCny } },
    })
    if (updatedBalance && updatedBalance.balance !== undefined) {
      balanceAfter = roundMoney(Math.max(0, toMoneyNumber(updatedBalance.balance)), 6)
    }
  }

  if (deductCny > 0 && typeof tx.balanceTransaction?.upsert === 'function') {
    await tx.balanceTransaction.upsert({
      where: {
        userId_type_idempotencyKey: {
          userId: params.userId,
          type: 'refund_revoke',
          idempotencyKey: `refund_revoke:${params.orderNo}`,
        },
      },
      create: {
        userId: params.userId,
        type: 'refund_revoke',
        amount: -deductCny,
        balanceAfter,
        description: `订单退款收回未消耗积分（订单 ${params.orderNo}，-${totalRevokedPoints} 积分）`,
        externalOrderId: params.orderId,
        idempotencyKey: `refund_revoke:${params.orderNo}`,
      },
      update: {},
    })
  }

  return { revokedPoints: totalRevokedPoints, revokedCny: deductCny }
}
