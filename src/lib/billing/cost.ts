/**
 * Billing cost center.
 *
 * Pricing is resolved from unified pricing catalog only.
 * No implicit fallback to hardcoded model tables is allowed.
 */

import { BillingOperationError } from './errors'
import {
  parseModelKeyStrict,
  type CapabilityValue,
  type ModelCapabilities,
} from '@/lib/model-config-contract'
import { getRawProviderKey } from '@/lib/model-provider-contract'
import {
  findBuiltinCapabilities,
  listBuiltinCapabilityCatalog,
} from '@/lib/model-capabilities/catalog'
import { getCapabilityOptionFields, validateCapabilitySelectionForModel } from '@/lib/model-capabilities/lookup'
import {
  resolveBuiltinPricing,
  type PricingLookupScope,
} from '@/lib/model-pricing/lookup'
import { extractPricingSnapshot, type PricingSnapshot } from '@/lib/model-pricing/snapshot'
import type { PricingApiType } from '@/lib/model-pricing/catalog'
import { resolveRuntimeModelKey } from '@/lib/nori-model-catalog'
import { getOpenLuxModelDefinition } from '@/lib/providers/openlux/catalog'

export const USD_TO_CNY = 7.2

export const MARKUP = {
  global: 1.0,
  text: 1.0,
  image: 1.0,
  video: 1.0,
  voice: 1.0,
  voiceDesign: 1.0,
  lipSync: 1.0,
} as const

export type MarkupCategory = keyof typeof MARKUP

export type ApiType = 'text' | 'image' | 'video' | 'voice' | 'voice-design' | 'lip-sync'
export type UsageUnit = 'token' | 'image' | 'video' | 'second' | 'call'

export interface LlmCustomPricing {
  inputPerMillion?: number
  outputPerMillion?: number
}

export interface MediaCustomPricing {
  basePrice?: number
  optionPrices?: Record<string, Record<string, number>>
}

export interface ModelCustomPricing {
  llm?: LlmCustomPricing
  image?: MediaCustomPricing
  video?: MediaCustomPricing
}

const DEFAULT_VOICE_MODEL_ID = 'index-tts2'
const DEFAULT_VOICE_DESIGN_MODEL_ID = 'bailian-voice-design'
const DEFAULT_LIP_SYNC_MODEL_ID = 'kling'

function getMarkup(category: MarkupCategory): number {
  return MARKUP[category] ?? MARKUP.global
}

function parseModelId(model: string, snapshot?: PricingSnapshot | null): string {
  const parsed = parseModelKeyStrict(snapshot?.runtimeModelKey || resolveRuntimeModelKey(model) || model)
  return parsed?.modelId || model
}

export function canonicalizeResolution(value: string): string {
  const trimmed = value.trim()
  const lower = trimmed.toLowerCase()
  if (/^\d+(?:\.\d+)?k$/.test(lower)) return lower
  if (/^\d+p$/.test(lower)) return lower
  return trimmed
}

function normalizeCapabilitySelections(
  metadata: Record<string, unknown> | undefined,
  _apiType: 'image' | 'video' = 'video',
): Record<string, CapabilityValue> {
  if (!metadata) return {}

  const selections: Record<string, CapabilityValue> = {}
  for (const [field, value] of Object.entries(metadata)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      selections[field] = field === 'resolution' && typeof value === 'string'
        ? canonicalizeResolution(value)
        : value
    }
  }
  return selections
}

function resolveDefaultImageResolutionFromCapabilities(
  model: string,
  snapshot?: PricingSnapshot | null,
): string | null {
  const parsed = parseModelKeyStrict(snapshot?.runtimeModelKey || resolveRuntimeModelKey(model) || model)
  if (!parsed) return null
  const capabilities = findBuiltinCapabilities('image', parsed.provider, parsed.modelId)
  const options = capabilities?.image?.resolutionOptions
  if (!Array.isArray(options) || options.length === 0) return null
  const first = options.find((item): item is string => typeof item === 'string' && item.trim().length > 0)
  return first ? canonicalizeResolution(first) : null
}

function resolveModelPriceStrict(input: {
  apiType: PricingApiType
  model: string
  selections?: Record<string, CapabilityValue>
  customPricingFallback?: number | null
  pricingScope?: PricingLookupScope
  pricingSnapshot?: PricingSnapshot | null
  requireTokenPricing?: boolean
}): number {
  const result = resolveBuiltinPricing({
    apiType: input.apiType,
    model: input.model,
    selections: input.selections,
    pricingScope: input.pricingScope,
    pricingSnapshot: input.pricingSnapshot,
    requireTokenPricing: input.requireTokenPricing,
  })

  if (result.status === 'resolved') return result.amount

  if (result.status === 'ambiguous_model') {
    throw new BillingOperationError(
      'BILLING_PRICING_MODEL_AMBIGUOUS',
      `Ambiguous ${input.apiType} pricing modelId: ${result.modelId}`,
      {
        apiType: input.apiType,
        model: input.model,
        modelId: result.modelId,
        candidates: result.candidates.map((candidate) => `${candidate.provider}::${candidate.modelId}`),
      },
    )
  }

  if (result.status === 'missing_capability_match') {
    throw new BillingOperationError(
      'BILLING_CAPABILITY_PRICE_NOT_FOUND',
      `No capability pricing tier matched for ${input.model}`,
      {
        apiType: input.apiType,
        model: input.model,
        selections: input.selections || {},
      },
    )
  }

  // Fallback to user custom pricing
  if (typeof input.customPricingFallback === 'number') {
    return input.customPricingFallback
  }

  const modelId = parseModelId(input.model, input.pricingSnapshot)
  throw new BillingOperationError(
    'BILLING_UNKNOWN_MODEL',
    `Unknown ${input.apiType} model pricing: ${input.model}`,
    {
      apiType: input.apiType,
      model: input.model,
      modelId,
    },
  )
}

