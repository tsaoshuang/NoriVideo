import { NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { setAccountActorContext } from '@/lib/account/request-context'
import { getWorkspaceActor } from '@/lib/collaboration/access'
import {
  promoteCaoshuangSkillsToPlatformDefaults,
  requireCaoshuangSkillPublisher,
} from '@/lib/batch-workflow/service'

export const POST = apiHandler(async () => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const actor = getWorkspaceActor(authResult.session)
  setAccountActorContext(actor.actorId, actor.workspaceOwnerId)

  const { publisherName } = await requireCaoshuangSkillPublisher(actor.actorId)

  const result = await promoteCaoshuangSkillsToPlatformDefaults({
    workspaceOwnerId: actor.workspaceOwnerId,
    publisherName,
  })

  return NextResponse.json({
    ok: true,
    success: true,
    ...result,
  })
})
