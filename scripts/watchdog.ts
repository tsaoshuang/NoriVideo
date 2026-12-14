import type { Prisma } from '@prisma/client'
import { createScopedLogger } from '@/lib/logging/core'
import { prisma } from '@/lib/prisma'
import { redis } from '@/lib/redis'
import { addTaskJob, removeTaskJob } from '@/lib/task/queues'
import { resolveTaskLocaleFromBody } from '@/lib/task/resolve-locale'
import { publishTaskEvent } from '@/lib/task/publisher'
import { TASK_EVENT_TYPE, TASK_STATUS, TASK_TYPE, type TaskBillingInfo, type TaskType } from '@/lib/task/types'
import { rollbackTaskBilling, settleTaskBilling } from '@/lib/billing'
import { rollbackFreeze } from '@/lib/billing/ledger'
import type { TextUsageEntry } from '@/lib/billing/runtime-usage'
import { cleanupAllProjectLogs } from '@/lib/logging/file-writer'
import { runMpJobs } from '@/lib/mp/jobs'

const INTERVAL_MS = Number.parseInt(process.env.WATCHDOG_INTERVAL_MS || '30000', 10) || 30000
const HEARTBEAT_TIMEOUT_MS = Number.parseInt(process.env.TASK_HEARTBEAT_TIMEOUT_MS || '90000', 10) || 90000
const QUEUED_RECOVERY_GRACE_MS = 30_000
const TERMINAL_FREEZE_GRACE_MS = Number.parseInt(process.env.WATCHDOG_TERMINAL_FREEZE_GRACE_MS || String(10 * 60_000), 10) || 10 * 60_000
const SYNC_ORPHAN_FREEZE_GRACE_MS = Number.parseInt(process.env.WATCHDOG_SYNC_ORPHAN_FREEZE_GRACE_MS || String(30 * 60_000), 10) || 30 * 60_000
const COMPLETED_SETTLE_RETRY_LOOKBACK_MS = 24 * 60 * 60_000
const TASK_TYPE_SET: ReadonlySet<string> = new Set(Object.values(TASK_TYPE))
// 每小时执行一次日志清理
const LOG_CLEANUP_INTERVAL_TICKS = Math.ceil(3600_000 / INTERVAL_MS)
let tickCount = 0
const logger = createScopedLogger({
  module: 'watchdog',
  action: 'watchdog.tick',
})

function toTaskType(value: string): TaskType | null {
  if (TASK_TYPE_SET.has(value)) {
    return value as TaskType
  }
  return null
}

function toTaskPayload(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return null
}

function withTaskLocale(payload: unknown, locale: 'zh' | 'en'): Record<string, unknown> {
  const taskPayload = toTaskPayload(payload) || {}
  const taskMeta = toTaskPayload(taskPayload.meta) || {}
  return {
    ...taskPayload,
    locale,
    meta: {
      ...taskMeta,
      locale,
    },
  }
}

function hasTaskLocale(payload: unknown): boolean {
  const taskPayload = toTaskPayload(payload)
  if (!taskPayload) return false
  const taskMeta = toTaskPayload(taskPayload.meta)
  return typeof taskPayload.locale === 'string' && typeof taskMeta?.locale === 'string'
}

