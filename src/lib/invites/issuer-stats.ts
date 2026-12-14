import { prisma } from '@/lib/prisma'
import { ApiError } from '@/lib/api-errors'
import { forbidden, type AuthSession } from '@/lib/api-auth'
import { isTeamMemberAccount } from '@/lib/account/hierarchy'
import { normalizeAccountRole } from '@/lib/account/permissions'
import {
  ensureFixedInviteCodeForIssuer,
  formatFixedInviteCode,
  resolveInvitedStudentAccessStatus,
  resolveTrialDurationHoursInput,
  type FixedInviteCodeView,
  type InvitedStudentAccessStatus,
} from '@/lib/auth/personal-access-gate'
import {
  buildAdminPhoneSearchClauses,
  hashPhone,
  resolveAdminPhone,
  tryEncryptPhone,
  tryNormalizeChinesePhone,
} from '@/lib/auth/personal-signup'
import { roundMoney, toMoneyNumber } from '@/lib/billing/money'
import {
  isInternalBalanceTransactionRecord,
  isInternalUsageCostRecord,
} from '@/lib/workspace/internal-record-visibility'
import type { NextResponse } from 'next/server'

export type StatsRangeKey = 'today' | '7d' | 'month' | 'all'

export interface ResolvedStatsRange {
  key: StatsRangeKey
  startAt: Date | null
  endAt: Date | null
}

const SHANGHAI_OFFSET_MS = 8 * 3600_000

export function resolveStatsRange(
  rangeRaw?: string | null,
  fromRaw?: string | null,
  toRaw?: string | null,
  now = new Date(),
): ResolvedStatsRange {
  if (fromRaw) {
    const start = new Date(fromRaw)
    const end = toRaw ? new Date(toRaw) : now
    if (!Number.isNaN(start.getTime()) && !Number.isNaN(end.getTime())) {
      return { key: 'all', startAt: start, endAt: end }
    }
  }

  const normalized = (rangeRaw || 'month').trim().toLowerCase()
  const shifted = new Date(now.getTime() + SHANGHAI_OFFSET_MS)

  if (normalized === 'today') {
    const startUtcMs = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - SHANGHAI_OFFSET_MS
    return { key: 'today', startAt: new Date(startUtcMs), endAt: now }
  }
  if (normalized === '7d') {
    const startUtcMs = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate() - 6) - SHANGHAI_OFFSET_MS
    return { key: '7d', startAt: new Date(startUtcMs), endAt: now }
  }
  if (normalized === 'all') {
    return { key: 'all', startAt: null, endAt: null }
  }
  const startUtcMs = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), 1) - SHANGHAI_OFFSET_MS
  return { key: 'month', startAt: new Date(startUtcMs), endAt: now }
}

export interface InviteIssuerPrincipal {
  userId: string
  name: string
  phoneMasked: string | null
  inviteIssuerEnabled: boolean
  inviteIssuerQuota: number | null
  inviteIssuerBonusPoints: number
  inviteIssuerGrantedAt: Date | null
  canIssue: boolean
}

/**
 * Authoritative guard for `/api/invites/*` endpoints.
 * - Rejects `super_admin` and `team_member` unconditionally.
 * - Write operations (`requireActiveIssuer: true`) strictly require `user.inviteIssuerEnabled === true`.
 * - Read operations allow revoked issuers who already have historical codes to keep read-only access.
 */
export async function assertInviteIssuerSession(
  session: AuthSession,
  options?: { requireActiveIssuer?: boolean },
): Promise<InviteIssuerPrincipal | NextResponse> {
  const userId = session.user.actorId || session.user.id
  const role = normalizeAccountRole(session.user.role)
  if (role === 'super_admin' || isTeamMemberAccount(session.user)) {
    return forbidden('当前账号类型不支持使用邀请码分发中心。')
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      phoneMasked: true,
      status: true,
      inviteIssuerEnabled: true,
      inviteIssuerQuota: true,
      inviteIssuerBonusPoints: true,
      inviteIssuerGrantedAt: true,
    },
  })

  if (!user || user.status !== 'active') {
    return forbidden('账号状态异常，无权访问邀请码中心。')
  }

  const canIssue = Boolean(user.inviteIssuerEnabled)
  if (options?.requireActiveIssuer) {
    if (!canIssue) {
      return forbidden('当前账号未开通邀请码分发白名单权限，仅支持查看历史记录或联系管理员开白。')
    }
  } else if (!canIssue) {
    const historicalCount = await prisma.platformAccessInviteCode.count({
      where: { issuerUserId: user.id },
    })
    if (historicalCount <= 0) {
      return forbidden('当前账号未开通邀请码分发白名单权限。')
    }
  }

  return {
    userId: user.id,
    name: user.name,
    phoneMasked: user.phoneMasked,
    inviteIssuerEnabled: canIssue,
    inviteIssuerQuota: user.inviteIssuerQuota ?? null,
    inviteIssuerBonusPoints: user.inviteIssuerBonusPoints ?? 0,
    inviteIssuerGrantedAt: user.inviteIssuerGrantedAt ?? null,
    canIssue,
  }
}

export interface InvitedAccountStats {
  userId: string
  nicknameMasked: string
  phoneMasked: string | null
  membershipTier: string
  inviteIssuerEnabled: boolean
  inviteIssuerGrantedAt: string | null
  accessUnlockedAt: string | null
  accessExpiresAt: string | null
  accessStatus: InvitedStudentAccessStatus
  remainingPoints: number
  totalConsumedPoints: number
  totalConsumedCny: number
  periodConsumedPoints: number
  periodConsumedCny: number
  totalPaidCny: number
  paidOrderCount: number
  registeredAt: string
  lastActiveAt: string | null
}

export interface SubAgentStudentRow {
  codeId: string
  redemptionId: string | null
  code: string
  label: string | null
  redeemedAt: string | null
  userId: string
  nicknameMasked: string
  phoneMasked: string | null
  membershipTier: string
  accessUnlockedAt: string | null
  accessExpiresAt: string | null
  accessStatus: InvitedStudentAccessStatus
  isSubAgent: boolean
  remainingPoints: number
  totalConsumedPoints: number
  totalConsumedCny: number
  periodConsumedPoints: number
  periodConsumedCny: number
  totalPaidCny: number
  paidOrderCount: number
  lastActiveAt: string | null
  downstreamUserCount: number
  downstreamConsumedPoints: number
  downstreamConsumedCny: number
}

export interface SubAgentSummary {
  enabled: boolean
  depth: number
  issuedCount: number
  redeemedCount: number
  downstreamUserCount: number
  subAgentCount: number
  downstreamConsumedPoints: number
  downstreamConsumedCny: number
  downstreamPeriodConsumedPoints: number
  downstreamPeriodConsumedCny: number
  downstreamPaidCny: number
  downstreamPaidOrders: number
  downstreamRemainingPoints: number
  teamConsumedPoints: number
  teamConsumedCny: number
  teamPeriodConsumedPoints: number
  teamPeriodConsumedCny: number
  teamPaidCny: number
  teamPaidOrders: number
  teamRemainingPoints: number
}

export interface SubAgentLedgerItem extends SubAgentSummary {
  userId: string
  nicknameMasked: string
  phoneMasked: string | null
  invitedByUserId: string
  invitedByName: string
  inviteCode: string | null
  ownRemainingPoints: number
  ownConsumedPoints: number
  ownConsumedCny: number
  ownPeriodConsumedPoints: number
  ownPeriodConsumedCny: number
  ownPaidCny: number
  ownPaidOrders: number
  lastActiveAt: string | null
  students: SubAgentStudentRow[]
}

/**
 * Zero-N+1 batch aggregation across 4 parallel queries for a page of redeemed accounts.
 * Filters out internal/hidden balance transactions using `isInternalBalanceTransactionRecord`.
 */
export async function aggregateInvitedUsersStats(
  userIds: string[],
  range: ResolvedStatsRange,
  options?: { unmaskedPhoneForAdmin?: boolean },
): Promise<Map<string, InvitedAccountStats>> {
  const uniqueIds = Array.from(new Set(userIds.filter((id) => typeof id === 'string' && id.trim().length > 0)))
  const resultMap = new Map<string, InvitedAccountStats>()
  if (uniqueIds.length === 0) return resultMap

  const unmaskedPhoneForAdmin = Boolean(options?.unmaskedPhoneForAdmin)
  const [users, balances, consumeRows, paidAgg] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: uniqueIds } },
      select: {
        id: true,
        name: true,
        phoneMasked: true,
        ...(unmaskedPhoneForAdmin ? { phoneEncrypted: true } : {}),
        membershipTier: true,
        inviteIssuerEnabled: true,
        inviteIssuerGrantedAt: true,
        accessUnlockedAt: true,
        accessExpiresAt: true,
        createdAt: true,
        lastLoginAt: true,
      },
    }),
    prisma.userBalance.findMany({
      where: { userId: { in: uniqueIds } },
      select: {
        userId: true,
        balance: true,
        totalSpent: true,
      },
    }),
    prisma.balanceTransaction.findMany({
      where: {
        userId: { in: uniqueIds },
        type: 'consume',
      },
      select: {
        userId: true,
        amount: true,
        taskType: true,
        description: true,
        billingMeta: true,
        createdAt: true,
      },
    }),
    typeof prisma.paymentOrder?.groupBy === 'function'
      ? prisma.paymentOrder.groupBy({
          by: ['actorId'],
          where: { actorId: { in: uniqueIds }, status: 'settled' },
          _sum: { payableFen: true },
          _count: { id: true },
        })
      : Promise.resolve([]),
  ])

  const balanceByUser = new Map<string, number>()
  for (const row of balances) {
    balanceByUser.set(row.userId, toMoneyNumber(row.balance))
  }

  const paidByUser = new Map<string, { paidFen: number; count: number }>()
  for (const row of paidAgg as Array<{ actorId: string; _sum?: { payableFen?: number | null }; _count?: { id?: number } }>) {
    paidByUser.set(row.actorId, {
      paidFen: Number(row._sum?.payableFen || 0),
      count: Number(row._count?.id || 0),
    })
  }

  const startMs = range.startAt ? range.startAt.getTime() : null
  const endMs = range.endAt ? range.endAt.getTime() : null

  const consumeByUser = new Map<string, { totalCny: number; periodCny: number; lastConsumedAt: Date | null }>()
  for (const row of consumeRows) {
    if (isInternalBalanceTransactionRecord(row)) continue
    const absCny = Math.abs(toMoneyNumber(row.amount))
    if (absCny <= 0) continue
    const acc = consumeByUser.get(row.userId) || { totalCny: 0, periodCny: 0, lastConsumedAt: null }
    acc.totalCny += absCny
    const ts = row.createdAt.getTime()
    if ((startMs === null || ts >= startMs) && (endMs === null || ts <= endMs)) {
      acc.periodCny += absCny
    }
    if (!acc.lastConsumedAt || ts > acc.lastConsumedAt.getTime()) {
      acc.lastConsumedAt = row.createdAt
    }
    consumeByUser.set(row.userId, acc)
  }

  const now = new Date()
  for (const user of users) {
    const balCny = balanceByUser.get(user.id) ?? 0
    const consume = consumeByUser.get(user.id) || { totalCny: 0, periodCny: 0, lastConsumedAt: null }
    const paid = paidByUser.get(user.id) || { paidFen: 0, count: 0 }

    const candidates = [consume.lastConsumedAt, user.lastLoginAt, user.createdAt].filter(
      (d): d is Date => d instanceof Date && !Number.isNaN(d.getTime()),
    )
    const latest = candidates.length > 0
      ? new Date(Math.max(...candidates.map((d) => d.getTime())))
      : null

    const rawUnlockedAt = (user as { accessUnlockedAt?: Date | string | null }).accessUnlockedAt ?? null
    const rawExpiresAt = (user as { accessExpiresAt?: Date | string | null }).accessExpiresAt ?? null
    const parsedUnlockedAt = rawUnlockedAt instanceof Date ? rawUnlockedAt : rawUnlockedAt ? new Date(rawUnlockedAt) : null
    const parsedExpiresAt = rawExpiresAt instanceof Date ? rawExpiresAt : rawExpiresAt ? new Date(rawExpiresAt) : null

    resultMap.set(user.id, {
      userId: user.id,
      nicknameMasked: user.name,
      phoneMasked: unmaskedPhoneForAdmin
        ? resolveAdminPhone(user as { phoneMasked?: string | null; phoneEncrypted?: string | null })
        : user.phoneMasked,
      membershipTier: user.membershipTier || 'free',
      inviteIssuerEnabled: Boolean(user.inviteIssuerEnabled),
      inviteIssuerGrantedAt: user.inviteIssuerGrantedAt ? user.inviteIssuerGrantedAt.toISOString() : null,
      accessUnlockedAt: parsedUnlockedAt && !Number.isNaN(parsedUnlockedAt.getTime()) ? parsedUnlockedAt.toISOString() : null,
      accessExpiresAt: parsedExpiresAt && !Number.isNaN(parsedExpiresAt.getTime()) ? parsedExpiresAt.toISOString() : null,
      accessStatus: resolveInvitedStudentAccessStatus(
        {
          membershipTier: user.membershipTier,
          accessUnlockedAt: rawUnlockedAt,
          accessExpiresAt: rawExpiresAt,
        },
        now,
      ),
      remainingPoints: Math.round(balCny * 100),
      totalConsumedPoints: Math.round(consume.totalCny * 100),
      totalConsumedCny: roundMoney(consume.totalCny, 2),
      periodConsumedPoints: Math.round(consume.periodCny * 100),
      periodConsumedCny: roundMoney(consume.periodCny, 2),
      totalPaidCny: roundMoney(paid.paidFen / 100, 2),
      paidOrderCount: paid.count,
      registeredAt: user.createdAt.toISOString(),
      lastActiveAt: latest ? latest.toISOString() : null,
    })
  }

  return resultMap
}

