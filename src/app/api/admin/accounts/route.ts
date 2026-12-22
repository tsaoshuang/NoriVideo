import { parseControls, setControls } from '@/lib/account/member-controls'
import { readTeamPolicy, teamRemarkOf } from '@/lib/account/team-policy'
import { cnyToPoints } from '@/lib/billing/credit-policy'
import { grantCreditBucketInTx } from '@/lib/billing/credit-buckets'
import { Prisma } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { forbidden, isErrorResponse, requireAdminAuth } from '@/lib/api-auth'
import { canAccessTeamWorkspaceManagement } from '@/lib/account/hierarchy'
import { requireTeamWorkspaceMode } from '@/lib/workspace/team-mode-guard'
import { prisma } from '@/lib/prisma'
import { logInfo } from '@/lib/logging/core'
import {
  effectiveAccountPermissions,
  isSubaccountRole,
  normalizeAccountRole,
  type AccountRole,
} from '@/lib/account/permissions'
import {
  isDirectSubaccountOf,
  managedAccountSelect,
  serializeManagedAccount,
  type ManagedAccountRecord,
} from '@/lib/account/management'
import {
  addModelUsage,
  buildModelUsageByAccount,
  emptyModelUsageSummary,
  mergeModelUsageSummaries,
  normalizeModelUsageType,
  type ModelUsageSummary,
} from '@/lib/platform-services/model-type-usage'
import { isInternalUsageCostRecord } from '@/lib/workspace/internal-record-visibility'
import { toMoneyNumber } from '@/lib/billing/money'
import {
  getDailyUsageSnapshotMap,
  isValidDailyPointLimitInput,
  normalizeDailyPointLimit,
  serializeDailyUsage,
  type DailyUsagePayload,
} from '@/lib/billing/daily-limit'
import { parsePointMode } from '@/lib/billing/point-mode'

import { tryNormalizeChinesePhone } from '@/lib/auth/personal-signup'
import { isTeamWorkspaceSubscriptionExpired } from '@/lib/team/invite-codes'

const USERNAME_MAX_LENGTH = 64
const PASSWORD_MIN_LENGTH = 8
const PASSWORD_MAX_LENGTH = 128
const DELETED_ACCOUNT_STATUS = 'deleted'

function readUsername(value: unknown): string {
  const username = typeof value === 'string' ? value.trim() : ''
  if (
    username.length < 2
    || username.length > USERNAME_MAX_LENGTH
    || /[\u0000-\u001f\u007f]/u.test(username)
  ) {
    throw new ApiError('INVALID_PARAMS', { message: '账号长度需为 2–64 个字符，且不能包含控制字符。' })
  }
  if (tryNormalizeChinesePhone(username) !== null) {
    throw new ApiError('INVALID_PARAMS', { message: '账号名称不能使用手机号格式。' })
  }
  return username
}

function readDailyPointLimit(value: unknown): number | null {
  if (!isValidDailyPointLimitInput(value)) {
    throw new ApiError('INVALID_PARAMS', {
      message: '每日上限必须是 0–100000000 的整数积分或 unlimited（0 禁止生成，unlimited 不限量）。',
    })
  }
  return normalizeDailyPointLimit(value)
}

function readPassword(value: unknown): string {
  const password = typeof value === 'string' ? value : ''
  if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
    throw new ApiError('INVALID_PARAMS', { message: '密码长度需为 8–128 个字符。' })
  }
  return password
}

function readRoleLabel(value: unknown): string | null {
  if (value === undefined || value === null) return null
  const roleLabel = typeof value === 'string' ? value.trim() : ''
  if (roleLabel === '') throw new ApiError('INVALID_PARAMS', { message: '历史角色名称格式无效。' })
  if (
    roleLabel.length < 1
    || roleLabel.length > 64
    || /[\u0000-\u001f\u007f]/u.test(roleLabel)
  ) {
    throw new ApiError('INVALID_PARAMS', { message: '角色名称需为 1–64 个字符，且不能包含控制字符。' })
  }
  return roleLabel as string | null
}

