import { logInfo as _ulogInfo, logError as _ulogError } from '@/lib/logging/core'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import archiver from 'archiver'
import { resolveStorageKeyFromMediaValue } from '@/lib/media/service'
import { readOwnedExportMediaBuffer } from '@/lib/media/storage-ownership'
import { requireProjectAuthLight, isErrorResponse } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { resolveExportScope } from '@/lib/novel-promotion/export-scope'

const MAX_EXPORT_VOICE_BYTES = 30 * 1024 * 1024

export const GET = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> }
) => {
  const { projectId } = await context.params
  const { searchParams } = new URL(request.url)

  // 🔐 统一权限验证
  const authResult = await requireProjectAuthLight(projectId)
  if (isErrorResponse(authResult)) return authResult
  const { project } = authResult
  const scope = await resolveExportScope({
    projectId,
    episodeId: searchParams.get('episodeId'),
  })
  if (!scope) {
    throw new ApiError('NOT_FOUND')
  }
  const { episodeId } = scope

  // 获取配音台词（强制锁定在当前 projectId 范围内，禁止 fail-open）
  const whereClause: Record<string, unknown> = {
    audioUrl: { not: null },
    episode: { novelPromotionProject: { projectId } },
  }

  if (episodeId) {
    const episode = await prisma.novelPromotionEpisode.findFirst({
      where: {
        id: episodeId,
        novelPromotionProject: { projectId },
      },
      select: { id: true },
    })
    if (!episode) throw new ApiError('NOT_FOUND')
    whereClause.episodeId = episode.id
  } else {
    // 如果没有指定 episodeId，获取该项目所有剧集的配音
    const npData = await prisma.novelPromotionProject.findFirst({
      where: { projectId },
      include: { episodes: { select: { id: true } } }
    })
    if (!npData || npData.episodes.length === 0) {
      throw new ApiError('NOT_FOUND')
    }
    whereClause.episodeId = { in: npData.episodes.map(e => e.id) }
  }

  const voiceLines = await prisma.novelPromotionVoiceLine.findMany({
    where: whereClause,
    orderBy: [
      { lineIndex: 'asc' }  // 按台词序号排序（绝对顺序）
    ]
  })

  if (voiceLines.length === 0) {
    throw new ApiError('NOT_FOUND')
  }

  _ulogInfo(`Preparing to download ${voiceLines.length} voice lines for project ${projectId}`)

  // 音频文件已压缩，使用 level 0 避免无效高 CPU 占用
  const archive = archiver('zip', { zlib: { level: 0 } })

  const stream = new ReadableStream({
    start(controller) {
      archive.on('data', (chunk) => controller.enqueue(chunk))
      archive.on('end', () => controller.close())
      archive.on('error', (err) => controller.error(err))
      processVoices()
    }
  })

  const workspaceOwnerId = authResult.session.user.id

  async function processVoices() {
    for (const line of voiceLines) {
      try {
        if (!line.audioUrl) continue

        _ulogInfo(`Downloading voice ${line.lineIndex}: ${line.audioUrl}`)

        const storageKey = await resolveStorageKeyFromMediaValue(line.audioUrl)
        const audioData = await readOwnedExportMediaBuffer({
          rawUrl: line.audioUrl,
          workspaceOwnerId,
          projectId,
          maxBytes: MAX_EXPORT_VOICE_BYTES,
          timeoutMs: 60_000,
          signal: request.signal,
        })

        // 清理发言人名称中的非法字符
        const safeSpeaker = line.speaker.replace(/[\\/:*?"<>|]/g, '_')

        // 截取台词内容前15字作为文件名的一部分
        const safeContent = line.content.slice(0, 15).replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, '_')

        // 确定文件扩展名
        const extSource = storageKey || line.audioUrl
        const ext = extSource.endsWith('.wav') ? 'wav' : 'mp3'

        // 文件名格式: 序号_名字_语音内容.mp3（按绝对顺序排列，不按发言人分文件夹）
        const fileName = `${String(line.lineIndex).padStart(3, '0')}_${safeSpeaker}_${safeContent}.${ext}`

        archive.append(audioData, { name: fileName })
        _ulogInfo(`Added ${fileName} to archive`)
      } catch (error) {
        _ulogError(`Failed to download voice line ${line.lineIndex}:`, error)
      }
    }

    await archive.finalize()
    _ulogInfo('Archive finalized')
  }

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(project.name)}_voices.zip"`,
      'X-Nori-Delivery-Mode': 'compat-sync-download',
      'X-Nori-Replacement-Endpoint': `/api/novel-promotion/${projectId}/export-queue`,
      'X-Nori-Replacement-Artifact': `/api/novel-promotion/${projectId}/export-artifact`,
    }
  })
})
