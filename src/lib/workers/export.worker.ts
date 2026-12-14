import { Worker, type Job } from 'bullmq'
import { logInfo as _ulogInfo } from '@/lib/logging/core'
import { queueRedis } from '@/lib/redis'
import { PARTNER_EXPORT_QUEUE, executePartnerExportJob } from '@/lib/distribution/export-csv'

export function createPartnerExportWorker() {
  const worker = new Worker<Record<string, unknown>>(
    PARTNER_EXPORT_QUEUE,
    async (job: Job<Record<string, unknown>>) => {
      const jobId = typeof job.data?.jobId === 'string' ? job.data.jobId : ''
      if (!jobId) return null
      const result = await executePartnerExportJob(jobId)
      _ulogInfo('[PartnerExportWorker] processed export job', {
        jobId,
        status: result?.status,
        rowCount: result?.rowCount,
      })
      return result
    },
    {
      connection: queueRedis,
      concurrency: 2,
    },
  )

  return worker
}
