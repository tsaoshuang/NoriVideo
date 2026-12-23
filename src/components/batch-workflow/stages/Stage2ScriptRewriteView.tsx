'use client'

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppIcon } from '@/components/ui/icons'
import { applyRevision, type RevisionRequest } from '@/lib/batch-workflow/rewrite-revision'
import { extractStage2CandidateProps, hasCommerceSignal } from '@/lib/batch-workflow/product-protection'
import {
  applyPendingEditsToDraft,
  canApplyPendingEdit,
  recoverPendingBibleProtection,
  recoverPendingGateState,
  type GateResolutionMode,
  type PendingGateEdit,
} from '@/lib/batch-workflow/stage2-gate-recovery'
import { RewriteReviewPanel } from '../RewriteReviewPanel'
import { confirmAction } from '@/lib/ui/feedback'
import {
  SCRIPT_DIALOGUE_DELIVERY_LABELS,
  SCRIPT_DIALOGUE_SPAN_LABELS,
  WORKFLOW_TARGET_DURATION_MAX_SEC,
  WORKFLOW_TARGET_DURATION_MIN_SEC,
  formatOriginalScriptSegments,
  formatRewrittenScriptSegments,
  matchesSegmentedScript,
  getBeatDialogueLines,
  parseSegmentedRewrittenScript,
  resolveStage2TargetDuration,
  sanitizeTargetDurationSec,
  type BatchItemDTO,
  type BatchStageState,
  type OriginalScriptArtifact,
  type RewrittenScriptArtifact,
  type RewrittenScriptScene,
  type ScriptRewriteStageParams,
} from '@/lib/batch-workflow/types'
import { alignSceneToBeat, diffS2Scenes, trySave } from './_helpers'
import { useStuckToolbar } from './useStuckToolbar'
import { scrollParamsBarIntoView, useRegenSignal } from './useRegenSignal'
import { LlmStageProgress, SaveState, StageCostMeta, type StageCostInfo } from './StageProgress'
import { DEFAULT_STAGE_SECONDS } from '@/lib/batch-workflow/progress-estimate'

export interface Stage2ScriptRewriteViewProps {
  item: BatchItemDTO
  originalArtifact: OriginalScriptArtifact | null
  artifact: RewrittenScriptArtifact | null
  isTrialView: boolean
  stageState: BatchStageState
  stageParams?: ScriptRewriteStageParams
  running: boolean
  elapsedSeconds?: number
  expectedSeconds?: number
  cost?: StageCostInfo | null
  saving: boolean
  draftSyncNonce?: number
  canManageSkills: boolean
  canReviewSaved?: boolean
  onRunStage: (paramsOverride: ScriptRewriteStageParams & { reviewSavedRewrite?: string; reviseSavedRewrite?: RevisionRequest }, forceRerun?: boolean) => Promise<void>
  onSaveDraft: (edited: RewrittenScriptArtifact) => Promise<void>
  onApproveAndNext: (edited: RewrittenScriptArtifact, options?: { gateResolution?: GateResolutionMode }) => Promise<void | boolean>
  onRegisterGetDraft?: (getter: (() => RewrittenScriptArtifact | null) | null) => void
  onRegisterGetParams?: (getter: (() => ScriptRewriteStageParams | null) | null) => void
  onDirtyChange?: (dirty: boolean) => void
  onQuoteSnippet?: (snippet: { label: string; text: string }) => void
  onSeedSkillFeedback?: (feedbackText: string) => void
  onJumpToStage1: () => void
  onSkipStage?: () => Promise<void>
  onJumpToStage3?: () => void
  onNotify?: (msg: string, tone?: 'success' | 'error' | 'info') => void
  /** Optional flush hook supplied by parent (D). */
  onFlushBeforeRun?: () => Promise<void> | void
  regenSignal?: number
  simpleMode?: boolean
}

const REWRITE_INTENSITIES = [
  { value: 'light' as const, label: '轻度润色' },
  { value: 'medium' as const, label: '中度二创' },
  { value: 'heavy' as const, label: '深度重构' },
]

const TARGET_DURATIONS: Array<{ value: number | null; label: string }> = [
  { value: null, label: '跟随原片' },
  { value: 15, label: '15s' },
  { value: 30, label: '30s' },
  { value: 60, label: '60s' },
]

const PRESET_TARGET_DURATION_SET = new Set<number>([15, 30, 60])

const TONE_OPTIONS = [
  { value: '', label: '保留原片' },
  { value: '强冲突剧情', label: '强冲突剧情' },
  { value: '第一人称口播', label: '第一人称口播' },
  { value: '悬疑旁白', label: '悬疑旁白' },
  { value: '爽感反转带货', label: '爽感反转带货' },
]

const STEER_CHIPS = [
  '前 3 秒钩子更炸裂，直接抛冲突',
  '台词更短更口语，去书面腔',
  '中段增加一次意外反转',
  '节奏提速，压缩过渡铺垫',
  '结尾动作与情绪落点更有记忆点',
]

function rebuildRewrittenFullText(
  artifact: RewrittenScriptArtifact,
  originalArtifact?: OriginalScriptArtifact | null,
): string {
  return formatRewrittenScriptSegments(artifact, originalArtifact?.beats)
}

