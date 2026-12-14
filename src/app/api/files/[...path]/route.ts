import { logError as _ulogError } from '@/lib/logging/core'
/**
 * 本地文件服务API
 *
 * 仅在 STORAGE_TYPE=local 时使用
 * 提供本地文件的HTTP访问服务（要求已登录且仅限当前工作区有权访问的存储路径）
 */

import { NextRequest, NextResponse } from 'next/server'
import * as fs from 'fs/promises'
import * as path from 'path'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { getStorageType } from '@/lib/storage'
import { assertAuthorizedStorageKeyForSession } from '@/lib/storage/access-guard'

const UPLOAD_DIR = process.env.UPLOAD_DIR || './data/uploads'

// MIME类型映射
const MIME_TYPES: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.avi': 'video/x-msvideo',
    '.mkv': 'video/x-matroska',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.m4a': 'audio/mp4',
    '.glb': 'model/gltf-binary',
    '.zip': 'application/zip',
    '.json': 'application/json',
    '.txt': 'text/plain',
}

function getMimeType(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase()
    return MIME_TYPES[ext] || 'application/octet-stream'
}

export const GET = apiHandler(async (
    _request: NextRequest,
    context: { params: Promise<{ path: string[] }> },
) => {
    const auth = await requireUserAuth()
    if (isErrorResponse(auth)) return auth

    if (getStorageType() !== 'local') {
        throw new ApiError('NOT_FOUND', { message: '当前存储后端不支持本地文件直出接口。' })
    }

    const { path: pathSegments } = await context.params

    let decodedPath: string
    try {
        decodedPath = decodeURIComponent(pathSegments.join('/'))
    } catch {
        throw new ApiError('INVALID_PARAMS', { message: 'Invalid path encoding' })
    }

    const safeKey = await assertAuthorizedStorageKeyForSession(decodedPath, auth.session)
    const uploadDirPath = path.resolve(process.cwd(), UPLOAD_DIR)
    const filePath = path.resolve(uploadDirPath, safeKey)

    if (!filePath.startsWith(uploadDirPath + path.sep)) {
        _ulogError(`[Files API] 路径逃逸尝试: ${decodedPath}`)
        throw new ApiError('FORBIDDEN', { message: 'Access denied' })
    }

    try {
        const buffer = await fs.readFile(filePath)
        const mimeType = getMimeType(filePath)

        return new NextResponse(new Uint8Array(buffer), {
            status: 200,
            headers: {
                'Content-Type': mimeType,
                'Content-Length': buffer.length.toString(),
                'Cache-Control': 'private, max-age=86400',
                'X-Content-Type-Options': 'nosniff',
            },
        })
    } catch (error: unknown) {
        const code = typeof error === 'object' && error !== null && 'code' in error
            ? (error as { code?: unknown }).code
            : undefined
        if (code === 'ENOENT') {
            throw new ApiError('NOT_FOUND', { message: 'File not found' })
        }
        _ulogError('[Files API] 读取文件失败:', error)
        throw error
    }
})
