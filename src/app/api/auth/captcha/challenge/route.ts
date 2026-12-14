import { NextRequest, NextResponse } from 'next/server'
import { ApiError, apiHandler } from '@/lib/api-errors'
import { createSliderCaptchaChallenge } from '@/lib/auth/slider-captcha'
import { checkRateLimit, getClientIp } from '@/lib/rate-limit'

export const GET = apiHandler(async (request: NextRequest) => {
  const clientIp = getClientIp(request)
  const ipLimit = await checkRateLimit('auth:captcha:challenge', clientIp, {
    windowSeconds: 60,
    maxRequests: 30,
  })
  if (ipLimit.limited) {
    throw new ApiError('RATE_LIMIT', {
      message: '安全验证请求过于频繁，请稍后再试。',
      retryAfter: ipLimit.retryAfterSeconds,
    })
  }
  const challenge = await createSliderCaptchaChallenge({
    clientIp,
    rateLimitChecked: true,
  })
  return NextResponse.json(
    {
      success: true,
      ...challenge,
    },
    {
      headers: {
        'Cache-Control': 'no-store, max-age=0',
      },
    },
  )
})