function readAccountType(body: Record<string, unknown>): 'manager' | 'subaccount' {
  if (body.accountType === undefined) return body.role === 'admin' ? 'manager' : 'subaccount'
  if (body.accountType !== 'manager' && body.accountType !== 'subaccount') {
    throw new ApiError('INVALID_PARAMS', { message: '账号类型只能是管理账号或角色子账号。' })
  }
  return body.accountType
}

function sortManagers(accounts: ManagedAccountRecord[], actorId: string) {
  return [...accounts].sort((left, right) => {
    if (left.id === actorId) return -1
    if (right.id === actorId) return 1
    return left.createdAt.getTime() - right.createdAt.getTime()
  })
}

function addUsage(
  usage: Map<string, { projects: number; assets: number }>,
  records: Array<{ userId: string }>,
  field: 'projects' | 'assets',
) {
  for (const record of records) {
    const current = usage.get(record.userId) || { projects: 0, assets: 0 }
    current[field] += 1
    usage.set(record.userId, current)
  }
}

export const GET = apiHandler(async () => {
  const authResult = await requireAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const actorId = authResult.session.user.actorId || authResult.session.user.id
  const operatorRole = normalizeAccountRole(authResult.session.user.role)
  if (operatorRole !== 'super_admin' && !canAccessTeamWorkspaceManagement(authResult.session.user)) {
    return forbidden('仅管理账号或已开通 Studio 工作室的账号可访问团队成员管理。')
  }
  const managers = sortManagers(
    await prisma.user.findMany({
      where: operatorRole === 'super_admin'
        ? {
            role: 'admin',
            accountLayer: 'team_admin',
            billingOrigin: 'b2b_managed',
            status: { not: DELETED_ACCOUNT_STATUS },
            OR: [
              { workspaceTeamProfile: { is: { mode: 'team' } } },
              { AND: [{ parentAccountId: actorId }, { phoneHash: null }] },
            ],
          }
        : { id: actorId, status: { not: DELETED_ACCOUNT_STATUS } },
      select: { ...managedAccountSelect, ...(operatorRole === 'super_admin' ? { workspaceTeamProfile: { select: { settings: true, seatLimit: true, mode: true } } } : {}) },
    }),
    actorId,
  )
  const managerIds = managers.map((manager) => manager.id)
  const recharges = operatorRole === 'super_admin' && managerIds.length ? await prisma.balanceTransaction.groupBy({
    by: ['userId'], where: { userId: { in: managerIds }, type: 'recharge', amount: { gt: 0 } }, _sum: { amount: true },
  }) : []
  const rechargePoints = new Map(recharges.map(row => [row.userId, cnyToPoints(toMoneyNumber(row._sum.amount))]))

  const accounts = await prisma.user.findMany({
    where: {
      OR: [
        { id: { in: managerIds } },
        { parentAccountId: { in: managerIds } },
        { workspaceOwnerId: { in: managerIds } },
      ],
    },
    select: managedAccountSelect,
    orderBy: { createdAt: 'asc' },
  })
  const accountIds = Array.from(new Set([...managerIds, ...accounts.map((account) => account.id)]))
  const hasUsageGroupBy = typeof (prisma.usageCost as { groupBy?: unknown }).groupBy === 'function'
  const [projects, characters, locations, voices, groupedCostRows, legacyCostRows] = await Promise.all([
    prisma.project.findMany({ where: { userId: { in: managerIds }, deletedAt: null }, select: { userId: true } }),
    prisma.globalCharacter.findMany({ where: { userId: { in: managerIds } }, select: { userId: true } }),
    prisma.globalLocation.findMany({ where: { userId: { in: managerIds } }, select: { userId: true } }),
    prisma.globalVoice.findMany({ where: { userId: { in: managerIds } }, select: { userId: true } }),
    accountIds.length > 0 && hasUsageGroupBy
      ? prisma.usageCost.groupBy({
          by: ['userId', 'apiType', 'model', 'action'],
          where: { userId: { in: accountIds } },
          _sum: { cost: true },
          _count: { _all: true },
          _max: { createdAt: true },
        })
      : Promise.resolve([]),
    accountIds.length > 0 && !hasUsageGroupBy
      ? prisma.usageCost.findMany({
          where: { userId: { in: accountIds } },
          select: {
            userId: true,
            apiType: true,
            model: true,
            action: true,
            metadata: true,
            cost: true,
            createdAt: true,
          },
        })
      : Promise.resolve([]),
  ])
  const dailyUsageByAccount = await getDailyUsageSnapshotMap(accountIds)
  const dailyUsageFor = (accountId: string): DailyUsagePayload | null => {
    const snapshot = dailyUsageByAccount.get(accountId)
    return snapshot ? serializeDailyUsage(snapshot) : null
  }

  const usageByAccount = hasUsageGroupBy
    ? new Map<string, ModelUsageSummary>()
    : buildModelUsageByAccount(legacyCostRows, new Set(accountIds))
  if (hasUsageGroupBy) {
    for (const row of groupedCostRows) {
      if (isInternalUsageCostRecord({ model: row.model, action: row.action })) continue
      const usageType = normalizeModelUsageType(row.apiType)
      if (!usageType || !row.userId) continue
      const current = usageByAccount.get(row.userId) || emptyModelUsageSummary()
      addModelUsage(current, usageType, {
        calls: row._count._all,
        cost: toMoneyNumber(row._sum.cost),
        lastUsedAt: row._max.createdAt instanceof Date ? row._max.createdAt.toISOString() : null,
      })
      usageByAccount.set(row.userId, current)
    }
  }

  const managerPaidSince = new Date(Date.now() - 90 * 86_400_000)
  const managerPaid90d = new Map<string, number>()
  if (managerIds.length > 0) {
    const rows = await prisma.$queryRaw<Array<{ actorId: string; points: number }>>(Prisma.sql`
      SELECT t.actorId, ROUND(SUM(t.amount) * 100, 4) AS points FROM (
        SELECT CASE WHEN JSON_VALID(bt.billingMeta) THEN JSON_UNQUOTE(JSON_EXTRACT(bt.billingMeta, '$.quotaUserId')) END AS actorId,
          ABS(bt.amount) AS amount
        FROM balance_transactions bt
        WHERE bt.userId IN (${Prisma.join(managerIds)}) AND bt.type = 'consume' AND bt.createdAt >= ${managerPaidSince}
        UNION ALL
        SELECT bt.relatedId AS actorId, ABS(bt.amount) AS amount
        FROM balance_transactions bt
        WHERE bt.userId IN (${Prisma.join(managerIds)}) AND bt.type = 'auto_allocate_out' AND bt.createdAt >= ${managerPaidSince}
      ) t WHERE t.actorId IS NOT NULL GROUP BY t.actorId
    `)
    for (const row of rows) {
      managerPaid90d.set(row.actorId, (managerPaid90d.get(row.actorId) || 0) + (Number(row.points) || 0))
    }
  }

  const usage = new Map(managerIds.map((id) => [id, { projects: 0, assets: 0 }]))
  addUsage(usage, projects, 'projects')
  addUsage(usage, characters, 'assets')
  addUsage(usage, locations, 'assets')
  addUsage(usage, voices, 'assets')

  const workspaces = managers.map((manager) => {
    const usageAccounts = accounts.filter((account) => (
      account.id === manager.id
      || (isSubaccountRole(normalizeAccountRole(account.role)) && isDirectSubaccountOf(account, manager.id))
    ))
    const visibleWorkspaceAccounts = usageAccounts.filter((account) => account.status !== DELETED_ACCOUNT_STATUS)
    const subaccounts = visibleWorkspaceAccounts
      .filter((account) => account.id !== manager.id)
      .map((account) => ({
        ...serializeManagedAccount(account),
        usage: usageByAccount.get(account.id) || emptyModelUsageSummary(),
        managerPaid90dPoints: managerPaid90d.get(account.id) || 0,
        usageToday: dailyUsageFor(account.id),
      }))
    const modelUsage = mergeModelUsageSummaries(
      usageAccounts.map((account) => usageByAccount.get(account.id) || emptyModelUsageSummary()),
    )
    const profile = (manager as ManagedAccountRecord & { workspaceTeamProfile?: { settings: unknown; seatLimit: number; mode: string } | null }).workspaceTeamProfile
    return {
      manager: {
        ...serializeManagedAccount(manager),
        ...(operatorRole === 'super_admin' ? {
          teamRemark: teamRemarkOf(profile?.settings),
          memberLimit: !profile ? Math.max(9, subaccounts.length) : profile.mode === 'team' ? profile.seatLimit - 1 : null,
          rechargePoints: rechargePoints.get(manager.id) ?? 0,
        } : {}),
        usage: usageByAccount.get(manager.id) || emptyModelUsageSummary(),
        usageToday: dailyUsageFor(manager.id),
      },
      subaccountCount: subaccounts.length,
      // 平台 Admin 的接口只返回管理账号和汇总；角色子账号明细仅向所属团队主账号返回。
      subaccounts: operatorRole !== 'super_admin' ? subaccounts : [],
      usage: {
        ...(usage.get(manager.id) || { projects: 0, assets: 0 }),
        ...modelUsage,
      },
    }
  })

  const totalModelUsage = mergeModelUsageSummaries(workspaces.map((workspace) => workspace.usage))

  const platformAccount = operatorRole === 'super_admin' ? await prisma.user.findUnique({ where: { id: actorId }, select: managedAccountSelect }) : null
  return NextResponse.json({
    success: true,
    platformAccount: platformAccount ? serializeManagedAccount(platformAccount) : null,
    currentUserId: actorId,
    currentRole: operatorRole,
    canCreateManagers: operatorRole === 'super_admin',
    workspaces,
    accounts: workspaces.flatMap((workspace) => [workspace.manager, ...workspace.subaccounts]),
    totals: {
      managers: workspaces.filter((workspace) => workspace.manager.role === 'admin').length,
      subaccounts: workspaces.reduce((total, workspace) => total + workspace.subaccountCount, 0),
      projects: projects.length,
      assets: characters.length + locations.length + voices.length,
      calls: totalModelUsage.calls,
      cost: totalModelUsage.cost,
      byType: totalModelUsage.byType,
    },
    usageRange: 'all_time',
  }, { headers: { 'Cache-Control': 'private, no-store, max-age=0', Pragma: 'no-cache' } })
})

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const actorId = authResult.session.user.actorId || authResult.session.user.id
  const operatorRole = normalizeAccountRole(authResult.session.user.role)
  if (operatorRole !== 'super_admin' && !canAccessTeamWorkspaceManagement(authResult.session.user)) {
    return forbidden('仅管理账号或已开通 Studio 工作室的账号可创建子账号。')
  }
  const body = await request.json().catch(() => ({})) as Record<string, unknown>
  const accountType = readAccountType(body)
  const policy = readTeamPolicy(body)
  if (policy && (operatorRole !== 'super_admin' || accountType !== 'manager')) return forbidden('仅平台管理员可设置管理账号的团队信息。')
  const username = readUsername(body.username ?? body.name)
  const password = readPassword(body.password)

  if (operatorRole === 'super_admin' && accountType !== 'manager') {
    return forbidden('平台 Admin 只负责创建管理账号。角色子账号由所属管理账号创建。')
  }
  if (operatorRole !== 'super_admin' && accountType !== 'subaccount') {
    return forbidden('管理账号只能创建自己工作区的角色子账号。')
  }
  if (accountType === 'subaccount') {
    requireTeamWorkspaceMode(authResult.session)
  }

  const managerId = actorId
  const role: AccountRole = accountType === 'manager' ? 'admin' : 'writer'
  const accountLayer = accountType === 'manager' ? 'team_admin' : 'team_member'
  const billingOrigin = accountType === 'manager'
    ? 'b2b_managed'
    : (authResult.session.user.billingOrigin === 'self_serve' ? 'self_serve' : 'b2b_managed')
  const defaults = effectiveAccountPermissions(role, undefined, { accountLayer, billingOrigin })
  const controls = parseControls(body.memberControls, body.projectLeader === true)
  if (body.memberControls !== undefined && (!controls || accountType !== 'subaccount')) {
    throw new ApiError('INVALID_PARAMS', { message: '子账号权限组合无效。' })
  }
  const permissions = controls ? setControls(defaults, controls) : defaults
  const roleLabel = accountType === 'subaccount' ? readRoleLabel(body.roleLabel) : null
  const projectLeader = body.projectLeader === true && accountType === 'subaccount'
  if (body.projectLeader !== undefined && typeof body.projectLeader !== 'boolean') {
    throw new ApiError('INVALID_PARAMS', { message: '项目组长身份必须是布尔值。' })
  }
  const initial = body.initialPoints === undefined ? 0 : body.initialPoints
  if ((body.initialPoints !== undefined || body.sponsored !== undefined) && (operatorRole !== 'super_admin' || accountType !== 'manager')) return forbidden('仅平台管理员可设置初始积分。')
  if (typeof initial !== 'number' || !Number.isSafeInteger(initial) || initial < 0 || initial > 2_000_000_000 || (body.sponsored !== undefined && typeof body.sponsored !== 'boolean') || (initial && body.sponsored)) {
    throw new ApiError('INVALID_PARAMS', { message: '固定积分应为 0–20 亿的整数，不能同时开启无限积分。' })
  }
  const dailyPointLimit = readDailyPointLimit(body.dailyPointLimit)
  if (accountType === 'manager' && body.pointMode !== undefined) {
    throw new ApiError('INVALID_PARAMS', { message: '积分方式仅适用于子账号。' })
  }
  const pointMode = body.pointMode === undefined ? 'allocated' : parsePointMode(body.pointMode)
  if (!pointMode) {
    throw new ApiError('INVALID_PARAMS', { message: '无效的积分方式。' })
  }
  if (accountType === 'subaccount') {
    const requestedManagerId = typeof body.managerId === 'string' ? body.managerId.trim() : ''
    if (requestedManagerId && requestedManagerId !== actorId) {
      return forbidden('管理账号只能在自己的工作区创建子账号。')
    }
  }

  const passwordHash = await bcrypt.hash(password, 12)
  try {
    const account = await prisma.$transaction(async (tx) => {
      if (accountType === 'subaccount' && typeof tx.$queryRaw === 'function') {
        const lockedProfiles = await tx.$queryRaw<Array<{
          id: string
          mode: string
          seatLimit: number
          teamSeatsFrozen: number | boolean
        }>>(Prisma.sql`
          SELECT id, mode, seatLimit, teamSeatsFrozen
          FROM workspace_team_profiles
          WHERE userId = ${managerId}
          FOR UPDATE
        `)
        const profile = lockedProfiles[0]
        if (profile) {
          if (profile.mode !== 'team') {
            throw new ApiError('FORBIDDEN', {
              code: 'TEAM_MODE_REQUIRED',
              message: '该功能仅支持团队版，请升级 Studio 团队版解锁多人协作。',
            })
          }
          if (Boolean(profile.teamSeatsFrozen)) {
            throw new ApiError('FORBIDDEN', {
              code: 'TEAM_SUBSCRIPTION_EXPIRED',
              message: '团队版订阅已到期，协作席位已冻结，请续费后添加成员。',
            })
          }
          // BILL-059: Also verify live subscription expiry & locking seat count inside transaction
          const ownerRows = await tx.$queryRaw<Array<{
            role: string | null
            accountLayer: string | null
            billingOrigin: string | null
          }>>(Prisma.sql`
            SELECT role, accountLayer, billingOrigin
            FROM user
            WHERE id = ${managerId}
            FOR UPDATE
          `)
          const subRows = await tx.$queryRaw<Array<{
            status: string
            currentPeriodEnd: Date | string
          }>>(Prisma.sql`
            SELECT status, currentPeriodEnd
            FROM membership_subscriptions
            WHERE workspaceOwnerId = ${managerId}
            FOR UPDATE
          `)
          if (ownerRows[0] && isTeamWorkspaceSubscriptionExpired({
            ...ownerRows[0],
            membershipSubscription: subRows[0]
              ? { status: subRows[0].status, currentPeriodEnd: new Date(subRows[0].currentPeriodEnd) }
              : null,
          })) {
            throw new ApiError('FORBIDDEN', {
              code: 'TEAM_SUBSCRIPTION_EXPIRED',
              message: '团队版订阅已到期，协作席位已冻结，请续费后添加成员。',
            })
          }
          const seatLimit = Math.max(1, Number(profile.seatLimit || 1))
          const countRows = await tx.$queryRaw<Array<{ cnt: bigint | number }>>(Prisma.sql`
            SELECT COUNT(*) AS cnt
            FROM user
            WHERE workspaceOwnerId = ${managerId}
              AND id <> ${managerId}
              AND status <> ${DELETED_ACCOUNT_STATUS}
            FOR UPDATE
          `)
          const activeSubCount = Number(countRows[0]?.cnt || 0)
          // Owner occupies 1 seat, so activeSubCount + 1 (owner) + 1 (new member) must be <= seatLimit.
          if (activeSubCount + 2 > seatLimit) {
            throw new ApiError('CONFLICT', {
              code: 'TEAM_SEAT_LIMIT_REACHED',
              message: `当前团队席位已满（上限 ${seatLimit} 人，含主账号），请先清理闲置成员或扩容席位。`,
            })
          }
        }
      }

      const created = await tx.user.create({
        data: {
          name: username,
          password: passwordHash,
          role,
          accountLayer,
          billingOrigin,
          projectLeader,
          roleLabel,
          status: 'active',
          passwordChangeRequired: true,
          permissions,
          workspaceOwnerId: accountType === 'manager' ? null : managerId,
          parentAccountId: accountType === 'manager' ? actorId : managerId,
          coinCredits: 0,
          dailyPointLimit,
          pointMode: accountType === 'subaccount' ? pointMode : body.sponsored ? 'sponsored' : 'allocated',
        },
        select: managedAccountSelect,
      })
      const wallet = await tx.userBalance.create({
        data: {
          userId: created.id,
          balance: 0,
          frozenAmount: 0,
          totalSpent: 0,
        },
      })
      const initialGrant = initial
        ? await grantCreditBucketInTx(tx, {
            userId: created.id,
            sourceType: 'admin_grant',
            sourceId: actorId,
            points: initial,
            expiresAt: null,
            refundable: false,
            reclaimable: false,
            operatorId: actorId,
            idempotencyKey: `initial:${created.id}`,
            description: '创建管理账号时分配固定积分',
          })
        : null
      if (accountType === 'manager') {
        await tx.workspaceTeamProfile.create({
          data: {
            userId: created.id,
            mode: 'team',
            displayName: created.name || username,
            seatLimit: policy?.seatLimit ?? 10,
            ...(policy?.remark ? { settings: { platformTeamRemark: policy.remark } } : {}),
          },
        })
      }
      return initial
        ? { ...created, balance: { balance: new Prisma.Decimal((initialGrant?.balanceAfter ?? toMoneyNumber(wallet.balance)).toFixed(6)) } }
        : created
    })

    logInfo('[AccountAdmin] 账号已创建', {
      operatorUserId: actorId,
      targetUserId: account.id,
      accountType,
      managerId: accountType === 'manager' ? account.id : managerId,
      role,
      projectLeader,
      permissions,
      dailyPointLimit,
      pointMode: accountType === 'subaccount' ? pointMode : null,
    })

    return NextResponse.json({ success: true, account: serializeManagedAccount(account) }, { status: 201 })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ApiError('CONFLICT', { message: '该账号已存在。' })
    }
    throw error
  }
})
