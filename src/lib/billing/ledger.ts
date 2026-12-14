import { logInfo as _ulogInfo, logError as _ulogError } from '@/lib/logging/core'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { recordUsageCostOnly, buildBillingMeta } from './reporting'
import type { ApiType, UsageUnit } from './cost'
import { BillingOperationError, DailyLimitExceededError } from './errors'
import { roundMoney, toMoneyNumber, type MoneyValue } from './money'
import { canStartGeneration, cnyToPoints, GENERATION_CREDIT_FLOOR } from './credit-policy'
import { assertDailyLimit } from './daily-limit'
import { resolveGenerationPayerId } from '@/lib/account/request-context'
import { isWorkspaceOwnerRole, normalizeAccountRole } from '@/lib/account/permissions'
import { normalizePointMode, type PointMode } from './point-mode'
import { CreditLedgerError, isDeadlockOrSerializationError, transferPointsInTx } from './credit-ledger'
import {
  allocateBucketsForFreezeInTx,
  expireUserDueBucketsInTx,
  hasBucketDelegate,
  lockUserBalancesForBillingInTx,
  lockUsersForBillingInTx,
  mergeBucketAllocations,
  parseBucketAllocations,
  recordExpiredForfeitureTxInTx,
  rollbackBucketAllocationsInTx,
  settleBucketAllocationsInTx,
} from './credit-buckets'

type LedgerRecordParams = {
  projectId: string
  action: string
  apiType: ApiType
  model: string
  quantity: number
  unit: UsageUnit
  metadata?: Record<string, unknown>
  episodeId?: string | null
  taskType?: string | null
}

export type FreezeSnapshot = {
  id: string
  userId: string
  amount: number
  status: string
}

type BalanceSnapshot = {
  id: string
  userId: string
  balance: number
  frozenAmount: number
  totalSpent: number
  createdAt: Date
  updatedAt: Date
}

const MONEY_SCALE = 6
const MONEY_EPSILON = 1e-9
const MAX_DEADLOCK_RETRIES = 2

async function withDeadlockRetry<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation()
    } catch (error) {
      if (isDeadlockOrSerializationError(error) && attempt < MAX_DEADLOCK_RETRIES) {
        continue
      }
      throw error
    }
  }
}

function extractQuotaUserIdFromMetadata(rawMetadata: string | null | undefined): string | null {
  if (!rawMetadata) return null
  try {
    const parsed = JSON.parse(rawMetadata) as { quotaUserId?: unknown }
    if (typeof parsed?.quotaUserId === 'string' && parsed.quotaUserId.trim()) {
      return parsed.quotaUserId.trim()
    }
  } catch {
    // Ignore malformed metadata
  }
  return null
}

function normalizeMoney(value: number): number {
  return roundMoney(value, MONEY_SCALE)
}

/**
 * Bind money as an exact 6-decimal value. Passing a JS number to Prisma makes
 * MySQL compare DECIMAL(18,6) against a DOUBLE, so a balance topped up to
 * exactly the quote (e.g. 9.583602) reads as insufficient (9.58360199…).
 */
function moneyToDecimal(value: number): Prisma.Decimal {
  return new Prisma.Decimal(normalizeMoney(value).toFixed(MONEY_SCALE))
}

function toBalanceSnapshot(balance: {
  id: string
  userId: string
  balance: MoneyValue
  frozenAmount: MoneyValue
  totalSpent: MoneyValue
  createdAt: Date
  updatedAt: Date
}): BalanceSnapshot {
  return {
    id: balance.id,
    userId: balance.userId,
    balance: toMoneyNumber(balance.balance),
    frozenAmount: toMoneyNumber(balance.frozenAmount),
    totalSpent: toMoneyNumber(balance.totalSpent),
    createdAt: balance.createdAt,
    updatedAt: balance.updatedAt,
  }
}

export async function getBalance(userId: string) {
  const balance = await prisma.userBalance.upsert({
    where: { userId },
    create: { userId, balance: 0, frozenAmount: 0, totalSpent: 0 },
    update: {},
  })
  return toBalanceSnapshot(balance)
}

export type FundingSource = {
  isMember: boolean
  /** Not a member account: null. */
  pointMode: PointMode | null
  /** The member's manager account; null when not a member. */
  ownerUserId: string | null
}

