import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { forbidden, isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { isWorkspaceOwnerRole, normalizeAccountRole } from '@/lib/account/permissions'
import { isPureB2bAdminAccount } from '@/lib/account/hierarchy'
import { resolveBillingPrincipals } from '@/lib/account/billing-identity'
import { prisma } from '@/lib/prisma'
import { ensureDistributionHooksRegistered } from '@/lib/distribution/bootstrap'
import {
  ensureProductPlansSeeded,
  getProductPlanByCode,
  isActiveProductPlanCode,
} from '@/lib/payments/catalog'
import {
  CUSTOM_TOPUP_PLAN_CODE,
  calculateCreditPackGrant,
  createPaymentOrder,
} from '@/lib/payments/service'

ensureDistributionHooksRegistered()

function resolvePublicOrigin(request: NextRequest): string {
  const configured = (process.env.NEXTAUTH_URL || process.env.NEXT_PUBLIC_APP_URL || '').trim().replace(/\/$/, '')
  const fwdHost = (request.headers.get('x-forwarded-host') || request.headers.get('host') || '').split(',')[0].trim()
  const fwdProto = (request.headers.get('x-forwarded-proto') || '').split(',')[0].trim()
  if (fwdHost && !/^(127\.0\.0\.1|localhost|0\.0\.0\.0)(:\d+)?$/i.test(fwdHost)) {
    const proto = fwdProto || (request.nextUrl.protocol ? request.nextUrl.protocol.replace(/:$/, '') : 'https')
    return `${proto}://${fwdHost}`
  }
  if (configured) return configured
  return `${request.nextUrl.protocol}//${request.nextUrl.host}`.replace(/\/$/, '')
}

function parseCustomAmountFen(body: Record<string, unknown>): number | null {
  if (body.amountFen !== undefined && body.amountFen !== null && body.amountFen !== '') {
    const fen = Number(body.amountFen)
    return Number.isFinite(fen) ? Math.round(fen) : null
  }
  if (body.amountYuan !== undefined && body.amountYuan !== null && body.amountYuan !== '') {
    const yuan = Number(body.amountYuan)
    return Number.isFinite(yuan) ? Math.round(yuan * 100) : null
  }
  return null
}

export const GET = apiHandler(async () => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const { actorUserId, ownerUserId, isMember } = resolveBillingPrincipals(authResult.session.user)
  const orders = await prisma.paymentOrder.findMany({
    where: isMember
      ? { actorId: actorUserId }
      : { OR: [{ actorId: actorUserId }, { workspaceOwnerId: ownerUserId }] },
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: {
      id: true,
      orderNo: true,
      actorId: true,
      planCode: true,
      orderKind: true,
      provider: true,
      status: true,
      grossFen: true,
      discountFen: true,
      prorationCreditFen: true,
      payableFen: true,
      paidAt: true,
      settledAt: true,
      expiresAt: true,
      createdAt: true,
    },
  })

  return NextResponse.json({ success: true, orders })
})

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const { actorUserId, ownerUserId } = resolveBillingPrincipals(authResult.session.user)
  const actorRole = normalizeAccountRole(authResult.session.user.role)

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const planCode = typeof body.planCode === 'string' ? body.planCode.trim() : ''
  const provider = typeof body.provider === 'string' ? body.provider.trim() : ''
  const channel = body.channel === 'wap' || body.channel === 'native' || body.channel === 'mock' ? body.channel : undefined
  if (!planCode || !provider) {
    throw new ApiError('INVALID_PARAMS', { message: '请选择套餐和支付方式。' })
  }

  await ensureProductPlansSeeded().catch(() => {})
  if (!isActiveProductPlanCode(planCode)) {
    throw new ApiError('INVALID_PARAMS', { message: '所选充值档位已下架，请选择 ¥98 / ¥998 / ¥9,998 算力包或自定义充值。' })
  }
  const plan = await getProductPlanByCode(planCode)
  if (!plan) {
    throw new ApiError('INVALID_PARAMS', { message: '所选套餐或充值包不存在或已下架。' })
  }

  // 积分充值（credit_pack / 自定义金额充值）向所有登录账号开放，谁支付即充入谁本人账户（1:100）；
  // 会员订阅与团队席位增购仍限定个人体验空间主账号操作。
  if (plan.kind !== 'credit_pack') {
    if (!isWorkspaceOwnerRole(actorRole) || actorRole === 'super_admin' || isPureB2bAdminAccount(authResult.session.user)) {
      return forbidden('仅个人体验空间账号可自助购买会员套餐，企业/团队账号及成员可直接进行积分充值。')
    }
  }

  const customAmountFen = plan.code === CUSTOM_TOPUP_PLAN_CODE ? parseCustomAmountFen(body) : null
  const origin = resolvePublicOrigin(request)
  const clientIp =
    (request.headers.get('x-forwarded-for') || '').split(',')[0].trim()
    || request.headers.get('x-real-ip')
    || null

  const result = await createPaymentOrder({
    actorId: actorUserId,
    workspaceOwnerId: ownerUserId,
    planCode,
    provider,
    channel,
    customAmountFen,
    referralCodeSnapshot: typeof body.referralCode === 'string' ? body.referralCode : null,
    clientIp,
    deviceFingerprint: typeof body.deviceFingerprint === 'string' ? body.deviceFingerprint : null,
    origin,
    returnUrl: typeof body.returnUrl === 'string' ? body.returnUrl : undefined,
  })

  const grant = result.order.orderKind === 'credit_pack'
    ? calculateCreditPackGrant(result.plan, result.order.payableFen)
    : null

  return NextResponse.json({
    success: true,
    reused: result.reused,
    order: {
      orderNo: result.order.orderNo,
      planCode: result.order.planCode,
      planName: result.plan.name,
      orderKind: result.order.orderKind,
      provider: result.order.provider,
      status: result.order.status,
      grossFen: result.order.grossFen,
      discountFen: result.order.discountFen,
      prorationCreditFen: result.order.prorationCreditFen,
      payableFen: result.order.payableFen,
      ...(grant ? { basePoints: grant.basePoints, bonusPoints: grant.bonusPoints, totalPoints: grant.totalPoints } : {}),
      referralCodeSnapshot: result.order.referralCodeSnapshot,
      checkoutUrl: result.order.checkoutUrl,
      qrCodeUrl: result.order.qrCodeUrl,
      expiresAt: result.order.expiresAt,
    },
  }, { status: result.reused ? 200 : 201 })
})
