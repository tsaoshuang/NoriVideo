import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { resolveBillingPrincipals } from '@/lib/account/billing-identity'
import { prisma } from '@/lib/prisma'
import { ensureDistributionHooksRegistered } from '@/lib/distribution/bootstrap'
import { syncPendingPaymentOrder } from '@/lib/payments/service'

ensureDistributionHooksRegistered()

const ORDER_DETAIL_SELECT = {
  id: true,
  orderNo: true,
  actorId: true,
  planCode: true,
  orderKind: true,
  provider: true,
  status: true,
  grossFen: true,
  discountFen: true,
  prorationCreditFen: true,
  payableFen: true,
  checkoutUrl: true,
  qrCodeUrl: true,
  paidAt: true,
  settledAt: true,
  closedAt: true,
  expiresAt: true,
  createdAt: true,
  refunds: {
    orderBy: { createdAt: 'desc' as const },
    select: {
      refundNo: true,
      amountFen: true,
      status: true,
      reason: true,
      completedAt: true,
    },
  },
}

export const GET = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ orderNo: string }> },
) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const { actorUserId, ownerUserId, isMember } = resolveBillingPrincipals(authResult.session.user)
  const { orderNo } = await context.params

  let order = await prisma.paymentOrder.findFirst({
    where: isMember
      ? { orderNo, actorId: actorUserId }
      : { orderNo, OR: [{ actorId: actorUserId }, { workspaceOwnerId: ownerUserId }] },
    select: ORDER_DETAIL_SELECT,
  })

  if (!order) {
    throw new ApiError('NOT_FOUND', { message: '订单不存在或无权查看。' })
  }

  const syncFlag = request.nextUrl.searchParams.get('sync') === '1'
  const shouldAutoSync =
    order.status === 'pending'
    && order.provider !== 'mock'
    && (syncFlag || Date.now() - order.createdAt.getTime() >= 4_000)

  if (shouldAutoSync) {
    const syncRes = await syncPendingPaymentOrder(order.id, { force: syncFlag })
    if (syncRes.synced) {
      const refreshed = await prisma.paymentOrder.findUnique({
        where: { id: order.id },
        select: ORDER_DETAIL_SELECT,
      })
      if (refreshed) order = refreshed
    }
  }

  return NextResponse.json({
    success: true,
    order,
  })
})
