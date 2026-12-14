import { NextRequest, NextResponse } from 'next/server'
import { ApiError, apiHandler } from '@/lib/api-errors'
import { checkRateLimit, getClientIp } from '@/lib/rate-limit'
import { previewTeamInviteCode } from '@/lib/team/invite-codes'

const TEAM_INVITE_PREVIEW_LIMIT = { windowSeconds: 60, maxRequests: 10 }

export const GET = apiHandler(async (request: NextRequest) => {
  const rate = await checkRateLimit('team:rl:invite-preview', getClientIp(request), TEAM_INVITE_PREVIEW_LIMIT)
  if (rate.limited) {
    throw new ApiError('RATE_LIMIT', {
      message: '请求过于频繁，请稍后再试。',
      retryAfter: rate.retryAfterSeconds,
    })
  }
  const code = request.nextUrl.searchParams.get('code')?.trim() || ''
  const preview = await previewTeamInviteCode(code)
  return NextResponse.json(
    { success: true, ...preview },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  )
})
