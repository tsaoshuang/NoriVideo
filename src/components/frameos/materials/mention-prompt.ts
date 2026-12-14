import { scanPromptMentions } from '@/lib/prompt-mentions'

export interface MentionPromptName {
  name: string
}

export type MentionPromptPartState = 'bound' | 'unbound' | 'unknown'

export interface MentionPromptPart {
  text: string
  mention: boolean
  state?: MentionPromptPartState
}

export interface ActivePromptMention {
  query: string
  start: number
}

/** Characters that terminate the @query token in both detection and editing. */
const MENTION_TOKEN_BREAK = /[@\s，。；：,\n]/u
const MENTION_QUERY_PATTERN = /@([^@\s，。；：,\n]*)$/u
const MENTION_SEPARATOR_START = /^[\s，。！？；：,.!?;:)\]}]/u

function clampIndex(value: number, length: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(length, Math.trunc(value))) : length
}

function normalizedMentionName(rawName: string): string {
  return rawName.trim().replace(/^@+/, '')
}

export function findActiveMention(value: string, cursor: number): ActivePromptMention | null {
  const safeCursor = clampIndex(cursor, value.length)
  const before = value.slice(0, safeCursor)
  const match = before.match(MENTION_QUERY_PATTERN)
  if (!match || match.index === undefined) return null
  return { query: match[1], start: match.index }
}

/**
 * End (exclusive) of the @token that starts at `start`. The character class is
 * deliberately identical to findActiveMention: a token never crosses spaces,
 * newlines, another @ or common Chinese/ASCII separators.
 */
function mentionTokenEnd(value: string, start: number): number {
  let index = start
  while (index < value.length && !MENTION_TOKEN_BREAK.test(value[index])) index += 1
  return index
}

/**
 * Full extent of the @token starting at `start`, independent of the caret.
 * Session validation uses this so a caret parked mid-token never invalidates
 * an otherwise intact query.
 */
export function promptMentionTokenEnd(value: string, start: number): number {
  return mentionTokenEnd(value, start + 1)
}

/** True when every character of `value` appears in `target` in order. */
function isSubsequence(value: string, target: string): boolean {
  const chars = Array.from(value)
  let index = 0
  for (const char of target) {
    if (index < chars.length && chars[index] === char) index += 1
    if (index === chars.length) return true
  }
  return index === chars.length
}

function knownPromptAssetNames(assets: readonly MentionPromptName[]): Set<string> {
  const names = new Set<string>()
  for (const asset of assets) {
    const name = normalizedMentionName(asset.name)
    if (name) names.add(name.toLocaleLowerCase())
  }
  return names
}

/**
 * Replaces the live @mention token with the chosen asset. This always runs
 * against the textarea's current value and selection, so deleting text,
 * undoing/redoing, or an in-flight IME composition can never make the picker
 * insert at a stale index.
 *
 * The replacement range extends past the caret when the caret sits inside a
 * token that already spells a known asset (or the beginning of the chosen
 * asset). Without that, deleting a character inside “@张三丰”, retyping it and
 * choosing 张三丰 used to leave a duplicated trailing “丰”.
 */
export function replacePromptMention(
  value: string,
  mention: ActivePromptMention | null,
  selectionStart: number,
  selectionEnd: number,
  rawName: string,
  assets: readonly MentionPromptName[] = [],
): { value: string; cursor: number } | null {
  const name = normalizedMentionName(rawName)
  if (!mention || !name) return null
  const start = clampIndex(mention.start, value.length)
  if (value[start] !== '@') return null
  const caret = clampIndex(selectionStart, value.length)
  let end = Math.max(caret, clampIndex(selectionEnd, value.length))

  const tokenStart = start + 1
  const tokenEnd = mentionTokenEnd(value, tokenStart)
  const tokenName = value.slice(tokenStart, tokenEnd)
  const tokenLower = tokenName.toLocaleLowerCase()
  const nameLower = name.toLocaleLowerCase()
  if (tokenName) {
    if (knownPromptAssetNames(assets).has(tokenLower)) {
      // A complete, already-bound mention is replaced as one unit even when the
      // caret was moved into the middle before choosing another asset.
      end = Math.max(end, tokenEnd)
    } else if (tokenLower.startsWith(nameLower)) {
      end = Math.max(end, tokenStart + name.length)
    } else if (caret > tokenStart && caret < tokenEnd && tokenLower.length >= 2 && isSubsequence(tokenLower, nameLower)) {
      // The caret sits inside a partially edited token, e.g. deleting “三”
      // from “@张三丰” leaves “@张丰” with the caret after “张”. Absorb the
      // rest of the token only when it can still be read as a partial spelling
      // of the chosen name, so ordinary trailing text such as “@张三你好”
      // (not a subsequence of “张三”) is never deleted.
      end = Math.max(end, tokenEnd)
    }
  }
  end = Math.min(value.length, Math.max(start, end))

  const suffix = value.slice(end)
  const separator = MENTION_SEPARATOR_START.test(suffix) ? '' : ' '
  const inserted = `@${name}${separator}`
  return {
    value: `${value.slice(0, start)}${inserted}${suffix}`,
    cursor: start + inserted.length,
  }
}

