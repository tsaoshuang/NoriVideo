import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import {
  assertInviteIssuerSession,
  buildIssuerCodesCsv,
  resolveStatsRange,
} from '@/lib/invites/issuer-stats'

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const principal = await assertInviteIssuerSession(authResult.session)
  if (isErrorResponse(principal)) return principal

  const sp = request.nextUrl.searchParams
  const range = resolveStatsRange(sp.get('range'), sp.get('from'), sp.get('to'))
  const csv = await buildIssuerCodesCsv(principal.userId, range)
  const dateTag = new Date().toISOString().slice(0, 10)

  return new NextResponse(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="lanmiao-invites-${range.key}-${dateTag}.csv"`,
      'Cache-Control': 'private, no-store, max-age=0',
    },
  })
})