const MAX_INVITE_TREE_DEPTH = 10

interface InviteGraphCodeRow {
  id: string
  code: string
  label: string | null
  issuerType?: string
  issuerUserId: string | null
  fixedOwnerUserId?: string | null
  maxUses?: number
  usedCount?: number
  bonusPoints?: number
  status: string
  redeemedByUserId: string | null
  redeemedAt: Date | null
  expiresAt: Date | null
  trialDurationHours?: number | null
  createdAt: Date
  updatedAt?: Date
}

interface PlatformAccessRedemptionRow {
  id: string
  codeId: string
  code: string
  issuerType: string
  issuerUserId: string | null
  redeemedByUserId: string
  bonusPoints: number
  redeemedAt: Date
}

interface UnifiedInviteRedemption {
  id: string
  redemptionId: string | null
  codeId: string
  code: string
  label: string | null
  issuerType: string
  issuerUserId: string | null
  redeemedByUserId: string
  bonusPoints: number
  redeemedAt: Date | null
}

function getRedemptionClient() {
  return (prisma as unknown as {
    platformAccessInviteRedemption?: {
      findMany?: (args: unknown) => Promise<PlatformAccessRedemptionRow[]>
      findUnique?: (args: unknown) => Promise<PlatformAccessRedemptionRow | null>
    }
  }).platformAccessInviteRedemption
}

function mergeUnifiedRedemptions(
  redemptionRows: PlatformAccessRedemptionRow[],
  legacyCodeRows: InviteGraphCodeRow[],
  codeById: Map<string, InviteGraphCodeRow>,
): UnifiedInviteRedemption[] {
  const dedupedByUserId = new Map<string, UnifiedInviteRedemption>()

  const sortedRedemptions = [...redemptionRows].sort(
    (a, b) => (b.redeemedAt?.getTime() ?? 0) - (a.redeemedAt?.getTime() ?? 0),
  )
  for (const r of sortedRedemptions) {
    if (!r.redeemedByUserId || dedupedByUserId.has(r.redeemedByUserId)) continue
    const codeMeta = codeById.get(r.codeId)
    dedupedByUserId.set(r.redeemedByUserId, {
      id: r.id,
      redemptionId: r.id,
      codeId: r.codeId,
      code: r.code,
      label: codeMeta?.label ?? null,
      issuerType: r.issuerType || 'whitelisted_issuer',
      issuerUserId: r.issuerUserId ?? null,
      redeemedByUserId: r.redeemedByUserId,
      bonusPoints: r.bonusPoints ?? 0,
      redeemedAt: r.redeemedAt ?? null,
    })
  }

  const sortedLegacy = [...legacyCodeRows].sort(
    (a, b) => (b.redeemedAt?.getTime() ?? b.createdAt.getTime()) - (a.redeemedAt?.getTime() ?? a.createdAt.getTime()),
  )
  for (const c of sortedLegacy) {
    if (!c.redeemedByUserId) continue
    const existing = dedupedByUserId.get(c.redeemedByUserId)
    if (existing) {
      if (!existing.label && c.label) existing.label = c.label
      continue
    }
    dedupedByUserId.set(c.redeemedByUserId, {
      id: c.id,
      redemptionId: null,
      codeId: c.id,
      code: c.code,
      label: c.label ?? null,
      issuerType: c.issuerType ?? 'whitelisted_issuer',
      issuerUserId: c.issuerUserId ?? null,
      redeemedByUserId: c.redeemedByUserId,
      bonusPoints: c.bonusPoints ?? 0,
      redeemedAt: c.redeemedAt ?? null,
    })
  }

  return Array.from(dedupedByUserId.values()).sort(
    (a, b) => (b.redeemedAt?.getTime() ?? 0) - (a.redeemedAt?.getTime() ?? 0),
  )
}

async function loadUnifiedRedemptionsForIssuers(
  issuerUserIds: string[],
  codeRows: InviteGraphCodeRow[],
): Promise<UnifiedInviteRedemption[]> {
  const uniqueIssuerIds = Array.from(new Set(issuerUserIds.filter(Boolean)))
  if (uniqueIssuerIds.length === 0) return []

  const redemptionApi = getRedemptionClient()
  const redemptionRows = typeof redemptionApi?.findMany === 'function'
    ? await redemptionApi.findMany({
        where: {
          issuerUserId: uniqueIssuerIds.length === 1 ? uniqueIssuerIds[0] : { in: uniqueIssuerIds },
        },
        orderBy: [{ redeemedAt: 'desc' }],
      })
    : []

  const codeById = new Map<string, InviteGraphCodeRow>()
  for (const row of codeRows) {
    codeById.set(row.id, row)
  }

  return mergeUnifiedRedemptions(redemptionRows, codeRows, codeById)
}

function toFixedCodeViewOrNull(row: InviteGraphCodeRow | null | undefined): FixedInviteCodeView | null {
  if (!row) return null
  return formatFixedInviteCode({
    id: row.id,
    code: row.code,
    issuerType: row.issuerType || 'whitelisted_issuer',
    issuerUserId: row.issuerUserId,
    fixedOwnerUserId: row.fixedOwnerUserId ?? row.issuerUserId ?? null,
    label: row.label,
    maxUses: row.maxUses ?? 0,
    usedCount: row.usedCount ?? 0,
    bonusPoints: row.bonusPoints ?? 0,
    status: row.status,
    expiresAt: row.expiresAt,
    trialDurationHours: row.trialDurationHours ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt ?? row.createdAt,
  })
}

async function resolveOrLoadFixedCodeForIssuer(
  issuerUserId: string,
  canIssue: boolean,
): Promise<FixedInviteCodeView | null> {
  if (canIssue) {
    return ensureFixedInviteCodeForIssuer({ issuerUserId })
  }
  const existing = typeof prisma.platformAccessInviteCode.findUnique === 'function'
    ? await prisma.platformAccessInviteCode.findUnique({ where: { fixedOwnerUserId: issuerUserId } })
    : null
  if (existing && (existing as { fixedOwnerUserId?: string | null }).fixedOwnerUserId === issuerUserId) {
    return formatFixedInviteCode(existing)
  }
  return null
}

interface InviteGraphNode {
  userId: string
  depth: number
  parentIssuerId: string
  viaRedemption: UnifiedInviteRedemption
}

interface ResolvedInviteTree {
  rootCodes: InviteGraphCodeRow[]
  rootRedemptions: UnifiedInviteRedemption[]
  directUserIds: string[]
  indirectUserIds: string[]
  allDescendantIds: string[]
  nodesByUserId: Map<string, InviteGraphNode>
  codesByIssuerId: Map<string, InviteGraphCodeRow[]>
  redemptionsByIssuerId: Map<string, UnifiedInviteRedemption[]>
  directChildrenByIssuerId: Map<string, string[]>
  subtreeDescendantsByUserId: Map<string, string[]>
}

/**
 * Breadth-first traversal of an issuer's invite tree with cycle protection.
 * Level 1 = direct invitees; Level >= 2 = downstream accounts recruited by sub-agents.
 * Unifies `PlatformAccessInviteRedemption` and legacy single-use `PlatformAccessInviteCode` rows,
 * ensuring every descendant userId appears at most once so downstream totals never double-count.
 */
async function resolveInviteTree(rootUserId: string): Promise<ResolvedInviteTree> {
  const rootCodes = (await prisma.platformAccessInviteCode.findMany({
    where: { issuerUserId: rootUserId },
    orderBy: [{ redeemedAt: 'desc' }, { createdAt: 'desc' }],
  })) as InviteGraphCodeRow[]

  const rootRedemptions = await loadUnifiedRedemptionsForIssuers([rootUserId], rootCodes)

  const visited = new Set<string>([rootUserId])
  const nodesByUserId = new Map<string, InviteGraphNode>()
  const codesByIssuerId = new Map<string, InviteGraphCodeRow[]>()
  const redemptionsByIssuerId = new Map<string, UnifiedInviteRedemption[]>()
  const directChildrenByIssuerId = new Map<string, string[]>()
  codesByIssuerId.set(rootUserId, rootCodes)
  redemptionsByIssuerId.set(rootUserId, rootRedemptions)

  const directUserIds: string[] = []
  for (const rec of rootRedemptions) {
    const uid = rec.redeemedByUserId
    if (!uid || visited.has(uid)) continue
    visited.add(uid)
    directUserIds.push(uid)
    nodesByUserId.set(uid, {
      userId: uid,
      depth: 1,
      parentIssuerId: rootUserId,
      viaRedemption: rec,
    })
  }
  directChildrenByIssuerId.set(rootUserId, directUserIds)

  const indirectUserIds: string[] = []
  let frontier = [...directUserIds]
  let depth = 1

  while (frontier.length > 0 && depth < MAX_INVITE_TREE_DEPTH) {
    const childCodes = (await prisma.platformAccessInviteCode.findMany({
      where: { issuerUserId: { in: frontier } },
      orderBy: [{ redeemedAt: 'desc' }, { createdAt: 'desc' }],
    })) as InviteGraphCodeRow[]

    for (const row of childCodes) {
      if (!row.issuerUserId) continue
      const list = codesByIssuerId.get(row.issuerUserId) || []
      list.push(row)
      codesByIssuerId.set(row.issuerUserId, list)
    }

    const childRedemptions = await loadUnifiedRedemptionsForIssuers(frontier, childCodes)
    const nextFrontier: string[] = []
    for (const rec of childRedemptions) {
      if (!rec.issuerUserId) continue
      const rList = redemptionsByIssuerId.get(rec.issuerUserId) || []
      rList.push(rec)
      redemptionsByIssuerId.set(rec.issuerUserId, rList)

      const uid = rec.redeemedByUserId
      if (!uid || visited.has(uid)) continue
      visited.add(uid)
      indirectUserIds.push(uid)
      nextFrontier.push(uid)
      nodesByUserId.set(uid, {
        userId: uid,
        depth: depth + 1,
        parentIssuerId: rec.issuerUserId,
        viaRedemption: rec,
      })
      const parentChildren = directChildrenByIssuerId.get(rec.issuerUserId) || []
      parentChildren.push(uid)
      directChildrenByIssuerId.set(rec.issuerUserId, parentChildren)
    }

    frontier = nextFrontier
    depth += 1
  }

  const allDescendantIds = [...directUserIds, ...indirectUserIds]
  const subtreeDescendantsByUserId = new Map<string, string[]>()
  const collectSubtree = (uid: string): string[] => {
    const cached = subtreeDescendantsByUserId.get(uid)
    if (cached) return cached
    const children = directChildrenByIssuerId.get(uid) || []
    const all: string[] = []
    for (const childId of children) {
      all.push(childId)
      for (const grandChildId of collectSubtree(childId)) {
        all.push(grandChildId)
      }
    }
    subtreeDescendantsByUserId.set(uid, all)
    return all
  }
  for (const uid of allDescendantIds) {
    collectSubtree(uid)
  }

  return {
    rootCodes,
    rootRedemptions,
    directUserIds,
    indirectUserIds,
    allDescendantIds,
    nodesByUserId,
    codesByIssuerId,
    redemptionsByIssuerId,
    directChildrenByIssuerId,
    subtreeDescendantsByUserId,
  }
}

function sumStatsForUsers(userIds: string[], statsMap: Map<string, InvitedAccountStats>) {
  let totalConsumedCny = 0
  let periodConsumedCny = 0
  let totalPaidCny = 0
  let totalPaidOrders = 0
  let totalRemainingPoints = 0
  for (const uid of userIds) {
    const st = statsMap.get(uid)
    if (!st) continue
    totalConsumedCny += st.totalConsumedCny
    periodConsumedCny += st.periodConsumedCny
    totalPaidCny += st.totalPaidCny
    totalPaidOrders += st.paidOrderCount
    totalRemainingPoints += st.remainingPoints
  }
  return {
    totalConsumedCny: roundMoney(totalConsumedCny, 2),
    totalConsumedPoints: Math.round(totalConsumedCny * 100),
    periodConsumedCny: roundMoney(periodConsumedCny, 2),
    periodConsumedPoints: Math.round(periodConsumedCny * 100),
    totalPaidCny: roundMoney(totalPaidCny, 2),
    totalPaidOrders,
    totalRemainingPoints,
  }
}

