import { NextRequest, NextResponse } from 'next/server'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { toMoneyNumber } from '@/lib/billing/money'
import { roundCny4, shanghaiMonthKey } from '@/lib/distribution/constants'
import { assertActiveDealerWriteAccess, requireDealerPortalAuth } from '@/lib/distribution/portal-auth'
import {
  COMMISSION_TO_CREDIT_MULTIPLIER,
  MIN_CREDIT_CONVERSION_CNY,
  MIN_PAYOUT_CNY,
  computeConsolidatedLaborTax,
  getMonthlyConsolidatedTaxSummary,
  requestDealerPayout,
} from '@/lib/distribution/settlement'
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
      payouts: [],
      conversions: [],
      taxPreview: null,
    })
  }

  const now = new Date()
  const monthKey = shanghaiMonthKey(now)
  const isEnterpriseContracted =
    ctx.profile.entityType === 'enterprise' && ctx.profile.contractSignedAt != null

  const previewAmountParam = Number(request.nextUrl.searchParams.get('previewAmount') || '0')
  const [payouts, conversions, monthlyTax] = await Promise.all([
    prisma.payoutRequest.findMany({
      where: { dealerUserId: ctx.dealerUserId },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: {
        id: true,
        payoutNo: true,
        entityType: true,
        shanghaiTaxMonth: true,
        grossCny: true,
        taxCny: true,
        netCny: true,
        status: true,
        invoiceStatus: true,
        invoiceNo: true,
        redLetterNoticeNo: true,
        receiptStorageKey: true,
        rejectReason: true,
        paidAt: true,
        createdAt: true,
      },
    }),
    prisma.commissionCreditConversion.findMany({
      where: { dealerUserId: ctx.dealerUserId },
      orderBy: { createdAt: 'desc' },
      take: 20,
    }),
    ctx.profile.idNumberHash && !isEnterpriseContracted
      ? getMonthlyConsolidatedTaxSummary(ctx.profile.idNumberHash, monthKey)
      : Promise.resolve({ priorMonthGrossCny: 0, priorMonthTaxCny: 0, requestCount: 0 }),
  ])

  const taxPreview =
    previewAmountParam > 0 && Number.isFinite(previewAmountParam)
      ? isEnterpriseContracted
        ? {
            entityType: 'enterprise',
            taxCny: 0,
            netCny: previewAmountParam,
            priorMonthGrossCny: 0,
            priorMonthTaxCny: 0,
            cumulativeGrossCny: previewAmountParam,
            formula: 'enterprise_vat_special_invoice_zero_withholding',
          }
        : computeConsolidatedLaborTax({
            priorMonthGrossCny: monthlyTax.priorMonthGrossCny,
            priorMonthTaxCny: monthlyTax.priorMonthTaxCny,
            requestGrossCny: previewAmountParam,
          })
      : null

  return NextResponse.json({
    success: true,
    enrolled: true,
    isReadOnly: ctx.isReadOnly,
    minPayoutCny: MIN_PAYOUT_CNY,
    minCreditConversionCny: MIN_CREDIT_CONVERSION_CNY,
    creditMultiplier: COMMISSION_TO_CREDIT_MULTIPLIER,
    shanghaiTaxMonth: monthKey,
    monthlyConsolidated: monthlyTax,
    taxPreview,
    payouts: payouts.map((p) => ({
      ...p,
      grossCny: roundCny4(toMoneyNumber(p.grossCny)),
      taxCny: roundCny4(toMoneyNumber(p.taxCny)),
      netCny: roundCny4(toMoneyNumber(p.netCny)),
    })),
    conversions: conversions.map((c) => ({
      id: c.id,
      conversionNo: c.conversionNo,
      cashCny: roundCny4(toMoneyNumber(c.cashCny)),
      multiplier: Number(c.multiplier),
      pointsGranted: c.pointsGranted,
      createdAt: c.createdAt,
    })),
  })
})

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const ctx = await requireDealerPortalAuth(authResult)
  if (isErrorResponse(ctx)) return ctx

  assertActiveDealerWriteAccess(ctx)

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const grossCny = Number(body.grossCny)
  if (!Number.isFinite(grossCny) || grossCny <= 0) {
    throw new ApiError('INVALID_PARAMS', { message: '请输入有效的提现金额。' })
  }

  const created = await requestDealerPayout(ctx.dealerUserId, {
    grossCny,
    invoiceNo: typeof body.invoiceNo === 'string' ? body.invoiceNo : null,
  })

  return NextResponse.json({
    success: true,
    payout: {
      payoutNo: created.payoutNo,
      grossCny: roundCny4(toMoneyNumber(created.grossCny)),
      taxCny: roundCny4(toMoneyNumber(created.taxCny)),
      netCny: roundCny4(toMoneyNumber(created.netCny)),
      status: created.status,
      invoiceStatus: created.invoiceStatus,
      shanghaiTaxMonth: created.shanghaiTaxMonth,
    },
  }, { status: 201 })
})