/** Replaces only the active @query and leaves all surrounding prompt text intact. */
export function insertPromptMention(
  value: string,
  mention: ActivePromptMention,
  cursor: number,
  rawName: string,
): { value: string; cursor: number } {
  return replacePromptMention(value, mention, cursor, cursor, rawName) ?? { value, cursor }
}

export interface PromptInsertionRecord {
  before: string
  after: string
  cursorBefore: number
  cursorAfter: number
}

/**
 * Undo/redo for values React inserts programmatically (mention selection and
 * paste). Native undo in a controlled textarea cannot replay those mutations,
 * so the editor keeps one explicit record. A user edit invalidates it.
 */
export function undoPromptInsertion(
  currentValue: string,
  record: PromptInsertionRecord | null,
): { value: string; cursor: number } | null {
  if (!record || currentValue !== record.after) return null
  return { value: record.before, cursor: record.cursorBefore }
}

export function redoPromptInsertion(
  currentValue: string,
  record: PromptInsertionRecord | null,
): { value: string; cursor: number } | null {
  if (!record || currentValue !== record.before) return null
  return { value: record.after, cursor: record.cursorAfter }
}

/** True while an IME owns the keyboard; mention shortcuts must not run then. */
export function isPromptCompositionKey(event: {
  keyCode?: number
  nativeEvent?: { isComposing?: boolean; keyCode?: number }
}): boolean {
  return event.nativeEvent?.isComposing === true
    || event.nativeEvent?.keyCode === 229
    || event.keyCode === 229
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export interface MentionPromptHighlightOptions {
  /** Lower-cased names already bound as generation references. */
  boundNames?: ReadonlySet<string>
  /** Also mark @tokens that match no asset, so they can be fixed before submit. */
  flagUnknown?: boolean
  /** Highlight every @asset mention token (known names + fallback @tokens) in uniform asset styling. */
  highlightAllMentions?: boolean
  /** Extra known asset names or aliases (e.g., shot.referencedAssetNames) matched longest-first. */
  extraNames?: readonly string[]
}

const FALLBACK_MENTION_STOP = /[、！？,.!?;:（）()【】\[\]「」『』“”""''《》|｜]/u

function splitPromptMentionPartsWithState(
  value: string,
  assets: readonly MentionPromptName[],
  options: MentionPromptHighlightOptions,
): MentionPromptPart[] {
  const parts: MentionPromptPart[] = []
  let cursor = 0
  const allNames = [
    ...assets.map((asset) => asset.name),
    ...(options.extraNames || []),
  ]
  for (const match of scanPromptMentions(value, allNames)) {
    if (match.name === null && !options.flagUnknown && !options.highlightAllMentions) continue
    let end = match.end
    if (match.name === null && options.highlightAllMentions) {
      let bodyEnd = match.start + 1
      while (bodyEnd < end && !FALLBACK_MENTION_STOP.test(value[bodyEnd])) bodyEnd += 1
      end = bodyEnd
      if (end <= match.start + 1) continue
    }
    if (match.start > cursor) parts.push({ text: value.slice(cursor, match.start), mention: false })
    const state: MentionPromptPartState | undefined = options.boundNames
      ? (match.name === null
          ? 'unknown'
          : options.boundNames.has(match.name.toLocaleLowerCase()) ? 'bound' : 'unbound')
      : undefined
    parts.push({ text: value.slice(match.start, end), mention: true, ...(state ? { state } : {}) })
    cursor = end
  }
  if (cursor < value.length) parts.push({ text: value.slice(cursor), mention: false })
  return parts.length > 0 ? parts : [{ text: value, mention: false }]
}

/** Splits the prompt without changing its text so bound @asset names can be styled. */
export function splitPromptMentionParts(
  value: string,
  assets: readonly MentionPromptName[],
  options?: MentionPromptHighlightOptions,
): MentionPromptPart[] {
  if (!value) return []
  if (options) return splitPromptMentionPartsWithState(value, assets, options)

  const names = Array.from(new Set(
    assets
      .map((asset) => asset.name.trim().replace(/^@+/, ''))
      .filter(Boolean),
  )).sort((left, right) => right.length - left.length)
  if (names.length === 0) return [{ text: value, mention: false }]

  const pattern = new RegExp(`@(?:${names.map(escapeRegExp).join('|')})`, 'giu')
  const parts: MentionPromptPart[] = []
  let cursor = 0

  for (const match of value.matchAll(pattern)) {
    const index = match.index ?? 0
    if (index > cursor) parts.push({ text: value.slice(cursor, index), mention: false })
    parts.push({ text: match[0], mention: true })
    cursor = index + match[0].length
  }
  if (cursor < value.length) parts.push({ text: value.slice(cursor), mention: false })

  return parts.length > 0 ? parts : [{ text: value, mention: false }]
}