function resolveTextUnitPrice(
  model: string,
  tokenType: 'input' | 'output',
  customPricingFallback?: number | null,
  pricingScope: PricingLookupScope = 'retail',
  pricingSnapshot?: PricingSnapshot | null,
): number {
  return resolveModelPriceStrict({
    apiType: 'text',
    model,
    selections: { tokenType },
    customPricingFallback,
    pricingScope,
    pricingSnapshot,
  })
}

function resolveVideoCapabilities(
  model: string,
  snapshot?: PricingSnapshot | null,
): ModelCapabilities | undefined {
  const parsed = parseModelKeyStrict(snapshot?.runtimeModelKey || resolveRuntimeModelKey(model) || model)
  if (parsed) {
    return findBuiltinCapabilities('video', parsed.provider, parsed.modelId)
  }

  const candidates = listBuiltinCapabilityCatalog().filter(
    (entry) => entry.modelType === 'video' && entry.modelId === model,
  )
  if (candidates.length !== 1) return undefined
  return candidates[0].capabilities
}

function pruneUnsupportedVideoSelections(
  model: string,
  selections: Record<string, CapabilityValue>,
  snapshot?: PricingSnapshot | null,
): Record<string, CapabilityValue> {
  const capabilities = resolveVideoCapabilities(model, snapshot)
  if (!capabilities) return selections
  const optionFields = getCapabilityOptionFields('video', capabilities)
  const next: Record<string, CapabilityValue> = {}
  for (const [field, value] of Object.entries(selections)) {
    if (optionFields[field] !== undefined) next[field] = value
  }
  return next
}

function videoCapabilitySupportsField(
  model: string,
  field: 'resolution' | 'generationMode' | 'generateAudio' | 'duration',
  snapshot?: PricingSnapshot | null,
): boolean {
  const capabilities = resolveVideoCapabilities(model, snapshot)
  const namespace = capabilities?.video
  if (!namespace) return false

  const options = (() => {
    if (field === 'resolution') return namespace.resolutionOptions
    if (field === 'generationMode') return namespace.generationModeOptions
    if (field === 'generateAudio') return namespace.generateAudioOptions
    return namespace.durationOptions
  })()
  return Array.isArray(options) && options.length > 0
}

function resolveVideoDurationRangeFromCapabilities(
  model: string,
  snapshot?: PricingSnapshot | null,
): { min: number; max: number } | null {
  const capabilities = resolveVideoCapabilities(model, snapshot)

  const options = capabilities?.video?.durationOptions
  if (!Array.isArray(options) || options.length === 0) return null

  const durations = options.filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  if (durations.length === 0) return null
  return {
    min: Math.min(...durations),
    max: Math.max(...durations),
  }
}

function resolveVideoDefaultGenerateAudioFromCapabilities(
  model: string,
  snapshot?: PricingSnapshot | null,
): boolean | undefined {
  const capabilities = resolveVideoCapabilities(model, snapshot)
  const options = capabilities?.video?.generateAudioOptions
  if (Array.isArray(options) && options.length > 0) {
    const normalized = options.filter((value): value is boolean => typeof value === 'boolean')
    if (normalized.length > 0) {
      return normalized.includes(true) ? true : normalized[0]
    }
  }
  if (capabilities?.video?.supportGenerateAudio === true) {
    return true
  }
  return undefined
}

function validateVideoSelectionsAgainstCapabilitiesOrThrow(
  model: string,
  selections: Record<string, CapabilityValue>,
  snapshot?: PricingSnapshot | null,
) {
  const capabilities = resolveVideoCapabilities(model, snapshot)
  if (!capabilities) return

  const parsed = parseModelKeyStrict(snapshot?.runtimeModelKey || model)
  const modelKey = parsed ? `${parsed.provider}::${parsed.modelId}` : model
  const issues = validateCapabilitySelectionForModel({
    modelKey,
    modelType: 'video',
    capabilities,
    selection: selections,
    requireAllFields: false,
  })
  if (issues.length === 0) return

  const selectedResolution = typeof selections.resolution === 'string' ? selections.resolution : undefined
  const hasResolutionIssue = issues.some(
    (issue) => issue.field.endsWith('.resolution') && issue.code === 'CAPABILITY_VALUE_NOT_ALLOWED',
  )
  if (hasResolutionIssue && selectedResolution) {
    throw new BillingOperationError(
      'BILLING_UNKNOWN_VIDEO_RESOLUTION',
      `Unsupported video resolution pricing: ${selectedResolution}`,
      {
        apiType: 'video',
        model,
        resolution: selectedResolution,
      },
    )
  }

  const firstIssue = issues[0]
  throw new BillingOperationError(
    'BILLING_UNKNOWN_VIDEO_CAPABILITY_COMBINATION',
    `Unsupported video capability pricing: ${firstIssue.field} ${firstIssue.message}`,
    {
      apiType: 'video',
      model,
      selections,
      issue: {
        code: firstIssue.code,
        field: firstIssue.field,
        message: firstIssue.message,
      },
    },
  )
}

function isWan3InputPlusOutputDurationModel(
  model: string,
  snapshot?: PricingSnapshot | null,
): boolean {
  const modelId = parseModelId(model, snapshot).toLowerCase()
  return modelId === 'wan3.0'
    || modelId === 'wan3.0-prime'
    || modelId === 'wan3.0-video'
    || modelId === 'wan3.0-video-prime'
}

function resolveWan3InputVideoSeconds(
  model: string,
  metadata: Record<string, unknown> | undefined,
  snapshot?: PricingSnapshot | null,
): number {
  if (!isWan3InputPlusOutputDurationModel(model, snapshot)) return 0
  if (metadata?.containsVideoInput === false) return 0
  const rawInputSec = readMetadataNumber(metadata, 'inputVideoSeconds')
  if (rawInputSec === null || rawInputSec <= 0) return 0
  return rawInputSec
}

