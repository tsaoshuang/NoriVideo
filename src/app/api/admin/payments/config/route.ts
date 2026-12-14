import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import { listGatewayPublicStatuses, saveGatewayConfig } from '@/lib/payments/config-store'
import { normalizePaymentProvider } from '@/lib/payments/providers'

export const GET = apiHandler(async () => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const gateways = await listGatewayPublicStatuses()
  return NextResponse.json({
    success: true,
    gateways,
  })
})

export const PUT = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const operatorId = authResult.session.user.actorId || authResult.session.user.id
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const provider = normalizePaymentProvider(body.provider)
  if (!provider) {
    throw new ApiError('INVALID_PARAMS', { message: '不支持的支付通道。' })
  }

  await saveGatewayConfig(
    provider,
    {
      enabled: Boolean(body.enabled),
      ...(typeof body.sandbox === 'boolean' ? { sandbox: body.sandbox } : {}),
      publicConfig:
        body.publicConfig && typeof body.publicConfig === 'object' && !Array.isArray(body.publicConfig)
          ? (body.publicConfig as Record<string, unknown>)
          : undefined,
      secrets:
        body.secrets && typeof body.secrets === 'object' && !Array.isArray(body.secrets)
          ? (body.secrets as Record<string, unknown>)
          : undefined,
    },
    operatorId,
  )

  const gateways = await listGatewayPublicStatuses()
  return NextResponse.json({
    success: true,
    gateways,
  })
})
