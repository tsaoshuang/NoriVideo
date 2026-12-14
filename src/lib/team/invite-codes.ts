import { randomInt } from 'node:crypto'
import { Prisma } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { ApiError } from '@/lib/api-errors'
import { effectiveAccountPermissions } from '@/lib/account/permissions'
import { isValidDailyPointLimitInput, normalizeDailyPointLimit } from '@/lib/billing/daily-limit'
import { DEFAULT_POINT_MODE, parsePointMode, type PointMode } from '@/lib/billing/point-mode'
import { prisma } from '@/lib/prisma'

/**
 * Physically isolated Team Seat Invite Code domain (`T` + 7 Base32 chars).
 * Strictly isolated from referral/distribution attribution and commission logic.
 */
const TEAM_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
const TEAM_CODE_RE = /^T[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{7}$/
const DELETED_ACCOUNT_STATUS = 'deleted'
const USERNAME_MAX_LENGTH = 64
const PASSWORD_MIN_LENGTH = 8
const PASSWORD_MAX_LENGTH = 128

export function generateTeamInviteCode(): string {
  let code = 'T'
  for (let i = 0; i < 7; i += 1) {
    code += TEAM_CODE_ALPHABET[randomInt(0, TEAM_CODE_ALPHABET.length)]
  }
  return code
}

export function normalizeTeamInviteCode(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const compact = raw.trim().toUpperCase().replace(/[\s-]+/g, '')
  return TEAM_CODE_RE.test(compact) ? compact : ''
}

import { tryNormalizeChinesePhone } from '@/lib/auth/personal-signup'

export function isTeamWorkspaceSubscriptionExpired(
  owner: {
    role?: string | null
    accountLayer?: string | null
    billingOrigin?: string | null
    membershipSubscription?: { status: string; currentPeriodEnd: Date } | null
  } | null | undefined,
  now = new Date(),
): boolean {
  if (!owner) return false
  const isSelfServe = owner.billingOrigin === 'self_serve'
    || owner.accountLayer === 'personal_user'
    || owner.role === 'personal'
  if (!isSelfServe) return false
  const sub = owner.membershipSubscription
  if (!sub) return true
  return sub.status !== 'active' || sub.currentPeriodEnd.getTime() <= now.getTime()
}

export function formatTeamInviteCode(code: string): string {
  const normalized = normalizeTeamInviteCode(code)
  if (!normalized) return code
  return `${normalized.slice(0, 1)}-${normalized.slice(1, 5)}-${normalized.slice(5)}`
}

export interface CreateTeamInviteCodeInput {
  workspaceOwnerId: string
  createdByUserId: string
  label?: string | null
  maxUses?: number
  expiresInDays?: number | null
  defaultPointMode?: string | null
  defaultDailyLimit?: unknown
}

export async function createTeamInviteCode(input: CreateTeamInviteCodeInput) {
  const [profile, owner] = await Promise.all([
    prisma.workspaceTeamProfile.findUnique({
      where: { userId: input.workspaceOwnerId },
      select: { mode: true, seatLimit: true, teamSeatsFrozen: true, displayName: true },
    }),
    typeof prisma.user?.findUnique === 'function'
      ? prisma.user.findUnique({
          where: { id: input.workspaceOwnerId },
          select: {
            role: true,
            accountLayer: true,
            billingOrigin: true,
            membershipSubscription: { select: { status: true, currentPeriodEnd: true } },
          },
        })
      : Promise.resolve(null),
  ])
  if (!profile || profile.mode !== 'team') {
    throw new ApiError('FORBIDDEN', {
      code: 'TEAM_MODE_REQUIRED',
      message: '当前空间未开通团队协作模式，请升级 Studio 团队版后再邀请成员。',
    })
  }
  if (profile.teamSeatsFrozen || isTeamWorkspaceSubscriptionExpired(owner)) {
    throw new ApiError('FORBIDDEN', {
      code: 'TEAM_SUBSCRIPTION_EXPIRED',
      message: '团队订阅已到期，协作席位已冻结，请续费后再生成邀请码。',
    })
  }

  const maxUses = Math.max(1, Math.min(50, Math.floor(Number(input.maxUses ?? 5) || 5)))
  const expiresInDays = input.expiresInDays === null || input.expiresInDays === undefined
    ? 7
    : Math.max(1, Math.min(90, Math.floor(Number(input.expiresInDays) || 7)))
  const expiresAt = new Date(Date.now() + expiresInDays * 86_400_000)

  const parsedMode: PointMode = input.defaultPointMode
    ? (parsePointMode(input.defaultPointMode) || DEFAULT_POINT_MODE)
    : DEFAULT_POINT_MODE

  if (input.defaultDailyLimit !== undefined && !isValidDailyPointLimitInput(input.defaultDailyLimit)) {
    throw new ApiError('INVALID_PARAMS', { message: '默认每日上限格式无效。' })
  }
  const defaultDailyLimit = input.defaultDailyLimit === undefined
    ? null
    : normalizeDailyPointLimit(input.defaultDailyLimit)

  const label = typeof input.label === 'string' && input.label.trim()
    ? input.label.trim().slice(0, 64)
    : '团队成员邀请码'

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const code = generateTeamInviteCode()
    const existing = await prisma.teamInviteCode.findUnique({
      where: { code },
      select: { id: true },
    })
    if (existing) continue

    const created = await prisma.teamInviteCode.create({
      data: {
        code,
        workspaceOwnerId: input.workspaceOwnerId,
        createdByUserId: input.createdByUserId,
        role: 'writer',
        roleLabel: label,
        maxUses,
        usedCount: 0,
        expiresAt,
        pointMode: parsedMode,
        dailyPointLimit: defaultDailyLimit,
        status: 'active',
      },
    })
    return {
      ...created,
      label: created.roleLabel || '团队成员邀请码',
      defaultPointMode: created.pointMode,
      displayCode: formatTeamInviteCode(created.code),
    }
  }

  throw new ApiError('INTERNAL_ERROR', { message: '生成团队邀请码失败，请重试。' })
}

