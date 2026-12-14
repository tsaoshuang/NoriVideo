import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { setAccountActorContext } from '@/lib/account/request-context'
import { getWorkspaceActor, isProjectHiddenFromActor } from '@/lib/collaboration/access'
import { resolveTaskLocale } from '@/lib/task/resolve-locale'
import { getBatchRunById } from '@/lib/batch-workflow/service'
import {
  generateBatchItemVideos,
  selectShotTake,
} from '@/lib/batch-workflow/executor'
import {
  isValidVideoAspectRatioInput,
  type VideoAspectRatio,
  type VideoGenShotOverride,
  type VideoGenStageParams,
  type VideoInputMode,
} from '@/lib/batch-workflow/types'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isValidVideoInputMode(value: unknown): value is VideoInputMode {
  return value === 'text' || value === 'image' || value === 'firstlastframe'
}

function parseStageParamsOverride(raw: unknown): VideoGenStageParams {
  if (!isPlainObject(raw)) {
    throw new ApiError('INVALID_PARAMS', { message: 'stageParamsOverride 必须为对象或 null。' })
  }
  const out: VideoGenStageParams = {}
  if (raw.videoModelKey !== undefined) {
    if (typeof raw.videoModelKey !== 'string' || !raw.videoModelKey.trim()) {
      throw new ApiError('INVALID_PARAMS', { message: 'stageParamsOverride.videoModelKey 必须为非空字符串。' })
    }
    out.videoModelKey = raw.videoModelKey.trim()
  }
  if (raw.aspectRatio !== undefined) {
    if (!isValidVideoAspectRatioInput(raw.aspectRatio)) {
      throw new ApiError('INVALID_PARAMS', { message: 'stageParamsOverride.aspectRatio 无效。' })
    }
    out.aspectRatio = raw.aspectRatio.trim() as VideoAspectRatio
  }
  if (raw.resolution !== undefined) {
    if (typeof raw.resolution !== 'string' || !raw.resolution.trim() || raw.resolution.trim().length > 32) {
      throw new ApiError('INVALID_PARAMS', { message: 'stageParamsOverride.resolution 必须为有效的分辨率字符串。' })
    }
    out.resolution = raw.resolution.trim()
  }
  if (raw.durationSeconds !== undefined) {
    if (
      typeof raw.durationSeconds !== 'number'
      || !Number.isFinite(raw.durationSeconds)
      || raw.durationSeconds <= 0
      || raw.durationSeconds > 120
    ) {
      throw new ApiError('INVALID_PARAMS', { message: 'stageParamsOverride.durationSeconds 必须为 1–120 之间的正数。' })
    }
    out.durationSeconds = raw.durationSeconds
  }
  if (raw.generateAudio !== undefined) {
    if (typeof raw.generateAudio !== 'boolean') {
      throw new ApiError('INVALID_PARAMS', { message: 'stageParamsOverride.generateAudio 必须为布尔值。' })
    }
    out.generateAudio = raw.generateAudio
  }
  if (raw.inputMode !== undefined) {
    if (!isValidVideoInputMode(raw.inputMode)) {
      throw new ApiError('INVALID_PARAMS', { message: 'stageParamsOverride.inputMode 必须为 text、image 或 firstlastframe。' })
    }
    out.inputMode = raw.inputMode
  }
  if (raw.promptExtend !== undefined) {
    if (typeof raw.promptExtend !== 'boolean') {
      throw new ApiError('INVALID_PARAMS', { message: 'stageParamsOverride.promptExtend 必须为布尔值。' })
    }
    out.promptExtend = raw.promptExtend
  }
  if (raw.referenceSyntax !== undefined) {
    if (raw.referenceSyntax !== 'auto' && raw.referenceSyntax !== 'seedance' && raw.referenceSyntax !== 'wan') {
      throw new ApiError('INVALID_PARAMS', { message: 'stageParamsOverride.referenceSyntax 必须为 auto、seedance 或 wan。' })
    }
    out.referenceSyntax = raw.referenceSyntax
  }
  if (raw.customInstruction !== undefined) {
    if (typeof raw.customInstruction !== 'string') {
      throw new ApiError('INVALID_PARAMS', { message: 'stageParamsOverride.customInstruction 必须为字符串。' })
    }
    out.customInstruction = raw.customInstruction
  }
  return out
}

