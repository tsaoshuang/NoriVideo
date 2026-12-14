import { NextRequest, NextResponse } from 'next/server'
import { ApiError, apiHandler } from '@/lib/api-errors'
import { verifySliderCaptcha } from '@/lib/auth/slider-captcha'
import { checkRateLimit, getClientIp } from '@/lib/rate-limit'

export const POST = apiHandler(async (request: NextRequest) => {
  const clientIp = getClientIp(request)
  const ipLimit = await checkRateLimit('auth:captcha:verify', clientIp, {
    windowSeconds: 60,
    maxRequests: 20,
  })
  if (ipLimit.limited) {
    throw new ApiError('RATE_LIMIT', {
      message: '安全验证尝试过多，请稍后再试。',
      retryAfter: ipLimit.retryAfterSeconds,
    })
  }
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const challengeId = typeof body.challengeId === 'string' ? body.challengeId : ''
  const x = Number(body.x)
  const durationMs = Number(body.durationMs)
  const purpose = body.purpose === 'login' ? 'login' : 'register'

  const result = await verifySliderCaptcha({
    challengeId,
    x,
    durationMs,
    trail: body.trail,
    purpose,
    clientIp,
    rateLimitChecked: true,
  })

  return NextResponse.json(
    {
      success: true,
      ...result,
    },
    {
      headers: {
        'Cache-Control': 'no-store, max-age=0',
      },
    },
  )
})
