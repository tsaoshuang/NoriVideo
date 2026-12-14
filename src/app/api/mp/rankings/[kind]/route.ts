import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { ranking } from '@/lib/mp/catalog'
import { MpApiError } from '@/lib/mp/errors'
import { checkRateLimit, getClientIp } from '@/lib/rate-limit'

export const runtime = 'nodejs'

const MP_RANKINGS_LIMIT = { windowSeconds: 60, maxRequests: 60 }

type RouteContext = { params: Promise<{ kind: string }> }

export const GET = apiHandler(async (request: NextRequest, context: RouteContext) => {
  const rate = await checkRateLimit('mp:rl:browse', getClientIp(request), MP_RANKINGS_LIMIT)
  if (rate.limited) throw new MpApiError('MP_RATE_LIMITED', { retryAfterSeconds: rate.retryAfterSeconds })
  const { kind } = await context.params
  return NextResponse.json(await ranking(kind))
})
