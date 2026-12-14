import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import { getGatewayRuntimeConfig, recordGatewayProbeResult } from '@/lib/payments/config-store'
import { getPaymentProvider, normalizePaymentProvider } from '@/lib/payments/providers'

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const operatorId = authResult.session.user.actorId || authResult.session.user.id
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const provider = normalizePaymentProvider(body.provider)
  if (!provider) {
    throw new ApiError('INVALID_PARAMS', { message: '不支持的支付通道。' })
  }

  const runtime = await getGatewayRuntimeConfig(provider, { bypassCache: true })
  const adapter = getPaymentProvider(provider)
  const probeResult = await adapter.probe(runtime)
  await recordGatewayProbeResult(provider, { ok: probeResult.ok, message: probeResult.message }, operatorId)

  return NextResponse.json({
    success: true,
    provider,
    probe: probeResult,
  })
})
