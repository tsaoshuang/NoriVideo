import { AsyncLocalStorage } from 'node:async_hooks'
import { logWarn } from '@/lib/logging/core'
import type { AccountPermission } from './permissions'

type AccountRequestContext = {
  permissions: readonly AccountPermission[]
  actorId?: string
  workspaceOwnerId?: string
  routeProjectId?: string
  routePathname?: string
  routeMethod?: string
}
const accountPermissionStorage = new AsyncLocalStorage<AccountRequestContext>()

export function withAccountPermissionContext<T>(
  permissions: readonly AccountPermission[],
  callback: () => T,
  routeProjectId?: string,
  routePathname?: string,
  routeMethod?: string,
): T {
  return accountPermissionStorage.run({ permissions, routeProjectId, routePathname, routeMethod }, callback)
}

export function getAccountPermissionContext(): readonly AccountPermission[] {
  return accountPermissionStorage.getStore()?.permissions || []
}

/** The 作品 id named by the route path or `?projectId=`, checked against 作品 visibility at auth time. */
export function getRouteProjectIdContext(): string | undefined {
  return accountPermissionStorage.getStore()?.routeProjectId
}

export function getRoutePathnameContext(): string | undefined {
  return accountPermissionStorage.getStore()?.routePathname
}

export function getRouteMethodContext(): string | undefined {
  return accountPermissionStorage.getStore()?.routeMethod
}

/** Set only after the session principal has been checked against the database. */
export function setAccountActorContext(actorId: string, workspaceOwnerId: string) {
  const context = accountPermissionStorage.getStore()
  if (context) { context.actorId = actorId; context.workspaceOwnerId = workspaceOwnerId }
}

export function getAccountActorContext(): { actorId?: string; workspaceOwnerId?: string } | undefined {
  const context = accountPermissionStorage.getStore()
  if (!context || (!context.actorId && !context.workspaceOwnerId)) return undefined
  return {
    actorId: context.actorId,
    workspaceOwnerId: context.workspaceOwnerId,
  }
}

/**
 * The wallet that pays for a generation. The ALS context is populated at auth
 * time for every API request; a missing context means a billing path bypassed
 * apiHandler, so log it for post-release monitoring.
 */
export function resolveGenerationPayerId(walletUserId: string) {
  const context = accountPermissionStorage.getStore()
  if (!context) {
    logWarn('[Billing] payer resolved without actor context', { walletUserId })
    return walletUserId
  }
  return context.workspaceOwnerId === walletUserId && context.actorId ? context.actorId : walletUserId
}

function toPayloadRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

function readValidActorId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 191) return null
  return trimmed
}

/**
 * Resolve the effective task actor ID from server-persisted or internal task payload.
 * Precedence:
 * 1. `payload.meta.quotaUserId`
 * 2. `payload.actorId`
 * 3. `payload.personalOwnerId`
 * 4. `workspaceOwnerId`
 */
export function resolveTaskActorId(workspaceOwnerId: string, taskPayload: unknown): string {
  const payload = toPayloadRecord(taskPayload)
  const meta = toPayloadRecord(payload.meta)
  return (
    readValidActorId(meta.quotaUserId)
    || readValidActorId(payload.actorId)
    || readValidActorId(payload.personalOwnerId)
    || workspaceOwnerId
  )
}

/** Never accept quota ownership from a browser-supplied task payload. */
export function buildTrustedTaskQuotaMeta(walletUserId: string, meta: Record<string, unknown>) {
  const trusted = { ...meta }
  delete trusted.quotaUserId
  const payerId = resolveGenerationPayerId(walletUserId)
  if (payerId !== walletUserId) trusted.quotaUserId = payerId
  return trusted
}

/**
 * Strip untrusted `actorId` / `personalOwnerId` fields supplied during an authenticated
 * request context while preserving fields that match the verified actor/payer and
 * keeping internal non-ALS caller fields intact.
 */
export function sanitizeTaskPayloadActorFields<T extends Record<string, unknown>>(
  walletUserId: string,
  payloadBase: T,
  hasActorContext: boolean,
): T {
  if (!hasActorContext) {
    return { ...payloadBase }
  }
  const payerId = resolveGenerationPayerId(walletUserId)
  const sanitized = { ...payloadBase } as Record<string, unknown>

  const actorField = readValidActorId(sanitized.actorId)
  if (actorField !== payerId) {
    delete sanitized.actorId
  } else {
    sanitized.actorId = payerId
  }

  const personalOwnerField = readValidActorId(sanitized.personalOwnerId)
  if (personalOwnerField !== payerId) {
    delete sanitized.personalOwnerId
  } else {
    sanitized.personalOwnerId = payerId
  }

  return sanitized as T
}

/** Restore only server-persisted task metadata inside its isolated worker turn. */
export function withTaskQuotaContext<T>(walletUserId: string, taskPayload: unknown, callback: () => T) {
  const actor = resolveTaskActorId(walletUserId, taskPayload)
  return accountPermissionStorage.run({ permissions: [], actorId: actor, workspaceOwnerId: walletUserId }, callback)
}
