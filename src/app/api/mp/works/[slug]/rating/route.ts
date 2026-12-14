import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { requireConsumerAuth, withConsumerTokenHeader } from '@/lib/mp/auth'
import { MpApiError } from '@/lib/mp/errors'
import { MP_RATING_LIMIT, setRating } from '@/lib/mp/library'
import { checkRateLimit } from '@/lib/rate-limit'

export const runtime = 'nodejs'

type RouteContext = { params: Promise<{ slug: string }> }

export const PUT = apiHandler(async (request: NextRequest, context: RouteContext) => {
  const { slug } = await context.params
  const auth = await requireConsumerAuth(request)
  const rate = await checkRateLimit('mp:rl:rating', auth.consumer.id, MP_RATING_LIMIT)
  if (rate.limited) throw new MpApiError('MP_RATE_LIMITED', { retryAfterSeconds: rate.retryAfterSeconds })
  const body = await request.json().catch(() => ({})) as { score?: unknown }
  const data = await setRating(decodeURIComponent(slug), auth.consumer.id, body.score)
  return withConsumerTokenHeader(NextResponse.json(data), auth)
})
