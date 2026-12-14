import { NextRequest, NextResponse } from 'next/server'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { disableReferralCode, updateReferralCodeLabel } from '@/lib/distribution/codes'
import { assertActiveDealerWriteAccess, requireDealerPortalAuth } from '@/lib/distribution/portal-auth'

export const PATCH = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const ctx = await requireDealerPortalAuth(authResult)
  if (isErrorResponse(ctx)) return ctx

  assertActiveDealerWriteAccess(ctx)
  const { id } = await context.params

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const action = typeof body.action === 'string' ? body.action.trim() : ''

  if (action === 'disable') {
    const updated = await disableReferralCode(ctx.dealerUserId, id)
    return NextResponse.json({ success: true, code: updated })
  }

  if (action === 'update_label') {
    const label = typeof body.label === 'string' ? body.label : ''
    const updated = await updateReferralCodeLabel(ctx.dealerUserId, id, label)
    return NextResponse.json({ success: true, code: updated })
  }

  throw new ApiError('INVALID_PARAMS', { message: '不支持的推广码更新操作。' })
})