async function recoverQueuedTasks() {
  const createdBefore = new Date(Date.now() - QUEUED_RECOVERY_GRACE_MS)
  const rows = await prisma.task.findMany({
    where: {
      status: 'queued',
      enqueuedAt: null,
      createdAt: { lt: createdBefore },
    },
    take: 100,
    orderBy: { createdAt: 'asc' },
  })

  for (const task of rows) {
    const taskType = toTaskType(task.type)
    if (!taskType) {
      logger.error({
        action: 'watchdog.reenqueue_invalid_type',
        message: `invalid task type: ${task.type}`,
        taskId: task.id,
        projectId: task.projectId,
        userId: task.userId,
        errorCode: 'INVALID_PARAMS',
        retryable: false,
      })
      continue
    }
    const billingInfo = toTaskPayload(task.billingInfo) as TaskBillingInfo | null
    if (
      billingInfo?.billable
      && (billingInfo.modeSnapshot === 'ENFORCE' || (!billingInfo.modeSnapshot && process.env.BILLING_MODE === 'ENFORCE'))
      && !billingInfo.freezeId
    ) {
      logger.warn({
        action: 'watchdog.skip_unfrozen_billable_task',
        message: 'skipping queued billable task without freezeId in ENFORCE mode',
        taskId: task.id,
        projectId: task.projectId,
        userId: task.userId,
      })
      continue
    }
    try {
      const locale = resolveTaskLocaleFromBody(task.payload) || 'zh'
      const nextPayload = hasTaskLocale(task.payload)
        ? (toTaskPayload(task.payload) || {})
        : withTaskLocale(task.payload, locale)
      if (!hasTaskLocale(task.payload)) {
        await prisma.task.updateMany({
          where: { id: task.id, status: 'queued' },
          data: {
            payload: nextPayload as Prisma.InputJsonValue,
          },
        })
      }

      // Remove any lingering BullMQ job with the same jobId so queue.add is never silently ignored.
      await removeTaskJob(task.id).catch(() => {})
      await addTaskJob({
        taskId: task.id,
        type: taskType,
        locale,
        projectId: task.projectId,
        episodeId: task.episodeId,
        targetType: task.targetType,
        targetId: task.targetId,
        payload: nextPayload,
        billingInfo,
        userId: task.userId,
      }, {
        priority: typeof task.priority === 'number' ? task.priority : 0,
        attempts: typeof task.maxAttempts === 'number' ? task.maxAttempts : undefined,
      })
      await prisma.task.updateMany({
        where: { id: task.id, status: 'queued' },
        data: {
          enqueuedAt: new Date(),
          enqueueAttempts: { increment: 1 },
          lastEnqueueError: null,
        },
      })
      logger.info({
        action: 'watchdog.reenqueue',
        message: 'watchdog re-enqueued queued task',
        taskId: task.id,
        projectId: task.projectId,
        userId: task.userId,
        details: {
          type: task.type,
          targetType: task.targetType,
          targetId: task.targetId,
          locale,
        },
      })
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 're-enqueue failed'
      await prisma.task.update({
        where: { id: task.id },
        data: {
          enqueueAttempts: { increment: 1 },
          lastEnqueueError: message,
        },
      })
      logger.error({
        action: 'watchdog.reenqueue_failed',
        message,
        taskId: task.id,
        projectId: task.projectId,
        userId: task.userId,
        errorCode: 'EXTERNAL_ERROR',
        retryable: true,
      })
    }
  }
}

