import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireProjectAuth, isErrorResponse } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { getProjectModelConfig, extractModelKey } from '@/lib/config-service'
import { getPlatformServiceConfigResponse } from '@/lib/platform-services/config'
import { resolveModelKeyForViewer, viewerContextFromSession } from '@/lib/platform-services/model-selection'
import { withTextBilling } from '@/lib/billing/service'
import { createArtifact } from '@/lib/run-runtime/service'
import {
  executeAssetExtraction,
  type AssetExtractionEpisodeInput,
} from '@/lib/novel-promotion/asset-extraction'
import { persistAssetExtractionPackage } from '@/lib/novel-promotion/project-import-pipeline'
import { maybeSubmitLLMTask } from '@/lib/llm-observe/route-task'
import { TASK_TYPE } from '@/lib/task/types'

export const runtime = 'nodejs'

type RequestBody = {
  episodes?: unknown
  model?: unknown
  runId?: unknown
  persist?: unknown
  clearExisting?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function parseBooleanFlag(value: unknown, defaultValue: boolean): boolean {
  if (typeof value === 'boolean') return value
  if (value === 1 || value === '1') return true
  if (value === 0 || value === '0') return false
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'true' || normalized === 'yes' || normalized === 'on') return true
    if (normalized === 'false' || normalized === 'no' || normalized === 'off') return false
  }
  return defaultValue
}

function readEpisodeNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(1, Math.floor(value))
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number.parseInt(value, 10)
    if (Number.isFinite(parsed)) return Math.max(1, parsed)
  }
  return 0
}

function normalizeRequestEpisodes(value: unknown): AssetExtractionEpisodeInput[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item): AssetExtractionEpisodeInput | null => {
      if (!isRecord(item)) return null
      const episodeNumber = readEpisodeNumber(item.episodeNumber)
      const title = readString(item.title) || (episodeNumber ? `第${episodeNumber}集` : '')
      const sourceText = readString(item.sourceText)
      if (!episodeNumber || !sourceText) return null
      return {
        episodeNumber,
        title,
        sourceText,
      }
    })
    .filter((item): item is AssetExtractionEpisodeInput => !!item)
}

async function loadProjectEpisodes(novelPromotionProjectId: string): Promise<AssetExtractionEpisodeInput[]> {
  const episodes = await prisma.novelPromotionEpisode.findMany({
    where: { novelPromotionProjectId },
    orderBy: { episodeNumber: 'asc' },
    select: {
      episodeNumber: true,
      name: true,
      description: true,
      novelText: true,
    },
  })

  return episodes
    .map((episode) => {
      const sourceText = readString(episode.novelText) || readString(episode.description)
      if (!sourceText) return null
      return {
        episodeNumber: episode.episodeNumber,
        title: episode.name || `第${episode.episodeNumber}集`,
        sourceText,
      }
    })
    .filter((item): item is AssetExtractionEpisodeInput => !!item)
}

async function assertRunWritable(params: {
  runId: string
  projectId: string
  userId: string
}) {
  const run = await prisma.graphRun.findUnique({
    where: { id: params.runId },
    select: {
      id: true,
      projectId: true,
      userId: true,
    },
  })
  if (!run || run.projectId !== params.projectId || run.userId !== params.userId) {
    throw new ApiError('NOT_FOUND')
  }
}

