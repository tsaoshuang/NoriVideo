import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireProjectAuthLight, requireUserAuth } from '@/lib/api-auth'
import { getProjectModelConfig, getUserModelConfig } from '@/lib/config-service'
import { resolveBuiltinCapabilitiesByModelKey, getCapabilityOptionFields } from '@/lib/model-capabilities/lookup'
import {
  customerModelDisplayName,
  isInternalModelViewer,
  listSelectableModelAliasesForViewer,
  listSelectableModelsForViewer,
  providerModelDisplayName,
  resolveSelectableModelKeyForViewer,
  viewerContextFromSession,
} from '@/lib/platform-services/model-selection'
import { isTeamModelKey } from '@/lib/platform-services/team-model-mappings-contract'
import {
  canvasImageAspectRatioOptions,
  canvasVideoAspectRatioOptions,
  isBopbopGptImageModelKey,
  isBopbopModelKey,
  resolveVideoModelSurfaceFlags,
  videoSoundPolicy,
} from '@/lib/canvas/generator-options'
import { parseModelKeyStrict } from '@/lib/model-config-contract'
import { getFrameos3DModelAvailability } from '@/lib/model3d/frameos-3d-provider'
import { resolveCanvasGenerationInputSchema } from '@/lib/canvas/generation-input-schema'
import { audioDurationBounds } from '@/lib/audio/generation-contract'
import { resolveAudioGenerationAvailability } from '@/lib/audio/provider'
import { getPlatformServiceConfigResponse } from '@/lib/platform-services/config'
import { getLatestServiceHealth } from '@/lib/platform-services/health'
import { resolveConfiguredModelAvailability } from '@/lib/platform-services/model-availability'
import { sanitizePublicError } from '@/lib/errors/sanitize-public-error'
import { getArkVideoUnderstandingConfig } from '@/lib/volcengine/video-understanding'
import { calcRetailImage } from '@/lib/billing/cost'
import { resolveVideoReferenceSyntax } from '@/lib/novel-promotion/seedance-prompt-assets'
import { VIDEO_UNDERSTANDING_MODEL_OPTIONS } from '@/lib/batch-workflow/types'
import { buildViewerModelDisplayNameMap } from '@/lib/batch-workflow/model-display-names'

