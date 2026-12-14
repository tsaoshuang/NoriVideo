import fs from 'fs'
import path from 'path'
import { PROMPT_CATALOG } from './catalog'
import type { PromptId } from './prompt-ids'
import type { PromptLocale } from './types'
import { PromptI18nError } from './errors'
import { getActivePromptOverrides } from './prompt-context'

const templateCache = new Map<string, string>()

function buildCacheKey(promptId: PromptId, locale: PromptLocale) {
  return `${promptId}:${locale}`
}

export function getPromptTemplate(promptId: PromptId, locale: PromptLocale): string {
  if (locale !== 'zh' && locale !== 'en') {
    throw new PromptI18nError(
      'PROMPT_TEMPLATE_NOT_FOUND',
      promptId,
      `Unsupported prompt locale: ${String(locale)}`,
      { locale },
    )
  }
  if (!Object.hasOwn(PROMPT_CATALOG, promptId)) {
    throw new PromptI18nError(
      'PROMPT_ID_UNREGISTERED',
      promptId,
      `Prompt is not registered: ${promptId}`,
    )
  }
  const entry = PROMPT_CATALOG[promptId]

  // Check for user override from async context
  const overrides = getActivePromptOverrides()
  if (overrides) {
    const userTemplate = overrides[promptId]?.[locale] || overrides[promptId]?.['zh']
    if (userTemplate) return userTemplate
  }

  const cacheKey = buildCacheKey(promptId, locale)
  const cached = templateCache.get(cacheKey)
  if (cached) return cached

  const promptsRoot = path.resolve(process.cwd(), 'lib', 'prompts')
  const filePath = path.resolve(promptsRoot, `${entry.pathStem}.${locale}.txt`)
  if (!filePath.startsWith(`${promptsRoot}${path.sep}`)) {
    throw new PromptI18nError(
      'PROMPT_TEMPLATE_NOT_FOUND',
      promptId,
      `Prompt template not found: ${promptId}`,
      { locale },
    )
  }
  let template = ''
  try {
    template = fs.readFileSync(filePath, 'utf-8')
  } catch {
    throw new PromptI18nError(
      'PROMPT_TEMPLATE_NOT_FOUND',
      promptId,
      `Prompt template not found: ${promptId} (${locale})`,
      { locale },
    )
  }

  templateCache.set(cacheKey, template)
  return template
}
