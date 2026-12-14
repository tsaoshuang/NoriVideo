import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireProjectAuthLight, isErrorResponse } from '@/lib/api-auth'
import { apiHandler, ApiError, getRequestId } from '@/lib/api-errors'
import { submitTask } from '@/lib/task/submitter'
import { assertWorkspaceBatchSizeAllowed } from '@/lib/payments/entitlements'
import { resolveRequiredTaskLocale } from '@/lib/task/resolve-locale'
import { TASK_TYPE } from '@/lib/task/types'
import { buildDefaultTaskBillingInfo } from '@/lib/billing'
import { BillingOperationError } from '@/lib/billing/errors'
import { hasPanelVideoOutput } from '@/lib/task/has-output'
import { withTaskUiPayload } from '@/lib/task/ui-payload'
import { parseModelKeyStrict, type CapabilityValue } from '@/lib/model-config-contract'
import {
  resolveBuiltinCapabilitiesByModelKey,
} from '@/lib/model-capabilities/lookup'
import { resolveBuiltinPricing } from '@/lib/model-pricing/lookup'
import { resolveProjectModelCapabilityGenerationOptions } from '@/lib/config-service'
import { withRecommendedVideoDurationOptions } from '@/lib/video/recommended-duration'
import { resolveRuntimeModelKey } from '@/lib/nori-model-catalog'
import { isBopbopModelKey } from '@/lib/canvas/generator-options'
import { getPlatformServiceConfigResponse } from '@/lib/platform-services/config'
import { resolveModelKeyForViewer, viewerContextFromSession } from '@/lib/platform-services/model-selection'

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function toVideoRuntimeSelections(value: unknown): Record<string, CapabilityValue> {
  if (!isRecord(value)) return {}
  const selections: Record<string, CapabilityValue> = {}
  for (const [field, raw] of Object.entries(value)) {
    if (field === 'aspectRatio') continue
    if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
      selections[field] = raw
    }
  }
  return selections
}

function resolveVideoGenerationMode(payload: unknown): 'normal' | 'firstlastframe' {
  if (!isRecord(payload)) return 'normal'
  return isRecord(payload.firstLastFrame) ? 'firstlastframe' : 'normal'
}

function isSeedance2Model(modelKey: string): boolean {
  const parsed = parseModelKeyStrict(resolveRuntimeModelKey(modelKey) || modelKey)
  if (!parsed) return false
  return (parsed.provider === 'kuaizi' || parsed.provider === 'topenrouter' || parsed.provider === 'bytestream')
    && (
      parsed.modelId.startsWith('doubao-seedance-2-0')
      || parsed.modelId === 'doubao-seedance-2-5'
      || parsed.modelId === 'doubao-seedance-2-5-flash'
      || parsed.modelId === 'doubao-seedance-2-5-260628'
      || parsed.modelId === 'doubao-seedance-2-5-260628-intl'
      || parsed.modelId === 'doubao-seedance-2-5-260628-exp'
    )
}

function resolveVideoModelKeyFromPayload(payload: Record<string, unknown>): string | null {
  const firstLast = isRecord(payload.firstLastFrame) ? payload.firstLastFrame : null
  if (firstLast && typeof firstLast.flModel === 'string' && parseModelKeyStrict(firstLast.flModel)) {
    return firstLast.flModel
  }
  if (typeof payload.videoModel === 'string' && parseModelKeyStrict(payload.videoModel)) {
    return payload.videoModel
  }
  return null
}

function readDurationOptionsForVideoModel(modelKey: string): readonly CapabilityValue[] | undefined {
  return resolveBuiltinCapabilitiesByModelKey('video', modelKey)?.video?.durationOptions
}

function withPanelRecommendedDurationPayload(
  payload: Record<string, unknown>,
  panel: {
    duration?: number | null
    description?: string | null
    videoPrompt?: string | null
    firstLastFramePrompt?: string | null
    srtSegment?: string | null
    shotType?: string | null
    cameraMove?: string | null
  },
  runtimeModelKey?: string,
): Record<string, unknown> {
  const modelKey = resolveVideoModelKeyFromPayload(payload)
  if (!modelKey) return payload
  const capabilityModelKey = runtimeModelKey || modelKey
  const capabilities = resolveBuiltinCapabilitiesByModelKey('video', capabilityModelKey)
  const recommended = withRecommendedVideoDurationOptions(
    panel,
    toVideoRuntimeSelections(payload.generationOptions),
    capabilities?.video?.durationOptions ?? readDurationOptionsForVideoModel(modelKey),
  )
  const isBopbop = isBopbopModelKey(capabilityModelKey) || isBopbopModelKey(modelKey)
  const supportsGenerateAudio = !isBopbop && capabilities?.video?.supportGenerateAudio === true
  if (supportsGenerateAudio && recommended.generateAudio === undefined) {
    recommended.generateAudio = true
  }
  if (isBopbop) {
    delete recommended.generateAudio
  }
  return {
    ...payload,
    generationOptions: recommended,
  }
}