export const POST = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) => {
  const { projectId } = await context.params
  const authResult = await requireProjectAuth(projectId)
  if (isErrorResponse(authResult)) return authResult
  const { session, novelData } = authResult

  const body = await request.json().catch(() => ({})) as RequestBody
  const hasRunIdInput = body.runId !== undefined && body.runId !== null && body.runId !== ''
  const runId = readString(body.runId)
  if (hasRunIdInput && !runId) {
    throw new ApiError('NOT_FOUND')
  }
  if (runId) {
    // Checklist #1 (P1): Validate run ownership BEFORE async submission, billing/freeze, LLM execution, or clearExisting DB writes.
    await assertRunWritable({
      runId,
      projectId,
      userId: session.user.id,
    })
  }

  const shouldPersist = parseBooleanFlag(body.persist, true)
  const shouldClearExisting = parseBooleanFlag(body.clearExisting, true)

  const requestEpisodes = normalizeRequestEpisodes(body.episodes)
  const episodes = requestEpisodes.length > 0
    ? requestEpisodes
    : await loadProjectEpisodes(novelData.id)
  if (episodes.length === 0) {
    throw new ApiError('INVALID_PARAMS')
  }

  const config = await getProjectModelConfig(projectId, session.user.id)
  const requestedModel = readString(body.model)
  let authorizedRequestedModel: string | null = null
  if (requestedModel) {
    // BILL-041: Authorize client-requested model through viewer catalog (prevent raw upstream key bypass)
    const platformConfig = getPlatformServiceConfigResponse()
    const modelAccess = resolveModelKeyForViewer(
      platformConfig,
      extractModelKey(requestedModel) || requestedModel,
      'llm',
      viewerContextFromSession(session),
    )
    if (!modelAccess.allowed) {
      throw new ApiError('INVALID_PARAMS', { message: modelAccess.reason || '当前文本模型不可用。' })
    }
    authorizedRequestedModel = modelAccess.modelKey
  }
  const model = authorizedRequestedModel || config.analysisModel
  if (!model) {
    throw new ApiError('INVALID_PARAMS')
  }

  if (requestEpisodes.length === 0) {
    const asyncTaskResponse = await maybeSubmitLLMTask({
      request,
      userId: session.user.id,
      projectId,
      type: TASK_TYPE.ASSET_EXTRACTION_RUN,
      targetType: 'NovelPromotionProject',
      targetId: projectId,
      routePath: `/api/novel-promotion/${projectId}/asset-extraction`,
      body: {
        ...body,
        ...(runId ? { runId } : {}),
        analysisModel: model,
        persist: shouldPersist,
        clearExisting: shouldClearExisting,
        displayMode: 'detail',
      },
      dedupeKey: `asset_extraction_run:${projectId}`,
      priority: 2,
    })
    if (asyncTaskResponse) return asyncTaskResponse
  }

  // BILL-041: Wrap synchronous asset extraction path in withTextBilling so ?sync=1 / inline episodes cannot bypass billing & daily limits
  const estimatedInputChars = episodes.reduce(
    (sum, ep) => sum + (ep.title?.length || 0) + (ep.sourceText?.length || 0),
    0,
  )
  const estimatedInputTokens = Math.max(4000, Math.min(256_000, Math.ceil(estimatedInputChars * 1.5) + 2000))
  const estimatedOutputTokens = Math.max(8000, Math.min(64_000, Math.ceil(episodes.length / 3) * 11_000))
  const result = await withTextBilling(
    session.user.id,
    model,
    estimatedInputTokens,
    estimatedOutputTokens,
    {
      projectId,
      action: 'asset-extraction-sync',
      metadata: { episodeCount: episodes.length },
    },
    async () => await executeAssetExtraction({
      userId: session.user.id,
      projectId,
      model,
      episodes,
    }),
  )

  const persistedAssets = shouldPersist
    ? await persistAssetExtractionPackage({
      projectId,
      package: result.package,
      clearExisting: shouldClearExisting,
      artStylePrompt: readString(novelData.artStylePrompt),
    })
    : null

  let artifact: { id: string; runId: string } | null = null
  if (runId) {
    const saved = await createArtifact({
      runId,
      stepKey: 'asset_extraction',
      artifactType: 'asset_extraction.package',
      refId: projectId,
      payload: result.package as unknown as Record<string, unknown>,
      expectedProjectId: projectId,
      expectedUserId: session.user.id,
    })
    artifact = {
      id: saved.id,
      runId: saved.runId,
    }
  }

  return NextResponse.json({
    package: result.package,
    assets: persistedAssets,
    artifact,
    usage: result.usage,
  })
})
