import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import {
  assertInviteIssuerSession,
  getIssuerOverview,
  resolveStatsRange,
} from '@/lib/invites/issuer-stats'

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const principal = await assertInviteIssuerSession(authResult.session)
  if (isErrorResponse(principal)) return principal

  const range = resolveStatsRange(
    request.nextUrl.searchParams.get('range'),
    request.nextUrl.searchParams.get('from'),
    request.nextUrl.searchParams.get('to'),
  )
  const overview = await getIssuerOverview(principal, range)

  return NextResponse.json(
    {
      success: true,
      overview,
    },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  )
})