function applyVideoDurationScaling(input: {
  amount: number
  model: string
  selections: Record<string, CapabilityValue>
  hasDurationTier: boolean
  snapshot?: PricingSnapshot | null
  extraInputSeconds?: number
}): number {
  if (input.hasDurationTier) return input.amount
  const selectedDuration = input.selections.duration
  if (typeof selectedDuration !== 'number' || !Number.isFinite(selectedDuration) || selectedDuration <= 0) {
    return input.amount
  }

  const durationRange = resolveVideoDurationRangeFromCapabilities(input.model, input.snapshot)
  if (!durationRange) return input.amount

  const baseDuration = durationRange.min <= 5 && durationRange.max >= 5
    ? 5
    : durationRange.min
  if (baseDuration <= 0) return input.amount

  const extraInput = typeof input.extraInputSeconds === 'number' && Number.isFinite(input.extraInputSeconds) && input.extraInputSeconds > 0
    ? input.extraInputSeconds
    : 0
  return input.amount * ((selectedDuration + extraInput) / baseDuration)
}

type Seedance2Resolution = '480p' | '720p' | '1080p' | '4k'
type Seedance2AspectRatio = '16:9' | '4:3' | '1:1' | '3:4' | '9:16' | '21:9'

const SEEDANCE_2_TOKEN_PRICED_MODEL_IDS = new Set([
  'doubao-seedance-2-0',
  'doubao-seedance-2-0-fast',
  'doubao-seedance-2-0-mini',
  'doubao-seedance-2-0-260128',
  'doubao-seedance-2-0-fast-260128',
  'doubao-seedance-2-5',
  'doubao-seedance-2-5-flash',
  'doubao-seedance-2-5-260628',
  'doubao-seedance-2-5-260628-intl',
  'doubao-seedance-2-5-260628-exp',
  'norivideo2.5',
  'norivideo2.5-intl',
  'seedance2.0',
  'seedance2.0-fast',
  'seedance-2.0',
  'seedance-2.0-fast',
  'seedance-2.0-mini',
  'seedance-2.5',
])

const SEEDANCE_2_OUTPUT_DIMENSIONS: Record<
  Seedance2Resolution,
  Record<Seedance2AspectRatio, { width: number; height: number }>
> = {
  '480p': {
    '16:9': { width: 864, height: 496 },
    '4:3': { width: 752, height: 560 },
    '1:1': { width: 640, height: 640 },
    '3:4': { width: 560, height: 752 },
    '9:16': { width: 496, height: 864 },
    '21:9': { width: 992, height: 432 },
  },
  '720p': {
    '16:9': { width: 1280, height: 720 },
    '4:3': { width: 1112, height: 834 },
    '1:1': { width: 960, height: 960 },
    '3:4': { width: 834, height: 1112 },
    '9:16': { width: 720, height: 1280 },
    '21:9': { width: 1470, height: 630 },
  },
  '1080p': {
    '16:9': { width: 1920, height: 1088 },
    '4:3': { width: 1664, height: 1248 },
    '1:1': { width: 1440, height: 1440 },
    '3:4': { width: 1248, height: 1664 },
    '9:16': { width: 1088, height: 1920 },
    '21:9': { width: 2208, height: 944 },
  },
  '4k': {
    '16:9': { width: 3840, height: 2160 },
    '4:3': { width: 3328, height: 2496 },
    '1:1': { width: 2880, height: 2880 },
    '3:4': { width: 2496, height: 3328 },
    '9:16': { width: 2160, height: 3840 },
    '21:9': { width: 4416, height: 1888 },
  },
}

const SEEDANCE_2_VIDEO_INPUT_MIN_TOKEN_FLOOR: Record<number, Partial<Record<Seedance2Resolution, number>>> = {
  4: { '480p': 70308, '720p': 151200 },
  5: { '480p': 90396, '720p': 194400 },
  6: { '480p': 100440, '720p': 216000 },
  7: { '480p': 120528, '720p': 259200 },
  8: { '480p': 140616, '720p': 302400 },
  9: { '480p': 150660, '720p': 324000 },
  10: { '480p': 170748, '720p': 367200 },
  11: { '480p': 190836, '720p': 410400 },
  12: { '480p': 200880, '720p': 432000 },
  13: { '480p': 220968, '720p': 475200 },
  14: { '480p': 241056, '720p': 518400 },
  15: { '480p': 251100, '720p': 540000 },
}

const SEEDANCE_2_DEFAULT_OUTPUT_DURATION_SECONDS = 5
const SEEDANCE_2_MIN_INPUT_VIDEO_SECONDS = 2
const SEEDANCE_2_DEFAULT_ASPECT_RATIO: Seedance2AspectRatio = '16:9'
const SEEDANCE_2_FPS = 24

export function isSeedance2TokenPricedModel(
  model: string,
  metadata?: Record<string, unknown>,
): boolean {
  const snapshot = extractPricingSnapshot(metadata)
  const runtimeKey = snapshot?.runtimeModelKey || resolveRuntimeModelKey(model) || model
  const parsed = parseModelKeyStrict(runtimeKey)
  if (parsed && getRawProviderKey(parsed.provider).toLowerCase() === 'bopbop') {
    return false
  }
  return SEEDANCE_2_TOKEN_PRICED_MODEL_IDS.has(parsed?.modelId || model)
}

export function isPerRequestVideoModel(
  model: string,
  metadata?: Record<string, unknown>,
): boolean {
  const snapshot = extractPricingSnapshot(metadata)
  const selections = normalizeCapabilitySelections(metadata, 'video')
  const resolved = resolveBuiltinPricing({
    apiType: 'video',
    model,
    selections,
    pricingScope: 'retail',
    pricingSnapshot: snapshot,
  })
  return 'entry' in resolved && Boolean(resolved.entry) && resolved.entry.pricing?.unit === 'request'
}

