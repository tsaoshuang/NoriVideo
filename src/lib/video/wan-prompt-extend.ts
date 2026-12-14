/**
 * Shared helpers for identifying Wan video generation models and resolving their
 * `prompt_extend` default/override behavior across providers and workers.
 *
 * Defaults to explicit `false` on supported Wan models so upstream
 * DashScope/Wan APIs do not auto-rewrite prompts unless explicitly enabled.
 */

const WAN_VIDEO_MODEL_ID_PATTERN = /^wan(?:x)?(?:\d|[.-]|$)/i

export function extractVideoModelId(modelKey?: string | null): string {
  const trimmed = (modelKey || '').trim()
  if (!trimmed) return ''
  const separatorIndex = trimmed.indexOf('::')
  return separatorIndex >= 0 ? trimmed.slice(separatorIndex + 2).trim() : trimmed
}

export function isWanVideoModelKey(modelKey?: string | null): boolean {
  const modelId = extractVideoModelId(modelKey)
  if (!modelId) return false
  return WAN_VIDEO_MODEL_ID_PATTERN.test(modelId)
}

export function readExplicitPromptExtend(
  ...sources: Array<object | null | undefined>
): boolean | undefined {
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue
    const record = source as Record<string, unknown>
    if (typeof record.promptExtend === 'boolean') return record.promptExtend
    if (typeof record.prompt_extend === 'boolean') return record.prompt_extend
  }
  return undefined
}

/**
 * Resolve `promptExtend` / `prompt_extend` for Wan video models.
 * Returns `false` by default on supported Wan models so upstream DashScope/Wan
 * APIs do not auto-rewrite prompts when no explicit boolean override is set.
 * Returns `undefined` for non-Wan or explicitly unsupported models.
 */
export function resolveWanPromptExtend(params: {
  modelKey?: string | null
  sources?: Array<object | null | undefined>
  supported?: boolean
}): boolean | undefined {
  const isSupported = params.supported ?? isWanVideoModelKey(params.modelKey)
  if (!isSupported) return undefined
  const explicit = readExplicitPromptExtend(...(params.sources ?? []))
  if (typeof explicit === 'boolean') return explicit
  return false
}
