import { createWriteStream } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import archiver from 'archiver'
import type { Job } from 'bullmq'
import { prisma } from '@/lib/prisma'
import { safeFetch } from '@/lib/security/safe-fetch'
import {
  downloadObjectToFile,
  extractStorageKey,
  toFetchableUrl,
  uploadObject,
} from '@/lib/storage'
import { extractStorageKeyFromLegacyValue, resolveStorageKeyFromMediaValue } from '@/lib/media/service'
import {
  deriveWorkflowExportDimensions,
  extractVideoFirstFrameJpg,
  probeStreams,
  renderCanvasPlaylistVideo,
} from '@/lib/canvas/video-operations'
import { registerFrameosMaterial } from '@/lib/frameos/material-service'
import { ownedMaterialScope } from '@/lib/frameos/material-ownership'
import { updateBatchItemWithRetry } from '@/lib/batch-workflow/item-store'
import { mapBatchItemRow } from '@/lib/batch-workflow/service'
import {
  buildJianyingDraftFiles,
  buildStoryboardScriptTxt,
  buildWorkflowSubtitlesSrt,
  collectReadyWorkflowExportClips,
  sanitizeExportFileName,
  type ProbedWorkflowExportClip,
  type ReadyWorkflowExportClip,
} from '@/lib/batch-workflow/jianying-export'
import type { WorkflowExportKind, WorkflowExportRecord } from '@/lib/batch-workflow/types'
import type { TaskJobData } from '@/lib/task/types'
import { reportTaskProgress } from '../shared'
import { assertTaskActive } from '../utils'
import { warmVideoPoster } from '../video-poster-warmup'

type AnyObj = Record<string, unknown>

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isWorkflowExportKind(value: unknown): value is WorkflowExportKind {
  return value === 'final_mp4' || value === 'jianying_project' || value === 'clips_zip'
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex
      nextIndex += 1
      results[current] = await mapper(items[current], current)
    }
  })
  await Promise.all(workers)
  return results
}

async function extractKnownStorageKey(value: string | null | undefined): Promise<string | null> {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('/m/')) {
    return await resolveStorageKeyFromMediaValue(trimmed)
  }
  const legacyKey = extractStorageKeyFromLegacyValue(trimmed)
  if (legacyKey) return legacyKey
  return extractStorageKey(trimmed)
}

export async function resolveAuthorizedClipStorageKey(
  clip: ReadyWorkflowExportClip,
  workspaceOwnerId: string,
): Promise<{ storageKey: string | null; externalUrl: string | null }> {
  // 1. Prefer authoritative DB ownership via materialId
  if (clip.materialId) {
    const mat = await prisma.frameosMaterial.findFirst({
      where: { id: clip.materialId, userId: workspaceOwnerId },
      select: { storageKey: true, resultUrl: true },
    })
    if (mat) {
      const key = mat.storageKey || await extractKnownStorageKey(mat.resultUrl)
      if (key) return { storageKey: key, externalUrl: null }
      if (mat.resultUrl) return { storageKey: null, externalUrl: toFetchableUrl(mat.resultUrl) }
    }
  }

  // 2. Fallback to authoritative DB ownership via toolbox assetId
  if (clip.assetId) {
    const asset = await prisma.frameosToolboxAsset.findFirst({
      where: { id: clip.assetId, userId: workspaceOwnerId },
      select: { materialId: true, resultUrl: true },
    })
    if (asset) {
      if (asset.materialId) {
        const mat = await prisma.frameosMaterial.findFirst({
          where: { id: asset.materialId, userId: workspaceOwnerId },
          select: { storageKey: true, resultUrl: true },
        })
        const key = mat?.storageKey || await extractKnownStorageKey(mat?.resultUrl)
        if (key) return { storageKey: key, externalUrl: null }
      }
      const key = await extractKnownStorageKey(asset.resultUrl)
      if (key) return { storageKey: key, externalUrl: null }
      if (asset.resultUrl) return { storageKey: null, externalUrl: toFetchableUrl(asset.resultUrl) }
    }
  }

  // 3. Verify any candidate storageKey against workspace-owned records or owner-scoped prefix
  const candidateKey = (clip.storageKey || await extractKnownStorageKey(clip.videoUrl) || '').trim().replace(/^\/+/, '')
  if (candidateKey) {
    if (
      candidateKey.includes('\0')
      || candidateKey.includes('\\')
      || candidateKey.split('/').some((seg) => seg === '..' || seg === '.')
    ) {
      throw new Error(`镜头 ${clip.shotIndex}（${clip.title}）的存储路径无效`)
    }
    const ownedByPrefix = candidateKey.startsWith(`workflow-exports/${workspaceOwnerId}/`)
      || candidateKey.startsWith(`videos/${workspaceOwnerId}/`)
    if (ownedByPrefix) {
      return { storageKey: candidateKey, externalUrl: null }
    }
    const ownedMaterial = await prisma.frameosMaterial.findFirst({
      where: { userId: workspaceOwnerId, storageKey: candidateKey },
      select: { id: true },
    })
    if (ownedMaterial) {
      return { storageKey: candidateKey, externalUrl: null }
    }
    const candidateAssets = await prisma.frameosToolboxAsset.findMany({
      where: {
        userId: workspaceOwnerId,
        OR: [
          { resultUrl: candidateKey },
          { resultUrl: { contains: candidateKey } },
          { resultUrl: { contains: encodeURIComponent(candidateKey) } },
        ],
      },
      select: { id: true, resultUrl: true },
      take: 50,
    })
    for (const asset of candidateAssets) {
      const assetKey = await extractKnownStorageKey(asset.resultUrl)
      if (assetKey === candidateKey) {
        return { storageKey: candidateKey, externalUrl: null }
      }
    }
    throw new Error(`镜头 ${clip.shotIndex}（${clip.title}）的存储路径不属于当前工作区`)
  }

  const url = clip.videoUrl ? toFetchableUrl(clip.videoUrl) : ''
  return { storageKey: null, externalUrl: url || null }
}

