import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { previewUniqueAccessInviteCode } from '@/lib/auth/personal-access-gate'
import { checkRateLimit, getClientIp } from '@/lib/rate-limit'

export const GET = apiHandler(async (request: NextRequest) => {
  const rate = await checkRateLimit('referral:preview', getClientIp(request), {
    windowSeconds: 60,
    maxRequests: 15,
  })
  if (rate.limited) {
    throw new ApiError('RATE_LIMIT', {
      message: `校验过于频繁，请在 ${rate.retryAfterSeconds} 秒后重试。`,
      retryAfterSeconds: rate.retryAfterSeconds,
    })
  }

  const code = (
    request.nextUrl.searchParams.get('code')
    || request.nextUrl.searchParams.get('invite')
    || ''
  ).trim()
  if (!code) {
    return NextResponse.json({
      success: true,
      valid: false,
      namespace: 'UNKNOWN',
      code: '',
      bonusPoints: 0,
      trialDurationHours: null,
    })
  }

  const preview = await previewUniqueAccessInviteCode(code)
  return NextResponse.json(
    {
      success: true,
      ...preview,
    },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  )
})
