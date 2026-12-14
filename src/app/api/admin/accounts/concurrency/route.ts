import { Prisma } from '@prisma/client'
import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { forbidden, isErrorResponse, requireAdminAuth } from '@/lib/api-auth'
import { canAccessTeamWorkspaceManagement, isPersonalUserAccount } from '@/lib/account/hierarchy'
import { isDirectSubaccountOf } from '@/lib/account/management'
import { isSubaccountRole, normalizeAccountRole, SUBACCOUNT_ROLES } from '@/lib/account/permissions'
import { resolveAdminPhone } from '@/lib/auth/personal-signup'
import { prisma } from '@/lib/prisma'
import {
  DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY,
  DEFAULT_IMAGE_WORKFLOW_CONCURRENCY,
  DEFAULT_USER_CONCURRENCY_CAP,
  DEFAULT_VIDEO_WORKFLOW_CONCURRENCY,
  DEFAULT_VOICE_WORKFLOW_CONCURRENCY,
  MAX_WORKFLOW_CONCURRENCY,
  normalizeUserConcurrencyPolicy,
  type UserConcurrencyPolicy,
} from '@/lib/workflow-concurrency'

type AccountConcurrencyType = 'personal' | 'manager' | 'subaccount'

const DELETED_ACCOUNT_STATUS = 'deleted'

const userConcurrencySelect = {
  id: true,
  name: true,
  role: true,
  roleLabel: true,
  accountLayer: true,
  billingOrigin: true,
  status: true,
  parentAccountId: true,
  workspaceOwnerId: true,
  phoneHash: true,
  phoneMasked: true,
  phoneEncrypted: true,
  createdAt: true,
  workspaceTeamProfile: {
    select: {
      mode: true,
      seatLimit: true,
    },
  },
  preferences: {
    select: {
      analysisConcurrency: true,
      imageConcurrency: true,
      videoConcurrency: true,
      voiceConcurrency: true,
      concurrencyCap: true,
    },
  },
} satisfies Prisma.UserSelect

type UserConcurrencyRow = Prisma.UserGetPayload<{
  select: typeof userConcurrencySelect
}>

function classifyAccountType(user: UserConcurrencyRow): AccountConcurrencyType {
  const role = normalizeAccountRole(user.role)
  if (isSubaccountRole(role)) return 'subaccount'
  if (
    isPersonalUserAccount({
      role,
      accountLayer: user.accountLayer,
      billingOrigin: user.billingOrigin,
      parentAccountId: user.parentAccountId,
      phoneMasked: user.phoneMasked,
      workspaceMode: user.workspaceTeamProfile?.mode,
    })
    || Boolean(user.phoneHash)
  ) {
    return 'personal'
  }
  return 'manager'
}

