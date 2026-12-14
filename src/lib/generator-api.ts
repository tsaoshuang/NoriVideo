import { logInfo as _ulogInfo } from '@/lib/logging/core'
/**
 * 生成器统一入口（增强版）
 * 
 * 支持：
 * - 严格使用 model_key（provider::modelId）
 * - 用户自定义模型的动态路由（仅通过配置中心）
 * - 统一错误处理
 */

import type { GenerateResult } from './generators/base'
import { getProviderKey, resolveModelSelection, type ModelSelection } from './api-config'
import { generateKuaiziAudio, generateKuaiziVideo } from './providers/kuaizi'
import { generateHuimengiImage, generateHuimengiVideo } from './providers/huimengi'
import { generateOpenLuxImage } from './providers/openlux'
import { generateAilinkVideo } from './providers/ailink'
import { generateTopenrouterVideo } from './providers/topenrouter'
import { generateBopbopImage } from './providers/bopbop/image'
import { generateBopbopVideo } from './providers/bopbop/video'
import { generateBytestreamVideo } from './providers/bytestream'
import { resolveRuntimeModelKey } from './nori-model-catalog'
import { parseModelKeyStrict } from './model-config-contract'
import { recordServiceUsageInBackground } from './platform-services/usage'
import { assertCanvasImageInpaintSupported } from './canvas/image-edit-contract'
import { getAccountActorContext } from './account/request-context'
import type { ModelViewerContext } from './platform-services/model-selection'

function resolveGeneratorContext(userId: string): { actorId: string; viewer: ModelViewerContext } {
    const als = getAccountActorContext()
    const alsMatchesUser = Boolean(als && (als.workspaceOwnerId === userId || als.actorId === userId))
    const actorId = (alsMatchesUser ? als?.actorId : undefined) || userId
    const workspaceOwnerId = (alsMatchesUser ? als?.workspaceOwnerId : undefined) || userId
    return {
        actorId,
        viewer: {
            userId: actorId,
            actorId,
            workspaceOwnerId,
        },
    }
}

function buildMediaUsagePayload(input: {
    requestedModelKey: string
    fallbackRuntimeKey: string
    resolvedSelection: ModelSelection | null
    serviceType: 'image' | 'video' | 'audio'
    operation: string
    status: 'success' | 'failed'
    actorId: string
    latencyMs: number
    units: number
    metadata?: Record<string, unknown>
    errorCode: string | null
}) {
    const requestedModel = parseModelKeyStrict(input.requestedModelKey)
    const fallbackParsed = parseModelKeyStrict(input.fallbackRuntimeKey)
    const resolvedKey = input.resolvedSelection?.modelKey || fallbackParsed?.modelKey || input.fallbackRuntimeKey
    const resolvedParsed = parseModelKeyStrict(resolvedKey)
    const resolvedProvider = input.resolvedSelection?.provider
        || resolvedParsed?.provider
        || fallbackParsed?.provider
        || 'unknown'
    const mergedMetadata: Record<string, unknown> = {
        ...(input.metadata || {}),
        ...(requestedModel && requestedModel.modelKey !== resolvedKey
            ? { businessModelKey: requestedModel.modelKey }
            : {}),
    }
    return {
        provider: resolvedProvider,
        modelKey: resolvedKey,
        serviceType: input.serviceType,
        operation: input.operation,
        status: input.status,
        userId: input.actorId,
        latencyMs: input.latencyMs,
        units: input.units,
        metadata: Object.keys(mergedMetadata).length > 0 ? mergedMetadata : undefined,
        errorCode: input.errorCode,
    }
}

const IMAGE_PROVIDER_IDS = ['openlux', 'huimengi', 'bopbop'] as const
const VIDEO_PROVIDER_IDS = ['kuaizi', 'huimengi', 'ailink', 'topenrouter', 'bopbop', 'bytestream'] as const
const AUDIO_PROVIDER_IDS = ['kuaizi'] as const

/**
 * New media generation must run on the fixed platform providers: OpenLux,
 * HuiMeng or BopBop for images; Kuaizi, HuiMeng, AILink, TopenRouter, BopBop
 * or ByteStream for video; Kuaizi for audio. Historical provider branches are
 * intentionally not reachable from this entry point.
 */
function assertMediaProviderSelection(selection: ModelSelection, allowedProviders: readonly string[]): void {
    const providerKey = getProviderKey(selection.provider).toLowerCase()
    if (!allowedProviders.includes(providerKey)) {
        throw new Error(
            `MEDIA_PROVIDER_UNSUPPORTED: ${selection.mediaType} generation requires ${allowedProviders.join(' or ')}, got ${selection.modelKey}`,
        )
    }
}

