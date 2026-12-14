import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const storageMock = vi.hoisted(() => ({
  getObjectBuffer: vi.fn(),
  getSignedObjectUrl: vi.fn(),
  getSignedUrl: vi.fn((key: string) => `/api/storage/sign?key=${encodeURIComponent(key)}`),
  getStorageType: vi.fn(() => 'minio'),
  uploadObject: vi.fn(),
}))

const authMock = vi.hoisted(() => ({
  requireUserAuth: vi.fn(),
  isErrorResponse: (value: unknown) => value instanceof Response,
}))

vi.mock('@/lib/storage', () => storageMock)
vi.mock('@/lib/storage/access-guard', () => ({
  assertAuthorizedStorageKeyForSession: vi.fn(async (key: string) => key),
}))
vi.mock('@/lib/api-auth', () => authMock)
vi.mock('@/lib/media/thumbnail', () => ({
  ensureCanvasThumbnail: vi.fn(),
  normalizeCanvasThumbnailWidth: vi.fn(() => 480),
}))
vi.mock('@/lib/media/video-poster', () => ({
  ensureVideoPoster: vi.fn(),
  normalizeVideoPosterWidth: vi.fn(() => 480),
}))

describe('Wave 5A storage range, TTL clamping, and feedback magic-byte guards', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authMock.requireUserAuth.mockResolvedValue({
      session: { user: { id: 'owner-1', actorId: 'member-1', workspaceOwnerId: 'owner-1', role: 'writer' } },
    })
  })

  it('serves RFC 7233 suffix ranges and returns 416 for unsatisfiable audio ranges', async () => {
    const audioBytes = Buffer.from('0123456789', 'ascii')
    storageMock.getObjectBuffer.mockResolvedValue(audioBytes)
    const { GET } = await import('@/app/api/storage/sign/route')

    const suffixRes = await GET(new NextRequest('http://localhost/api/storage/sign?key=voice/a.mp3&inline=1', {
      headers: { range: 'bytes=-4' },
    }), { params: Promise.resolve({}) })
    expect(suffixRes.status).toBe(206)
    expect(suffixRes.headers.get('content-range')).toBe('bytes 6-9/10')
    expect(Buffer.from(await suffixRes.arrayBuffer()).toString('ascii')).toBe('6789')

    const invalidRes = await GET(new NextRequest('http://localhost/api/storage/sign?key=voice/a.mp3&inline=1', {
      headers: { range: 'bytes=50-60' },
    }), { params: Promise.resolve({}) })
    expect(invalidRes.status).toBe(416)
    expect(invalidRes.headers.get('content-range')).toBe('bytes */10')
  })

  it('clamps signed URL expires parameter to a 24-hour maximum', async () => {
    storageMock.getSignedObjectUrl.mockResolvedValue('https://cdn.example/signed.jpg')
    const { GET } = await import('@/app/api/storage/sign/route')

    const res = await GET(new NextRequest('http://localhost/api/storage/sign?key=images/a.jpg&expires=999999999'), {
      params: Promise.resolve({}),
    })
    expect(res.status).toBe(307)
    expect(storageMock.getSignedObjectUrl).toHaveBeenCalledWith(
      'images/a.jpg',
      24 * 60 * 60,
      expect.any(Object),
    )
  })

  it('rejects spoofed feedback uploads whose bytes do not match image magic headers', async () => {
    const { POST } = await import('@/app/api/feedback/upload/route')
    const form = new FormData()
    form.set('file', new File([new TextEncoder().encode('<script>alert(1)</script>')], 'evil.png', { type: 'image/png' }))
    const req = new NextRequest('http://localhost/api/feedback/upload', { method: 'POST', body: form })

    const res = await POST(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(400)
    expect(storageMock.uploadObject).not.toHaveBeenCalled()
  })
})
