import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError, getIdempotencyKey } from '@/lib/api-errors'
import { forbidden, isErrorResponse, requireAdminAuth } from '@/lib/api-auth'
import { canAccessTeamWorkspaceManagement } from '@/lib/account/hierarchy'
import { normalizeAccountRole, isSubaccountRole } from '@/lib/account/permissions'
import { isDirectSubaccountOf, managedAccountSelect, serializeManagedAccount } from '@/lib/account/management'
import {
  CreditLedgerError,
  allocateAccountPoints,
  reclaimAccountPoints,
  rechargeAccountPoints,
  type CreditOperation,
} from '@/lib/billing/credit-ledger'
import { grantCreditBucketInTx } from '@/lib/billing/credit-buckets'
import { prisma } from '@/lib/prisma'
import { logInfo } from '@/lib/logging/core'
import { cnyToPoints } from '@/lib/billing/credit-policy'
import { toMoneyNumber } from '@/lib/billing/money'
import { isManagerPaid, transactionWhere } from '@/lib/billing/actor-scope'

const MAX_OPERATION_POINTS = 2_000_000_000

function readOperation(value: unknown): CreditOperation {
  if (value === 'recharge' || value === 'allocate' || value === 'reclaim') return value
  throw new ApiError('INVALID_PARAMS', { message: '积分操作只能是充值、分配或收回。' })
}

function readPoints(value: unknown, operation: CreditOperation) {
  const pattern = operation === 'reclaim' ? /^\d+(?:\.\d{1,4})?$/ : /^\d+$/
  if (typeof value !== 'number' && !(typeof value === 'string' && pattern.test(value.trim()))) {
    throw new ApiError('INVALID_PARAMS', { message: operation === 'reclaim'
      ? '收回积分须为正数（最多 4 位小数），不能使用空值或布尔值。'
      : '积分必须是正整数，不能使用空值或布尔值。' })
  }
  const points = Number(value)
  const validPrecision = operation === 'reclaim'
    ? Number.isFinite(points) && Math.abs(points * 10_000 - Math.round(points * 10_000)) <= 0.00001
    : Number.isSafeInteger(points)
  if (!validPrecision || points <= 0 || points > MAX_OPERATION_POINTS) {
    throw new ApiError('INVALID_PARAMS', { message: operation === 'reclaim'
      ? `收回积分须为正数，最多 ${MAX_OPERATION_POINTS} 积分、4 位小数。`
      : `积分必须是 1–${MAX_OPERATION_POINTS} 的整数。` })
  }
  return points
}

function readOptionalText(value: unknown, maxLength: number) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new ApiError('INVALID_PARAMS', { message: '备注格式无效。' })
  const normalized = value.trim()
  if (normalized.length > maxLength) throw new ApiError('INVALID_PARAMS', { message: `备注不能超过 ${maxLength} 个字符。` })
  return normalized || null
}

export const GET = apiHandler(async (
  _request: NextRequest,
  context: { params: Promise<{ userId: string }> },
) => {
  const authResult = await requireAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const operatorId = authResult.session.user.actorId || authResult.session.user.id
  const operatorRole = normalizeAccountRole(authResult.session.user.role)
  const canManageTeam = canAccessTeamWorkspaceManagement(authResult.session.user)
  const { userId } = await context.params
  const target = await prisma.user.findUnique({
    where: { id: userId },
    select: managedAccountSelect,
  })
  if (!target) throw new ApiError('NOT_FOUND', { message: '目标账号不存在。' })

  const targetRole = normalizeAccountRole(target.role)
  const allowed = target.id === operatorId
    || (operatorRole === 'super_admin' && targetRole === 'admin' && (target.parentAccountId === operatorId || target.parentAccountId === null))
    || (canManageTeam && isSubaccountRole(targetRole) && isDirectSubaccountOf(target, operatorId))
  if (!allowed) return forbidden('只能查看自己直接管理账号的积分流水。')

  // A manager's self-scope would mark its own consume rows as manager-paid;
  // only subaccounts have a separate payer to attribute.
  const selfScope = target.workspaceOwnerId && target.workspaceOwnerId !== target.id
    ? { kind: 'self' as const, ownerId: target.workspaceOwnerId, actorId: target.id }
    : null
  const [balance, transactions] = await Promise.all([
    prisma.userBalance.upsert({
      where: { userId: target.id },
      create: { userId: target.id, balance: 0, frozenAmount: 0, totalSpent: 0 },
      update: {},
    }),
    prisma.balanceTransaction.findMany({
      where: selfScope ? transactionWhere(selfScope) : { userId: target.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        userId: true,
        type: true,
        amount: true,
        balanceAfter: true,
        description: true,
        relatedId: true,
        operatorId: true,
        idempotencyKey: true,
        projectId: true,
        episodeId: true,
        taskType: true,
        createdAt: true,
      },
    }),
  ])

  const counterpartIds = Array.from(new Set(transactions.flatMap((transaction) => (
    transaction.relatedId
    && ['allocate_out', 'allocate_in', 'reclaim_out', 'reclaim_in', 'auto_allocate_out', 'auto_allocate_in'].includes(transaction.type)
      ? [transaction.relatedId] : []
  ))))
  const counterpartNames = new Map(
    (counterpartIds.length
      ? await prisma.user.findMany({
          where: { id: { in: counterpartIds } },
          select: { id: true, name: true },
        })
      : []
    ).map((user) => [user.id, user.name]),
  )

  return NextResponse.json({
    success: true,
    account: serializeManagedAccount({ ...target, balance: { balance: balance.balance } }),
    balance: {
      availableCny: toMoneyNumber(balance.balance),
      availablePoints: cnyToPoints(toMoneyNumber(balance.balance)),
      frozenCny: toMoneyNumber(balance.frozenAmount),
      frozenPoints: cnyToPoints(toMoneyNumber(balance.frozenAmount)),
      totalSpentCny: toMoneyNumber(balance.totalSpent),
      totalSpentPoints: cnyToPoints(toMoneyNumber(balance.totalSpent)),
    },
    transactions: transactions.map((transaction) => ({
      ...transaction,
      amountCny: toMoneyNumber(transaction.amount),
      amountPoints: cnyToPoints(toMoneyNumber(transaction.amount)),
      counterpartName: transaction.relatedId ? counterpartNames.get(transaction.relatedId) ?? null : null,
      balanceAfterCny: selfScope && isManagerPaid(transaction, selfScope) ? null : toMoneyNumber(transaction.balanceAfter),
      balanceAfterPoints: selfScope && isManagerPaid(transaction, selfScope) ? null : cnyToPoints(toMoneyNumber(transaction.balanceAfter)),
      paidBy: selfScope && isManagerPaid(transaction, selfScope) ? 'manager' as const : undefined,
      amount: undefined,
      balanceAfter: undefined,
      createdAt: transaction.createdAt.toISOString(),
    })),
  })
})