/** Same membership test as api-auth/billing-identity: management roles and self-owned wallets have no funding source. */
export async function resolveFundingSource(userId: string): Promise<FundingSource> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, workspaceOwnerId: true, pointMode: true },
  })
  if (!user || isWorkspaceOwnerRole(normalizeAccountRole(user.role)) || !user.workspaceOwnerId || user.workspaceOwnerId === userId) {
    return { isMember: false, pointMode: null, ownerUserId: null }
  }
  return { isMember: true, pointMode: normalizePointMode(user.pointMode), ownerUserId: user.workspaceOwnerId }
}

/**
 * Gate/balance display: an unlimited member can spend their own balance plus
 * the manager's non-negative balance. The manager balance is never returned
 * to clients, only the resulting boolean.
 */
export async function getSpendableBalance(userId: string) {
  const [own, funding] = await Promise.all([getBalance(userId), resolveFundingSource(userId)])
  let spendableCny = own.balance
  if (funding.pointMode === 'unlimited' && funding.ownerUserId) {
    const owner = await getBalance(funding.ownerUserId)
    spendableCny = normalizeMoney(own.balance + Math.max(owner.balance, 0))
  }
  return { own, spendableCny, ...funding }
}

/**
 * First statement in a billing transaction: lock payer, quota owner and
 * manager `user` rows in id order, then read the current point mode under the
 * lock. Returns the manager id when auto top-up may be used for this reservation.
 */
async function lockPayerRows(
  tx: Prisma.TransactionClient,
  payerId: string,
  funding: FundingSource,
  extraIds: string[] = [],
) {
  const ids = Array.from(new Set([payerId, ...extraIds, ...(funding.ownerUserId ? [funding.ownerUserId] : [])])).sort()
  const rows = await tx.$queryRaw<Array<{ id: string; status: string | null; pointMode: string | null; workspaceOwnerId: string | null }>>(
    Prisma.sql`SELECT id, status, pointMode, workspaceOwnerId FROM user WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`,
  )
  const payer = rows.find((row) => row.id === payerId)
  if (!payer || (payer.status && payer.status !== 'active')) return null
  if (!funding.ownerUserId || payer.workspaceOwnerId !== funding.ownerUserId) return null
  const owner = rows.find((row) => row.id === funding.ownerUserId)
  if (owner?.status && owner.status !== 'active') return null
  return normalizePointMode(payer.pointMode) === 'unlimited' ? funding.ownerUserId : null
}

/**
 * Freeze `amount` inside the already-locked transaction. When the payer is an
 * unlimited member and cannot cover the reservation, transfer the shortfall
 * from the manager first, then reserve. Neither side is left half-written:
 * a failed transfer throws before anything changes, and a failed second
 * reserve rolls the whole transaction back.
 */
async function reserveWithAutoFund(
  tx: Prisma.TransactionClient,
  input: {
    userId: string
    amount: number
    fundingUserId: string | null
    freezeId: string
  },
): Promise<boolean> {
  const needDecimal = moneyToDecimal(GENERATION_CREDIT_FLOOR + input.amount)
  const reserve = () => tx.userBalance.updateMany({
    where: { userId: input.userId, balance: { gte: needDecimal } },
    data: {
      balance: { decrement: input.amount },
      frozenAmount: { increment: input.amount },
    },
  })
  if ((await reserve()).count === 1) return true
  if (!input.fundingUserId) return false

  // Locking read, not a snapshot read: another task may have refunded cents
  // after this transaction started, and MySQL REPEATABLE READ would hide it,
  // overstating the shortfall.
  const [row] = await tx.$queryRaw<Array<{ balance: Prisma.Decimal }>>(
    Prisma.sql`SELECT balance FROM user_balances WHERE userId = ${input.userId} FOR UPDATE`,
  )
  const balanceDecimal = row?.balance ?? new Prisma.Decimal(0)
  const shortfall = normalizeMoney(
    needDecimal.greaterThan(balanceDecimal)
      ? toMoneyNumber(needDecimal.minus(balanceDecimal))
      : 0.000001,
  )
  try {
    await transferPointsInTx(tx, {
      operation: 'auto_allocate',
      sourceUserId: input.fundingUserId,
      targetUserId: input.userId,
      points: cnyToPoints(shortfall),
      amountCny: shortfall,
      operatorId: input.userId,
      idempotencyKey: null,
      note: null,
      freezeId: input.freezeId,
    })
  } catch (error) {
    if (error instanceof CreditLedgerError && error.code === 'INSUFFICIENT_POINTS') return false
    throw error
  }
  if ((await reserve()).count === 1) return true
  throw new BillingOperationError('BILLING_AUTO_FUND_FAILED', 'Auto top-up did not cover the reservation', {
    userId: input.userId,
    freezeId: input.freezeId,
  })
}

