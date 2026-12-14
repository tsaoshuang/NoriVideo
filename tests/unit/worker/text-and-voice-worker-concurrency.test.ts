import type { Job } from 'bullmq'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QUEUE_NAME } from '@/lib/task/queues'
import { TASK_TYPE, type TaskJobData } from '@/lib/task/types'
import { getConcurrencyGateSnapshot } from '@/lib/workers/user-concurrency-gate'

type WorkerProcessor = (job: Job<TaskJobData>) => Promise<unknown>

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve
    reject = nextReject
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks() {
  for (let i = 0; i < 12; i += 1) {
    await Promise.resolve()
  }
}

const workerState = vi.hoisted(() => ({
  processors: new Map<string, WorkerProcessor>(),
}))

const configServiceMock = vi.hoisted(() => ({
  getUserConcurrencyPolicy: vi.fn(async () => ({
    analysis: 5,
    image: 5,
    video: 5,
    voice: 5,
    cap: 10,
  })),
  getProjectModelConfig: vi.fn(async () => ({
    analysisModel: 'lumina::gpt-5.5',
  })),
}))

const handlerMocks = vi.hoisted(() => ({
  handleBatchWorkflowStageTask: vi.fn(async () => ({ outcome: 'waiting_review' })),
  handleExportDeliveryTask: vi.fn(async () => ({ exported: true })),
  handleStoryReleaseBuildTask: vi.fn(async () => ({ built: true })),
  handleEpisodeSplitTask: vi.fn(async () => ({ success: true })),
  handleCanvasGenerationTask: vi.fn(async () => ({ generated: true })),
  handleStoryToScriptTask: vi.fn(async () => ({ clipCount: 1 })),
  generateVoiceLine: vi.fn(async () => ({ lineId: 'line-1', audioUrl: 'cos/line.mp3' })),
  handleVoiceDesignTask: vi.fn(async () => ({ presetId: 'preset-1' })),
  handleToolboxAudioTask: vi.fn(async () => ({ assetId: 'audio-1' })),
}))

vi.mock('bullmq', () => ({
  Queue: class {
    constructor(name: string) {
      void name
    }

    async add() {
      return { id: 'job-1' }
    }

    async getJob() {
      return null
    }
  },
  Worker: class {
    constructor(name: string, processor: WorkerProcessor) {
      workerState.processors.set(name, processor)
    }
  },
}))