export async function listTeamInviteCodes(workspaceOwnerId: string) {
  const [profile, activeSubCount, codes] = await Promise.all([
    prisma.workspaceTeamProfile.findUnique({
      where: { userId: workspaceOwnerId },
      select: { displayName: true, mode: true, seatLimit: true, teamSeatsFrozen: true },
    }),
    prisma.user.count({
      where: {
        workspaceOwnerId,
        id: { not: workspaceOwnerId },
        status: { not: DELETED_ACCOUNT_STATUS },
      },
    }),
    prisma.teamInviteCode.findMany({
      where: { workspaceOwnerId },
      orderBy: [{ createdAt: 'desc' }],
      take: 50,
    }),
  ])

  const seatLimit = Math.max(1, Number(profile?.seatLimit ?? 1))
  const usedSeats = 1 + activeSubCount
  const remainingSeats = Math.max(0, seatLimit - usedSeats)

  return {
    teamName: profile?.displayName || '我的团队',
    seatLimit,
    usedSeats,
    remainingSeats,
    teamSeatsFrozen: Boolean(profile?.teamSeatsFrozen),
    codes: codes.map((c) => ({
      ...c,
      label: c.roleLabel || '团队成员邀请码',
      defaultPointMode: c.pointMode,
      displayCode: formatTeamInviteCode(c.code),
      expired: Boolean(c.expiresAt && c.expiresAt.getTime() <= Date.now()),
    })),
  }
}

export async function revokeTeamInviteCode(workspaceOwnerId: string, inviteCodeId: string) {
  const existing = await prisma.teamInviteCode.findFirst({
    where: { id: inviteCodeId, workspaceOwnerId },
  })
  if (!existing) {
    throw new ApiError('NOT_FOUND', { message: '团队邀请码不存在或无权操作。' })
  }
  return await prisma.teamInviteCode.update({
    where: { id: existing.id },
    data: { status: 'revoked' },
  })
}

