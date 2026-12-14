'use client'

import '@/components/batch-workflow/batch-workflow.css'
import { confirmAction } from '@/lib/ui/feedback'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent, FormEvent } from 'react'
import { AppIcon } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import type { ProjectStyleReferenceDraftFile } from '@/lib/projects/style-reference-contract'
import type { ProjectStyleReferenceProgressUpdate } from '@/lib/projects/create-project-request'
import {
  CREATE_WORKFLOW_DEFAULT_VIDEO_RESOLUTION,
  DEFAULT_WORKFLOW_MODEL_CONFIG,
  PREFERRED_CREATE_WORKFLOW_VIDEO_MODEL_KEYS,
  VIDEO_UNDERSTANDING_MODEL_OPTIONS,
  WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE,
  normalizeVideoUnderstandingModel,
  pickCreateWorkflowDefaultImageModelKey,
  pickCreateWorkflowDefaultTextModelKey,
  pickCreateWorkflowDefaultVideoModelKey,
  type BatchRunItemSeedInput,
  type BatchRunMode,
  type ImageAspectRatio,
  type VideoAspectRatio,
  type WorkflowModelConfig,
  type WorkflowSkillDTO,
  type WorkflowTemplateDTO,
} from '@/lib/batch-workflow/types'
import {
  WORKFLOW_IMAGE_RATIO_LABELS,
  WORKFLOW_VIDEO_RATIO_LABELS,
  normalizeImageAspectRatioForOptions,
  normalizeVideoAspectRatioForOptions,
  normalizeVideoDraftForModel,
  normalizeVideoResolutionForOptions,
  resolveImageAspectRatioOptions,
} from '@/components/batch-workflow/model-config-normalize'
import {
  resolveVideoModelMeta,
  resolveVideoSupportGenerateAudio,
} from '@/components/batch-workflow/workflow-client-utils'
import type { GenerationConfigOption } from '@/components/batch-workflow/ModelConfigPopover'
import { VisualStylePickerModal } from '@/components/batch-workflow/VisualStylePickerModal'
import { WorkflowSourceInput } from '@/components/batch-workflow/WorkflowSourceInput'
import {
  getFeaturedWorkflowVisualStyles,
  mapVisualStyleToProjectStyle,
  resolveEffectiveWorkflowVisualStyle,
} from '@/lib/batch-workflow/visual-styles'
import { CREATE_COPY, SIMPLE_RUN_MODE_LABEL, SOURCE_COPY } from '@/components/batch-workflow/stage-copy'
import { readMaterialDurationSec } from '@/components/batch-workflow/source-seed'
import { ViewportDialogLayer } from './ViewportDialogLayer'
import type { FrameosMaterialItem } from './materials/contracts'
import {
  isUploadCancelledError,
  uploadVideoMaterialWithMultipart,
  type VideoMultipartUploadProgress,
} from '@/lib/frameos/multipart-upload-client'
import {
  ProjectStyleReferencePicker,
  toProjectStyleReferenceDraftFiles,
  type ProjectStyleReferenceItem,
} from './ProjectStyleReferencePicker'
import {
  CREATE_PROJECT_LEVEL_VARIANTS,
  durationBounds,
  type CreateProjectDurationMode,
  type CreateProjectLevel,
  type CreateProjectMaterialType,
  type CreateProjectStyle,
  type CreateProjectType,
} from './works/create-project-variants'
import { InheritAssetsSection } from './works/InheritAssetsSection'
import { isInheritIssueMessage, type InheritSourceOption } from './works/inherit-sources'
import { fetchAllMemberCandidates } from './works/member-candidates'
import type { MemberCandidate } from './works/types'
import { useInheritAssets } from './works/useInheritAssets'
import type { AccountPermission } from '@/lib/account/permissions'
import {
  focusCreateProjectDialogInitial,
  restoreCreateProjectDialogFocus,
  trapCreateProjectDialogTab,
} from './works/create-project-dialog-focus'

type ScriptSource = 'blank' | 'writer' | 'local' | 'range'
type WorkflowFirstInputMode = 'video' | 'pasted_script'

interface WriterScript {
  id: string
  title: string
  status: string
  episodes: Array<{ id: string; title: string; body: string }>
}

interface GenerationConfigResponse {
  videoUnderstandingModels?: GenerationConfigOption[]
  textModels?: GenerationConfigOption[]
  imageModels?: GenerationConfigOption[]
  videoModels?: GenerationConfigOption[]
  defaults?: {
    textModel?: string | null
    imageModel?: string | null
    videoModel?: string | null
    aspectRatio?: string | null
    resolution?: string | null
  }
}

export interface CreateProjectBatchWorkflowInitialItem {
  sourceType: 'video' | 'pasted_script'
  title?: string
  sourceVideoMaterialId?: string | null
  sourceVideoStorageKey?: string | null
  sourceVideoUrl?: string | null
  sourceVideoFileName?: string | null
  sourceVideoDurationSec?: number | null
  skipVideoAnalysis?: boolean
  skipScriptRewrite?: boolean
  pastedScript?: string | null
}

export interface CreateProjectBatchWorkflowPayload {
  templateId?: string
  track: string
  runMode: BatchRunMode
  modelConfig?: Partial<WorkflowModelConfig>
  stageSkillOverrides?: Record<string, string>
  initialItem?: CreateProjectBatchWorkflowInitialItem | null
  items?: BatchRunItemSeedInput[]
  pastedScript?: string | null
  skipScriptRewrite?: boolean
  sourceVideoMaterialId?: string | null
  sourceVideoStorageKey?: string | null
  sourceVideoUrl?: string | null
  sourceVideoFileName?: string | null
  /** Optional legacy compat field for callers checking initialProduct?.productName */
  initialProduct?: {
    productName?: string
    pricePoint?: string
    sellingPoints?: string[]
    targetAudience?: string
    aspectRatio?: '9:16' | '16:9' | '3:4' | '1:1'
    productMaterialIds?: string[]
    characterMaterialIds?: string[]
  }
  hookAngles?: string[]
}

export interface CreateProjectDraft {
  name: string
  creationMode: 'batch_workflow' | 'canvas' | 'workflow'
  projectLevel: CreateProjectLevel
  collaborationMode: 'solo' | 'team'
  projectType: CreateProjectType
  projectStyle: CreateProjectStyle
  materialType: CreateProjectMaterialType
  targetEpisodeCount: number
  targetAudience: 'zh-platform' | 'global-platform'
  videoRatio: '9:16' | '16:9'
  videoResolution: '480p' | '720p' | '1080p' | '4K'
  episodeDurationMode: CreateProjectDurationMode
  episodeDurationValue: number
  artStylePrompt: string
  referenceArtStylePrompt: string
  writerAssigneeUserId: string
  assetAssigneeUserId: string
  storyboardAssigneeUserId: string
  scriptFile: File | null
  importedScriptText: string
  importedScriptTitle: string
  initializeEpisodeRange: boolean
  initialEpisodeStart: number
  initialEpisodeEnd: number
  styleReferenceFiles: ProjectStyleReferenceDraftFile[]
  inheritSourceProjectId?: string
  inheritMaterialIds?: string[]
  batchWorkflow?: CreateProjectBatchWorkflowPayload
}

type CreateProjectFormDraft = Omit<CreateProjectDraft, 'episodeDurationValue'> & {
  episodeDurationValue: number | ''
}

interface ProjectPillOption<T extends string> {
  value: T
  label: string
}

