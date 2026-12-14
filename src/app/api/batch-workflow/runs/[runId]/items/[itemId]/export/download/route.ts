import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { setAccountActorContext } from '@/lib/account/request-context'
import { getWorkspaceActor, isProjectHiddenFromActor } from '@/lib/collaboration/access'
import { logInfo } from '@/lib/logging/core'
import { prisma } from '@/lib/prisma'
import { getObjectBuffer, getSignedObjectUrl } from '@/lib/storage'
import { safeFetch } from '@/lib/security/safe-fetch'
import { getBatchRunById, mapBatchItemRow } from '@/lib/batch-workflow/service'
import { readBatchItemRow, updateBatchItemWithRetry } from '@/lib/batch-workflow/item-store'
import { sanitizeExportFileName } from '@/lib/batch-workflow/jianying-export'
import type { WorkflowExportKind, WorkflowExportRecord } from '@/lib/batch-workflow/types'
import { TASK_STATUS, TASK_TYPE } from '@/lib/task/types'

const VALID_KINDS: readonly WorkflowExportKind[] = ['final_mp4', 'jianying_project', 'clips_zip']

function isWorkflowExportKind(value: unknown): value is WorkflowExportKind {
  return typeof value === 'string' && VALID_KINDS.includes(value as WorkflowExportKind)
}

function normalizeAndAssertOwnedExportStorageKey(
  rawStorageKey: string,
  workspaceOwnerId: string,
  itemId: string,
): string {
  const normalized = rawStorageKey.trim().replace(/^\/+/, '')
  const expectedPrefix = `workflow-exports/${workspaceOwnerId}/${itemId}/`
  if (
    !normalized
    || normalized.includes('\0')
    || normalized.includes('\\')
    || normalized.split('/').some((seg) => seg === '..' || seg === '.')
    || !normalized.startsWith(expectedPrefix)
  ) {
    throw new ApiError('FORBIDDEN', { message: '导出产物存储路径无效或无权访问。' })
  }
  return normalized
}