function readMetadataNumber(metadata: Record<string, unknown> | undefined, field: string): number | null {
  if (!metadata) return null
  const value = metadata[field]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function resolveSeedance2Resolution(value: CapabilityValue | undefined): Seedance2Resolution {
  if (value === '480p' || value === '720p' || value === '1080p' || value === '4k') return value
  throw new BillingOperationError(
    'BILLING_UNKNOWN_VIDEO_RESOLUTION',
    `Unsupported video resolution pricing: ${String(value)}`,
    {
      apiType: 'video',
      resolution: value,
    },
  )
}

function resolveSeedance2AspectRatio(value: CapabilityValue | undefined): Seedance2AspectRatio {
  if (
    value === '16:9'
    || value === '4:3'
    || value === '1:1'
    || value === '3:4'
    || value === '9:16'
    || value === '21:9'
  ) {
    return value
  }
  if (value === undefined) return SEEDANCE_2_DEFAULT_ASPECT_RATIO
  // 首尾帧 / 视频编辑·续写由上游按参考素材推导画幅，报价无法预知确切比例。
  // 取各比例中输出像素最大的一档估算 token，结算仍按上游返回的实际 token。
  if (value === 'adaptive') return '16:9'
  throw new BillingOperationError(
    'BILLING_UNKNOWN_VIDEO_CAPABILITY_COMBINATION',
    `Unsupported video capability pricing: aspectRatio=${String(value)}`,
    {
      apiType: 'video',
      aspectRatio: value,
    },
  )
}

function resolveSeedance2TokenUnitPrice(
  model: string,
  containsVideoInput: boolean,
  resolution?: string,
  pricingScope: PricingLookupScope = 'retail',
  pricingSnapshot?: PricingSnapshot | null,
): number {
  return resolveModelPriceStrict({
    apiType: 'video',
    model,
    selections: {
      containsVideoInput,
      ...(typeof resolution === 'string' ? { resolution } : {}),
    },
    pricingScope,
    pricingSnapshot,
    requireTokenPricing: true,
  })
}

function estimateSeedance2VideoTokens(
  selections: Record<string, CapabilityValue>,
  metadata?: Record<string, unknown>,
): number {
  const resolution = resolveSeedance2Resolution(selections.resolution)
  const aspectRatio = resolveSeedance2AspectRatio(selections.aspectRatio)
  const outputDurationSeconds = typeof selections.duration === 'number'
    ? selections.duration
    : SEEDANCE_2_DEFAULT_OUTPUT_DURATION_SECONDS
  const containsVideoInput = selections.containsVideoInput === true
  const inputVideoSeconds = containsVideoInput
    ? (readMetadataNumber(metadata, 'inputVideoSeconds') ?? SEEDANCE_2_MIN_INPUT_VIDEO_SECONDS)
    : 0
  const outputSize = SEEDANCE_2_OUTPUT_DIMENSIONS[resolution][aspectRatio]
  const estimatedTokens = Math.ceil(
    ((inputVideoSeconds + outputDurationSeconds) * outputSize.width * outputSize.height * SEEDANCE_2_FPS) / 1024,
  )

  if (!containsVideoInput || aspectRatio !== '16:9') {
    return estimatedTokens
  }

  const durationFloor = SEEDANCE_2_VIDEO_INPUT_MIN_TOKEN_FLOOR[outputDurationSeconds]?.[resolution]
  return typeof durationFloor === 'number'
    ? Math.max(estimatedTokens, durationFloor)
    : estimatedTokens
}

function resolveDefaultVideoResolutionFromCapabilities(
  model: string,
  snapshot?: PricingSnapshot | null,
): string | undefined {
  const capabilities = resolveVideoCapabilities(model, snapshot)
  const options = capabilities?.video?.resolutionOptions
  if (!Array.isArray(options) || options.length === 0) return undefined
  const strings = options
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => canonicalizeResolution(item))
  if (strings.length === 0) return undefined
  return strings.includes('720p') ? '720p' : strings[0]
}

function calcSeedance2VideoCostFromTokens(
  model: string,
  totalTokens: number,
  metadata?: Record<string, unknown>,
  pricingScope: PricingLookupScope = 'retail',
): number {
  const snapshot = extractPricingSnapshot(metadata)
  const containsVideoInput = metadata?.containsVideoInput === true
  const explicitResolution = typeof metadata?.resolution === 'string'
    ? canonicalizeResolution(metadata.resolution)
    : undefined
  let unitPrice: number
  try {
    unitPrice = resolveSeedance2TokenUnitPrice(model, containsVideoInput, explicitResolution, pricingScope, snapshot)
  } catch (error) {
    const fallbackResolution = explicitResolution === undefined
      ? resolveDefaultVideoResolutionFromCapabilities(model, snapshot)
      : undefined
    if (
      fallbackResolution
      && error instanceof BillingOperationError
      && error.code === 'BILLING_CAPABILITY_PRICE_NOT_FOUND'
    ) {
      unitPrice = resolveSeedance2TokenUnitPrice(model, containsVideoInput, fallbackResolution, pricingScope, snapshot)
    } else {
      throw error
    }
  }
  const normalizedTokens = Math.max(0, Number(totalTokens) || 0)
  return (normalizedTokens / 1_000_000) * unitPrice * getMarkup('video')
}