export const GET = apiHandler(async (request: NextRequest) => {
  const projectId = request.nextUrl.searchParams.get('projectId')?.trim() || ''
  const authResult = projectId
    ? await requireProjectAuthLight(projectId)
    : await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult
  const { session } = authResult

  const [defaults, cachedHealth] = await Promise.all([
    projectId
      ? getProjectModelConfig(projectId, session.user.id)
      : getUserModelConfig(session.user.id),
    // Health checks are explicitly initiated from the admin console. Reading
    // their latest persisted result here is cheap and never calls a provider.
    getLatestServiceHealth().catch(() => []),
  ])
  const platformConfig = getPlatformServiceConfigResponse()
  const viewer = viewerContextFromSession(session)
  const internalViewer = isInternalModelViewer(platformConfig, viewer)
  const textModels = listSelectableModelsForViewer(platformConfig, 'llm', viewer)
  const imageModels = listSelectableModelsForViewer(platformConfig, 'image', viewer)
  const videoModels = listSelectableModelsForViewer(platformConfig, 'video', viewer)

  function mapModels(type: 'llm' | 'image' | 'video', models: ReturnType<typeof listSelectableModelsForViewer>) {
    return models.map((model) => {
      const availability = resolveConfiguredModelAvailability({
        modelKey: model.modelKey,
        type,
        config: platformConfig,
        health: cachedHealth,
        redactProviderNames: !internalViewer,
        viewer,
      })
      const { runtimeModelKey, ...publicAvailability } = availability
      const resolvedModelKey = model.runtimeModelKey || runtimeModelKey || model.modelKey
      const capabilities = resolveBuiltinCapabilitiesByModelKey(type, resolvedModelKey)
      const capabilityOptions = getCapabilityOptionFields(type, capabilities)
      const videoFlags = type === 'video'
        ? resolveVideoModelSurfaceFlags(resolvedModelKey)
        : null
      const modelOptions = type === 'image' && isBopbopGptImageModelKey(resolvedModelKey)
        ? {
            ...capabilityOptions,
            aspectRatio: [...canvasImageAspectRatioOptions(resolvedModelKey)],
          }
        : type === 'video' && isBopbopModelKey(resolvedModelKey)
          ? {
              ...capabilityOptions,
              aspectRatio: [...canvasVideoAspectRatioOptions(
                resolvedModelKey,
                'text',
                videoFlags?.supportsAdaptiveAspectRatio,
              )],
            }
          : capabilityOptions
      let unitPriceCny: number | null | undefined
      if (type === 'image') {
        try {
          const price = calcRetailImage(model.modelKey, 1)
          unitPriceCny = Number.isFinite(price) && price > 0 ? Math.round(price * 10_000) / 10_000 : null
        } catch {
          unitPriceCny = null
        }
      }
      return {
        modelKey: model.modelKey,
        name: model.name,
        description: model.description || null,
        ...(model.badge ? { badge: model.badge } : {}),
        ...(model.isDefault ? { isDefault: true } : {}),
        ...(type === 'image' ? { unitPriceCny } : {}),
        ...publicAvailability,
        ...(internalViewer ? { runtimeModelKey } : {}),
        ...(type === 'video' ? { soundPolicy: videoSoundPolicy(resolvedModelKey), referenceSyntax: resolveVideoReferenceSyntax(resolvedModelKey) } : {}),
        options: modelOptions,
        inputSchema: type === 'llm' ? null : resolveCanvasGenerationInputSchema(type, capabilities),
        supportsInpaint: type === 'image' ? capabilities?.image?.supportsInpaint === true : false,
        firstLastFrame: type === 'video' ? capabilities?.video?.firstlastframe === true : false,
        supportGenerateAudio: type === 'video'
          ? (!isBopbopModelKey(resolvedModelKey) && (
            capabilities?.video
              ? capabilities.video.supportGenerateAudio === true
              : true
          ))
          : false,
        supportsOmniReferenceTaskMode: videoFlags ? videoFlags.supportsOmniReferenceTaskMode : false,
        omniReferenceTaskModes: videoFlags ? [...videoFlags.omniReferenceTaskModes] : [],
        supportsAdaptiveAspectRatio: videoFlags ? videoFlags.supportsAdaptiveAspectRatio : false,
        supportsAudioOnlyReference: videoFlags ? videoFlags.supportsAudioOnlyReference : false,
        supportsFirstFrame: videoFlags ? videoFlags.supportsFirstFrame : false,
      }
    })
  }

  const audioModels = await Promise.all(listSelectableModelsForViewer(platformConfig, 'audio', viewer).filter((model) => model.modelKey !== 'nori::nori-music' && model.modelKey !== 'nori::nori-sfx').map(async (model) => {
    const capabilities = resolveBuiltinCapabilitiesByModelKey('audio', model.runtimeModelKey || model.modelKey)
    const availability = await resolveAudioGenerationAvailability({ userId: session.user.id, modelKey: model.modelKey, viewer })
    const configuredAvailability = resolveConfiguredModelAvailability({
      modelKey: model.modelKey,
      type: 'audio',
      config: platformConfig,
      health: cachedHealth,
      redactProviderNames: !internalViewer,
      viewer,
    })
    const duration = audioDurationBounds(capabilities?.audio)
    const resolvedRuntimeKey = availability.runtimeModelKey || configuredAvailability.runtimeModelKey || model.runtimeModelKey
    const usesReferenceAudio = parseModelKeyStrict(resolvedRuntimeKey || '')?.modelId === 'seed-audio'
    const rawAudioUnavailableReason = availability.unavailableReason || configuredAvailability.unavailableReason
    const audioUnavailableReason = rawAudioUnavailableReason && !internalViewer
      ? sanitizePublicError(rawAudioUnavailableReason)
      : rawAudioUnavailableReason
    return {
      modelKey: model.modelKey,
      name: model.name,
      description: model.description || null,
      ...(model.badge ? { badge: model.badge } : {}),
      ...(model.isDefault ? { isDefault: true } : {}),
      options: getCapabilityOptionFields('audio', capabilities),
      inputSchema: resolveCanvasGenerationInputSchema('audio', capabilities),
      audioModes: availability.modes,
      usesReferenceAudio,
      configured: configuredAvailability.configured,
      available: availability.available && configuredAvailability.available,
      unavailableReason: audioUnavailableReason,
      ...(internalViewer ? { runtimeModelKey: resolvedRuntimeKey } : {}),
      healthStatus: configuredAvailability.healthStatus,
      healthMessage: configuredAvailability.healthMessage,
      healthCheckedAt: configuredAvailability.healthCheckedAt,
      minDurationSeconds: duration?.min || null,
      maxDurationSeconds: duration?.max || null,
      durationStepSeconds: duration?.step || null,
    }
  }))

  const model3dAvailability = getFrameos3DModelAvailability()
  const rawImageDefault = defaults.characterModel || defaults.locationModel || defaults.editModel || ''
  const openLuxProvider = platformConfig.providers.find((provider) => provider.id === 'openlux')
  const openLuxGeminiConfigured = Boolean(
    openLuxProvider?.hasApiKey
    || openLuxProvider?.groupApiKeyStatus?.['aistudio-gemini-3'],
  )
  const arkVideoConfig = getArkVideoUnderstandingConfig()
  const doubaoUnderstandingRoute = platformConfig.catalogRoutes?.find(
    (route) => route.key === 'nori::doubao-seed-2-1-pro',
  )
  const videoUnderstandingModels = VIDEO_UNDERSTANDING_MODEL_OPTIONS.map((option) => {
    const isGemini = option.id === 'gemini-3.8-flash'
    const configured = isGemini ? openLuxGeminiConfigured : arkVideoConfig.configured
    const adminDisabled = !isGemini && !internalViewer && doubaoUnderstandingRoute ? !doubaoUnderstandingRoute.enabled : false
    const available = configured && !adminDisabled
    return {
      modelKey: option.id,
      name: option.label,
      label: option.label,
      description: option.description,
      providerLabel: option.providerLabel,
      configured,
      available,
      unavailableReason: !configured
        ? (isGemini
          ? '平台尚未配置 OpenLux API Key，暂不可用'
          : '平台尚未配置火山方舟视频理解 API Key，暂不可用')
        : adminDisabled
          ? '管理员暂未开放该视频理解模型'
          : null,
      ...(internalViewer ? { runtimeModelKey: isGemini ? option.runtimeModelKey : `ark::${arkVideoConfig.model}` } : {}),
    }
  })
  return NextResponse.json({
    modelViewMode: internalViewer ? 'internal' : 'customer',
    videoUnderstandingModels,
    textModels: mapModels('llm', textModels),
    imageModels: mapModels('image', imageModels),
    videoModels: mapModels('video', videoModels),
    audioModels,
    modelAliases: listSelectableModelAliasesForViewer(platformConfig, viewer),
    modelDisplayNames: buildViewerModelDisplayNameMap(platformConfig, viewer),
    model3dModels: [{
      ...model3dAvailability,
      description: '3D 模型生成',
      tier: 'standard',
      configured: model3dAvailability.available,
      healthStatus: 'unknown',
      healthMessage: model3dAvailability.available ? '当前 3D 适配器未提供独立健康检测。' : null,
      healthCheckedAt: null,
    }],
    defaults: {
      textModel: resolveSelectableModelKeyForViewer(platformConfig, defaults.analysisModel || '', 'llm', viewer) || defaults.analysisModel,
      imageModel: resolveSelectableModelKeyForViewer(platformConfig, rawImageDefault, 'image', viewer) || rawImageDefault,
      editModel: resolveSelectableModelKeyForViewer(platformConfig, defaults.editModel || '', 'image', viewer) || defaults.editModel,
      storyboardModel: resolveSelectableModelKeyForViewer(platformConfig, defaults.storyboardModel || '', 'image', viewer) || defaults.storyboardModel,
      videoModel: resolveSelectableModelKeyForViewer(platformConfig, defaults.videoModel || '', 'video', viewer),
      audioModel: resolveSelectableModelKeyForViewer(platformConfig, defaults.audioModel || '', 'audio', viewer) || defaults.audioModel,
      model3dModel: model3dAvailability.modelKey,
      aspectRatio: 'videoRatio' in defaults ? defaults.videoRatio : '16:9',
      resolution: 'videoResolution' in defaults ? defaults.videoResolution : null,
    },
  })
})
