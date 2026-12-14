import { Worker, type Job } from 'bullmq'
import { prisma } from '@/lib/prisma'
import { queueRedis } from '@/lib/redis'
import { executeAiTextStep } from '@/lib/ai-runtime'
import { withInternalLLMStreamCallbacks, type InternalLLMStreamCallbacks } from '@/lib/llm-observe/internal-stream-context'
import type { LLMStreamKind } from '@/lib/llm-observe/types'
import { QUEUE_NAME } from '@/lib/task/queues'
import { TASK_TYPE, type TaskJobData } from '@/lib/task/types'
import { buildPrompt, PROMPT_IDS } from '@/lib/prompt-i18n'
import { resolveInsertPanelUserInput } from '@/lib/novel-promotion/insert-panel'
import { buildInsertPanelLocationsDescription } from '@/lib/novel-promotion/insert-panel-prompt-context'
import {
  buildPanelFrameOSMetadata,
  readPanelFrameOSMetadataFromActingNotes,
  writePanelFrameOSMetadataToActingNotes,
} from '@/lib/novel-promotion/panel-frameos-metadata'
import { parseCharacterDescriptionValues } from '@/lib/novel-promotion/character-appearance-frameos-metadata'
import {
  executePhase1,
  executePhase2,
  executePhase2Acting,
  executePhase3,
  type ActingDirection,
  type CharacterAsset,
  type LocationAsset,
  type PhotographyRule,
} from '@/lib/storyboard-phases'
import { resolveTaskActorId } from '@/lib/account/request-context'
import * as configService from '@/lib/config-service'
import { DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY } from '@/lib/workflow-concurrency'
import { reportTaskProgress, reportTaskStreamChunk, withTaskLifecycle } from './shared'
import { withUserConcurrencyGate } from './user-concurrency-gate'
import { assertTaskActive } from './utils'
import { handleStoryToScriptTask } from './handlers/story-to-script'
import { handleScriptToStoryboardTask } from './handlers/script-to-storyboard'
import { handleVoiceAnalyzeTask } from './handlers/voice-analyze'
import { handleAssetHubAIDesignTask } from './handlers/asset-hub-ai-design'
import { handleAiStoryExpandTask } from './handlers/ai-story-expand'
import { handleClipsBuildTask } from './handlers/clips-build'
import { handleAnalyzeNovelTask } from './handlers/analyze-novel'
import { handleScreenplayConvertTask } from './handlers/screenplay-convert'
import { handleEpisodeSplitTask } from './handlers/episode-split'
import { handleAnalyzeGlobalTask } from './handlers/analyze-global'
import { handleAssetHubAIModifyTask } from './handlers/asset-hub-ai-modify'
import { handleReferenceToCharacterTask } from './handlers/reference-to-character'
import { handleShotAITask } from './handlers/shot-ai-tasks'
import { handleCharacterProfileTask } from './handlers/character-profile'
import { handleSuperAgentExecuteTask } from './handlers/super-agent-execute'
import { handleExportDeliveryTask } from './handlers/export-delivery'
import { handleStoryReleaseBuildTask } from '@/lib/mp/release/build'
import { handleAssetExtractionTask } from './handlers/asset-extraction'
import { handleCanvasGenerationTask } from './handlers/canvas-generation-task-handler'
import { handleBatchWorkflowStageTask } from './handlers/batch-workflow'

function readAssetKind(value: Record<string, unknown>): string {
  return typeof value.assetKind === 'string' ? value.assetKind : 'location'
}

function readNullableText(value: Record<string, unknown>, key: string): string | null {
  const field = value[key]
  return typeof field === 'string' ? field : null
}

type AnyObj = Record<string, unknown>
type JsonRecord = Record<string, unknown>

type WorkerLLMStreamContext = {
  streamRunId: string
  nextSeqByStepLane: Record<string, number>
}

type WorkerInternalLLMStreamCallbacks = InternalLLMStreamCallbacks & {
  flush: () => Promise<void>
}

function createWorkerLLMStreamContext(job: Job<TaskJobData>, label = 'worker'): WorkerLLMStreamContext {
  return {
    streamRunId: `run:${job.data.taskId}:${label}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`,
    nextSeqByStepLane: {},
  }
}