export function applyMembershipDiscount(amount: number, discountRate = 1.0): number {
  const safeAmount = Number.isFinite(amount) ? Math.max(0, amount) : 0
  const rawRate = typeof discountRate === 'number' && Number.isFinite(discountRate) ? discountRate : 1.0
  const clampedRate = Math.min(1.0, Math.max(0.5, rawRate))
  if (clampedRate === 1.0) return safeAmount
  return Math.round(safeAmount * clampedRate * 1e10) / 1e10
}

function calcTextCore(
  model: string,
  inputTokens: number,
  outputTokens: number,
  customPricing: ModelCustomPricing | null | undefined,
  pricingScope: PricingLookupScope,
  metadata?: Record<string, unknown>,
): number {
  const snapshot = extractPricingSnapshot(metadata)
  const normalizedInput = Math.max(0, Number(inputTokens) || 0)
  const normalizedOutput = Math.max(0, Number(outputTokens) || 0)

  const inputFallback = typeof customPricing?.llm?.inputPerMillion === 'number' ? customPricing.llm.inputPerMillion : null
  const outputFallback = typeof customPricing?.llm?.outputPerMillion === 'number' ? customPricing.llm.outputPerMillion : null
  const inputUnitPrice = resolveTextUnitPrice(model, 'input', inputFallback, pricingScope, snapshot)
  const outputUnitPrice = resolveTextUnitPrice(model, 'output', outputFallback, pricingScope, snapshot)
  const rawCost = ((normalizedInput / 1_000_000) * inputUnitPrice) + ((normalizedOutput / 1_000_000) * outputUnitPrice)
  return rawCost * getMarkup('text')
}

export function calcText(
  model: string,
  inputTokens: number,
  outputTokens: number,
  customPricing?: ModelCustomPricing | null,
  metadata?: Record<string, unknown>,
): number {
  return calcTextCore(model, inputTokens, outputTokens, customPricing, 'retail', metadata)
}

export function calcUpstreamText(
  model: string,
  inputTokens: number,
  outputTokens: number,
  customPricing?: ModelCustomPricing | null,
  metadata?: Record<string, unknown>,
): number {
  return calcTextCore(model, inputTokens, outputTokens, customPricing, 'upstream', metadata)
}

export function calcRetailText(
  model: string,
  inputTokens: number,
  outputTokens: number,
  discountRate = 1.0,
  customPricing?: ModelCustomPricing | null,
  metadata?: Record<string, unknown>,
): number {
  return applyMembershipDiscount(calcTextCore(model, inputTokens, outputTokens, customPricing, 'retail', metadata), discountRate)
}

function resolveCustomMediaPrice(input: {
  apiType: 'image' | 'video'
  model: string
  selections: Record<string, CapabilityValue>
  pricing?: MediaCustomPricing
}): { status: 'none' } | { status: 'resolved'; amount: number } | { status: 'invalid'; field: string } {
  if (!input.pricing) return { status: 'none' }

  let hasAnyPricing = false
  let amount = 0
  if (typeof input.pricing.basePrice === 'number') {
    hasAnyPricing = true
    amount += input.pricing.basePrice
  }

  const optionPrices = input.pricing.optionPrices
  if (optionPrices) {
    for (const [field, rawOptionMap] of Object.entries(optionPrices)) {
      const optionMap = rawOptionMap || {}
      if (Object.keys(optionMap).length === 0) continue
      hasAnyPricing = true

      const selectionValue = input.selections[field]
      if (selectionValue === undefined) continue
      const selectionKey = String(selectionValue)
      const delta = optionMap[selectionKey]
      if (typeof delta !== 'number' || !Number.isFinite(delta) || delta < 0) {
        return { status: 'invalid', field }
      }
      amount += delta
    }
  }

  if (!hasAnyPricing) return { status: 'none' }
  return { status: 'resolved', amount }
}

function calcImageCore(
  model: string,
  count: number,
  metadata: Record<string, unknown> | undefined,
  customPricing: ModelCustomPricing | null | undefined,
  pricingScope: PricingLookupScope,
): number {
  const snapshot = extractPricingSnapshot(metadata)
  const selections = normalizeCapabilitySelections(metadata, 'image')
  if (!selections.resolution || String(selections.resolution).trim().toLowerCase() === 'auto') {
    const defaultRes = resolveDefaultImageResolutionFromCapabilities(model, snapshot)
    if (defaultRes) {
      selections.resolution = defaultRes
    } else if (selections.resolution && String(selections.resolution).trim().toLowerCase() === 'auto') {
      delete selections.resolution
    }
  }
  const resolved = resolveBuiltinPricing({
    apiType: 'image',
    model,
    selections,
    pricingScope,
    pricingSnapshot: snapshot,
  })
  let unitPrice: number | null = null
  if (resolved.status === 'resolved') {
    unitPrice = resolved.amount
  } else if (resolved.status === 'ambiguous_model') {
    throw new BillingOperationError(
      'BILLING_PRICING_MODEL_AMBIGUOUS',
      `Ambiguous image pricing modelId: ${resolved.modelId}`,
      {
        apiType: 'image',
        model,
        modelId: resolved.modelId,
        candidates: resolved.candidates.map((candidate) => `${candidate.provider}::${candidate.modelId}`),
      },
    )
  }

  if (unitPrice === null) {
    const parsedModel = parseModelKeyStrict(snapshot?.runtimeModelKey || resolveRuntimeModelKey(model) || model)
    if (parsedModel?.provider === 'openlux' && !getOpenLuxModelDefinition(parsedModel.modelId, 'image').selectable) {
      throw new BillingOperationError('BILLING_UNKNOWN_MODEL', `Unknown image model pricing: ${model}`, {
        apiType: 'image',
        model,
        modelId: parsedModel.modelId,
      })
    }
    const customResolved = resolveCustomMediaPrice({
      apiType: 'image',
      model,
      selections,
      pricing: customPricing?.image,
    })
    if (customResolved.status === 'resolved') {
      unitPrice = customResolved.amount
    } else if (customResolved.status === 'invalid') {
      throw new BillingOperationError(
        'BILLING_CAPABILITY_PRICE_NOT_FOUND',
        `No custom image price matched for field ${customResolved.field}`,
        { apiType: 'image', model, field: customResolved.field, selections },
      )
    }
  }

  if (unitPrice === null) {
    if (resolved.status === 'missing_capability_match') {
      throw new BillingOperationError(
        'BILLING_CAPABILITY_PRICE_NOT_FOUND',
        `No capability pricing tier matched for ${model}`,
        {
          apiType: 'image',
          model,
          selections,
        },
      )
    }
    const modelId = parseModelId(model, snapshot)
    throw new BillingOperationError(
      'BILLING_UNKNOWN_MODEL',
      `Unknown image model pricing: ${model}`,
      {
        apiType: 'image',
        model,
        modelId,
      },
    )
  }

  const quantity = Math.max(0, Number(count) || 0)
  return unitPrice * quantity * getMarkup('image')
}

