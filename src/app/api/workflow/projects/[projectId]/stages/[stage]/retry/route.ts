import { NextRequest, NextResponse } from 'next/server'
import { requireProjectAuthLight, isErrorResponse } from '@/lib/api-auth'
import type { AccountPermission } from '@/lib/account/permissions'
import { apiHandler, ApiError, getRequestId } from '@/lib/api-errors'
import { resolveWorkflowScope } from '@/lib/workflow/episode-scope'
import { retryStage } from '@/lib/workflow/run-stage'
import { WORKFLOW_STAGES, type WorkflowStage } from '@/lib/workflow/types'

function isValidStage(value: string): value is WorkflowStage {
  return WORKFLOW_STAGES.includes(value as WorkflowStage)
}

function requiredWritePermissionForStage(stage: WorkflowStage): AccountPermission[] {
  if (stage === 'config') return ['scriptWrite']
  if (stage === 'script') return ['assetWrite']
  return ['storyboardWrite']
}

function toObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as Record<string, unknown>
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

  const body = toObject(await request.json().catch(() => ({})))
  const { episodeId } = await resolveWorkflowScope({
    projectId,
    episodeId: body.episodeId,
  })
  const result = await retryStage({
    userId: authResult.session.user.id,
    projectId,
    stage,
    locale: request.headers.get('x-locale') === 'en' ? 'en' : 'zh',
    episodeId,
    input: toObject(body.input),
    requestId: getRequestId(request),
  })

  return NextResponse.json({
    success: true,
    ...result,
  })
})
