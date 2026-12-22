import { SUBACCOUNT_ROLES, isSubaccountRole, normalizeAccountRole } from '@/lib/account/permissions'
import { memberControls } from '@/lib/account/member-controls'
import { TEAM_BATCH_LIMIT } from '@/lib/account/team-limits'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { cnyToPoints, pointsToCny } from './credit-policy'
import { toMoneyNumber } from './money'
import {
  allocateBucketsForFreezeInTx,
  settleBucketAllocationsInTx,
  expireUserDueBucketsInTx,
  grantCreditBucketInTx,
  hasBucketDelegate,
  syncBucketsForTransferInTx,
} from './credit-buckets'

export type CreditOperation = 'recharge' | 'allocate' | 'reclaim' | 'auto_allocate' | 'auto_allocate_revert'

export class CreditLedgerError extends Error {
  constructor(
    public readonly code: 'INVALID_POINTS' | 'INSUFFICIENT_POINTS' | 'ACCOUNT_NOT_FOUND' | 'IDEMPOTENCY_CONFLICT',
    message: string,
  ) {
    super(message)
    this.name = 'CreditLedgerError'
  }
}

type CreditMutationOptions = {
  operatorId: string
  idempotencyKey: string
  note?: string | null
}

type BalanceResult = {
  userId: string
  balanceCny: number
  balancePoints: number
}

export type CreditMutationResult = {
  operation: CreditOperation
  points: number
  amountCny: number
  source: BalanceResult | null
  target: BalanceResult
  idempotent: boolean
}

/**
 * Bind money as an exact 6-decimal value so MySQL compares DECIMAL(18,6)
 * against DECIMAL instead of DOUBLE, which misjudges exact equality.
 */
function toAmountDecimal(value: number): Prisma.Decimal {
  return new Prisma.Decimal(toMoneyNumber(value).toFixed(6))
}

function readPositiveIntegerPoints(points: number) {
  if (!Number.isSafeInteger(points) || points <= 0) {
    throw new CreditLedgerError('INVALID_POINTS', '积分必须是大于 0 的整数。')
  }
  return points
}

function readPositiveReclaimPoints(points: number) {
  if (!Number.isFinite(points) || points <= 0 || points > 2_000_000_000
    || Math.abs(points * 10_000 - Math.round(points * 10_000)) > 0.00001) {
    throw new CreditLedgerError('INVALID_POINTS', '收回积分须为正数，最多保留 4 位小数。')
  }
  return Math.round(points * 10_000) / 10_000
}

function snapshot(userId: string, balance: Prisma.Decimal | number): BalanceResult {
  const balanceCny = toMoneyNumber(balance)
  return { userId, balanceCny, balancePoints: cnyToPoints(balanceCny) }
}

function auditDescription(input: {
  operation: CreditOperation
  points: number
  amountCny: number
  operatorId: string
  counterpartId?: string | null
  note?: string | null
}) {
  return JSON.stringify({
    operation: input.operation,
    points: input.points,
    amountCny: input.amountCny,
    operatorId: input.operatorId,
    counterpartId: input.counterpartId || null,
    note: input.note?.trim() || null,
    pointsPerCny: 100,
  })
}

async function readBalanceInTransaction(tx: Prisma.TransactionClient, userId: string) {
  return await tx.userBalance.upsert({
    where: { userId },
    create: { userId, balance: 0, frozenAmount: 0, totalSpent: 0 },
    update: {},
  })
}

function prismaErrorCode(error: unknown): string {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : ''
}

export function isDeadlockOrSerializationError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const rec = error as { code?: unknown; message?: unknown; meta?: { code?: unknown }; cause?: unknown }
  if (rec.code === 'P2034') return true
  if (rec.meta?.code === '1213' || rec.meta?.code === 1213) return true
  const msg = typeof rec.message === 'string' ? rec.message.toLowerCase() : ''
  if (msg.includes('deadlock found') || msg.includes('er_lock_deadlock') || msg.includes('1213')) {
    return true
  }
  return rec.cause && rec.cause !== error ? isDeadlockOrSerializationError(rec.cause) : false
}