export const GET = apiHandler(async (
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

  const kindParam = request.nextUrl.searchParams.get('kind')
  if (!isWorkflowExportKind(kindParam)) {
    throw new ApiError('INVALID_PARAMS', { message: 'kind 必须为 final_mp4、jianying_project 或 clips_zip。' })
  }

  const existingRun = await getBatchRunById({
    workspaceOwnerId: actor.workspaceOwnerId,
    runId: trimmedRunId,
    includeItems: false,
  })
  if (!existingRun) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在或无权操作。' })
  }
  if (await isProjectHiddenFromActor(actor, existingRun.projectId)) {
    throw new ApiError('FORBIDDEN', { message: '当前账号无权下载该工作流的导出产物。' })
  }

  const itemRow = await readBatchItemRow(trimmedItemId, actor.workspaceOwnerId)
  if (!itemRow || itemRow.batchRunId !== existingRun.id) {
    throw new ApiError('NOT_FOUND', { message: '未找到对应的工作流条目。' })
  }

  const item = mapBatchItemRow(itemRow)
  let record: WorkflowExportRecord | undefined = item.stageOutputs.video_gen?.exports?.[kindParam]
  if (record && (record.status === 'queued' || record.status === 'processing') && record.taskId) {
    // ADM-020: Fallback-verify completed WORKFLOW_EXPORT task when BatchItem was not yet healed
    const liveTask = await prisma.task.findFirst({
      where: {
        id: record.taskId,
        userId: actor.workspaceOwnerId,
        type: TASK_TYPE.WORKFLOW_EXPORT,
        targetId: item.id,
        status: TASK_STATUS.COMPLETED,
      },
      select: { result: true },
    })
    const taskResult = liveTask?.result && typeof liveTask.result === 'object' && !Array.isArray(liveTask.result)
      ? liveTask.result as Record<string, unknown>
      : null
    if (typeof taskResult?.storageKey === 'string' && taskResult.storageKey.trim()) {
      const healed: WorkflowExportRecord = {
        ...record,
        status: 'ready',
        progress: 100,
        storageKey: taskResult.storageKey.trim().replace(/^\/+/, ''),
        materialId: typeof taskResult.materialId === 'string' ? taskResult.materialId : (record.materialId ?? null),
        fileName: typeof taskResult.fileName === 'string' ? taskResult.fileName : (record.fileName ?? null),
        fileSizeBytes: typeof taskResult.fileSizeBytes === 'number' ? taskResult.fileSizeBytes : (record.fileSizeBytes ?? null),
        durationMs: typeof taskResult.durationMs === 'number' ? taskResult.durationMs : (record.durationMs ?? null),
        clipCount: typeof taskResult.clipCount === 'number' ? taskResult.clipCount : (record.clipCount ?? null),
        warning: typeof taskResult.warning === 'string' ? taskResult.warning : (record.warning ?? null),
        completedAt: record.completedAt || new Date().toISOString(),
        error: null,
      }
      record = healed
      void updateBatchItemWithRetry(item.id, (latest) => {
        const current = mapBatchItemRow(latest)
        const s5 = current.stageOutputs.video_gen
        if (!s5) return null
        const prev = s5.exports?.[kindParam]
        if (!prev || prev.taskId !== healed.taskId || (prev.status !== 'queued' && prev.status !== 'processing')) {
          return null
        }
        return {
          stageOutputs: {
            ...current.stageOutputs,
            video_gen: {
              ...s5,
              exports: { ...(s5.exports || {}), [kindParam]: healed },
            },
          },
        }
      }, { workspaceOwnerId: actor.workspaceOwnerId }).catch(() => undefined)
    }
  }
  if (!record || record.status !== 'ready' || !record.storageKey) {
    throw new ApiError('NOT_FOUND', { message: '该导出产物尚未就绪，请先触发导出。' })
  }
  const verifiedStorageKey = normalizeAndAssertOwnedExportStorageKey(
    record.storageKey,
    actor.workspaceOwnerId,
    item.id,
  )

  const isMp4 = kindParam === 'final_mp4'
  const contentType = isMp4 ? 'video/mp4' : 'application/zip'
  const defaultSuffix = kindParam === 'final_mp4' ? '_完整成片.mp4' : kindParam === 'jianying_project' ? '_剪映工程.zip' : '_全部分镜.zip'
  const safeFallbackName = `${sanitizeExportFileName(item.title || existingRun.title || '蓝喵作品', 36)}${defaultSuffix}`
  const fileName = (record.fileName || safeFallbackName).trim() || safeFallbackName
  const disposition = `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`

  logInfo('workflow.export.download', {
    actorId: actor.actorId,
    workspaceOwnerId: actor.workspaceOwnerId,
    projectId: existingRun.projectId,
    batchRunId: existingRun.id,
    batchItemId: item.id,
    kind: kindParam,
    fileName,
    storageKey: verifiedStorageKey,
    mode: request.nextUrl.searchParams.get('mode') || 'redirect',
  })

  const signedUrl = await getSignedObjectUrl(verifiedStorageKey, 600, {
    responseContentType: contentType,
    responseContentDisposition: disposition,
  })

  if (request.nextUrl.searchParams.get('mode') === 'url') {
    return NextResponse.json({ url: signedUrl, fileName })
  }

  // Prefer 302 redirect to direct signed object storage URL (TOS/S3) to avoid proxying large archives
  if (request.nextUrl.searchParams.get('mode') !== 'proxy' && /^https?:\/\//i.test(signedUrl)) {
    return NextResponse.redirect(signedUrl, {
      status: 302,
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Disposition': disposition,
      },
    })
  }

  // Local storage or explicit proxy fallback
  if (/^https?:\/\//i.test(signedUrl)) {
    const upstream = await safeFetch(signedUrl, { signal: request.signal, timeoutMs: 120_000 })
    if (!upstream.ok || !upstream.body) {
      throw new ApiError('EXTERNAL_ERROR', { message: `读取导出文件失败：HTTP ${upstream.status}` })
    }
    const headers = new Headers({
      'Content-Type': contentType,
      'Content-Disposition': disposition,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    })
    const length = upstream.headers.get('content-length')
    if (length) headers.set('Content-Length', length)
    return new NextResponse(upstream.body, { status: 200, headers })
  }

  const buffer = await getObjectBuffer(verifiedStorageKey)
  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': disposition,
      'Content-Length': String(buffer.byteLength),
      'Cache-Control': 'private, no-store',
    },
  })
})
