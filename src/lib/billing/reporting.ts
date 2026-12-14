import { logInfo as _ulogInfo, logError as _ulogError } from '@/lib/logging/core'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import {
  isInternalBalanceTransactionRecord,
  isInternalUsageCostRecord,
  parseJsonRecord,
} from '@/lib/workspace/internal-record-visibility'
import { getServiceLlmConfig } from '@/lib/service-config'
import { getAccountActorContext } from '@/lib/account/request-context'
import type { ApiType, UsageUnit } from './cost'
import { BillingOperationError } from './errors'
import { toMoneyNumber } from './money'

interface RecordParams {
  projectId: string
  userId: string
  action: string
  metadata?: Record<string, unknown>
}

interface PureRecordParams extends RecordParams {
  apiType: ApiType
  model: string
  quantity: number
  unit: UsageUnit
  cost: number
  balanceAfter: number
  freezeId?: string
  episodeId?: string | null
  taskType?: string | null
}

// `video-repaint` is a pseudo-project: the 转绘 tool bills against a constant and has
// no projects row, so it must stay out of project-scoped usage records.
const VIRTUAL_PROJECT_IDS = new Set([
  'asset-hub',
  'global-asset-hub',
  'system',
  'video-repaint',
  'home-ai-write',
  'super-agent',
  'super-agent-story-expand',
  'style-reference-analysis',
  'skill-studio',
])
const DEFAULT_BILLING_PAGE = 1
const DEFAULT_BILLING_PAGE_SIZE = 20
const MAX_BILLING_PAGE_SIZE = 100
const MAX_BILLING_PAGE = 1000
const MAX_FALLBACK_COST_DETAILS_TAKE = 2000

function isProjectScoped(projectId: string): boolean {
  return Boolean(projectId && !VIRTUAL_PROJECT_IDS.has(projectId) && !projectId.startsWith('assistant:'))
}

export function normalizeBillingPagination(page: unknown, pageSize: unknown) {
  const parsedPage = typeof page === 'number' ? page : Number.parseInt(String(page ?? ''), 10)
  const parsedPageSize = typeof pageSize === 'number' ? pageSize : Number.parseInt(String(pageSize ?? ''), 10)
  const normalizedPage = Number.isFinite(parsedPage) && parsedPage > 0
    ? Math.min(MAX_BILLING_PAGE, Math.floor(parsedPage))
    : DEFAULT_BILLING_PAGE
  const normalizedPageSize = Number.isFinite(parsedPageSize) && parsedPageSize > 0
    ? Math.min(MAX_BILLING_PAGE_SIZE, Math.floor(parsedPageSize))
    : DEFAULT_BILLING_PAGE_SIZE

  return {
    page: normalizedPage,
    pageSize: normalizedPageSize,
  }
}

function resolveRouteMetadataForBilling(
  modelKey: string,
  metadata?: Record<string, unknown>,
): { displayName: string | null; runtimeModelKey: string | null } {
  const rawSnapshot = metadata?.__pricingSnapshot
  const snapshot = rawSnapshot && typeof rawSnapshot === 'object' && !Array.isArray(rawSnapshot)
    ? (rawSnapshot as { displayName?: unknown; runtimeModelKey?: unknown })
    : null
  const snapDisplayName = typeof snapshot?.displayName === 'string' && snapshot.displayName.trim()
    ? snapshot.displayName.trim()
    : null
  const snapRuntimeKey = typeof snapshot?.runtimeModelKey === 'string' && snapshot.runtimeModelKey.trim()
    ? snapshot.runtimeModelKey.trim()
    : null
  const key = (modelKey || '').trim()
  if (!key) return { displayName: snapDisplayName, runtimeModelKey: snapRuntimeKey }
  const llm = getServiceLlmConfig()
  const viewer = getAccountActorContext()
  const actorId = (viewer?.actorId || '').trim()
  const ownerId = (viewer?.workspaceOwnerId || '').trim()
  const overrides = llm?.customerRouteOverrides
  const overrideEntry = (actorId ? overrides?.[actorId]?.[key] : undefined)
    || (ownerId ? overrides?.[ownerId]?.[key] : undefined)
  const route = llm?.catalogRoutes?.find((entry) => entry.key === key)
  const displayName = snapDisplayName || overrideEntry?.displayName?.trim() || route?.displayName?.trim() || null
  const legacyOverrideTarget = (actorId ? llm?.customerModelRoutingOverrides?.[actorId]?.[key] : '')
    || (ownerId ? llm?.customerModelRoutingOverrides?.[ownerId]?.[key] : '')
  const runtimeModelKey = snapRuntimeKey
    || overrideEntry?.targetModelKey?.trim()
    || legacyOverrideTarget?.trim()
    || route?.targetModelKey?.trim()
    || llm?.modelRouting?.[key]?.trim()
    || (key.includes('::') && !key.startsWith('nori::') && !key.startsWith('team::') ? key : null)
  return { displayName, runtimeModelKey: runtimeModelKey || null }
}

