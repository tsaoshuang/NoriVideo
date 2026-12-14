import { randomUUID } from "node:crypto"
import { PrismaAdapter } from "@next-auth/prisma-adapter"
import CredentialsProvider from "next-auth/providers/credentials"
import bcrypt from "bcryptjs"
import { logAuthAction } from './logging/semantic'
import { logWarn } from './logging/core'
import { prisma } from './prisma'
import { effectiveAccountPermissions, isWorkspaceOwnerRole, normalizeAccountRole } from './account/permissions'
import { deriveAccountHierarchy, normalizeOpsScopes } from './account/hierarchy'
import { readAccountContentRestrictions } from './account/content-restrictions'
import { normalizeAccountCredit, normalizeAccountPointCredit } from './account/credits'
import { getGenerationWalletPoints } from './account/generation-wallet'
import {
  authCookieNamespace,
  isRoleAllowedOnSurface,
  resolveAppSurface,
  surfaceLoginError,
} from './app-surface'
import {
  consumeAutoSignInToken,
  hashPhone,
  tryEncryptPhone,
  tryNormalizeChinesePhone,
  verifyAndConsumeSmsCode,
} from './auth/personal-signup'
import { isPersonalAccessUnlocked } from './auth/personal-access-gate'

function serializeIsoDate(value: unknown): string | null {
  if (!value) return null
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString()
  }
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

const authSurface = resolveAppSurface()
const nextAuthUrl = (process.env.NEXTAUTH_URL || '').trim()
const secureCookies = nextAuthUrl.startsWith('https://')
const cookieNamespace = authCookieNamespace(authSurface)
const securePrefix = secureCookies ? '__Secure-' : ''
const hostPrefix = secureCookies ? '__Host-' : ''

