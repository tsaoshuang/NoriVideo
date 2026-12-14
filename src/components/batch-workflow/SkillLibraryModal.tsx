'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppIcon } from '@/components/ui/icons'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { confirmAction } from '@/lib/ui/feedback'
import {
  WORKFLOW_STAGES,
  WORKFLOW_STAGE_META,
  WORKFLOW_TRACKS,
  WORKFLOW_TRACK_LABELS,
  WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE,
  type SkillRefineProposal,
  type WorkflowGateMode,
  type WorkflowSkillDTO,
  type WorkflowSkillFewShotExample,
  type WorkflowSkillModelPreferences,
  type WorkflowSkillQcRules,
  type WorkflowStage,
  type WorkflowTemplateDTO,
  type WorkflowTemplateStageConfig,
} from '@/lib/batch-workflow/types'
import type { GenerationConfigOption } from './ModelConfigPopover'
import { PromptDiffViewer } from './skill-studio/PromptDiffViewer'
import { SkillConfigDiffSummary } from './skill-studio/SkillConfigDiffSummary'
import { SkillModelPreferencesEditor } from './skill-studio/SkillModelPreferencesEditor'
import {
  buildSelectableSkillTracks,
  canDeleteWorkflowSkill,
  getDeleteSkillActionLabel,
  isSyncedPlatformCustomSkill,
  normalizeSkillStageFilterAfterCreate,
} from './stages/_helpers'

export interface SkillLibraryModalProps {
  open: boolean
  loading?: boolean
  initialStage?: WorkflowStage
  initialSkillId?: string | null
  skills: WorkflowSkillDTO[]
  templates: WorkflowTemplateDTO[]
  textModels?: readonly GenerationConfigOption[]
  imageModels?: readonly GenerationConfigOption[]
  videoModels?: readonly GenerationConfigOption[]
  canOpenStageTrial?: boolean
  canDeletePlatformCustomSkills?: boolean
  onOpenStageTrial?: (stage: WorkflowStage) => void
  /** Optional: apply a Skill directly to the currently open BatchRun's matching stage. */
  onApplySkillToCurrentRun?: (skill: WorkflowSkillDTO) => Promise<void> | void
  /** Optional: fired after creating, publishing, or updating metadata of a Skill. */
  onSkillSaved?: (skill: WorkflowSkillDTO) => Promise<void> | void
  /** Optional: fired after deleting a Skill (workspace or synced platform custom). */
  onSkillDeleted?: (info: {
    skill: WorkflowSkillDTO
    deletedIds: string[]
    fallbackSkill: WorkflowSkillDTO | null
  }) => Promise<void> | void
  onClose: () => void
  onChanged: () => Promise<void> | void
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void
}

type LibraryTab = 'skills' | 'templates'
type SkillEditorSubTab = 'prompt' | 'fewshot' | 'qc' | 'model' | 'history'

const SKILL_LIBRARY_STAGES: readonly WorkflowStage[] = WORKFLOW_STAGES.filter((stage) => stage !== 'video_gen')

const STUDIO_AI_CHIPS: Partial<Record<WorkflowStage, readonly string[]>> = {
  script_analysis: ['切镜粒度更细', '强化前3秒钩子拆解', '补齐声音与转场线索', '严格保证 JSON 字段完整'],
  script_rewrite: ['前3秒强冲突前置', '台词更口语去广告味', '强化反转与结尾卡点', '确保每场输出 sourceBeatId'],
  asset_extraction: ['电影写实光影质感', '精简生图词控在900字内', '统一服化道与色调风格', '提升角色面部辨识度'],
  storyboard: ['每镜4-6秒快切节奏', '强化 @资产 精准引用', '丰富镜头语言与运镜', '禁止台词中误插 @资产名'],
}

function parseListInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\n,，、;；]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  )
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function buildDefaultTemplateStages(skills: WorkflowSkillDTO[], track: string): WorkflowTemplateStageConfig[] {
  return WORKFLOW_STAGES.map((stage) => {
    const stageSkills = skills.filter((s) => s.stage === stage)
    const matched = stageSkills.find((s) => s.track === track && s.isDefault)
      || stageSkills.find((s) => s.track === track)
      || stageSkills.find((s) => s.isDefault)
      || stageSkills[0]
    return {
      stage,
      label: WORKFLOW_STAGE_META[stage].shortLabel,
      skillSlug: matched?.slug || '',
      skillId: matched?.id ?? null,
      gateMode: WORKFLOW_STAGE_META[stage].defaultGateMode,
      enabled: true,
      modelKey: null,
      options: null,
    }
  })
}

function normalizeModelPrefsForCompare(prefs: WorkflowSkillModelPreferences | null | undefined): string {
  if (!prefs) return '{}'
  const entries = Object.entries(prefs)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .sort(([a], [b]) => a.localeCompare(b))
  return JSON.stringify(Object.fromEntries(entries))
}

function buildCreateSkillDefaults(stage: WorkflowStage): { name: string; prompt: string } {
  const stageLabel = WORKFLOW_STAGE_META[stage].label
  return {
    name: `自定义 ${stageLabel} 配方`,
    prompt: `你是资深视频导演与${stageLabel}专家。请严格遵循本环节输出 JSON 规范，确保节奏紧凑、画面具象。`,
  }
}

