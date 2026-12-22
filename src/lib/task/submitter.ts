import { createScopedLogger } from '@/lib/logging/core'
import { addTaskJob } from './queues'
import { publishTaskEvent } from './publisher'
import {
  createTask,
  getTaskById,
  markTaskEnqueueFailed,
  markTaskEnqueued,
  markTaskFailed,
  rollbackTaskBillingForTask,
  updateTaskBillingInfo,
  updateTaskPayload,
} from './service'
import { TASK_EVENT_TYPE, TASK_STATUS, TASK_TYPE, type TaskBillingInfo, type TaskType } from './types'
import {
  buildDefaultTaskBillingInfo,
  DailyLimitExceededError,
  getBillingMode,
  InsufficientBalanceError,
  insufficientBalanceDetails,
  prepareTaskBilling,
  requireGenerationCredit,
  requiresTaskBilling,
} from '@/lib/billing'
import { assertWorkspaceConcurrencyAllowed } from '@/lib/payments/entitlements'
import { ApiError } from '@/lib/api-errors'
import { getTaskFlowMeta } from '@/lib/llm-observe/stage-pipeline'
import type { Locale } from '@/i18n/routing'
import { attachTaskToRun, createRun, findReusableActiveRun } from '@/lib/run-runtime/service'
import { isAiTaskType, workflowTypeFromTaskType } from '@/lib/run-runtime/workflow'
import { invalidateDownstreamWorkflowStagesForTask } from '@/lib/workspace/workflow-stage-state-store'
import { assertAdmission } from '@/lib/system/maintenance'
import * as requestContext from '@/lib/account/request-context'

function readOptionalContextFn<T>(key: string): T | undefined {
  try {
    const candidate = (requestContext as unknown as Record<string, unknown>)[key]
    return typeof candidate === 'function' ? (candidate as T) : undefined
  } catch {
    return undefined
  }
}

const RUN_CENTRIC_TASK_TYPES = new Set<TaskType>([
  TASK_TYPE.STORY_TO_SCRIPT_RUN,
  TASK_TYPE.SCRIPT_TO_STORYBOARD_RUN,
])

function isRunCentricTaskType(type: TaskType): boolean {
  return RUN_CENTRIC_TASK_TYPES.has(type)
}

export function toObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

function resolveRunIdFromPayload(payload: unknown): string | null {
  const obj = toObject(payload)
  const runId = typeof obj.runId === 'string' ? obj.runId.trim() : ''
  if (runId) return runId
  const meta = toObject(obj.meta)
  const runIdFromMeta = typeof meta.runId === 'string' ? meta.runId.trim() : ''
  return runIdFromMeta || null
}

export function isActiveTaskStatus(status: string | null | undefined) {
  return status === TASK_STATUS.QUEUED || status === TASK_STATUS.PROCESSING
}

export function shouldAttachNewTaskToReusableRun(reusableRunTaskStatus: string | null | undefined) {
  return !isActiveTaskStatus(reusableRunTaskStatus)
}

export function normalizeTaskPayload(type: TaskType, payload?: Record<string, unknown> | null) {
  const nextPayload = {
    ...(payload || {}),
  }
  const flowMeta = getTaskFlowMeta(type)
  const payloadMeta = toObject(nextPayload.meta)
  const flowId =
    typeof nextPayload.flowId === 'string' && nextPayload.flowId.trim()
      ? nextPayload.flowId.trim()
      : flowMeta.flowId
  const flowStageTitle =
    typeof nextPayload.flowStageTitle === 'string' && nextPayload.flowStageTitle.trim()
      ? nextPayload.flowStageTitle.trim()
      : flowMeta.flowStageTitle
  const flowStageIndex =
    typeof nextPayload.flowStageIndex === 'number' && Number.isFinite(nextPayload.flowStageIndex)
      ? Math.max(1, Math.floor(nextPayload.flowStageIndex))
      : flowMeta.flowStageIndex
  const flowStageTotal =
    typeof nextPayload.flowStageTotal === 'number' && Number.isFinite(nextPayload.flowStageTotal)
      ? Math.max(flowStageIndex, Math.floor(nextPayload.flowStageTotal))
      : Math.max(flowStageIndex, flowMeta.flowStageTotal)

  return {
    ...nextPayload,
    flowId,
    flowStageIndex,
    flowStageTotal,
    flowStageTitle,
    meta: {
      ...payloadMeta,
      flowId:
        typeof payloadMeta.flowId === 'string' && payloadMeta.flowId.trim()
          ? payloadMeta.flowId.trim()
          : flowId,
      flowStageIndex:
        typeof payloadMeta.flowStageIndex === 'number' && Number.isFinite(payloadMeta.flowStageIndex)
          ? Math.max(1, Math.floor(payloadMeta.flowStageIndex))
          : flowStageIndex,
      flowStageTotal:
        typeof payloadMeta.flowStageTotal === 'number' && Number.isFinite(payloadMeta.flowStageTotal)
          ? Math.max(1, Math.floor(payloadMeta.flowStageTotal))
          : flowStageTotal,
      flowStageTitle:
        typeof payloadMeta.flowStageTitle === 'string' && payloadMeta.flowStageTitle.trim()
          ? payloadMeta.flowStageTitle.trim()
          : flowStageTitle,
    },
  }
}

