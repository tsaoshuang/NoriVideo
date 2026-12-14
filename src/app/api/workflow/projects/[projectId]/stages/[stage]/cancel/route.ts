import { NextRequest, NextResponse } from 'next/server'
import { requireProjectAuthLight, isErrorResponse } from '@/lib/api-auth'
import type { AccountPermission } from '@/lib/account/permissions'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { resolveWorkflowScope } from '@/lib/workflow/episode-scope'
import { cancelStage } from '@/lib/workflow/run-stage'
import { WORKFLOW_STAGES, type WorkflowStage } from '@/lib/workflow/types'

function isValidStage(value: string): value is WorkflowStage {
  return WORKFLOW_STAGES.includes(value as WorkflowStage)
}

function requiredWritePermissionForStage(stage: WorkflowStage): AccountPermission[] {
  if (stage === 'config') return ['scriptWrite']
  if (stage === 'script') return ['assetWrite']
  return ['storyboardWrite']
}

export const POST = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ projectId: string; stage: string }> },
) => {
  const { projectId, stage } = await context.params

  if (!isValidStage(stage)) {
    throw new ApiError('INVALID_PARAMS', { message: `invalid stage: ${stage}` })
  }

  const authResult = await requireProjectAuthLight(projectId, requiredWritePermissionForStage(stage))
  if (isErrorResponse(authResult)) return authResult

  const body = await request.json().catch(() => ({})) as { episodeId?: string }
  const { episodeId } = await resolveWorkflowScope({
    projectId,
    episodeId: body.episodeId,
  })

  const result = await cancelStage({
    userId: authResult.session.user.id,
    projectId,
    stage,
    episodeId,
  })

  return NextResponse.json(result)
})
