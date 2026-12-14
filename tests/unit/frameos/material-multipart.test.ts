import { beforeEach, describe, expect, it, vi } from 'vitest'

const storageMocks = vi.hoisted(() => ({
  abortMultipartUpload: vi.fn(async () => undefined),
  completeMultipartUpload: vi.fn(async ({ key }: { key: string }) => ({ key })),
  deleteObject: vi.fn(async () => undefined),
  generateUniqueKey: vi.fn((prefix: string, ext: string) => `images/${prefix}-test.${ext}`),
  getSignedMultipartPartUrl: vi.fn(async ({ partNumber }: { partNumber: number }) => `https://tos.example/part-${partNumber}`),
  getSignedPutObjectUrl: vi.fn(async ({ key }: { key: string }) => `https://tos.example/${key}?sig=put`),
  initiateMultipartUpload: vi.fn(async () => ({ uploadId: 'up-123' })),
  objectExists: vi.fn(async () => true),
  supportsDirectMultipartUpload: vi.fn(() => true),
  supportsDirectPutUpload: vi.fn(() => true),
  supportsMultipartUpload: vi.fn(() => true),
  uploadMultipartPart: vi.fn(async ({ partNumber }: { partNumber: number }) => ({ etag: `"etag-${partNumber}"` })),
}))

const redisStore = vi.hoisted(() => new Map<string, string>())
const redisMocks = vi.hoisted(() => ({
  set: vi.fn(async (key: string, value: string) => {
    redisStore.set(key, value)
    return 'OK'
  }),
  get: vi.fn(async (key: string) => redisStore.get(key) ?? null),
  del: vi.fn(async (key: string) => {
    redisStore.delete(key)
    return 1
  }),
}))

const registerMaterialMock = vi.hoisted(() => vi.fn(async (input: Record<string, unknown>) => ({
  id: 'mat-1',
  title: input.title,
  storageKey: input.storageKey,
  resultUrl: `/api/files/${String(input.storageKey)}`,
  metadata: input.metadata,
})))

vi.mock('@/lib/storage', () => storageMocks)
vi.mock('@/lib/redis', () => ({ redis: redisMocks }))
vi.mock('@/lib/prisma', () => ({
  prisma: { project: { findFirst: vi.fn(async () => ({ id: 'proj-1' })) } },
}))
vi.mock('@/lib/collaboration/access', () => ({
  getWorkspaceActor: vi.fn(() => ({ actorId: 'user-1', workspaceOwnerId: 'owner-1' })),
  projectReadWhere: vi.fn(() => ({ id: 'proj-1' })),
}))
vi.mock('@/lib/frameos/material-service', () => ({
  registerFrameosMaterial: registerMaterialMock,
}))

import type { AuthSession } from '@/lib/api-auth'
import {
  MAX_MULTIPART_PART_SIZE_BYTES,
  MIN_MULTIPART_PART_SIZE_BYTES,
  MULTIPART_INITIAL_PRESIGN_BATCH,
  MULTIPART_PART_SIZE_BYTES,
  abortFrameosVideoMultipartUpload,
  completeFrameosVideoMultipartUpload,
  initFrameosVideoMultipartUpload,
  resolveMultipartPartSize,
} from '@/lib/frameos/material-multipart'

const session = {
  user: { id: 'user-1', name: '测试用户', role: 'user' },
} as unknown as AuthSession

