import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const storageMock = vi.hoisted(() => ({
  uploads: new Map<string, { body: Buffer; contentType?: string }>(),
  deletedKeys: [] as string[],
  uploadObject: vi.fn(async (body: Buffer, key: string, _retries?: number, contentType?: string) => {
    storageMock.uploads.set(key, { body, contentType })
    return key
  }),
  getObjectBuffer: vi.fn(async (key: string) => {
    const found = storageMock.uploads.get(key)
    if (!found) throw new Error('ENOENT')
    return found.body
  }),
  deleteObject: vi.fn(async (key: string) => {
    storageMock.deletedKeys.push(key)
    storageMock.uploads.delete(key)
  }),
}))

vi.mock('@/lib/storage', () => ({
  uploadObject: storageMock.uploadObject,
  getObjectBuffer: storageMock.getObjectBuffer,
  deleteObject: storageMock.deleteObject,
}))

import { resetServiceConfigCache } from '@/lib/service-config'
import {
  clearSupportGroupQrImage,
  detectSupportQrImageMime,
  getSupportGroupQrAdminView,
  getSupportGroupQrPublicView,
  readSupportGroupQrImageBuffer,
  resetSupportGroupQrCache,
  updateSupportGroupQrMeta,
  uploadSupportGroupQrImage,
} from '@/lib/platform-services/support-group-qr'

const PNG_HEADER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
])
const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])

describe('Enterprise WeCom support group QR config & upload lifecycle', () => {
  let tmpDir: string
  let prevConfigPath: string | undefined

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-support-qr-'))
    prevConfigPath = process.env.NORI_SERVICE_CONFIG
    process.env.NORI_SERVICE_CONFIG = path.join(tmpDir, 'services.json')
    resetServiceConfigCache()
    resetSupportGroupQrCache()
    storageMock.uploads.clear()
    storageMock.deletedKeys = []
    storageMock.uploadObject.mockClear()
    storageMock.getObjectBuffer.mockClear()
    storageMock.deleteObject.mockClear()
  })

  afterEach(() => {
    if (prevConfigPath === undefined) delete process.env.NORI_SERVICE_CONFIG
    else process.env.NORI_SERVICE_CONFIG = prevConfigPath
    resetServiceConfigCache()
    resetSupportGroupQrCache()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('validates image magic bytes and rejects SVG/script payloads', () => {
    expect(detectSupportQrImageMime(PNG_HEADER)).toBe('image/png')
    expect(detectSupportQrImageMime(JPEG_HEADER)).toBe('image/jpeg')
    expect(detectSupportQrImageMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull()
  })

  it('uploads, streams inline on both billing & admin surfaces, hot-replaces, toggles visibility, and clears cleanly', async () => {
    expect(getSupportGroupQrPublicView()).toMatchObject({
      enabled: false,
      configured: false,
      imageUrl: null,
    })

    // Upload first PNG QR
    const first = await uploadSupportGroupQrImage({
      buffer: PNG_HEADER,
      fileName: 'wecom-group-v1.png',
      title: '蓝喵企业微信服务群',
      subtitle: '扫码进群，获取大额充值与开票支持',
      operatorId: 'admin_1',
    })
    expect(first.configured).toBe(true)
    expect(first.enabled).toBe(true)
    expect(first.imageKey).toMatch(/^platform-assets\/support-group-qr\/.+\.png$/)
    expect(first.imageUrl).toMatch(/^\/api\/admin\/payments\/support-qr\?image=1&v=/)

    // Public view exposes billing inline image URL immediately (never blocked by storage access guard)
    const pub1 = getSupportGroupQrPublicView()
    expect(pub1.enabled).toBe(true)
    expect(pub1.imageUrl).toMatch(/^\/api\/billing\/support-qr\?image=1&v=/)
    expect(pub1.title).toBe('蓝喵企业微信服务群')

    const imgBuf = await readSupportGroupQrImageBuffer({ allowDisabled: false })
    expect(imgBuf?.mimeType).toBe('image/png')
    expect(imgBuf?.buffer.equals(PNG_HEADER)).toBe(true)

    // Replace with second JPEG QR -> cleans up first TOS object
    const second = await uploadSupportGroupQrImage({
      buffer: JPEG_HEADER,
      fileName: 'wecom-group-v2.jpg',
      operatorId: 'admin_1',
    })
    expect(second.imageKey).toMatch(/\.jpg$/)
    expect(second.imageKey).not.toBe(first.imageKey)
    expect(storageMock.deletedKeys).toContain(first.imageKey)

    // Disable display without deleting image
    await updateSupportGroupQrMeta({ enabled: false, operatorId: 'admin_1' })
    expect(getSupportGroupQrPublicView()).toMatchObject({
      enabled: false,
      configured: true,
      imageUrl: null,
    })
    expect(await readSupportGroupQrImageBuffer({ allowDisabled: false })).toBeNull()
    expect((await readSupportGroupQrImageBuffer({ allowDisabled: true }))?.mimeType).toBe('image/jpeg')
    expect(getSupportGroupQrAdminView()).toMatchObject({
      enabled: false,
      configured: true,
      imageKey: second.imageKey,
    })

    // Reject unsupported file upload
    await expect(
      uploadSupportGroupQrImage({
        buffer: Buffer.from('<svg>bad</svg>'),
        fileName: 'evil.svg',
        operatorId: 'admin_1',
      }),
    ).rejects.toThrow('SUPPORT_QR_UNSUPPORTED_MIME')

    // Clear removes image from TOS and resets config
    const cleared = await clearSupportGroupQrImage('admin_1')
    expect(cleared.configured).toBe(false)
    expect(cleared.enabled).toBe(false)
    expect(cleared.imageUrl).toBeNull()
    expect(storageMock.deletedKeys).toContain(second.imageKey)
  })
})