vi.mock('@/lib/redis', () => ({ queueRedis: {} }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/config-service', () => configServiceMock)
vi.mock('@/lib/workers/shared', () => ({
  reportTaskProgress: vi.fn(async () => undefined),
  reportTaskStreamChunk: vi.fn(async () => undefined),
  withTaskLifecycle: vi.fn(async (job: Job<TaskJobData>, handler: WorkerProcessor) => await handler(job)),
}))
vi.mock('@/lib/workers/utils', () => ({
  assertTaskActive: vi.fn(async () => undefined),
}))
vi.mock('@/lib/ai-runtime', () => ({ executeAiTextStep: vi.fn() }))
vi.mock('@/lib/llm-observe/internal-stream-context', () => ({
  withInternalLLMStreamCallbacks: vi.fn(async (_callbacks: unknown, fn: () => Promise<unknown>) => await fn()),
}))
vi.mock('@/lib/prompt-i18n', () => ({
  PROMPT_IDS: {},
  buildPrompt: vi.fn(() => ''),
}))
vi.mock('@/lib/novel-promotion/insert-panel', () => ({ resolveInsertPanelUserInput: vi.fn() }))
vi.mock('@/lib/novel-promotion/insert-panel-prompt-context', () => ({ buildInsertPanelLocationsDescription: vi.fn() }))
vi.mock('@/lib/novel-promotion/panel-frameos-metadata', () => ({
  buildPanelFrameOSMetadata: vi.fn(),
  readPanelFrameOSMetadataFromActingNotes: vi.fn(),
  writePanelFrameOSMetadataToActingNotes: vi.fn(),
}))
vi.mock('@/lib/novel-promotion/character-appearance-frameos-metadata', () => ({
  parseCharacterDescriptionValues: vi.fn(() => []),
}))
vi.mock('@/lib/storyboard-phases', () => ({
  executePhase1: vi.fn(),
  executePhase2: vi.fn(),
  executePhase2Acting: vi.fn(),
  executePhase3: vi.fn(),
}))
vi.mock('@/lib/workers/handlers/story-to-script', () => ({
  handleStoryToScriptTask: handlerMocks.handleStoryToScriptTask,
}))
vi.mock('@/lib/workers/handlers/script-to-storyboard', () => ({
  handleScriptToStoryboardTask: vi.fn(),
}))
vi.mock('@/lib/workers/handlers/voice-analyze', () => ({ handleVoiceAnalyzeTask: vi.fn() }))
vi.mock('@/lib/workers/handlers/asset-hub-ai-design', () => ({ handleAssetHubAIDesignTask: vi.fn() }))
vi.mock('@/lib/workers/handlers/ai-story-expand', () => ({ handleAiStoryExpandTask: vi.fn() }))
vi.mock('@/lib/workers/handlers/clips-build', () => ({ handleClipsBuildTask: vi.fn() }))
vi.mock('@/lib/workers/handlers/analyze-novel', () => ({ handleAnalyzeNovelTask: vi.fn() }))
vi.mock('@/lib/workers/handlers/screenplay-convert', () => ({ handleScreenplayConvertTask: vi.fn() }))
vi.mock('@/lib/workers/handlers/episode-split', () => ({
  handleEpisodeSplitTask: handlerMocks.handleEpisodeSplitTask,
}))
vi.mock('@/lib/workers/handlers/analyze-global', () => ({ handleAnalyzeGlobalTask: vi.fn() }))
vi.mock('@/lib/workers/handlers/asset-hub-ai-modify', () => ({ handleAssetHubAIModifyTask: vi.fn() }))
vi.mock('@/lib/workers/handlers/reference-to-character', () => ({ handleReferenceToCharacterTask: vi.fn() }))
vi.mock('@/lib/workers/handlers/shot-ai-tasks', () => ({ handleShotAITask: vi.fn() }))
vi.mock('@/lib/workers/handlers/character-profile', () => ({ handleCharacterProfileTask: vi.fn() }))
vi.mock('@/lib/workers/handlers/super-agent-execute', () => ({ handleSuperAgentExecuteTask: vi.fn() }))
vi.mock('@/lib/workers/handlers/export-delivery', () => ({
  handleExportDeliveryTask: handlerMocks.handleExportDeliveryTask,
}))
vi.mock('@/lib/mp/release/build', () => ({
  handleStoryReleaseBuildTask: handlerMocks.handleStoryReleaseBuildTask,
}))
vi.mock('@/lib/workers/handlers/asset-extraction', () => ({ handleAssetExtractionTask: vi.fn() }))
vi.mock('@/lib/workers/handlers/canvas-generation-task-handler', () => ({
  handleCanvasGenerationTask: handlerMocks.handleCanvasGenerationTask,
}))
vi.mock('@/lib/workers/handlers/batch-workflow', () => ({
  handleBatchWorkflowStageTask: handlerMocks.handleBatchWorkflowStageTask,
}))
vi.mock('@/lib/voice/generate-voice-line', () => ({
  generateVoiceLine: handlerMocks.generateVoiceLine,
}))
vi.mock('@/lib/workers/handlers/voice-design', () => ({
  handleVoiceDesignTask: handlerMocks.handleVoiceDesignTask,
}))
vi.mock('@/lib/workers/handlers/toolbox-audio-task-handler', () => ({
  handleToolboxAudioTask: handlerMocks.handleToolboxAudioTask,
}))

function buildJob(params: {
  taskId: string
  type: TaskJobData['type']
  userId?: string
  payload?: Record<string, unknown>
}): Job<TaskJobData> {
  return {
    data: {
      taskId: params.taskId,
      type: params.type,
      locale: 'zh',
      projectId: 'project-1',
      episodeId: 'episode-1',
      targetType: 'NovelPromotionEpisode',
      targetId: 'episode-1',
      payload: params.payload ?? {},
      userId: params.userId ?? 'mgr-1',
    },
  } as unknown as Job<TaskJobData>
}

describe('text & voice worker independent per-actor concurrency', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    workerState.processors.clear()
    configServiceMock.getUserConcurrencyPolicy.mockImplementation(async () => ({
      analysis: 5,
      image: 5,
      video: 5,
      voice: 5,
      cap: 10,
    }))

    const [{ createTextWorker }, { createVoiceWorker }] = await Promise.all([
      import('@/lib/workers/text.worker'),
      import('@/lib/workers/voice.worker'),
    ])
    createTextWorker()
    createVoiceWorker()
  })

  it('createTextWorker gates AI text tasks per subaccount actor independently of manager without cross-blocking', async () => {
    const textProcessor = workerState.processors.get(QUEUE_NAME.TEXT)
    expect(textProcessor).toBeTruthy()

    configServiceMock.getUserConcurrencyPolicy.mockImplementation(async (userId?: string) => ({
      analysis: userId === 'sub-1' ? 2 : userId === 'sub-2' ? 1 : 3,
      image: 5,
      video: 5,
      voice: 5,
      cap: 10,
    }))

    const sub1GateA = deferred<void>()
    const sub1GateB = deferred<void>()
    const sub1GateC = deferred<void>()
    const mgrGate = deferred<void>()
    const started: string[] = []

    handlerMocks.handleEpisodeSplitTask.mockImplementation(async (job?: Job<TaskJobData>) => {
      const taskId = job?.data.taskId ?? ''
      started.push(taskId)
      if (taskId === 'sub1-1') await sub1GateA.promise
      if (taskId === 'sub1-2') await sub1GateB.promise
      if (taskId === 'sub1-3') await sub1GateC.promise
      if (taskId === 'mgr-1') await mgrGate.promise
      return { success: true }
    })

    const sub1Tasks = [
      textProcessor!(buildJob({
        taskId: 'sub1-1',
        type: TASK_TYPE.EPISODE_SPLIT_LLM,
        userId: 'mgr-1',
        payload: { meta: { quotaUserId: 'sub-1' } },
      })),
      textProcessor!(buildJob({
        taskId: 'sub1-2',
        type: TASK_TYPE.EPISODE_SPLIT_LLM,
        userId: 'mgr-1',
        payload: { meta: { quotaUserId: 'sub-1' } },
      })),
      textProcessor!(buildJob({
        taskId: 'sub1-3',
        type: TASK_TYPE.EPISODE_SPLIT_LLM,
        userId: 'mgr-1',
        payload: { meta: { quotaUserId: 'sub-1' } },
      })),
    ]

    const mgrTask = textProcessor!(buildJob({
      taskId: 'mgr-1',
      type: TASK_TYPE.EPISODE_SPLIT_LLM,
      userId: 'mgr-1',
      payload: {},
    }))

    await flushMicrotasks()

    // sub-1 limit is 2 -> sub1-3 is queued, while mgr-1 starts immediately in its own pool
    expect(started).toContain('sub1-1')
    expect(started).toContain('sub1-2')
    expect(started).not.toContain('sub1-3')
    expect(started).toContain('mgr-1')
    expect(getConcurrencyGateSnapshot()['analysis:sub-1']).toEqual({ active: 2, queued: 1 })
    expect(getConcurrencyGateSnapshot()['analysis:mgr-1']).toEqual({ active: 1, queued: 0 })
    expect(configServiceMock.getUserConcurrencyPolicy).toHaveBeenCalledWith('sub-1')
    expect(configServiceMock.getUserConcurrencyPolicy).toHaveBeenCalledWith('mgr-1')

    sub1GateA.resolve()
    await flushMicrotasks()
    expect(started).toContain('sub1-3')

    sub1GateB.resolve()
    sub1GateC.resolve()
    mgrGate.resolve()
    await Promise.all([...sub1Tasks, mgrTask])
    expect(getConcurrencyGateSnapshot()['analysis:sub-1']).toBeUndefined()
    expect(getConcurrencyGateSnapshot()['analysis:mgr-1']).toBeUndefined()
  })

  it('createTextWorker skips gate for WORKFLOW_STAGE_RUN, EXPORT_DELIVERY, and STORY_RELEASE_BUILD to prevent deadlock', async () => {
    const textProcessor = workerState.processors.get(QUEUE_NAME.TEXT)
    expect(textProcessor).toBeTruthy()

    configServiceMock.getUserConcurrencyPolicy.mockResolvedValue({
      analysis: 1,
      image: 5,
      video: 5,
      voice: 5,
      cap: 10,
    })

    const blocker = deferred<void>()
    handlerMocks.handleCanvasGenerationTask.mockImplementationOnce(async () => {
      await blocker.promise
      return { generated: true }
    })

    const holdingSlot = textProcessor!(buildJob({
      taskId: 'canvas-hold',
      type: TASK_TYPE.CANVAS_TEXT_GENERATION,
      userId: 'mgr-1',
      payload: { meta: { quotaUserId: 'sub-deadlock' } },
    }))
    await flushMicrotasks()
    expect(getConcurrencyGateSnapshot()['analysis:sub-deadlock']).toEqual({ active: 1, queued: 0 })

    // All three orchestrator/non-AI task types complete immediately even though sub-deadlock's analysis slot is full
    await expect(textProcessor!(buildJob({
      taskId: 'stage-run-1',
      type: TASK_TYPE.WORKFLOW_STAGE_RUN,
      userId: 'mgr-1',
      payload: { meta: { quotaUserId: 'sub-deadlock' }, batchRunId: 'run-1', executionKey: 'k1', stage: 'storyboard' },
    }))).resolves.toEqual({ outcome: 'waiting_review' })

    await expect(textProcessor!(buildJob({
      taskId: 'export-1',
      type: TASK_TYPE.EXPORT_DELIVERY,
      userId: 'mgr-1',
      payload: { meta: { quotaUserId: 'sub-deadlock' } },
    }))).resolves.toEqual({ exported: true })

    await expect(textProcessor!(buildJob({
      taskId: 'release-1',
      type: TASK_TYPE.STORY_RELEASE_BUILD,
      userId: 'mgr-1',
      payload: { meta: { quotaUserId: 'sub-deadlock' } },
    }))).resolves.toEqual({ built: true })

    expect(handlerMocks.handleBatchWorkflowStageTask).toHaveBeenCalledTimes(1)
    expect(handlerMocks.handleExportDeliveryTask).toHaveBeenCalledTimes(1)
    expect(handlerMocks.handleStoryReleaseBuildTask).toHaveBeenCalledTimes(1)
    // Only the initial CANVAS_TEXT_GENERATION call queried getUserConcurrencyPolicy
    expect(configServiceMock.getUserConcurrencyPolicy).toHaveBeenCalledTimes(1)

    blocker.resolve()
    await holdingSlot
  })

  it('createVoiceWorker gates voice tasks per subaccount actor independently of manager and sibling subaccounts', async () => {
    const voiceProcessor = workerState.processors.get(QUEUE_NAME.VOICE)
    expect(voiceProcessor).toBeTruthy()

    configServiceMock.getUserConcurrencyPolicy.mockImplementation(async (userId?: string) => ({
      analysis: 5,
      image: 5,
      video: 5,
      voice: userId === 'sub-voice-1' ? 1 : 2,
      cap: 10,
    }))

    const sub1GateA = deferred<void>()
    const sub1GateB = deferred<void>()
    const sub2Gate = deferred<void>()
    const events: string[] = []

    handlerMocks.generateVoiceLine.mockImplementation(async (input?: { job?: Job<TaskJobData> }) => {
      const taskId = input?.job?.data.taskId ?? ''
      events.push(`start:${taskId}`)
      if (taskId === 'voice-sub1-1') await sub1GateA.promise
      if (taskId === 'voice-sub1-2') await sub1GateB.promise
      if (taskId === 'voice-sub2-1') await sub2Gate.promise
      events.push(`end:${taskId}`)
      return { lineId: 'line-1', audioUrl: 'cos/line.mp3' }
    })

    const sub1First = voiceProcessor!(buildJob({
      taskId: 'voice-sub1-1',
      type: TASK_TYPE.VOICE_LINE,
      userId: 'mgr-1',
      payload: { lineId: 'line-1', episodeId: 'episode-1', meta: { quotaUserId: 'sub-voice-1' } },
    }))
    const sub1Second = voiceProcessor!(buildJob({
      taskId: 'voice-sub1-2',
      type: TASK_TYPE.VOICE_LINE,
      userId: 'mgr-1',
      payload: { lineId: 'line-2', episodeId: 'episode-1', meta: { quotaUserId: 'sub-voice-1' } },
    }))
    const sub2First = voiceProcessor!(buildJob({
      taskId: 'voice-sub2-1',
      type: TASK_TYPE.VOICE_LINE,
      userId: 'mgr-1',
      payload: { lineId: 'line-3', episodeId: 'episode-1', meta: { quotaUserId: 'sub-voice-2' } },
    }))

    await flushMicrotasks()

    expect(events).toContain('start:voice-sub1-1')
    expect(events).not.toContain('start:voice-sub1-2')
    expect(events).toContain('start:voice-sub2-1')
    expect(getConcurrencyGateSnapshot()['voice:sub-voice-1']).toEqual({ active: 1, queued: 1 })
    expect(getConcurrencyGateSnapshot()['voice:sub-voice-2']).toEqual({ active: 1, queued: 0 })

    sub1GateA.resolve()
    await flushMicrotasks()
    expect(events).toContain('start:voice-sub1-2')

    sub1GateB.resolve()
    sub2Gate.resolve()
    await Promise.all([sub1First, sub1Second, sub2First])

    // Also verifies VOICE_DESIGN and TOOLBOX_AUDIO resolve actorId cleanly
    await voiceProcessor!(buildJob({
      taskId: 'voice-design-sub1',
      type: TASK_TYPE.VOICE_DESIGN,
      userId: 'mgr-1',
      payload: { actorId: 'sub-voice-1' },
    }))
    await voiceProcessor!(buildJob({
      taskId: 'voice-audio-default',
      type: TASK_TYPE.TOOLBOX_AUDIO,
      userId: 'mgr-1',
      payload: {},
    }))

    expect(configServiceMock.getUserConcurrencyPolicy).toHaveBeenCalledWith('sub-voice-1')
    expect(configServiceMock.getUserConcurrencyPolicy).toHaveBeenCalledWith('sub-voice-2')
    expect(configServiceMock.getUserConcurrencyPolicy).toHaveBeenCalledWith('mgr-1')
  })
})