export async function getFreezeByIdempotencyKey(idempotencyKey: string): Promise<FreezeSnapshot | null> {
  if (!idempotencyKey || !idempotencyKey.trim()) return null
  const freeze = await prisma.balanceFreeze.findUnique({
    where: { idempotencyKey },
    select: {
      id: true,
      userId: true,
      amount: true,
      status: true,
    },
  })
  if (!freeze) return null
  return {
    id: freeze.id,
    userId: freeze.userId,
    amount: toMoneyNumber(freeze.amount),
    status: freeze.status,
  }
}

export async function checkBalance(userId: string, requiredAmount: number): Promise<boolean> {
  const balance = await getBalance(userId)
  const required = Math.max(0, normalizeMoney(Number(requiredAmount) || 0))
  return canStartGeneration(balance.balance) && balance.balance - required >= GENERATION_CREDIT_FLOOR - MONEY_EPSILON
}

export async function freezeBalance(
  userId: string,
  amount: number,
  options?: {
    source?: string
    taskId?: string
    requestId?: string
    idempotencyKey?: string
    /** Sync callers must claim execution once, not replay a pending freeze. */
    rejectExisting?: boolean
    metadata?: Record<string, unknown>
  },
): Promise<string | null> {
  const normalizedAmount = normalizeMoney(Number(amount))
  if (!Number.isFinite(normalizedAmount) || normalizedAmount <= 0) {
    return null
  }
  const reuseFreeze = (existing: { id: string; userId: string; status: string }) => {
    if (existing.userId !== userId) {
      throw new BillingOperationError('BILLING_INVALID_FREEZE', 'Idempotency key belongs to another wallet')
    }
    if (options?.rejectExisting) {
      const code = existing.status === 'confirmed' ? 'BILLING_IDEMPOTENT_ALREADY_CONFIRMED'
        : existing.status === 'rolled_back' ? 'BILLING_IDEMPOTENT_ROLLED_BACK' : 'BILLING_IDEMPOTENT_IN_PROGRESS'
      throw new BillingOperationError(code, 'Billing request already claimed', { freezeId: existing.id })
    }
    return existing.id
  }

  // 幂等重放沿用原冻结，不再消耗一次当日额度；其余请求在动账前先校验每日上限。
  if (options?.idempotencyKey) {
    const existingFreeze = await prisma.balanceFreeze.findUnique({
      where: { idempotencyKey: options.idempotencyKey },
      select: { id: true, userId: true, status: true },
    })
    if (existingFreeze) return reuseFreeze(existingFreeze)
  }
  await assertDailyLimit(userId, { additionalCostCny: normalizedAmount })
  const quotaUserId = resolveGenerationPayerId(userId)
  const funding = await resolveFundingSource(userId)
  const freezeMetadata = { ...(options?.metadata || {}) }
  delete freezeMetadata.quotaUserId
  if (quotaUserId !== userId) freezeMetadata.quotaUserId = quotaUserId

  try {
    return await withDeadlockRetry(async () => {
      const result = await prisma.$transaction(async (tx) => {
        // Serialize reservations for this wallet/operator. The preflight above
        // alone races: two quotes can both observe the same remaining daily cap.
        // Lock before any consistent read so MySQL's snapshot includes the
        // previous reservation that just committed while this one waited.
        const fundingUserId = await lockPayerRows(tx, userId, funding, [quotaUserId])
        if (options?.idempotencyKey) {
          const existing = await tx.balanceFreeze.findUnique({
            where: { idempotencyKey: options.idempotencyKey },
          })
          if (existing) {
            return reuseFreeze(existing)
          }
        }
        await assertDailyLimit(userId, { additionalCostCny: normalizedAmount }, tx)

        const balance = await tx.userBalance.findUnique({ where: { userId } })
        if (!balance) {
          await tx.userBalance.create({
            data: { userId, balance: 0, frozenAmount: 0, totalSpent: 0 },
          })
        }

        if (hasBucketDelegate(tx)) {
          const expiryUserIds = fundingUserId
            ? Array.from(new Set([userId, fundingUserId])).sort()
            : [userId]
          for (const uid of expiryUserIds) {
            await expireUserDueBucketsInTx(tx, uid)
          }
        }

        const freezeId = `freeze_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`
        // Reserve only when the complete quote fits inside the remaining
        // evaluation credit. Unlimited members may have the shortfall topped up
        // from their manager in the same transaction before this reserve.
        if (!await reserveWithAutoFund(tx, {
          userId,
          amount: normalizedAmount,
          fundingUserId,
          freezeId,
        })) {
          return null
        }

        const bucketAllocations = await allocateBucketsForFreezeInTx(tx, userId, normalizedAmount)

        await tx.balanceFreeze.create({
          data: {
            id: freezeId,
            userId,
            amount: normalizedAmount,
            status: 'pending',
            source: options?.source || 'sync',
            taskId: options?.taskId || null,
            requestId: options?.requestId || null,
            idempotencyKey: options?.idempotencyKey || null,
            metadata: Object.keys(freezeMetadata).length ? JSON.stringify(freezeMetadata) : null,
            ...(bucketAllocations && bucketAllocations.length > 0
              ? { bucketAllocations: bucketAllocations as unknown as Prisma.InputJsonValue }
              : {}),
          },
        })

        return freezeId
      })

      return result
    })
  } catch (error) {
    // A limit changed after preflight must keep its quota error; treating it as
    // insufficient wallet balance hides the administrator's updated setting.
    if (error instanceof DailyLimitExceededError || error instanceof BillingOperationError) throw error
    if (
      options?.idempotencyKey
      && error instanceof Prisma.PrismaClientKnownRequestError
      && error.code === 'P2002'
    ) {
      const existing = await prisma.balanceFreeze.findUnique({
        where: { idempotencyKey: options.idempotencyKey },
        select: { id: true, userId: true, status: true },
      })
      if (existing?.id) {
        return reuseFreeze(existing)
      }
    }
    _ulogError('[Billing] freeze failed:', error)
    // Only an atomic "not enough balance" result returns null. Database errors
    // must not be misreported to the user as a depleted wallet.
    throw error
  }
}