function ProjectPillGroup<T extends string>({
  label,
  value,
  options,
  className = '',
  onChange,
}: {
  label: string
  value: T
  options: readonly ProjectPillOption<T>[]
  className?: string
  onChange: (value: T) => void
}) {
  return (
    <div className={`create-project-pill-group${className ? ` ${className}` : ''}`}>
      <span>{label}</span>
      <div className="create-project-pill-row" role="radiogroup" aria-label={label}>
        {options.map((option) => (
          <button
            type="button"
            role="radio"
            aria-checked={value === option.value}
            className={value === option.value ? 'is-selected' : ''}
            key={option.value}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  )
}

const DEFAULT_DRAFT: CreateProjectFormDraft = {
  name: '',
  creationMode: 'batch_workflow',
  projectLevel: 'Nori1.0',
  collaborationMode: 'solo',
  projectType: 'story',
  projectStyle: 'live-action',
  materialType: 'script',
  targetEpisodeCount: 0,
  targetAudience: 'zh-platform',
  videoRatio: '9:16',
  videoResolution: CREATE_WORKFLOW_DEFAULT_VIDEO_RESOLUTION,
  episodeDurationMode: 'per-episode',
  episodeDurationValue: 120,
  artStylePrompt: '',
  referenceArtStylePrompt: '',
  writerAssigneeUserId: '',
  assetAssigneeUserId: '',
  storyboardAssigneeUserId: '',
  scriptFile: null,
  importedScriptText: '',
  importedScriptTitle: '',
  initializeEpisodeRange: false,
  initialEpisodeStart: 1,
  initialEpisodeEnd: 3,
  styleReferenceFiles: [],
}

const ACCEPTED_SCRIPT_EXTENSIONS = ['txt', 'docx', 'pdf']
const MAX_SCRIPT_BYTES = 10 * 1024 * 1024

const PROJECT_STYLE_SUMMARIES: Readonly<Record<CreateProjectStyle, string>> = {
  'live-action': '真人实拍电影质感，自然肤色、真实材质、电影级光影与景深。',
  'anime-3d': '统一三维角色造型、材质、比例与影视级灯光渲染。',
  'anime-2.5d': '二维角色设计结合三维空间、分层光影、景深与电影运镜。',
  'anime-2d': '稳定角色设定、清晰线稿、精致赛璐璐上色与统一光影。',
  anime: '现代动漫短剧画风。',
}

const ASSIGNMENT_ROLE_OPTIONS: ReadonlyArray<{
  role: 'writer' | 'asset' | 'storyboard'
  permission: AccountPermission
  label: string
  description: string
  field: 'writerAssigneeUserId' | 'assetAssigneeUserId' | 'storyboardAssigneeUserId'
}> = [
  { role: 'writer', permission: 'scriptWrite', label: '剧本', description: '负责剧本内容与提交', field: 'writerAssigneeUserId' },
  { role: 'asset', permission: 'assetWrite', label: '资产', description: '负责人物、物品与环境资产', field: 'assetAssigneeUserId' },
  { role: 'storyboard', permission: 'storyboardWrite', label: '分镜 / 视频', description: '负责分镜与后续视频任务', field: 'storyboardAssigneeUserId' },
]

const FALLBACK_TEMPLATES: readonly WorkflowTemplateDTO[] = [
  {
    id: 'builtin-template:short-drama-commerce-v2',
    userId: null,
    isBuiltin: true,
    slug: 'short-drama-commerce-v2',
    name: '短剧带货',
    track: WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE,
    description: '拆解爆款带货视频或剧本 → 洗稿改编 → 角色/场景/商品定妆出图 → 分镜提示词 → 批量多 Take 出片。',
    isDefault: true,
    stages: [
      { stage: 'script_analysis', label: 'S1 解析', skillSlug: 'sa-commerce-viral-deconstruct', gateMode: 'manual_review', enabled: true },
      { stage: 'script_rewrite', label: 'S2 洗稿', skillSlug: 'rw-commerce-twist-hook', gateMode: 'manual_review', enabled: true },
      { stage: 'asset_extraction', label: 'S3 资产', skillSlug: 'ae-commerce-product-cast', gateMode: 'manual_review', enabled: true },
      { stage: 'storyboard', label: 'S4 分镜', skillSlug: 'sb-seedance-fast-commerce', gateMode: 'manual_review', enabled: true },
      { stage: 'video_gen', label: 'S5 视频', skillSlug: '', gateMode: 'auto', enabled: true },
    ],
    createdAt: '',
    updatedAt: '',
  },
]

const FALLBACK_SKILL_NAMES: Readonly<Record<string, string>> = {
  'sa-commerce-viral-deconstruct': 'S1-视频剧本分析与台词说话人校正',
  'sa-drama-beat-extract': 'S1-视频剧本分析与台词说话人校正',
  'sa-film-cinematography-parse': 'S1-视频剧本分析与台词说话人校正',
  'skill-s1-fui894': 'S1-视频剧本分析与台词说话人校正',
  'rw-commerce-twist-hook': 'S2-带货短剧洗稿',
  'rw-commerce-bestie-talk': 'S2-带货短剧洗稿',
  'rw-drama-plot-remake': 'S2-带货短剧洗稿',
  'rw-film-style-transfer': 'S2-带货短剧洗稿',
  'skill-s2-ockr9r': 'S2-带货短剧洗稿',
  'ae-commerce-product-cast': 'S3-实体归并与无限数量视觉资产提取',
  'ae-anime-manhua-assets': 'S3-实体归并与无限数量视觉资产提取',
  'ae-cinematic-realism-assets': 'S3-实体归并与无限数量视觉资产提取',
  'skill-s3-cplsdu': 'S3-实体归并与无限数量视觉资产提取',
  'ae-commerce-product-cast-custom-juhq': 'S3-实体归并与无限数量视觉资产提取',
  'ae-commerce-product-cast-custom-iau6': 'S3-实体归并与无限数量视觉资产提取',
  'sb-seedance-fast-commerce': '标准分镜与视频提示词（场景景别融合版）',
  'sb-drama-cinematic-cuts': '标准分镜与视频提示词（场景景别融合版）',
  'sb-film-longtake-grammar': '标准分镜与视频提示词（场景景别融合版）',
  'skill-s4-sdn2je': '标准分镜与视频提示词（场景景别融合版）',
}

const WORKFLOW_IMAGE_RESOLUTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'auto', label: '智能默认（推荐）' },
  { value: '1K', label: '1K 标准高清' },
  { value: '2K', label: '2K 细腻超清' },
  { value: '4K', label: '4K 极致细节' },
]

function formatWorkflowVideoResolutionLabel(resolution: string): string {
  const lower = resolution.trim().toLowerCase()
  if (lower === '480p') return '480P 极速试片（推荐）'
  if (lower === '720p') return '720P 高清'
  if (lower === '1080p') return '1080P 全高清'
  if (lower === '4k') return '4K 超清'
  if (lower === '2k') return '2K 超清'
  return resolution.toUpperCase()
}

function mapToProjectVideoResolution(
  resolution: string | null | undefined,
): CreateProjectDraft['videoResolution'] | null {
  const lower = (resolution || '').trim().toLowerCase()
  if (lower === '480p') return '480p'
  if (lower === '720p') return '720p'
  if (lower === '1080p') return '1080p'
  if (lower === '4k') return '4K'
  return null
}

function toVideoDraftCaps(model?: GenerationConfigOption | { modelKey: string } | null) {
  const caps = resolveVideoModelMeta(model)
  const supportGenerateAudio = resolveVideoSupportGenerateAudio(model, model?.modelKey)
  return {
    caps: {
      ...caps,
      supportGenerateAudio,
    },
    normalizeCaps: {
      resolutionOptions: caps.resolutionOptions,
      aspectRatioOptions: caps.aspectRatioOptions,
      durationOptions: caps.durationOptions,
      minDurationSec: caps.minDurationSec,
      maxDurationSec: caps.maxDurationSec,
      firstLastFrame: caps.supportsFirstLastFrame,
      firstFrame: caps.supportsFirstFrame,
      supportGenerateAudio,
    },
  }
}

function scriptExtension(file: File) {
  return file.name.split('.').pop()?.toLocaleLowerCase() || ''
}

function validateScriptFile(file: File): string | null {
  if (!ACCEPTED_SCRIPT_EXTENSIONS.includes(scriptExtension(file))) return '仅支持 txt、docx 或文本型 pdf 文件'
  if (file.size > MAX_SCRIPT_BYTES) return '素材文件不能超过 10MB'
  return null
}

const NO_INHERIT_SOURCES: readonly InheritSourceOption[] = []

export function CreateProjectDialog({
  workName,
  currentWorkId = '',
  inheritSources = NO_INHERIT_SOURCES,
  canManageSkills: canManageSkillsProp,
  onClose,
  onCreate,
}: {
  workName?: string
  currentWorkId?: string
  inheritSources?: readonly InheritSourceOption[]
  canManageSkills?: boolean
  onClose: () => void
  onCreate: (
    draft: CreateProjectDraft,
    setStatus: (status: string) => void,
    onStyleReferenceProgress: (update: ProjectStyleReferenceProgressUpdate) => void,
  ) => Promise<boolean> | boolean
}) {
  const [draft, setDraft] = useState<CreateProjectFormDraft>(() => ({
    ...DEFAULT_DRAFT,
    name: '',
  }))
  const [moreOpen, setMoreOpen] = useState(false)

  // Step 1: Templates, Skills & Work-level Model Defaults
  const [templates, setTemplates] = useState<WorkflowTemplateDTO[]>([])
  const [allSkills, setAllSkills] = useState<WorkflowSkillDTO[]>([])
  const [apiCanManageSkills, setApiCanManageSkills] = useState(false)
  const [batchMetaLoading, setBatchMetaLoading] = useState(false)
  const [selectedTemplateId, setSelectedTemplateId] = useState('')
  const [s2SkillOverrideSlug, setS2SkillOverrideSlug] = useState('')
  const effectiveCanManageSkills = canManageSkillsProp ?? apiCanManageSkills
  const [batchRunMode, setBatchRunMode] = useState<BatchRunMode>('gated')
  const [videoUnderstandingModels, setVideoUnderstandingModels] = useState<GenerationConfigOption[]>([])
  const [textModels, setTextModels] = useState<GenerationConfigOption[]>([])
  const [imageModels, setImageModels] = useState<GenerationConfigOption[]>([])
  const [videoModels, setVideoModels] = useState<GenerationConfigOption[]>([])
  const [workflowModelConfig, setWorkflowModelConfig] = useState<WorkflowModelConfig>(() => ({
    ...DEFAULT_WORKFLOW_MODEL_CONFIG,
    imageResolution: '1K',
    videoModelKey: PREFERRED_CREATE_WORKFLOW_VIDEO_MODEL_KEYS[0],
    videoResolution: CREATE_WORKFLOW_DEFAULT_VIDEO_RESOLUTION,
  }))
  const [workflowDescription, setWorkflowDescription] = useState('')
  const [stylePickerOpen, setStylePickerOpen] = useState(false)

  // Step 2: Optional First Input (Reference Video / Pasted Script / Empty)
  const [firstInputMode, setFirstInputMode] = useState<WorkflowFirstInputMode>('video')
  const [selectedVideoMaterial, setSelectedVideoMaterial] = useState<FrameosMaterialItem | null>(null)
  const [uploadingVideo, setUploadingVideo] = useState(false)
  const [videoUploadProgress, setVideoUploadProgress] = useState<VideoMultipartUploadProgress | null>(null)
  const [uploadingVideoName, setUploadingVideoName] = useState<string | null>(null)
  const videoUploadAbortRef = useRef<AbortController | null>(null)
  const [pastedScriptText, setPastedScriptText] = useState('')
  const [skipScriptRewrite, setSkipScriptRewrite] = useState(false)
  const [sourceError, setSourceError] = useState<string | null>(null)

  // Legacy Episodic Workbench states (preserved intact)
  const [source, setSource] = useState<ScriptSource>('writer')
  const [scripts, setScripts] = useState<WriterScript[]>([])
  const [scriptsLoading, setScriptsLoading] = useState(true)
  const [scriptSearch, setScriptSearch] = useState('')
  const [selectedScriptId, setSelectedScriptId] = useState('')
  const [dragActive, setDragActive] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitStatus, setSubmitStatus] = useState('创建中…')
  const [error, setError] = useState<string | null>(null)
  const [styleReferenceItems, setStyleReferenceItems] = useState<ProjectStyleReferenceItem[]>([])
  const [memberCandidates, setMemberCandidates] = useState<MemberCandidate[]>([])
  const [membersLoading, setMembersLoading] = useState(false)
  const [membersError, setMembersError] = useState<string | null>(null)
  const [styleAnalyzing, setStyleAnalyzing] = useState(false)
  const inherit = useInheritAssets({ sources: inheritSources, currentWorkId })
  useEffect(() => {
    if (isInheritIssueMessage(error) && error !== inherit.issue) setError(null)
  }, [error, inherit.issue])

  const fileInputRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLFormElement>(null)
  const initialFocusRef = useRef<HTMLInputElement>(null)
  const restoreFocusRef = useRef<HTMLElement | null>(null)
  const submittingRef = useRef(false)
  const analyzedReferenceSignatureRef = useRef('')

  const set = <K extends keyof CreateProjectFormDraft>(key: K, value: CreateProjectFormDraft[K]) => {
    if (submittingRef.current) return
    setDraft((previous) => ({ ...previous, [key]: value }))
  }
  const variant = CREATE_PROJECT_LEVEL_VARIANTS[draft.projectLevel]
  const bounds = durationBounds(draft.projectLevel, draft.episodeDurationMode)
  const styleReferenceImageSignature = styleReferenceItems
    .filter((item) => item.kind === 'image' && item.validationStatus === 'ready')
    .map((item) => `${item.file.name}:${item.file.size}:${item.file.lastModified}`)
    .join('|')

  // Load templates, skills, and live viewer-scoped model options for 5-Stage Video Workflow
  useEffect(() => {
    if (draft.creationMode !== 'batch_workflow') return
    let active = true
    setBatchMetaLoading(true)
    void Promise.all([
      apiFetch('/api/batch-workflow/templates', { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : { templates: [] }))
        .catch(() => ({ templates: [] })),
      apiFetch('/api/batch-workflow/skills', { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : { skills: [], canManageSkills: false }))
        .catch(() => ({ skills: [], canManageSkills: false })),
      apiFetch('/api/frameos/generation-config', { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : {}))
        .catch(() => ({})),
    ])
      .then(([tplPayload, skillPayload, genConfig]: [
        { templates?: WorkflowTemplateDTO[] },
        { skills?: WorkflowSkillDTO[]; canManageSkills?: boolean },
        GenerationConfigResponse,
      ]) => {
        if (!active) return
        const liveTemplates = Array.isArray(tplPayload.templates) && tplPayload.templates.length > 0
          ? tplPayload.templates
          : []
        const candidateTemplates = liveTemplates.length > 0 ? liveTemplates : FALLBACK_TEMPLATES
        const nextSkills = Array.isArray(skillPayload.skills) ? skillPayload.skills : []
        setTemplates(liveTemplates)
        setAllSkills(nextSkills)
        setApiCanManageSkills(Boolean(skillPayload.canManageSkills))
        setSelectedTemplateId((curr) => (
          candidateTemplates.some((t) => t.id === curr)
            ? curr
            : candidateTemplates.find((t) => t.isDefault)?.id || candidateTemplates[0]?.id || ''
        ))

        const nextVideoUnderstanding = Array.isArray(genConfig.videoUnderstandingModels)
          ? genConfig.videoUnderstandingModels
          : []
        const nextText = Array.isArray(genConfig.textModels) ? genConfig.textModels : []
        const nextImage = Array.isArray(genConfig.imageModels) ? genConfig.imageModels : []
        const nextVideo = Array.isArray(genConfig.videoModels) ? genConfig.videoModels : []
        setVideoUnderstandingModels(nextVideoUnderstanding)
        setTextModels(nextText)
        setImageModels(nextImage)
        setVideoModels(nextVideo)

        const resolvedText = pickCreateWorkflowDefaultTextModelKey(nextText, genConfig.defaults?.textModel)
        const resolvedImage = pickCreateWorkflowDefaultImageModelKey(nextImage, genConfig.defaults?.imageModel)
        const resolvedVideo = pickCreateWorkflowDefaultVideoModelKey(nextVideo, genConfig.defaults?.videoModel)
        const resolvedImageOption = nextImage.find((m) => m.modelKey === resolvedImage) ?? (resolvedImage ? { modelKey: resolvedImage } : null)
        const resolvedVideoOption = nextVideo.find((m) => m.modelKey === resolvedVideo) ?? (resolvedVideo ? { modelKey: resolvedVideo } : null)
        const nextImageRatioOptions = resolveImageAspectRatioOptions(resolvedImageOption)
        const { normalizeCaps: nextVideoNormalizeCaps } = toVideoDraftCaps(resolvedVideoOption)

        setWorkflowModelConfig((prev) => {
          const normalizedVideo = normalizeVideoDraftForModel(
            {
              ...prev,
              videoResolution: CREATE_WORKFLOW_DEFAULT_VIDEO_RESOLUTION,
            },
            nextVideoNormalizeCaps,
            { resetAudioToDefault: true },
          )
          return {
            ...prev,
            textModelKey: resolvedText || prev.textModelKey,
            imageModelKey: resolvedImage || prev.imageModelKey,
            imageAspectRatio: normalizeImageAspectRatioForOptions(prev.imageAspectRatio, nextImageRatioOptions, { allowAuto: false }),
            videoModelKey: resolvedVideo || prev.videoModelKey,
            ...normalizedVideo,
          }
        })
      })
      .finally(() => {
        if (active) setBatchMetaLoading(false)
      })
    return () => { active = false }
  }, [draft.creationMode])

  useEffect(() => {
    if (draft.creationMode !== 'workflow') {
      setScriptsLoading(false)
      return
    }
    let active = true
    setScriptsLoading(true)
    void apiFetch('/api/video-repaint/scripts', { cache: 'no-store' })
      .then(async (response) => (response.ok ? response.json() : { scripts: [] }))
      .then((payload: { scripts?: WriterScript[] }) => {
        if (!active) return
        const available = Array.isArray(payload.scripts)
          ? payload.scripts.filter((script) => script.status === 'available')
          : []
        setScripts(available)
      })
      .catch(() => {
        if (active) setScripts([])
      })
      .finally(() => {
        if (active) setScriptsLoading(false)
      })
    return () => { active = false }
  }, [draft.creationMode])

  useEffect(() => {
    if ((draft.creationMode !== 'workflow' && draft.creationMode !== 'batch_workflow') || draft.collaborationMode !== 'team') return
    const controller = new AbortController()
    setMembersLoading(true)
    setMembersError(null)
    void fetchAllMemberCandidates({
      path: '/api/works/member-candidates',
      signal: controller.signal,
    })
      .then((candidates) => {
        if (!controller.signal.aborted) setMemberCandidates(candidates)
      })
      .catch((candidateError) => {
        if (!controller.signal.aborted) {
          setMemberCandidates([])
          setMembersError(candidateError instanceof Error ? candidateError.message : '加载子账号失败')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setMembersLoading(false)
      })
    return () => controller.abort()
  }, [draft.collaborationMode, draft.creationMode])

  useEffect(() => {
    if (!analyzedReferenceSignatureRef.current) return
    if (analyzedReferenceSignatureRef.current === styleReferenceImageSignature) return
    analyzedReferenceSignatureRef.current = ''
    setDraft((previous) => (previous.referenceArtStylePrompt
      ? { ...previous, referenceArtStylePrompt: '' }
      : previous))
  }, [styleReferenceImageSignature])

  useEffect(() => {
    restoreFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    const dialog = dialogRef.current
    if (dialog) focusCreateProjectDialogInitial(initialFocusRef.current, dialog)
    initialFocusRef.current?.select()
    return () => {
      restoreCreateProjectDialogFocus(restoreFocusRef.current)
      restoreFocusRef.current = null
    }
  }, [])

  const hasLiveTemplates = templates.length > 0
  const displayTemplates = hasLiveTemplates ? templates : FALLBACK_TEMPLATES
  const selectedTemplate = useMemo(
    () => displayTemplates.find((item) => item.id === selectedTemplateId) || displayTemplates[0],
    [displayTemplates, selectedTemplateId],
  )

  const s2Skills = useMemo(
    () => allSkills.filter((sk) => sk.stage === 'script_rewrite'),
    [allSkills],
  )

  const activeImageModel = useMemo(
    () => imageModels.find((m) => m.modelKey === workflowModelConfig.imageModelKey) ?? { modelKey: workflowModelConfig.imageModelKey },
    [imageModels, workflowModelConfig.imageModelKey],
  )
  const activeVideoModel = useMemo(
    () => videoModels.find((m) => m.modelKey === workflowModelConfig.videoModelKey) ?? { modelKey: workflowModelConfig.videoModelKey },
    [videoModels, workflowModelConfig.videoModelKey],
  )
  const imageAspectRatioOptions = useMemo(
    () => resolveImageAspectRatioOptions(activeImageModel),
    [activeImageModel],
  )
  const { caps: activeVideoCapabilities, normalizeCaps: activeVideoNormalizeCaps } = useMemo(
    () => toVideoDraftCaps(activeVideoModel),
    [activeVideoModel],
  )
  const videoAspectRatioOptions = activeVideoCapabilities.aspectRatioOptions
  const videoResolutionOptions = activeVideoCapabilities.resolutionOptions
  const safeImageAspectRatio = useMemo(
    () => normalizeImageAspectRatioForOptions(workflowModelConfig.imageAspectRatio, imageAspectRatioOptions, { allowAuto: false }),
    [imageAspectRatioOptions, workflowModelConfig.imageAspectRatio],
  )
  const safeVideoAspectRatio = useMemo(
    () => normalizeVideoAspectRatioForOptions(workflowModelConfig.videoAspectRatio, videoAspectRatioOptions),
    [videoAspectRatioOptions, workflowModelConfig.videoAspectRatio],
  )
  const safeVideoResolution = useMemo(
    () => normalizeVideoResolutionForOptions(workflowModelConfig.videoResolution, videoResolutionOptions),
    [videoResolutionOptions, workflowModelConfig.videoResolution],
  )

  const appliedTemplateKeyRef = useRef<string | null>(null)
  const appliedTemplateIdRef = useRef<string | null>(null)
  const s2SkillUserSelectedRef = useRef(false)
  // Keep S2 override synced cleanly when upgrading from fallback -> live templates or switching templates
  useEffect(() => {
    if (!selectedTemplate) return
    const templateKey = `${hasLiveTemplates ? 'live' : 'fallback'}:${selectedTemplate.id}`
    if (appliedTemplateKeyRef.current === templateKey) return
    const previousTemplateKey = appliedTemplateKeyRef.current
    const previousTemplateId = appliedTemplateIdRef.current
    appliedTemplateKeyRef.current = templateKey
    appliedTemplateIdRef.current = selectedTemplate.id

    const transitionedFallbackToLive =
      hasLiveTemplates && (!previousTemplateKey || previousTemplateKey.startsWith('fallback:'))
    const switchedTemplate = previousTemplateId !== null && previousTemplateId !== selectedTemplate.id
    if (transitionedFallbackToLive || switchedTemplate || !s2SkillUserSelectedRef.current) {
      s2SkillUserSelectedRef.current = false
      const defaultS2 = selectedTemplate.stages.find((st) => st.stage === 'script_rewrite')?.skillSlug || ''
      setS2SkillOverrideSlug(defaultS2)
    }
    // Apply template's S5 video ratio and S3 image ratio independently when explicitly configured
    const s5Opts = selectedTemplate.stages.find((st) => st.stage === 'video_gen')?.options
    const tplVideoRatio = typeof s5Opts?.aspectRatio === 'string' ? s5Opts.aspectRatio : null
    const s3Opts = selectedTemplate.stages.find((st) => st.stage === 'asset_extraction')?.options
    const tplImageRatio = typeof s3Opts?.imageAspectRatio === 'string'
      ? s3Opts.imageAspectRatio
      : typeof s3Opts?.aspectRatio === 'string'
        ? s3Opts.aspectRatio
        : null
    setWorkflowModelConfig((prev) => {
      const nextVideoAspectRatio = tplVideoRatio && videoAspectRatioOptions.includes(tplVideoRatio as VideoAspectRatio)
        ? tplVideoRatio as VideoAspectRatio
        : prev.videoAspectRatio
      const nextImageAspectRatio = tplImageRatio && (imageAspectRatioOptions as readonly string[]).includes(tplImageRatio)
        ? tplImageRatio as ImageAspectRatio
        : prev.imageAspectRatio
      if (nextVideoAspectRatio === prev.videoAspectRatio && nextImageAspectRatio === prev.imageAspectRatio) {
        return prev
      }
      return {
        ...prev,
        imageAspectRatio: nextImageAspectRatio,
        videoAspectRatio: nextVideoAspectRatio,
      }
    })
    if (tplVideoRatio === '9:16' || tplVideoRatio === '16:9') {
      setDraft((prev) => ({ ...prev, videoRatio: tplVideoRatio }))
    }
  }, [hasLiveTemplates, imageAspectRatioOptions, selectedTemplate, videoAspectRatioOptions])

    // Focus the project name input without auto-populating any timestamp placeholder text.

  const handleCancelVideoUpload = useCallback(() => {
    videoUploadAbortRef.current?.abort()
    videoUploadAbortRef.current = null
  }, [])

  useEffect(() => () => {
    videoUploadAbortRef.current?.abort()
  }, [])

  const handleUploadLocalVideo = async (file: File | null) => {
    if (!file || uploadingVideo || submittingRef.current) return
    if (!file.type.startsWith('video/') && !/\.(mp4|mov|webm|avi|mkv)$/i.test(file.name)) {
      setSourceError(SOURCE_COPY.invalidFile)
      return
    }
    videoUploadAbortRef.current?.abort()
    const controller = new AbortController()
    videoUploadAbortRef.current = controller
    setUploadingVideo(true)
    setVideoUploadProgress(null)
    setUploadingVideoName(file.name)
    setSourceError(null)
    setError(null)
    try {
      const material = await uploadVideoMaterialWithMultipart(file, {
        title: file.name.replace(/\.[^.]+$/, '').slice(0, 60) || '参考视频',
        projectId: 'personal',
        signal: controller.signal,
        onProgress: setVideoUploadProgress,
      })
      setSelectedVideoMaterial(material)
    } catch (uploadError) {
      if (!isUploadCancelledError(uploadError)) {
        setSourceError(uploadError instanceof Error && uploadError.message ? uploadError.message : SOURCE_COPY.uploadFailed)
      }
    } finally {
      if (videoUploadAbortRef.current === controller) {
        videoUploadAbortRef.current = null
      }
      setUploadingVideo(false)
      setVideoUploadProgress(null)
      setUploadingVideoName(null)
    }
  }

  const handleFile = useCallback((file: File | null) => {
    if (submittingRef.current || !file) return
    const issue = validateScriptFile(file)
    if (issue) {
      setError(issue)
      return
    }
    setDraft((previous) => ({ ...previous, scriptFile: file, importedScriptText: '', importedScriptTitle: '' }))
    setError(null)
  }, [])

  const selectWriterScript = (scriptId: string) => {
    if (submittingRef.current) return
    setSelectedScriptId(scriptId)
    const script = scripts.find((item) => item.id === scriptId)
    if (!script) {
      set('importedScriptText', '')
      set('importedScriptTitle', '')
      return
    }
    const content = script.episodes
      .map((episode, index) => `${episode.title || `第 ${index + 1} 集`}\n${episode.body}`.trim())
      .join('\n\n')
    setDraft((previous) => ({
      ...previous,
      scriptFile: null,
      importedScriptText: content,
      importedScriptTitle: script.title,
    }))
    setError(null)
  }

  const analyzeStyleReferences = async () => {
    if (styleAnalyzing || submittingRef.current) return
    const images = styleReferenceItems.filter((item) => (
      item.kind === 'image' && item.validationStatus === 'ready'
    ))
    if (images.length === 0) {
      setError('请先上传至少一张 JPG 或 PNG 画风参考图片。')
      return
    }
    setStyleAnalyzing(true)
    setError(null)
    try {
      const form = new FormData()
      for (const item of images) {
        form.append('styleReferenceFiles', item.file, item.file.name)
      }
      const response = await apiFetch('/api/projects/style-reference-analysis', {
        method: 'POST',
        body: form,
      })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '画风解析失败'))
      const payload = await response.json() as { prompt?: string }
      const prompt = payload.prompt?.trim() || ''
      if (!prompt) throw new Error('画风解析失败：服务未返回画风提示词')
      analyzedReferenceSignatureRef.current = styleReferenceImageSignature
      setDraft((previous) => ({ ...previous, referenceArtStylePrompt: prompt }))
    } catch (analysisError) {
      setError(analysisError instanceof Error ? analysisError.message : '画风解析失败')
    } finally {
      setStyleAnalyzing(false)
    }
  }

  const buildBatchWorkflowPayload = (skipInitialInput: boolean): CreateProjectBatchWorkflowPayload => {
    const defaultS2Slug = selectedTemplate?.stages.find((st) => st.stage === 'script_rewrite')?.skillSlug || ''
    const overrides: Record<string, string> = {}
    if (
      effectiveCanManageSkills
      && templates.length > 0
      && s2SkillUserSelectedRef.current
      && s2SkillOverrideSlug
      && s2SkillOverrideSlug !== defaultS2Slug
    ) {
      overrides.script_rewrite = s2SkillOverrideSlug
    }

    const normalizedVideo = normalizeVideoDraftForModel(workflowModelConfig, activeVideoNormalizeCaps)
    const trimmedDesc = workflowDescription.trim()
    const base: CreateProjectBatchWorkflowPayload = {
      ...(selectedTemplate?.id ? { templateId: selectedTemplate.id } : {}),
      track: selectedTemplate?.track || WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE,
      runMode: batchRunMode,
      modelConfig: {
        ...workflowModelConfig,
        ...normalizedVideo,
        imageAspectRatio: safeImageAspectRatio,
        videoAspectRatio: safeVideoAspectRatio,
        videoResolution: safeVideoResolution,
      },
      ...(Object.keys(overrides).length > 0 ? { stageSkillOverrides: overrides } : {}),
      ...(trimmedDesc ? { initialProduct: { sellingPoints: [trimmedDesc] } } : {}),
    }

    if (!skipInitialInput && firstInputMode === 'video' && selectedVideoMaterial) {
      const durationSec = readMaterialDurationSec(selectedVideoMaterial)
      const videoTitle = selectedVideoMaterial.title || draft.name.trim() || '参考视频 1'
      const initialItem: CreateProjectBatchWorkflowInitialItem = {
        sourceType: 'video',
        title: videoTitle,
        sourceVideoMaterialId: selectedVideoMaterial.id,
        sourceVideoStorageKey: selectedVideoMaterial.storageKey,
        sourceVideoUrl: selectedVideoMaterial.url || selectedVideoMaterial.resultUrl,
        sourceVideoFileName: selectedVideoMaterial.title || videoTitle,
        sourceVideoDurationSec: durationSec,
        skipVideoAnalysis: false,
      }
      base.initialItem = initialItem
      base.sourceVideoMaterialId = selectedVideoMaterial.id
      base.sourceVideoStorageKey = selectedVideoMaterial.storageKey
      base.sourceVideoUrl = selectedVideoMaterial.url || selectedVideoMaterial.resultUrl
      base.sourceVideoFileName = selectedVideoMaterial.title || videoTitle
      base.items = [{
        title: videoTitle,
        input: {
          sourceType: 'video',
          sourceVideoMaterialId: selectedVideoMaterial.id,
          sourceVideoStorageKey: selectedVideoMaterial.storageKey,
          sourceVideoUrl: selectedVideoMaterial.url || selectedVideoMaterial.resultUrl,
          sourceVideoFileName: selectedVideoMaterial.title || videoTitle,
          sourceVideoDurationSec: durationSec,
          skipVideoAnalysis: false,
          aspectRatio: safeVideoAspectRatio,
        },
      }]
    } else if (!skipInitialInput && firstInputMode === 'pasted_script' && pastedScriptText.trim()) {
      const script = pastedScriptText.trim()
      const scriptTitle = draft.name.trim() || '粘贴剧本 1'
      const initialItem: CreateProjectBatchWorkflowInitialItem = {
        sourceType: 'pasted_script',
        title: scriptTitle,
        skipVideoAnalysis: true,
        ...(skipScriptRewrite ? { skipScriptRewrite: true } : {}),
        pastedScript: script,
      }
      base.initialItem = initialItem
      base.pastedScript = script
      if (skipScriptRewrite) {
        base.skipScriptRewrite = true
      }
      base.items = [{
        title: scriptTitle,
        input: {
          sourceType: 'pasted_script',
          skipVideoAnalysis: true,
          ...(skipScriptRewrite ? { skipScriptRewrite: true } : {}),
          pastedScript: script,
          aspectRatio: safeVideoAspectRatio,
        },
      }]
    }

    return base
  }

  const runCreate = async (skipInitialInput = false) => {
    if (submittingRef.current) return
    const effectiveName = draft.name.trim()
    if (!effectiveName) {
      setError('请输入作品名称')
      initialFocusRef.current?.focus()
      return
    }
    if (uploadingVideo) { setError('参考视频仍在上传中，请稍候。'); return }
    if ((draft.creationMode === 'canvas' || draft.creationMode === 'batch_workflow') && inherit.issue) {
      if (draft.creationMode === 'batch_workflow') setMoreOpen(true)
      setError(inherit.issue)
      return
    }
    if (draft.creationMode === 'workflow' && draft.materialType === 'script' && source === 'writer' && !draft.importedScriptText.trim()) { setError('请选择一个状态为“可用”的剧本'); return }
    if (draft.creationMode === 'workflow' && source === 'local' && !draft.scriptFile) { setError(`请上传 txt、docx 或 pdf ${draft.materialType === 'script' ? '剧本' : '小说/大纲'}文件`); return }
    if (draft.creationMode === 'workflow' && variant.showStyleReferences && styleReferenceItems.some((item) => item.validationStatus === 'validating')) { setError('画风参考视频仍在读取，请稍候。'); return }
    if (draft.creationMode === 'workflow' && variant.showStyleReferences && styleReferenceItems.some((item) => item.validationStatus === 'failed')) { setError('请移除无法读取或超过 1 分钟的画风参考视频。'); return }
    if (draft.creationMode === 'workflow' && styleAnalyzing) { setError('参考图画风仍在解析，请稍候。'); return }
    if ((draft.creationMode === 'workflow' || draft.creationMode === 'batch_workflow') && draft.collaborationMode === 'team' && !(
      draft.writerAssigneeUserId
      || draft.assetAssigneeUserId
      || draft.storyboardAssigneeUserId
    )) {
      if (draft.creationMode === 'batch_workflow') setMoreOpen(true)
      setError('任务分工模式至少需要选择一名编剧、资产师或分镜师。')
      return
    }
    const durationValue = draft.creationMode !== 'workflow'
      ? 120
      : typeof draft.episodeDurationValue === 'number'
        ? draft.episodeDurationValue
        : Number.NaN
    if (draft.creationMode === 'workflow' && !Number.isInteger(durationValue)) {
      setError('请输入单集时长')
      return
    }
    if (draft.creationMode === 'workflow' && (!Number.isInteger(durationValue) || durationValue < bounds.minimum || durationValue > bounds.maximum)) {
      setError(`时长必须是 ${bounds.minimum}–${bounds.maximum} 的整数`)
      return
    }
    if (draft.creationMode === 'workflow' && source === 'range' && (
      !Number.isInteger(draft.initialEpisodeStart)
      || !Number.isInteger(draft.initialEpisodeEnd)
      || draft.initialEpisodeStart < 1
      || draft.initialEpisodeEnd > 100
      || draft.initialEpisodeStart > draft.initialEpisodeEnd
    )) {
      setError('起止集数必须是 1–100 的整数，且结束集数不能小于起始集数')
      return
    }
    submittingRef.current = true
    setSubmitting(true)
    setSubmitStatus(draft.creationMode === 'batch_workflow' ? '创建视频工作流作品…' : '创建作品…')
    setError(null)
    setStyleReferenceItems((current) => current.map((item) => ({
      ...item,
      uploadStatus: 'idle',
      progress: 0,
      error: null,
    })))
    try {
      const styleReferenceFiles = draft.creationMode === 'workflow' && variant.showStyleReferences
        ? toProjectStyleReferenceDraftFiles(styleReferenceItems)
        : []
      const useBatchWorkflowVideoConfig = draft.creationMode === 'batch_workflow'
      const mappedProjectVideoResolution = useBatchWorkflowVideoConfig
        ? mapToProjectVideoResolution(safeVideoResolution)
        : null
      const normalizedDraft: CreateProjectDraft = {
        ...draft,
        name: effectiveName,
        videoRatio: useBatchWorkflowVideoConfig
          ? (safeVideoAspectRatio === '16:9' ? '16:9' : '9:16')
          : draft.videoRatio,
        videoResolution: mappedProjectVideoResolution ?? draft.videoResolution,
        episodeDurationValue: durationValue,
      }
      const inheritFields = inherit.request
        ? { inheritSourceProjectId: inherit.request.sourceProjectId, inheritMaterialIds: inherit.request.materialIds }
        : {}
      const nextDraft: CreateProjectDraft = draft.creationMode === 'canvas'
        ? {
            ...normalizedDraft,
            collaborationMode: 'solo',
            scriptFile: null,
            importedScriptText: '',
            importedScriptTitle: '',
            initializeEpisodeRange: false,
            styleReferenceFiles: [],
            ...inheritFields,
          }
        : draft.creationMode === 'batch_workflow'
          ? {
              ...normalizedDraft,
              scriptFile: null,
              importedScriptText: '',
              importedScriptTitle: '',
              initializeEpisodeRange: false,
              styleReferenceFiles: [],
              ...inheritFields,
              batchWorkflow: buildBatchWorkflowPayload(skipInitialInput),
            }
          : source === 'blank'
            ? { ...normalizedDraft, scriptFile: null, importedScriptText: '', importedScriptTitle: '', initializeEpisodeRange: false, styleReferenceFiles }
            : variant.allowEpisodeRange && source === 'range'
              ? { ...normalizedDraft, scriptFile: null, importedScriptText: '', importedScriptTitle: '', initializeEpisodeRange: true, styleReferenceFiles }
              : { ...normalizedDraft, initializeEpisodeRange: false, styleReferenceFiles }
      const onStyleReferenceProgress = (update: ProjectStyleReferenceProgressUpdate) => {
        setStyleReferenceItems((current) => current.map((item) => (item.id === update.id
          ? { ...item, uploadStatus: update.status, progress: update.progress, error: update.error ?? null }
          : item)))
      }
      const ok = await onCreate(nextDraft, setSubmitStatus, onStyleReferenceProgress)
      if (ok) onClose()
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : '创建作品失败')
      setStyleReferenceItems((current) => current.map((item) => (item.uploadStatus === 'failed'
        ? item
        : { ...item, uploadStatus: 'idle', progress: 0 })))
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    await runCreate(false)
  }

  const filteredScripts = scripts.filter((script) => script.title.toLocaleLowerCase().includes(scriptSearch.trim().toLocaleLowerCase()))
  const hasUnsavedInput = Boolean(
    draft.name.trim()
    || workflowDescription.trim()
    || selectedVideoMaterial
    || pastedScriptText.trim()
    || draft.scriptFile
    || draft.importedScriptText
    || draft.artStylePrompt.trim()
    || styleReferenceItems.length,
  )
  const requestClose = async () => {
    if (submittingRef.current) return
    if (hasUnsavedInput && !await confirmAction({
      title: '放弃创建作品？',
      message: '已填写的名称、工作流配置和初始素材不会保存。',
      confirmLabel: '放弃',
      cancelLabel: '继续编辑',
      danger: true,
    })) return
    onClose()
  }
  const stopWhileSubmitting = (event: React.SyntheticEvent) => {
    if (!submittingRef.current) return
    event.preventDefault()
    event.stopPropagation()
  }

  const effectiveVisualStyle = useMemo(
    () => resolveEffectiveWorkflowVisualStyle(workflowModelConfig),
    [workflowModelConfig],
  )
  const quickVisualStyleCards = useMemo(() => {
    const featured = getFeaturedWorkflowVisualStyles().slice(0, 4)
    if (!effectiveVisualStyle.id || effectiveVisualStyle.isCustom) return featured
    if (featured.some((item) => item.id === effectiveVisualStyle.id)) return featured
    return [
      {
        id: effectiveVisualStyle.id,
        name: effectiveVisualStyle.name || '已选画风',
        description: '当前已选',
        prompt: effectiveVisualStyle.prompt || '',
        thumbnailUrl: effectiveVisualStyle.thumbnailUrl || '/images/workflow-styles/realistic-modern.webp',
        category: 'live_action' as const,
      },
      ...featured.slice(0, 3),
    ]
  }, [effectiveVisualStyle])

  const resolutionValue = safeVideoResolution
  const activeTextModelLabel = useMemo(() => {
    const matched = textModels.find((m) => m.modelKey === workflowModelConfig.textModelKey)
    if (matched?.name) return matched.name
    if (workflowModelConfig.textModelKey.includes('deepseek')) return 'DeepSeek Flash'
    return workflowModelConfig.textModelKey || 'DeepSeek Flash'
  }, [textModels, workflowModelConfig.textModelKey])
  const moreSummary = [
    selectedTemplate?.name || '短剧带货',
    activeTextModelLabel,
    draft.collaborationMode === 'team' ? '团队分工' : '',
  ].filter(Boolean).join(' · ')
  const isBatchMode = draft.creationMode === 'batch_workflow'
  const nameField = isBatchMode ? (
    <div className="cpd-identity-grid">
      <label className="cpd-field">
        <span className="cpd-label">
          <span>项目名称</span>
          <em className="cpd-req">*</em>
          <small className="cpd-counter">{draft.name.length}/40</small>
        </span>
        <input
          ref={initialFocusRef}
          className="cpd-input"
          aria-label="作品名称"
          placeholder="请输入项目名称，如：山药棒带货第 1 期"
          required
          maxLength={40}
          value={draft.name}
          onChange={(event) => { set('name', event.target.value); setError(null) }}
        />
      </label>
      <label className="cpd-field">
        <span className="cpd-label">
          <span>项目描述</span>
          <small className="cpd-opt">可选</small>
        </span>
        <input
          className="cpd-input"
          aria-label="项目描述"
          placeholder="一句话卖点、剧情反转或氛围要求"
          maxLength={120}
          value={workflowDescription}
          onChange={(event) => setWorkflowDescription(event.target.value)}
        />
      </label>
    </div>
  ) : (
    <label className="cpd-field">
      <span className="cpd-label">
        <span>作品名称</span>
        <em className="cpd-req">*</em>
        <small className="cpd-counter">{draft.name.length} / 40</small>
      </span>
      <input
        ref={initialFocusRef}
        className="cpd-input"
        placeholder="请输入作品名称"
        required
        maxLength={40}
        value={draft.name}
        onChange={(event) => { set('name', event.target.value); setError(null) }}
      />
    </label>
  )

  return (
    <ViewportDialogLayer>
      <div className="fos-overlay create-project-overlay cpd-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) void requestClose() }}>
        <form
          ref={dialogRef}
          className={`fos-dialog create-project-dialog${draft.creationMode === 'workflow' ? '' : ' is-compact cpd-studio'}`}
          role="dialog"
          aria-modal="true"
          aria-label="创建作品"
          aria-busy={submitting}
          tabIndex={-1}
          noValidate
          onSubmit={(event) => void submit(event)}
          onKeyDown={(event) => {
            if (event.key === 'Tab') {
              const dialog = dialogRef.current
              if (dialog && trapCreateProjectDialogTab(dialog, document.activeElement, event.shiftKey)) {
                event.preventDefault()
                event.stopPropagation()
              }
              return
            }
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            void requestClose()
          }}
        >
          <header className="fos-dialog-head cpd-head">
            <div className="cpd-head-copy">
              <div className="cpd-head-title-row">
                <div className="fos-dialog-title">创建作品</div>
                {isBatchMode ? (
                  <span className="cpd-head-pill">{selectedTemplate?.name || '短剧带货'}</span>
                ) : null}
              </div>
              {workName ? <div className="create-project-work-name cpd-work-sub">所属项目 · {workName}</div> : null}
            </div>
            <button type="button" className="fos-dialog-x cpd-close-btn" disabled={submitting} onClick={() => void requestClose()} aria-label="关闭创建作品">
              <AppIcon name="close" className="h-4 w-4" />
            </button>
          </header>

          <div className="fos-dialog-body create-project-body cpd-body" onClick={stopWhileSubmitting}>
            <fieldset className="create-project-payload-fields" disabled={submitting}>
              {draft.creationMode === 'workflow' ? (
                <section className="create-project-section">
                  <div className="bw-cp-legacy-bar">
                    <span>{CREATE_COPY.legacy}</span>
                    <button
                      type="button"
                      className="bw-cp-legacy-btn"
                      onClick={() => {
                        set('creationMode', 'batch_workflow')
                        setError(null)
                      }}
                    >
                      {CREATE_COPY.backToModern}
                    </button>
                  </div>
                </section>
              ) : (
                <section className="cpd-mode-section">
                  <div className="cpd-mode-strip" role="radiogroup" aria-label="制作方式">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={draft.creationMode === 'batch_workflow'}
                      className={`cpd-mode-card${draft.creationMode === 'batch_workflow' ? ' is-selected' : ''}`}
                      data-testid="creation-mode-batch-workflow"
                      onClick={() => {
                        set('creationMode', 'batch_workflow')
                        setError(null)
                      }}
                    >
                      <span className="cpd-mode-icon">
                        <AppIcon name="clapperboard" className="h-4 w-4" />
                      </span>
                      <span className="cpd-mode-copy">
                        <span className="cpd-mode-title">
                          <strong>{CREATE_COPY.modeWorkflow}</strong>
                          <span className="cpd-rec-pill">推荐</span>
                        </span>
                        <small>定好画风和参数，5 步自动生成成片</small>
                      </span>
                      <span className="cpd-radio-dot" aria-hidden="true">
                        {draft.creationMode === 'batch_workflow' ? <AppIcon name="check" className="h-3 w-3" /> : null}
                      </span>
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={draft.creationMode === 'canvas'}
                      className={`cpd-mode-card${draft.creationMode === 'canvas' ? ' is-selected' : ''}`}
                      data-testid="creation-mode-canvas"
                      onClick={() => {
                        set('creationMode', 'canvas')
                        setError(null)
                      }}
                    >
                      <span className="cpd-mode-icon">
                        <AppIcon name="folderCards" className="h-4 w-4" />
                      </span>
                      <span className="cpd-mode-copy">
                        <span className="cpd-mode-title">
                          <strong>{CREATE_COPY.modeCanvas}</strong>
                        </span>
                        <small>自由编排节点与多图参考，深度精修</small>
                      </span>
                      <span className="cpd-radio-dot" aria-hidden="true">
                        {draft.creationMode === 'canvas' ? <AppIcon name="check" className="h-3 w-3" /> : null}
                      </span>
                    </button>
                  </div>
                  {draft.creationMode === 'batch_workflow' ? nameField : null}
                </section>
              )}

              {draft.creationMode !== 'batch_workflow' ? nameField : null}

              {draft.creationMode === 'batch_workflow' ? (
                <section className="create-project-workflow-settings cpd-batch" data-testid="batch-workflow-wizard">
                  {/* 1. Visual Style Preset Strip */}
                  <div className="cpd-section" data-testid="bw-cp-style-section">
                    <div className="cpd-section-head">
                      <div className="cpd-section-title">
                        <AppIcon name="sparklesAlt" className="h-3.5 w-3.5 cpd-section-ico" />
                        <span>画面风格</span>
                        {effectiveVisualStyle.name ? (
                          <span className="cpd-style-active-pill">{effectiveVisualStyle.name}</span>
                        ) : (
                          <span className="cpd-section-muted">跟随原片</span>
                        )}
                      </div>
                      <div className="cpd-section-actions">
                        {effectiveVisualStyle.id ? (
                          <button
                            type="button"
                            className="cpd-text-action"
                            onClick={() => setWorkflowModelConfig((prev) => ({
                              ...prev,
                              visualStyleId: null,
                              visualStyleName: null,
                              visualStylePrompt: null,
                            }))}
                          >
                            清除
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="cpd-style-all-btn"
                          data-testid="bw-cp-open-style-picker"
                          onClick={() => setStylePickerOpen(true)}
                        >
                          <span>全部 20 种画风</span>
                          <AppIcon name="chevronRight" className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="cpd-style-strip">
                      {quickVisualStyleCards.map((preset) => {
                        const active = effectiveVisualStyle.id === preset.id
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            className={`cpd-style-card${active ? ' is-selected' : ''}`}
                            aria-pressed={active}
                            title={preset.prompt}
                            onClick={() => {
                              setWorkflowModelConfig((prev) => ({
                                ...prev,
                                visualStyleId: preset.id,
                                visualStyleName: preset.name,
                                visualStylePrompt: preset.prompt,
                              }))
                              set('projectStyle', mapVisualStyleToProjectStyle(preset.id))
                            }}
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={preset.thumbnailUrl} alt={preset.name} loading="lazy" />
                            <span className="cpd-style-card-scrim" aria-hidden="true" />
                            {active ? (
                              <span className="cpd-style-check" aria-hidden="true">
                                <AppIcon name="check" className="h-2.5 w-2.5" />
                              </span>
                            ) : null}
                            <span className="cpd-style-card-name">{preset.name}</span>
                          </button>
                        )
                      })}
                      <button
                        type="button"
                        className={`cpd-style-card is-more${effectiveVisualStyle.isCustom ? ' is-selected' : ''}`}
                        onClick={() => setStylePickerOpen(true)}
                      >
                        <AppIcon name="sparkles" className="h-3.5 w-3.5" />
                        <span>{effectiveVisualStyle.isCustom ? effectiveVisualStyle.name : '更多 / 自定义'}</span>
                      </button>
                    </div>
                    {effectiveVisualStyle.prompt ? (
                      <div className="cpd-style-preview" title={effectiveVisualStyle.prompt}>
                        <span className="cpd-style-preview-tag">画风词</span>
                        <span className="cpd-style-preview-text">{effectiveVisualStyle.prompt}</span>
                      </div>
                    ) : null}
                  </div>

                  {/* 2. Unified Core Generation Parameters Card (Image row + Video row) */}
                  <div className="cpd-params-card">
                    <div className="cpd-params-row-3">
                      <label className="cpd-field">
                        <span className="cpd-label">
                          <AppIcon name="image" className="h-3.5 w-3.5 cpd-field-ico" />
                          <span>图片模型</span>
                          <span className="cpd-rec-pill">推荐</span>
                        </span>
                        <select
                          className="cpd-select"
                          aria-label="默认生图模型"
                          data-testid="cpd-image-model"
                          value={workflowModelConfig.imageModelKey}
                          onChange={(event) => {
                            const nextModelKey = event.target.value
                            const nextModel = imageModels.find((m) => m.modelKey === nextModelKey) ?? { modelKey: nextModelKey }
                            const nextOptions = resolveImageAspectRatioOptions(nextModel)
                            setWorkflowModelConfig((prev) => ({
                              ...prev,
                              imageModelKey: nextModelKey,
                              imageAspectRatio: normalizeImageAspectRatioForOptions(prev.imageAspectRatio, nextOptions, { allowAuto: false }),
                            }))
                          }}
                        >
                          {imageModels.length === 0 ? (
                            <option value={workflowModelConfig.imageModelKey}>系统默认生图模型</option>
                          ) : (
                            imageModels.map((model) => (
                              <option key={model.modelKey} value={model.modelKey} disabled={model.available === false}>
                                {model.name}{model.available === false ? '（不可用）' : ''}
                              </option>
                            ))
                          )}
                        </select>
                      </label>

                      <label className="cpd-field">
                        <span className="cpd-label">
                          <AppIcon name="monitor" className="h-3.5 w-3.5 cpd-field-ico" />
                          <span>图片比例</span>
                        </span>
                        <select
                          className="cpd-select"
                          aria-label="图片比例"
                          data-testid="cpd-image-aspect-ratio"
                          value={safeImageAspectRatio}
                          onChange={(event) => {
                            const value = event.target.value as ImageAspectRatio
                            setWorkflowModelConfig((prev) => ({ ...prev, imageAspectRatio: value }))
                          }}
                        >
                          {imageAspectRatioOptions.map((ratio) => (
                            <option key={ratio} value={ratio}>{WORKFLOW_IMAGE_RATIO_LABELS[ratio] || ratio}</option>
                          ))}
                        </select>
                      </label>

                      <label className="cpd-field">
                        <span className="cpd-label">
                          <AppIcon name="sparkles" className="h-3.5 w-3.5 cpd-field-ico" />
                          <span>图片分辨率</span>
                        </span>
                        <select
                          className="cpd-select"
                          aria-label="图片分辨率"
                          value={workflowModelConfig.imageResolution}
                          onChange={(event) => setWorkflowModelConfig((prev) => ({ ...prev, imageResolution: event.target.value }))}
                        >
                          {WORKFLOW_IMAGE_RESOLUTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>{opt.label}</option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="cpd-params-row-3">
                      <label className="cpd-field">
                        <span className="cpd-label">
                          <AppIcon name="clapperboard" className="h-3.5 w-3.5 cpd-field-ico" />
                          <span>视频模型</span>
                          <span className="cpd-rec-pill">推荐</span>
                        </span>
                        <select
                          className="cpd-select"
                          aria-label="默认视频模型"
                          data-testid="cpd-video-model"
                          value={workflowModelConfig.videoModelKey}
                          onChange={(event) => {
                            const nextModelKey = event.target.value
                            const nextModel = videoModels.find((m) => m.modelKey === nextModelKey) ?? { modelKey: nextModelKey }
                            const { normalizeCaps } = toVideoDraftCaps(nextModel)
                            const nextNormalized = normalizeVideoDraftForModel(
                              workflowModelConfig,
                              normalizeCaps,
                              { resetAudioToDefault: true },
                            )
                            setWorkflowModelConfig((prev) => ({
                              ...prev,
                              videoModelKey: nextModelKey,
                              ...normalizeVideoDraftForModel(prev, normalizeCaps, { resetAudioToDefault: true }),
                            }))
                            if (nextNormalized.videoAspectRatio === '9:16' || nextNormalized.videoAspectRatio === '16:9') {
                              set('videoRatio', nextNormalized.videoAspectRatio)
                            }
                            const mappedRes = mapToProjectVideoResolution(nextNormalized.videoResolution)
                            if (mappedRes) {
                              set('videoResolution', mappedRes)
                            }
                          }}
                        >
                          {videoModels.length === 0 ? (
                            <option value={workflowModelConfig.videoModelKey}>系统默认视频模型</option>
                          ) : (
                            videoModels.map((model) => (
                              <option key={model.modelKey} value={model.modelKey} disabled={model.available === false}>
                                {model.name}{model.available === false ? '（不可用）' : ''}
                              </option>
                            ))
                          )}
                        </select>
                      </label>

                      <label className="cpd-field">
                        <span className="cpd-label">
                          <AppIcon name="film" className="h-3.5 w-3.5 cpd-field-ico" />
                          <span>视频比例</span>
                        </span>
                        <select
                          className="cpd-select"
                          aria-label="视频比例"
                          data-testid="cpd-video-aspect-ratio"
                          value={safeVideoAspectRatio}
                          onChange={(event) => {
                            const value = event.target.value as VideoAspectRatio
                            setWorkflowModelConfig((prev) => ({ ...prev, videoAspectRatio: value }))
                            if (value === '9:16' || value === '16:9') set('videoRatio', value)
                          }}
                        >
                          {videoAspectRatioOptions.map((ratio) => (
                            <option key={ratio} value={ratio}>{WORKFLOW_VIDEO_RATIO_LABELS[ratio] || ratio}</option>
                          ))}
                        </select>
                      </label>

                      <label className="cpd-field">
                        <span className="cpd-label">
                          <AppIcon name="video" className="h-3.5 w-3.5 cpd-field-ico" />
                          <span>视频分辨率</span>
                        </span>
                        <select
                          className="cpd-select"
                          aria-label="视频分辨率"
                          data-testid="cpd-video-resolution"
                          value={resolutionValue}
                          onChange={(event) => {
                            const value = event.target.value
                            setWorkflowModelConfig((prev) => ({ ...prev, videoResolution: value }))
                            const mappedRes = mapToProjectVideoResolution(value)
                            if (mappedRes) set('videoResolution', mappedRes)
                          }}
                        >
                          {videoResolutionOptions.map((res) => (
                            <option key={res} value={res}>{formatWorkflowVideoResolutionLabel(res)}</option>
                          ))}
                        </select>
                      </label>
                    </div>
                  </div>

                  {/* 3. Execution Mode (Equal-width studio cards: 分段进行 / 一键成片) */}
                  <div className="cpd-section">
                    <div className="cpd-section-title">
                      <AppIcon name="playCircle" className="h-3.5 w-3.5 cpd-section-ico" />
                      <span>{CREATE_COPY.runMode}</span>
                    </div>
                    <div className="cpd-runmode-grid" role="radiogroup" aria-label={CREATE_COPY.runMode}>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={batchRunMode === 'gated'}
                        data-testid="cpd-runmode-gated"
                        className={`cpd-runmode-card${batchRunMode === 'gated' ? ' is-selected' : ''}`}
                        onClick={() => setBatchRunMode('gated')}
                      >
                        <span className="cpd-runmode-ico">
                          <AppIcon name="playCircle" className="h-4 w-4" />
                        </span>
                        <span className="cpd-runmode-copy">
                          <strong>{SIMPLE_RUN_MODE_LABEL.gated}</strong>
                          <small>每步审阅结果后再继续，随时微调</small>
                        </span>
                        <span className="cpd-radio-dot" aria-hidden="true">
                          {batchRunMode === 'gated' ? <AppIcon name="check" className="h-3 w-3" /> : null}
                        </span>
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={batchRunMode === 'auto'}
                        data-testid="cpd-runmode-auto"
                        className={`cpd-runmode-card${batchRunMode === 'auto' ? ' is-selected' : ''}`}
                        onClick={() => setBatchRunMode('auto')}
                      >
                        <span className="cpd-runmode-ico">
                          <AppIcon name="bolt" className="h-4 w-4" />
                        </span>
                        <span className="cpd-runmode-copy">
                          <strong>{SIMPLE_RUN_MODE_LABEL.auto}</strong>
                          <small>5 步全流程自动连续生成成片</small>
                        </span>
                        <span className="cpd-radio-dot" aria-hidden="true">
                          {batchRunMode === 'auto' ? <AppIcon name="check" className="h-3 w-3" /> : null}
                        </span>
                      </button>
                    </div>
                  </div>

                  {/* 4. Compact Optional Reference Video / Script */}
                  <div className="cpd-section cpd-source-wrap">
                    <div className="cpd-section-title">
                      <AppIcon name="upload" className="h-3.5 w-3.5 cpd-section-ico" />
                      <span>参考视频或剧本</span>
                      <span className="cpd-section-muted">可选，创建后也可再传</span>
                    </div>
                    <WorkflowSourceInput
                      mode={firstInputMode === 'pasted_script' ? 'script' : 'video'}
                      video={selectedVideoMaterial
                        ? {
                            title: selectedVideoMaterial.title || '未命名视频',
                            durationSec: readMaterialDurationSec(selectedVideoMaterial),
                          }
                        : null}
                      script={pastedScriptText}
                      uploading={uploadingVideo}
                      uploadProgress={videoUploadProgress}
                      uploadingFileName={uploadingVideoName}
                      error={sourceError}
                      disabled={submitting}
                      onModeChange={(mode) => {
                        setFirstInputMode(mode === 'script' ? 'pasted_script' : 'video')
                        setSourceError(null)
                      }}
                      onPickFile={(file) => void handleUploadLocalVideo(file)}
                      onClearVideo={() => {
                        setSelectedVideoMaterial(null)
                        setSourceError(null)
                      }}
                      onCancelUpload={uploadingVideo ? handleCancelVideoUpload : undefined}
                      onScriptChange={setPastedScriptText}
                      skipScriptRewrite={skipScriptRewrite}
                      onSkipScriptRewriteChange={setSkipScriptRewrite}
                    />
                  </div>

                  {/* 5. Collapsible Advanced Options (Single Track, Models, Team, Inherit) */}
                  <details
                    className="cpd-advanced"
                    data-testid="bw-cp-more"
                    open={moreOpen}
                    onToggle={(event) => setMoreOpen(event.currentTarget.open)}
                  >
                    <summary className="cpd-advanced-summary">
                      <span className="cpd-advanced-title">
                        <AppIcon name="settingsHex" className="h-3.5 w-3.5 cpd-section-ico" />
                        <span>{CREATE_COPY.more}</span>
                      </span>
                      <span className="cpd-advanced-meta">{moreSummary}</span>
                      <AppIcon name={moreOpen ? 'chevronUp' : 'chevronDown'} className="h-3.5 w-3.5 cpd-advanced-chevron" />
                    </summary>
                    <div className="cpd-advanced-body">
                      <div className="cpd-track-row">
                        <span className="cpd-row-label">{CREATE_COPY.template}</span>
                        {displayTemplates.length > 1 ? (
                          <select
                            className="cpd-select"
                            aria-label={CREATE_COPY.template}
                            value={selectedTemplate?.id || ''}
                            onChange={(event) => setSelectedTemplateId(event.target.value)}
                          >
                            {displayTemplates.map((tpl) => (
                              <option key={tpl.id} value={tpl.id}>{tpl.name}</option>
                            ))}
                          </select>
                        ) : (
                          <div className="cpd-track-pill" data-testid="cpd-unified-track">
                            <span className="cpd-track-dot" aria-hidden="true" />
                            <strong>{selectedTemplate?.name || '短剧带货'}</strong>
                            <small>统一 5 步工作流 · 实时同步平台默认 Skill</small>
                          </div>
                        )}
                      </div>

                      {effectiveCanManageSkills && s2Skills.length > 1 ? (
                        <label className="cpd-track-row">
                          <span className="cpd-row-label">{CREATE_COPY.rewriteStyle}</span>
                          <select
                            className="cpd-select"
                            aria-label={CREATE_COPY.rewriteStyle}
                            value={s2SkillOverrideSlug}
                            onChange={(event) => {
                              s2SkillUserSelectedRef.current = true
                              setS2SkillOverrideSlug(event.target.value)
                            }}
                          >
                            {s2Skills.map((skill) => (
                              <option key={skill.id} value={skill.slug}>{skill.name}</option>
                            ))}
                          </select>
                        </label>
                      ) : null}

                      <div className="cpd-params-row-2">
                        <label className="cpd-field">
                          <span className="cpd-label">视频理解模型</span>
                          <select
                            className="cpd-select"
                            aria-label="默认视频理解模型"
                            value={workflowModelConfig.videoUnderstandingModel}
                            onChange={(event) => setWorkflowModelConfig((prev) => ({
                              ...prev,
                              videoUnderstandingModel: normalizeVideoUnderstandingModel(event.target.value, prev.videoUnderstandingModel),
                            }))}
                          >
                            {VIDEO_UNDERSTANDING_MODEL_OPTIONS.map((opt) => {
                              const live = videoUnderstandingModels.find((m) => m.modelKey === opt.id)
                              const unavailable = Boolean(live && live.available === false)
                              return (
                                <option key={opt.id} value={opt.id} disabled={unavailable}>
                                  {opt.label}（{opt.id === 'gemini-3.8-flash' ? 'Gemini 视听解析' : '豆包视频解析'}）{unavailable ? '（未配置）' : ''}
                                </option>
                              )
                            })}
                          </select>
                        </label>
                        <label className="cpd-field">
                          <span className="cpd-label">
                            <span>文本模型</span>
                            <span className="cpd-rec-pill">默认 DeepSeek Flash</span>
                          </span>
                          <select
                            className="cpd-select"
                            aria-label="默认文本模型"
                            value={workflowModelConfig.textModelKey}
                            onChange={(event) => setWorkflowModelConfig((prev) => ({ ...prev, textModelKey: event.target.value }))}
                          >
                            {textModels.length === 0 ? (
                              <option value={workflowModelConfig.textModelKey}>DeepSeek Flash（系统默认）</option>
                            ) : (
                              textModels.map((model) => (
                                <option key={model.modelKey} value={model.modelKey} disabled={model.available === false}>
                                  {model.name}{model.available === false ? '（不可用）' : ''}
                                </option>
                              ))
                            )}
                          </select>
                        </label>
                      </div>

                      <div className="cpd-switch-row" data-testid="nori-collaboration-mode">
                        <span className="cpd-switch-copy">
                          <strong>{CREATE_COPY.team}</strong>
                          <small>开启后可按剧本、资产、分镜指派子账号协作</small>
                        </span>
                        <input
                          type="checkbox"
                          role="switch"
                          className="bw-cp-switch"
                          aria-label={CREATE_COPY.team}
                          checked={draft.collaborationMode === 'team'}
                          onChange={(event) => set('collaborationMode', event.target.checked ? 'team' : 'solo')}
                        />
                      </div>

                      {draft.collaborationMode === 'team' ? (
                        <section className="create-project-section create-project-assignment-section" data-testid="project-role-assignees">
                          <div className="create-project-label">任务负责人</div>
                          <div className="create-project-assignment-grid">
                            {ASSIGNMENT_ROLE_OPTIONS.map((option) => (
                              <label key={option.role}>
                                <span className={`create-project-assignment-icon is-${option.role}`}><AppIcon name="user" /></span>
                                <span className="create-project-assignment-copy"><strong>{option.label}</strong><small>{option.description}</small></span>
                                <select
                                  className="fos-input"
                                  aria-label={`${option.label}负责人`}
                                  value={draft[option.field]}
                                  onChange={(event) => { set(option.field, event.target.value); setError(null) }}
                                >
                                  <option value="">暂不分配</option>
                                  {memberCandidates.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}{candidate.roleLabel ? ` · ${candidate.roleLabel}` : ''}</option>)}
                                </select>
                              </label>
                            ))}
                          </div>
                          {membersLoading ? <div className="create-project-assignment-state"><AppIcon name="loader" className="animate-spin" />正在读取子账号…</div> : null}
                          {!membersLoading && membersError ? <div className="create-project-assignment-state is-error">{membersError}</div> : null}
                        </section>
                      ) : null}

                      <InheritAssetsSection inherit={inherit} sources={inheritSources} />
                    </div>
                  </details>
                </section>
              ) : null}

            {draft.creationMode === 'canvas' ? (
              <InheritAssetsSection inherit={inherit} sources={inheritSources} />
            ) : null}

            {/* Legacy Mode 3: Structured Workbench */}
            {draft.creationMode === 'workflow' && <section className="create-project-workflow-settings">
              <section className="create-project-section">
                <div className="create-project-label">作品版本</div>
                <div className="create-project-level-grid is-single">
                  <div className="create-project-level is-selected" data-testid="nori-project-level">
                    <span className="create-project-radio is-on" />
                    <strong>LanmiaoTV 1.0</strong>
                    <span className="create-project-level-kicker">传统剧集工业化生产工作台</span>
                    <ul>
                      <li>剧本、资产、分镜与视频使用同一作品配置</li>
                      <li>支持自由协作或按角色分工、提交与审核</li>
                      <li>统一画风持续注入资产图、分镜图和视频生成</li>
                    </ul>
                  </div>
                </div>
              </section>

              <section className="create-project-section" data-testid="nori-collaboration-mode">
                <div className="create-project-label">作品协作方式</div>
                <div className="create-project-mode-grid">
                  <button type="button" className={draft.collaborationMode === 'solo' ? 'is-selected' : ''} onClick={() => set('collaborationMode', 'solo')}>
                    <span><AppIcon name="link" />自由协作</span><small>所有协作者均可使用创作功能，不分配任务（默认）</small>
                  </button>
                  <button type="button" className={draft.collaborationMode === 'team' ? 'is-selected' : ''} onClick={() => set('collaborationMode', 'team')}>
                    <span><AppIcon name="usersRound" />任务分工</span><small>按剧本、资产、分镜、视频分派任务，支持提交与审核</small>
                  </button>
                </div>
              </section>

              {draft.collaborationMode === 'team' ? (
                <section className="create-project-section create-project-assignment-section" data-testid="project-role-assignees">
                  <div className="create-project-label">
                    任务负责人
                    <small>从当前工作区选择负责人；同一账号可承担多个任务</small>
                  </div>
                  <div className="create-project-assignment-grid">
                    {ASSIGNMENT_ROLE_OPTIONS.map((option) => (
                      <label key={option.role}>
                        <span className={`create-project-assignment-icon is-${option.role}`}><AppIcon name="user" /></span>
                        <span className="create-project-assignment-copy"><strong>{option.label}</strong><small>{option.description}</small></span>
                        <select
                          className="fos-input"
                          aria-label={`${option.label}负责人`}
                          value={draft[option.field]}
                          onChange={(event) => { set(option.field, event.target.value); setError(null) }}
                        >
                          <option value="">暂不分配</option>
                          {memberCandidates.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}{candidate.roleLabel ? ` · ${candidate.roleLabel}` : ''}</option>)}
                        </select>
                      </label>
                    ))}
                  </div>
                  {membersLoading ? <div className="create-project-assignment-state"><AppIcon name="loader" className="animate-spin" />正在读取管理账号下的子账号…</div> : null}
                  {!membersLoading && membersError ? <div className="create-project-assignment-state is-error">{membersError}</div> : null}
                  {!membersLoading && !membersError && memberCandidates.length === 0 ? (
                    <div className="create-project-assignment-state">暂无可分配子账号，请先在账号管理中创建并启用子账号。</div>
                  ) : null}
                </section>
              ) : null}

              <section className="create-project-config-grid">
                <ProjectPillGroup
                  label="作品风格"
                  className="is-style"
                  value={draft.projectStyle}
                  options={[
                    { value: 'live-action', label: '仿真人' },
                    { value: 'anime-3d', label: '3D 动漫' },
                    { value: 'anime-2.5d', label: '2.5D 动漫' },
                    { value: 'anime-2d', label: '2D 动漫' },
                  ]}
                  onChange={(value) => set('projectStyle', value)}
                />
                <ProjectPillGroup
                  label="目标受众"
                  value={draft.targetAudience}
                  options={[
                    { value: 'global-platform', label: '海外平台' },
                    { value: 'zh-platform', label: '中文平台' },
                  ]}
                  onChange={(value) => set('targetAudience', value)}
                />
                <ProjectPillGroup
                  label="比例"
                  value={draft.videoRatio}
                  options={[
                    { value: '9:16', label: '竖版 9:16' },
                    { value: '16:9', label: '横版 16:9' },
                  ]}
                  onChange={(value) => set('videoRatio', value)}
                />
                <ProjectPillGroup
                  label="分辨率"
                  value={draft.videoResolution}
                  options={[
                    { value: '480p', label: '480p' },
                    { value: '720p', label: '720p' },
                    { value: '1080p', label: '1080p' },
                    { value: '4K', label: '4K' },
                  ]}
                  onChange={(value) => set('videoResolution', value)}
                />
              </section>
              <div className="create-project-base-style">
                <AppIcon name="sparkles" />
                <span>
                  <strong>{draft.artStylePrompt.trim() ? '内置画风已被自定义画风覆盖' : '内置画风基线'}</strong>
                  {draft.artStylePrompt.trim()
                    ? '当前作品生成时不会使用上方所选画风。'
                    : PROJECT_STYLE_SUMMARIES[draft.projectStyle]}
                </span>
              </div>

              <section className="create-project-duration">
                <div className="create-project-label">单集时长</div>
                <div className="create-project-duration-row">
                  <div className="create-project-duration-tabs" role="radiogroup" aria-label="单集时长控制方式">
                    <button type="button" role="radio" aria-checked={draft.episodeDurationMode === 'per-1000-chars'} className={draft.episodeDurationMode === 'per-1000-chars' ? 'is-selected' : ''} onClick={() => set('episodeDurationMode', 'per-1000-chars')}>每千字</button>
                    <button type="button" role="radio" aria-checked={draft.episodeDurationMode === 'per-episode'} className={draft.episodeDurationMode === 'per-episode' ? 'is-selected' : ''} onClick={() => set('episodeDurationMode', 'per-episode')}>每集</button>
                  </div>
                  <label title={draft.episodeDurationMode === 'per-episode' ? '直接指定单集目标总时长' : '按每千字预计时长折算单集时长'}>
                    <input
                      className="fos-input"
                      type="number"
                      step={1}
                      min={bounds.minimum}
                      max={bounds.maximum}
                      required
                      value={draft.episodeDurationValue}
                      onChange={(event) => set('episodeDurationValue', event.target.value === '' ? '' : Number(event.target.value))}
                    />
                    <span>{draft.episodeDurationMode === 'per-episode' ? '秒/集' : '秒/千字'}</span>
                  </label>
                </div>
              </section>

              <section className="create-project-materials">
                <div className="create-project-script-column">
                  <div className="create-project-label">初始内容（可选）</div>
                  <div className="create-project-source-tabs" role="tablist" aria-label="初始内容来源">
                    <button type="button" role="tab" aria-selected={source === 'blank'} className={source === 'blank' ? 'is-active' : ''} onClick={() => setSource('blank')}>空白作品</button>
                    <button type="button" role="tab" aria-selected={source === 'writer'} className={source === 'writer' ? 'is-active' : ''} onClick={() => setSource('writer')}>导入剧本</button>
                    <button type="button" role="tab" aria-selected={source === 'local'} className={source === 'local' ? 'is-active' : ''} onClick={() => setSource('local')}>本地上传</button>
                    {variant.allowEpisodeRange ? <button type="button" role="tab" aria-selected={source === 'range'} className={source === 'range' ? 'is-active' : ''} onClick={() => setSource('range')}>指定集数范围</button> : null}
                  </div>
                  {source === 'blank' ? (
                    <div className="create-project-empty-range">
                      <p>仅创建空白作品，不导入剧本、不预建剧集。进入工作台后可自行创建剧集并编写内容。</p>
                    </div>
                  ) : source === 'writer' ? (
                    <div className="create-project-script-picker">
                      <div className="create-project-script-search">
                        <AppIcon name="search" aria-hidden="true" />
                        <input
                          className="fos-input"
                          type="search"
                          aria-label="搜索可用剧本"
                          value={scriptSearch}
                          onChange={(event) => setScriptSearch(event.target.value)}
                          placeholder="搜索编剧工作台中“可用”的剧本"
                        />
                      </div>
                      <div className="create-project-script-list">
                        {scriptsLoading ? <div className="create-project-script-empty"><AppIcon name="loader" className="animate-spin" />加载可用剧本…</div> : filteredScripts.length === 0 ? <div className="create-project-script-empty">暂无“可用”剧本，请先在编剧工作台标记为可用，或改用本地上传。</div> : filteredScripts.map((script) => <button type="button" key={script.id} className={selectedScriptId === script.id ? 'is-selected' : ''} onClick={() => selectWriterScript(script.id)}><span><strong>{script.title}</strong><small>{script.episodes.length} 集 · 已标记可用</small></span>{selectedScriptId === script.id ? <AppIcon name="check" /> : null}</button>)}
                      </div>
                    </div>
                  ) : source === 'local' ? (
                    <div
                      className={`create-project-dropzone${dragActive ? ' is-dragging' : ''}`}
                      role="button"
                      aria-disabled={submitting}
                      tabIndex={submitting ? -1 : 0}
                      onClick={() => { if (!submittingRef.current) fileInputRef.current?.click() }}
                      onKeyDown={(event) => { if (!submittingRef.current && (event.key === 'Enter' || event.key === ' ')) fileInputRef.current?.click() }}
                      onDragOver={(event: DragEvent) => { event.preventDefault(); if (!submittingRef.current) setDragActive(true) }}
                      onDragLeave={() => { if (!submittingRef.current) setDragActive(false) }}
                      onDrop={(event: DragEvent) => { event.preventDefault(); if (submittingRef.current) return; setDragActive(false); handleFile(event.dataTransfer.files?.[0] || null) }}
                      onPaste={(event) => handleFile(event.clipboardData.files?.[0] || null)}
                    >
                      <input ref={fileInputRef} type="file" accept=".txt,.docx,.pdf,text/plain,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden onChange={(event) => { handleFile(event.currentTarget.files?.[0] || null); event.currentTarget.value = '' }} />
                      <AppIcon name={draft.scriptFile ? 'fileText' : 'cloudUpload'} />
                      <strong>{draft.scriptFile?.name || '选择、拖拽或粘贴剧本文件'}</strong>
                      <small>{draft.scriptFile ? `${(draft.scriptFile.size / 1024 / 1024).toFixed(2)} MB · 点击更换` : '支持 txt / docx / pdf，单个不超过 10MB'}</small>
                      {draft.scriptFile ? <button type="button" onClick={(event) => { event.stopPropagation(); set('scriptFile', null) }}><AppIcon name="trash" />移除</button> : null}
                    </div>
                  ) : (
                    <div className="create-project-empty-range">
                      <div className="create-project-range-inputs">
                        <label><span>起始集数</span><input className="fos-input" type="number" step={1} min={1} max={100} value={draft.initialEpisodeStart} onChange={(event) => set('initialEpisodeStart', Math.max(1, Math.min(100, Number(event.target.value) || 1)))} /></label>
                        <span>至</span>
                        <label><span>结束集数</span><input className="fos-input" type="number" step={1} min={1} max={100} value={draft.initialEpisodeEnd} onChange={(event) => set('initialEpisodeEnd', Math.max(1, Math.min(100, Number(event.target.value) || 1)))} /></label>
                      </div>
                      <p>将创建第 {draft.initialEpisodeStart} 集到第 {draft.initialEpisodeEnd} 集（共 {Math.max(0, draft.initialEpisodeEnd - draft.initialEpisodeStart + 1)} 集），可在剧本面板逐集编辑。</p>
                    </div>
                  )}
                </div>
                <div className="create-project-style-column">
                  <div className="create-project-label">画风参考与自定义（可选）</div>
                  <ProjectStyleReferencePicker
                    items={styleReferenceItems}
                    setItems={setStyleReferenceItems}
                    disabled={submitting || styleAnalyzing}
                    onError={setError}
                  />
                  <div className="create-project-style-analysis-row">
                    <button
                      type="button"
                      className="fos-btn fos-btn-ghost"
                      disabled={styleAnalyzing || !styleReferenceItems.some((item) => item.kind === 'image' && item.validationStatus === 'ready')}
                      onClick={() => void analyzeStyleReferences()}
                    >
                      <AppIcon name={styleAnalyzing ? 'loader' : 'sparkles'} className={styleAnalyzing ? 'animate-spin' : ''} />
                      {styleAnalyzing ? '正在解析参考图…' : draft.referenceArtStylePrompt ? '重新解析参考图' : '解析参考图画风'}
                    </button>
                    <small>JPG / PNG 会交给视觉模型提炼；视频仅作为参考素材保存</small>
                  </div>
                  {draft.referenceArtStylePrompt ? (
                    <label className="create-project-style-prompt-field is-analysis">
                      <span>参考图解析提示词 <small>{draft.referenceArtStylePrompt.length} / 5000</small></span>
                      <textarea
                        className="fos-textarea"
                        maxLength={5000}
                        value={draft.referenceArtStylePrompt}
                        onChange={(event) => set('referenceArtStylePrompt', event.target.value)}
                        aria-label="参考图解析提示词"
                      />
                    </label>
                  ) : null}
                  <label className="create-project-style-prompt-field">
                    <span>自定义画风提示词 <small>{draft.artStylePrompt.length} / 2000</small></span>
                    <textarea
                      className="fos-textarea"
                      maxLength={2000}
                      value={draft.artStylePrompt}
                      onChange={(event) => set('artStylePrompt', event.target.value)}
                      placeholder="填写后将完全覆盖上方作品风格，例如：90 年代港漫粗线条、高对比强阴影、主色冷调蓝灰。"
                    />
                  </label>
                  <div className="create-project-art-hint">
                    <AppIcon name="infoCircle" />
                    {draft.artStylePrompt.trim()
                      ? '已填写自定义画风：生成时完全忽略内置画风选项；参考图解析仅作补充，自定义要求优先。'
                      : '未填写自定义画风时，内置基础画风与参考图解析会合并，并统一注入资产、分镜与视频生成。'}
                  </div>
                </div>
              </section>
            </section>}
          </fieldset>

          {error ? <div className="create-project-error" role="alert"><AppIcon name="alert" />{error}</div> : null}
        </div>

        <footer className="fos-dialog-foot">
          {draft.creationMode === 'workflow' ? (
            <>
              {!submitting && !draft.name.trim() ? <span className="create-project-foot-hint"><AppIcon name="info" />填写作品名称后即可创建</span> : null}
              <button type="button" className="fos-btn fos-btn-ghost" disabled={submitting} onClick={() => void requestClose()}>取消</button>
              <button type="submit" className="fos-btn fos-btn-primary fos-btn-lg" disabled={submitting || !draft.name.trim()}>
                {submitting
                  ? <><AppIcon name="loader" className="animate-spin" />{submitStatus}</>
                  : '确认创建并进入工作台'}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="bw-cp-legacy-btn bw-cp-foot-link"
                disabled={submitting}
                onClick={() => {
                  set('creationMode', 'workflow')
                  setError(null)
                }}
              >
                {CREATE_COPY.legacy}
              </button>
              {isBatchMode && uploadingVideo ? <span className="bw-cp-foot-note">{CREATE_COPY.uploadingHint}</span> : null}
              <button type="button" className="fos-btn fos-btn-ghost" disabled={submitting} onClick={() => void requestClose()}>{CREATE_COPY.cancel}</button>
              <button
                type="submit"
                className="fos-btn fos-btn-primary fos-btn-lg"
                disabled={submitting || (isBatchMode && uploadingVideo) || (!isBatchMode && !draft.name.trim())}
              >
                {submitting
                  ? <><AppIcon name="loader" className="animate-spin" />{submitStatus}</>
                  : isBatchMode ? CREATE_COPY.submit : CREATE_COPY.submitCanvas}
              </button>
            </>
          )}
        </footer>
      </form>

      <VisualStylePickerModal
        open={stylePickerOpen}
        selectedStyleId={workflowModelConfig.visualStyleId}
        selectedStyleName={workflowModelConfig.visualStyleName}
        selectedStylePrompt={workflowModelConfig.visualStylePrompt}
        onSelect={(selection) => {
          setWorkflowModelConfig((prev) => ({
            ...prev,
            visualStyleId: selection.visualStyleId,
            visualStyleName: selection.visualStyleName,
            visualStylePrompt: selection.visualStylePrompt,
          }))
          if (selection.visualStyleId) {
            set('projectStyle', mapVisualStyleToProjectStyle(selection.visualStyleId))
          }
        }}
        onClose={() => setStylePickerOpen(false)}
      />
      </div>
    </ViewportDialogLayer>
  )
}
