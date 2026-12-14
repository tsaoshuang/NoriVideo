import { UnrecoverableError, type Job } from 'bullmq'
import { prisma } from '@/lib/prisma'
import { createScopedLogger } from '@/lib/logging/core'
import { withLogContext } from '@/lib/logging/context'
import type { LLMStreamChunk } from '@/lib/llm-observe/types'
import { TaskTerminatedError } from '@/lib/task/errors'
import { promptContextStorage } from '@/lib/prompt-i18n/prompt-context'
import { loadUserPromptOverrides } from '@/lib/prompt-i18n/user-overrides'
import {
  rollbackTaskBillingForTask,
  touchTaskHeartbeat,
  tryMarkTaskCompleted,
  tryMarkTaskFailed,
  tryMarkTaskProcessing,
  tryUpdateTaskProgress,
  updateTaskBillingInfo,
} from '@/lib/task/service'
import { publishTaskEvent, publishTaskStreamEvent } from '@/lib/task/publisher'
import { TASK_EVENT_TYPE, TASK_SSE_EVENT_TYPE, TASK_STATUS, TASK_TYPE, type SSEEvent, type TaskBillingInfo, type TaskJobData } from '@/lib/task/types'
import { buildTaskProgressMessage, getTaskStageLabel } from '@/lib/task/progress-message'
import { normalizeAnyError } from '@/lib/errors/normalize'
import { rollbackTaskBilling, settleTaskBilling } from '@/lib/billing'
import { withTextUsageCollection } from '@/lib/billing/runtime-usage'
import { onProjectNameAvailable } from '@/lib/logging/file-writer'
import type { NormalizedError } from '@/lib/errors/types'
import { mapTaskSSEEventToRunEvents } from '@/lib/run-runtime/task-bridge'
import { publishRunEvent } from '@/lib/run-runtime/publisher'
import { RUN_EVENT_TYPE } from '@/lib/run-runtime/types'
import { recordServiceUsage } from '@/lib/platform-services/usage'
import { parseModelKeyStrict } from '@/lib/model-config-contract'
import { resolveRuntimeModelKey } from '@/lib/nori-model-catalog'
import { resolveExecutedModelKeyFromExternalId } from '@/lib/async-poll'
import * as requestContext from '@/lib/account/request-context'

function toObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

function readStringField(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key]
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

function readPositiveIntField(payload: Record<string, unknown>, key: string): number | null {
  const value = payload[key]
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value)
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number.parseInt(value, 10)
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed
    }
  }
  return null
}

function firstPositiveNumber(values: unknown[]): number {
  for (const value of values) {
    const numeric = typeof value === 'number' ? value : Number(value)
    if (Number.isFinite(numeric) && numeric > 0) return numeric
  }
  return 0
}

function completedVideoDurationSeconds(data: TaskJobData, result: unknown): number {
  const payload = toObject(data.payload)
  const generationOptions = toObject(payload.generationOptions)
  const completed = toObject(result)
  return firstPositiveNumber([
    completed.durationSeconds,
    completed.duration,
    payload.durationSeconds,
    payload.duration,
    generationOptions.durationSeconds,
    generationOptions.duration,
  ])
}

function completedVoiceDurationSeconds(data: TaskJobData, result: unknown, billedQuantity: number): number {
  const payload = toObject(data.payload)
  const completed = toObject(result)
  return firstPositiveNumber([
    completed.actualDurationSeconds,
    completed.actualSeconds,
    completed.durationSeconds,
    completed.duration,
    payload.maxSeconds,
    payload.durationSeconds,
    payload.duration,
    billedQuantity,
  ])
}

function extractFlowFields(jobData: TaskJobData): Record<string, unknown> {
  const payload = toObject(jobData.payload)
  const flowId = readStringField(payload, 'flowId')
  const flowStageTitle = readStringField(payload, 'flowStageTitle')
  const flowStageIndex = readPositiveIntField(payload, 'flowStageIndex')
  const flowStageTotal = readPositiveIntField(payload, 'flowStageTotal')
  const payloadMeta = toObject(payload.meta)
  const runId = readStringField(payload, 'runId') || readStringField(payloadMeta, 'runId')

  return {
    ...(flowId ? { flowId } : {}),
    ...(flowStageTitle ? { flowStageTitle } : {}),
    ...(flowStageIndex ? { flowStageIndex } : {}),
    ...(flowStageTotal ? { flowStageTotal } : {}),
    ...(runId ? { runId } : {}),
  }
}

