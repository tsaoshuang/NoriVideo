import type { OriginalScriptArtifact, OriginalScriptBeat } from './types'

const PSEUDO_LOCATION_RE =
  /^(?:段落|片段|部分|小节|镜头|节拍|分镜|场次|场景|幕|场|镜|part|section|act|chapter|scene|shot|beat)\s*[0-9一二三四五六七八九十百千零两]*$/i

const GENERIC_FALLBACK_LOCATION_RE = /^(?:未知|未命名|待定|主场景|整片内容)$/i

function cleanStr(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

export function isPseudoLocationLabel(value: string | null | undefined): boolean {
  const trimmed = cleanStr(value)
  if (!trimmed) return true
  return PSEUDO_LOCATION_RE.test(trimmed) || GENERIC_FALLBACK_LOCATION_RE.test(trimmed)
}

/**
 * Infers a real physical location name from a `sceneHeading` string,
 * stripping prefixes (`第一场`, `场景 1`, `INT./EXT.`, timecodes, time-of-day)
 * and rejecting pseudo labels such as `段落 1` or `场景 2`.
 */
export function inferLocationFromSceneHeading(heading: string): string {
  const cleaned = heading
    .replace(/^#+\s*/, '')
    .replace(/^[【[]\s*/, '')
    .replace(/\s*[】\]]$/, '')
    .trim()
  if (!cleaned) return ''

  const parts = cleaned.split(/[｜|]/).map((p) => p.trim()).filter(Boolean)
  const stripPrefix = (s: string) =>
    s
      .replace(
        /^(?:第\s*[0-9一二三四五六七八九十百千零两]+\s*[场幕镜集段拍]|场景\s*[0-9一二三四五六七八九十百千零两]+|场次\s*[0-9一二三四五六七八九十百千零两]+|场\s*[0-9一二三四五六七八九十百千零两]+|Scene\s*\d+|Act\s*\d+|Part\s*\d+|Shot\s*\d+|S\d+)\s*[:：·•\-—.\s]*/i,
        '',
      )
      .replace(/^.*?[（(]\s*\d{1,2}:\d{2}(?::\d{2})?\s*[-–—~至]\s*\d{1,2}:\d{2}(?::\d{2})?\s*[）)]\s*/, '')
      .replace(/^\d{1,2}:\d{2}(?::\d{2})?\s*[-–—~至]\s*\d{1,2}:\d{2}(?::\d{2})?\s*[·•\-—\s]*/, '')
      .replace(
        /^(?:INT\.?\s*\/\s*EXT\.?|EXT\.?\s*\/\s*INT\.?|INT\.?|EXT\.?|内景|外景|内|外|夜晚|白天|清晨|黄昏|傍晚|深夜|凌晨|日|夜|晨|昏)\s*[:：·•\-—.\s]*/i,
        '',
      )
      .replace(
        /\s*[·•\-—\s]*(?:夜晚|白天|清晨|黄昏|傍晚|深夜|凌晨|正午|午后|日|夜|晨|昏|DAY|NIGHT|MORNING|EVENING|DUSK|DAWN)$/i,
        '',
      )
      .trim()

  const left = stripPrefix(parts[0] || cleaned)
  if (left && !isPseudoLocationLabel(left)) return left
  for (const part of parts.slice(1)) {
    const right = stripPrefix(part)
    if (right && !isPseudoLocationLabel(right)) return right
  }
  return ''
}

/**
 * Ensures every beat carries a valid physical `location` (inferring from `sceneHeading`
 * or inheriting the previous valid location) and upgrades pseudo `sceneHeading` values
 * like `场景 1` / `段落 1` when a real location is known.
 */
export function fillMissingBeatLocations(artifact: OriginalScriptArtifact): OriginalScriptArtifact {
  const firstExplicitLoc = artifact.locations.find((loc) => !isPseudoLocationLabel(loc.name))?.name || ''
  let lastLocation = firstExplicitLoc

  const beats: OriginalScriptBeat[] = artifact.beats.map((beat) => {
    const existing = cleanStr(beat.location)
    const hasRealExisting = Boolean(existing && !isPseudoLocationLabel(existing))
    const inferredFromHeading = inferLocationFromSceneHeading(cleanStr(beat.sceneHeading))
    const resolvedLocation = hasRealExisting
      ? existing
      : inferredFromHeading || lastLocation || '主场景'

    if (!isPseudoLocationLabel(resolvedLocation)) {
      lastLocation = resolvedLocation
    }

    const rawHeading = cleanStr(beat.sceneHeading)
    const sceneHeading =
      rawHeading && !isPseudoLocationLabel(rawHeading)
        ? rawHeading
        : resolvedLocation

    return {
      ...beat,
      location: resolvedLocation,
      sceneHeading,
    }
  })

  const locations =
    artifact.locations.length > 0
      ? artifact.locations
      : Array.from(
          new Set(
            beats
              .map((b) => cleanStr(b.location))
              .filter((loc) => Boolean(loc) && !isPseudoLocationLabel(loc)),
          ),
        ).map((name) => ({
          name,
          description: `场景「${name}」`,
        }))

  return { ...artifact, beats, locations }
}
