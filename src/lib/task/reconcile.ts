/**
 * Task Reconciliation — DB ↔ BullMQ 状态对账
 *
 * 解决 DB 任务状态与 BullMQ Job 状态脱节导致的任务永久卡死问题。
 * 提供三个层次的对账能力：
 *   1. isJobAlive   — 单任务即时检查（供 createTask 去重时调用）
 *   2. reconcileActiveTasks — 批量对账（供 watchdog 定时调用）
 *   3. startTaskWatchdog    — 定时巡检入口（在 instrumentation.ts 启动）
 */

import { prisma } from '@/lib/prisma'
import { createScopedLogger } from '@/lib/logging/core'
import { TASK_STATUS, TASK_EVENT_TYPE } from './types'
import { publishTaskEvent } from './publisher'
import { rollbackTaskBillingForTask } from './service'
import { getAllQueues } from './queues'

// ────────────────────── 常量 ──────────────────────

const ACTIVE_STATUSES = [TASK_STATUS.QUEUED, TASK_STATUS.PROCESSING]

/** watchdog 巡检间隔 */
const WATCHDOG_INTERVAL_MS = 60_000

/** 回收站到期清理只需低频执行；失败后 10 分钟再试。 */
const RECYCLE_BIN_PURGE_INTERVAL_MS = 60 * 60_000
const RECYCLE_BIN_PURGE_RETRY_MS = 10 * 60_000
let nextRecycleBinPurgeAt = 0

/** processing 心跳超时阈值 */
const PROCESSING_TIMEOUT_MS = 5 * 60_000

/** 每次对账扫描上限 */
const RECONCILE_BATCH_SIZE = 200

/** terminal 态短暂竞态保护窗口，避免 worker 刚结束时被误判为孤儿任务 */
const TERMINAL_RECONCILE_GRACE_MS = 90_000

/** missing 态短暂竞态保护窗口，避免 createTask→enqueue 之间被误判为孤儿任务 */
const MISSING_RECONCILE_GRACE_MS = 30_000

// ────────────────────── BullMQ Job 状态检查 ──────────────────────

type JobState = 'alive' | 'terminal' | 'missing' | 'unknown'

/**
 * 检查 BullMQ 中某个 Job 的真实状态。
 * - alive:    Job 存在且仍可执行（waiting / active / delayed / waiting-children）
 * - terminal: Job 存在但已终态（completed / failed）
 * - missing:  Job 在所有队列中均不存在（且所有队列查询成功）
 * - unknown:  部分队列查询发生异常（如 Redis 抖动），不得误判为孤儿任务
 */
async function getJobState(taskId: string): Promise<JobState> {
    let hadQueueError = false
    for (const queue of getAllQueues()) {
        try {
            const job = await queue.getJob(taskId)
            if (!job) continue
            const state = await job.getState()
            if (state === 'completed' || state === 'failed') {
                return 'terminal'
            }
            // waiting | active | delayed | waiting-children → 仍然活着
            return 'alive'
        } catch {
            // 单个队列查询失败时标记为未知，避免 Redis 抖动导致误杀活任务
            hadQueueError = true
            continue
        }
    }
    return hadQueueError ? 'unknown' : 'missing'
}

/**
 * 检查 BullMQ Job 是否仍然活着。
 * 供 createTask 去重时调用——如果 Job 已死，则不应复用旧的 active 任务。
 */
export async function isJobAlive(taskId: string): Promise<boolean> {
    const state = await getJobState(taskId)
    return state === 'alive' || state === 'unknown'
}

// ────────────────────── 孤儿任务终止 ──────────────────────

/**
 * 将一个孤儿任务标记为 failed 并发送 SSE 事件通知前端。
 */
async function failOrphanedTask(
    task: {
        id: string
        userId: string
        projectId: string
        episodeId: string | null
        type: string
        targetType: string
        targetId: string
        billingInfo: unknown
    },
    reason: string,
): Promise<boolean> {
    // 先原子地将 DB 中的活跃任务转为 FAILED，再按最新 DB 计费信息做回滚，
    // 防止与正常完成并结算的 worker 并发冲突导致错误解冻或覆盖已结算账单。
    const result = await prisma.task.updateMany({
        where: {
            id: task.id,
            status: { in: ACTIVE_STATUSES },
        },
        data: {
            status: TASK_STATUS.FAILED,
            errorCode: 'RECONCILE_ORPHAN',
            errorMessage: reason,
            finishedAt: new Date(),
            heartbeatAt: null,
            dedupeKey: null,
        },
    })

    if (result.count === 0) {
        return false
    }

    const rollbackResult = await rollbackTaskBillingForTask({
        taskId: task.id,
    })
    const compensationFailed = rollbackResult.attempted && !rollbackResult.rolledBack
    const errorCode = compensationFailed ? 'BILLING_COMPENSATION_FAILED' : 'RECONCILE_ORPHAN'
    const errorMessage = compensationFailed
        ? `${reason}; billing rollback failed`
        : reason

    if (compensationFailed) {
        await prisma.task.update({
            where: { id: task.id },
            data: {
                errorCode,
                errorMessage,
            },
        }).catch(() => {})
    }

    // 发送 FAILED 事件，触发前端 SSE 更新 + 数据刷新
    await publishTaskEvent({
        taskId: task.id,
        projectId: task.projectId,
        userId: task.userId,
        type: TASK_EVENT_TYPE.FAILED,
        taskType: task.type,
        targetType: task.targetType,
        targetId: task.targetId,
        episodeId: task.episodeId,
        payload: {
            stage: 'reconciled',
            stageLabel: '任务已自动恢复',
            message: errorMessage,
            compensationFailed,
        },
        persist: false,
    })

    return true
}