function requireVideoModelKeyFromPayload(payload: unknown): string {
  if (!isRecord(payload) || typeof payload.videoModel !== 'string' || !parseModelKeyStrict(payload.videoModel)) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'VIDEO_MODEL_REQUIRED',
      field: 'videoModel',
    })
  }
  return payload.videoModel
}

function validateFirstLastFrameModel(input: unknown) {
  if (input === undefined || input === null) return
  if (!isRecord(input)) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'FIRSTLASTFRAME_PAYLOAD_INVALID',
      field: 'firstLastFrame',
    })
  }

  const flModel = input.flModel
  if (typeof flModel !== 'string' || !parseModelKeyStrict(flModel)) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'FIRSTLASTFRAME_MODEL_INVALID',
      field: 'firstLastFrame.flModel',
    })
  }

  const capabilities = resolveBuiltinCapabilitiesByModelKey('video', flModel)
  if (capabilities?.video?.firstlastframe !== true) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'FIRSTLASTFRAME_MODEL_UNSUPPORTED',
      field: 'firstLastFrame.flModel',
    })
  }
}

async function validateVideoCapabilityCombination(input: {
  payload: unknown
  projectId: string
  userId: string
}) {
  const payload = input.payload
  if (!isRecord(payload)) return
  const modelKey = resolveVideoModelKeyFromPayload(payload)
  if (!modelKey) return

  // Skip validation for models not in the built-in capability catalog
  const builtinCaps = resolveBuiltinCapabilitiesByModelKey('video', modelKey)
  if (!builtinCaps) return

  const runtimeSelections = toVideoRuntimeSelections(payload.generationOptions)
  runtimeSelections.generationMode = resolveVideoGenerationMode(payload)

  let resolvedOptions: Record<string, CapabilityValue>
  try {
    resolvedOptions = await resolveProjectModelCapabilityGenerationOptions({
      projectId: input.projectId,
      userId: input.userId,
      modelType: 'video',
      modelKey,
      runtimeSelections,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new ApiError('INVALID_PARAMS', {
      code: 'VIDEO_CAPABILITY_COMBINATION_UNSUPPORTED',
      field: 'generationOptions',
      details: {
        model: modelKey,
        selections: runtimeSelections,
        message,
      },
    })
  }

  const resolution = resolveBuiltinPricing({
    apiType: 'video',
    model: modelKey,
    selections: {
      ...resolvedOptions,
      ...(isSeedance2Model(modelKey) ? { containsVideoInput: false } : {}),
    },
  })
  if (resolution.status === 'missing_capability_match') {
    throw new ApiError('INVALID_PARAMS', {
      code: 'VIDEO_CAPABILITY_COMBINATION_UNSUPPORTED',
      field: 'generationOptions',
      details: {
        model: modelKey,
        selections: resolvedOptions,
      },
    })
  }
}

function buildVideoPanelBillingInfoOrThrow(payload: unknown) {
  try {
    return buildDefaultTaskBillingInfo(TASK_TYPE.VIDEO_PANEL, isRecord(payload) ? payload : null)
  } catch (error) {
    if (
      error instanceof BillingOperationError
      && (
        error.code === 'BILLING_UNKNOWN_VIDEO_CAPABILITY_COMBINATION'
        || error.code === 'BILLING_UNKNOWN_VIDEO_RESOLUTION'
      )
    ) {
      throw new ApiError('INVALID_PARAMS', {
        code: 'VIDEO_CAPABILITY_COMBINATION_UNSUPPORTED',
        field: 'generationOptions',
      })
    }
    // Model not in built-in pricing catalog — allow task to proceed;
    // actual billing will be resolved downstream where billing mode is checked.
    if (
      error instanceof BillingOperationError
      && error.code === 'BILLING_UNKNOWN_MODEL'
    ) {
      return null
    }
    throw error
  }
}

export const POST = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) => {
  const { projectId } = await context.params

  const authResult = await requireProjectAuthLight(projectId)
  if (isErrorResponse(authResult)) return authResult
  const { session } = authResult

  const body = await request.json()
  const requestedVideoModel = requireVideoModelKeyFromPayload(body)
  const platformConfig = getPlatformServiceConfigResponse()
  const viewer = viewerContextFromSession(session)
  const videoAccess = resolveModelKeyForViewer(platformConfig, requestedVideoModel, 'video', viewer)
  if (!videoAccess.allowed) {
    throw new ApiError('FORBIDDEN', { message: videoAccess.reason })
  }
  body.videoModel = videoAccess.modelKey
  let effectiveRuntimeVideoModelKey = videoAccess.runtimeModelKey || videoAccess.modelKey
  if (isRecord(body?.firstLastFrame) && typeof body.firstLastFrame.flModel === 'string' && body.firstLastFrame.flModel.trim()) {
    const flAccess = resolveModelKeyForViewer(platformConfig, body.firstLastFrame.flModel, 'video', viewer)
    if (!flAccess.allowed) {
      throw new ApiError('FORBIDDEN', { message: flAccess.reason })
    }
    body.firstLastFrame.flModel = flAccess.modelKey
    effectiveRuntimeVideoModelKey = flAccess.runtimeModelKey || flAccess.modelKey
  }
  const locale = resolveRequiredTaskLocale(request, body)
  const isBatch = body?.all === true

  validateFirstLastFrameModel(body?.firstLastFrame)
  await validateVideoCapabilityCombination({
    payload: body,
    projectId,
    userId: session.user.id,
  })

  if (isBatch) {
    const episodeId = typeof body?.episodeId === 'string' ? body.episodeId.trim() : ''
    if (!episodeId) {
      throw new ApiError('INVALID_PARAMS')
    }

    const episode = await prisma.novelPromotionEpisode.findFirst({
      where: {
        id: episodeId,
        novelPromotionProject: {
          projectId,
        },
      },
      select: { id: true },
    })
    if (!episode) {
      throw new ApiError('NOT_FOUND')
    }

    const panels = await prisma.novelPromotionPanel.findMany({
      where: {
        storyboard: { episodeId: episode.id },
        imageUrl: { not: null },
        OR: [
          { videoUrl: null },
          { videoUrl: '' },
        ],
      },
      select: {
        id: true,
        storyboard: {
          select: {
            episodeId: true,
          },
        },
        duration: true,
        description: true,
        videoPrompt: true,
        firstLastFramePrompt: true,
        srtSegment: true,
        shotType: true,
        cameraMove: true,
      },
    })

    if (panels.length === 0) {
      return NextResponse.json({ tasks: [], total: 0 })
    }

    // BILL-039: Enforce membership batch-size quota and submit serially so concurrency counting cannot race
    await assertWorkspaceBatchSizeAllowed(session.user.id, panels.length)

    const results = []
    for (const panel of panels) {
      const panelPayload = withPanelRecommendedDurationPayload(body, panel, effectiveRuntimeVideoModelKey)
      const submitted = await submitTask({
        userId: session.user.id,
        locale,
        requestId: getRequestId(request),
        projectId,
        episodeId: panel.storyboard.episodeId,
        type: TASK_TYPE.VIDEO_PANEL,
        targetType: 'NovelPromotionPanel',
        targetId: panel.id,
        payload: withTaskUiPayload(panelPayload, {
          hasOutputAtStart: await hasPanelVideoOutput(panel.id),
        }),
        dedupeKey: `video_panel:${panel.id}`,
        billingInfo: buildVideoPanelBillingInfoOrThrow(panelPayload),
      })
      results.push(submitted)
    }

    return NextResponse.json({ tasks: results, total: panels.length })
  }

  const storyboardId = typeof body?.storyboardId === 'string' ? body.storyboardId.trim() : ''
  const panelIndex = body?.panelIndex
  if (!storyboardId || panelIndex === undefined) {
    throw new ApiError('INVALID_PARAMS')
  }

  const panel = await prisma.novelPromotionPanel.findFirst({
    where: {
      storyboardId,
      panelIndex: Number(panelIndex),
      storyboard: {
        episode: {
          novelPromotionProject: {
            projectId,
          },
        },
      },
    },
    select: {
      id: true,
      storyboard: {
        select: {
          episodeId: true,
        },
      },
      duration: true,
      description: true,
      videoPrompt: true,
      firstLastFramePrompt: true,
      srtSegment: true,
      shotType: true,
      cameraMove: true,
    },
  })

  if (!panel) {
    throw new ApiError('NOT_FOUND')
  }

  const panelPayload = withPanelRecommendedDurationPayload(body, panel, effectiveRuntimeVideoModelKey)
  const result = await submitTask({
    userId: session.user.id,
    locale,
    requestId: getRequestId(request),
    projectId,
    episodeId: panel.storyboard.episodeId,
    type: TASK_TYPE.VIDEO_PANEL,
    targetType: 'NovelPromotionPanel',
    targetId: panel.id,
    payload: withTaskUiPayload(panelPayload, {
      hasOutputAtStart: await hasPanelVideoOutput(panel.id),
    }),
    dedupeKey: `video_panel:${panel.id}`,
    billingInfo: buildVideoPanelBillingInfoOrThrow(panelPayload),
  })

  return NextResponse.json(result)
})
