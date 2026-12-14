export const DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY = 5
export const DEFAULT_IMAGE_WORKFLOW_CONCURRENCY = 5
export const DEFAULT_VIDEO_WORKFLOW_CONCURRENCY = 5
export const DEFAULT_VOICE_WORKFLOW_CONCURRENCY = 5
export const MAX_WORKFLOW_CONCURRENCY = 10
export const DEFAULT_USER_CONCURRENCY_CAP = MAX_WORKFLOW_CONCURRENCY
export const MIN_WORKFLOW_CONCURRENCY = 1

export type ConcurrencyPresetKey = 'standard_5' | 'unlocked_5_10' | 'max_10'

export interface WorkflowConcurrencyConfig {
  analysis: number
  image: number
  video: number
}

export interface UserConcurrencyPolicy {
  analysis: number
  image: number
  video: number
  voice: number
  cap: number
}

function toPositiveInt(value: unknown): number | null {
  if (typeof value !== 'number') return null
  if (!Number.isFinite(value)) return null
  const normalized = Math.floor(value)
  if (normalized <= 0) return null
  return Math.min(normalized, MAX_WORKFLOW_CONCURRENCY)
}

export function normalizeWorkflowConcurrencyValue(value: unknown, fallback: number): number {
  const normalized = toPositiveInt(value)
  if (normalized === null) return fallback
  return normalized
}

export function normalizeUserConcurrencyCap(
  value: unknown,
  fallback = DEFAULT_USER_CONCURRENCY_CAP,
): number {
  const safeFallback = toPositiveInt(fallback) ?? DEFAULT_USER_CONCURRENCY_CAP
  return toPositiveInt(value) ?? safeFallback
}

export function normalizeWorkflowConcurrencyValueWithCap(
  value: unknown,
  fallback: number,
  cap: number,
): number {
  const effectiveCap = normalizeUserConcurrencyCap(cap, DEFAULT_USER_CONCURRENCY_CAP)
  const safeFallback = Math.min(
    toPositiveInt(fallback) ?? DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY,
    effectiveCap,
  )
  const normalized = toPositiveInt(value)
  if (normalized === null) return Math.max(MIN_WORKFLOW_CONCURRENCY, safeFallback)
  return Math.max(MIN_WORKFLOW_CONCURRENCY, Math.min(normalized, effectiveCap))
}

export function normalizeWorkflowConcurrencyConfig(
  value: Partial<Record<keyof WorkflowConcurrencyConfig, unknown>> | null | undefined,
): WorkflowConcurrencyConfig {
  return {
    analysis: normalizeWorkflowConcurrencyValue(
      value?.analysis,
      DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY,
    ),
    image: normalizeWorkflowConcurrencyValue(
      value?.image,
      DEFAULT_IMAGE_WORKFLOW_CONCURRENCY,
    ),
    video: normalizeWorkflowConcurrencyValue(
      value?.video,
      DEFAULT_VIDEO_WORKFLOW_CONCURRENCY,
    ),
  }
}

export function normalizeUserConcurrencyPolicy(
  input?: Partial<Record<
    | 'analysis'
    | 'image'
    | 'video'
    | 'voice'
    | 'cap'
    | 'analysisConcurrency'
    | 'imageConcurrency'
    | 'videoConcurrency'
    | 'voiceConcurrency'
    | 'concurrencyCap',
    unknown
  >> | null,
): UserConcurrencyPolicy {
  const cap = normalizeUserConcurrencyCap(
    input?.cap ?? input?.concurrencyCap,
    DEFAULT_USER_CONCURRENCY_CAP,
  )
  return {
    analysis: normalizeWorkflowConcurrencyValueWithCap(
      input?.analysis ?? input?.analysisConcurrency,
      Math.min(DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY, cap),
      cap,
    ),
    image: normalizeWorkflowConcurrencyValueWithCap(
      input?.image ?? input?.imageConcurrency,
      Math.min(DEFAULT_IMAGE_WORKFLOW_CONCURRENCY, cap),
      cap,
    ),
    video: normalizeWorkflowConcurrencyValueWithCap(
      input?.video ?? input?.videoConcurrency,
      Math.min(DEFAULT_VIDEO_WORKFLOW_CONCURRENCY, cap),
      cap,
    ),
    voice: normalizeWorkflowConcurrencyValueWithCap(
      input?.voice ?? input?.voiceConcurrency,
      Math.min(DEFAULT_VOICE_WORKFLOW_CONCURRENCY, cap),
      cap,
    ),
    cap,
  }
}
