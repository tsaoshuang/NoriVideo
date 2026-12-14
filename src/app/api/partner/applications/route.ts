import { NextRequest, NextResponse } from 'next/server'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { requireDealerPortalAuth } from '@/lib/distribution/portal-auth'
import { prisma } from '@/lib/prisma'

export const GET = apiHandler(async () => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const ctx = await requireDealerPortalAuth(authResult)
  if (isErrorResponse(ctx)) return ctx

  const application = await prisma.partnerApplication.findFirst({
    where: { userId: ctx.dealerUserId },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      contactWechat: true,
      channelSummary: true,
      status: true,
      reviewNote: true,
      reviewedAt: true,
      createdAt: true,
    },
  })

  return NextResponse.json({
    success: true,
    enrolled: Boolean(ctx.profile),
    application,
  })
})

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const ctx = await requireDealerPortalAuth(authResult)
  if (isErrorResponse(ctx)) return ctx

  if (ctx.profile) {
    throw new ApiError('CONFLICT', { message: '您已开通蓝喵推广中心资格，无需重复申请。' })
  }

  const existingPending = await prisma.partnerApplication.findFirst({
    where: { userId: ctx.dealerUserId, status: 'pending' },
    select: { id: true },
  })
  if (existingPending) {
    throw new ApiError('CONFLICT', { message: '您已有一条待审核的合作申请，请等待运营人员处理。' })
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const contactWechat = typeof body.contactWechat === 'string' ? body.contactWechat.trim().slice(0, 64) : ''
  const channelSummary = typeof body.channelSummary === 'string' ? body.channelSummary.trim().slice(0, 1000) : ''

  if (!contactWechat || contactWechat.length < 2) {
    throw new ApiError('INVALID_PARAMS', { message: '请填写有效的联系微信号，便于运营人员对接。' })
  }
  if (channelSummary.length < 10) {
    throw new ApiError('INVALID_PARAMS', { message: '请简述您的教学课程、社群或内容渠道（至少 10 个字）。' })
  }

  const created = await prisma.partnerApplication.create({
    data: {
      userId: ctx.dealerUserId,
      contactWechat,
      channelSummary,
      status: 'pending',
    },
    select: {
      id: true,
      contactWechat: true,
      channelSummary: true,
      status: true,
      createdAt: true,
    },
  })

  return NextResponse.json({ success: true, application: created }, { status: 201 })
})
