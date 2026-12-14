import { NextResponse } from 'next/server'
import { isErrorResponse, requireOpsAuth } from '@/lib/api-auth'
import { apiHandler } from '@/lib/api-errors'
import { toMoneyNumber } from '@/lib/billing/money'
import { MAX_COMMISSION_DEPTH, roundCny4 } from '@/lib/distribution/constants'
import { prisma } from '@/lib/prisma'

export const GET = apiHandler(async () => {
  const authResult = await requireOpsAuth('distribution_ops')
  if (isErrorResponse(authResult)) return authResult

  const [
    totalDealers,
    activeDealers,
    enterpriseDealers,
    frozenDealers,
    bannedDealers,
    walletAgg,
    openRiskCount,
    openP0RiskCount,
    pendingApplicationsCount,
    pendingPayoutsCount,
    gmvAgg,
  ] = await Promise.all([
    prisma.dealerProfile.count(),
    prisma.dealerProfile.count({ where: { status: 'active' } }),
    prisma.dealerProfile.count({
      where: { entityType: 'enterprise', contractSignedAt: { not: null }, status: 'active' },
    }),
    prisma.dealerProfile.count({ where: { status: 'frozen' } }),
    prisma.dealerProfile.count({ where: { status: 'banned' } }),
    prisma.dealerWallet.aggregate({
      _sum: {
        frozenCny: true,
        availableCny: true,
        withdrawingCny: true,
        totalWithdrawnCny: true,
        totalClawbackCny: true,
        totalEarnedCny: true,
      },
    }),
    prisma.distributionRiskEvent.count({ where: { status: 'open' } }),
    prisma.distributionRiskEvent.count({ where: { status: 'open', severity: 'P0' } }),
    prisma.partnerApplication.count({ where: { status: 'pending' } }),
    prisma.payoutRequest.count({ where: { status: { in: ['pending', 'approved'] } } }),
    prisma.referralAttribution.aggregate({
      _sum: { totalPaidFen: true },
      where: { track: 'DEALER_REF', status: 'LOCKED' },
    }),
  ])

  return NextResponse.json({
    success: true,
    maxCommissionDepth: MAX_COMMISSION_DEPTH,
    summary: {
      totalDealers,
      activeDealers,
      enterpriseDealers,
      frozenDealers,
      bannedDealers,
      pendingApplicationsCount,
      pendingPayoutsCount,
      totalAttributedGmvFen: gmvAgg._sum.totalPaidFen ?? 0,
      totalFrozenCny: roundCny4(toMoneyNumber(walletAgg._sum.frozenCny)),
      totalAvailableCny: roundCny4(toMoneyNumber(walletAgg._sum.availableCny)),
      totalWithdrawingCny: roundCny4(toMoneyNumber(walletAgg._sum.withdrawingCny)),
      totalWithdrawnCny: roundCny4(toMoneyNumber(walletAgg._sum.totalWithdrawnCny)),
      totalClawbackCny: roundCny4(toMoneyNumber(walletAgg._sum.totalClawbackCny)),
      totalEarnedCny: roundCny4(toMoneyNumber(walletAgg._sum.totalEarnedCny)),
      openRiskCount,
      openP0RiskCount,
    },
  })
})