function buildSubAgentLedgers(
  rootUserId: string,
  rootName: string,
  tree: ResolvedInviteTree,
  statsMap: Map<string, InvitedAccountStats>,
): {
  subAgents: SubAgentLedgerItem[]
  subAgentSummaryByUserId: Map<string, SubAgentSummary>
} {
  const isAgent = (uid: string) => {
    const st = statsMap.get(uid)
    const issued = tree.codesByIssuerId.get(uid)?.length || 0
    return Boolean(st?.inviteIssuerEnabled || st?.inviteIssuerGrantedAt || issued > 0)
  }

  const subAgentSummaryByUserId = new Map<string, SubAgentSummary>()
  const subAgents: SubAgentLedgerItem[] = []

  for (const uid of tree.allDescendantIds) {
    if (!isAgent(uid)) continue
    const node = tree.nodesByUserId.get(uid)
    const own = statsMap.get(uid)
    if (!node || !own) continue

    const issuedCodes = tree.codesByIssuerId.get(uid) || []
    const issuedRedemptions = tree.redemptionsByIssuerId.get(uid) || []
    const downstreamIds = tree.subtreeDescendantsByUserId.get(uid) || []
    const downstreamAgg = sumStatsForUsers(downstreamIds, statsMap)
    const teamAgg = sumStatsForUsers([uid, ...downstreamIds], statsMap)
    const directChildren = tree.directChildrenByIssuerId.get(uid) || []
    const subAgentCount = downstreamIds.filter((descId) => isAgent(descId)).length

    const summary: SubAgentSummary = {
      enabled: own.inviteIssuerEnabled,
      depth: node.depth,
      issuedCount: issuedCodes.length,
      redeemedCount: directChildren.length,
      downstreamUserCount: downstreamIds.length,
      subAgentCount,
      downstreamConsumedPoints: downstreamAgg.totalConsumedPoints,
      downstreamConsumedCny: downstreamAgg.totalConsumedCny,
      downstreamPeriodConsumedPoints: downstreamAgg.periodConsumedPoints,
      downstreamPeriodConsumedCny: downstreamAgg.periodConsumedCny,
      downstreamPaidCny: downstreamAgg.totalPaidCny,
      downstreamPaidOrders: downstreamAgg.totalPaidOrders,
      downstreamRemainingPoints: downstreamAgg.totalRemainingPoints,
      teamConsumedPoints: teamAgg.totalConsumedPoints,
      teamConsumedCny: teamAgg.totalConsumedCny,
      teamPeriodConsumedPoints: teamAgg.periodConsumedPoints,
      teamPeriodConsumedCny: teamAgg.periodConsumedCny,
      teamPaidCny: teamAgg.totalPaidCny,
      teamPaidOrders: teamAgg.totalPaidOrders,
      teamRemainingPoints: teamAgg.totalRemainingPoints,
    }
    subAgentSummaryByUserId.set(uid, summary)

    const students: SubAgentStudentRow[] = []
    for (const rec of issuedRedemptions) {
      const studentStats = statsMap.get(rec.redeemedByUserId)
      if (!studentStats) continue
      const studentDescIds = tree.subtreeDescendantsByUserId.get(studentStats.userId) || []
      const studentDescAgg = sumStatsForUsers(studentDescIds, statsMap)
      students.push({
        codeId: rec.codeId,
        redemptionId: rec.redemptionId,
        code: rec.code,
        label: rec.label,
        redeemedAt: rec.redeemedAt ? rec.redeemedAt.toISOString() : null,
        userId: studentStats.userId,
        nicknameMasked: studentStats.nicknameMasked,
        phoneMasked: studentStats.phoneMasked,
        membershipTier: studentStats.membershipTier,
        accessUnlockedAt: studentStats.accessUnlockedAt,
        accessExpiresAt: studentStats.accessExpiresAt,
        accessStatus: studentStats.accessStatus,
        isSubAgent: isAgent(studentStats.userId),
        remainingPoints: studentStats.remainingPoints,
        totalConsumedPoints: studentStats.totalConsumedPoints,
        totalConsumedCny: studentStats.totalConsumedCny,
        periodConsumedPoints: studentStats.periodConsumedPoints,
        periodConsumedCny: studentStats.periodConsumedCny,
        totalPaidCny: studentStats.totalPaidCny,
        paidOrderCount: studentStats.paidOrderCount,
        lastActiveAt: studentStats.lastActiveAt,
        downstreamUserCount: studentDescIds.length,
        downstreamConsumedPoints: studentDescAgg.totalConsumedPoints,
        downstreamConsumedCny: studentDescAgg.totalConsumedCny,
      })
    }
    students.sort((a, b) => (
      (b.totalConsumedCny + b.downstreamConsumedCny) - (a.totalConsumedCny + a.downstreamConsumedCny)
      || b.periodConsumedCny - a.periodConsumedCny
      || (b.redeemedAt || '').localeCompare(a.redeemedAt || '')
    ))

    const parentName = node.parentIssuerId === rootUserId
      ? rootName
      : (statsMap.get(node.parentIssuerId)?.nicknameMasked || '上级代理')

    subAgents.push({
      ...summary,
      userId: uid,
      nicknameMasked: own.nicknameMasked,
      phoneMasked: own.phoneMasked,
      invitedByUserId: node.parentIssuerId,
      invitedByName: parentName,
      inviteCode: node.viaRedemption.code,
      ownRemainingPoints: own.remainingPoints,
      ownConsumedPoints: own.totalConsumedPoints,
      ownConsumedCny: own.totalConsumedCny,
      ownPeriodConsumedPoints: own.periodConsumedPoints,
      ownPeriodConsumedCny: own.periodConsumedCny,
      ownPaidCny: own.totalPaidCny,
      ownPaidOrders: own.paidOrderCount,
      lastActiveAt: own.lastActiveAt,
      students,
    })
  }

  subAgents.sort((a, b) => (
    a.depth - b.depth
    || b.teamConsumedCny - a.teamConsumedCny
    || b.downstreamUserCount - a.downstreamUserCount
    || a.nicknameMasked.localeCompare(b.nicknameMasked, 'zh-CN')
  ))

  return { subAgents, subAgentSummaryByUserId }
}

export async function getIssuerOverview(
  principal: InviteIssuerPrincipal,
  range: ResolvedStatsRange,
) {
  let fixedCode = await resolveOrLoadFixedCodeForIssuer(principal.userId, principal.canIssue)
  const tree = await resolveInviteTree(principal.userId)
  const allCodes = tree.rootCodes
  if (!fixedCode) {
    const fixedRow = allCodes.find((c) => c.fixedOwnerUserId === principal.userId)
    fixedCode = toFixedCodeViewOrNull(fixedRow)
  }

  const nowMs = Date.now()
  const totalIssued = allCodes.length
  const redeemedCount = tree.rootRedemptions.length
  let activeUnusedCount = 0
  let disabledCount = 0

  for (const row of allCodes) {
    const isFixed = Boolean(row.fixedOwnerUserId && row.fixedOwnerUserId === principal.userId)
    if (isFixed) {
      const expired = Boolean(row.expiresAt && row.expiresAt.getTime() <= nowMs)
      const exhausted = (row.maxUses ?? 0) > 0 && (row.usedCount ?? 0) >= (row.maxUses ?? 0)
      if (row.status === 'active' && !expired && !exhausted) {
        activeUnusedCount += 1
      } else if (row.status === 'disabled' || expired) {
        disabledCount += 1
      }
      continue
    }
    if (row.status === 'redeemed' || row.redeemedByUserId) {
      continue
    }
    if (row.status === 'active' && (!row.expiresAt || row.expiresAt.getTime() > nowMs)) {
      activeUnusedCount += 1
    } else {
      disabledCount += 1
    }
  }

  const statsMap = await aggregateInvitedUsersStats(tree.allDescendantIds, range)
  const directAgg = sumStatsForUsers(tree.directUserIds, statsMap)
  const indirectAgg = sumStatsForUsers(tree.indirectUserIds, statsMap)
  const teamAgg = sumStatsForUsers(tree.allDescendantIds, statsMap)
  const { subAgents } = buildSubAgentLedgers(principal.userId, principal.name, tree, statsMap)

  const remainingQuota =
    principal.inviteIssuerQuota === null
      ? null
      : Math.max(0, principal.inviteIssuerQuota - redeemedCount)

  return {
    canIssue: principal.canIssue,
    issuerName: principal.name,
    quota: principal.inviteIssuerQuota,
    remainingQuota,
    defaultBonusPoints: principal.inviteIssuerBonusPoints,
    fixedCode,
    range: range.key,
    totalIssued,
    redeemedCount,
    activeUnusedCount,
    disabledCount,
    // Combined team totals (direct invitees + all downstream sub-agent invitees, zero double counting)
    totalConsumedCny: teamAgg.totalConsumedCny,
    totalConsumedPoints: teamAgg.totalConsumedPoints,
    periodConsumedCny: teamAgg.periodConsumedCny,
    periodConsumedPoints: teamAgg.periodConsumedPoints,
    totalPaidCny: teamAgg.totalPaidCny,
    totalPaidOrders: teamAgg.totalPaidOrders,
    totalRemainingPoints: teamAgg.totalRemainingPoints,
    // Direct vs sub-agent breakdown
    directRedeemedCount: tree.directUserIds.length,
    directConsumedCny: directAgg.totalConsumedCny,
    directConsumedPoints: directAgg.totalConsumedPoints,
    directPeriodConsumedCny: directAgg.periodConsumedCny,
    directPeriodConsumedPoints: directAgg.periodConsumedPoints,
    directPaidCny: directAgg.totalPaidCny,
    directPaidOrders: directAgg.totalPaidOrders,
    directRemainingPoints: directAgg.totalRemainingPoints,
    subAgentCount: subAgents.length,
    indirectRedeemedCount: tree.indirectUserIds.length,
    indirectConsumedCny: indirectAgg.totalConsumedCny,
    indirectConsumedPoints: indirectAgg.totalConsumedPoints,
    indirectPeriodConsumedCny: indirectAgg.periodConsumedCny,
    indirectPeriodConsumedPoints: indirectAgg.periodConsumedPoints,
    indirectPaidCny: indirectAgg.totalPaidCny,
    indirectPaidOrders: indirectAgg.totalPaidOrders,
    indirectRemainingPoints: indirectAgg.totalRemainingPoints,
    totalTeamRedeemedCount: tree.allDescendantIds.length,
    subAgents,
  }
}