async function lockBalanceFreezeForUpdate(
  tx: Prisma.TransactionClient,
  freezeId: string,
): Promise<{
  id: string
  userId: string
  amount: MoneyValue
  status: string
  metadata: string | null
  bucketAllocations?: unknown
} | null> {
  if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
    const rows = await tx.$queryRaw<Array<{
      id: string
      userId: string
      amount: MoneyValue
      status: string
      metadata: string | null
      bucketAllocations?: unknown
    }>>(
      Prisma.sql`SELECT id, userId, amount, status, metadata, bucketAllocations FROM balance_freezes WHERE id = ${freezeId} FOR UPDATE`,
    )
    return rows[0] ?? null
  }
  return await tx.balanceFreeze.findUnique({ where: { id: freezeId } })
}

export async function confirmChargeWithRecord(
  freezeId: string,
  recordParams: LedgerRecordParams,
  options?: {
    chargedAmount?: number
  },
): Promise<boolean> {
  try {
    const head = typeof prisma.balanceFreeze?.findUnique === 'function'
      ? await prisma.balanceFreeze.findUnique({ where: { id: freezeId }, select: { userId: true } })
      : null

    await withDeadlockRetry(() => prisma.$transaction(async (tx) => {
      if (head?.userId) {
        await lockUsersForBillingInTx(tx, [head.userId])
      }
      const freeze = await lockBalanceFreezeForUpdate(tx, freezeId)
      if (!freeze) {
        throw new BillingOperationError('BILLING_INVALID_FREEZE', 'Invalid freeze record', { freezeId })
      }
      const freezeAmount = normalizeMoney(toMoneyNumber(freeze.amount))

      if (freeze.status === 'confirmed') {
        return
      }

      if (freeze.status !== 'pending') {
        throw new BillingOperationError('BILLING_FREEZE_NOT_PENDING', 'Freeze is not pending', {
          freezeId,
          status: freeze.status,
        })
      }

      const requested = Number(options?.chargedAmount)
      const chargedAmount = normalizeMoney(Number.isFinite(requested) ? requested : freezeAmount)
      if (chargedAmount < 0 || chargedAmount - freezeAmount > MONEY_EPSILON) {
        throw new BillingOperationError('BILLING_INVALID_CHARGED_AMOUNT', 'Invalid chargedAmount', {
          freezeId,
          chargedAmount,
          freezeAmount,
        })
      }

      if (!head?.userId) {
        await lockUsersForBillingInTx(tx, [freeze.userId])
      }

      const switched = await tx.balanceFreeze.updateMany({
        where: {
          id: freezeId,
          status: 'pending',
        },
        data: { status: 'confirmed' },
      })
      if (switched.count === 0) {
        const latest = await tx.balanceFreeze.findUnique({ where: { id: freezeId } })
        if (latest?.status === 'confirmed') {
          return
        }
        throw new BillingOperationError('BILLING_FREEZE_NOT_PENDING', 'Freeze is not pending', {
          freezeId,
          status: latest?.status || null,
        })
      }

      await lockUserBalancesForBillingInTx(tx, [freeze.userId])

      const refundAmount = normalizeMoney(Math.max(0, freezeAmount - chargedAmount))
      const bucketAllocations = parseBucketAllocations(freeze.bucketAllocations)
      const bucketSettlement = bucketAllocations.length > 0
        ? await settleBucketAllocationsInTx(tx, freeze.userId, bucketAllocations, freezeAmount, chargedAmount)
        : { restorableCny: refundAmount, forfeitedCny: 0 }
      const effectiveRefundAmount = bucketSettlement.restorableCny

      const updatedBalance = await tx.userBalance.update({
        where: { userId: freeze.userId },
        data: {
          frozenAmount: { decrement: freezeAmount },
          totalSpent: { increment: chargedAmount },
          ...(effectiveRefundAmount > 0 ? { balance: { increment: effectiveRefundAmount } } : {}),
        },
      })

      if (bucketSettlement.forfeitedCny > 0) {
        await recordExpiredForfeitureTxInTx(
          tx,
          freeze.userId,
          bucketSettlement.forfeitedCny,
          toMoneyNumber(updatedBalance.balance),
          freezeId,
        )
      }

      if (chargedAmount > 0) {
        const metadata = { ...(recordParams.metadata || {}) }
        delete metadata.quotaUserId
        const actor = extractQuotaUserIdFromMetadata(freeze.metadata)
        if (actor) metadata.quotaUserId = actor
        await recordUsageCostOnly(tx, {
          ...recordParams,
          ...(recordParams.metadata || Object.keys(metadata).length ? { metadata } : {}),
          userId: freeze.userId,
          cost: chargedAmount,
          balanceAfter: toMoneyNumber(updatedBalance.balance),
          freezeId: freeze.id,
        })
      }
    }, {
      maxWait: 10_000,
      timeout: 10_000,
    }))

    return true
  } catch (error) {
    _ulogError('[Billing] confirm charge failed:', error)
    if (error instanceof BillingOperationError) {
      throw error
    }
    if (error instanceof Error) {
      throw new BillingOperationError('BILLING_CONFIRM_FAILED', error.message, { freezeId }, error)
    }
    throw new BillingOperationError('BILLING_CONFIRM_FAILED', `confirm charge failed: ${String(error)}`, { freezeId })
  }
}

