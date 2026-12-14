import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import { prisma } from '@/lib/prisma'
import { buildAdminPhoneSearchClauses, resolveAdminPhone } from '@/lib/auth/personal-signup'
import { cnyToPoints } from '@/lib/billing/credit-policy'
import { toMoneyNumber } from '@/lib/billing/money'
import { normalizeUserConcurrencyPolicy } from '@/lib/workflow-concurrency'

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const { searchParams } = request.nextUrl
  const q = searchParams.get('q')?.trim() || ''
  const tier = searchParams.get('tier')?.trim() || ''
  const status = searchParams.get('status')?.trim() || ''
  const page = Math.max(1, Number.parseInt(searchParams.get('page') || '1', 10) || 1)
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(searchParams.get('pageSize') || '20', 10) || 20))

  const basePersonalFilter: Prisma.UserWhereInput = {
    role: 'admin',
    status: { not: 'deleted' },
    OR: [
      { workspaceTeamProfile: { is: { mode: 'personal' } } },
      { AND: [{ parentAccountId: null }, { phoneHash: { not: null } }] },
    ],
  }

  const filters: Prisma.UserWhereInput[] = [basePersonalFilter]
  if (tier && tier !== 'all') {
    filters.push({ membershipTier: tier })
  }
  if (status && status !== 'all') {
    filters.push({ status })
  }
  if (q) {
    filters.push({
      OR: [
        { id: q },
        { name: { contains: q } },
        ...buildAdminPhoneSearchClauses(q),
        { inviteCode: { contains: q } },
      ],
    })
  }

  const where: Prisma.UserWhereInput = filters.length === 1 ? basePersonalFilter : { AND: filters }

  const [total, users] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        name: true,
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
          select: {
            balance: true,
            frozenAmount: true,
            totalSpent: true,
          },
        },
        membershipSubscription: {
          select: {
            tier: true,
            status: true,
            billingCycle: true,
            currentPeriodEnd: true,
          },
        },
        workspaceTeamProfile: {
          select: {
            mode: true,
            seatLimit: true,
          },
        },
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
    }),
  ])

  const userIds = users.map((u) => u.id)
  const bucketRows = userIds.length > 0
    ? await prisma.creditGrantBucket.groupBy({
        by: ['userId', 'sourceType'],
        where: {
          userId: { in: userIds },
          status: 'active',
          remainingPoints: { gt: 0 },
        },
        _sum: { remainingPoints: true },
      })
    : []

  const bucketMap = new Map<string, { expiringPoints: number; permanentPoints: number }>()
  for (const row of bucketRows) {
    const cur = bucketMap.get(row.userId) || { expiringPoints: 0, permanentPoints: 0 }
    const pts = toMoneyNumber(row._sum.remainingPoints)
    if (row.sourceType === 'credit_pack' || row.sourceType === 'admin_grant') {
      cur.permanentPoints += pts
    } else {
      cur.expiringPoints += pts
    }
    bucketMap.set(row.userId, cur)
  }

  const items = users.map((user) => {
    const buckets = bucketMap.get(user.id) || { expiringPoints: 0, permanentPoints: 0 }
    return {
      id: user.id,
      name: user.name,
      status: user.status,
      phoneMasked: resolveAdminPhone(user),
      inviteCode: user.inviteCode,
      membershipTier: user.membershipTier,
      ahaOfferExpiresAt: user.ahaOfferExpiresAt,
      ahaOfferUsedAt: user.ahaOfferUsedAt,
      createdAt: user.createdAt,
      lastLoginAt: user.lastLoginAt,
      balancePoints: user.balance ? cnyToPoints(toMoneyNumber(user.balance.balance)) : 0,
      frozenPoints: user.balance ? cnyToPoints(toMoneyNumber(user.balance.frozenAmount)) : 0,
      totalSpentPoints: user.balance ? cnyToPoints(toMoneyNumber(user.balance.totalSpent)) : 0,
      expiringPoints: buckets.expiringPoints,
      permanentPoints: buckets.permanentPoints,
      subscription: user.membershipSubscription,
      workspaceMode: user.workspaceTeamProfile?.mode || 'personal',
      concurrency: normalizeUserConcurrencyPolicy(user.preferences),
    }
  })

  return NextResponse.json({
    success: true,
    page,
    pageSize,
    total,
    users: items,
  })
})