/**
 * 从计费参数中提取展示用的详细信息，序列化为 JSON 存入 billingMeta
 * 前端按 unit 字段决定展示方式：
 *   image  → "3张 · 2K"
 *   video  → "5秒 · 720p"
 *   token  → "1500 tokens"
 *   second → "30秒"
 *   call   → "1次"
 */
export function buildBillingMeta(params: {
  quantity: number
  unit: string
  model: string
  apiType: string
  metadata?: Record<string, unknown>
}): string {
  // 尝试从 model composite ID 提取短名 "provider:xxx::model" → "model"，优先展示后台自定义 displayName
  const { displayName, runtimeModelKey } = resolveRouteMetadataForBilling(params.model, params.metadata)
  const modelShort = params.model.includes('::')
    ? params.model.split('::').pop() ?? params.model
    : params.model

  const meta: Record<string, unknown> = {
    quantity: params.quantity,
    unit: params.unit,
    model: displayName || modelShort,
    modelKey: params.model,
    ...(displayName ? { displayName } : {}),
    ...(runtimeModelKey ? { runtimeModelKey } : {}),
    apiType: params.apiType,
  }
  if (typeof params.metadata?.quotaUserId === 'string') meta.quotaUserId = params.metadata.quotaUserId
  if (typeof params.metadata?.upstreamCost === 'number' && Number.isFinite(params.metadata.upstreamCost)) {
    meta.upstreamCost = params.metadata.upstreamCost
  }
  if (typeof params.metadata?.actualCost === 'number' && Number.isFinite(params.metadata.actualCost)) {
    meta.actualCost = params.metadata.actualCost
  }

  if (typeof params.metadata?.taskId === 'string' && params.metadata.taskId.trim()) {
    meta.taskId = params.metadata.taskId.trim()
  }
  if (typeof params.metadata?.billingKey === 'string' && params.metadata.billingKey.trim()) {
    meta.billingKey = params.metadata.billingKey.trim()
  }
  if (typeof params.metadata?.virtualProjectId === 'string' && params.metadata.virtualProjectId.trim()) {
    meta.virtualProjectId = params.metadata.virtualProjectId.trim()
  }

  // 从 pricingSelections 提取 capability 字段（图片分辨率、视频时长/分辨率等）
  const selections = params.metadata?.pricingSelections
  if (selections && typeof selections === 'object') {
    const sel = selections as Record<string, unknown>
    if (sel.resolution) meta.resolution = sel.resolution
    if (sel.duration) meta.duration = sel.duration
    if (sel.generateAudio !== undefined) meta.generateAudio = sel.generateAudio
    if (sel.generationMode) meta.generationMode = sel.generationMode
  }

  // 文本计费的 token 信息（优先使用实际消耗 token，再回退预估 token）
  const inputTokens = params.metadata?.actualInputTokens ?? params.metadata?.inputTokens
  const outputTokens = params.metadata?.actualOutputTokens ?? params.metadata?.outputTokens
  if (typeof inputTokens === 'number' && Number.isFinite(inputTokens) && inputTokens > 0) {
    meta.inputTokens = inputTokens
  }
  if (typeof outputTokens === 'number' && Number.isFinite(outputTokens) && outputTokens > 0) {
    meta.outputTokens = outputTokens
  }

  // 实际使用的模型列表（复合模型场景）
  if (Array.isArray(params.metadata?.actualModels) && (params.metadata.actualModels as unknown[]).length > 0) {
    meta.actualModels = params.metadata.actualModels
  }

  return JSON.stringify(meta)
}

