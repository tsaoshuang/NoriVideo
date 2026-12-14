import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import {
  ALIYUN_SYSTEM_SIGN_NAMES,
  ALIYUN_SYSTEM_TEMPLATES,
  listSmsGatewayPublicStatuses,
  normalizeSmsProvider,
  saveSmsGatewayConfig,
} from '@/lib/sms/config-store'

export const GET = apiHandler(async () => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const gateways = await listSmsGatewayPublicStatuses()
  return NextResponse.json(
    {
      success: true,
      gateways,
      presets: {
        signNames: ALIYUN_SYSTEM_SIGN_NAMES,
        templates: ALIYUN_SYSTEM_TEMPLATES,
      },
    },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  )
})

export const PUT = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const operatorId = authResult.session.user.actorId || authResult.session.user.id
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const provider = normalizeSmsProvider(body.provider)
  if (!provider) {
    throw new ApiError('INVALID_PARAMS', { message: '不支持的短信通道（仅支持 aliyun_dypns / sandbox）。' })
  }

  await saveSmsGatewayConfig(
    provider,
    {
      enabled: Boolean(body.enabled),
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

  const gateways = await listSmsGatewayPublicStatuses()
  return NextResponse.json({
    success: true,
    gateways,
  })
})
