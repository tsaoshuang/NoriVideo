import { NextRequest, NextResponse } from 'next/server'
import { isErrorResponse, requireTeamManagerAuth } from '@/lib/api-auth'
import { apiHandler } from '@/lib/api-errors'
import { createTeamInviteCode, listTeamInviteCodes } from '@/lib/team/invite-codes'

export const GET = apiHandler(async () => {
  const authResult = await requireTeamManagerAuth()
  if (isErrorResponse(authResult)) return authResult

  const workspaceOwnerId = authResult.session.user.actorId || authResult.session.user.id
  const data = await listTeamInviteCodes(workspaceOwnerId)
  return NextResponse.json(
    { success: true, ...data },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  )
})

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireTeamManagerAuth()
  if (isErrorResponse(authResult)) return authResult

  const workspaceOwnerId = authResult.session.user.actorId || authResult.session.user.id
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>

  const created = await createTeamInviteCode({
    workspaceOwnerId,
    createdByUserId: workspaceOwnerId,
    label: typeof body.label === 'string' ? body.label : null,
    maxUses: typeof body.maxUses === 'number' ? body.maxUses : Number(body.maxUses || 5),
    expiresInDays: typeof body.expiresInDays === 'number' ? body.expiresInDays : Number(body.expiresInDays || 7),
    defaultPointMode: typeof body.defaultPointMode === 'string' ? body.defaultPointMode : null,
    defaultDailyLimit: body.defaultDailyLimit,
  })

  return NextResponse.json({ success: true, inviteCode: created }, { status: 201 })
})