export function calcImage(
  model: string,
  count = 1,
  metadata?: Record<string, unknown>,
  customPricing?: ModelCustomPricing | null,
): number {
  return calcImageCore(model, count, metadata, customPricing, 'retail')
}

export function calcUpstreamImage(
  model: string,
  count = 1,
  metadata?: Record<string, unknown>,
  customPricing?: ModelCustomPricing | null,
): number {
  return calcImageCore(model, count, metadata, customPricing, 'upstream')
}

export function calcRetailImage(
  model: string,
  count = 1,
  metadata?: Record<string, unknown>,
  discountRate = 1.0,
  customPricing?: ModelCustomPricing | null,
): number {
  return applyMembershipDiscount(calcImageCore(model, count, metadata, customPricing, 'retail'), discountRate)
}

function calcVideoCore(
  model: string,
  resolution: string,
  count: number,
  metadata: Record<string, unknown> | undefined,
  customPricing: ModelCustomPricing | null | undefined,
  pricingScope: PricingLookupScope,
): number {
  const snapshot = extractPricingSnapshot(metadata)
  const isTokenPriced = isSeedance2TokenPricedModel(model, metadata)
  const selections = normalizeCapabilitySelections(metadata, 'video')
  if (typeof selections.containsVideoInput !== 'boolean' && isTokenPriced) {
    selections.containsVideoInput = false
  }
  const snapMeasuredDuration = Boolean(metadata && metadata.__measuredDuration === true)
  const capabilitySelections = { ...selections }
  delete capabilitySelections.aspectRatio
  delete capabilitySelections.containsVideoInput
  delete capabilitySelections.inputVideoSeconds
  // BILL-010: Continuous or measured durations (settlement paths, float OR out-of-tier integer from providers/ffprobe)
  // must snap capability validation to the nearest allowed durationOption for ALL duration-capable models,
  // while keeping strict validation on user-facing quotes.
  if (
    typeof selections.duration === 'number'
    && videoCapabilitySupportsField(model, 'duration', snapshot)
  ) {
    const capabilities = resolveVideoCapabilities(model, snapshot)
    const allowedDurations = (capabilities?.video?.durationOptions || []).filter(
      (value): value is number => typeof value === 'number' && Number.isFinite(value),
    )
    if (
      allowedDurations.length > 0
      && (!Number.isInteger(selections.duration) || snapMeasuredDuration)
      && !allowedDurations.includes(selections.duration)
    ) {
      const target = selections.duration
      const snapped = allowedDurations.reduce((best, candidate) =>
        Math.abs(candidate - target) < Math.abs(best - target) ? candidate : best,
      allowedDurations[0])
      capabilitySelections.duration = snapped
      if (isTokenPriced) {
        selections.duration = snapped
      }
    }
  }
  if (
    typeof selections.resolution !== 'string'
    && videoCapabilitySupportsField(model, 'resolution', snapshot)
  ) {
    selections.resolution = canonicalizeResolution(resolution)
  }
  if (
    typeof selections.generationMode !== 'string'
    && videoCapabilitySupportsField(model, 'generationMode', snapshot)
  ) {
    selections.generationMode = 'normal'
  }
  if (typeof selections.generateAudio !== 'boolean') {
    const defaultGenerateAudio = resolveVideoDefaultGenerateAudioFromCapabilities(model, snapshot)
    if (typeof defaultGenerateAudio === 'boolean') {
      selections.generateAudio = defaultGenerateAudio
    }
  }
  if (typeof selections.duration !== 'number' && videoCapabilitySupportsField(model, 'duration', snapshot)) {
    const durationRange = resolveVideoDurationRangeFromCapabilities(model, snapshot)
    if (durationRange) {
      selections.duration = durationRange.min <= 5 && durationRange.max >= 5
        ? 5
        : durationRange.min
    }
  }
  if (
    typeof capabilitySelections.resolution !== 'string'
    && videoCapabilitySupportsField(model, 'resolution', snapshot)
  ) {
    capabilitySelections.resolution = selections.resolution
  }
  if (
    typeof capabilitySelections.generationMode !== 'string'
    && videoCapabilitySupportsField(model, 'generationMode', snapshot)
  ) {
    capabilitySelections.generationMode = selections.generationMode
  }
  if (typeof capabilitySelections.generateAudio !== 'boolean' && typeof selections.generateAudio === 'boolean') {
    capabilitySelections.generateAudio = selections.generateAudio
  }
  if (typeof capabilitySelections.duration !== 'number' && typeof selections.duration === 'number') {
    capabilitySelections.duration = selections.duration
  }
  const prunedCapabilitySelections = pruneUnsupportedVideoSelections(model, capabilitySelections, snapshot)
  validateVideoSelectionsAgainstCapabilitiesOrThrow(model, prunedCapabilitySelections, snapshot)

  if (isTokenPriced) {
    if (typeof selections.resolution !== 'string') {
      selections.resolution = canonicalizeResolution(resolution)
    }
    const estimatedTokens = estimateSeedance2VideoTokens(selections, metadata)
    const unitCost = calcSeedance2VideoCostFromTokens(model, estimatedTokens, {
      ...metadata,
      containsVideoInput: selections.containsVideoInput,
      resolution: selections.resolution,
    }, pricingScope)
    const quantity = Math.max(0, Number(count) || 0)
    return unitCost * quantity
  }

  const resolutionResult = resolveBuiltinPricing({
    apiType: 'video',
    model,
    selections: prunedCapabilitySelections,
    pricingScope,
    pricingSnapshot: snapshot,
  })
  if (resolutionResult.status === 'ambiguous_model') {
    throw new BillingOperationError(
      'BILLING_PRICING_MODEL_AMBIGUOUS',
      `Ambiguous video pricing modelId: ${resolutionResult.modelId}`,
      {
        apiType: 'video',
        model,
        modelId: resolutionResult.modelId,
        candidates: resolutionResult.candidates.map((candidate) => `${candidate.provider}::${candidate.modelId}`),
      },
    )
  }
  let unitPrice: number | null = null
  if (resolutionResult.status === 'resolved') {
    const resolvedEntry = resolutionResult.entry
    const pricing = resolvedEntry && typeof resolvedEntry === 'object'
      ? (resolvedEntry as { pricing?: { mode?: string; unit?: string; tiers?: Array<{ when?: { duration?: unknown } }> } }).pricing
      : undefined
    const hasDurationTier = pricing?.mode === 'capability'
      && (pricing.tiers || []).some((tier) => typeof tier.when?.duration === 'number')
    const isPerRequest = pricing?.unit === 'request'
    unitPrice = isPerRequest
      ? resolutionResult.amount
      : applyVideoDurationScaling({
          amount: resolutionResult.amount,
          model,
          selections,
          hasDurationTier,
          snapshot,
          extraInputSeconds: resolveWan3InputVideoSeconds(model, metadata, snapshot),
        })
  }

  if (unitPrice === null) {
    const customResolved = resolveCustomMediaPrice({
      apiType: 'video',
      model,
      selections,
      pricing: customPricing?.video,
    })
    if (customResolved.status === 'resolved') {
      unitPrice = customResolved.amount
    } else if (customResolved.status === 'invalid') {
      throw new BillingOperationError(
        'BILLING_CAPABILITY_PRICE_NOT_FOUND',
        `No custom video price matched for field ${customResolved.field}`,
        { apiType: 'video', model, field: customResolved.field, selections },
      )
    }
  }

  if (unitPrice === null) {
    if (resolutionResult.status === 'missing_capability_match') {
      const pickedDuration = typeof selections.duration === 'number'
        ? selections.duration
        : null
      const pickedResolution = selections.resolution as string
      if (pickedDuration !== null) {
        throw new BillingOperationError(
          'BILLING_UNKNOWN_VIDEO_CAPABILITY_COMBINATION',
          `Unsupported video capability pricing: resolution=${pickedResolution}, duration=${pickedDuration}`,
          {
            apiType: 'video',
            model,
            resolution: pickedResolution,
            duration: pickedDuration,
          },
        )
      }
      throw new BillingOperationError(
        'BILLING_UNKNOWN_VIDEO_RESOLUTION',
        `Unsupported video resolution pricing: ${pickedResolution}`,
        {
          apiType: 'video',
          model,
          resolution: pickedResolution,
        },
      )
    }
    const modelId = parseModelId(model, snapshot)
    throw new BillingOperationError(
      'BILLING_UNKNOWN_MODEL',
      `Unknown video model pricing: ${model}`,
      {
        apiType: 'video',
        model,
        modelId,
      },
    )
  }

  const quantity = Math.max(0, Number(count) || 0)
  return unitPrice * quantity * getMarkup('video')
}