/**
 * 生成图片（简化版）
 * 
 * @param userId 用户 ID
 * @param modelKey 模型唯一键（provider::modelId）
 * @param prompt 提示词
 * @param options 生成选项
 */
async function generateImageInternal(
    userId: string,
    modelKey: string,
    prompt: string,
    options?: {
        referenceImages?: string[]
        aspectRatio?: string
        resolution?: string
        quality?: string
        outputFormat?: string
        keepOriginalAspectRatio?: boolean  // 🔥 编辑时保持原图比例
        size?: string  // 🔥 直接指定像素尺寸如 "3840x2160"（优先于 aspectRatio）
        n?: number
        responseFormat?: 'url' | 'b64_json'
        background?: 'auto' | 'opaque' | 'transparent'
        moderation?: 'auto' | 'low'
        editMode?: 'inpaint'
        maskImage?: string
    },
    viewer?: ModelViewerContext,
    onSelection?: (selection: ModelSelection) => void,
): Promise<GenerateResult> {
    const selection = await resolveModelSelection(userId, modelKey, 'image', viewer)
    onSelection?.(selection)
    assertMediaProviderSelection(selection, IMAGE_PROVIDER_IDS)
    _ulogInfo(`[generateImage] resolved model selection: ${selection.modelKey}`)
    const { referenceImages, editMode, maskImage, ...generatorOptions } = options || {}
    if (maskImage && editMode !== 'inpaint') {
        throw new Error('CANVAS_IMAGE_INPAINT_CONTRACT_INVALID: maskImage requires editMode=inpaint')
    }
    if (editMode === 'inpaint') {
        assertCanvasImageInpaintSupported(modelKey)
        if (!maskImage?.trim()) {
            throw new Error('CANVAS_IMAGE_INPAINT_CONTRACT_INVALID: image_edit requires maskImage')
        }
        if (referenceImages?.length !== 1) {
            throw new Error('CANVAS_IMAGE_INPAINT_CONTRACT_INVALID: image_edit requires exactly one source image')
        }
    }
    const providerOptions = {
        ...generatorOptions,
        provider: selection.provider,
        modelId: selection.modelId,
        modelKey: selection.modelKey,
    }
    const imageProviderKey = getProviderKey(selection.provider).toLowerCase()
    if (imageProviderKey === 'huimengi') {
        // HuiMeng has no mask-based inpaint, so the canvas contract above
        // already rejected editMode=inpaint before reaching this branch.
        return await generateHuimengiImage({ userId, prompt, referenceImages, options: providerOptions })
    }
    if (imageProviderKey === 'bopbop') {
        return await generateBopbopImage({
            userId,
            prompt,
            referenceImages,
            ...(maskImage?.trim() ? { maskImage } : {}),
            ...(editMode === 'inpaint' ? { editMode } : {}),
            options: providerOptions,
        })
    }
    return await generateOpenLuxImage({
        userId,
        prompt,
        referenceImages,
        ...(maskImage?.trim() ? { maskImage } : {}),
        ...(editMode === 'inpaint' ? { editMode } : {}),
        options: providerOptions,
    })
}