function resolveInitialRewrittenScriptText(
  artifact: RewrittenScriptArtifact | null,
  originalArtifact?: OriginalScriptArtifact | null,
): string {
  if (!artifact) return ''
  const raw = (artifact.fullScriptText || '').trim()
  if (raw && (/###\s*\*{0,2}第\s*\d+\s*段/.test(raw) || /【场景】\s*[：:]/.test(raw))) {
    return raw
  }
  return formatRewrittenScriptSegments(artifact, originalArtifact?.beats)
}

function renderFormattedScriptBlocks(scriptText: string) {
  const lines = scriptText.split(/\r?\n/)
  return lines.map((line, index) => {
    const trimmed = line.trim()
    if (!trimmed) {
      return <div key={`sp-${index}`} className="wf-s2-script-spacer" aria-hidden="true" />
    }
    const headerMatch = trimmed.match(/^#{1,4}\s*\*{0,2}\s*(.+?)\s*\*{0,2}$/)
    if (headerMatch) {
      return (
        <div key={`hd-${index}`} className="wf-s2-script-seg-head">
          {trimmed}
        </div>
      )
    }
    const tagMatch = trimmed.match(/^(【(?:场景|台词|旁白|画外音|内心独白|花字)】[：:])\s*(.*)$/)
    if (tagMatch) {
      const isScene = tagMatch[1].startsWith('【场景】')
      return (
        <div key={`ln-${index}`} className={`wf-s2-script-line${isScene ? ' is-scene' : ' is-dialogue'}`}>
          <span className="wf-s2-script-tag">{tagMatch[1]}</span>
          <span>{tagMatch[2]}</span>
        </div>
      )
    }
    return (
      <div key={`tx-${index}`} className="wf-s2-script-line">
        {trimmed}
      </div>
    )
  })
}

export const Stage2ScriptRewriteView = memo(function Stage2ScriptRewriteView({
  item,
  originalArtifact,
  artifact,
  isTrialView,
  stageState,
  stageParams,
  running,
  elapsedSeconds = 0,
  expectedSeconds = DEFAULT_STAGE_SECONDS.script_rewrite,
  cost,
  saving,
  draftSyncNonce = 0,
  canManageSkills,
  canReviewSaved = false,
  onRunStage,
  onSaveDraft,
  onApproveAndNext,
  onRegisterGetDraft,
  onRegisterGetParams,
  onDirtyChange,
  onQuoteSnippet,
  onSeedSkillFeedback,
  onJumpToStage1,
  onSkipStage,
  onJumpToStage3,
  onNotify,
  onFlushBeforeRun,
  regenSignal,
  simpleMode = false,
}: Stage2ScriptRewriteViewProps) {
  const [draft, setDraft] = useState<RewrittenScriptArtifact | null>(artifact)
  const [editorMode, setEditorMode] = useState<'script' | 'cards'>('script')
  const [scriptText, setScriptText] = useState<string>(() => resolveInitialRewrittenScriptText(artifact, originalArtifact))
  const [filing,setFiling] = useState(false)
  const fileDraft = async () => {
    if (!draft || filing || !scriptText.trim()) return
    setFiling(true)
    try {
      const clientRequestId = `rewrite-${item.id}-${item.revision}`
      const res = await fetch('/api/video-repaint/scripts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
        clientRequestId,layout:'episodes',title:draft.title || item.title,targetScript:scriptText,
      })})
      if (!res.ok) throw new Error('剧本库保存失败，请检查权限及剧本长度后重试。')
      const data = await res.json()
      onNotify?.(data.idempotent ? '此版本已存入个人剧本库。' : '已将当前版本另存为个人剧本库草稿。','success')
    } catch(e) { onNotify?.(e instanceof Error ? e.message : '剧本库保存失败','error') }
    finally { setFiling(false) }
  }
  const [metaExpanded, setMetaExpanded] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [intensity, setIntensity] = useState<'light' | 'medium' | 'heavy'>(
    stageParams?.rewriteIntensity || 'medium',
  )
  const initialTargetDuration = sanitizeTargetDurationSec(stageParams?.targetDurationSec)
  const [targetDurationSec, setTargetDurationSec] = useState<number | null>(initialTargetDuration)
  const [customDurationOpen, setCustomDurationOpen] = useState<boolean>(
    initialTargetDuration !== null && !PRESET_TARGET_DURATION_SET.has(initialTargetDuration),
  )
  const [customDurationInput, setCustomDurationInput] = useState<string>(
    initialTargetDuration !== null && !PRESET_TARGET_DURATION_SET.has(initialTargetDuration)
      ? String(initialTargetDuration)
      : '',
  )
  const customDurationInputRef = useRef<HTMLInputElement | null>(null)
  const prevPropTargetDurationRef = useRef<number | null | undefined>(stageParams?.targetDurationSec)
  const [tone, setTone] = useState<string>(stageParams?.tone || '')
  const candidateProps = useMemo(() => extractStage2CandidateProps(item), [item])
  const detectedCommerceSignal = useMemo(() => {
    const source = originalArtifact?.editedScriptText || originalArtifact?.fullScriptText || item.inputPayload.pastedScript || ''
    return Boolean(source && hasCommerceSignal(source))
  }, [item.inputPayload.pastedScript, originalArtifact?.editedScriptText, originalArtifact?.fullScriptText])
  const initialReplaceProduct = Boolean(
    stageParams?.replaceProduct === true
    || (stageParams?.replaceProduct !== false && stageParams?.productBrief?.productName?.trim()),
  )
  const initialIsCommerceVideo = typeof stageParams?.isCommerceVideo === 'boolean'
    ? stageParams.isCommerceVideo
    : Boolean(detectedCommerceSignal || initialReplaceProduct)
  const [isCommerceVideo, setIsCommerceVideo] = useState<boolean>(initialIsCommerceVideo)
  const [selectedSourceProducts, setSelectedSourceProducts] = useState<string[]>(() => {
    if (Array.isArray(stageParams?.selectedSourceProducts)) return stageParams.selectedSourceProducts
    return candidateProps.filter((p) => p.highConfidence).map((p) => p.name)
  })
  const [manualProductInput, setManualProductInput] = useState<string>('')
  const [replaceProduct, setReplaceProduct] = useState<boolean>(initialReplaceProduct)
  const [replacementProductName, setReplacementProductName] = useState<string>(
    stageParams?.productBrief?.productName || item.inputPayload.productName || '',
  )
  const replacementProductInputRef = useRef<HTMLInputElement | null>(null)
  const prevPropIsCommerceRef = useRef<boolean | undefined>(stageParams?.isCommerceVideo)
  const prevPropSelectedProductsRef = useRef<string[] | undefined>(stageParams?.selectedSourceProducts)
  const prevPropReplaceProductRef = useRef<boolean | undefined>(stageParams?.replaceProduct)
  const prevPropProductNameRef = useRef<string | undefined>(stageParams?.productBrief?.productName)
  const [customInstruction, setCustomInstruction] = useState<string>(
    stageParams?.customInstruction || '',
  )
  const [selectedChapterIndices, setSelectedChapterIndices] = useState<number[]>(
    Array.isArray(stageParams?.chapterIndices) ? stageParams.chapterIndices : [],
  )
  const [refCollapsed, setRefCollapsedState] = useState(() => {
    if (!simpleMode) return false
    try {
      return window.sessionStorage.getItem('wf-s2-compare') !== '1'
    } catch {
      return true
    }
  })
  const setRefCollapsed = useCallback((collapsed: boolean) => {
    setRefCollapsedState(collapsed)
    try {
      window.sessionStorage.setItem('wf-s2-compare', collapsed ? '0' : '1')
    } catch {
      // sessionStorage unavailable: the toggle still works for this view
    }
  }, [])
  const [showDiff, setShowDiff] = useState(true)
  const [arcExpanded, setArcExpanded] = useState(false)
  const [regenOpen, setRegenOpen] = useState(false)
  const [gateResolving, setGateResolving] = useState(false)
  const pendingGateState = useMemo(
    () => (stageState.status === 'failed' ? recoverPendingGateState(item) : { pendingDraft: null, pendingEdits: [] }),
    [item, stageState.status],
  )
  const pendingBibleProtection = useMemo(
    () => (stageState.status === 'failed' ? recoverPendingBibleProtection(item) : null),
    [item, stageState.status],
  )
  const [exemptBibleNames, setExemptBibleNames] = useState<string[]>([])
  useEffect(() => {
    if (!pendingBibleProtection) {
      setExemptBibleNames([])
      return
    }
    setExemptBibleNames(
      Array.from(
        new Set(
          pendingBibleProtection.violations
            .map((v) => v.matchedName || v.from)
            .filter(Boolean),
        ),
      ),
    )
  }, [item.id, pendingBibleProtection])
  const [selectedGateEditIndices, setSelectedGateEditIndices] = useState<number[]>([])
  useEffect(() => {
    const draftCandidate = pendingGateState.pendingDraft
    if (!draftCandidate || !pendingGateState.pendingEdits.length) {
      setSelectedGateEditIndices([])
      return
    }
    setSelectedGateEditIndices(
      pendingGateState.pendingEdits
        .map((edit, idx) => (canApplyPendingEdit(draftCandidate, edit) ? idx : -1))
        .filter((idx) => idx >= 0),
    )
  }, [item.id, pendingGateState.pendingDraft, pendingGateState.pendingEdits])
  useRegenSignal(regenSignal, () => { setRegenOpen(true); scrollParamsBarIntoView() })
  const [toolbarRef, toolbarStuck] = useStuckToolbar()

  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const prevScopeRef = useRef<{ itemId: string; isTrialView: boolean }>({
    itemId: item.id,
    isTrialView,
  })
  const prevRunningRef = useRef(running)
  const lastSyncNonceRef = useRef(draftSyncNonce)

  useEffect(() => {
    const scopeChanged =
      prevScopeRef.current.itemId !== item.id
      || prevScopeRef.current.isTrialView !== isTrialView
      || draftSyncNonce !== lastSyncNonceRef.current
    const rerunJustCompleted = prevRunningRef.current && !running
    prevScopeRef.current = { itemId: item.id, isTrialView }
    prevRunningRef.current = running
    lastSyncNonceRef.current = draftSyncNonce

    if (scopeChanged || (rerunJustCompleted && !dirtyRef.current) || !dirtyRef.current) {
      setDraft(artifact)
      setScriptText(resolveInitialRewrittenScriptText(artifact, originalArtifact))
      setDirty(false)
    }
  }, [artifact, draftSyncNonce, isTrialView, item.id, originalArtifact, running])

  useEffect(() => {
    onDirtyChange?.(dirty && !isTrialView)
  }, [dirty, isTrialView, onDirtyChange])

  useEffect(() => () => {
    onDirtyChange?.(false)
  }, [onDirtyChange])

  const prevItemIdRef = useRef(item.id)
  useEffect(() => {
    if (prevItemIdRef.current !== item.id) {
      prevItemIdRef.current = item.id
      prevPropTargetDurationRef.current = stageParams?.targetDurationSec
      setSaveError(null)
      setRegenOpen(false)
      setIntensity(stageParams?.rewriteIntensity || 'medium')
      const nextDur = sanitizeTargetDurationSec(stageParams?.targetDurationSec)
      setTargetDurationSec(nextDur)
      const isCustom = nextDur !== null && !PRESET_TARGET_DURATION_SET.has(nextDur)
      setCustomDurationOpen(isCustom)
      setCustomDurationInput(isCustom ? String(nextDur) : '')
      setTone(stageParams?.tone || '')
      prevPropReplaceProductRef.current = stageParams?.replaceProduct
      prevPropProductNameRef.current = stageParams?.productBrief?.productName
      setReplaceProduct(Boolean(
        stageParams?.replaceProduct === true
        || (stageParams?.replaceProduct !== false && stageParams?.productBrief?.productName?.trim()),
      ))
      const nextCommerce = typeof stageParams?.isCommerceVideo === 'boolean'
        ? stageParams.isCommerceVideo
        : Boolean(
            detectedCommerceSignal
            || stageParams?.replaceProduct === true
            || stageParams?.productBrief?.productName?.trim(),
          )
      setIsCommerceVideo(nextCommerce)
      setSelectedSourceProducts(
        Array.isArray(stageParams?.selectedSourceProducts)
          ? stageParams.selectedSourceProducts
          : candidateProps.filter((p) => p.highConfidence).map((p) => p.name),
      )
      setManualProductInput('')
      prevPropIsCommerceRef.current = stageParams?.isCommerceVideo
      prevPropSelectedProductsRef.current = stageParams?.selectedSourceProducts
      setReplacementProductName(stageParams?.productBrief?.productName || item.inputPayload.productName || '')
      setCustomInstruction(stageParams?.customInstruction || '')
      setSelectedChapterIndices(Array.isArray(stageParams?.chapterIndices) ? stageParams.chapterIndices : [])
    }
  }, [
    item.id,
    item.inputPayload.productName,
    stageParams?.chapterIndices,
    stageParams?.customInstruction,
    stageParams?.productBrief?.productName,
    stageParams?.replaceProduct,
    stageParams?.rewriteIntensity,
    stageParams?.targetDurationSec,
    stageParams?.tone,
  ])

  useEffect(() => {
    if (stageParams?.rewriteIntensity) setIntensity(stageParams.rewriteIntensity)
    if (stageParams?.targetDurationSec !== prevPropTargetDurationRef.current) {
      prevPropTargetDurationRef.current = stageParams?.targetDurationSec
      const nextDur = sanitizeTargetDurationSec(stageParams?.targetDurationSec)
      setTargetDurationSec(nextDur)
      const isCustom = nextDur !== null && !PRESET_TARGET_DURATION_SET.has(nextDur)
      setCustomDurationOpen(isCustom)
      setCustomDurationInput(isCustom ? String(nextDur) : '')
    }
    if (stageParams?.tone !== undefined) setTone(stageParams.tone)
    if (stageParams?.replaceProduct !== prevPropReplaceProductRef.current) {
      prevPropReplaceProductRef.current = stageParams?.replaceProduct
      if (typeof stageParams?.replaceProduct === 'boolean') {
        setReplaceProduct(stageParams.replaceProduct)
      }
    }
    if (stageParams?.isCommerceVideo !== prevPropIsCommerceRef.current) {
      prevPropIsCommerceRef.current = stageParams?.isCommerceVideo
      if (typeof stageParams?.isCommerceVideo === 'boolean') {
        setIsCommerceVideo(stageParams.isCommerceVideo)
      }
    }
    if (stageParams?.selectedSourceProducts !== prevPropSelectedProductsRef.current) {
      prevPropSelectedProductsRef.current = stageParams?.selectedSourceProducts
      if (Array.isArray(stageParams?.selectedSourceProducts)) {
        setSelectedSourceProducts(stageParams.selectedSourceProducts)
      }
    }
    if (stageParams?.productBrief?.productName !== prevPropProductNameRef.current) {
      prevPropProductNameRef.current = stageParams?.productBrief?.productName
      if (stageParams?.productBrief?.productName !== undefined) {
        setReplacementProductName(stageParams.productBrief.productName)
        if (stageParams.productBrief.productName.trim() && stageParams.replaceProduct !== false) {
          setReplaceProduct(true)
        }
      }
    }
    if (stageParams?.customInstruction !== undefined) setCustomInstruction(stageParams.customInstruction)
    if (Array.isArray(stageParams?.chapterIndices)) setSelectedChapterIndices(stageParams.chapterIndices)
  }, [
    stageParams?.chapterIndices,
    stageParams?.productBrief?.productName,
    stageParams?.replaceProduct,
    stageParams?.rewriteIntensity,
    stageParams?.targetDurationSec,
    stageParams?.tone,
    stageParams?.customInstruction,
  ])

  const hasUpstreamSource = Boolean(originalArtifact || item.inputPayload.pastedScript?.trim())

  const draftRef = useRef<RewrittenScriptArtifact | null>(draft)
  draftRef.current = draft
  const editorModeRef = useRef(editorMode)
  editorModeRef.current = editorMode
  const scriptTextRef = useRef(scriptText)
  scriptTextRef.current = scriptText
  const originalArtifactRef = useRef(originalArtifact)
  originalArtifactRef.current = originalArtifact
  const draftVersionRef = useRef(0)
  const pendingRevision = useRef<{draft:RewrittenScriptArtifact; count:number} | null>(null)
  useEffect(() => {
    const pending = pendingRevision.current
    if (!pending) return
    pendingRevision.current = null
    if (dirty && draft === pending.draft && scriptText === pending.draft.fullScriptText) {
      onNotify?.(`已将 ${pending.count} 条建议写入草稿，请检查后保存。`, 'success')
    } else {
      onNotify?.('草稿同步时内容发生变化，请核对当前版本后重新写入。', 'info')
    }
  }, [dirty, draft, scriptText, onNotify])
  const commitDirtySuccess = useCallback((version: number) => {
    if (draftVersionRef.current === version) setDirty(false)
  }, [])
  const materializeDraftArtifact = useCallback((
    current: RewrittenScriptArtifact | null,
    mode: 'script' | 'cards',
    currentScriptText: string,
    orig: OriginalScriptArtifact | null,
  ): RewrittenScriptArtifact | null => {
    if (!current) return null
    if (mode === 'script') {
      const trimmedScript = currentScriptText.trim()
      const syncedScenes = trimmedScript
        ? parseSegmentedRewrittenScript(trimmedScript, current.scenes, current.fullScriptText)
        : current.scenes
      const estDur = syncedScenes.reduce((acc, sc) => acc + (Number(sc.durationSec) || 0), 0)
      return {
        ...current,
        scenes: syncedScenes,
        estimatedDurationSec: estDur || current.estimatedDurationSec,
        fullScriptText: trimmedScript || rebuildRewrittenFullText({ ...current, scenes: syncedScenes }, orig),
      }
    }
    const estDur = current.scenes.reduce((acc, sc) => acc + (Number(sc.durationSec) || 0), 0)
    return {
      ...current,
      estimatedDurationSec: estDur || current.estimatedDurationSec,
      fullScriptText: rebuildRewrittenFullText(current, orig) || current.fullScriptText,
    }
  }, [])

  useEffect(() => {
    if (!onRegisterGetDraft) return
    onRegisterGetDraft(() => materializeDraftArtifact(
      draftRef.current,
      editorModeRef.current,
      scriptTextRef.current,
      originalArtifactRef.current,
    ))
    return () => onRegisterGetDraft(null)
  }, [materializeDraftArtifact, onRegisterGetDraft])

  const sourceDurationSec = useMemo(() => (
    resolveStage2TargetDuration({
      stageParams: { targetDurationSec: null, chapterIndices: selectedChapterIndices },
      inputPayload: item.inputPayload,
      s1: originalArtifact,
      selectedChapterIndices,
    }).sourceSec
  ), [item.inputPayload, originalArtifact, selectedChapterIndices])

  const effectiveTargetDurationSec = useMemo(() => {
    if (customDurationOpen) {
      if (!customDurationInput.trim()) return null
      return sanitizeTargetDurationSec(customDurationInput)
    }
    return targetDurationSec
  }, [customDurationInput, customDurationOpen, targetDurationSec])

  const currentParams: ScriptRewriteStageParams = useMemo(() => {
    const trimmedProduct = replacementProductName.trim()
    return {
      rewriteIntensity: intensity,
      targetDurationSec: effectiveTargetDurationSec,
      ...(tone ? { tone } : {}),
      isCommerceVideo,
      selectedSourceProducts: isCommerceVideo ? selectedSourceProducts : [],
      replaceProduct: isCommerceVideo ? replaceProduct : false,
      ...(isCommerceVideo && replaceProduct && trimmedProduct
        ? {
            productBrief: {
              ...(stageParams?.productBrief || {}),
              productName: trimmedProduct,
            },
          }
        : {}),
      ...(customInstruction.trim() ? { customInstruction: customInstruction.trim() } : {}),
      ...(selectedChapterIndices.length > 0 ? { chapterIndices: selectedChapterIndices } : {}),
    }
  }, [
    customInstruction,
    effectiveTargetDurationSec,
    intensity,
    isCommerceVideo,
    replaceProduct,
    replacementProductName,
    selectedChapterIndices,
    selectedSourceProducts,
    stageParams?.productBrief,
    tone,
  ])

  const currentParamsRef = useRef<ScriptRewriteStageParams>(currentParams)
  currentParamsRef.current = currentParams
  useEffect(() => {
    if (!onRegisterGetParams) return
    onRegisterGetParams(() => currentParamsRef.current)
    return () => onRegisterGetParams(null)
  }, [onRegisterGetParams])

  const originalScriptText = useMemo(
    () => formatOriginalScriptSegments(originalArtifact, item.inputPayload.pastedScript),
    [item.inputPayload.pastedScript, originalArtifact],
  )

  const handleSwitchEditorMode = useCallback((nextMode: 'script' | 'cards') => {
    if (nextMode === editorMode) return
    const current = draftRef.current
    if (current) {
      if (editorMode === 'script' && nextMode === 'cards') {
        const synced = materializeDraftArtifact(current, 'script', scriptTextRef.current, originalArtifactRef.current)
        if (synced) setDraft(synced)
      } else if (editorMode === 'cards' && nextMode === 'script') {
        const text = rebuildRewrittenFullText(current, originalArtifactRef.current)
        setDraft({ ...current, fullScriptText: text })
        setScriptText(text)
      }
    }
    setEditorMode(nextMode)
  }, [editorMode, materializeDraftArtifact])

  const handleCopyText = useCallback(async (text: string, label: string) => {
    if (!text.trim()) return
    try {
      await navigator.clipboard.writeText(text)
      onNotify?.(`已复制${label}`, 'success')
    } catch {
      onNotify?.(`复制${label}失败，请手动选中复制`, 'error')
    }
  }, [onNotify])

  const stats = useMemo(() => {
    if (!draft) return { segmentCount: 0, durationSec: 0, charCount: 0 }
    if (editorMode === 'script') {
      const trimmed = scriptText.trim()
      const headerMatches = trimmed.match(/^(?:#{1,4}\s*\*{0,2}\s*第\s*\d+\s*[段场幕节]|【(?:场|段|拍)\s*\d+)/gm)
      const segmentCount = headerMatches ? headerMatches.length : draft.scenes.length
      const parsed = trimmed === draft.fullScriptText.trim() ? draft.scenes : parseSegmentedRewrittenScript(trimmed,draft.scenes,draft.fullScriptText)
      const durationSec = parsed.reduce((acc, sc) => acc + (Number(sc.durationSec) || 0), 0) || draft.estimatedDurationSec
      return { segmentCount, durationSec, charCount: trimmed.length }
    }
    const durationSec = draft.scenes.reduce((acc, sc) => acc + (Number(sc.durationSec) || 0), 0) || draft.estimatedDurationSec
    const charCount = draft.scenes.reduce(
      (acc, sc) => acc + (sc.visualAction?.length || 0) + (sc.dialogue?.length || 0) + (sc.voiceover?.length || 0),
      0,
    )
    return { segmentCount: draft.scenes.length, durationSec, charCount }
  }, [draft, editorMode, scriptText])

  const toggleSteerChip = (chip: string) => {
    setCustomInstruction((prev) => {
      const trimmed = prev.trim()
      if (trimmed.includes(chip)) {
        return trimmed
          .split(/[；;\n]/)
          .map((s) => s.trim())
          .filter((s) => s && s !== chip)
          .join('；')
      }
      return trimmed ? `${trimmed}；${chip}` : chip
    })
  }

  const updateDraftField = <K extends keyof RewrittenScriptArtifact>(
    key: K,
    value: RewrittenScriptArtifact[K],
  ) => {
    if (isTrialView) return
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev))
    setDirty(true)
    draftVersionRef.current += 1
  }

  const updateConflictArc = (key: keyof RewrittenScriptArtifact['conflictArc'], value: string) => {
    if (isTrialView) return
    setDraft((prev) => (prev ? { ...prev, conflictArc: { ...prev.conflictArc, [key]: value } } : prev))
    setDirty(true)
    draftVersionRef.current += 1
  }

  const updateScene = (index: number, patch: Partial<RewrittenScriptScene>) => {
    if (isTrialView) return
    setDraft((prev) => {
      if (!prev) return prev
      const nextScenes = prev.scenes.map((sc, idx) => (idx === index ? { ...sc, ...patch } : sc))
      return { ...prev, scenes: nextScenes }
    })
    setDirty(true)
    draftVersionRef.current += 1
  }

  const addScene = () => {
    if (isTrialView) return
    setDraft((prev) => {
      if (!prev) return prev
      const nextScene: RewrittenScriptScene = {
        sceneIndex: prev.scenes.length + 1,
        location: '新场景',
        beat: '推进',
        visualAction: '',
        dialogue: '',
        onscreenText: '',
        highlightNote: '',
        durationSec: 5,
      }
      return { ...prev, scenes: [...prev.scenes, nextScene] }
    })
    setDirty(true)
    draftVersionRef.current += 1
  }

  const removeScene = async (index: number) => {
    if (isTrialView || !draft) return
    const ok = await confirmAction({
      title: '删除此洗稿场次？',
      message: `将移除「场景 ${index + 1} · ${draft.scenes[index]?.location || ''}」，保存后生效。`,
      confirmLabel: '确认删除',
      danger: true,
    })
    if (!ok) return
    setDraft((prev) => {
      if (!prev) return prev
      const nextScenes = prev.scenes
        .filter((_, idx) => idx !== index)
        .map((sc, idx) => ({ ...sc, sceneIndex: idx + 1 }))
      return { ...prev, scenes: nextScenes }
    })
    setDirty(true)
    draftVersionRef.current += 1
  }

  const buildPayload = useCallback((): RewrittenScriptArtifact | null => (
    materializeDraftArtifact(
      draftRef.current,
      editorModeRef.current,
      scriptTextRef.current,
      originalArtifactRef.current,
    )
  ), [materializeDraftArtifact])

  const handleSave = useCallback(async () => {
    const payload = buildPayload()
    if (!payload) return
    const version = draftVersionRef.current
    const res = await trySave(onSaveDraft, payload)
    if (res.ok) {
      commitDirtySuccess(version)
      setSaveError(null)
    } else {
      setSaveError(res.error)
      onNotify?.(res.error, 'error')
    }
  }, [buildPayload, commitDirtySuccess, onNotify, onSaveDraft])

  const handleApprove = useCallback(async () => {
    const payload = buildPayload()
    if (!payload) return
    const version = draftVersionRef.current
    let cancelled = false
    const gateOptions = stageState.status === 'failed' ? { gateResolution: 'manual_edited' as const } : undefined
    const res = await trySave(async edited => { cancelled = await onApproveAndNext(edited, gateOptions) === false }, payload)
    if (cancelled) return
    if (res.ok) {
      commitDirtySuccess(version)
      setSaveError(null)
    } else {
      setSaveError(res.error)
      onNotify?.(res.error, 'error')
    }
  }, [buildPayload, commitDirtySuccess, onApproveAndNext, onNotify, stageState.status])

  const handleAcceptAiGateEdits = useCallback(async () => {
    const baseDraft = pendingGateState.pendingDraft
    if (!baseDraft) return
    const chosenEdits = pendingGateState.pendingEdits.filter((_, idx) => selectedGateEditIndices.includes(idx))
    if (!chosenEdits.length) {
      onNotify?.('请至少勾选 1 条可应用的 AI 建议。', 'info')
      return
    }
    const resolved = applyPendingEditsToDraft(baseDraft, chosenEdits)
    setGateResolving(true)
    try {
      const cancelled = (await onApproveAndNext(resolved, { gateResolution: 'accepted_ai_edits' })) === false
      if (!cancelled) {
        setDirty(false)
        setSaveError(null)
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : '采纳建议并定稿失败'
      setSaveError(msg)
      onNotify?.(msg, 'error')
    } finally {
      setGateResolving(false)
    }
  }, [onApproveAndNext, onNotify, pendingGateState.pendingDraft, pendingGateState.pendingEdits, selectedGateEditIndices])

  const handleLoadPendingDraftToEditor = useCallback(() => {
    const baseDraft = pendingGateState.pendingDraft
    if (!baseDraft) return
    const chosenEdits = pendingGateState.pendingEdits.filter((_, idx) => selectedGateEditIndices.includes(idx))
    const loaded = chosenEdits.length > 0 ? applyPendingEditsToDraft(baseDraft, chosenEdits) : baseDraft
    draftVersionRef.current += 1
    setDraft(loaded)
    setScriptText(resolveInitialRewrittenScriptText(loaded, originalArtifact))
    setDirty(true)
    setSaveError(null)
    onNotify?.(
      chosenEdits.length > 0
        ? `已将草稿及 ${chosenEdits.length} 条选中建议载入编辑器，修改后请点击「保存并批准进入 S3」。`
        : '已将已生成草稿载入编辑器，修改后请点击「保存并批准进入 S3」。',
      'success',
    )
  }, [onNotify, originalArtifact, pendingGateState.pendingDraft, pendingGateState.pendingEdits, selectedGateEditIndices])

  const handleWaiveGateAndApprove = useCallback(async () => {
    const baseDraft = pendingGateState.pendingDraft
    if (!baseDraft) return
    const confirmed = await confirmAction({
      title: '保留当前写法并人工豁免继续？',
      message: '确认忽略本次门控告警，直接以当前已生成草稿定稿并进入配图（S3）？',
      confirmLabel: '确认豁免并进入 S3',
    })
    if (!confirmed) return
    setGateResolving(true)
    try {
      const cancelled = (await onApproveAndNext(baseDraft, { gateResolution: 'waived' })) === false
      if (!cancelled) {
        setDirty(false)
        setSaveError(null)
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : '人工豁免定稿失败'
      setSaveError(msg)
      onNotify?.(msg, 'error')
    } finally {
      setGateResolving(false)
    }
  }, [onApproveAndNext, onNotify, pendingGateState.pendingDraft])

  const handleRerunRequest = useCallback(async () => {
    if (replaceProduct && !replacementProductName.trim()) {
      onNotify?.('已开启「替换商品」，请先输入要替换的商品名称。', 'error')
      requestAnimationFrame(() => replacementProductInputRef.current?.focus())
      return
    }
    if (dirty) {
      const ok = await confirmAction({
        title: '先保存修改，再重新洗稿？',
        message: '当前洗稿有未保存修改。保存成功后才提交重新洗稿。',
        confirmLabel: '保存并重跑',
        cancelLabel: '取消',
      })
      if (!ok) return
    }
    try {
      const version = draftVersionRef.current
      if (onFlushBeforeRun) {
        await onFlushBeforeRun()
      } else if (dirty) {
        const payload = buildPayload()
        if (payload) {
          const res = await trySave(onSaveDraft, payload)
          if (!res.ok) { setSaveError(res.error); onNotify?.(res.error, 'error'); return }
          commitDirtySuccess(version)
        }
      }
      setSaveError(null)
      await onRunStage(currentParams, true)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '执行失败，请重试'
      setSaveError(msg)
      onNotify?.(msg, 'error')
    }
  }, [buildPayload, commitDirtySuccess, currentParams, dirty, onFlushBeforeRun, onNotify, onRunStage, onSaveDraft, replaceProduct, replacementProductName])

  return (
    <div className="wf-stage-root" data-stage="script_rewrite">
      {draft ? (
        <div ref={toolbarRef} className={`wf-stage-toolbar${toolbarStuck ? ' is-stuck' : ''}`}>
          <div className="wf-stage-toolbar-info">
            <span className="wf-stage-toolbar-title">洗稿剧本</span>
            <span className="wf-stage-toolbar-meta wf-num">
              {stats.segmentCount} 段 · 预估 {stats.durationSec}s · {stats.charCount} 字
            </span>
            <StageCostMeta cost={cost} />
          </div>
          <div className="wf-stage-toolbar-actions">
            <button
              type="button"
              className={`wf-btn wf-btn-ghost${regenOpen ? ' is-pressed' : ''}`}
              aria-expanded={regenOpen}
              onClick={() => setRegenOpen((v) => !v)}
            >
              {running ? <span className="wf-spinner" /> : <AppIcon name="refresh" className="h-3.5 w-3.5" />}
              <span>{running ? `洗稿中 ${elapsedSeconds}s` : '重新洗稿'}</span>
              <AppIcon name={regenOpen ? 'chevronUp' : 'chevronDown'} className="h-3 w-3 opacity-70" />
            </button>
            {!isTrialView ? (
              <>
                <SaveState dirty={dirty} saving={saving} disabled={running} onSave={() => void handleSave()} />
                <button
                  type="button"
                  className="wf-btn wf-btn-primary"
                  disabled={saving || running}
                  title="确认并进入下一步（⌘↵ / Ctrl+Enter）"
                onClick={() => void handleApprove()}
                >
                  <span>确认并进入资产出图</span>
                </button>
              </>
            ) : null}
          </div>
        </div>
      ) : null}

      {artifact?.scenes?.length && !isTrialView && item.stageStates.script_rewrite?.executionEngine === 'package_agent' ? (
        <RewriteReviewPanel key={`${item.id}:${item.stageOutputs.rewriteReview?.createdAt || ''}`} item={item} saved={artifact}
          disabled={dirty || running || saving} canReview={canReviewSaved && item.stageStates.script_rewrite.status === 'waiting_review' && !item.stageStates.script_rewrite.stale}
          onReview={key => onRunStage({ reviewSavedRewrite: key }, true)}
          onRevise={(key,request) => onRunStage({reviewSavedRewrite:key,reviseSavedRewrite:request},true)}
          onApply={edits => {
            if (!draft || dirty || running || saving || !edits.length) return
            const next = applyRevision(draft,edits)
            if (!next || scriptText.trim() !== draft.fullScriptText.trim() || !matchesSegmentedScript(draft,originalArtifact?.beats)) {
              onNotify?.('当前文本与分场内容不完全一致，请手动核对修改。', 'info')
              return
            }
            next.fullScriptText = rebuildRewrittenFullText(next, originalArtifact)
            pendingRevision.current = {draft:next,count:edits.length}
            dirtyRef.current = true
            setDraft(next)
            setScriptText(next.fullScriptText)
            setEditorMode('cards')
            setDirty(true)
            draftVersionRef.current += 1
          }} />
      ) : null}

      <LlmStageProgress
        stage="script_rewrite"
        title="正在洗稿改写"
        running={running}
        elapsedSeconds={elapsedSeconds}
        expectedSeconds={expectedSeconds}
      />

      {(!draft && !simpleMode) || regenOpen ? (
        <div className="wf-stage-params-bar">
          <div className="wf-params-row">
            <div className="wf-param-group">
              <span className="wf-param-label">改写力度</span>
              <div className="wf-param-pills">
                {REWRITE_INTENSITIES.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`wf-param-pill${intensity === opt.value ? ' is-active' : ''}`}
                    onClick={() => setIntensity(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="wf-param-group">
              <span className="wf-param-label">目标时长</span>
              <div className="wf-param-pills">
                {TARGET_DURATIONS.map((opt) => {
                  const isActive = !customDurationOpen && targetDurationSec === opt.value
                  const label = opt.value === null && sourceDurationSec
                    ? (sourceDurationSec >= 120
                        ? `跟随原片 (${sourceDurationSec}s · ${Math.round(sourceDurationSec / 60)}分)`
                        : `跟随原片 (${sourceDurationSec}s)`)
                    : opt.label
                  return (
                    <button
                      key={String(opt.value ?? 'follow')}
                      type="button"
                      className={`wf-param-pill${isActive ? ' is-active' : ''}`}
                      title={
                        opt.value === null
                          ? (sourceDurationSec ? `按原片约 ${sourceDurationSec} 秒节奏洗稿` : '按原剧本自然时长与节奏洗稿')
                          : `目标总时长 ${opt.value} 秒`
                      }
                      onClick={() => {
                        setCustomDurationOpen(false)
                        setCustomDurationInput('')
                        setTargetDurationSec(opt.value)
                      }}
                    >
                      {label}
                    </button>
                  )
                })}
                <button
                  type="button"
                  data-testid="wf-s2-custom-duration-btn"
                  className={`wf-param-pill${customDurationOpen ? ' is-active' : ''}`}
                  title={`自定义目标时长（${WORKFLOW_TARGET_DURATION_MIN_SEC}–${WORKFLOW_TARGET_DURATION_MAX_SEC} 秒）`}
                  onClick={() => {
                    if (customDurationOpen) {
                      customDurationInputRef.current?.focus()
                      customDurationInputRef.current?.select()
                      return
                    }
                    const seed =
                      (targetDurationSec && !PRESET_TARGET_DURATION_SET.has(targetDurationSec) ? targetDurationSec : null)
                      ?? sourceDurationSec
                      ?? targetDurationSec
                      ?? 45
                    setCustomDurationOpen(true)
                    setTargetDurationSec(seed)
                    setCustomDurationInput(String(seed))
                    requestAnimationFrame(() => {
                      customDurationInputRef.current?.focus()
                      customDurationInputRef.current?.select()
                    })
                  }}
                >
                  自定义
                </button>
              </div>
              {customDurationOpen ? (
                <div className="wf-duration-custom">
                  <input
                    ref={customDurationInputRef}
                    type="number"
                    inputMode="numeric"
                    min={WORKFLOW_TARGET_DURATION_MIN_SEC}
                    max={WORKFLOW_TARGET_DURATION_MAX_SEC}
                    step={5}
                    className="wf-input wf-input-sm wf-num wf-duration-custom-input"
                    aria-label="自定义目标时长（秒）"
                    data-testid="wf-s2-custom-duration-input"
                    placeholder="如 45"
                    value={customDurationInput}
                    onChange={(e) => {
                      const raw = e.target.value
                      setCustomDurationInput(raw)
                      const sanitized = sanitizeTargetDurationSec(raw)
                      if (sanitized !== null) {
                        setTargetDurationSec(sanitized)
                      }
                    }}
                    onBlur={() => {
                      const sanitized = sanitizeTargetDurationSec(customDurationInput)
                      if (sanitized === null) {
                        setCustomDurationOpen(false)
                        setCustomDurationInput('')
                        setTargetDurationSec(null)
                        return
                      }
                      setTargetDurationSec(sanitized)
                      setCustomDurationInput(String(sanitized))
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setCustomDurationOpen(false)
                        setCustomDurationInput('')
                        setTargetDurationSec(null)
                      }
                    }}
                  />
                  <span className="wf-duration-custom-unit">秒</span>
                </div>
              ) : null}
            </div>

            <div className="wf-param-group">
              <span className="wf-param-label">口吻</span>
              <select
                className="wf-select wf-select-sm"
                style={{ width: 126 }}
                aria-label="洗稿口吻"
                value={tone}
                onChange={(e) => setTone(e.target.value)}
              >
                {TONE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>

            <div className="wf-param-group">
              <span className="wf-param-label">带货视频</span>
              <div className="wf-param-pills">
                <button
                  type="button"
                  data-testid="wf-s2-commerce-no"
                  className={`wf-param-pill${!isCommerceVideo ? ' is-active' : ''}`}
                  onClick={() => {
                    setIsCommerceVideo(false)
                    setReplaceProduct(false)
                  }}
                >
                  否 · 纯剧情
                </button>
                <button
                  type="button"
                  data-testid="wf-s2-commerce-yes"
                  className={`wf-param-pill${isCommerceVideo ? ' is-active' : ''}`}
                  onClick={() => setIsCommerceVideo(true)}
                >
                  是 · 带货视频
                </button>
                {detectedCommerceSignal ? (
                  <span className="wf-badge is-muted">检测到带货词</span>
                ) : null}
              </div>
            </div>

            {isCommerceVideo ? (
              <div className="wf-param-group w-full" data-testid="wf-s2-commerce-panel">
                <div className="w-full rounded-md border border-current/15 p-3 space-y-2.5">
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium opacity-80">原片带货商品（点选真实商品，未选道具不锁死）</div>
                    <div className="flex flex-wrap gap-1.5">
                      {Array.from(new Set([...candidateProps.map((p) => p.name), ...selectedSourceProducts])).map((name) => {
                        const propMeta = candidateProps.find((p) => p.name === name)
                        const selected = selectedSourceProducts.includes(name)
                        return (
                          <button
                            key={name}
                            type="button"
                            data-testid={`wf-s2-prop-${name}`}
                            title={propMeta?.description || name}
                            className={`wf-param-pill${selected ? ' is-active' : ''}`}
                            onClick={() => {
                              setSelectedSourceProducts((prev) =>
                                prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name],
                              )
                            }}
                          >
                            {selected ? '✓ ' : ''}{name}
                          </button>
                        )
                      })}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <input
                        type="text"
                        maxLength={80}
                        className="wf-input wf-input-sm"
                        style={{ maxWidth: 220 }}
                        placeholder="+ 手动补充商品名"
                        data-testid="wf-s2-manual-prop-input"
                        value={manualProductInput}
                        onChange={(e) => setManualProductInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            const trimmed = manualProductInput.trim()
                            if (trimmed) {
                              setSelectedSourceProducts((prev) => (prev.includes(trimmed) ? prev : [...prev, trimmed]))
                              setManualProductInput('')
                            }
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="wf-btn wf-btn-subtle wf-btn-xs"
                        data-testid="wf-s2-manual-prop-add"
                        onClick={() => {
                          const trimmed = manualProductInput.trim()
                          if (!trimmed) return
                          setSelectedSourceProducts((prev) => (prev.includes(trimmed) ? prev : [...prev, trimmed]))
                          setManualProductInput('')
                        }}
                      >
                        添加
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-current/10">
                    <span className="wf-param-label">商品处理</span>
                    <div className="wf-param-pills">
                      <button
                        type="button"
                        data-testid="wf-s2-replace-product-no"
                        className={`wf-param-pill${!replaceProduct ? ' is-active' : ''}`}
                        onClick={() => setReplaceProduct(false)}
                      >
                        保留原商品（不替换）
                      </button>
                      <button
                        type="button"
                        data-testid="wf-s2-replace-product-yes"
                        className={`wf-param-pill${replaceProduct ? ' is-active' : ''}`}
                        title="开启后将原剧本中的核心商品、道具与卖点全面替换为指定带货商品"
                        onClick={() => {
                          setReplaceProduct(true)
                          requestAnimationFrame(() => {
                            replacementProductInputRef.current?.focus()
                            replacementProductInputRef.current?.select()
                          })
                        }}
                      >
                        替换为新商品
                      </button>
                    </div>
                    {replaceProduct ? (
                      <div className="wf-product-replace-wrap">
                        <input
                          ref={replacementProductInputRef}
                          type="text"
                          maxLength={80}
                          className="wf-input wf-input-sm wf-product-replace-input"
                          aria-label="替换商品名称"
                          data-testid="wf-s2-replace-product-input"
                          placeholder="输入商品名称（如：铁棍山药棒）"
                          value={replacementProductName}
                          onChange={(e) => setReplacementProductName(e.target.value)}
                        />
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}

            {originalArtifact?.chapters && originalArtifact.chapters.length > 1 ? (
              <div className="wf-param-group wf-chapter-range" role="group" aria-label="洗稿范围">
                <span className="wf-param-label">洗稿范围</span>
                <div className="wf-param-pills">
                  <button
                    type="button"
                    aria-pressed={selectedChapterIndices.length === 0}
                    className={`wf-param-pill${selectedChapterIndices.length === 0 ? ' is-active' : ''}`}
                    onClick={() => setSelectedChapterIndices([])}
                  >
                    整剧
                  </button>
                  {originalArtifact.chapters.map((chapter) => {
                    const active = selectedChapterIndices.includes(chapter.chapterIndex)
                    return (
                      <button
                        key={`s2-ch-${chapter.chapterIndex}`}
                        aria-pressed={active}
                        type="button"
                        className={`wf-param-pill${active ? ' is-active' : ''}`}
                        title={`第${chapter.chapterIndex}章 · ${chapter.title}（${chapter.timecode}）`}
                        onClick={() => {
                          setSelectedChapterIndices((prev) => (
                            prev.includes(chapter.chapterIndex)
                              ? prev.filter((idx) => idx !== chapter.chapterIndex)
                              : [...prev, chapter.chapterIndex].sort((a, b) => a - b)
                          ))
                        }}
                      >
                        第{chapter.chapterIndex}章
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : null}
          </div>

          <div className="wf-params-command">
            <input
              className="wf-input wf-input-sm"
              aria-label="补充指令"
              value={customInstruction}
              placeholder="一句补充指令（如：把冲突提到前 2 秒、结尾加悬念）…"
              onChange={(e) => setCustomInstruction(e.target.value)}
            />
            {draft ? (
              <button
                type="button"
                className={`wf-btn${simpleMode ? '' : ' wf-btn-stage'} wf-btn-sm shrink-0`}
                data-testid="wf-regen-confirm"
                disabled={running || !hasUpstreamSource}
                onClick={() => void handleRerunRequest()}
              >
                {running ? <span className="wf-spinner" /> : <AppIcon name="refresh" className="h-3.5 w-3.5" />}
                <span>{running ? `洗稿改写中…${elapsedSeconds > 0 ? ` ${elapsedSeconds}s` : ''}` : '按此要求重新洗稿'}</span>
              </button>
            ) : null}
          </div>

          <div className="wf-steer-row">
            <div className="wf-steer-chips">
              <span className="wf-param-label wf-steer-label">快捷微调</span>
              <div className="wf-steer-chip-list">
                {STEER_CHIPS.map((chip) => {
                  const active = customInstruction.includes(chip)
                  return (
                    <button
                      key={chip}
                      type="button"
                      aria-pressed={active}
                      className={`wf-steer-chip${active ? ' is-active' : ''}`}
                      onClick={() => toggleSteerChip(chip)}
                    >
                      {active ? <AppIcon name="check" className="h-3 w-3" /> : <AppIcon name="plus" className="h-3 w-3" />}
                      <span>{chip}</span>
                    </button>
                  )
                })}
              </div>
            </div>
            {canManageSkills && onSeedSkillFeedback && customInstruction.trim() ? (
              <button
                type="button"
                className="wf-btn wf-btn-ghost wf-btn-xs shrink-0"
                onClick={() => onSeedSkillFeedback(customInstruction.trim())}
              >
                <AppIcon name="sparklesAlt" className="h-3.5 w-3.5" />沉淀为 Skill 调优意见
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {stageState.error ? (() => {
        const gates = item.stageOutputs.packageReports?.script_rewrite?.gates
        const failedGate = gates?.length ? [...gates].reverse().find((g) => !g.passed) ?? null : null
        const gateReasons = failedGate
          ? [
              ...failedGate.results
                .filter((r) => r.result === 'unknown' || r.severity === 'P0' || r.severity === 'P1')
                .map((r) => ({
                  key: `${r.rule}-${r.scene ?? 0}`,
                  label: `${r.rule}（${r.result === 'unknown' ? '证据不足' : r.severity}）`,
                  detail: r.finding,
                })),
              ...(failedGate.missing.length > 0
                ? [{ key: 'missing', label: '缺少有效证据', detail: failedGate.missing.join('、') }]
                : []),
            ]
          : []
        const isGateError = Boolean(failedGate || /G[1-4]\s*(?:缺少可核验的证据|有阻断问题)|定向修订/.test(stageState.error))
        return (
          <div className="wf-stale-banner" data-expert-only={isGateError ? undefined : true} role="alert">
            <div className="wf-stale-banner-main flex-col items-start gap-1">
              <div className="flex items-center gap-2">
                <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4 shrink-0" />
                <span>洗稿执行失败：{stageState.error}</span>
              </div>
              {gateReasons.length > 0 ? (
                <ul className="pl-6 text-xs opacity-90 space-y-1 list-disc">
                  {gateReasons.map((reason) => (
                    <li key={reason.key} className="break-words">
                      <strong>{reason.label}</strong>：{reason.detail}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </div>
        )
      })() : null}

      {stageState.status === 'failed' && pendingBibleProtection && !isTrialView ? (
        <section className="wf-card p-4 space-y-3" data-testid="wf-s2-bible-protection-panel" aria-label="总纲商品保护待人工核对">
          <div>
            <h3 className="text-sm font-semibold">总纲商品保护待人工核对</h3>
            <p className="text-xs opacity-80">
              总纲阶段检测到以下受保护名称发生改写。你可以一键按原名还原并继续生成后续正文，或勾选确认非商品/允许别名的词条豁免后继续（跳过重复 G1 与总纲生成）。
            </p>
          </div>
          <div className="space-y-2">
            {pendingBibleProtection.violations.map((v, idx) => {
              const targetName = v.matchedName || v.from
              const checked = exemptBibleNames.includes(targetName)
              return (
                <div key={`${v.from}-${v.to}-${idx}`} className="rounded-md border border-current/15 p-3 text-xs space-y-1.5">
                  <label className="flex flex-wrap items-center gap-2 font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      className="wf-agent-check"
                      disabled={running || saving || gateResolving}
                      checked={checked}
                      onChange={(e) => {
                        setExemptBibleNames((prev) =>
                          e.target.checked
                            ? Array.from(new Set([...prev, targetName]))
                            : prev.filter((n) => n !== targetName),
                        )
                      }}
                    />
                    <span>原词：{v.from}</span>
                    <span className="opacity-60">→</span>
                    <span>总纲词：{v.to || '（空）'}</span>
                    {v.matchedName && v.matchedName !== v.from ? (
                      <span className="wf-badge is-muted">命中词：{v.matchedName}</span>
                    ) : null}
                  </label>
                </div>
              )
            })}
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <button
              type="button"
              className="wf-btn wf-btn-primary w-full sm:w-auto"
              data-testid="wf-s2-restore-bible-products"
              disabled={running || saving || gateResolving}
              onClick={() =>
                void onRunStage(
                  { ...currentParams, bibleProtectionResolution: { mode: 'restore' } },
                  true,
                )
              }
            >
              <AppIcon name="refresh" className="h-3.5 w-3.5" />按原名还原并继续洗稿
            </button>
            <button
              type="button"
              className="wf-btn wf-btn-subtle w-full sm:w-auto"
              data-testid="wf-s2-waive-bible-products"
              disabled={exemptBibleNames.length === 0 || running || saving || gateResolving}
              onClick={() =>
                void onRunStage(
                  {
                    ...currentParams,
                    bibleProtectionResolution: {
                      mode: 'waive',
                      exemptProtectedNames: exemptBibleNames,
                    },
                  },
                  true,
                )
              }
            >
              <AppIcon name="check" className="h-3.5 w-3.5" />豁免所选词条并继续洗稿（{exemptBibleNames.length}）
            </button>
          </div>
        </section>
      ) : null}

      {stageState.status === 'failed' && pendingGateState.pendingDraft && !isTrialView ? (() => {
        const edits = pendingGateState.pendingEdits
        const fieldLabel = (field: PendingGateEdit['field']) =>
          field === 'dialogue' ? '对白' : field === 'visualAction' ? '画面' : '亮点备注'
        const applicableCount = selectedGateEditIndices.filter((idx) => {
          const edit = edits[idx]
          return Boolean(edit && pendingGateState.pendingDraft && canApplyPendingEdit(pendingGateState.pendingDraft, edit))
        }).length
        const hasExistingSavedDraft = Boolean(artifact?.scenes?.length) && !dirty
        return (
          <section className="wf-card p-4 space-y-3" data-testid="wf-s2-gate-resolution-panel" aria-label="门控待人工裁决">
            {hasExistingSavedDraft ? (
              <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs" data-testid="wf-s2-old-draft-notice">
                当前页面下方展示的是此前已保存的旧稿；以下为本次新生成并待裁决的新草稿。
              </div>
            ) : null}
            <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-sm font-semibold">门控待人工裁决（已保留 {pendingGateState.pendingDraft.scenes.length} 场草稿）</h3>
                <p className="text-xs opacity-80">你可以直接采纳 AI 修订建议、将草稿载入编辑器自行修改，或保留当前写法人工豁免后进入 S3。</p>
              </div>
            </div>
            {edits.length > 0 ? (
              <div className="space-y-2">
                {edits.map((edit, idx) => {
                  const applicable = canApplyPendingEdit(pendingGateState.pendingDraft!, edit)
                  const checked = selectedGateEditIndices.includes(idx)
                  return (
                    <div key={`${edit.scene}-${edit.field}-${idx}`} className="rounded-md border border-current/15 p-3 text-xs space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="flex items-center gap-2 font-medium cursor-pointer">
                          <input
                            type="checkbox"
                            className="wf-agent-check"
                            disabled={!applicable || gateResolving || saving || running}
                            checked={checked}
                            onChange={(e) => {
                              setSelectedGateEditIndices((prev) =>
                                e.target.checked ? [...new Set([...prev, idx])] : prev.filter((n) => n !== idx),
                              )
                            }}
                          />
                          <span>第 {edit.scene} 场 · {fieldLabel(edit.field)}</span>
                        </label>
                        {edit.rejectReason ? (
                          <span className="wf-badge is-warning">{edit.rejectReason}</span>
                        ) : null}
                      </div>
                      {edit.reason ? <p className="opacity-80">依据：{edit.reason}</p> : null}
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="rounded bg-black/5 p-2 break-words">
                          <div className="font-medium opacity-70 mb-0.5">原文</div>
                          <div>{edit.before}</div>
                        </div>
                        <div className="rounded bg-emerald-500/10 p-2 break-words">
                          <div className="font-medium opacity-70 mb-0.5">AI 建议</div>
                          <div>{edit.after}</div>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : null}
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              {edits.length > 0 ? (
                <button
                  type="button"
                  className="wf-btn wf-btn-primary w-full sm:w-auto"
                  data-testid="wf-s2-accept-ai-edits"
                  disabled={applicableCount === 0 || gateResolving || saving || running}
                  onClick={() => void handleAcceptAiGateEdits()}
                >
                  <AppIcon name="check" className="h-3.5 w-3.5" />采纳选中 AI 建议并定稿进入 S3（{applicableCount}）
                </button>
              ) : null}
              <button
                type="button"
                className="wf-btn wf-btn-subtle w-full sm:w-auto"
                data-testid="wf-s2-load-pending-draft"
                disabled={gateResolving || saving || running}
                onClick={handleLoadPendingDraftToEditor}
              >
                <AppIcon name="editSquare" className="h-3.5 w-3.5" />载入草稿到编辑器自行修改
              </button>
              <button
                type="button"
                className="wf-btn wf-btn-ghost w-full sm:w-auto"
                data-testid="wf-s2-waive-gate"
                disabled={gateResolving || saving || running}
                onClick={() => void handleWaiveGateAndApprove()}
              >
                <AppIcon name="arrowRight" className="h-3.5 w-3.5" />保留当前写法并人工豁免继续
              </button>
            </div>
          </section>
        )
      })() : null}

      {saveError ? (
        <div className="wf-stale-banner wf-save-error" role="alert">
          <div className="wf-stale-banner-main">
            <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4" />
            <span>保存失败：{saveError}（修改仍在本地，可重试）</span>
          </div>
          <div className="wf-stale-banner-actions">
            <button
              type="button"
              className="wf-btn wf-btn-warning wf-btn-xs"
              disabled={saving || running}
              onClick={() => void handleSave()}
            >
              <AppIcon name="refresh" className="h-3 w-3" />重试保存
            </button>
            <button type="button" className="wf-btn wf-btn-ghost wf-btn-xs" onClick={() => setSaveError(null)}>
              关闭
            </button>
          </div>
        </div>
      ) : null}

      {/* Empty State */}
      {!draft ? (
        <div className="wf-card">
          <div className="wf-empty">
            <span className="wf-empty-icon">
              {running ? <span className="wf-spinner" /> : <AppIcon name="editSquare" className="h-5 w-5" />}
            </span>
            <div className="wf-empty-title">
              {running
                ? (simpleMode ? `正在改编…${elapsedSeconds > 0 ? ` ${elapsedSeconds}s` : ''}` : `正在结合当前洗稿 Skill 重构剧本…${elapsedSeconds > 0 ? `（已用 ${elapsedSeconds}s）` : ''}`)
                : stageState.status === 'skipped'
                  ? '已跳过剧本改编'
                  : hasUpstreamSource
                    ? (simpleMode ? '准备好了，开始改编' : '原剧本已就绪，点击开始洗稿改编')
                    : (simpleMode ? '先看懂视频' : '请先完成「1. 剧本解析」或粘贴原剧本')}
            </div>
            <div className="wf-empty-desc" data-expert-only>
              {stageState.status === 'skipped'
                ? '当前条目已跳过改编环节，后续配图与分镜将直接使用原剧本；如果需要改写，也可以随时点击下方按钮重新执行改编。'
                : '洗稿会保留原片可执行的镜头骨架，按选定的改写力度、口吻与赛道 Skill 重塑前 3 秒钩子、冲突张力与台词节奏。如果原剧本无需改编，也可以直接跳过进入配图。'}
            </div>
            <div className="wf-empty-actions">
              {stageState.status === 'skipped' ? (
                <>
                  {onJumpToStage3 ? (
                    <button
                      type="button"
                      className={`wf-btn${simpleMode ? '' : ' wf-btn-primary'}`}
                      data-testid="wf-s2-goto-s3"
                      disabled={running}
                      onClick={onJumpToStage3}
                    >
                      <AppIcon name="arrowRight" className="h-3.5 w-3.5" />前往配图 (S3)
                    </button>
                  ) : null}
                  {hasUpstreamSource ? (
                    <button
                      type="button"
                      className="wf-btn wf-btn-subtle"
                      disabled={running}
                      onClick={() => void handleRerunRequest()}
                    >
                      <AppIcon name="sparkles" className="h-3.5 w-3.5" />改为执行改编
                    </button>
                  ) : null}
                </>
              ) : hasUpstreamSource ? (
                <>
                  <button
                    type="button"
                    className={`wf-btn${simpleMode ? '' : ' wf-btn-primary'}`}
                    disabled={running}
                    onClick={() => void handleRerunRequest()}
                  >
                    <AppIcon name="sparkles" className="h-3.5 w-3.5" />{simpleMode ? '开始改编' : '开始剧本洗稿'}
                  </button>
                  {onSkipStage && !isTrialView ? (
                    <button
                      type="button"
                      className="wf-btn wf-btn-subtle"
                      data-testid="wf-s2-skip-rewrite"
                      disabled={running || saving}
                      onClick={() => void onSkipStage()}
                    >
                      <AppIcon name="arrowRight" className="h-3.5 w-3.5" />跳过改编，直接配图
                    </button>
                  ) : null}
                </>
              ) : (
                <button type="button" className={`wf-btn${simpleMode ? '' : ' wf-btn-primary'}`} onClick={onJumpToStage1}>
                  <AppIcon name="arrowRight" className="h-3.5 w-3.5" />{simpleMode ? '去看懂视频' : '前往剧本解析'}
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Aligned Dual-Pane Split */}
          <div className={`wf-s2-split${editorMode === 'script' ? ' is-script-mode' : ''}${refCollapsed ? ' is-ref-collapsed' : ''}`}>
            {/* Left Reference: Original Script */}
            {!refCollapsed ? (
              <section className={`wf-s2-pane is-original${editorMode === 'script' ? ' is-script-pane' : ''}`} aria-label="原剧本参考">
                <div className="wf-s2-pane-head">
                  <div className="wf-s2-pane-title">
                    <AppIcon name="fileText" className="h-3.5 w-3.5" />
                    <span className="truncate">
                      {editorMode === 'script'
                        ? `原始剧本参考（左侧轨迹）${originalArtifact?.title ? ` · ${originalArtifact.title}` : ''}`
                        : `原剧本${originalArtifact?.title ? ` · ${originalArtifact.title}` : ''}`}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="wf-s2-pane-meta wf-num">
                      {originalArtifact?.beats.length || 0} 段 · {originalArtifact?.estimatedDurationSec || 0}s
                    </span>
                    {editorMode === 'script' && originalScriptText ? (
                      <button
                        type="button"
                        className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-xs"
                        title="复制原始剧本"
                        aria-label="复制原始剧本"
                        onClick={() => void handleCopyText(originalScriptText, '原始剧本')}
                      >
                        <AppIcon name="copy" className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-xs"
                      title="收起原剧本，专注编辑"
                      aria-label="收起原剧本"
                      onClick={() => setRefCollapsed(true)}
                    >
                      <AppIcon name="chevronLeft" className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div className="wf-s2-pane-body">
                  {editorMode === 'script' ? (
                    originalScriptText ? (
                      <div className="wf-s2-script-ref-box" data-testid="wf-s2-original-script">
                        {renderFormattedScriptBlocks(originalScriptText)}
                      </div>
                    ) : (
                      <div className="wf-empty" style={{ padding: '28px 16px' }}>
                        <div className="wf-empty-desc">暂无原剧本参考内容。</div>
                      </div>
                    )
                  ) : (
                    <>
                      {originalArtifact?.hookAnalysis ? (
                        <div className="wf-s2-beat-item">
                          <span className="wf-param-label">原片钩子分析</span>
                          <p className="wf-beat-text text-[12px]">{originalArtifact.hookAnalysis}</p>
                        </div>
                      ) : null}
                      {originalArtifact && originalArtifact.beats.length > 0 ? (
                        originalArtifact.beats.map((beat, idx) => (
                          <div key={`orig-${beat.beatIndex}-${idx}`} className="wf-s2-beat-item">
                            <div className="flex items-center justify-between gap-2">
                              <span className="wf-beat-index">原拍 #{String(idx + 1).padStart(2, '0')} · {beat.sceneHeading}</span>
                              {beat.timecode ? <span className="wf-badge is-muted wf-num">{beat.timecode}</span> : null}
                            </div>
                            {beat.visualAction ? (
                              <div className="wf-beat-text text-[12px]">
                                <span className="wf-param-label mr-1.5">画面</span>
                                {beat.visualAction}
                              </div>
                            ) : null}
                            {(() => {
                              const refLines = getBeatDialogueLines(beat)
                              if (refLines.length > 0) {
                                return (
                                  <div className="wf-s2-ref-dialogue-list">
                                    {refLines.map((line, lIdx) => (
                                      <div key={`ref-dl-${beat.beatIndex}-${lIdx}`} className="wf-s2-ref-dialogue-line">
                                        {line.speaker ? (
                                          <span className="wf-s2-ref-speaker">{line.speaker}</span>
                                        ) : null}
                                        {line.delivery !== 'dialogue' ? (
                                          <span className={`wf-s2-ref-tag is-${line.delivery}`}>
                                            {SCRIPT_DIALOGUE_DELIVERY_LABELS[line.delivery]}
                                          </span>
                                        ) : null}
                                        {line.span && line.span !== 'single' ? (
                                          <span className="wf-s2-ref-tag is-cross">
                                            {SCRIPT_DIALOGUE_SPAN_LABELS[line.span]}
                                          </span>
                                        ) : null}
                                        <span className="wf-s2-ref-text">{line.text}</span>
                                      </div>
                                    ))}
                                  </div>
                                )
                              }
                              return beat.dialogue ? (
                                <div className="wf-beat-text text-[12px]">
                                  <span className="wf-param-label mr-1.5">对白</span>
                                  {beat.dialogue}
                                </div>
                              ) : null
                            })()}
                          </div>
                        ))
                      ) : (
                        <div className="wf-empty" style={{ padding: '28px 16px' }}>
                          <div className="wf-empty-desc">暂无原剧本节拍对照。</div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </section>
            ) : null}

            {/* Right Editor: Rewritten Script */}
            <section
              className={`wf-s2-pane is-rewritten${editorMode === 'script' ? ' is-script-pane' : ''}${isTrialView ? ' is-trial' : ''}`}
              aria-label="洗稿剧本编辑"
            >
              <div className="wf-s2-pane-head">
                <div className="wf-s2-pane-title">
                  <AppIcon name="edit" className="h-3.5 w-3.5" />
                  <span className={editorMode === 'script' ? 'wf-s2-script-accent-title' : undefined}>
                    {isTrialView
                      ? '试跑产出（只读）'
                      : editorMode === 'script'
                        ? '可视化二次定稿编修（右侧编排）'
                        : simpleMode
                          ? '新稿 · 可直接修改'
                          : '洗稿后 · 可直接修改'}
                  </span>
                  {draft.styleTag ? <span className="wf-badge">{draft.styleTag}</span> : null}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <div className="wf-s2-mode-tabs" role="tablist" aria-label="剧本编辑视图">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={editorMode === 'script'}
                      data-testid="wf-s2-mode-script"
                      className={`wf-s2-mode-tab${editorMode === 'script' ? ' is-active' : ''}`}
                      onClick={() => handleSwitchEditorMode('script')}
                    >
                      剧本全文
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={editorMode === 'cards'}
                      data-testid="wf-s2-mode-cards"
                      className={`wf-s2-mode-tab${editorMode === 'cards' ? ' is-active' : ''}`}
                      onClick={() => handleSwitchEditorMode('cards')}
                    >
                      分场卡片
                    </button>
                  </div>
                  {editorMode === 'script' ? (
                    <>
                      <button
                        type="button"
                        className={`wf-btn wf-btn-ghost wf-btn-xs${metaExpanded ? ' is-pressed' : ''}`}
                        aria-expanded={metaExpanded}
                        title="展开或收起剧名、改编摘要与冲突弧线"
                        onClick={() => setMetaExpanded((v) => !v)}
                      >
                        <span>概要</span>
                      </button>
                      {!isTrialView && <button type="button" className="wf-btn wf-btn-ghost wf-btn-xs" disabled={dirty || saving || running || filing || !scriptText.trim()} title="请先保存剧本，再将此版本复制到个人剧本库" onClick={()=>void fileDraft()}>另存到剧本库</button>}
                      <button
                        type="button"
                        className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-xs"
                        title="复制改编后剧本"
                        aria-label="复制改编后剧本"
                        onClick={() => void handleCopyText(scriptText, '改编剧本')}
                      >
                        <AppIcon name="copy" className="h-3.5 w-3.5" />
                      </button>
                      {canManageSkills && onQuoteSnippet ? (
                        <button
                          type="button"
                          className="wf-btn wf-btn-ghost wf-btn-xs"
                          data-expert-only
                          title="引用改编剧本到右侧 Skill 调优"
                          onClick={() => onQuoteSnippet({
                            label: `S2 改编剧本 · ${draft.title || '全文'}`,
                            text: scriptText.slice(0, 1500),
                          })}
                        >
                          <AppIcon name="sparkles" className="h-3 w-3" />引用调优
                        </button>
                      ) : null}
                    </>
                  ) : (
                    <>
                      {(() => {
                        const d = diffS2Scenes(draft.scenes, originalArtifact?.beats || [])
                        if (d.unaligned + d.added + d.removed === 0) return null
                        return (
                          <span className="wf-s2-diff-summary wf-num" data-expert-only>
                            {d.unaligned > 0 ? <span className="is-warn" title="缺少或无法匹配 sourceBeatId">未对齐 {d.unaligned}</span> : null}
                            {d.added > 0 ? <span>新增 {d.added}</span> : null}
                            {d.removed > 0 ? <span>原拍未使用 {d.removed}</span> : null}
                          </span>
                        )
                      })()}
                      <button
                        type="button"
                        className={`wf-btn wf-btn-ghost wf-btn-xs${showDiff ? ' is-pressed' : ''}`}
                        data-expert-only
                        aria-pressed={showDiff}
                        title="标出相对原剧本的改写之处"
                        onClick={() => setShowDiff((v) => !v)}
                      >
                        <AppIcon name="sparkles" className="h-3 w-3" />
                        <span>高亮改写</span>
                      </button>
                    </>
                  )}
                  {simpleMode ? (
                    <button
                      type="button"
                      className={`wf-btn wf-btn-ghost wf-btn-xs${refCollapsed ? '' : ' is-pressed'}`}
                      data-testid="wf-s2-compare"
                      aria-pressed={!refCollapsed}
                      onClick={() => setRefCollapsed(!refCollapsed)}
                    >
                      <AppIcon name="fileText" className="h-3 w-3" />
                      <span>对照原稿</span>
                    </button>
                  ) : refCollapsed ? (
                    <button
                      type="button"
                      className="wf-btn wf-btn-ghost wf-btn-xs"
                      onClick={() => setRefCollapsed(false)}
                    >
                      <AppIcon name="fileText" className="h-3 w-3" />
                      <span>对照原剧本</span>
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="wf-s2-pane-body">
                {/* Title + Hook Line + Rewrite Highlights (collapsible in Script mode so screenplay gets full height) */}
                {(editorMode === 'cards' || metaExpanded) ? (
                  <>
                    <div className="wf-s2-beat-item">
                      <div className="wf-field-row">
                        <div className="wf-field">
                          <label className="wf-label" data-expert-only>新剧标题</label>
                          <input
                            className="wf-input wf-input-sm"
                            value={draft.title}
                            readOnly={isTrialView}
                            placeholder="剧名"
                            onChange={(e) => updateDraftField('title', e.target.value)}
                          />
                        </div>
                        <div className="wf-field">
                          <label className="wf-label" data-expert-only>前 3 秒爆款抓手</label>
                          <input
                            className="wf-input wf-input-sm"
                            value={draft.hookLine3s}
                            readOnly={isTrialView}
                            placeholder="前 3 秒抓手"
                            onChange={(e) => updateDraftField('hookLine3s', e.target.value)}
                          />
                        </div>
                      </div>
                      <div className="wf-field">
                        <label className="wf-label" data-expert-only>改编策略摘要</label>
                        <textarea
                          className="wf-textarea"
                          rows={2}
                          value={draft.rewriteSummary}
                          readOnly={isTrialView}
                          placeholder="这一版改了什么"
                          onChange={(e) => updateDraftField('rewriteSummary', e.target.value)}
                        />
                      </div>
                      {showDiff && Array.isArray(draft.changeHighlights) && draft.changeHighlights.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {draft.changeHighlights.map((hl, idx) => (
                            <span key={`${hl}-${idx}`} className="wf-s2-diff-chip is-changed">
                              {hl}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>

                    {/* Collapsible 5-Part Conflict Arc */}
                    <div className="wf-accordion" data-expert-only>
                      <button
                        type="button"
                        className="wf-accordion-trigger"
                        aria-expanded={arcExpanded}
                        onClick={() => setArcExpanded((v) => !v)}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <AppIcon name="bolt" className="h-3.5 w-3.5" />
                          <span>五段式冲突弧线（钩子 → 升级 → 反转 → 高潮 → 收尾）</span>
                        </span>
                        <AppIcon name={arcExpanded ? 'chevronUp' : 'chevronDown'} className="h-3.5 w-3.5" />
                      </button>
                      {arcExpanded ? (
                        <div className="wf-accordion-body">
                          {([
                            { key: 'hook', label: '1. 开场钩子' },
                            { key: 'escalation', label: '2. 冲突升级' },
                            { key: 'twistOrReveal', label: '3. 核心反转 / 揭秘' },
                            { key: 'climaxOrDemo', label: '4. 高潮 / 演示' },
                            { key: 'ctaOrEnding', label: '5. 收尾 / 行动号召' },
                          ] as const).map((arc) => (
                            <div key={arc.key} className="wf-field">
                              <label className="wf-label">{arc.label}</label>
                              <input
                                className="wf-input wf-input-sm"
                                value={draft.conflictArc?.[arc.key] || ''}
                                readOnly={isTrialView}
                                onChange={(e) => updateConflictArc(arc.key, e.target.value)}
                              />
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </>
                ) : null}

                {editorMode === 'script' ? (
                  <div className="wf-s2-script-editor-frame">
                    <textarea
                      className="wf-s2-script-textarea"
                      data-testid="wf-s2-script-editor"
                      aria-label="改编后剧本文本"
                      value={scriptText}
                      readOnly={isTrialView}
                      spellCheck={false}
                      placeholder={'### **第1段 [00:00-00:10]**\n【场景】：...\n【台词】：角色：“...”'}
                      onChange={(e) => {
                        if (isTrialView) return
                        setScriptText(e.target.value)
                        setDirty(true)
                        draftVersionRef.current += 1
                      }}
                    />
                  </div>
                ) : (
                  <>
                    {/* Editable Rewritten Scenes */}
                {draft.scenes.map((scene, idx) => {
                  const alignment = alignSceneToBeat(scene, originalArtifact?.beats || [])
                  const origBeat = alignment.origBeat
                  const isAdded = Boolean(scene.sourceBeatId?.trim()) && !origBeat
                  const isUnaligned = !alignment.aligned
                  const dialogueChanged = Boolean(
                    origBeat && origBeat.dialogue?.trim() !== scene.dialogue?.trim(),
                  )
                  return (
                    <article key={`sc-${scene.sceneIndex}-${idx}`} className="wf-s2-beat-item">
                      <div className="wf-s2-scene-head">
                        <div className="wf-s2-scene-head-main">
                          <span className="wf-beat-index" title={`场景 #${String(idx + 1).padStart(2, '0')}`}>#{String(idx + 1).padStart(2, '0')}</span>
                          <input
                            className="wf-input wf-input-sm wf-input-quiet wf-s2-scene-location"
                            value={scene.location}
                            readOnly={isTrialView}
                            placeholder="场景地点"
                            onChange={(e) => updateScene(idx, { location: e.target.value })}
                          />
                          <input
                            className="wf-input wf-input-sm wf-input-quiet"
                            style={{ width: 88 }}
                            value={scene.beat}
                            readOnly={isTrialView}
                            placeholder="节拍功能"
                            onChange={(e) => updateScene(idx, { beat: e.target.value })}
                          />
                          <div className="wf-s2-scene-duration">
                            <input
                              type="number"
                              min={2}
                              max={180}
                              aria-label="时长（秒）"
                              className="wf-input wf-input-sm wf-input-quiet wf-num"
                              style={{ width: 50 }}
                              value={scene.durationSec}
                              readOnly={isTrialView}
                              onChange={(e) => updateScene(idx, { durationSec: Math.max(2, Math.min(180, Number(e.target.value) || 5)) })}
                            />
                            <span>秒</span>
                          </div>
                          {isAdded ? (
                            <span className="wf-s2-diff-chip is-added" data-expert-only title={`新增场景（sourceBeatId: ${scene.sourceBeatId}）`}>新增</span>
                          ) : isUnaligned ? (
                            <span className="wf-s2-diff-chip is-unaligned" data-expert-only title="该场景缺少 sourceBeatId，无法与原拍对齐">未对齐</span>
                          ) : null}
                          {origBeat ? (
                            <span className="wf-s2-diff-chip is-aligned" data-expert-only title={`对齐原拍 #${scene.sourceBeatId}`}>原拍 #{scene.sourceBeatId}</span>
                          ) : null}
                          {showDiff && dialogueChanged && !isUnaligned ? (
                            <span className="wf-s2-diff-chip is-changed" data-expert-only>已改写</span>
                          ) : null}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {canManageSkills && onQuoteSnippet ? (
                            <button
                              type="button"
                              className="wf-btn wf-btn-ghost wf-btn-xs wf-reveal"
                              data-expert-only
                              title="引用本场到右侧 Skill 调优"
                              onClick={() => onQuoteSnippet({
                                label: `S2 场景 #${String(idx + 1).padStart(2, '0')} · ${scene.location}`,
                                text: `场景 ${idx + 1} (${scene.location} / ${scene.durationSec}s)\n画面：${scene.visualAction}\n对白：${scene.dialogue}${scene.onscreenText ? `\n花字：${scene.onscreenText}` : ''}`,
                              })}
                            >
                              <AppIcon name="sparkles" className="h-3 w-3" />引用调优
                            </button>
                          ) : null}
                          {!isTrialView && draft.scenes.length > 1 ? (
                            <button
                              type="button"
                              className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-xs is-danger wf-reveal"
                              title="删除本场"
                              aria-label={`删除场景 ${idx + 1}`}
                              onClick={() => void removeScene(idx)}
                            >
                              <AppIcon name="trash" className="h-3.5 w-3.5" />
                            </button>
                          ) : null}
                        </div>
                      </div>

                      {showDiff && origBeat && origBeat.dialogue?.trim() && dialogueChanged ? (
                        <div className="text-[12px] leading-relaxed">
                          <span className="wf-s2-diff-mark-del mr-1.5">{origBeat.dialogue.slice(0, 72)}{origBeat.dialogue.length > 72 ? '…' : ''}</span>
                          <span className="wf-s2-diff-mark-add">{scene.dialogue.slice(0, 72)}{scene.dialogue.length > 72 ? '…' : ''}</span>
                        </div>
                      ) : null}

                      <div className="wf-beat-grid">
                        <div className="wf-field">
                          <label className="wf-label" data-expert-only>画面演出</label>
                          <textarea
                            className="wf-textarea"
                            rows={2}
                            value={scene.visualAction}
                            readOnly={isTrialView}
                            placeholder="画面"

                            onChange={(e) => updateScene(idx, { visualAction: e.target.value })}
                          />
                        </div>
                        <div className="wf-field">
                          <label className="wf-label" data-expert-only>角色对白</label>
                          <textarea
                            className="wf-textarea"
                            rows={2}
                            value={scene.dialogue}
                            readOnly={isTrialView}
                            placeholder="台词"
                            onChange={(e) => updateScene(idx, { dialogue: e.target.value })}
                          />
                        </div>
                      </div>

                      {(!simpleMode || Boolean(scene.voiceover?.trim())) ? (
                        <div className="wf-field">
                          <label className="wf-label" data-expert-only>画外音 / 旁白</label>
                          <input
                            className="wf-input wf-input-sm"
                            value={scene.voiceover || ''}
                            readOnly={isTrialView}
                            placeholder="旁白或口播解说（可留空）…"
                            onChange={(e) => updateScene(idx, { voiceover: e.target.value })}
                          />
                        </div>
                      ) : null}

                      <div className="wf-field-row">
                        <div className="wf-field">
                          <label className="wf-label" data-expert-only>屏幕花字 / 字幕</label>
                          <input
                            className="wf-input wf-input-sm"
                            value={scene.onscreenText || ''}
                            readOnly={isTrialView}
                            placeholder="吸睛大字或关键信息提示…"
                            onChange={(e) => updateScene(idx, { onscreenText: e.target.value })}
                          />
                        </div>
                        <div className="wf-field" data-expert-only>
                          <label className="wf-label">改编亮点备注</label>
                          <input
                            className="wf-input wf-input-sm"
                            value={scene.highlightNote || ''}
                            readOnly={isTrialView}
                            placeholder="本场对比原片强化的爽点或卖点…"
                            onChange={(e) => updateScene(idx, { highlightNote: e.target.value })}
                          />
                        </div>
                      </div>
                    </article>
                  )
                })}

                {!isTrialView ? (
                  <div className="flex justify-start pt-1">
                    <button type="button" className="wf-btn wf-btn-subtle wf-btn-sm" onClick={addScene}>
                      <AppIcon name="plus" className="h-3.5 w-3.5" />新增场次
                    </button>
                  </div>
                ) : null}
                  </>
                )}
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  )
})
