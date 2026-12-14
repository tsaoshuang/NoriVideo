import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'

export interface OpsAuditLogInput {
  operatorUserId: string
  scope: string
  action: string
  targetUserId?: string | null
  targetEntity?: string | null
  targetId?: string | null
  detail?: Record<string, unknown> | null
}

/**
 * Persists an immutable audit trail entry for dedicated operations actions
 * (`/ops/distribution` and `:8080` ops-scope grants).
 */
export async function writeOpsAuditLog(input: OpsAuditLogInput): Promise<void> {
  const delegate = (prisma as unknown as {
    opsAuditLog?: {
      create?: (args: { data: Prisma.OpsAuditLogUncheckedCreateInput }) => Promise<unknown>
    }
  }).opsAuditLog

  if (typeof delegate?.create !== 'function') return

  await delegate.create({
    data: {
      operatorUserId: input.operatorUserId,
      scope: input.scope,
      action: input.action,
      targetType: input.targetEntity || 'user',
      targetId: input.targetId || input.targetUserId || input.operatorUserId,
      afterJson: input.detail ? (input.detail as Prisma.InputJsonValue) : undefined,
      reason: input.targetUserId ? `targetUserId=${input.targetUserId}` : null,
    },
  })
}
