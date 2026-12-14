import { Queue, Worker, type Job } from 'bullmq'
import { logInfo as _ulogInfo, logError as _ulogError } from '@/lib/logging/core'
import { queueRedis } from '@/lib/redis'
import { ensureDistributionHooksRegistered } from '@/lib/distribution/bootstrap'
import { archiveExpiredCooldownCodes } from '@/lib/distribution/codes'
import { unfreezeDueCommissions } from '@/lib/distribution/commission'
import { runDailyPaymentReconciliation } from '@/lib/payments/reconciliation'
import {
  closeExpiredPendingOrders,
  compensatePaidUnsettledOrders,
  processExpiredSubscriptionsAndGrants,
  reconcilePendingOrders,
} from '@/lib/payments/service'

ensureDistributionHooksRegistered()

export const PAYMENT_MAINTENANCE_QUEUE = 'payment-maintenance'

type MaintenanceJobName =
  | 'reconcile-pending'
  | 'close-expired-pending'
  | 'compensate-paid-unsettled'
  | 'daily-expiry-and-yearly-grant'
  | 'unfreeze-due-commissions'
  | 'archive-expired-referral-codes'
  | 'daily-t1-reconciliation'

async function runMaintenanceJob(job: Job<Record<string, unknown>, unknown, MaintenanceJobName>) {
  switch (job.name) {
    case 'reconcile-pending':
      return await reconcilePendingOrders()
    case 'close-expired-pending':
      return await closeExpiredPendingOrders()
    case 'compensate-paid-unsettled':
      return await compensatePaidUnsettledOrders()
    case 'daily-expiry-and-yearly-grant':
      return await processExpiredSubscriptionsAndGrants()
    case 'unfreeze-due-commissions':
      return await unfreezeDueCommissions()
    case 'archive-expired-referral-codes':
      return await archiveExpiredCooldownCodes()
    case 'daily-t1-reconciliation':
      return await runDailyPaymentReconciliation()
    default:
      return null
  }
}

async function schedulePaymentMaintenanceRepeats() {
  const queue = new Queue(PAYMENT_MAINTENANCE_QUEUE, { connection: queueRedis })
  const retryOptions = {
    attempts: 3,
    backoff: { type: 'exponential' as const, delay: 60_000 },
  }
  try {
    await queue.add('reconcile-pending', {}, {
      jobId: 'repeat:reconcile-pending',
      repeat: { every: 2 * 60_000 },
      removeOnComplete: { count: 20 },
      removeOnFail: { count: 50 },
      ...retryOptions,
    })
    await queue.add('close-expired-pending', {}, {
      jobId: 'repeat:close-expired-pending',
      repeat: { every: 5 * 60_000 },
      removeOnComplete: { count: 20 },
      removeOnFail: { count: 50 },
      ...retryOptions,
    })
    await queue.add('compensate-paid-unsettled', {}, {
      jobId: 'repeat:compensate-paid-unsettled',
      repeat: { every: 60_000 },
      removeOnComplete: { count: 20 },
      removeOnFail: { count: 50 },
      ...retryOptions,
    })
    await queue.add('daily-expiry-and-yearly-grant', {}, {
      jobId: 'repeat:daily-expiry-and-yearly-grant',
      repeat: { pattern: '5 0 * * *' },
      removeOnComplete: { count: 20 },
      removeOnFail: { count: 50 },
      ...retryOptions,
    })
    await queue.add('unfreeze-due-commissions', {}, {
      jobId: 'repeat:unfreeze-due-commissions',
      repeat: { every: 60 * 60_000 },
      removeOnComplete: { count: 20 },
      removeOnFail: { count: 50 },
      ...retryOptions,
    })
    await queue.add('archive-expired-referral-codes', {}, {
      jobId: 'repeat:archive-expired-referral-codes',
      repeat: { pattern: '15 0 * * *' },
      removeOnComplete: { count: 20 },
      removeOnFail: { count: 50 },
      ...retryOptions,
    })
    await queue.add('daily-t1-reconciliation', {}, {
      jobId: 'repeat:daily-t1-reconciliation',
      repeat: { pattern: '30 1 * * *' },
      removeOnComplete: { count: 20 },
      removeOnFail: { count: 50 },
      ...retryOptions,
    })
  } catch (error) {
    _ulogError('[PaymentMaintenance] Failed to schedule repeatable jobs:', error instanceof Error ? error.message : String(error))
  } finally {
    await queue.close().catch(() => {})
  }
}

export function createPaymentMaintenanceWorker() {
  void schedulePaymentMaintenanceRepeats()

  const worker = new Worker<Record<string, unknown>, unknown, MaintenanceJobName>(
    PAYMENT_MAINTENANCE_QUEUE,
    async (job) => {
      const result = await runMaintenanceJob(job)
      _ulogInfo(`[PaymentMaintenance] ${job.name} completed`, { result })
      return result
    },
    {
      connection: queueRedis,
      concurrency: 1,
    },
  )

  return worker
}