export async function recordUsageCostOnly(
  txOrPrisma: Prisma.TransactionClient | typeof prisma,
  params: PureRecordParams,
): Promise<void> {
  const hasProject = isProjectScoped(params.projectId)

  if (hasProject) {
    const project = await txOrPrisma.project.findUnique({
      where: { id: params.projectId },
      select: { id: true },
    })
    if (!project) {
      throw new BillingOperationError('BILLING_INVALID_PROJECT', `project not found for billing: ${params.projectId}`, {
        projectId: params.projectId,
        action: params.action,
        apiType: params.apiType,
      })
    }

    const intQuantity = Math.max(0, Math.round(Number.isFinite(params.quantity) ? params.quantity : 0))
    const storedMetadata = intQuantity !== params.quantity
      ? { ...(params.metadata || {}), exactQuantity: params.quantity }
      : params.metadata

    await txOrPrisma.usageCost.create({
      data: {
        projectId: params.projectId,
        userId: params.userId,
        apiType: params.apiType,
        model: params.model,
        action: params.action,
        quantity: intQuantity,
        unit: params.unit,
        cost: params.cost,
        metadata: storedMetadata ? JSON.stringify(storedMetadata) : null,
      },
    })
  } else {
    _ulogInfo(`[计费] 跳过 UsageCost 记录 (projectId=${params.projectId})，仅记录流水`)
  }

  const billingMetaParams = !hasProject && params.projectId
    ? {
        ...params,
        metadata: {
          ...(params.metadata || {}),
          virtualProjectId: params.projectId,
        },
      }
    : params

  await txOrPrisma.balanceTransaction.create({
    data: {
      userId: params.userId,
      type: 'consume',
      amount: -params.cost,
      balanceAfter: params.balanceAfter,
      description: `${params.action} - ${params.model}${hasProject ? '' : ' (Asset Hub)'}`,
      relatedId: params.freezeId || null,
      freezeId: params.freezeId || null,
      projectId: hasProject ? params.projectId : null,
      episodeId: params.episodeId || null,
      taskType: params.taskType || params.action || null,
      billingMeta: buildBillingMeta(billingMetaParams),
    },
  })

  _ulogInfo(`[计费] ${params.action} - ${params.model} - ¥${params.cost.toFixed(4)} (已记录${hasProject ? '' : '，无项目归属'})`)
}

export async function getProjectTotalCost(projectId: string): Promise<number> {
  try {
    const records = await prisma.usageCost.findMany({
      where: { projectId },
    })
    return records
      .filter((item) => !isInternalUsageCostRecord(item))
      .reduce((sum, item) => sum + toMoneyNumber(item.cost), 0)
  } catch (error) {
    _ulogError('[计费] 查询项目总费用失败:', error)
    return 0
  }
}

const INTERNAL_BILLING_META_KEYS = new Set([
  'upstreamCost',
  'actualCost',
  'runtimeModelKey',
  '__pricingSnapshot',
])

export function stripInternalBillingMetadata<T>(value: T, isInternalViewer = false): T {
  if (isInternalViewer || value === null || value === undefined) return value
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const cleaned = stripInternalBillingMetadata(parsed as Record<string, unknown>, false)
        return JSON.stringify(cleaned) as unknown as T
      }
    } catch {
      // Not JSON; return as-is.
    }
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripInternalBillingMetadata(item, false)) as unknown as T
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (INTERNAL_BILLING_META_KEYS.has(k)) continue
      out[k] = stripInternalBillingMetadata(v, false)
    }
    return out as T
  }
  return value
}

export async function getProjectCostDetails(projectId: string, options?: { isInternalViewer?: boolean }) {
  const isInternalViewer = options?.isInternalViewer === true
  const recordsRaw = await prisma.usageCost.findMany({
    where: { projectId },
    orderBy: { createdAt: 'desc' },
  })

  const records = recordsRaw.filter((item) => !isInternalUsageCostRecord(item))
  const byTypeMap = new Map<string, { apiType: string; _sum: { cost: number }; _count: number }>()
  const byActionMap = new Map<string, { action: string; _sum: { cost: number }; _count: number }>()
  let total = 0

  for (const item of records) {
    const cost = toMoneyNumber(item.cost)
    total += cost
    const typeRow = byTypeMap.get(item.apiType) || { apiType: item.apiType, _sum: { cost: 0 }, _count: 0 }
    typeRow._sum.cost += cost
    typeRow._count += 1
    byTypeMap.set(item.apiType, typeRow)

    const actionRow = byActionMap.get(item.action) || { action: item.action, _sum: { cost: 0 }, _count: 0 }
    actionRow._sum.cost += cost
    actionRow._count += 1
    byActionMap.set(item.action, actionRow)
  }

  const recentRecords = records.slice(0, 50).map((item) => ({
    ...item,
    cost: toMoneyNumber(item.cost),
    metadata: stripInternalBillingMetadata(item.metadata, isInternalViewer),
  }))

  return {
    total,
    byType: Array.from(byTypeMap.values()),
    byAction: Array.from(byActionMap.values()),
    recentRecords,
  }
}