async function cleanupZombieProcessingTasks() {
  const timeoutAt = new Date(Date.now() - HEARTBEAT_TIMEOUT_MS)
  const rows = await prisma.task.findMany({
    where: {
      status: 'processing',
      heartbeatAt: { lt: timeoutAt },
    },
    take: 100,
  })

  for (const task of rows) {
    if ((task.attempt || 0) >= (task.maxAttempts || 5)) {
      const claimed = await prisma.task.updateMany({
        where: {
          id: task.id,
          status: 'processing',
          heartbeatAt: { lt: timeoutAt },
        },
        data: {
          status: 'failed',
          errorCode: 'WATCHDOG_TIMEOUT',
          errorMessage: 'Task heartbeat timeout',
          finishedAt: new Date(),
          heartbeatAt: null,
          dedupeKey: null,
        },
      })
      if (claimed.count === 0) continue

      const latest = await prisma.task.findUnique({
        where: { id: task.id },
        select: { billingInfo: true },
      })
      const billingInfo = toTaskPayload(latest?.billingInfo ?? task.billingInfo) as TaskBillingInfo | null
      let rollbackFailed = false
      if (billingInfo?.billable && billingInfo.freezeId) {
        const nextBillingInfo = await rollbackTaskBilling({
          id: task.id,
          billingInfo,
        }).catch(() => ({ ...billingInfo, status: 'failed' as const }))
        if (nextBillingInfo && 'status' in nextBillingInfo) {
          rollbackFailed = nextBillingInfo.status === 'failed'
          await prisma.task.update({
            where: { id: task.id },
            data: {
              billingInfo: nextBillingInfo as unknown as Prisma.InputJsonValue,
              ...(rollbackFailed
                ? {
                    errorCode: 'BILLING_COMPENSATION_FAILED',
                    errorMessage: 'Task heartbeat timeout; billing rollback failed',
                  }
                : {}),
            },
          }).catch(() => {})
        }
      }
      const errorCode = rollbackFailed
        ? 'BILLING_COMPENSATION_FAILED'
        : 'WATCHDOG_TIMEOUT'
      await publishTaskEvent({
        taskId: task.id,
        projectId: task.projectId,
        userId: task.userId,
        type: TASK_EVENT_TYPE.FAILED,
        payload: { reason: 'watchdog_timeout', errorCode },
      })
      logger.error({
        action: 'watchdog.fail_timeout',
        message: 'watchdog marked task as failed due to heartbeat timeout',
        taskId: task.id,
        projectId: task.projectId,
        userId: task.userId,
        errorCode,
        retryable: true,
      })
      continue
    }

    const requeued = await prisma.task.updateMany({
      where: {
        id: task.id,
        status: 'processing',
        heartbeatAt: { lt: timeoutAt },
      },
      data: {
        status: 'queued',
        enqueuedAt: null,
        heartbeatAt: null,
        startedAt: null,
      },
    })
    if (requeued.count === 0) continue
    await publishTaskEvent({
      taskId: task.id,
      projectId: task.projectId,
      userId: task.userId,
      type: TASK_EVENT_TYPE.CREATED,
      payload: { reason: 'watchdog_requeue' },
    })
    logger.warn({
      action: 'watchdog.requeue_processing',
      message: 'watchdog re-queued stalled processing task',
      taskId: task.id,
      projectId: task.projectId,
      userId: task.userId,
      retryable: true,
    })
  }
}

const ACTIVE_TASK_STATUSES: ReadonlySet<string> = new Set([TASK_STATUS.QUEUED, TASK_STATUS.PROCESSING])
const TERMINAL_ROLLBACK_TASK_STATUSES: ReadonlySet<string> = new Set([
  TASK_STATUS.FAILED,
  TASK_STATUS.CANCELED,
  TASK_STATUS.DISMISSED,
])

function parsePendingSettleTextUsage(raw: unknown): TextUsageEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: TextUsageEntry[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const model = typeof rec.model === 'string' ? rec.model.trim() : ''
    const inputTokens = Number(rec.inputTokens)
    const outputTokens = Number(rec.outputTokens)
    if (!model || !Number.isFinite(inputTokens) || !Number.isFinite(outputTokens)) continue
    out.push({
      model,
      inputTokens: Math.max(0, Math.floor(inputTokens)),
      outputTokens: Math.max(0, Math.floor(outputTokens)),
    })
  }
  return out.length > 0 ? out : undefined
}

