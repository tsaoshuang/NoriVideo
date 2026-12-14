import { NextRequest, NextResponse } from 'next/server'
import { ApiError, apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireUserPermission } from '@/lib/api-auth'
import { abortFrameosVideoMultipartUpload } from '@/lib/frameos/material-multipart'

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserPermission(['assetWrite'])
  if (isErrorResponse(authResult)) return authResult

  let body: Record<string, unknown>
  try {
    body = (await request.json()) as Record<string, unknown>
  } catch {
    throw new ApiError('INVALID_PARAMS', { message: '请求体必须为有效 JSON。' })
  }

  const uploadSessionId = typeof body.uploadSessionId === 'string' ? body.uploadSessionId : ''
  if (!uploadSessionId) {
    throw new ApiError('INVALID_PARAMS', { message: '缺少 uploadSessionId。' })
  }

  const result = await abortFrameosVideoMultipartUpload(authResult.session, uploadSessionId)
  return NextResponse.json(result)
})
