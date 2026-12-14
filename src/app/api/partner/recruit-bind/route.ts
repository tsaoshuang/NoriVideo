import { NextRequest, NextResponse } from 'next/server'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { recruitSubDealer } from '@/lib/distribution/attribution'
import { requireDealerPortalAuth } from '@/lib/distribution/portal-auth'

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const ctx = await requireDealerPortalAuth(authResult)
  if (isErrorResponse(ctx)) return ctx

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const recruitCode = typeof body.recruitCode === 'string' ? body.recruitCode.trim() : ''
  if (!recruitCode) {
    throw new ApiError('INVALID_PARAMS', { message: '请输入合作机构招募码。' })
  }

  const res = await recruitSubDealer({
    applicantUserId: ctx.dealerUserId,
    recruitCode,
  })

  return NextResponse.json({
    success: true,
    codeUsed: res.codeUsed,
    parentDealerUserId: res.recruiterUserId,
    message: '已成功绑定合作机构，后续业绩按一级推广归属同时计入机构培训服务津贴。',
  })
})
