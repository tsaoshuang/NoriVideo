import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TosStorageProvider } from '@/lib/storage/providers/tos'

const config = vi.hoisted(() => ({
  getServiceStorageConfig: vi.fn(() => ({
    tos: {
      endpoint: 'tos.example.com',
      region: 'cn-beijing',
      bucket: 'media',
      accessKey: 'test-access-key',
      secretKey: 'test-secret-key',
    },
  })),
}))
vi.mock('@/lib/service-config', () => config)

describe('TOS bucketed object URL signing', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime('2026-11-15T07:30:00Z')
  })
  afterEach(() => vi.useRealTimers())

  it('reuses a signature inside a bucket and extends its expiry across the bucket boundary', async () => {
    const provider = new TosStorageProvider()
    const input = { key: 'images/a.png', expiresInSeconds: 3600, signingBucketSeconds: 21600 }
    const first = new URL(await provider.getSignedObjectUrl(input))
    vi.advanceTimersByTime(1000)
    expect(await provider.getSignedObjectUrl(input)).toBe(first.toString())
    expect(first.searchParams.get('X-Tos-Date')).toBe('20261115T060000Z')
    expect(first.searchParams.get('X-Tos-Expires')).toBe('25200')
    vi.setSystemTime('2026-11-15T12:00:00Z')
    const next = new URL(await provider.getSignedObjectUrl(input))
    expect(next.searchParams.get('X-Tos-Signature')).not.toBe(first.searchParams.get('X-Tos-Signature'))
    expect(next.searchParams.get('X-Tos-Date')).toBe('20261115T120000Z')
  })

  it('includes the response cache policy in the signed query', async () => {
    const provider = new TosStorageProvider()
    const input = { key: 'images/a.png', expiresInSeconds: 3600 }
    const first = new URL(await provider.getSignedObjectUrl(input))
    const second = new URL(await provider.getSignedObjectUrl({ ...input, responseCacheControl: 'private, max-age=86400' }))
    expect(second.searchParams.get('response-cache-control')).toBe('private, max-age=86400')
    expect(second.searchParams.get('X-Tos-Signature')).not.toBe(first.searchParams.get('X-Tos-Signature'))
  })

  it('signs direct single-PUT object URLs independently from multipart part URLs', async () => {
    const provider = new TosStorageProvider()
    const putUrl = new URL(await provider.getSignedPutObjectUrl({ key: 'images/video.mp4', expiresInSeconds: 7200 }))
    const partUrl = new URL(await provider.getSignedMultipartPartUrl({
      key: 'images/video.mp4',
      uploadId: 'upload-1',
      partNumber: 1,
      expiresInSeconds: 7200,
    }))
    expect(putUrl.origin).toBe('https://media.tos.example.com')
    expect(putUrl.pathname).toBe('/images/video.mp4')
    expect(putUrl.searchParams.get('X-Tos-Algorithm')).toBe('TOS4-HMAC-SHA256')
    expect(putUrl.searchParams.get('X-Tos-SignedHeaders')).toBe('host')
    expect(putUrl.searchParams.get('X-Tos-Expires')).toBe('7200')
    expect(putUrl.searchParams.get('uploadId')).toBeNull()
    expect(putUrl.searchParams.get('partNumber')).toBeNull()
    expect(putUrl.searchParams.get('X-Tos-Signature')).toMatch(/^[a-f0-9]{64}$/)
    expect(putUrl.searchParams.get('X-Tos-Signature')).not.toBe(partUrl.searchParams.get('X-Tos-Signature'))
  })
})
