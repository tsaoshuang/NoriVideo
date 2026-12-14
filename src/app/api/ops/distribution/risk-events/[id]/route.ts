import { NextRequest, NextResponse } from 'next/server'
import { assertNotSelfOpsTarget, isErrorResponse, requireOpsAuth } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { resolveRiskEvent } from '@/lib/distribution/commission'
import { writeOpsAuditLog } from '@/lib/ops/audit'
import { prisma } from '@/lib/prisma'

export const PATCH = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) => {
  const authResult = await requireOpsAuth('distribution_ops')
  if (isErrorResponse(authResult)) return authResult

  const { id } = await context.params
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const decision = body.decision === 'approve' || body.decision === 'reject' || body.decision === 'dismiss'
    ? body.decision
    : null

  if (!decision) {
    throw new ApiError('INVALID_PARAMS', { message: 'decision 仅支持 approve / reject / dismiss。' })
  }

  const existing = await prisma.distributionRiskEvent.findUnique({
    where: { id },
    select: { id: true, dealerUserId: true, referredUserId: true },
  })
  if (!existing) {
    throw new ApiError('NOT_FOUND', { message: '风控记录不存在。' })
  }

  if (existing.dealerUserId) {
    const selfBlock = assertNotSelfOpsTarget(authResult.operatorUserId, existing.dealerUserId)
    if (selfBlock) return selfBlock
  }

  const updated = await resolveRiskEvent({
    eventId: id,
    decision,
    adminId: authResult.operatorUserId,
    reviewNote: typeof body.reviewNote === 'string' ? body.reviewNote : null,
  })

  if (!updated) {
    throw new ApiError('NOT_FOUND', { message: '风控记录不存在。' })
  }

  await writeOpsAuditLog({
    operatorUserId: authResult.operatorUserId,
    scope: 'distribution_ops',
    action: `risk_${decision}`,
    targetUserId: existing.dealerUserId ?? existing.referredUserId ?? null,
    targetEntity: 'distribution_risk_event',
    targetId: existing.id,
    detail: { decision, reviewNote: typeof body.reviewNote === 'string' ? body.reviewNote : null },
  })

  return NextResponse.json({ success: true, event: updated })
})
