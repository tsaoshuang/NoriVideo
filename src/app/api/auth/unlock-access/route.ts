import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { redeemPersonalAccessInviteCode } from '@/lib/auth/personal-access-gate'
import { AUTH_LOGIN_LIMIT, checkRateLimit, getClientIp } from '@/lib/rate-limit'

export const POST = apiHandler(async (request: NextRequest) => {
  const rate = await checkRateLimit('auth:unlock-access', getClientIp(request), AUTH_LOGIN_LIMIT)
  if (rate.limited) {
    throw new ApiError('RATE_LIMIT', { message: '尝试次数过多，请稍后再试。' })
  }

  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const actorId = authResult.session.user.actorId || authResult.session.user.id
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const code = typeof body.code === 'string' ? body.code : ''

  const result = await redeemPersonalAccessInviteCode({
    userId: actorId,
    rawCode: code,
  })

  return NextResponse.json(
    {
      success: true,
      ...result,
    },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  )
})