export async function retryCompletedFailedSettlements(now = new Date()) {
  const stats = { scanned: 0, settled: 0, failed: 0 }
  const candidateMap = new Map<string, {
    id: string
    userId: string
    projectId: string
    episodeId: string | null
    status: string
    result: unknown
    billingInfo: unknown
    finishedAt: Date | null
  }>()

  const pendingTaskFreezes = typeof prisma.balanceFreeze?.findMany === 'function'
    ? await prisma.balanceFreeze.findMany({
        where: {
          status: 'pending',
          taskId: { not: null },
        },
        orderBy: { createdAt: 'asc' },
        take: 200,
        select: { taskId: true },
      })
    : []
  const freezeTaskIds = Array.from(new Set(
    pendingTaskFreezes.map((f) => f.taskId).filter((id): id is string => typeof id === 'string' && id.length > 0),
  ))
  if (freezeTaskIds.length > 0) {
    const frozenCompleted = await prisma.task.findMany({
      where: {
        id: { in: freezeTaskIds },
        status: TASK_STATUS.COMPLETED,
      },
      select: {
        id: true,
        userId: true,
        projectId: true,
        episodeId: true,
        status: true,
        result: true,
        billingInfo: true,
        finishedAt: true,
      },
    })
    for (const task of frozenCompleted) {
      candidateMap.set(task.id, task)
    }
  }

  const recentLookback = new Date(now.getTime() - COMPLETED_SETTLE_RETRY_LOOKBACK_MS)
  const recentCompleted = await prisma.task.findMany({
    where: {
      status: TASK_STATUS.COMPLETED,
      finishedAt: { gte: recentLookback },
    },
    orderBy: { finishedAt: 'desc' },
    take: 200,
    select: {
      id: true,
      userId: true,
      projectId: true,
      episodeId: true,
      status: true,
      result: true,
      billingInfo: true,
      finishedAt: true,
    },
  })
  for (const task of recentCompleted) {
    if (!candidateMap.has(task.id)) {
      candidateMap.set(task.id, task)
    }
  }

  for (const task of candidateMap.values()) {
    const billingInfo = toTaskPayload(task.billingInfo) as TaskBillingInfo | null
    if (!billingInfo?.billable || billingInfo.modeSnapshot !== 'ENFORCE' || !billingInfo.freezeId) {
      continue
    }
    const isStuckFrozen =
      billingInfo.status === 'frozen'
      && Boolean(task.finishedAt && now.getTime() - new Date(task.finishedAt).getTime() > 60_000)
    if (billingInfo.status !== 'failed' && !isStuckFrozen) {
      continue
    }

    stats.scanned += 1
    const meta = toTaskPayload(billingInfo.metadata)
    const pendingResult = toTaskPayload(meta?.pendingSettleResult) || toTaskPayload(task.result) || undefined
    const pendingTextUsage = parsePendingSettleTextUsage(meta?.pendingSettleTextUsage)

    try {
      const settled = (await settleTaskBilling({
        id: task.id,
        projectId: task.projectId,
        episodeId: task.episodeId,
        userId: task.userId,
        billingInfo,
      }, {
        result: pendingResult,
        textUsage: pendingTextUsage,
        deferRollbackOnConfirmFailure: true,
      })) as TaskBillingInfo

      if (settled.billable) {
        const cleanedMeta = { ...(settled.metadata || {}) }
        delete cleanedMeta.settleError
        delete cleanedMeta.settleFailedAt
        delete cleanedMeta.pendingSettleResult
        delete cleanedMeta.pendingSettleTextUsage
        const nextBillingInfo: TaskBillingInfo = {
          ...settled,
          metadata: Object.keys(cleanedMeta).length > 0 ? cleanedMeta : undefined,
        }
        await prisma.task.update({
          where: { id: task.id },
          data: {
            billingInfo: nextBillingInfo as unknown as Prisma.InputJsonValue,
          },
        }).catch(() => {})
      }
      stats.settled += 1
      logger.info({
        action: 'watchdog.billing.retry_settle_ok',
        message: 'watchdog settled completed task billing after prior failure',
        taskId: task.id,
        projectId: task.projectId,
        userId: task.userId,
      })
    } catch (error: unknown) {
      stats.failed += 1
      const errMsg = error instanceof Error ? error.message : String(error)
      logger.error({
        action: 'watchdog.billing.retry_settle_failed',
        message: errMsg,
        taskId: task.id,
        projectId: task.projectId,
        userId: task.userId,
        errorCode: 'BILLING_CONFIRM_FAILED',
        retryable: true,
      })
      const nextFailedInfo: TaskBillingInfo = {
        ...billingInfo,
        status: 'failed',
        metadata: {
          ...(billingInfo.metadata || {}),
          settleError: errMsg,
          settleRetryAt: now.toISOString(),
        },
      }
      await prisma.task.update({
        where: { id: task.id },
        data: {
          billingInfo: nextFailedInfo as unknown as Prisma.InputJsonValue,
        },
      }).catch(() => {})
    }
  }

  return stats
}