export async function listIssuerInviteCodes(params: {
  issuerUserId: string
  status?: string | null
  accessStatus?: string | null
  roleFilter?: string | null
  q?: string | null
  range: ResolvedStatsRange
  page?: number
  pageSize?: number
}) {
  const page = Math.max(1, Math.floor(params.page || 1))
  const pageSize = Math.max(1, Math.min(50, Math.floor(params.pageSize || 20)))
  const statusFilter = (params.status || 'all').trim().toLowerCase()
  const accessStatusFilter = (params.accessStatus || 'all').trim().toLowerCase()
  const roleFilter = (params.roleFilter || 'all').trim().toLowerCase()
  const query = (params.q || '').trim()
  const queryLower = query.toLowerCase()

  const issuerUser = await prisma.user.findUnique({
    where: { id: params.issuerUserId },
    select: { status: true, inviteIssuerEnabled: true },
  })
  const canIssue = Boolean(issuerUser && issuerUser.status === 'active' && issuerUser.inviteIssuerEnabled)
  let fixedCode = await resolveOrLoadFixedCodeForIssuer(params.issuerUserId, canIssue)

  const tree = await resolveInviteTree(params.issuerUserId)
  const codeById = new Map<string, InviteGraphCodeRow>(tree.rootCodes.map((c) => [c.id, c]))
  if (!fixedCode) {
    fixedCode = toFixedCodeViewOrNull(tree.rootCodes.find((c) => c.fixedOwnerUserId === params.issuerUserId))
  }

  const statsMap = await aggregateInvitedUsersStats(tree.allDescendantIds, params.range)
  const { subAgentSummaryByUserId } = buildSubAgentLedgers(params.issuerUserId, '', tree, statsMap)
  const nowMs = Date.now()

  type IssuerCodeListItem = {
    id: string
    redemptionId: string | null
    codeId: string
    code: string
    label: string | null
    status: 'redeemed' | 'active' | 'disabled' | 'expired'
    bonusPoints: number
    maxUses: number
    usedCount: number
    createdAt: string
    expiresAt: string | null
    redeemedAt: string | null
    redeemedByUserId: string | null
    account: InvitedAccountStats | null
    invitedAccount: InvitedAccountStats | null
    isSubAgent: boolean
    subAgent: SubAgentSummary | null
    subTreeStats: SubAgentSummary | null
  }

  const invitedItems: IssuerCodeListItem[] = tree.rootRedemptions.map((rec) => {
    const codeMeta = codeById.get(rec.codeId)
    const account = statsMap.get(rec.redeemedByUserId) || null
    const subAgent = subAgentSummaryByUserId.get(rec.redeemedByUserId) || null
    const redeemedAtIso = rec.redeemedAt ? rec.redeemedAt.toISOString() : null
    return {
      id: rec.id,
      redemptionId: rec.redemptionId,
      codeId: rec.codeId,
      code: rec.code,
      label: rec.label ?? codeMeta?.label ?? null,
      status: 'redeemed',
      bonusPoints: rec.bonusPoints,
      maxUses: codeMeta?.maxUses ?? (fixedCode?.id === rec.codeId ? fixedCode.maxUses : 1),
      usedCount: codeMeta?.usedCount ?? (fixedCode?.id === rec.codeId ? fixedCode.usedCount : 1),
      createdAt: (codeMeta?.createdAt ?? rec.redeemedAt ?? new Date()).toISOString(),
      expiresAt: codeMeta?.expiresAt ? codeMeta.expiresAt.toISOString() : null,
      redeemedAt: redeemedAtIso,
      redeemedByUserId: rec.redeemedByUserId,
      account,
      invitedAccount: account,
      isSubAgent: Boolean(subAgent),
      subAgent,
      subTreeStats: subAgent,
    }
  })

  const legacyUnusedItems: IssuerCodeListItem[] = tree.rootCodes
    .filter((row) => !row.fixedOwnerUserId && !row.redeemedByUserId)
    .map((row) => {
      const expired = row.status === 'active' && Boolean(row.expiresAt && row.expiresAt.getTime() <= nowMs)
      return {
        id: row.id,
        redemptionId: null,
        codeId: row.id,
        code: row.code,
        label: row.label,
        status: (expired ? 'expired' : row.status) as 'active' | 'disabled' | 'expired',
        bonusPoints: row.bonusPoints ?? 0,
        maxUses: row.maxUses ?? 1,
        usedCount: row.usedCount ?? 0,
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
        redeemedAt: null,
        redeemedByUserId: null,
        account: null,
        invitedAccount: null,
        isSubAgent: false,
        subAgent: null,
        subTreeStats: null,
      }
    })

  const accessSummary = {
    totalStudents: invitedItems.length,
    permanentCount: 0,
    trialActiveCount: 0,
    expiringSoonCount: 0,
    expiredCount: 0,
    paidCount: 0,
    subAgentCount: 0,
  }
  for (const item of invitedItems) {
    if (item.subAgent?.enabled) {
      accessSummary.subAgentCount += 1
    }
    const stuStatus = item.account?.accessStatus
    if (stuStatus === 'permanent') {
      accessSummary.permanentCount += 1
    } else if (stuStatus === 'expiring_soon') {
      accessSummary.trialActiveCount += 1
      accessSummary.expiringSoonCount += 1
    } else if (stuStatus === 'trial_active') {
      accessSummary.trialActiveCount += 1
    } else if (stuStatus === 'expired') {
      accessSummary.expiredCount += 1
    } else if (stuStatus === 'paid') {
      accessSummary.paidCount += 1
    }
  }

  let filteredItems: IssuerCodeListItem[] =
    statusFilter === 'disabled'
      ? legacyUnusedItems.filter((item) => item.status === 'disabled' || item.status === 'expired')
      : statusFilter === 'active'
        ? legacyUnusedItems.filter((item) => item.status === 'active')
        : invitedItems

  if (accessStatusFilter && accessStatusFilter !== 'all') {
    filteredItems = filteredItems.filter((item) => {
      const st = item.account?.accessStatus
      if (!st) return false
      if (accessStatusFilter === 'trial_active') {
        return st === 'trial_active' || st === 'expiring_soon'
      }
      return st === accessStatusFilter
    })
  }

  if (roleFilter === 'sub_agent') {
    filteredItems = filteredItems.filter((item) => Boolean(item.subAgent?.enabled))
  } else if (roleFilter === 'student') {
    filteredItems = filteredItems.filter((item) => !item.subAgent?.enabled)
  }

  if (queryLower) {
    filteredItems = filteredItems.filter((item) => {
      if (item.code.toLowerCase().includes(queryLower)) return true
      if (item.label && item.label.toLowerCase().includes(queryLower)) return true
      if (item.account?.nicknameMasked && item.account.nicknameMasked.toLowerCase().includes(queryLower)) return true
      if (item.account?.phoneMasked && item.account.phoneMasked.toLowerCase().includes(queryLower)) return true
      return false
    })
  }

  const total = filteredItems.length
  const pagedItems = filteredItems.slice((page - 1) * pageSize, page * pageSize)

  return {
    fixedCode,
    accessSummary,
    summary: {
      totalIssued: tree.rootCodes.length,
      redeemedCount: tree.rootRedemptions.length,
      directRedeemedCount: tree.directUserIds.length,
      totalTeamRedeemedCount: tree.allDescendantIds.length,
    },
    total,
    page,
    pageSize,
    range: params.range.key,
    items: pagedItems,
  }
}

function classifyApiType(apiTypeRaw: string | null | undefined): 'image' | 'video' | 'llm' | 'audio' | 'other' {
  const s = (apiTypeRaw || '').toLowerCase()
  if (s.includes('image')) return 'image'
  if (s.includes('video')) return 'video'
  if (s.includes('text') || s.includes('llm') || s.includes('chat')) return 'llm'
  if (s.includes('audio') || s.includes('voice') || s.includes('tts') || s.includes('lip')) return 'audio'
  return 'other'
}

export async function getIssuerCodeUsageBreakdown(params: {
  issuerUserId: string
  codeId: string
  redemptionId?: string | null
  userId?: string | null
  days?: number
}) {
  let treeCache: ResolvedInviteTree | null = null
  const getTree = async () => {
    if (!treeCache) {
      treeCache = await resolveInviteTree(params.issuerUserId)
    }
    return treeCache
  }
  const isAuthorizedIssuer = async (candidateIssuerId: string | null | undefined): Promise<boolean> => {
    if (!candidateIssuerId) return false
    if (candidateIssuerId === params.issuerUserId) return true
    const tree = await getTree()
    return tree.nodesByUserId.has(candidateIssuerId)
  }

  const redemptionApi = getRedemptionClient()
  const requestedRedemptionId = params.redemptionId?.trim() || null
  const requestedUserId = params.userId?.trim() || null

  let targetUserId: string | null = null
  let resolvedCode: {
    id: string
    code: string
    label: string | null
    status: string
    redeemedAt: Date | null
  } | null = null

  // 1) Resolve via explicit redemptionId or codeId matching a PlatformAccessInviteRedemption.id
  if (typeof redemptionApi?.findUnique === 'function') {
    const redLookupId = requestedRedemptionId || params.codeId
    const redRow = await redemptionApi.findUnique({ where: { id: redLookupId } })
    if (redRow && (await isAuthorizedIssuer(redRow.issuerUserId))) {
      if (!requestedUserId || redRow.redeemedByUserId === requestedUserId) {
        const meta = await prisma.platformAccessInviteCode.findUnique({ where: { id: redRow.codeId } })
        targetUserId = redRow.redeemedByUserId
        resolvedCode = {
          id: redRow.codeId,
          code: redRow.code,
          label: meta?.label ?? null,
          status: meta?.status ?? 'redeemed',
          redeemedAt: redRow.redeemedAt,
        }
      }
    }
  }

  // 2) Resolve via explicit userId (for multi-user fixed codes where many redemptions share codeId)
  if (!resolvedCode && requestedUserId) {
    if (typeof redemptionApi?.findUnique === 'function') {
      const redByUser = await redemptionApi.findUnique({ where: { redeemedByUserId: requestedUserId } })
      if (
        redByUser
        && (await isAuthorizedIssuer(redByUser.issuerUserId))
        && (!params.codeId || redByUser.codeId === params.codeId)
        && (!requestedRedemptionId || redByUser.id === requestedRedemptionId)
      ) {
        const meta = await prisma.platformAccessInviteCode.findUnique({ where: { id: redByUser.codeId } })
        targetUserId = redByUser.redeemedByUserId
        resolvedCode = {
          id: redByUser.codeId,
          code: redByUser.code,
          label: meta?.label ?? null,
          status: meta?.status ?? 'redeemed',
          redeemedAt: redByUser.redeemedAt,
        }
      }
    }
    if (!resolvedCode && !requestedRedemptionId) {
      const legacyByUser = await prisma.platformAccessInviteCode.findFirst({
        where: { redeemedByUserId: requestedUserId },
      })
      if (
        legacyByUser
        && (await isAuthorizedIssuer(legacyByUser.issuerUserId))
        && (!params.codeId || legacyByUser.id === params.codeId)
      ) {
        targetUserId = legacyByUser.redeemedByUserId
        resolvedCode = {
          id: legacyByUser.id,
          code: legacyByUser.code,
          label: legacyByUser.label,
          status: legacyByUser.status,
          redeemedAt: legacyByUser.redeemedAt,
        }
      }
    }
  }

  // 3) Legacy codeId lookup (only when no specific redemptionId/userId failed to resolve)
  if (!resolvedCode && !requestedRedemptionId && !requestedUserId) {
    let codeRow = await prisma.platformAccessInviteCode.findFirst({
      where: {
        id: params.codeId,
        issuerUserId: params.issuerUserId,
      },
    })
    if (!codeRow) {
      const candidate = await prisma.platformAccessInviteCode.findUnique({
        where: { id: params.codeId },
      })
      if (candidate && (await isAuthorizedIssuer(candidate.issuerUserId))) {
        codeRow = candidate
      }
    }
    if (codeRow) {
      targetUserId = codeRow.redeemedByUserId ?? null
      resolvedCode = {
        id: codeRow.id,
        code: codeRow.code,
        label: codeRow.label,
        status: codeRow.status,
        redeemedAt: codeRow.redeemedAt,
      }
    }
  }

  if (!resolvedCode) {
    throw new ApiError('NOT_FOUND', { message: '邀请码或邀请记录不存在或无权查看。' })
  }

  const days = Math.max(1, Math.min(90, Math.floor(params.days || 14)))
  if (!targetUserId) {
    return {
      code: {
        id: resolvedCode.id,
        code: resolvedCode.code,
        label: resolvedCode.label,
        status: resolvedCode.status,
        redeemedAt: null,
      },
      account: null,
      byType: [],
      dailyTrend: [],
    }
  }
  const now = new Date()
  const shiftedNow = new Date(now.getTime() + SHANGHAI_OFFSET_MS)
  const trendStartUtcMs =
    Date.UTC(shiftedNow.getUTCFullYear(), shiftedNow.getUTCMonth(), shiftedNow.getUTCDate() - (days - 1))
    - SHANGHAI_OFFSET_MS
  const trendStart = new Date(trendStartUtcMs)

  const [statsMap, usageRows, recentTxRows] = await Promise.all([
    aggregateInvitedUsersStats([targetUserId], resolveStatsRange('month', null, null, now)),
    prisma.usageCost.findMany({
      where: { userId: targetUserId },
      select: {
        apiType: true,
        action: true,
        cost: true,
        metadata: true,
        createdAt: true,
      },
    }),
    prisma.balanceTransaction.findMany({
      where: {
        userId: targetUserId,
        type: 'consume',
        createdAt: { gte: trendStart },
      },
      select: {
        amount: true,
        taskType: true,
        description: true,
        billingMeta: true,
        createdAt: true,
      },
    }),
  ])

  const byTypeAgg = new Map<string, { category: string; costCny: number; count: number }>()
  for (const u of usageRows) {
    if (isInternalUsageCostRecord(u)) continue
    const category = classifyApiType(u.apiType)
    const entry = byTypeAgg.get(category) || { category, costCny: 0, count: 0 }
    entry.costCny += toMoneyNumber(u.cost)
    entry.count += 1
    byTypeAgg.set(category, entry)
  }

  const dayTotals = new Map<string, number>()
  for (let i = 0; i < days; i += 1) {
    const dayDate = new Date(trendStartUtcMs + i * 86_400_000 + SHANGHAI_OFFSET_MS)
    const key = `${dayDate.getUTCFullYear()}-${String(dayDate.getUTCMonth() + 1).padStart(2, '0')}-${String(dayDate.getUTCDate()).padStart(2, '0')}`
    dayTotals.set(key, 0)
  }

  for (const tx of recentTxRows) {
    if (isInternalBalanceTransactionRecord(tx)) continue
    const absCny = Math.abs(toMoneyNumber(tx.amount))
    if (absCny <= 0) continue
    const localDate = new Date(tx.createdAt.getTime() + SHANGHAI_OFFSET_MS)
    const key = `${localDate.getUTCFullYear()}-${String(localDate.getUTCMonth() + 1).padStart(2, '0')}-${String(localDate.getUTCDate()).padStart(2, '0')}`
    if (dayTotals.has(key)) {
      dayTotals.set(key, (dayTotals.get(key) || 0) + absCny)
    }
  }

  return {
    code: {
      id: resolvedCode.id,
      code: resolvedCode.code,
      label: resolvedCode.label,
      status: resolvedCode.status,
      redeemedAt: resolvedCode.redeemedAt ? resolvedCode.redeemedAt.toISOString() : null,
    },
    account: statsMap.get(targetUserId) || null,
    byType: Array.from(byTypeAgg.values())
      .map((item) => ({
        category: item.category,
        costCny: roundMoney(item.costCny, 2),
        points: Math.round(item.costCny * 100),
        count: item.count,
      }))
      .sort((a, b) => b.costCny - a.costCny),
    dailyTrend: Array.from(dayTotals.entries()).map(([date, costCny]) => ({
      date,
      costCny: roundMoney(costCny, 2),
      points: Math.round(costCny * 100),
    })),
  }
}

