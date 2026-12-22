import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ApiError } from '@/lib/api-errors'
import { getAccountActorContext, withTaskQuotaContext } from '@/lib/account/request-context'
import { BillingOperationError, InsufficientBalanceError } from '@/lib/billing/errors'
import { withTextBilling } from '@/lib/billing/service'
import * as openluxVideo from '@/lib/providers/openlux/video-understanding'
import type {
  UnderstandLocalVideoFileWithGeminiInput,
  UnderstandStorageVideoWithGeminiInput,
} from '@/lib/providers/openlux/video-understanding'
import { downloadObjectToFile } from '@/lib/storage'
import * as arkVideo from '@/lib/volcengine/video-understanding'
import type {
  UnderstandLocalVideoFileWithSkillInput,
  UnderstandStorageVideoWithSkillInput,
  UnderstandStorageVideoWithSkillResult,
  VideoUnderstandingSamplingPreset,
} from '@/lib/volcengine/video-understanding'
import {
  detectSmartBoundaryTimes,
  LONG_VIDEO_THRESHOLD_SEC,
  MAX_LONG_VIDEO_DURATION_SEC,
  planVideoSegments,
  probeLocalVideoMetadata,
  SEGMENT_OVERLAP_SEC,
  sliceAndCompressSegmentToFile,
  type LocalVideoMetadata,
  type VideoSegmentPlan,
} from './long-video-slicer'
import {
  buildAsrPromptBlock,
  extractAndTranscribeAudio,
  sliceAsrTranscriptForWindow,
  type AsrTranscriptArtifact,
} from './audio-asr'
import {
  fillMissingBeatLocations,
  inferLocationFromSceneHeading,
  isPseudoLocationLabel,
} from './s1-script-common'
import {
  formatBeatDialogueForScript,
  normalizeScriptDialogueLines,
  syncBeatDialogueFields,
  truncateRawAnalysisText,
  type LongVideoAnalysisCheckpoint,
  type LongVideoProgressSummary,
  type LongVideoSegmentCheckpoint,
  type OriginalScriptArtifact,
  type OriginalScriptBeat,
  type OriginalScriptChapter,
  type ScriptDialogueLine,
  type VideoUnderstandingModelId,
} from './types'

export const LONG_VIDEO_SEGMENT_CONCURRENCY = 3

export interface LongVideoMergeLlmInput {
  systemPrompt: string
  userPrompt: string
  maxTokens?: number
}

export interface LongVideoMergeLlmResult {
  json: Record<string, unknown>
  modelKey: string
  usage?: { inputTokens: number; outputTokens: number }
}

export interface LongVideoPipelineDependencies {
  downloadObjectToFile?: typeof downloadObjectToFile
  probeLocalVideoMetadata?: typeof probeLocalVideoMetadata
  detectSmartBoundaryTimes?: typeof detectSmartBoundaryTimes
  sliceAndCompressSegmentToFile?: typeof sliceAndCompressSegmentToFile
  transcribeAudio?: typeof extractAndTranscribeAudio
  analyzeSinglePassWithGemini?: (input: UnderstandStorageVideoWithGeminiInput) => Promise<UnderstandStorageVideoWithSkillResult>
  analyzeSinglePassWithDoubao?: (input: UnderstandStorageVideoWithSkillInput) => Promise<UnderstandStorageVideoWithSkillResult>
  analyzeSegmentWithGemini?: (input: UnderstandLocalVideoFileWithGeminiInput) => Promise<UnderstandStorageVideoWithSkillResult>
  analyzeSegmentWithDoubao?: (input: UnderstandLocalVideoFileWithSkillInput) => Promise<UnderstandStorageVideoWithSkillResult>
}

export interface AnalyzeStorageVideoForStage1Params {
  storageKey: string
  fileName?: string
  itemTitle: string
  workspaceOwnerId: string
  actorId?: string
  projectId: string
  videoEngine: VideoUnderstandingModelId
  systemPrompt: string
  userPrompt: string
  samplingPreset?: VideoUnderstandingSamplingPreset
  detectSceneCuts?: boolean
  knownDurationSec?: number | null
  existingCheckpoint?: LongVideoAnalysisCheckpoint | null
  onCheckpointUpdate?: (
    checkpoint: LongVideoAnalysisCheckpoint,
    progress: LongVideoProgressSummary,
  ) => Promise<void>
  onProgressUpdate?: (progress: LongVideoProgressSummary) => Promise<void>
  onUsage?: (entry: { modelKey: string; inputTokens: number; outputTokens: number }) => void
  onChargedCost?: (chargedCostCny: number) => void
  callMergeLlmJson: (input: LongVideoMergeLlmInput) => Promise<LongVideoMergeLlmResult>
  signal?: AbortSignal
  deps?: LongVideoPipelineDependencies
  /** Set true to skip wallet billing; set false to force billing even with custom deps mocks. */
  skipBilling?: boolean
}

export type AnalyzeStorageVideoForStage1Result =
  | {
      mode: 'single_pass'
      rawResult: UnderstandStorageVideoWithSkillResult
      durationSec: number
    }
  | {
      mode: 'segmented'
      artifact: OriginalScriptArtifact
      modelKey: string
      usage: { inputTokens: number; outputTokens: number }
      durationSec: number
    }

function cleanText(value: unknown, fallback = ''): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return trimmed || fallback
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

export function formatGlobalTimecode(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
  const hrs = Math.floor(safe / 3600)
  const mins = Math.floor((safe % 3600) / 60)
  const secs = safe % 60
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export function formatTimecodeRange(startSec: number, endSec: number): string {
  return `${formatGlobalTimecode(startSec)} - ${formatGlobalTimecode(Math.max(startSec, endSec))}`
}

export function parseFlexibleTimecodeSec(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return round2(raw)
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/^\d+(?:\.\d+)?s?$/i.test(trimmed)) {
    const val = Number.parseFloat(trimmed.replace(/s$/i, ''))
    return Number.isFinite(val) && val >= 0 ? round2(val) : null
  }
  const hms = trimmed.match(/^(\d{1,2}):(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/)
  if (hms) {
    const h = Number.parseInt(hms[1], 10)
    const m = Number.parseInt(hms[2], 10)
    const s = Number.parseFloat(hms[3])
    if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) {
      return round2(h * 3600 + m * 60 + s)
    }
  }
  const ms = trimmed.match(/^(\d{1,3}):(\d{1,2}(?:\.\d+)?)$/)
  if (ms) {
    const m = Number.parseInt(ms[1], 10)
    const s = Number.parseFloat(ms[2])
    if (Number.isFinite(m) && Number.isFinite(s)) {
      return round2(m * 60 + s)
    }
  }
  return null
}

function parseTimecodeRangeString(raw: unknown): { startSec: number | null; endSec: number | null } {
  if (typeof raw !== 'string') return { startSec: null, endSec: null }
  const parts = raw.split(/\s*(?:-|–|—|~|至|到)\s*/)
  if (parts.length >= 2) {
    return {
      startSec: parseFlexibleTimecodeSec(parts[0]),
      endSec: parseFlexibleTimecodeSec(parts[1]),
    }
  }
  const single = parseFlexibleTimecodeSec(raw)
  return { startSec: single, endSec: null }
}

/**
 * Offsets beats extracted from a single segment back onto the global video timeline.
 * Automatically detects whether the vision model returned relative (00:00-based) or already-global
 * timestamps so beats are never double-shifted.
 */
