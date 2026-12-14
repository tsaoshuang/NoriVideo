import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inspectMp4AtomOrder, remuxMp4Faststart } from '@/lib/media/mp4-faststart'
import type { ServiceConfigStorageTos } from '@/lib/service-config'

const execFileAsync = promisify(execFile)

const storageConfigMock = vi.hoisted(() => ({
  tos: undefined as ServiceConfigStorageTos | undefined,
}))

vi.mock('@/lib/service-config', () => ({
  getServiceStorageConfig: () => ({
    type: 'tos',
    tos: storageConfigMock.tos,
  }),
}))

import { TosStorageProvider } from '@/lib/storage/providers/tos'

const BASE_TOS_CONFIG: ServiceConfigStorageTos = {
  endpoint: 'https://tos-cn-beijing.volces.com',
  publicEndpoint: 'https://tos-cn-beijing.volces.com',
  region: 'cn-beijing',
  bucket: 'nori-test',
  accessKey: 'test-ak',
  secretKey: 'test-sk',
  forcePathStyle: false,
}

describe('Volcengine CDN read URL generation & strict write/origin isolation', () => {
  afterEach(() => {
    storageConfigMock.tos = undefined
    vi.unstubAllEnvs()
  })

  it('returns null when cdnDomain is not configured', () => {
    vi.stubEnv('TOS_CDN_DOMAIN', '')
    storageConfigMock.tos = { ...BASE_TOS_CONFIG }
    const provider = new TosStorageProvider()
    expect(provider.buildCdnPlaybackUrl('toolbox-video/a.mp4', 3600)).toBeNull()
  })

  it('builds a clean CDN URL without bucket prefix or X-Tos signature when cdnAuthType is none', () => {
    storageConfigMock.tos = {
      ...BASE_TOS_CONFIG,
      cdnDomain: 'https://media.lanmiaoai.com/',
      cdnAuthType: 'none',
    }
    const provider = new TosStorageProvider()
    const url = provider.buildCdnPlaybackUrl('toolbox-video/a.mp4', 3600, 21600)
    expect(url).toBe('https://media.lanmiaoai.com/toolbox-video/a.mp4')
    expect(url).not.toContain('nori-test.')
    expect(url).not.toContain('X-Tos-')
    expect(provider.extractStorageKey(url)).toBe('toolbox-video/a.mp4')
    expect(provider.extractStorageKey('https://evil.example.com/toolbox-video/a.mp4')).toBeNull()
  })

  it('signs Volcengine CDN Type A URLs with bucketed hex expiration and md5 digest', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-04T10:00:00.000Z'))
      storageConfigMock.tos = {
        ...BASE_TOS_CONFIG,
        cdnDomain: 'https://media.lanmiaoai.com',
        cdnAuthType: 'volc-type-a',
        cdnAuthKey: 'secret-type-a-key',
      }
      const provider = new TosStorageProvider()
      const url = provider.buildCdnPlaybackUrl('video/clip 01.mp4', 3600, 21600)
      expect(url).toBeTruthy()
      const parsed = new URL(url!)
      expect(parsed.origin).toBe('https://media.lanmiaoai.com')
      expect(parsed.pathname).toBe('/video/clip%2001.mp4')
      const sign = parsed.searchParams.get('sign')
      const t = parsed.searchParams.get('t')
      expect(sign).toMatch(/^[0-9a-f]{32}$/)
      expect(t).toMatch(/^[0-9a-f]+$/)
      const expected = createHash('md5')
        .update(`secret-type-a-key/video/clip%2001.mp4${t}`)
        .digest('hex')
      expect(sign).toBe(expected)
    } finally {
      vi.useRealTimers()
    }
  })

  it('always keeps write/direct-PUT signed URLs pointed at TOS origin, never cdnDomain', async () => {
    storageConfigMock.tos = {
      ...BASE_TOS_CONFIG,
      cdnDomain: 'https://media.lanmiaoai.com',
      cdnAuthType: 'none',
    }
    const provider = new TosStorageProvider()
    const putUrl = await provider.getSignedPutObjectUrl({
      key: 'uploads/raw.mp4',
      expiresInSeconds: 600,
    })
    const parsed = new URL(putUrl)
    expect(parsed.host).toBe('nori-test.tos-cn-beijing.volces.com')
    expect(putUrl).not.toContain('media.lanmiaoai.com')
    expect(parsed.searchParams.get('X-Tos-Signature')).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('MP4 lossless faststart remux', () => {
  it('moves moov atom before mdat on a real non-faststart MP4 and preserves video data', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nori-faststart-test-'))
    const srcPath = path.join(tmpDir, 'non-faststart.mp4')
    try {
      await execFileAsync('ffmpeg', [
        '-hide_banner',
        '-loglevel', 'error',
        '-y',
        '-f', 'lavfi',
        '-i', 'color=c=black:s=64x64:d=0.4:r=10',
        '-c:v', 'mpeg4',
        '-pix_fmt', 'yuv420p',
        srcPath,
      ], { timeout: 15_000 })
      const original = await fs.readFile(srcPath)
      const before = inspectMp4AtomOrder(original)
      expect(before).not.toBeNull()
      expect(before!.mdatOffset).toBeGreaterThanOrEqual(0)
      expect(before!.moovOffset).toBeGreaterThan(before!.mdatOffset)

      const remuxed = await remuxMp4Faststart(original)
      const after = inspectMp4AtomOrder(remuxed)
      expect(after).not.toBeNull()
      expect(after!.moovOffset).toBeGreaterThanOrEqual(0)
      expect(after!.mdatOffset).toBeGreaterThan(after!.moovOffset)

      // Already-faststart buffer should fast-path return the exact same Buffer reference.
      const secondPass = await remuxMp4Faststart(remuxed)
      expect(secondPass).toBe(remuxed)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('gracefully falls back to the original buffer when ffmpeg fails or input is invalid', async () => {
    const bogus = Buffer.from('not-a-valid-mp4-file-payload-1234567890')
    const out = await remuxMp4Faststart(bogus, { ffmpegPath: '/nonexistent/ffmpeg-bin' })
    expect(out.equals(bogus)).toBe(true)
  })
})