function withFlowFields(jobData: TaskJobData, payload?: Record<string, unknown> | null): Record<string, unknown> {
  const base = { ...(payload || {}) }
  const flowFields = extractFlowFields(jobData)
  for (const [key, value] of Object.entries(flowFields)) {
    if (base[key] === undefined || base[key] === null || base[key] === '') {
      base[key] = value
    }
  }
  return base
}

function resolveRunId(jobData: TaskJobData): string | null {
  const flowFields = extractFlowFields(jobData)
  const runId = flowFields.runId
  return typeof runId === 'string' && runId.trim() ? runId.trim() : null
}

function buildWorkerLogger(data: TaskJobData, queueName: string) {
  return createScopedLogger({
    module: `worker.${queueName}`,
    requestId: data.trace?.requestId || undefined,
    taskId: data.taskId,
    projectId: data.projectId,
    userId: data.userId,
  })
}

const RUN_STREAM_REPLAY_PERSIST_TYPES = new Set<string>([
  TASK_TYPE.STORY_TO_SCRIPT_RUN,
  TASK_TYPE.SCRIPT_TO_STORYBOARD_RUN,
])

const DIRECT_RUN_EVENT_TASK_TYPES = new Set<string>([
  TASK_TYPE.STORY_TO_SCRIPT_RUN,
  TASK_TYPE.SCRIPT_TO_STORYBOARD_RUN,
])

function shouldPersistRunStreamReplay(taskType: string): boolean {
  return RUN_STREAM_REPLAY_PERSIST_TYPES.has(taskType)
}

function shouldDirectPublishRunEvents(taskType: string): boolean {
  return DIRECT_RUN_EVENT_TASK_TYPES.has(taskType)
}

async function publishMirroredRunEvents(params: {
  taskId: string
  projectId: string
  userId: string
  taskType: string
  targetType: string
  targetId: string
  episodeId?: string | null
  eventType: typeof TASK_SSE_EVENT_TYPE[keyof typeof TASK_SSE_EVENT_TYPE]
  payload?: Record<string, unknown> | null
}) {
  if (!shouldDirectPublishRunEvents(params.taskType)) return

  const message: SSEEvent = {
    id: `direct:${params.taskId}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`,
    type: params.eventType,
    taskId: params.taskId,
    projectId: params.projectId,
    userId: params.userId,
    ts: new Date().toISOString(),
    taskType: params.taskType,
    targetType: params.targetType,
    targetId: params.targetId,
    episodeId: params.episodeId || null,
    payload: (params.payload || null) as SSEEvent['payload'],
  }
  const runEvents = mapTaskSSEEventToRunEvents(message)
  for (const event of runEvents) {
    await publishRunEvent(event)
  }
}

async function publishLifecycleEvent(params: {
  taskId: string
  projectId: string
  userId: string
  type: typeof TASK_EVENT_TYPE[keyof typeof TASK_EVENT_TYPE]
  taskType: string
  targetType: string
  targetId: string
  episodeId?: string | null
  payload?: Record<string, unknown> | null
  persist?: boolean
}) {
  await publishTaskEvent({
    taskId: params.taskId,
    projectId: params.projectId,
    userId: params.userId,
    type: params.type,
    taskType: params.taskType,
    targetType: params.targetType,
    targetId: params.targetId,
    episodeId: params.episodeId || null,
    payload: params.payload,
    persist: params.persist,
  })

  await publishMirroredRunEvents({
    taskId: params.taskId,
    projectId: params.projectId,
    userId: params.userId,
    taskType: params.taskType,
    targetType: params.targetType,
    targetId: params.targetId,
    episodeId: params.episodeId || null,
    eventType: TASK_SSE_EVENT_TYPE.LIFECYCLE,
    payload: {
      ...params.payload,
      lifecycleType:
        params.type === TASK_EVENT_TYPE.PROGRESS
          ? TASK_EVENT_TYPE.PROCESSING
          : params.type,
    },
  })
}

