import { prisma } from '@/lib/prisma'
import { sanitizePublicCanvasData } from '@/lib/task/public-presentation'
import { getPlatformServiceConfigResponse, type PlatformServiceConfigResponse } from '@/lib/platform-services/config'
import { customerModelDisplayName, isInternalModelViewer, type ModelViewerContext } from '@/lib/platform-services/model-selection'
import { resolveModelDisplayNameMapForKeys } from '@/lib/batch-workflow/model-display-names'
import type { CanvasGenerationHistoryItem, CanvasGenerationReferenceSummary } from '@/features/canvas/types'

const UPSTREAM_PROVIDER_KEY_RE = /^(?:bopbop|topenrouter|kuaizi|huimengi|ailink|openlux|ark|tgg)::/i
const UPSTREAM_PROVIDER_TOKEN_RE = /\b(?:bopbop|topenrouter|kuaizi|huimengi|ailink|openlux|tgg)\b|::/i

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function references(value: unknown): CanvasGenerationReferenceSummary[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const ref = record(entry)
    if (typeof ref.id !== 'string' || typeof ref.title !== 'string' || (ref.type !== 'image' && ref.type !== 'video' && ref.type !== 'audio')) return []
    return [ref as CanvasGenerationReferenceSummary]
  })
}

function safePlatformConfig(override?: PlatformServiceConfigResponse | null): PlatformServiceConfigResponse | null {
  if (override) return override
  try {
    return getPlatformServiceConfigResponse()
  } catch {
    return null
  }
}

function resolveSafeModelKey(
  rawCandidate: string | null | undefined,
  context: {
    viewer?: ModelViewerContext | null
    platformConfig: PlatformServiceConfigResponse | null
    internalViewer: boolean
  },
): string | null {
  const key = typeof rawCandidate === 'string' ? rawCandidate.trim() : ''
  if (!key) return null
  if (!UPSTREAM_PROVIDER_KEY_RE.test(key)) return key
  if (context.internalViewer) return key

  const rawModelId = key.split('::').slice(1).join('::').trim()
  if (context.platformConfig) {
    const displayMap = resolveModelDisplayNameMapForKeys(context.platformConfig, [key], { viewer: context.viewer })
    const resolved = displayMap[key]?.trim()
    const knownWhiteLabel = customerModelDisplayName(key)
    const hasCatalogRoute = Array.isArray(context.platformConfig.catalogRoutes)
      && context.platformConfig.catalogRoutes.some((route) => route.targetModelKey === key && Boolean(route.displayName?.trim()))
    const resolvedFromKnownAlias = Boolean(resolved && (hasCatalogRoute || (knownWhiteLabel && knownWhiteLabel !== rawModelId)))
    if (resolved && resolvedFromKnownAlias && !UPSTREAM_PROVIDER_TOKEN_RE.test(resolved)) {
      return resolved
    }
  }
  const customerName = customerModelDisplayName(key)
  if (customerName && customerName !== rawModelId && !UPSTREAM_PROVIDER_TOKEN_RE.test(customerName)) {
    return customerName
  }
  return null
}

/** The node JSON holds recent history. Completed generation assets remain addressable after it is compacted. */
export async function readCanvasVideoHistory(
  projectId: string,
  canvasId: string,
  nodeId: string,
  recent: CanvasGenerationHistoryItem[],
  options?: {
    viewer?: ModelViewerContext | null
    platformConfig?: PlatformServiceConfigResponse | null
  },
) {
  const assets = await prisma.frameosToolboxAsset.findMany({
    where: {
      projectId,
      type: 'video',
      bizType: 'video_generation',
      status: 'ready',
      resultUrl: { not: null },
      AND: [
        { params: { path: '$.canvasId', equals: canvasId } },
        { params: { path: '$.nodeId', equals: nodeId } },
      ],
    },
    orderBy: { createdAt: 'desc' },
    select: { id: true, resultUrl: true, materialId: true, modelId: true, params: true, createdAt: true },
  })
  const platformConfig = safePlatformConfig(options?.platformConfig)
  const internalViewer = Boolean(platformConfig && options?.viewer && isInternalModelViewer(platformConfig, options.viewer))
  const modelContext = { viewer: options?.viewer, platformConfig, internalViewer }
  const cachedAssetIds = new Set(recent.filter((item) => item.status === 'ready' && item.url).map((item) => item.assetId))
  const archived: CanvasGenerationHistoryItem[] = assets.filter((asset) => !cachedAssetIds.has(asset.id)).map((asset) => {
    const params = record(asset.params)
    const parameters: NonNullable<CanvasGenerationHistoryItem['parameters']> = {}
    for (const key of ['inputMode', 'aspectRatio', 'resolution', 'quality', 'duration', 'fps', 'generateAudio']) {
      const value = params[key]
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') parameters[key] = value
    }
    const rawParamsModelKey = typeof params.modelKey === 'string' && params.modelKey.trim() ? params.modelKey.trim() : null
    const modelKey = rawParamsModelKey
      ? resolveSafeModelKey(rawParamsModelKey, modelContext)
      : resolveSafeModelKey(asset.modelId, modelContext)
    return {
      id: `asset:${asset.id}`,
      assetId: asset.id,
      url: asset.resultUrl,
      materialId: asset.materialId,
      modelKey,
      prompt: typeof params.prompt === 'string' ? params.prompt : null,
      references: references(params.referenceSummary),
      parameters,
      source: 'generation',
      status: 'ready',
      createdAt: asset.createdAt.toISOString(),
    }
  })
  const archiveByAssetId = new Map(archived.map((item) => [item.assetId, item]))
  const recentAssetIds = new Set(recent.map((item) => item.assetId))
  const history = recent.map((item) => {
    const completed = archiveByAssetId.get(item.assetId)
    const safeModelKey = resolveSafeModelKey(item.modelKey ?? completed?.modelKey, modelContext)
    if (!completed) {
      return item.modelKey === safeModelKey ? item : { ...item, modelKey: safeModelKey }
    }
    return {
      ...item,
      url: completed.url,
      materialId: completed.materialId,
      modelKey: safeModelKey,
      prompt: item.prompt ?? completed.prompt ?? null,
      references: item.references ?? completed.references,
      parameters: item.parameters ?? completed.parameters,
      status: 'ready' as const,
      errorMessage: null,
    }
  })
  return [...history, ...sanitizePublicCanvasData(archived.filter((item) => !recentAssetIds.has(item.assetId))) as CanvasGenerationHistoryItem[]]
}