async function downloadClipToFile(
  clip: ReadyWorkflowExportClip,
  destPath: string,
  workspaceOwnerId: string,
): Promise<void> {
  const resolved = await resolveAuthorizedClipStorageKey(clip, workspaceOwnerId)
  if (resolved.storageKey) {
    await downloadObjectToFile(resolved.storageKey, destPath)
    return
  }
  const url = resolved.externalUrl || ''
  if (!url || !/^https?:\/\//i.test(url)) {
    throw new Error(`镜头 ${clip.shotIndex}（${clip.title}）缺少可下载的视频地址`)
  }
  const response = await safeFetch(url, { timeoutMs: 120_000 })
  if (!response.ok) {
    throw new Error(`下载镜头 ${clip.shotIndex} 失败：HTTP ${response.status}`)
  }
  const arrayBuffer = await response.arrayBuffer()
  await writeFile(destPath, Buffer.from(arrayBuffer))
}

async function writeZipArchive(
  outputPath: string,
  level: number,
  populate: (archive: archiver.Archiver) => void,
): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const out = createWriteStream(outputPath)
    const archive = archiver('zip', { zlib: { level } })
    let settled = false
    const fail = (err: unknown) => {
      if (settled) return
      settled = true
      reject(err instanceof Error ? err : new Error(String(err)))
    }
    out.on('close', () => {
      if (settled) return
      settled = true
      resolve(archive.pointer())
    })
    out.on('error', fail)
    archive.on('error', fail)
    archive.on('warning', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') fail(err)
    })
    archive.pipe(out)
    try {
      populate(archive)
      void archive.finalize()
    } catch (err) {
      fail(err)
    }
  })
}

async function patchExportRecord(params: {
  itemId: string
  workspaceOwnerId: string
  kind: WorkflowExportKind
  taskId: string
  patch: Partial<WorkflowExportRecord>
}) {
  await updateBatchItemWithRetry(params.itemId, (latest) => {
    const current = mapBatchItemRow(latest)
    const s5 = current.stageOutputs.video_gen
    if (!s5) return null
    const existing = s5.exports?.[params.kind]
    if (existing && existing.taskId && existing.taskId !== params.taskId) {
      return null
    }
    const nextRecord: WorkflowExportRecord = {
      kind: params.kind,
      taskId: params.taskId,
      status: existing?.status || 'processing',
      fingerprint: existing?.fingerprint || '',
      createdAt: existing?.createdAt || new Date().toISOString(),
      ...existing,
      ...params.patch,
    }
    return {
      stageOutputs: {
        ...current.stageOutputs,
        video_gen: {
          ...s5,
          exports: {
            ...(s5.exports || {}),
            [params.kind]: nextRecord,
          },
        },
      },
    }
  }, { workspaceOwnerId: params.workspaceOwnerId }).catch(() => undefined)
}