export async function sweepTerminalPendingFreezes(now = new Date()) {
  const stats = {
    scanned: 0,
    rolledBack: 0,
    skippedActive: 0,
    skippedCompleted: 0,
    skippedRecentSync: 0,
    failed: 0,
  }
  if (typeof prisma.balanceFreeze?.findMany !== 'function') {
    return stats
  }

  const taskCutoff = new Date(now.getTime() - TERMINAL_FREEZE_GRACE_MS)
  const syncCutoff = new Date(now.getTime() - SYNC_ORPHAN_FREEZE_GRACE_MS)

  const pendingFreezes = await prisma.balanceFreeze.findMany({
    where: {
      status: 'pending',
      createdAt: { lt: taskCutoff },
    },
    orderBy: { createdAt: 'asc' },
    take: 200,
    select: {
      id: true,
      userId: true,
      source: true,
      taskId: true,
      createdAt: true,
    },
  })
  stats.scanned = pendingFreezes.length
  if (pendingFreezes.length === 0) {
    return stats
  }

  const taskIds = Array.from(new Set(
    pendingFreezes.map((f) => f.taskId).filter((id): id is string => typeof id === 'string' && id.length > 0),
  ))
  const tasks = taskIds.length > 0
    ? await prisma.task.findMany({
        where: { id: { in: taskIds } },
        select: { id: true, status: true, billingInfo: true },
      })
    : []
  const taskMap = new Map(tasks.map((t) => [t.id, t]))

  for (const freeze of pendingFreezes) {
    if (freeze.taskId) {
      const task = taskMap.get(freeze.taskId)
      if (task) {
        if (ACTIVE_TASK_STATUSES.has(task.status)) {
          stats.skippedActive += 1
          continue
        }
        if (task.status === TASK_STATUS.COMPLETED) {
          stats.skippedCompleted += 1
          continue
        }
        if (!TERMINAL_ROLLBACK_TASK_STATUSES.has(task.status)) {
          stats.skippedActive += 1
          continue
        }
      }

      const ok = await rollbackFreeze(freeze.id).catch(() => false)
      if (ok) {
        stats.rolledBack += 1
        if (task) {
          const billingInfo = toTaskPayload(task.billingInfo) as TaskBillingInfo | null
          if (billingInfo?.billable && billingInfo.status !== 'rolled_back') {
            const cleanedMeta = { ...(billingInfo.metadata || {}) }
            delete cleanedMeta.rollbackError
            delete cleanedMeta.rollbackFailedAt
            const updatedInfo: TaskBillingInfo = {
              ...billingInfo,
              status: 'rolled_back',
              metadata: Object.keys(cleanedMeta).length > 0 ? cleanedMeta : undefined,
            }
            await prisma.task.update({
              where: { id: task.id },
              data: { billingInfo: updatedInfo as unknown as Prisma.InputJsonValue },
            }).catch(() => {})
          }
        }
      } else {
        stats.failed += 1
        logger.error({
          action: 'watchdog.billing.pending_freeze_rollback_failed',
          message: 'failed to rollback terminal pending freeze',
          taskId: freeze.taskId,
          userId: freeze.userId,
          errorCode: 'BILLING_COMPENSATION_FAILED',
          details: { freezeId: freeze.id, source: freeze.source },
        })
        if (task) {
          const billingInfo = toTaskPayload(task.billingInfo) as TaskBillingInfo | null
          if (billingInfo?.billable) {
            const failedInfo: TaskBillingInfo = {
              ...billingInfo,
              status: 'failed',
              metadata: {
                ...(billingInfo.metadata || {}),
                rollbackError: 'watchdog rollbackFreeze returned false',
                rollbackFailedAt: now.toISOString(),
              },
            }
            await prisma.task.update({
              where: { id: task.id },
              data: { billingInfo: failedInfo as unknown as Prisma.InputJsonValue },
            }).catch(() => {})
          }
        }
      }
      continue
    }

    // Taskless freeze (e.g., source === 'sync' or streaming): only sweep after 30m grace window
    if (freeze.createdAt.getTime() >= syncCutoff.getTime()) {
      stats.skippedRecentSync += 1
      continue
    }

    const ok = await rollbackFreeze(freeze.id).catch(() => false)
    if (ok) {
      stats.rolledBack += 1
    } else {
      stats.failed += 1
      logger.error({
        action: 'watchdog.billing.sync_freeze_rollback_failed',
        message: 'failed to rollback orphan sync pending freeze',
        userId: freeze.userId,
        errorCode: 'BILLING_COMPENSATION_FAILED',
        details: { freezeId: freeze.id, source: freeze.source },
      })
    }
  }

  return stats
}