function isCustomPolicy(policy: UserConcurrencyPolicy): boolean {
  return (
    policy.cap !== DEFAULT_USER_CONCURRENCY_CAP
    || policy.analysis !== DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY
    || policy.image !== DEFAULT_IMAGE_WORKFLOW_CONCURRENCY
    || policy.video !== DEFAULT_VIDEO_WORKFLOW_CONCURRENCY
    || policy.voice !== DEFAULT_VOICE_WORKFLOW_CONCURRENCY
  )
}

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const operatorId = authResult.session.user.actorId || authResult.session.user.id
  const operatorRole = normalizeAccountRole(authResult.session.user.role)
  const isSuperAdmin = operatorRole === 'super_admin'

  if (!isSuperAdmin && !canAccessTeamWorkspaceManagement(authResult.session.user)) {
    return forbidden('仅平台管理员或团队管理账号可查看并发配额配置。')
  }

  const { searchParams } = request.nextUrl
  const q = (searchParams.get('q') || '').trim().toLowerCase()
  const accountTypeParam = (searchParams.get('accountType') || 'all').trim().toLowerCase()
  const managerIdFilter = (searchParams.get('managerId') || '').trim()

  const where: Prisma.UserWhereInput = isSuperAdmin
    ? {
        status: { not: DELETED_ACCOUNT_STATUS },
        role: { notIn: ['super_admin', 'platform_admin', 'owner'] },
      }
    : {
        status: { not: DELETED_ACCOUNT_STATUS },
        OR: [
          { id: operatorId },
          {
            AND: [
              { role: { in: [...SUBACCOUNT_ROLES] } },
              {
                OR: [
                  { parentAccountId: operatorId },
                  { workspaceOwnerId: operatorId },
                ],
              },
            ],
          },
        ],
      }

  const rows = await prisma.user.findMany({
    where,
    select: userConcurrencySelect,
    orderBy: { createdAt: 'desc' },
  })

  const scopedRows = rows.filter((row) => {
    if (row.status === DELETED_ACCOUNT_STATUS) return false
    const role = normalizeAccountRole(row.role)
    if (role === 'super_admin') return false
    if (isSuperAdmin) return true
    if (row.id === operatorId) return true
    return isSubaccountRole(role) && isDirectSubaccountOf(row, operatorId)
  })

  const managerNameById = new Map<string, string>()
  for (const row of scopedRows) {
    managerNameById.set(row.id, row.name)
  }

  const missingManagerIds = Array.from(new Set(
    scopedRows
      .filter((row) => isSubaccountRole(normalizeAccountRole(row.role)))
      .map((row) => row.parentAccountId || row.workspaceOwnerId || '')
      .filter((id) => Boolean(id) && !managerNameById.has(id)),
  ))

  if (missingManagerIds.length > 0) {
    const missingManagers = await prisma.user.findMany({
      where: { id: { in: missingManagerIds } },
      select: { id: true, name: true },
    })
    for (const manager of missingManagers) {
      managerNameById.set(manager.id, manager.name)
    }
  }

  const allItems = scopedRows.map((row) => {
    const role = normalizeAccountRole(row.role)
    const accountType = classifyAccountType(row)
    const managerId = accountType === 'subaccount'
      ? (row.parentAccountId || row.workspaceOwnerId || null)
      : null
    const managerName = managerId ? (managerNameById.get(managerId) ?? null) : null
    const concurrency = normalizeUserConcurrencyPolicy(row.preferences)
    const phoneMasked = isSuperAdmin ? resolveAdminPhone(row) : (row.phoneMasked ?? null)
    const canEdit = isSuperAdmin || (accountType === 'subaccount' && isDirectSubaccountOf(row, operatorId))

    return {
      id: row.id,
      username: row.name,
      role,
      roleLabel: row.roleLabel ?? null,
      accountType,
      managerId,
      managerName,
      status: row.status === 'active' ? 'active' : 'disabled',
      phoneMasked,
      canEdit,
      concurrency,
    }
  })

  const filteredItems = allItems.filter((item) => {
    if (
      accountTypeParam === 'personal'
      || accountTypeParam === 'manager'
      || accountTypeParam === 'subaccount'
    ) {
      if (item.accountType !== accountTypeParam) return false
    }
    if (managerIdFilter && item.managerId !== managerIdFilter) {
      return false
    }
    if (q) {
      const haystacks = [
        item.id,
        item.username,
        item.phoneMasked || '',
        item.managerName || '',
        item.roleLabel || '',
      ]
      if (!haystacks.some((value) => value.toLowerCase().includes(q))) {
        return false
      }
    }
    return true
  })

  const summary = {
    total: allItems.length,
    customConfigured: allItems.filter((item) => isCustomPolicy(item.concurrency)).length,
    cappedAt5: allItems.filter((item) => item.concurrency.cap <= 5).length,
    cappedAt10: allItems.filter((item) => item.concurrency.cap === MAX_WORKFLOW_CONCURRENCY).length,
    subaccounts: allItems.filter((item) => item.accountType === 'subaccount').length,
    managers: allItems.filter((item) => item.accountType === 'manager').length,
    personal: allItems.filter((item) => item.accountType === 'personal').length,
  }

  const managerConcurrency = isSuperAdmin
    ? null
    : (allItems.find((item) => item.id === operatorId)?.concurrency ?? null)

  return NextResponse.json(
    {
      success: true,
      operatorRole,
      defaultCap: MAX_WORKFLOW_CONCURRENCY,
      defaultConcurrency: DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY,
      managerConcurrency,
      items: filteredItems,
      summary,
    },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  )
})