describe('material-multipart backend optimization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    redisStore.clear()
    storageMocks.supportsDirectPutUpload.mockReturnValue(true)
    storageMocks.supportsDirectMultipartUpload.mockReturnValue(true)
    storageMocks.supportsMultipartUpload.mockReturnValue(true)
    storageMocks.objectExists.mockResolvedValue(true)
  })

  it('chooses adaptive part sizes so 2 GB fits within one initial presign batch', () => {
    expect(resolveMultipartPartSize(30 * 1024 * 1024)).toBe(MIN_MULTIPART_PART_SIZE_BYTES)
    expect(resolveMultipartPartSize(64 * 1024 * 1024)).toBe(MIN_MULTIPART_PART_SIZE_BYTES)
    expect(resolveMultipartPartSize(120 * 1024 * 1024)).toBe(MULTIPART_PART_SIZE_BYTES)
    expect(resolveMultipartPartSize(500 * 1024 * 1024)).toBe(MAX_MULTIPART_PART_SIZE_BYTES)
    const maxPartsFor2Gb = Math.ceil((2 * 1024 * 1024 * 1024) / resolveMultipartPartSize(2 * 1024 * 1024 * 1024))
    expect(maxPartsFor2Gb).toBe(128)
    expect(maxPartsFor2Gb).toBeLessThanOrEqual(MULTIPART_INITIAL_PRESIGN_BATCH)
  })

  it('uses direct single_put for <= 16 MB videos on TOS without initiateMultipartUpload', async () => {
    const init = await initFrameosVideoMultipartUpload(session, {
      fileName: 'clip.mp4',
      contentType: 'video/mp4',
      sizeBytes: 12 * 1024 * 1024,
      projectId: 'personal',
    })

    expect(init.uploadMode).toBe('single_put')
    expect(init.partCount).toBe(1)
    expect(init.directUploadSupported).toBe(true)
    expect(init.presignedPutUrl).toContain('https://tos.example/')
    expect(storageMocks.initiateMultipartUpload).not.toHaveBeenCalled()
    expect(storageMocks.getSignedPutObjectUrl).toHaveBeenCalledTimes(1)

    const completed = await completeFrameosVideoMultipartUpload(session, {
      uploadSessionId: init.uploadSessionId,
      parts: [],
      durationSeconds: 24.5,
      width: 1080,
      height: 1920,
    })

    expect(storageMocks.objectExists).toHaveBeenCalledWith(init.storageKey)
    expect(storageMocks.completeMultipartUpload).not.toHaveBeenCalled()
    expect(completed.success).toBe(true)
    expect(registerMaterialMock).toHaveBeenCalledWith(expect.objectContaining({
      storageKey: init.storageKey,
      metadata: expect.objectContaining({
        singleDirectUpload: true,
        directUpload: true,
        durationSeconds: 24.5,
        width: 1080,
        height: 1920,
      }),
    }))
  })

  it('rejects single_put completion if the object has not landed in storage', async () => {
    const init = await initFrameosVideoMultipartUpload(session, {
      fileName: 'clip.mp4',
      contentType: 'video/mp4',
      sizeBytes: 5 * 1024 * 1024,
      projectId: 'personal',
    })
    storageMocks.objectExists.mockResolvedValueOnce(false)

    await expect(
      completeFrameosVideoMultipartUpload(session, {
        uploadSessionId: init.uploadSessionId,
        parts: [],
      }),
    ).rejects.toThrow('视频文件尚未上传完成')
    expect(registerMaterialMock).not.toHaveBeenCalled()
  })

  it('cleans up storage object on single_put abort without abortMultipartUpload', async () => {
    const init = await initFrameosVideoMultipartUpload(session, {
      fileName: 'clip.mp4',
      contentType: 'video/mp4',
      sizeBytes: 4 * 1024 * 1024,
      projectId: 'personal',
    })
    await abortFrameosVideoMultipartUpload(session, init.uploadSessionId)

    expect(storageMocks.deleteObject).toHaveBeenCalledWith(init.storageKey)
    expect(storageMocks.abortMultipartUpload).not.toHaveBeenCalled()
  })

  it('pre-signs all parts upfront for large videos (> 256 MB) with 16 MB parts', async () => {
    const sizeBytes = 500 * 1024 * 1024
    const init = await initFrameosVideoMultipartUpload(session, {
      fileName: 'master.mp4',
      contentType: 'video/mp4',
      sizeBytes,
      projectId: 'personal',
    })

    expect(init.uploadMode).toBe('multipart')
    expect(init.partSize).toBe(16 * 1024 * 1024)
    expect(init.partCount).toBe(32)
    expect(Object.keys(init.presignedPartUrls)).toHaveLength(32)
    expect(storageMocks.initiateMultipartUpload).toHaveBeenCalledTimes(1)
  })
})
