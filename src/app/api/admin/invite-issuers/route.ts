import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import { parseTrialDurationInputFromBody } from '@/lib/auth/personal-access-gate'
import { listAdminInviteIssuers, resolveStatsRange, upsertAdminInviteIssuer } from '@/lib/invites/issuer-stats'

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const q = request.nextUrl.searchParams.get('q')
  const range = resolveStatsRange(request.nextUrl.searchParams.get('range') || 'all')
  const issuers = await listAdminInviteIssuers(q, range)
  const activeIssuers = issuers.filter((item) => item.enabled).length
  const totalRedeemed = issuers.reduce((sum, item) => sum + item.redeemedCount, 0)
  const totalConsumedCny = Math.round(issuers.reduce((sum, item) => sum + item.totalConsumedCny, 0) * 100) / 100
  const totalOwnConsumedCny = Math.round(issuers.reduce((sum, item) => sum + item.ownConsumedCny, 0) * 100) / 100

  return NextResponse.json(
    {
      success: true,
      range: range.key,
      summary: {
        totalIssuers: issuers.length,
        activeIssuers,
        totalRedeemed,
        totalOwnConsumedCny,
        totalOwnConsumedPoints: Math.round(totalOwnConsumedCny * 100),
        totalConsumedCny,
        totalConsumedPoints: Math.round(totalConsumedCny * 100),
      },
      issuers,
    },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  )
})

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const operatorId = authResult.session.user.actorId || authResult.session.user.id
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>

  const quotaRaw = body.quota
  const quota =
    quotaRaw === undefined
      ? undefined
      : quotaRaw === null || quotaRaw === ''
        ? null
        : Number(quotaRaw)

  const bonusRaw = body.bonusPoints
  const bonusPoints =
    bonusRaw === undefined || bonusRaw === null || bonusRaw === ''
      ? undefined
      : Number(bonusRaw)

  const trialDurationPatch = parseTrialDurationInputFromBody(body)

  const result = await upsertAdminInviteIssuer({
    identifier: typeof body.identifier === 'string' ? body.identifier : '',
    enabled: body.enabled !== false,
    quota,
    bonusPoints,
    expiresAt: body.expiresAt !== undefined ? (typeof body.expiresAt === 'string' ? body.expiresAt : null) : undefined,
    ...trialDurationPatch,
    disableUnusedOnRevoke: body.disableUnusedOnRevoke === true,
    operatorId,
  })

  return NextResponse.json({
    success: true,
    issuer: result,
  })
})
