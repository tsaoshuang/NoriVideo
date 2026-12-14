import { NextRequest, NextResponse } from 'next/server'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { apiHandler } from '@/lib/api-errors'
import { toMoneyNumber } from '@/lib/billing/money'
import { roundCny4, shanghaiDateKey } from '@/lib/distribution/constants'
import { requireDealerPortalAuth } from '@/lib/distribution/portal-auth'
import { prisma } from '@/lib/prisma'

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const ctx = await requireDealerPortalAuth(authResult)
  if (isErrorResponse(ctx)) return ctx

  if (!ctx.profile) {
    return NextResponse.json({
      success: true,
      enrolled: false,
      days: 30,
      summary: { clicks: 0, uniqueVisitors: 0, signups: 0, firstPaidUsers: 0, paidOrders: 0, gmvFen: 0, commissionCny: 0 },
      series: [],
      byCode: [],
    })
  }

  const rawDays = Number(request.nextUrl.searchParams.get('days') || '30')
  const days = rawDays === 7 || rawDays === 90 ? rawDays : 30
  const codeId = request.nextUrl.searchParams.get('codeId')?.trim() || null
  const now = new Date()
  const startKey = shanghaiDateKey(new Date(now.getTime() - (days - 1) * 86_400_000))

  const [seriesRows, codeRows, codes] = await Promise.all([
    prisma.referralCodeDailyStat.groupBy({
      by: ['statDate'],
      where: {
        dealerUserId: ctx.dealerUserId,
        statDate: { gte: startKey },
        ...(codeId ? { referralCodeId: codeId } : {}),
      },
      _sum: {
        clicks: true,
        uniqueVisitors: true,
        signups: true,
        firstPaidUsers: true,
        paidOrders: true,
        gmvFen: true,
        commissionCny: true,
      },
      orderBy: { statDate: 'asc' },
    }),
    prisma.referralCodeDailyStat.groupBy({
      by: ['referralCodeId'],
      where: {
        dealerUserId: ctx.dealerUserId,
        statDate: { gte: startKey },
      },
      _sum: {
        clicks: true,
        uniqueVisitors: true,
        signups: true,
        firstPaidUsers: true,
        paidOrders: true,
        gmvFen: true,
        commissionCny: true,
      },
    }),
    prisma.referralCode.findMany({
      where: { dealerUserId: ctx.dealerUserId },
      select: { id: true, code: true, label: true, purpose: true, status: true, utmSource: true, utmCampaign: true },
    }),
  ])

  const series = seriesRows.map((r) => ({
    statDate: r.statDate,
    clicks: r._sum.clicks ?? 0,
    uniqueVisitors: r._sum.uniqueVisitors ?? 0,
    signups: r._sum.signups ?? 0,
    firstPaidUsers: r._sum.firstPaidUsers ?? 0,
    paidOrders: r._sum.paidOrders ?? 0,
    gmvFen: r._sum.gmvFen ?? 0,
    commissionCny: roundCny4(toMoneyNumber(r._sum.commissionCny)),
  }))

  const summary = series.reduce(
    (acc, r) => ({
      clicks: acc.clicks + r.clicks,
      uniqueVisitors: acc.uniqueVisitors + r.uniqueVisitors,
      signups: acc.signups + r.signups,
      firstPaidUsers: acc.firstPaidUsers + r.firstPaidUsers,
      paidOrders: acc.paidOrders + r.paidOrders,
      gmvFen: acc.gmvFen + r.gmvFen,
      commissionCny: roundCny4(acc.commissionCny + r.commissionCny),
    }),
    { clicks: 0, uniqueVisitors: 0, signups: 0, firstPaidUsers: 0, paidOrders: 0, gmvFen: 0, commissionCny: 0 },
  )

  const rowMap = new Map(codeRows.map((r) => [r.referralCodeId, r._sum]))
  const byCode = codes.map((c) => {
    const agg = rowMap.get(c.id)
    const clicks = agg?.clicks ?? 0
    const firstPaidUsers = agg?.firstPaidUsers ?? 0
    return {
      id: c.id,
      code: c.code,
      label: c.label,
      purpose: c.purpose,
      status: c.status,
      utmSource: c.utmSource,
      utmCampaign: c.utmCampaign,
      clicks,
      uniqueVisitors: agg?.uniqueVisitors ?? 0,
      signups: agg?.signups ?? 0,
      firstPaidUsers,
      paidOrders: agg?.paidOrders ?? 0,
      gmvFen: agg?.gmvFen ?? 0,
      commissionCny: roundCny4(toMoneyNumber(agg?.commissionCny)),
      conversionRatePct: clicks > 0 ? Math.round((firstPaidUsers / clicks) * 10_000) / 100 : 0,
    }
  })

  return NextResponse.json({
    success: true,
    enrolled: true,
    days,
    summary,
    series,
    byCode,
  })
})
