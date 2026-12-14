import { createBarePromptNameMatcher, isBarePromptName, findQuotedDialogueRanges, isInsideQuotedDialogue, normalizePromptMentionName, scanPromptMentions, type PromptMentionMatch } from '@/lib/prompt-mentions'
import { extractVideoModelId } from '@/lib/video/wan-prompt-extend'

export type SeedancePromptAssetKind = 'character' | 'location' | 'prop'
export type VideoPromptReferenceSyntax = 'seedance' | 'wan'

/**
 * Resolves the native media-reference prompt syntax for a target video model.
 * - `wan`: Wan 3.0 models take natural prose + `media[]` inputs without strict `@` bindings or `图N` declarations.
 * - `seedance`: Seedance / Kling omni-reference models keep `图N（@图片N）` declarations.
 */
export function resolveVideoReferenceSyntax(
  modelKey?: string | null,
  explicitSyntax?: string | null,
): VideoPromptReferenceSyntax {
  if (explicitSyntax === 'wan' || explicitSyntax === 'seedance') return explicitSyntax
  const modelId = extractVideoModelId(modelKey)
  if (!modelId) return 'seedance'
  return /^wan3(?:\.0)?(?:-|$)/i.test(modelId) ? 'wan' : 'seedance'
}

export interface SeedancePromptAsset {
  kind: SeedancePromptAssetKind
  name: string
}

interface IndexedPromptAsset {
  asset: SeedancePromptAsset
  imageNumber: number
}

function compact(value: string | null | undefined): string {
  return (value || '').replace(/\s+/g, ' ').trim().replace(/^@+/, '')
}