async function publishStreamEvent(params: {
  taskId: string
  projectId: string
  userId: string
  taskType: string
  targetType: string
  targetId: string
  episodeId?: string | null
  payload?: Record<string, unknown> | null
  persist?: boolean
}) {
  await publishTaskStreamEvent({
    taskId: params.taskId,
    projectId: params.projectId,
    userId: params.userId,
    taskType: params.taskType,
    targetType: params.targetType,
    targetId: params.targetId,
    episodeId: params.episodeId || null,
    payload: params.payload,
    persist: params.persist,
  })

  await publishMirroredRunEvents({
    taskId: params.taskId,
    projectId: params.projectId,
    userId: params.userId,
    taskType: params.taskType,
    targetType: params.targetType,
    targetId: params.targetId,
    episodeId: params.episodeId || null,
    eventType: TASK_SSE_EVENT_TYPE.STREAM,
    payload: params.payload,
  })
}

function resolveQueueAttempts(job: Job<TaskJobData>): number {
  const attempts = (job.opts?.attempts ?? 1)
  const value = typeof attempts === 'number' && Number.isFinite(attempts) ? Math.floor(attempts) : 1
  return Math.max(1, value)
}

function resolveAttemptsMade(job: Job<TaskJobData>): number {
  const attemptsMade = job.attemptsMade
  const value = typeof attemptsMade === 'number' && Number.isFinite(attemptsMade) ? Math.floor(attemptsMade) : 0
  return Math.max(0, value)
}

function resolveNextBackoffMs(job: Job<TaskJobData>, failedAttempt: number): number | null {
  const backoff = job.opts?.backoff
  if (typeof backoff === 'number' && Number.isFinite(backoff) && backoff > 0) {
    return Math.floor(backoff)
  }
  if (!backoff || typeof backoff !== 'object') return null

  const backoffRecord = backoff as { type?: unknown; delay?: unknown }
  const baseDelay = typeof backoffRecord.delay === 'number' && Number.isFinite(backoffRecord.delay)
    ? Math.max(0, Math.floor(backoffRecord.delay))
    : 0
  if (baseDelay <= 0) return null

  const type = typeof backoffRecord.type === 'string' ? backoffRecord.type : 'fixed'
  if (type === 'exponential') {
    const exponent = Math.max(0, failedAttempt - 1)
    return baseDelay * Math.pow(2, exponent)
  }
  return baseDelay
}

function shouldRetryInQueue(params: {
  job: Job<TaskJobData>
  normalizedError: NormalizedError
}): {
  enabled: boolean
  failedAttempt: number
  maxAttempts: number
  nextBackoffMs: number | null
} {
  const maxAttempts = resolveQueueAttempts(params.job)
  const failedAttempt = resolveAttemptsMade(params.job) + 1
  const enabled = params.normalizedError.retryable && failedAttempt < maxAttempts
  return {
    enabled,
    failedAttempt,
    maxAttempts,
    nextBackoffMs: resolveNextBackoffMs(params.job, failedAttempt),
  }
}

function buildErrorCauseChain(input: unknown): Array<{ name: string; message: string }> {
  const chain: Array<{ name: string; message: string }> = []
  const seen = new Set<unknown>()
  let current: unknown = input

  for (let depth = 0; depth < 6; depth += 1) {
    if (!current || seen.has(current)) break
    seen.add(current)
    if (!(current instanceof Error)) {
      chain.push({ name: typeof current, message: String(current) })
      break
    }
    chain.push({
      name: current.name || 'Error',
      message: current.message || '',
    })
    const next = (current as Error & { cause?: unknown }).cause
    if (!next) break
    current = next
  }

  return chain
}

async function resolveProjectNameForLogging(projectId: string): Promise<void> {
  try {
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: { name: true },
    })
    if (project?.name) {
      onProjectNameAvailable(projectId, project.name)
    }
  } catch {
    // Swallow – log file routing failure should never crash the worker.
  }
}

function readOptionalResolveTaskActorId(): typeof requestContext.resolveTaskActorId | undefined {
  try {
    const candidate = (requestContext as unknown as Record<string, unknown>).resolveTaskActorId
    return typeof candidate === 'function' ? (candidate as typeof requestContext.resolveTaskActorId) : undefined
  } catch {
    return undefined
  }
}