export async function previewTeamInviteCode(rawCode: string, now = new Date()) {
  const code = normalizeTeamInviteCode(rawCode)
  if (!code) {
    return { valid: false as const, code: '', reason: '团队邀请码格式无效（应为 T 开头的 8 位编码）。' }
  }

  const invite = await prisma.teamInviteCode.findUnique({ where: { code } })
  if (!invite) {
    return { valid: false as const, code, reason: '该团队邀请码不存在或已被撤销。' }
  }
  if (invite.status !== 'active') {
    return { valid: false as const, code, reason: '该团队邀请码已停用或名额已用完。' }
  }
  if (invite.expiresAt && invite.expiresAt.getTime() <= now.getTime()) {
    return { valid: false as const, code, reason: '该团队邀请码已过期，请联系团队管理员重新生成。' }
  }
  if (invite.usedCount >= invite.maxUses) {
    return { valid: false as const, code, reason: '该团队邀请码已达可用次数上限。' }
  }

  const [profile, owner, activeSubCount] = await Promise.all([
    prisma.workspaceTeamProfile.findUnique({
      where: { userId: invite.workspaceOwnerId },
      select: { displayName: true, mode: true, seatLimit: true, teamSeatsFrozen: true },
    }),
    typeof prisma.user?.findUnique === 'function'
      ? prisma.user.findUnique({
          where: { id: invite.workspaceOwnerId },
          select: {
            role: true,
            accountLayer: true,
            billingOrigin: true,
            membershipSubscription: { select: { status: true, currentPeriodEnd: true } },
          },
        })
      : Promise.resolve(null),
    prisma.user.count({
      where: {
        workspaceOwnerId: invite.workspaceOwnerId,
        id: { not: invite.workspaceOwnerId },
        status: { not: DELETED_ACCOUNT_STATUS },
      },
    }),
  ])

  if (!profile || profile.mode !== 'team') {
    return { valid: false as const, code, reason: '该团队当前未开启成员协作模式。' }
  }
  if (profile.teamSeatsFrozen || isTeamWorkspaceSubscriptionExpired(owner, now)) {
    return { valid: false as const, code, reason: '该团队订阅已到期，协作席位已冻结。' }
  }
  const seatLimit = Math.max(1, Number(profile.seatLimit || 1))
  const remainingSeats = Math.max(0, seatLimit - 1 - activeSubCount)
  if (remainingSeats <= 0) {
    return { valid: false as const, code, reason: `该团队席位已满（上限 ${seatLimit} 人），请联系管理员扩容。` }
  }

  return {
    valid: true as const,
    code: invite.code,
    displayCode: formatTeamInviteCode(invite.code),
    label: invite.roleLabel || '团队成员邀请码',
    teamName: profile.displayName || '团队工作区',
    seatLimit,
    remainingSeats,
    remainingUses: Math.max(0, invite.maxUses - invite.usedCount),
    expiresAt: invite.expiresAt?.toISOString() || null,
  }
}

export interface AcceptTeamInviteCodeInput {
  rawCode: string
  username: string
  password: string
}