export async function handleWorkflowExportTask(job: Job<TaskJobData>) {
  const payload = (job.data.payload || {}) as AnyObj
  const batchRunId = readString(payload.batchRunId)
  const itemId = readString(payload.itemId) || job.data.targetId
  const kindRaw = payload.kind
  const kind: WorkflowExportKind = isWorkflowExportKind(kindRaw) ? kindRaw : 'final_mp4'
  const burnSubtitles = payload.burnSubtitles === true
  const fingerprint = readString(payload.fingerprint)
  const workspaceOwnerId = job.data.userId

  if (!itemId) {
    throw new Error('工作流导出任务缺少 itemId')
  }

  const tempDir = await mkdtemp(path.join(tmpdir(), 'nori-wf-export-'))
  try {
    await patchExportRecord({
      itemId,
      workspaceOwnerId,
      kind,
      taskId: job.data.taskId,
      patch: { status: 'processing', progress: 5, error: null },
    })
    await reportTaskProgress(job, 5, { stage: 'export_collecting', message: '正在读取已就绪镜头…' })
    await assertTaskActive(job, 'workflow_export_load')

    const itemRow = await prisma.batchItem.findFirst({
      where: {
        id: itemId,
        ...(batchRunId ? { batchRunId } : {}),
        batchRun: { userId: workspaceOwnerId },
      },
      include: {
        batchRun: { select: { id: true, title: true, projectId: true } },
      },
    })
    if (!itemRow) {
      throw new Error('未找到对应的工作流条目')
    }
    const item = mapBatchItemRow(itemRow)
    const s5 = item.stageOutputs.video_gen
    if (!s5) {
      throw new Error('当前工作流尚未生成任何镜头视频')
    }

    const readyClips = collectReadyWorkflowExportClips(item)
    if (readyClips.length === 0) {
      throw new Error('暂无已生成的镜头视频可供导出')
    }

    const itemTitle = (item.title || itemRow.batchRun.title || '蓝喵作品').trim()
    const safeTitle = sanitizeExportFileName(itemTitle, 36)

    // 1. Download all ready clips to temp dir (5% -> 22%)
    const clipsDir = path.join(tempDir, 'clips')
    await import('node:fs/promises').then((m) => m.mkdir(clipsDir, { recursive: true }))
    let downloadedCount = 0
    const downloaded = await mapWithConcurrency(readyClips, 4, async (clip, idx) => {
      await assertTaskActive(job, 'workflow_export_download')
      const localPath = path.join(clipsDir, `clip-${String(idx + 1).padStart(3, '0')}.mp4`)
      await downloadClipToFile(clip, localPath, workspaceOwnerId)
      downloadedCount += 1
      const pct = 5 + Math.round((downloadedCount / readyClips.length) * 17)
      await reportTaskProgress(job, pct, { stage: 'export_collecting', message: `已拉取 ${downloadedCount}/${readyClips.length} 镜素材…` })
      return { clip, localPath }
    })

    // 2. Probe exact duration/dimensions/audio via ffprobe (22% -> 35%)
    await assertTaskActive(job, 'workflow_export_probe')
    const probed = await mapWithConcurrency(downloaded, 4, async ({ clip, localPath }) => {
      const media = await probeStreams(localPath)
      const durationSec = media.duration > 0.05 ? media.duration : Math.max(0.5, clip.estimatedDurationSec || 5)
      const width = media.video?.width || (s5.aspectRatio === '16:9' ? 1280 : 720)
      const height = media.video?.height || (s5.aspectRatio === '16:9' ? 720 : 1280)
      const fps = media.video?.fps && media.video.fps > 1 ? media.video.fps : 30
      return {
        clip,
        localPath,
        probed: {
          shotId: clip.shotId,
          shotIndex: clip.shotIndex,
          title: clip.title,
          fileName: kind === 'clips_zip' ? clip.clipsZipFileName : clip.jianyingFileName,
          durationSec,
          width,
          height,
          fps,
          hasAudio: media.audio,
          subtitleText: clip.subtitleText,
          dialogue: clip.dialogue,
          onscreenText: clip.onscreenText,
          visualDescription: clip.visualDescription,
          videoPrompt: clip.videoPrompt,
        } satisfies ProbedWorkflowExportClip,
      }
    })

    const targetDims = deriveWorkflowExportDimensions(
      probed.map((entry) => ({ width: entry.probed.width, height: entry.probed.height })),
      s5.aspectRatio,
    )
    const totalDurationMs = probed.reduce((sum, entry) => sum + Math.max(1, Math.round(entry.probed.durationSec * 1_000)), 0)
    await reportTaskProgress(job, 35, { stage: 'export_manifest_ready', message: '正在封装导出产物…' })
    await patchExportRecord({
      itemId,
      workspaceOwnerId,
      kind,
      taskId: job.data.taskId,
      patch: { progress: 35 },
    })

    let storageKey = ''
    let materialId: string | null = null
    let fileName = ''
    let fileSizeBytes = 0
    let durationMs = totalDurationMs
    let warning: string | null = null

    if (kind === 'final_mp4') {
      let subtitleSrtPath: string | undefined
      if (burnSubtitles) {
        const srtContent = buildWorkflowSubtitlesSrt(probed.map((e) => e.probed))
        if (srtContent) {
          subtitleSrtPath = path.join(tempDir, 'subtitles.srt')
          await writeFile(subtitleSrtPath, srtContent, 'utf8')
        }
      }

      let lastReportedPct = 35
      const rendered = await renderCanvasPlaylistVideo(
        probed.map((entry) => ({
          filePath: entry.localPath,
          trimStartMs: 0,
          trimEndMs: Math.max(34, Math.round(entry.probed.durationSec * 1_000)),
        })),
        {
          assertActive: async () => await assertTaskActive(job, 'workflow_export_render'),
          onProgress: async (ratio) => {
            const pct = 35 + Math.floor(Math.max(0, Math.min(1, ratio)) * 50)
            if (pct < lastReportedPct + 3) return
            lastReportedPct = pct
            await reportTaskProgress(job, pct, { stage: 'canvas_operation_process', message: `正在拼接成片（${pct}%）…` })
          },
        },
        {
          targetWidth: targetDims.width,
          targetHeight: targetDims.height,
          fps: 30,
          ...(subtitleSrtPath ? { subtitleSrtPath } : {}),
        },
      )

      await assertTaskActive(job, 'workflow_export_upload')
      await reportTaskProgress(job, 88, { stage: 'canvas_operation_upload', message: '正在上传成片…' })
      storageKey = `workflow-exports/${workspaceOwnerId}/${itemId}/${job.data.taskId}.mp4`
      await uploadObject(rendered.body, storageKey, 2, 'video/mp4')
      warmVideoPoster(storageKey)
      fileName = `${safeTitle}_完整成片.mp4`
      fileSizeBytes = rendered.body.byteLength
      durationMs = rendered.duration > 0 ? Math.round(rendered.duration * 1_000) : totalDurationMs
      warning = rendered.warning || null

      const material = await registerFrameosMaterial({
        userId: workspaceOwnerId,
        ...ownedMaterialScope({
          projectId: itemRow.batchRun.projectId,
          personalOwnerId: readString(payload.personalOwnerId) || readString(payload.actorId) || undefined,
        }),
        title: `${itemTitle} · 完整成片`.slice(0, 160),
        type: 'video',
        source: 'toolbox',
        storageKey,
        metadata: {
          originType: 'workflow-export',
          exportKind: 'final_mp4',
          taskId: job.data.taskId,
          batchRunId: itemRow.batchRun.id,
          batchItemId: itemId,
          width: rendered.width,
          height: rendered.height,
          fps: rendered.fps,
          durationSeconds: rendered.duration,
          clipCount: probed.length,
          burnSubtitles,
          ...(rendered.subtitlesBurned !== undefined ? { subtitlesBurned: rendered.subtitlesBurned } : {}),
        },
      })
      materialId = material.id
    } else if (kind === 'jianying_project') {
      const coverPath = path.join(tempDir, 'draft_cover.jpg')
      const hasCover = await extractVideoFirstFrameJpg(probed[0].localPath, coverPath)
      const draft = buildJianyingDraftFiles({
        title: itemTitle,
        width: targetDims.width,
        height: targetDims.height,
        fps: 30,
        clips: probed.map((e) => e.probed),
      })
      const zipPath = path.join(tempDir, 'jianying_project.zip')
      await reportTaskProgress(job, 50, { stage: 'export_manifest_ready', message: '正在打包剪映工程包…' })
      await writeZipArchive(zipPath, 1, (archive) => {
        const root = draft.folderName
        archive.append(draft.draftContentJson, { name: `${root}/draft_content.json` })
        archive.append(draft.draftMetaInfoJson, { name: `${root}/draft_meta_info.json` })
        if (hasCover) {
          archive.file(coverPath, { name: `${root}/draft_cover.jpg` })
        }
        archive.append(draft.timelineFcpxml, { name: `${root}/timeline.fcpxml` })
        archive.append(draft.subtitlesSrt || '\uFEFF', { name: `${root}/subtitles.srt` })
        archive.append(draft.macImportCommand, { name: `${root}/一键导入剪映(Mac).command`, mode: 0o755 })
        archive.append(draft.windowsImportBat, { name: `${root}/一键导入剪映(Windows).bat` })
        archive.append(draft.readmeTxt, { name: `${root}/导入使用说明.txt` })
        for (const entry of probed) {
          archive.file(entry.localPath, { name: `${root}/materials/video/${entry.probed.fileName}` })
        }
      })

      await assertTaskActive(job, 'workflow_export_upload')
      await reportTaskProgress(job, 85, { stage: 'canvas_operation_upload', message: '正在上传剪映工程包…' })
      const zipStat = await stat(zipPath)
      const zipBuf = await readFile(zipPath)
      storageKey = `workflow-exports/${workspaceOwnerId}/${itemId}/${job.data.taskId}_jianying.zip`
      await uploadObject(zipBuf, storageKey, 2, 'application/zip')
      fileName = `${draft.folderName}.zip`
      fileSizeBytes = zipStat.size
      durationMs = draft.totalDurationMs
    } else {
      // clips_zip: zero transcode, store-only zip
      const folderName = `${safeTitle}_全部分镜`
      const srtContent = buildWorkflowSubtitlesSrt(probed.map((e) => e.probed))
      const scriptTxt = buildStoryboardScriptTxt(itemTitle, probed.map((e) => e.probed))
      const zipPath = path.join(tempDir, 'clips.zip')
      await reportTaskProgress(job, 55, { stage: 'export_manifest_ready', message: '正在打包全部分镜…' })
      await writeZipArchive(zipPath, 0, (archive) => {
        for (const entry of probed) {
          archive.file(entry.localPath, { name: `${folderName}/${entry.probed.fileName}` })
        }
        if (srtContent) {
          archive.append(srtContent, { name: `${folderName}/subtitles.srt` })
        }
        archive.append(scriptTxt, { name: `${folderName}/分镜与提示词.txt` })
      })

      await assertTaskActive(job, 'workflow_export_upload')
      await reportTaskProgress(job, 85, { stage: 'canvas_operation_upload', message: '正在上传分镜压缩包…' })
      const zipStat = await stat(zipPath)
      const zipBuf = await readFile(zipPath)
      storageKey = `workflow-exports/${workspaceOwnerId}/${itemId}/${job.data.taskId}_clips.zip`
      await uploadObject(zipBuf, storageKey, 2, 'application/zip')
      fileName = `${folderName}.zip`
      fileSizeBytes = zipStat.size
    }

    const completedAt = new Date().toISOString()
    await patchExportRecord({
      itemId,
      workspaceOwnerId,
      kind,
      taskId: job.data.taskId,
      patch: {
        status: 'ready',
        progress: 100,
        fingerprint: fingerprint || undefined,
        burnSubtitles: kind === 'final_mp4' ? burnSubtitles : undefined,
        storageKey,
        materialId,
        fileName,
        fileSizeBytes,
        durationMs,
        clipCount: probed.length,
        warning,
        error: null,
        completedAt,
      },
    })
    await reportTaskProgress(job, 100, { stage: 'export_recorded', message: '导出完成' })

    return {
      kind,
      storageKey,
      materialId,
      fileName,
      fileSizeBytes,
      durationMs,
      clipCount: probed.length,
      ...(warning ? { warning } : {}),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await patchExportRecord({
      itemId,
      workspaceOwnerId,
      kind,
      taskId: job.data.taskId,
      patch: {
        status: 'failed',
        error: message,
        completedAt: new Date().toISOString(),
      },
    })
    throw error
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