function resolveTaskBillingActorId(data: TaskJobData): string {
  const resolveActorId = readOptionalResolveTaskActorId()
  if (resolveActorId) {
    return resolveActorId(data.userId, data.payload)
  }
  const payloadObj = toObject(data.payload)
  const metaObj = toObject(payloadObj.meta)
  return (
    readStringField(metaObj, 'quotaUserId')
    || readStringField(payloadObj, 'actorId')
    || readStringField(payloadObj, 'personalOwnerId')
    || data.userId
  )
}

export async function withTaskLifecycle(job: Job<TaskJobData>, handler: (job: Job<TaskJobData>) => Promise<Record<string, unknown> | void>) {
  const actorId = resolveTaskBillingActorId(job.data)
  return await withLogContext(
    {
      taskId: job.data.taskId,
      projectId: job.data.projectId,
      userId: actorId,
    },
    () => requestContext.withTaskQuotaContext(job.data.userId, job.data.payload, () => runTaskLifecycle(job, handler)),
  )
}

async function runTaskLifecycle(job: Job<TaskJobData>, handler: (job: Job<TaskJobData>) => Promise<Record<string, unknown> | void>) {
  const data = job.data
  const taskId = data.taskId
  const logger = buildWorkerLogger(data, job.queueName)
  const startedAt = Date.now()
  let billingInfo = (data.billingInfo || null) as TaskBillingInfo | null

  // Register project name for per-project log file routing
  void resolveProjectNameForLogging(data.projectId)

  let heartbeatInFlight = false
  const heartbeatTimer = setInterval(() => {
    if (heartbeatInFlight) return
    heartbeatInFlight = true
    void touchTaskHeartbeat(taskId)
      .catch((error: unknown) => {
        logger.warn({
          action: 'worker.heartbeat.failed',
          message: error instanceof Error ? error.message : 'task heartbeat failed',
        })
      })
      .finally(() => {
        heartbeatInFlight = false
      })
  }, 10_000)

  try {
    logger.info({
      action: 'worker.start',
      message: 'worker started',
      details: {
        queue: job.queueName,
        taskType: data.type,
        targetType: data.targetType,
        targetId: data.targetId,
        episodeId: data.episodeId || null,
      },
    })
    const markedProcessing = await tryMarkTaskProcessing(taskId)
    if (!markedProcessing) {
      const currentTask = typeof prisma.task?.findUnique === 'function'
        ? await prisma.task.findUnique({ where: { id: taskId }, select: { status: true } }).catch(() => null)
        : null
      if (currentTask?.status !== TASK_STATUS.COMPLETED) {
        const rollbackResult = await rollbackTaskBillingForTask({
          taskId,
        })
        if (rollbackResult.billingInfo) {
          billingInfo = rollbackResult.billingInfo
        }
        if (rollbackResult.attempted && !rollbackResult.rolledBack) {
          logger.error({
            action: 'worker.skip.terminated.rollback_failed',
            message: 'task is terminal and billing rollback failed',
            errorCode: 'BILLING_COMPENSATION_FAILED',
          })
        }
      }
      logger.info({
        action: 'worker.skip.terminated',
        message: 'task is not active, skip worker execution',
      })
      return
    }
    const processingPayload = withFlowFields(data, {
      queue: job.queueName,
      stage: 'received',
      stageLabel: getTaskStageLabel('received'),
      displayMode: 'loading',
      trace: {
        requestId: data.trace?.requestId || null,
      },
    })
    if (shouldDirectPublishRunEvents(data.type)) {
      const runId = resolveRunId(data)
      if (runId) {
        await publishRunEvent({
          runId,
          projectId: data.projectId,
          userId: data.userId,
          eventType: RUN_EVENT_TYPE.RUN_START,
          payload: {
            ...processingPayload,
            message: buildTaskProgressMessage({
              eventType: TASK_EVENT_TYPE.PROCESSING,
              taskType: data.type,
              payload: processingPayload,
            }),
          },
        })
      }
    }
    await publishLifecycleEvent({
      taskId,
      projectId: data.projectId,
      userId: data.userId,
      type: TASK_EVENT_TYPE.PROCESSING,
      taskType: data.type,
      targetType: data.targetType,
      targetId: data.targetId,
      episodeId: data.episodeId || null,
      payload: {
        ...processingPayload,
        message: buildTaskProgressMessage({
          eventType: TASK_EVENT_TYPE.PROCESSING,
          taskType: data.type,
          payload: processingPayload,
        }),
      },
    })

    const { result, textUsage } = await withTextUsageCollection(async () => {
      const overrides = await loadUserPromptOverrides(data.userId)
      return promptContextStorage.run(
        { userId: data.userId, overrides },
        () => handler(job),
      )
    })
    // Atomically claim COMPLETED before settling billing so a concurrent
    // cancelTask/reconcile/dismiss cannot race and leave a CANCELED/FAILED task charged.
    const markedCompleted = await tryMarkTaskCompleted(taskId, result || null)
    if (!markedCompleted) {
      logger.info({
        action: 'worker.skip.completed',
        message: 'task already terminal, skip billing settlement and completed event',
        durationMs: Date.now() - startedAt,
      })
      return
    }
    if (billingInfo?.billable) {
      try {
        billingInfo = (await settleTaskBilling({
          id: taskId,
          projectId: data.projectId,
          episodeId: data.episodeId || null,
          userId: data.userId,
          billingInfo,
        }, {
          result: (result || undefined) as Record<string, unknown> | void,
          textUsage,
          deferRollbackOnConfirmFailure: true,
        })) as TaskBillingInfo
        await updateTaskBillingInfo(taskId, billingInfo)
      } catch (settleErr) {
        logger.error({
          action: 'worker.billing.settle_after_complete_failed',
          message: settleErr instanceof Error ? settleErr.message : String(settleErr),
          durationMs: Date.now() - startedAt,
          details: {
            taskId,
            freezeId: billingInfo.billable ? (billingInfo.freezeId ?? null) : null,
          },
        })
        // BILL-010: Persist settle failure status on billingInfo instead of leaving it silently stuck as 'frozen'
        if (billingInfo?.billable) {
          billingInfo = {
            ...billingInfo,
            status: 'failed',
            metadata: {
              ...(billingInfo.metadata || {}),
              settleError: settleErr instanceof Error ? settleErr.message : String(settleErr),
              settleFailedAt: new Date().toISOString(),
              ...(result && typeof result === 'object' ? { pendingSettleResult: result } : {}),
              ...(Array.isArray(textUsage) && textUsage.length > 0 ? { pendingSettleTextUsage: textUsage } : {}),
            },
          }
          await updateTaskBillingInfo(taskId, billingInfo).catch(() => undefined)
        }
      }
    }
    try {
      const resultObj = toObject(result)
      const actualVideoTokens = Number(resultObj.actualVideoTokens)
      if (
        resultObj.skippedBilling !== true
        && billingInfo?.billable
        && (billingInfo.apiType === 'video' || billingInfo.apiType === 'voice')
      ) {
        // 记账必须钉住提交时实际执行的服务商：任务运行期间管理员可能切换视频路由
        const pinnedExternalId = (await prisma.task.findUnique({ where: { id: taskId }, select: { externalId: true } }))?.externalId ?? null
        const pinnedModel = resolveExecutedModelKeyFromExternalId(pinnedExternalId)
        const runtimeModel = pinnedModel || resolveRuntimeModelKey(billingInfo.model) || billingInfo.model
        const parsedModel = parseModelKeyStrict(runtimeModel)
        if (billingInfo.apiType === 'video') {
          const durationSeconds = firstPositiveNumber([completedVideoDurationSeconds(data, result), billingInfo.metadata?.duration])
          const tokenCount = Number.isFinite(actualVideoTokens) && actualVideoTokens > 0
            ? Math.floor(actualVideoTokens)
            : 0
          const rawInputVideoSeconds = typeof resultObj.inputVideoSeconds === 'number' && Number.isFinite(resultObj.inputVideoSeconds) && resultObj.inputVideoSeconds >= 0
            ? resultObj.inputVideoSeconds
            : undefined
          const payloadObj = toObject(data.payload)
          const isBatchWorkflowVideo = data.type === TASK_TYPE.TOOLBOX_VIDEO && (
            billingInfo.metadata?.billingOrigin === 'batch-workflow'
            || billingInfo.metadata?.workflowSource === 'batch_workflow'
            || payloadObj.billingOrigin === 'batch-workflow'
            || payloadObj.workflowSource === 'batch_workflow'
            || typeof payloadObj.batchRunId === 'string'
          )
          const videoOperationPrefix = isBatchWorkflowVideo ? 'workflow_video' : data.type
          const billingActorId = resolveTaskBillingActorId(data)
          await recordServiceUsage({
            provider: parsedModel?.provider || 'unknown',
            modelKey: parsedModel?.modelKey || runtimeModel,
            serviceType: 'video',
            operation: `${videoOperationPrefix}:${billingInfo.metadata?.containsVideoInput === true ? 'video-input' : 'no-video-input'}`,
            userId: billingActorId,
            projectId: data.projectId,
            outputTokens: tokenCount,
            units: durationSeconds,
            metadata: {
              ...(billingInfo.model && billingInfo.model !== (parsedModel?.modelKey || runtimeModel)
                ? { businessModelKey: billingInfo.model }
                : {}),
              ...billingInfo.metadata,
              ...(isBatchWorkflowVideo ? { billingOrigin: 'batch-workflow', workflowSource: 'batch_workflow' } : {}),
              taskId,
              duration: durationSeconds || billingInfo.metadata?.duration,
              ...(rawInputVideoSeconds !== undefined ? { inputVideoSeconds: rawInputVideoSeconds } : {}),
              ...(typeof resultObj.resolution === 'string' ? { resolution: resultObj.resolution } : {}),
              ...(typeof resultObj.generateAudio === 'boolean' ? { generateAudio: resultObj.generateAudio } : {}),
            },
            latencyMs: Date.now() - startedAt,
          })
        } else {
          await recordServiceUsage({
            provider: parsedModel?.provider || 'unknown',
            modelKey: parsedModel?.modelKey || runtimeModel,
            serviceType: 'audio',
            operation: data.type,
            userId: resolveTaskBillingActorId(data),
            projectId: data.projectId,
            units: completedVoiceDurationSeconds(data, result, billingInfo.quantity),
            metadata: {
              ...(billingInfo.model && billingInfo.model !== (parsedModel?.modelKey || runtimeModel)
                ? { businessModelKey: billingInfo.model }
                : {}),
              ...(billingInfo.metadata || {}),
              taskId,
            },
            latencyMs: Date.now() - startedAt,
          })
        }
      }
    } catch (usageError) {
      logger.warn({
        action: 'worker.completed.usage_record_failed',
        message: 'failed to record service usage after task completion',
        error: usageError instanceof Error ? usageError.message : String(usageError),
      })
    }
    logger.info({
      action: 'worker.completed',
      message: 'worker completed',
      durationMs: Date.now() - startedAt,
      details: result || null,
    })
    const completedPayload = withFlowFields(data, {
      ...(result || {}),
      displayMode: 'loading',
      trace: {
        requestId: data.trace?.requestId || null,
      },
    })
    try {
      await publishLifecycleEvent({
        taskId,
        projectId: data.projectId,
        userId: data.userId,
        type: TASK_EVENT_TYPE.COMPLETED,
        taskType: data.type,
        targetType: data.targetType,
        targetId: data.targetId,
        episodeId: data.episodeId || null,
        payload: {
          ...completedPayload,
          message: buildTaskProgressMessage({
            eventType: TASK_EVENT_TYPE.COMPLETED,
            taskType: data.type,
            payload: completedPayload,
          }),
        },
      })
    } catch (publishError) {
      logger.warn({
        action: 'worker.completed.publish_failed',
        message: 'failed to publish completed lifecycle event after task completion',
        error: publishError instanceof Error ? publishError.message : String(publishError),
      })
    }
  } catch (error: unknown) {
    if (error instanceof TaskTerminatedError) {
      if (billingInfo?.billable) {
        billingInfo = (await rollbackTaskBilling({
          id: taskId,
          billingInfo,
        })) as TaskBillingInfo
        await updateTaskBillingInfo(taskId, billingInfo)
      }
      logger.info({
        action: 'worker.terminated',
        message: error.message,
        durationMs: Date.now() - startedAt,
      })
      throw new UnrecoverableError(`Task terminated: ${error.message}`)
    }

    const normalizedError = normalizeAnyError(error, { context: 'worker' })
    const retryDecision = shouldRetryInQueue({
      job,
      normalizedError,
    })
    const errorCauseChain = buildErrorCauseChain(error)
    const workerFailureLog = {
      action: 'worker.failed',
      message: normalizedError.message,
      errorCode: normalizedError.code,
      retryable: normalizedError.retryable,
      provider: normalizedError.provider || undefined,
      durationMs: Date.now() - startedAt,
      details: {
        queue: job.queueName,
        taskType: data.type,
        targetType: data.targetType,
        targetId: data.targetId,
      },
      error:
        error instanceof Error
          ? {
            name: error.name,
            message: error.message,
            stack: error.stack,
            code: normalizedError.code,
            retryable: normalizedError.retryable,
            causeChain: errorCauseChain,
          }
          : {
            message: String(error),
            code: normalizedError.code,
            retryable: normalizedError.retryable,
            causeChain: errorCauseChain,
          },
    }
    if (retryDecision.enabled) {
      logger.error({
        ...workerFailureLog,
        action: 'worker.failed.retryable',
        message: `retryable failure: ${normalizedError.message}`,
      })
    } else {
      logger.error(workerFailureLog)
    }
    if (retryDecision.enabled) {
      logger.error({
        action: 'worker.retry.scheduled',
        message: 'retryable worker error, queue retry scheduled',
        errorCode: normalizedError.code,
        retryable: normalizedError.retryable,
        durationMs: Date.now() - startedAt,
        details: {
          queue: job.queueName,
          taskType: data.type,
          targetType: data.targetType,
          targetId: data.targetId,
          failedAttempt: retryDecision.failedAttempt,
          maxAttempts: retryDecision.maxAttempts,
          nextBackoffMs: retryDecision.nextBackoffMs,
        },
      })

      const retryPayload = withFlowFields(data, {
        stage: 'retrying',
        stageLabel: 'progress.runtime.stage.retrying',
        displayMode: 'detail',
        error: normalizedError,
        retry: {
          failedAttempt: retryDecision.failedAttempt,
          maxAttempts: retryDecision.maxAttempts,
          nextBackoffMs: retryDecision.nextBackoffMs,
        },
        trace: {
          requestId: data.trace?.requestId || null,
        },
      })

      try {
        await publishLifecycleEvent({
          taskId,
          projectId: data.projectId,
          userId: data.userId,
          type: TASK_EVENT_TYPE.PROGRESS,
          taskType: data.type,
          targetType: data.targetType,
          targetId: data.targetId,
          episodeId: data.episodeId || null,
          payload: {
            ...retryPayload,
            message: `Retry scheduled (${retryDecision.failedAttempt}/${retryDecision.maxAttempts}): ${normalizedError.message}`,
          },
          persist: false,
        })
      } catch (publishError) {
        logger.warn({
          action: 'worker.retry.progress_publish_failed',
          message: 'failed to publish retry progress event',
          details: {
            queue: job.queueName,
            taskType: data.type,
            taskId,
          },
          error: publishError instanceof Error ? publishError.message : String(publishError),
        })
      }

      if (typeof prisma.task?.updateMany === 'function') {
        await prisma.task.updateMany({
          where: { id: taskId, status: TASK_STATUS.PROCESSING },
          data: {
            heartbeatAt: new Date(Date.now() + Math.max(0, retryDecision.nextBackoffMs || 0)),
          },
        }).catch(() => {})
      }

      throw (error instanceof Error ? error : new Error(normalizedError.message || 'Task failed'))
    }

    const markedFailed = await tryMarkTaskFailed(taskId, normalizedError.code, normalizedError.message)
    if (!markedFailed) {
      logger.info({
        action: 'worker.skip.failed',
        message: 'task already terminal, skip failed event',
        durationMs: Date.now() - startedAt,
      })
      throw new UnrecoverableError('task already terminal')
    }
    if (billingInfo?.billable) {
      billingInfo = (await rollbackTaskBilling({
        id: taskId,
        billingInfo,
      })) as TaskBillingInfo
      await updateTaskBillingInfo(taskId, billingInfo)
    }
    const failedPayload = withFlowFields(data, {
      error: normalizedError,
      displayMode: 'loading',
      trace: {
        requestId: data.trace?.requestId || null,
      },
    }) as Record<string, unknown>
    if (process.env.NODE_ENV !== 'production' && error instanceof Error && typeof error.stack === 'string') {
      failedPayload.errorStack = error.stack.slice(0, 8000)
    }
    await publishLifecycleEvent({
      taskId,
      projectId: data.projectId,
      userId: data.userId,
      type: TASK_EVENT_TYPE.FAILED,
      taskType: data.type,
      targetType: data.targetType,
      targetId: data.targetId,
      episodeId: data.episodeId || null,
      payload: {
        ...failedPayload,
        message: normalizedError.message || buildTaskProgressMessage({
          eventType: TASK_EVENT_TYPE.FAILED,
          taskType: data.type,
          payload: failedPayload,
        }),
      },
    })

    // Re-throw as UnrecoverableError so BullMQ records the job as failed
    // (without this, BullMQ thinks the job succeeded and never logs failure)
    // UnrecoverableError prevents BullMQ auto-retry since we already handle task state in app layer
    throw new UnrecoverableError(normalizedError.message || 'Task failed')
  } finally {
    clearInterval(heartbeatTimer)
  }
}