function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value)
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`
  }
  return neutralized
}

export async function buildIssuerCodesCsv(issuerUserId: string, range: ResolvedStatsRange): Promise<string> {
  const tree = await resolveInviteTree(issuerUserId)
  const statsMap = await aggregateInvitedUsersStats(tree.allDescendantIds, range)
  const { subAgents, subAgentSummaryByUserId } = buildSubAgentLedgers(issuerUserId, '本人直邀', tree, statsMap)

  const header = [
    '层级',
    '所属代理',
    '邀请码',
    '备注',
    '状态',
    '注册账户',
    '是否开白代理',
    '脱敏手机号',
    '核销/注册时间',
    '累计消耗积分',
    '累计消耗(¥)',
    '时段消耗积分',
    '时段消耗(¥)',
    '累计实付充值(¥)',
    '充值笔数',
    '当前剩余积分',
    '最近活跃时间',
  ]

  const lines = [header.map(escapeCsvCell).join(',')]
  for (const rec of tree.rootRedemptions) {
    const acc = statsMap.get(rec.redeemedByUserId) || null
    const subAgent = subAgentSummaryByUserId.get(rec.redeemedByUserId) || null
    lines.push(
      [
        '直邀',
        '本人直邀',
        rec.code,
        rec.label || '',
        '已注册',
        acc?.nicknameMasked || '',
        subAgent ? (subAgent.enabled ? '已开白代理' : '历史代理') : '否',
        acc?.phoneMasked || '',
        rec.redeemedAt ? rec.redeemedAt.toISOString() : '',
        acc ? acc.totalConsumedPoints : 0,
        acc ? acc.totalConsumedCny.toFixed(2) : '0.00',
        acc ? acc.periodConsumedPoints : 0,
        acc ? acc.periodConsumedCny.toFixed(2) : '0.00',
        acc ? acc.totalPaidCny.toFixed(2) : '0.00',
        acc ? acc.paidOrderCount : 0,
        acc ? acc.remainingPoints : 0,
        acc?.lastActiveAt || '',
      ]
        .map(escapeCsvCell)
        .join(','),
    )
  }

  for (const agent of subAgents) {
    const levelLabel = agent.depth === 1 ? '二级代理下级' : `${agent.depth + 1}级代理下级`
    for (const st of agent.students) {
      lines.push(
        [
          levelLabel,
          agent.nicknameMasked,
          st.code,
          st.label || '',
          '已注册',
          st.nicknameMasked,
          st.isSubAgent ? '下级代理' : '否',
          st.phoneMasked || '',
          st.redeemedAt || '',
          st.totalConsumedPoints,
          st.totalConsumedCny.toFixed(2),
          st.periodConsumedPoints,
          st.periodConsumedCny.toFixed(2),
          st.totalPaidCny.toFixed(2),
          st.paidOrderCount,
          st.remainingPoints,
          st.lastActiveAt || '',
        ]
          .map(escapeCsvCell)
          .join(','),
      )
    }
  }

  return `\uFEFF${lines.join('\r\n')}\r\n`
}

export interface AdminIssuerStudentItem {
  codeId: string
  redemptionId: string | null
  code: string
  label: string | null
  redeemedAt: string | null
  userId: string
  name: string
  phoneMasked: string | null
  membershipTier: string
  accessUnlockedAt: string | null
  accessExpiresAt: string | null
  accessStatus: InvitedStudentAccessStatus
  remainingPoints: number
  totalConsumedPoints: number
  totalConsumedCny: number
  periodConsumedPoints: number
  periodConsumedCny: number
  totalPaidCny: number
  paidOrderCount: number
  lastActiveAt: string | null
}

export interface AdminUserConsumptionRow {
  userId: string
  name: string
  phoneMasked: string | null
  role: string
  roleLabel: string | null
  accountLayer: string
  workspaceOwnerId: string | null
  isTeamAccount: boolean
  isTeamOwner: boolean
  status: string
  membershipTier: string
  accessUnlockedAt: string | null
  accessExpiresAt: string | null
  accessStatus: InvitedStudentAccessStatus
  inviteIssuerEnabled: boolean
  accessInviteCode: string | null
  invitedByUserId: string | null
  invitedByName: string | null
  invitedByPhoneMasked: string | null
  remainingPoints: number
  totalConsumedPoints: number
  totalConsumedCny: number
  periodConsumedPoints: number
  periodConsumedCny: number
  consumeTxCount: number
  totalPaidCny: number
  paidOrderCount: number
  createdAt: string
  lastActiveAt: string | null
}

export interface AdminTeamConsumptionGroup {
  ownerUserId: string
  ownerName: string
  teamDisplayName: string
  phoneMasked: string | null
  status: string
  seatLimit: number | null
  memberCount: number
  totalAccounts: number
  activeConsumingAccounts: number
  ownerRemainingPoints: number
  membersRemainingPoints: number
  teamRemainingPoints: number
  ownerConsumedPoints: number
  ownerConsumedCny: number
  ownerPeriodConsumedPoints: number
  ownerPeriodConsumedCny: number
  membersConsumedPoints: number
  membersConsumedCny: number
  membersPeriodConsumedPoints: number
  membersPeriodConsumedCny: number
  totalConsumedPoints: number
  totalConsumedCny: number
  periodConsumedPoints: number
  periodConsumedCny: number
  consumeTxCount: number
  totalPaidCny: number
  paidOrderCount: number
  lastActiveAt: string | null
  createdAt: string
  matchedByMember: boolean
  owner: AdminUserConsumptionRow | null
  members: AdminUserConsumptionRow[]
}

export interface AdminLedgerPagination {
  page: number
  pageSize: number
  total: number
  totalPages: number
}

function normalizeLedgerPagination(pageRaw?: number | null, pageSizeRaw?: number | null, defaultPageSize = 15) {
  const parsedPage = Number.isFinite(Number(pageRaw)) ? Math.floor(Number(pageRaw)) : 1
  const parsedSize = Number.isFinite(Number(pageSizeRaw)) ? Math.floor(Number(pageSizeRaw)) : defaultPageSize
  return {
    page: Math.max(1, Math.min(1000, parsedPage || 1)),
    pageSize: Math.max(1, Math.min(100, parsedSize || defaultPageSize)),
  }
}

function paginateItems<T>(items: T[], pageRaw?: number | null, pageSizeRaw?: number | null, defaultPageSize = 15): {
  items: T[]
  pagination: AdminLedgerPagination
} {
  const { pageSize } = normalizeLedgerPagination(pageRaw, pageSizeRaw, defaultPageSize)
  const total = items.length
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const safePage = Math.max(1, Math.min(totalPages, Number.isFinite(Number(pageRaw)) ? Math.floor(Number(pageRaw)) : 1))
  const start = (safePage - 1) * pageSize
  return {
    items: items.slice(start, start + pageSize),
    pagination: {
      page: safePage,
      pageSize,
      total,
      totalPages,
    },
  }
}

function classifyAdminLedgerUser(user: {
  id: string
  role?: string | null
  accountLayer?: string | null
  workspaceOwnerId?: string | null
}) {
  const role = (user.role || '').trim().toLowerCase()
  const layer = (user.accountLayer || '').trim().toLowerCase()
  const rawOwnerId = (user.workspaceOwnerId || '').trim()
  const isOwner = layer === 'team_admin' || role === 'admin'
  const normalizedOwnerId = rawOwnerId && rawOwnerId !== user.id && !isOwner ? rawOwnerId : null
  const isMember = !isOwner && (
    layer === 'team_member'
    || role === 'writer'
    || role === 'storyboard'
    || role === 'member'
    || Boolean(normalizedOwnerId)
  )
  return {
    isTeamAccount: isOwner || isMember,
    isTeamOwner: isOwner,
    workspaceOwnerId: normalizedOwnerId,
  }
}

export async function listAdminInviteIssuers(
  searchQuery?: string | null,
  range: ResolvedStatsRange = resolveStatsRange('all'),
) {
  const q = (searchQuery || '').trim()
  const issuers = await prisma.user.findMany({
    where: {
      OR: [
        { inviteIssuerEnabled: true },
        { inviteIssuerGrantedAt: { not: null } },
      ],
      ...(q
        ? {
            AND: [
              {
                OR: [
                  { name: { contains: q } },
                  ...buildAdminPhoneSearchClauses(q),
                ],
              },
            ],
          }
        : {}),
    },
    orderBy: [{ inviteIssuerEnabled: 'desc' }, { inviteIssuerGrantedAt: 'desc' }],
    take: 200,
    select: {
      id: true,
      name: true,
      role: true,
      accountLayer: true,
      phoneMasked: true,
      phoneEncrypted: true,
      status: true,
      inviteIssuerEnabled: true,
      inviteIssuerQuota: true,
      inviteIssuerBonusPoints: true,
      inviteIssuerGrantedAt: true,
      inviteIssuerGrantedBy: true,
    },
  })

  if (issuers.length === 0) return []

  const issuerIds = issuers.map((u) => u.id)
  const codes = (await prisma.platformAccessInviteCode.findMany({
    where: { issuerUserId: { in: issuerIds } },
    orderBy: [{ redeemedAt: 'desc' }, { createdAt: 'desc' }],
    select: {
      id: true,
      code: true,
      issuerType: true,
      label: true,
      issuerUserId: true,
      fixedOwnerUserId: true,
      maxUses: true,
      usedCount: true,
      bonusPoints: true,
      status: true,
      redeemedByUserId: true,
      redeemedAt: true,
      expiresAt: true,
      trialDurationHours: true,
      createdAt: true,
      updatedAt: true,
    },
  })) as InviteGraphCodeRow[]

  const redemptions = await loadUnifiedRedemptionsForIssuers(issuerIds, codes)
  const redeemedIds = redemptions.map((r) => r.redeemedByUserId).filter(Boolean)
  // Aggregate both the issuers' OWN accounts and their redeemed students' accounts in one batch.
  const statsMap = await aggregateInvitedUsersStats([...issuerIds, ...redeemedIds], range, {
    unmaskedPhoneForAdmin: true,
  })

  const fixedCodeByIssuer = new Map<
    string,
    {
      id: string
      code: string
      status: string
      maxUses: number
      usedCount: number
      expiresAt: string | null
      trialDurationHours: number | null
      isExpired: boolean
      bonusPoints: number
    }
  >()
  const legacyCountByIssuer = new Map<string, number>()
  const nowMs = Date.now()
  for (const code of codes) {
    if (!code.issuerUserId) continue
    if (code.fixedOwnerUserId && code.fixedOwnerUserId === code.issuerUserId) {
      fixedCodeByIssuer.set(code.issuerUserId, {
        id: code.id,
        code: code.code,
        status: code.status,
        maxUses: code.maxUses ?? 0,
        usedCount: code.usedCount ?? 0,
        expiresAt: code.expiresAt ? code.expiresAt.toISOString() : null,
        trialDurationHours: code.trialDurationHours ?? null,
        isExpired: Boolean(code.expiresAt && code.expiresAt.getTime() <= nowMs),
        bonusPoints: code.bonusPoints ?? 0,
      })
    } else {
      legacyCountByIssuer.set(code.issuerUserId, (legacyCountByIssuer.get(code.issuerUserId) || 0) + 1)
    }
  }

  const byIssuer = new Map<
    string,
    {
      redeemed: number
      consumedCny: number
      periodConsumedCny: number
      paidCny: number
      students: AdminIssuerStudentItem[]
    }
  >()
  for (const rec of redemptions) {
    if (!rec.issuerUserId) continue
    const agg = byIssuer.get(rec.issuerUserId) || {
      redeemed: 0,
      consumedCny: 0,
      periodConsumedCny: 0,
      paidCny: 0,
      students: [],
    }
    agg.redeemed += 1
    const st = statsMap.get(rec.redeemedByUserId)
    if (st) {
      agg.consumedCny += st.totalConsumedCny
      agg.periodConsumedCny += st.periodConsumedCny
      agg.paidCny += st.totalPaidCny
      agg.students.push({
        codeId: rec.codeId,
        redemptionId: rec.redemptionId,
        code: rec.code,
        label: rec.label,
        redeemedAt: rec.redeemedAt ? rec.redeemedAt.toISOString() : null,
        userId: st.userId,
        name: st.nicknameMasked,
        phoneMasked: st.phoneMasked,
        membershipTier: st.membershipTier,
        accessUnlockedAt: st.accessUnlockedAt,
        accessExpiresAt: st.accessExpiresAt,
        accessStatus: st.accessStatus,
        remainingPoints: st.remainingPoints,
        totalConsumedPoints: st.totalConsumedPoints,
        totalConsumedCny: st.totalConsumedCny,
        periodConsumedPoints: st.periodConsumedPoints,
        periodConsumedCny: st.periodConsumedCny,
        totalPaidCny: st.totalPaidCny,
        paidOrderCount: st.paidOrderCount,
        lastActiveAt: st.lastActiveAt,
      })
    }
    byIssuer.set(rec.issuerUserId, agg)
  }

  return issuers.map((issuer) => {
    const agg = byIssuer.get(issuer.id) || {
      redeemed: 0,
      consumedCny: 0,
      periodConsumedCny: 0,
      paidCny: 0,
      students: [],
    }
    const own = statsMap.get(issuer.id)
    const students = [...agg.students].sort((a, b) => (
      b.totalConsumedCny - a.totalConsumedCny
      || b.periodConsumedCny - a.periodConsumedCny
      || (b.redeemedAt || '').localeCompare(a.redeemedAt || '')
    ))
    const fixedCode = fixedCodeByIssuer.get(issuer.id) ?? null
    const legacyTotal = legacyCountByIssuer.get(issuer.id) || 0
    return {
      userId: issuer.id,
      name: issuer.name,
      role: issuer.role,
      accountLayer: issuer.accountLayer,
      phoneMasked: resolveAdminPhone(issuer),
      status: issuer.status,
      enabled: issuer.inviteIssuerEnabled,
      quota: issuer.inviteIssuerQuota ?? null,
      bonusPoints: issuer.inviteIssuerBonusPoints ?? 0,
      grantedAt: issuer.inviteIssuerGrantedAt ? issuer.inviteIssuerGrantedAt.toISOString() : null,
      fixedCode,
      issuedCount: Math.max(agg.redeemed, legacyTotal),
      redeemedCount: agg.redeemed,
      ownRemainingPoints: own?.remainingPoints ?? 0,
      ownConsumedCny: own?.totalConsumedCny ?? 0,
      ownConsumedPoints: own?.totalConsumedPoints ?? 0,
      ownPeriodConsumedCny: own?.periodConsumedCny ?? 0,
      ownPeriodConsumedPoints: own?.periodConsumedPoints ?? 0,
      totalConsumedCny: roundMoney(agg.consumedCny, 2),
      totalConsumedPoints: Math.round(agg.consumedCny * 100),
      periodConsumedCny: roundMoney(agg.periodConsumedCny, 2),
      periodConsumedPoints: Math.round(agg.periodConsumedCny * 100),
      totalPaidCny: roundMoney(agg.paidCny, 2),
      students,
    }
  })
}

/**
 * Full-site consumption reconciliation ledger with strict separation between:
 * 1) Team workspaces (`teamLedger`: team owner + sub-members grouped by workspace)
 * 2) Personal creators (`personalLedger`: standalone C2C personal accounts)
 * plus server-side filtering & pagination and backwards-compatible `userLedger`.
 */
export async function listAdminUserConsumptionLedger(params?: {
  q?: string | null
  range?: ResolvedStatsRange
  activeOnly?: boolean
  teamPage?: number
  teamPageSize?: number
  personalPage?: number
  personalPageSize?: number
}) {
  const q = (params?.q || '').trim()
  const qLower = q.toLowerCase()
  const qUpper = q.toUpperCase()
  const normalizedPhone = tryNormalizeChinesePhone(q)
  const qPhoneHash = normalizedPhone ? hashPhone(normalizedPhone) : null
  const range = params?.range || resolveStatsRange('all')
  const activeOnly = Boolean(params?.activeOnly)

  const teamProfileApi = (prisma as unknown as {
    workspaceTeamProfile?: {
      findMany?: (args: unknown) => Promise<Array<{ userId: string; displayName: string; seatLimit: number }>>
    }
  }).workspaceTeamProfile

  const [users, teamProfiles] = await Promise.all([
    prisma.user.findMany({
      where: {
        role: { not: 'super_admin' },
        status: { not: 'deleted' },
      },
      orderBy: [{ createdAt: 'desc' }],
      select: {
        id: true,
        name: true,
        role: true,
        roleLabel: true,
        accountLayer: true,
        workspaceOwnerId: true,
        phoneHash: true,
        phoneMasked: true,
        phoneEncrypted: true,
        status: true,
        membershipTier: true,
        accessUnlockedAt: true,
        accessExpiresAt: true,
        inviteIssuerEnabled: true,
        accessInviteCode: true,
        createdAt: true,
        lastLoginAt: true,
      },
    }),
    typeof teamProfileApi?.findMany === 'function'
      ? teamProfileApi.findMany({
          select: { userId: true, displayName: true, seatLimit: true },
        })
      : Promise.resolve([]),
  ])

  const emptyBucket = {
    totalTeams: 0,
    totalMembers: 0,
    totalAccounts: 0,
    activeAccounts: 0,
    totalUsers: 0,
    activeUsers: 0,
    totalConsumedPoints: 0,
    totalConsumedCny: 0,
    periodConsumedPoints: 0,
    periodConsumedCny: 0,
    ownerConsumedPoints: 0,
    ownerConsumedCny: 0,
    membersConsumedPoints: 0,
    membersConsumedCny: 0,
    totalPaidCny: 0,
    sharePct: 0,
  }

  if (users.length === 0) {
    return {
      range: range.key,
      summary: {
        totalUsers: 0,
        activeConsumingUsers: 0,
        totalConsumedCny: 0,
        totalConsumedPoints: 0,
        periodConsumedCny: 0,
        periodConsumedPoints: 0,
        totalPaidCny: 0,
      },
      reconciliation: {
        all: {
          totalUsers: 0,
          activeUsers: 0,
          totalConsumedPoints: 0,
          totalConsumedCny: 0,
          periodConsumedPoints: 0,
          periodConsumedCny: 0,
          totalPaidCny: 0,
        },
        team: emptyBucket,
        personal: {
          totalUsers: 0,
          activeUsers: 0,
          totalConsumedPoints: 0,
          totalConsumedCny: 0,
          periodConsumedPoints: 0,
          periodConsumedCny: 0,
          totalPaidCny: 0,
          sharePct: 0,
        },
      },
      teamLedger: {
        summary: emptyBucket,
        pagination: { page: 1, pageSize: params?.teamPageSize || 15, total: 0, totalPages: 1 },
        items: [] as AdminTeamConsumptionGroup[],
      },
      personalLedger: {
        summary: {
          totalUsers: 0,
          activeUsers: 0,
          totalConsumedPoints: 0,
          totalConsumedCny: 0,
          periodConsumedPoints: 0,
          periodConsumedCny: 0,
          totalPaidCny: 0,
        },
        pagination: { page: 1, pageSize: params?.personalPageSize || 15, total: 0, totalPages: 1 },
        items: [] as AdminUserConsumptionRow[],
      },
      users: [] as AdminUserConsumptionRow[],
    }
  }

  const teamProfileByUserId = new Map(teamProfiles.map((tp) => [tp.userId, tp]))
  const userIds = users.map((u) => u.id)
  const redemptionApi = getRedemptionClient()
  const [balances, consumeRows, paidAgg, legacyRedeemedCodes, redemptionRows] = await Promise.all([
    prisma.userBalance.findMany({
      where: { userId: { in: userIds } },
      select: { userId: true, balance: true },
    }),
    prisma.balanceTransaction.findMany({
      where: { userId: { in: userIds }, type: 'consume' },
      select: {
        userId: true,
        amount: true,
        taskType: true,
        description: true,
        billingMeta: true,
        createdAt: true,
      },
    }),
    typeof prisma.paymentOrder?.groupBy === 'function'
      ? prisma.paymentOrder.groupBy({
          by: ['actorId'],
          where: { actorId: { in: userIds }, status: 'settled' },
          _sum: { payableFen: true },
          _count: { id: true },
        })
      : Promise.resolve([]),
    prisma.platformAccessInviteCode.findMany({
      where: { redeemedByUserId: { in: userIds } },
      select: {
        code: true,
        issuerUserId: true,
        redeemedByUserId: true,
      },
    }),
    typeof redemptionApi?.findMany === 'function'
      ? redemptionApi.findMany({
          where: { redeemedByUserId: { in: userIds } },
          select: {
            code: true,
            issuerUserId: true,
            redeemedByUserId: true,
          },
        })
      : Promise.resolve([]),
  ])

  const mergedRedeemedByUser = new Map<string, { code: string; issuerUserId: string | null; redeemedByUserId: string }>()
  for (const r of redemptionRows) {
    if (!r.redeemedByUserId || mergedRedeemedByUser.has(r.redeemedByUserId)) continue
    mergedRedeemedByUser.set(r.redeemedByUserId, {
      code: r.code,
      issuerUserId: r.issuerUserId ?? null,
      redeemedByUserId: r.redeemedByUserId,
    })
  }
  for (const c of legacyRedeemedCodes) {
    if (!c.redeemedByUserId || mergedRedeemedByUser.has(c.redeemedByUserId)) continue
    mergedRedeemedByUser.set(c.redeemedByUserId, {
      code: c.code,
      issuerUserId: c.issuerUserId ?? null,
      redeemedByUserId: c.redeemedByUserId,
    })
  }
  const redeemedCodes = Array.from(mergedRedeemedByUser.values())

  const issuerIds = Array.from(
    new Set(redeemedCodes.map((c) => c.issuerUserId).filter((id): id is string => Boolean(id))),
  )
  const issuerRows = issuerIds.length > 0
    ? await prisma.user.findMany({
        where: { id: { in: issuerIds } },
        select: { id: true, name: true, phoneMasked: true, phoneEncrypted: true },
      })
    : []
  const issuerById = new Map(issuerRows.map((u) => [u.id, u]))
  const inviteByUser = new Map<string, { code: string; issuerId: string | null; issuerName: string | null; issuerPhone: string | null }>()
  for (const row of redeemedCodes) {
    if (!row.redeemedByUserId) continue
    const issuer = row.issuerUserId ? issuerById.get(row.issuerUserId) : null
    inviteByUser.set(row.redeemedByUserId, {
      code: row.code,
      issuerId: row.issuerUserId || null,
      issuerName: issuer?.name || null,
      issuerPhone: resolveAdminPhone(issuer),
    })
  }

  const balanceByUser = new Map(balances.map((b) => [b.userId, toMoneyNumber(b.balance)]))
  const paidByUser = new Map<string, { paidFen: number; count: number }>()
  for (const row of paidAgg as Array<{ actorId: string; _sum?: { payableFen?: number | null }; _count?: { id?: number } }>) {
    paidByUser.set(row.actorId, {
      paidFen: Number(row._sum?.payableFen || 0),
      count: Number(row._count?.id || 0),
    })
  }

  const startMs = range.startAt ? range.startAt.getTime() : null
  const endMs = range.endAt ? range.endAt.getTime() : null
  const consumeByUser = new Map<
    string,
    { totalCny: number; periodCny: number; txCount: number; lastConsumedAt: Date | null }
  >()
  for (const row of consumeRows) {
    if (isInternalBalanceTransactionRecord(row)) continue
    const absCny = Math.abs(toMoneyNumber(row.amount))
    if (absCny <= 0) continue
    const acc = consumeByUser.get(row.userId) || { totalCny: 0, periodCny: 0, txCount: 0, lastConsumedAt: null }
    acc.totalCny += absCny
    acc.txCount += 1
    const ts = row.createdAt.getTime()
    if ((startMs === null || ts >= startMs) && (endMs === null || ts <= endMs)) {
      acc.periodCny += absCny
    }
    if (!acc.lastConsumedAt || ts > acc.lastConsumedAt.getTime()) {
      acc.lastConsumedAt = row.createdAt
    }
    consumeByUser.set(row.userId, acc)
  }

  const rawCnyByUserId = new Map<string, { totalCny: number; periodCny: number; paidCny: number }>()
  const phoneHashByUserId = new Map<string, string | null>()

  const ledgerNow = new Date()
  const allLedgerRows: AdminUserConsumptionRow[] = users.map((user) => {
    const cls = classifyAdminLedgerUser(user)
    const balCny = balanceByUser.get(user.id) ?? 0
    const consume = consumeByUser.get(user.id) || { totalCny: 0, periodCny: 0, txCount: 0, lastConsumedAt: null }
    const paid = paidByUser.get(user.id) || { paidFen: 0, count: 0 }
    const inv = inviteByUser.get(user.id)

    rawCnyByUserId.set(user.id, {
      totalCny: consume.totalCny,
      periodCny: consume.periodCny,
      paidCny: paid.paidFen / 100,
    })
    phoneHashByUserId.set(user.id, (user as { phoneHash?: string | null }).phoneHash ?? null)

    const totalCny = roundMoney(consume.totalCny, 2)
    const periodCny = roundMoney(consume.periodCny, 2)
    const paidCny = roundMoney(paid.paidFen / 100, 2)

    const candidates = [consume.lastConsumedAt, user.lastLoginAt, user.createdAt].filter(
      (d): d is Date => d instanceof Date && !Number.isNaN(d.getTime()),
    )
    const latest = candidates.length > 0
      ? new Date(Math.max(...candidates.map((d) => d.getTime())))
      : null

    const rawUnlockedAt = (user as { accessUnlockedAt?: Date | string | null }).accessUnlockedAt ?? null
    const rawExpiresAt = (user as { accessExpiresAt?: Date | string | null }).accessExpiresAt ?? null
    const parsedUnlockedAt = rawUnlockedAt instanceof Date ? rawUnlockedAt : rawUnlockedAt ? new Date(rawUnlockedAt) : null
    const parsedExpiresAt = rawExpiresAt instanceof Date ? rawExpiresAt : rawExpiresAt ? new Date(rawExpiresAt) : null

    return {
      userId: user.id,
      name: user.name,
      phoneMasked: resolveAdminPhone(user),
      role: user.role,
      roleLabel: (user as { roleLabel?: string | null }).roleLabel ?? null,
      accountLayer: user.accountLayer,
      workspaceOwnerId: cls.workspaceOwnerId,
      isTeamAccount: cls.isTeamAccount,
      isTeamOwner: cls.isTeamOwner,
      status: user.status,
      membershipTier: user.membershipTier || 'free',
      accessUnlockedAt: parsedUnlockedAt && !Number.isNaN(parsedUnlockedAt.getTime()) ? parsedUnlockedAt.toISOString() : null,
      accessExpiresAt: parsedExpiresAt && !Number.isNaN(parsedExpiresAt.getTime()) ? parsedExpiresAt.toISOString() : null,
      accessStatus: resolveInvitedStudentAccessStatus(
        {
          membershipTier: user.membershipTier,
          accessUnlockedAt: rawUnlockedAt,
          accessExpiresAt: rawExpiresAt,
        },
        ledgerNow,
      ),
      inviteIssuerEnabled: Boolean(user.inviteIssuerEnabled),
      accessInviteCode: inv?.code || user.accessInviteCode || null,
      invitedByUserId: inv?.issuerId || null,
      invitedByName: inv?.issuerName || null,
      invitedByPhoneMasked: inv?.issuerPhone || null,
      remainingPoints: Math.round(balCny * 100),
      totalConsumedPoints: Math.round(consume.totalCny * 100),
      totalConsumedCny: totalCny,
      periodConsumedPoints: Math.round(consume.periodCny * 100),
      periodConsumedCny: periodCny,
      consumeTxCount: consume.txCount,
      totalPaidCny: paidCny,
      paidOrderCount: paid.count,
      createdAt: user.createdAt.toISOString(),
      lastActiveAt: latest ? latest.toISOString() : null,
    }
  })

  const rowById = new Map(allLedgerRows.map((row) => [row.userId, row]))

  const matchesRowQuery = (row: AdminUserConsumptionRow): boolean => {
    if (!q) return true
    const phoneHash = phoneHashByUserId.get(row.userId)
    if (qPhoneHash && phoneHash && phoneHash === qPhoneHash) return true
    if (row.name.toLowerCase().includes(qLower)) return true
    if (row.phoneMasked && row.phoneMasked.toLowerCase().includes(qLower)) return true
    if (row.accessInviteCode && row.accessInviteCode.toUpperCase().includes(qUpper)) return true
    if (row.invitedByName && row.invitedByName.toLowerCase().includes(qLower)) return true
    const teamDisplay = teamProfileByUserId.get(row.userId)?.displayName
    if (teamDisplay && teamDisplay.toLowerCase().includes(qLower)) return true
    return false
  }

  const hasRowPeriodOrTotalSpend = (row: AdminUserConsumptionRow): boolean => (
    range.key === 'all' ? row.totalConsumedCny > 0 : row.periodConsumedCny > 0
  )

  // 1) Site-wide reconciliation totals separated strictly into Team vs Personal
  let allTotalRaw = 0
  let allPeriodRaw = 0
  let allPaidRaw = 0
  let allActiveCount = 0

  let teamTotalRaw = 0
  let teamPeriodRaw = 0
  let teamPaidRaw = 0
  let teamOwnerRaw = 0
  let teamMembersRaw = 0
  let teamAccountCount = 0
  let teamOwnerUserCount = 0
  let teamActiveCount = 0

  let personalTotalRaw = 0
  let personalPeriodRaw = 0
  let personalPaidRaw = 0
  let personalCount = 0
  let personalActiveCount = 0

  const teamOwnerMap = new Map<string, { owner: AdminUserConsumptionRow | null; members: AdminUserConsumptionRow[] }>()
  const personalAllRows: AdminUserConsumptionRow[] = []

  for (const row of allLedgerRows) {
    const raw = rawCnyByUserId.get(row.userId) || { totalCny: 0, periodCny: 0, paidCny: 0 }
    allTotalRaw += raw.totalCny
    allPeriodRaw += raw.periodCny
    allPaidRaw += raw.paidCny
    if (raw.totalCny > 0) allActiveCount += 1

    if (row.isTeamAccount) {
      teamAccountCount += 1
      teamTotalRaw += raw.totalCny
      teamPeriodRaw += raw.periodCny
      teamPaidRaw += raw.paidCny
      if (raw.totalCny > 0) teamActiveCount += 1

      if (row.isTeamOwner || !row.workspaceOwnerId) {
        teamOwnerUserCount += 1
        teamOwnerRaw += raw.totalCny
        const bucket = teamOwnerMap.get(row.userId) || { owner: null, members: [] }
        bucket.owner = row
        teamOwnerMap.set(row.userId, bucket)
      } else {
        teamMembersRaw += raw.totalCny
        const bucket = teamOwnerMap.get(row.workspaceOwnerId) || { owner: null, members: [] }
        bucket.members.push(row)
        teamOwnerMap.set(row.workspaceOwnerId, bucket)
      }
    } else {
      personalCount += 1
      personalTotalRaw += raw.totalCny
      personalPeriodRaw += raw.periodCny
      personalPaidRaw += raw.paidCny
      if (raw.totalCny > 0) personalActiveCount += 1
      personalAllRows.push(row)
    }
  }

  // Ensure every orphan workspace member gets owner metadata if owner exists in rowById
  const allTeamGroups: AdminTeamConsumptionGroup[] = []
  for (const [ownerId, bucket] of teamOwnerMap.entries()) {
    const ownerRow = bucket.owner || rowById.get(ownerId) || null
    const ownerRaw = ownerRow ? (rawCnyByUserId.get(ownerRow.userId) || { totalCny: 0, periodCny: 0, paidCny: 0 }) : { totalCny: 0, periodCny: 0, paidCny: 0 }
    const membersSorted = [...bucket.members].sort((a, b) => (
      b.totalConsumedCny - a.totalConsumedCny
      || b.periodConsumedCny - a.periodConsumedCny
      || b.remainingPoints - a.remainingPoints
      || b.createdAt.localeCompare(a.createdAt)
    ))

    let membersTotalRaw = 0
    let membersPeriodRaw = 0
    let membersPaidRaw = 0
    let membersRemainingPoints = 0
    let membersTxCount = 0
    let paidOrderCount = ownerRow?.paidOrderCount ?? 0
    let activeAccounts = ownerRow && ownerRaw.totalCny > 0 ? 1 : 0
    const dateCandidates: number[] = []
    if (ownerRow?.lastActiveAt) dateCandidates.push(new Date(ownerRow.lastActiveAt).getTime())

    for (const m of membersSorted) {
      const mRaw = rawCnyByUserId.get(m.userId) || { totalCny: 0, periodCny: 0, paidCny: 0 }
      membersTotalRaw += mRaw.totalCny
      membersPeriodRaw += mRaw.periodCny
      membersPaidRaw += mRaw.paidCny
      membersRemainingPoints += m.remainingPoints
      membersTxCount += m.consumeTxCount
      paidOrderCount += m.paidOrderCount
      if (mRaw.totalCny > 0) activeAccounts += 1
      if (m.lastActiveAt) dateCandidates.push(new Date(m.lastActiveAt).getTime())
    }

    const totalRaw = ownerRaw.totalCny + membersTotalRaw
    const periodRaw = ownerRaw.periodCny + membersPeriodRaw
    const paidRaw = ownerRaw.paidCny + membersPaidRaw
    const profile = teamProfileByUserId.get(ownerId)
    const ownerRemainingPoints = ownerRow?.remainingPoints ?? 0
    const latestMs = dateCandidates.filter((n) => Number.isFinite(n)).length > 0
      ? Math.max(...dateCandidates.filter((n) => Number.isFinite(n)))
      : null

    const ownerMatches = ownerRow ? matchesRowQuery(ownerRow) : false
    const teamNameMatches = profile?.displayName ? profile.displayName.toLowerCase().includes(qLower) : false
    const matchedMember = membersSorted.some((m) => matchesRowQuery(m))
    const matchesTeam = !q || ownerMatches || teamNameMatches || matchedMember
    if (!matchesTeam) continue

    const groupObj: AdminTeamConsumptionGroup = {
      ownerUserId: ownerId,
      ownerName: ownerRow?.name || ownerId.slice(0, 8),
      teamDisplayName: profile?.displayName || ownerRow?.name || ownerId.slice(0, 8),
      phoneMasked: ownerRow?.phoneMasked ?? null,
      status: ownerRow?.status || 'active',
      seatLimit: profile?.seatLimit ?? null,
      memberCount: membersSorted.length,
      totalAccounts: (ownerRow ? 1 : 0) + membersSorted.length,
      activeConsumingAccounts: activeAccounts,
      ownerRemainingPoints,
      membersRemainingPoints,
      teamRemainingPoints: ownerRemainingPoints + membersRemainingPoints,
      ownerConsumedPoints: Math.round(ownerRaw.totalCny * 100),
      ownerConsumedCny: roundMoney(ownerRaw.totalCny, 2),
      ownerPeriodConsumedPoints: Math.round(ownerRaw.periodCny * 100),
      ownerPeriodConsumedCny: roundMoney(ownerRaw.periodCny, 2),
      membersConsumedPoints: Math.round(membersTotalRaw * 100),
      membersConsumedCny: roundMoney(membersTotalRaw, 2),
      membersPeriodConsumedPoints: Math.round(membersPeriodRaw * 100),
      membersPeriodConsumedCny: roundMoney(membersPeriodRaw, 2),
      totalConsumedPoints: Math.round(totalRaw * 100),
      totalConsumedCny: roundMoney(totalRaw, 2),
      periodConsumedPoints: Math.round(periodRaw * 100),
      periodConsumedCny: roundMoney(periodRaw, 2),
      consumeTxCount: (ownerRow?.consumeTxCount ?? 0) + membersTxCount,
      totalPaidCny: roundMoney(paidRaw, 2),
      paidOrderCount,
      lastActiveAt: latestMs ? new Date(latestMs).toISOString() : null,
      createdAt: ownerRow?.createdAt || new Date(0).toISOString(),
      matchedByMember: Boolean(q && matchedMember && !ownerMatches && !teamNameMatches),
      owner: ownerRow,
      members: membersSorted,
    }

    if (activeOnly) {
      const teamHasSpend = range.key === 'all' ? groupObj.totalConsumedCny > 0 : groupObj.periodConsumedCny > 0
      if (!teamHasSpend) continue
    }
    allTeamGroups.push(groupObj)
  }

  allTeamGroups.sort((a, b) => (
    b.totalConsumedCny - a.totalConsumedCny
    || b.periodConsumedCny - a.periodConsumedCny
    || b.teamRemainingPoints - a.teamRemainingPoints
    || b.createdAt.localeCompare(a.createdAt)
  ))

  const filteredPersonalRows = personalAllRows
    .filter((row) => matchesRowQuery(row) && (!activeOnly || hasRowPeriodOrTotalSpend(row)))
    .sort((a, b) => (
      b.totalConsumedCny - a.totalConsumedCny
      || b.periodConsumedCny - a.periodConsumedCny
      || b.remainingPoints - a.remainingPoints
      || b.createdAt.localeCompare(a.createdAt)
    ))

  const filteredAllUsers = allLedgerRows
    .filter((row) => matchesRowQuery(row) && (!activeOnly || hasRowPeriodOrTotalSpend(row)))
    .sort((a, b) => (
      b.totalConsumedCny - a.totalConsumedCny
      || b.periodConsumedCny - a.periodConsumedCny
      || b.remainingPoints - a.remainingPoints
      || b.createdAt.localeCompare(a.createdAt)
    ))

  let filteredTotalRaw = 0
  let filteredPeriodRaw = 0
  let filteredPaidRaw = 0
  let filteredActiveUsers = 0
  for (const r of filteredAllUsers) {
    const raw = rawCnyByUserId.get(r.userId) || { totalCny: 0, periodCny: 0, paidCny: 0 }
    filteredTotalRaw += raw.totalCny
    filteredPeriodRaw += raw.periodCny
    filteredPaidRaw += raw.paidCny
    if (raw.totalCny > 0) filteredActiveUsers += 1
  }

  const filteredTeamSummary = {
    totalTeams: allTeamGroups.length,
    totalMembers: allTeamGroups.reduce((s, g) => s + g.memberCount, 0),
    totalAccounts: allTeamGroups.reduce((s, g) => s + g.totalAccounts, 0),
    activeAccounts: allTeamGroups.reduce((s, g) => s + g.activeConsumingAccounts, 0),
    totalConsumedPoints: allTeamGroups.reduce((s, g) => s + g.totalConsumedPoints, 0),
    totalConsumedCny: roundMoney(allTeamGroups.reduce((s, g) => s + g.totalConsumedCny, 0), 2),
    periodConsumedPoints: allTeamGroups.reduce((s, g) => s + g.periodConsumedPoints, 0),
    periodConsumedCny: roundMoney(allTeamGroups.reduce((s, g) => s + g.periodConsumedCny, 0), 2),
    ownerConsumedPoints: allTeamGroups.reduce((s, g) => s + g.ownerConsumedPoints, 0),
    ownerConsumedCny: roundMoney(allTeamGroups.reduce((s, g) => s + g.ownerConsumedCny, 0), 2),
    membersConsumedPoints: allTeamGroups.reduce((s, g) => s + g.membersConsumedPoints, 0),
    membersConsumedCny: roundMoney(allTeamGroups.reduce((s, g) => s + g.membersConsumedCny, 0), 2),
    totalPaidCny: roundMoney(allTeamGroups.reduce((s, g) => s + g.totalPaidCny, 0), 2),
  }

  let personalFilteredTotalRaw = 0
  let personalFilteredPeriodRaw = 0
  let personalFilteredPaidRaw = 0
  let personalFilteredActive = 0
  for (const r of filteredPersonalRows) {
    const raw = rawCnyByUserId.get(r.userId) || { totalCny: 0, periodCny: 0, paidCny: 0 }
    personalFilteredTotalRaw += raw.totalCny
    personalFilteredPeriodRaw += raw.periodCny
    personalFilteredPaidRaw += raw.paidCny
    if (raw.totalCny > 0) personalFilteredActive += 1
  }

  const teamPaginated = paginateItems(allTeamGroups, params?.teamPage, params?.teamPageSize, 15)
  const personalPaginated = paginateItems(filteredPersonalRows, params?.personalPage, params?.personalPageSize, 15)

  const shareBase = range.key === 'all' ? allTotalRaw : allPeriodRaw
  const teamShareNumer = range.key === 'all' ? teamTotalRaw : teamPeriodRaw
  const personalShareNumer = range.key === 'all' ? personalTotalRaw : personalPeriodRaw
  const teamSharePct = shareBase > 0 ? roundMoney((teamShareNumer / shareBase) * 100, 1) : 0
  const personalSharePct = shareBase > 0 ? roundMoney((personalShareNumer / shareBase) * 100, 1) : 0

  return {
    range: range.key,
    summary: {
      totalUsers: filteredAllUsers.length,
      activeConsumingUsers: filteredActiveUsers,
      totalConsumedCny: roundMoney(filteredTotalRaw, 2),
      totalConsumedPoints: Math.round(filteredTotalRaw * 100),
      periodConsumedCny: roundMoney(filteredPeriodRaw, 2),
      periodConsumedPoints: Math.round(filteredPeriodRaw * 100),
      totalPaidCny: roundMoney(filteredPaidRaw, 2),
    },
    reconciliation: {
      all: {
        totalUsers: users.length,
        activeUsers: allActiveCount,
        totalConsumedPoints: Math.round(allTotalRaw * 100),
        totalConsumedCny: roundMoney(allTotalRaw, 2),
        periodConsumedPoints: Math.round(allPeriodRaw * 100),
        periodConsumedCny: roundMoney(allPeriodRaw, 2),
        totalPaidCny: roundMoney(allPaidRaw, 2),
      },
      team: {
        totalTeams: teamOwnerMap.size,
        totalMembers: Math.max(0, teamAccountCount - teamOwnerUserCount),
        totalAccounts: teamAccountCount,
        activeAccounts: teamActiveCount,
        totalConsumedPoints: Math.round(teamTotalRaw * 100),
        totalConsumedCny: roundMoney(teamTotalRaw, 2),
        periodConsumedPoints: Math.round(teamPeriodRaw * 100),
        periodConsumedCny: roundMoney(teamPeriodRaw, 2),
        ownerConsumedPoints: Math.round(teamOwnerRaw * 100),
        ownerConsumedCny: roundMoney(teamOwnerRaw, 2),
        membersConsumedPoints: Math.round(teamMembersRaw * 100),
        membersConsumedCny: roundMoney(teamMembersRaw, 2),
        totalPaidCny: roundMoney(teamPaidRaw, 2),
        sharePct: teamSharePct,
      },
      personal: {
        totalUsers: personalCount,
        activeUsers: personalActiveCount,
        totalConsumedPoints: Math.round(personalTotalRaw * 100),
        totalConsumedCny: roundMoney(personalTotalRaw, 2),
        periodConsumedPoints: Math.round(personalPeriodRaw * 100),
        periodConsumedCny: roundMoney(personalPeriodRaw, 2),
        totalPaidCny: roundMoney(personalPaidRaw, 2),
        sharePct: personalSharePct,
      },
    },
    teamLedger: {
      summary: filteredTeamSummary,
      pagination: teamPaginated.pagination,
      items: teamPaginated.items,
    },
    personalLedger: {
      summary: {
        totalUsers: filteredPersonalRows.length,
        activeUsers: personalFilteredActive,
        totalConsumedPoints: Math.round(personalFilteredTotalRaw * 100),
        totalConsumedCny: roundMoney(personalFilteredTotalRaw, 2),
        periodConsumedPoints: Math.round(personalFilteredPeriodRaw * 100),
        periodConsumedCny: roundMoney(personalFilteredPeriodRaw, 2),
        totalPaidCny: roundMoney(personalFilteredPaidRaw, 2),
      },
      pagination: personalPaginated.pagination,
      items: personalPaginated.items,
    },
    users: filteredAllUsers,
  }
}

export { paginateItems as paginateAdminLedgerItems }

export async function upsertAdminInviteIssuer(input: {
  identifier: string
  enabled: boolean
  quota?: number | null
  bonusPoints?: number
  expiresAt?: string | null
  trialDurationHours?: number | null
  trialDurationDays?: number | null
  disableUnusedOnRevoke?: boolean
  operatorId: string
}) {
  const cleanIdentifier = input.identifier.trim()
  if (!cleanIdentifier) {
    throw new ApiError('INVALID_PARAMS', { message: '请输入要开白或调整的手机号或用户名。' })
  }

  const nextTrialDurationHours = resolveTrialDurationHoursInput(input)

  let parsedExpiresAt: Date | null | undefined = undefined
  if (input.expiresAt !== undefined) {
    if (input.expiresAt === null || input.expiresAt === '') {
      parsedExpiresAt = null
    } else {
      const parsed = new Date(input.expiresAt)
      if (Number.isNaN(parsed.getTime())) {
        throw new ApiError('INVALID_PARAMS', { message: '有效期时间格式不正确。' })
      }
      parsedExpiresAt = parsed
    }
  }

  const normalizedPhone = tryNormalizeChinesePhone(cleanIdentifier)
  const targetUser = normalizedPhone
    ? await prisma.user.findUnique({
        where: { phoneHash: hashPhone(normalizedPhone) },
        select: { id: true, name: true, role: true, accountLayer: true, phoneMasked: true, phoneEncrypted: true, status: true, inviteIssuerEnabled: true, inviteIssuerQuota: true, inviteIssuerBonusPoints: true, inviteIssuerGrantedAt: true },
      })
    : await prisma.user.findFirst({
        where: { OR: [{ id: cleanIdentifier }, { name: cleanIdentifier }] },
        select: { id: true, name: true, role: true, accountLayer: true, phoneMasked: true, phoneEncrypted: true, status: true, inviteIssuerEnabled: true, inviteIssuerQuota: true, inviteIssuerBonusPoints: true, inviteIssuerGrantedAt: true },
      })

  if (!targetUser || targetUser.status === 'deleted') {
    throw new ApiError('NOT_FOUND', { message: '未找到匹配的账号，请核对手机号或用户名。' })
  }
  const role = normalizeAccountRole(targetUser.role)
  if (role === 'super_admin' || isTeamMemberAccount(targetUser)) {
    throw new ApiError('INVALID_PARAMS', { message: '仅支持给个人创作者账号或团队管理账号开白，不支持给子成员或平台超管开白。' })
  }

  let nextQuota: number | null = targetUser.inviteIssuerQuota ?? null
  if (input.quota !== undefined) {
    if (input.quota === null || input.quota === 0) {
      nextQuota = null
    } else {
      const q = Math.floor(Number(input.quota))
      if (!Number.isFinite(q) || q < 1 || q > 100_000) {
        throw new ApiError('INVALID_PARAMS', { message: '配额需为 1–100,000（或留空/0 表示不限）。' })
      }
      nextQuota = q
    }
  }

  const nextBonusPoints =
    input.bonusPoints !== undefined && Number.isFinite(Number(input.bonusPoints))
      ? Math.max(0, Math.min(100_000, Math.floor(Number(input.bonusPoints))))
      : (targetUser.inviteIssuerGrantedAt ? (targetUser.inviteIssuerBonusPoints ?? 0) : 0)

  const now = new Date()
  let disabledUnusedCount = 0
  let fixedCode: FixedInviteCodeView | null = null

  const backfilledEncryptedPhone =
    normalizedPhone && !targetUser.phoneEncrypted ? tryEncryptPhone(normalizedPhone) : null

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: targetUser.id },
      data: {
        inviteIssuerEnabled: Boolean(input.enabled),
        inviteIssuerQuota: nextQuota,
        inviteIssuerBonusPoints: nextBonusPoints,
        ...(input.enabled ? { inviteIssuerGrantedAt: now, inviteIssuerGrantedBy: input.operatorId } : {}),
        ...(backfilledEncryptedPhone ? { phoneEncrypted: backfilledEncryptedPhone } : {}),
      },
    })

    if (input.enabled) {
      if (typeof tx.platformAccessInviteCode.updateMany === 'function') {
        await tx.platformAccessInviteCode.updateMany({
          where: {
            issuerUserId: targetUser.id,
            issuerType: 'whitelisted_issuer',
            fixedOwnerUserId: null,
            status: 'active',
            redeemedByUserId: null,
          },
          data: { status: 'disabled' },
        })
      }

      fixedCode = await ensureFixedInviteCodeForIssuer({
        issuerUserId: targetUser.id,
        quota: nextQuota,
        bonusPoints: nextBonusPoints,
        ...(parsedExpiresAt !== undefined ? { expiresAt: parsedExpiresAt } : {}),
        ...(nextTrialDurationHours !== undefined ? { trialDurationHours: nextTrialDurationHours } : {}),
        status: 'active',
        tx,
        fromAdminGrant: true,
      })
    } else {
      if (typeof tx.platformAccessInviteCode.updateMany === 'function') {
        const disabledFixed = await tx.platformAccessInviteCode.updateMany({
          where: {
            fixedOwnerUserId: targetUser.id,
            status: 'active',
          },
          data: { status: 'disabled' },
        })
        disabledUnusedCount += disabledFixed.count

        if (input.disableUnusedOnRevoke) {
          const disabledLegacy = await tx.platformAccessInviteCode.updateMany({
            where: {
              issuerUserId: targetUser.id,
              fixedOwnerUserId: null,
              status: 'active',
              redeemedByUserId: null,
            },
            data: { status: 'disabled' },
          })
          disabledUnusedCount += disabledLegacy.count
        }
      }

      if (typeof tx.platformAccessInviteCode.findUnique === 'function') {
        const existingFixed = await tx.platformAccessInviteCode.findUnique({
          where: { fixedOwnerUserId: targetUser.id },
        })
        if (existingFixed && (existingFixed as { fixedOwnerUserId?: string | null }).fixedOwnerUserId === targetUser.id) {
          fixedCode = formatFixedInviteCode(existingFixed)
        }
      }
    }

    if (typeof tx.opsAuditLog?.create === 'function') {
      await tx.opsAuditLog.create({
        data: {
          operatorUserId: input.operatorId,
          scope: 'platform_admin',
          action: input.enabled ? 'invite_issuer_grant' : 'invite_issuer_revoke',
          targetType: 'user',
          targetId: targetUser.id,
          beforeJson: {
            enabled: Boolean(targetUser.inviteIssuerEnabled),
            quota: targetUser.inviteIssuerQuota ?? null,
            bonusPoints: targetUser.inviteIssuerBonusPoints ?? 0,
          },
          afterJson: {
            enabled: Boolean(input.enabled),
            quota: nextQuota,
            bonusPoints: nextBonusPoints,
            disableUnusedOnRevoke: Boolean(input.disableUnusedOnRevoke),
            disabledUnusedCount,
            fixedCodeId: fixedCode?.id ?? null,
            fixedCode: fixedCode?.code ?? null,
            trialDurationHours: fixedCode?.trialDurationHours ?? null,
          },
          reason: input.enabled ? 'Admin 开白或调整邀请码分发配额' : 'Admin 关白邀请码分发权限',
        },
      })
    }
  })

  return {
    userId: targetUser.id,
    name: targetUser.name,
    phoneMasked: normalizedPhone ?? resolveAdminPhone(targetUser),
    enabled: Boolean(input.enabled),
    quota: nextQuota,
    bonusPoints: nextBonusPoints,
    disabledUnusedCount,
    fixedCode,
  }
}
