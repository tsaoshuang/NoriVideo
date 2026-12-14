import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { cancelTask, getTaskById } from '@/lib/task/service'
import { getRunById, requestRunCancel } from '@/lib/run-runtime/service'
import { publishRunEvent } from '@/lib/run-runtime/publisher'
import { RUN_EVENT_TYPE, RUN_STATUS } from '@/lib/run-runtime/types'
import { isPublicRunApiVisible } from '@/lib/super-agent/internal-run-visibility'
import { sanitizePublicRun } from '@/lib/task/public-presentation'

function toObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

export const POST = apiHandler(async (
  _request: NextRequest,
  context: { params: Promise<{ runId: string }> },
) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult
  const { session } = authResult
  const { runId } = await context.params

  const run = await getRunById(runId)
  if (!run || run.userId !== session.user.id || !isPublicRunApiVisible(run)) {
    throw new ApiError('NOT_FOUND')
  }
  const { getProjectCollaborationAccess, getWorkspaceActor, isProjectHiddenFromActor } = await import('@/lib/collaboration/access')
  const actor = getWorkspaceActor(session)
  if (await isProjectHiddenFromActor(actor, run.projectId)) {
    throw new ApiError('NOT_FOUND')
  }
  if (!actor.isManagement) {
    let initiatorId: string | null = null
    const inputObj = toObject(run.input)
    const inputMeta = toObject(inputObj.meta)
    if (typeof inputMeta.quotaUserId === 'string' && inputMeta.quotaUserId.trim()) {
      initiatorId = inputMeta.quotaUserId.trim()
    } else if (typeof inputObj.actorId === 'string' && inputObj.actorId.trim()) {
      initiatorId = inputObj.actorId.trim()
    } else if (run.taskId) {
      const linkedTask = await getTaskById(run.taskId)
      const taskPayload = toObject(linkedTask?.payload)
      const taskMeta = toObject(taskPayload.meta)
      if (typeof taskMeta.quotaUserId === 'string' && taskMeta.quotaUserId.trim()) {
        initiatorId = taskMeta.quotaUserId.trim()
      } else if (typeof taskPayload.actorId === 'string' && taskPayload.actorId.trim()) {
        initiatorId = taskPayload.actorId.trim()
      }
    }
    const isAssetHubRun = run.projectId === 'global-asset-hub' || run.projectId === 'asset-hub'
    if (isAssetHubRun) {
      if (initiatorId !== actor.actorId) {
        throw new ApiError('FORBIDDEN', { message: '非管理员仅可取消本人发起的资产库运行任务。' })
      }
    } else if (initiatorId && initiatorId !== actor.actorId) {
      const access = await getProjectCollaborationAccess(session, run.projectId).catch(() => null)
      if (!access || (!access.canManageProject && !access.canManageAssignments)) {
        throw new ApiError('FORBIDDEN', { message: '非管理员仅可取消本人发起的运行任务。' })
      }
    }
  }

  const cancelledRun = await requestRunCancel({
    runId,
    userId: session.user.id,
  })
  if (!cancelledRun) {
    throw new ApiError('NOT_FOUND')
  }

  if (cancelledRun.taskId) {
    await cancelTask(cancelledRun.taskId, 'Run cancelled by user', {
      userId: session.user.id,
      projectId: cancelledRun.projectId,
    })
  }

  if (
    cancelledRun.status === RUN_STATUS.CANCELING ||
    cancelledRun.status === RUN_STATUS.CANCELED
  ) {
    await publishRunEvent({
      runId: cancelledRun.id,
      projectId: cancelledRun.projectId,
      userId: cancelledRun.userId,
      eventType: RUN_EVENT_TYPE.RUN_CANCELED,
      payload: {
        message: 'Run cancelled by user',
      },
    })
  }

  return NextResponse.json({
    success: true,
    run: sanitizePublicRun(cancelledRun),
  })
})
