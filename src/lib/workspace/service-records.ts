import { prisma } from '@/lib/prisma'
import type { Prisma } from '@prisma/client'
import type { AuthSession } from '@/lib/api-auth'
import { logWarn } from '@/lib/logging/core'
import { findHiddenProjectIds, projectReadScopeWhere } from '@/lib/collaboration/access'
import { getBalance } from '@/lib/billing'
import {
  getVisibleUserTotalSpent,
  stripInternalBillingMetadata,
} from '@/lib/billing/reporting'
import { isInternalBillingViewer } from '@/lib/billing/internal-viewer'
import {
  consumeTransactionWhere,
  isManagerPaid,
  resolveRecordScope,
  taskWhere,
  transactionWhere,
  usageCostWhere,
  type RecordScope,
} from '@/lib/billing/actor-scope'
import { BILLING_CURRENCY } from '@/lib/billing/currency'
import { toMoneyNumber } from '@/lib/billing/money'
import { cnyToPoints } from '@/lib/billing/credit-policy'
import { calculateUsageCost } from '@/lib/platform-services/usage-cost'
import { normalizeTaskError } from '@/lib/errors/normalize'
import { listBuiltinPricingCatalog, type PricingApiType } from '@/lib/model-pricing/catalog'
import { resolveModelDisplayNameMapForKeys } from '@/lib/batch-workflow/model-display-names'
import { composeModelKey } from '@/lib/model-config-contract'
import { MODEL_PRESETS } from '@/lib/model-provider-contract'
import { getPlatformServiceConfigResponse, type PlatformServiceConfigResponse } from '@/lib/platform-services/config'
import { isInternalModelViewer, providerModelDisplayName } from '@/lib/platform-services/model-selection'
import { parseTeamModelKey } from '@/lib/platform-services/team-model-mappings-contract'
import { BUILTIN_PRICING_VERSION } from '@/lib/model-pricing/version'
import {
  containsInternalRecordMarker,
  isInternalBalanceTransactionRecord,
  isInternalUsageCostRecord,
  parseJsonRecord,
} from './internal-record-visibility'

const API_TYPES: PricingApiType[] = ['text', 'image', 'video', 'voice', 'voice-design', 'lip-sync']

const BILLABLE_TASK_HINTS = [
  'video',
  'image',
  'storyboard',
  'character',
  'location',
  'voice',
  'tts',
  'asset',
  'seedance',
]

const SERVICE_CONFIGS = [
  { id: 'video', apiType: 'video', matcher: /video|seedance/i, unitCost: 6 },
  { id: 'image', apiType: 'image', matcher: /image|storyboard|character|location/i, unitCost: 1 },
  { id: 'voice', apiType: 'voice', matcher: /voice|tts|audio/i, unitCost: 2 },
  { id: 'text', apiType: 'text', matcher: /script|clip|analysis|llm|text/i, unitCost: 1 },
] as const

const ACTION_KEY_PATTERN = /^[a-z][a-z0-9_]*$/

type ServiceTask = Awaited<ReturnType<typeof readTaskRows>>[number]
type UsageCostRow = Awaited<ReturnType<typeof readUsageCosts>>[number]
export interface BuildServiceRecordsOverviewOptions {
  limit?: number
  actorId?: string | null
  session?: AuthSession
}

function extractActionFromDescription(description: string | null): string | null {
  if (!description) return null
  const cleaned = description.replace(/^\[SHADOW\]\s*/i, '').trim()
  const firstPart = cleaned.split(' - ')[0].trim()
  if (ACTION_KEY_PATTERN.test(firstPart)) return firstPart
  return null
}

function taskErrorMessage(task: { error?: { message?: string | null } | null; errorMessage?: string | null }) {
  return task.error?.message || task.errorMessage || ''
}

function isInternalTask(task: { type: string; targetType: string; error?: { message?: string | null } | null; errorMessage?: string | null }) {
  return containsInternalRecordMarker(task.type, task.targetType, taskErrorMessage(task))
}

function isInternalUsageCost(row: UsageCostRow) {
  return isInternalUsageCostRecord(row)
}

function isInternalTransaction(row: {
  taskType?: string | null
  description?: string | null
  billingMeta?: string | null
}) {
  return isInternalBalanceTransactionRecord(row)
}

function taskTimestamp(task: {
  finishedAt?: string | null
  updatedAt: string
  startedAt?: string | null
  queuedAt?: string | null
  createdAt: string
}) {
  return task.finishedAt || task.updatedAt || task.startedAt || task.queuedAt || task.createdAt
}

const CST_OFFSET_MS = 8 * 60 * 60 * 1_000
const SERVICE_REPORT_QUERY_LIMIT = 5_000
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
  'workspace-service',
])

function isVirtualProjectId(projectId: string | null | undefined): boolean {
  const trimmed = typeof projectId === 'string' ? projectId.trim() : ''
  return Boolean(trimmed && (VIRTUAL_PROJECT_IDS.has(trimmed) || trimmed.startsWith('assistant:')))
}

function virtualProjectLabel(projectId: string | null | undefined): string {
  const trimmed = typeof projectId === 'string' ? projectId.trim() : ''
  if (!trimmed) return '工作区服务'
  if (trimmed === 'video-repaint') return '视频转绘'
  if (trimmed === 'asset-hub' || trimmed === 'global-asset-hub') return '资产中心'
  if (trimmed === 'home-ai-write') return 'AI 写作'
  if (trimmed.startsWith('assistant:')) return '智能助手'
  if (trimmed === 'style-reference-analysis') return '画风参考分析'
  return '工作区服务'
}

function taskDay(task: ServiceTask) {
  const date = new Date(taskTimestamp(task))
  if (Number.isNaN(date.getTime())) return '-'
  return reportDay(date)
}

function usageCostDay(row: UsageCostRow) {
  return reportDay(row.createdAt)
}

function isBillableTask(task: ServiceTask) {
  const text = `${task.type} ${task.targetType}`.toLowerCase()
  return task.status === 'completed' && BILLABLE_TASK_HINTS.some((hint) => text.includes(hint))
}

function estimateUnits(task: ServiceTask) {
  if (!isBillableTask(task)) return 0
  const text = `${task.type} ${task.targetType}`.toLowerCase()
  if (text.includes('video') || text.includes('seedance')) return 6
  if (text.includes('voice') || text.includes('tts')) return 2
  if (text.includes('image') || text.includes('storyboard') || text.includes('character') || text.includes('location')) return 1
  return 1
}

function pricingAmounts(entry: ReturnType<typeof listBuiltinPricingCatalog>[number]) {
  if (entry.pricing.mode === 'flat') return [entry.pricing.flatAmount ?? 0]
  return (entry.pricing.tiers || []).map((tier) => tier.amount)
}

function normalizeTaskLimit(value: number | undefined) {
  if (!Number.isFinite(value)) return 80
  return Math.min(Math.max(Math.floor(value ?? 80), 1), 200)
}

function resolveTaskReadLimit(visibleLimit: number) {
  return Math.min(Math.max(visibleLimit * 5, visibleLimit), 500)
}

async function readTaskRows(scope: RecordScope, take = 80) {
  const tasks = await prisma.task.findMany({
    where: taskWhere(scope),
    orderBy: { createdAt: 'desc' },
    take,
  })

  return tasks.map((task) => ({
    ...task,
    queuedAt: task.queuedAt?.toISOString() ?? null,
    startedAt: task.startedAt?.toISOString() ?? null,
    finishedAt: task.finishedAt?.toISOString() ?? null,
    heartbeatAt: task.heartbeatAt?.toISOString() ?? null,
    enqueuedAt: task.enqueuedAt?.toISOString() ?? null,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
    error: normalizeTaskError(task.errorCode, task.errorMessage),
  }))
}

async function readUsageCosts(scope: RecordScope) {
  return await prisma.usageCost.findMany({
    where: usageCostWhere(scope),
    orderBy: { createdAt: 'desc' },
    take: 5_000,
  })
}

type ReportProject = {
  id: string
  name: string
  workId: string
  work: { id: string; name: string }
}

