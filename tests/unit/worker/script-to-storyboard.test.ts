import type { Job } from 'bullmq'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TASK_TYPE, type TaskJobData } from '@/lib/task/types'

type VoiceLineInput = {
  lineIndex: number
  speaker: string
  content: string
  emotionStrength: number
  matchedPanel: {
    storyboardId: string
    panelIndex: number
  }
}

const reportTaskProgressMock = vi.hoisted(() => vi.fn(async () => undefined))
const assertTaskActiveMock = vi.hoisted(() => vi.fn(async () => undefined))
const chatCompletionMock = vi.hoisted(() => vi.fn(async () => ({ responseId: 'resp-1' })))
const getCompletionPartsMock = vi.hoisted(() => vi.fn(() => ({ text: 'voice lines json', reasoning: '' })))
const withInternalLLMStreamCallbacksMock = vi.hoisted(() =>
  vi.fn(async (_callbacks: unknown, fn: () => Promise<unknown>) => await fn()),
)
const resolveProjectModelCapabilityGenerationOptionsMock = vi.hoisted(() =>
  vi.fn(async () => ({ reasoningEffort: 'high' })),
)
const runScriptToStoryboardOrchestratorMock = vi.hoisted(() =>
  vi.fn(async () => ({
    clipPanels: [
      {
        clipId: 'clip-1',
        clipIndex: 0,
        finalPanels: [
          {
            panel_number: 1,
            shot_type: 'close-up',
            camera_move: 'static',
            description: 'panel desc',
            video_prompt: 'panel prompt',
            location: 'room',
            characters: ['Narrator'],
          },
        ],
      },
    ],
    summary: {
      totalPanelCount: 1,
      totalStepCount: 4,
    },
  })),
)
const parseVoiceLinesJsonMock = vi.hoisted(() => vi.fn())
const persistStoryboardOutputsMock = vi.hoisted(() => vi.fn())
const parseStoryboardRetryTargetMock = vi.hoisted(() => vi.fn())
const runScriptToStoryboardAtomicRetryMock = vi.hoisted(() => vi.fn())
const buildEpisodeStoryboardWorkflowWithLlmMock = vi.hoisted(() => vi.fn())
const buildEpisodeStoryboardClipPlansMock = vi.hoisted(() => vi.fn())
const syncProjectAssignmentsForProjectMock = vi.hoisted(() => vi.fn(async () => undefined))
const workflowLeaseMock = vi.hoisted(() => ({
  assertWorkflowRunActive: vi.fn(async () => undefined),
  withWorkflowRunLease: vi.fn(async (params: { run: () => Promise<unknown> }) => ({
    claimed: true,
    result: await params.run(),
  })),
}))

const txState = vi.hoisted(() => ({
  createdRows: [] as Array<Record<string, unknown>>,
  deletedWhereClauses: [] as Array<Record<string, unknown>>,
}))