async function tick() {
  tickCount++
  const startedAt = Date.now()
  try {
    await recoverQueuedTasks()
    await cleanupZombieProcessingTasks()
    await retryCompletedFailedSettlements()
    await sweepTerminalPendingFreezes()
    await runMpJobs()
    // 每小时清理一次日志（过滤 24h 前内容）
    if (tickCount % LOG_CLEANUP_INTERVAL_TICKS === 0) {
      void cleanupAllProjectLogs()
    }
    logger.info({
      action: 'watchdog.tick.ok',
      message: 'watchdog tick completed',
      durationMs: Date.now() - startedAt,
    })
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'watchdog tick failed'
    logger.error({
      action: 'watchdog.tick.failed',
      message,
      durationMs: Date.now() - startedAt,
      errorCode: 'INTERNAL_ERROR',
      retryable: true,
    })
  }
}

let tickInFlight = false
let stopping = false
let nextTimer: ReturnType<typeof setTimeout> | null = null

async function runCycle() {
  if (stopping || tickInFlight) return
  tickInFlight = true
  try {
    await tick()
  } finally {
    tickInFlight = false
    if (!stopping) {
      nextTimer = setTimeout(() => { void runCycle() }, INTERVAL_MS)
    }
  }
}

async function shutdown(signal: string, exitCode = 0) {
  if (stopping) return
  stopping = true
  if (nextTimer) {
    clearTimeout(nextTimer)
    nextTimer = null
  }
  logger.info({ action: 'watchdog.shutdown', message: `watchdog shutting down (${signal})` })
  await Promise.allSettled([prisma.$disconnect(), redis.quit()])
  process.exit(exitCode)
}

if (process.env.VITEST !== 'true') {
  process.on('unhandledRejection', (reason) => {
    logger.error({
      action: 'watchdog.unhandled_rejection',
      message: reason instanceof Error ? reason.stack || reason.message : String(reason),
      errorCode: 'INTERNAL_ERROR',
      retryable: true,
    })
  })
  process.on('uncaughtException', (error) => {
    logger.error({
      action: 'watchdog.uncaught_exception',
      message: error.stack || error.message,
      errorCode: 'INTERNAL_ERROR',
      retryable: false,
    })
    void shutdown('uncaughtException', 1)
  })
  process.on('SIGINT', () => void shutdown('SIGINT', 0))
  process.on('SIGTERM', () => void shutdown('SIGTERM', 0))

  logger.info({
    action: 'watchdog.started',
    message: 'watchdog started',
    details: {
      intervalMs: INTERVAL_MS,
      heartbeatTimeoutMs: HEARTBEAT_TIMEOUT_MS,
    },
  })
  void runCycle()
}
