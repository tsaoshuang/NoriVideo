import { NextResponse } from 'next/server'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { apiHandler } from '@/lib/api-errors'
import { toMoneyNumber } from '@/lib/billing/money'
import { isEnterpriseRecruitEligible } from '@/lib/distribution/codes'
import {
  DEALER_LEVEL_CONFIG,
  checkWalletGoldenIdentity,
  normalizeDealerLevel,
  roundCny4,
  shanghaiDateKey,
} from '@/lib/distribution/constants'
import { requireDealerPortalAuth } from '@/lib/distribution/portal-auth'
import { prisma } from '@/lib/prisma'

export const GET = apiHandler(async () => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const ctx = await requireDealerPortalAuth(authResult)
  if (isErrorResponse(ctx)) return ctx

  const [user, cInviteAgg, cInviteCount] = await Promise.all([
    prisma.user.findUnique({
      where: { id: ctx.dealerUserId },
      select: { id: true, inviteCode: true, membershipTier: true },
    }),
    prisma.inviteRewardGrant.aggregate({
      _sum: { inviterPoints: true },
      where: { inviterUserId: ctx.dealerUserId },
    }),
    prisma.referralAttribution.count({
      where: { referrerUserId: ctx.dealerUserId, track: 'C_INVITE' },
    }),
  ])

  if (!ctx.profile) {
    return NextResponse.json({
      success: true,
      enrolled: false,
      userInviteCode: user?.inviteCode || null,
      cInviteStats: {
        invitedUsers: cInviteCount,
        pointsEarned: cInviteAgg._sum.inviterPoints ?? 0,
      },
      wallet: null,
      goldenIdentity: null,
      levelProgress: null,
      trend7d: [],
      openRiskAlerts: 0,
    })
  }

  const now = new Date()
  const sevenDaysAgo = new Date(now.getTime() - 6 * 86_400_000)
  const startKey = shanghaiDateKey(sevenDaysAgo)

  const [directPaidCustomers, directGmvAgg, dailyRows, openRiskAlerts, primaryCode] = await Promise.all([
    prisma.referralAttribution.count({
      where: {
        dealerUserId: ctx.dealerUserId,
        track: 'DEALER_REF',
        status: 'LOCKED',
        paidOrderCount: { gte: 1 },
      },
    }),
    prisma.referralAttribution.aggregate({
      _sum: { totalPaidFen: true },
      where: {
        dealerUserId: ctx.dealerUserId,
        track: 'DEALER_REF',
        status: 'LOCKED',
      },
    }),
    prisma.referralCodeDailyStat.groupBy({
      by: ['statDate'],
      where: {
        dealerUserId: ctx.dealerUserId,
        statDate: { gte: startKey },
      },
      _sum: {
        clicks: true,
        signups: true,
        paidOrders: true,
        gmvFen: true,
        commissionCny: true,
      },
      orderBy: { statDate: 'asc' },
    }),
    prisma.distributionRiskEvent.count({
      where: {
        dealerUserId: ctx.dealerUserId,
        status: 'open',
      },
    }),
    prisma.referralCode.findFirst({
      where: {
        dealerUserId: ctx.dealerUserId,
        purpose: 'CUSTOMER_REF',
        isPrimary: true,
      },
      select: { code: true, discountBps: true },
    }),
  ])

  const level = normalizeDealerLevel(ctx.profile.level)
  const levelPolicy = DEALER_LEVEL_CONFIG[level]
  const nextLevelPolicy = level === 'L1' ? DEALER_LEVEL_CONFIG.L2 : level === 'L2' ? DEALER_LEVEL_CONFIG.L3 : null
  const directGmvFen = directGmvAgg._sum.totalPaidFen ?? 0

  const wallet = ctx.wallet || {
    frozenCny: 0,
    availableCny: 0,
    withdrawingCny: 0,
    totalEarnedCny: 0,
    totalWithdrawnCny: 0,
    totalConvertedToCreditsCny: 0,
    totalClawbackCny: 0,
    invoiceHoldCny: 0,
  }

  const availableCny = roundCny4(toMoneyNumber(wallet.availableCny))
  const invoiceHoldCny = roundCny4(toMoneyNumber(wallet.invoiceHoldCny))
  const withdrawableCny = roundCny4(Math.max(0, availableCny - invoiceHoldCny))
  const goldenIdentity = checkWalletGoldenIdentity(wallet)

  const dailyMap = new Map(dailyRows.map((row) => [row.statDate, row._sum]))
  const trend7d: Array<{
    statDate: string
    clicks: number
    signups: number
    paidOrders: number
    gmvFen: number
    commissionCny: number
  }> = []

  for (let i = 6; i >= 0; i -= 1) {
    const key = shanghaiDateKey(new Date(now.getTime() - i * 86_400_000))
    const hit = dailyMap.get(key)
    trend7d.push({
      statDate: key,
      clicks: hit?.clicks ?? 0,
      signups: hit?.signups ?? 0,
      paidOrders: hit?.paidOrders ?? 0,
      gmvFen: hit?.gmvFen ?? 0,
      commissionCny: roundCny4(toMoneyNumber(hit?.commissionCny)),
    })
  }

  return NextResponse.json({
    success: true,
    enrolled: true,
    isReadOnly: ctx.isReadOnly,
    freezeReason: ctx.profile.freezeReason,
    status: ctx.profile.status,
    entityType: ctx.profile.entityType,
    enterpriseRecruitEligible: isEnterpriseRecruitEligible(ctx.profile),
    primaryCode: primaryCode?.code || null,
    userInviteCode: user?.inviteCode || null,
    cInviteStats: {
      invitedUsers: cInviteCount,
      pointsEarned: cInviteAgg._sum.inviterPoints ?? 0,
    },
    wallet: {
      frozenCny: roundCny4(toMoneyNumber(wallet.frozenCny)),
      availableCny,
      withdrawingCny: roundCny4(toMoneyNumber(wallet.withdrawingCny)),
      invoiceHoldCny,
      withdrawableCny,
      totalEarnedCny: roundCny4(toMoneyNumber(wallet.totalEarnedCny)),
      totalWithdrawnCny: roundCny4(toMoneyNumber(wallet.totalWithdrawnCny)),
      totalConvertedToCreditsCny: roundCny4(toMoneyNumber(wallet.totalConvertedToCreditsCny)),
      totalClawbackCny: roundCny4(toMoneyNumber(wallet.totalClawbackCny)),
    },
    goldenIdentity,
    levelProgress: {
      currentLevel: level,
      currentPolicy: levelPolicy,
      nextPolicy: nextLevelPolicy,
      directPaidCustomers,
      directGmvFen,
    },
    trend7d,
    openRiskAlerts,
  })
})
