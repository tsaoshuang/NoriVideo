import { NextRequest } from 'next/server'
import { workflowJson } from '@/lib/batch-workflow/workflow-response'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth, type AuthSession } from '@/lib/api-auth'
import { hasAccountPermissions, isManagementRole, normalizeAccountRole } from '@/lib/account/permissions'
import { setAccountActorContext } from '@/lib/account/request-context'
import { getWorkspaceActor, isProjectHiddenFromActor } from '@/lib/collaboration/access'
import { resolveTaskLocale } from '@/lib/task/resolve-locale'
import { getBatchRunById } from '@/lib/batch-workflow/service'
import { runBatchItemStage } from '@/lib/batch-workflow/executor'
import { isWorkflowStage, type StageParams, type VideoGenShotOverride } from '@/lib/batch-workflow/types'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isWorkflowAdmin(session: AuthSession): boolean {
  const role = normalizeAccountRole(session.user.role)
  return isManagementRole(role) && hasAccountPermissions(session.user, ['admin'])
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
    throw new ApiError('FORBIDDEN', { message: '当前账号无权执行该工作流环节。' })
  }

  const body = await request.json().catch(() => null)
  if (!isPlainObject(body)) {
    throw new ApiError('INVALID_PARAMS', { message: '请求体必须为有效的 JSON 对象。' })
  }

  if (!isWorkflowStage(body.stage)) {
    throw new ApiError('INVALID_PARAMS', {
      message: '请指定有效的执行阶段（stage：script_analysis / script_rewrite / asset_extraction / storyboard / video_gen）。',
    })
  }
  const { assertAdmission } = await import('@/lib/system/maintenance')
  await assertAdmission(body.stage === 'video_gen' ? 'video' : body.stage === 'asset_extraction' ? 'workflow' : 'text')
  if (body.skillIdOverride !== undefined && body.skillIdOverride !== null && typeof body.skillIdOverride !== 'string') {
    throw new ApiError('INVALID_PARAMS', { message: 'skillIdOverride 必须为字符串或 null。' })
  }
  if (body.skillSlugOverride !== undefined && body.skillSlugOverride !== null && typeof body.skillSlugOverride !== 'string') {
    throw new ApiError('INVALID_PARAMS', { message: 'skillSlugOverride 必须为字符串或 null。' })
  }
  if (body.stageParamsOverride !== undefined && body.stageParamsOverride !== null && !isPlainObject(body.stageParamsOverride)) {
    throw new ApiError('INVALID_PARAMS', { message: 'stageParamsOverride 必须为对象或 null。' })
  }
  if (
    isPlainObject(body.stageParamsOverride)
    && body.stageParamsOverride.targetDurationSec !== undefined
    && body.stageParamsOverride.targetDurationSec !== null
    && (typeof body.stageParamsOverride.targetDurationSec !== 'number'
      || !Number.isFinite(body.stageParamsOverride.targetDurationSec)
      || body.stageParamsOverride.targetDurationSec <= 0)
  ) {
    throw new ApiError('INVALID_PARAMS', { message: 'targetDurationSec 必须为正数或 null（跟随原片）。' })
  }
  if (
    isPlainObject(body.stageParamsOverride)
    && body.stageParamsOverride.maxShotDurationSec !== undefined
    && body.stageParamsOverride.maxShotDurationSec !== null
    && (typeof body.stageParamsOverride.maxShotDurationSec !== 'number'
      || !Number.isFinite(body.stageParamsOverride.maxShotDurationSec)
      || body.stageParamsOverride.maxShotDurationSec <= 0
      || body.stageParamsOverride.maxShotDurationSec > 60)
  ) {
    throw new ApiError('INVALID_PARAMS', { message: 'maxShotDurationSec 必须为 1–60 之间的正数或 null。' })
  }
  if (body.forceRerun !== undefined && typeof body.forceRerun !== 'boolean') {
    throw new ApiError('INVALID_PARAMS', { message: 'forceRerun 必须为布尔值。' })
  }
  if (body.regenerateAll !== undefined && typeof body.regenerateAll !== 'boolean') {
    throw new ApiError('INVALID_PARAMS', { message: 'regenerateAll 必须为布尔值。' })
  }
  if (body.shotOverrides !== undefined && !isPlainObject(body.shotOverrides)) {
    throw new ApiError('INVALID_PARAMS', { message: 'shotOverrides 必须为以 shotId 为键的对象。' })
  }
  if (
    body.expectedRevision !== undefined
    && (typeof body.expectedRevision !== 'number'
      || !Number.isInteger(body.expectedRevision)
      || body.expectedRevision < 0)
  ) {
    throw new ApiError('INVALID_PARAMS', { message: 'expectedRevision 必须为非负整数。' })
  }

  let shotIds: string[] | undefined
  if (body.shotIds !== undefined) {
    if (!Array.isArray(body.shotIds) || !body.shotIds.length || body.shotIds.some((id) => typeof id !== 'string' || !id.trim())) {
      throw new ApiError('INVALID_PARAMS', { message: 'shotIds 必须为非空字符串数组。' })
    }
    shotIds = body.shotIds.map((id) => (id as string).trim())
  }

  for (const field of [
    'pastedScript',
    'sourceVideoMaterialId',
    'sourceVideoStorageKey',
    'sourceVideoUrl',
    'sourceVideoFileName',
  ] as const) {
    if (body[field] !== undefined && body[field] !== null && typeof body[field] !== 'string') {
      throw new ApiError('INVALID_PARAMS', { message: `${field} 必须为字符串或 null。` })
    }
  }
  if (
    body.sourceVideoDurationSec !== undefined
    && body.sourceVideoDurationSec !== null
    && (typeof body.sourceVideoDurationSec !== 'number' || !Number.isFinite(body.sourceVideoDurationSec) || body.sourceVideoDurationSec < 0)
  ) {
    throw new ApiError('INVALID_PARAMS', { message: 'sourceVideoDurationSec 必须为非负数字或 null。' })
  }

  const skillIdOverride = typeof body.skillIdOverride === 'string'
    ? body.skillIdOverride.trim() || null
    : null
  const skillSlugOverride = typeof body.skillSlugOverride === 'string'
    ? body.skillSlugOverride.trim() || null
    : null
  const admin = isWorkflowAdmin(authResult.session)
  if ((skillIdOverride || skillSlugOverride) && !admin) {
    throw new ApiError('FORBIDDEN', { message: '仅管理员可临时覆盖单阶段 Skill 配方。' })
  }
  const override = isPlainObject(body.stageParamsOverride) ? body.stageParamsOverride : {}
  if (override.bibleProtectionResolution !== undefined) {
    const resObj = override.bibleProtectionResolution
    const validExempt = !isPlainObject(resObj)
      || resObj.exemptProtectedNames === undefined
      || (Array.isArray(resObj.exemptProtectedNames) && resObj.exemptProtectedNames.every((v) => typeof v === 'string' && v.trim().length > 0))
    if (
      body.stage !== 'script_rewrite'
      || !isPlainObject(resObj)
      || (resObj.mode !== 'restore' && resObj.mode !== 'waive')
      || !validExempt
    ) {
      throw new ApiError('INVALID_PARAMS', { message: 'bibleProtectionResolution 参数无效。' })
    }
  }
  if (override.isCommerceVideo !== undefined && typeof override.isCommerceVideo !== 'boolean') {
    throw new ApiError('INVALID_PARAMS', { message: 'stageParamsOverride.isCommerceVideo 必须为布尔值。' })
  }
  if (
    override.selectedSourceProducts !== undefined
    && (!Array.isArray(override.selectedSourceProducts)
      || override.selectedSourceProducts.length > 20
      || override.selectedSourceProducts.some((v) => typeof v !== 'string' || !v.trim() || v.trim().length > 80))
  ) {
    throw new ApiError('INVALID_PARAMS', { message: 'stageParamsOverride.selectedSourceProducts 必须为最多 20 项的非空字符串数组（每项不超过 80 字）。' })
  }
  const packageOptions = override.packageAgentV2
  const options = isPlainObject(packageOptions) ? packageOptions : {}
  if (!admin && body.stage === 'storyboard' && ['modelKey','textModelKey','videoModelKey','modelConfig','skillId','skillSlug','skillSource','systemPrompt','paths'].some(k => k in override || k in body)) {
    throw new ApiError('FORBIDDEN', {message:'请使用工作流绑定的模型和安装包。'})
  }
  const refining = 'refine' in options
  const changing = 'refinementChange' in override
  if (refining || changing || 'autoRefine' in options) {
    const invalid = body.stage !== 'storyboard' || body.expectedRevision === undefined || skillIdOverride || skillSlugOverride ||
      options.resume !== undefined || options.replyTo !== undefined || options.assembleOnly !== undefined || options.boardCheck !== undefined ||
      (changing && (!isPlainObject(override.refinementChange) || Object.keys(override).length !== 1)) ||
      (refining && (!isPlainObject(options.refine) || options.serverMaterials !== true || options.instruction !== '' ||
        Object.keys(options).some(k => !['serverMaterials','id','version','limit','instruction','refine'].includes(k)) || Object.keys(override).length !== 1)) ||
      ('autoRefine' in options && (options.autoRefine !== true || options.stagedReview === true ||
        Object.keys(override).some(k => !['packageAgentV2','boardMode','clipStrategy','clipMinSec','clipMaxSec','boardTargetSec','maxShotDurationSec','enforceMaxShotDurationSec','targetShotCount','pacingStyle','customInstruction'].includes(k))))
    if (invalid) throw new ApiError(admin ? 'INVALID_PARAMS' : 'FORBIDDEN', {message:'精细化仅支持当前绑定的 S4 安装包和已保存版本。'})
  }
  if (isPlainObject(packageOptions) && 'parallelScenes' in packageOptions && (
    body.stage !== 'storyboard' || packageOptions.planBoard !== true || typeof packageOptions.parallelScenes !== 'boolean' ||
    packageOptions.resume !== undefined || packageOptions.replyTo !== undefined || packageOptions.assembleOnly !== undefined ||
    packageOptions.boardCheck !== undefined
  )) {
    throw new ApiError(admin ? 'INVALID_PARAMS' : 'FORBIDDEN', { message: '按场景并行仅适用于开启全剧预规划的新分镜生成。' })
  }
  if (packageOptions !== undefined && !admin &&
      (!isPlainObject(packageOptions) || packageOptions.serverMaterials !== true ||
       Object.keys(packageOptions).some(key => !['serverMaterials','id','version','smart','stagedReview','planBoard','parallelScenes','autoRefine','refine','instruction','limit','resume','assembleOnly','replyTo'].includes(key)) ||
       (!packageOptions.replyTo && packageOptions.instruction !== ''))) {
    throw new ApiError('FORBIDDEN', { message: '请使用当前工作流绑定的安装包执行设置。' })
  }
  const locale = resolveTaskLocale(request, body) ?? 'zh'

  const result = await runBatchItemStage({
    workspaceOwnerId: actor.workspaceOwnerId,
    actorId: actor.actorId,
    batchRunId: trimmedRunId,
    itemId: trimmedItemId,
    stage: body.stage,
    skillIdOverride,
    skillSlugOverride,
    ...(body.stageParamsOverride !== undefined
      ? { stageParamsOverride: body.stageParamsOverride as StageParams | null }
      : {}),
    forceRerun: body.forceRerun === true,
    ...(body.regenerateAll !== undefined ? { regenerateAll: body.regenerateAll as boolean } : {}),
    ...(isPlainObject(body.shotOverrides) ? { shotOverrides: body.shotOverrides as Record<string, VideoGenShotOverride> } : {}),
    ...(typeof body.expectedRevision === 'number' ? { expectedRevision: body.expectedRevision } : {}),
    ...(shotIds !== undefined ? { shotIds } : {}),
    ...(body.pastedScript !== undefined ? { pastedScript: body.pastedScript as string | null } : {}),
    ...(body.sourceVideoMaterialId !== undefined
      ? { sourceVideoMaterialId: body.sourceVideoMaterialId as string | null }
      : {}),
    ...(body.sourceVideoStorageKey !== undefined
      ? { sourceVideoStorageKey: body.sourceVideoStorageKey as string | null }
      : {}),
    ...(body.sourceVideoUrl !== undefined ? { sourceVideoUrl: body.sourceVideoUrl as string | null } : {}),
    ...(body.sourceVideoFileName !== undefined
      ? { sourceVideoFileName: body.sourceVideoFileName as string | null }
      : {}),
    ...(body.sourceVideoDurationSec !== undefined
      ? { sourceVideoDurationSec: body.sourceVideoDurationSec as number | null }
      : {}),
    locale,
  })

  return workflowJson(authResult.session, {
    queued: result.outcome === 'running',
    run: result.run,
    item: result.item,
    stage: result.stage,
    outcome: result.outcome,
    stageOutcome: result.outcome,
  })
})
