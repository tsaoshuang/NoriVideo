import { NextRequest } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { getWorkspaceActor } from '@/lib/collaboration/access'
import { checkRateLimit } from '@/lib/rate-limit'
import {
  AssistantPlatformError,
  createAssistantChatResponse,
  isAssistantId,
} from '@/lib/assistant-platform'

type RequestBody = {
  assistantId?: unknown
  messages?: unknown
  context?: unknown
}

function readAssistantId(value: unknown): 'tutorial' {
  if (!isAssistantId(value)) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'ASSISTANT_INVALID_REQUEST',
      field: 'assistantId',
      message: 'assistantId must be tutorial',
    })
  }
  return value
}

function mapAssistantError(error: AssistantPlatformError): ApiError {
  if (error.code === 'ASSISTANT_MODEL_NOT_CONFIGURED') {
    return new ApiError('MISSING_CONFIG', {
      code: error.code,
      message: 'analysisModel is required before using assistant',
    })
  }

  if (error.code === 'ASSISTANT_INVALID_REQUEST' || error.code === 'ASSISTANT_CONTEXT_REQUIRED') {
    return new ApiError('INVALID_PARAMS', {
      code: error.code,
      message: error.message,
    })
  }

  if (error.code === 'ASSISTANT_SKILL_NOT_FOUND') {
    return new ApiError('INVALID_PARAMS', {
      code: error.code,
      message: error.message,
    })
  }

  return new ApiError('EXTERNAL_ERROR', {
    code: error.code,
    message: error.message,
  })
}

const MAX_ASSISTANT_BODY_BYTES = 256 * 1024

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const actor = getWorkspaceActor(authResult.session)
  const rate = await checkRateLimit('assistant:chat', actor.actorId, {
    windowSeconds: 60,
    maxRequests: 20,
  })
  if (rate.limited) {
    throw new ApiError('RATE_LIMIT', {
      message: `请求过于频繁，请在 ${rate.retryAfterSeconds} 秒后重试。`,
      retryAfterSeconds: rate.retryAfterSeconds,
    })
  }

  const contentLength = Number(request.headers.get('content-length') || '0')
  if (Number.isFinite(contentLength) && contentLength > MAX_ASSISTANT_BODY_BYTES) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'BODY_TOO_LARGE',
      field: 'body',
      message: 'request body exceeds maximum allowed size (256KB)',
    })
  }

  let body: RequestBody
  try {
    const rawText = await request.text()
    if (Buffer.byteLength(rawText, 'utf8') > MAX_ASSISTANT_BODY_BYTES) {
      throw new ApiError('INVALID_PARAMS', {
        code: 'BODY_TOO_LARGE',
        field: 'body',
        message: 'request body exceeds maximum allowed size (256KB)',
      })
    }
    body = JSON.parse(rawText) as RequestBody
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError('INVALID_PARAMS', {
      code: 'BODY_PARSE_FAILED',
      field: 'body',
      message: 'request body must be valid JSON',
    })
  }

  const assistantId = readAssistantId(body.assistantId)

  try {
    return await createAssistantChatResponse({
      userId: authResult.session.user.id,
      assistantId,
      context: body.context,
      messages: body.messages,
      signal: request.signal,
    })
  } catch (error) {
    if (error instanceof AssistantPlatformError) {
      throw mapAssistantError(error)
    }
    throw error
  }
})
