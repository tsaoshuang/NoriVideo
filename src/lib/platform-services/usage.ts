import { prisma } from '@/lib/prisma'
import { logWarn } from '@/lib/logging/core'
import { getLogContext } from '@/lib/logging/context'
import { getAccountActorContext } from '@/lib/account/request-context'
import { summarizeUsageRowsByType } from '@/lib/platform-services/model-type-usage'
import { summarizeUsageRowsByProvider } from '@/lib/platform-services/provider-usage'
import { calculateUsageCost } from '@/lib/platform-services/usage-cost'

export { calculateUsageCost } from '@/lib/platform-services/usage-cost'

type ServiceUsageRow = {
  provider: string
  modelKey: string | null
  serviceType: string
  operation: string
  status: string
  inputTokens: number
  outputTokens: number
  units: number | { toString(): string }
  metadata?: unknown
  latencyMs: number | null
  createdAt: Date
}

type ServiceUsageModel = {
  create(args: unknown): Promise<unknown>
  findMany(args: unknown): Promise<ServiceUsageRow[]>
}

const serviceUsageModel = (prisma as unknown as { serviceUsageRecord: ServiceUsageModel }).serviceUsageRecord

export interface ServiceUsageInput {
  provider: string
  modelKey?: string | null
  serviceType: 'llm' | 'image' | 'video' | 'audio' | 'storage' | 'video-repaint'
  operation: string
  status?: 'success' | 'failed'
  userId?: string | null
  projectId?: string | null
  inputTokens?: number
  outputTokens?: number
  units?: number
  metadata?: Record<string, unknown>
  latencyMs?: number | null
  errorCode?: string | null
}

function nonNegativeInteger(value: unknown): number {
  const numeric = Number(value)
  return Number.isFinite(numeric) ? Math.max(0, Math.floor(numeric)) : 0
}

function compact(value: unknown, max = 255): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function resolveServiceUsageUserId(explicitUserId: string, contextUserId: string): string | null {
  const actorContext = getAccountActorContext()
  const actorId = compact(actorContext?.actorId, 191)
  const workspaceOwnerId = compact(actorContext?.workspaceOwnerId, 191)
  if (explicitUserId) {
    if (actorId && workspaceOwnerId && explicitUserId === workspaceOwnerId && actorId !== workspaceOwnerId) {
      return actorId
    }
    return explicitUserId
  }
  return actorId || contextUserId || null
}

