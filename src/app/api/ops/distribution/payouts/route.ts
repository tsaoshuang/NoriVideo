import { NextRequest, NextResponse } from 'next/server'
import { assertNotSelfOpsTarget, isErrorResponse, requireOpsAuth } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { toMoneyNumber } from '@/lib/billing/money'
import { roundCny4 } from '@/lib/distribution/constants'
import { reviewDealerPayout, type PayoutReviewAction } from '@/lib/distribution/settlement'
import { writeOpsAuditLog } from '@/lib/ops/audit'
import { prisma } from '@/lib/prisma'

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireOpsAuth('distribution_ops')
  if (isErrorResponse(authResult)) return authResult

  const statusFilter = request.nextUrl.searchParams.get('status')?.trim() || 'all'
  const invoiceFilter = request.nextUrl.searchParams.get('invoiceStatus')?.trim() || 'all'

  const payouts = await prisma.payoutRequest.findMany({
    where: {
      ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
      ...(invoiceFilter !== 'all' ? { invoiceStatus: invoiceFilter } : {}),
    },
    orderBy: [{ createdAt: 'desc' }],
    take: 100,
  })

  const dealerIds = Array.from(new Set(payouts.map((p) => p.dealerUserId)))
  const [users, profiles] = dealerIds.length > 0
    ? await Promise.all([
        prisma.user.findMany({
          where: { id: { in: dealerIds } },
          select: { id: true, name: true, phoneMasked: true },
        }),
        prisma.dealerProfile.findMany({
          where: { userId: { in: dealerIds } },
          select: { userId: true, companyName: true, realNameMasked: true, contractNo: true },
        }),
      ])
    : [[], []]

  const userMap = new Map(users.map((u) => [u.id, u]))
  const profMap = new Map(profiles.map((p) => [p.userId, p]))

  return NextResponse.json({
    success: true,
    payouts: payouts.map((p) => {
      const u = userMap.get(p.dealerUserId)
      const prof = profMap.get(p.dealerUserId)
      return {
        id: p.id,
        payoutNo: p.payoutNo,
        dealerUserId: p.dealerUserId,
        dealerName: u?.name || p.dealerUserId,
        dealerPhoneMasked: u?.phoneMasked || null,
        companyName: prof?.companyName || null,
        realNameMasked: prof?.realNameMasked || null,
        entityType: p.entityType,
        shanghaiTaxMonth: p.shanghaiTaxMonth,
        grossCny: roundCny4(toMoneyNumber(p.grossCny)),
        taxCny: roundCny4(toMoneyNumber(p.taxCny)),
        netCny: roundCny4(toMoneyNumber(p.netCny)),
        taxBreakdownJson: p.taxBreakdownJson,
        status: p.status,
        invoiceStatus: p.invoiceStatus,
        invoiceNo: p.invoiceNo,
        redLetterNoticeNo: p.redLetterNoticeNo,
        rejectReason: p.rejectReason,
        paidAt: p.paidAt,
        createdAt: p.createdAt,
      }
    }),
  })
})

const VALID_ACTIONS = new Set<PayoutReviewAction>([
  'approve',
  'mark_paid',
  'reject',
  'verify_invoice',
  'void_red_letter',
  'resolve_invoice_hold',
])

export const PATCH = apiHandler(async (request: NextRequest) => {
  const authResult = await requireOpsAuth('distribution_ops')
  if (isErrorResponse(authResult)) return authResult

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const payoutId = typeof body.payoutId === 'string' ? body.payoutId.trim() : ''
  const action = typeof body.action === 'string' ? (body.action.trim() as PayoutReviewAction) : null

  if (!payoutId || !action || !VALID_ACTIONS.has(action)) {
    throw new ApiError('INVALID_PARAMS', { message: '缺少 payoutId 或不支持的操作类型。' })
  }

  const existing = await prisma.payoutRequest.findUnique({
    where: { id: payoutId },
    select: { id: true, dealerUserId: true, payoutNo: true },
  })
  if (!existing) {
    throw new ApiError('NOT_FOUND', { message: '提现单不存在。' })
  }

  const selfBlock = assertNotSelfOpsTarget(authResult.operatorUserId, existing.dealerUserId)
  if (selfBlock) return selfBlock

  const updated = await reviewDealerPayout({
    payoutId,
    action,
    adminId: authResult.operatorUserId,
    receiptStorageKey: typeof body.receiptStorageKey === 'string' ? body.receiptStorageKey : null,
    rejectReason: typeof body.rejectReason === 'string' ? body.rejectReason : null,
    redLetterNoticeNo: typeof body.redLetterNoticeNo === 'string' ? body.redLetterNoticeNo : null,
  })

  await writeOpsAuditLog({
    operatorUserId: authResult.operatorUserId,
    scope: 'distribution_ops',
    action: `payout_${action}`,
    targetUserId: existing.dealerUserId,
    targetEntity: 'payout_request',
    targetId: existing.id,
    detail: {
      payoutNo: existing.payoutNo,
      status: updated.status,
      invoiceStatus: updated.invoiceStatus,
    },
  })

  return NextResponse.json({
    success: true,
    payout: {
      id: updated.id,
      payoutNo: updated.payoutNo,
      status: updated.status,
      invoiceStatus: updated.invoiceStatus,
      redLetterNoticeNo: updated.redLetterNoticeNo,
    },
  })
})