export function SkillLibraryModal({
  open,
  loading = false,
  initialStage,
  initialSkillId,
  skills,
  templates,
  textModels = [],
  imageModels = [],
  videoModels = [],
  canOpenStageTrial = false,
  canDeletePlatformCustomSkills = false,
  onOpenStageTrial,
  onApplySkillToCurrentRun,
  onSkillSaved,
  onSkillDeleted,
  onClose,
  onChanged,
  onNotify,
}: SkillLibraryModalProps) {
  const [activeTab, setActiveTab] = useState<LibraryTab>('skills')
  const [editorSubTab, setEditorSubTab] = useState<SkillEditorSubTab>('prompt')
  const [aiPaneOpen, setAiPaneOpen] = useState(true)
  const [showLiveDiff, setShowLiveDiff] = useState(false)

  // -------- Tab 1: Skill Studio state --------
  const [stageFilter, setStageFilter] = useState<WorkflowStage | 'all'>('all')
  const [skillSearch, setSkillSearch] = useState('')
  const [selectedSkillId, setSelectedSkillId] = useState<string>('')
  const [creatingSkill, setCreatingSkill] = useState(false)
  const newSkillBaselineRef = useRef<{ name: string; prompt: string }>({ name: '', prompt: '' })

  // Cache historical versions by ID so "查看该版本" genuinely displays older snapshots!
  const [versionCacheById, setVersionCacheById] = useState<Record<string, WorkflowSkillDTO>>({})
  const [versionsLoading, setVersionsLoading] = useState(false)
  const [skillVersions, setSkillVersions] = useState<WorkflowSkillDTO[]>([])
  const [comparingVersionId, setComparingVersionId] = useState<string | null>(null)

  // Skill editor fields
  const [skName, setSkName] = useState('')
  const [skTrack, setSkTrack] = useState<string>(WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE)
  const [skStage, setSkStage] = useState<WorkflowStage>('script_rewrite')
  const [skDescription, setSkDescription] = useState('')
  const [skIsDefault, setSkIsDefault] = useState(false)
  const [skSystemPrompt, setSkSystemPrompt] = useState('')
  const [skFewShots, setSkFewShots] = useState<WorkflowSkillFewShotExample[]>([])
  const [skQcMinShots, setSkQcMinShots] = useState('')
  const [skQcMaxShots, setSkQcMaxShots] = useState('')
  const [skQcMaxChars, setSkQcMaxChars] = useState('')
  const [skQcMaxShotDur, setSkQcMaxShotDur] = useState('')
  const [skQcRequired, setSkQcRequired] = useState('')
  const [skQcForbidden, setSkQcForbidden] = useState('')
  const [skQcChecklist, setSkQcChecklist] = useState('')
  const [skModelPrefs, setSkModelPrefs] = useState<WorkflowSkillModelPreferences | null>(null)
  const [skChangeNote, setSkChangeNote] = useState('')

  // AI Prompt Optimizer inside Studio
  const [aiFeedback, setAiFeedback] = useState('')
  const [aiSelectedChips, setAiSelectedChips] = useState<string[]>([])
  const [aiRefining, setAiRefining] = useState(false)
  const [aiProposal, setAiProposal] = useState<SkillRefineProposal | null>(null)

  // -------- Tab 2: Track Templates state --------
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('')
  const [creatingTemplate, setCreatingTemplate] = useState(false)
  const newTemplateBaselineRef = useRef<string>('')
  const [tplName, setTplName] = useState('')
  const [tplTrack, setTplTrack] = useState<string>(WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE)
  const [tplDescription, setTplDescription] = useState('')
  const [tplIsDefault, setTplIsDefault] = useState(false)
  const [tplStages, setTplStages] = useState<WorkflowTemplateStageConfig[]>([])

  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [skillSaveError, setSkillSaveError] = useState<string | null>(null)

  const visibleSkills = useMemo(() => skills.filter((sk) => sk.stage !== 'video_gen'), [skills])

  // Reset modal entry selection cleanly on open (and wait for async skills load if initially empty)
  const wasOpenRef = useRef(false)
  const pendingInitialSelectionRef = useRef(false)
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setStageFilter('all')
      setSkillSearch('')
      setEditorSubTab('prompt')
      setShowLiveDiff(false)
      setComparingVersionId(null)
      setAiProposal(null)
      setSkillSaveError(null)
      pendingInitialSelectionRef.current = true
    } else if (!open && wasOpenRef.current) {
      pendingInitialSelectionRef.current = false
      setCreatingSkill(false)
    }
    wasOpenRef.current = open

    if (!open || !pendingInitialSelectionRef.current || visibleSkills.length === 0) return
    pendingInitialSelectionRef.current = false
    const preferredStage: WorkflowStage | undefined =
      initialStage === 'video_gen' ? 'storyboard' : initialStage
    if (initialSkillId) {
      const requested = visibleSkills.find((s) => s.id === initialSkillId)
      setCreatingSkill(false)
      if (requested) {
        setSelectedSkillId(requested.id)
      } else if (preferredStage) {
        const match = visibleSkills.find((s) => s.stage === preferredStage && s.isDefault)
          || visibleSkills.find((s) => s.stage === preferredStage)
        if (match) setSelectedSkillId(match.id)
      }
    } else if (preferredStage && (!selectedSkillId || !visibleSkills.some((s) => s.id === selectedSkillId))) {
      const match = visibleSkills.find((s) => s.stage === preferredStage && s.isDefault)
        || visibleSkills.find((s) => s.stage === preferredStage)
      if (match) setSelectedSkillId(match.id)
    }
  }, [initialSkillId, initialStage, open, selectedSkillId, visibleSkills])

  const filteredSkills = useMemo(() => {
    const q = skillSearch.trim().toLowerCase()
    return visibleSkills.filter((sk) => {
      if (stageFilter !== 'all' && sk.stage !== stageFilter) return false
      if (!q) return true
      return (
        sk.name.toLowerCase().includes(q)
        || sk.slug.toLowerCase().includes(q)
        || (sk.description || '').toLowerCase().includes(q)
        || (sk.systemPrompt || '').toLowerCase().includes(q)
        || (WORKFLOW_TRACK_LABELS[sk.track] || '').toLowerCase().includes(q)
        || WORKFLOW_STAGE_META[sk.stage].label.toLowerCase().includes(q)
      )
    })
  }, [visibleSkills, stageFilter, skillSearch])

  const selectedSkill = useMemo(() => {
    if (creatingSkill) return null
    return (
      visibleSkills.find((s) => s.id === selectedSkillId)
      || (selectedSkillId ? versionCacheById[selectedSkillId] : undefined)
      || filteredSkills[0]
      || visibleSkills[0]
      || null
    )
  }, [creatingSkill, visibleSkills, selectedSkillId, versionCacheById, filteredSkills])

  const isViewingHistoricalVersion = useMemo(() => {
    if (!selectedSkill || creatingSkill) return false
    const latestInList = skills.find((s) => s.slug === selectedSkill.slug && s.stage === selectedSkill.stage)
    return Boolean(latestInList && latestInList.id !== selectedSkill.id)
  }, [creatingSkill, selectedSkill, skills])

  const selectedTemplate = useMemo(() => {
    if (creatingTemplate) return null
    return templates.find((t) => t.id === selectedTemplateId) || templates[0] || null
  }, [creatingTemplate, templates, selectedTemplateId])

  const buildSkillQcRules = useCallback((): WorkflowSkillQcRules | null => {
    const rules: WorkflowSkillQcRules = {}
    const minShots = Number(skQcMinShots)
    const maxShots = Number(skQcMaxShots)
    const maxChars = Number(skQcMaxChars)
    const maxShotDur = Number(skQcMaxShotDur)
    if (skQcMinShots.trim() && Number.isFinite(minShots)) rules.minShots = minShots
    if (skQcMaxShots.trim() && Number.isFinite(maxShots)) rules.maxShots = maxShots
    if (skQcMaxChars.trim() && Number.isFinite(maxChars)) rules.maxChars = maxChars
    if (skQcMaxShotDur.trim() && Number.isFinite(maxShotDur)) rules.maxShotDurationSec = maxShotDur
    const req = parseListInput(skQcRequired)
    const forb = parseListInput(skQcForbidden)
    const chk = skQcChecklist.split('\n').map((s) => s.trim()).filter(Boolean)
    if (req.length > 0) rules.requiredKeywords = req
    if (forb.length > 0) rules.forbiddenKeywords = forb
    if (chk.length > 0) rules.checklist = chk
    return Object.keys(rules).length > 0 ? rules : null
  }, [skQcChecklist, skQcForbidden, skQcMaxChars, skQcMaxShotDur, skQcMaxShots, skQcMinShots, skQcRequired])

  const isMetaDirty = useMemo(() => {
    if (creatingSkill || !selectedSkill) return false
    return (
      skName !== selectedSkill.name
      || (skDescription || '') !== (selectedSkill.description || '')
      || skIsDefault !== selectedSkill.isDefault
    )
  }, [creatingSkill, selectedSkill, skDescription, skIsDefault, skName])

  const isContentDirty = useMemo(() => {
    if (creatingSkill) {
      return (
        skName !== newSkillBaselineRef.current.name
        || skSystemPrompt !== newSkillBaselineRef.current.prompt
        || skIsDefault
        || skFewShots.length > 0
        || Boolean(skDescription.trim())
        || Boolean(buildSkillQcRules())
        || normalizeModelPrefsForCompare(skModelPrefs) !== '{}'
      )
    }
    if (!selectedSkill) return false
    if (skSystemPrompt !== (selectedSkill.systemPrompt || '')) return true
    const currentFew = JSON.stringify(skFewShots)
    const baseFew = JSON.stringify(Array.isArray(selectedSkill.fewShotExamples) ? selectedSkill.fewShotExamples : [])
    if (currentFew !== baseFew) return true
    const qcFieldsNow = [
      skQcMinShots, skQcMaxShots, skQcMaxChars, skQcMaxShotDur,
      skQcRequired, skQcForbidden, skQcChecklist,
    ]
    const qcFieldsBase = [
      selectedSkill.qcRules?.minShots != null ? String(selectedSkill.qcRules.minShots) : '',
      selectedSkill.qcRules?.maxShots != null ? String(selectedSkill.qcRules.maxShots) : '',
      selectedSkill.qcRules?.maxChars != null ? String(selectedSkill.qcRules.maxChars) : '',
      selectedSkill.qcRules?.maxShotDurationSec != null ? String(selectedSkill.qcRules.maxShotDurationSec) : '',
      (selectedSkill.qcRules?.requiredKeywords || []).join(', '),
      (selectedSkill.qcRules?.forbiddenKeywords || []).join(', '),
      (selectedSkill.qcRules?.checklist || []).join('\n'),
    ]
    if (qcFieldsNow.some((v, i) => v !== qcFieldsBase[i])) return true
    if (normalizeModelPrefsForCompare(skModelPrefs) !== normalizeModelPrefsForCompare(selectedSkill.modelPreferences)) {
      return true
    }
    return false
  }, [
    buildSkillQcRules, creatingSkill, selectedSkill, skDescription, skFewShots, skIsDefault,
    skModelPrefs, skName, skQcChecklist, skQcForbidden, skQcMaxChars, skQcMaxShotDur,
    skQcMaxShots, skQcMinShots, skQcRequired, skSystemPrompt,
  ])

  const isSkillDirty = creatingSkill ? isContentDirty : (isMetaDirty || isContentDirty)

  const isTemplateDirty = useMemo(() => {
    const serialized = JSON.stringify({
      name: tplName,
      track: tplTrack,
      description: tplDescription,
      isDefault: tplIsDefault,
      stages: tplStages,
    })
    if (creatingTemplate) {
      return Boolean(newTemplateBaselineRef.current && serialized !== newTemplateBaselineRef.current)
    }
    if (!selectedTemplate || selectedTemplate.isBuiltin) return false
    const baseStages = WORKFLOW_STAGES.map((stage) => {
      const existing = selectedTemplate.stages.find((s) => s.stage === stage)
      if (existing) return existing
      const fallbackSkill = skills.find((s) => s.stage === stage && s.isDefault) || skills.find((s) => s.stage === stage)
      return {
        stage,
        label: WORKFLOW_STAGE_META[stage].shortLabel,
        skillSlug: fallbackSkill?.slug || '',
        skillId: fallbackSkill?.id ?? null,
        gateMode: WORKFLOW_STAGE_META[stage].defaultGateMode,
        enabled: true,
        modelKey: null,
        options: null,
      }
    })
    const baseline = JSON.stringify({
      name: selectedTemplate.name,
      track: selectedTemplate.track || WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE,
      description: selectedTemplate.description || '',
      isDefault: selectedTemplate.isDefault,
      stages: baseStages,
    })
    return serialized !== baseline
  }, [creatingTemplate, selectedTemplate, skills, tplDescription, tplIsDefault, tplName, tplStages, tplTrack])

  const confirmDiscardIfDirty = useCallback(async (tabToCheck: LibraryTab = activeTab): Promise<boolean> => {
    const dirty = tabToCheck === 'skills' ? isSkillDirty : isTemplateDirty
    if (!dirty) return true
    return await confirmAction({
      title: '放弃未保存的修改？',
      message: tabToCheck === 'skills'
        ? '当前提示词 / Skill 编辑器有未发布的修改，切换或关闭后将丢失。确认继续？'
        : '当前赛道组合模板有未保存的修改，切换或关闭后将丢失。确认继续？',
      confirmLabel: '放弃修改',
      cancelLabel: '继续编辑',
      danger: true,
    })
  }, [activeTab, isSkillDirty, isTemplateDirty])

  const requestClose = useCallback(async () => {
    if (busyAction || aiRefining) return
    const ok = await confirmDiscardIfDirty(activeTab)
    if (ok) onClose()
  }, [activeTab, aiRefining, busyAction, confirmDiscardIfDirty, onClose])

  // Escape key closes modal
  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      void requestClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [open, requestClose])

  const hydrateSkillFields = useCallback((skill: WorkflowSkillDTO) => {
    setSkName(skill.name)
    setSkTrack(skill.track || WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE)
    setSkStage(skill.stage)
    setSkDescription(skill.description || '')
    setSkIsDefault(skill.isDefault)
    setSkSystemPrompt(skill.systemPrompt || '')
    setSkFewShots(Array.isArray(skill.fewShotExamples) ? skill.fewShotExamples : [])
    setSkQcMinShots(skill.qcRules?.minShots != null ? String(skill.qcRules.minShots) : '')
    setSkQcMaxShots(skill.qcRules?.maxShots != null ? String(skill.qcRules.maxShots) : '')
    setSkQcMaxChars(skill.qcRules?.maxChars != null ? String(skill.qcRules.maxChars) : '')
    setSkQcMaxShotDur(skill.qcRules?.maxShotDurationSec != null ? String(skill.qcRules.maxShotDurationSec) : '')
    setSkQcRequired((skill.qcRules?.requiredKeywords || []).join(', '))
    setSkQcForbidden((skill.qcRules?.forbiddenKeywords || []).join(', '))
    setSkQcChecklist((skill.qcRules?.checklist || []).join('\n'))
    setSkModelPrefs(skill.modelPreferences ? { ...skill.modelPreferences } : null)
    setSkChangeNote('')
    setSkillSaveError(null)
    setShowLiveDiff(false)
    setAiProposal(null)
    setAiSelectedChips([])
    setComparingVersionId(null)
  }, [])

  // Populate Skill Editor when selection changes
  useEffect(() => {
    if (!open || creatingSkill || !selectedSkill) return
    hydrateSkillFields(selectedSkill)
  }, [open, creatingSkill, selectedSkill, hydrateSkillFields])

  // Load version history when History sub-tab is active (or preload cache)
  useEffect(() => {
    if (!open || !selectedSkill || creatingSkill || editorSubTab !== 'history') return
    let active = true
    setVersionsLoading(true)
    void apiFetch(`/api/batch-workflow/skills/${encodeURIComponent(selectedSkill.id)}`, { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error(await readApiErrorMessage(res, '读取版本历史失败'))
        return await res.json() as { versions?: WorkflowSkillDTO[]; skill?: WorkflowSkillDTO }
      })
      .then((payload) => {
        if (!active) return
        const list = Array.isArray(payload.versions) && payload.versions.length > 0
          ? payload.versions
          : payload.skill
            ? [payload.skill]
            : [selectedSkill]
        setSkillVersions(list)
        setVersionCacheById((prev) => {
          const next = { ...prev }
          for (const ver of list) next[ver.id] = ver
          return next
        })
      })
      .catch((err) => {
        if (!active) return
        onNotify(err instanceof Error ? err.message : '读取版本历史失败', 'error')
      })
      .finally(() => {
        if (active) setVersionsLoading(false)
      })
    return () => { active = false }
  }, [open, creatingSkill, editorSubTab, selectedSkill, onNotify])

  // Populate Template Editor when selection changes
  useEffect(() => {
    if (!open || creatingTemplate || !selectedTemplate) return
    setTplName(selectedTemplate.name)
    setTplTrack(selectedTemplate.track || WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE)
    setTplDescription(selectedTemplate.description || '')
    setTplIsDefault(selectedTemplate.isDefault)
    const normalizedStages: WorkflowTemplateStageConfig[] = WORKFLOW_STAGES.map((stage) => {
      const existing = selectedTemplate.stages.find((s) => s.stage === stage)
      if (existing) return { ...existing }
      const fallbackSkill = skills.find((s) => s.stage === stage && s.isDefault) || skills.find((s) => s.stage === stage)
      return {
        stage,
        label: WORKFLOW_STAGE_META[stage].shortLabel,
        skillSlug: fallbackSkill?.slug || '',
        skillId: fallbackSkill?.id ?? null,
        gateMode: WORKFLOW_STAGE_META[stage].defaultGateMode,
        enabled: true,
        modelKey: null,
        options: null,
      }
    })
    setTplStages(normalizedStages)
  }, [open, creatingTemplate, selectedTemplate, skills])

  const skillsByStage = useMemo(() => {
    const map: Record<WorkflowStage, WorkflowSkillDTO[]> = {
      script_analysis: [],
      script_rewrite: [],
      asset_extraction: [],
      storyboard: [],
      video_gen: [],
    }
    for (const sk of skills) {
      if (map[sk.stage]) map[sk.stage].push(sk)
    }
    return map
  }, [skills])

  // -------- Skill Mutations --------
  const startCreateNewSkill = () => {
    pendingInitialSelectionRef.current = false
    const defaultStage: WorkflowStage =
      stageFilter === 'all' || stageFilter === 'video_gen' ? 'script_rewrite' : stageFilter
    const defaults = buildCreateSkillDefaults(defaultStage)
    newSkillBaselineRef.current = defaults
    setCreatingSkill(true)
    setSelectedSkillId('')
    setEditorSubTab('prompt')
    setSkName(defaults.name)
    setSkTrack(WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE)
    setSkStage(defaultStage)
    setSkDescription('')
    setSkIsDefault(false)
    setSkSystemPrompt(defaults.prompt)
    setSkFewShots([])
    setSkQcMinShots('')
    setSkQcMaxShots('')
    setSkQcMaxChars('')
    setSkQcMaxShotDur('')
    setSkQcRequired('')
    setSkQcForbidden('')
    setSkQcChecklist('')
    setSkModelPrefs(null)
    setSkChangeNote('初始创建')
    setSkillSaveError(null)
    setAiProposal(null)
  }

  const handleSaveSkill = async (overrideProposal?: SkillRefineProposal | null) => {
    if (busyAction) return
    const effectiveName = (overrideProposal?.nextName || skName).trim()
    const effectiveDesc = overrideProposal
      ? (overrideProposal.nextDescription?.trim() || null)
      : (skDescription.trim() || null)
    const effectivePrompt = (overrideProposal?.nextSystemPrompt || skSystemPrompt).trim()
    const effectiveFewShots = (overrideProposal?.nextFewShotExamples ?? skFewShots)
      .map((ex) => ({ title: ex.title.trim(), input: ex.input.trim(), output: ex.output.trim() }))
      .filter((ex) => ex.title || ex.input || ex.output)
    const effectiveQc = overrideProposal ? overrideProposal.nextQcRules : buildSkillQcRules()
    const effectiveModelPrefs = overrideProposal ? overrideProposal.nextModelPreferences : skModelPrefs

    if (!effectiveName) {
      onNotify('请填写 Skill 名称。', 'error')
      return
    }
    if (!effectivePrompt) {
      onNotify('System Prompt 不能为空。', 'error')
      return
    }
    const isCreating = creatingSkill || !selectedSkill
    // When only metadata (name / description / default) changed without any prompt/rule/example edit,
    // update in place instead of spawning a new version row.
    if (!isCreating && selectedSkill && !overrideProposal && !isContentDirty && isMetaDirty) {
      await handleSaveMetaOnly()
      return
    }
    setSkillSaveError(null)
    setBusyAction(isCreating ? 'create-skill' : 'publish-skill')
    try {
      if (isCreating) {
        const res = await apiFetch('/api/batch-workflow/skills', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: effectiveName,
            track: skTrack,
            stage: skStage,
            description: effectiveDesc,
            systemPrompt: effectivePrompt,
            fewShotExamples: effectiveFewShots,
            qcRules: effectiveQc,
            modelPreferences: effectiveModelPrefs,
            isDefault: skIsDefault,
            changeNote: skChangeNote.trim() || '新建自定义 Skill',
          }),
        })
        if (!res.ok) throw new Error(await readApiErrorMessage(res, '创建 Skill 失败'))
        const payload = await res.json() as { skill?: WorkflowSkillDTO }
        setCreatingSkill(false)
        if (payload.skill?.id) {
          setStageFilter((prev) => normalizeSkillStageFilterAfterCreate(prev, payload.skill!.stage))
          setSkillSearch('')
          setSelectedSkillId(payload.skill.id)
          setVersionCacheById((prev) => ({ ...prev, [payload.skill!.id]: payload.skill! }))
        }
        setAiProposal(null)
        await onChanged()
        if (payload.skill) {
          await onSkillSaved?.(payload.skill)
        }
        onNotify(`已创建 Skill「${effectiveName}」`, 'success')
      } else if (selectedSkill) {
        const res = await apiFetch(`/api/batch-workflow/skills/${encodeURIComponent(selectedSkill.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            saveAsNewVersion: true,
            name: effectiveName,
            description: effectiveDesc,
            systemPrompt: effectivePrompt,
            fewShotExamples: effectiveFewShots,
            qcRules: effectiveQc,
            modelPreferences: effectiveModelPrefs,
            isDefault: skIsDefault,
            changeNote:
              skChangeNote.trim()
              || overrideProposal?.changeNote
              || (selectedSkill.isBuiltin
                ? `基于官方 v${selectedSkill.version} 派生团队版`
                : `发布 v${selectedSkill.version + 1}`),
          }),
        })
        if (!res.ok) throw new Error(await readApiErrorMessage(res, '发布新版本失败'))
        const payload = await res.json() as { skill?: WorkflowSkillDTO }
        if (payload.skill?.id) {
          setSelectedSkillId(payload.skill.id)
          setVersionCacheById((prev) => ({ ...prev, [payload.skill!.id]: payload.skill! }))
        }
        setAiProposal(null)
        await onChanged()
        if (payload.skill) {
          await onSkillSaved?.(payload.skill)
        }
        onNotify(
          selectedSkill.isBuiltin
            ? `已基于官方 v${selectedSkill.version} 派生团队版「${payload.skill?.name || effectiveName}」v${payload.skill?.version ?? selectedSkill.version + 1}（官方原版永久保留）`
            : `已发布「${payload.skill?.name || effectiveName}」v${payload.skill?.version ?? selectedSkill.version + 1}`,
          'success',
        )
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : '保存 Skill 失败'
      setSkillSaveError(message)
      onNotify(message, 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleSaveMetaOnly = async () => {
    if (busyAction || !selectedSkill || creatingSkill || isContentDirty) return
    if (!skName.trim()) {
      onNotify('请填写 Skill 名称。', 'error')
      return
    }
    setSkillSaveError(null)
    setBusyAction('save-meta')
    try {
      const res = await apiFetch(`/api/batch-workflow/skills/${encodeURIComponent(selectedSkill.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: skName.trim(),
          description: skDescription.trim() || null,
          isDefault: skIsDefault,
          changeNote: skChangeNote.trim() || '更新名称与元信息',
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '保存元信息失败'))
      const payload = await res.json().catch(() => ({})) as { skill?: WorkflowSkillDTO }
      if (payload.skill) {
        setSelectedSkillId(payload.skill.id)
        setVersionCacheById((prev) => {
          const next = { ...prev, [payload.skill!.id]: payload.skill! }
          if (selectedSkill.id !== payload.skill!.id) delete next[selectedSkill.id]
          return next
        })
        hydrateSkillFields(payload.skill)
        await onSkillSaved?.(payload.skill)
      }
      await onChanged()
      onNotify(`已保存「${skName.trim()}」`, 'success')
    } catch (err) {
      const message = err instanceof Error ? err.message : '保存元信息失败'
      setSkillSaveError(message)
      onNotify(message, 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleCloneSkill = async (source: WorkflowSkillDTO) => {
    if (busyAction) return
    setBusyAction('clone-skill')
    try {
      const res = await apiFetch('/api/batch-workflow/skills', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: `${source.name} · 副本`,
          track: source.track,
          stage: source.stage,
          description: source.description,
          systemPrompt: source.systemPrompt,
          fewShotExamples: source.fewShotExamples,
          modelPreferences: source.modelPreferences,
          qcRules: source.qcRules,
          cloneFromSkillId: source.id,
          parentSkillId: source.id,
          changeNote: `克隆自 ${source.name} v${source.version}`,
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '克隆 Skill 失败'))
      const payload = await res.json() as { skill?: WorkflowSkillDTO }
      setCreatingSkill(false)
      if (payload.skill?.id) {
        setStageFilter((prev) => normalizeSkillStageFilterAfterCreate(prev, payload.skill!.stage))
        setSkillSearch('')
        setSelectedSkillId(payload.skill.id)
        setVersionCacheById((prev) => ({ ...prev, [payload.skill!.id]: payload.skill! }))
      }
      await onChanged()
      if (payload.skill) {
        await onSkillSaved?.(payload.skill)
      }
      onNotify(`已克隆为独立自定义配方「${payload.skill?.name || `${source.name} · 副本`}」`, 'success')
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '克隆 Skill 失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleDeleteSkill = async (target: WorkflowSkillDTO) => {
    if (!canDeleteWorkflowSkill(target, canDeletePlatformCustomSkills) || busyAction) return
    const isSyncedPlatform = isSyncedPlatformCustomSkill(target)
    const isMultiVersion = !isSyncedPlatform && target.version > 1
    const confirmed = await confirmAction({
      title: isSyncedPlatform
        ? `删除平台自定义 Skill「${target.name}」？`
        : isMultiVersion
          ? `删除版本 v${target.version}（「${target.name}」）？`
          : `删除自定义 Skill「${target.name}」？`,
      message: isSyncedPlatform
        ? '将从平台公共 Skill 库移除此自定义副本（系统内置基线保持安全），使用该配方的模板与工作流将自动回退到当前阶段默认 Skill。'
        : isMultiVersion
          ? `仅删除当前 v${target.version} 快照，团队将自动回退到上一个可用版本（若存在官方 v1 将恢复官方默认）；运行中的历史快照不受影响。`
          : '删除后不可恢复；使用该配方的工作流与模板将自动回退到当前阶段默认 Skill。',
      confirmLabel: '确认删除',
      cancelLabel: '取消',
      danger: true,
    })
    if (!confirmed) return
    setBusyAction('delete-skill')
    try {
      const res = await apiFetch(`/api/batch-workflow/skills/${encodeURIComponent(target.id)}`, {
        method: 'DELETE',
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '删除 Skill 失败'))
      const payload = await res.json().catch(() => ({})) as {
        deletedIds?: string[]
        fallbackSkill?: WorkflowSkillDTO | null
      }
      const removedIds = Array.isArray(payload.deletedIds) && payload.deletedIds.length > 0
        ? payload.deletedIds
        : [target.id]
      const removedSet = new Set(removedIds)
      setVersionCacheById((prev) => {
        const next = { ...prev }
        for (const id of removedIds) delete next[id]
        if (payload.fallbackSkill) next[payload.fallbackSkill.id] = payload.fallbackSkill
        return next
      })
      setSkillVersions((prev) => prev.filter((v) => !removedSet.has(v.id)))
      setSelectedSkillId(payload.fallbackSkill && !removedSet.has(payload.fallbackSkill.id) ? payload.fallbackSkill.id : '')
      await onSkillDeleted?.({
        skill: target,
        deletedIds: removedIds,
        fallbackSkill: payload.fallbackSkill ?? null,
      })
      await onChanged()
      onNotify(
        isSyncedPlatform
          ? `已从平台移除自定义 Skill「${target.name}」`
          : isMultiVersion
            ? `已删除 v${target.version} 并回退至上一版本`
            : `已删除 Skill「${target.name}」`,
        'success',
      )
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '删除 Skill 失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const toggleAiChip = (chip: string) => {
    const active = aiSelectedChips.includes(chip)
    setAiSelectedChips((prev) => (active ? prev.filter((item) => item !== chip) : [...prev, chip]))
    setAiFeedback((prev) => {
      const trimmed = prev.trim()
      if (active) {
        return trimmed.split(/[；;。\n]+/).map((s) => s.trim()).filter((s) => s && s !== chip).join('；')
      }
      if (!trimmed) return chip
      if (trimmed.includes(chip)) return trimmed
      return `${trimmed}；${chip}`
    })
  }

  const handleStudioAiRefine = async () => {
    if (!selectedSkill || creatingSkill || aiRefining) return
    const trimmed = aiFeedback.trim()
    if (!trimmed) {
      onNotify('请先输入希望 AI 优化的方向或选择下方快捷建议。', 'error')
      return
    }
    setAiRefining(true)
    const targetSkillId = selectedSkill.id
    try {
      const res = await apiFetch('/api/batch-workflow/skills/refine', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          skillId: targetSkillId,
          feedback: trimmed,
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, 'AI 优化提示词失败'))
      const payload = await res.json() as { proposal?: SkillRefineProposal }
      if (!payload.proposal) throw new Error('AI 未返回有效优化方案，请重试。')
      if (selectedSkill?.id === targetSkillId) {
        setAiProposal(payload.proposal)
        onNotify('已生成 AI 提示词优化方案，请审阅改动对比后应用或发布。', 'success')
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'AI 优化提示词失败', 'error')
    } finally {
      setAiRefining(false)
    }
  }

  const applyAiProposalToEditor = () => {
    if (!aiProposal) return
    if (aiProposal.nextName?.trim()) setSkName(aiProposal.nextName.trim())
    if (aiProposal.nextDescription !== undefined) setSkDescription(aiProposal.nextDescription || '')
    setSkSystemPrompt(aiProposal.nextSystemPrompt)
    setSkFewShots(Array.isArray(aiProposal.nextFewShotExamples) ? aiProposal.nextFewShotExamples : [])
    setSkQcMinShots(aiProposal.nextQcRules?.minShots != null ? String(aiProposal.nextQcRules.minShots) : '')
    setSkQcMaxShots(aiProposal.nextQcRules?.maxShots != null ? String(aiProposal.nextQcRules.maxShots) : '')
    setSkQcMaxChars(aiProposal.nextQcRules?.maxChars != null ? String(aiProposal.nextQcRules.maxChars) : '')
    setSkQcMaxShotDur(aiProposal.nextQcRules?.maxShotDurationSec != null ? String(aiProposal.nextQcRules.maxShotDurationSec) : '')
    setSkQcRequired((aiProposal.nextQcRules?.requiredKeywords || []).join(', '))
    setSkQcForbidden((aiProposal.nextQcRules?.forbiddenKeywords || []).join(', '))
    setSkQcChecklist((aiProposal.nextQcRules?.checklist || []).join('\n'))
    setSkModelPrefs(aiProposal.nextModelPreferences ? { ...aiProposal.nextModelPreferences } : null)
    if (aiProposal.changeNote) setSkChangeNote(aiProposal.changeNote)
    setEditorSubTab('prompt')
    setShowLiveDiff(true)
    onNotify('已将 AI 优化方案填入编辑器，可继续微调后发布新版本。', 'info')
  }

  const restoreVersionIntoEditor = (ver: WorkflowSkillDTO) => {
    setSkSystemPrompt(ver.systemPrompt || '')
    setSkFewShots(Array.isArray(ver.fewShotExamples) ? ver.fewShotExamples : [])
    setSkQcMinShots(ver.qcRules?.minShots != null ? String(ver.qcRules.minShots) : '')
    setSkQcMaxShots(ver.qcRules?.maxShots != null ? String(ver.qcRules.maxShots) : '')
    setSkQcMaxChars(ver.qcRules?.maxChars != null ? String(ver.qcRules.maxChars) : '')
    setSkQcMaxShotDur(ver.qcRules?.maxShotDurationSec != null ? String(ver.qcRules.maxShotDurationSec) : '')
    setSkQcRequired((ver.qcRules?.requiredKeywords || []).join(', '))
    setSkQcForbidden((ver.qcRules?.forbiddenKeywords || []).join(', '))
    setSkQcChecklist((ver.qcRules?.checklist || []).join('\n'))
    setSkModelPrefs(ver.modelPreferences ? { ...ver.modelPreferences } : null)
    setSkChangeNote(`回滚恢复自 v${ver.version}`)
    setEditorSubTab('prompt')
    setShowLiveDiff(true)
    onNotify(`已将 v${ver.version} 内容载入编辑器，点击下方「发布新版本」即可生成恢复快照。`, 'info')
  }

  // -------- Template Mutations --------
  const startCreateNewTemplate = () => {
    const initialStages = buildDefaultTemplateStages(skills, WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE)
    const initialName = '自定义 5 步组合模板'
    const initialDesc = '按环节自由搭配已调优的 Skill 配方。'
    newTemplateBaselineRef.current = JSON.stringify({
      name: initialName,
      track: WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE,
      description: initialDesc,
      isDefault: false,
      stages: initialStages,
    })
    setCreatingTemplate(true)
    setSelectedTemplateId('')
    setTplName(initialName)
    setTplTrack(WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE)
    setTplDescription(initialDesc)
    setTplIsDefault(false)
    setTplStages(initialStages)
  }

  const updateTemplateStage = (stage: WorkflowStage, patch: Partial<WorkflowTemplateStageConfig>) => {
    setTplStages((prev) => prev.map((item) => (item.stage === stage ? { ...item, ...patch } : item)))
  }

  const handleSaveTemplate = async () => {
    if (busyAction) return
    if (!tplName.trim()) {
      onNotify('请填写赛道组合模板名称。', 'error')
      return
    }
    setBusyAction('save-template')
    try {
      if (creatingTemplate || !selectedTemplate) {
        const res = await apiFetch('/api/batch-workflow/templates', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: tplName.trim(),
            track: tplTrack,
            description: tplDescription.trim() || null,
            stages: tplStages,
            isDefault: tplIsDefault,
          }),
        })
        if (!res.ok) throw new Error(await readApiErrorMessage(res, '创建赛道模板失败'))
        const payload = await res.json() as { template?: WorkflowTemplateDTO }
        setCreatingTemplate(false)
        if (payload.template?.id) setSelectedTemplateId(payload.template.id)
        await onChanged()
        onNotify(`已创建赛道组合模板「${tplName.trim()}」`, 'success')
      } else {
        const res = await apiFetch(`/api/batch-workflow/templates/${encodeURIComponent(selectedTemplate.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: tplName.trim(),
            description: tplDescription.trim() || null,
            stages: tplStages,
            isDefault: tplIsDefault,
          }),
        })
        if (!res.ok) throw new Error(await readApiErrorMessage(res, '保存赛道模板失败'))
        await onChanged()
        onNotify(`已更新赛道组合模板「${tplName.trim()}」`, 'success')
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存赛道模板失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleCloneTemplate = async (source: WorkflowTemplateDTO) => {
    if (busyAction) return
    setBusyAction('clone-template')
    try {
      const res = await apiFetch('/api/batch-workflow/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: `${source.name} · 自定义版`,
          track: source.track,
          description: source.description,
          stages: source.stages,
          cloneFromTemplateId: source.id,
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '克隆模板失败'))
      const payload = await res.json() as { template?: WorkflowTemplateDTO }
      setCreatingTemplate(false)
      if (payload.template?.id) setSelectedTemplateId(payload.template.id)
      await onChanged()
      onNotify(`已克隆赛道组合模板「${payload.template?.name || source.name}」`, 'success')
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '克隆模板失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleDeleteTemplate = async (target: WorkflowTemplateDTO) => {
    if (target.isBuiltin || busyAction) return
    const confirmed = await confirmAction({
      title: `删除赛道组合模板「${target.name}」？`,
      message: '删除后不可恢复，新建作品时将不再显示此模板。',
      confirmLabel: '确认删除',
      cancelLabel: '取消',
      danger: true,
    })
    if (!confirmed) return
    setBusyAction('delete-template')
    try {
      const res = await apiFetch(`/api/batch-workflow/templates/${encodeURIComponent(target.id)}`, {
        method: 'DELETE',
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '删除模板失败'))
      setSelectedTemplateId('')
      await onChanged()
      onNotify(`已删除模板「${target.name}」`, 'success')
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '删除模板失败', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  if (!open) return null

  const skillSummaryOnly = !creatingSkill && Boolean(selectedSkill) && typeof selectedSkill?.systemPrompt !== 'string'
  const inputsDisabled = skillSummaryOnly
  const templateReadonly = !creatingTemplate && Boolean(selectedTemplate?.isBuiltin)
  const promptLinesCount = skSystemPrompt ? skSystemPrompt.split('\n').length : 0
  const currentDraftQc = buildSkillQcRules()
  const comparingVersion = comparingVersionId ? skillVersions.find((v) => v.id === comparingVersionId) || null : null
  const stageAiChips = STUDIO_AI_CHIPS[skStage] ?? STUDIO_AI_CHIPS.script_rewrite ?? []

  return (
    <ViewportDialogLayer>
      <div
        className="wf-modal-backdrop"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) void requestClose()
        }}
      >
        <div
          className="wf-modal wf-studio-modal"
          role="dialog"
          aria-modal="true"
          aria-label="系统提示词与 Skill 工作室"
          data-testid="wf-skill-studio-modal"
        >
          {/* Studio Header */}
          <div className="wf-modal-head wf-studio-head">
            <div className="wf-studio-head-left">
              <div className="wf-modal-title">
                <span className="wf-studio-badge-icon" aria-hidden="true">
                  <AppIcon name="sparkles" className="h-4 w-4" />
                </span>
                <span>系统提示词 &amp; Skill 工作室</span>
              </div>
              <div className="wf-mode-pill" role="tablist" aria-label="工作室视图切换">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'skills'}
                  className={`wf-mode-pill-btn${activeTab === 'skills' ? ' is-active' : ''}`}
                  onClick={() => {
                    if (activeTab === 'skills') return
                    void (async () => {
                      const ok = await confirmDiscardIfDirty('templates')
                      if (!ok) return
                      setActiveTab('skills')
                    })()
                  }}
                >
                  <AppIcon name="sparklesAlt" className="h-3.5 w-3.5" />
                  <span>提示词 &amp; Skill</span>
                  <span className="wf-num opacity-75">{visibleSkills.length}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'templates'}
                  className={`wf-mode-pill-btn${activeTab === 'templates' ? ' is-active' : ''}`}
                  onClick={() => {
                    if (activeTab === 'templates') return
                    void (async () => {
                      const ok = await confirmDiscardIfDirty('skills')
                      if (!ok) return
                      setActiveTab('templates')
                    })()
                  }}
                >
                  <AppIcon name="clapperboard" className="h-3.5 w-3.5" />
                  <span>赛道组合模板</span>
                  <span className="wf-num opacity-75">{templates.length}</span>
                </button>
              </div>
            </div>

            <div className="wf-studio-head-right">
              {activeTab === 'skills' && !creatingSkill && selectedSkill ? (
                <button
                  type="button"
                  className={`wf-btn wf-btn-sm ${aiPaneOpen ? 'wf-btn-subtle is-pressed' : 'wf-btn-ghost'}`}
                  aria-pressed={aiPaneOpen}
                  data-testid="wf-studio-ai-toggle"
                  onClick={() => setAiPaneOpen((v) => !v)}
                >
                  <AppIcon name="sparkles" className="h-3.5 w-3.5" />
                  <span>AI 优化助手</span>
                </button>
              ) : null}
              <button
                type="button"
                className="wf-btn wf-btn-icon wf-btn-sm wf-btn-ghost"
                disabled={Boolean(busyAction) || aiRefining}
                onClick={() => void requestClose()}
                aria-label="关闭工作室"
              >
                <AppIcon name="close" className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Tab 1: System Prompts & Skills (3-Pane Studio) */}
          {activeTab === 'skills' ? (
            <div className={`wf-studio-body${aiPaneOpen && !creatingSkill && selectedSkill ? ' has-ai-pane' : ''}`}>
              {/* Left Rail: Grouped Catalog */}
              <aside className="wf-modal-sidebar wf-studio-catalog" aria-label="Skill 目录">
                <div className="wf-studio-search-row">
                  <input
                    className="wf-input wf-input-sm"
                    type="search"
                    value={skillSearch}
                    onChange={(event) => setSkillSearch(event.target.value)}
                    placeholder="搜名称、slug、提示词关键词…"
                    aria-label="搜索系统提示词或 Skill"
                  />
                  <button
                    type="button"
                    className="wf-btn wf-btn-sm wf-btn-primary shrink-0"
                    data-testid="wf-studio-new-skill"
                    disabled={Boolean(busyAction)}
                    onClick={() => {
                      void (async () => {
                        const ok = await confirmDiscardIfDirty('skills')
                        if (!ok) return
                        startCreateNewSkill()
                      })()
                    }}
                    title="新建自定义 Skill"
                    aria-label="新建自定义 Skill"
                  >
                    <AppIcon name="plus" className="h-3.5 w-3.5" />
                    <span>新建</span>
                  </button>
                </div>

                {/* 4-Stage Skill Filter Chips (S5 video_gen uses model settings directly) */}
                <div className="wf-feedback-chips">
                  <button
                    type="button"
                    className={`wf-feedback-chip${stageFilter === 'all' ? ' is-active' : ''}`}
                    onClick={() => setStageFilter('all')}
                  >
                    全部 ({visibleSkills.length})
                  </button>
                  {SKILL_LIBRARY_STAGES.map((stage) => (
                    <button
                      key={stage}
                      type="button"
                      data-stage={stage}
                      className={`wf-feedback-chip${stageFilter === stage ? ' is-active' : ''}`}
                      onClick={() => setStageFilter(stage)}
                    >
                      {WORKFLOW_STAGE_META[stage].shortLabel}
                    </button>
                  ))}
                </div>

                {/* Skill List */}
                <div className="wf-studio-nav-list">
                  {loading && filteredSkills.length === 0 ? (
                    <div className="wf-dock-readonly flex items-center gap-2">
                      <span className="wf-spinner" style={{ width: 14, height: 14 }} />
                      <span>正在加载系统提示词与 Skill 目录…</span>
                    </div>
                  ) : filteredSkills.length === 0 ? (
                    <div className="wf-dock-readonly">当前筛选下暂无匹配的 Skill。</div>
                  ) : (
                    filteredSkills.map((sk) => {
                      const active = !creatingSkill && selectedSkill?.slug === sk.slug && selectedSkill?.stage === sk.stage
                      return (
                        <button
                          key={sk.id}
                          type="button"
                          data-stage={sk.stage}
                          className={`wf-studio-nav-item${active ? ' is-active' : ''}`}
                          onClick={() => {
                            if (!creatingSkill && selectedSkill?.id === sk.id) return
                            void (async () => {
                              const ok = await confirmDiscardIfDirty('skills')
                              if (!ok) return
                              pendingInitialSelectionRef.current = false
                              setCreatingSkill(false)
                              setSelectedSkillId(sk.id)
                            })()
                          }}
                        >
                          <div className="wf-studio-nav-top">
                            <span className="wf-badge is-stage">{WORKFLOW_STAGE_META[sk.stage].code}</span>
                            <span className="wf-studio-nav-title">{sk.name}</span>
                          </div>
                          <div className="wf-studio-nav-meta">
                            <span className="wf-badge is-muted wf-num">v{sk.version}</span>
                            <span className={`wf-badge ${sk.isBuiltin ? (isSyncedPlatformCustomSkill(sk) ? 'is-accent' : 'is-info') : 'is-accent'}`}>
                              {sk.isBuiltin ? (isSyncedPlatformCustomSkill(sk) ? '平台自定义' : '官方内置') : '团队版'}
                            </span>
                            {sk.isDefault ? <span className="wf-badge is-success">默认</span> : null}
                            {typeof sk.systemPrompt === 'string' ? (
                              <span className="wf-studio-nav-chars wf-num">{sk.systemPrompt.length}字</span>
                            ) : null}
                          </div>
                        </button>
                      )
                    })
                  )}
                </div>
              </aside>

              {/* Center Workspace: Tabbed Editor */}
              <section className="wf-modal-main wf-studio-editor" data-stage={skStage}>
                {loading && !creatingSkill && !selectedSkill ? (
                  <div className="wf-empty">
                    <span className="wf-spinner" style={{ width: 22, height: 22 }} />
                    <div className="wf-empty-title">正在加载提示词工作室…</div>
                    <div className="wf-empty-desc">正在读取 S1–S4 的系统提示词、Few-Shot 范例与赛道组合模板。</div>
                  </div>
                ) : !creatingSkill && !selectedSkill ? (
                  <div className="wf-empty">
                    <div className="wf-empty-icon"><AppIcon name="sparkles" className="h-5 w-5" /></div>
                    <div className="wf-empty-title">选择一个 Skill 开始编辑系统提示词</div>
                    <div className="wf-empty-desc">支持管理 S1–S4 的系统提示词、Few-Shot 范例、质检规则、模型偏好与历史版本。</div>
                    <div className="wf-empty-actions">
                      <button
                        type="button"
                        className="wf-btn wf-btn-primary wf-btn-sm"
                        data-testid="wf-studio-empty-new-skill"
                        onClick={startCreateNewSkill}
                      >
                        <AppIcon name="plus" className="h-3.5 w-3.5" />
                        <span>新建自定义 Skill</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    {/* Identity & Action Bar */}
                    <div className="wf-studio-editor-head">
                      <div className="wf-studio-identity">
                        <span className="wf-badge is-stage">{WORKFLOW_STAGE_META[skStage].label}</span>
                        {creatingSkill ? (
                          <span className="wf-badge is-accent">新建自定义 Skill</span>
                        ) : selectedSkill ? (
                          <>
                            <span className="wf-badge is-accent wf-num">v{selectedSkill.version}</span>
                            <span className={`wf-badge ${selectedSkill.isBuiltin ? (isSyncedPlatformCustomSkill(selectedSkill) ? 'is-accent' : 'is-info') : 'is-success'}`}>
                              {selectedSkill.isBuiltin
                                ? (isSyncedPlatformCustomSkill(selectedSkill) ? '平台自定义' : '官方基线')
                                : '团队版本'}
                            </span>
                            {isViewingHistoricalVersion ? (
                              <span className="wf-badge is-warning">历史快照</span>
                            ) : null}
                            <button
                              type="button"
                              className="wf-studio-slug-chip wf-mono"
                              title="点击复制 Skill Slug"
                              onClick={() => {
                                void navigator.clipboard?.writeText(selectedSkill.slug).catch(() => {})
                                onNotify(`已复制标识：${selectedSkill.slug}`, 'info')
                              }}
                            >
                              {selectedSkill.slug}
                            </button>
                          </>
                        ) : null}
                        {isSkillDirty ? (
                          <span className="wf-studio-dirty-pill">
                            {isContentDirty ? '未发布修改' : '未保存修改'}
                          </span>
                        ) : null}
                      </div>

                      {!creatingSkill && selectedSkill ? (
                        <div className="wf-studio-editor-actions">
                          {onApplySkillToCurrentRun ? (
                            <button
                              type="button"
                              className="wf-btn wf-btn-xs wf-btn-stage"
                              data-testid="wf-studio-apply-to-run"
                              disabled={Boolean(busyAction)}
                              title="立即将此 Skill 绑定到当前打开项目的对应环节"
                              onClick={() => void onApplySkillToCurrentRun(selectedSkill)}
                            >
                              <AppIcon name="check" className="h-3 w-3" />
                              <span>应用到当前项目</span>
                            </button>
                          ) : null}
                          {canOpenStageTrial && onOpenStageTrial ? (
                            <button
                              type="button"
                              className="wf-btn wf-btn-xs wf-btn-subtle"
                              title="切回工作台打开本环节 A/B 锁上游试跑面板"
                              onClick={() => {
                                void (async () => {
                                  const ok = await confirmDiscardIfDirty('skills')
                                  if (!ok) return
                                  onClose()
                                  onOpenStageTrial(selectedSkill.stage)
                                })()
                              }}
                            >
                              <AppIcon name="arrowRight" className="h-3 w-3" />
                              <span>去工作台 A/B 试跑</span>
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="wf-btn wf-btn-xs wf-btn-subtle"
                            data-testid="wf-studio-clone-skill"
                            disabled={Boolean(busyAction)}
                            onClick={() => void handleCloneSkill(selectedSkill)}
                          >
                            <AppIcon name="copy" className="h-3.5 w-3.5" />
                            <span>另存副本</span>
                          </button>
                          {canDeleteWorkflowSkill(selectedSkill, canDeletePlatformCustomSkills) ? (
                            <button
                              type="button"
                              className="wf-btn wf-btn-xs wf-btn-danger"
                              data-testid="wf-studio-delete-skill"
                              disabled={Boolean(busyAction)}
                              onClick={() => void handleDeleteSkill(selectedSkill)}
                            >
                              <AppIcon name="trash" className="h-3.5 w-3.5" />
                              <span>{getDeleteSkillActionLabel(selectedSkill)}</span>
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    {/* Segmented Sub-Tabs */}
                    <div className="wf-studio-subtabs" role="tablist" aria-label="Skill 编辑分区">
                      {([
                        { id: 'prompt' as const, label: '系统提示词', badge: `${skSystemPrompt.length}字` },
                        { id: 'fewshot' as const, label: 'Few-Shot 范例', badge: skFewShots.length > 0 ? String(skFewShots.length) : undefined },
                        { id: 'qc' as const, label: '质检规则', badge: currentDraftQc ? '已配置' : undefined },
                        { id: 'model' as const, label: '模型偏好', badge: skModelPrefs ? '已定制' : undefined },
                        ...(!creatingSkill && selectedSkill
                          ? [{ id: 'history' as const, label: '版本历史', badge: `v${selectedSkill.version}` }]
                          : []),
                      ]).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={editorSubTab === tab.id}
                          className={`wf-studio-subtab${editorSubTab === tab.id ? ' is-active' : ''}`}
                          onClick={() => setEditorSubTab(tab.id)}
                        >
                          <span>{tab.label}</span>
                          {tab.badge ? <span className="wf-studio-subtab-badge wf-num">{tab.badge}</span> : null}
                        </button>
                      ))}
                    </div>

                    {/* Calm Status Notices */}
                    {!creatingSkill && selectedSkill?.isBuiltin ? (
                      <div className="wf-studio-notice is-info" role="note">
                        <AppIcon name="sparkles" className="h-4 w-4 shrink-0" />
                        <div>
                          {isSyncedPlatformCustomSkill(selectedSkill) ? (
                            <>
                              <strong>已同步的平台自定义 Skill（v{selectedSkill.version}）</strong>
                              <p>
                                直接修改下方提示词或元信息可派生团队版本继续迭代；如不再需要此平台自定义配方，也可点击上方「删除平台副本」安全移除（不影响官方内置基线）。
                              </p>
                            </>
                          ) : (
                            <>
                              <strong>编辑即派生 · 官方 v{selectedSkill.version} 永久保留只读</strong>
                              <p>
                                可直接修改下方的系统提示词、范例、质检或模型偏好；点击底部「派生团队版 v{selectedSkill.version + 1}」即可自动覆盖团队默认版本，随时可在「版本历史」一键切回官方 v1。
                              </p>
                            </>
                          )}
                        </div>
                      </div>
                    ) : null}

                    {skillSummaryOnly ? (
                      <div className="wf-dock-readonly" role="note">
                        当前账号无权限查看完整提示词内容（仅返回摘要），编辑与发布已禁用。如需调优，请联系管理员。
                      </div>
                    ) : null}

                    {skillSaveError ? (
                      <div className="wf-skill-error" role="alert">
                        <AppIcon name="alert" className="h-3.5 w-3.5" />
                        <span>{skillSaveError}</span>
                        <button
                          type="button"
                          className="wf-btn wf-btn-xs wf-btn-ghost"
                          onClick={() => setSkillSaveError(null)}
                          aria-label="清除错误提示"
                        >
                          <AppIcon name="close" className="h-3 w-3" />
                        </button>
                      </div>
                    ) : null}

                    {/* Sub-Tab 1: System Prompt & Identity */}
                    {editorSubTab === 'prompt' ? (
                      <div className="wf-studio-pane-stack">
                        <div className="wf-field-row">
                          <label className="wf-field">
                            <span className="wf-label">Skill 名称</span>
                            <input
                              className="wf-input wf-input-sm"
                              data-testid="wf-studio-skill-name"
                              disabled={inputsDisabled}
                              value={skName}
                              onChange={(event) => setSkName(event.target.value)}
                              placeholder="例如：强反转带货洗稿 · 精简版"
                            />
                          </label>
                          <label className="wf-field">
                            <span className="wf-label">适用赛道 / 所属环节</span>
                            <div className="wf-studio-inline-selects">
                              <select
                                className="wf-select wf-select-sm"
                                data-testid="wf-studio-skill-track"
                                disabled={inputsDisabled || !creatingSkill}
                                value={skTrack}
                                aria-label="适用赛道"
                                onChange={(event) => setSkTrack(event.target.value)}
                              >
                                {buildSelectableSkillTracks(WORKFLOW_TRACKS, WORKFLOW_TRACK_LABELS, skTrack).map((track) => (
                                  <option key={track.value} value={track.value}>
                                    {track.label}
                                  </option>
                                ))}
                              </select>
                              <select
                                className="wf-select wf-select-sm"
                                data-testid="wf-studio-skill-stage"
                                disabled={!creatingSkill}
                                value={skStage}
                                aria-label="所属环节"
                                onChange={(event) => {
                                  const nextStage = event.target.value as WorkflowStage
                                  setSkStage(nextStage)
                                  if (
                                    creatingSkill
                                    && skName === newSkillBaselineRef.current.name
                                    && skSystemPrompt === newSkillBaselineRef.current.prompt
                                  ) {
                                    const nextDefaults = buildCreateSkillDefaults(nextStage)
                                    newSkillBaselineRef.current = nextDefaults
                                    setSkName(nextDefaults.name)
                                    setSkSystemPrompt(nextDefaults.prompt)
                                  }
                                }}
                              >
                                {SKILL_LIBRARY_STAGES.map((stage) => (
                                  <option key={stage} value={stage}>
                                    {WORKFLOW_STAGE_META[stage].code} · {WORKFLOW_STAGE_META[stage].shortLabel}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </label>
                        </div>

                        <div className="wf-studio-meta-desc-row">
                          <label className="wf-field flex-1">
                            <span className="wf-label">配方定位说明</span>
                            <input
                              className="wf-input wf-input-sm"
                              disabled={inputsDisabled}
                              value={skDescription}
                              onChange={(event) => setSkDescription(event.target.value)}
                              placeholder="简明描述该配方的风格特点与适用场景"
                            />
                          </label>
                          <label className="wf-studio-default-toggle">
                            <input
                              type="checkbox"
                              role="switch"
                              className="wf-switch"
                              data-testid="wf-studio-skill-default"
                              disabled={inputsDisabled}
                              checked={skIsDefault}
                              onChange={(event) => setSkIsDefault(event.target.checked)}
                            />
                            <span>设为默认</span>
                          </label>
                        </div>

                        {/* System Prompt Editor Card */}
                        <div className="wf-studio-prompt-card">
                          <div className="wf-studio-prompt-bar">
                            <div className="flex items-center gap-2">
                              <span className="wf-label" style={{ marginBottom: 0 }}>System Prompt 系统提示词</span>
                              <span className="wf-field-hint wf-num">{skSystemPrompt.length} 字 · {promptLinesCount} 行</span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              {!creatingSkill && selectedSkill && isSkillDirty ? (
                                <>
                                  <button
                                    type="button"
                                    className={`wf-btn wf-btn-xs ${showLiveDiff ? 'wf-btn-stage' : 'wf-btn-ghost'}`}
                                    onClick={() => setShowLiveDiff((v) => !v)}
                                  >
                                    <AppIcon name="eye" className="h-3 w-3" />
                                    <span>{showLiveDiff ? '返回编辑' : '对比改动'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="wf-btn wf-btn-xs wf-btn-ghost"
                                    onClick={() => hydrateSkillFields(selectedSkill)}
                                  >
                                    <AppIcon name="refresh" className="h-3 w-3" />
                                    <span>还原</span>
                                  </button>
                                </>
                              ) : null}
                              <button
                                type="button"
                                className="wf-btn wf-btn-xs wf-btn-ghost"
                                onClick={() => {
                                  void navigator.clipboard?.writeText(skSystemPrompt).catch(() => {})
                                  onNotify('已复制 System Prompt', 'info')
                                }}
                              >
                                <AppIcon name="copy" className="h-3 w-3" />
                                <span>复制</span>
                              </button>
                            </div>
                          </div>

                          {showLiveDiff && selectedSkill ? (
                            <div className="wf-studio-diff-wrap">
                              <SkillConfigDiffSummary
                                before={selectedSkill}
                                after={{
                                  name: skName,
                                  description: skDescription,
                                  fewShotExamples: skFewShots,
                                  qcRules: currentDraftQc,
                                  modelPreferences: skModelPrefs,
                                }}
                              />
                              <PromptDiffViewer
                                before={selectedSkill.systemPrompt || ''}
                                after={skSystemPrompt}
                                beforeLabel={`当前 v${selectedSkill.version}`}
                                afterLabel="本次修改草稿"
                                maxHeight={380}
                              />
                            </div>
                          ) : (
                            <textarea
                              className="wf-textarea wf-mono wf-studio-prompt-textarea"
                              data-testid="wf-studio-skill-prompt"
                              rows={14}
                              disabled={inputsDisabled}
                              value={skSystemPrompt}
                              placeholder="在此编写该环节的系统提示词（角色定义、输出铁律、JSON Schema 约束等）…"
                              onChange={(event) => setSkSystemPrompt(event.target.value)}
                            />
                          )}
                        </div>
                      </div>
                    ) : null}

                    {/* Sub-Tab 2: Few-Shot Examples */}
                    {editorSubTab === 'fewshot' ? (
                      <div className="wf-studio-pane-stack">
                        <div className="wf-dock-section-title">
                          <span>高质量 Few-Shot 范例（自动拼接到 System Prompt 尾部）</span>
                          {!inputsDisabled ? (
                            <button
                              type="button"
                              className="wf-btn wf-btn-xs wf-btn-subtle"
                              onClick={() => setSkFewShots((prev) => [...prev, { title: `范例 ${prev.length + 1}`, input: '', output: '' }])}
                            >
                              <AppIcon name="plus" className="h-3 w-3" />
                              <span>添加范例</span>
                            </button>
                          ) : null}
                        </div>
                        {skFewShots.length === 0 ? (
                          <div className="wf-empty" style={{ minHeight: 200 }}>
                            <div className="wf-empty-title">暂无 Few-Shot 范例</div>
                            <div className="wf-empty-desc">添加 1–2 组真实「输入 → 理想 JSON 输出」标杆范例，能显著稳定模型文风与结构。</div>
                          </div>
                        ) : (
                          skFewShots.map((ex, idx) => (
                            <div key={idx} className="wf-card wf-studio-fewshot-card">
                              <div className="wf-studio-fewshot-head">
                                <span className="wf-badge is-muted wf-num">#{idx + 1}</span>
                                <input
                                  className="wf-input wf-input-sm flex-1"
                                  disabled={inputsDisabled}
                                  placeholder="范例标题（如：高反转精华带货范例）"
                                  value={ex.title}
                                  onChange={(event) => {
                                    const v = event.target.value
                                    setSkFewShots((prev) => prev.map((it, i) => (i === idx ? { ...it, title: v } : it)))
                                  }}
                                />
                                {!inputsDisabled ? (
                                  <button
                                    type="button"
                                    className="wf-btn wf-btn-icon wf-btn-xs wf-btn-danger"
                                    onClick={() => setSkFewShots((prev) => prev.filter((_, i) => i !== idx))}
                                    aria-label="移除范例"
                                  >
                                    <AppIcon name="trash" className="h-3 w-3" />
                                  </button>
                                ) : null}
                              </div>
                              <div className="wf-field-row">
                                <label className="wf-field">
                                  <span className="wf-label">示例输入</span>
                                  <textarea
                                    className="wf-textarea"
                                    rows={4}
                                    disabled={inputsDisabled}
                                    placeholder="输入梗概或参数…"
                                    value={ex.input}
                                    onChange={(event) => {
                                      const v = event.target.value
                                      setSkFewShots((prev) => prev.map((it, i) => (i === idx ? { ...it, input: v } : it)))
                                    }}
                                  />
                                </label>
                                <label className="wf-field">
                                  <span className="wf-label">理想输出</span>
                                  <textarea
                                    className="wf-textarea wf-mono"
                                    rows={4}
                                    disabled={inputsDisabled}
                                    placeholder="期望的 JSON 或文本结构…"
                                    value={ex.output}
                                    onChange={(event) => {
                                      const v = event.target.value
                                      setSkFewShots((prev) => prev.map((it, i) => (i === idx ? { ...it, output: v } : it)))
                                    }}
                                  />
                                </label>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    ) : null}

                    {/* Sub-Tab 3: Structured QC Rules */}
                    {editorSubTab === 'qc' ? (
                      <div className="wf-studio-pane-stack">
                        <div className="wf-studio-notice">
                          <AppIcon name="check" className="h-4 w-4 shrink-0" />
                          <div>
                            <strong>自动质检与自纠机制</strong>
                            <p>
                              镜头数、字数、单镜时长与关键词规则由系统自动校验，不通过时会自动触发一次 LLM 精准自纠；下方「质检自查清单」会注入系统提示词引导生成，不会导致硬性拦截报错。
                            </p>
                          </div>
                        </div>

                        <div className="wf-studio-qc-grid">
                          <label className="wf-field">
                            <span className="wf-label">最少镜头/场次</span>
                            <input className="wf-input wf-input-sm wf-num" type="number" min={1} disabled={inputsDisabled} value={skQcMinShots} onChange={(e) => setSkQcMinShots(e.target.value)} placeholder="如 4" />
                          </label>
                          <label className="wf-field">
                            <span className="wf-label">最多镜头/场次</span>
                            <input className="wf-input wf-input-sm wf-num" type="number" min={1} disabled={inputsDisabled} value={skQcMaxShots} onChange={(e) => setSkQcMaxShots(e.target.value)} placeholder="如 8" />
                          </label>
                          <label className="wf-field">
                            <span className="wf-label">最大字数上限</span>
                            <input className="wf-input wf-input-sm wf-num" type="number" min={1} disabled={inputsDisabled} value={skQcMaxChars} onChange={(e) => setSkQcMaxChars(e.target.value)} placeholder="如 900" />
                          </label>
                          <label className="wf-field">
                            <span className="wf-label">单镜上限（秒）</span>
                            <input className="wf-input wf-input-sm wf-num" type="number" min={1} disabled={inputsDisabled} value={skQcMaxShotDur} onChange={(e) => setSkQcMaxShotDur(e.target.value)} placeholder="如 10" />
                          </label>
                        </div>

                        <div className="wf-field-row">
                          <label className="wf-field">
                            <span className="wf-label">必含关键词（逗号分隔）</span>
                            <input className="wf-input wf-input-sm" disabled={inputsDisabled} value={skQcRequired} onChange={(e) => setSkQcRequired(e.target.value)} placeholder="如：左下角, 实测" />
                          </label>
                          <label className="wf-field">
                            <span className="wf-label">违禁词拦截（逗号分隔）</span>
                            <input className="wf-input wf-input-sm" disabled={inputsDisabled} value={skQcForbidden} onChange={(e) => setSkQcForbidden(e.target.value)} placeholder="如：绝对第一, 根治, 100%有效" />
                          </label>
                        </div>

                        <label className="wf-field">
                          <span className="wf-label">提示词自查清单（每行一条，注入系统提示词引导自检）</span>
                          <textarea
                            className="wf-textarea"
                            rows={5}
                            disabled={inputsDisabled}
                            value={skQcChecklist}
                            placeholder={'前3秒必须出现明确视觉或台词冲突\n禁止出现书面广告腔'}
                            onChange={(e) => setSkQcChecklist(e.target.value)}
                          />
                        </label>
                      </div>
                    ) : null}

                    {/* Sub-Tab 4: Model Preferences */}
                    {editorSubTab === 'model' ? (
                      <div className="wf-studio-pane-stack">
                        <SkillModelPreferencesEditor
                          stage={skStage}
                          value={skModelPrefs}
                          disabled={inputsDisabled}
                          textModels={textModels}
                          imageModels={imageModels}
                          videoModels={videoModels}
                          onChange={setSkModelPrefs}
                        />
                      </div>
                    ) : null}

                    {/* Sub-Tab 5: Version History & Diff */}
                    {editorSubTab === 'history' && selectedSkill ? (
                      <div className="wf-studio-pane-stack">
                        <div className="wf-dock-section-title">
                          <span>不可变版本历史（{skillVersions.length} 条）</span>
                          <span className="wf-field-hint">支持任意历史版本预览、对比差异与一键恢复</span>
                        </div>
                        {versionsLoading ? (
                          <div className="wf-shimmer wf-skeleton-block" style={{ height: 76 }} />
                        ) : (
                          <div className="wf-version-timeline">
                            {skillVersions.map((ver) => {
                              const isCurrent = ver.id === selectedSkill.id
                              const isComparing = comparingVersionId === ver.id
                              return (
                                <div key={ver.id} className={`wf-version-row${isCurrent ? ' is-current' : ''}`}>
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <span className="wf-badge is-accent wf-num">v{ver.version}</span>
                                      <strong className="text-[12.5px]">{ver.name}</strong>
                                      <span className={`wf-badge ${ver.isBuiltin ? 'is-info' : 'is-muted'}`}>
                                        {ver.isBuiltin ? '官方内置' : '团队发布'}
                                      </span>
                                      {isCurrent ? <span className="wf-badge is-success">当前查看</span> : null}
                                      <span className="wf-field-hint wf-num">{formatDateTime(ver.updatedAt || ver.createdAt)}</span>
                                    </div>
                                    <div className="wf-field-hint mt-1">
                                      {ver.changeNote || (ver.isBuiltin ? '官方内置基线版本' : '配方发布快照')}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                                    {!isCurrent ? (
                                      <>
                                        <button
                                          type="button"
                                          className={`wf-btn wf-btn-xs ${isComparing ? 'wf-btn-stage' : 'wf-btn-ghost'}`}
                                          onClick={() => setComparingVersionId((cur) => (cur === ver.id ? null : ver.id))}
                                        >
                                          {isComparing ? '收起对比' : '对比当前'}
                                        </button>
                                        <button
                                          type="button"
                                          className="wf-btn wf-btn-xs wf-btn-subtle"
                                          onClick={() => {
                                            void (async () => {
                                              const ok = await confirmDiscardIfDirty('skills')
                                              if (!ok) return
                                              setSelectedSkillId(ver.id)
                                              setEditorSubTab('prompt')
                                            })()
                                          }}
                                        >
                                          查看该版本
                                        </button>
                                        {!inputsDisabled ? (
                                          <button
                                            type="button"
                                            className="wf-btn wf-btn-xs wf-btn-subtle"
                                            title="将此历史版本的完整内容载入编辑器，准备发布为新版本"
                                            onClick={() => restoreVersionIntoEditor(ver)}
                                          >
                                            载入恢复
                                          </button>
                                        ) : null}
                                      </>
                                    ) : null}
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        )}

                        {comparingVersion ? (
                          <div className="wf-studio-diff-wrap">
                            <SkillConfigDiffSummary before={comparingVersion} after={selectedSkill} />
                            <PromptDiffViewer
                              before={comparingVersion.systemPrompt || ''}
                              after={selectedSkill.systemPrompt || ''}
                              beforeLabel={`历史 v${comparingVersion.version}`}
                              afterLabel={`当前 v${selectedSkill.version}`}
                              maxHeight={300}
                            />
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </>
                )}
              </section>

              {/* Right Collapsible Rail: AI Prompt Optimization Assistant */}
              {aiPaneOpen && !creatingSkill && selectedSkill ? (
                <aside className="wf-studio-ai-pane" aria-label="AI 提示词优化助手" data-testid="wf-studio-ai-pane">
                  <div className="wf-studio-ai-head">
                    <div className="flex items-center gap-2">
                      <AppIcon name="sparkles" className="h-3.5 w-3.5 text-[var(--fos-primary-text)]" />
                      <strong>AI 提示词优化助手</strong>
                    </div>
                    <span className="wf-field-hint">自动保 Schema</span>
                  </div>

                  <div className="wf-studio-ai-body">
                    <div className="wf-feedback-chips">
                      {stageAiChips.map((chip) => (
                        <button
                          key={chip}
                          type="button"
                          className={`wf-feedback-chip${aiSelectedChips.includes(chip) ? ' is-active' : ''}`}
                          onClick={() => toggleAiChip(chip)}
                        >
                          {chip}
                        </button>
                      ))}
                    </div>

                    <textarea
                      className="wf-textarea wf-studio-ai-input"
                      rows={4}
                      disabled={inputsDisabled || aiRefining}
                      value={aiFeedback}
                      placeholder="描述你希望优化的问题或风格目标（例如：让前 3 秒冲突更有画面感、台词更口语、禁止输出空泛心理描写…）"
                      onChange={(e) => setAiFeedback(e.target.value)}
                    />

                    <button
                      type="button"
                      className="wf-btn wf-btn-stage wf-btn-sm w-full justify-center"
                      data-testid="wf-studio-ai-generate"
                      disabled={inputsDisabled || aiRefining || !aiFeedback.trim()}
                      onClick={() => void handleStudioAiRefine()}
                    >
                      {aiRefining ? <span className="wf-spinner" /> : <AppIcon name="sparkles" className="h-3.5 w-3.5" />}
                      <span>{aiRefining ? 'AI 正在诊断并重写提示词…' : '生成 AI 优化方案'}</span>
                    </button>

                    {aiProposal ? (
                      <div className="wf-studio-ai-result">
                        <div className="wf-studio-ai-result-head">
                          <span className="wf-badge is-success">优化方案就绪</span>
                          <span className="wf-field-hint wf-num">{aiProposal.modelKey}</span>
                        </div>
                        <ul className="wf-studio-ai-summary">
                          {aiProposal.changeSummary.map((item, idx) => (
                            <li key={idx}>{item}</li>
                          ))}
                        </ul>
                        <SkillConfigDiffSummary
                          before={selectedSkill}
                          after={{
                            name: aiProposal.nextName ?? selectedSkill.name,
                            description: aiProposal.nextDescription ?? selectedSkill.description,
                            fewShotExamples: aiProposal.nextFewShotExamples ?? selectedSkill.fewShotExamples,
                            qcRules: aiProposal.nextQcRules ?? selectedSkill.qcRules,
                            modelPreferences: aiProposal.nextModelPreferences ?? selectedSkill.modelPreferences,
                          }}
                        />
                        <PromptDiffViewer
                          before={selectedSkill.systemPrompt || ''}
                          after={aiProposal.nextSystemPrompt}
                          beforeLabel={`当前 v${selectedSkill.version}`}
                          afterLabel="AI 建议"
                          maxHeight={220}
                          compact
                        />
                        <div className="wf-studio-ai-actions">
                          <button
                            type="button"
                            className="wf-btn wf-btn-subtle wf-btn-xs flex-1 justify-center"
                            onClick={applyAiProposalToEditor}
                          >
                            填入编辑器微调
                          </button>
                          <button
                            type="button"
                            className="wf-btn wf-btn-primary wf-btn-xs flex-1 justify-center"
                            disabled={Boolean(busyAction)}
                            onClick={() => void handleSaveSkill(aiProposal)}
                          >
                            <AppIcon name="check" className="h-3 w-3" />
                            <span>直接发布 v{selectedSkill.version + 1}</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="wf-studio-ai-hint">
                        AI 会在完整保留下游 JSON Schema 铁律的前提下，针对你的要求精准升级系统提示词、范例与质检约束，并生成可审阅的逐行 Diff。
                      </div>
                    )}
                  </div>
                </aside>
              ) : null}
            </div>
          ) : (
            /* Tab 2: Track Templates */
            <div className="wf-modal-split">
              <div className="wf-modal-sidebar">
                <button
                  type="button"
                  className="wf-btn wf-btn-sm wf-btn-primary"
                  disabled={Boolean(busyAction)}
                  onClick={() => {
                    void (async () => {
                      const ok = await confirmDiscardIfDirty('templates')
                      if (!ok) return
                      startCreateNewTemplate()
                    })()
                  }}
                >
                  <AppIcon name="plus" className="h-3.5 w-3.5" />
                  <span>新建赛道组合模板</span>
                </button>

                <div className="wf-studio-nav-list">
                  {templates.map((tpl) => {
                    const active = !creatingTemplate && selectedTemplate?.id === tpl.id
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        className={`wf-studio-nav-item${active ? ' is-active' : ''}`}
                        onClick={() => {
                          if (!creatingTemplate && selectedTemplate?.id === tpl.id) return
                          void (async () => {
                            const ok = await confirmDiscardIfDirty('templates')
                            if (!ok) return
                            setCreatingTemplate(false)
                            setSelectedTemplateId(tpl.id)
                          })()
                        }}
                      >
                        <div className="wf-studio-nav-top">
                          <span className="wf-studio-nav-title">{tpl.name}</span>
                        </div>
                        <div className="wf-studio-nav-meta">
                          <span className="wf-badge is-warning">{WORKFLOW_TRACK_LABELS[tpl.track] || tpl.track}</span>
                          <span className={`wf-badge ${tpl.isBuiltin ? 'is-info' : 'is-accent'}`}>
                            {tpl.isBuiltin ? '官方内置' : '自定义'}
                          </span>
                          {tpl.isDefault ? <span className="wf-badge is-success">默认</span> : null}
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="wf-modal-main">
                {!creatingTemplate && !selectedTemplate ? (
                  <div className="wf-empty">
                    <div className="wf-empty-icon"><AppIcon name="clapperboard" className="h-5 w-5" /></div>
                    <div className="wf-empty-title">选择一个赛道组合模板</div>
                    <div className="wf-empty-desc">通过为 S1–S5 搭配不同 Skill，快速组装面向不同业务的专属工作流。</div>
                  </div>
                ) : (
                  <>
                    <div className="wf-studio-editor-head">
                      <div className="wf-studio-identity">
                        <span className="wf-badge is-warning">{WORKFLOW_TRACK_LABELS[tplTrack] || tplTrack}</span>
                        {creatingTemplate ? (
                          <span className="wf-badge is-accent">新建组合模板</span>
                        ) : selectedTemplate ? (
                          <span className={`wf-badge ${selectedTemplate.isBuiltin ? 'is-info' : 'is-success'}`}>
                            {selectedTemplate.isBuiltin ? '官方内置（只读）' : '团队自定义'}
                          </span>
                        ) : null}
                        {isTemplateDirty ? <span className="wf-studio-dirty-pill">未保存修改</span> : null}
                      </div>
                      {!creatingTemplate && selectedTemplate ? (
                        <div className="wf-studio-editor-actions">
                          <button
                            type="button"
                            className="wf-btn wf-btn-xs wf-btn-subtle"
                            disabled={Boolean(busyAction)}
                            onClick={() => void handleCloneTemplate(selectedTemplate)}
                          >
                            <AppIcon name="copy" className="h-3.5 w-3.5" />
                            <span>克隆为自定义模板</span>
                          </button>
                          {!selectedTemplate.isBuiltin ? (
                            <button
                              type="button"
                              className="wf-btn wf-btn-xs wf-btn-danger"
                              disabled={Boolean(busyAction)}
                              onClick={() => void handleDeleteTemplate(selectedTemplate)}
                            >
                              <AppIcon name="trash" className="h-3.5 w-3.5" />
                              <span>删除模板</span>
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    {templateReadonly ? (
                      <div className="wf-dock-readonly">
                        官方赛道模板保持只读。点击「克隆为自定义模板」即可自由替换任意环节的 Skill 与审阅卡点。
                      </div>
                    ) : null}

                    <div className="wf-field-row">
                      <label className="wf-field">
                        <span className="wf-label">模板名称</span>
                        <input
                          className="wf-input wf-input-sm"
                          disabled={templateReadonly}
                          value={tplName}
                          onChange={(event) => setTplName(event.target.value)}
                          placeholder="例如：漫剧带货 · 极速转化组合"
                        />
                      </label>
                      <label className="wf-field">
                        <span className="wf-label">归属赛道</span>
                        <select
                          className="wf-select wf-select-sm"
                          disabled={templateReadonly || !creatingTemplate}
                          value={tplTrack}
                          onChange={(event) => setTplTrack(event.target.value)}
                        >
                          {WORKFLOW_TRACKS.map((track) => (
                            <option key={track} value={track}>
                              {WORKFLOW_TRACK_LABELS[track] || track}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="wf-studio-meta-desc-row">
                      <label className="wf-field flex-1">
                        <span className="wf-label">模板简介</span>
                        <input
                          className="wf-input wf-input-sm"
                          disabled={templateReadonly}
                          value={tplDescription}
                          onChange={(event) => setTplDescription(event.target.value)}
                          placeholder="说明该赛道模板的产出风格与工作流特点"
                        />
                      </label>
                      <label className="wf-studio-default-toggle">
                        <input
                          type="checkbox"
                          role="switch"
                          className="wf-switch"
                          disabled={templateReadonly}
                          checked={tplIsDefault}
                          onChange={(event) => setTplIsDefault(event.target.checked)}
                        />
                        <span>新建作品默认</span>
                      </label>
                    </div>

                    {/* 5-Stage Skill Composer */}
                    <div className="wf-dock-section">
                      <div className="wf-dock-section-title">
                        <span>5 步环节 Skill 组合编排</span>
                        <span className="wf-field-hint">直接选择每个环节绑定的 Skill 与审阅门禁</span>
                      </div>
                      <div className="wf-studio-pane-stack">
                        {tplStages.map((stageCfg) => {
                          const meta = WORKFLOW_STAGE_META[stageCfg.stage]
                          const stageSkillOptions = skillsByStage[stageCfg.stage] || []
                          const matchedSkill = stageSkillOptions.find(
                            (sk) => (stageCfg.skillId && sk.id === stageCfg.skillId) || sk.slug === stageCfg.skillSlug,
                          ) || stageSkillOptions[0] || null
                          return (
                            <div
                              key={stageCfg.stage}
                              data-stage={stageCfg.stage}
                              className="wf-card"
                              style={{ opacity: stageCfg.enabled ? 1 : 0.6 }}
                            >
                              <div className="wf-card-head" style={{ padding: '10px 14px' }}>
                                <div className="wf-card-title" style={{ fontSize: 12.5 }}>
                                  <span className="wf-badge is-stage">{meta.code}</span>
                                  <span>{meta.label}</span>
                                </div>
                                <div className="flex items-center gap-2.5">
                                  <div className="wf-mode-pill" role="radiogroup" aria-label={`${meta.label}审阅模式`}>
                                    {([
                                      { value: 'manual_review' as WorkflowGateMode, label: '人工审阅' },
                                      { value: 'auto' as WorkflowGateMode, label: '自动流转' },
                                    ]).map((gate) => (
                                      <button
                                        key={gate.value}
                                        type="button"
                                        role="radio"
                                        aria-checked={stageCfg.gateMode === gate.value}
                                        disabled={templateReadonly || !stageCfg.enabled}
                                        className={`wf-mode-pill-btn${stageCfg.gateMode === gate.value ? ' is-active' : ''}`}
                                        onClick={() => updateTemplateStage(stageCfg.stage, { gateMode: gate.value })}
                                      >
                                        {gate.label}
                                      </button>
                                    ))}
                                  </div>
                                  <input
                                    type="checkbox"
                                    role="switch"
                                    className="wf-switch"
                                    disabled={templateReadonly}
                                    checked={stageCfg.enabled}
                                    aria-label={`启用 ${meta.label}`}
                                    onChange={(event) => updateTemplateStage(stageCfg.stage, { enabled: event.target.checked })}
                                  />
                                </div>
                              </div>
                              <div className="wf-card-body" style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                                {stageCfg.stage === 'video_gen' ? (
                                  <div className="wf-field-hint">
                                    第 5 步（生成视频）直接使用工作台顶栏选定的视频模型、画幅、分辨率与伴音参数执行 S4 分镜提示词，无需绑定额外 Skill 配方。
                                  </div>
                                ) : (
                                  <>
                                    <label className="wf-field">
                                      <span className="wf-label">绑定 Skill 配方</span>
                                      <select
                                        className="wf-select wf-select-sm"
                                        disabled={templateReadonly || !stageCfg.enabled}
                                        value={matchedSkill?.id || ''}
                                        onChange={(event) => {
                                          const chosen = stageSkillOptions.find((sk) => sk.id === event.target.value)
                                          if (chosen) {
                                            updateTemplateStage(stageCfg.stage, {
                                              skillId: chosen.id,
                                              skillSlug: chosen.slug,
                                            })
                                          }
                                        }}
                                      >
                                        {stageSkillOptions.length === 0 ? (
                                          <option value="">该环节暂无可选 Skill</option>
                                        ) : (
                                          stageSkillOptions.map((sk) => (
                                            <option key={sk.id} value={sk.id}>
                                              {sk.name} (v{sk.version}){sk.isBuiltin ? ' · 官方内置' : ' · 团队版'}
                                            </option>
                                          ))
                                        )}
                                      </select>
                                    </label>
                                    {matchedSkill?.description ? (
                                      <div className="wf-field-hint">{matchedSkill.description}</div>
                                    ) : null}
                                  </>
                                )}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Studio Footer */}
          <div className="wf-modal-foot wf-studio-foot">
            <div className="wf-studio-foot-left">
              {activeTab === 'skills' && !inputsDisabled && (creatingSkill || selectedSkill) ? (
                <input
                  className="wf-input wf-input-sm wf-studio-changenote"
                  value={skChangeNote}
                  onChange={(event) => setSkChangeNote(event.target.value)}
                  placeholder="版本变更说明（可选，例如：加强前3秒钩子与台词口语感）"
                  aria-label="版本变更说明"
                />
              ) : (
                <span className="wf-field-hint">
                  {activeTab === 'skills'
                    ? '每次发布均生成不可变版本快照，历史版本随时可查看与对比回滚'
                    : '模板决定了新建视频工作流时 S1–S5 的默认 Skill 组合与审阅卡点'}
                </span>
              )}
            </div>
            <div className="wf-studio-foot-actions">
              <button
                type="button"
                className="wf-btn wf-btn-ghost"
                disabled={Boolean(busyAction) || aiRefining}
                onClick={() => void requestClose()}
              >
                关闭
              </button>
              {activeTab === 'skills' ? (
                creatingSkill ? (
                  <>
                    {visibleSkills.length > 0 ? (
                      <button
                        type="button"
                        className="wf-btn wf-btn-subtle"
                        data-testid="wf-studio-cancel-create"
                        disabled={Boolean(busyAction)}
                        onClick={() => {
                          void (async () => {
                            const ok = await confirmDiscardIfDirty('skills')
                            if (!ok) return
                            setCreatingSkill(false)
                            setSkillSaveError(null)
                            const fallback = filteredSkills[0] || visibleSkills[0]
                            if (fallback) setSelectedSkillId(fallback.id)
                          })()
                        }}
                      >
                        取消新建
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="wf-btn wf-btn-primary"
                      data-testid="wf-studio-create-skill"
                      disabled={Boolean(busyAction)}
                      onClick={() => void handleSaveSkill()}
                    >
                      {busyAction === 'create-skill' ? <span className="wf-spinner" /> : <AppIcon name="check" className="h-3.5 w-3.5" />}
                      <span>创建 Skill</span>
                    </button>
                  </>
                ) : selectedSkill ? (
                  isContentDirty ? (
                    <button
                      type="button"
                      className="wf-btn wf-btn-primary"
                      data-testid="wf-studio-publish-skill"
                      disabled={Boolean(busyAction) || skillSummaryOnly}
                      onClick={() => void handleSaveSkill()}
                    >
                      {busyAction === 'publish-skill' ? <span className="wf-spinner" /> : <AppIcon name="sparkles" className="h-3.5 w-3.5" />}
                      <span>
                        {selectedSkill.isBuiltin
                          ? `派生团队版 (v${selectedSkill.version + 1})`
                          : `发布新版本 (v${selectedSkill.version + 1})`}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="wf-btn wf-btn-primary"
                      data-testid="wf-studio-save-meta"
                      disabled={Boolean(busyAction) || skillSummaryOnly || !isMetaDirty}
                      title={
                        !isMetaDirty
                          ? '尚未修改名称、说明或提示词内容'
                          : '原地保存名称、说明与默认设置（不新建版本）'
                      }
                      onClick={() => void handleSaveMetaOnly()}
                    >
                      {busyAction === 'save-meta' ? <span className="wf-spinner" /> : <AppIcon name="check" className="h-3.5 w-3.5" />}
                      <span>保存修改</span>
                    </button>
                  )
                ) : null
              ) : templateReadonly && selectedTemplate ? (
                <button
                  type="button"
                  className="wf-btn wf-btn-primary"
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleCloneTemplate(selectedTemplate)}
                >
                  <AppIcon name="copy" className="h-3.5 w-3.5" />
                  <span>克隆为自定义模板</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="wf-btn wf-btn-primary"
                  disabled={Boolean(busyAction) || (!creatingTemplate && !selectedTemplate)}
                  onClick={() => void handleSaveTemplate()}
                >
                  <AppIcon name="check" className="h-3.5 w-3.5" />
                  <span>{creatingTemplate ? '创建赛道模板' : '保存模板配置'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </ViewportDialogLayer>
  )
}