export function calcVideo(
  model: string,
  resolution = '720p',
  count = 1,
  metadata?: Record<string, unknown>,
  customPricing?: ModelCustomPricing | null,
): number {
  return calcVideoCore(model, resolution, count, metadata, customPricing, 'retail')
}

export function calcUpstreamVideo(
  model: string,
  resolution = '720p',
  count = 1,
  metadata?: Record<string, unknown>,
  customPricing?: ModelCustomPricing | null,
): number {
  return calcVideoCore(model, resolution, count, metadata, customPricing, 'upstream')
}

export function calcRetailVideo(
  model: string,
  resolution = '720p',
  count = 1,
  metadata?: Record<string, unknown>,
  discountRate = 1.0,
  customPricing?: ModelCustomPricing | null,
): number {
  return applyMembershipDiscount(
    calcVideoCore(model, resolution, count, metadata, customPricing, 'retail'),
    discountRate,
  )
}

function calcVideoByTokensCore(
  model: string,
  totalTokens: number,
  metadata: Record<string, unknown> | undefined,
  pricingScope: PricingLookupScope,
): number {
  if (!isSeedance2TokenPricedModel(model, metadata)) {
    throw new BillingOperationError(
      'BILLING_UNKNOWN_VIDEO_CAPABILITY_COMBINATION',
      `Video token settlement is not supported for ${model}`,
      {
        apiType: 'video',
        model,
      },
    )
  }
  return calcSeedance2VideoCostFromTokens(model, totalTokens, metadata, pricingScope)
}

export function calcVideoByTokens(
  model: string,
  totalTokens: number,
  metadata?: Record<string, unknown>,
): number {
  return calcVideoByTokensCore(model, totalTokens, metadata, 'retail')
}

export function calcUpstreamVideoByTokens(
  model: string,
  totalTokens: number,
  metadata?: Record<string, unknown>,
): number {
  return calcVideoByTokensCore(model, totalTokens, metadata, 'upstream')
}

