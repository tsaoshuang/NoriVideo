import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import {
  SUPPORT_QR_MAX_BYTES,
  clearSupportGroupQrImage,
  getSupportGroupQrAdminView,
  readSupportGroupQrImageBuffer,
  updateSupportGroupQrMeta,
  uploadSupportGroupQrImage,
} from '@/lib/platform-services/support-group-qr'

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  if (request.nextUrl.searchParams.get('image') === '1') {
    const asset = await readSupportGroupQrImageBuffer({ allowDisabled: true })
    if (!asset) {
      return new NextResponse(null, {
        status: 404,
        headers: { 'Cache-Control': 'private, no-store, max-age=0' },
      })
    }
    return new NextResponse(new Uint8Array(asset.buffer), {
      status: 200,
      headers: {
        'Content-Type': asset.mimeType,
        'Content-Length': String(asset.buffer.length),
        'Content-Disposition': 'inline',
        'Cache-Control': 'private, no-store, max-age=0',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }

  return NextResponse.json(
    {
      success: true,
      supportGroupQr: getSupportGroupQrAdminView(),
    },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  )
})

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const operatorId = authResult.session.user.actorId || authResult.session.user.id
  const formData = await request.formData().catch(() => null)
  if (!formData) {
    throw new ApiError('INVALID_PARAMS', { message: '请上传企业微信服务群二维码图片' })
  }
  const file = formData.get('file')
  if (!(file instanceof File)) {
    throw new ApiError('INVALID_PARAMS', { message: '缺少二维码图片文件字段 file' })
  }
  if (file.size <= 0) {
    throw new ApiError('INVALID_PARAMS', { message: '上传的二维码图片为空' })
  }
  if (file.size > SUPPORT_QR_MAX_BYTES) {
    throw new ApiError('INVALID_PARAMS', { message: '二维码图片不能超过 5MB' })
  }

  const rawTitle = formData.get('title')
  const rawSubtitle = formData.get('subtitle')
  const rawEnabled = formData.get('enabled')
  const title = typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim() : undefined
  const subtitle = typeof rawSubtitle === 'string' && rawSubtitle.trim() ? rawSubtitle.trim() : undefined
  const enabled = typeof rawEnabled === 'string'
    ? rawEnabled !== 'false' && rawEnabled !== '0'
    : true

  const buffer = Buffer.from(await file.arrayBuffer())
  try {
    const supportGroupQr = await uploadSupportGroupQrImage({
      buffer,
      fileName: file.name,
      title,
      subtitle,
      enabled,
      operatorId,
    })
    return NextResponse.json({
      success: true,
      supportGroupQr,
    })
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    if (code === 'SUPPORT_QR_UNSUPPORTED_MIME') {
      throw new ApiError('INVALID_PARAMS', { message: '仅支持 PNG、JPEG 或 WebP 格式的二维码图片' })
    }
    if (code === 'SUPPORT_QR_FILE_TOO_LARGE') {
      throw new ApiError('INVALID_PARAMS', { message: '二维码图片不能超过 5MB' })
    }
    if (code === 'SUPPORT_QR_EMPTY_FILE') {
      throw new ApiError('INVALID_PARAMS', { message: '上传的二维码图片为空' })
    }
    throw error
  }
})

export const PUT = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const operatorId = authResult.session.user.actorId || authResult.session.user.id
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>

  const supportGroupQr = await updateSupportGroupQrMeta({
    ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
    ...(typeof body.title === 'string' ? { title: body.title } : {}),
    ...(typeof body.subtitle === 'string' ? { subtitle: body.subtitle } : {}),
    operatorId,
  })

  return NextResponse.json({
    success: true,
    supportGroupQr,
  })
})

export const DELETE = apiHandler(async () => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const operatorId = authResult.session.user.actorId || authResult.session.user.id
  const supportGroupQr = await clearSupportGroupQrImage(operatorId)
  return NextResponse.json({
    success: true,
    supportGroupQr,
  })
})