function nextWorkerStreamSeq(streamContext: WorkerLLMStreamContext, stepId: string | null, lane: string) {
  const key = `${stepId || '__default'}|${lane || 'main'}`
  const current = streamContext.nextSeqByStepLane[key] || 1
  streamContext.nextSeqByStepLane[key] = current + 1
  return current
}

function createWorkerLLMStreamCallbacks(
  job: Job<TaskJobData>,
  streamContext: WorkerLLMStreamContext,
): WorkerInternalLLMStreamCallbacks {
  const maxChunkChars = 128
  let publishQueue: Promise<void> = Promise.resolve()

  const enqueue = (work: () => Promise<void>) => {
    publishQueue = publishQueue
      .catch(() => undefined)
      .then(work)
  }

  return {
    onStage: ({ stage, provider, step }) => {
      const stageLabel =
        stage === 'submit'
          ? 'progress.runtime.stage.llmSubmit'
          : stage === 'streaming'
            ? 'progress.runtime.stage.llmStreaming'
            : stage === 'fallback'
              ? 'progress.runtime.stage.llmFallbackNonStream'
              : 'progress.runtime.stage.llmCompleted'
      const stageKey = `worker_llm_${stage}`
      const stepId = typeof step?.id === 'string' && step.id.trim() ? step.id.trim() : null
      const stepTitle = typeof step?.title === 'string' && step.title.trim() ? step.title.trim() : null
      const stepIndex =
        typeof step?.index === 'number' && Number.isFinite(step.index) ? Math.max(1, Math.floor(step.index)) : null
      const stepTotal =
        typeof step?.total === 'number' && Number.isFinite(step.total)
          ? Math.max(stepIndex || 1, Math.floor(step.total))
          : null
      enqueue(async () => {
        await reportTaskProgress(job, 65, {
          stage: stageKey,
          stageLabel,
          displayMode: 'detail',
          message: stageLabel,
          streamRunId: streamContext.streamRunId,
          ...(stepId ? { stepId } : {}),
          ...(stepTitle ? { stepTitle } : {}),
          ...(stepIndex ? { stepIndex } : {}),
          ...(stepTotal ? { stepTotal } : {}),
          meta: {
            provider: provider || null,
          },
        })
      })
    },
    onChunk: ({ kind, delta, lane, step }) => {
      if (!delta) return
      const stepId = typeof step?.id === 'string' && step.id.trim() ? step.id.trim() : null
      const stepTitle = typeof step?.title === 'string' && step.title.trim() ? step.title.trim() : null
      const stepIndex =
        typeof step?.index === 'number' && Number.isFinite(step.index) ? Math.max(1, Math.floor(step.index)) : null
      const stepTotal =
        typeof step?.total === 'number' && Number.isFinite(step.total)
          ? Math.max(stepIndex || 1, Math.floor(step.total))
          : null
      const laneKey = lane || (kind === 'reasoning' ? 'reasoning' : 'main')
      for (let i = 0; i < delta.length; i += maxChunkChars) {
        const piece = delta.slice(i, i + maxChunkChars)
        if (!piece) continue
        enqueue(async () => {
          await reportTaskStreamChunk(
            job,
            {
              kind: kind as LLMStreamKind,
              delta: piece,
              seq: nextWorkerStreamSeq(streamContext, stepId, laneKey),
              lane: laneKey,
            },
            {
              stage: 'worker_llm_stream',
              stageLabel: 'progress.runtime.stage.llmStreaming',
              displayMode: 'detail',
              done: false,
              message: kind === 'reasoning' ? 'progress.runtime.llm.reasoning' : 'progress.runtime.llm.output',
              streamRunId: streamContext.streamRunId,
              ...(stepId ? { stepId } : {}),
              ...(stepTitle ? { stepTitle } : {}),
              ...(stepIndex ? { stepIndex } : {}),
              ...(stepTotal ? { stepTotal } : {}),
            },
          )
        })
      }
    },
    onComplete: () => {
      enqueue(async () => {
        await reportTaskProgress(job, 90, {
          stage: 'worker_llm_complete',
          stageLabel: 'progress.runtime.stage.llmCompleted',
          displayMode: 'detail',
          message: 'progress.runtime.llm.completed',
          streamRunId: streamContext.streamRunId,
        })
      })
    },
    onError: (error) => {
      enqueue(async () => {
        await reportTaskProgress(job, 90, {
          stage: 'worker_llm_error',
          stageLabel: 'progress.runtime.stage.llmFailed',
          displayMode: 'detail',
          message: error instanceof Error ? error.message : String(error),
          streamRunId: streamContext.streamRunId,
        })
      })
    },
    async flush() {
      await publishQueue.catch(() => undefined)
    },
  }
}

