import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { sendPersonalSmsCode } from '@/lib/auth/personal-signup'
import { consumeSmsCaptchaTicket } from '@/lib/auth/slider-captcha'
import { getClientIp } from '@/lib/rate-limit'

export const POST = apiHandler(async (request: NextRequest) => {
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const phone = typeof body.phone === 'string' ? body.phone : ''
  const purpose = body.purpose === 'login' ? 'login' : 'register'
  const clientIp = getClientIp(request)
  const captchaTicket = typeof body.captchaTicket === 'string'
    ? body.captchaTicket
    : typeof body.passTicket === 'string'
      ? body.passTicket
      : ''

  await consumeSmsCaptchaTicket({
    ticket: captchaTicket,
    clientIp,
    purpose,
  })

  const result = await sendPersonalSmsCode({
    phone,
    purpose,
    clientIp,
  })
  return NextResponse.json({
    success: true,
    ...result,
  })
})