type ReportAccount = {
  id: string
  name: string
  role: string
  roleLabel: string | null
}

type RawServiceUsage = {
  id: bigint | number | string
  userId: string | null
  projectId: string | null
  modelKey: string | null
  serviceType: string
  operation: string
  status: string
  inputTokens: number
  outputTokens: number
  units: number | { toString(): string }
  metadata?: unknown
  createdAt: Date
}

function reportDay(value: Date) {
  return new Date(value.getTime() + CST_OFFSET_MS).toISOString().slice(0, 10)
}

function reportApiType(value: string) {
  if (value === 'llm' || value === 'video-repaint') return 'text'
  if (value === 'audio') return 'voice'
  return value || 'other'
}

const OPAQUE_TEAM_ALIAS_RE = /^(?:team::)?m_[a-z0-9_-]{4,}$/i
const UPSTREAM_PROVIDER_LABEL_PREFIX_RE = /^(?:OpenLux|Kuaizi|TopenRouter|火山方舟 Ark|Ark|BopBop|ByteStream|HuiMeng|AILink)\s*·\s*/i
const UPSTREAM_PROVIDER_LABEL_SUFFIX_RE = /[（(](?:TopenRouter|OpenLux|BopBop|ByteStream|Kuaizi|HuiMeng|AILink)[）)]\s*$/i

function stripUpstreamProviderDecoration(label: string): string {
  return label
    .replace(UPSTREAM_PROVIDER_LABEL_PREFIX_RE, '')
    .replace(UPSTREAM_PROVIDER_LABEL_SUFFIX_RE, '')
    .trim()
}

function reportModelLabel(value: string | null) {
  const source = value?.trim() || '未记录模型'
  if (OPAQUE_TEAM_ALIAS_RE.test(source)) return '团队自定义模型'
  const last = source.includes('::') ? source.split('::').pop() || source : source
  if (OPAQUE_TEAM_ALIAS_RE.test(last)) return '团队自定义模型'
  return last.replace(/^ep-[a-z0-9-]+$/i, '方舟接入点').replace(/[-_]+/g, ' ')
}