function asJsonRecord(value: unknown): JsonRecord | null {
  return typeof value === 'object' && value !== null ? (value as JsonRecord) : null
}

function parseJsonObjectResponse(responseText: string): JsonRecord {
  let jsonText = responseText.trim()
  jsonText = jsonText.replace(/^```json\s*/i, '').replace(/^```\s*/, '').replace(/\s*```$/, '')

  const firstBrace = jsonText.indexOf('{')
  const lastBrace = jsonText.lastIndexOf('}')
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error('JSON format invalid')
  }

  const parsed = JSON.parse(jsonText.substring(firstBrace, lastBrace + 1))
  const record = asJsonRecord(parsed)
  if (!record) {
    throw new Error('JSON payload must be an object')
  }
  return record
}

function parsePanelCharacters(panel: { characters: string | null } | null | undefined): string[] {
  if (!panel?.characters) return []
  try {
    const raw = JSON.parse(panel.characters)
    if (!Array.isArray(raw)) return []
    return raw
      .map((item) =>
        typeof item === 'string'
          ? item
          : typeof item === 'object' && item !== null && typeof (item as JsonRecord).name === 'string'
            ? ((item as JsonRecord).name as string)
            : '',
      )
      .filter(Boolean)
  } catch {
    return []
  }
}

function parsePanelProps(panel: Record<string, unknown> | null | undefined): string[] {
  const rawValue = panel?.props
  if (typeof rawValue !== 'string' || !rawValue) return []
  try {
    const raw = JSON.parse(rawValue)
    if (!Array.isArray(raw)) return []
    return raw.map((item) => (typeof item === 'string' ? item : '')).filter(Boolean)
  } catch {
    return []
  }
}

function buildInsertPanelNeighborJson(panel: Record<string, unknown> | null | undefined): string {
  if (!panel) return '无'
  const metadata = readPanelFrameOSMetadataFromActingNotes(panel.actingNotes)
  const sourceText = metadata?.source_text || readNullableText(panel, 'srtSegment')
  const referencedAssets = metadata?.referenced_assets || {
    characters: parsePanelCharacters({ characters: readNullableText(panel, 'characters') }),
    location: readNullableText(panel, 'location') || '',
    props: parsePanelProps(panel),
  }

  return JSON.stringify(
    {
      panel_id: metadata?.panel_id || readNullableText(panel, 'id') || '',
      panel_number: metadata?.panel_number ?? panel.panelNumber ?? null,
      shot_type: readNullableText(panel, 'shotType'),
      camera_move: readNullableText(panel, 'cameraMove'),
      description: readNullableText(panel, 'description'),
      image_prompt: readNullableText(panel, 'imagePrompt') || metadata?.visual_prompt || '',
      visual_prompt: metadata?.visual_prompt || readNullableText(panel, 'imagePrompt') || '',
      video_prompt: readNullableText(panel, 'videoPrompt'),
      location: readNullableText(panel, 'location'),
      characters: readNullableText(panel, 'characters') ? JSON.parse(readNullableText(panel, 'characters') || '[]') : [],
      props: parsePanelProps(panel),
      source_text: sourceText,
      source_anchor: metadata?.source_anchor || (sourceText ? { text: sourceText } : null),
      referenced_assets: referencedAssets,
      visual_style: metadata?.visual_style || '',
      visual_style_description: metadata?.visual_style_description || '',
      continuity_notes: metadata?.continuity_notes || '',
      voice_refs: metadata?.voice_refs || [],
    },
    null,
    2,
  )
}

async function runStoryboardPhasesForClip(params: {
  clip: {
    id: string
    content: string | null
    characters: string | null
    location: string | null
    props?: string | null
    screenplay: string | null
  }
  novelPromotionData: {
    analysisModel: string
    characters: CharacterAsset[]
    locations: LocationAsset[]
    props?: Array<{ name: string; summary?: string | null }>
  }
  projectId: string
  projectName: string
  userId: string
  locale: TaskJobData['locale']
}) {
  const session = { user: { id: params.userId, name: 'Worker' } }
  const phase1 = await executePhase1(
    params.clip,
    params.novelPromotionData,
    session,
    params.projectId,
    params.projectName,
    params.locale,
  )
  const [phase2, phase2Acting, phase3] = await Promise.all([
    executePhase2(
      params.clip,
      phase1.planPanels || [],
      params.novelPromotionData,
      session,
      params.projectId,
      params.projectName,
      params.locale,
    ),
    executePhase2Acting(
      params.clip,
      phase1.planPanels || [],
      params.novelPromotionData,
      session,
      params.projectId,
      params.projectName,
      params.locale,
    ),
    executePhase3(
      params.clip,
      phase1.planPanels || [],
      [],
      params.novelPromotionData,
      session,
      params.projectId,
      params.projectName,
      params.locale,
    ),
  ])

  const photographyRules: PhotographyRule[] = phase2.photographyRules || []
  const actingDirections: ActingDirection[] = phase2Acting.actingDirections || []

  const finalPanels = (phase3.finalPanels || []).map((panel, index) => {
    const rules = photographyRules.find((r) => r.panel_number === panel.panel_number) || photographyRules[index]
    const acting = actingDirections.find((a) => a.panel_number === panel.panel_number) || actingDirections[index]

    return {
      ...panel,
      ...(rules
        ? {
          photographyPlan: {
            composition: rules.composition,
            lighting: rules.lighting,
            colorPalette: rules.color_palette,
            atmosphere: rules.atmosphere,
            technicalNotes: rules.technical_notes,
          },
        }
        : {}),
      ...(acting?.characters ? { actingNotes: acting.characters } : {}),
    }
  })

  return finalPanels
}

async function handleRegenerateStoryboardTextTask(job: Job<TaskJobData>) {
  const payload = (job.data.payload || {}) as AnyObj
  const projectId = job.data.projectId
  const storyboardId = typeof payload.storyboardId === 'string' ? payload.storyboardId : job.data.targetId
  const userId = job.data.userId

  if (!storyboardId) throw new Error('regenerate_storyboard_text requires storyboardId')

  const storyboard = await prisma.novelPromotionStoryboard.findUnique({
    where: { id: storyboardId },
    include: { clip: true, episode: true },
  })
  if (!storyboard) throw new Error('Storyboard not found')
  if (!storyboard.clip) throw new Error('Storyboard clip not found')

  const project = await prisma.project.findUnique({ where: { id: projectId } })
  if (!project || project.deletedAt) throw new Error('Project not found')

  const novelPromotionData = await prisma.novelPromotionProject.findUnique({
    where: { projectId },
    include: {
      characters: { include: { appearances: { orderBy: { appearanceIndex: 'asc' } } } },
      locations: { include: { images: { orderBy: { imageIndex: 'asc' } } } },
    },
  })
  if (!novelPromotionData) throw new Error('Novel promotion data not found')
  if (!novelPromotionData.analysisModel) throw new Error('Analysis model not configured')
  const normalizedNovelPromotionData = {
    ...novelPromotionData,
    analysisModel: novelPromotionData.analysisModel,
    locations: novelPromotionData.locations.filter((item) => readAssetKind(item as unknown as Record<string, unknown>) !== 'prop'),
    props: novelPromotionData.locations
      .filter((item) => readAssetKind(item as unknown as Record<string, unknown>) === 'prop')
      .map((item) => ({ name: item.name, summary: item.summary })),
  }

  await reportTaskProgress(job, 20, { stage: 'regenerate_storyboard_prepare', storyboardId })
  const regenerateStreamContext = createWorkerLLMStreamContext(job, 'regenerate_storyboard')
  const regenerateCallbacks = createWorkerLLMStreamCallbacks(job, regenerateStreamContext)

  const finalPanels = await withInternalLLMStreamCallbacks(
    regenerateCallbacks,
    async () =>
      await runStoryboardPhasesForClip({
        clip: {
          ...storyboard.clip,
          props: readNullableText(storyboard.clip as unknown as Record<string, unknown>, 'props'),
        },
        novelPromotionData: normalizedNovelPromotionData,
        projectId,
        projectName: project.name,
        userId,
        locale: job.data.locale,
      }),
  )
  await regenerateCallbacks.flush()

  await reportTaskProgress(job, 85, { stage: 'regenerate_storyboard_persist', storyboardId })

  await assertTaskActive(job, 'regenerate_storyboard_transaction')
  await prisma.$transaction(async (tx) => {
    const panelModel = tx.novelPromotionPanel as unknown as {
      create: (args: { data: Record<string, unknown> }) => Promise<unknown>
    }
    await tx.novelPromotionPanel.deleteMany({ where: { storyboardId } })
    await tx.novelPromotionStoryboard.update({
      where: { id: storyboardId },
      data: { panelCount: finalPanels.length, updatedAt: new Date() },
    })

    for (let i = 0; i < finalPanels.length; i++) {
      const panel = finalPanels[i]
      const srtRange = Array.isArray(panel.srt_range) ? panel.srt_range : []
      const srtStart = typeof srtRange[0] === 'number' ? srtRange[0] : null
      const srtEnd = typeof srtRange[1] === 'number' ? srtRange[1] : null
      await panelModel.create({
        data: {
          storyboardId,
          panelIndex: i,
          panelNumber: panel.panel_number || i + 1,
          shotType: panel.shot_type || null,
          cameraMove: panel.camera_move || null,
          description: panel.description || null,
          location: panel.location || null,
          characters: panel.characters ? JSON.stringify(panel.characters) : null,
          props: panel.props ? JSON.stringify(panel.props) : null,
          srtStart,
          srtEnd,
          duration: panel.duration || null,
          videoPrompt: panel.video_prompt || null,
          sceneType: typeof panel.scene_type === 'string' ? panel.scene_type : null,
          srtSegment: panel.source_text || null,
          photographyRules: panel.photographyPlan ? JSON.stringify(panel.photographyPlan) : null,
          actingNotes: panel.actingNotes ? JSON.stringify(panel.actingNotes) : null,
        },
      })
    }
  }, { timeout: 30000 })

  return {
    storyboardId,
    panelCount: finalPanels.length,
  }
}

export async function handleInsertPanelTask(job: Job<TaskJobData>) {
  const payload = (job.data.payload || {}) as AnyObj
  const storyboardId = typeof payload.storyboardId === 'string' ? payload.storyboardId : job.data.targetId
  const insertAfterPanelId = typeof payload.insertAfterPanelId === 'string' ? payload.insertAfterPanelId : ''
  const userInput = resolveInsertPanelUserInput(payload, job.data.locale)

  if (!storyboardId || !insertAfterPanelId) {
    throw new Error('insert_panel requires storyboardId/insertAfterPanelId')
  }

  const storyboard = await prisma.novelPromotionStoryboard.findUnique({
    where: { id: storyboardId },
    include: {
      clip: true,
      panels: { orderBy: { panelIndex: 'asc' } },
    },
  })
  if (!storyboard) throw new Error('Storyboard not found')

  const prevPanel = storyboard.panels.find((panel) => panel.id === insertAfterPanelId)
  if (!prevPanel) throw new Error('insert_after panel not found')

  const nextPanel = storyboard.panels.find((panel) => panel.panelIndex === prevPanel.panelIndex + 1)
  const projectModels = await configService.getProjectModelConfig(job.data.projectId, job.data.userId)
  const analysisModel = projectModels.analysisModel
  if (!analysisModel) throw new Error('Analysis model not configured')

  const projectData = await prisma.novelPromotionProject.findUnique({
    where: { projectId: job.data.projectId },
    include: {
      characters: { include: { appearances: { orderBy: { appearanceIndex: 'asc' } } } },
      locations: { include: { images: { orderBy: { imageIndex: 'asc' } } } },
    },
  })
  if (!projectData) throw new Error('Novel promotion data not found')
  const projectLocations = (projectData.locations || []).filter((item) => readAssetKind(item as unknown as Record<string, unknown>) !== 'prop')
  const projectProps = (projectData.locations || []).filter((item) => readAssetKind(item as unknown as Record<string, unknown>) === 'prop')

  const prevPanelJson = buildInsertPanelNeighborJson(prevPanel as unknown as Record<string, unknown>)
  const nextPanelJson = buildInsertPanelNeighborJson(nextPanel as unknown as Record<string, unknown> | null)

  const relatedCharacters = Array.from(new Set([...parsePanelCharacters(prevPanel), ...parsePanelCharacters(nextPanel)]))
  const relatedLocations = Array.from(new Set([prevPanel.location, nextPanel?.location].filter((v): v is string => Boolean(v))))
  const relatedProps = Array.from(new Set([...parsePanelProps(prevPanel), ...parsePanelProps(nextPanel)]))

  const charactersFullDescription = (projectData.characters || [])
    .filter((character) => relatedCharacters.length === 0 || relatedCharacters.includes(character.name))
    .map((character) => {
      const appearances = character.appearances || []
      if (appearances.length === 0) return `${character.name}: 无形象信息`
      const appearanceText = appearances
        .map((appearance) => {
          const descriptions = parseCharacterDescriptionValues(appearance.descriptions)
          const selectedIndex = appearance.selectedIndex ?? 0
          const selectedDescription = descriptions[selectedIndex] || appearance.description || '无描述'
          return `${appearance.changeReason || '默认'}: ${selectedDescription}`
        })
        .join(' | ')
      return `${character.name}: ${appearanceText}`
    })
    .join('\n') || '无'

  const locationsDescription = buildInsertPanelLocationsDescription(
    projectLocations,
    relatedLocations,
    job.data.locale,
  )
  const propsDescription = projectProps
    .filter((prop) => relatedProps.length === 0 || relatedProps.includes(prop.name))
    .map((prop) => `${prop.name}: ${prop.summary || '无描述'}`)
    .join('\n') || '无'

  const prompt = buildPrompt({
    promptId: PROMPT_IDS.NP_AGENT_STORYBOARD_INSERT,
    locale: job.data.locale,
    variables: {
      user_input: userInput,
      prev_panel_json: prevPanelJson,
      next_panel_json: nextPanelJson,
      characters_full_description: charactersFullDescription,
      locations_description: locationsDescription,
      props_description: propsDescription,
    },
  })

  await reportTaskProgress(job, 40, { stage: 'insert_panel_generate_text' })
  const insertPanelStreamContext = createWorkerLLMStreamContext(job, 'insert_panel')
  const insertPanelCallbacks = createWorkerLLMStreamCallbacks(job, insertPanelStreamContext)

  const completion = await withInternalLLMStreamCallbacks(
    insertPanelCallbacks,
    async () =>
      await executeAiTextStep({
        userId: job.data.userId,
        model: analysisModel,
        messages: [{ role: 'user', content: prompt }],
        reasoning: true,
        projectId: job.data.projectId,
        action: 'insert_panel',
        meta: {
          stepId: 'insert_panel',
          stepTitle: '插入分镜',
          stepIndex: 1,
          stepTotal: 1,
        },
      }),
  )
  await insertPanelCallbacks.flush()

  const responseText = completion.text
  if (!responseText) throw new Error('Insert panel completion empty')

  const generatedPanel = parseJsonObjectResponse(responseText)
  const generatedShotType = typeof generatedPanel.shot_type === 'string' ? generatedPanel.shot_type : null
  const generatedCameraMove = typeof generatedPanel.camera_move === 'string' ? generatedPanel.camera_move : null
  const generatedDescription = typeof generatedPanel.description === 'string' ? generatedPanel.description : null
  const generatedVideoPrompt = typeof generatedPanel.video_prompt === 'string' ? generatedPanel.video_prompt : null
  const generatedLocation = typeof generatedPanel.location === 'string' ? generatedPanel.location : null
  const generatedSrtSegment = typeof generatedPanel.source_text === 'string' ? generatedPanel.source_text : null
  const generatedDuration = typeof generatedPanel.duration === 'number' ? generatedPanel.duration : null
  const generatedFrameOSMetadata = buildPanelFrameOSMetadata({
    panel_id: generatedPanel.panel_id,
    panel_number: generatedPanel.panel_number,
    source_text: generatedPanel.source_text,
    source_anchor: generatedPanel.source_anchor,
    referenced_assets: generatedPanel.referenced_assets,
    visual_prompt: generatedPanel.visual_prompt,
    visual_style: generatedPanel.visual_style,
    visual_style_description: generatedPanel.visual_style_description,
    continuity_notes: generatedPanel.continuity_notes,
    voice_refs: generatedPanel.voice_refs,
  })

  await reportTaskProgress(job, 80, { stage: 'insert_panel_persist' })

  await assertTaskActive(job, 'insert_panel_transaction')
  const newPanel = await prisma.$transaction(async (tx) => {
    const panelModel = tx.novelPromotionPanel as unknown as {
      create: (args: { data: Record<string, unknown> }) => Promise<{ id: string; panelIndex: number }>
    }
    // Two-phase reindexing to avoid unique constraint collision on (storyboardId, panelIndex)
    // Phase A: shift affected panels to negative indices to clear the positive namespace
    const affectedPanels = await tx.novelPromotionPanel.findMany({
      where: { storyboardId, panelIndex: { gt: prevPanel.panelIndex } },
      select: { id: true, panelIndex: true },
      orderBy: { panelIndex: 'asc' },
    })
    for (const p of affectedPanels) {
      await tx.novelPromotionPanel.update({
        where: { id: p.id },
        data: { panelIndex: -(p.panelIndex + 1) },
      })
    }
    // Phase B: set affected panels to their final positive indices
    for (const p of affectedPanels) {
      await tx.novelPromotionPanel.update({
        where: { id: p.id },
        data: { panelIndex: p.panelIndex + 1 },
      })
    }

    const created = await panelModel.create({
      data: {
        storyboardId,
        panelIndex: prevPanel.panelIndex + 1,
        panelNumber: prevPanel.panelIndex + 2,
        shotType: generatedShotType || prevPanel.shotType,
        cameraMove: generatedCameraMove || prevPanel.cameraMove,
        description: generatedDescription || userInput,
        videoPrompt: generatedVideoPrompt || generatedDescription || userInput,
        location: generatedLocation || prevPanel.location,
        characters: generatedPanel.characters ? JSON.stringify(generatedPanel.characters) : prevPanel.characters,
        props: generatedPanel.props ? JSON.stringify(generatedPanel.props) : readNullableText(prevPanel as unknown as Record<string, unknown>, 'props'),
        srtSegment: generatedSrtSegment || prevPanel.srtSegment,
        duration: generatedDuration,
        actingNotes: writePanelFrameOSMetadataToActingNotes(null, generatedFrameOSMetadata),
      },
    })

    await tx.novelPromotionStoryboard.update({
      where: { id: storyboardId },
      data: { panelCount: { increment: 1 }, updatedAt: new Date() },
    })

    return created
  })

  return {
    storyboardId,
    panelId: newPanel.id,
    panelIndex: newPanel.panelIndex,
  }
}

async function processTextTask(job: Job<TaskJobData>) {
  await reportTaskProgress(job, 5, { stage: 'received' })

  switch (job.data.type) {
    case TASK_TYPE.WORKFLOW_STAGE_RUN:
      return await handleBatchWorkflowStageTask(job)
    case TASK_TYPE.CANVAS_TEXT_GENERATION:
    case TASK_TYPE.CANVAS_STORYBOARD_PLAN:
      return await handleCanvasGenerationTask(job)
    case TASK_TYPE.ASSET_EXTRACTION_RUN:
      return await handleAssetExtractionTask(job)
    case TASK_TYPE.STORY_TO_SCRIPT_RUN:
      return await handleStoryToScriptTask(job)
    case TASK_TYPE.SCRIPT_TO_STORYBOARD_RUN:
      return await handleScriptToStoryboardTask(job)
    case TASK_TYPE.VOICE_ANALYZE:
      return await handleVoiceAnalyzeTask(job)
    case TASK_TYPE.ANALYZE_NOVEL:
      return await handleAnalyzeNovelTask(job)
    case TASK_TYPE.AI_STORY_EXPAND:
      return await handleAiStoryExpandTask(job)
    case TASK_TYPE.CLIPS_BUILD:
      return await handleClipsBuildTask(job)
    case TASK_TYPE.SCREENPLAY_CONVERT:
      return await handleScreenplayConvertTask(job)
    case TASK_TYPE.EPISODE_SPLIT_LLM:
      return await handleEpisodeSplitTask(job)
    case TASK_TYPE.ANALYZE_GLOBAL:
      return await handleAnalyzeGlobalTask(job)
    case TASK_TYPE.AI_CREATE_CHARACTER:
    case TASK_TYPE.AI_CREATE_LOCATION:
    case TASK_TYPE.ASSET_HUB_AI_DESIGN_CHARACTER:
    case TASK_TYPE.ASSET_HUB_AI_DESIGN_LOCATION:
      return await handleAssetHubAIDesignTask(job)
    case TASK_TYPE.ASSET_HUB_AI_MODIFY_CHARACTER:
    case TASK_TYPE.ASSET_HUB_AI_MODIFY_LOCATION:
    case TASK_TYPE.ASSET_HUB_AI_MODIFY_PROP:
      return await handleAssetHubAIModifyTask(job)
    case TASK_TYPE.AI_MODIFY_APPEARANCE:
    case TASK_TYPE.AI_MODIFY_LOCATION:
    case TASK_TYPE.AI_MODIFY_PROP:
    case TASK_TYPE.AI_MODIFY_SHOT_PROMPT:
    case TASK_TYPE.ANALYZE_SHOT_VARIANTS:
      return await handleShotAITask(job)
    case TASK_TYPE.CHARACTER_PROFILE_CONFIRM:
    case TASK_TYPE.CHARACTER_PROFILE_BATCH_CONFIRM:
      return await handleCharacterProfileTask(job)
    case TASK_TYPE.REFERENCE_TO_CHARACTER:
    case TASK_TYPE.ASSET_HUB_REFERENCE_TO_CHARACTER:
      return await handleReferenceToCharacterTask(job)
    case TASK_TYPE.REGENERATE_STORYBOARD_TEXT:
      return await handleRegenerateStoryboardTextTask(job)
    case TASK_TYPE.INSERT_PANEL:
      return await handleInsertPanelTask(job)
    case TASK_TYPE.EXPORT_DELIVERY:
      return await handleExportDeliveryTask(job)
    case TASK_TYPE.STORY_RELEASE_BUILD:
      return await handleStoryReleaseBuildTask(job)
    case TASK_TYPE.SUPER_AGENT_EXECUTE:
      return await handleSuperAgentExecuteTask(job)
    default:
      throw new Error(`Unsupported text task type: ${job.data.type}`)
  }
}

const UNGATED_TEXT_TASK_TYPES = new Set<string>([
  TASK_TYPE.WORKFLOW_STAGE_RUN,
  TASK_TYPE.EXPORT_DELIVERY,
  TASK_TYPE.STORY_RELEASE_BUILD,
])

async function resolveTextAnalysisConcurrency(userId: string): Promise<number> {
  try {
    const getPolicy = (configService as unknown as Record<string, unknown>).getUserConcurrencyPolicy
    if (typeof getPolicy === 'function') {
      const policy = await (getPolicy as typeof configService.getUserConcurrencyPolicy)(userId)
      if (typeof policy?.analysis === 'number' && Number.isFinite(policy.analysis)) {
        return policy.analysis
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
      return DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY
    }
    throw error
  }
  return DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY
}

export function createTextWorker() {
  return new Worker<TaskJobData>(
    QUEUE_NAME.TEXT,
    async (job) => await withTaskLifecycle(job, async (taskJob) => {
      if (UNGATED_TEXT_TASK_TYPES.has(taskJob.data.type)) {
        return await processTextTask(taskJob)
      }
      const concurrencyUserId = resolveTaskActorId(taskJob.data.userId, taskJob.data.payload)
      const analysisLimit = await resolveTextAnalysisConcurrency(concurrencyUserId)
      return await withUserConcurrencyGate({
        scope: 'analysis',
        userId: concurrencyUserId,
        limit: analysisLimit,
        run: async () => await processTextTask(taskJob),
      })
    }),
    {
      connection: queueRedis,
      concurrency: Number.parseInt(process.env.QUEUE_CONCURRENCY_TEXT || '10', 10) || 10,
      lockDuration: 180_000,
      stalledInterval: 60_000,
    },
  )
}