export async function generateImage(
    userId: string,
    modelKey: string,
    prompt: string,
    options?: {
        referenceImages?: string[]
        aspectRatio?: string
        resolution?: string
        quality?: string
        outputFormat?: string
        keepOriginalAspectRatio?: boolean
        size?: string
        n?: number
        responseFormat?: 'url' | 'b64_json'
        background?: 'auto' | 'opaque' | 'transparent'
        moderation?: 'auto' | 'low'
        editMode?: 'inpaint'
        maskImage?: string
        usageOperation?: string
        usageTaskId?: string
        usageBillingOrigin?: string
    },
): Promise<GenerateResult> {
    const startedAt = Date.now()
    const {
        usageOperation,
        usageTaskId,
        usageBillingOrigin,
        ...providerOptions
    } = options || {}
    const { actorId, viewer } = resolveGeneratorContext(userId)
    const runtimeModelKey = resolveRuntimeModelKey(modelKey, viewer) || modelKey
    const resolvedOperation = usageOperation?.trim() || 'generate-image'
    const usageMetadata: Record<string, unknown> = {
        ...(providerOptions.resolution ? { resolution: providerOptions.resolution } : {}),
        ...(usageTaskId ? { taskId: usageTaskId } : {}),
        ...(usageBillingOrigin ? { billingOrigin: usageBillingOrigin, ...(usageBillingOrigin === 'batch-workflow' ? { workflowSource: 'batch_workflow' } : {}) } : {}),
    }
    let resolvedSelection: ModelSelection | null = null
    try {
        const result = await generateImageInternal(
            userId,
            modelKey,
            prompt,
            options ? providerOptions : undefined,
            viewer,
            (selection) => { resolvedSelection = selection },
        )
        recordServiceUsageInBackground(buildMediaUsagePayload({
            requestedModelKey: modelKey,
            fallbackRuntimeKey: runtimeModelKey,
            resolvedSelection,
            serviceType: 'image',
            operation: resolvedOperation,
            status: result.success ? 'success' : 'failed',
            actorId,
            latencyMs: Date.now() - startedAt,
            units: result.imageUrls?.length || (result.success ? 1 : 0),
            metadata: usageMetadata,
            errorCode: result.success ? null : 'GENERATION_FAILED',
        }))
        return result
    } catch (error) {
        recordServiceUsageInBackground(buildMediaUsagePayload({
            requestedModelKey: modelKey,
            fallbackRuntimeKey: runtimeModelKey,
            resolvedSelection,
            serviceType: 'image',
            operation: resolvedOperation,
            status: 'failed',
            actorId,
            latencyMs: Date.now() - startedAt,
            units: 0,
            metadata: usageMetadata,
            errorCode: error instanceof Error ? error.name : 'GENERATION_ERROR',
        }))
        throw error
    }
}

/**
 * 生成视频（增强版）
 * 
 * @param userId 用户 ID
 * @param modelKey 模型唯一键（provider::modelId）
 * @param imageUrl 输入图片 URL
 * @param options 生成选项
 */
async function generateVideoInternal(
    userId: string,
    modelKey: string,
    imageUrl: string,
    options?: {
        prompt?: string
        referenceImages?: string[]
        duration?: number
        fps?: number
        resolution?: string      // '720p' | '1080p'
        aspectRatio?: string     // '16:9' | '9:16'
        generateAudio?: boolean  // 仅 Seedance 1.5 Pro 支持
        lastFrameImageUrl?: string  // 首尾帧模式的尾帧图片
        returnLastFrame?: boolean
        executionExpiresAfter?: number
        moderationIps?: string[]
        safetyIdentifier?: string
        bitrateMode?: string
        outputFormat?: string
        omniReferenceTaskType?: 'auto' | 'reference' | 'edit' | 'extend'
        [key: string]: string | number | boolean | string[] | undefined
    },
    viewer?: ModelViewerContext,
    onSelection?: (selection: ModelSelection) => void,
): Promise<GenerateResult> {
    const selection = await resolveModelSelection(userId, modelKey, 'video', viewer)
    onSelection?.(selection)
    assertMediaProviderSelection(selection, VIDEO_PROVIDER_IDS)
    _ulogInfo(`[generateVideo] resolved model selection: ${selection.modelKey}`)
    const providerOptions = {
        ...(options || {}),
        provider: selection.provider,
        modelId: selection.modelId,
        modelKey: selection.modelKey,
    }
    const videoProviderKey = getProviderKey(selection.provider).toLowerCase()
    if (videoProviderKey === 'huimengi') {
        return await generateHuimengiVideo({
            userId,
            imageUrl,
            prompt: options?.prompt,
            options: providerOptions,
        })
    }
    if (videoProviderKey === 'ailink') {
        return await generateAilinkVideo({
            userId,
            imageUrl,
            prompt: options?.prompt,
            options: providerOptions,
        })
    }
    if (videoProviderKey === 'topenrouter') {
        return await generateTopenrouterVideo({
            userId,
            imageUrl,
            prompt: options?.prompt,
            options: providerOptions,
        })
    }
    if (videoProviderKey === 'bopbop') {
        return await generateBopbopVideo({
            userId,
            imageUrl,
            prompt: options?.prompt,
            options: providerOptions,
        })
    }
    if (videoProviderKey === 'bytestream') {
        return await generateBytestreamVideo({
            userId,
            imageUrl,
            prompt: options?.prompt,
            options: providerOptions,
        })
    }
    return await generateKuaiziVideo({
        userId,
        imageUrl,
        prompt: options?.prompt,
        options: providerOptions,
    })
}