export function offsetSegmentBeats(
  rawBeats: readonly unknown[],
  segment: Pick<VideoSegmentPlan, 'segmentIndex' | 'startSec' | 'endSec' | 'durationSec'>,
  totalDurationSec: number,
): OriginalScriptBeat[] {
  const parsedRaw = rawBeats.map((entry, idx) => {
    const obj = asRecord(entry)
    const tcRange = parseTimecodeRangeString(obj.timecode)
    const startSec = parseFlexibleTimecodeSec(obj.startSec ?? obj.start_time) ?? tcRange.startSec
    const endSec = parseFlexibleTimecodeSec(obj.endSec ?? obj.end_time) ?? tcRange.endSec
    return { obj, idx, startSec, endSec }
  })

  // Detect if the LLM already returned global timestamps for a non-first segment.
  const numericStarts = parsedRaw
    .map((item) => item.startSec)
    .filter((v): v is number => v !== null)
  const alreadyGlobal = segment.startSec > 30
    && numericStarts.length > 0
    && numericStarts.every((v) => v >= segment.startSec - 5 && v <= segment.endSec + 10)

  const count = Math.max(1, parsedRaw.length)
  return parsedRaw.map(({ obj, idx, startSec, endSec }) => {
    const fallbackRelStart = (segment.durationSec * idx) / count
    const fallbackRelEnd = (segment.durationSec * (idx + 1)) / count

    const rawGlobalStart = startSec !== null
      ? (alreadyGlobal ? startSec : segment.startSec + startSec)
      : segment.startSec + fallbackRelStart
    const rawGlobalEnd = endSec !== null
      ? (alreadyGlobal ? endSec : segment.startSec + endSec)
      : (startSec !== null ? rawGlobalStart + Math.max(2, segment.durationSec / count) : segment.startSec + fallbackRelEnd)

    const clampedStart = round2(Math.max(segment.startSec, Math.min(totalDurationSec, rawGlobalStart)))
    const clampedEnd = round2(Math.max(clampedStart, Math.min(totalDurationSec, rawGlobalEnd)))

    const rawDialogueLines = obj.dialogueLines ?? obj.lines ?? obj.utterances ?? obj.speeches
    const normalizedLines = normalizeScriptDialogueLines(rawDialogueLines, {
      dialogue: cleanText(obj.dialogue),
      voiceover: cleanText(obj.voiceover),
      speaker: cleanText(obj.speaker),
    }).map((line): ScriptDialogueLine => {
      const shiftedStart = typeof line.startSec === 'number' && Number.isFinite(line.startSec)
        ? round2(Math.max(segment.startSec, Math.min(totalDurationSec, alreadyGlobal ? line.startSec : segment.startSec + line.startSec)))
        : undefined
      const shiftedEnd = typeof line.endSec === 'number' && Number.isFinite(line.endSec)
        ? round2(Math.max(shiftedStart ?? segment.startSec, Math.min(totalDurationSec, alreadyGlobal ? line.endSec : segment.startSec + line.endSec)))
        : undefined
      return {
        ...line,
        ...(shiftedStart !== undefined ? { startSec: shiftedStart } : {}),
        ...(shiftedEnd !== undefined ? { endSec: shiftedEnd } : {}),
      }
    })

    const rawHeading = cleanText(obj.sceneHeading ?? obj.location, `场景 ${idx + 1}`)
    const rawLocation = cleanText(obj.location)
    const resolvedLoc = rawLocation && !isPseudoLocationLabel(rawLocation)
      ? rawLocation
      : inferLocationFromSceneHeading(rawHeading)
    const baseBeat: OriginalScriptBeat = {
      beatIndex: idx + 1,
      startSec: clampedStart,
      endSec: clampedEnd,
      timecode: formatTimecodeRange(clampedStart, clampedEnd),
      ...(resolvedLoc ? { location: resolvedLoc } : {}),
      sceneHeading: rawHeading,
      visualAction: cleanText(obj.visualAction ?? obj.action ?? obj.visual, ''),
      dialogue: cleanText(obj.dialogue, ''),
      ...(cleanText(obj.voiceover) ? { voiceover: cleanText(obj.voiceover) } : {}),
      ...(cleanText(obj.sfxOrMusic ?? obj.sfx) ? { sfxOrMusic: cleanText(obj.sfxOrMusic ?? obj.sfx) } : {}),
      ...(cleanText(obj.hookNote ?? obj.note) ? { hookNote: cleanText(obj.hookNote ?? obj.note) } : {}),
    }
    return normalizedLines.length > 0 ? syncBeatDialogueFields(baseBeat, normalizedLines) : baseBeat
  })
}

function normalizeForSimilarity(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .trim()
}

function bigramJaccard(a: string, b: string): number {
  const na = normalizeForSimilarity(a)
  const nb = normalizeForSimilarity(b)
  if (!na || !nb) return 0
  if (na === nb) return 1
  if (na.length < 2 || nb.length < 2) return na === nb ? 1 : 0
  const setA = new Set<string>()
  for (let i = 0; i < na.length - 1; i += 1) setA.add(na.slice(i, i + 2))
  const setB = new Set<string>()
  for (let i = 0; i < nb.length - 1; i += 1) setB.add(nb.slice(i, i + 2))
  let intersection = 0
  for (const gram of setA) {
    if (setB.has(gram)) intersection += 1
  }
  const union = setA.size + setB.size - intersection
  return union > 0 ? intersection / union : 0
}

function beatSpeechText(beat: OriginalScriptBeat): string {
  if (Array.isArray(beat.dialogueLines) && beat.dialogueLines.length > 0) {
    return beat.dialogueLines.map((line) => `${line.speaker} ${line.text}`).join(' ').trim()
  }
  return [beat.dialogue, beat.voiceover].filter(Boolean).join(' ').trim()
}

function beatRichnessScore(beat: OriginalScriptBeat): number {
  const structuredBonus = Array.isArray(beat.dialogueLines) && beat.dialogueLines.length > 0
    ? beat.dialogueLines.reduce((sum, line) => sum + line.text.length + line.speaker.length + 6, 0)
    : 0
  return (beat.dialogue?.length || 0) * 2
    + (beat.visualAction?.length || 0)
    + (beat.voiceover?.length || 0)
    + (beat.sfxOrMusic?.length || 0)
    + structuredBonus
}

/**
 * Deduplicates beats across 4-second segment overlap seams and renumbers beats globally `1..M`.
 */