export function calcRetailVideoByTokens(
  model: string,
  totalTokens: number,
  metadata?: Record<string, unknown>,
  discountRate = 1.0,
): number {
  return applyMembershipDiscount(calcVideoByTokensCore(model, totalTokens, metadata, 'retail'), discountRate)
}

/** Settle measured seconds, which need not be an integer request-duration option.
 * Only continuous-duration prices may be scaled; discrete duration tiers stay strict.
 */
function calcVideoByDurationCore(
  model: string,
  durationSeconds: number,
  resolution: string,
  count: number,
  metadata: Record<string, unknown> | undefined,
  customPricing: ModelCustomPricing | null | undefined,
  pricingScope: PricingLookupScope,
): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new BillingOperationError('BILLING_UNKNOWN_VIDEO_CAPABILITY_COMBINATION', 'Actual video duration must be positive')
  }
  const snapshot = extractPricingSnapshot(metadata)
  const normalizedResolution = canonicalizeResolution(resolution)
  const selections = {
    ...normalizeCapabilitySelections(metadata, 'video'),
    resolution: normalizedResolution,
    duration: durationSeconds,
  }
  const pricing = resolveBuiltinPricing({
    apiType: 'video',
    model,
    selections,
    pricingScope,
    pricingSnapshot: snapshot,
  })
  const entry = 'entry' in pricing ? pricing.entry : undefined
  const durationRange = resolveVideoDurationRangeFromCapabilities(model, snapshot)
  const hasDurationTier = entry?.pricing?.tiers?.some((tier) => typeof tier.when.duration === 'number')
  const isPerRequest = entry?.pricing?.unit === 'request'
  if (entry && !hasDurationTier && !isPerRequest && durationRange && !isSeedance2TokenPricedModel(model, metadata)) {
    const baseDuration = durationRange.min <= 5 && durationRange.max >= 5 ? 5 : durationRange.min
    const extraInputSec = resolveWan3InputVideoSeconds(model, metadata, snapshot)
    const baseMetadata = extraInputSec > 0 && metadata
      ? { ...metadata, resolution: normalizedResolution, duration: baseDuration, inputVideoSeconds: undefined }
      : { ...metadata, resolution: normalizedResolution, duration: baseDuration }
    const billedSeconds = durationSeconds + extraInputSec
    return calcVideoCore(
      model,
      normalizedResolution,
      count,
      baseMetadata,
      customPricing,
      pricingScope,
    ) * billedSeconds / baseDuration
  }
  return calcVideoCore(
    model,
    normalizedResolution,
    count,
    { ...metadata, ...selections, __measuredDuration: true },
    customPricing,
    pricingScope,
  )
}

export function calcVideoByDuration(
  model: string,
  durationSeconds: number,
  resolution = '720p',
  count = 1,
  metadata?: Record<string, unknown>,
  customPricing?: ModelCustomPricing | null,
): number {
  return calcVideoByDurationCore(model, durationSeconds, resolution, count, metadata, customPricing, 'retail')
}

export function calcUpstreamVideoByDuration(
  model: string,
  durationSeconds: number,
  resolution = '720p',
  count = 1,
  metadata?: Record<string, unknown>,
  customPricing?: ModelCustomPricing | null,
): number {
  return calcVideoByDurationCore(model, durationSeconds, resolution, count, metadata, customPricing, 'upstream')
}

export function calcRetailVideoByDuration(
  model: string,
  durationSeconds: number,
  resolution = '720p',
  count = 1,
  metadata?: Record<string, unknown>,
  discountRate = 1.0,
  customPricing?: ModelCustomPricing | null,
): number {
  return applyMembershipDiscount(
    calcVideoByDurationCore(model, durationSeconds, resolution, count, metadata, customPricing, 'retail'),
    discountRate,
  )
}

function calcVoiceCore(
  durationSeconds: number,
  model: string,
  pricingScope: PricingLookupScope,
  metadata?: Record<string, unknown>,
): number {
  const snapshot = extractPricingSnapshot(metadata)
  const seconds = Math.max(0, Number(durationSeconds) || 0)
  const unitPrice = resolveModelPriceStrict({
    apiType: 'voice',
    model: model || DEFAULT_VOICE_MODEL_ID,
    pricingScope,
    pricingSnapshot: snapshot,
  })
  return unitPrice * seconds * getMarkup('voice')
}

export function calcVoice(
  durationSeconds: number,
  model: string = DEFAULT_VOICE_MODEL_ID,
  metadata?: Record<string, unknown>,
): number {
  return calcVoiceCore(durationSeconds, model, 'retail', metadata)
}

export function calcUpstreamVoice(
  durationSeconds: number,
  model: string = DEFAULT_VOICE_MODEL_ID,
  metadata?: Record<string, unknown>,
): number {
  return calcVoiceCore(durationSeconds, model, 'upstream', metadata)
}

export function calcRetailVoice(
  durationSeconds: number,
  model: string = DEFAULT_VOICE_MODEL_ID,
  discountRate = 1.0,
  metadata?: Record<string, unknown>,
): number {
  return applyMembershipDiscount(calcVoiceCore(durationSeconds, model, 'retail', metadata), discountRate)
}

export function calcVoiceDesign(): number {
  const unitPrice = resolveModelPriceStrict({
    apiType: 'voice-design',
    model: DEFAULT_VOICE_DESIGN_MODEL_ID,
  })
  return unitPrice * getMarkup('voiceDesign')
}

export function calcLipSync(model = DEFAULT_LIP_SYNC_MODEL_ID): number {
  const unitPrice = resolveModelPriceStrict({
    apiType: 'lip-sync',
    model,
  })
  return unitPrice * getMarkup('lipSync')
}