export async function rollbackFreeze(freezeId: string): Promise<boolean> {
  try {
    const head = typeof prisma.balanceFreeze?.findUnique === 'function'
      ? await prisma.balanceFreeze.findUnique({ where: { id: freezeId }, select: { userId: true } })
      : null
    const preAutoAllocRows = typeof prisma.balanceTransaction?.findMany === 'function'
      ? await prisma.balanceTransaction.findMany({
          where: { freezeId, type: 'auto_allocate_in' },
          select: { userId: true, relatedId: true },
        })
      : []
    const preUserIds = Array.from(new Set([
      ...(head?.userId ? [head.userId] : []),
      ...preAutoAllocRows.flatMap((row) => [row.userId, row.relatedId || '']),
    ].filter((id): id is string => typeof id === 'string' && id.length > 0)))
    if (head?.userId && typeof prisma.user?.findUnique === 'function') {
      const funding = await resolveFundingSource(head.userId).catch(() => null)
      if (funding?.ownerUserId && !preUserIds.includes(funding.ownerUserId)) {
        preUserIds.push(funding.ownerUserId)
      }
    }

    await withDeadlockRetry(() => prisma.$transaction(async (tx) => {
      if (preUserIds.length > 0) {
        await lockUsersForBillingInTx(tx, preUserIds)
      }

      const freeze = await lockBalanceFreezeForUpdate(tx, freezeId)
      if (!freeze) {
        throw new Error('Invalid freeze record')
      }
      const freezeAmount = normalizeMoney(toMoneyNumber(freeze.amount))
      if (freeze.status === 'rolled_back') {
        return
      }
      if (freeze.status !== 'pending') {
        throw new Error('Freeze is not pending')
      }

      const autoAllocRows = typeof tx.balanceTransaction?.findMany === 'function'
        ? await tx.balanceTransaction.findMany({
            where: { freezeId, type: 'auto_allocate_in' },
          })
        : []
      const counterpartIds = Array.from(new Set(
        autoAllocRows
          .map((row) => row.relatedId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0 && id !== freeze.userId),
      )).sort()
      const allUserIds = Array.from(new Set([freeze.userId, ...counterpartIds])).sort()
      const preLockedSet = new Set(preUserIds)
      const missingUserIds = allUserIds.filter((id) => !preLockedSet.has(id))
      if (missingUserIds.length > 0) {
        await lockUsersForBillingInTx(tx, missingUserIds)
      }

      const switched = await tx.balanceFreeze.updateMany({
        where: {
          id: freezeId,
          status: 'pending',
        },
        data: { status: 'rolled_back' },
      })
      if (switched.count === 0) {
        const latest = await tx.balanceFreeze.findUnique({ where: { id: freezeId } })
        if (latest?.status === 'rolled_back') {
          return
        }
        throw new Error('Freeze is not pending')
      }

      await lockUserBalancesForBillingInTx(tx, allUserIds)

      const bucketAllocations = parseBucketAllocations(freeze.bucketAllocations)
      const bucketRollback = bucketAllocations.length > 0
        ? await rollbackBucketAllocationsInTx(tx, freeze.userId, bucketAllocations, freezeAmount)
        : { restorableCny: freezeAmount, forfeitedCny: 0 }

      const updatedBalance = await tx.userBalance.update({
        where: { userId: freeze.userId },
        data: {
          ...(bucketRollback.restorableCny > 0 ? { balance: { increment: bucketRollback.restorableCny } } : {}),
          frozenAmount: { decrement: freezeAmount },
        },
      })

      if (bucketRollback.forfeitedCny > 0) {
        await recordExpiredForfeitureTxInTx(
          tx,
          freeze.userId,
          bucketRollback.forfeitedCny,
          toMoneyNumber(updatedBalance?.balance ?? 0),
          freezeId,
        )
      }

      if (autoAllocRows.length > 0 && bucketRollback.restorableCny > MONEY_EPSILON) {
        const revertByManager = new Map<string, number>()
        for (const row of autoAllocRows) {
          const managerId = typeof row.relatedId === 'string' ? row.relatedId.trim() : ''
          if (!managerId || managerId === freeze.userId) continue
          const amt = normalizeMoney(Math.max(0, toMoneyNumber(row.amount)))
          if (amt <= MONEY_EPSILON) continue
          revertByManager.set(managerId, normalizeMoney((revertByManager.get(managerId) || 0) + amt))
        }

        let remainingRevertBudget = normalizeMoney(bucketRollback.restorableCny)
        let availableMemberBalance = updatedBalance && updatedBalance.balance !== undefined
          ? normalizeMoney(Math.max(0, toMoneyNumber(updatedBalance.balance)))
          : 0
        if (
          (!updatedBalance || updatedBalance.balance === undefined)
          && typeof (tx as { userBalance?: { findUnique?: unknown } }).userBalance?.findUnique === 'function'
        ) {
          const freshMemberBal = await tx.userBalance.findUnique({ where: { userId: freeze.userId } })
          availableMemberBalance = normalizeMoney(Math.max(0, toMoneyNumber(freshMemberBal?.balance ?? 0)))
        }

        for (const [managerId, allocatedCny] of Array.from(revertByManager.entries()).sort(([a], [b]) => a.localeCompare(b))) {
          if (remainingRevertBudget <= MONEY_EPSILON) break
          const intendedRevertCny = normalizeMoney(Math.min(allocatedCny, remainingRevertBudget))
          if (intendedRevertCny <= MONEY_EPSILON) continue

          const revertKey = `auto_allocate_revert:${freezeId}:${managerId}`
          if (typeof tx.balanceTransaction?.findFirst === 'function') {
            const existingRevert = await tx.balanceTransaction.findFirst({
              where: {
                userId: freeze.userId,
                type: 'auto_allocate_revert_out',
                idempotencyKey: revertKey,
              },
              select: { id: true },
            })
            if (existingRevert) {
              remainingRevertBudget = normalizeMoney(Math.max(0, remainingRevertBudget - intendedRevertCny))
              continue
            }
          }

          const actualRevertCny = normalizeMoney(Math.min(intendedRevertCny, availableMemberBalance))
          const uncollectedRevertCny = normalizeMoney(Math.max(0, intendedRevertCny - actualRevertCny))
          if (uncollectedRevertCny > MONEY_EPSILON) {
            _ulogError('[Billing] auto_allocate revert short due to insufficient member balance', {
              freezeId,
              memberUserId: freeze.userId,
              managerUserId: managerId,
              intendedRevertCny,
              actualRevertCny,
              uncollectedRevertCny,
            })
          }

          if (actualRevertCny > MONEY_EPSILON) {
            await transferPointsInTx(tx, {
              operation: 'auto_allocate_revert',
              sourceUserId: freeze.userId,
              targetUserId: managerId,
              points: cnyToPoints(actualRevertCny),
              amountCny: actualRevertCny,
              operatorId: freeze.userId,
              idempotencyKey: revertKey,
              note: null,
              freezeId,
            })
            availableMemberBalance = normalizeMoney(Math.max(0, availableMemberBalance - actualRevertCny))
          }

          remainingRevertBudget = normalizeMoney(Math.max(0, remainingRevertBudget - intendedRevertCny))
        }
      }
    }))

    return true
  } catch (error) {
    _ulogError('[Billing] rollback freeze failed:', error)
    return false
  }
}

