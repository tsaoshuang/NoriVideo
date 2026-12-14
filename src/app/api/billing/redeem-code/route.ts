import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { forbidden, isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { resolveBillingPrincipals } from '@/lib/account/billing-identity'
import { normalizeAccountRole } from '@/lib/account/permissions'
import { checkRateLimit, getClientIp, type RateLimitConfig } from '@/lib/rate-limit'
import { redeemCreditCode } from '@/lib/billing/redemption-codes'

const REDEEM_CODE_RATE_LIMIT: RateLimitConfig = {
  windowSeconds: 60,
  maxRequests: 15,
}

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  if (normalizeAccountRole(authResult.session.user.role) === 'super_admin') {
    return forbidden('超级管理员账号无需兑换积分。')
  }

  const { walletUserId } = resolveBillingPrincipals(authResult.session.user)
  const clientIp = getClientIp(request)
  const rate = await checkRateLimit(
    'billing:redeem-code',
    `${clientIp}:${walletUserId}`,
    REDEEM_CODE_RATE_LIMIT,
  )
  if (rate.limited) {
    throw new ApiError('RATE_LIMIT', {
      message: `兑换尝试过于频繁，请 ${Math.max(1, rate.retryAfterSeconds || 60)} 秒后再试。`,
      retryAfterSeconds: rate.retryAfterSeconds,
    })
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const rawCode = typeof body.code === 'string' ? body.code : ''

  const result = await redeemCreditCode({
    userId: walletUserId,
    rawCode,
  })

  return NextResponse.json(
    {
      success: true,
      ...result,
    },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  )
})
