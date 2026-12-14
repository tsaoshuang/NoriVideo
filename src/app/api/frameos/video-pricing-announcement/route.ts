import { NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { getWorkspaceActor } from '@/lib/collaboration/access'
import type { ModelViewerContext } from '@/lib/platform-services/model-selection'
import { buildVideoPricingAnnouncement } from '@/lib/platform-services/video-pricing-announcement'

export const GET = apiHandler(async () => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const actor = getWorkspaceActor(authResult.session)
  const viewer: ModelViewerContext = {
    userId: authResult.session.user.id,
    actorId: actor.actorId,
    workspaceOwnerId: actor.workspaceOwnerId,
  }

  const announcement = buildVideoPricingAnnouncement({
    viewer,
    discountRate: 1.0,
  })

  return NextResponse.json(
    {
      success: true,
      ...announcement,
    },
    {
      headers: {
        'Cache-Control': 'no-store',
      },
    },
  )
})
