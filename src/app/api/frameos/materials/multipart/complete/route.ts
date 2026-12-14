import { NextRequest, NextResponse } from 'next/server'
import { ApiError, apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireUserPermission } from '@/lib/api-auth'
import { completeFrameosVideoMultipartUpload } from '@/lib/frameos/material-multipart'
import type { MultipartUploadPart } from '@/lib/storage/types'

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserPermission(['assetWrite'])
  if (isErrorResponse(authResult)) return authResult

  let body: Record<string, unknown>
  try {
    body = (await request.json()) as Record<string, unknown>
  } catch {
    throw new ApiError('INVALID_PARAMS', { message: '请求体必须为有效 JSON。' })
  }

  const result = await completeFrameosVideoMultipartUpload(authResult.session, {
    uploadSessionId: typeof body.uploadSessionId === 'string' ? body.uploadSessionId : '',
    parts: Array.isArray(body.parts) ? body.parts as MultipartUploadPart[] : [],
    durationSeconds: typeof body.durationSeconds === 'number' ? body.durationSeconds : null,
    width: typeof body.width === 'number' ? body.width : null,
    height: typeof body.height === 'number' ? body.height : null,
  })
  return NextResponse.json(result)
})