function parseShotOverrides(raw: unknown): Record<string, VideoGenShotOverride> {
  if (!isPlainObject(raw)) {
    throw new ApiError('INVALID_PARAMS', { message: 'shotOverrides 必须为以 shotId 为键的对象。' })
  }
  const out: Record<string, VideoGenShotOverride> = {}
  for (const [rawShotId, entry] of Object.entries(raw)) {
    const shotId = rawShotId.trim()
    if (!shotId) {
      throw new ApiError('INVALID_PARAMS', { message: 'shotOverrides 包含空的 shotId 键。' })
    }
    if (!isPlainObject(entry)) {
      throw new ApiError('INVALID_PARAMS', { message: `shotOverrides.${shotId} 必须为对象。` })
    }
    const cleanOverride: VideoGenShotOverride = {}
    if (entry.videoModelKey !== undefined) {
      if (typeof entry.videoModelKey !== 'string' || !entry.videoModelKey.trim()) {
        throw new ApiError('INVALID_PARAMS', { message: `shotOverrides.${shotId}.videoModelKey 必须为非空字符串。` })
      }
      cleanOverride.videoModelKey = entry.videoModelKey.trim()
    }
    if (entry.durationSeconds !== undefined) {
      if (
        typeof entry.durationSeconds !== 'number'
        || !Number.isFinite(entry.durationSeconds)
        || entry.durationSeconds <= 0
        || entry.durationSeconds > 120
      ) {
        throw new ApiError('INVALID_PARAMS', { message: `shotOverrides.${shotId}.durationSeconds 必须为 1–120 之间的正数。` })
      }
      cleanOverride.durationSeconds = entry.durationSeconds
    }
    if (entry.prompt !== undefined) {
      if (typeof entry.prompt !== 'string') {
        throw new ApiError('INVALID_PARAMS', { message: `shotOverrides.${shotId}.prompt 必须为字符串。` })
      }
      cleanOverride.prompt = entry.prompt
    }
    if (entry.inputMode !== undefined) {
      if (!isValidVideoInputMode(entry.inputMode)) {
        throw new ApiError('INVALID_PARAMS', { message: `shotOverrides.${shotId}.inputMode 必须为 text、image 或 firstlastframe。` })
      }
      cleanOverride.inputMode = entry.inputMode
    }
    if (entry.generateAudio !== undefined) {
      if (typeof entry.generateAudio !== 'boolean') {
        throw new ApiError('INVALID_PARAMS', { message: `shotOverrides.${shotId}.generateAudio 必须为布尔值。` })
      }
      cleanOverride.generateAudio = entry.generateAudio
    }
    out[shotId] = cleanOverride
  }
  return out
}

