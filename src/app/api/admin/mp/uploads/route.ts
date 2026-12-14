import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import sharp from 'sharp'
import { ApiError, apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import { uploadObject } from '@/lib/storage'

export const runtime = 'nodejs'

const MAX_ADMIN_MP_UPLOAD_BYTES = 10 * 1024 * 1024
const MAX_ADMIN_MP_INPUT_PIXELS = 40_000_000
const ALLOWED_ADMIN_MP_IMAGE_FORMATS = new Set(['jpeg', 'png', 'webp', 'gif'])

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult
  const contentLength = Number.parseInt(request.headers.get('content-length') || '', 10)
  if (Number.isFinite(contentLength) && contentLength > MAX_ADMIN_MP_UPLOAD_BYTES + 64 * 1024) {
    throw new ApiError('INVALID_PARAMS', { message: '图片体积不能超过 10MB' })
  }
  const form = await request.formData()
  const file = form.get('file')
  if (!(file instanceof File)) throw new ApiError('INVALID_PARAMS', { message: '请选择图片' })
  if (file.size <= 0 || file.size > MAX_ADMIN_MP_UPLOAD_BYTES) {
    throw new ApiError('INVALID_PARAMS', { message: '图片体积不能超过 10MB' })
  }
  let jpeg: Buffer
  try {
    const raw = Buffer.from(await file.arrayBuffer())
    if (raw.byteLength === 0 || raw.byteLength > MAX_ADMIN_MP_UPLOAD_BYTES) {
      throw new ApiError('INVALID_PARAMS', { message: '图片体积不能超过 10MB' })
    }
    const image = sharp(raw, { limitInputPixels: MAX_ADMIN_MP_INPUT_PIXELS })
    const meta = await image.metadata()
    if (
      !meta.format
      || !ALLOWED_ADMIN_MP_IMAGE_FORMATS.has(meta.format)
      || !meta.width
      || !meta.height
      || meta.width * meta.height > MAX_ADMIN_MP_INPUT_PIXELS
    ) {
      throw new ApiError('INVALID_PARAMS', { message: '仅支持 PNG/JPEG/WebP/GIF 光栅图片' })
    }
    jpeg = await image.rotate().jpeg({ quality: 90 }).toBuffer()
  } catch (err) {
    if (err instanceof ApiError) throw err
    throw new ApiError('INVALID_PARAMS', { message: '图片格式不支持' })
  }
  const key = `mp/ops/${randomUUID()}.jpg`
  await uploadObject(jpeg, key, undefined, 'image/jpeg')
  return NextResponse.json({ key })
})
