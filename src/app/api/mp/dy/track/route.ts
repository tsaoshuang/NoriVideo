import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { getDyApp } from '@/lib/mp/dy/apps'
import { DY_TRACK_LIMIT, dyAppIdOf, optionalDyUser, withDyTokenHeader } from '@/lib/mp/dy/auth'
import { ingestDyEvents } from '@/lib/mp/dy/events'
import { MpApiError } from '@/lib/mp/errors'
import { trackAnonId } from '@/lib/mp/track'
import { checkRateLimit, getClientIp } from '@/lib/rate-limit'

export const runtime = 'nodejs'

const DY_TRACK_MAX_BYTES = 32 * 1024

export const POST = apiHandler(async (request: NextRequest) => {
  const ipRate = await checkRateLimit('mp:rl:dytrack:ip', getClientIp(request), DY_TRACK_LIMIT)
  if (ipRate.limited) throw new MpApiError('MP_RATE_LIMITED', { retryAfterSeconds: ipRate.retryAfterSeconds })
  const appId = dyAppIdOf(request)
  await getDyApp(appId)
  const auth = await optionalDyUser(request)
  // 跨 app 的 token 不算登录，事件按匿名记录。
  const userId = auth && auth.user.appId === appId ? auth.user.id : null
  const rawText = await request.text()
  if (Buffer.byteLength(rawText, 'utf8') > DY_TRACK_MAX_BYTES) {
    throw new MpApiError('MP_PAYLOAD_TOO_LARGE')
  }
  let body: unknown
  try {
    body = JSON.parse(rawText)
  } catch {
    throw new MpApiError('MP_VALIDATION', { message: '请求格式无效' })
  }
  const anonId = trackAnonId(body)
  if (!anonId) throw new MpApiError('MP_VALIDATION', { message: '请求格式无效' })
  const rate = await checkRateLimit('mp:rl:dytrack', anonId, DY_TRACK_LIMIT)
  if (rate.limited) throw new MpApiError('MP_RATE_LIMITED', { retryAfterSeconds: rate.retryAfterSeconds })
  await ingestDyEvents(appId, body, userId)
  return withDyTokenHeader(new NextResponse(null, { status: 204 }), auth)
})