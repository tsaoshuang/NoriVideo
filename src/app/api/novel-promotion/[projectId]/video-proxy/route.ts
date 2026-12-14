import { logInfo as _ulogInfo } from '@/lib/logging/core'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getObjectBuffer, getSignedObjectUrl, getStorageType } from '@/lib/storage'
import { normalizeKey } from '@/lib/storage/utils'
import { resolveStorageKeyFromMediaValue } from '@/lib/media/service'
import { combineAbortSignals, safeFetch } from '@/lib/security/safe-fetch'
import { requireProjectAuthLight, isErrorResponse } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'

const MAX_VIDEO_PROXY_BYTES = 500 * 1024 * 1024 // 500MB

const ALLOWED_VIDEO_CONTENT_TYPES = new Set([
    'video/mp4',
    'video/webm',
    'video/quicktime',
    'video/x-matroska',
    'video/mpeg',
    'video/ogg',
    'application/octet-stream',
])

function createBoundedStream(
    source: ReadableStream<Uint8Array>,
    maxBytes: number,
): ReadableStream<Uint8Array> {
    let total = 0
    const reader = source.getReader()
    return new ReadableStream<Uint8Array>({
        async pull(controller) {
            const { done, value } = await reader.read()
            if (done) {
                controller.close()
                return
            }
            total += value.byteLength
            if (total > maxBytes) {
                await reader.cancel().catch(() => undefined)
                controller.error(new Error('VIDEO_PROXY_SIZE_EXCEEDED'))
                return
            }
            controller.enqueue(value)
        },
        async cancel() {
            await reader.cancel().catch(() => undefined)
        },
    })
}

/**
 * 代理下载单个视频文件
 * 用于解决 COS 跨域下载问题
 */
