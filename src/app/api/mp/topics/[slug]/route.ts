import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { topicDetail } from '@/lib/mp/catalog'
import { MpApiError } from '@/lib/mp/errors'
import { checkRateLimit, getClientIp } from '@/lib/rate-limit'

export const runtime = 'nodejs'

const MP_TOPICS_LIMIT = { windowSeconds: 60, maxRequests: 60 }

type RouteContext = { params: Promise<{ slug: string }> }

export const GET = apiHandler(async (request: NextRequest, context: RouteContext) => {
  const rate = await checkRateLimit('mp:rl:browse', getClientIp(request), MP_TOPICS_LIMIT)
  if (rate.limited) throw new MpApiError('MP_RATE_LIMITED', { retryAfterSeconds: rate.retryAfterSeconds })
  const { slug } = await context.params
  return NextResponse.json(await topicDetail(decodeURIComponent(slug)))
})
