import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import {
  assertInviteIssuerSession,
  getIssuerCodeUsageBreakdown,
} from '@/lib/invites/issuer-stats'

export const GET = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const principal = await assertInviteIssuerSession(authResult.session)
  if (isErrorResponse(principal)) return principal

  const { id } = await context.params
  const sp = request.nextUrl.searchParams
  const daysParam = Number.parseInt(sp.get('days') || '14', 10)
  const userId = sp.get('userId')?.trim() || null
  const redemptionId = sp.get('redemptionId')?.trim() || null
  const usage = await getIssuerCodeUsageBreakdown({
    issuerUserId: principal.userId,
    codeId: id,
    userId,
    redemptionId,
    days: Number.isFinite(daysParam) ? daysParam : 14,
  })

  return NextResponse.json(
    {
      success: true,
      ...usage,
    },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  )
})