function estimateServiceUsageCost(row: RawServiceUsage) {
  return calculateUsageCost({
    modelKey: row.modelKey,
    serviceType: row.serviceType,
    operation: row.operation,
    status: row.status,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    units: row.units,
    metadata: row.metadata,
  })
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value) return null
  if (typeof value === 'string') return parseJsonRecord(value)
  if (typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  return null
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function positiveFiniteNumber(value: unknown): number | null {
  const numeric = Number(value)
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null
}

function extractCandidateModels(model: string | null | undefined, meta: Record<string, unknown> | null): Set<string> {
  const candidates = new Set<string>()
  const add = (value: unknown) => {
    const normalized = nonEmptyString(value)
    if (normalized) candidates.add(normalized)
  }
  add(model)
  const snapshot = asRecord(meta?.__pricingSnapshot)
  const selections = asRecord(meta?.pricingSelections)
  const selectionSnapshot = asRecord(selections?.__pricingSnapshot)
  add(snapshot?.businessModelKey)
  add(snapshot?.runtimeModelKey)
  add(selectionSnapshot?.businessModelKey)
  add(selectionSnapshot?.runtimeModelKey)
  add(meta?.businessModelKey)
  add(meta?.runtimeModelKey)
  if (Array.isArray(meta?.actualModels)) {
    for (const item of meta.actualModels) add(item)
  }
  return candidates
}

function modelsOverlap(left: Set<string>, right: Set<string>): boolean {
  for (const key of left) {
    if (right.has(key)) return true
  }
  return false
}

function extractVideoDurationSeconds(row: Pick<UsageCostRow, 'apiType' | 'unit' | 'quantity'>, meta: Record<string, unknown> | null): number {
  if (reportApiType(row.apiType) !== 'video') return Math.max(0, row.quantity || 0)
  if (row.unit === 'second' || row.unit === 'seconds' || row.unit === 'sec') {
    return Math.max(0, row.quantity || 0)
  }
  const selections = asRecord(meta?.pricingSelections)
  return positiveFiniteNumber(meta?.duration)
    ?? positiveFiniteNumber(meta?.durationSeconds)
    ?? positiveFiniteNumber(selections?.duration)
    ?? Math.max(0, row.quantity || 0)
}

interface ServiceRecordModelLabelContext {
  platformConfig: PlatformServiceConfigResponse | null
  resolvedByScopeKey: Map<string, string>
}

const serviceRecordModelLabelContextCache = new WeakMap<object, ServiceRecordModelLabelContext>()

function getServiceRecordModelLabelContext(cacheToken?: object): ServiceRecordModelLabelContext {
  if (cacheToken) {
    const existing = serviceRecordModelLabelContextCache.get(cacheToken)
    if (existing) return existing
  }
  let platformConfig: PlatformServiceConfigResponse | null = null
  try {
    platformConfig = getPlatformServiceConfigResponse()
  } catch {
    platformConfig = null
  }
  const created: ServiceRecordModelLabelContext = {
    platformConfig,
    resolvedByScopeKey: new Map(),
  }
  if (cacheToken) {
    serviceRecordModelLabelContextCache.set(cacheToken, created)
  }
  return created
}

function nonOpaqueDisplayName(value: unknown): string | null {
  const text = nonEmptyString(value)
  if (!text) return null
  if (OPAQUE_TEAM_ALIAS_RE.test(text) || /^m\s+[a-z0-9_-]{4,}$/i.test(text)) return null
  return text
}

function lookupExtraFriendlyModelName(
  key: string,
  platformConfig: PlatformServiceConfigResponse | null,
  internalViewer: boolean,
): string | null {
  const sep = key.indexOf('::')
  if (sep <= 0) return null
  const provider = key.slice(0, sep).trim().toLowerCase()
  const modelId = key.slice(sep + 2).trim()
  if (!modelId || provider === 'team' || provider === 'nori' || OPAQUE_TEAM_ALIAS_RE.test(modelId)) {
    return null
  }

  const preset = MODEL_PRESETS.find(
    (entry) => entry.modelId === modelId && composeModelKey(entry.provider, entry.modelId) === key,
  ) || MODEL_PRESETS.find((entry) => entry.modelId === modelId)
  if (preset?.name) {
    return internalViewer ? providerModelDisplayName(key, modelId) : preset.name
  }

  const providerLabel = providerModelDisplayName(key, modelId).trim()
  if (providerLabel && providerLabel.toLowerCase() !== `${provider} · ${modelId}`.toLowerCase()) {
    const stripped = internalViewer ? providerLabel : stripUpstreamProviderDecoration(providerLabel)
    if (stripped && stripped !== modelId && !OPAQUE_TEAM_ALIAS_RE.test(stripped)) return stripped
  }

  if (platformConfig && Array.isArray(platformConfig.models)) {
    const matchedModel = platformConfig.models.find((entry) => (
      entry?.modelKey === key || composeModelKey(entry?.provider || '', entry?.modelId || '') === key
    ))
    const rawName = matchedModel?.name?.trim()
    if (rawName) {
      const cleaned = internalViewer ? rawName : stripUpstreamProviderDecoration(rawName)
      if (cleaned && cleaned !== modelId) return cleaned
    }
  }

  return null
}

function resolveFriendlyModelLabel(
  modelKey: string | null,
  meta: Record<string, unknown> | null,
  options?: {
    cacheToken?: object
    ownerId?: string | null
    accountId?: string | null
    fallbackMeta?: Record<string, unknown> | null
    fallbackModelKey?: string | null
  },
): string {
  const snapshot = asRecord(meta?.__pricingSnapshot)
  const fallbackSnapshot = asRecord(options?.fallbackMeta?.__pricingSnapshot)
  const primaryTeamKey = [
    nonEmptyString(modelKey),
    nonEmptyString(meta?.teamModelKey),
    nonEmptyString(meta?.businessModelKey),
    nonEmptyString(options?.fallbackMeta?.teamModelKey),
    nonEmptyString(options?.fallbackMeta?.businessModelKey),
  ].find((candidate): candidate is string => Boolean(candidate && parseTeamModelKey(candidate)))

  const ownerId = nonEmptyString(options?.ownerId) || ''
  const accountId = nonEmptyString(options?.accountId) || ''
  const ctx = getServiceRecordModelLabelContext(options?.cacheToken)
  const viewer = {
    userId: accountId || ownerId || undefined,
    actorId: accountId || ownerId || undefined,
    workspaceOwnerId: ownerId || undefined,
  }

  // Team alias keys (`team::m_*`) must prefer the team's custom displayName (and
  // subaccount overrides) even if an older snapshot captured the underlying route name.
  if (primaryTeamKey && ctx.platformConfig) {
    const teamCacheKey = `${ownerId}\u0000${accountId}\u0000${primaryTeamKey}`
    const cached = ctx.resolvedByScopeKey.get(teamCacheKey)
    if (cached) return cached
    const resolvedMap = resolveModelDisplayNameMapForKeys(ctx.platformConfig, [primaryTeamKey], {
      ...(ownerId ? { runWorkspaceOwnerId: ownerId } : {}),
      ...(accountId ? { runCreatedById: accountId } : {}),
      viewer,
    })
    const teamLabel = nonOpaqueDisplayName(resolvedMap[primaryTeamKey])
    if (teamLabel) {
      ctx.resolvedByScopeKey.set(teamCacheKey, teamLabel)
      return teamLabel
    }
  }

  const snapshotDisplay =
    nonOpaqueDisplayName(snapshot?.displayName)
    || nonOpaqueDisplayName(fallbackSnapshot?.displayName)
  if (snapshotDisplay) return snapshotDisplay

  const candidates = Array.from(new Set([
    nonEmptyString(snapshot?.businessModelKey),
    nonEmptyString(meta?.businessModelKey),
    nonEmptyString(fallbackSnapshot?.businessModelKey),
    nonEmptyString(options?.fallbackMeta?.businessModelKey),
    nonEmptyString(modelKey),
    nonEmptyString(options?.fallbackModelKey),
  ].filter((value): value is string => Boolean(value))))

  if (ctx.platformConfig && candidates.length > 0) {
    const cacheKey = `${ownerId}\u0000${accountId}\u0000${candidates.join('\u0001')}`
    const cached = ctx.resolvedByScopeKey.get(cacheKey)
    if (cached) return cached

    const internalViewer = isInternalModelViewer(ctx.platformConfig, viewer)
    const resolvedMap = resolveModelDisplayNameMapForKeys(ctx.platformConfig, candidates, {
      ...(ownerId ? { runWorkspaceOwnerId: ownerId } : {}),
      ...(accountId ? { runCreatedById: accountId } : {}),
      viewer,
    })

    for (const candidate of candidates) {
      const sep = candidate.indexOf('::')
      const rawId = sep > 0 ? candidate.slice(sep + 2).trim() : candidate
      const resolved = nonOpaqueDisplayName(resolvedMap[candidate])
      if (resolved && resolved !== rawId) {
        ctx.resolvedByScopeKey.set(cacheKey, resolved)
        return resolved
      }
      const extra = lookupExtraFriendlyModelName(candidate, ctx.platformConfig, internalViewer)
      if (extra) {
        ctx.resolvedByScopeKey.set(cacheKey, extra)
        return extra
      }
      if (resolved) {
        ctx.resolvedByScopeKey.set(cacheKey, resolved)
        return resolved
      }
    }
  }

  return reportModelLabel(primaryTeamKey || modelKey)
}

const MODEL_REPORT_SERVICE_TYPES = new Set([
  'text',
  'image',
  'video',
  'voice',
  'voice-design',
  'lip-sync',
])

function isModelUsageType(value: string | null | undefined): boolean {
  return MODEL_REPORT_SERVICE_TYPES.has(reportApiType(value || ''))
}

function isBatchWorkflowMetadata(meta: Record<string, unknown> | null): boolean {
  if (!meta) return false
  if (nonEmptyString(meta.billingOrigin) === 'batch-workflow') return true
  if (nonEmptyString(meta.workflowSource) === 'batch_workflow') return true
  if (nonEmptyString(meta.batchRunId) || nonEmptyString(meta.batchItemId)) return true
  const selections = asRecord(meta.pricingSelections)
  if (nonEmptyString(selections?.billingOrigin) === 'batch-workflow') return true
  if (nonEmptyString(selections?.workflowSource) === 'batch_workflow') return true
  return false
}

function resolveWorkflowOperation(
  action: string | null | undefined,
  meta: Record<string, unknown> | null,
  workflowTaskIds: Set<string>,
  fallbackOperation?: string | null,
): string {
  const normalized = (nonEmptyString(action) || nonEmptyString(fallbackOperation) || '').toLowerCase()
  const taskId = nonEmptyString(meta?.taskId) || nonEmptyString(meta?.billingKey)
  const isWorkflow = isBatchWorkflowMetadata(meta) || Boolean(taskId && workflowTaskIds.has(taskId))
  if (isWorkflow) {
    if (normalized === 'toolbox_video' || normalized.startsWith('toolbox_video:')) return 'workflow_video'
    if (normalized === 'toolbox_image' || normalized.startsWith('toolbox_image:')) return 'workflow_image'
  }
  return nonEmptyString(action) || nonEmptyString(fallbackOperation) || 'other'
}

function usageActorId(row: UsageCostRow) {
  const actorId = parseJsonRecord(row.metadata)?.quotaUserId
  return typeof actorId === 'string' && actorId.trim() ? actorId.trim() : row.userId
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

function inferVirtualProjectId(taskType: string | null | undefined, description: string | null | undefined): string | null {
  const normalizedTask = (taskType || '').trim().toLowerCase()
  if (normalizedTask.startsWith('video_repaint')) return 'video-repaint'
  if (normalizedTask.startsWith('asset_hub')) return 'asset-hub'
  if (normalizedTask.startsWith('assistant_')) return `assistant:${normalizedTask.slice('assistant_'.length)}`
  if (normalizedTask.includes('story_expand')) return 'home-ai-write'
  if (normalizedTask.includes('style_reference')) return 'style-reference-analysis'
  const desc = (description || '').toLowerCase()
  if (desc.includes('video_repaint')) return 'video-repaint'
  if (desc.includes('asset_hub')) return 'asset-hub'
  return null
}

function inferServiceTypeFromTaskType(taskType: string | null | undefined): string {
  const normalized = (taskType || '').trim().toLowerCase()
  if (!normalized) return 'other'
  if (
    normalized.startsWith('video_repaint')
    || normalized.startsWith('assistant_')
    || normalized.includes('script')
    || normalized.includes('outline')
    || normalized.includes('understand')
    || normalized.includes('story')
  ) {
    return 'text'
  }
  if (normalized.includes('video')) return 'video'
  if (normalized.includes('image')) return 'image'
  if (normalized.includes('voice') || normalized.includes('audio') || normalized.includes('tts')) return 'voice'
  return 'text'
}

function extractModelFromDescription(description: string | null | undefined): string | null {
  if (!description) return null
  const cleaned = description.replace(/\s*\(Asset Hub\)\s*$/i, '').trim()
  const parts = cleaned.split(' - ')
  if (parts.length < 2) return null
  const candidate = parts.slice(1).join(' - ').trim()
  return candidate || null
}

async function readVirtualConsumeUsageCosts(
  scope: RecordScope,
  since?: Date,
): Promise<{ rows: UsageCostRow[]; virtualIds: Set<string>; truncated: boolean }> {
  const txFindMany = (prisma as unknown as {
    balanceTransaction?: { findMany?: (args: unknown) => Promise<VirtualBalanceTxRow[]> }
  }).balanceTransaction?.findMany
  if (typeof txFindMany !== 'function') {
    return { rows: [], virtualIds: new Set(), truncated: false }
  }
  const fetched = await txFindMany({
    where: since
      ? { AND: [consumeTransactionWhere(scope), { projectId: null, createdAt: { gte: since } }] }
      : { AND: [consumeTransactionWhere(scope), { projectId: null }] },
    orderBy: { createdAt: 'desc' },
    take: SERVICE_REPORT_QUERY_LIMIT + 1,
  })
  if (!Array.isArray(fetched)) {
    return { rows: [], virtualIds: new Set(), truncated: false }
  }
  const truncated = fetched.length > SERVICE_REPORT_QUERY_LIMIT
  const sliced = truncated ? fetched.slice(0, SERVICE_REPORT_QUERY_LIMIT) : fetched
  const virtualIds = new Set<string>()
  const rows: UsageCostRow[] = []
  for (const tx of sliced) {
    if (!tx || tx.projectId !== null || tx.type !== 'consume' || isInternalTransaction(tx)) continue
    const meta = parseJsonRecord(tx.billingMeta)
    const virtualProjectId = nonEmptyString(meta?.virtualProjectId)
      || inferVirtualProjectId(tx.taskType, tx.description)
      || 'workspace-service'
    const apiType = nonEmptyString(meta?.apiType) || inferServiceTypeFromTaskType(tx.taskType)
    const model = nonEmptyString(meta?.modelKey)
      || nonEmptyString(meta?.model)
      || extractModelFromDescription(tx.description)
      || 'unknown'
    const quantityNum = Number(meta?.quantity ?? 0)
    const cost = Math.abs(toMoneyNumber(tx.amount as Parameters<typeof toMoneyNumber>[0]))
    const id = `tx-${tx.id}`
    virtualIds.add(id)
    rows.push({
      id,
      projectId: virtualProjectId,
      userId: tx.userId,
      apiType,
      model,
      action: tx.taskType || 'workspace_service',
      quantity: Number.isFinite(quantityNum) ? Math.max(0, quantityNum) : 0,
      unit: nonEmptyString(meta?.unit) || (apiType === 'text' ? 'token' : apiType === 'image' ? 'image' : apiType === 'video' ? 'video' : 'call'),
      cost: cost as unknown as UsageCostRow['cost'],
      metadata: tx.billingMeta,
      createdAt: tx.createdAt,
    })
  }
  return { rows, virtualIds, truncated }
}

async function buildFilterableReport(scope: RecordScope, session?: AuthSession) {
  const userId = scope.ownerId
  const actorId = scope.kind === 'self' ? scope.actorId : userId
  const prismaModels = prisma as unknown as {
    user?: { findMany(args: unknown): Promise<ReportAccount[]> }
    project?: { findMany(args: unknown): Promise<ReportProject[]> }
    serviceUsageRecord?: { findMany(args: unknown): Promise<RawServiceUsage[]> }
    task?: { findMany(args: unknown): Promise<Array<{ id: string; targetType: string | null; targetId: string | null }>> }
    frameosToolboxAsset?: { findMany(args: unknown): Promise<Array<{ id: string; params: unknown }>> }
  }
  if (!prismaModels.user?.findMany || !prismaModels.project?.findMany || !prismaModels.serviceUsageRecord?.findMany) {
    return {
      records: [],
      options: { works: [], projects: [], accounts: [], services: [], models: [] },
      truncated: false,
      generatedAt: new Date().toISOString(),
    }
  }

  const since = new Date(Date.now() - 180 * 24 * 60 * 60 * 1_000)
  const [accounts, projects] = await Promise.all([
    prismaModels.user.findMany({
      where: scope.kind === 'self'
        ? { id: actorId }
        : { OR: [{ id: userId }, { workspaceOwnerId: userId }] },
      select: { id: true, name: true, role: true, roleLabel: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    prismaModels.project.findMany({
      where: session ? projectReadScopeWhere(session) : { userId, deletedAt: null },
      select: { id: true, name: true, workId: true, work: { select: { id: true, name: true } } },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    }),
  ])
  const accountIds = accounts.map((account) => account.id)
  const [rawRecordsFetched, teamUsageCostsFetched, virtualUsage] = accountIds.length > 0
    ? await Promise.all([
      prismaModels.serviceUsageRecord.findMany({
        where: { userId: scope.kind === 'self' ? actorId : { in: accountIds }, createdAt: { gte: since } },
        select: {
          id: true,
          userId: true,
          projectId: true,
          modelKey: true,
          serviceType: true,
          operation: true,
          status: true,
          inputTokens: true,
          outputTokens: true,
          units: true,
          metadata: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: SERVICE_REPORT_QUERY_LIMIT + 1,
      }),
      prisma.usageCost.findMany({
        where: { AND: [usageCostWhere(scope), { createdAt: { gte: since } }] },
        orderBy: { createdAt: 'desc' },
        take: SERVICE_REPORT_QUERY_LIMIT + 1,
      }),
      readVirtualConsumeUsageCosts(scope, since),
    ])
    : [[], [], { rows: [], virtualIds: new Set<string>(), truncated: false }] as [RawServiceUsage[], UsageCostRow[], { rows: UsageCostRow[]; virtualIds: Set<string>; truncated: boolean }]
  const rawTruncated = rawRecordsFetched.length > SERVICE_REPORT_QUERY_LIMIT
  const costTruncated = teamUsageCostsFetched.length > SERVICE_REPORT_QUERY_LIMIT
  const truncated = rawTruncated || costTruncated || virtualUsage.truncated
  if (truncated) {
    logWarn('[ServiceRecords] 服务记录报表查询达到单次上限，部分历史记录已截断', {
      ownerId: userId,
      actorId,
      limit: SERVICE_REPORT_QUERY_LIMIT,
      rawTruncated,
      costTruncated,
      virtualTxTruncated: virtualUsage.truncated,
    })
  }
  const rawRecordsUnfiltered = rawTruncated ? rawRecordsFetched.slice(0, SERVICE_REPORT_QUERY_LIMIT) : rawRecordsFetched
  const teamUsageCostsRaw = costTruncated ? teamUsageCostsFetched.slice(0, SERVICE_REPORT_QUERY_LIMIT) : teamUsageCostsFetched
  const hiddenProjectIds = session
    ? await findHiddenProjectIds(session, [
      ...rawRecordsUnfiltered.map((row) => row.projectId || ''),
      ...teamUsageCostsRaw.map((row) => row.projectId || ''),
    ])
    : new Set<string>()
  const rawRecords = rawRecordsUnfiltered.filter((row) => (
    isModelUsageType(row.serviceType)
    && (!row.projectId || !hiddenProjectIds.has(row.projectId))
  ))
  const combinedUsageCosts = [...teamUsageCostsRaw, ...virtualUsage.rows].sort(
    (left, right) => right.createdAt.getTime() - left.createdAt.getTime(),
  )
  const teamUsageCosts = combinedUsageCosts.filter((row) => (
    isModelUsageType(row.apiType)
    && !isInternalUsageCost(row)
    && (!row.projectId || !hiddenProjectIds.has(row.projectId))
  ))

  const accountMap = new Map(accounts.map((account) => [account.id, account]))
  const projectMap = new Map(projects.map((project) => [project.id, project]))

  const costEntries = teamUsageCosts.map((row, index) => {
    const meta = asRecord(row.metadata)
    const tokens = usageTokenCounts(row.metadata)
    const isVirtual = virtualUsage.virtualIds.has(row.id)
    const virtualProjectId = isVirtual ? nonEmptyString(meta?.virtualProjectId) || nonEmptyString(row.projectId) : null
    return {
      index,
      row,
      meta,
      isVirtual,
      virtualProjectId,
      actorId: usageActorId(row),
      serviceType: reportApiType(row.apiType),
      models: extractCandidateModels(row.model, meta),
      taskId: nonEmptyString(meta?.taskId) || nonEmptyString(meta?.billingKey),
      videoDuration: extractVideoDurationSeconds(row, meta),
      inputTokens: tokens.inputTokens,
      outputTokens: tokens.outputTokens,
      totalTokens: tokens.inputTokens + tokens.outputTokens,
      day: reportDay(row.createdAt),
      timeMs: row.createdAt.getTime(),
    }
  })

  const rawEntries = rawRecords.map((row, index) => {
    const meta = asRecord(row.metadata)
    const inputTokens = Math.max(0, row.inputTokens || 0)
    const outputTokens = Math.max(0, row.outputTokens || 0)
    return {
      index,
      row,
      meta,
      actorId: row.userId,
      serviceType: reportApiType(row.serviceType),
      models: extractCandidateModels(row.modelKey, meta),
      taskId: nonEmptyString(meta?.taskId),
      units: Math.max(0, Number(row.units) || 0),
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      day: reportDay(row.createdAt),
      timeMs: row.createdAt.getTime(),
    }
  })

  // Historical batch-workflow S3/S5 tasks reused toolbox_image/toolbox_video without
  // stamping workflowSource in UsageCost.metadata. Detect them via Task -> FrameosToolboxAsset.params.
  const workflowTaskIds = new Set<string>()
  const toolboxTaskIdsToInspect = Array.from(new Set([
    ...costEntries
      .filter((entry) => (
        (entry.row.action === 'toolbox_video' || entry.row.action === 'toolbox_image')
        && !isBatchWorkflowMetadata(entry.meta)
        && Boolean(entry.taskId)
      ))
      .map((entry) => entry.taskId as string),
    ...rawEntries
      .filter((entry) => (
        (entry.row.operation.startsWith('toolbox_video') || entry.row.operation.startsWith('toolbox_image'))
        && !isBatchWorkflowMetadata(entry.meta)
        && Boolean(entry.taskId)
      ))
      .map((entry) => entry.taskId as string),
  ]))
  if (
    toolboxTaskIdsToInspect.length > 0
    && typeof prismaModels.task?.findMany === 'function'
    && typeof prismaModels.frameosToolboxAsset?.findMany === 'function'
  ) {
    try {
      const linkedTasks = await prismaModels.task.findMany({
        where: { id: { in: toolboxTaskIdsToInspect } },
        select: { id: true, targetType: true, targetId: true },
      })
      const assetIds = Array.from(new Set(
        linkedTasks
          .filter((task) => task.targetType === 'FrameosToolboxAsset' && Boolean(task.targetId))
          .map((task) => task.targetId as string),
      ))
      if (assetIds.length > 0) {
        const linkedAssets = await prismaModels.frameosToolboxAsset.findMany({
          where: { id: { in: assetIds } },
          select: { id: true, params: true },
        })
        const workflowAssetIds = new Set<string>()
        for (const asset of linkedAssets) {
          const params = asRecord(asset.params)
          if (nonEmptyString(params?.batchRunId) || nonEmptyString(params?.batchItemId)) {
            workflowAssetIds.add(asset.id)
          }
        }
        for (const task of linkedTasks) {
          if (task.targetId && workflowAssetIds.has(task.targetId)) {
            workflowTaskIds.add(task.id)
          }
        }
      }
    } catch {
      // Non-fatal fallback: keep original action labels if auxiliary lookup fails.
    }
  }

  // Reconcile UsageCost (authoritative billed records) with ServiceUsageRecord
  // (runtime execution telemetry) so routed models (businessModelKey != runtimeModelKey)
  // and null-projectId image telemetry never split into duplicate rows or leak wholesale cost.
  const matchedRawByCostIndex = new Map<number, typeof rawEntries>()
  const claimedCostIndices = new Set<number>()
  const claimedRawIndices = new Set<number>()

  const claimPair = (costIdx: number, rawIdx: number) => {
    claimedCostIndices.add(costIdx)
    claimedRawIndices.add(rawIdx)
    const existing = matchedRawByCostIndex.get(costIdx)
    if (existing) existing.push(rawEntries[rawIdx])
    else matchedRawByCostIndex.set(costIdx, [rawEntries[rawIdx]])
  }

  const successfulRawEntries = rawEntries.filter((entry) => entry.row.status !== 'failed')
  const rawByTaskId = new Map<string, typeof rawEntries>()
  for (const entry of successfulRawEntries) {
    if (!entry.taskId) continue
    const list = rawByTaskId.get(entry.taskId)
    if (list) list.push(entry)
    else rawByTaskId.set(entry.taskId, [entry])
  }

  // Pass 1: exact taskId match
  for (const costEntry of costEntries) {
    if (!costEntry.taskId) continue
    const candidates = rawByTaskId.get(costEntry.taskId)
    if (!candidates) continue
    const matched = candidates.find((rawEntry) => (
      !claimedRawIndices.has(rawEntry.index)
      && (rawEntry.actorId || 'system') === (costEntry.actorId || 'system')
      && rawEntry.serviceType === costEntry.serviceType
    ))
    if (matched) claimPair(costEntry.index, matched.index)
  }

  const rawByGroup = new Map<string, typeof rawEntries>()
  for (const rawEntry of successfulRawEntries) {
    if (claimedRawIndices.has(rawEntry.index)) continue
    const groupKey = `${rawEntry.actorId || 'system'}\u0000${rawEntry.serviceType}\u0000${rawEntry.day}`
    const list = rawByGroup.get(groupKey)
    if (list) list.push(rawEntry)
    else rawByGroup.set(groupKey, [rawEntry])
  }

  const projectsMatchForPairing = (
    costEntry: (typeof costEntries)[number],
    rawEntry: (typeof rawEntries)[number],
  ): { matches: boolean; exact: boolean } => {
    if (costEntry.isVirtual) {
      const rawProj = nonEmptyString(rawEntry.row.projectId)
      if (!rawProj) return { matches: true, exact: !costEntry.virtualProjectId || costEntry.virtualProjectId === 'workspace-service' }
      if (costEntry.virtualProjectId && costEntry.virtualProjectId !== 'workspace-service') {
        return { matches: rawProj === costEntry.virtualProjectId, exact: rawProj === costEntry.virtualProjectId }
      }
      return { matches: isVirtualProjectId(rawProj) || !projectMap.has(rawProj), exact: false }
    }
    const exactProject = (costEntry.row.projectId || null) === (rawEntry.row.projectId || null)
    const nullTelemetryProject = !rawEntry.row.projectId && Boolean(costEntry.row.projectId)
    return { matches: exactProject || nullTelemetryProject, exact: exactProject }
  }

  const rawByActorService = new Map<string, typeof rawEntries>()
  for (const rawEntry of successfulRawEntries) {
    if (claimedRawIndices.has(rawEntry.index)) continue
    const key = `${rawEntry.actorId || 'system'}\u0000${rawEntry.serviceType}`
    const list = rawByActorService.get(key)
    if (list) list.push(rawEntry)
    else rawByActorService.set(key, [rawEntry])
  }

  const pairScore = (
    costEntry: (typeof costEntries)[number],
    rawEntry: (typeof rawEntries)[number],
    maxTimeDiffMs: number | null,
  ): number | null => {
    const projectMatch = projectsMatchForPairing(costEntry, rawEntry)
    if (!projectMatch.matches) return null
    if (!modelsOverlap(costEntry.models, rawEntry.models)) return null
    const timeDiff = Math.abs(costEntry.timeMs - rawEntry.timeMs)
    if (maxTimeDiffMs !== null && timeDiff > maxTimeDiffMs) return null
    let score = timeDiff + (projectMatch.exact ? 0 : 50_000)
    if (costEntry.serviceType === 'video' && costEntry.videoDuration > 0 && rawEntry.units > 0) {
      if (Math.abs(costEntry.videoDuration - rawEntry.units) > 0.5) {
        score += 1_000_000
      }
    }
    if (costEntry.serviceType === 'text' && costEntry.totalTokens > 0 && rawEntry.totalTokens > 0) {
      if (costEntry.totalTokens !== rawEntry.totalTokens) {
        score += 200_000
      }
    }
    return score
  }

  const runGreedyPairing = (maxTimeDiffMs: number | null, ignoreDay = false) => {
    const pairs: Array<{ costIdx: number; rawIdx: number; score: number }> = []
    for (const costEntry of costEntries) {
      if (claimedCostIndices.has(costEntry.index)) continue
      const candidates = ignoreDay
        ? rawByActorService.get(`${costEntry.actorId || 'system'}\u0000${costEntry.serviceType}`)
        : rawByGroup.get(`${costEntry.actorId || 'system'}\u0000${costEntry.serviceType}\u0000${costEntry.day}`)
      if (!candidates) continue
      for (const rawEntry of candidates) {
        if (claimedRawIndices.has(rawEntry.index)) continue
        const score = pairScore(costEntry, rawEntry, maxTimeDiffMs)
        if (score !== null) {
          pairs.push({ costIdx: costEntry.index, rawIdx: rawEntry.index, score })
        }
      }
    }
    pairs.sort((left, right) => left.score - right.score)
    for (const pair of pairs) {
      if (claimedCostIndices.has(pair.costIdx) || claimedRawIndices.has(pair.rawIdx)) continue
      claimPair(pair.costIdx, pair.rawIdx)
    }
  }

  // Pass 2: nearest-in-time 1-to-1 pairing on same CST day (<= 5 minutes)
  runGreedyPairing(300_000, false)
  // Pass 2b: cross-CST-midnight pairing within 5 minutes (23:59 CST <-> 00:01 CST)
  runGreedyPairing(300_000, true)
  // Pass 3: same CST day fallback 1-to-1 pairing
  runGreedyPairing(null, false)

  // Pass 4: absorb additional child telemetry calls covered by a single aggregated UsageCost
  for (const rawEntry of successfulRawEntries) {
    if (claimedRawIndices.has(rawEntry.index)) continue
    if (rawEntry.serviceType !== 'text' && rawEntry.serviceType !== 'image') continue
    const candidateCost = costEntries.find((costEntry) => {
      if (!claimedCostIndices.has(costEntry.index)) return false
      if ((costEntry.actorId || 'system') !== (rawEntry.actorId || 'system')) return false
      if (costEntry.serviceType !== rawEntry.serviceType) return false
      if (Math.abs(costEntry.timeMs - rawEntry.timeMs) > 300_000) return false
      if (!projectsMatchForPairing(costEntry, rawEntry).matches) return false
      if (!modelsOverlap(costEntry.models, rawEntry.models)) return false
      const alreadyMatched = matchedRawByCostIndex.get(costEntry.index) || []
      if (costEntry.serviceType === 'text') {
        const targetTokens = costEntry.totalTokens || Math.max(0, costEntry.row.quantity || 0)
        if (targetTokens <= 0) return false
        const absorbedTokens = alreadyMatched.reduce((sum, item) => sum + item.totalTokens, 0)
        return rawEntry.totalTokens > 0 && absorbedTokens + rawEntry.totalTokens <= Math.ceil(targetTokens * 1.05)
      }
      const targetImages = Math.max(0, costEntry.row.quantity || 0)
      if (targetImages <= 1) return false
      const absorbedUnits = alreadyMatched.reduce((sum, item) => sum + Math.max(1, item.units), 0)
      return absorbedUnits + Math.max(1, rawEntry.units) <= targetImages
    })
    if (candidateCost) {
      claimPair(candidateCost.index, rawEntry.index)
    }
  }

  const records: Array<{
    id: string
    projectId: string | null
    projectName: string
    workId: string | null
    workName: string
    accountId: string | null
    accountName: string
    accountRole: string
    serviceType: string
    operation: string
    modelKey: string
    modelName: string
    status: 'success' | 'failed'
    inputTokens: number
    outputTokens: number
    units: number
    cost: number
    points: number
    createdAt: string
  }> = []

  // Emit one authoritative record per UsageCost / virtual BalanceTransaction (enriched with paired telemetry when available).
  for (const costEntry of costEntries) {
    const { row, meta } = costEntry
    const matchedRaws = matchedRawByCostIndex.get(costEntry.index) || []
    const primaryRaw = matchedRaws[0]
    const resolvedProjectId = costEntry.isVirtual
      ? (primaryRaw?.row.projectId || costEntry.virtualProjectId || null)
      : (row.projectId || primaryRaw?.row.projectId || null)
    const project = !costEntry.isVirtual && resolvedProjectId ? projectMap.get(resolvedProjectId) : null
    const account = accountMap.get(costEntry.actorId) || (primaryRaw?.row.userId ? accountMap.get(primaryRaw.row.userId) : null)
    const rawInputTokens = matchedRaws.reduce((sum, item) => sum + item.inputTokens, 0)
    const rawOutputTokens = matchedRaws.reduce((sum, item) => sum + item.outputTokens, 0)
    const inputTokens = rawInputTokens > 0 ? rawInputTokens : costEntry.inputTokens
    const outputTokens = rawOutputTokens > 0 ? rawOutputTokens : costEntry.outputTokens
    const rawUnits = matchedRaws.reduce((sum, item) => sum + item.units, 0)
    const units = costEntry.serviceType === 'video'
      ? (costEntry.videoDuration > 0 ? costEntry.videoDuration : (rawUnits || Math.max(0, row.quantity || 0)))
      : costEntry.serviceType === 'image'
        ? Math.max(1, row.quantity || rawUnits || 1)
        : (rawUnits > 0 ? rawUnits : Math.max(0, row.quantity || 0))
    const cost = Math.max(0, toMoneyNumber(row.cost))
    const modelKey = row.model || primaryRaw?.row.modelKey || 'unknown'
    records.push({
      id: primaryRaw ? String(primaryRaw.row.id) : `billing-${row.id}`,
      projectId: project?.id || null,
      projectName: project?.name || (costEntry.isVirtual ? virtualProjectLabel(resolvedProjectId) : '工作区服务'),
      workId: project?.work.id || null,
      workName: project?.work.name || '未归属项目',
      accountId: account?.id || null,
      accountName: account?.name || (primaryRaw ? '系统任务' : '管理账号'),
      accountRole: account?.roleLabel || account?.role || '',
      serviceType: costEntry.serviceType,
      operation: resolveWorkflowOperation(row.action, meta, workflowTaskIds, primaryRaw?.row.operation),
      modelKey,
      modelName: resolveFriendlyModelLabel(modelKey, meta, {
        cacheToken: records,
        ownerId: scope.ownerId,
        accountId: account?.id || null,
        fallbackMeta: primaryRaw?.meta || null,
        fallbackModelKey: primaryRaw?.row.modelKey || null,
      }),
      status: 'success',
      inputTokens,
      outputTokens,
      units,
      cost,
      points: cnyToPoints(cost),
      createdAt: (primaryRaw ? primaryRaw.row.createdAt : row.createdAt).toISOString(),
    })
  }

  const isInternalViewer = isInternalBillingViewer(session)
  // Emit failed telemetry records and any remaining unbilled/legacy telemetry records (never exposing wholesale cost to customers).
  for (const rawEntry of rawEntries) {
    if (claimedRawIndices.has(rawEntry.index)) continue
    const { row, meta } = rawEntry
    const snapshot = asRecord(meta?.__pricingSnapshot)
    const cost = row.status === 'failed' || !isInternalViewer ? 0 : Math.max(0, estimateServiceUsageCost(row))
    const project = row.projectId ? projectMap.get(row.projectId) : null
    const account = row.userId ? accountMap.get(row.userId) : null
    const modelKey = nonEmptyString(snapshot?.businessModelKey) || nonEmptyString(meta?.businessModelKey) || row.modelKey || 'unknown'
    records.push({
      id: String(row.id),
      projectId: project?.id || null,
      projectName: project?.name || virtualProjectLabel(row.projectId),
      workId: project?.work.id || null,
      workName: project?.work.name || '未归属项目',
      accountId: account?.id || null,
      accountName: account?.name || '系统任务',
      accountRole: account?.roleLabel || account?.role || '',
      serviceType: rawEntry.serviceType,
      operation: resolveWorkflowOperation(row.operation, meta, workflowTaskIds),
      modelKey,
      modelName: resolveFriendlyModelLabel(modelKey, meta, {
        cacheToken: records,
        ownerId: scope.ownerId,
        accountId: account?.id || row.userId || null,
        fallbackModelKey: row.modelKey || null,
      }),
      status: row.status === 'failed' ? 'failed' : 'success',
      inputTokens: rawEntry.inputTokens,
      outputTokens: rawEntry.outputTokens,
      units: rawEntry.units,
      cost,
      points: cnyToPoints(cost),
      createdAt: row.createdAt.toISOString(),
    })
  }
  records.sort((left, right) => right.createdAt.localeCompare(left.createdAt))

  const services = Array.from(new Set(records.map((record) => record.serviceType))).sort()
  const models = Array.from(new Map(records.map((record) => [record.modelKey, {
    id: record.modelKey,
    name: record.modelName,
  }])).values()).sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))
  const works = Array.from(new Map(projects.map((project) => [project.work.id, project.work])).values())
  const visibleProjects = scope.kind === 'self'
    ? projects.filter((project) => records.some((record) => record.projectId === project.id))
    : projects
  const visibleWorks = scope.kind === 'self'
    ? Array.from(new Map(visibleProjects.map((project) => [project.work.id, project.work])).values())
    : works

  return {
    records,
    options: {
      works: visibleWorks,
      projects: visibleProjects.map((project) => ({ id: project.id, name: project.name, workId: project.workId })),
      accounts: accounts.map((account) => ({
        id: account.id,
        name: account.name,
        role: account.roleLabel || account.role,
      })),
      services,
      models,
    },
    truncated,
    generatedAt: new Date().toISOString(),
  }
}

function buildStats(tasks: ServiceTask[]) {
  const totals = {
    all: tasks.length,
    processing: 0,
    completed: 0,
    failed: 0,
  }
  for (const task of tasks) {
    if (task.status === 'queued' || task.status === 'processing') totals.processing += 1
    if (task.status === 'completed') totals.completed += 1
    if (task.status === 'failed') totals.failed += 1
  }
  return totals
}

function usageTokenCounts(metadata: string | null) {
  const parsed = parseJsonRecord(metadata) || {}
  const inputTokens = Number(parsed.inputTokens ?? parsed.input_tokens ?? parsed.actualInputTokens ?? 0)
  const outputTokens = Number(parsed.outputTokens ?? parsed.output_tokens ?? parsed.actualOutputTokens ?? 0)
  return {
    inputTokens: Number.isFinite(inputTokens) ? Math.max(0, Math.floor(inputTokens)) : 0,
    outputTokens: Number.isFinite(outputTokens) ? Math.max(0, Math.floor(outputTokens)) : 0,
  }
}

function buildUsageRows(tasks: ServiceTask[], usageCosts: UsageCostRow[]) {
  if (usageCosts.length > 0) {
    const rows = new Map<string, {
      id: string
      key: string
      apiType: string
      unit: string
      total: number
      completed: number
      failed: number
      units: number
      cost: number
      inputTokens: number
      outputTokens: number
    }>()
    for (const row of usageCosts) {
      if (!isModelUsageType(row.apiType)) continue
      const meta = asRecord(row.metadata)
      const resolvedAction = resolveWorkflowOperation(row.action, meta, new Set())
      const key = resolvedAction || row.apiType || 'unknown'
      const apiType = row.apiType || 'unknown'
      const unit = row.unit || 'unit'
      const id = `${key}:${apiType}:${unit}`
      const current = rows.get(id) || {
        id,
        key,
        apiType,
        unit,
        total: 0,
        completed: 0,
        failed: 0,
        units: 0,
        cost: 0,
        inputTokens: 0,
        outputTokens: 0,
      }
      const tokens = usageTokenCounts(row.metadata)
      current.total += 1
      current.completed += 1
      current.units += row.quantity || 0
      current.cost += toMoneyNumber(row.cost)
      current.inputTokens += tokens.inputTokens
      current.outputTokens += tokens.outputTokens
      rows.set(id, current)
    }
    return Array.from(rows.values())
      .sort((a, b) => b.cost - a.cost || b.units - a.units || b.total - a.total)
      .slice(0, 6)
  }

  const rows = new Map<string, {
    id: string
    key: string
    apiType: string
    unit: string
    total: number
    completed: number
    failed: number
    units: number
    cost: number
    inputTokens: number
    outputTokens: number
  }>()
  for (const task of tasks) {
    const key = task.type || task.targetType || 'unknown'
    const current = rows.get(key) || {
      id: key,
      key,
      apiType: 'task',
      unit: 'run',
      total: 0,
      completed: 0,
      failed: 0,
      units: 0,
      cost: 0,
      inputTokens: 0,
      outputTokens: 0,
    }
    current.total += 1
    if (task.status === 'completed') current.completed += 1
    if (task.status === 'failed') current.failed += 1
    current.units += estimateUnits(task)
    rows.set(key, current)
  }
  return Array.from(rows.values())
    .sort((a, b) => b.units - a.units || b.total - a.total)
    .slice(0, 6)
}

function buildDailyUsage(tasks: ServiceTask[], usageCosts: UsageCostRow[]) {
  const rows = new Map<string, {
    day: string
    total: number
    units: number
    cost: number
    inputTokens: number
    outputTokens: number
  }>()
  if (usageCosts.length > 0) {
    for (const row of usageCosts) {
      const day = usageCostDay(row)
      const current = rows.get(day) || {
        day,
        total: 0,
        units: 0,
        cost: 0,
        inputTokens: 0,
        outputTokens: 0,
      }
      const tokens = usageTokenCounts(row.metadata)
      current.total += 1
      current.units += row.quantity || 0
      current.cost += toMoneyNumber(row.cost)
      current.inputTokens += tokens.inputTokens
      current.outputTokens += tokens.outputTokens
      rows.set(day, current)
    }
    return Array.from(rows.values()).slice(0, 7)
  }

  for (const task of tasks) {
    const day = taskDay(task)
    const current = rows.get(day) || {
      day,
      total: 0,
      units: 0,
      cost: 0,
      inputTokens: 0,
      outputTokens: 0,
    }
    current.total += 1
    current.units += estimateUnits(task)
    rows.set(day, current)
  }
  return Array.from(rows.values()).slice(0, 7)
}

function buildUsageSummary(tasks: ServiceTask[], usageCosts: UsageCostRow[], usageRows: Array<{ key: string }>) {
  if (usageCosts.length > 0) {
    const tokens = usageCosts.reduce((total, row) => {
      const current = usageTokenCounts(row.metadata)
      return {
        inputTokens: total.inputTokens + current.inputTokens,
        outputTokens: total.outputTokens + current.outputTokens,
      }
    }, { inputTokens: 0, outputTokens: 0 })
    return {
      source: 'billing' as const,
      billableTasks: usageCosts.length,
      estimatedUnits: usageCosts.reduce((sum, row) => sum + (row.quantity || 0), 0),
      totalCost: usageCosts.reduce((sum, row) => sum + toMoneyNumber(row.cost), 0),
      inputTokens: tokens.inputTokens,
      outputTokens: tokens.outputTokens,
      serviceTypes: usageRows.length,
    }
  }

  const billableTasks = tasks.filter(isBillableTask)
  return {
    source: 'tasks' as const,
    billableTasks: billableTasks.length,
    estimatedUnits: billableTasks.reduce((sum, task) => sum + estimateUnits(task), 0),
    totalCost: 0,
    inputTokens: 0,
    outputTokens: 0,
    serviceTypes: usageRows.length,
  }
}

function buildServiceConfigRows(tasks: ServiceTask[]) {
  return SERVICE_CONFIGS.map((config) => {
    const matchedTasks = tasks.filter((task) => config.matcher.test(`${task.type} ${task.targetType}`))
    const completed = matchedTasks.filter((task) => task.status === 'completed').length
    const failed = matchedTasks.filter((task) => task.status === 'failed').length
    const successRate = matchedTasks.length ? Math.round((completed / matchedTasks.length) * 100) : 0
    return {
      id: config.id,
      apiType: config.apiType,
      unitCost: config.unitCost,
      total: matchedTasks.length,
      completed,
      failed,
      successRate,
      enabled: matchedTasks.length > 0,
    }
  })
}

async function buildCostSummary(userId: string, usageCosts: UsageCostRow[], session?: AuthSession) {
  const projectIds = [...new Set(usageCosts.map((row) => row.projectId).filter((id) => Boolean(id) && !isVirtualProjectId(id)))]
  const projects = projectIds.length > 0
    ? await prisma.project.findMany({
      where: session
        ? { id: { in: projectIds }, ...projectReadScopeWhere(session) }
        : { id: { in: projectIds }, userId, deletedAt: null },
      select: { id: true, name: true },
    })
    : []
  const projectMap = new Map(projects.map((project) => [project.id, project.name]))
  const byProjectMap = new Map<string, { projectId: string; totalCost: number; recordCount: number }>()
  for (const row of usageCosts) {
    const current = byProjectMap.get(row.projectId) || {
      projectId: row.projectId,
      totalCost: 0,
      recordCount: 0,
    }
    current.totalCost += toMoneyNumber(row.cost)
    current.recordCount += 1
    byProjectMap.set(row.projectId, current)
  }

  return {
    userId,
    currency: BILLING_CURRENCY,
    total: Array.from(byProjectMap.values()).reduce((sum, project) => sum + project.totalCost, 0),
    byProject: Array.from(byProjectMap.values())
      .map((project) => ({
        projectId: project.projectId,
        projectName: projectMap.get(project.projectId)
          || (isVirtualProjectId(project.projectId) ? virtualProjectLabel(project.projectId) : '未知作品'),
        totalCost: project.totalCost,
        recordCount: project.recordCount,
      }))
      .sort((a, b) => b.totalCost - a.totalCost),
  }
}

async function buildTransactions(scope: RecordScope, session?: AuthSession) {
  const userId = scope.ownerId
  const transactionsRaw = await prisma.balanceTransaction.findMany({
    where: transactionWhere(scope),
    orderBy: { createdAt: 'desc' },
    take: 6,
  })
  const visibleTransactions = transactionsRaw.filter((item) => !isInternalTransaction(item))
  const projectIds = [...new Set(visibleTransactions.map((item) => item.projectId).filter(Boolean) as string[])]
  const episodeIds = [...new Set(visibleTransactions.map((item) => item.episodeId).filter(Boolean) as string[])]
  const [projects, episodes] = await Promise.all([
    projectIds.length > 0
      ? prisma.project.findMany({
        where: session
          ? { id: { in: projectIds }, ...projectReadScopeWhere(session) }
          : { id: { in: projectIds }, userId, deletedAt: null },
        select: { id: true, name: true },
      })
      : Promise.resolve([]),
    episodeIds.length > 0
      ? prisma.novelPromotionEpisode.findMany({
        where: {
          id: { in: episodeIds },
          novelPromotionProject: {
            project: session ? projectReadScopeWhere(session) : { userId },
          },
        },
        select: { id: true, episodeNumber: true, name: true },
      })
      : Promise.resolve([]),
  ])
  const projectMap = new Map(projects.map((project) => [project.id, project.name]))
  const episodeMap = new Map(episodes.map((episode) => [episode.id, { episodeNumber: episode.episodeNumber, name: episode.name }]))

  const isInternalViewer = isInternalBillingViewer(session)
  return visibleTransactions.map((item) => {
    const rawMeta = parseJsonRecord(item.billingMeta ?? null)
    const billingMeta = stripInternalBillingMetadata(rawMeta, isInternalViewer)
    const managerPaid = isManagerPaid(item, scope)
    const rawAction = item.taskType ?? extractActionFromDescription(item.description)
    const resolvedAction = rawAction
      ? resolveWorkflowOperation(rawAction, rawMeta, new Set())
      : null

    return {
      ...item,
      amount: toMoneyNumber(item.amount),
      balanceAfter: managerPaid ? null : toMoneyNumber(item.balanceAfter),
      paidBy: managerPaid ? 'manager' as const : undefined,
      action: resolvedAction,
      projectName: item.projectId ? (projectMap.get(item.projectId) ?? null) : null,
      episodeNumber: item.episodeId ? (episodeMap.get(item.episodeId)?.episodeNumber ?? null) : null,
      episodeName: item.episodeId ? (episodeMap.get(item.episodeId)?.name ?? null) : null,
      billingMeta,
      createdAt: item.createdAt.toISOString(),
    }
  })
}

function buildPricingSummary() {
  const entries = listBuiltinPricingCatalog()
  return {
    success: true,
    currency: BILLING_CURRENCY,
    version: BUILTIN_PRICING_VERSION,
    totalModels: entries.length,
    byApiType: API_TYPES.map((apiType) => {
      const matched = entries.filter((entry) => entry.apiType === apiType)
      const amounts = matched.flatMap(pricingAmounts).filter((amount) => Number.isFinite(amount))
      return {
        apiType,
        providerCount: new Set(matched.map((entry) => entry.provider)).size,
        modelCount: matched.length,
        minAmount: amounts.length > 0 ? Math.min(...amounts) : null,
        maxAmount: amounts.length > 0 ? Math.max(...amounts) : null,
      }
    }),
  }
}

export async function buildServiceRecordsOverview(userId: string, options: BuildServiceRecordsOverviewOptions = {}) {
  const scope = await resolveRecordScope({ id: userId, actorId: options.actorId })
  const taskLimit = normalizeTaskLimit(options.limit)
  const taskReadLimit = resolveTaskReadLimit(taskLimit)
  const [tasksRaw, balance, totalSpent, transactions, usageCostsRaw, virtualUsageCosts] = await Promise.all([
    readTaskRows(scope, taskReadLimit),
    getBalance(scope.kind === 'self' ? scope.actorId : userId),
    scope.kind === 'self'
      ? prisma.balanceTransaction.aggregate({
        where: { AND: [transactionWhere(scope), { type: 'consume' }] },
        _sum: { amount: true },
      })
      : getVisibleUserTotalSpent(userId, consumeTransactionWhere(scope)),
    buildTransactions(scope, options.session),
    readUsageCosts(scope),
    readVirtualConsumeUsageCosts(scope),
  ])
  const hiddenProjectIds = options.session
    ? await findHiddenProjectIds(options.session, [
      ...tasksRaw.map((task) => task.projectId),
      ...usageCostsRaw.map((row) => row.projectId),
    ])
    : new Set<string>()
  const visibleTasks = tasksRaw.filter((task) => !isInternalTask(task) && !hiddenProjectIds.has(task.projectId))
  const tasks = visibleTasks.slice(0, taskLimit)
  const usageCosts = [
    ...usageCostsRaw.filter((row) => !isInternalUsageCost(row) && !hiddenProjectIds.has(row.projectId)),
    ...virtualUsageCosts.rows,
  ].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
  const costs = await buildCostSummary(userId, usageCosts, options.session)
  const usageRows = buildUsageRows(tasks, usageCosts)
  const dailyUsage = buildDailyUsage(tasks, usageCosts)
  const usageSummary = buildUsageSummary(tasks, usageCosts, usageRows)
  const report = await buildFilterableReport(scope, options.session)
  const visibleTotalSpent = scope.kind === 'self'
    ? Math.abs(toMoneyNumber((totalSpent as Prisma.GetBalanceTransactionAggregateType<{
      _sum: { amount: true }
    }>)._sum.amount))
    : totalSpent as number

  return {
    success: true,
    source: 'service-records-overview',
    taskWindow: {
      limit: taskLimit,
      readLimit: taskReadLimit,
      rawCount: tasksRaw.length,
      filteredInternalCount: tasksRaw.length - visibleTasks.length,
      returnedCount: tasks.length,
      hasMore: visibleTasks.length > tasks.length,
    },
    tasks,
    balance: {
      success: true,
      currency: BILLING_CURRENCY,
      balance: balance.balance,
      frozenAmount: balance.frozenAmount,
      totalSpent: visibleTotalSpent,
    },
    costs,
    transactions,
    pricing: buildPricingSummary(),
    stats: buildStats(tasks),
    recentFailures: tasks.filter((task) => task.status === 'failed' && taskErrorMessage(task)).slice(0, 3),
    usageRows,
    dailyUsage,
    usageSummary,
    serviceConfigRows: buildServiceConfigRows(tasks),
    report,
  }
}