export const POST = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ userId: string }> },
) => {
  const authResult = await requireAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const operatorId = authResult.session.user.actorId || authResult.session.user.id
  const operatorRole = normalizeAccountRole(authResult.session.user.role)
  const canManageTeam = canAccessTeamWorkspaceManagement(authResult.session.user)
  const { userId } = await context.params
  const body = await request.json().catch(() => ({})) as Record<string, unknown>
  const operation = readOperation(body.operation)
  const points = readPoints(body.points, operation)
  const note = readOptionalText(body.note, 200)
  const requestedKey = readOptionalText(body.idempotencyKey ?? getIdempotencyKey(request), 128)
  const idempotencyKey = requestedKey || `credits:${operation}:${operatorId}:${userId}:${randomUUID()}`

  const target = await prisma.user.findFirst({
    where: { id: userId, status: { not: 'deleted' } },
    select: managedAccountSelect,
  })
  if (!target) throw new ApiError('NOT_FOUND', { message: '目标账号不存在。' })
  const targetRole = normalizeAccountRole(target.role)

  try {
    const result = operation === 'recharge'
      ? (() => {
          if (
            operatorRole !== 'super_admin'
            || targetRole !== 'admin'
            || (target.parentAccountId !== operatorId && target.parentAccountId !== null)
          ) {
            return null
          }
          if (target.parentAccountId === null) {
            return prisma.$transaction(async (tx) => {
              const res = await grantCreditBucketInTx(tx, {
                userId: target.id,
                sourceType: 'admin_grant',
                sourceId: operatorId,
                points,
                expiresAt: null,
                refundable: false,
                operatorId,
                idempotencyKey,
                description: note || `平台 Admin 手工充值 (+${points} 永久积分)`,
              })
              return {
                operation: 'recharge' as const,
                points,
                amountCny: res.amountCny,
                source: null,
                target: {
                  userId: target.id,
                  balanceCny: res.balanceAfter,
                  balancePoints: cnyToPoints(res.balanceAfter),
                },
                idempotent: res.idempotent,
              }
            })
          }
          return rechargeAccountPoints(target.id, points, { operatorId, idempotencyKey, note })
        })()
      : (() => {
          if (
            !canManageTeam
            || !isSubaccountRole(targetRole)
            || !isDirectSubaccountOf(target, operatorId)
          ) {
            return null
          }
          return operation === 'allocate'
            ? allocateAccountPoints(operatorId, target.id, points, { operatorId, idempotencyKey, note })
            : reclaimAccountPoints(operatorId, target.id, points, { operatorId, idempotencyKey, note })
        })()

    if (!result) {
      return forbidden(operation === 'recharge'
        ? '只有平台 Admin 可以给自己创建的管理账号充值积分。'
        : '管理账号只能向自己的直属子账号分配或收回积分。')
    }

    const settled = await result
    const refreshedTarget = await prisma.user.findUniqueOrThrow({
      where: { id: target.id },
      select: managedAccountSelect,
    })
    logInfo('[AccountCredits] 积分操作完成', {
      operatorUserId: operatorId,
      targetUserId: target.id,
      operation,
      points,
      amountCny: settled.amountCny,
      idempotent: settled.idempotent,
    })
    const response = NextResponse.json({
      success: true,
      result: settled,
      account: serializeManagedAccount(refreshedTarget),
    })
    response.headers.set('x-idempotent-replay', settled.idempotent ? 'true' : 'false')
    return response
  } catch (error) {
    if (error instanceof CreditLedgerError) {
      if (error.code === 'INSUFFICIENT_POINTS') {
        throw new ApiError('INSUFFICIENT_BALANCE', { message: error.message, required: points })
      }
      throw new ApiError('INVALID_PARAMS', { message: error.message })
    }
    throw error
  }
})
