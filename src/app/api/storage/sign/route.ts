import { NextRequest, NextResponse } from 'next/server'
import { createReadStream } from 'fs'
import * as fs from 'fs/promises'
import * as path from 'path'
import { Readable } from 'stream'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { assertAuthorizedStorageKeyForSession } from '@/lib/storage/access-guard'
import { getCdnReadUrl, getObjectBuffer, getSignedObjectUrl, getStorageType } from '@/lib/storage'
import { ensureCanvasThumbnail, normalizeCanvasThumbnailWidth } from '@/lib/media/thumbnail'
import { ensureVideoPoster, normalizeVideoPosterWidth } from '@/lib/media/video-poster'

const DEFAULT_EXPIRES_SECONDS = 3600
const MAX_EXPIRES_SECONDS = 24 * 60 * 60
const MEDIA_SIGNING_BUCKET_SECONDS = 6 * 60 * 60
const MAX_INLINE_IMAGE_BYTES = 40 * 1024 * 1024
const MAX_INLINE_AUDIO_BYTES = 60 * 1024 * 1024
const UPLOAD_DIR = process.env.UPLOAD_DIR || './data/uploads'
const MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
}

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  return MIME_TYPES[ext] || 'application/octet-stream'
}

function isSupportedInlineImage(storageKey: string): boolean {
  return ['.png', '.jpg', '.jpeg', '.gif', '.webp'].includes(path.extname(storageKey).toLowerCase())
}

function isSupportedInlineAudio(storageKey: string): boolean {
  return ['.mp3', '.wav', '.ogg', '.m4a'].includes(path.extname(storageKey).toLowerCase())
}

function inlineImageResponse(buffer: Buffer, storageKey: string): NextResponse {
  if (buffer.length > MAX_INLINE_IMAGE_BYTES) {
    throw new ApiError('INVALID_PARAMS', { message: '图片超过全景预览支持的 40MB 上限。' })
  }
  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      'Content-Type': getMimeType(storageKey),
      'Content-Length': buffer.length.toString(),
      'Content-Disposition': 'inline',
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

function inlineAudioResponse(buffer: Buffer, storageKey: string, rangeHeader: string | null): NextResponse {
  if (buffer.length > MAX_INLINE_AUDIO_BYTES) {
    throw new ApiError('INVALID_PARAMS', { message: '音频超过在线预览支持的 60MB 上限。' })
  }
  const commonHeaders = {
    'Accept-Ranges': 'bytes',
    'Content-Type': getMimeType(storageKey),
    'Content-Disposition': 'inline',
    'Cache-Control': 'private, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
  }
  const match = rangeHeader?.match(/^bytes=(\d*)-(\d*)$/i)
  if (!match || (match[1] === '' && match[2] === '')) {
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: { ...commonHeaders, 'Content-Length': String(buffer.length) },
    })
  }
  if (buffer.length === 0) {
    return new NextResponse(null, {
      status: 416,
      headers: { ...commonHeaders, 'Content-Range': 'bytes */0' },
    })
  }
  let start: number
  let end: number
  if (match[1] === '') {
    const suffixLength = Number.parseInt(match[2], 10)
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return new NextResponse(null, {
        status: 416,
        headers: { ...commonHeaders, 'Content-Range': `bytes */${buffer.length}` },
      })
    }
    start = Math.max(0, buffer.length - suffixLength)
    end = buffer.length - 1
  } else {
    start = Number.parseInt(match[1], 10)
    const parsedEnd = match[2] ? Number.parseInt(match[2], 10) : buffer.length - 1
    end = Math.min(parsedEnd, buffer.length - 1)
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= buffer.length || start > end) {
    return new NextResponse(null, {
      status: 416,
      headers: { ...commonHeaders, 'Content-Range': `bytes */${buffer.length}` },
    })
  }
  const chunk = buffer.subarray(start, end + 1)
  return new NextResponse(new Uint8Array(chunk), {
    status: 206,
    headers: {
      ...commonHeaders,
      'Content-Length': String(chunk.length),
      'Content-Range': `bytes ${start}-${end}/${buffer.length}`,
    },
  })
}

// Bucketed signatures let the browser reuse both the redirect and the object response,
// but only TOS aligns signatures to bucket boundaries; MinIO/local URLs expire at ttl.
// Local URLs are relative and NextResponse.redirect requires an absolute target.
function signedRedirect(
  request: NextRequest,
  signedUrl: string,
  ttl: number,
  bucketSeconds?: number,
  status: 302 | 307 = 307,
): NextResponse {
  const response = NextResponse.redirect(new URL(signedUrl, request.nextUrl.origin), status)
  const cacheSeconds = bucketSeconds && getStorageType() === 'tos'
    ? Math.max(60, Math.ceil((bucketSeconds * 1000 - Date.now() % (bucketSeconds * 1000)) / 1000))
    : Math.min(600, Math.floor(ttl / 2))
  response.headers.set('Cache-Control', `private, max-age=${cacheSeconds}`)
  return response
}