export function deduplicateOverlapBeats(
  segments: readonly LongVideoSegmentCheckpoint[],
): { beats: OriginalScriptBeat[]; seamBoundaryBeatIndexes: Set<number> } {
  const sortedSegments = [...segments].sort((a, b) => a.segmentIndex - b.segmentIndex)
  const accepted: Array<{ beat: OriginalScriptBeat; segmentIndex: number }> = []

  for (const seg of sortedSegments) {
    const isFirst = seg.segmentIndex === 0
    const isLast = seg.segmentIndex === sortedSegments[sortedSegments.length - 1]?.segmentIndex

    for (const beat of seg.beats || []) {
      const start = typeof beat.startSec === 'number' && Number.isFinite(beat.startSec) ? beat.startSec : seg.coreStartSec
      const end = typeof beat.endSec === 'number' && Number.isFinite(beat.endSec) ? beat.endSec : start
      const midpoint = (start + end) / 2

      // Drop beats whose midpoint belongs cleanly to an adjacent segment's non-overlap core.
      if (!isFirst && midpoint < seg.coreStartSec - 0.5) continue
      if (!isLast && midpoint > seg.coreEndSec + 0.5) continue

      // Check recent accepted beats from the previous segment within the overlap seam window.
      let replacedIdx = -1
      let skipAsDuplicate = false
      for (let i = accepted.length - 1; i >= Math.max(0, accepted.length - 6); i -= 1) {
        const prev = accepted[i]
        if (prev.segmentIndex === seg.segmentIndex) continue
        const prevStart = typeof prev.beat.startSec === 'number' ? prev.beat.startSec : 0
        const prevEnd = typeof prev.beat.endSec === 'number' ? prev.beat.endSec : prevStart
        const timeDelta = Math.min(
          Math.abs(start - prevStart),
          Math.abs(midpoint - (prevStart + prevEnd) / 2),
        )
        const overlapsInTime = start <= prevEnd + 2.5 && end >= prevStart - 2.5
        if (!overlapsInTime || timeDelta > 6) continue

        const curSpeech = beatSpeechText(beat)
        const prevSpeech = beatSpeechText(prev.beat)
        const simDialogue = curSpeech && prevSpeech
          ? bigramJaccard(curSpeech, prevSpeech)
          : 0
        const simCombined = bigramJaccard(
          `${curSpeech} ${beat.visualAction}`,
          `${prevSpeech} ${prev.beat.visualAction}`,
        )
        if (simDialogue >= 0.5 || simCombined >= 0.42) {
          if (beatRichnessScore(beat) > beatRichnessScore(prev.beat)) {
            replacedIdx = i
          } else {
            skipAsDuplicate = true
          }
          break
        }
      }

      if (skipAsDuplicate) continue
      if (replacedIdx >= 0) {
        accepted[replacedIdx] = { beat, segmentIndex: seg.segmentIndex }
      } else {
        accepted.push({ beat, segmentIndex: seg.segmentIndex })
      }
    }
  }

  accepted.sort((a, b) => {
    const aStart = typeof a.beat.startSec === 'number' ? a.beat.startSec : 0
    const bStart = typeof b.beat.startSec === 'number' ? b.beat.startSec : 0
    if (aStart !== bStart) return aStart - bStart
    return a.segmentIndex - b.segmentIndex
  })

  const seamBoundaryBeatIndexes = new Set<number>()
  const beats: OriginalScriptBeat[] = accepted.map((entry, idx) => {
    const beatIndex = idx + 1
    const prev = accepted[idx - 1]
    const next = accepted[idx + 1]
    if ((prev && prev.segmentIndex !== entry.segmentIndex) || (next && next.segmentIndex !== entry.segmentIndex)) {
      seamBoundaryBeatIndexes.add(beatIndex)
    }
    return {
      ...entry.beat,
      beatIndex,
    }
  })

  return { beats, seamBoundaryBeatIndexes }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Deterministically applies global character alias canonicalization across all beats.
 */
export function applyCharacterAliasMap(
  beats: readonly OriginalScriptBeat[],
  aliasMap: Record<string, string>,
): OriginalScriptBeat[] {
  const entries = Object.entries(aliasMap)
    .map(([alias, canonical]) => [alias.trim(), canonical.trim()] as const)
    .filter(([alias, canonical]) => alias.length >= 2 && canonical.length >= 1 && alias !== canonical)
    .sort((a, b) => b[0].length - a[0].length)

  if (entries.length === 0) return [...beats]

  const replacers = entries.map(([alias, canonical]) => ({
    regex: new RegExp(escapeRegExp(alias), 'g'),
    canonical,
  }))

  const replaceAll = (text: string): string => {
    let out = text
    for (const { regex, canonical } of replacers) {
      out = out.replace(regex, canonical)
    }
    return out
  }

  return beats.map((beat) => {
    const base: OriginalScriptBeat = {
      ...beat,
      sceneHeading: replaceAll(beat.sceneHeading),
      visualAction: replaceAll(beat.visualAction),
      dialogue: replaceAll(beat.dialogue),
      ...(beat.voiceover ? { voiceover: replaceAll(beat.voiceover) } : {}),
    }
    if (Array.isArray(beat.dialogueLines) && beat.dialogueLines.length > 0) {
      const updatedLines = beat.dialogueLines.map((line) => ({
        ...line,
        speaker: replaceAll(line.speaker),
        text: replaceAll(line.text),
      }))
      return syncBeatDialogueFields(base, updatedLines)
    }
    return base
  })
}

function formatChapteredFullScriptText(
  title: string,
  beats: readonly OriginalScriptBeat[],
  chapters: readonly OriginalScriptChapter[],
): string {
  const lines: string[] = [`# ${title}`]
  if (chapters.length > 0) {
    for (const ch of chapters) {
      lines.push(`\n## 第${ch.chapterIndex}章 · ${ch.title}（${ch.timecode}）`)
      if (ch.summary) lines.push(`章节概要：${ch.summary}`)
      const chapterBeats = beats.filter(
        (b) => b.beatIndex >= ch.beatStartIndex && b.beatIndex <= ch.beatEndIndex,
      )
      for (const beat of chapterBeats) {
        const tc = beat.timecode ? ` · ${beat.timecode}` : ''
        lines.push(`\n【拍${beat.beatIndex}${tc} · ${beat.sceneHeading}】`)
        if (beat.visualAction) lines.push(`画面：${beat.visualAction}`)
        lines.push(...formatBeatDialogueForScript(beat))
        if (beat.sfxOrMusic) lines.push(`声音：${beat.sfxOrMusic}`)
      }
    }
    return lines.join('\n').trim()
  }

  for (const beat of beats) {
    const tc = beat.timecode ? ` · ${beat.timecode}` : ''
    lines.push(`\n【拍${beat.beatIndex}${tc} · ${beat.sceneHeading}】`)
    if (beat.visualAction) lines.push(`画面：${beat.visualAction}`)
    lines.push(...formatBeatDialogueForScript(beat))
    if (beat.sfxOrMusic) lines.push(`声音：${beat.sfxOrMusic}`)
  }
  return lines.join('\n').trim()
}

function normalizeEntitiesFromSegment(
  raw: Record<string, unknown>,
): Pick<LongVideoSegmentCheckpoint, 'title' | 'summary' | 'genre' | 'hookAnalysis' | 'characters' | 'locations' | 'props'> {
  const characters = (Array.isArray(raw.characters) ? raw.characters : [])
    .map((entry) => {
      const obj = asRecord(entry)
      const name = cleanText(obj.name)
      if (!name) return null
      return {
        name,
        role: cleanText(obj.role, '角色'),
        traits: cleanText(obj.traits ?? obj.persona, ''),
        ...(cleanText(obj.visualNote ?? obj.appearance) ? { visualNote: cleanText(obj.visualNote ?? obj.appearance) } : {}),
      }
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)

  const locations = (Array.isArray(raw.locations) ? raw.locations : [])
    .map((entry) => {
      const obj = asRecord(entry)
      const name = cleanText(obj.name)
      if (!name) return null
      return {
        name,
        description: cleanText(obj.description, ''),
      }
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)

  const props = (Array.isArray(raw.props) ? raw.props : [])
    .map((entry) => {
      const obj = asRecord(entry)
      const name = cleanText(obj.name)
      if (!name) return null
      return {
        name,
        description: cleanText(obj.description, ''),
      }
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)

  return {
    ...(cleanText(raw.title) ? { title: cleanText(raw.title) } : {}),
    ...(cleanText(raw.summary) ? { summary: cleanText(raw.summary) } : {}),
    ...(cleanText(raw.genre) ? { genre: cleanText(raw.genre) } : {}),
    ...(cleanText(raw.hookAnalysis) ? { hookAnalysis: cleanText(raw.hookAnalysis) } : {}),
    characters,
    locations,
    props,
  }
}

function buildFallbackChapters(
  segments: readonly LongVideoSegmentCheckpoint[],
  beats: readonly OriginalScriptBeat[],
  totalDurationSec: number,
): OriginalScriptChapter[] {
  if (beats.length === 0) return []
  const sortedSegments = [...segments].sort((a, b) => a.segmentIndex - b.segmentIndex)
  const chapters: OriginalScriptChapter[] = []
  let nextBeatStart = 1

  for (let i = 0; i < sortedSegments.length; i += 1) {
    const seg = sortedSegments[i]
    const isLast = i === sortedSegments.length - 1
    const matching = beats.filter((b) => {
      if (b.beatIndex < nextBeatStart) return false
      if (isLast) return true
      const start = typeof b.startSec === 'number' ? b.startSec : seg.coreStartSec
      return start < seg.coreEndSec
    })
    if (matching.length === 0) continue
    const beatStartIndex = matching[0].beatIndex
    const beatEndIndex = matching[matching.length - 1].beatIndex
    nextBeatStart = beatEndIndex + 1
    const startSec = typeof matching[0].startSec === 'number' ? matching[0].startSec : seg.coreStartSec
    const lastBeat = matching[matching.length - 1]
    const endSec = typeof lastBeat.endSec === 'number'
      ? lastBeat.endSec
      : (isLast ? totalDurationSec : seg.coreEndSec)

    chapters.push({
      chapterIndex: chapters.length + 1,
      title: cleanText(seg.title) || `第 ${chapters.length + 1} 章`,
      startSec: round2(startSec),
      endSec: round2(Math.max(startSec, endSec)),
      timecode: formatTimecodeRange(startSec, endSec),
      summary: cleanText(seg.summary, `${formatTimecodeRange(startSec, endSec)} 剧情段落`),
      beatStartIndex,
      beatEndIndex,
    })
  }

  return chapters
}

function dedupeEntitiesByName<T extends { name: string }>(
  items: readonly T[],
  merge: (existing: T, incoming: T) => T,
): T[] {
  const byKey = new Map<string, T>()
  for (const item of items) {
    const key = item.name.trim().toLowerCase()
    if (!key) continue
    const prev = byKey.get(key)
    byKey.set(key, prev ? merge(prev, item) : item)
  }
  return Array.from(byKey.values())
}

function buildPlanHash(
  storageKey: string,
  videoEngine: VideoUnderstandingModelId,
  plans: readonly VideoSegmentPlan[],
): string {
  const sig = plans.map((p) => `${p.segmentIndex}:${Math.round(p.startSec)}-${Math.round(p.endSec)}`).join('|')
  return createHash('sha256')
    .update(`${storageKey}|${videoEngine}|${sig}`)
    .digest('hex')
    .slice(0, 16)
}

function rebuildPlansFromCheckpoint(
  checkpoint: LongVideoAnalysisCheckpoint,
): VideoSegmentPlan[] | null {
  const entries = Object.values(checkpoint.segments || {})
  if (checkpoint.segmentCount < 2 || entries.length === 0) return null
  // Only reuse saved plans when every planned slot was registered or we have exact contiguous plan metadata.
  // We store every slot's bounds when initializing the checkpoint, or check full count.
  const plans: VideoSegmentPlan[] = []
  for (let idx = 0; idx < checkpoint.segmentCount; idx += 1) {
    const seg = checkpoint.segments[String(idx)]
    if (!seg || typeof seg.startSec !== 'number' || typeof seg.endSec !== 'number') return null
    plans.push({
      segmentIndex: idx,
      totalSegments: checkpoint.segmentCount,
      coreStartSec: seg.coreStartSec,
      coreEndSec: seg.coreEndSec,
      startSec: seg.startSec,
      endSec: seg.endSec,
      durationSec: round2(Math.max(1, seg.endSec - seg.startSec)),
    })
  }
  return plans
}

function buildSegmentUserPrompt(params: {
  baseUserPrompt: string
  segment: VideoSegmentPlan
  totalDurationSec: number
}): string {
  const segNum = params.segment.segmentIndex + 1
  const total = params.segment.totalSegments
  const globalRange = formatTimecodeRange(params.segment.startSec, params.segment.endSec)
  const totalTc = formatGlobalTimecode(params.totalDurationSec)
  return [
    params.baseUserPrompt,
    '',
    `【超长视频分段解析上下文】`,
    `- 当前片段：整片第 ${segNum}/${total} 段（整片总时长 ${totalTc}，本段对应原片全局时间区间 ${globalRange}，本段自身时长 ${params.segment.durationSec.toFixed(1)} 秒）。`,
    `- 时间码要求：请输出**本段相对时间码**（从 00:00 到 ${formatGlobalTimecode(params.segment.durationSec)}），系统会自动回填全局偏移量。`,
    `- 完整性要求：请完整拆解本段内的所有剧情节拍、结构化台词数组 dialogueLines（明确每句的 speaker 说话人、delivery 发声方式 dialogue/offscreen/voiceover/inner_monologue/group、span 跨镜衔接与逐字 text）、人物外观特征、场景与关键道具，保持命名直观稳定，方便后续全局角色对齐。`,
  ].join('\n')
}

async function runGlobalMergeWithTextLlm(params: {
  itemTitle: string
  durationSec: number
  videoEngine: VideoUnderstandingModelId
  segments: readonly LongVideoSegmentCheckpoint[]
  beats: OriginalScriptBeat[]
  seamBoundaryBeatIndexes: Set<number>
  callMergeLlmJson: (input: LongVideoMergeLlmInput) => Promise<LongVideoMergeLlmResult>
}): Promise<{
  title: string
  summary: string
  genre?: string
  hookAnalysis?: string
  characters: OriginalScriptArtifact['characters']
  locations: OriginalScriptArtifact['locations']
  props: OriginalScriptArtifact['props']
  beats: OriginalScriptBeat[]
  chapters: OriginalScriptChapter[]
  characterAliases: Record<string, string>
  mergeModelKey: string | null
  usage?: { inputTokens: number; outputTokens: number }
}> {
  const sortedSegments = [...params.segments].sort((a, b) => a.segmentIndex - b.segmentIndex)

  const rawCharacters = dedupeEntitiesByName(
    sortedSegments.flatMap((s) => s.characters || []),
    (a, b) => ({
      name: a.name,
      role: a.role.length >= b.role.length ? a.role : b.role,
      traits: a.traits.length >= b.traits.length ? a.traits : b.traits,
      ...(a.visualNote || b.visualNote
        ? { visualNote: (a.visualNote?.length || 0) >= (b.visualNote?.length || 0) ? a.visualNote : b.visualNote }
        : {}),
    }),
  )
  const rawLocations = dedupeEntitiesByName(
    sortedSegments.flatMap((s) => s.locations || []),
    (a, b) => ({
      name: a.name,
      description: a.description.length >= b.description.length ? a.description : b.description,
    }),
  )
  const rawProps = dedupeEntitiesByName(
    sortedSegments.flatMap((s) => s.props || []),
    (a, b) => ({
      name: a.name,
      description: a.description.length >= b.description.length ? a.description : b.description,
    }),
  )

  const segmentSummaries = sortedSegments.map((seg) => ({
    segment: seg.segmentIndex + 1,
    timecode: formatTimecodeRange(seg.coreStartSec, seg.coreEndSec),
    title: seg.title || '',
    summary: seg.summary || '',
    characters: (seg.characters || []).map((c) => c.name),
  }))

  const seamExcerpt = params.beats
    .filter((b) => params.seamBoundaryBeatIndexes.has(b.beatIndex))
    .slice(0, 60)
    .map((b) => ({
      beatIndex: b.beatIndex,
      timecode: b.timecode,
      sceneHeading: b.sceneHeading,
      dialogue: b.dialogue.slice(0, 120),
      ...(b.dialogueLines && b.dialogueLines.length > 0
        ? {
            dialogueLines: b.dialogueLines.map((line) => ({
              speaker: line.speaker,
              delivery: line.delivery,
              text: line.text.slice(0, 80),
              ...(line.span && line.span !== 'single' ? { span: line.span } : {}),
            })),
          }
        : {}),
      visualAction: b.visualAction.slice(0, 120),
    }))

  const beatTimelineOutline = params.beats.slice(0, 400).map((b) => (
    `#${b.beatIndex} [${b.timecode || ''}] ${b.sceneHeading}: ${(beatSpeechText(b) || b.visualAction).slice(0, 80)}`
  ))

  const mergeSystemPrompt = [
    '你是一位资深影视剪辑统筹与剧本总编。你收到了一部超长视频（由多个 5 分钟分段分别解析后拼接而成）的汇总素材。',
    '请完成 4 项全局归并工作，并严格输出单个 JSON 对象（不要输出 markdown 解释）：',
    '1. 角色对齐（characterAliases）：识别不同分段里指向同一人物的不同称呼（如「白衣男子」「男主」「陆沉」），统一映射到最明确的标准角色名。仅在确定是同一人时建立映射。',
    '2. 实体归并：输出去重统一后的全局 characters、locations、props（保留最完整的人物外观/性格/场景描述）。',
    '3. 接缝去重（duplicateBeatIndexes）：仅检查给定的分段接缝节拍（seamExcerpts），如果因 4 秒重叠导致两条节拍描述了完全相同的同一句话/同一动作，返回应剔除的较冗余那条的 beatIndex；不确定则不要删除。',
    '4. 逻辑分章（chapters）：按剧情起承转合将全部节拍划分为清晰的章节（通常 3–12 章，严格覆盖 beatIndex 1 到最后一个节拍，连续不重叠），每章给出简洁标题和剧情摘要，便于下游按章或整剧洗稿。',
    '输出 JSON Schema：',
    '{ "title": string, "summary": string, "genre": string, "hookAnalysis": string, "characterAliases": { "<别名>": "<标准名>" }, "characters": [{ "name": string, "role": string, "traits": string, "visualNote"?: string }], "locations": [{ "name": string, "description": string }], "props": [{ "name": string, "description": string }], "duplicateBeatIndexes": number[], "chapters": [{ "chapterIndex": number, "title": string, "beatStartIndex": number, "beatEndIndex": number, "summary": string }] }',
  ].join('\n')

  const mergeUserPrompt = JSON.stringify({
    itemTitle: params.itemTitle,
    totalDurationSec: params.durationSec,
    totalDurationTimecode: formatGlobalTimecode(params.durationSec),
    totalBeats: params.beats.length,
    segmentSummaries,
    rawCharacters,
    rawLocations,
    rawProps,
    seamExcerpts: seamExcerpt,
    beatTimelineOutline,
  }, null, 2)

  let mergedJson: Record<string, unknown> | null = null
  let mergeModelKey: string | null = null
  let mergeUsage: { inputTokens: number; outputTokens: number } | undefined

  try {
    const mergeRes = await params.callMergeLlmJson({
      systemPrompt: mergeSystemPrompt,
      userPrompt: mergeUserPrompt,
      maxTokens: 8000,
    })
    mergedJson = mergeRes.json
    mergeModelKey = mergeRes.modelKey
    mergeUsage = mergeRes.usage
  } catch {
    // Graceful fallback: never discard completed video segments if the merge LLM temporarily fails.
    mergedJson = null
  }

  const rawAliasObj = asRecord(mergedJson?.characterAliases)
  const characterAliases: Record<string, string> = {}
  for (const [alias, canonical] of Object.entries(rawAliasObj)) {
    const a = cleanText(alias)
    const c = cleanText(canonical)
    if (a.length >= 2 && c.length >= 1 && a !== c) {
      characterAliases[a] = c
    }
  }

  // Only allow duplicateBeatIndexes inside actual segment seams so middle content is strictly protected.
  const toDrop = new Set<number>()
  if (Array.isArray(mergedJson?.duplicateBeatIndexes)) {
    for (const rawIdx of mergedJson.duplicateBeatIndexes) {
      const idx = Math.floor(Number(rawIdx))
      if (params.seamBoundaryBeatIndexes.has(idx)) {
        toDrop.add(idx)
      }
    }
  }

  const keptOriginalIndexes: number[] = []
  let finalBeats = params.beats
    .filter((b) => {
      if (toDrop.has(b.beatIndex)) return false
      keptOriginalIndexes.push(b.beatIndex)
      return true
    })
    .map((b, idx) => ({ ...b, beatIndex: idx + 1 }))
  finalBeats = applyCharacterAliasMap(finalBeats, characterAliases)

  const mergedCharacters = Array.isArray(mergedJson?.characters) && mergedJson.characters.length > 0
    ? (mergedJson.characters as unknown[])
        .map((entry, idx) => {
          const obj = asRecord(entry)
          return {
            name: cleanText(obj.name, `角色${idx + 1}`),
            role: cleanText(obj.role, idx === 0 ? '主角' : '角色'),
            traits: cleanText(obj.traits ?? obj.persona, ''),
            ...(cleanText(obj.visualNote ?? obj.appearance) ? { visualNote: cleanText(obj.visualNote ?? obj.appearance) } : {}),
          }
        })
    : rawCharacters.map((c) => ({ ...c, name: characterAliases[c.name] || c.name }))

  const mergedLocations = Array.isArray(mergedJson?.locations) && mergedJson.locations.length > 0
    ? (mergedJson.locations as unknown[]).map((entry, idx) => {
        const obj = asRecord(entry)
        return {
          name: cleanText(obj.name, `场景${idx + 1}`),
          description: cleanText(obj.description, ''),
        }
      })
    : rawLocations

  const mergedProps = Array.isArray(mergedJson?.props) && mergedJson.props.length > 0
    ? (mergedJson.props as unknown[]).map((entry, idx) => {
        const obj = asRecord(entry)
        return {
          name: cleanText(obj.name, `道具${idx + 1}`),
          description: cleanText(obj.description, ''),
        }
      })
    : rawProps

  // Normalize LLM chapters; remap pre-dedup beat indexes into post-dedup coordinates so
  // dropping seam duplicates never shifts chapter boundaries.
  let chapters: OriginalScriptChapter[] = []
  if (Array.isArray(mergedJson?.chapters) && mergedJson.chapters.length > 0 && finalBeats.length > 0) {
    const remapBeatStart = (rawStart: number): number => {
      const found = keptOriginalIndexes.findIndex((origIdx) => origIdx >= rawStart)
      return found >= 0 ? found + 1 : finalBeats.length
    }
    const remapBeatEnd = (rawEnd: number): number => {
      for (let idx = keptOriginalIndexes.length - 1; idx >= 0; idx -= 1) {
        if (keptOriginalIndexes[idx] <= rawEnd) return idx + 1
      }
      return 1
    }
    const rawChapters = mergedJson.chapters
      .map((entry, idx) => {
        const obj = asRecord(entry)
        const rawStart = Math.floor(Number(obj.beatStartIndex ?? obj.startBeatIndex))
        const rawEnd = Math.floor(Number(obj.beatEndIndex ?? obj.endBeatIndex))
        const beatStartIndex = Number.isFinite(rawStart)
          ? Math.max(1, Math.min(finalBeats.length, remapBeatStart(rawStart)))
          : 1
        const beatEndIndex = Number.isFinite(rawEnd)
          ? Math.max(beatStartIndex, Math.min(finalBeats.length, remapBeatEnd(rawEnd)))
          : finalBeats.length
        return {
          idx,
          title: cleanText(obj.title, `第 ${idx + 1} 章`),
          summary: cleanText(obj.summary, ''),
          beatStartIndex,
          beatEndIndex,
        }
      })
      .sort((a, b) => a.beatStartIndex - b.beatStartIndex)

    // Ensure contiguous non-overlapping coverage from beat 1..finalBeats.length
    let cursor = 1
    for (let i = 0; i < rawChapters.length && cursor <= finalBeats.length; i += 1) {
      const ch = rawChapters[i]
      const isLast = i === rawChapters.length - 1
      const startBeat = cursor
      const endBeat = isLast ? finalBeats.length : Math.max(startBeat, Math.min(finalBeats.length, ch.beatEndIndex))
      const firstObj = finalBeats[startBeat - 1]
      const lastObj = finalBeats[endBeat - 1]
      const startSec = typeof firstObj?.startSec === 'number' ? firstObj.startSec : 0
      const endSec = typeof lastObj?.endSec === 'number' ? lastObj.endSec : params.durationSec
      chapters.push({
        chapterIndex: chapters.length + 1,
        title: ch.title,
        startSec: round2(startSec),
        endSec: round2(Math.max(startSec, endSec)),
        timecode: formatTimecodeRange(startSec, endSec),
        summary: ch.summary,
        beatStartIndex: startBeat,
        beatEndIndex: endBeat,
      })
      cursor = endBeat + 1
    }
  }
  if (chapters.length === 0) {
    chapters = buildFallbackChapters(sortedSegments, finalBeats, params.durationSec)
  }

  const firstSegTitle = sortedSegments.find((s) => s.title)?.title
  const firstSegGenre = sortedSegments.find((s) => s.genre)?.genre
  const firstSegHook = sortedSegments.find((s) => s.hookAnalysis)?.hookAnalysis
  const combinedFallbackSummary = sortedSegments
    .map((s) => s.summary)
    .filter(Boolean)
    .slice(0, 4)
    .join('；')

  return {
    title: cleanText(mergedJson?.title) || firstSegTitle || params.itemTitle || '源视频解析剧本',
    summary: cleanText(mergedJson?.summary) || combinedFallbackSummary || `全片共 ${formatGlobalTimecode(params.durationSec)}，${chapters.length} 章、${finalBeats.length} 节拍。`,
    ...(cleanText(mergedJson?.genre) || firstSegGenre ? { genre: cleanText(mergedJson?.genre) || firstSegGenre } : {}),
    ...(cleanText(mergedJson?.hookAnalysis) || firstSegHook ? { hookAnalysis: cleanText(mergedJson?.hookAnalysis) || firstSegHook } : {}),
    characters: dedupeEntitiesByName(mergedCharacters, (a, b) => (a.traits.length >= b.traits.length ? a : b)),
    locations: dedupeEntitiesByName(mergedLocations, (a, b) => (a.description.length >= b.description.length ? a : b)),
    props: dedupeEntitiesByName(mergedProps, (a, b) => (a.description.length >= b.description.length ? a : b)),
    beats: finalBeats,
    chapters,
    characterAliases,
    mergeModelKey,
    usage: mergeUsage,
  }
}

/**
 * Unified Stage 1 video understanding router:
 * 1. Streams storage object directly to `/tmp` (zero full-file Buffer in Node heap).
 * 2. Probes duration via `ffprobe`:
 *    - `<= 5 min` (300s): single-pass analysis (Gemini 3.8 Flash OR Doubao Seed 2.1 Pro), zero regression.
 *    - `> 5 min`: smart boundary slicing (~5min + 4s overlap, 480p/1fps ~4MB/clip) ->
 *      3-way concurrent segmented analysis with per-segment DB checkpointing ->
 *      timecode offset backfill + Text LLM global alignment & chapter merge.
 */
function isBillingAbortError(error: unknown): boolean {
  if (error instanceof InsufficientBalanceError || error instanceof BillingOperationError) {
    return true
  }
  if (error instanceof ApiError && (error.code === 'INSUFFICIENT_BALANCE' || error.code === 'DAILY_LIMIT_EXCEEDED')) {
    return true
  }
  return false
}

export async function analyzeStorageVideoForStage1(
  params: AnalyzeStorageVideoForStage1Params,
): Promise<AnalyzeStorageVideoForStage1Result> {
  const downloadFn = params.deps?.downloadObjectToFile || downloadObjectToFile
  const probeFn = params.deps?.probeLocalVideoMetadata || probeLocalVideoMetadata
  const detectBoundariesFn = params.deps?.detectSmartBoundaryTimes || detectSmartBoundaryTimes
  const sliceFn = params.deps?.sliceAndCompressSegmentToFile || sliceAndCompressSegmentToFile
  const singlePassGeminiFn = params.deps?.analyzeSinglePassWithGemini || ((input: UnderstandStorageVideoWithGeminiInput) => openluxVideo.understandStorageVideoWithGemini(input))
  const singlePassDoubaoFn = params.deps?.analyzeSinglePassWithDoubao || ((input: UnderstandStorageVideoWithSkillInput) => arkVideo.understandStorageVideoWithSkill(input))
  const geminiFn = params.deps?.analyzeSegmentWithGemini || ((input: UnderstandLocalVideoFileWithGeminiInput) => openluxVideo.understandLocalVideoFileWithGemini(input))
  const doubaoFn = params.deps?.analyzeSegmentWithDoubao || ((input: UnderstandLocalVideoFileWithSkillInput) => arkVideo.understandLocalVideoFileWithSkill(input))

  const runBilledVideoCall = async <T>(input: {
    durationSec: number
    action: string
    isCustomDep: boolean
    fn: () => Promise<T>
  }): Promise<T> => {
    const shouldBill = params.skipBilling === false
      ? true
      : (params.skipBilling === true ? false : !input.isCustomDep)
    if (!shouldBill) {
      return await input.fn()
    }
    const billingModel = params.videoEngine === 'gemini-3.8-flash'
      ? 'nori::nori-gemini'
      : 'nori::doubao-seed-2-1-pro'
    const safeDuration = Math.max(10, Number.isFinite(input.durationSec) && input.durationSec > 0 ? input.durationSec : 60)
    const maxInputTokens = Math.max(10_000, Math.ceil(safeDuration * 400))
    const maxOutputTokens = 16_384
    const execute = () => withTextBilling(
      params.workspaceOwnerId,
      billingModel,
      maxInputTokens,
      maxOutputTokens,
      {
        projectId: params.projectId,
        action: input.action,
        billingKey: `wf_vunderstand_${randomUUID()}`,
        metadata: {
          videoEngine: params.videoEngine,
          segmentDurationSec: safeDuration,
        },
        onChargedCost: params.onChargedCost,
      },
      input.fn,
    )
    const activeActorCtx = getAccountActorContext()
    if (!activeActorCtx && params.actorId && params.actorId !== params.workspaceOwnerId) {
      return await withTaskQuotaContext(
        params.workspaceOwnerId,
        { meta: { quotaUserId: params.actorId } },
        execute,
      )
    }
    return await execute()
  }

  const runExistingSinglePass = async (localHint?: { filePath: string; durationSec: number }) => {
    const sharedArgs = {
      storageKey: params.storageKey,
      fileName: params.fileName,
      ...(localHint ? { localFilePath: localHint.filePath, knownDurationSeconds: localHint.durationSec } : {}),
      systemPrompt: params.systemPrompt,
      userPrompt: params.userPrompt,
      samplingPreset: params.samplingPreset || 'standard',
      detectSceneCuts: params.detectSceneCuts !== false,
      signal: params.signal,
    }
    const isGemini = params.videoEngine === 'gemini-3.8-flash'
    const isCustomDep = isGemini
      ? Boolean(params.deps?.analyzeSinglePassWithGemini)
      : Boolean(params.deps?.analyzeSinglePassWithDoubao)
    const estDurationSec = localHint?.durationSec ?? params.knownDurationSec ?? 60
    const rawResult = await runBilledVideoCall({
      durationSec: estDurationSec,
      action: 'workflow_video_understanding_single',
      isCustomDep,
      fn: () => isGemini
        ? singlePassGeminiFn({
            ...sharedArgs,
            userId: params.workspaceOwnerId,
            projectId: params.projectId,
          })
        : singlePassDoubaoFn(sharedArgs),
    })
    return {
      mode: 'single_pass' as const,
      rawResult,
      durationSec: localHint?.durationSec ?? rawResult.durationSeconds ?? 0,
    }
  }

  const workDir = await mkdtemp(path.join(tmpdir(), 'nori-long-video-'))
  try {
    const extMatch = (params.fileName || params.storageKey).toLowerCase().match(/\.([a-z0-9]{2,6})$/)
    const ext = extMatch?.[1] && ['mp4', 'mov', 'webm', 'avi', 'mkv'].includes(extMatch[1])
      ? extMatch[1]
      : 'mp4'
    const sourceFilePath = path.join(workDir, `source.${ext}`)

    const expectedLongVideo = Boolean(
      params.existingCheckpoint
      || (typeof params.knownDurationSec === 'number' && params.knownDurationSec > LONG_VIDEO_THRESHOLD_SEC),
    )
    if (expectedLongVideo) {
      await params.onProgressUpdate?.({
        mode: 'segmented',
        totalSegments: params.existingCheckpoint?.segmentCount || Math.max(2, Math.round((params.knownDurationSec || 600) / 300)),
        completedSegments: params.existingCheckpoint
          ? Object.values(params.existingCheckpoint.segments).filter((s) => s.status === 'completed').length
          : 0,
        failedSegments: 0,
        currentPhase: 'downloading',
        durationSec: params.knownDurationSec || params.existingCheckpoint?.durationSec || 0,
        updatedAt: new Date().toISOString(),
      }).catch(() => undefined)
    }

    let meta: LocalVideoMetadata
    try {
      await downloadFn(params.storageKey, sourceFilePath, params.signal)
      meta = await probeFn(sourceFilePath, params.signal)
    } catch (error) {
      // If storage is unconfigured/local file absent (e.g. unit test mocks) or ffprobe is unavailable on a
      // short/unknown video, fall back cleanly to the existing single-pass analyzer with zero regression.
      const code = (error as { code?: string })?.code
      const msg = error instanceof Error ? error.message : String(error)
      const isFallbackEligible = !expectedLongVideo
        && (code === 'ENOENT' || code === 'ECONNREFUSED' || /FFPROBE_FAILED|ENOENT|ECONNREFUSED|Missing (?:required )?environment variable|fetch failed|Network blocked in tests/i.test(msg))
      if (isFallbackEligible) {
        return await runExistingSinglePass()
      }
      throw error
    }
    const durationSec = meta.durationSec

    if (durationSec > MAX_LONG_VIDEO_DURATION_SEC) {
      throw new Error(
        `LONG_VIDEO_DURATION_EXCEEDED: 视频时长约 ${Math.round(durationSec / 60)} 分钟，超过单次解析上限（${Math.round(MAX_LONG_VIDEO_DURATION_SEC / 60)} 分钟）。`,
      )
    }

    // Short video (<= 5 min): exact existing single-pass path (zero regression risk, reusing local /tmp file).
    if (durationSec <= LONG_VIDEO_THRESHOLD_SEC) {
      return await runExistingSinglePass({ filePath: sourceFilePath, durationSec })
    }

    // Long video (> 5 min): smart boundary planning + checkpoint recovery.
    await params.onProgressUpdate?.({
      mode: 'segmented',
      totalSegments: Math.max(2, Math.round(durationSec / 300)),
      completedSegments: 0,
      failedSegments: 0,
      currentPhase: 'slicing',
      durationSec,
      updatedAt: new Date().toISOString(),
    }).catch(() => undefined)

    let plans: VideoSegmentPlan[] | null = null
    let checkpoint: LongVideoAnalysisCheckpoint | null = null

    const reusable = params.existingCheckpoint
      && params.existingCheckpoint.version === 1
      && params.existingCheckpoint.storageKey === params.storageKey
      && params.existingCheckpoint.videoEngine === params.videoEngine
      && Math.abs(params.existingCheckpoint.durationSec - durationSec) < 2
      ? params.existingCheckpoint
      : null

    if (reusable) {
      const restoredPlans = rebuildPlansFromCheckpoint(reusable)
      if (restoredPlans && restoredPlans.length >= 2) {
        plans = restoredPlans
        checkpoint = {
          ...reusable,
          segments: { ...reusable.segments },
          updatedAt: new Date().toISOString(),
        }
      }
    }

    if (!plans) {
      const candidateBoundaries = await detectBoundariesFn(sourceFilePath, durationSec, {
        hasAudio: meta.hasAudio,
        signal: params.signal,
      })
      plans = planVideoSegments(durationSec, candidateBoundaries, {
        overlapSec: SEGMENT_OVERLAP_SEC,
      })
    }

    const planHash = buildPlanHash(params.storageKey, params.videoEngine, plans)
    if (!checkpoint || checkpoint.planHash !== planHash) {
      const seedSegments: Record<string, LongVideoSegmentCheckpoint> = {}
      for (const seg of plans) {
        seedSegments[String(seg.segmentIndex)] = {
          segmentIndex: seg.segmentIndex,
          startSec: seg.startSec,
          endSec: seg.endSec,
          coreStartSec: seg.coreStartSec,
          coreEndSec: seg.coreEndSec,
          status: 'failed',
          beats: [],
        }
      }
      checkpoint = {
        version: 1,
        storageKey: params.storageKey,
        videoEngine: params.videoEngine,
        durationSec,
        segmentCount: plans.length,
        planHash,
        segments: seedSegments,
        updatedAt: new Date().toISOString(),
      }
    }

    const activeCheckpoint = checkpoint
    const completedSet = new Set<number>(
      Object.values(activeCheckpoint.segments)
        .filter((s) => s.status === 'completed' && Array.isArray(s.beats))
        .map((s) => s.segmentIndex),
    )
    const resumedSegments = completedSet.size

    const buildProgress = (
      currentPhase: LongVideoProgressSummary['currentPhase'],
      failedCount = 0,
    ): LongVideoProgressSummary => ({
      mode: 'segmented',
      totalSegments: plans!.length,
      completedSegments: completedSet.size,
      failedSegments: failedCount,
      currentPhase,
      durationSec,
      updatedAt: new Date().toISOString(),
    })

    // Serialize DB checkpoint writes so 3 concurrent segment workers never clobber each other.
    let persistChain = Promise.resolve()
    const persistCheckpoint = (progress: LongVideoProgressSummary) => {
      if (!params.onCheckpointUpdate) return Promise.resolve()
      const snapshot: LongVideoAnalysisCheckpoint = {
        ...activeCheckpoint,
        segments: { ...activeCheckpoint.segments },
        updatedAt: progress.updatedAt,
      }
      persistChain = persistChain
        .then(() => params.onCheckpointUpdate!(snapshot, progress))
        .catch(() => undefined)
      return persistChain
    }

    await persistCheckpoint(buildProgress('analyzing'))

    const transcribeAudioFn = params.deps?.transcribeAudio || extractAndTranscribeAudio
    const globalAsr: AsrTranscriptArtifact | null = await transcribeAudioFn({
      filePath: sourceFilePath,
      fileName: params.fileName,
      durationSec,
      signal: params.signal,
    }).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err)
      console.warn(`[asr] fallback to video-only: ${msg}`)
      return null
    })

    const pendingPlans = plans.filter((seg) => !completedSet.has(seg.segmentIndex))
    const segmentErrors: Array<{ segmentIndex: number; message: string }> = []
    let fatalBillingError: unknown = null
    let cursor = 0

    const processSegment = async (seg: VideoSegmentPlan) => {
      if (fatalBillingError) return
      const segFilePath = path.join(workDir, `seg-${String(seg.segmentIndex + 1).padStart(3, '0')}.mp4`)
      try {
        const sliced = await sliceFn({
          sourceFilePath,
          segment: seg,
          outFilePath: segFilePath,
          fps: params.samplingPreset === 'detailed' ? 1.5 : 1,
          signal: params.signal,
        })

        const segAsr = sliceAsrTranscriptForWindow(globalAsr, seg.startSec, seg.endSec)
        const segAsrBlock = buildAsrPromptBlock(segAsr)
        const baseSegmentUserPrompt = buildSegmentUserPrompt({
          baseUserPrompt: params.userPrompt,
          segment: seg,
          totalDurationSec: durationSec,
        })
        const segmentUserPrompt = segAsrBlock
          ? `${baseSegmentUserPrompt}\n${segAsrBlock}`
          : baseSegmentUserPrompt
        const segFileName = `${(params.fileName || 'video').replace(/\.[^.]+$/, '')}_part${seg.segmentIndex + 1}.mp4`
        const isGemini = params.videoEngine === 'gemini-3.8-flash'
        const isCustomDep = isGemini
          ? Boolean(params.deps?.analyzeSegmentWithGemini)
          : Boolean(params.deps?.analyzeSegmentWithDoubao)

        const res = await runBilledVideoCall({
          durationSec: seg.durationSec,
          action: 'workflow_video_understanding_segment',
          isCustomDep,
          fn: () => isGemini
            ? geminiFn({
                filePath: sliced.filePath,
                fileName: segFileName,
                userId: params.workspaceOwnerId,
                projectId: params.projectId,
                systemPrompt: params.systemPrompt,
                userPrompt: segmentUserPrompt,
                samplingPreset: params.samplingPreset || 'standard',
                detectSceneCuts: false,
                alreadyCompressed: true,
                knownDurationSeconds: seg.durationSec,
                knownCutHints: [],
                fpsOverride: sliced.fps,
                enableAsr: false,
                signal: params.signal,
              })
            : doubaoFn({
                filePath: sliced.filePath,
                fileName: segFileName,
                systemPrompt: params.systemPrompt,
                userPrompt: segmentUserPrompt,
                samplingPreset: params.samplingPreset || 'standard',
                detectSceneCuts: false,
                knownDurationSeconds: seg.durationSec,
                knownCutHints: [],
                fpsOverride: sliced.fps,
                enableAsr: false,
                signal: params.signal,
              }),
        })

        const rawObj = res.json || {}
        const rawBeats = Array.isArray(rawObj.beats)
          ? rawObj.beats
          : Array.isArray(rawObj.scenes)
            ? rawObj.scenes
            : []
        const globalBeats = rawBeats.length > 0
          ? offsetSegmentBeats(rawBeats, seg, durationSec)
          : [{
              beatIndex: 1,
              startSec: seg.coreStartSec,
              endSec: seg.coreEndSec,
              timecode: formatTimecodeRange(seg.coreStartSec, seg.coreEndSec),
              sceneHeading: `第 ${seg.segmentIndex + 1} 段`,
              visualAction: res.text.slice(0, 600),
              dialogue: '',
            }]

        const entities = normalizeEntitiesFromSegment(rawObj)
        activeCheckpoint.segments[String(seg.segmentIndex)] = {
          segmentIndex: seg.segmentIndex,
          startSec: seg.startSec,
          endSec: seg.endSec,
          coreStartSec: seg.coreStartSec,
          coreEndSec: seg.coreEndSec,
          status: 'completed',
          ...entities,
          beats: globalBeats,
          model: res.model,
          usage: res.usage,
          completedAt: new Date().toISOString(),
        }
        completedSet.add(seg.segmentIndex)
        if (res.usage) {
          params.onUsage?.({
            modelKey: res.model || (isGemini ? 'openlux::gemini-3.6-flash' : 'doubao-seed-2-1-pro-260628'),
            inputTokens: res.usage.inputTokens,
            outputTokens: res.usage.outputTokens,
          })
        }
        await persistCheckpoint(buildProgress('analyzing', segmentErrors.length))
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (isBillingAbortError(error)) {
          fatalBillingError = fatalBillingError || error
        }
        segmentErrors.push({ segmentIndex: seg.segmentIndex, message })
        activeCheckpoint.segments[String(seg.segmentIndex)] = {
          segmentIndex: seg.segmentIndex,
          startSec: seg.startSec,
          endSec: seg.endSec,
          coreStartSec: seg.coreStartSec,
          coreEndSec: seg.coreEndSec,
          status: 'failed',
          beats: [],
          error: message.slice(0, 400),
        }
        await persistCheckpoint(buildProgress('analyzing', segmentErrors.length))
      } finally {
        await rm(segFilePath, { force: true }).catch(() => undefined)
      }
    }

    const workerCount = Math.min(LONG_VIDEO_SEGMENT_CONCURRENCY, Math.max(1, pendingPlans.length))
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < pendingPlans.length && !fatalBillingError) {
          const nextSeg = pendingPlans[cursor]
          cursor += 1
          await processSegment(nextSeg)
        }
      }),
    )
    await persistChain

    if (fatalBillingError) {
      throw fatalBillingError
    }

    if (segmentErrors.length > 0) {
      segmentErrors.sort((a, b) => a.segmentIndex - b.segmentIndex)
      const firstErr = segmentErrors[0]
      throw new Error(
        `LONG_VIDEO_SEGMENT_FAILED: 第 ${firstErr.segmentIndex + 1}/${plans.length} 段解析失败（已完成 ${completedSet.size}/${plans.length} 段并已保存断点，点击重试将自动续跑）：${firstErr.message}`,
      )
    }

    // All segments succeeded -> deduplicate overlaps + global LLM merge.
    await persistCheckpoint(buildProgress('merging'))

    const completedSegments = plans.map((seg) => activeCheckpoint.segments[String(seg.segmentIndex)])
    const { beats: dedupedBeats, seamBoundaryBeatIndexes } = deduplicateOverlapBeats(completedSegments)

    const merged = await runGlobalMergeWithTextLlm({
      itemTitle: params.itemTitle,
      durationSec,
      videoEngine: params.videoEngine,
      segments: completedSegments,
      beats: dedupedBeats,
      seamBoundaryBeatIndexes,
      callMergeLlmJson: params.callMergeLlmJson,
    })

    if (merged.usage) {
      params.onUsage?.({
        modelKey: merged.mergeModelKey || '',
        inputTokens: merged.usage.inputTokens,
        outputTokens: merged.usage.outputTokens,
      })
    }

    const totalUsage = completedSegments.reduce(
      (acc, seg) => ({
        inputTokens: acc.inputTokens + (seg.usage?.inputTokens || 0),
        outputTokens: acc.outputTokens + (seg.usage?.outputTokens || 0),
      }),
      {
        inputTokens: merged.usage?.inputTokens || 0,
        outputTokens: merged.usage?.outputTokens || 0,
      },
    )

    const fullScriptText = formatChapteredFullScriptText(merged.title, merged.beats, merged.chapters)
    const primaryModel = completedSegments.find((s) => s.model)?.model
      || (params.videoEngine === 'gemini-3.8-flash' ? 'openlux::gemini-3.6-flash' : 'doubao-seed-2-1-pro-260628')

    const normalizedArtifact = fillMissingBeatLocations({
      sourceMode: 'video_analysis',
      title: merged.title,
      summary: merged.summary,
      ...(merged.genre ? { genre: merged.genre } : {}),
      estimatedDurationSec: Math.max(5, Math.min(MAX_LONG_VIDEO_DURATION_SEC, Math.round(durationSec))),
      ...(merged.hookAnalysis ? { hookAnalysis: merged.hookAnalysis } : {}),
      characters: merged.characters,
      locations: merged.locations,
      props: merged.props,
      beats: merged.beats.length > 0
        ? merged.beats
        : [{
            beatIndex: 1,
            startSec: 0,
            endSec: round2(durationSec),
            timecode: formatTimecodeRange(0, durationSec),
            sceneHeading: '整片内容',
            visualAction: merged.summary,
            dialogue: '',
          }],
      chapters: merged.chapters,
      longVideoMeta: {
        segmented: true,
        videoEngine: params.videoEngine,
        segmentCount: plans.length,
        resumedSegments,
        durationSec: round2(durationSec),
        overlapSec: SEGMENT_OVERLAP_SEC,
        mergeModelKey: merged.mergeModelKey,
        ...(Object.keys(merged.characterAliases).length > 0
          ? { characterAliases: merged.characterAliases }
          : {}),
      },
      fullScriptText,
      arkFileId: null,
      arkModel: primaryModel,
      rawAnalysisText: truncateRawAnalysisText(fullScriptText),
    })

    const refreshedFullScriptText = formatChapteredFullScriptText(
      normalizedArtifact.title,
      normalizedArtifact.beats,
      normalizedArtifact.chapters || [],
    )
    const artifact: OriginalScriptArtifact = {
      ...normalizedArtifact,
      fullScriptText: refreshedFullScriptText,
      rawAnalysisText: truncateRawAnalysisText(refreshedFullScriptText),
    }

    await params.onProgressUpdate?.(buildProgress('completed')).catch(() => undefined)

    return {
      mode: 'segmented',
      artifact,
      modelKey: primaryModel,
      usage: totalUsage,
      durationSec,
    }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
