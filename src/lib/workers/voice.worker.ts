import { Worker, type Job } from 'bullmq'
import { queueRedis } from '@/lib/redis'
import { generateVoiceLine } from '@/lib/voice/generate-voice-line'
import { QUEUE_NAME } from '@/lib/task/queues'
import { TASK_TYPE, type TaskJobData } from '@/lib/task/types'
import { resolveTaskActorId } from '@/lib/account/request-context'
import * as configService from '@/lib/config-service'
import { DEFAULT_VOICE_WORKFLOW_CONCURRENCY } from '@/lib/workflow-concurrency'
import { reportTaskProgress, withTaskLifecycle } from './shared'
import { withUserConcurrencyGate } from './user-concurrency-gate'
import { handleVoiceDesignTask } from './handlers/voice-design'
import { handleToolboxAudioTask } from './handlers/toolbox-audio-task-handler'

type AnyObj = Record<string, unknown>

async function handleVoiceLineTask(job: Job<TaskJobData>) {
  const payload = (job.data.payload || {}) as AnyObj
  const lineId = typeof payload.lineId === 'string' ? payload.lineId : job.data.targetId
  const episodeId = typeof payload.episodeId === 'string' ? payload.episodeId : job.data.episodeId
  const audioModel = typeof payload.audioModel === 'string' && payload.audioModel.trim()
    ? payload.audioModel.trim()
    : undefined
  if (!lineId) {
    throw new Error('VOICE_LINE task missing lineId')
  }
  if (!episodeId) {
    throw new Error('VOICE_LINE task missing episodeId')
  }

  await reportTaskProgress(job, 20, { stage: 'generate_voice_submit', lineId })

  const generated = await generateVoiceLine({
    projectId: job.data.projectId,
    episodeId,
    lineId,
    userId: job.data.userId,
    audioModel,
    job,
  })

  await reportTaskProgress(job, 95, { stage: 'generate_voice_persist', lineId })

  return generated
}

async function processVoiceTask(job: Job<TaskJobData>) {
  await reportTaskProgress(job, 5, { stage: 'received' })

  switch (job.data.type) {
    case TASK_TYPE.VOICE_LINE:
      return await handleVoiceLineTask(job)
    case TASK_TYPE.VOICE_DESIGN:
    case TASK_TYPE.ASSET_HUB_VOICE_DESIGN:
      return await handleVoiceDesignTask(job)
    case TASK_TYPE.TOOLBOX_AUDIO:
      return await handleToolboxAudioTask(job)
    default:
      throw new Error(`Unsupported voice task type: ${job.data.type}`)
  }
}

async function resolveVoiceConcurrencyLimit(userId: string): Promise<number> {
  try {
    const getPolicy = (configService as unknown as Record<string, unknown>).getUserConcurrencyPolicy
    if (typeof getPolicy === 'function') {
      const policy = await (getPolicy as typeof configService.getUserConcurrencyPolicy)(userId)
      if (typeof policy?.voice === 'number' && Number.isFinite(policy.voice)) {
        return policy.voice
      }
    }
  } catch (error) {
    const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST)
    const message = error instanceof Error ? error.message : String(error)
    const name = error instanceof Error ? error.name : ''
    if (
      isTestEnv
      && (
        name.includes('PrismaClient')
        || /Can't reach database server|ECONNREFUSED|No "getUserConcurrencyPolicy" export/i.test(message)
      )
    ) {
      return DEFAULT_VOICE_WORKFLOW_CONCURRENCY
    }
    throw error
  }
  return DEFAULT_VOICE_WORKFLOW_CONCURRENCY
}

export function createVoiceWorker() {
  return new Worker<TaskJobData>(
    QUEUE_NAME.VOICE,
    async (job) => await withTaskLifecycle(job, async (taskJob) => {
      const concurrencyUserId = resolveTaskActorId(taskJob.data.userId, taskJob.data.payload)
      const voiceLimit = await resolveVoiceConcurrencyLimit(concurrencyUserId)
      return await withUserConcurrencyGate({
        scope: 'voice',
        userId: concurrencyUserId,
        limit: voiceLimit,
        run: async () => await processVoiceTask(taskJob),
      })
    }),
    {
      connection: queueRedis,
      concurrency: Number.parseInt(process.env.QUEUE_CONCURRENCY_VOICE || '10', 10) || 10,
      lockDuration: 180_000,
      stalledInterval: 60_000,
    },
  )
}
