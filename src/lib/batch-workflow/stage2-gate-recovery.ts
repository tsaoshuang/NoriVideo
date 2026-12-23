import { cleanDialogueTags } from './rewrite-continuity'
import { parseArtifact } from './skill-artifact'
import type { BatchItemDTO, RewrittenScriptArtifact, RewrittenScriptScene } from './types'

export type PendingGateEditField = 'dialogue' | 'visualAction' | 'highlightNote'

export type PendingGateEdit = {
  scene: number
  field: PendingGateEditField
  before: string
  after: string
  reason?: string
  rejectReason?: string
}

export type GateResolutionMode = 'accepted_ai_edits' | 'manual_edited' | 'waived'

export type GateResolutionAudit = {
  mode: GateResolutionMode
  resolvedAt: string
  resolvedBy?: string
  appliedEditCount?: number
  note?: string
}

const EDIT_FIELDS: readonly PendingGateEditField[] = ['dialogue', 'visualAction', 'highlightNote']

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function matchesBeforeWithReplacementTolerance(actual: unknown, before: string): boolean {
  if (typeof actual !== 'string') return false
  if (actual === before) return true
  if (!actual.includes('\ufffd')) return false
  const parts = actual.split(/\ufffd+/)
  if (parts.length > 21) return false
  const pattern = parts.map(escapeRegExp).join('[\\s\\S]{0,8}?')
  return new RegExp(`^${pattern}$`).test(before)
}

export function canApplyPendingEdit(
  draft: Pick<RewrittenScriptArtifact, 'scenes'>,
  edit: PendingGateEdit,
): boolean {
  if (!EDIT_FIELDS.includes(edit.field)) return false
  const scene = draft.scenes.find((s) => s.sceneIndex === edit.scene)
  if (!scene) return false
  const current = scene[edit.field]
  if (typeof current !== 'string') return false
  if (typeof edit.after !== 'string' || !edit.after.trim() || edit.after.length > 4000) return false
  return matchesBeforeWithReplacementTolerance(current, edit.before)
}

function formatSceneText(title: string, scenes: RewrittenScriptScene[]): string {
  const header = title.trim() ? `《${title.trim()}》\n` : ''
  const body = scenes
    .map((scene) => {
      const parts = [
        `第${scene.sceneIndex}场 ${scene.location || ''}`.trim(),
        scene.beat ? `【节拍】${scene.beat}` : '',
        scene.visualAction ? `【画面】${scene.visualAction}` : '',
        scene.dialogue ? `【对白】${scene.dialogue}` : '',
        scene.voiceover ? `【旁白】${scene.voiceover}` : '',
        scene.onscreenText ? `【花字】${scene.onscreenText}` : '',
      ].filter(Boolean)
      return parts.join('\n')
    })
    .join('\n\n')
  return `${header}${body}`.trim()
}

export function applyPendingEditsToScenes(
  scenes: RewrittenScriptScene[],
  edits: PendingGateEdit[],
): RewrittenScriptScene[] {
  if (!edits.length) return scenes
  const nextScenes = scenes.map((scene) => ({ ...scene }))
  for (const edit of edits) {
    if (!EDIT_FIELDS.includes(edit.field)) continue
    const scene = nextScenes.find((s) => s.sceneIndex === edit.scene)
    if (!scene) continue
    if (!matchesBeforeWithReplacementTolerance(scene[edit.field], edit.before)) continue
    if (typeof edit.after !== 'string' || !edit.after.trim() || edit.after.length > 4000) continue
    scene[edit.field] = edit.field === 'dialogue' ? cleanDialogueTags(edit.after) : edit.after
  }
  return nextScenes
}

export function applyPendingEditsToDraft(
  draft: RewrittenScriptArtifact,
  edits: PendingGateEdit[],
): RewrittenScriptArtifact {
  if (!edits.length) return draft
  const nextScenes = applyPendingEditsToScenes(draft.scenes, edits)
  return {
    ...draft,
    scenes: nextScenes,
    fullScriptText: formatSceneText(draft.title || '', nextScenes) || draft.fullScriptText,
  }
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed = parseArtifact(raw).value
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    try {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null
    } catch {
      return null
    }
  }
}

