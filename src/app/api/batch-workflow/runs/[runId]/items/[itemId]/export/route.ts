import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { setAccountActorContext } from '@/lib/account/request-context'
import { getWorkspaceActor, isProjectHiddenFromActor } from '@/lib/collaboration/access'
import { prisma } from '@/lib/prisma'
import { checkRateLimit } from '@/lib/rate-limit'
import { resolveTaskLocale } from '@/lib/task/resolve-locale'
import { submitTask } from '@/lib/task/submitter'
import { TASK_STATUS, TASK_TYPE } from '@/lib/task/types'
import { getBatchRunById, mapBatchItemRow } from '@/lib/batch-workflow/service'
import { readBatchItemRow, updateBatchItemWithRetry } from '@/lib/batch-workflow/item-store'
import {
  collectReadyWorkflowExportClips,
  computeWorkflowExportFingerprint,
} from '@/lib/batch-workflow/jianying-export'
import type { WorkflowExportKind, WorkflowExportRecord } from '@/lib/batch-workflow/types'

const VALID_KINDS: readonly WorkflowExportKind[] = ['final_mp4', 'jianying_project', 'clips_zip']
const WORKFLOW_EXPORT_MAX_ACTIVE_PER_WORKSPACE = 2
const WORKFLOW_EXPORT_RATE_LIMIT = { windowSeconds: 60, maxRequests: 10 }

function isOwnedExportStorageKey(rawKey: unknown, workspaceOwnerId: string, itemId: string): rawKey is string {
  if (typeof rawKey !== 'string') return false
  const normalized = rawKey.trim().replace(/^\/+/, '')
  const expectedPrefix = `workflow-exports/${workspaceOwnerId}/${itemId}/`
  return Boolean(
    normalized
    && !normalized.includes('\0')
    && !normalized.includes('\\')
    && !normalized.split('/').some((seg) => seg === '..' || seg === '.')
    && normalized.startsWith(expectedPrefix),
  )
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isWorkflowExportKind(value: unknown): value is WorkflowExportKind {
  return typeof value === 'string' && VALID_KINDS.includes(value as WorkflowExportKind)
}

function buildDownloadUrl(runId: string, itemId: string, kind: WorkflowExportKind): string {
  return `/api/batch-workflow/runs/${encodeURIComponent(runId)}/items/${encodeURIComponent(itemId)}/export/download?kind=${encodeURIComponent(kind)}`
}

async function loadAuthorizedRunAndItem(params: {
  runId: string
  itemId: string
  actor: ReturnType<typeof getWorkspaceActor>
}) {
  const existingRun = await getBatchRunById({
    workspaceOwnerId: params.actor.workspaceOwnerId,
    runId: params.runId,
    includeItems: false,
  })
  if (!existingRun) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在或无权操作。' })
  }
  if (await isProjectHiddenFromActor(params.actor, existingRun.projectId)) {
    throw new ApiError('FORBIDDEN', { message: '当前账号无权操作该工作流的成片导出。' })
  }
  const itemRow = await readBatchItemRow(params.itemId, params.actor.workspaceOwnerId)
  if (!itemRow || itemRow.batchRunId !== existingRun.id) {
    throw new ApiError('NOT_FOUND', { message: '未找到对应的工作流条目。' })
  }
  return { run: existingRun, item: mapBatchItemRow(itemRow) }
}

