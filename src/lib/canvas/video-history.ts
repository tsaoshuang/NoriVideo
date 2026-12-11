import { prisma } from '@/lib/prisma'
import { sanitizePublicCanvasData } from '@/lib/task/public-presentation'
import type { CanvasGenerationHistoryItem, CanvasGenerationReferenceSummary } from '@/features/canvas/types'

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function references(value: unknown): CanvasGenerationReferenceSummary[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const ref = record(entry)
    if (typeof ref.id !== 'string' || typeof ref.title !== 'string' || (ref.type !== 'image' && ref.type !== 'video' && ref.type !== 'audio')) return []
    return [ref as CanvasGenerationReferenceSummary]
  })
}

/** The node JSON holds recent history. Completed generation assets remain addressable after it is compacted. */
export async function readCanvasVideoHistory(projectId: string, canvasId: string, nodeId: string, recent: CanvasGenerationHistoryItem[]) {
  const assets = await prisma.frameosToolboxAsset.findMany({
    where: {
      projectId,
      type: 'video',
      bizType: 'video_generation',
      status: 'ready',
      resultUrl: { not: null },
      AND: [
        { params: { path: '$.canvasId', equals: canvasId } },
        { params: { path: '$.nodeId', equals: nodeId } },
      ],
    },
    select: { id: true, resultUrl: true, materialId: true, modelId: true, params: true, createdAt: true },
  })
  const cachedAssetIds = new Set(recent.filter((item) => item.status === 'ready' && item.url).map((item) => item.assetId))
  const archived: CanvasGenerationHistoryItem[] = assets.filter((asset) => !cachedAssetIds.has(asset.id)).map((asset) => {
    const params = record(asset.params)
    const parameters: NonNullable<CanvasGenerationHistoryItem['parameters']> = {}
    for (const key of ['inputMode', 'aspectRatio', 'resolution', 'quality', 'duration', 'fps', 'generateAudio']) {
      const value = params[key]
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') parameters[key] = value
    }
    return {
      id: `asset:${asset.id}`,
      assetId: asset.id,
      url: asset.resultUrl,
      materialId: asset.materialId,
      modelKey: typeof params.modelKey === 'string' ? params.modelKey : asset.modelId,
      prompt: typeof params.prompt === 'string' ? params.prompt : null,
      references: references(params.referenceSummary),
      parameters,
      source: 'generation',
      status: 'ready',
      createdAt: asset.createdAt.toISOString(),
    }
  })
  const archiveByAssetId = new Map(archived.map((item) => [item.assetId, item]))
  const recentAssetIds = new Set(recent.map((item) => item.assetId))
  const history = recent.map((item) => {
    const completed = archiveByAssetId.get(item.assetId)
    return completed ? { ...item, url: completed.url, materialId: completed.materialId, status: 'ready' as const, errorMessage: null } : item
  })
  return [...history, ...sanitizePublicCanvasData(archived.filter((item) => !recentAssetIds.has(item.assetId))) as CanvasGenerationHistoryItem[]]
}