function normalizeRecoveredScene(raw: Record<string, unknown>, idx: number): RewrittenScriptScene {
  const durationRaw = Number(raw.durationSec)
  const durationSec = Number.isFinite(durationRaw) && durationRaw > 0 ? Math.round(durationRaw) : 10
  return {
    sceneIndex: idx + 1,
    location: typeof raw.location === 'string' ? raw.location : '',
    beat: typeof raw.beat === 'string' ? raw.beat : '',
    visualAction: typeof raw.visualAction === 'string' ? raw.visualAction : '',
    dialogue: typeof raw.dialogue === 'string' ? raw.dialogue : '',
    durationSec,
    ...(typeof raw.voiceover === 'string' && raw.voiceover.trim() ? { voiceover: raw.voiceover } : {}),
    ...(typeof raw.onscreenText === 'string' && raw.onscreenText.trim() ? { onscreenText: raw.onscreenText } : {}),
    ...(typeof raw.highlightNote === 'string' && raw.highlightNote.trim() ? { highlightNote: raw.highlightNote } : {}),
    ...(typeof raw.timecode === 'string' && raw.timecode.trim() ? { timecode: raw.timecode } : {}),
  }
}

export function recoverPendingGateState(
  item: Pick<BatchItemDTO, 'stageOutputs'>,
): { pendingDraft: RewrittenScriptArtifact | null; pendingEdits: PendingGateEdit[] } {
  const report = item.stageOutputs.packageReports?.script_rewrite
  if (!report) return { pendingDraft: null, pendingEdits: [] }

  if (report.pendingDraft && Array.isArray(report.pendingDraft.scenes) && report.pendingDraft.scenes.length > 0) {
    return {
      pendingDraft: report.pendingDraft,
      pendingEdits: Array.isArray(report.pendingEdits) ? report.pendingEdits : [],
    }
  }

  const turns = Array.isArray(report.turns) ? report.turns : []
  if (!turns.length) return { pendingDraft: null, pendingEdits: [] }

  let bible: Record<string, unknown> = {}
  const chunkEntries: { order: number; scenes: RewrittenScriptScene[] }[] = []
  const repairTurns: Record<string, unknown>[][] = []

  for (const turn of turns) {
    const parsed = tryParseJsonObject(turn.text)
    if (!parsed) continue
    if (turn.action.endsWith('.bible')) {
      bible = parsed
      continue
    }
    const chunkMatch = turn.action.match(/\.chunk_(\d+)$/)
    if (chunkMatch && Array.isArray(parsed.scenes)) {
      chunkEntries.push({
        order: Number(chunkMatch[1]),
        scenes: parsed.scenes
          .filter((s): s is Record<string, unknown> => Boolean(s) && typeof s === 'object' && !Array.isArray(s))
          .map((s, idx) => normalizeRecoveredScene(s, idx)),
      })
      continue
    }
    if (turn.action.includes('.repair_') && Array.isArray(parsed.edits)) {
      repairTurns.push(
        parsed.edits.filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object' && !Array.isArray(e)),
      )
    }
  }

  if (!chunkEntries.length) return { pendingDraft: null, pendingEdits: [] }
  chunkEntries.sort((a, b) => a.order - b.order)
  let scenes = chunkEntries.flatMap((c) => c.scenes).map((s, idx) => ({ ...s, sceneIndex: idx + 1 }))
  if (!scenes.length) return { pendingDraft: null, pendingEdits: [] }

  let pendingEdits: PendingGateEdit[] = []
  for (let i = 0; i < repairTurns.length; i += 1) {
    const rawEdits = repairTurns[i]
    const parsedEdits: PendingGateEdit[] = rawEdits
      .filter(
        (e) =>
          typeof e.scene === 'number'
          && Number.isInteger(e.scene)
          && typeof e.field === 'string'
          && EDIT_FIELDS.includes(e.field as PendingGateEditField)
          && typeof e.before === 'string'
          && typeof e.after === 'string',
      )
      .map((e) => ({
        scene: e.scene as number,
        field: e.field as PendingGateEditField,
        before: e.before as string,
        after: e.after as string,
        ...(typeof e.reason === 'string' && e.reason.trim() ? { reason: e.reason } : {}),
      }))

    if (!parsedEdits.length) continue
    const isLastRepair = i === repairTurns.length - 1
    const allApplicable = parsedEdits.every((edit) => canApplyPendingEdit({ scenes }, edit))
    if (allApplicable && !(isLastRepair && typeof report.failure === 'string' && report.failure.includes('定向修订失败'))) {
      scenes = applyPendingEditsToScenes(scenes, parsedEdits)
    } else if (isLastRepair) {
      pendingEdits = parsedEdits
    }
  }

  const title = typeof bible.title === 'string' && bible.title.trim() ? bible.title.trim() : '未命名剧本'
  const estimatedDurationSec = scenes.reduce((sum, s) => sum + (Number(s.durationSec) || 0), 0)
  const rawConflict = bible.conflictArc && typeof bible.conflictArc === 'object' && !Array.isArray(bible.conflictArc)
    ? (bible.conflictArc as Record<string, unknown>)
    : {}
  const pendingDraft: RewrittenScriptArtifact = {
    title,
    styleTag: typeof bible.styleTag === 'string' && bible.styleTag.trim() ? bible.styleTag.trim() : '',
    rewriteSummary: typeof bible.rewriteSummary === 'string' && bible.rewriteSummary.trim() ? bible.rewriteSummary.trim() : '',
    changeHighlights: Array.isArray(bible.changeHighlights)
      ? bible.changeHighlights.filter((v): v is string => typeof v === 'string')
      : [],
    hookLine3s: typeof bible.hookLine3s === 'string' && bible.hookLine3s.trim() ? bible.hookLine3s.trim() : '',
    conflictArc: {
      hook: typeof rawConflict.hook === 'string' ? rawConflict.hook : '',
      escalation: typeof rawConflict.escalation === 'string' ? rawConflict.escalation : '',
      twistOrReveal: typeof rawConflict.twistOrReveal === 'string' ? rawConflict.twistOrReveal : '',
      climaxOrDemo: typeof rawConflict.climaxOrDemo === 'string' ? rawConflict.climaxOrDemo : '',
      ctaOrEnding: typeof rawConflict.ctaOrEnding === 'string' ? rawConflict.ctaOrEnding : '',
    },
    characters: Array.isArray(bible.characters)
      ? (bible.characters as RewrittenScriptArtifact['characters'])
      : [],
    scenes,
    estimatedDurationSec,
    fullScriptText: formatSceneText(title, scenes),
  }

  return { pendingDraft, pendingEdits }
}

