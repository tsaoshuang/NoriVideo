import { NextRequest, NextResponse } from 'next/server'
import { isPersonalUserAccount } from '@/lib/account/hierarchy'
import { forbidden, isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { bindOrOverrideAttributionBeforePayment } from '@/lib/distribution/attribution'
import { calculateReferralDiscountForOrder } from '@/lib/distribution/commission'
import { resolveActiveReferralCode } from '@/lib/distribution/codes'
import { getProductPlanByCode } from '@/lib/payments/catalog'

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const workspaceOwnerId = authResult.session.user.workspaceOwnerId || authResult.session.user.id
  const code = request.nextUrl.searchParams.get('code') || ''
  const planCode = request.nextUrl.searchParams.get('planCode') || 'creator_monthly'

  const resolved = await resolveActiveReferralCode(code)
  if (!resolved || resolved.purpose === 'RECRUIT_SUB_DEALER') {
    throw new ApiError('INVALID_PARAMS', { message: '推广码或邀请码无效或已停用。' })
  }
  if (resolved.referrerUserId === workspaceOwnerId) {
    throw new ApiError('CONFLICT', { message: '不能使用本人名下推广码或邀请码。' })
  }

  const plan = await getProductPlanByCode(planCode)
  const preview = plan
    ? await calculateReferralDiscountForOrder({
        workspaceOwnerId,
        plan,
        orderKind: plan.kind === 'credit_pack' ? 'credit_pack' : 'subscription_new',
        explicitCode: resolved.code,
        netBeforeDiscountFen: plan.priceFen,
      })
    : { discountFen: 0, referralCodeSnapshot: resolved.code }

  return NextResponse.json({
    success: true,
    code: resolved.code,
    track: resolved.track,
    discountBps: resolved.discountBps,
    discountFen: preview.discountFen,
    fallbackUsed: resolved.fallbackUsed,
    mutualExclusionNote:
      preview.discountFen === 0 && resolved.track === 'DEALER_REF'
        ? '当前套餐为新客首月特惠/年付折上折或永久加油包，不叠加推荐折扣，下单后仍会正常绑定推广归属。'
        : null,
  })
})

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const workspaceOwnerId = authResult.session.user.actorId || authResult.session.user.id
  if (!isPersonalUserAccount(authResult.session.user)) {
    return forbidden('仅个人体验空间账号支持绑定分享码，团队工作区不参与推广归因。')
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const code = typeof body.code === 'string' ? body.code.trim() : ''
  if (!code) {
    throw new ApiError('INVALID_PARAMS', { message: '请输入推广码或邀请码。' })
  }

  const res = await bindOrOverrideAttributionBeforePayment({
    userId: workspaceOwnerId,
    rawCode: code,
  })

  return NextResponse.json({
    success: true,
    overridden: res.overridden,
    attribution: {
      code: res.attribution.codeUsedSnapshot,
      track: res.attribution.track,
      status: res.attribution.status,
      sourceKind: res.attribution.sourceKind,
      discountBps: res.resolved.discountBps,
      canOverride:
        res.attribution.status === 'SOFT_BOUND'
        && res.attribution.sourceKind !== 'signup_manual'
        && res.attribution.overrideCount < 1,
    },
  })
})