export async function increasePendingFreezeAmount(freezeId: string, delta: number): Promise<boolean> {
  const normalizedDelta = normalizeMoney(Number(delta))
  if (!Number.isFinite(normalizedDelta) || normalizedDelta < 0) {
    throw new BillingOperationError('BILLING_INVALID_DELTA', 'delta must be a non-negative number', {
      freezeId,
      delta,
    })
  }
  if (normalizedDelta === 0) {
    return true
  }

  try {
    const head = await prisma.balanceFreeze.findUnique({
      where: { id: freezeId },
      select: { userId: true, metadata: true },
    })
    if (!head) {
      throw new BillingOperationError('BILLING_INVALID_FREEZE', 'Invalid freeze record', { freezeId })
    }
    const funding = await resolveFundingSource(head.userId)
    const preQuotaUserId = extractQuotaUserIdFromMetadata(head.metadata) ?? resolveGenerationPayerId(head.userId)
    const result = await withDeadlockRetry(() => prisma.$transaction(async (tx) => {
      const fundingUserId = await lockPayerRows(
        tx,
        head.userId,
        funding,
        preQuotaUserId !== head.userId ? [preQuotaUserId] : [],
      )
      const freeze = await lockBalanceFreezeForUpdate(tx, freezeId)
      if (!freeze) {
        throw new BillingOperationError('BILLING_INVALID_FREEZE', 'Invalid freeze record', { freezeId })
      }
      if (freeze.status === 'confirmed') {
        return true
      }
      if (freeze.status !== 'pending') {
        throw new BillingOperationError('BILLING_FREEZE_NOT_PENDING', 'Freeze is not pending', {
          freezeId,
          status: freeze.status,
        })
      }

      const limitUserId = extractQuotaUserIdFromMetadata(freeze.metadata) ?? resolveGenerationPayerId(freeze.userId)
      await assertDailyLimit(limitUserId, { additionalCostCny: normalizedDelta }, tx)

      if (hasBucketDelegate(tx)) {
        const expiryUserIds = fundingUserId
          ? Array.from(new Set([freeze.userId, fundingUserId])).sort()
          : [freeze.userId]
        for (const uid of expiryUserIds) {
          await expireUserDueBucketsInTx(tx, uid)
        }
      }

      if (!await reserveWithAutoFund(tx, {
        userId: freeze.userId,
        amount: normalizedDelta,
        fundingUserId,
        freezeId,
      })) {
        return false
      }

      const extraAllocations = await allocateBucketsForFreezeInTx(tx, freeze.userId, normalizedDelta)
      const mergedAllocations = extraAllocations && extraAllocations.length > 0
        ? mergeBucketAllocations(parseBucketAllocations(freeze.bucketAllocations), extraAllocations)
        : null

      const switched = await tx.balanceFreeze.updateMany({
        where: {
          id: freezeId,
          status: 'pending',
        },
        data: {
          amount: { increment: normalizedDelta },
          ...(mergedAllocations
            ? { bucketAllocations: mergedAllocations as unknown as Prisma.InputJsonValue }
            : {}),
        },
      })
      if (switched.count === 0) {
        throw new BillingOperationError('BILLING_FREEZE_NOT_PENDING', 'Freeze is not pending', { freezeId })
      }
      return true
    }))

    return result
  } catch (error) {
    _ulogError('[Billing] increase pending freeze failed:', error)
    if (error instanceof DailyLimitExceededError || error instanceof BillingOperationError) {
      throw error
    }
    if (error instanceof Error) {
      throw new BillingOperationError('BILLING_FREEZE_EXPAND_FAILED', error.message, { freezeId, delta: normalizedDelta }, error)
    }
    throw new BillingOperationError('BILLING_FREEZE_EXPAND_FAILED', `increase freeze failed: ${String(error)}`, { freezeId, delta: normalizedDelta })
  }
}

