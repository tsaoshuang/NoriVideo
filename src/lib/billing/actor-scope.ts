import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'

export type RecordScope =
  | { kind: 'team'; ownerId: string; accountIds: string[] }
  | { kind: 'self'; ownerId: string; actorId: string }

export async function resolveRecordScope(user: { id: string; actorId?: string | null }): Promise<RecordScope> {
  const ownerId = user.id
  const actorId = user.actorId ?? user.id
  if (actorId === ownerId) {
    const accounts = await prisma.user.findMany({
      where: { OR: [{ id: ownerId }, { workspaceOwnerId: ownerId }] },
      select: { id: true },
    })
    return { kind: 'team', ownerId, accountIds: Array.from(new Set([ownerId, ...accounts.map((account) => account.id)])) }
  }
  return { kind: 'self', ownerId, actorId }
}

export function usageCostWhere(scope: RecordScope): Prisma.UsageCostWhereInput {
  if (scope.kind === 'team') return { userId: { in: scope.accountIds } }
  return {
    OR: [
      { userId: scope.actorId },
      { userId: scope.ownerId, metadata: { contains: `"quotaUserId":"${scope.actorId}"` } },
    ],
  }
}

export function transactionWhere(scope: RecordScope): Prisma.BalanceTransactionWhereInput {
  if (scope.kind === 'team') return { userId: scope.ownerId }
  // ADM-029: Do not include owner's allocate_out/allocate_in rows in subaccount history,
  // which exposed owner's private balanceAfter and duplicated subaccount's own allocate_in rows.
  return {
    OR: [
      { userId: scope.actorId },
      { userId: scope.ownerId, type: 'consume', billingMeta: { contains: `"quotaUserId":"${scope.actorId}"` } },
    ],
  }
}

/**
 * Scope for actual consumption debits (`type = 'consume'`).
 * Unlike `transactionWhere` (which models a single wallet's balance ledger),
 * team consumption spans the owner and all team subaccount wallets,
 * while self-scope includes both the actor's own wallet and historical manager-paid rows.
 */
export function consumeTransactionWhere(scope: RecordScope): Prisma.BalanceTransactionWhereInput {
  if (scope.kind === 'team') {
    return scope.accountIds.length > 1
      ? { userId: { in: scope.accountIds }, type: 'consume' }
      : { userId: scope.ownerId, type: 'consume' }
  }
  return {
    AND: [
      { type: 'consume' },
      {
        OR: [
          { userId: scope.actorId },
          { userId: scope.ownerId, billingMeta: { contains: `"quotaUserId":"${scope.actorId}"` } },
        ],
      },
    ],
  }
}

export function taskWhere(scope: RecordScope): Prisma.TaskWhereInput {
  if (scope.kind === 'team') return { userId: scope.ownerId }
  return { userId: scope.ownerId, payload: { path: '$.meta.quotaUserId', equals: scope.actorId } }
}

export function isManagerPaid(row: { userId: string; type?: string }, scope: RecordScope): boolean {
  // ADM-029: Mask balanceAfter on ANY owner-owned row visible in subaccount self-scope.
  return scope.kind === 'self' && row.userId === scope.ownerId
}