export const GET = apiHandler(async (
  _request: NextRequest,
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

  const { run, item } = await loadAuthorizedRunAndItem({
    runId: trimmedRunId,
    itemId: trimmedItemId,
    actor,
  })

  const readyClips = collectReadyWorkflowExportClips(item)
  const totalShotCount = item.stageOutputs.video_gen?.shots?.length
    ?? item.stageOutputs.storyboard?.shots?.length
    ?? 0
  const itemTitle = (item.title || run.title || '蓝喵作品').trim()
  const hasDialogueSubtitles = readyClips.some((clip) => Boolean(clip.subtitleText))

  const fingerprints = {
    final_mp4: computeWorkflowExportFingerprint({ title: itemTitle, kind: 'final_mp4', burnSubtitles: false, clips: readyClips }),
    final_mp4_subtitles: computeWorkflowExportFingerprint({ title: itemTitle, kind: 'final_mp4', burnSubtitles: true, clips: readyClips }),
    jianying_project: computeWorkflowExportFingerprint({ title: itemTitle, kind: 'jianying_project', clips: readyClips }),
    clips_zip: computeWorkflowExportFingerprint({ title: itemTitle, kind: 'clips_zip', clips: readyClips }),
  }

  const storedExports = item.stageOutputs.video_gen?.exports || {}
  const activeTaskIds = VALID_KINDS
    .map((k) => storedExports[k])
    .filter((rec): rec is WorkflowExportRecord => Boolean(rec && rec.taskId && (rec.status === 'queued' || rec.status === 'processing')))
    .map((rec) => rec.taskId!)

  const taskById = new Map<string, { status: string; progress: number; errorMessage: string | null; result: unknown }>()
  if (activeTaskIds.length > 0) {
    const taskRows = await prisma.task.findMany({
      where: {
        id: { in: activeTaskIds },
        userId: actor.workspaceOwnerId,
        type: TASK_TYPE.WORKFLOW_EXPORT,
        targetId: item.id,
      },
      select: { id: true, status: true, progress: true, errorMessage: true, result: true },
    })
    for (const row of taskRows) {
      taskById.set(row.id, {
        status: row.status,
        progress: row.progress ?? 0,
        errorMessage: row.errorMessage ?? null,
        result: row.result ?? null,
      })
    }
  }

  const exportsView: Partial<Record<WorkflowExportKind, WorkflowExportRecord & { stale: boolean; downloadUrl?: string }>> = {}
  const healedRecords: Partial<Record<WorkflowExportKind, WorkflowExportRecord>> = {}
  for (const kind of VALID_KINDS) {
    const rec = storedExports[kind]
    if (!rec) continue
    let hydratedRec: WorkflowExportRecord = rec
    let status = rec.status
    let progress = rec.progress
    let error = rec.error ?? null
    if (rec.taskId && (status === 'queued' || status === 'processing')) {
      const liveTask = taskById.get(rec.taskId)
      if (liveTask) {
        if (liveTask.status === TASK_STATUS.PROCESSING) {
          status = 'processing'
          progress = Math.max(progress ?? 0, liveTask.progress)
        } else if (liveTask.status === TASK_STATUS.COMPLETED) {
          const taskResult = isPlainObject(liveTask.result) ? liveTask.result : null
          const resultStorageKey = taskResult && isOwnedExportStorageKey(taskResult.storageKey, actor.workspaceOwnerId, item.id)
            ? taskResult.storageKey.trim().replace(/^\/+/, '')
            : (isOwnedExportStorageKey(rec.storageKey, actor.workspaceOwnerId, item.id) ? rec.storageKey : null)
          if (resultStorageKey) {
            status = 'ready'
            progress = 100
            error = null
            hydratedRec = {
              ...rec,
              status: 'ready',
              progress: 100,
              storageKey: resultStorageKey,
              materialId: typeof taskResult?.materialId === 'string' ? taskResult.materialId : (rec.materialId ?? null),
              fileName: typeof taskResult?.fileName === 'string' ? taskResult.fileName : (rec.fileName ?? null),
              fileSizeBytes: typeof taskResult?.fileSizeBytes === 'number' ? taskResult.fileSizeBytes : (rec.fileSizeBytes ?? null),
              durationMs: typeof taskResult?.durationMs === 'number' ? taskResult.durationMs : (rec.durationMs ?? null),
              clipCount: typeof taskResult?.clipCount === 'number' ? taskResult.clipCount : (rec.clipCount ?? null),
              warning: typeof taskResult?.warning === 'string' ? taskResult.warning : (rec.warning ?? null),
              completedAt: rec.completedAt || new Date().toISOString(),
              error: null,
            }
            healedRecords[kind] = hydratedRec
          }
        } else if (liveTask.status === TASK_STATUS.FAILED || liveTask.status === TASK_STATUS.CANCELED) {
          status = 'failed'
          error = liveTask.errorMessage || '导出任务已中断，请重试。'
          hydratedRec = {
            ...rec,
            status: 'failed',
            error,
          }
          healedRecords[kind] = hydratedRec
        }
      }
    }
    const expectedFingerprint = kind === 'final_mp4'
      ? (hydratedRec.burnSubtitles ? fingerprints.final_mp4_subtitles : fingerprints.final_mp4)
      : fingerprints[kind]
    const stale = Boolean(hydratedRec.fingerprint && hydratedRec.fingerprint !== expectedFingerprint)
    const verifiedStorageKey = isOwnedExportStorageKey(hydratedRec.storageKey, actor.workspaceOwnerId, item.id)
      ? hydratedRec.storageKey
      : null
    exportsView[kind] = {
      ...hydratedRec,
      storageKey: verifiedStorageKey,
      status,
      ...(typeof progress === 'number' ? { progress } : {}),
      error,
      stale,
      ...(status === 'ready' && verifiedStorageKey
        ? { downloadUrl: buildDownloadUrl(trimmedRunId, trimmedItemId, kind) }
        : {}),
    }
  }

  // ADM-020: Persist hydrated terminal states back to BatchItem so /export/download stays consistent
  if (Object.keys(healedRecords).length > 0) {
    await updateBatchItemWithRetry(item.id, (latest) => {
      const current = mapBatchItemRow(latest)
      const s5 = current.stageOutputs.video_gen
      if (!s5) return null
      const nextExports = { ...(s5.exports || {}) }
      let changed = false
      for (const [k, healed] of Object.entries(healedRecords) as Array<[WorkflowExportKind, WorkflowExportRecord]>) {
        const prev = nextExports[k]
        if (prev && prev.taskId === healed.taskId && (prev.status === 'queued' || prev.status === 'processing')) {
          nextExports[k] = healed
          changed = true
        }
      }
      if (!changed) return null
      return {
        stageOutputs: {
          ...current.stageOutputs,
          video_gen: {
            ...s5,
            exports: nextExports,
          },
        },
      }
    }, { workspaceOwnerId: actor.workspaceOwnerId }).catch(() => undefined)
  }

  return NextResponse.json({
    fingerprint: fingerprints.final_mp4,
    fingerprints,
    readyClipCount: readyClips.length,
    totalShotCount,
    hasDialogueSubtitles,
    exports: exportsView,
  })
})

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

  const body = await request.json().catch(() => null)
  if (!isPlainObject(body)) {
    throw new ApiError('INVALID_PARAMS', { message: '请求体必须为有效的 JSON 对象。' })
  }
  if (!isWorkflowExportKind(body.kind)) {
    throw new ApiError('INVALID_PARAMS', { message: 'kind 必须为 final_mp4、jianying_project 或 clips_zip。' })
  }
  if (body.burnSubtitles !== undefined && typeof body.burnSubtitles !== 'boolean') {
    throw new ApiError('INVALID_PARAMS', { message: 'burnSubtitles 必须为布尔值。' })
  }
  if (body.forceRerun !== undefined && typeof body.forceRerun !== 'boolean') {
    throw new ApiError('INVALID_PARAMS', { message: 'forceRerun 必须为布尔值。' })
  }

  const kind = body.kind
  const burnSubtitles = kind === 'final_mp4' && body.burnSubtitles === true
  const forceRerun = body.forceRerun === true

  const { run, item } = await loadAuthorizedRunAndItem({
    runId: trimmedRunId,
    itemId: trimmedItemId,
    actor,
  })

  const readyClips = collectReadyWorkflowExportClips(item)
  if (readyClips.length === 0) {
    throw new ApiError('INVALID_PARAMS', { message: '暂无已生成的镜头视频可供导出。' })
  }

  const itemTitle = (item.title || run.title || '蓝喵作品').trim()
  const fingerprint = computeWorkflowExportFingerprint({
    title: itemTitle,
    kind,
    burnSubtitles,
    clips: readyClips,
  })

  const existing = item.stageOutputs.video_gen?.exports?.[kind]
  const downloadUrl = buildDownloadUrl(trimmedRunId, trimmedItemId, kind)

  // Cache hit: same fingerprint and already ready
  if (
    !forceRerun
    && existing
    && existing.status === 'ready'
    && existing.fingerprint === fingerprint
    && isOwnedExportStorageKey(existing.storageKey, actor.workspaceOwnerId, item.id)
  ) {
    return NextResponse.json({
      cached: true,
      taskId: existing.taskId,
      downloadUrl,
      record: { ...existing, stale: false, downloadUrl },
    })
  }

  // ADM-015 & ADM-018: Check active in-flight task scoped strictly to workspaceOwnerId.
  // Even when forceRerun is true, block overlapping exports of the same (itemId, kind).
  if (existing && (existing.status === 'queued' || existing.status === 'processing') && existing.taskId) {
    const activeTask = await prisma.task.findFirst({
      where: {
        id: existing.taskId,
        userId: actor.workspaceOwnerId,
      },
      select: { id: true, status: true, progress: true },
    })
    if (activeTask && (activeTask.status === TASK_STATUS.QUEUED || activeTask.status === TASK_STATUS.PROCESSING)) {
      if (!forceRerun && existing.fingerprint === fingerprint) {
        return NextResponse.json({
          cached: false,
          deduped: true,
          taskId: activeTask.id,
          record: {
            ...existing,
            status: activeTask.status === TASK_STATUS.PROCESSING ? 'processing' : 'queued',
            progress: Math.max(existing.progress ?? 0, activeTask.progress ?? 0),
            stale: false,
          },
        })
      }
      throw new ApiError('CONFLICT', {
        message: '当前导出任务正在执行中，请等待完成后再重新导出。',
      })
    }
  }

  // ADM-018: Rate limit + workspace-level active WORKFLOW_EXPORT concurrency guard
  const rateLimit = await checkRateLimit('workflow:export', actor.workspaceOwnerId, WORKFLOW_EXPORT_RATE_LIMIT)
  if (rateLimit.limited) {
    throw new ApiError('RATE_LIMIT', {
      retryAfterSeconds: rateLimit.retryAfterSeconds,
      message: `导出请求过于频繁，请 ${Math.max(1, rateLimit.retryAfterSeconds)} 秒后再试。`,
    })
  }

  if (typeof prisma.task.count === 'function') {
    const activeWorkspaceExports = await prisma.task.count({
      where: {
        userId: actor.workspaceOwnerId,
        type: TASK_TYPE.WORKFLOW_EXPORT,
        status: { in: [TASK_STATUS.QUEUED, TASK_STATUS.PROCESSING] },
      },
    })
    if (activeWorkspaceExports >= WORKFLOW_EXPORT_MAX_ACTIVE_PER_WORKSPACE) {
      throw new ApiError('RATE_LIMIT', {
        message: `当前工作区已有 ${activeWorkspaceExports} 个导出任务正在处理中，请稍候再试。`,
      })
    }
  }

  const locale = resolveTaskLocale(request, body) ?? 'zh'
  const submitted = await submitTask({
    userId: actor.workspaceOwnerId,
    locale,
    projectId: run.projectId,
    type: TASK_TYPE.WORKFLOW_EXPORT,
    targetType: 'BatchItem',
    targetId: item.id,
    payload: {
      batchRunId: trimmedRunId,
      itemId: item.id,
      kind,
      burnSubtitles,
      fingerprint,
      actorId: actor.actorId,
      personalOwnerId: actor.actorId,
    },
    dedupeKey: `${TASK_TYPE.WORKFLOW_EXPORT}:${item.id}:${kind}:${fingerprint}:${forceRerun ? Date.now() : 'v1'}`,
    maxAttempts: 1,
  })

  const queuedRecord: WorkflowExportRecord = {
    kind,
    taskId: submitted.taskId,
    status: 'queued',
    progress: 0,
    fingerprint,
    ...(kind === 'final_mp4' ? { burnSubtitles } : {}),
    storageKey: null,
    materialId: null,
    fileName: null,
    fileSizeBytes: null,
    durationMs: null,
    clipCount: readyClips.length,
    warning: null,
    error: null,
    createdAt: new Date().toISOString(),
    completedAt: null,
  }

  // ADM-020: Check whether the newly submitted task already finished before persisting queuedRecord
  let recordToPersist: WorkflowExportRecord = queuedRecord
  const freshTask = await prisma.task.findUnique({
    where: { id: submitted.taskId },
    select: { status: true, progress: true, errorMessage: true, result: true },
  }).catch(() => null)
  if (freshTask?.status === TASK_STATUS.COMPLETED && isPlainObject(freshTask.result)) {
    const resultStorageKey = isOwnedExportStorageKey(freshTask.result.storageKey, actor.workspaceOwnerId, item.id)
      ? freshTask.result.storageKey.trim().replace(/^\/+/, '')
      : null
    if (resultStorageKey) {
      recordToPersist = {
        ...queuedRecord,
        status: 'ready',
        progress: 100,
        storageKey: resultStorageKey,
        materialId: typeof freshTask.result.materialId === 'string' ? freshTask.result.materialId : null,
        fileName: typeof freshTask.result.fileName === 'string' ? freshTask.result.fileName : null,
        fileSizeBytes: typeof freshTask.result.fileSizeBytes === 'number' ? freshTask.result.fileSizeBytes : null,
        durationMs: typeof freshTask.result.durationMs === 'number' ? freshTask.result.durationMs : null,
        clipCount: typeof freshTask.result.clipCount === 'number' ? freshTask.result.clipCount : readyClips.length,
        warning: typeof freshTask.result.warning === 'string' ? freshTask.result.warning : null,
        completedAt: new Date().toISOString(),
      }
    }
  } else if (freshTask?.status === TASK_STATUS.FAILED || freshTask?.status === TASK_STATUS.CANCELED) {
    recordToPersist = {
      ...queuedRecord,
      status: 'failed',
      error: freshTask.errorMessage || '导出任务已中断，请重试。',
    }
  }

  await updateBatchItemWithRetry(item.id, (latest) => {
    const current = mapBatchItemRow(latest)
    const s5 = current.stageOutputs.video_gen
    if (!s5) return null
    const prev = s5.exports?.[kind]
    // ADM-020: Never regress a fast-moving or completed export back to queued
    if (prev && prev.taskId === submitted.taskId && prev.status !== 'queued') {
      return null
    }
    return {
      stageOutputs: {
        ...current.stageOutputs,
        video_gen: {
          ...s5,
          exports: {
            ...(s5.exports || {}),
            [kind]: recordToPersist,
          },
        },
      },
    }
  }, { workspaceOwnerId: actor.workspaceOwnerId })

  return NextResponse.json({
    cached: false,
    taskId: submitted.taskId,
    record: { ...recordToPersist, stale: false },
  })
})