export async function recordShadowUsage(
  userId: string,
  params: {
    projectId: string
    episodeId?: string | null
    taskType?: string | null
    action: string
    apiType: ApiType
    model: string
    quantity: number
    unit: UsageUnit
    cost: number
    metadata?: Record<string, unknown>
  },
): Promise<boolean> {
  try {
    await prisma.$transaction(async (tx) => {
      const balance = await tx.userBalance.upsert({
        where: { userId },
        create: { userId, balance: 0, frozenAmount: 0, totalSpent: 0 },
        update: {},
      })

      const metadataSummary = params.metadata
        ? JSON.stringify(params.metadata).slice(0, 500)
        : ''

      await tx.balanceTransaction.create({
        data: {
          userId,
          type: 'shadow_consume',
          amount: 0,
          balanceAfter: toMoneyNumber(balance.balance),
          description: `[SHADOW] ${params.action} - ${params.model} - ¥${params.cost.toFixed(4)}${metadataSummary ? ` | ${metadataSummary}` : ''}`,
          relatedId: null,
          freezeId: null,
          projectId: params.projectId || null,
          episodeId: params.episodeId || null,
          taskType: params.taskType || params.action || null,
          billingMeta: buildBillingMeta(params),
        },
      })
    })
    return true
  } catch (error) {
    _ulogError('[Billing] record shadow usage failed:', error)
    return false
  }
}

