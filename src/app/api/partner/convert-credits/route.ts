import { NextRequest, NextResponse } from 'next/server'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { toMoneyNumber } from '@/lib/billing/money'
import { roundCny4 } from '@/lib/distribution/constants'
import { assertActiveDealerWriteAccess, requireDealerPortalAuth } from '@/lib/distribution/portal-auth'
import { convertCommissionToCredits } from '@/lib/distribution/settlement'

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const ctx = await requireDealerPortalAuth(authResult)
  if (isErrorResponse(ctx)) return ctx

  assertActiveDealerWriteAccess(ctx)

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const cashCny = Number(body.cashCny)
  if (!Number.isFinite(cashCny) || cashCny <= 0) {
    throw new ApiError('INVALID_PARAMS', { message: '请输入有效的人民币兑换金额。' })
  }

  const res = await convertCommissionToCredits(ctx.dealerUserId, {
    cashCny,
    idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : null,
  })

  return NextResponse.json({
    success: true,
    idempotent: res.idempotent,
    conversion: {
      conversionNo: res.conversion.conversionNo,
      cashCny: roundCny4(toMoneyNumber(res.conversion.cashCny)),
      pointsGranted: res.conversion.pointsGranted,
      createdAt: res.conversion.createdAt,
    },
  }, { status: res.idempotent ? 200 : 201 })
})
