import { NextRequest, NextResponse } from 'next/server'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { apiHandler } from '@/lib/api-errors'
import { toMoneyNumber } from '@/lib/billing/money'
import {
  getDealerCodeQuotas,
  isEnterpriseRecruitEligible,
  mintReferralCode,
} from '@/lib/distribution/codes'
import { roundCny4 } from '@/lib/distribution/constants'
import { assertActiveDealerWriteAccess, requireDealerPortalAuth } from '@/lib/distribution/portal-auth'
import { prisma } from '@/lib/prisma'

export const GET = apiHandler(async () => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const ctx = await requireDealerPortalAuth(authResult)
  if (isErrorResponse(ctx)) return ctx

  if (!ctx.profile) {
    return NextResponse.json({
      success: true,
      enrolled: false,
      codes: [],
      quotas: null,
      enterpriseRecruitEligible: false,
    })
  }

  const [codes, statsAgg, quotas] = await Promise.all([
    prisma.referralCode.findMany({
      where: { dealerUserId: ctx.dealerUserId },
      orderBy: [{ isPrimary: 'desc' }, { status: 'asc' }, { createdAt: 'desc' }],
      take: 100,
    }),
    prisma.referralCodeDailyStat.groupBy({
      by: ['referralCodeId'],
      where: { dealerUserId: ctx.dealerUserId },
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
    getDealerCodeQuotas(ctx.dealerUserId, ctx.profile),
  ])

  const statsMap = new Map(statsAgg.map((row) => [row.referralCodeId, row._sum]))

  return NextResponse.json({
    success: true,
    enrolled: true,
    isReadOnly: ctx.isReadOnly,
    enterpriseRecruitEligible: isEnterpriseRecruitEligible(ctx.profile),
    quotas,
    codes: codes.map((c) => {
      const s = statsMap.get(c.id)
      return {
        id: c.id,
        code: c.code,
        purpose: c.purpose,
        isPrimary: c.isPrimary,
        isVanity: c.isVanity,
        label: c.label,
        utmSource: c.utmSource,
        utmCampaign: c.utmCampaign,
        discountBps: c.discountBps,
        startsAt: c.startsAt,
        expiresAt: c.expiresAt,
        maxRedemptions: c.maxRedemptions,
        usedRedemptions: c.usedRedemptions,
        status: c.status,
        disabledAt: c.disabledAt,
        cooldownUntil: c.cooldownUntil,
        createdAt: c.createdAt,
        stats: {
          clicks: s?.clicks ?? 0,
          uniqueVisitors: s?.uniqueVisitors ?? 0,
          signups: s?.signups ?? 0,
          firstPaidUsers: s?.firstPaidUsers ?? 0,
          paidOrders: s?.paidOrders ?? 0,
          gmvFen: s?.gmvFen ?? 0,
          commissionCny: roundCny4(toMoneyNumber(s?.commissionCny)),
        },
      }
    }),
  })
})

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const ctx = await requireDealerPortalAuth(authResult)
  if (isErrorResponse(ctx)) return ctx

  assertActiveDealerWriteAccess(ctx)

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const created = await mintReferralCode(ctx.dealerUserId, {
    purpose: body.purpose === 'RECRUIT_SUB_DEALER' ? 'RECRUIT_SUB_DEALER' : 'CUSTOMER_REF',
    vanityCode: typeof body.vanityCode === 'string' ? body.vanityCode : null,
    label: typeof body.label === 'string' ? body.label : null,
    utmSource: typeof body.utmSource === 'string' ? body.utmSource : null,
    utmCampaign: typeof body.utmCampaign === 'string' ? body.utmCampaign : null,
    discountBps: typeof body.discountBps === 'number' ? body.discountBps : null,
    startsAt: typeof body.startsAt === 'string' ? body.startsAt : null,
    expiresAt: typeof body.expiresAt === 'string' ? body.expiresAt : null,
    maxRedemptions: typeof body.maxRedemptions === 'number' ? body.maxRedemptions : null,
  })

  return NextResponse.json({
    success: true,
    code: created,
  }, { status: 201 })
})