async function cacheableMediaResponse(key: string, ttl: number): Promise<{ url: string; viaCdn: boolean }> {
  const cdnUrl = typeof getCdnReadUrl === 'function'
    ? getCdnReadUrl(key, ttl, MEDIA_SIGNING_BUCKET_SECONDS)
    : null
  if (cdnUrl) {
    return { url: cdnUrl, viaCdn: true }
  }
  const signedUrl = await getSignedObjectUrl(key, ttl, {
    signingBucketSeconds: MEDIA_SIGNING_BUCKET_SECONDS,
    responseCacheControl: 'private, max-age=86400',
  })
  return { url: signedUrl, viaCdn: false }
}

function resolveLocalFilePath(storageKey: string): string | null {
  const normalizedKey = storageKey.replace(/^\/+/, '')
  const uploadDirPath = path.resolve(process.cwd(), UPLOAD_DIR)
  const filePath = path.resolve(uploadDirPath, normalizedKey)
  if (!filePath.startsWith(uploadDirPath + path.sep)) return null
  return filePath
}

async function streamLocalVideoResponse(
  filePath: string,
  mimeType: string,
  rangeHeader: string | null,
): Promise<NextResponse> {
  const fileStat = await fs.stat(filePath)
  const total = fileStat.size
  const baseHeaders: Record<string, string> = {
    'Content-Type': mimeType,
    'Content-Disposition': 'inline',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
  }
  if (total === 0) {
    return new NextResponse(null, { status: 200, headers: { ...baseHeaders, 'Content-Length': '0' } })
  }
  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim())
    if (match && (match[1] || match[2])) {
      let start: number
      let end: number
      if (!match[1]) {
        const suffixLength = Number.parseInt(match[2], 10)
        if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
          return new NextResponse(null, { status: 416, headers: { ...baseHeaders, 'Content-Range': `bytes */${total}` } })
        }
        start = Math.max(0, total - suffixLength)
        end = total - 1
      } else {
        start = Number.parseInt(match[1], 10)
        end = match[2] ? Math.min(Number.parseInt(match[2], 10), total - 1) : total - 1
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || start > end) {
        return new NextResponse(null, { status: 416, headers: { ...baseHeaders, 'Content-Range': `bytes */${total}` } })
      }
      const stream = createReadStream(filePath, { start, end })
      return new NextResponse(Readable.toWeb(stream) as ReadableStream, {
        status: 206,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Content-Length': String(end - start + 1),
        },
      })
    }
  }
  const stream = createReadStream(filePath)
  return new NextResponse(Readable.toWeb(stream) as ReadableStream, {
    status: 200,
    headers: {
      ...baseHeaders,
      'Content-Length': String(total),
    },
  })
}

async function readLocalFile(storageKey: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
  const filePath = resolveLocalFilePath(storageKey)
  if (!filePath) return null
  try {
    const buffer = await fs.readFile(filePath)
    return { buffer, mimeType: getMimeType(filePath) }
  } catch {
    return null
  }
}

