import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { listWorks } from '@/lib/mp/catalog'
import { MpApiError } from '@/lib/mp/errors'
import { checkRateLimit, getClientIp } from '@/lib/rate-limit'

export const runtime = 'nodejs'

const MP_WORKS_LIST_LIMIT = { windowSeconds: 60, maxRequests: 60 }

export const GET = apiHandler(async (request: NextRequest) => {
  const rate = await checkRateLimit('mp:rl:works', getClientIp(request), MP_WORKS_LIST_LIMIT)
  if (rate.limited) throw new MpApiError('MP_RATE_LIMITED', { retryAfterSeconds: rate.retryAfterSeconds })
  const params = request.nextUrl.searchParams
  const data = await listWorks({
    sort: params.get('sort'),
    tag: params.get('tag'),
    cursor: params.get('cursor'),
    limit: params.get('limit'),
  })
  return NextResponse.json(data)
})