export async function recordServiceUsage(input: ServiceUsageInput): Promise<void> {
  try {
    const logContext = getLogContext()
    const explicitUserId = compact(input.userId, 191)
    const contextUserId = compact(getLogContext().userId, 191)
    const contextProjectId = compact(logContext.projectId, 191)
    await serviceUsageModel.create({
      data: {
        provider: compact(input.provider, 128) || 'unknown',
        modelKey: compact(input.modelKey) || null,
        serviceType: compact(input.serviceType, 32) || 'unknown',
        operation: compact(input.operation, 128) || 'unknown',
        status: input.status === 'failed' ? 'failed' : 'success',
        // Explicit caller userId takes precedence over ambient logContext, while a verified subaccount actor context
        // prevents workspaceOwnerId (session.user.id / job.data.userId) from overriding the acting member.
        userId: resolveServiceUsageUserId(explicitUserId, contextUserId),
        projectId: compact(input.projectId, 191) || contextProjectId || null,
        inputTokens: nonNegativeInteger(input.inputTokens),
        outputTokens: nonNegativeInteger(input.outputTokens),
        units: Number.isFinite(Number(input.units)) ? Math.max(0, Number(input.units)) : 1,
        ...(input.metadata ? { metadata: input.metadata } : {}),
        latencyMs: input.latencyMs == null ? null : nonNegativeInteger(input.latencyMs),
        errorCode: compact(input.errorCode, 128) || null,
      },
    })
  } catch (error) {
    logWarn('[ServiceUsage] 记录外部服务用量失败', {
      provider: input.provider,
      modelKey: input.modelKey,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

export function recordServiceUsageInBackground(input: ServiceUsageInput): void {
  if (process.env.NODE_ENV === 'test' && process.env.NORI_TEST_SERVICE_USAGE !== 'true') return
  const logContext = getLogContext()
  const contextUserId = compact(logContext.userId, 191)
  const contextProjectId = compact(logContext.projectId, 191)
  const resolvedUserId = resolveServiceUsageUserId(compact(input.userId, 191), contextUserId)
  const nextInput: ServiceUsageInput = {
    ...input,
    ...(resolvedUserId ? { userId: resolvedUserId } : {}),
    ...(!compact(input.projectId, 191) && contextProjectId ? { projectId: contextProjectId } : {}),
  }
  void recordServiceUsage(nextInput)
}

export async function getPlatformServiceUsageOverview(days = 30) {
  const normalizedDays = days === 7 || days === 90 ? days : 30
  const since = new Date(Date.now() - normalizedDays * 24 * 60 * 60 * 1_000)
  const [records, media] = await Promise.all([
    serviceUsageModel.findMany({
      where: { createdAt: { gte: since } },
      select: {
        provider: true,
        modelKey: true,
        serviceType: true,
        operation: true,
        status: true,
        inputTokens: true,
        outputTokens: true,
        units: true,
        metadata: true,
        latencyMs: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.mediaObject.aggregate({
      _count: { id: true },
      _sum: { sizeBytes: true },
    }),
  ])

  type UsageRow = {
    provider: string
    modelKey: string | null
    serviceType: string
    operation: string
    calls: number
    success: number
    failed: number
    inputTokens: number
    outputTokens: number
    units: number
    latencyTotal: number
    latencyCount: number
    lastUsedAt: Date
    cost: number
  }
  const grouped = new Map<string, UsageRow>()
  for (const record of records) {
    const key = `${record.provider}\u0000${record.modelKey || ''}\u0000${record.serviceType}\u0000${record.operation}`
    const row = grouped.get(key) || {
      provider: record.provider,
      modelKey: record.modelKey,
      serviceType: record.serviceType,
      operation: record.operation,
      calls: 0,
      success: 0,
      failed: 0,
      inputTokens: 0,
      outputTokens: 0,
      units: 0,
      latencyTotal: 0,
      latencyCount: 0,
      lastUsedAt: record.createdAt,
      cost: 0,
    }
    row.calls += 1
    if (record.status === 'failed') row.failed += 1
    else row.success += 1
    row.inputTokens += record.inputTokens
    row.outputTokens += record.outputTokens
    row.units += Number(record.units)
    row.cost += calculateUsageCost(record)
    if (typeof record.latencyMs === 'number') {
      row.latencyTotal += record.latencyMs
      row.latencyCount += 1
    }
    if (record.createdAt > row.lastUsedAt) row.lastUsedAt = record.createdAt
    grouped.set(key, row)
  }

  const rows = Array.from(grouped.values())
    .sort((left, right) => right.calls - left.calls || right.lastUsedAt.getTime() - left.lastUsedAt.getTime())
    .map((row) => ({
      provider: row.provider,
      modelKey: row.modelKey,
      serviceType: row.serviceType,
      operation: row.operation,
      calls: row.calls,
      success: row.success,
      failed: row.failed,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      units: row.units,
      averageLatencyMs: row.latencyCount ? Math.round(row.latencyTotal / row.latencyCount) : null,
      lastUsedAt: row.lastUsedAt.toISOString(),
      cost: Math.round(row.cost * 1_000_000) / 1_000_000,
    }))

  const totalLatency = records.reduce((sum, record) => sum + (record.latencyMs || 0), 0)
  const latencyCount = records.filter((record) => typeof record.latencyMs === 'number').length
  const byType = summarizeUsageRowsByType(rows).byType
  return {
    rangeDays: normalizedDays,
    collectedSince: since.toISOString(),
    summary: {
      calls: records.length,
      success: records.filter((record) => record.status !== 'failed').length,
      failed: records.filter((record) => record.status === 'failed').length,
      cost: Math.round(records.reduce((sum, record) => sum + calculateUsageCost(record), 0) * 1_000_000) / 1_000_000,
      averageLatencyMs: latencyCount ? Math.round(totalLatency / latencyCount) : null,
      byType,
    },
    rows,
    byProvider: summarizeUsageRowsByProvider(rows),
    storage: {
      objectCount: media._count.id,
      knownBytes: Number(media._sum.sizeBytes || 0),
    },
  }
}
