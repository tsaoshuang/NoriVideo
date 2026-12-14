// Next.js Instrumentation - 在应用启动时执行
// https://nextjs.org/docs/app/building-your-application/optimizing/instrumentation

export function assertProductionNextAuthHttps() {
  // Never fail static `next build` where NEXTAUTH_URL is injected at runtime via compose/.env.
  if (
    process.env.NODE_ENV !== 'production'
    || process.env.NEXT_RUNTIME !== 'nodejs'
    || process.env.NEXT_PHASE === 'phase-production-build'
  ) {
    return
  }
  const nextAuthUrl = (process.env.NEXTAUTH_URL || '').trim()
  if (!nextAuthUrl.startsWith('https://')) {
    const message = 'Production startup aborted: NEXTAUTH_URL must start with https://'
    process.stderr.write(`[Auth] ${message}\n`)
    void import('@/lib/logging/core')
      .then(({ logError }) => {
        logError('[Auth] ' + message, {
          hasNextAuthUrl: Boolean(nextAuthUrl),
        })
      })
      .catch(() => undefined)
    throw new Error(message)
  }
}

export async function registerProductionInstrumentation() {
  assertProductionNextAuthHttps()
  // The admin/Web-only process shares the live database but does not own the
  // workers. Restarting it must never reset another process's running tasks.
  if (process.env.NORI_APP_SURFACE === 'admin' || process.env.SERVICE_MODE === 'web') return
  // 在 Edge Runtime 中直接返回，避免加载 Prisma（它使用了动态代码生成）
  if (process.env.NEXT_RUNTIME === 'edge') {
    return
  }

  // 只在 Node.js 服务端运行
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { prisma } = await import('@/lib/prisma')
    const { redis } = await import('@/lib/redis')
    const { logInfo: _ulogInfo, logWarn: _ulogWarn, logError: _ulogError } = await import('@/lib/logging/core')

    const STARTUP_LOCK_KEY = 'nori:instrumentation:startup-recovery:lock'
    const STARTUP_LOCK_TTL_SECONDS = 45
    const configuredGraceMs = Number.parseInt(process.env.TASK_STARTUP_RECOVERY_GRACE_MS || '', 10)
    const heartbeatGraceMs = Number.isFinite(configuredGraceMs) && configuredGraceMs >= 0
      ? configuredGraceMs
      : 15_000

    let shouldRunStartupRecovery = true
    try {
      const lockOwner = `${process.pid}:${Date.now()}`
      const acquired = await redis.set(STARTUP_LOCK_KEY, lockOwner, 'EX', STARTUP_LOCK_TTL_SECONDS, 'NX')
      if (acquired !== 'OK') {
        shouldRunStartupRecovery = false
        _ulogInfo('[Instrumentation] Skipping startup task replay; another instance recently acquired the recovery lock')
      }
    } catch (error) {
      _ulogWarn(
        '[Instrumentation] Redis unavailable for startup recovery lock; continuing single-instance recovery:',
        error instanceof Error ? error.message : String(error),
      )
    }

    if (shouldRunStartupRecovery) {
    // Phase 1: 将心跳已超期或无心跳的 processing 任务打回 queued（保留滚动重启期间活跃实例的在跑任务）
    try {
      const staleBefore = new Date(Date.now() - heartbeatGraceMs)
      const resetResult = await prisma.task.updateMany({
        where: {
          status: 'processing',
          OR: [
            { heartbeatAt: null },
            { heartbeatAt: { lt: staleBefore } },
          ],
        },
        data: {
          status: 'queued',
          startedAt: null,
          heartbeatAt: null,
          // 保留 externalId，让 worker 重启后能从中断处继续轮询
          // 而不是重新提交给外部 API（Kling 等），避免重复扣费
        },
      })

      if (resetResult.count > 0) {
        _ulogInfo(`[Instrumentation] Reset ${resetResult.count} stale processing tasks to queued`)
      }
    } catch (error) {
      _ulogError('[Instrumentation] Failed to reset processing tasks:', error)
    }

    // Phase 2: 将所有 queued 任务重新加入 BullMQ 队列
    // 解决 Redis 重启后 DB 仍为 queued 但 BullMQ Job 丢失的孤儿任务问题
    try {
      const { addTaskJob } = await import('@/lib/task/queues')
      const { locales } = await import('@/i18n/routing')
      const { TASK_STATUS, TASK_TYPE } = await import('@/lib/task/types')
      type TaskBillingInfo = import('@/lib/task/types').TaskBillingInfo
      type TaskJobData = import('@/lib/task/types').TaskJobData
      type TaskType = import('@/lib/task/types').TaskType

      const TASK_TYPE_SET: ReadonlySet<string> = new Set(Object.values(TASK_TYPE))

      function toObject(value: unknown): Record<string, unknown> {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
        return value as Record<string, unknown>
      }

      function toTaskType(value: unknown): TaskType | null {
        if (typeof value !== 'string') return null
        if (!TASK_TYPE_SET.has(value)) return null
        return value as TaskType
      }

      function toTaskPayload(value: unknown): Record<string, unknown> | null {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null
        return value as Record<string, unknown>
      }

      function toTaskBillingInfo(value: unknown): TaskBillingInfo | null {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null
        const billing = value as Record<string, unknown>
        if (billing.billable !== true && billing.billable !== false) return null
        return billing as TaskBillingInfo
      }

      async function markTaskEnqueued(taskId: string) {
        await prisma.task.update({
          where: { id: taskId },
          data: {
            enqueuedAt: new Date(),
            lastEnqueueError: null,
          },
        })
      }

      async function markTaskEnqueueFailed(taskId: string, error: string) {
        await prisma.task.update({
          where: { id: taskId },
          data: {
            enqueueAttempts: { increment: 1 },
            lastEnqueueError: error.slice(0, 500),
          },
        })
      }

      function resolveTaskLocaleFromPayload(payload: unknown): TaskJobData['locale'] | null {
        const payloadObj = toObject(payload)
        const payloadMeta = toObject(payloadObj.meta)
        const raw = typeof payloadMeta.locale === 'string'
          ? payloadMeta.locale
          : typeof payloadObj.locale === 'string'
            ? payloadObj.locale
            : ''
        if (!raw.trim()) return null
        const normalized = raw.trim().toLowerCase()
        for (const locale of locales) {
          if (normalized === locale || normalized.startsWith(`${locale}-`)) {
            return locale
          }
        }
        return null
      }

      const RE_ENQUEUE_BATCH_SIZE = 100
      const queuedTasks = await prisma.task.findMany({
        where: { status: 'queued' },
        select: {
          id: true,
          userId: true,
          projectId: true,
          episodeId: true,
          type: true,
          targetType: true,
          targetId: true,
          payload: true,
          billingInfo: true,
          priority: true,
        },
        orderBy: { createdAt: 'asc' },
        take: RE_ENQUEUE_BATCH_SIZE,
      })

      if (queuedTasks.length > 0) {
        _ulogInfo(`[Instrumentation] Found ${queuedTasks.length} queued tasks, re-enqueueing into BullMQ`)

        let enqueued = 0
        let failed = 0

        for (const task of queuedTasks) {
          try {
            const taskType = toTaskType(task.type)
            if (!taskType) {
              await prisma.task.update({
                where: { id: task.id },
                data: {
                  status: TASK_STATUS.FAILED,
                  errorCode: 'INVALID_TASK_TYPE',
                  errorMessage: `invalid task type: ${String(task.type)}`,
                  finishedAt: new Date(),
                },
              })
              failed++
              continue
            }

            const locale = resolveTaskLocaleFromPayload(task.payload)
            if (!locale) {
              await prisma.task.update({
                where: { id: task.id },
                data: {
                  status: TASK_STATUS.FAILED,
                  errorCode: 'TASK_LOCALE_REQUIRED',
                  errorMessage: 'task locale is missing',
                  finishedAt: new Date(),
                },
              })
              failed++
              continue
            }

            const jobData: TaskJobData = {
              taskId: task.id,
              type: taskType,
              locale,
              projectId: task.projectId,
              episodeId: task.episodeId || null,
              targetType: task.targetType,
              targetId: task.targetId,
              payload: toTaskPayload(task.payload),
              billingInfo: toTaskBillingInfo(task.billingInfo),
              userId: task.userId,
              trace: null,
            }
            await addTaskJob(jobData, {
              priority: typeof task.priority === 'number' ? task.priority : 0,
            })
            await markTaskEnqueued(task.id)
            enqueued++
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            await markTaskEnqueueFailed(task.id, message || 're-enqueue failed')
            _ulogError(`[Instrumentation] Failed to re-enqueue task ${task.id}:`, message)
            failed++
          }
        }

        if (enqueued > 0) {
          _ulogInfo(`[Instrumentation] Re-enqueued ${enqueued} orphaned tasks into BullMQ`)
        }
        if (failed > 0) {
          _ulogError(`[Instrumentation] Failed to re-enqueue ${failed} tasks`)
        }
      }
    } catch (error) {
      _ulogError('[Instrumentation] Failed to re-enqueue orphaned tasks:', error)
    }
    }

    // ─── Phase 3: 启动 Task Watchdog（DB ↔ BullMQ 持续对账）───
    try {
      const { startTaskWatchdog } = await import('@/lib/task/reconcile')
      startTaskWatchdog()
      _ulogInfo('[Instrumentation] Task watchdog started')
    } catch (error) {
      _ulogError('[Instrumentation] Failed to start task watchdog:', error)
    }
  }
}