if (
  process.env.NODE_ENV === 'production'
  && nextAuthUrl
  && !secureCookies
  && !/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/i.test(nextAuthUrl)
) {
  logWarn('[Auth] Production NEXTAUTH_URL does not start with https://; session cookies will not set the Secure flag', {
    surface: authSurface,
    nextAuthUrlScheme: nextAuthUrl.split(':')[0] || 'unknown',
  })
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const authOptions: any = {
  adapter: PrismaAdapter(prisma),
  // 🔥 允许从任意 Host 访问（解决局域网访问问题）
  trustHost: true,
  // 🔥 根据 URL 协议决定是否使用 Secure Cookie
  // 局域网 HTTP 访问时需要关闭，否则 Cookie 无法设置
  useSecureCookies: secureCookies,
  // The workspace and platform Admin run on different ports of the same host.
  // Cookie names must differ because browser cookies are not scoped by port.
  cookies: {
    sessionToken: {
      name: `${securePrefix}${cookieNamespace}.session-token`,
      options: { httpOnly: true, sameSite: 'lax', path: '/', secure: secureCookies },
    },
    callbackUrl: {
      name: `${securePrefix}${cookieNamespace}.callback-url`,
      options: { sameSite: 'lax', path: '/', secure: secureCookies },
    },
    csrfToken: {
      name: `${hostPrefix}${cookieNamespace}.csrf-token`,
      options: { httpOnly: true, sameSite: 'lax', path: '/', secure: secureCookies },
    },
  },
  providers: [
    CredentialsProvider({
      name: "credentials",
      credentials: {
        username: { label: "Username", type: "text" },
        password: { label: "Password", type: "password" },
        phone: { label: "Phone", type: "text" },
        smsCode: { label: "SMS Code", type: "text" },
        loginType: { label: "Login Type", type: "text" },
        token: { label: "Auto Sign-In Token", type: "text" },
      },
      async authorize(credentials) {
        const loginType = (credentials?.loginType || 'password').trim()

        if (loginType === 'phone_sms' || loginType === 'auto_signin') {
          if (authSurface === 'admin') {
            logAuthAction('LOGIN', 'phone_or_token', { error: 'Rejected on admin surface', loginType })
            throw new Error('ADMIN_SURFACE_FORBIDDEN')
          }

          let user: {
            id: string
            name: string
            role: string
            roleLabel: string | null
            status: string
            passwordChangeRequired: boolean
            projectLeader: boolean
            permissions: unknown
            sessionVersion: number
            workspaceOwnerId: string | null
            parentAccountId: string | null
            phoneEncrypted?: string | null
            coinCredits: number
            pointCredits: number
            balance?: { balance: unknown } | null
            parentAccount?: { id: string; role: string; status: string } | null
          } | null = null
          let verifiedPhoneNumber: string | null = null

          if (loginType === 'phone_sms') {
            const verified = await verifyAndConsumeSmsCode(
              credentials?.phone || '',
              credentials?.smsCode || '',
              'login',
            )
            verifiedPhoneNumber = verified.normalizedPhone
            user = await prisma.user.findUnique({
              where: { phoneHash: verified.phoneHash },
              include: {
                balance: { select: { balance: true } },
                parentAccount: { select: { id: true, role: true, status: true } },
              },
            })
          } else {
            const targetUserId = await consumeAutoSignInToken(credentials?.token || '')
            if (!targetUserId) {
              logAuthAction('LOGIN', 'auto_signin', { error: 'Expired or invalid auto_signin token' })
              return null
            }
            user = await prisma.user.findUnique({
              where: { id: targetUserId },
              include: {
                balance: { select: { balance: true } },
                parentAccount: { select: { id: true, role: true, status: true } },
              },
            })
          }

          if (!user || user.status === 'disabled' || user.status === 'deleted') {
            return null
          }

          const role = normalizeAccountRole(user.role)
          if (role === 'super_admin' || !isRoleAllowedOnSurface(role, authSurface)) {
            logAuthAction('LOGIN', user.name, { error: 'Role forbidden for phone/token login', role, surface: authSurface })
            throw new Error(surfaceLoginError(role))
          }

          const encryptedPhone = !user.phoneEncrypted && verifiedPhoneNumber ? tryEncryptPhone(verifiedPhoneNumber) : null
          await prisma.user.update({
            where: { id: user.id },
            data: {
              lastLoginAt: new Date(),
              ...(encryptedPhone ? { phoneEncrypted: encryptedPhone } : {}),
            },
          })

          logAuthAction('LOGIN', user.name, { userId: user.id, success: true, loginType })
          return {
            id: user.id,
            name: user.name,
            role,
            roleLabel: user.roleLabel,
            status: 'active',
            passwordChangeRequired: user.passwordChangeRequired,
            projectLeader: user.projectLeader,
            permissions: effectiveAccountPermissions(user.role, user.permissions),
            sessionVersion: user.sessionVersion,
            workspaceOwnerId: user.workspaceOwnerId,
            parentAccountId: user.parentAccountId,
            coinCredits: user.coinCredits,
            pointCredits: await getGenerationWalletPoints(user),
          }
        }

        const username = credentials?.username?.trim() || ''
        if (!username || !credentials?.password) {
          logAuthAction('LOGIN', credentials?.username || 'unknown', { error: 'Missing credentials' })
          return null
        }

        // ADM-044: When the login identifier is a Chinese mobile phone number, query phoneHash FIRST
        // so a subaccount named after a victim's phone number can never hijack or lock out phone+password login.
        const normalizedPhone = tryNormalizeChinesePhone(username)
        let user = normalizedPhone
          ? await prisma.user.findUnique({
              where: {
                phoneHash: hashPhone(normalizedPhone),
              },
              include: {
                balance: {
                  select: { balance: true },
                },
                parentAccount: {
                  select: { id: true, role: true, status: true },
                },
              },
            })
          : null

        if (!user) {
          user = await prisma.user.findUnique({
            where: {
              name: username
            },
            include: {
              balance: {
                select: { balance: true },
              },
              parentAccount: {
                select: { id: true, role: true, status: true },
              },
            },
          })
        }

        if (!user || !user.password) {
          logAuthAction('LOGIN', username, { error: 'User not found' })
          return null
        }

        if (user.status === 'disabled' || user.status === 'deleted') {
          logAuthAction('LOGIN', username, { error: 'Account disabled', userId: user.id })
          return null
        }

        const role = normalizeAccountRole(user.role)
        if (!isWorkspaceOwnerRole(role) && user.parentAccount?.status === 'disabled') {
          logAuthAction('LOGIN', username, { error: 'Manager account disabled', userId: user.id })
          return null
        }

        // 验证密码
        const isPasswordValid = await bcrypt.compare(credentials.password, user.password)

        if (!isPasswordValid) {
          logAuthAction('LOGIN', username, { error: 'Invalid password' })
          return null
        }

        if (!isRoleAllowedOnSurface(role, authSurface)) {
          logAuthAction('LOGIN', username, {
            error: 'Account role is not allowed on this application surface',
            userId: user.id,
            role,
            surface: authSurface,
          })
          // The password is valid. Preserve that distinction so the two login
          // pages can guide the account to the correct application surface.
          throw new Error(surfaceLoginError(role))
        }

        const encryptedPhone = !user.phoneEncrypted && normalizedPhone ? tryEncryptPhone(normalizedPhone) : null
        await prisma.user.update({
          where: { id: user.id },
          data: {
            lastLoginAt: new Date(),
            ...(encryptedPhone ? { phoneEncrypted: encryptedPhone } : {}),
          },
        })

        logAuthAction('LOGIN', user.name, { userId: user.id, success: true })

        return {
          id: user.id,
          name: user.name,
          role,
          roleLabel: user.roleLabel,
          status: 'active',
          passwordChangeRequired: user.passwordChangeRequired,
          projectLeader: user.projectLeader,
          permissions: effectiveAccountPermissions(user.role, user.permissions),
          sessionVersion: user.sessionVersion,
          workspaceOwnerId: user.workspaceOwnerId,
          parentAccountId: user.parentAccountId,
          coinCredits: user.coinCredits,
          pointCredits: await getGenerationWalletPoints(user),
        }
      }
    })
  ],
  session: {
    strategy: "jwt"
  },
  pages: {
    signIn: "/auth/signin",
  },
  callbacks: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async redirect({ url, baseUrl }: any) {
      const fallback = typeof baseUrl === 'string' && baseUrl.trim() ? baseUrl.trim() : '/'
      const rawUrl = typeof url === 'string' ? url.trim() : ''
      if (!rawUrl || /[\r\n\0\\]/.test(rawUrl)) return fallback

      let baseOrigin: string | null = null
      try {
        baseOrigin = new URL(fallback).origin
      } catch {
        baseOrigin = null
      }

      if (rawUrl.startsWith('/') && !rawUrl.startsWith('//')) {
        if (!baseOrigin) return rawUrl
        try {
          const resolved = new URL(rawUrl, baseOrigin)
          return resolved.origin === baseOrigin ? resolved.toString() : fallback
        } catch {
          return fallback
        }
      }

      if (!baseOrigin) return fallback
      try {
        const target = new URL(rawUrl)
        return target.origin === baseOrigin ? target.toString() : fallback
      } catch {
        return fallback
      }
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async jwt({ token, user }: any) {
      if (user) {
        token.id = user.id
        token.sessionVersion = user.sessionVersion
        token.loginId = randomUUID()
      }

      const userId = typeof token.id === 'string' ? token.id : ''
      if (!userId) return token

      const account = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          name: true,
          role: true,
          roleLabel: true,
          accountLayer: true,
          billingOrigin: true,
          opsScopes: true,
          status: true,
          permissions: true,
          projectLeader: true,
          sessionVersion: true,
          passwordChangeRequired: true,
          workspaceOwnerId: true,
          parentAccountId: true,
          parentAccount: {
            select: { status: true },
          },
          coinCredits: true,
          balance: {
            select: { balance: true },
          },
          phoneHash: true,
          phoneMasked: true,
          inviteCode: true,
          membershipTier: true,
          accessUnlockedAt: true,
          accessExpiresAt: true,
          accessInviteCode: true,
          inviteIssuerEnabled: true,
          workspaceTeamProfile: {
            select: { mode: true, seatLimit: true, teamSeatsFrozen: true },
          },
        },
      })

      if (!account) {
        token.accountStatus = 'revoked'
        token.permissions = []
        token.contentRestrictions = []
        token.projectLeader = false
        return token
      }

      const tokenVersion = typeof token.sessionVersion === 'number' ? token.sessionVersion : account.sessionVersion
      const versionMatches = tokenVersion === account.sessionVersion
      const role = normalizeAccountRole(account.role)
      const isOwnerRole = isWorkspaceOwnerRole(role)
      const managerDisabled = !isOwnerRole && account.parentAccount?.status === 'disabled'
      const teamProfile = (account as unknown as {
        workspaceTeamProfile?: { mode?: string; seatLimit?: number; teamSeatsFrozen?: boolean } | null
      }).workspaceTeamProfile
      const hasPhoneHash = Boolean((account as unknown as { phoneHash?: string | null }).phoneHash)
      const fallbackMode: 'personal' | 'team' =
        (account.parentAccountId || (!hasPhoneHash && role !== 'personal') || !isOwnerRole || role === 'super_admin')
          ? 'team'
          : 'personal'
      let resolvedMode: 'personal' | 'team' = teamProfile
        ? (teamProfile.mode === 'team' ? 'team' : 'personal')
        : fallbackMode
      let resolvedSeatLimit = teamProfile?.seatLimit ?? (resolvedMode === 'team' ? 10 : 1)
      let resolvedTeamFrozen = Boolean(teamProfile?.teamSeatsFrozen)

      if (!isOwnerRole && account.workspaceOwnerId && typeof (prisma as unknown as { workspaceTeamProfile?: { findUnique?: unknown } }).workspaceTeamProfile?.findUnique === 'function') {
        const ownerProfile = await prisma.workspaceTeamProfile.findUnique({
          where: { userId: account.workspaceOwnerId },
          select: { mode: true, seatLimit: true, teamSeatsFrozen: true },
        }).catch(() => null)
        if (ownerProfile) {
          resolvedMode = ownerProfile.mode === 'team' ? 'team' : 'personal'
          resolvedSeatLimit = ownerProfile.seatLimit
          resolvedTeamFrozen = Boolean(ownerProfile.teamSeatsFrozen)
        }
      }

      const derivedHierarchy = deriveAccountHierarchy({
        role,
        accountLayer: (account as unknown as { accountLayer?: string | null }).accountLayer,
        billingOrigin: (account as unknown as { billingOrigin?: string | null }).billingOrigin,
        parentAccountId: account.parentAccountId,
        phoneHash: (account as unknown as { phoneHash?: string | null }).phoneHash,
        phoneMasked: (account as unknown as { phoneMasked?: string | null }).phoneMasked,
        workspaceMode: resolvedMode,
      })
      const opsScopes = normalizeOpsScopes((account as unknown as { opsScopes?: unknown }).opsScopes)

      token.name = account.name
      token.role = role
      token.roleLabel = account.roleLabel
      token.accountLayer = derivedHierarchy.accountLayer
      token.billingOrigin = derivedHierarchy.billingOrigin
      token.opsScopes = opsScopes
      token.accountStatus = versionMatches
        ? (account.status === 'disabled' || managerDisabled ? 'disabled' : 'active')
        : 'revoked'
      token.projectLeader = !isOwnerRole && account.projectLeader
      token.permissions = effectiveAccountPermissions(account.role, account.permissions, {
        accountLayer: derivedHierarchy.accountLayer,
        billingOrigin: derivedHierarchy.billingOrigin,
        workspaceMode: resolvedMode,
        workspaceSeatLimit: resolvedSeatLimit,
        opsScopes,
      })
      token.contentRestrictions = readAccountContentRestrictions(account.permissions)
      token.passwordChangeRequired = versionMatches && account.passwordChangeRequired
      token.sessionVersion = tokenVersion
      token.workspaceOwnerId = account.workspaceOwnerId
      token.parentAccountId = account.parentAccountId
      token.coinCredits = normalizeAccountCredit(account.coinCredits)
      token.pointCredits = await getGenerationWalletPoints({ ...account, id: userId })
      token.workspaceMode = resolvedMode
      token.workspaceSeatLimit = resolvedSeatLimit
      token.teamSeatsFrozen = resolvedTeamFrozen
      token.membershipTier = (account as unknown as { membershipTier?: string }).membershipTier || 'free'
      token.phoneMasked = (account as unknown as { phoneMasked?: string | null }).phoneMasked || null
      token.inviteCode = (account as unknown as { inviteCode?: string | null }).inviteCode || null
      const accessUnlockedAt = (account as unknown as { accessUnlockedAt?: Date | string | null }).accessUnlockedAt
      const accessExpiresAt = (account as unknown as { accessExpiresAt?: Date | string | null }).accessExpiresAt
      token.accessUnlocked = isPersonalAccessUnlocked({
        role,
        accountLayer: derivedHierarchy.accountLayer,
        billingOrigin: derivedHierarchy.billingOrigin,
        parentAccountId: account.parentAccountId,
        phoneHash: (account as unknown as { phoneHash?: string | null }).phoneHash,
        phoneMasked: (account as unknown as { phoneMasked?: string | null }).phoneMasked,
        workspaceMode: resolvedMode,
        membershipTier: token.membershipTier,
        accessUnlockedAt,
        accessExpiresAt,
      })
      token.accessUnlockedAt = serializeIsoDate(accessUnlockedAt)
      token.accessExpiresAt = serializeIsoDate(accessExpiresAt)
      token.accessInviteCode = (account as unknown as { accessInviteCode?: string | null }).accessInviteCode || null
      token.inviteIssuerEnabled = Boolean((account as unknown as { inviteIssuerEnabled?: boolean | null }).inviteIssuerEnabled)
      return token
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async session({ session, token }: any) {
      if (token && session.user) {
        session.user.id = token.id as string
        session.user.name = typeof token.name === 'string' ? token.name : session.user.name
        session.user.role = normalizeAccountRole(token.role)
        session.user.roleLabel = typeof token.roleLabel === 'string' ? token.roleLabel : null
        session.user.accountLayer = token.accountLayer
        session.user.billingOrigin = token.billingOrigin
        session.user.opsScopes = normalizeOpsScopes(token.opsScopes)
        session.user.status = token.accountStatus || 'active'
        session.user.passwordChangeRequired = token.passwordChangeRequired === true
        session.user.projectLeader = token.projectLeader === true
        session.user.permissions = Array.isArray(token.permissions) ? token.permissions : []
        session.user.contentRestrictions = Array.isArray(token.contentRestrictions) ? token.contentRestrictions : []
        session.user.sessionVersion = typeof token.sessionVersion === 'number' ? token.sessionVersion : 0
        session.user.workspaceOwnerId = typeof token.workspaceOwnerId === 'string' ? token.workspaceOwnerId : null
        session.user.parentAccountId = typeof token.parentAccountId === 'string' ? token.parentAccountId : null
        session.user.coinCredits = normalizeAccountCredit(token.coinCredits)
        session.user.pointCredits = normalizeAccountPointCredit(token.pointCredits)
        session.user.workspaceMode = token.workspaceMode === 'personal' ? 'personal' : 'team'
        session.user.workspaceSeatLimit = typeof token.workspaceSeatLimit === 'number' ? token.workspaceSeatLimit : 10
        session.user.teamSeatsFrozen = token.teamSeatsFrozen === true
        const membershipTier = typeof token.membershipTier === 'string' ? token.membershipTier : 'free'
        const accessExpiresAt = typeof token.accessExpiresAt === 'string' ? token.accessExpiresAt : null
        let accessUnlocked = token.accessUnlocked !== false
        if (
          accessUnlocked
          && token.accountLayer === 'personal_user'
          && (membershipTier.trim().toLowerCase() || 'free') === 'free'
          && accessExpiresAt
        ) {
          const expMs = Date.parse(accessExpiresAt)
          if (!Number.isFinite(expMs) || expMs <= Date.now()) {
            accessUnlocked = false
          }
        }
        session.user.membershipTier = membershipTier
        session.user.phoneMasked = typeof token.phoneMasked === 'string' ? token.phoneMasked : null
        session.user.inviteCode = typeof token.inviteCode === 'string' ? token.inviteCode : null
        session.user.accessUnlocked = accessUnlocked
        session.user.accessExpiresAt = accessExpiresAt
        session.user.accessInviteCode = typeof token.accessInviteCode === 'string' ? token.accessInviteCode : null
        session.user.inviteIssuerEnabled = token.inviteIssuerEnabled === true
        session.user.loginId = typeof token.loginId === 'string' ? token.loginId : null
      }
      return session
    }
  }
}
