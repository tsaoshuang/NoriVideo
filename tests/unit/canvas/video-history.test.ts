import { describe, expect, it, vi } from 'vitest'
import { readCanvasVideoHistory } from '@/lib/canvas/video-history'
import type { CanvasGenerationHistoryItem } from '@/features/canvas/types'
import type { PlatformServiceConfigResponse } from '@/lib/platform-services/config'

const findMany = vi.hoisted(() => vi.fn())
vi.mock('@/lib/prisma', () => ({ prisma: { frameosToolboxAsset: { findMany } } }))

describe('canvas video history', () => {
  it('fills older ready versions from the owning node and deduplicates recent versions', async () => {
    const old = {
      id: 'old', resultUrl: '/media/old.mp4', materialId: 'old-material', modelId: 'video-model', createdAt: new Date('2026-10-01T13:00:00Z'),
      params: { prompt: '向山谷推进', duration: 8, referenceSummary: [{ id: 'reference-1', title: '山谷', type: 'image' }] },
    }
    const recent: CanvasGenerationHistoryItem = { id: 'asset:new', assetId: 'new', status: 'processing', createdAt: '2026-10-02T13:00:00Z' }
    findMany.mockResolvedValueOnce([old, { ...old, id: 'new', resultUrl: '/media/new.mp4' }])

    const items = await readCanvasVideoHistory('project', 'canvas', 'node', [recent])

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: { createdAt: 'desc' },
      where: expect.objectContaining({
        projectId: 'project',
        AND: [{ params: { path: '$.canvasId', equals: 'canvas' } }, { params: { path: '$.nodeId', equals: 'node' } }],
      }),
    }))
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ id: 'asset:new', status: 'ready', url: '/media/new.mp4', prompt: '向山谷推进', references: [{ id: 'reference-1' }] })
    expect(items[1]).toMatchObject({ id: 'asset:old', status: 'ready', url: '/media/old.mp4', prompt: '向山谷推进', references: [{ id: 'reference-1' }], parameters: { duration: 8 } })
  })

  it('sanitizes raw upstream provider modelId values unless the viewer is internal', async () => {
    const baseAsset = {
      resultUrl: '/media/clip.mp4',
      materialId: 'mat-1',
      createdAt: new Date('2026-10-01T13:00:00Z'),
      params: { prompt: '测试模型名' },
    }
    const config = {
      internalModelViewUserIds: ['internal-1'],
      teamModelMappings: {},
      catalogRoutes: [{ key: 'nori::custom-wan', type: 'video', displayName: '白牌电影模型', targetModelKey: 'topenrouter::secret-wan-x', enabled: true, sortOrder: 0 }],
    } as unknown as PlatformServiceConfigResponse

    findMany.mockResolvedValueOnce([
      { ...baseAsset, id: 'known', modelId: 'bopbop::happywan' },
      { ...baseAsset, id: 'routed', modelId: 'topenrouter::secret-wan-x' },
      { ...baseAsset, id: 'unmapped', modelId: 'kuaizi::internal-experimental-v9' },
    ])
    const externalItems = await readCanvasVideoHistory('project', 'canvas', 'node', [], {
      viewer: { userId: 'external-1' },
      platformConfig: config,
    })
    expect(externalItems.map((item) => item.modelKey)).toEqual(['HappyWan 全能', '白牌电影模型', null])

    findMany.mockResolvedValueOnce([{ ...baseAsset, id: 'known', modelId: 'bopbop::happywan' }])
    const internalItems = await readCanvasVideoHistory('project', 'canvas', 'node', [], {
      viewer: { userId: 'internal-1' },
      platformConfig: config,
    })
    expect(internalItems[0]?.modelKey).toBe('bopbop::happywan')
  })
})
