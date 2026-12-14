import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError, getRequestId } from '@/lib/api-errors'
import { isErrorResponse, requireProjectAuthLight } from '@/lib/api-auth'
import { requireCanvasInProject } from '@/lib/canvas/access'
import { resolveCanvasAssetProjectIds } from '@/lib/frameos/project-asset-scope'
import { getPlatformServiceConfigResponse } from '@/lib/platform-services/config'
import { resolveModelKeyForViewer, viewerContextFromSession } from '@/lib/platform-services/model-selection'
import {
  bindCanvasGenerationTaskToNode,
  buildCanvasGenerationDedupeKey,
  canvasGenerationTaskLinks,
  findCanvasGenerationTask,
  parseCanvasGenerationTaskPayload,
  serializeCanvasGenerationTask,
  taskTypeForCanvasGeneration,
} from '@/lib/canvas/generation-task'
import { resolveRequiredTaskLocale, resolveTaskLocaleFromBody } from '@/lib/task/resolve-locale'
import { submitTask } from '@/lib/task/submitter'
import { TASK_STATUS } from '@/lib/task/types'

export const POST = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ projectId: string; canvasId: string; taskId: string }> },
) => {
  const { projectId, canvasId, taskId } = await context.params
  const authResult = await requireProjectAuthLight(projectId, ['canvasWrite'])
  if (isErrorResponse(authResult)) return authResult
  await requireCanvasInProject(canvasId, projectId)

  const original = await findCanvasGenerationTask({ taskId, projectId, canvasId })
  if (!original) throw new ApiError('NOT_FOUND')
  if (original.status !== TASK_STATUS.FAILED && original.status !== TASK_STATUS.CANCELED) {
    throw new ApiError('CONFLICT', { message: '只有失败或已取消的画布生成任务可以重试。' })
  }
  const originalPayload = parseCanvasGenerationTaskPayload(original.type, original.payload)
  if (!originalPayload) throw new ApiError('INVALID_PARAMS', { message: '原画布生成任务参数已损坏，无法重试。' })

  const requestBody = await request.json().catch(() => null)
  const platformConfig = getPlatformServiceConfigResponse()
  const viewer = viewerContextFromSession(authResult.session)
  const payload = { ...originalPayload, retryOf: original.id }
  if (payload.kind === 'text') {
    const modelCheck = resolveModelKeyForViewer(platformConfig, payload.modelKey, 'llm', viewer)
    if (!modelCheck.allowed || !modelCheck.modelKey) {
      throw new ApiError('FORBIDDEN', {
        code: 'MODEL_UNAVAILABLE',
        message: '原任务配置的文本模型已下线或当前账号无权使用，无法直接重试。',
      })
    }
    payload.modelKey = modelCheck.modelKey
    payload.analysisModel = modelCheck.modelKey
  } else if (payload.kind === 'storyboard_plan') {
    const llmCheck = resolveModelKeyForViewer(platformConfig, payload.analysisModel, 'llm', viewer)
    if (!llmCheck.allowed || !llmCheck.modelKey) {
      throw new ApiError('FORBIDDEN', {
        code: 'MODEL_UNAVAILABLE',
        message: '原任务配置的文本模型已下线或当前账号无权使用，无法直接重试。',
      })
    }
    const imageCheck = resolveModelKeyForViewer(platformConfig, payload.imageRequest.modelKey, 'image', viewer)
    if (!imageCheck.allowed || !imageCheck.modelKey) {
      throw new ApiError('FORBIDDEN', {
        code: 'MODEL_UNAVAILABLE',
        message: '原任务配置的图片模型已下线或当前账号无权使用，无法直接重试。',
      })
    }
    payload.analysisModel = llmCheck.modelKey
    payload.imageRequest = {
      ...payload.imageRequest,
      modelKey: imageCheck.modelKey,
    }
  }
  if (payload.kind === 'storyboard_plan' && payload.imageRequest.referenceMaterialIds.length > 0) {
    payload.referenceProjectIds = await resolveCanvasAssetProjectIds(authResult.session, authResult.project)
  }
  const type = taskTypeForCanvasGeneration(payload.kind)
  const submitResult = await submitTask({
    userId: authResult.session.user.id,
    locale: resolveTaskLocaleFromBody(original.payload) || resolveRequiredTaskLocale(request, requestBody),
    requestId: getRequestId(request),
    projectId,
    type,
    targetType: 'CanvasNode',
    targetId: payload.nodeId,
    payload,
    dedupeKey: buildCanvasGenerationDedupeKey(type, payload),
  })
  const bound = await bindCanvasGenerationTaskToNode({
    projectId,
    taskId: submitResult.taskId,
    runId: submitResult.runId,
    payload,
  })
  if (!bound) throw new ApiError('CONFLICT', { message: '目标画布节点已被删除或类型已改变。' })
  const task = await findCanvasGenerationTask({
    taskId: submitResult.taskId,
    projectId,
    canvasId,
    nodeId: payload.nodeId,
  })
  if (!task) throw new ApiError('INTERNAL_ERROR', { message: '重试任务创建后无法读取。' })
  return NextResponse.json({
    success: true,
    async: true,
    retryOf: original.id,
    taskId: task.id,
    runId: submitResult.runId,
    task: serializeCanvasGenerationTask(task),
    links: canvasGenerationTaskLinks(projectId, canvasId, task.id),
  }, { status: 202 })
})