export async function acceptTeamInviteCode(input: AcceptTeamInviteCodeInput, now = new Date()) {
  const code = normalizeTeamInviteCode(input.rawCode)
  if (!code) {
    throw new ApiError('INVALID_PARAMS', { message: '请输入有效的 T 开头团队邀请码。' })
  }

  const username = typeof input.username === 'string' ? input.username.trim() : ''
  if (
    username.length < 2
    || username.length > USERNAME_MAX_LENGTH
    || /[\u0000-\u001f\u007f]/u.test(username)
  ) {
    throw new ApiError('INVALID_PARAMS', { message: '账号长度需为 2–64 个字符，且不能包含控制字符。' })
  }
  if (tryNormalizeChinesePhone(username) !== null) {
    throw new ApiError('INVALID_PARAMS', { message: '登录账号不能使用手机号格式。' })
  }

  const password = typeof input.password === 'string' ? input.password : ''
  if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
    throw new ApiError('INVALID_PARAMS', { message: '密码长度需为 8–128 个字符。' })
  }

  // ADM-020: Validate invite code availability BEFORE expensive bcrypt(12) hashing
  if (typeof prisma.teamInviteCode?.findUnique === 'function') {
    const precheck = await prisma.teamInviteCode.findUnique({
      where: { code },
      select: { status: true, expiresAt: true, usedCount: true, maxUses: true },
    })
    if (!precheck || precheck.status !== 'active') {
      throw new ApiError('CONFLICT', { code: 'TEAM_INVITE_INVALID', message: '该团队邀请码无效或已停用。' })
    }
    if (precheck.expiresAt && precheck.expiresAt.getTime() <= now.getTime()) {
      throw new ApiError('CONFLICT', { code: 'TEAM_INVITE_EXPIRED', message: '该团队邀请码已过期。' })
    }
    if (precheck.usedCount >= precheck.maxUses) {
      throw new ApiError('CONFLICT', { code: 'TEAM_INVITE_EXHAUSTED', message: '该团队邀请码使用次数已满。' })
    }
  }

  const passwordHash = await bcrypt.hash(password, 12)

  try {
    return await prisma.$transaction(async (tx) => {
      const hasQueryRaw = typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function'
      let invite: {
        id: string
        code: string
        workspaceOwnerId: string
        status: string
        expiresAt: Date | null
        usedCount: number
        maxUses: number
        roleLabel: string | null
        pointMode: string | null
        dailyPointLimit: number | null
      } | null = null

      // BILL-059: Perform locking reads BEFORE any non-locking Prisma query so InnoDB REPEATABLE READ
      // never locks in a stale MVCC snapshot prior to acquiring FOR UPDATE locks.
      if (hasQueryRaw) {
        const inviteRows = await tx.$queryRaw<Array<{
          id: string
          code: string
          workspaceOwnerId: string
          status: string
          expiresAt: Date | string | null
          usedCount: number
          maxUses: number
          roleLabel: string | null
          pointMode: string | null
          dailyPointLimit: number | null
        }>>(Prisma.sql`
          SELECT id, code, workspaceOwnerId, status, expiresAt, usedCount, maxUses, roleLabel, pointMode, dailyPointLimit
          FROM team_invite_codes
          WHERE code = ${code}
          FOR UPDATE
        `)
        const row = inviteRows[0]
        if (row) {
          invite = {
            ...row,
            expiresAt: row.expiresAt ? new Date(row.expiresAt) : null,
            usedCount: Number(row.usedCount || 0),
            maxUses: Number(row.maxUses || 0),
            dailyPointLimit: row.dailyPointLimit == null ? null : Number(row.dailyPointLimit),
          }
        }
      } else {
        invite = await tx.teamInviteCode.findUnique({ where: { code } })
      }

      if (!invite || invite.status !== 'active') {
        throw new ApiError('CONFLICT', { code: 'TEAM_INVITE_INVALID', message: '该团队邀请码无效或已停用。' })
      }
      if (invite.expiresAt && invite.expiresAt.getTime() <= now.getTime()) {
        throw new ApiError('CONFLICT', { code: 'TEAM_INVITE_EXPIRED', message: '该团队邀请码已过期。' })
      }
      if (invite.usedCount >= invite.maxUses) {
        throw new ApiError('CONFLICT', { code: 'TEAM_INVITE_EXHAUSTED', message: '该团队邀请码使用次数已满。' })
      }

      let profile: { displayName: string | null; mode: string; seatLimit: number; teamSeatsFrozen: boolean } | null = null
      let owner: {
        id: string
        status: string
        role?: string | null
        accountLayer?: string | null
        billingOrigin: string | null
        membershipSubscription?: { status: string; currentPeriodEnd: Date } | null
      } | null = null
      let activeSubCount = 0

      if (hasQueryRaw) {
        const profileRows = await tx.$queryRaw<Array<{
          displayName: string | null
          mode: string
          seatLimit: number
          teamSeatsFrozen: number | boolean
        }>>(Prisma.sql`
          SELECT displayName, mode, seatLimit, teamSeatsFrozen
          FROM workspace_team_profiles
          WHERE userId = ${invite.workspaceOwnerId}
          FOR UPDATE
        `)
        if (profileRows[0]) {
          profile = {
            displayName: profileRows[0].displayName,
            mode: profileRows[0].mode,
            seatLimit: Number(profileRows[0].seatLimit || 1),
            teamSeatsFrozen: Boolean(profileRows[0].teamSeatsFrozen),
          }
        }
        const ownerRows = await tx.$queryRaw<Array<{
          id: string
          status: string
          role: string | null
          accountLayer: string | null
          billingOrigin: string | null
        }>>(Prisma.sql`
          SELECT id, status, role, accountLayer, billingOrigin
          FROM user
          WHERE id = ${invite.workspaceOwnerId}
          FOR UPDATE
        `)
        const subRows = await tx.$queryRaw<Array<{
          status: string
          currentPeriodEnd: Date | string
        }>>(Prisma.sql`
          SELECT status, currentPeriodEnd
          FROM membership_subscriptions
          WHERE workspaceOwnerId = ${invite.workspaceOwnerId}
          FOR UPDATE
        `)
        if (ownerRows[0]) {
          owner = {
            ...ownerRows[0],
            membershipSubscription: subRows[0]
              ? { status: subRows[0].status, currentPeriodEnd: new Date(subRows[0].currentPeriodEnd) }
              : null,
          }
        }
        const countRows = await tx.$queryRaw<Array<{ cnt: bigint | number }>>(Prisma.sql`
          SELECT COUNT(*) AS cnt
          FROM user
          WHERE workspaceOwnerId = ${invite.workspaceOwnerId}
            AND id <> ${invite.workspaceOwnerId}
            AND status <> ${DELETED_ACCOUNT_STATUS}
          FOR UPDATE
        `)
        activeSubCount = Number(countRows[0]?.cnt || 0)
      } else {
        const [p, o, cnt] = await Promise.all([
          tx.workspaceTeamProfile.findUnique({
            where: { userId: invite.workspaceOwnerId },
            select: { displayName: true, mode: true, seatLimit: true, teamSeatsFrozen: true },
          }),
          tx.user.findUnique({
            where: { id: invite.workspaceOwnerId },
            select: {
              id: true,
              status: true,
              role: true,
              accountLayer: true,
              billingOrigin: true,
              membershipSubscription: { select: { status: true, currentPeriodEnd: true } },
            },
          }),
          tx.user.count({
            where: {
              workspaceOwnerId: invite.workspaceOwnerId,
              id: { not: invite.workspaceOwnerId },
              status: { not: DELETED_ACCOUNT_STATUS },
            },
          }),
        ])
        profile = p
        owner = o
        activeSubCount = cnt
      }

      if (!owner || owner.status !== 'active') {
        throw new ApiError('FORBIDDEN', { message: '目标团队主账号已停用。' })
      }
      if (!profile || profile.mode !== 'team') {
        throw new ApiError('FORBIDDEN', { code: 'TEAM_MODE_REQUIRED', message: '该团队未开通多人协作模式。' })
      }
      if (profile.teamSeatsFrozen || isTeamWorkspaceSubscriptionExpired(owner, now)) {
        throw new ApiError('FORBIDDEN', { code: 'TEAM_SUBSCRIPTION_EXPIRED', message: '该团队订阅已到期，协作席位已冻结。' })
      }

      const seatLimit = Math.max(1, Number(profile.seatLimit || 1))
      // Owner occupies 1 seat: activeSubCount + 1 (owner) + 1 (new member) must not exceed seatLimit.
      if (activeSubCount + 2 > seatLimit) {
        throw new ApiError('CONFLICT', {
          code: 'TEAM_SEAT_LIMIT_REACHED',
          message: `该团队席位已满（上限 ${seatLimit} 人，含主账号），请联系团队管理员扩容。`,
        })
      }

      const billingOrigin = owner.billingOrigin === 'self_serve' ? 'self_serve' : 'b2b_managed'
      const pointMode = parsePointMode(invite.pointMode) || DEFAULT_POINT_MODE
      const permissions = effectiveAccountPermissions('writer', undefined, {
        accountLayer: 'team_member',
        billingOrigin,
      })

      const createdUser = await tx.user.create({
        data: {
          name: username,
          password: passwordHash,
          role: 'writer',
          roleLabel: invite.roleLabel,
          accountLayer: 'team_member',
          billingOrigin,
          status: 'active',
          passwordChangeRequired: false,
          permissions,
          workspaceOwnerId: invite.workspaceOwnerId,
          parentAccountId: invite.workspaceOwnerId,
          inviteCode: null,
          coinCredits: 0,
          dailyPointLimit: invite.dailyPointLimit,
          pointMode,
        },
        select: {
          id: true,
          name: true,
          role: true,
          accountLayer: true,
          billingOrigin: true,
          workspaceOwnerId: true,
        },
      })

      await tx.userBalance.create({
        data: {
          userId: createdUser.id,
          balance: 0,
          frozenAmount: 0,
          totalSpent: 0,
        },
      })

      const nextUsedCount = invite.usedCount + 1
      await tx.teamInviteCode.update({
        where: { id: invite.id },
        data: {
          usedCount: nextUsedCount,
          ...(nextUsedCount >= invite.maxUses ? { status: 'exhausted' } : {}),
        },
      })

      return {
        user: createdUser,
        teamName: profile.displayName || '团队工作区',
      }
    })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ApiError('CONFLICT', { message: '该登录账号已被使用，请换一个用户名。' })
    }
    throw error
  }
}