export const GET = apiHandler(async (request: NextRequest) => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth

  const { searchParams } = new URL(request.url)
  const rawKey = searchParams.get('key')
  const expiresRaw = searchParams.get('expires')
  const inline = searchParams.get('inline') === '1'
  const playback = searchParams.get('playback') === '1'
  const thumbnail = searchParams.get('thumbnail')
  const poster = searchParams.get('poster')

  if (!rawKey) {
    throw new ApiError('INVALID_PARAMS')
  }
  const key = await assertAuthorizedStorageKeyForSession(rawKey, auth.session)
  const videoType = getMimeType(key)
  if (playback && !videoType.startsWith('video/')) {
    throw new ApiError('INVALID_PARAMS', { message: '视频预览仅支持 MP4、WebM 和 MOV 文件。' })
  }

  const expires = expiresRaw ? Number.parseInt(expiresRaw, 10) : DEFAULT_EXPIRES_SECONDS
  const ttl = Number.isFinite(expires) && expires > 0
    ? Math.min(expires, MAX_EXPIRES_SECONDS)
    : DEFAULT_EXPIRES_SECONDS

  if (poster) {
    if (!videoType.startsWith('video/') || inline || playback || thumbnail) {
      throw new ApiError('INVALID_PARAMS', { message: '视频封面仅支持 MP4、WebM 和 MOV 文件。' })
    }
    try {
      const posterKey = await ensureVideoPoster(key, normalizeVideoPosterWidth(poster))
      const media = await cacheableMediaResponse(posterKey, ttl)
      return signedRedirect(request, media.url, ttl, MEDIA_SIGNING_BUCKET_SECONDS, media.viaCdn ? 302 : 307)
    } catch {
      return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'private, max-age=600' } })
    }
  }

  if (thumbnail) {
    if (!isSupportedInlineImage(key) || path.extname(key).toLowerCase() === '.gif' || inline || playback) {
      throw new ApiError('INVALID_PARAMS', { message: '画布缩略图仅支持静态 PNG、JPEG 和 WebP 图片。' })
    }
    const thumbnailKey = await ensureCanvasThumbnail(key, normalizeCanvasThumbnailWidth(thumbnail))
    const media = await cacheableMediaResponse(thumbnailKey, ttl)
    return signedRedirect(request, media.url, ttl, MEDIA_SIGNING_BUCKET_SECONDS, media.viaCdn ? 302 : 307)
  }

  if (inline) {
    if (!isSupportedInlineImage(key) && !isSupportedInlineAudio(key)) {
      throw new ApiError('INVALID_PARAMS', { message: '同源预览仅支持图片和音频文件。' })
    }
    try {
      const buffer = await getObjectBuffer(key)
      return isSupportedInlineAudio(key)
        ? inlineAudioResponse(buffer, key, request.headers.get('range'))
        : inlineImageResponse(buffer, key)
    } catch (error) {
      if (error instanceof ApiError) throw error
      const localFile = await readLocalFile(key)
      if (localFile) {
        return isSupportedInlineAudio(key)
          ? inlineAudioResponse(localFile.buffer, key, request.headers.get('range'))
          : inlineImageResponse(localFile.buffer, key)
      }
      throw error
    }
  }

  try {
    if (playback) {
      const range = request.headers.get('range')
      if (range && !/^bytes=(?:\d+-\d*|-\d+)$/i.test(range)) {
        throw new ApiError('INVALID_PARAMS', { message: '无效的视频字节范围。' })
      }
      if (getStorageType() === 'local') {
        const localPath = resolveLocalFilePath(key)
        if (!localPath) {
          throw new ApiError('EXTERNAL_ERROR', { message: '视频暂时无法读取，请稍后重新加载。' })
        }
        return await streamLocalVideoResponse(localPath, videoType, range)
      }
      // When Volcengine CDN is configured, redirect playback straight to CDN edge (302)
      // so video streaming consumes zero Node.js / ECS outbound bandwidth.
      const cdnUrl = typeof getCdnReadUrl === 'function'
        ? getCdnReadUrl(key, ttl, MEDIA_SIGNING_BUCKET_SECONDS)
        : null
      if (cdnUrl) {
        return signedRedirect(request, cdnUrl, ttl, MEDIA_SIGNING_BUCKET_SECONDS, 302)
      }
      const signedUrl = await getSignedObjectUrl(key, ttl, { responseContentType: videoType, responseContentDisposition: 'inline' })
      const conditionalHeaders: Record<string, string> = {}
      for (const [header, name] of [['range', 'Range'], ['if-none-match', 'If-None-Match'], ['if-modified-since', 'If-Modified-Since'], ['if-range', 'If-Range']] as const) {
        const value = request.headers.get(header)
        if (value) conditionalHeaders[name] = value
      }
      const upstream = await fetch(signedUrl, {
        headers: conditionalHeaders,
        signal: request.signal,
      })
      if (![200, 206, 304, 416].includes(upstream.status)) {
        await upstream.body?.cancel()
        throw new ApiError('EXTERNAL_ERROR', { message: '视频暂时无法读取，请稍后重新加载。' })
      }
      const headers = new Headers({
        'Content-Type': videoType,
        'Content-Disposition': 'inline',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      })
      for (const name of ['content-length', 'content-range', 'etag', 'last-modified']) {
        const value = upstream.headers.get(name)
        if (value) headers.set(name, value)
      }
      // Default TOS domains may force "attachment" even with a signed override.
      // Forward the stream and byte range, not a fully buffered video in RAM.
      return new NextResponse(upstream.status === 304 ? null : upstream.body, { status: upstream.status, headers })
    }
    const media = await cacheableMediaResponse(key, ttl)
    return signedRedirect(request, media.url, ttl, MEDIA_SIGNING_BUCKET_SECONDS, media.viaCdn ? 302 : 307)
  } catch (error) {
    if (error instanceof ApiError) throw error
    const localFile = await readLocalFile(key)
    if (localFile) {
      return new NextResponse(new Uint8Array(localFile.buffer), {
        status: 200,
        headers: {
          'Content-Type': localFile.mimeType,
          'Content-Length': localFile.buffer.length.toString(),
          ...(playback ? { 'Content-Disposition': 'inline' } : {}),
          'Cache-Control': 'private, max-age=86400',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    }
    if (playback) {
      throw new ApiError('EXTERNAL_ERROR', { message: '视频暂时无法读取，请稍后重新加载。' })
    }
    throw error
  }
})
