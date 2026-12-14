export const ACCOUNT_LAYERS = [
  'platform_admin',
  'team_admin',
  'team_member',
  'personal_user',
] as const

export const BILLING_ORIGINS = [
  'platform',
  'b2b_managed',
  'self_serve',
] as const

export const OPS_SCOPES = [
  'distribution_ops',
  'commerce_ops',
] as const

export type AccountLayer = typeof ACCOUNT_LAYERS[number]
export type BillingOrigin = typeof BILLING_ORIGINS[number]
export type OpsScope = typeof OPS_SCOPES[number]
export type PartnerEnrollmentMode = 'invite_or_apply' | 'open_self_serve'

/**
 * Unified signup trial credit policy (v3.1).
 * Keeping `referralExtraPoints = 0` ensures identical 300-point trial credits for
 * direct and referred signups while keeping UI copy and dual-bucket logic wired
 * for any future referral bonus differential without code churn.
 */
export const SIGNUP_TRIAL_POLICY = {
  baseTrialPoints: 300,
  referralExtraPoints: 0,
  trialDays: 14,
  ahaOfferHours: 48,
} as const

export function getPartnerEnrollmentMode(
  env: Record<string, string | undefined> = process.env,
): PartnerEnrollmentMode {
  return env.PARTNER_ENROLLMENT_MODE === 'open_self_serve'
    ? 'open_self_serve'
    : 'invite_or_apply'
}

export function isAccountLayer(value: unknown): value is AccountLayer {
  return typeof value === 'string' && ACCOUNT_LAYERS.includes(value as AccountLayer)
}

export function isBillingOrigin(value: unknown): value is BillingOrigin {
  return typeof value === 'string' && BILLING_ORIGINS.includes(value as BillingOrigin)
}

export function isOpsScope(value: unknown): value is OpsScope {
  return typeof value === 'string' && OPS_SCOPES.includes(value as OpsScope)
}

export function normalizeOpsScopes(value: unknown): OpsScope[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<OpsScope>()
  for (const item of value) {
    if (isOpsScope(item)) seen.add(item)
  }
  return Array.from(seen)
}

export function hasOpsScope(
  account: { opsScopes?: unknown } | null | undefined,
  scope: OpsScope,
): boolean {
  if (!account) return false
  return normalizeOpsScopes(account.opsScopes).includes(scope)
}

export interface DeriveAccountHierarchyInput {
  role?: unknown
  accountLayer?: unknown
  billingOrigin?: unknown
  parentAccountId?: string | null
  phoneHash?: string | null
  phoneMasked?: string | null
  workspaceMode?: 'personal' | 'team' | string | null
  hasPaymentOrder?: boolean
}

/**
 * Authoritatively resolves `(accountLayer, billingOrigin)` for both newly created
 * v3.1 rows and legacy pre-backfill rows without losing distinction between
 * self-serve personal accounts (including Studio upgrades) and offline B2B tenants.
 */
const SUBACCOUNT_ROLE_SET = new Set(['writer', 'asset', 'assetArtist', 'storyboard', 'storyboardArtist', 'reviewer', 'review'])

export function deriveAccountHierarchy(input: DeriveAccountHierarchyInput): {
  accountLayer: AccountLayer
  billingOrigin: BillingOrigin
} {
  const rawRole = typeof input.role === 'string' ? input.role : ''
  if (rawRole === 'super_admin' || rawRole === 'platform_admin' || rawRole === 'owner') {
    return { accountLayer: 'platform_admin', billingOrigin: 'platform' }
  }
  // Subaccounts always belong to team_member (note: B2B team_admin accounts created by
  // :8080 super_admin have role='admin' AND parentAccountId=superAdminId, so role must be checked!).
  if (SUBACCOUNT_ROLE_SET.has(rawRole)) {
    return {
      accountLayer: 'team_member',
      billingOrigin: isBillingOrigin(input.billingOrigin) && input.billingOrigin !== 'platform'
        ? input.billingOrigin
        : 'b2b_managed',
    }
  }
  if (
    input.accountLayer === 'personal_user'
    || rawRole === 'personal'
    || input.billingOrigin === 'self_serve'
    || Boolean(input.phoneHash)
    || Boolean(input.phoneMasked)
    || input.workspaceMode === 'personal'
    || Boolean(input.hasPaymentOrder)
  ) {
    return { accountLayer: 'personal_user', billingOrigin: 'self_serve' }
  }
  if (rawRole === 'admin' || input.accountLayer === 'team_admin') {
    return { accountLayer: 'team_admin', billingOrigin: 'b2b_managed' }
  }
  if (input.parentAccountId) {
    return {
      accountLayer: 'team_member',
      billingOrigin: isBillingOrigin(input.billingOrigin) && input.billingOrigin !== 'platform'
        ? input.billingOrigin
        : 'b2b_managed',
    }
  }
  return {
    accountLayer: isAccountLayer(input.accountLayer) ? input.accountLayer : 'team_member',
    billingOrigin: isBillingOrigin(input.billingOrigin) ? input.billingOrigin : 'b2b_managed',
  }
}

export function isPersonalUserAccount(account: {
  role?: unknown
  accountLayer?: unknown
  billingOrigin?: unknown
  parentAccountId?: string | null
  phoneMasked?: string | null
  workspaceMode?: string | null
} | null | undefined): boolean {
  if (!account) return false
  return deriveAccountHierarchy(account).accountLayer === 'personal_user'
}

export function isPureB2bAdminAccount(account: {
  role?: unknown
  accountLayer?: unknown
  billingOrigin?: unknown
  parentAccountId?: string | null
  phoneMasked?: string | null
  workspaceMode?: string | null
} | null | undefined): boolean {
  if (!account) return false
  const derived = deriveAccountHierarchy(account)
  return derived.accountLayer === 'team_admin' && derived.billingOrigin === 'b2b_managed'
}

export function isTeamMemberAccount(account: {
  role?: unknown
  accountLayer?: unknown
  billingOrigin?: unknown
  parentAccountId?: string | null
} | null | undefined): boolean {
  if (!account) return false
  return deriveAccountHierarchy(account).accountLayer === 'team_member'
}

export function canPersonalUseStudioWorkspace(account: {
  role?: unknown
  accountLayer?: unknown
  billingOrigin?: unknown
  parentAccountId?: string | null
  phoneMasked?: string | null
  workspaceMode?: string | null
  workspaceSeatLimit?: number | null
} | null | undefined): boolean {
  if (!account || !isPersonalUserAccount(account)) return false
  return account.workspaceMode === 'team' && (account.workspaceSeatLimit ?? 1) > 1
}

export function canAccessTeamWorkspaceManagement(account: {
  role?: unknown
  accountLayer?: unknown
  billingOrigin?: unknown
  parentAccountId?: string | null
  phoneMasked?: string | null
  workspaceMode?: string | null
  workspaceSeatLimit?: number | null
} | null | undefined): boolean {
  if (!account) return false
  return isPureB2bAdminAccount(account) || canPersonalUseStudioWorkspace(account)
}
