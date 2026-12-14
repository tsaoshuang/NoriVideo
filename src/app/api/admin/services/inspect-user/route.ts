import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import { prisma } from '@/lib/prisma'
import { getPlatformServiceConfigResponse } from '@/lib/platform-services'
import {
  hasActiveTeamModelMappingForViewer,
  isInternalModelViewer,
  listSelectableModelsForViewer,
  resolvePlatformDefaultModelKey,
  type ModelViewerContext,
} from '@/lib/platform-services/model-selection'
import {
  buildRuntimeModelSummariesMap,
  formatRetailPriceFromSummary,
} from '@/lib/platform-services/route-pricing-summary'
import { resolveNoriRetailMultiplier } from '@/lib/nori-model-catalog'
import type { CatalogModelType } from '@/lib/service-config'

export const runtime = 'nodejs'

const INSPECT_TYPES: readonly CatalogModelType[] = ['video', 'image', 'llm', 'audio']

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const query = (request.nextUrl.searchParams.get('q') || '').trim()
  if (!query) {
    throw new ApiError('INVALID_PARAMS', { message: '请输入要诊断的用户名、邮箱或 User ID' })
  }

  const candidates = await prisma.user.findMany({
    where: {
      OR: [
        { id: query },
        { name: query },
        { email: query },
        { name: { contains: query } },
        { email: { contains: query } },
      ],
    },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      workspaceOwnerId: true,
    },
    take: 8,
  })

  if (candidates.length === 0) {
    return NextResponse.json({
      success: true,
      query,
      user: null,
      candidates: [],
      mode: null,
      effectiveByType: null,
    })
  }

  const target = candidates.find((u) => u.id === query || u.name === query || u.email === query) || candidates[0]
  const viewer: ModelViewerContext = {
    userId: target.id,
    actorId: target.id,
    workspaceOwnerId: target.workspaceOwnerId,
  }

  const config = getPlatformServiceConfigResponse()
  const summaries = buildRuntimeModelSummariesMap(config.models)
  const routeMap = new Map(config.catalogRoutes.map((route) => [route.key, route]))

  const activeTeam = hasActiveTeamModelMappingForViewer(config, viewer)
  const internalView = !activeTeam && isInternalModelViewer(config, viewer)
  const directOverrides = config.customerRouteOverrides[target.id] || {}
  const ownerOverrides = target.workspaceOwnerId ? (config.customerRouteOverrides[target.workspaceOwnerId] || {}) : {}
  const hasCustomerOverride = Object.keys(directOverrides).length > 0 || Object.keys(ownerOverrides).length > 0

  const mode = activeTeam
    ? 'team_mapped'
    : internalView
      ? 'internal_debug'
      : hasCustomerOverride
        ? 'customer_override'
        : 'global_default'

  const effectiveByType = Object.fromEntries(
    INSPECT_TYPES.map((type) => {
      const selectable = listSelectableModelsForViewer(config, type, viewer)
      const defaultKey = resolvePlatformDefaultModelKey(config, type, viewer)
      const rows = selectable.map((model) => {
        const runtimeKey = model.runtimeModelKey || model.modelKey
        const summary = summaries[runtimeKey]
        // ADM-013: Unwrap team::* alias via mappedTargetModelKey and pass pricingMode & fixedRetailPrice
        const effectiveBusinessKey = model.mappedTargetModelKey || model.modelKey
        const route = routeMap.get(effectiveBusinessKey)
        const isOverridden = Boolean(directOverrides[effectiveBusinessKey] || ownerOverrides[effectiveBusinessKey])
        const multiplier = effectiveBusinessKey.startsWith('nori::')
          ? (route?.retailMultiplier ?? resolveNoriRetailMultiplier(effectiveBusinessKey))
          : 1
        const pricingMode = route?.pricingMode === 'fixed' ? 'fixed' : 'multiplier'
        const retail = formatRetailPriceFromSummary(summary, multiplier, pricingMode, route?.fixedRetailPrice)
        return {
          modelKey: model.modelKey,
          displayName: model.name,
          runtimeModelKey: runtimeKey,
          provider: runtimeKey.includes('::') ? runtimeKey.split('::')[0] : '',
          isDefault: model.modelKey === defaultKey,
          retailMultiplier: multiplier,
          capabilityText: summary?.capabilityText || '',
          upstreamPriceText: summary?.upstreamPriceText || '未定价',
          retailCnyText: retail.retailCnyText,
          retailPointsText: retail.retailPointsText,
          source: activeTeam
            ? 'team'
            : internalView
              ? 'internal'
              : isOverridden
                ? 'override'
                : 'global',
        }
      })
      return [type, rows]
    }),
  )

  return NextResponse.json({
    success: true,
    query,
    user: {
      id: target.id,
      name: target.name,
      email: target.email,
      role: target.role,
      workspaceOwnerId: target.workspaceOwnerId,
    },
    candidates: candidates.map((u) => ({
      id: u.id,
      name: u.name,
      role: u.role,
      workspaceOwnerId: u.workspaceOwnerId,
    })),
    mode,
    effectiveByType,
  })
})
