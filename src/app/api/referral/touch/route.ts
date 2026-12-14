import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { touchReferralClick } from '@/lib/distribution/attribution'
import { REF_COOKIE_MAX_AGE_SEC, REF_COOKIE_NAME } from '@/lib/distribution/constants'
import { checkRateLimit, getClientIp } from '@/lib/rate-limit'

const REFERRAL_TOUCH_IP_LIMIT = { windowSeconds: 60, maxRequests: 30 }

export const POST = apiHandler(async (request: NextRequest) => {
  const clientIp = getClientIp(request)
  const ipRate = await checkRateLimit('referral:touch', clientIp, REFERRAL_TOUCH_IP_LIMIT)
  if (ipRate.limited) {
    throw new ApiError('RATE_LIMIT', { message: '请求过于频繁，请稍后再试。' })
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const code = typeof body.code === 'string' ? body.code.trim() : ''
  if (!code || code.length > 64) {
    return NextResponse.json({ success: true, valid: false })
  }

  let visitorId = request.cookies.get('lm_vid')?.value || ''
  const isNewVisitorId = !visitorId
  if (!visitorId) {
    visitorId = randomUUID()
  }

  const result = await touchReferralClick({
    code,
    utmSource: typeof body.utmSource === 'string' ? body.utmSource : null,
    utmCampaign: typeof body.utmCampaign === 'string' ? body.utmCampaign : null,
    landingPath: typeof body.landingPath === 'string' ? body.landingPath : null,
    visitorId,
    clientIp: clientIp === 'unknown' ? null : clientIp,
  })

  if (!result.valid || !result.cookieValue) {
    return NextResponse.json({ success: true, valid: false })
  }

  const response = NextResponse.json({
    success: true,
    valid: true,
    track: result.track,
    code: result.code,
    discountBps: result.discountBps,
  })

  const isProd = process.env.NODE_ENV === 'production'
  response.cookies.set(REF_COOKIE_NAME, result.cookieValue, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    path: '/',
    maxAge: REF_COOKIE_MAX_AGE_SEC,
  })

  if (isNewVisitorId) {
    response.cookies.set('lm_vid', visitorId, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isProd,
      path: '/',
      maxAge: 180 * 86_400,
    })
  }

  return response
})