type AddBalanceOptions = {
  reason?: string
  operatorId?: string
  externalOrderId?: string
  idempotencyKey?: string
  type?: 'recharge' | 'adjust'
}

function resolveAddBalanceOptions(reasonOrOptions?: string | AddBalanceOptions): AddBalanceOptions {
  if (typeof reasonOrOptions === 'string') {
    return { reason: reasonOrOptions, type: 'recharge' }
  }
  return {
    reason: reasonOrOptions?.reason,
    operatorId: reasonOrOptions?.operatorId,
    externalOrderId: reasonOrOptions?.externalOrderId,
    idempotencyKey: reasonOrOptions?.idempotencyKey,
    type: reasonOrOptions?.type || 'recharge',
  }
}

export async function addBalance(userId: string, amount: number, reasonOrOptions?: string | AddBalanceOptions): Promise<boolean> {
  try {
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error('amount must be a positive number')
    }
    const options = resolveAddBalanceOptions(reasonOrOptions)
    const relatedId = options.externalOrderId || null

    await prisma.$transaction(async (tx) => {
      if (options.idempotencyKey) {
        const existing = await tx.balanceTransaction.findFirst({
          where: {
            userId,
            type: options.type || 'recharge',
            idempotencyKey: options.idempotencyKey,
          },
          select: { id: true },
        })
        if (existing) {
          return
        }
      }

      const updatedBalance = await tx.userBalance.upsert({
        where: { userId },
        create: { userId, balance: amount, frozenAmount: 0, totalSpent: 0 },
        update: { balance: { increment: amount } },
      })

      const auditSummary = JSON.stringify({
        reason: options.reason || null,
        operatorId: options.operatorId || null,
        externalOrderId: options.externalOrderId || null,
        idempotencyKey: options.idempotencyKey || null,
      })

      await tx.balanceTransaction.create({
        data: {
          userId,
          type: options.type || 'recharge',
          amount,
          balanceAfter: toMoneyNumber(updatedBalance.balance),
          description: `${options.reason || 'balance recharge'}${auditSummary ? ` | audit=${auditSummary}` : ''}`,
          relatedId,
          freezeId: null,
          operatorId: options.operatorId || null,
          externalOrderId: options.externalOrderId || null,
          idempotencyKey: options.idempotencyKey || null,
        },
      })
    })

    _ulogInfo(`[Balance] add balance success: userId=${userId}, amount=¥${amount}, reason=${options.reason || 'N/A'}`)
    return true
  } catch (error) {
    _ulogError('[Balance] add balance failed:', error)
    return false
  }
}
