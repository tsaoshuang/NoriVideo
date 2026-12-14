import { logInfo as _ulogInfo, logError as _ulogError } from '@/lib/logging/core'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import archiver from 'archiver'
import { resolveStorageKeyFromMediaValue } from '@/lib/media/service'
import { readOwnedExportMediaBuffer } from '@/lib/media/storage-ownership'
import { requireProjectAuthLight, isErrorResponse } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { resolveExportScope } from '@/lib/novel-promotion/export-scope'

const MAX_EXPORT_IMAGE_BYTES = 30 * 1024 * 1024

interface PanelData {
  id?: string
  panelIndex: number | null
  description: string | null
  imageUrl: string | null
}

interface StoryboardData {
  clipId: string
  panels?: PanelData[]
}

interface ClipData {
  id: string
}

interface EpisodeData {
  storyboards?: StoryboardData[]
  clips?: ClipData[]
}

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

  // 收集所有有图片的 panel
  interface ImageItem {
    panelId?: string
    description: string
    imageUrl: string
    clipIndex: number
    panelIndex: number
  }
  const images: ImageItem[] = []

  // 从 episodes 中获取所有 storyboards 和 clips
  const allStoryboards: StoryboardData[] = []
  const allClips: ClipData[] = []
  for (const episode of episodes) {
    allStoryboards.push(...(episode.storyboards || []))
    allClips.push(...(episode.clips || []))
  }

  // 遍历所有 storyboard 和 panel
  for (const storyboard of allStoryboards) {
    // 使用 clip 在 clips 数组中的索引来排序
    const clipIndex = allClips.findIndex((clip) => clip.id === storyboard.clipId)

    // 使用独立的 Panel 记录
    const panels = storyboard.panels || []
    for (const panel of panels) {
      if (panel.imageUrl) {
        images.push({
          panelId: panel.id,
          description: panel.description || `镜头`,
          imageUrl: panel.imageUrl,
          clipIndex: clipIndex >= 0 ? clipIndex : 999,
          panelIndex: panel.panelIndex || 0
        })
      }
    }
  }

  // 按 clipIndex 和 panelIndex 排序
  images.sort((a, b) => {
    if (a.clipIndex !== b.clipIndex) {
      return a.clipIndex - b.clipIndex
    }
    return a.panelIndex - b.panelIndex
  })

  // 重新分配连续的全局索引
  const indexedImages = images.map((v, idx) => ({
    ...v,
    index: idx + 1
  }))

  if (indexedImages.length === 0) {
    throw new ApiError('INVALID_PARAMS')
  }

  _ulogInfo(`Preparing to download ${indexedImages.length} images for project ${projectId}`)

  // 图片已为压缩格式，使用 level 0 避免无意义 CPU 消耗
  const archive = archiver('zip', { zlib: { level: 0 } })
  const workspaceOwnerId = authResult.session.user.id

  const stream = new ReadableStream({
    start(controller) {
      archive.on('data', (chunk) => controller.enqueue(chunk))
      archive.on('end', () => controller.close())
      archive.on('error', (err) => controller.error(err))
      processImages()
    }
  })

  async function processImages() {
    for (const image of indexedImages) {
      try {
        _ulogInfo(`Downloading image ${image.index}: ${image.imageUrl}`)

        const imageData = await readOwnedExportMediaBuffer({
          rawUrl: image.imageUrl,
          workspaceOwnerId,
          projectId,
          panelId: image.panelId,
          maxBytes: MAX_EXPORT_IMAGE_BYTES,
          timeoutMs: 60_000,
          signal: request.signal,
        })
        const storageKey = await resolveStorageKeyFromMediaValue(image.imageUrl)
        let extension = 'png'
        const extSource = (storageKey || image.imageUrl).split('?')[0]?.split('#')[0] || ''
        const keyExt = extSource.split('.').pop()?.toLowerCase()
        if (keyExt && ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(keyExt)) {
          extension = keyExt === 'jpeg' ? 'jpg' : keyExt
        }

        // 文件名使用描述，清理非法字符
        const safeDesc = image.description.slice(0, 50).replace(/[\\/:*?"<>|]/g, '_')
        const fileName = `${String(image.index).padStart(3, '0')}_${safeDesc}.${extension}`
        archive.append(imageData, { name: fileName })
        _ulogInfo(`Added ${fileName} to archive`)
      } catch (error) {
        _ulogError(`Failed to download image ${image.index}:`, error)
      }
    }

    await archive.finalize()
    _ulogInfo('Archive finalized')
  }

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(project.name)}_images.zip"`,
      'X-Nori-Delivery-Mode': 'compat-sync-download',
      'X-Nori-Replacement-Endpoint': `/api/novel-promotion/${projectId}/export-queue`,
      'X-Nori-Replacement-Artifact': `/api/novel-promotion/${projectId}/export-artifact`,
    }
  })
})