export async function generateVideo(
    userId: string,
    modelKey: string,
    imageUrl: string,
    options?: {
        prompt?: string
        referenceImages?: string[]
        duration?: number
        fps?: number
        resolution?: string
        aspectRatio?: string
        generateAudio?: boolean
        lastFrameImageUrl?: string
        returnLastFrame?: boolean
        executionExpiresAfter?: number
        moderationIps?: string[]
        safetyIdentifier?: string
        bitrateMode?: string
        outputFormat?: string
        omniReferenceTaskType?: 'auto' | 'reference' | 'edit' | 'extend'
        [key: string]: string | number | boolean | string[] | undefined
    },
): Promise<GenerateResult> {
    const startedAt = Date.now()
    const { actorId, viewer } = resolveGeneratorContext(userId)
    const runtimeModelKey = resolveRuntimeModelKey(modelKey, viewer) || modelKey
    const requestedDuration = typeof options?.duration === 'number' && Number.isFinite(options.duration) && options.duration > 0
        ? options.duration
        : 0
    let resolvedSelection: ModelSelection | null = null
    try {
        const result = await generateVideoInternal(
            userId,
            modelKey,
            imageUrl,
            options,
            viewer,
            (selection) => { resolvedSelection = selection },
        )
        const asyncSubmission = result.success
            && !result.videoUrl
            && Boolean(result.externalId || result.requestId || result.async)
        // Async video generation is recorded once when the task reaches a
        // terminal success and Ark's exact completion_tokens are available.
        // Recording the submission here would double-count every Seedance job.
        if (!asyncSubmission) {
            recordServiceUsageInBackground(buildMediaUsagePayload({
                requestedModelKey: modelKey,
                fallbackRuntimeKey: runtimeModelKey,
                resolvedSelection,
                serviceType: 'video',
                operation: 'generate-video',
                status: result.success ? 'success' : 'failed',
                actorId,
                latencyMs: Date.now() - startedAt,
                // Video units are duration seconds. Call count is derived from
                // successful record rows, so these two metrics no longer
                // overwrite each other in the usage report.
                units: result.success ? requestedDuration : 0,
                errorCode: result.success ? null : 'GENERATION_FAILED',
            }))
        }
        return result
    } catch (error) {
        recordServiceUsageInBackground(buildMediaUsagePayload({
            requestedModelKey: modelKey,
            fallbackRuntimeKey: runtimeModelKey,
            resolvedSelection,
            serviceType: 'video',
            operation: 'generate-video',
            status: 'failed',
            actorId,
            latencyMs: Date.now() - startedAt,
            units: 0,
            errorCode: error instanceof Error ? error.name : 'GENERATION_ERROR',
        }))
        throw error
    }
}

/**
 * 生成语音
 */
export async function generateAudio(
    userId: string,
    modelKey: string,
    text: string,
    options?: {
        voice?: string
        rate?: number
    }
): Promise<GenerateResult> {
    const startedAt = Date.now()
    const { actorId, viewer } = resolveGeneratorContext(userId)
    const runtimeModelKey = resolveRuntimeModelKey(modelKey, viewer) || modelKey
    let resolvedSelection: ModelSelection | null = null
    try {
        const selection = await resolveModelSelection(userId, modelKey, 'audio', viewer)
        resolvedSelection = selection
        assertMediaProviderSelection(selection, AUDIO_PROVIDER_IDS)
        const result = await generateKuaiziAudio({
            userId,
            text,
            voice: options?.voice,
            rate: options?.rate,
            options: {
                provider: selection.provider,
                modelId: selection.modelId,
                modelKey: selection.modelKey,
            },
        })
        const asyncSubmission = result.success
            && !result.audioUrl
            && Boolean(result.externalId || result.requestId || result.async)
        // Async audio is recorded when the billed task settles with the
        // actual duration. Recording the submission here would count 1s
        // and then double-count the completed clip.
        if (!asyncSubmission) {
            recordServiceUsageInBackground(buildMediaUsagePayload({
                requestedModelKey: modelKey,
                fallbackRuntimeKey: runtimeModelKey,
                resolvedSelection,
                serviceType: 'audio',
                operation: 'generate-audio',
                status: result.success ? 'success' : 'failed',
                actorId,
                latencyMs: Date.now() - startedAt,
                units: result.success ? 1 : 0,
                errorCode: result.success ? null : 'GENERATION_FAILED',
            }))
        }
        return result
    } catch (error) {
        recordServiceUsageInBackground(buildMediaUsagePayload({
            requestedModelKey: modelKey,
            fallbackRuntimeKey: runtimeModelKey,
            resolvedSelection,
            serviceType: 'audio',
            operation: 'generate-audio',
            status: 'failed',
            actorId,
            latencyMs: Date.now() - startedAt,
            units: 0,
            errorCode: error instanceof Error ? error.name : 'GENERATION_ERROR',
        }))
        throw error
    }
}