const prismaMock = vi.hoisted(() => ({
  project: {
    findUnique: vi.fn(),
  },
  novelPromotionProject: {
    findUnique: vi.fn(),
  },
  novelPromotionEpisode: {
    findUnique: vi.fn(),
  },
  novelPromotionClip: {
    create: vi.fn(),
    update: vi.fn(),
    deleteMany: vi.fn(),
  },
  $transaction: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))

vi.mock('@/lib/llm-client', () => ({
  chatCompletion: chatCompletionMock,
  getCompletionParts: getCompletionPartsMock,
  getCompletionContent: vi.fn(() => 'voice lines json'),
}))

vi.mock('@/lib/config-service', () => ({
  resolveProjectModelCapabilityGenerationOptions: resolveProjectModelCapabilityGenerationOptionsMock,
  getUserWorkflowConcurrencyConfig: vi.fn(async () => ({
    analysis: 2,
    image: 5,
    video: 5,
  })),
}))

vi.mock('@/lib/llm-observe/internal-stream-context', () => ({
  withInternalLLMStreamCallbacks: withInternalLLMStreamCallbacksMock,
}))

vi.mock('@/lib/logging/semantic', () => ({
  logAIAnalysis: vi.fn(),
}))

vi.mock('@/lib/logging/file-writer', () => ({
  onProjectNameAvailable: vi.fn(),
}))

vi.mock('@/lib/constants', () => ({
  buildCharactersIntroduction: vi.fn(() => 'characters-introduction'),
  buildCharacterVoiceContext: vi.fn(() => 'character-voice-context'),
}))

vi.mock('@/lib/workers/shared', () => ({
  reportTaskProgress: reportTaskProgressMock,
}))

vi.mock('@/lib/workers/utils', () => ({
  assertTaskActive: assertTaskActiveMock,
}))

vi.mock('@/lib/novel-promotion/script-to-storyboard/orchestrator', () => ({
  runScriptToStoryboardOrchestrator: runScriptToStoryboardOrchestratorMock,
  JsonParseError: class JsonParseError extends Error {
    rawText: string

    constructor(message: string, rawText: string) {
      super(message)
      this.name = 'JsonParseError'
      this.rawText = rawText
    }
  },
}))
vi.mock('@/lib/novel-promotion/episode-storyboard-workflow', () => ({
  EPISODE_STORYBOARD_PROMPT_PROFILE: 'short-drama-cinematic-v1',
  buildEpisodeStoryboardWorkflowWithLlm: buildEpisodeStoryboardWorkflowWithLlmMock,
}))
vi.mock('@/lib/novel-promotion/episode-storyboard-panels', () => ({
  buildEpisodeStoryboardClipPlans: buildEpisodeStoryboardClipPlansMock,
}))
vi.mock('@/lib/workers/handlers/llm-stream', () => ({
  createWorkerLLMStreamContext: vi.fn(() => ({ streamRunId: 'run-1', nextSeqByStepLane: {} })),
  createWorkerLLMStreamCallbacks: vi.fn(() => ({
    onStage: vi.fn(),
    onChunk: vi.fn(),
    onComplete: vi.fn(),
    onError: vi.fn(),
    flush: vi.fn(async () => undefined),
  })),
}))

vi.mock('@/lib/prompt-i18n', () => ({
  PROMPT_IDS: {
    NP_AGENT_STORYBOARD_PLAN: 'plan',
    NP_AGENT_CINEMATOGRAPHER: 'cinematographer',
    NP_AGENT_ACTING_DIRECTION: 'acting',
    NP_AGENT_STORYBOARD_DETAIL: 'detail',
    NP_VOICE_ANALYSIS: 'voice-analysis',
  },
  getPromptTemplate: vi.fn(() => 'prompt-template'),
  buildPrompt: vi.fn(() => 'voice-analysis-prompt'),
}))

vi.mock('@/lib/workers/handlers/script-to-storyboard-helpers', () => ({
  asJsonRecord: (value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    return value as Record<string, unknown>
  },
  buildStoryboardJsonFromClipPanels: vi.fn(() => '[]'),
  parseEffort: vi.fn(() => null),
  parseTemperature: vi.fn(() => 0.7),
  parseVoiceLinesJson: parseVoiceLinesJsonMock,
  persistStoryboardOutputs: persistStoryboardOutputsMock,
  toPositiveInt: (value: unknown) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null
    const n = Math.floor(value)
    return n > 0 ? n : null
  },
}))
vi.mock('@/lib/workers/handlers/script-to-storyboard-atomic-retry', () => ({
  parseStoryboardRetryTarget: parseStoryboardRetryTargetMock,
  runScriptToStoryboardAtomicRetry: runScriptToStoryboardAtomicRetryMock,
}))
vi.mock('@/lib/run-runtime/workflow-lease', () => workflowLeaseMock)
vi.mock('@/lib/collaboration/assignments', () => ({
  syncProjectAssignmentsForProject: syncProjectAssignmentsForProjectMock,
}))

import { handleScriptToStoryboardTask } from '@/lib/workers/handlers/script-to-storyboard'

