import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { normalizeOpsScopes, OPS_SCOPES, type OpsScope } from '@/lib/account/hierarchy'
import { writeOpsAuditLog } from '@/lib/ops/audit'
import { prisma } from '@/lib/prisma'
import { buildAdminPhoneSearchClauses, resolveAdminPhone } from '@/lib/auth/personal-signup'

export const GET = apiHandler(async () => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const candidates = await prisma.user.findMany({
    where: {
      status: 'active',
      opsScopes: { not: Prisma.JsonNull },
    },
    select: {
      id: true,
      name: true,
      role: true,
      accountLayer: true,
      billingOrigin: true,
      phoneMasked: true,
      phoneEncrypted: true,
      opsScopes: true,
      updatedAt: true,
    },
    orderBy: { updatedAt: 'desc' },
    take: 100,
  })

  const specialists = candidates
    .map((u) => ({
      id: u.id,
      username: u.name,
      role: u.role,
      accountLayer: u.accountLayer,
      billingOrigin: u.billingOrigin,
      phoneMasked: resolveAdminPhone(u),
      opsScopes: normalizeOpsScopes(u.opsScopes),
      updatedAt: u.updatedAt.toISOString(),
    }))
    .filter((u) => u.opsScopes.length > 0)

  return NextResponse.json({
    success: true,
    availableScopes: OPS_SCOPES,
    specialists,
  })
})

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const operatorUserId = authResult.session.user.actorId || authResult.session.user.id
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const userId = typeof body.userId === 'string' ? body.userId.trim() : ''
  const identifier = typeof body.identifier === 'string' ? body.identifier.trim() : ''
  const scope = body.scope === 'distribution_ops' ? ('distribution_ops' as OpsScope) : null
  const enabled = typeof body.enabled === 'boolean' ? body.enabled : null

  if ((!userId && !identifier) || !scope || enabled === null) {
    throw new ApiError('INVALID_PARAMS', {
      message: '请指定目标账号（userId 或用户名）、授权域（distribution_ops）以及开关状态。',
    })
  }

  const target = userId
    ? await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, name: true, role: true, status: true, opsScopes: true },
      })
    : await prisma.user.findFirst({
        where: {
          status: 'active',
          OR: [
            { name: identifier },
            { id: identifier },
            ...buildAdminPhoneSearchClauses(identifier),
          ],
        },
        select: { id: true, name: true, role: true, status: true, opsScopes: true },
      })

  if (!target || target.status !== 'active') {
    throw new ApiError('NOT_FOUND', { message: '未找到对应的启用状态账号。' })
  }
  if (target.role === 'super_admin') {
    throw new ApiError('CONFLICT', {
      message: '平台最高管理员（:8080）与主站分销运营专员职责隔离，请为独立运营账号授予 distribution_ops。',
    })
  }

  const currentScopes = new Set<OpsScope>(normalizeOpsScopes(target.opsScopes))
  if (enabled) currentScopes.add(scope)
  else currentScopes.delete(scope)
  const nextScopes = Array.from(currentScopes)

  const updated = await prisma.user.update({
    where: { id: target.id },
    data: {
      opsScopes: nextScopes.length > 0 ? nextScopes : Prisma.JsonNull,
    },
    select: { id: true, name: true, opsScopes: true },
  })

  await writeOpsAuditLog({
    operatorUserId,
    scope: 'platform_ops_grant',
    action: enabled ? 'grant_ops_scope' : 'revoke_ops_scope',
    targetUserId: target.id,
    targetEntity: 'user',
    targetId: target.id,
    detail: { scope, enabled, nextScopes },
  })

  return NextResponse.json({
    success: true,
    user: {
      id: updated.id,
      username: updated.name,
      opsScopes: normalizeOpsScopes(updated.opsScopes),
    },
  })
})
