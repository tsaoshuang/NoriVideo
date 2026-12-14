import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { optionalConsumer, withConsumerTokenHeader } from '@/lib/mp/auth'
import { MpApiError } from '@/lib/mp/errors'
import { ingestEvents, MP_TRACK_LIMIT, trackAnonId } from '@/lib/mp/track'
import { checkRateLimit, getClientIp } from '@/lib/rate-limit'

export const runtime = 'nodejs'

const MP_TRACK_MAX_BYTES = 32 * 1024

export const POST = apiHandler(async (request: NextRequest) => {
  const ipRate = await checkRateLimit('mp:rl:track:ip', getClientIp(request), MP_TRACK_LIMIT)
  if (ipRate.limited) throw new MpApiError('MP_RATE_LIMITED', { retryAfterSeconds: ipRate.retryAfterSeconds })
  const auth = await optionalConsumer(request)
  const rawText = await request.text()
  if (Buffer.byteLength(rawText, 'utf8') > MP_TRACK_MAX_BYTES) {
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
  const rate = await checkRateLimit('mp:rl:track', anonId, MP_TRACK_LIMIT)
  if (rate.limited) throw new MpApiError('MP_RATE_LIMITED', { retryAfterSeconds: rate.retryAfterSeconds })
  await ingestEvents(body, auth?.consumer.id ?? null)
  return withConsumerTokenHeader(new NextResponse(null, { status: 204 }), auth)
})