function buildJob(payload: Record<string, unknown>, episodeId: string | null = 'episode-1'): Job<TaskJobData> {
  const runId = typeof payload.runId === 'string' && payload.runId.trim() ? payload.runId.trim() : 'run-test-storyboard'
  const payloadMeta = payload.meta && typeof payload.meta === 'object' && !Array.isArray(payload.meta)
    ? (payload.meta as Record<string, unknown>)
    : {}
  const normalizedPayload: Record<string, unknown> = {
    ...payload,
    runId,
    meta: {
      ...payloadMeta,
      runId,
    },
  }
  return {
    data: {
      taskId: 'task-1',
      type: TASK_TYPE.SCRIPT_TO_STORYBOARD_RUN,
      locale: 'zh',
      projectId: 'project-1',
      episodeId,
      targetType: 'NovelPromotionEpisode',
      targetId: 'episode-1',
      payload: normalizedPayload,
      userId: 'user-1',
    },
  } as unknown as Job<TaskJobData>
}

function baseVoiceRows(): VoiceLineInput[] {
  return [
    {
      lineIndex: 1,
      speaker: 'Narrator',
      content: 'Hello world',
      emotionStrength: 0.8,
      matchedPanel: {
        storyboardId: 'storyboard-1',
        panelIndex: 1,
      },
    },
  ]
}

