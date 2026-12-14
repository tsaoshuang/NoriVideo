import { createHash } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { forbidden, isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { normalizeAccountRole } from '@/lib/account/permissions'
import { prisma } from '@/lib/prisma'
import { getGatewayRuntimeConfig } from '@/lib/payments/config-store'
import { setMockGatewayOrderState, signMockWebhookBody } from '@/lib/payments/providers/mock'
import { ensureDistributionHooksRegistered } from '@/lib/distribution/bootstrap'
import { handlePaymentWebhook } from '@/lib/payments/service'

ensureDistributionHooksRegistered()

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  // BILL-006: Hard-block mock simulation in production unless explicit PAYMENT_SANDBOX=true + super_admin
  const role = normalizeAccountRole(authResult.session.user.role)
  if (process.env.NODE_ENV === 'production' && (process.env.PAYMENT_SANDBOX !== 'true' || role !== 'super_admin')) {
    return forbidden('生产环境禁止模拟支付。')
  }

  const mockConfig = await getGatewayRuntimeConfig('mock')
  if (!mockConfig.enabled) {
    return forbidden('当前环境未开启 Mock 沙箱支付通道。')
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const orderNo = typeof body.orderNo === 'string' ? body.orderNo.trim() : ''
  const action = typeof body.action === 'string' ? body.action.trim() : 'pay'
  if (!orderNo) {
    throw new ApiError('INVALID_PARAMS', { message: '缺少 orderNo。' })
  }

  const order = await prisma.paymentOrder.findUnique({ where: { orderNo } })
  if (!order) {
    throw new ApiError('NOT_FOUND', { message: '支付订单不存在。' })
  }
  if (order.provider !== 'mock') {
    return forbidden('仅 Mock 沙箱订单支持模拟支付。')
  }

  const actorId = authResult.session.user.actorId || authResult.session.user.id
  const workspaceOwnerId = authResult.session.user.workspaceOwnerId || authResult.session.user.id
  if (role !== 'super_admin' && order.workspaceOwnerId !== workspaceOwnerId && order.actorId !== actorId) {
    return forbidden('无权操作他人订单。')
  }

  const secret = (mockConfig.secrets.webhookSecret || (process.env.NODE_ENV !== 'production' ? 'nori-mock-payment-secret' : '')).trim()
  if (!secret) {
    return forbidden('Mock 支付密钥未配置。')
  }
  const payerChannelHash = createHash('sha256').update(`mock_payer:${order.workspaceOwnerId}`).digest('hex')
  const tradeNo = order.providerTradeNo || `MOCK_TR_${orderNo}`

  let eventId = `mock_${action}_${orderNo}_${Date.now()}`
  let eventType = 'payment.succeeded'

  if (action === 'fail') {
    eventType = 'payment.closed'
    setMockGatewayOrderState(orderNo, { status: 'closed', providerTradeNo: tradeNo })
  } else if (action === 'refund') {
    eventType = 'refund.succeeded'
    setMockGatewayOrderState(orderNo, {
      status: 'refunded',
      providerTradeNo: tradeNo,
      paidAmountFen: order.payableFen,
      refundedAmountFen: order.payableFen,
    })
  } else if (action === 'out_of_order_refund') {
    eventType = 'refund.succeeded'
    setMockGatewayOrderState(orderNo, {
      status: 'refunded',
      providerTradeNo: tradeNo,
      payerChannelHash,
      paidAmountFen: order.payableFen,
      refundedAmountFen: order.payableFen,
      paidAt: new Date(),
    })
  } else if (action === 'replay') {
    eventId = `mock_replay_${orderNo}`
    eventType = 'payment.succeeded'
    setMockGatewayOrderState(orderNo, {
      status: 'paid',
      providerTradeNo: tradeNo,
      payerChannelHash,
      paidAmountFen: order.payableFen,
      paidAt: new Date(),
    })
  } else {
    eventType = 'payment.succeeded'
    setMockGatewayOrderState(orderNo, {
      status: 'paid',
      providerTradeNo: tradeNo,
      payerChannelHash,
      paidAmountFen: order.payableFen,
      paidAt: new Date(),
    })
  }

  const payload = JSON.stringify({
    eventId,
    eventType,
    orderNo,
    providerTradeNo: tradeNo,
    providerRefundNo: eventType === 'refund.succeeded' ? `MOCK_RF_${orderNo}` : null,
    payerChannelHash,
    amountFen: order.payableFen,
    paidAt: new Date().toISOString(),
  })

  const headers = new Headers({
    'x-mock-signature': signMockWebhookBody(payload, secret),
  })

  const webhookResult = await handlePaymentWebhook({
    provider: 'mock',
    rawBody: payload,
    headers,
  })

  const updated = await prisma.paymentOrder.findUnique({ where: { orderNo } })

  return NextResponse.json({
    success: true,
    action,
    webhookResult,
    order: updated,
  })
})