function stripMediaTypeSuffix(value: string): string {
  return value.replace(/·(?:图片|音频|视频)$/u, '').trim() || value
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function scanBoundAssetExpressions(prompt: string): Array<{
  exprStart: number
  exprEnd: number
  nameStart: number
  nameEnd: number
}> {
  const results: Array<{ exprStart: number; exprEnd: number; nameStart: number; nameEnd: number }> = []
  const prefixPattern = /(?<!\w)((?:图|图片|视频|音频)\d+)（/gu
  let match: RegExpExecArray | null
  while ((match = prefixPattern.exec(prompt)) !== null) {
    const openParenIndex = match.index + match[0].length - 1
    const exprStart = match.index
    let depth = 1
    let cursor = openParenIndex + 1
    while (cursor < prompt.length && depth > 0) {
      if (prompt[cursor] === '（') depth += 1
      else if (prompt[cursor] === '）') depth -= 1
      cursor += 1
    }
    if (depth === 0) {
      results.push({
        exprStart,
        exprEnd: cursor,
        nameStart: openParenIndex + 1,
        nameEnd: cursor - 1,
      })
      prefixPattern.lastIndex = cursor
    }
  }
  return results
}

function findBoundNameRanges(prompt: string): Array<{ start: number; end: number }> {
  return scanBoundAssetExpressions(prompt).map(({ nameStart, nameEnd }) => ({
    start: nameStart,
    end: nameEnd,
  }))
}

function normalizePromptBodyLayout(value: string): string {
  return value
    .replace(/\n{3,}(?=Shot\s+\d+\s*$)/gmu, '\n\n')
    .trim()
}

export function extractSeedanceVideoPromptBody(prompt: string): string {
  let text = (prompt || '')
    .replace(/\r\n?/g, '\n')
    .replace(/^```(?:text|markdown|md)?\s*/iu, '')
    .replace(/\s*```$/u, '')
    .trim()

  const bodyStart = text.match(/(?:^|\n)\s*开场状态[：:]/u)
  if (!bodyStart || bodyStart.index === undefined) return text

  const lineOffset = bodyStart[0].startsWith('\n') ? 1 : 0
  text = text.slice(bodyStart.index + lineOffset).trim()

  const endMarkers = [
    /\n\s*【本分镜负面要求】/u,
    /\n\s*◈\s*画风描述(?:\s*\n|[：:])/u,
    /\n\s*◎\s*(?:参考资产|输出参数)(?:\s*\n|[：:])/u,
  ]
  const endIndex = endMarkers.reduce((nearest, pattern) => {
    const match = pattern.exec(text)
    if (!match || match.index <= 0) return nearest
    return nearest < 0 ? match.index : Math.min(nearest, match.index)
  }, -1)

  return normalizePromptBodyLayout(endIndex >= 0 ? text.slice(0, endIndex) : text)
}

export function isSeedanceVideoPromptBody(prompt: string): boolean {
  const body = extractSeedanceVideoPromptBody(prompt)
  return /^开场状态[：:]/u.test(body)
    && /\nShot\s+1\s*\n/u.test(body)
    && /\nduration:\s*\d+(?:\.\d+)?s(?:\s*\n|$)/u.test(body)
    && /\n镜头[：:]/u.test(body)
    && /\n画面[：:]/u.test(body)
    && /\n光影[：:]/u.test(body)
}

function indexedAssets(assets: SeedancePromptAsset[]): IndexedPromptAsset[] {
  const seenNames = new Set<string>()
  const result: IndexedPromptAsset[] = []

  assets.forEach((asset) => {
    const name = compact(asset.name)
    const key = name.toLocaleLowerCase()
    if (!name || seenNames.has(key)) return
    seenNames.add(key)
    result.push({
      asset: { ...asset, name },
      imageNumber: result.length + 1,
    })
  })

  return result
}

function isAsciiIdentifierChar(value: string | undefined): boolean {
  return Boolean(value && /[A-Za-z0-9_]/.test(value))
}

function replaceNamedAssets(
  prompt: string,
  entries: IndexedPromptAsset[],
  replacement: (entry: IndexedPromptAsset) => string,
): string {
  if (!prompt || entries.length === 0) return prompt

  const ordered = [...entries].sort((left, right) => right.asset.name.length - left.asset.name.length)
  const byName = new Map(ordered.map((entry) => [entry.asset.name.toLocaleLowerCase(), entry]))
  const alternatives = ordered.map((entry) => escapeRegExp(entry.asset.name)).join('|')
  const pattern = new RegExp(`@?(${alternatives})`, 'giu')
  const unknownMentions = scanPromptMentions(prompt, ordered.map((entry) => entry.asset.name))
    .filter((mention) => mention.name === null)
  const dialogue = findQuotedDialogueRanges(prompt)
  const boundNameRanges = findBoundNameRanges(prompt)

  return prompt.replace(pattern, (match, rawName: string, offset: number, source: string) => {
    const entry = byName.get(rawName.toLocaleLowerCase())
    if (!entry) return match
    if (isInsideQuotedDialogue(dialogue, offset)) return match
    if (!match.startsWith('@') && boundNameRanges.some((range) => offset >= range.start && offset < range.end)) return match

    if (!match.startsWith('@')) {
      if (!isBarePromptName(rawName)) return match
      if (unknownMentions.some((mention) => offset > mention.start && offset < mention.end)) return match
      const following = source.slice(offset + rawName.length).replace(/^\s+/u, '')
      if (following.toLocaleLowerCase().startsWith(`@${rawName.toLocaleLowerCase()}`)) return match
    }

    if (!match.startsWith('@')) {
      const startsWithAsciiIdentifier = isAsciiIdentifierChar(rawName[0])
      const endsWithAsciiIdentifier = isAsciiIdentifierChar(rawName[rawName.length - 1])
      if (
        (startsWithAsciiIdentifier && isAsciiIdentifierChar(source[offset - 1]))
        || (endsWithAsciiIdentifier && isAsciiIdentifierChar(source[offset + rawName.length]))
      ) {
        return match
      }
    }

    return replacement(entry)
  })
}

function replaceOfficialImageReferences(
  prompt: string,
  entries: IndexedPromptAsset[],
): string {
  let result = prompt

  for (const entry of entries) {
    const boundForm = new RegExp(`@?图(?:片)?\\s*${entry.imageNumber}(?!\\d)（${escapeRegExp(entry.asset.name)}）`, 'gu')
    result = result.replace(boundForm, `@${entry.asset.name}`)
  }

  for (const entry of entries) {
    const imageNumber = entry.imageNumber
    const name = entry.asset.name
    const imageAndName = new RegExp(
      `图片\\s*${imageNumber}(?!\\d)\\s*(?:(?:中|里)的|所示的?)?\\s*${escapeRegExp(name)}`,
      'giu',
    )
    result = result.replace(imageAndName, `@${name}`)
  }

  for (const entry of entries) {
    const imageOnly = new RegExp(`图片\\s*${entry.imageNumber}(?!\\d)`, 'gu')
    result = result.replace(imageOnly, `@${entry.asset.name}`)
  }

  return result
}

export function formatSeedancePromptForEditor(
  prompt: string,
  assets: SeedancePromptAsset[],
): string {
  const entries = indexedAssets(assets)
  const withNamedReferences = replaceOfficialImageReferences(prompt, entries)
  return replaceNamedAssets(withNamedReferences, entries, ({ asset }) => `@${asset.name}`)
}

export function compileSeedancePromptForSubmission(
  prompt: string,
  assets: SeedancePromptAsset[],
  audioNames: readonly string[] = [],
): string {
  const entries = indexedAssets(assets)
  const editorPrompt = formatSeedancePromptForEditor(prompt, assets)
  const body = replaceNamedAssets(editorPrompt, entries, ({ asset, imageNumber }) => (
    `图${imageNumber}（${asset.name}）`
  ))
  const entryByCleanName = new Map<string, IndexedPromptAsset>()
  const declarations = entries.map((entry) => {
    const { asset, imageNumber } = entry
    const displayName = stripMediaTypeSuffix(asset.name)
    const cleanKey = displayName.toLowerCase()
    if (cleanKey && !entryByCleanName.has(cleanKey)) {
      entryByCleanName.set(cleanKey, entry)
    }
    const kind = asset.kind === 'character' ? '角色' : asset.kind === 'location' ? '场景' : '道具'
    return `图${imageNumber}（@图片${imageNumber}）是${kind}${displayName}，后文出现 图${imageNumber}（${displayName}） 时必须始终指代该资产`
  })
  audioNames.map((name) => stripMediaTypeSuffix(compact(name))).filter(Boolean).forEach((name, index) => {
    const matchedEntry = entryByCleanName.get(name.toLowerCase())
    if (matchedEntry) {
      const matchedDisplayName = stripMediaTypeSuffix(matchedEntry.asset.name)
      declarations.push(`音频${index + 1}是角色${name}的声音（对应图${matchedEntry.imageNumber}（${matchedDisplayName}）的音频参考）`)
    } else {
      declarations.push(`音频${index + 1}是角色${name}的声音`)
    }
  })

  return declarations.length > 0 ? `${declarations.join('，')}\n${body}` : body
}

export function stripSeedancePromptAssetMentions(
  prompt: string,
  assets: SeedancePromptAsset[] = [],
): string {
  const entries = indexedAssets(assets)
  const editorPrompt = formatSeedancePromptForEditor(prompt, assets)
  const withoutKnownMentions = replaceNamedAssets(editorPrompt, entries, ({ asset }) => asset.name)
  return withoutKnownMentions.replace(/@(?=[\p{L}\p{N}_])/gu, '')
}

export type SeedanceMentionMediaType = 'image' | 'video' | 'audio'

export interface SeedanceMentionReference {
  type: SeedanceMentionMediaType
  /** 1-based position inside the submitted array of this media type. */
  index: number
  /** Exact names the editor inserted; these win over every fallback. */
  names: string[]
  /** Material titles and other aliases, used only when no primary name claims them. */
  fallbackNames?: string[]
  /** Library aliases are bare-text fallbacks below selected names and titles. */
  aliases?: string[]
  kind?: SeedancePromptAssetKind
}

export interface SeedanceMentionCompileResult {
  prompt: string
  unresolved: PromptMentionMatch[]
}

const MEDIA_TYPE_ORDER: Record<SeedanceMentionMediaType, number> = { image: 0, video: 1, audio: 2 }

/**
 * Compiles explicit `@mentions` AND bare asset names into the bound form
 * 图N（资产名） (视频N/音频N keep their media labels). Conventions follow the
 * 字字动画 Seedance plugin:
 * - declarations read 图N（@图片N）是{角色|场景|资产}名，后文出现 图N（名） 时必须始终指代该资产;
 * - quoted dialogue (“” ‘’ 「」 "" '') is never rewritten;
 * - longest names win so a short name cannot claim part of a longer one;
 * - pure-digit / single-character names only bind via explicit @名称;
 * - replacement is one-pass and non-recursive: written bindings are never rescanned.
 * Unknown @mentions outside dialogue are reported so callers can refuse to send
 * a prompt that points the model at a reference it was never given.
 */
const POSITIONAL_IMAGE_MENTION_PATTERN =
  /([（(]\s*@?(?:Image|图片|图)\s*(\d+)\s*[）)])|((?<![A-Za-z0-9._%+-])@(?:Image|图片|图)\s*(\d+)(?![A-Za-z0-9_]))/giu

function findPrecedingSelfNameSpan(
  prompt: string,
  parenStart: number,
  candidateNames: readonly string[],
): boolean {
  const before = prompt.slice(0, parenStart).replace(/\s+$/u, '')
  if (!before) return false
  const lowerBefore = before.toLowerCase()
  for (const rawName of candidateNames) {
    const clean = stripMediaTypeSuffix(normalizePromptMentionName(rawName))
    if (!clean) continue
    const lowerName = clean.toLowerCase()
    if (lowerBefore.endsWith(`@${lowerName}`) || lowerBefore.endsWith(lowerName)) {
      return true
    }
  }
  return false
}

function resolvePositionalImageMentions(
  prompt: string,
  references: readonly SeedanceMentionReference[],
  mode: 'seedance' | 'literal',
): { prompt: string; boundReferences: SeedanceMentionReference[] } {
  if (!prompt) return { prompt, boundReferences: [] }
  const imageByIndex = new Map<number, SeedanceMentionReference>()
  for (const ref of references) {
    if (ref.type === 'image' && !imageByIndex.has(ref.index)) {
      imageByIndex.set(ref.index, ref)
    }
  }
  if (imageByIndex.size === 0) return { prompt, boundReferences: [] }

  const dialogue = findQuotedDialogueRanges(prompt)
  const boundRanges = scanBoundAssetExpressions(prompt)
  const boundReferences: SeedanceMentionReference[] = []
  let result = ''
  let cursor = 0
  let match: RegExpExecArray | null
  POSITIONAL_IMAGE_MENTION_PATTERN.lastIndex = 0

  while ((match = POSITIONAL_IMAGE_MENTION_PATTERN.exec(prompt)) !== null) {
    const start = match.index
    const end = start + match[0].length
    if (isInsideQuotedDialogue(dialogue, start)) continue
    if (boundRanges.some((range) => start >= range.exprStart && start < range.exprEnd)) continue

    const isParenthesized = Boolean(match[1])
    const digits = match[2] ?? match[4] ?? ''
    const index = Number.parseInt(digits, 10)
    const ref = Number.isInteger(index) && index > 0 ? imageByIndex.get(index) : undefined
    if (!ref) continue

    const displayName = stripMediaTypeSuffix(ref.names[0] || ref.fallbackNames?.[0] || '')
    if (!displayName) continue

    result += prompt.slice(cursor, start)
    if (
      isParenthesized
      && findPrecedingSelfNameSpan(prompt, start, [displayName, ...ref.names, ...(ref.fallbackNames || [])])
    ) {
      // Collapse redundant "角色(图1)" -> "角色" so pass-2 binds once cleanly.
      cursor = end
      continue
    }

    if (mode === 'seedance') {
      result += `图${ref.index}（${displayName}）`
      boundReferences.push(ref)
    } else {
      result += displayName
    }
    cursor = end
  }

  if (cursor === 0) return { prompt, boundReferences: [] }
  return { prompt: result + prompt.slice(cursor), boundReferences }
}

export function compileSeedanceMentionPrompt(
  prompt: string,
  references: readonly SeedanceMentionReference[],
  options: {
    mediaReferences: boolean
    requireMentionedOnly?: boolean
    referenceSyntax?: VideoPromptReferenceSyntax
  },
): SeedanceMentionCompileResult {
  const referenceSyntax = options.referenceSyntax ?? 'seedance'
  if (referenceSyntax === 'wan') {
    return compileLooseMentionPrompt(prompt, references, false)
  }
  const normalizedInput = stripLeadingMediaDeclarations(prompt || '')
  const positional = resolvePositionalImageMentions(
    normalizedInput,
    references,
    options.mediaReferences ? 'seedance' : 'literal',
  )
  const workingPrompt = positional.prompt
  const byName = new Map<string, SeedanceMentionReference>()
  const ordered = [...references].sort((left, right) => (
    MEDIA_TYPE_ORDER[left.type] - MEDIA_TYPE_ORDER[right.type] || left.index - right.index
  ))
  // Explicit @mentions keep the editor-assigned ownership: primary names are
  // registered before any fallback, so a voice whose exact name is 沈娇 keeps
  // @沈娇 even when an image carries 沈娇 as a title fallback.
  const register = (target: Map<string, SeedanceMentionReference>, rawName: string, reference: SeedanceMentionReference) => {
    const key = normalizePromptMentionName(rawName).toLowerCase()
    if (key && !target.has(key)) target.set(key, reference)
  }
  for (const reference of ordered) reference.names.forEach((name) => register(byName, name, reference))
  for (const reference of ordered) (reference.fallbackNames || []).forEach((name) => register(byName, name, reference))
  // Bare prose is a separate index: only image names participate, and image
  // titles own a shared name before any voice/motion title, so the character
  // 沈娇 in body text binds to the character image, never to the voice.
  const byBareName = new Map<string, SeedanceMentionReference>()
  const imageReferences = ordered.filter((reference) => reference.type === 'image')
  const registerBareExact = (rawName: string, reference: SeedanceMentionReference) => {
    const name = normalizePromptMentionName(rawName)
    const key = name.toLowerCase()
    if (isBarePromptName(name) && !byBareName.has(key)) byBareName.set(key, reference)
  }
  const registerBareStripped = (rawName: string, reference: SeedanceMentionReference) => {
    const name = normalizePromptMentionName(rawName)
    const stripped = stripMediaTypeSuffix(name)
    const strippedKey = stripped.toLowerCase()
    if (stripped !== name && isBarePromptName(stripped) && !byBareName.has(strippedKey)) {
      byBareName.set(strippedKey, reference)
    }
  }
  for (const reference of imageReferences) reference.names.forEach((name) => registerBareExact(name, reference))
  for (const reference of imageReferences) reference.names.forEach((name) => registerBareStripped(name, reference))
  for (const reference of imageReferences) (reference.fallbackNames || []).forEach((name) => registerBareExact(name, reference))
  for (const reference of imageReferences) (reference.fallbackNames || []).forEach((name) => registerBareStripped(name, reference))
  const aliases = new Map<string, SeedanceMentionReference | null>()
  for (const reference of imageReferences) {
    for (const rawName of reference.aliases ?? []) {
      const name = normalizePromptMentionName(rawName)
      const key = name.toLowerCase()
      if (!isBarePromptName(name) || byBareName.has(key)) continue
      const previous = aliases.get(key)
      aliases.set(key, previous === undefined || previous === reference ? reference : null)
    }
  }
  for (const [name, reference] of aliases) {
    if (reference) byBareName.set(name, reference)
  }

  const dialogue = findQuotedDialogueRanges(workingPrompt)
  const names = ordered.flatMap((reference) => [...reference.names, ...(reference.fallbackNames || [])])
  const mentions = scanPromptMentions(workingPrompt, names)
  const unresolved: PromptMentionMatch[] = []
  const unknownRanges: Array<{ start: number; end: number }> = []
  const boundReferences = new Set<SeedanceMentionReference>(positional.boundReferences)
  if (options.mediaReferences) {
    const imageByIndex = new Map<number, SeedanceMentionReference>()
    for (const ref of ordered) {
      if (ref.type === 'image' && !imageByIndex.has(ref.index)) imageByIndex.set(ref.index, ref)
    }
    for (const expr of scanBoundAssetExpressions(workingPrompt)) {
      const prefix = workingPrompt.slice(expr.exprStart, expr.nameStart - 1)
      const numMatch = prefix.match(/^图(?:片)?(\d+)$/u)
      if (!numMatch) continue
      const ref = imageByIndex.get(Number.parseInt(numMatch[1], 10))
      if (ref) boundReferences.add(ref)
    }
  }
  const referenceName = (reference: SeedanceMentionReference): string => (
    stripMediaTypeSuffix(reference.names[0] || reference.fallbackNames?.[0] || '')
    || `${reference.type === 'image' ? '图片' : reference.type === 'video' ? '视频' : '音频'}${reference.index}`
  )
  // The parenthetical keeps the exact written name (米娅·图片 stays distinct
  // from another 米娅 material); only declarations name the asset itself.
  const bindingFor = (reference: SeedanceMentionReference, displayName: string): string => (
    reference.type === 'image'
      ? `图${reference.index}（${displayName}）`
      : `${reference.type === 'video' ? '视频' : '音频'}${reference.index}`
  )

  let compiled = ''
  let cursor = 0
  for (const mention of mentions) {
    // Dialogue quotes shield everything inside them, @markers included.
    if (isInsideQuotedDialogue(dialogue, mention.start)) continue
    const reference = mention.name === null ? null : byName.get(mention.name.toLowerCase())
    if (!reference) {
      unresolved.push(mention)
      // The second pass reads the compiled string, where preceding explicit
      // mentions may already have changed the original offsets.
      const shift = compiled.length - cursor
      unknownRanges.push({ start: mention.start + shift, end: mention.end + shift })
      continue
    }
    compiled += workingPrompt.slice(cursor, mention.start)
    // Frame modes never submit videos/audios, so 视频N/音频N would point at nothing.
    compiled += options.mediaReferences ? bindingFor(reference, mention.text) : mention.text
    if (options.mediaReferences) boundReferences.add(reference)
    cursor = mention.end
  }
  compiled += workingPrompt.slice(cursor)

  // Second pass: bare asset names outside dialogue bind to the same 图N（名） form.
  // Only image names participate: voices/motion clips are whole-file references,
  // so a character name that happens to equal an audio title must stay bound to
  // the character image. Audios/videos bind through explicit @mentions only.
  if (options.mediaReferences && byBareName.size > 0) {
    const findMatches = createBarePromptNameMatcher(compiled)
    const bareMatches = [...byBareName].flatMap(([name, reference]) =>
      Array.from(findMatches(name), (span) => ({ ...span, reference })))
      .sort((left, right) => left.start - right.start || right.end - left.end)
    const boundExpressions = scanBoundAssetExpressions(compiled)
    const boundNameRanges = boundExpressions.map(({ nameStart, nameEnd }) => ({ start: nameStart, end: nameEnd }))
    // Whole bindings written by the mention pass, to spot redundant echoes.
    const bindingRanges: Array<{ start: number; end: number }> = boundExpressions.map(({ exprStart, exprEnd }) => ({
      start: exprStart,
      end: exprEnd,
    }))
    const bareMediaBindingPattern = /(?:视频|音频)\d+(?!（)/gu
    let bindingMatch: RegExpExecArray | null
    while ((bindingMatch = bareMediaBindingPattern.exec(compiled)) !== null) {
      bindingRanges.push({ start: bindingMatch.index, end: bindingMatch.index + bindingMatch[0].length })
    }
    let result = ''
    let position = 0
    for (const { start, end, reference } of bareMatches) {
      if (start < position) continue
      // The name inside an existing binding is already bound; never nest.
      if (boundNameRanges.some((range) => start >= range.start && start < range.end)) continue
      if (unknownRanges.some((range) => start >= range.start && start < range.end)) continue
      // "@米娅·图片 米娅 米娅：…" — a bare name directly echoing the binding
      // before it is redundant; the parenthetical already names the asset.
      const writtenName = compiled.slice(start, end)
      const before = compiled.slice(0, start)
      const trimmedBefore = before.replace(/\s+$/u, '')
      const trailingBinding = bindingRanges.find((range) => range.end === trimmedBefore.length)
      if (trailingBinding && compiled.slice(trailingBinding.start, trailingBinding.end).includes(writtenName)) continue
      // "萧令仪@萧令仪" already carries the mention; binding both duplicates it.
      const following = compiled.slice(end).replace(/^\s+/u, '')
      if (following.toLowerCase().startsWith(`@${writtenName.toLowerCase()}`)) continue
      boundReferences.add(reference)
      result += compiled.slice(position, start) + bindingFor(reference, writtenName)
      position = end
    }
    compiled = result + compiled.slice(position)
  }

  // Every submitted media item (images, videos, audios) must stay declared in
  // exact 1..N array order so chip-attached or item-level reference images never
  // desynchronize header declarations from the submitted media array indices.
  const declareAll = options.mediaReferences && options.requireMentionedOnly !== true
  const declaredReferences: SeedanceMentionReference[] = []
  const seenDeclaredMedia = new Set<string>()
  for (const reference of ordered) {
    if (!options.mediaReferences) continue
    if (!declareAll && reference.type === 'image' && !boundReferences.has(reference)) continue
    const mediaKey = `${reference.type}:${reference.index}`
    if (seenDeclaredMedia.has(mediaKey)) continue
    seenDeclaredMedia.add(mediaKey)
    declaredReferences.push(reference)
  }

  const declaredImageByPrimaryName = new Map<string, { index: number; displayName: string }>()
  const declaredImageByAltName = new Map<string, { index: number; displayName: string } | null>()
  for (const reference of declaredReferences) {
    if (reference.type !== 'image') continue
    const displayName = referenceName(reference)
    const primaryKey = normalizePromptMentionName(displayName).toLowerCase()
    if (primaryKey && !declaredImageByPrimaryName.has(primaryKey)) {
      declaredImageByPrimaryName.set(primaryKey, { index: reference.index, displayName })
    }
    for (const candidate of [...reference.names, ...(reference.fallbackNames || [])]) {
      const altKey = stripMediaTypeSuffix(normalizePromptMentionName(candidate)).toLowerCase()
      if (!altKey) continue
      const prev = declaredImageByAltName.get(altKey)
      declaredImageByAltName.set(
        altKey,
        prev === undefined || prev?.index === reference.index ? { index: reference.index, displayName } : null,
      )
    }
  }

  const declarations = declaredReferences.map((reference) => {
    const name = referenceName(reference)
    const kind = reference.type === 'audio'
      ? '音频'
      : reference.kind === 'location'
        ? '场景'
        : reference.kind === 'character'
          ? '角色'
          : reference.kind === 'prop'
            ? '道具'
            : '资产'
    if (reference.type === 'image') {
      return `图${reference.index}（@图片${reference.index}）是${kind}${name}，后文出现 图${reference.index}（${name}） 时必须始终指代该资产`
    }
    if (reference.type === 'audio') {
      const candidateKeys = [name, ...reference.names, ...(reference.fallbackNames || [])]
        .map((candidate) => stripMediaTypeSuffix(normalizePromptMentionName(candidate)).toLowerCase())
        .filter(Boolean)
      let matchedImage: { index: number; displayName: string } | null = null
      for (const audioKey of candidateKeys) {
        const hit = declaredImageByPrimaryName.get(audioKey) ?? declaredImageByAltName.get(audioKey) ?? null
        if (hit) {
          matchedImage = hit
          break
        }
      }
      return matchedImage
        ? `音频${reference.index}是${name}的声音（对应图${matchedImage.index}（${matchedImage.displayName}）的音频参考）`
        : `音频${reference.index}是${name}的声音`
    }
    return `视频${reference.index}是参考视频${name}`
  })

  return {
    prompt: declarations.length > 0 ? `${declarations.join('，')}\n${compiled}` : compiled,
    unresolved,
  }
}

const DECLARATION_CLAUSE_PATTERN =
  /^(?:图\d+(?:（@图片\d+）)?是[^，\n]+(?:（对应后文 图\d+（(?:[^（）\n]|（[^（）\n]*）)+））|，后文出现 图\d+（(?:[^（）\n]|（[^（）\n]*）)+） 时必须始终指代该资产)?|视频\d+是参考视频[^，\n]*|音频\d+是[^，\n]+的声音(?:（对应图\d+（(?:[^（）\n]|（[^（）\n]*）)+）的音频参考）)?)/u

function stripLeadingMediaDeclarations(prompt: string): string {
  const newlineIndex = prompt.indexOf('\n')
  if (newlineIndex < 0) return prompt
  const firstLine = prompt.slice(0, newlineIndex).trim()
  if (!firstLine) return prompt
  let pos = 0
  let count = 0
  while (pos < firstLine.length) {
    const match = DECLARATION_CLAUSE_PATTERN.exec(firstLine.slice(pos))
    if (!match) return prompt
    pos += match[0].length
    count += 1
    if (pos === firstLine.length) break
    if (firstLine[pos] !== '，') return prompt
    pos += 1
    if (pos === firstLine.length) return prompt
  }
  return count > 0 ? prompt.slice(newlineIndex + 1) : prompt
}

function unwrapBoundImageExpressions(prompt: string): string {
  const bound = scanBoundAssetExpressions(prompt)
  if (bound.length === 0) return prompt
  let result = ''
  let cursor = 0
  for (const expr of bound) {
    if (expr.exprStart < cursor) continue
    const prefix = prompt.slice(expr.exprStart, expr.nameStart - 1)
    if (!/^图(?:片)?\d+$/u.test(prefix)) continue
    result += prompt.slice(cursor, expr.exprStart) + prompt.slice(expr.nameStart, expr.nameEnd)
    cursor = expr.exprEnd
  }
  return result + prompt.slice(cursor)
}

function stripBareMentionSigils(prompt: string): string {
  return prompt.replace(/(?<![A-Za-z0-9._%+-])@(?=[\p{L}\p{N}_])/gu, '')
}

function compileLooseMentionPrompt(
  prompt: string,
  references: readonly SeedanceMentionReference[],
  preserveUnresolved = false,
): SeedanceMentionCompileResult {
  const withoutDeclarations = stripLeadingMediaDeclarations(prompt || '')
  const unwrapped = unwrapBoundImageExpressions(withoutDeclarations)
  const resolvedPositional = resolvePositionalImageMentions(unwrapped, references, 'literal').prompt
  const compiled = compileSeedanceMentionPrompt(resolvedPositional, references, {
    mediaReferences: false,
    referenceSyntax: 'seedance',
  })
  return {
    prompt: stripBareMentionSigils(compiled.prompt),
    unresolved: preserveUnresolved ? compiled.unresolved : [],
  }
}

/**
 * Shared compiler for ALL video workflow submissions & previews (Seedance, Wan 3.0, Kling, etc.).
 * - `referenceSyntax: 'wan'`: skips declaration headers and `图N（...）` rewriting, strips legacy declarations /
 *   bound `图N（...）` wrappers and bare `@` sigils while preserving natural prose and reporting `unresolved: []`.
 * - `mediaReferences: true` (Seedance/Kling): emits full `图1（@图片1）...` header & body bindings for every submitted asset.
 * - `mediaReferences: false`: strips media declarations, bound `图N（...）` wrappers, and dangling `@` tokens
 *   for single-image (`image`) and first/last-frame (`firstlastframe`) modes.
 */
export function compileWorkflowVideoPrompt(
  prompt: string,
  references: readonly SeedanceMentionReference[],
  options: { mediaReferences: boolean; referenceSyntax?: VideoPromptReferenceSyntax },
): SeedanceMentionCompileResult {
  if (options.referenceSyntax === 'wan') {
    return compileLooseMentionPrompt(prompt, references, false)
  }
  if (options.mediaReferences) {
    return compileSeedanceMentionPrompt(prompt, references, {
      mediaReferences: true,
      ...(options.referenceSyntax ? { referenceSyntax: options.referenceSyntax } : {}),
    })
  }
  return compileLooseMentionPrompt(prompt, references, true)
}
