import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import { prisma } from '@/lib/prisma'
import { resolveAdminPhone } from '@/lib/auth/personal-signup'
import { grantCreditBucketInTx } from '@/lib/billing/credit-buckets'
import { cnyToPoints } from '@/lib/billing/credit-policy'
import { toMoneyNumber } from '@/lib/billing/money'
import { normalizeUserConcurrencyPolicy } from '@/lib/workflow-concurrency'

export const GET = apiHandler(async (
  _request: NextRequest,
  context: { params: Promise<{ userId: string }> },
) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const { userId } = await context.params
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      role: true,
      status: true,
      phoneMasked: true,
      phoneEncrypted: true,
      inviteCode: true,
      membershipTier: true,
      ahaOfferExpiresAt: true,
      ahaOfferUsedAt: true,
      createdAt: true,
      lastLoginAt: true,
      balance: {
        select: { balance: true, frozenAmount: true, totalSpent: true },
      },
      membershipSubscription: true,
      workspaceTeamProfile: true,
      preferences: {
        select: {
          analysisConcurrency: true,
          imageConcurrency: true,
          videoConcurrency: true,
          voiceConcurrency: true,
          concurrencyCap: true,
        },
      },
    },
  })

  if (!user) {
    throw new ApiError('NOT_FOUND', { message: '个人用户不存在。' })
  }

  const [buckets, orders, transactions] = await Promise.all([
    prisma.creditGrantBucket.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 30,
    }),
    prisma.paymentOrder.findMany({
      where: { workspaceOwnerId: userId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        orderNo: true,
        planCode: true,
        orderKind: true,
        provider: true,
        status: true,
        payableFen: true,
        paidAt: true,
        settledAt: true,
        createdAt: true,
      },
    }),
    prisma.balanceTransaction.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: {
        id: true,
        type: true,
        amount: true,
        balanceAfter: true,
        description: true,
        createdAt: true,
      },
    }),
  ])

  const { phoneEncrypted: _omitPhoneEncrypted, preferences, ...safeUser } = user

  return NextResponse.json({
    success: true,
    user: {
      ...safeUser,
      phoneMasked: resolveAdminPhone(user),
      balancePoints: user.balance ? cnyToPoints(toMoneyNumber(user.balance.balance)) : 0,
      frozenPoints: user.balance ? cnyToPoints(toMoneyNumber(user.balance.frozenAmount)) : 0,
      totalSpentPoints: user.balance ? cnyToPoints(toMoneyNumber(user.balance.totalSpent)) : 0,
      concurrency: normalizeUserConcurrencyPolicy(preferences),
    },
    buckets,
    orders,
    transactions,
  })
})

export const PATCH = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ userId: string }> },
) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const operatorId = authResult.session.user.actorId || authResult.session.user.id
  const { userId } = await context.params
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>

  const target = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, parentAccountId: true, status: true },
  })
  if (!target || target.role !== 'admin' || target.parentAccountId !== null) {
    throw new ApiError('NOT_FOUND', { message: '个人用户不存在或非 C2C 自助账号。' })
  }

  let updatedStatus = target.status
  if (body.status === 'active' || body.status === 'disabled') {
    const res = await prisma.user.update({
      where: { id: userId },
      data: {
        status: body.status,
        ...(body.status === 'disabled' ? { sessionVersion: { increment: 1 } } : {}),
      },
      select: { status: true },
    })
    updatedStatus = res.status
  }

  let rechargeResult: Record<string, unknown> | null = null
  if (body.grantPoints !== undefined) {
    const grantPoints = Number(body.grantPoints)
    if (!Number.isSafeInteger(grantPoints) || grantPoints <= 0 || grantPoints > 10_000_000) {
      throw new ApiError('INVALID_PARAMS', { message: '赠送积分必须是 1–10000000 的正整数。' })
    }
    const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 200) : '平台管理员手工调账赠送'
    const idempotencyKey =
      typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim()
        ? body.idempotencyKey.trim().slice(0, 128)
        : `admin_personal_grant:${operatorId}:${userId}:${randomUUID()}`

    rechargeResult = await prisma.$transaction(async (tx) => {
      return await grantCreditBucketInTx(tx, {
        userId,
        sourceType: 'admin_grant',
        sourceId: operatorId,
        points: grantPoints,
        expiresAt: null,
        refundable: false,
        operatorId,
        idempotencyKey,
        description: note,
      })
    })
  }

  return NextResponse.json({
    success: true,
    status: updatedStatus,
    rechargeResult,
  })
})