export async function reportTaskProgress(job: Job<TaskJobData>, progress: number, payload?: Record<string, unknown>) {
  const value = Math.max(0, Math.min(99, Math.floor(progress)))
  const logger = buildWorkerLogger(job.data, job.queueName)
  const nextPayload: Record<string, unknown> = withFlowFields(job.data, {
    ...toObject(job.data.payload),
    ...(payload || {}),
  })
  const stage = typeof nextPayload.stage === 'string' ? nextPayload.stage : null
  if (stage && typeof nextPayload.stageLabel !== 'string') {
    nextPayload.stageLabel = getTaskStageLabel(stage)
  }
  if (typeof nextPayload.displayMode !== 'string') {
    nextPayload.displayMode = 'loading'
  }
  if (typeof nextPayload.message !== 'string') {
    nextPayload.message = buildTaskProgressMessage({
      eventType: TASK_EVENT_TYPE.PROGRESS,
      taskType: job.data.type,
      progress: value,
      payload: nextPayload,
    })
  }

  logger.info({
    action: 'worker.progress',
    message: 'worker progress update',
    details: {
      progress: value,
      ...nextPayload,
    },
  })

  const updated = await tryUpdateTaskProgress(job.data.taskId, value, nextPayload)
  if (!updated) {
    return
  }
  await publishLifecycleEvent({
    taskId: job.data.taskId,
    projectId: job.data.projectId,
    userId: job.data.userId,
    type: TASK_EVENT_TYPE.PROGRESS,
    taskType: job.data.type,
    targetType: job.data.targetType,
    targetId: job.data.targetId,
    episodeId: job.data.episodeId || null,
    payload: {
      progress: value,
      ...nextPayload,
      trace: {
        requestId: job.data.trace?.requestId || null,
      },
    },
    persist: shouldPersistRunStreamReplay(job.data.type),
  })
}

export async function reportTaskStreamChunk(
  job: Job<TaskJobData>,
  chunk: LLMStreamChunk,
  payload?: Record<string, unknown>,
) {
  const mergedPayload: Record<string, unknown> = withFlowFields(job.data, {
    ...(payload || {}),
    displayMode: 'detail',
    stream: chunk,
    done: false,
    message: payload?.message || (chunk.kind === 'reasoning' ? 'progress.runtime.llm.reasoning' : 'progress.runtime.llm.output'),
  })

  await publishStreamEvent({
    taskId: job.data.taskId,
    projectId: job.data.projectId,
    userId: job.data.userId,
    taskType: job.data.type,
    targetType: job.data.targetType,
    targetId: job.data.targetId,
    episodeId: job.data.episodeId || null,
    payload: {
      ...mergedPayload,
      trace: {
        requestId: job.data.trace?.requestId || null,
      },
    },
    persist: shouldPersistRunStreamReplay(job.data.type),
  })
}
