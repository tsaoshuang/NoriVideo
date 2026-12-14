import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { checkRateLimit, getClientIp } from '@/lib/rate-limit'
import { acceptTeamInviteCode } from '@/lib/team/invite-codes'

const TEAM_INVITE_ACCEPT_RATE_LIMIT = {
  windowSeconds: 60,
  maxRequests: 10,
}

export const POST = apiHandler(async (request: NextRequest) => {
  const clientIp = getClientIp(request)
  const limit = await checkRateLimit('team:invite:accept', clientIp, TEAM_INVITE_ACCEPT_RATE_LIMIT)
  if (limit.limited) {
    throw new ApiError('RATE_LIMIT', {
      retryAfterSeconds: limit.retryAfterSeconds,
      message: `请求过于频繁，请 ${Math.max(1, limit.retryAfterSeconds)} 秒后再试。`,
    })
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const result = await acceptTeamInviteCode({
    rawCode: typeof body.code === 'string' ? body.code : '',
    username: typeof body.username === 'string' ? body.username : '',
    password: typeof body.password === 'string' ? body.password : '',
  })

  return NextResponse.json(
    {
      success: true,
      user: result.user,
      teamName: result.teamName,
    },
    { status: 201 },
  )
})