function assertIdempotentAmount(stored: Prisma.Decimal | number, expectedCny: number) {
  if (Math.round(Math.abs(toMoneyNumber(stored)) * 1_000_000) !== Math.round(expectedCny * 1_000_000)) {
    throw new CreditLedgerError(
      'IDEMPOTENCY_CONFLICT',
      '同一积分请求编号不能用于不同的积分数量。请关闭弹窗后重新操作。',
    )
  }
}

async function readCurrentBalance(userId: string) {
  return await prisma.userBalance.upsert({
    where: { userId },
    create: { userId, balance: 0, frozenAmount: 0, totalSpent: 0 },
    update: {},
  })
}

export async function rechargeAccountPoints(
  targetUserId: string,
  pointsInput: number,
  options: CreditMutationOptions,
): Promise<CreditMutationResult> {
  const points = readPositiveIntegerPoints(pointsInput)
  const amountCny = pointsToCny(points)

  const replay = async (): Promise<CreditMutationResult | null> => {
    const existing = await prisma.balanceTransaction.findFirst({
      where: { userId: targetUserId, type: 'recharge', idempotencyKey: options.idempotencyKey },
      select: { amount: true },
    })
    if (!existing) return null
    assertIdempotentAmount(existing.amount, amountCny)
    const current = await readCurrentBalance(targetUserId)
    return {
      operation: 'recharge',
      points,
      amountCny,
      source: null,
      target: snapshot(targetUserId, current.balance),
      idempotent: true,
    }
  }

  const execute = async (attempt: number): Promise<CreditMutationResult> => {
    try {
      return await prisma.$transaction(async (tx) => {
        const existing = await tx.balanceTransaction.findFirst({
          where: { userId: targetUserId, type: 'recharge', idempotencyKey: options.idempotencyKey },
          select: { amount: true },
        })
        if (existing) {
          assertIdempotentAmount(existing.amount, amountCny)
          const current = await readBalanceInTransaction(tx, targetUserId)
          return {
            operation: 'recharge' as const,
            points,
            amountCny,
            source: null,
            target: snapshot(targetUserId, current.balance),
            idempotent: true,
          }
        }

        // A manual platform recharge is permanent balance: back it with a bucket
        // so the bucket summary stays equal to the wallet (legacy stores without
        // the bucket delegate keep the plain wallet increment below).
        if (hasBucketDelegate(tx)) {
          const granted = await grantCreditBucketInTx(tx, {
            userId: targetUserId,
            sourceType: 'admin_grant',
            sourceId: options.operatorId,
            points,
            expiresAt: null,
            refundable: false,
            reclaimable: false,
            operatorId: options.operatorId,
            idempotencyKey: options.idempotencyKey,
            description: auditDescription({
              operation: 'recharge',
              points,
              amountCny,
              operatorId: options.operatorId,
              note: options.note,
            }),
          })
          return {
            operation: 'recharge' as const,
            points,
            amountCny,
            source: null,
            target: snapshot(targetUserId, granted.balanceAfter),
            idempotent: granted.idempotent,
          }
        }

        const target = await tx.userBalance.upsert({
          where: { userId: targetUserId },
          create: { userId: targetUserId, balance: amountCny, frozenAmount: 0, totalSpent: 0 },
          update: { balance: { increment: amountCny } },
        })
        await tx.balanceTransaction.create({
          data: {
            userId: targetUserId,
            type: 'recharge',
            amount: amountCny,
            balanceAfter: target.balance,
            description: auditDescription({
              operation: 'recharge',
              points,
              amountCny,
              operatorId: options.operatorId,
              note: options.note,
            }),
            operatorId: options.operatorId,
            idempotencyKey: options.idempotencyKey,
          },
        })

        return {
          operation: 'recharge' as const,
          points,
          amountCny,
          source: null,
          target: snapshot(targetUserId, target.balance),
          idempotent: false,
        }
      }, { maxWait: 10_000, timeout: 10_000, isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
    } catch (error) {
      const code = prismaErrorCode(error)
      if (isDeadlockOrSerializationError(error) && attempt < 2) return await execute(attempt + 1)
      if (code === 'P2002' || isDeadlockOrSerializationError(error)) {
        const existing = await replay()
        if (existing) return existing
      }
      throw error
    }
  }

  return await execute(0)
}

async function lockAccounts(tx: Prisma.TransactionClient, ids: string[]) {
  const orderedIds = Array.from(new Set(ids)).sort()
  if (!orderedIds.length) return
  await tx.$queryRaw(Prisma.sql`SELECT id FROM user WHERE id IN (${Prisma.join(orderedIds)}) ORDER BY id FOR UPDATE`)
}

type TransferPointsInTxInput = {
  operation: 'allocate' | 'reclaim' | 'auto_allocate' | 'auto_allocate_revert'
  sourceUserId: string
  targetUserId: string
  points: number
  amountCny: number
  operatorId: string
  idempotencyKey: string | null
  note?: string | null
  freezeId?: string | null
  now?: Date
}

export async function transferPointsInTx(
  tx: Prisma.TransactionClient,
  input: TransferPointsInTxInput,
): Promise<CreditMutationResult> {
  const { points, amountCny, operation, sourceUserId, targetUserId } = input
  const sourceType = `${operation}_out`
  const targetType = `${operation}_in`
  await readBalanceInTransaction(tx, sourceUserId)
  const debited = await tx.userBalance.updateMany({
    where: { userId: sourceUserId, balance: { gte: toAmountDecimal(amountCny) } },
    data: { balance: { decrement: amountCny } },
  })
  if (debited.count !== 1) {
    throw new CreditLedgerError('INSUFFICIENT_POINTS', '可用积分不足，无法完成此次操作。')
  }

  const [source, target] = await Promise.all([
    tx.userBalance.findUniqueOrThrow({ where: { userId: sourceUserId } }),
    tx.userBalance.upsert({
      where: { userId: targetUserId },
      create: { userId: targetUserId, balance: amountCny, frozenAmount: 0, totalSpent: 0 },
      update: { balance: { increment: amountCny } },
    }),
  ])

  await syncBucketsForTransferInTx(tx, {
    operation,
    sourceUserId,
    targetUserId,
    points,
    note: input.note,
    freezeId: input.freezeId,
    now: input.now,
    skipUserLock: true,
  })
  await tx.balanceTransaction.createMany({
    data: [
      {
        userId: sourceUserId,
        type: sourceType,
        amount: -amountCny,
        balanceAfter: source.balance,
        description: auditDescription({ ...input, counterpartId: targetUserId }),
        relatedId: targetUserId,
        freezeId: input.freezeId || null,
        operatorId: input.operatorId,
        idempotencyKey: input.idempotencyKey,
      },
      {
        userId: targetUserId,
        type: targetType,
        amount: amountCny,
        balanceAfter: target.balance,
        description: auditDescription({ ...input, counterpartId: sourceUserId }),
        relatedId: sourceUserId,
        freezeId: input.freezeId || null,
        operatorId: input.operatorId,
        idempotencyKey: input.idempotencyKey,
      },
    ],
  })
  return {
    operation,
    points,
    amountCny,
    source: snapshot(sourceUserId, source.balance),
    target: snapshot(targetUserId, target.balance),
    idempotent: false,
  }
}

async function transferPoints(input: {
  operation: 'allocate' | 'reclaim'
  sourceUserId: string
  targetUserId: string
  pointsInput: number
  options: CreditMutationOptions
}): Promise<CreditMutationResult> {
  const points = input.operation === 'reclaim'
    ? readPositiveReclaimPoints(input.pointsInput)
    : readPositiveIntegerPoints(input.pointsInput)
  const amountCny = pointsToCny(points)
  const sourceType = input.operation === 'allocate' ? 'allocate_out' : 'reclaim_out'
  const targetType = input.operation === 'allocate' ? 'allocate_in' : 'reclaim_in'

  const replay = async (): Promise<CreditMutationResult | null> => {
    const existing = await prisma.balanceTransaction.findFirst({
      where: {
        userId: input.sourceUserId,
        type: sourceType,
        idempotencyKey: input.options.idempotencyKey,
      },
      select: { amount: true },
    })
    if (!existing) return null
    assertIdempotentAmount(existing.amount, amountCny)
    const [source, target] = await Promise.all([
      readCurrentBalance(input.sourceUserId),
      readCurrentBalance(input.targetUserId),
    ])
    return {
      operation: input.operation,
      points,
      amountCny,
      source: snapshot(input.sourceUserId, source.balance),
      target: snapshot(input.targetUserId, target.balance),
      idempotent: true,
    }
  }

  const execute = async (attempt: number): Promise<CreditMutationResult> => {
    try {
      return await prisma.$transaction(async (tx) => {
        await lockAccounts(tx, [input.sourceUserId, input.targetUserId])
        if (hasBucketDelegate(tx)) {
          await expireUserDueBucketsInTx(tx, input.sourceUserId)
        }
        const existing = await tx.balanceTransaction.findFirst({
      where: {
        userId: input.sourceUserId,
        type: sourceType,
        idempotencyKey: input.options.idempotencyKey,
      },
      select: { amount: true },
    })
    if (existing) {
      assertIdempotentAmount(existing.amount, amountCny)
      const [source, target] = await Promise.all([
        readBalanceInTransaction(tx, input.sourceUserId),
        readBalanceInTransaction(tx, input.targetUserId),
      ])
      return {
        operation: input.operation,
        points,
        amountCny,
        source: snapshot(input.sourceUserId, source.balance),
        target: snapshot(input.targetUserId, target.balance),
        idempotent: true,
      }
    }

    return await transferPointsInTx(tx, {
      operation: input.operation,
      sourceUserId: input.sourceUserId,
      targetUserId: input.targetUserId,
      points,
      amountCny,
      operatorId: input.options.operatorId,
      idempotencyKey: input.options.idempotencyKey,
      note: input.options.note,
    })
      }, { maxWait: 10_000, timeout: 10_000, isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
    } catch (error) {
      const code = prismaErrorCode(error)
      if (isDeadlockOrSerializationError(error) && attempt < 2) return await execute(attempt + 1)
      if (code === 'P2002' || isDeadlockOrSerializationError(error)) {
        const existing = await replay()
        if (existing) return existing
      }
      throw error
    }
  }

  return await execute(0)
}

export async function allocateAccountPoints(
  managerUserId: string,
  subaccountUserId: string,
  points: number,
  options: CreditMutationOptions,
) {
  return await transferPoints({
    operation: 'allocate',
    sourceUserId: managerUserId,
    targetUserId: subaccountUserId,
    pointsInput: points,
    options,
  })
}

export async function allocateAccountPointsBulk(input: {
  operatorId: string
  targetUserIds: string[]
  points: number
  idempotencyKey: string
  note?: string | null
}) {
  const points = readPositiveIntegerPoints(input.points)
  const amountCny = pointsToCny(points)
  const targetUserIds = Array.from(new Set(input.targetUserIds))
  if (!targetUserIds.length) throw new CreditLedgerError('INVALID_POINTS', '请至少选择一个分配账号。')
  if (targetUserIds.length > TEAM_BATCH_LIMIT || targetUserIds.includes(input.operatorId)) throw new CreditLedgerError('INVALID_POINTS', '批量分配名单无效。')
  const keys = targetUserIds.map((userId) => `${input.idempotencyKey}:${userId}`)
  const existingRows = await prisma.balanceTransaction.findMany({
    where: { userId: input.operatorId, type: 'allocate_out', idempotencyKey: { in: keys } },
    select: { relatedId: true, amount: true },
  })
  const existingAmounts = new Map<string, Prisma.Decimal>()
  for (const row of existingRows) {
    if (!row.relatedId || !targetUserIds.includes(row.relatedId)) continue
    assertIdempotentAmount(row.amount, amountCny)
    existingAmounts.set(row.relatedId, row.amount)
  }

  const execute = async (attempt: number) => {
    try {
      return await prisma.$transaction(async (tx) => {
        await lockAccounts(tx, [input.operatorId, ...targetUserIds])
        // Membership can change between the route check and acquiring the row locks.
        const members = await tx.user.findMany({
          where: { id: { in: targetUserIds }, status: 'active', role: { in: [...SUBACCOUNT_ROLES] },
            OR: [{ workspaceOwnerId: input.operatorId }, { workspaceOwnerId: null, parentAccountId: input.operatorId }] },
          select: { id: true },
        })
        if (members.length !== targetUserIds.length) throw new CreditLedgerError('ACCOUNT_NOT_FOUND', '成员已停用或归属发生变化，请刷新后重新选择。')
        if (hasBucketDelegate(tx)) {
          await expireUserDueBucketsInTx(tx, input.operatorId)
        }
        const replayRows = await tx.balanceTransaction.findMany({
          where: { userId: input.operatorId, type: 'allocate_out', idempotencyKey: { in: keys } },
          select: { relatedId: true, amount: true },
        })
        const replayed = new Set(existingAmounts.keys())
        for (const row of replayRows) {
          if (!row.relatedId || !targetUserIds.includes(row.relatedId)) continue
          assertIdempotentAmount(row.amount, amountCny)
          replayed.add(row.relatedId)
        }
        const remaining = targetUserIds.filter((userId) => !replayed.has(userId))
        const manager = await readBalanceInTransaction(tx, input.operatorId)
        const requiredAmount = toAmountDecimal(amountCny).mul(remaining.length)
        const balanceAmount = toAmountDecimal(toMoneyNumber(manager.balance))
        if (balanceAmount.lt(requiredAmount)) {
          throw new CreditLedgerError('INSUFFICIENT_POINTS', `可用积分不足：需要 ${cnyToPoints(requiredAmount.toNumber())} 积分，当前可用 ${cnyToPoints(balanceAmount.toNumber())} 积分。`)
        }
        for (const userId of remaining) {
          await transferPointsInTx(tx, {
            operation: 'allocate',
            sourceUserId: input.operatorId,
            targetUserId: userId,
            points,
            amountCny,
            operatorId: input.operatorId,
            idempotencyKey: `${input.idempotencyKey}:${userId}`,
            note: input.note,
          })
        }
        return {
          allocated: targetUserIds.map((userId) => ({ userId, points, idempotent: replayed.has(userId) })),
          operatorBalancePoints: cnyToPoints(balanceAmount.minus(requiredAmount).toNumber()),
        }
      }, { maxWait: 10_000, timeout: targetUserIds.length > 100 ? 60_000 : 30_000, isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
    } catch (error) {
      if (isDeadlockOrSerializationError(error) && attempt < 2) return await execute(attempt + 1)
      throw error
    }
  }
  return await execute(0)
}

// Platform grants are issued without a source wallet. Retire them symmetrically.
export async function adjustPlatformWallet(operatorId: string, userId: string, change:
  | { sponsored: boolean }
  | { points: number; idempotencyKey: string; note?: string | null }) {
  return prisma.$transaction(async tx => {
    await lockAccounts(tx, [operatorId, userId])
    const operator = await tx.user.findFirst({ where: { id: operatorId, role: 'super_admin', status: 'active' }, select: { id: true } })
    const account = operatorId === userId ? operator : await tx.user.findFirst({
      where: { id: userId, parentAccountId: operatorId, role: 'admin', accountLayer: 'team_admin', billingOrigin: 'b2b_managed', status: { not: 'deleted' } }, select: { id: true },
    })
    if (!operator || !account) throw new CreditLedgerError('ACCOUNT_NOT_FOUND', '只能管理本人或直属企业管理账号。')
    if ('sponsored' in change) {
      await tx.user.update({ where: { id: userId }, data: { pointMode: change.sponsored ? 'sponsored' : 'allocated' } })
      return { sponsored: change.sponsored, amountCny: 0, idempotent: false }
    }
    const points = readPositiveReclaimPoints(change.points)
    const amountCny = pointsToCny(points)
    const where = { userId, type: 'platform_reclaim', idempotencyKey: change.idempotencyKey }
    const previous = await tx.balanceTransaction.findFirst({ where, select: { amount: true } })
    if (previous) assertIdempotentAmount(previous.amount, amountCny)
    else {
      if (hasBucketDelegate(tx)) await expireUserDueBucketsInTx(tx, userId)
      const result = await tx.userBalance.updateMany({ where: { userId, balance: { gte: toAmountDecimal(amountCny) } }, data: { balance: { decrement: amountCny } } })
      if (!result.count) throw new CreditLedgerError('INSUFFICIENT_POINTS', '可用积分不足，冻结积分不能收回。')
      const allocations = await allocateBucketsForFreezeInTx(tx, userId, amountCny)
      if (allocations?.length) await settleBucketAllocationsInTx(tx, userId, allocations, amountCny, amountCny)
    }
    const { balance } = await tx.userBalance.findUniqueOrThrow({ where: { userId } })
    if (!previous) await tx.balanceTransaction.create({ data: { ...where, amount: -amountCny, balanceAfter: balance, operatorId, description: change.note || '平台收回固定积分' } })
    return { amountCny, target: snapshot(userId, balance), idempotent: !!previous }
  })
}

export async function allocateLeaderPointsBulk(input: {
  leaderUserId: string
  targetUserIds: string[]
  points: number
  idempotencyKey: string
  note?: string | null
}) {
  const points = readPositiveIntegerPoints(input.points)
  const amountCny = pointsToCny(points)
  const targetUserIds = Array.from(new Set(input.targetUserIds))
  if (!targetUserIds.length) throw new CreditLedgerError('INVALID_POINTS', '请至少选择一个分配成员。')
  if (targetUserIds.length > TEAM_BATCH_LIMIT || targetUserIds.includes(input.leaderUserId)) {
    throw new CreditLedgerError('INVALID_POINTS', '分配成员名单无效（不能包含自己）。')
  }
  const keys = targetUserIds.map((userId) => `ldr:${input.idempotencyKey}:${userId}`)
  const existingRows = await prisma.balanceTransaction.findMany({
    where: { userId: input.leaderUserId, type: 'allocate_out', idempotencyKey: { in: keys } },
    select: { relatedId: true, amount: true },
  })
  const existingAmounts = new Map<string, Prisma.Decimal>()
  for (const row of existingRows) {
    if (!row.relatedId || !targetUserIds.includes(row.relatedId)) continue
    assertIdempotentAmount(row.amount, amountCny)
    existingAmounts.set(row.relatedId, row.amount)
  }

  const execute = async (attempt: number) => {
    try {
      return await prisma.$transaction(async (tx) => {
        await lockAccounts(tx, [input.leaderUserId, ...targetUserIds])
        const leader = await tx.user.findUnique({
          where: { id: input.leaderUserId },
          select: { id: true, status: true, role: true, projectLeader: true, permissions: true, workspaceOwnerId: true, parentAccountId: true },
        })
        // Legacy subaccounts may only carry parentAccountId; membership queries
        // below accept both links, so the leader lookup must resolve the same owner.
        const ownerId = leader?.workspaceOwnerId?.trim() || leader?.parentAccountId?.trim() || ''
        if (
          !leader
          || leader.status !== 'active'
          || !isSubaccountRole(normalizeAccountRole(leader.role))
          || !leader.projectLeader
          || memberControls(leader.permissions).viewer
          || !ownerId
        ) {
          throw new CreditLedgerError('ACCOUNT_NOT_FOUND', '当前账号不是启用的项目组长，无法分发积分。')
        }

        const members = await tx.user.findMany({
          where: {
            id: { in: targetUserIds },
            status: 'active',
            role: { in: [...SUBACCOUNT_ROLES] },
            OR: [{ workspaceOwnerId: ownerId }, { workspaceOwnerId: null, parentAccountId: ownerId }],
          },
          select: { id: true },
        })
        if (members.length !== targetUserIds.length) {
          throw new CreditLedgerError('ACCOUNT_NOT_FOUND', '目标成员已停用或不属于同一团队工作区，请刷新后重试。')
        }

        if (hasBucketDelegate(tx)) {
          await expireUserDueBucketsInTx(tx, input.leaderUserId)
        }
        const replayRows = await tx.balanceTransaction.findMany({
          where: { userId: input.leaderUserId, type: 'allocate_out', idempotencyKey: { in: keys } },
          select: { relatedId: true, amount: true },
        })
        const replayed = new Set(existingAmounts.keys())
        for (const row of replayRows) {
          if (!row.relatedId || !targetUserIds.includes(row.relatedId)) continue
          assertIdempotentAmount(row.amount, amountCny)
          replayed.add(row.relatedId)
        }
        const remaining = targetUserIds.filter((userId) => !replayed.has(userId))
        // Strictly debits the leader's own wallet balance; never auto-pulls from owner/platform.
        const leaderBalance = await readBalanceInTransaction(tx, input.leaderUserId)
        const requiredAmount = toAmountDecimal(amountCny).mul(remaining.length)
        const availableAmount = toAmountDecimal(toMoneyNumber(leaderBalance.balance))
        if (availableAmount.lt(requiredAmount)) {
          throw new CreditLedgerError(
            'INSUFFICIENT_POINTS',
            `本人钱包可用积分不足：需要 ${cnyToPoints(requiredAmount.toNumber())} 积分，当前可用 ${cnyToPoints(availableAmount.toNumber())} 积分。`,
          )
        }
        for (const userId of remaining) {
          await transferPointsInTx(tx, {
            operation: 'allocate',
            sourceUserId: input.leaderUserId,
            targetUserId: userId,
            points,
            amountCny,
            operatorId: input.leaderUserId,
            idempotencyKey: `ldr:${input.idempotencyKey}:${userId}`,
            note: input.note,
          })
        }
        if (remaining.length > 0) {
          await tx.opsAuditLog.createMany({
            data: remaining.map((userId) => ({
              operatorUserId: input.leaderUserId,
              scope: 'team',
              action: 'credit.leader_allocate',
              targetType: 'user',
              targetId: userId,
              beforeJson: Prisma.JsonNull,
              afterJson: {
                points,
                amountCny,
                sourceUserId: input.leaderUserId,
                idempotencyKey: input.idempotencyKey,
                note: input.note?.trim() || null,
              },
            })),
          })
        }
        return {
          allocated: targetUserIds.map((userId) => ({ userId, points, idempotent: replayed.has(userId) })),
          leaderBalancePoints: cnyToPoints(availableAmount.minus(requiredAmount).toNumber()),
        }
      }, { maxWait: 10_000, timeout: targetUserIds.length > 100 ? 60_000 : 30_000, isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
    } catch (error) {
      if (isDeadlockOrSerializationError(error) && attempt < 2) return await execute(attempt + 1)
      throw error
    }
  }
  return await execute(0)
}

export async function reclaimAccountPoints(
  managerUserId: string,
  subaccountUserId: string,
  points: number,
  options: CreditMutationOptions,
) {
  return await transferPoints({
    operation: 'reclaim',
    sourceUserId: subaccountUserId,
    targetUserId: managerUserId,
    pointsInput: points,
    options,
  })
}
