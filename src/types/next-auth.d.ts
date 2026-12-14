import type { DefaultSession } from 'next-auth'
import type { DefaultJWT } from 'next-auth/jwt'
import type { AccountContentRestriction } from '@/lib/account/content-restrictions'
import type { AccountLayer, BillingOrigin, OpsScope } from '@/lib/account/hierarchy'

type NoriAccountRole = 'super_admin' | 'admin' | 'personal' | 'writer' | 'asset' | 'storyboard' | 'reviewer'
type NoriAccountPermission =
  | 'read'
  | 'workCreate'
  | 'projectCreate'
  | 'scriptWrite'
  | 'assetWrite'
  | 'storyboardWrite'
  | 'toolboxUse'
  | 'canvasWrite'
  | 'admin'
  | 'experience_distribution'
  | 'team_manage'
  | 'distribution_ops'

declare module 'next-auth' {
  interface Session {
    user: DefaultSession['user'] & {
      id: string
      role: NoriAccountRole
      roleLabel?: string | null
      accountLayer?: AccountLayer
      billingOrigin?: BillingOrigin
      opsScopes?: OpsScope[]
      status: 'active' | 'disabled' | 'revoked'
      passwordChangeRequired: boolean
      permissions: NoriAccountPermission[]
      contentRestrictions?: AccountContentRestriction[]
      projectLeader: boolean
      sessionVersion: number
      workspaceOwnerId?: string | null
      parentAccountId?: string | null
      coinCredits: number
      pointCredits: number
      workspaceMode?: 'personal' | 'team'
      workspaceSeatLimit?: number
      teamSeatsFrozen?: boolean
      membershipTier?: string
      phoneMasked?: string | null
      inviteCode?: string | null
      accessUnlocked?: boolean
      accessExpiresAt?: string | null
      accessInviteCode?: string | null
      inviteIssuerEnabled?: boolean
      loginId?: string | null
    }
  }

  interface User {
    role?: NoriAccountRole
    roleLabel?: string | null
    accountLayer?: AccountLayer
    billingOrigin?: BillingOrigin
    opsScopes?: OpsScope[]
    status?: 'active' | 'disabled' | 'revoked'
    passwordChangeRequired?: boolean
    permissions?: NoriAccountPermission[]
    projectLeader?: boolean
    sessionVersion?: number
    workspaceOwnerId?: string | null
    parentAccountId?: string | null
    coinCredits?: number
    pointCredits?: number
    workspaceMode?: 'personal' | 'team'
    workspaceSeatLimit?: number
    teamSeatsFrozen?: boolean
    membershipTier?: string
    phoneMasked?: string | null
    inviteCode?: string | null
    accessUnlocked?: boolean
    accessExpiresAt?: string | null
    accessInviteCode?: string | null
    inviteIssuerEnabled?: boolean
  }
}

declare module 'next-auth/jwt' {
  interface JWT extends DefaultJWT {
    id: string
    role?: NoriAccountRole
    roleLabel?: string | null
    accountLayer?: AccountLayer
    billingOrigin?: BillingOrigin
    opsScopes?: OpsScope[]
    accountStatus?: 'active' | 'disabled' | 'revoked'
    passwordChangeRequired?: boolean
    permissions?: NoriAccountPermission[]
    contentRestrictions?: AccountContentRestriction[]
    projectLeader?: boolean
    sessionVersion?: number
    workspaceOwnerId?: string | null
    parentAccountId?: string | null
    coinCredits?: number
    pointCredits?: number
    workspaceMode?: 'personal' | 'team'
    workspaceSeatLimit?: number
    teamSeatsFrozen?: boolean
    membershipTier?: string
    phoneMasked?: string | null
    inviteCode?: string | null
    accessUnlocked?: boolean
    accessUnlockedAt?: string | null
    accessExpiresAt?: string | null
    accessInviteCode?: string | null
    inviteIssuerEnabled?: boolean
    loginId?: string | null
  }
}
