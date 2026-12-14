import { describe, expect, it, vi } from 'vitest'
import { buildMockRequest } from '../../helpers/request'

const auth = vi.hoisted(() => ({
  requireProjectAuthLight: vi.fn(async () => ({
    session: {
      user: {
        id: 'manager-user',
        actorId: 'storyboard-user',
        workspaceOwnerId: 'manager-user',
        role: 'storyboard',
        name: '分镜师',
      },
    },
    project: { id: 'project-1', userId: 'manager-user' },
  })),
  isErrorResponse: (value: unknown) => value instanceof Response,
}))
const requireCanvasInProject = vi.hoisted(() => vi.fn(async () => ({ id: 'canvas-1' })))
const uploadFrameosMaterial = vi.hoisted(() => vi.fn(async () => Response.json({ success: true })))
const registerFrameosMaterial = vi.hoisted(() => vi.fn(async () => ({ id: 'material-from-url' })))
const prismaMock = vi.hoisted(() => ({
  canvasNode: {
    findMany: vi.fn(async () => [{
      id: 'node-url',
      type: 'video',
      data: { title: '外部视频', videoUrl: 'https://cdn.example.com/external.mp4' },
    }]),
  },
  frameosMaterial: {
    findFirst: vi.fn(async (): Promise<{ id: string; storageKey?: string | null; resultUrl?: string | null } | null> => ({ id: 'material-1' })),
    update: vi.fn(async () => ({ id: 'material-1', isFavorited: true })),
  },
}))

vi.mock('@/lib/api-auth', () => auth)
vi.mock('@/lib/canvas/access', () => ({ requireCanvasInProject }))
vi.mock('@/lib/frameos/material-upload', () => ({ uploadFrameosMaterial }))
vi.mock('@/lib/frameos/material-service', () => ({ registerFrameosMaterial }))
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))

import { PATCH, POST } from '@/app/api/projects/[projectId]/canvas/[canvasId]/materials/route'

describe('3D studio canvas screenshot upload route', () => {
  it('reuses verified canvas access for every creative-tool user', async () => {
    const request = buildMockRequest({
      path: '/api/projects/project-1/canvas/canvas-1/materials',
      method: 'POST',
    })
    const response = await POST(request, {
      params: Promise.resolve({ projectId: 'project-1', canvasId: 'canvas-1' }),
    })

    expect(response.status).toBe(200)
    expect(auth.requireProjectAuthLight).toHaveBeenCalledWith('project-1', ['canvasWrite'])
    expect(requireCanvasInProject).toHaveBeenCalledWith('canvas-1', 'project-1')
    expect(uploadFrameosMaterial).toHaveBeenCalledWith(
      request,
      expect.objectContaining({ user: expect.objectContaining({ id: 'manager-user', actorId: 'storyboard-user' }) }),
      { expectedProjectId: 'project-1', projectAccessVerified: true },
    )
  })

  it('bookmarks only a material visible to the verified canvas project', async () => {
    const response = await PATCH(buildMockRequest({
      path: '/api/projects/project-1/canvas/canvas-1/materials',
      method: 'PATCH',
      body: { materialId: 'material-1', isFavorited: true },
    }), {
      params: Promise.resolve({ projectId: 'project-1', canvasId: 'canvas-1' }),
    })

    expect(response.status).toBe(200)
    expect(prismaMock.frameosMaterial.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'material-1',
        userId: 'manager-user',
        deletedAt: null,
        projectId: 'project-1',
      },
      select: { id: true },
    })
    expect(prismaMock.frameosMaterial.update).toHaveBeenCalledWith({
      where: { id: 'material-1' },
      data: { isFavorited: true },
      select: { id: true, isFavorited: true },
    })
  })

  it('rejects unowned external URL video nodes and promotes workspace-owned storage keys (ADM-024)', async () => {
    const rejected = await POST(buildMockRequest({
      path: '/api/projects/project-1/canvas/canvas-1/materials',
      method: 'POST',
      body: { nodeIds: ['node-url'] },
    }), {
      params: Promise.resolve({ projectId: 'project-1', canvasId: 'canvas-1' }),
    })
    expect(rejected.status).toBe(400)
    expect(registerFrameosMaterial).not.toHaveBeenCalled()

    prismaMock.canvasNode.findMany.mockResolvedValueOnce([{
      id: 'node-owned',
      type: 'video',
      data: { title: '工作区视频', videoUrl: 'video/manager-user/clip.mp4' },
    }])
    prismaMock.frameosMaterial.findFirst.mockResolvedValueOnce({
      id: 'material-owned-1',
      storageKey: 'video/manager-user/clip.mp4',
    })
    const response = await POST(buildMockRequest({
      path: '/api/projects/project-1/canvas/canvas-1/materials',
      method: 'POST',
      body: { nodeIds: ['node-owned'] },
    }), {
      params: Promise.resolve({ projectId: 'project-1', canvasId: 'canvas-1' }),
    })

    expect(response.status).toBe(200)
    expect(registerFrameosMaterial).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'manager-user',
      projectId: 'project-1',
      title: '工作区视频',
      type: 'video',
      resultUrl: 'video/manager-user/clip.mp4',
      source: 'creative',
    }))
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      materialByNodeId: { 'node-owned': 'material-from-url' },
    })
  })
})