export const GET = apiHandler(async (
    request: NextRequest,
    context: { params: Promise<{ projectId: string }> }
) => {
    const { projectId } = await context.params
    const { searchParams } = new URL(request.url)
    const videoKey = searchParams.get('key')?.trim()

    if (!videoKey) {
        throw new ApiError('INVALID_PARAMS')
    }

    // 🔐 统一权限验证
    const authResult = await requireProjectAuthLight(projectId)
    if (isErrorResponse(authResult)) return authResult

    const workspaceOwnerId = authResult.session.user.id
    const isHttp = videoKey.startsWith('http://') || videoKey.startsWith('https://')
    const resolvedKey = await resolveStorageKeyFromMediaValue(videoKey)
    let safeKey: string | null = null
    if (!isHttp) {
        try {
            safeKey = normalizeKey(resolvedKey || videoKey)
        } catch {
            throw new ApiError('INVALID_PARAMS', { message: '无效的视频存储路径。' })
        }
    } else if (resolvedKey) {
        try {
            safeKey = normalizeKey(resolvedKey)
        } catch {
            safeKey = null
        }
    }

    // 🔐 校验请求的 videoKey/URL 必须属于当前项目
    const candidates = Array.from(new Set([videoKey, ...(safeKey ? [safeKey] : [])]))
    const ownedPanel = await prisma.novelPromotionPanel.findFirst({
        where: {
            storyboard: {
                episode: {
                    novelPromotionProject: {
                        projectId,
                    },
                },
            },
            OR: [
                { videoUrl: { in: candidates } },
                { lipSyncVideoUrl: { in: candidates } },
            ],
        },
        select: { id: true },
    })

    let authorized = Boolean(ownedPanel)
    if (!authorized && safeKey) {
        const ownedMaterial = await prisma.frameosMaterial.findFirst({
            where: {
                userId: workspaceOwnerId,
                projectId,
                type: 'video',
                deletedAt: null,
                storageKey: safeKey,
            },
            select: { id: true },
        })
        authorized = Boolean(ownedMaterial)
    }

    if (!authorized) {
        throw new ApiError('NOT_FOUND', { message: '视频不存在或不属于当前项目。' })
    }

    // 读取存储对象或受保护外部视频（禁止 loopback /api/storage/sign 及非视频同源反射）
    if (safeKey) {
        _ulogInfo(`[视频代理] 项目存储读取: ${safeKey.substring(0, 100)}`)
        const signedUrl = getStorageType() === 'local' ? null : await getSignedObjectUrl(safeKey, 3600)
        if (!signedUrl || !/^https?:\/\//i.test(signedUrl)) {
            const buffer = await getObjectBuffer(safeKey)
            if (buffer.byteLength > MAX_VIDEO_PROXY_BYTES) {
                throw new ApiError('INVALID_PARAMS', { message: '视频文件过大。' })
            }
            return new Response(new Uint8Array(buffer), {
                headers: {
                    'Content-Type': 'video/mp4',
                    'Content-Disposition': 'attachment; filename="video.mp4"',
                    'X-Content-Type-Options': 'nosniff',
                    'Cache-Control': 'no-cache',
                    'Content-Length': String(buffer.byteLength),
                },
            })
        }
        const response = await fetch(signedUrl, { signal: combineAbortSignals(request.signal, 60_000) })
        if (!response.ok || !response.body) {
            throw new ApiError('EXTERNAL_ERROR', { message: '视频暂时无法读取，请稍后重试。' })
        }
        const rawContentType = (response.headers.get('content-type') || '').split(';')[0]?.trim().toLowerCase()
        const contentType = ALLOWED_VIDEO_CONTENT_TYPES.has(rawContentType) ? rawContentType : 'video/mp4'
        const contentLength = response.headers.get('content-length')
        const parsedLength = contentLength ? Number.parseInt(contentLength, 10) : NaN
        if (Number.isFinite(parsedLength) && parsedLength > MAX_VIDEO_PROXY_BYTES) {
            throw new ApiError('INVALID_PARAMS', { message: '视频文件过大。' })
        }
        const headers: HeadersInit = {
            'Content-Type': contentType,
            'Content-Disposition': 'attachment; filename="video.mp4"',
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-cache',
        }
        if (contentLength) headers['Content-Length'] = contentLength
        return new Response(createBoundedStream(response.body, MAX_VIDEO_PROXY_BYTES), { headers })
    }

    _ulogInfo(`[视频代理] 外部安全下载: ${videoKey.substring(0, 100)}...`)
    let response: Response
    try {
        response = await safeFetch(videoKey, { signal: request.signal, timeoutMs: 60_000 })
    } catch {
        throw new ApiError('INVALID_PARAMS', { message: '不允许访问该视频地址。' })
    }
    if (!response.ok || !response.body) {
        throw new ApiError('EXTERNAL_ERROR', { message: '视频暂时无法读取，请稍后重试。' })
    }

    // 严格拒绝非视频 MIME，防止同源 HTML/SVG 反射
    const rawContentType = (response.headers.get('content-type') || '').split(';')[0]?.trim().toLowerCase()
    if (!ALLOWED_VIDEO_CONTENT_TYPES.has(rawContentType)) {
        throw new ApiError('INVALID_PARAMS', { message: '目标资源不是有效的视频文件。' })
    }
    const contentLength = response.headers.get('content-length')
    const parsedLength = contentLength ? Number.parseInt(contentLength, 10) : NaN
    if (Number.isFinite(parsedLength) && parsedLength > MAX_VIDEO_PROXY_BYTES) {
        throw new ApiError('INVALID_PARAMS', { message: '视频文件过大。' })
    }

    const headers: HeadersInit = {
        'Content-Type': rawContentType,
        'Content-Disposition': 'attachment; filename="video.mp4"',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-cache',
    }
    if (contentLength) {
        headers['Content-Length'] = contentLength
    }

    return new Response(createBoundedStream(response.body, MAX_VIDEO_PROXY_BYTES), { headers })
})
