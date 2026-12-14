import 'dotenv/config'
import { logInfo as _ulogInfo, logError as _ulogError } from '@/lib/logging/core'
import { prisma } from '@/lib/prisma'
import { queueRedis, redis } from '@/lib/redis'
import { createImageWorker } from './image.worker'
import { createVideoWorker } from './video.worker'
import { createVoiceWorker } from './voice.worker'
import { createTextWorker } from './text.worker'
import { createPaymentMaintenanceWorker } from './payment-maintenance.worker'
import { createPartnerExportWorker } from './export.worker'

const workers = [
  createImageWorker(),
  createVideoWorker(),
  createVoiceWorker(),
  createTextWorker(),
  createPaymentMaintenanceWorker(),
  createPartnerExportWorker(),
]
const SHUTDOWN_TIMEOUT_MS = 25_000
let shuttingDown = false

_ulogInfo('[Workers] started:', workers.length)

for (const worker of workers) {
  worker.on('ready', () => {
    _ulogInfo(`[Workers] ready: ${worker.name}`)
  })

  worker.on('error', (err) => {
    _ulogError(`[Workers] error: ${worker.name}`, err.message)
  })

  worker.on('failed', (job, err) => {
    _ulogError(`[Workers] job failed: ${worker.name}`, {
      jobId: job?.id,
      taskId: job?.data?.taskId,
      taskType: job?.data?.type,
      error: err.message,
    })
  })
}

async function shutdown(signal: string, exitCode = 0) {
  if (shuttingDown) return
  shuttingDown = true
  _ulogInfo(`[Workers] shutdown signal: ${signal}`)
  try {
    await Promise.race([
      Promise.allSettled(workers.map(async (worker) => await worker.close())),
      new Promise((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS)),
    ])
    await Promise.allSettled([
      prisma.$disconnect(),
      queueRedis.quit(),
      redis.quit(),
    ])
  } catch (error: unknown) {
    _ulogError('[Workers] shutdown error:', error instanceof Error ? error.message : String(error))
  }
  process.exit(exitCode)
}

process.on('unhandledRejection', (reason) => {
  _ulogError('[Workers] unhandledRejection:', reason instanceof Error ? reason.stack || reason.message : String(reason))
})

process.on('uncaughtException', (error) => {
  _ulogError('[Workers] uncaughtException:', error.stack || error.message)
  void shutdown('uncaughtException', 1)
})

process.on('SIGINT', () => void shutdown('SIGINT', 0))
process.on('SIGTERM', () => void shutdown('SIGTERM', 0))
