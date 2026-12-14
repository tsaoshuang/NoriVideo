// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DIRECT_UPLOAD_PART_CONCURRENCY,
  isUploadCancelledError,
  uploadVideoMaterialWithMultipart,
  type VideoMultipartUploadProgress,
} from '@/lib/frameos/multipart-upload-client'

type MockXhrHandler = (req: {
  method: string
  url: string
  body: Blob | FormData | null
  headers: Record<string, string>
  emitProgress: (loaded: number) => void
  signalAborted: () => boolean
}) => Promise<{ status: number; etag?: string; responseText?: string } | { networkError: true }>

function installMockXhr(handler: MockXhrHandler) {
  class MockXMLHttpRequest {
    method = ''
    url = ''
    withCredentials = false
    timeout = 0
    status = 0
    responseText = ''
    headers: Record<string, string> = {}
    responseHeaders: Record<string, string> = {}
    aborted = false
    upload = { onprogress: null as ((event: { loaded: number; total: number; lengthComputable: boolean }) => void) | null }
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    ontimeout: (() => void) | null = null
    onabort: (() => void) | null = null

    open(method: string, url: string) {
      this.method = method
      this.url = url
    }

    setRequestHeader(key: string, value: string) {
      this.headers[key.toLowerCase()] = value
    }

    getResponseHeader(key: string): string | null {
      return this.responseHeaders[key.toLowerCase()] ?? null
    }

    abort() {
      this.aborted = true
      this.onabort?.()
    }

    send(body: Blob | FormData | null) {
      const total = body instanceof Blob ? body.size : 0
      void handler({
        method: this.method,
        url: this.url,
        body,
        headers: this.headers,
        emitProgress: (loaded) => {
          if (!this.aborted) {
            this.upload.onprogress?.({ loaded, total, lengthComputable: total > 0 })
          }
        },
        signalAborted: () => this.aborted,
      }).then((result) => {
        if (this.aborted) return
        if ('networkError' in result) {
          this.onerror?.()
          return
        }
        this.status = result.status
        this.responseText = result.responseText ?? ''
        if (result.etag) this.responseHeaders.etag = result.etag
        this.onload?.()
      }).catch(() => {
        if (!this.aborted) this.onerror?.()
      })
    }
  }
  vi.stubGlobal('XMLHttpRequest', MockXMLHttpRequest)
}

function makeFakeVideoFile(name: string, sizeBytes: number, lastModified = 1700000000000): File {
  const sample = new Uint8Array(64)
  sample.fill(7)
  const file = new File([sample], name, { type: 'video/mp4', lastModified })
  Object.defineProperty(file, 'size', { value: sizeBytes })
  file.slice = ((start = 0, end = sizeBytes) => {
    const sliceLen = Math.max(0, Math.min(sizeBytes, end) - Math.max(0, start))
    const blob = new Blob([sample])
    Object.defineProperty(blob, 'size', { value: sliceLen })
    return blob
  }) as typeof file.slice
  return file
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() { return store.size },
    clear() { store.clear() },
    getItem(key: string) { return store.get(key) ?? null },
    key(index: number) { return Array.from(store.keys())[index] ?? null },
    removeItem(key: string) { store.delete(key) },
    setItem(key: string, value: string) { store.set(key, String(value)) },
  }
}

