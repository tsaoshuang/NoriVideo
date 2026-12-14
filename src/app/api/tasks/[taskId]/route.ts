import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth, type AuthSession } from '@/lib/api-auth'
import { getProjectCollaborationAccess, getWorkspaceActor, isProjectHiddenFromActor } from '@/lib/collaboration/access'
import { removeTaskJob } from '@/lib/task/queues'
import { listTaskLifecycleEvents, publishTaskEvent } from '@/lib/task/publisher'
import { cancelTask, getTaskById } from '@/lib/task/service'
import { TASK_EVENT_TYPE } from '@/lib/task/types'
import { sanitizePublicLifecycleEvent, serializePublicTask } from '@/lib/task/public-presentation'
import { isPublicTaskApiVisible } from '@/lib/super-agent/internal-run-visibility'

function toObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

async function getVisibleTask(taskId: string, session: AuthSession) {
  const task = await getTaskById(taskId)
  if (!task || task.userId !== session.user.id || !isPublicTaskApiVisible(task)) {
    throw new ApiError('NOT_FOUND')
  }
  const actor = getWorkspaceActor(session)
  if (await isProjectHiddenFromActor(actor, task.projectId)) {
    throw new ApiError('NOT_FOUND')
  }
  return task
}

export const GET = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ taskId: string }> },
) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult
  const { session } = authResult
  const { taskId } = await context.params

  const task = await getVisibleTask(taskId, session)

  const includeEvents = request.nextUrl.searchParams.get('includeEvents') === '1'
  const eventsLimitRaw = Number.parseInt(request.nextUrl.searchParams.get('eventsLimit') || '500', 10)
  const eventsLimit = Number.isFinite(eventsLimitRaw) ? Math.min(Math.max(eventsLimitRaw, 1), 5000) : 500
  const events = includeEvents ? await listTaskLifecycleEvents(taskId, eventsLimit) : null

  return NextResponse.json({
    task: serializePublicTask(task),
    ...(events ? { events: events.map(sanitizePublicLifecycleEvent) } : {}),
  })
})

export const DELETE = apiHandler(async (
  _request: NextRequest,
  context: { params: Promise<{ taskId: string }> },
) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult
  const { session } = authResult
  const { taskId } = await context.params

  const task = await getVisibleTask(taskId, session)
  const actor = getWorkspaceActor(session)
  if (!actor.isManagement) {
    const payloadObj = toObject(task.payload)
    const metaObj = toObject(payloadObj.meta)
    const initiatorId = typeof metaObj.quotaUserId === 'string' && metaObj.quotaUserId.trim()
      ? metaObj.quotaUserId.trim()
      : (typeof payloadObj.actorId === 'string' && payloadObj.actorId.trim() ? payloadObj.actorId.trim() : null)
    const isAssetHubTask = task.projectId === 'global-asset-hub' || task.projectId === 'asset-hub'
    if (isAssetHubTask) {
      if (initiatorId !== actor.actorId) {
        throw new ApiError('FORBIDDEN', { message: '非管理员仅可取消本人发起的资产库任务。' })
      }
    } else if (initiatorId && initiatorId !== actor.actorId) {
      const access = await getProjectCollaborationAccess(session, task.projectId).catch(() => null)
      if (!access || (!access.canManageProject && !access.canManageAssignments)) {
        throw new ApiError('FORBIDDEN', { message: '非管理员仅可取消本人发起的任务。' })
      }
    }
  }

  const { task: updatedTask, cancelled } = await cancelTask(taskId)
  if (!updatedTask) {
    throw new ApiError('NOT_FOUND')
  }

  if (cancelled) {
    // Best effort: remove queued job to avoid worker picking it up after cancellation.
    await removeTaskJob(taskId).catch(() => false)
    const sanitizedEvent = sanitizePublicLifecycleEvent({
      payload: {
        ...toObject(updatedTask.payload),
        stage: 'cancelled',
        stageLabel: '任务已取消',
        cancelled: true,
        message: updatedTask.errorMessage || 'Task cancelled by user',
      },
    })
    await publishTaskEvent({
      taskId: updatedTask.id,
      projectId: updatedTask.projectId,
      userId: updatedTask.userId,
      type: TASK_EVENT_TYPE.FAILED,
      taskType: updatedTask.type,
      targetType: updatedTask.targetType,
      targetId: updatedTask.targetId,
      episodeId: updatedTask.episodeId || null,
      payload: toObject(sanitizedEvent.payload),
      persist: false})
  }

  return NextResponse.json({
    success: true,
    cancelled,
    task: serializePublicTask(updatedTask)})
})