describe('worker script-to-storyboard behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    txState.createdRows = []
    txState.deletedWhereClauses = []
    parseStoryboardRetryTargetMock.mockReturnValue(null)
    runScriptToStoryboardAtomicRetryMock.mockReset()

    prismaMock.project.findUnique.mockResolvedValue({
      id: 'project-1',
      name: 'Project One',
      userId: 'workspace-owner-1',
    })

    prismaMock.novelPromotionProject.findUnique.mockResolvedValue({
      id: 'np-project-1',
      analysisModel: 'llm::analysis-model',
      characters: [{ id: 'char-1', name: 'Narrator' }],
      locations: [{ id: 'loc-1', name: 'Office' }],
    })

    prismaMock.novelPromotionEpisode.findUnique.mockResolvedValue({
      id: 'episode-1',
      novelPromotionProjectId: 'np-project-1',
      novelText: 'A complete chapter text for voice analyze.',
      clips: [
        {
          id: 'clip-1',
          content: 'clip content',
          characters: JSON.stringify(['Narrator']),
          location: 'Office',
          screenplay: JSON.stringify({ scenes: [{ content: 'Screenplay text' }] }),
        },
      ],
    })
    prismaMock.novelPromotionClip.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'clip-auto-1',
      ...data,
    }))

    prismaMock.$transaction.mockImplementation(async (operation: (tx: typeof prismaMock) => Promise<unknown>) => (
      await operation(prismaMock)
    ))
    buildEpisodeStoryboardWorkflowWithLlmMock.mockResolvedValue({
      episodeNumber: 1,
      segmentFunctions: ['开场钩子'],
      scenes: [{
        sceneId: 'S01',
        location: 'Office',
        segmentIds: ['S01-SEG01'],
        totalDurationSeconds: 8,
      }],
      segments: [{
        segmentId: 'S01-SEG01',
        functionLabel: '开场钩子',
        sourceText: 'A complete chapter text for voice analyze.',
        location: 'Office',
        durationSeconds: 8,
        emotionalIntent: '建立钩子',
        storyQuestion: '接下来会怎样',
        transitionOut: '进入下一段',
        characters: [{ name: 'Narrator' }],
        props: [],
        videoPrompt: 'precise wrapped prompt',
      }],
    })
    buildEpisodeStoryboardClipPlansMock.mockReturnValue([{
      id: 'clip-cinematic-1',
      start: 0,
      end: 1,
      duration: 8,
      summary: 'Office · 开场钩子',
      location: 'Office',
      content: 'precise wrapped prompt',
      characters: JSON.stringify(['Narrator']),
      props: null,
      startText: 'A complete chapter text for voice analyze.',
      endText: 'A complete chapter text for voice analyze.',
      shotCount: 1,
      screenplay: JSON.stringify({ source: 'episode-storyboard-cinematic-v1' }),
      finalPanels: [{
        panel_id: 'S01-SEG01',
        panel_number: 1,
        description: '开场钩子',
        source_text: 'A complete chapter text for voice analyze.',
        location: 'Office',
        characters: ['Narrator'],
        props: [],
        video_prompt: '开场状态：\n环境：\n@Office\n站位关系：\n@Narrator：站在中央。\n灯光：冷白主光。\n\nShot 1\nduration: 3.0s\n镜头：近景。\n画面：\n@Narrator抬头。\n光影：高反差。',
        duration: 8,
      }],
    }])

    persistStoryboardOutputsMock.mockImplementation(async ({ voiceLineRows }: { voiceLineRows: VoiceLineInput[] | null }) => {
      const rows = voiceLineRows || []
      txState.createdRows = rows.map((row) => ({
        episodeId: 'episode-1',
        lineIndex: row.lineIndex,
        speaker: row.speaker,
        content: row.content,
        emotionStrength: row.emotionStrength,
        matchedPanelId: 'panel-1',
        matchedStoryboardId: 'storyboard-1',
        matchedPanelIndex: row.matchedPanel.panelIndex,
      }))
      txState.deletedWhereClauses = [
        rows.length === 0
          ? { episodeId: 'episode-1' }
          : {
            episodeId: 'episode-1',
            lineIndex: {
              notIn: rows.map((row) => row.lineIndex),
            },
          },
      ]
      return {
        persistedStoryboards: [
          {
            storyboardId: 'storyboard-1',
            clipId: 'clip-1',
            panels: [{ id: 'panel-1', panelIndex: 1 }],
          },
        ],
        voiceLineCount: rows.length,
      }
    })

    parseVoiceLinesJsonMock.mockReturnValue(baseVoiceRows())
  })

  it('缺少 episodeId -> 显式失败', async () => {
    const job = buildJob({}, null)
    await expect(handleScriptToStoryboardTask(job)).rejects.toThrow('episodeId is required')
  })

  it('成功路径: 写入 voice line 时包含 matchedPanel 映射后的 panelId', async () => {
    const job = buildJob({ episodeId: 'episode-1' })

    const result = await handleScriptToStoryboardTask(job)

    expect(result).toEqual({
      episodeId: 'episode-1',
      storyboardCount: 1,
      panelCount: 1,
      voiceLineCount: 1,
    })
    expect(syncProjectAssignmentsForProjectMock).toHaveBeenCalledWith({
      projectId: 'project-1',
      workspaceOwnerId: 'workspace-owner-1',
    })

    expect(txState.createdRows).toHaveLength(1)
    expect(txState.createdRows[0]).toEqual(expect.objectContaining({
      episodeId: 'episode-1',
      lineIndex: 1,
      speaker: 'Narrator',
      content: 'Hello world',
      emotionStrength: 0.8,
      matchedPanelId: 'panel-1',
      matchedStoryboardId: 'storyboard-1',
      matchedPanelIndex: 1,
    }))
    expect(txState.deletedWhereClauses[0]).toEqual({
      episodeId: 'episode-1',
      lineIndex: {
        notIn: [1],
      },
    })
  })

  it('旧链路没有 clips 时不再创建会破坏语义的整集 fallback clip', async () => {
    prismaMock.novelPromotionEpisode.findUnique.mockResolvedValue({
      id: 'episode-1',
      name: 'Episode One',
      description: 'Single episode description',
      novelPromotionProjectId: 'np-project-1',
      novelText: 'A complete chapter text for voice analyze.',
      clips: [],
    })

    const job = buildJob({ episodeId: 'episode-1' })
    const result = await handleScriptToStoryboardTask(job)

    expect(prismaMock.novelPromotionClip.create).not.toHaveBeenCalled()
    expect(runScriptToStoryboardOrchestratorMock).toHaveBeenCalledWith(expect.objectContaining({
      clips: [],
    }))
    expect(reportTaskProgressMock).not.toHaveBeenCalledWith(job, 8, expect.objectContaining({
      stage: 'script_to_storyboard_prepare_clip',
    }))
    expect(result).toEqual(expect.objectContaining({
      episodeId: 'episode-1',
      storyboardCount: 1,
    }))
  })

  it('已有 clip 的纯文本 screenplay 按原文容错，不再包装成伪结构化 JSON', async () => {
    prismaMock.novelPromotionEpisode.findUnique.mockResolvedValue({
      id: 'episode-1',
      novelPromotionProjectId: 'np-project-1',
      novelText: 'Episode source text',
      clips: [
        {
          id: 'clip-legacy',
          summary: 'Legacy clip',
          content: 'Legacy clip content',
          characters: JSON.stringify(['Narrator']),
          location: 'Office',
          screenplay: 'Legacy screenplay plain text',
        },
      ],
    })

    await handleScriptToStoryboardTask(buildJob({ episodeId: 'episode-1' }))

    expect(prismaMock.novelPromotionClip.update).not.toHaveBeenCalled()
    expect(runScriptToStoryboardOrchestratorMock).toHaveBeenCalledWith(expect.objectContaining({
      clips: [expect.objectContaining({
        id: 'clip-legacy',
        screenplay: 'Legacy screenplay plain text',
      })],
    }))
  })

  it('FrameOS 入口使用 Scene/Segment 精细提示词链路并替换旧 clips', async () => {
    const result = await handleScriptToStoryboardTask(buildJob({
      episodeId: 'episode-1',
      storyboardPromptProfile: 'short-drama-cinematic-v1',
    }))

    expect(buildEpisodeStoryboardWorkflowWithLlmMock).toHaveBeenCalledTimes(1)
    expect(buildEpisodeStoryboardClipPlansMock).toHaveBeenCalledTimes(1)
    expect(runScriptToStoryboardOrchestratorMock).not.toHaveBeenCalled()
    expect(prismaMock.novelPromotionClip.deleteMany).toHaveBeenCalledWith({
      where: { episodeId: 'episode-1' },
    })
    expect(prismaMock.novelPromotionClip.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        id: 'clip-cinematic-1',
        episodeId: 'episode-1',
        screenplay: expect.stringContaining('episode-storyboard-cinematic-v1'),
      }),
    })
    expect(persistStoryboardOutputsMock).toHaveBeenCalledWith(expect.objectContaining({
      clipPanels: [expect.objectContaining({
        clipId: 'clip-cinematic-1',
        finalPanels: [expect.objectContaining({
          video_prompt: expect.stringContaining('开场状态：\n环境：\n@Office'),
        })],
      })],
    }))
    expect(result).toEqual(expect.objectContaining({
      episodeId: 'episode-1',
      panelCount: 1,
    }))
  })

  it('已有合法 screenplay JSON 保持原值且不触发修复写入', async () => {
    const validScreenplay = '{\n  "scenes": [{"heading":"Office"}]\n}'
    prismaMock.novelPromotionEpisode.findUnique.mockResolvedValue({
      id: 'episode-1',
      novelPromotionProjectId: 'np-project-1',
      novelText: 'Episode source text',
      clips: [
        {
          id: 'clip-valid',
          summary: 'Valid clip',
          content: 'Valid clip content',
          characters: JSON.stringify(['Narrator']),
          location: 'Office',
          screenplay: validScreenplay,
        },
      ],
    })

    await handleScriptToStoryboardTask(buildJob({ episodeId: 'episode-1' }))

    expect(prismaMock.novelPromotionClip.update).not.toHaveBeenCalled()
    expect(runScriptToStoryboardOrchestratorMock).toHaveBeenCalledWith(expect.objectContaining({
      clips: [expect.objectContaining({ screenplay: validScreenplay })],
    }))
  })

  it('voice 解析失败后会重试一次再成功', async () => {
    parseVoiceLinesJsonMock
      .mockImplementationOnce(() => {
        throw new Error('invalid voice json')
      })
      .mockImplementationOnce(() => baseVoiceRows())

    const job = buildJob({ episodeId: 'episode-1' })
    const result = await handleScriptToStoryboardTask(job)

    expect(result).toEqual(expect.objectContaining({
      episodeId: 'episode-1',
      voiceLineCount: 1,
    }))
    expect(chatCompletionMock).toHaveBeenCalledTimes(2)
    expect(parseVoiceLinesJsonMock).toHaveBeenCalledTimes(2)
    expect(withInternalLLMStreamCallbacksMock).toHaveBeenCalledTimes(3)
    const firstChatCall = chatCompletionMock.mock.calls[0] as unknown as [unknown, unknown, unknown, Record<string, unknown>] | undefined
    expect(firstChatCall?.[3]).toEqual(expect.objectContaining({
      action: 'voice_analyze',
      streamStepId: 'voice_analyze',
      streamStepAttempt: 1,
    }))
    const secondChatCall = chatCompletionMock.mock.calls[1] as unknown as [unknown, unknown, unknown, Record<string, unknown>] | undefined
    expect(secondChatCall?.[3]).toEqual(expect.objectContaining({
      action: 'voice_analyze',
      streamStepId: 'voice_analyze',
      streamStepAttempt: 2,
    }))
    expect(reportTaskProgressMock).toHaveBeenCalledWith(
      job,
      84,
      expect.objectContaining({
        stage: 'script_to_storyboard_step',
        stepId: 'voice_analyze',
        stepAttempt: 2,
        message: '台词分析失败，准备重试 (2/2)',
      }),
    )
  })

  it('空台词数组 -> 成功完成并清空旧台词', async () => {
    parseVoiceLinesJsonMock.mockReturnValue([])

    const job = buildJob({ episodeId: 'episode-1' })
    const result = await handleScriptToStoryboardTask(job)

    expect(result).toEqual({
      episodeId: 'episode-1',
      storyboardCount: 1,
      panelCount: 1,
      voiceLineCount: 0,
    })
    expect(txState.createdRows).toEqual([])
    expect(txState.deletedWhereClauses[0]).toEqual({
      episodeId: 'episode-1',
    })
  })

  it('phase 级重试: 仅执行原子 phase，不走整图重跑', async () => {
    parseStoryboardRetryTargetMock.mockReturnValue({
      stepKey: 'clip_clip-1_phase3_detail',
      clipId: 'clip-1',
      phase: 'phase3_detail',
    })
    runScriptToStoryboardAtomicRetryMock.mockResolvedValue({
      clipPanels: [
        {
          clipId: 'clip-1',
          clipIndex: 1,
          finalPanels: [
            {
              panel_number: 1,
              description: 'phase3 retry panel',
              location: 'Office',
            },
          ],
        },
      ],
      phase1PanelsByClipId: {},
      phase2CinematographyByClipId: {},
      phase2ActingByClipId: {},
      phase3PanelsByClipId: {
        'clip-1': [
          {
            panel_number: 1,
            description: 'phase3 retry panel',
            location: 'Office',
          },
        ],
      },
      totalPanelCount: 1,
      totalStepCount: 6,
    })

    const job = buildJob({
      episodeId: 'episode-1',
      retryStepKey: 'clip_clip-1_phase3_detail',
      retryStepAttempt: 2,
    })
    const result = await handleScriptToStoryboardTask(job)

    expect(result).toEqual({
      episodeId: 'episode-1',
      storyboardCount: 1,
      panelCount: 1,
      voiceLineCount: 0,
      retryStepKey: 'clip_clip-1_phase3_detail',
    })
    expect(runScriptToStoryboardAtomicRetryMock).toHaveBeenCalledTimes(1)
    expect(runScriptToStoryboardOrchestratorMock).not.toHaveBeenCalled()
    expect(persistStoryboardOutputsMock).toHaveBeenCalledWith({
      episodeId: 'episode-1',
      clipPanels: [
        {
          clipId: 'clip-1',
          clipIndex: 1,
          finalPanels: [
            {
              panel_number: 1,
              description: 'phase3 retry panel',
              location: 'Office',
            },
          ],
        },
      ],
      voiceLineRows: null,
    })
  })

  it('uses subaccount payload.meta.quotaUserId when resolving workflow analysis concurrency', async () => {
    const { getUserWorkflowConcurrencyConfig } = await import('@/lib/config-service')
    vi.mocked(getUserWorkflowConcurrencyConfig).mockResolvedValueOnce({
      analysis: 8,
      image: 5,
      video: 5,
    })

    const job = buildJob({
      episodeId: 'episode-1',
      meta: { quotaUserId: 'sub-actor-8' },
    })
    await handleScriptToStoryboardTask(job)

    expect(getUserWorkflowConcurrencyConfig).toHaveBeenCalledWith('sub-actor-8')
    expect(getUserWorkflowConcurrencyConfig).not.toHaveBeenCalledWith('user-1')
    expect(runScriptToStoryboardOrchestratorMock).toHaveBeenCalledWith(expect.objectContaining({
      concurrency: 8,
    }))
  })
})