// ────────────────────── 批量对账 ──────────────────────

/**
 * 对账所有 DB 中 active 的任务与 BullMQ 的真实状态。
 * 任何 DB 里 active 但 BullMQ 里 terminal / missing 的任务会被标记为 failed。
 */
export async function reconcileActiveTasks(): Promise<string[]> {
    const now = Date.now()
    const activeTasks = await prisma.task.findMany({
        where: {
            status: { in: ACTIVE_STATUSES },
        },
        select: {
            id: true,
            userId: true,
            projectId: true,
            episodeId: true,
            type: true,
            targetType: true,
            targetId: true,
            billingInfo: true,
            updatedAt: true,
        },
        orderBy: { createdAt: 'asc' },
        take: RECONCILE_BATCH_SIZE,
    })

    if (activeTasks.length === 0) return []

    const reconciled: string[] = []
    for (const task of activeTasks) {
        const jobState = await getJobState(task.id)
        if (jobState === 'alive' || jobState === 'unknown') continue
        if (
            jobState === 'terminal'
            && now - task.updatedAt.getTime() < TERMINAL_RECONCILE_GRACE_MS
        ) {
            continue
        }
        if (
            jobState === 'missing'
            && now - task.updatedAt.getTime() < MISSING_RECONCILE_GRACE_MS
        ) {
            continue
        }

        const reason =
            jobState === 'terminal'
                ? 'Queue job already terminated but DB was not updated'
                : 'Queue job missing (likely lost during restart)'

        const failed = await failOrphanedTask(task, reason)
        if (failed) {
            reconciled.push(task.id)
        }
    }

    return reconciled
}

// ────────────────────── Watchdog ──────────────────────

let watchdogTimer: ReturnType<typeof setInterval> | null = null

/**
 * 启动任务 watchdog 定时器。
 * 每个巡检周期执行：
 *   1. sweepStaleTasks — 心跳超时的 processing 任务 → failed
 *   2. reconcileActiveTasks — DB active 但 BullMQ 已死的任务 → failed
 */
export function startTaskWatchdog() {
    if (watchdogTimer) return

    const logger = createScopedLogger({ module: 'task.watchdog' })
    logger.info({
        action: 'watchdog.start',
        message: `Task watchdog started (interval: ${WATCHDOG_INTERVAL_MS}ms)`,
    })

    watchdogTimer = setInterval(async () => {
        try {
            // 1. 清理心跳超时的 processing 任务（已有逻辑，此前未被调用）
            const { sweepStaleTasks } = await import('./service')
            const sweptProcessing = await sweepStaleTasks({
                processingThresholdMs: PROCESSING_TIMEOUT_MS,
            })
            for (const task of sweptProcessing) {
                await publishTaskEvent({
                    taskId: task.id,
                    projectId: task.projectId,
                    userId: task.userId,
                    type: TASK_EVENT_TYPE.FAILED,
                    taskType: task.type,
                    targetType: task.targetType,
                    targetId: task.targetId,
                    episodeId: task.episodeId || null,
                    payload: {
                        stage: 'watchdog_timeout',
                        stageLabel: '任务超时已终止',
                        message: task.errorMessage,
                        errorCode: task.errorCode,
                        compensationFailed: task.errorCode === 'BILLING_COMPENSATION_FAILED',
                    },
                    persist: false,
                })
            }

            // 2. 对账 DB vs BullMQ
            const reconciled = await reconcileActiveTasks()
            const { reconcileActiveRunsFromTasks } = await import('@/lib/run-runtime/reconcile')
            const reconciledRuns = await reconcileActiveRunsFromTasks()
            const now = Date.now()
            const shouldPurgeRecycleBin = now >= nextRecycleBinPurgeAt
            const { purgeExpiredRecycleBinProjects } = shouldPurgeRecycleBin
              ? await import('@/lib/projects/recycle-bin')
              : { purgeExpiredRecycleBinProjects: null }
            const purgedProjects = shouldPurgeRecycleBin && purgeExpiredRecycleBinProjects
              ? await purgeExpiredRecycleBinProjects()
              : { purged: [], failed: [] }
            if (shouldPurgeRecycleBin) {
              nextRecycleBinPurgeAt = Date.now() + (purgedProjects.failed.length > 0
                ? RECYCLE_BIN_PURGE_RETRY_MS
                : RECYCLE_BIN_PURGE_INTERVAL_MS)
            }

            const total = sweptProcessing.length + reconciled.length + reconciledRuns.length + purgedProjects.purged.length
            if (total > 0) {
                logger.info({
                    action: 'watchdog.cycle',
                    message: `Watchdog: ${sweptProcessing.length} heartbeat-timeout, ${reconciled.length} orphan-reconciled, ${reconciledRuns.length} run-reconciled, ${purgedProjects.purged.length} recycle-purged`,
                })
            }
        } catch (error) {
            logger.error({
                action: 'watchdog.error',
                message: 'Watchdog cycle failed',
                error:
                    error instanceof Error
                        ? { name: error.name, message: error.message, stack: error.stack }
                        : { message: String(error) },
            })
        }
    }, WATCHDOG_INTERVAL_MS)
}
