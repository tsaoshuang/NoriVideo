import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { requireUserAuth, isErrorResponse } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { getWorkspaceActor } from '@/lib/collaboration/access'
import {
  appendFeedbackRecord,
  isFeedbackStatus,
  isFeedbackType,
  normalizeFeedbackAttachments,
  normalizeFeedbackContext,
  readFeedbackRecords,
  updateFeedbackRecordStatus,
} from '@/lib/workspace/feedback-store'

function trimText(value: unknown, limit: number) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

function makeId() {
  return `fb_${randomUUID()}`
}

export const GET = apiHandler(async () => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const records = await readFeedbackRecords(authResult.session.user.id)
  return NextResponse.json({
    success: true,
    records,
  })
})

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const actor = getWorkspaceActor(authResult.session)
  const userId = authResult.session.user.id
  const body = await request.json().catch(() => ({})) as Record<string, unknown>
  const type = isFeedbackType(body.type) ? body.type : 'bug'
  const attachments = normalizeFeedbackAttachments(body.attachments, userId)
  const rawDescription = trimText(body.description, 2000)
  const rawTitle = trimText(body.title, 80)
  const description = rawDescription || (attachments.length > 0 ? '（附图反馈）' : '')
  const title = rawTitle || (rawDescription ? rawDescription.split('\n')[0].slice(0, 40) : (attachments.length > 0 ? `截图反馈（${attachments.length} 张）` : ''))
  const route = trimText(body.route, 240)
  const userAgent = trimText(body.userAgent, 320)
  const sanitizedContext = normalizeFeedbackContext(body.context)
  const context = {
    ...(sanitizedContext || {}),
    submittedByActorId: actor.actorId,
  }

  if (!title || !description) {
    throw new ApiError('INVALID_PARAMS', {
      message: '请填写问题描述或粘贴截图后再提交',
    })
  }

  const createdAt = new Date().toISOString()
  // ADM-050: Always generate server-side ID so callers cannot overwrite existing feedback entries.
  const records = await appendFeedbackRecord(userId, {
    id: makeId(),
    type,
    title,
    description,
    route,
    userAgent,
    attachments,
    context,
    createdAt,
    status: 'open',
  })

  return NextResponse.json({
    success: true,
    records,
  })
})

export const PATCH = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const body = await request.json().catch(() => ({})) as Record<string, unknown>
  const id = trimText(body.id, 80)
  const status = body.status

  if (!id || !isFeedbackStatus(status)) {
    throw new ApiError('INVALID_PARAMS', {
      message: 'Feedback id and status are required',
    })
  }

  const actor = getWorkspaceActor(authResult.session)
  const records = await updateFeedbackRecordStatus(authResult.session.user.id, id, status, {
    actorId: actor.actorId,
    isManagement: actor.isManagement,
  })
  if (records === null) {
    throw new ApiError('NOT_FOUND', { message: '反馈记录不存在。' })
  }
  if (records === 'FORBIDDEN') {
    throw new ApiError('FORBIDDEN', { message: '仅管理员或反馈提交者本人可修改状态。' })
  }
  return NextResponse.json({
    success: true,
    records,
  })
})