export type PendingBibleViolation = {
  from: string
  to: string
  matchedName?: string
}

export type PendingBibleProtection = {
  bibleRaw: Record<string, unknown>
  violations: PendingBibleViolation[]
  protectedNames: string[]
  errorMessage: string
}

export type BibleProtectionResolution = {
  mode: 'restore' | 'waive'
  exemptProtectedNames?: string[]
}

export function restoreBibleProtectedPropMap(
  bibleRaw: Record<string, unknown>,
  protectedNames: string[],
): Record<string, unknown> {
  const rawMap = bibleRaw.propRenameMap
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return { ...bibleRaw }
  const nextMap: Record<string, unknown> = { ...(rawMap as Record<string, unknown>) }
  for (const [from, to] of Object.entries(nextMap)) {
    if (typeof to !== 'string' || to.trim() === from.trim()) continue
    const matchedName = protectedNames.find((name) => from.includes(name) || (from.length >= 3 && name.includes(from)))
    if (matchedName) {
      nextMap[from] = from
    } else if (/原商品|产品名称|商品名|商品包装|商品品牌/.test(from)) {
      delete nextMap[from]
    }
  }
  return {
    ...bibleRaw,
    propRenameMap: nextMap,
  }
}

export function recoverPendingBibleProtection(
  item: Pick<BatchItemDTO, 'stageOutputs'>,
): PendingBibleProtection | null {
  const report = item.stageOutputs.packageReports?.script_rewrite
  if (!report) return null
  if (report.pendingBibleProtection && report.pendingBibleProtection.bibleRaw) {
    return report.pendingBibleProtection
  }
  const failure = typeof report.failure === 'string' ? report.failure : ''
  if (!failure.includes('总纲商品保护未通过')) return null
  const turns = Array.isArray(report.turns) ? report.turns : []
  const bibleTurn = [...turns].reverse().find(
    (t) => t.action.endsWith('.bible') || t.action.endsWith('.bible_product_repair'),
  )
  if (!bibleTurn) return null
  const bibleRaw = tryParseJsonObject(bibleTurn.text)
  if (!bibleRaw) return null

  const body = failure.replace(/^总纲商品保护未通过[：:]\s*/, '').replace(/。已停止本次改编.*$/, '')
  const violations: PendingBibleViolation[] = body
    .split('；')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [fromRaw, toRaw] = part.split(/\s*→\s*/)
      const from = (fromRaw || '').trim()
      const to = (toRaw || '').trim()
      return { from, to, ...(from ? { matchedName: from } : {}) }
    })
    .filter((v) => Boolean(v.from))

  const protectedNames = Array.from(new Set(violations.map((v) => v.matchedName || v.from).filter(Boolean)))
  if (!violations.length) return null
  return {
    bibleRaw,
    violations,
    protectedNames,
    errorMessage: failure,
  }
}