describe('multipart-upload-client', () => {
  let memoryStorage: Storage

  beforeEach(() => {
    memoryStorage = createMemoryStorage()
    Object.defineProperty(window, 'localStorage', {
      value: memoryStorage,
      configurable: true,
      writable: true,
    })
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uploads <= 16 MB videos via direct single_put with byte-level progress and skips /api/frameos/materials', async () => {
    const file = makeFakeVideoFile('short.mp4', 10 * 1024 * 1024)
    const calls: string[] = []
    const progressEvents: VideoMultipartUploadProgress[] = []

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      calls.push(url)
      if (url === '/api/frameos/materials/multipart/init') {
        return new Response(JSON.stringify({
          uploadSessionId: 'sess-single-1',
          storageKey: 'images/frameos-video-short.mp4',
          uploadMode: 'single_put',
          contentType: 'video/mp4',
          partSize: file.size,
          partCount: 1,
          directUploadSupported: true,
          presignedPutUrl: 'https://tos.example/single-put-url',
          presignedPartUrls: {},
        }), { status: 200 })
      }
      if (url === '/api/frameos/materials/multipart/complete') {
        return new Response(JSON.stringify({
          success: true,
          material: {
            id: 'mat-single-1',
            title: 'short',
            storageKey: 'images/frameos-video-short.mp4',
            url: '/api/files/images/frameos-video-short.mp4',
          },
        }), { status: 200 })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    }))

    installMockXhr(async (req) => {
      calls.push(`${req.method}:${req.url}`)
      expect(req.headers['content-type']).toBe('video/mp4')
      req.emitProgress(5 * 1024 * 1024)
      req.emitProgress(10 * 1024 * 1024)
      return { status: 200, etag: '"single-etag"' }
    })

    const mat = await uploadVideoMaterialWithMultipart(file, {
      projectId: 'personal',
      onProgress: (p) => progressEvents.push(p),
    })

    expect(mat.id).toBe('mat-single-1')
    expect(calls).toEqual([
      '/api/frameos/materials/multipart/init',
      'PUT:https://tos.example/single-put-url',
      '/api/frameos/materials/multipart/complete',
    ])
    expect(progressEvents.some((p) => p.mode === 'direct' && p.uploadedBytes >= 5 * 1024 * 1024)).toBe(true)
    expect(progressEvents[progressEvents.length - 1]?.percent).toBe(100)
  })

  it('falls back seamlessly to /api/frameos/materials if direct single_put fails with CORS/network error', async () => {
    const file = makeFakeVideoFile('fallback.mp4', 8 * 1024 * 1024)
    const abortedSessions: string[] = []

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/frameos/materials/multipart/init') {
        return new Response(JSON.stringify({
          uploadSessionId: 'sess-single-fallback',
          storageKey: 'images/fallback.mp4',
          uploadMode: 'single_put',
          contentType: 'video/mp4',
          partSize: file.size,
          partCount: 1,
          directUploadSupported: true,
          presignedPutUrl: 'https://tos.example/blocked-put',
          presignedPartUrls: {},
        }), { status: 200 })
      }
      if (url === '/api/frameos/materials/multipart/abort') {
        const body = JSON.parse(String(init?.body || '{}')) as { uploadSessionId: string }
        abortedSessions.push(body.uploadSessionId)
        return new Response(JSON.stringify({ success: true }), { status: 200 })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    }))

    installMockXhr(async (req) => {
      if (req.url === 'https://tos.example/blocked-put') {
        return { networkError: true }
      }
      if (req.url === '/api/frameos/materials') {
        req.emitProgress(file.size)
        return {
          status: 200,
          responseText: JSON.stringify({
            success: true,
            material: { id: 'mat-fallback-1', title: 'fallback', storageKey: 'images/fallback.mp4' },
          }),
        }
      }
      throw new Error(`Unexpected XHR: ${req.url}`)
    })

    const mat = await uploadVideoMaterialWithMultipart(file, { projectId: 'personal' })
    expect(mat.id).toBe('mat-fallback-1')
    expect(abortedSessions).toEqual(['sess-single-fallback'])
  })

  it('runs up to 6 concurrent direct PUTs for large videos', async () => {
    const partSize = 5 * 1024 * 1024
    const partCount = 12
    const file = makeFakeVideoFile('large.mp4', partSize * partCount)
    const presignedPartUrls: Record<string, string> = {}
    for (let i = 1; i <= partCount; i += 1) {
      presignedPartUrls[String(i)] = `https://tos.example/part/${i}`
    }

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/frameos/materials/multipart/init') {
        return new Response(JSON.stringify({
          uploadSessionId: 'sess-mp-1',
          storageKey: 'images/large.mp4',
          uploadMode: 'multipart',
          partSize,
          partCount,
          directUploadSupported: true,
          presignedPartUrls,
        }), { status: 200 })
      }
      if (url === '/api/frameos/materials/multipart/complete') {
        return new Response(JSON.stringify({
          success: true,
          material: { id: 'mat-large-1', title: 'large', storageKey: 'images/large.mp4' },
        }), { status: 200 })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    }))

    let active = 0
    let maxActive = 0
    installMockXhr(async (req) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 15))
      const partNumber = req.url.split('/').pop()
      req.emitProgress(partSize)
      active -= 1
      return { status: 200, etag: `"etag-${partNumber}"` }
    })

    const mat = await uploadVideoMaterialWithMultipart(file, { projectId: 'personal' })
    expect(mat.id).toBe('mat-large-1')
    expect(maxActive).toBe(DIRECT_UPLOAD_PART_CONCURRENCY)
  })

  it('preserves checkpoint on transient error and resumes remaining parts without re-uploading completed ones', async () => {
    const partSize = 5 * 1024 * 1024
    const partCount = 6
    const file = makeFakeVideoFile('resume.mp4', partSize * partCount, 1700001234000)
    const presignedPartUrls: Record<string, string> = {}
    for (let i = 1; i <= partCount; i += 1) {
      presignedPartUrls[String(i)] = `https://tos.example/resume-part/${i}`
    }

    let initCalls = 0
    let signCalls = 0
    let abortCalls = 0
    let completedPartsSubmitted: Array<{ partNumber: number; etag: string }> = []

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/frameos/materials/multipart/init') {
        initCalls += 1
        return new Response(JSON.stringify({
          uploadSessionId: 'sess-resume-1',
          storageKey: 'images/resume.mp4',
          uploadMode: 'multipart',
          partSize,
          partCount,
          directUploadSupported: true,
          presignedPartUrls,
        }), { status: 200 })
      }
      if (url === '/api/frameos/materials/multipart/sign') {
        signCalls += 1
        const body = JSON.parse(String(init?.body || '{}')) as { partNumbers: number[] }
        const urls = Object.fromEntries(body.partNumbers.map((n) => [String(n), `https://tos.example/resume-part/${n}`]))
        return new Response(JSON.stringify({
          directUploadSupported: true,
          presignedPartUrls: urls,
        }), { status: 200 })
      }
      if (url === '/api/frameos/materials/multipart/abort') {
        abortCalls += 1
        return new Response(JSON.stringify({ success: true }), { status: 200 })
      }
      if (url === '/api/frameos/materials/multipart/complete') {
        const body = JSON.parse(String(init?.body || '{}')) as { parts: Array<{ partNumber: number; etag: string }> }
        completedPartsSubmitted = body.parts
        return new Response(JSON.stringify({
          success: true,
          material: { id: 'mat-resume-1', title: 'resume', storageKey: 'images/resume.mp4' },
        }), { status: 200 })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    }))

    // First attempt: parts 1..3 succeed, parts 4..6 fail with 500 across retries.
    installMockXhr(async (req) => {
      const partNo = Number(req.url.split('/').pop())
      if (partNo <= 3) {
        req.emitProgress(partSize)
        return { status: 200, etag: `"etag-${partNo}"` }
      }
      return { status: 500, responseText: 'transient server error' }
    })

    await expect(uploadVideoMaterialWithMultipart(file, { projectId: 'personal' })).rejects.toThrow()
    expect(initCalls).toBe(1)
    expect(abortCalls).toBe(0)

    // Second attempt: only parts 4..6 should be signed & uploaded!
    const uploadedInSecondRun: number[] = []
    const progressEvents: VideoMultipartUploadProgress[] = []
    installMockXhr(async (req) => {
      const partNo = Number(req.url.split('/').pop())
      uploadedInSecondRun.push(partNo)
      req.emitProgress(partSize)
      return { status: 200, etag: `"etag-${partNo}"` }
    })

    const mat = await uploadVideoMaterialWithMultipart(file, {
      projectId: 'personal',
      onProgress: (p) => progressEvents.push(p),
    })

    expect(mat.id).toBe('mat-resume-1')
    expect(initCalls).toBe(1)
    expect(signCalls).toBe(1)
    expect(uploadedInSecondRun.sort((a, b) => a - b)).toEqual([4, 5, 6])
    expect(completedPartsSubmitted).toHaveLength(6)
    expect(progressEvents.some((p) => p.resumedParts === 3)).toBe(true)
  })

  it('aborts session and clears checkpoint on explicit user cancellation', async () => {
    const partSize = 5 * 1024 * 1024
    const file = makeFakeVideoFile('cancel.mp4', partSize * 4)
    const controller = new AbortController()
    let abortCalls = 0

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/frameos/materials/multipart/init') {
        return new Response(JSON.stringify({
          uploadSessionId: 'sess-cancel-1',
          storageKey: 'images/cancel.mp4',
          uploadMode: 'multipart',
          partSize,
          partCount: 4,
          directUploadSupported: true,
          presignedPartUrls: {
            1: 'https://tos.example/cancel-part/1',
            2: 'https://tos.example/cancel-part/2',
            3: 'https://tos.example/cancel-part/3',
            4: 'https://tos.example/cancel-part/4',
          },
        }), { status: 200 })
      }
      if (url === '/api/frameos/materials/multipart/abort') {
        abortCalls += 1
        return new Response(JSON.stringify({ success: true }), { status: 200 })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    }))

    installMockXhr(async () => {
      controller.abort()
      await new Promise((resolve) => setTimeout(resolve, 20))
      return { status: 200, etag: '"never"' }
    })

    let caught: unknown = null
    try {
      await uploadVideoMaterialWithMultipart(file, { projectId: 'personal', signal: controller.signal })
    } catch (err) {
      caught = err
    }

    expect(isUploadCancelledError(caught)).toBe(true)
    expect(abortCalls).toBe(1)
    expect(window.localStorage.length).toBe(0)
  })
})