export const POST = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ runId: string; itemId: string }> },
) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult
  const actor = getWorkspaceActor(authResult.session)
  setAccountActorContext(actor.actorId, actor.workspaceOwnerId)
  const { runId, itemId } = await context.params

  const trimmedRunId = runId?.trim()
  const trimmedItemId = itemId?.trim()
  if (!trimmedRunId || !trimmedItemId) {
    throw new ApiError('INVALID_PARAMS', { message: '缺少 runId 或 itemId 参数。' })
  }

  const existing = await getBatchRunById({
    workspaceOwnerId: actor.workspaceOwnerId,
    runId: trimmedRunId,
    includeItems: false,
  })
  if (!existing) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在或无权操作。' })
  }
  if (await isProjectHiddenFromActor(actor, existing.projectId)) {
    throw new ApiError('FORBIDDEN', { message: '当前账号无权操作该工作流的视频生成。' })
  }

  const body = await request.json().catch(() => null)
  if (!isPlainObject(body)) {
    throw new ApiError('INVALID_PARAMS', { message: '请求体必须为有效的 JSON 对象。' })
  }

  if (body.action === 'generate') {
    let shotIds: string[] | undefined
    if (body.shotIds !== undefined) {
      if (!Array.isArray(body.shotIds) || body.shotIds.some((id) => typeof id !== 'string' || !id.trim())) {
        throw new ApiError('INVALID_PARAMS', { message: 'shotIds 必须为非空字符串数组。' })
      }
      shotIds = body.shotIds.map((id) => (id as string).trim())
    }
    if (body.forceRerun !== undefined && typeof body.forceRerun !== 'boolean') {
      throw new ApiError('INVALID_PARAMS', { message: 'forceRerun 必须为布尔值。' })
    }
    if (body.regenerateAll !== undefined && typeof body.regenerateAll !== 'boolean') {
      throw new ApiError('INVALID_PARAMS', { message: 'regenerateAll 必须为布尔值。' })
    }
    if (body.expectedRevision !== undefined && (typeof body.expectedRevision !== 'number' || !Number.isInteger(body.expectedRevision) || body.expectedRevision < 0)) {
      throw new ApiError('INVALID_PARAMS', { message: 'expectedRevision 必须为非负整数。' })
    }
    let shotOverrides: Record<string, VideoGenShotOverride> | undefined
    if (body.shotOverrides !== undefined) {
      shotOverrides = parseShotOverrides(body.shotOverrides)
    }
    let stageParamsOverride: VideoGenStageParams | null | undefined
    if (body.stageParamsOverride !== undefined) {
      stageParamsOverride = body.stageParamsOverride === null
        ? null
        : parseStageParamsOverride(body.stageParamsOverride)
    }

    const locale = resolveTaskLocale(request, body) ?? 'zh'
    const result = await generateBatchItemVideos({
      workspaceOwnerId: actor.workspaceOwnerId,
      actorId: actor.actorId,
      batchRunId: trimmedRunId,
      itemId: trimmedItemId,
      ...(shotIds !== undefined ? { shotIds } : {}),
      ...(body.regenerateAll !== undefined ? { regenerateAll: body.regenerateAll as boolean } : {}),
      ...(shotOverrides !== undefined ? { shotOverrides } : {}),
      ...(stageParamsOverride !== undefined ? { stageParamsOverride } : {}),
      ...(typeof body.expectedRevision === 'number' ? { expectedRevision: body.expectedRevision } : {}),
      forceRerun: body.forceRerun === true,
      locale,
    })

    return NextResponse.json({
      run: result.run,
      item: result.item,
      stage: result.stage,
      outcome: result.outcome,
      stageOutcome: result.outcome,
    })
  }

  if (body.action === 'select_take') {
    const shotId = typeof body.shotId === 'string' ? body.shotId.trim() : ''
    if (!shotId) {
      throw new ApiError('INVALID_PARAMS', { message: '缺少目标镜头标识（shotId）。' })
    }
    if (typeof body.takeIndex !== 'number' || !Number.isInteger(body.takeIndex) || body.takeIndex < 0) {
      throw new ApiError('INVALID_PARAMS', { message: 'takeIndex 必须为非负整数。' })
    }
    if (
      body.expectedRevision !== undefined
      && (typeof body.expectedRevision !== 'number' || !Number.isInteger(body.expectedRevision) || body.expectedRevision < 0)
    ) {
      throw new ApiError('INVALID_PARAMS', { message: 'expectedRevision 必须为非负整数。' })
    }

    const result = await selectShotTake({
      workspaceOwnerId: actor.workspaceOwnerId,
      batchRunId: trimmedRunId,
      itemId: trimmedItemId,
      shotId,
      takeIndex: body.takeIndex,
      ...(typeof body.expectedRevision === 'number' ? { expectedRevision: body.expectedRevision } : {}),
    })

    return NextResponse.json({
      run: result.run,
      item: result.item,
    })
  }

  throw new ApiError('INVALID_PARAMS', { message: 'action 必须为 generate 或 select_take。' })
})
