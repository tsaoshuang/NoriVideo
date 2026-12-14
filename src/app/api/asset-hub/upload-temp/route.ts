import { NextRequest, NextResponse } from 'next/server'
import { generateUniqueKey, getSignedUrl, uploadObject } from '@/lib/storage'
import { requireUserAuth, isErrorResponse } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'

const ALLOWED_TEMP_EXTENSIONS = new Set(['png', 'jpg', 'webp', 'gif', 'mp3', 'wav', 'ogg', 'm4a', 'aac'])
const MAX_TEMP_UPLOAD_BYTES = 50 * 1024 * 1024

/**
 * POST /api/asset-hub/upload-temp
 * 上传临时文件（Base64），返回签名 URL
 * 支持图片和音频格式
 */
export const POST = apiHandler(async (request: NextRequest) => {
    // 🔐 统一权限验证
    const authResult = await requireUserAuth()
    if (isErrorResponse(authResult)) return authResult
    const { session } = authResult

    const body = await request.json()
    const { imageBase64, base64, extension } = body

    // 支持两种调用方式：
    // 1. 图片模式：{ imageBase64: "data:image/..." }
    // 2. 通用模式：{ base64: "...", type: "audio/wav", extension: "wav" }

    let buffer: Buffer
    let ext: string

    if (typeof imageBase64 === 'string' && imageBase64) {
        // 图片模式
        const matches = imageBase64.match(/^data:image\/([a-zA-Z0-9]+);base64,(.+)$/)
        if (!matches) {
            throw new ApiError('INVALID_PARAMS')
        }
        const rawExt = matches[1].toLowerCase()
        ext = rawExt === 'jpeg' ? 'jpg' : rawExt
        if (!ALLOWED_TEMP_EXTENSIONS.has(ext)) {
            throw new ApiError('INVALID_PARAMS', { message: '不支持的图片格式。' })
        }
        buffer = Buffer.from(matches[2], 'base64')
    } else if (typeof base64 === 'string' && base64 && typeof extension === 'string' && extension) {
        // 通用模式（音频等）
        const rawExt = extension.trim().toLowerCase().replace(/^\.+/, '')
        ext = rawExt === 'jpeg' ? 'jpg' : rawExt
        if (!ALLOWED_TEMP_EXTENSIONS.has(ext)) {
            throw new ApiError('INVALID_PARAMS', { message: '不支持的文件格式。' })
        }
        buffer = Buffer.from(base64, 'base64')
    } else {
        throw new ApiError('INVALID_PARAMS')
    }

    if (buffer.length === 0 || buffer.length > MAX_TEMP_UPLOAD_BYTES) {
        throw new ApiError('INVALID_PARAMS', { message: '文件大小超出限制（最大 50MB）。' })
    }

    // 上传到 COS
    const key = generateUniqueKey(`temp-${session.user.id}-${Date.now()}`, ext)
    await uploadObject(buffer, key)

    // 返回签名 URL（有效期 1 小时）
    const signedUrl = getSignedUrl(key, 3600)

    return NextResponse.json({
        success: true,
        url: signedUrl,
        key
    })
})
