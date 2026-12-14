import { NextRequest, NextResponse } from 'next/server'
import { isErrorResponse, requireTeamManagerAuth } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { revokeTeamInviteCode } from '@/lib/team/invite-codes'

export const PATCH = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) => {
  const authResult = await requireTeamManagerAuth()
  if (isErrorResponse(authResult)) return authResult

  const { id } = await context.params
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  if (body.action && body.action !== 'revoke') {
    throw new ApiError('INVALID_PARAMS', { message: '仅支持撤销（revoke）团队邀请码。' })
  }

  const workspaceOwnerId = authResult.session.user.actorId || authResult.session.user.id
  const updated = await revokeTeamInviteCode(workspaceOwnerId, id)
  return NextResponse.json({ success: true, inviteCode: updated })
})
