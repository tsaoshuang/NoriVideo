import { NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import { logInfo } from '@/lib/logging/core'
import { getPlatformServiceConfigResponse } from '@/lib/platform-services'
import { buildRuntimeModelSummariesMap } from '@/lib/platform-services/route-pricing-summary'
import { syncOpenLuxPricingSnapshot } from '@/lib/providers/openlux/pricing-sync'

export const runtime = 'nodejs'

export const POST = apiHandler(async () => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const result = await syncOpenLuxPricingSnapshot()
  const config = getPlatformServiceConfigResponse()
  const runtimeModelSummaries = buildRuntimeModelSummariesMap(config.models)

  logInfo('[PlatformServices] 手动同步 OpenLux 实时报价完成', {
    audit: true,
    operatorUserId: authResult.session.user.actorId || authResult.session.user.id,
    ok: result.ok,
    usdExchangeRate: result.snapshot?.usdExchangeRate ?? null,
    summary: result.snapshot?.summary ?? null,
    error: result.error ?? null,
  })

  return NextResponse.json({
    success: result.ok,
    ...(result.error ? { error: result.error } : {}),
    snapshot: result.snapshot,
    runtimeModelSummaries,
  })
})
