import { logInfo as _ulogInfo, logError as _ulogError } from '@/lib/logging/core'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import archiver from 'archiver'
import { downloadOwnedExportMediaToFile } from '@/lib/media/storage-ownership'
import { requireProjectAuthLight, isErrorResponse } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { resolveExportScope } from '@/lib/novel-promotion/export-scope'
import { buildNovelVideoExportFileName } from '@/lib/novel-promotion/video-export-name'
import { resolveGenerationExportMetadata } from '@/lib/novel-promotion/generation-export-metadata'

const MAX_EXPORT_VIDEO_BYTES = 250 * 1024 * 1024
const MAX_EXPORT_VIDEO_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024

interface PanelData {
  id?: string
  panelIndex: number | null
  description: string | null
  videoUrl: string | null
  lipSyncVideoUrl: string | null
}

interface StoryboardData {
  id: string
  clipId: string
  panels?: PanelData[]
}

interface ClipData {
  id: string
}

interface EpisodeData {
  name?: string | null
  episodeNumber?: number | null
  storyboards?: StoryboardData[]
  clips?: ClipData[]
}

export const POST = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> }
) => {
  const { projectId } = await context.params

  // 解析请求体
  const body = await request.json()
  const { episodeId: rawEpisodeId, panelPreferences } = body as {
    episodeId?: string
    panelPreferences?: Record<string, boolean>  // key: panelKey, value: true=口型同步, false=原始
  }

  // 🔐 统一权限验证
  const authResult = await requireProjectAuthLight(projectId)
  if (isErrorResponse(authResult)) return authResult
  const { project } = authResult
  const scope = await resolveExportScope({
    projectId,
    episodeId: rawEpisodeId,
  })
  if (!scope) {
    throw new ApiError('NOT_FOUND')
  }
  const exportProject = await prisma.project.findUnique({ where: { id: projectId }, select: { work: { select: { name: true } } } })
  const { episodeId } = scope

  // 根据是否指定 episodeId 来获取数据
  let episodes: EpisodeData[] = []

  if (episodeId) {
    // 只获取指定剧集的数据
    const episode = await prisma.novelPromotionEpisode.findFirst({
      where: {
        id: episodeId,
        novelPromotionProject: { projectId },
      },
      include: {
        storyboards: {
          include: {
            panels: { orderBy: { panelIndex: 'asc' } }
          },
          orderBy: { createdAt: 'asc' }
        },
        clips: {
          orderBy: { createdAt: 'asc' }
        }
      }
    })
    if (episode) {
      episodes = [episode]
    }
  } else {
    // 获取所有剧集的数据
    const npData = await prisma.novelPromotionProject.findFirst({
      where: { projectId },
      include: {
        episodes: {
          include: {
            storyboards: {
              include: {
                panels: { orderBy: { panelIndex: 'asc' } }
              },
              orderBy: { createdAt: 'asc' }
            },
            clips: {
              orderBy: { createdAt: 'asc' }
            }
          }
        }
      }
    })
    episodes = npData?.episodes || []
  }

  if (episodes.length === 0) {
    throw new ApiError('NOT_FOUND')
  }
  const exportSettings = await prisma.novelPromotionProject.findUnique({
    where: { projectId },
    select: { exportNamingTemplate: true },
  })

  // 收集所有有视频的 panel
  interface VideoItem {
    panelId?: string
    description: string
    videoUrl: string
    clipIndex: number  // 使用 clip 在数组中的索引
    panelIndex: number
    isLipSync?: boolean  // 是否为口型同步视频
    episodeName?: string | null
  }
  const videos: VideoItem[] = []

  // 从 episodes 中获取所有 storyboards 和 clips
  const allStoryboards: StoryboardData[] = []
  const allClips: ClipData[] = []
  const storyboardEpisodeNames = new Map<string, string | null>()
  for (const episode of episodes) {
    allStoryboards.push(...(episode.storyboards || []))
    allClips.push(...(episode.clips || []))
    for (const storyboard of episode.storyboards || []) {
      storyboardEpisodeNames.set(
        storyboard.id,
        episode.name || (episode.episodeNumber ? `第${String(episode.episodeNumber).padStart(3, '0')}集` : null),
      )
    }
  }

  // 遍历所有 storyboard 和 panel
  for (const storyboard of allStoryboards) {
    // 使用 clip 在 clips 数组中的索引来排序（兼容 Agent 模式）
    const clipIndex = allClips.findIndex((clip) => clip.id === storyboard.clipId)

    // 使用独立的 Panel 记录
    const panels = storyboard.panels || []
    for (const panel of panels) {
      // 构建 panelKey 用于查找偏好
      const panelKey = `${storyboard.id}-${panel.panelIndex || 0}`
      // 获取该 panel 的偏好，默认 true（口型同步优先）
      const preferLipSync = panelPreferences?.[panelKey] ?? true

      // 根据用户偏好选择视频类型
      let videoUrl: string | null = null
      let isLipSync = false

      if (preferLipSync) {
        // 优先口型同步视频，其次原始视频
        videoUrl = panel.lipSyncVideoUrl || panel.videoUrl
        isLipSync = !!panel.lipSyncVideoUrl
      } else {
        // 优先原始视频，其次口型同步视频（如果只有口型同步视频也下载）
        videoUrl = panel.videoUrl || panel.lipSyncVideoUrl
        isLipSync = !panel.videoUrl && !!panel.lipSyncVideoUrl
      }

      if (videoUrl) {
        videos.push({
          panelId: panel.id,
          description: panel.description || `镜头`,
          videoUrl: videoUrl,
          clipIndex: clipIndex >= 0 ? clipIndex : 999,  // 找不到时排最后
          panelIndex: panel.panelIndex || 0,
          isLipSync,
          episodeName: storyboardEpisodeNames.get(storyboard.id) || null,
        })
      }
    }
  }

  // 按 clipIndex 和 panelIndex 排序
  videos.sort((a, b) => {
    if (a.clipIndex !== b.clipIndex) {
      return a.clipIndex - b.clipIndex
    }
    return a.panelIndex - b.panelIndex
  })

  // 重新分配连续的全局索引
  const indexedVideos = videos.map((v, idx) => ({
    ...v,
    index: idx + 1
  }))

  if (indexedVideos.length === 0) {
    throw new ApiError('INVALID_PARAMS')
  }

  _ulogInfo(`Preparing to download ${indexedVideos.length} videos for project ${projectId}`)

  // MP4 视频本身已高度压缩，使用 level 0 流式归档，避免整包驻留内存导致 OOM
  const archive = archiver('zip', { zlib: { level: 0 } })
  const workspaceOwnerId = authResult.session.user.id
  const workDir = await mkdtemp(path.join(tmpdir(), 'nori-video-zip-'))
  let cleanedUp = false
  const cleanupWorkDir = async () => {
    if (cleanedUp) return
    cleanedUp = true
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      archive.on('data', (chunk) => {
        controller.enqueue(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk))
      })
      archive.on('end', () => {
        void cleanupWorkDir()
        controller.close()
      })
      archive.on('error', (err) => {
        void cleanupWorkDir()
        controller.error(err)
      })
      void processVideos()
    },
    cancel() {
      archive.abort()
      void cleanupWorkDir()
    },
  })

  async function processVideos() {
    let totalBytes = 0
    try {
      for (const video of indexedVideos) {
        try {
          _ulogInfo(`Downloading video ${video.index}`)
          const tmpFile = path.join(workDir, `video_${String(video.index).padStart(4, '0')}.mp4`)
          const sizeBytes = await downloadOwnedExportMediaToFile({
            rawUrl: video.videoUrl,
            destPath: tmpFile,
            workspaceOwnerId,
            projectId,
            panelId: video.panelId,
            maxBytes: MAX_EXPORT_VIDEO_BYTES,
            timeoutMs: 120_000,
            signal: request.signal,
          })
          totalBytes += sizeBytes
          if (totalBytes > MAX_EXPORT_VIDEO_ARCHIVE_BYTES) {
            throw new Error('ARCHIVE_SIZE_LIMIT_EXCEEDED')
          }

          // 文件名使用描述，清理非法字符
          const safeDesc = video.description.slice(0, 50).replace(/[\\/:*?"<>|]/g, '_')
          const fileName = buildNovelVideoExportFileName({
            projectName: exportProject?.work.name || project.name,
            episodeName: video.episodeName,
            sequence: video.index,
            generationName: safeDesc,
            ...await resolveGenerationExportMetadata(projectId, video.videoUrl),
            template: exportSettings?.exportNamingTemplate,
          })
          archive.file(tmpFile, { name: fileName })
          _ulogInfo(`Added ${fileName} to archive`)
        } catch (error) {
          _ulogError(`Failed to download video ${video.index}:`, error)
        }
      }

      await archive.finalize()
      _ulogInfo('Archive finalized')
    } catch (error) {
      archive.emit('error', error instanceof Error ? error : new Error(String(error)))
    }
  }

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(project.name)}_videos.zip"`,
      'X-Nori-Delivery-Mode': 'compat-sync-download',
      'X-Nori-Replacement-Endpoint': `/api/novel-promotion/${projectId}/export-queue`,
      'X-Nori-Replacement-Artifact': `/api/novel-promotion/${projectId}/export-artifact`,
    }
  })
})