export async function submitTask(params: {
  userId: string
  locale: Locale
  projectId: string
  episodeId?: string | null
  type: TaskType
  targetType: string
  targetId: string
  payload?: Record<string, unknown> | null
  dedupeKey?: string | null
  priority?: number
  maxAttempts?: number
  billingInfo?: TaskBillingInfo | null
  requestId?: string | null
}) {
  await assertAdmission(params.billingInfo?.billable ? params.billingInfo.apiType : params.type)
  const logger = createScopedLogger({
    module: 'task.submitter',
    action: 'task.submit',
    requestId: params.requestId || undefined,
    projectId: params.projectId,
    userId: params.userId,
  })

  const getActorCtx = readOptionalContextFn<typeof requestContext.getAccountActorContext>('getAccountActorContext')
  const sanitizeActorFields = readOptionalContextFn<typeof requestContext.sanitizeTaskPayloadActorFields>('sanitizeTaskPayloadActorFields')
  const resolveActorId = readOptionalContextFn<typeof requestContext.resolveTaskActorId>('resolveTaskActorId')
  const withQuotaCtx = readOptionalContextFn<typeof requestContext.withTaskQuotaContext>('withTaskQuotaContext')

  const actorContext = getActorCtx ? getActorCtx() : undefined
  const hasActorContext = Boolean(actorContext)
  const rawNormalizedPayloadBase = normalizeTaskPayload(params.type, params.payload || null)
  const normalizedPayloadBase = sanitizeActorFields
    ? sanitizeActorFields(params.userId, rawNormalizedPayloadBase, hasActorContext)
    : rawNormalizedPayloadBase
  const normalizedPayloadMeta = toObject(normalizedPayloadBase.meta)
  const trustedMeta: Record<string, unknown> = {
    ...requestContext.buildTrustedTaskQuotaMeta(params.userId, normalizedPayloadMeta),
    locale: params.locale,
  }
  if (!hasActorContext && resolveActorId) {
    const internalActorId = resolveActorId(params.userId, normalizedPayloadBase)
    if (internalActorId !== params.userId) {
      trustedMeta.quotaUserId = internalActorId
    }
  }
  const normalizedPayload = {
    ...normalizedPayloadBase,
    meta: trustedMeta,
  }
  const runWithEffectiveQuotaContext = <T>(fn: () => Promise<T>): Promise<T> => {
    if (
      !hasActorContext
      && typeof trustedMeta.quotaUserId === 'string'
      && trustedMeta.quotaUserId !== params.userId
      && withQuotaCtx
    ) {
      return withQuotaCtx(params.userId, normalizedPayload, fn)
    }
    return fn()
  }
  const computedBillingInfo = buildDefaultTaskBillingInfo(params.type, normalizedPayload)
  const resolvedBillingInfo = computedBillingInfo || params.billingInfo || null
  const runCentricTask = isRunCentricTaskType(params.type)
  const workflowType = workflowTypeFromTaskType(params.type)
  const reusableRun = runCentricTask
    ? await findReusableActiveRun({
        userId: params.userId,
        projectId: params.projectId,
        workflowType,
        targetType: params.targetType,
        targetId: params.targetId,
      })
    : null
  const reusableRunTask = reusableRun?.taskId
    ? await getTaskById(reusableRun.taskId)
    : null

  if (runCentricTask && reusableRun && reusableRunTask && isActiveTaskStatus(reusableRunTask.status)) {
      return {
        success: true,
        async: true,
        taskId: reusableRunTask.id,
        runId: reusableRun.id,
        status: reusableRunTask.status,
        deduped: true as const,
      }
  }

  if (
    params.type !== TASK_TYPE.WORKFLOW_STAGE_RUN
    && params.type !== TASK_TYPE.EXPORT_DELIVERY
    && params.type !== TASK_TYPE.STORY_RELEASE_BUILD
    && params.type !== TASK_TYPE.WORKFLOW_EXPORT
  ) {
    await assertWorkspaceConcurrencyAllowed(params.userId)
  }

  const { task, deduped } = await createTask({
    userId: params.userId,
    projectId: params.projectId,
    episodeId: params.episodeId || null,
    type: params.type,
    targetType: params.targetType,
    targetId: params.targetId,
    payload: normalizedPayload,
    dedupeKey: runCentricTask ? null : (params.dedupeKey || null),
    priority: params.priority,
    maxAttempts: params.maxAttempts,
    billingInfo: resolvedBillingInfo || null,
  })

  // A single server-side gate covers every newly created generation task,
  // including task types that do not yet have a price adapter. Persist the
  // rejected task first so the UI can explain why nothing started, but stop
  // before creating a run, reserving funds, enqueueing, or contacting a
  // provider. Reusing an already-active task does not start another service.
  if (
    !deduped
    && params.type !== TASK_TYPE.EXPORT_DELIVERY
    && params.type !== TASK_TYPE.STORY_RELEASE_BUILD
    && params.type !== TASK_TYPE.WORKFLOW_EXPORT
  ) {
    try {
      await runWithEffectiveQuotaContext(() => requireGenerationCredit(params.userId))
    } catch (error) {
      if (error instanceof ApiError && (error.code === 'INSUFFICIENT_BALANCE' || error.code === 'DAILY_LIMIT_EXCEEDED')) {
        await markTaskFailed(task.id, error.code, error.message)
      }
      throw error
    }
  }

  const reusableRunId = reusableRun && shouldAttachNewTaskToReusableRun(reusableRunTask?.status)
    ? (reusableRun?.id || null)
    : null
  let runId = reusableRunId || resolveRunIdFromPayload(task.payload)
  if (!deduped && reusableRunId && runId) {
    const payloadWithRunId = {
      ...normalizedPayload,
      runId,
      meta: {
        ...toObject(normalizedPayload.meta),
        runId,
      },
    }
    await updateTaskPayload(task.id, payloadWithRunId)
    await attachTaskToRun(runId, task.id)
  } else if (!deduped && isAiTaskType(params.type) && !runId) {
    const run = await createRun({
      userId: params.userId,
      projectId: params.projectId,
      episodeId: params.episodeId || null,
      workflowType,
      taskType: params.type,
      taskId: task.id,
      targetType: params.targetType,
      targetId: params.targetId,
      input: normalizedPayload,
    })
    runId = run.id
    const payloadWithRunId = {
      ...normalizedPayload,
      runId,
      meta: {
        ...toObject(normalizedPayload.meta),
        runId,
      },
    }
    await updateTaskPayload(task.id, payloadWithRunId)
    await attachTaskToRun(run.id, task.id)
  }

  let preparedBillingInfo = (task.billingInfo || resolvedBillingInfo || null) as TaskBillingInfo | null
  if (!deduped && requiresTaskBilling(params.type, normalizedPayload) && preparedBillingInfo?.billable !== true) {
    const billingMode = await getBillingMode()
    if (billingMode === 'ENFORCE') {
      await markTaskFailed(task.id, 'INVALID_PARAMS', `missing server-generated billingInfo for billable task type: ${params.type}`)
      throw new ApiError('INVALID_PARAMS', {
        message: `missing server-generated billingInfo for billable task type: ${params.type}`,
      })
    }
    logger.warn({
      action: 'task.submit.billing_info_missing_non_enforce',
      message: `missing billingInfo ignored in ${billingMode} mode`,
      taskId: task.id,
      details: {
        type: params.type,
        billingMode,
      },
    })
  }

  if (!deduped && preparedBillingInfo) {
    try {
      preparedBillingInfo = (await runWithEffectiveQuotaContext(() => prepareTaskBilling({
        id: task.id,
        userId: params.userId,
        projectId: params.projectId,
        billingInfo: preparedBillingInfo,
      }))) as TaskBillingInfo | null
      if (preparedBillingInfo) {
        await updateTaskBillingInfo(task.id, preparedBillingInfo)
      }
    } catch (error) {
      if (error instanceof InsufficientBalanceError) {
        await markTaskFailed(task.id, 'INSUFFICIENT_BALANCE', error.message)
        throw new ApiError('INSUFFICIENT_BALANCE', {
          message: error.message,
          ...insufficientBalanceDetails(error.required, error.available),
        })
      }
      if (error instanceof DailyLimitExceededError) {
        await markTaskFailed(task.id, 'DAILY_LIMIT_EXCEEDED', error.message)
        throw new ApiError('DAILY_LIMIT_EXCEEDED', {
          message: error.message,
          limitPoints: error.limitPoints,
          usedPoints: error.usedPoints,
          requestedPoints: error.requestedPoints,
          resetsAt: error.windowEnd,
        })
      }
      await markTaskFailed(task.id, 'INTERNAL_ERROR', error instanceof Error ? error.message : String(error))
      throw error
    }
  }

  if (!deduped) {
    const payloadForEvent = runId
      ? {
          ...normalizedPayload,
          runId,
          meta: {
            ...toObject(normalizedPayload.meta),
            runId,
          },
        }
      : normalizedPayload
    await publishTaskEvent({
      taskId: task.id,
      projectId: params.projectId,
      userId: params.userId,
      type: TASK_EVENT_TYPE.CREATED,
      taskType: params.type,
      targetType: params.targetType,
      targetId: params.targetId,
      episodeId: params.episodeId || null,
      payload: {
        ...payloadForEvent,
        billing: preparedBillingInfo || null,
        trace: {
          requestId: params.requestId || null,
        },
      },
    })
  }
  logger.info({
    action: 'task.submit.created',
    message: 'task created',
    taskId: task.id,
    details: {
      type: params.type,
      targetType: params.targetType,
      targetId: params.targetId,
    },
  })

  if (!deduped) {
    try {
      await addTaskJob({
        taskId: task.id,
        type: params.type,
        locale: params.locale,
        projectId: params.projectId,
        episodeId: params.episodeId || null,
        targetType: params.targetType,
        targetId: params.targetId,
        payload: runId
          ? {
              ...normalizedPayload,
              runId,
              meta: {
                ...toObject(normalizedPayload.meta),
                runId,
              },
            }
          : normalizedPayload,
        billingInfo: preparedBillingInfo || null,
        userId: params.userId,
        trace: {
          requestId: params.requestId || null,
        },
      }, {
        priority: typeof task.priority === 'number' ? task.priority : 0,
        attempts: typeof task.maxAttempts === 'number' ? task.maxAttempts : undefined,
      })
      await markTaskEnqueued(task.id)
      try {
        const invalidation = await invalidateDownstreamWorkflowStagesForTask({
          userId: params.userId,
          projectId: params.projectId,
          episodeId: params.episodeId || null,
          taskId: task.id,
          taskType: params.type,
        })
        if (invalidation.staleStages.length > 0) {
          logger.info({
            action: 'task.submit.downstream_invalidated',
            message: 'downstream workflow stages invalidated',
            taskId: task.id,
            details: invalidation,
          })
        }
      } catch (error) {
        logger.warn({
          action: 'task.submit.downstream_invalidation_failed',
          message: error instanceof Error ? error.message : String(error),
          taskId: task.id,
        })
      }
      logger.info({
        action: 'task.submit.enqueued',
        message: 'task enqueued',
        taskId: task.id,
      })
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      await markTaskEnqueueFailed(task.id, message || 'queue.add failed')
      const rollbackResult = await rollbackTaskBillingForTask({
        taskId: task.id,
        billingInfo: preparedBillingInfo,
      })
      const compensationFailed = rollbackResult.attempted && !rollbackResult.rolledBack
      const failedCode = compensationFailed ? 'BILLING_COMPENSATION_FAILED' : 'ENQUEUE_FAILED'
      const failedMessage = compensationFailed
        ? `${message || 'queue add failed'}; billing rollback failed`
        : (message || 'queue add failed')
      await markTaskFailed(task.id, failedCode, failedMessage)
      await publishTaskEvent({
        taskId: task.id,
        projectId: params.projectId,
        userId: params.userId,
        type: TASK_EVENT_TYPE.FAILED,
        taskType: params.type,
        targetType: params.targetType,
        targetId: params.targetId,
        episodeId: params.episodeId || null,
        payload: {
          stage: 'enqueue_failed',
          stageLabel: 'progress.stage.enqueueFailed',
          message: failedMessage,
          compensationFailed,
          errorCode: failedCode,
        },
        persist: false,
      })
      logger.error({
        action: 'task.submit.enqueue_failed',
        message: failedMessage,
        taskId: task.id,
        errorCode: compensationFailed ? 'INTERNAL_ERROR' : 'EXTERNAL_ERROR',
        retryable: false,
        details: {
          compensationFailed,
        },
        error:
          error instanceof Error
            ? {
                name: error.name,
                message: error.message,
                stack: error.stack,
              }
              : {
                message: String(error),
              },
      })
      throw new ApiError(compensationFailed ? 'INTERNAL_ERROR' : 'EXTERNAL_ERROR', {
        message: failedMessage,
        taskId: task.id,
      })
    }
  }

  return {
    success: true,
    async: true,
    taskId: task.id,
    runId,
    status: task.status,
    deduped,
  }
}
