import { NextRequest, NextResponse } from 'next/server'
import { ApiError, apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireUserPermission } from '@/lib/api-auth'
import {
  MAX_MULTIPART_PART_SIZE_BYTES,
  uploadFrameosVideoMultipartPart,
} from '@/lib/frameos/material-multipart'

const MAX_PART_REQUEST_BYTES = MAX_MULTIPART_PART_SIZE_BYTES + 256 * 1024

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserPermission(['assetWrite'])
  if (isErrorResponse(authResult)) return authResult

  const uploadSessionId = request.headers.get('x-upload-session-id')?.trim() || ''
  const rawPartNumber = request.headers.get('x-part-number')?.trim() || ''
  const partNumber = Number.parseInt(rawPartNumber, 10)
  if (!uploadSessionId || !Number.isSafeInteger(partNumber) || partNumber < 1) {
    throw new ApiError('INVALID_PARAMS', { message: '缺少有效的分片上传会话或分片序号。' })
  }

  const rawContentLength = request.headers.get('content-length')?.trim()
  if (rawContentLength && /^\d+$/.test(rawContentLength)) {
    const contentLength = Number(rawContentLength)
    if (!Number.isSafeInteger(contentLength) || contentLength <= 0 || contentLength > MAX_PART_REQUEST_BYTES) {
      throw new ApiError('INVALID_PARAMS', { message: '单个分片请求体大小超出限制。' })
    }
  }

  // ADM-027: Stream-cap request body so chunked Transfer-Encoding without Content-Length cannot cause OOM.
  let chunkBuffer: Buffer
  if (request.body) {
    const reader = request.body.getReader()
    const chunks: Buffer[] = []
    let totalBytes = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      totalBytes += value.byteLength
      if (totalBytes > MAX_PART_REQUEST_BYTES) {
        await reader.cancel().catch(() => undefined)
        throw new ApiError('INVALID_PARAMS', { message: '单个分片请求体大小超出限制。' })
      }
      chunks.push(Buffer.from(value))
    }
    chunkBuffer = Buffer.concat(chunks, totalBytes)
  } else {
    chunkBuffer = Buffer.from(await request.arrayBuffer())
    if (chunkBuffer.byteLength > MAX_PART_REQUEST_BYTES) {
      throw new ApiError('INVALID_PARAMS', { message: '单个分片请求体大小超出限制。' })
    }
  }
  const result = await uploadFrameosVideoMultipartPart(authResult.session, {
    uploadSessionId,
    partNumber,
    body: chunkBuffer,
  })
  return NextResponse.json(result)
})