type VirtualBalanceTxRow = {
  id: string
  userId: string
  type: string
  amount: unknown
  description: string | null
  projectId: string | null
  taskType: string | null
  billingMeta: string | null
  createdAt: Date
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function inferVirtualProjectIdFromTx(row: Pick<VirtualBalanceTxRow, 'taskType' | 'description'>, meta: Record<string, unknown> | null): string {
  const fromMeta = readNonEmptyString(meta?.virtualProjectId)
  if (fromMeta) return fromMeta
  const taskType = (row.taskType || '').toLowerCase()
  if (taskType.startsWith('video_repaint')) return 'video-repaint'
  if (taskType.startsWith('asset_hub')) return 'asset-hub'
  if (taskType.startsWith('assistant_')) return `assistant:${taskType.slice('assistant_'.length)}`
  if (taskType.includes('story_expand')) return 'home-ai-write'
  if (taskType.includes('style_reference')) return 'style-reference-analysis'
  return 'workspace-service'
}

function translateUsageWhereToVirtualTxWhere(
  userId: string,
  usageWhere?: Record<string, unknown>,
): Prisma.BalanceTransactionWhereInput {
  const baseConstraint: Prisma.BalanceTransactionWhereInput = { type: 'consume', projectId: null }
  if (!usageWhere) return { userId, ...baseConstraint }
  const orList = (usageWhere as { OR?: Array<Record<string, unknown>> }).OR
  if (Array.isArray(orList)) {
    const translatedOr: Prisma.BalanceTransactionWhereInput[] = []
    for (const clause of orList) {
      const clauseUserId = typeof clause.userId === 'string' ? clause.userId : undefined
      const metaObj = clause.metadata as { contains?: unknown } | undefined
      const metaContains = typeof metaObj?.contains === 'string' ? metaObj.contains : undefined
      if (clauseUserId && metaContains) {
        translatedOr.push({ userId: clauseUserId, billingMeta: { contains: metaContains } })
      } else if (clauseUserId) {
        translatedOr.push({ userId: clauseUserId })
      }
    }
    if (translatedOr.length > 0) {
      return { AND: [baseConstraint, { OR: translatedOr }] }
    }
  }
  const rawUserId = (usageWhere as { userId?: unknown }).userId
  if (typeof rawUserId === 'string' || (rawUserId && typeof rawUserId === 'object')) {
    return { userId: rawUserId as string | Prisma.StringFilter, ...baseConstraint }
  }
  return { userId, ...baseConstraint }
}

async function readVirtualConsumeTransactions(
  userId: string,
  usageWhere?: Record<string, unknown>,
): Promise<VirtualBalanceTxRow[]> {
  const txFindMany = (prisma as unknown as {
    balanceTransaction?: { findMany?: (args: unknown) => Promise<VirtualBalanceTxRow[]> }
  }).balanceTransaction?.findMany
  if (typeof txFindMany !== 'function') return []
  const rows = await txFindMany({
    where: translateUsageWhereToVirtualTxWhere(userId, usageWhere),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: MAX_FALLBACK_COST_DETAILS_TAKE,
    select: {
      id: true,
      userId: true,
      type: true,
      amount: true,
      description: true,
      projectId: true,
      taskType: true,
      billingMeta: true,
      createdAt: true,
    },
  })
  if (!Array.isArray(rows)) return []
  return rows.filter(
    (item) => item && item.projectId === null && item.type === 'consume' && !isInternalBalanceTransactionRecord(item),
  )
}

function mapVirtualTxToCostDetailRecord(row: VirtualBalanceTxRow, isInternalViewer: boolean) {
  const meta = parseJsonRecord(row.billingMeta)
  const quantityNum = Number(meta?.quantity ?? 1)
  return {
    id: `tx-${row.id}`,
    projectId: inferVirtualProjectIdFromTx(row, meta),
    userId: row.userId,
    apiType: readNonEmptyString(meta?.apiType) || 'other',
    model: readNonEmptyString(meta?.modelKey) || readNonEmptyString(meta?.model) || 'unknown',
    action: row.taskType || 'workspace_service',
    quantity: Number.isFinite(quantityNum) ? Math.max(0, Math.round(quantityNum)) : 1,
    unit: readNonEmptyString(meta?.unit) || 'call',
    cost: Math.abs(toMoneyNumber(row.amount as Parameters<typeof toMoneyNumber>[0])),
    metadata: stripInternalBillingMetadata(row.billingMeta, isInternalViewer),
    createdAt: row.createdAt,
  }
}

export async function getUserCostSummary(userId: string, where?: Prisma.UsageCostWhereInput) {
  try {
    const [recordsRaw, virtualTxs] = await Promise.all([
      prisma.usageCost.findMany({
        where: where ?? { userId },
      }),
      readVirtualConsumeTransactions(userId, where as Record<string, unknown> | undefined),
    ])
    const records = recordsRaw.filter((item) => !isInternalUsageCostRecord(item))
    const byProjectMap = new Map<string, { projectId: string; _sum: { cost: number }; _count: number }>()
    let total = 0
    for (const item of records) {
      const cost = toMoneyNumber(item.cost)
      total += cost
      const row = byProjectMap.get(item.projectId) || { projectId: item.projectId, _sum: { cost: 0 }, _count: 0 }
      row._sum.cost += cost
      row._count += 1
      byProjectMap.set(item.projectId, row)
    }
    for (const tx of virtualTxs) {
      const cost = Math.abs(toMoneyNumber(tx.amount as Parameters<typeof toMoneyNumber>[0]))
      const virtualProjectId = inferVirtualProjectIdFromTx(tx, parseJsonRecord(tx.billingMeta))
      total += cost
      const row = byProjectMap.get(virtualProjectId) || { projectId: virtualProjectId, _sum: { cost: 0 }, _count: 0 }
      row._sum.cost += cost
      row._count += 1
      byProjectMap.set(virtualProjectId, row)
    }

    return {
      total,
      byProject: Array.from(byProjectMap.values()),
    }
  } catch (error) {
    _ulogError('[计费] 查询用户费用汇总失败:', error)
    return {
      total: 0,
      byProject: [],
    }
  }
}

export async function getVisibleUserTotalSpent(
  userId: string,
  where?: Prisma.BalanceTransactionWhereInput,
): Promise<number> {
  const records = await prisma.balanceTransaction.findMany({
    where: where ?? { userId, type: 'consume' },
    select: {
      amount: true,
      taskType: true,
      description: true,
      billingMeta: true,
    },
  })

  return records
    .filter((item) => !isInternalBalanceTransactionRecord(item))
    .reduce((sum, item) => sum + Math.abs(toMoneyNumber(item.amount)), 0)
}

const INTERNAL_USAGE_COST_SQL_TOKENS = [
  'NORI_AGENT',
  'super_agent',
  'super-agent',
  'super agent',
  '自动创作模式',
] as const

function buildVisibleUsageCostWhere(
  baseWhere: Record<string, unknown>,
  excludedProjectIds?: ReadonlySet<string>,
): Prisma.UsageCostWhereInput {
  const andConditions: Prisma.UsageCostWhereInput[] = [baseWhere as Prisma.UsageCostWhereInput]
  for (const token of INTERNAL_USAGE_COST_SQL_TOKENS) {
    andConditions.push(
      { action: { not: { contains: token } } },
      { apiType: { not: { contains: token } } },
      { model: { not: { contains: token } } },
      { OR: [{ metadata: null }, { metadata: { not: { contains: token } } }] },
    )
  }
  if (excludedProjectIds && excludedProjectIds.size > 0) {
    andConditions.push({ projectId: { notIn: Array.from(excludedProjectIds) } })
  }
  return { AND: andConditions }
}

export async function getUserCostDetails(
  userId: string,
  page = 1,
  pageSize = 20,
  extraWhere?: Record<string, unknown>,
  resolveHiddenProjectIds?: (projectIds: string[]) => Promise<ReadonlySet<string>>,
  options?: { isInternalViewer?: boolean },
) {
  const isInternalViewer = options?.isInternalViewer === true
  const pagination = normalizeBillingPagination(page, pageSize)
  const skip = (pagination.page - 1) * pagination.pageSize
  const baseWhere = extraWhere ?? { userId }

  const usageCostClient = prisma.usageCost as typeof prisma.usageCost & {
    count?: typeof prisma.usageCost.count
  }

  const virtualTxs = await readVirtualConsumeTransactions(userId, extraWhere)
  const virtualRecords = virtualTxs.map((tx) => mapVirtualTxToCostDetailRecord(tx, isInternalViewer))

  // Push internal-marker exclusion & hidden-project filtering down to SQL when Prisma count is available.
  if (typeof usageCostClient.count === 'function') {
    const initialWhere = buildVisibleUsageCostWhere(baseWhere)
    let hiddenProjectIds: ReadonlySet<string> | null = null
    if (resolveHiddenProjectIds) {
      const distinctProjects = await prisma.usageCost.findMany({
        where: initialWhere,
        distinct: ['projectId'],
        select: { projectId: true },
        take: 5000,
      })
      const candidateProjectIds = distinctProjects
        .map((item) => item.projectId)
        .filter((id): id is string => Boolean(id))
      if (candidateProjectIds.length > 0) {
        hiddenProjectIds = await resolveHiddenProjectIds(candidateProjectIds)
      }
    }

    const finalWhere = buildVisibleUsageCostWhere(baseWhere, hiddenProjectIds ?? undefined)
    if (virtualRecords.length === 0) {
      const [total, pageRows] = await Promise.all([
        usageCostClient.count({ where: finalWhere }),
        prisma.usageCost.findMany({
          where: finalWhere,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip,
          take: pagination.pageSize,
        }),
      ])

      const records = pageRows
        .filter((item) => !isInternalUsageCostRecord(item))
        .map((item) => ({
          ...item,
          cost: toMoneyNumber(item.cost),
          metadata: stripInternalBillingMetadata(item.metadata, isInternalViewer),
        }))

      return {
        records,
        total,
        page: pagination.page,
        pageSize: pagination.pageSize,
        totalPages: Math.ceil(total / pagination.pageSize),
      }
    }

    const mergeWindow = Math.min(MAX_FALLBACK_COST_DETAILS_TAKE, skip + pagination.pageSize)
    const [usageCostCount, mergedCostRows] = await Promise.all([
      usageCostClient.count({ where: finalWhere }),
      prisma.usageCost.findMany({
        where: finalWhere,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: mergeWindow,
      }),
    ])
    const visibleCostRecords = mergedCostRows
      .filter((item) => !isInternalUsageCostRecord(item))
      .map((item) => ({
        ...item,
        cost: toMoneyNumber(item.cost),
        metadata: stripInternalBillingMetadata(item.metadata, isInternalViewer),
      }))
    const combined = [...visibleCostRecords, ...virtualRecords].sort(
      (left, right) => right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id),
    )
    const total = usageCostCount + virtualRecords.length
    return {
      records: combined.slice(skip, skip + pagination.pageSize),
      total,
      page: pagination.page,
      pageSize: pagination.pageSize,
      totalPages: Math.ceil(total / pagination.pageSize),
    }
  }

  const fallbackWhere = buildVisibleUsageCostWhere(baseWhere)
  const fallbackTake = Math.min(
    MAX_FALLBACK_COST_DETAILS_TAKE,
    Math.max(50, pagination.pageSize * (pagination.page + 1)),
  )
  const recordsRaw = await prisma.usageCost.findMany({
    where: fallbackWhere,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: fallbackTake,
  })
  const nonInternal = recordsRaw.filter((item) => !isInternalUsageCostRecord(item))
  const hiddenProjectIds = resolveHiddenProjectIds
    ? await resolveHiddenProjectIds(nonInternal.map((item) => item.projectId).filter((id): id is string => Boolean(id)))
    : null
  const visibleRecords = hiddenProjectIds && hiddenProjectIds.size > 0
    ? nonInternal.filter((item) => !item.projectId || !hiddenProjectIds.has(item.projectId))
    : nonInternal
  const formattedVisible = visibleRecords.map((item) => ({
    ...item,
    cost: toMoneyNumber(item.cost),
    metadata: stripInternalBillingMetadata(item.metadata, isInternalViewer),
  }))
  const combined = virtualRecords.length > 0
    ? [...formattedVisible, ...virtualRecords].sort(
        (left, right) => right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id),
      )
    : formattedVisible
  const total = combined.length
  const records = combined.slice(skip, skip + pagination.pageSize)

  return {
    records,
    total,
    page: pagination.page,
    pageSize: pagination.pageSize,
    totalPages: Math.ceil(total / pagination.pageSize),
  }
}
