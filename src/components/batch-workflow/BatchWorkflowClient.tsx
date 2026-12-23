'use client'

import './batch-workflow.css'
import './skill-source.css'
import './workflow-layout.css'
import { StageSkillSource, SkillSourcePicker } from './StageSkillSource'
import { stageEngine } from '@/lib/batch-workflow/stage-engine'
import { newSkillPreferences, stageSource } from '@/lib/batch-workflow/skill-source'
import type { SkillSourceMode } from '@/lib/batch-workflow/types'
import { workflowErrorText } from '@/lib/batch-workflow/workflow-error-text'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import * as NextAuthReact from 'next-auth/react'
import { viewerEntryPermissions } from '@/lib/permissions/gallery-entry'
import { useSearchParams } from 'next/navigation'
import { Link, useRouter } from '@/i18n/navigation'
import { FosShell, rememberProjectCreationMode, type FosProjectNavigation } from '@/components/frameos/FosShell'
import { fetchAllWorks } from '@/components/frameos/works/fetch-all-works'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import { ViewportPopover } from '@/components/ui/viewport-popover'
import { AppIcon } from '@/components/ui/icons'
import { StudioGallery } from '@/components/frameos/StudioGallery'
import { useWorkflowGallery, runLabels } from './WorkflowGallery'
import { ScriptImport } from './ScriptImport'
import { MediaImage } from '@/components/media/MediaImage'
import type { FrameosMaterialItem } from '@/components/frameos/materials/contracts'
import {
  isUploadCancelledError,
  uploadVideoMaterialWithMultipart,
  type VideoMultipartUploadProgress,
} from '@/lib/frameos/multipart-upload-client'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { takeMatch, shotVersion, usableMatch, type HistorySelection } from '@/lib/batch-workflow/video-version'
import { stageConflict } from '@/lib/batch-workflow/stage-integrity'
import { currentBoardWarnings } from '@/lib/batch-workflow/board-direction'
import type { GateResolutionMode } from '@/lib/batch-workflow/stage2-gate-recovery'
import { stage3Reminder } from '@/lib/batch-workflow/rewrite-revision'
import { confirmAction, promptText } from '@/lib/ui/feedback'
import { toCanvasDisplayImageUrl, toVideoPosterUrl } from '@/lib/media/image-url'
import { notifyProjectChanged } from '@/lib/projects/change-client'
import { projectBatchWorkflowHref, projectCanvasHref, projectLinkProps } from '@/lib/projects/navigation'
import {
  CREATE_WORKFLOW_DEFAULT_VIDEO_RESOLUTION,
  DEFAULT_WORKFLOW_MODEL_CONFIG,
  VIDEO_UNDERSTANDING_MODEL_OPTIONS,
  WORKFLOW_SKILL_STAGES,
  WORKFLOW_STAGES,
  WORKFLOW_STAGE_META,
  WORKFLOW_TRACK_LABELS,
  getNextWorkflowStage,
  hasBatchRunPendingAsyncTasks,
  hasItemPendingAsyncTasks,
  normalizeWorkflowModelConfig,
  pickCreateWorkflowDefaultImageModelKey,
  pickCreateWorkflowDefaultTextModelKey,
  pickCreateWorkflowDefaultVideoModelKey,
  resolveVideoUnderstandingModelLabel,
  type AssetsArtifact,
  type BatchItemDTO,
  type BatchRunCostDTO,
  type ImageAspectRatio,
  type VideoAspectRatio,
  type BatchRunDTO,
  type BatchRunMode,
  type BatchStageState,
  type OriginalScriptArtifact,
  type RewrittenScriptArtifact,
  type ScriptRewriteStageParams,
  type StoryboardStageParams,
  type SkillRefineProposal,
  type StageParams,
  type StageSkillDraftPatch,
  type StoryboardArtifact,
  type VideoGenArtifact,
  type VideoGenStageParams,
  type VideoUnderstandingModelId,
  type WorkflowAssetItem,
  type WorkflowModelConfig,
  type WorkflowQcReport,
  type WorkflowSkillDTO,
  type WorkflowStage,
  type WorkflowTemplateDTO,
} from '@/lib/batch-workflow/types'
import {
  ModelConfigPopover,
  type GenerationConfigOption,
  type ModelSlotKind,
} from './ModelConfigPopover'
import {
  WORKFLOW_IMAGE_RATIO_LABELS,
  WORKFLOW_VIDEO_RATIO_LABELS,
  modelDeclaresNoImageResolution,
  normalizeImageAspectRatioForOptions,
  normalizeVideoAspectRatioForOptions,
  resolveImageAspectRatioOptions,
  resolveVideoAspectRatioOptions,
} from './model-config-normalize'
import { SkillRefinementDock } from './SkillRefinementDock'
import { SkillLibraryModal } from './SkillLibraryModal'
import { isReverseLocation, needsBatchImage } from '@/lib/batch-workflow/asset-safety'
import { ExecutionBar, executionChoices, executionCharge, type ExecutionChoices } from './ExecutionBar'
import { PackageStageControl } from './PackageStageControl'
import {
  describeWorkflowApiError,
  buildQcPanelViewModel,
  resolveStageQcReport,
  createInFlightKeyGuard,
  expectedRevisionFor,
  stageSkillOverride,
  syncWorkflowSelection,
  flushWorkflowDraft,
  getApprovalBlockReason,
  getAutoWaitingReviewMessage,
  getStageRunBlockReason,
  hasBatchRunRunningStages,
  hasMeaningfulStageOutput,
  isStaleRevisionError,
  compactControlModelLabel,
  getStaleBannerModel,
  isTrialForSkill,
  mergeBatchRunWithRevisionGuard,
  performWithDraftFlush,
  readWorkflowMutationError,
  findMatchingVideoModel,
  resolveVideoModelMeta,
  resolveVideoSupportGenerateAudio,
  shouldAcceptWorkflowResponse,
  shouldAutoBindSavedSkillToRun,
  shouldClearDirtyAfterRun,
  startWorkflowSyncPolling,
  withExpectedRevision,
  WorkflowMutationError,
  type ResolvedVideoCapabilities,
} from './workflow-client-utils'
import { Stage1ScriptAnalysisView } from './stages/Stage1ScriptAnalysisView'
import { Stage2ScriptRewriteView } from './stages/Stage2ScriptRewriteView'
import { Stage3AssetsLookbookView } from './stages/Stage3AssetsLookbookView'
import {
  pruneDeletedSkillIdsFromCache,
  uploadStage3AssetImageToProject,
} from './stages/_helpers'
import { supportsRefinement } from '@/lib/batch-workflow/shot-refinement'
import { Stage4StoryboardView } from './stages/Stage4StoryboardView'
import type { VoiceLibraryConsent, VoiceLibraryPlan } from '@/lib/batch-workflow/voice-library'
import type { VoiceClipResult, VoiceClipSelection } from './stages/ShotVoiceClipDialog'
import { Stage5ScreeningRoomView } from './stages/Stage5ScreeningRoomView'
import {
  OPAQUE_TEAM_ALIAS_FALLBACK_LABEL,
  attachBatchVideoStageParams,
  isOpaqueTeamAliasModelKey,
  mergeVideoShotOverrides,
  resolveVideoDisplayName,
} from './stages/video-model-helpers'
import { WorkflowActionBar } from './WorkflowActionBar'
import { STAGE_VERB, deriveActionBar, type ActionBarPrimary, type ActionBarSecondary } from './action-bar'
import { WorkflowSourceInput } from './WorkflowSourceInput'
import { VisualStylePickerModal } from './VisualStylePickerModal'
import {
  getFeaturedWorkflowVisualStyles,
  mapVisualStyleToProjectStyle,
  resolveEffectiveWorkflowVisualStyle,
} from '@/lib/batch-workflow/visual-styles'
import { CREATE_COPY, SIMPLE_CTA_LABEL, SIMPLE_RUN_MODE_LABEL, SOURCE_COPY } from './stage-copy'
import { WorkflowMoreMenu, type WorkflowMoreMenuEntry } from './WorkflowMoreMenu'
import { buildVideoSeedInput, readMaterialDurationSec } from './source-seed'
import { resolveAutoWorkName } from '@/lib/batch-workflow/auto-name'
import type { StageCostInfo } from './stages/StageProgress'
import { estimateStageActionSeconds, expectedTakeSeconds, formatPointsFromCny } from '@/lib/batch-workflow/progress-estimate'
import {
  buildVideoGenerationBody,
  deriveVideoShotOverrides,
  confirmVideoBatch,
  getRegenerateAllCostConfirmation,
  type VideoGenerationOptions,
} from './video-generation-logic'
import {
  decideCanvasAction,
  decideCanvasSyncConflict,
  describeSkippedCanvasShots,
  isLegacyCanvasSyncConflict,
} from './canvas-sync-logic'

interface RawGenerationModel {
  modelKey: string
  name?: string
  label?: string
  description?: string | null
  unitPriceCny?: number | null
  available?: boolean
  configured?: boolean
  unavailableReason?: string | null
  runtimeModelKey?: string | null
  healthStatus?: string | null
  healthMessage?: string | null
  healthCheckedAt?: string | null
  options?: GenerationConfigOption['options']
  inputSchema?: Record<string, unknown> | null
  supportsInpaint?: boolean
  firstLastFrame?: boolean
  supportGenerateAudio?: boolean
  [key: string]: unknown
}

interface GenerationConfigState {
  workflowDefaults?: Record<string,string>
  videoUnderstandingModels: GenerationConfigOption[]
  textModels: GenerationConfigOption[]
  imageModels: GenerationConfigOption[]
  videoModels: GenerationConfigOption[]
  rawVideoModels: RawGenerationModel[]
  rawTextModels: RawGenerationModel[]
  rawImageModels: RawGenerationModel[]
  modelDisplayNames: Record<string, string>
  modelAliases: Record<string, string>
}

const FALLBACK_VIDEO_UNDERSTANDING_OPTIONS: GenerationConfigOption[] = VIDEO_UNDERSTANDING_MODEL_OPTIONS.map((opt) => ({
  modelKey: opt.id,
  name: opt.label,
  label: opt.label,
  description: opt.description,
  available: true,
  configured: true,
  runtimeModelKey: opt.runtimeModelKey,
}))

interface ToastMessage {
  id: string
  text: string
  tone: 'success' | 'error' | 'info'
}

interface TrialState {
  stage: WorkflowStage
  itemId: string
  skillId: string
  skillVersion: number
  trialOutput: unknown
  proposal: SkillRefineProposal | null
  draftPatch: StageSkillDraftPatch
}

interface WorkOption {
  id: string
  name: string
  canCreateProjects: boolean
}

interface ProjectOption {
  fallbackUrl?: string | null
  coverImageUrl?: string | null
  id: string
  name: string
  workId?: string | null
  workName?: string | null
  creationMode?: string
}

function mapRawToOption(raw: RawGenerationModel): GenerationConfigOption {
  const displayName = (raw.name || raw.label || raw.modelKey || '').trim() || raw.modelKey
  return {
    modelKey: raw.modelKey,
    name: displayName,
    ...(typeof raw.unitPriceCny === 'number' ? { unitPriceCny: raw.unitPriceCny } : {}),
    label: displayName,
    description: raw.description ?? null,
    available: raw.available !== false,
    configured: raw.configured,
    unavailableReason: raw.unavailableReason ?? null,
    runtimeModelKey: raw.runtimeModelKey ?? null,
    healthStatus: raw.healthStatus ?? null,
    healthMessage: raw.healthMessage ?? null,
    healthCheckedAt: raw.healthCheckedAt ?? null,
    options: raw.options ?? null,
    firstLastFrame: raw.firstLastFrame,
    supportGenerateAudio: raw.supportGenerateAudio,
    supportsInpaint: raw.supportsInpaint,
    supportsAdaptiveAspectRatio: typeof raw.supportsAdaptiveAspectRatio === 'boolean'
      ? raw.supportsAdaptiveAspectRatio
      : undefined,
    supportsFirstFrame: typeof raw.supportsFirstFrame === 'boolean'
      ? raw.supportsFirstFrame
      : undefined,
    inputSchema: raw.inputSchema ?? null,
    raw,
  }
}

function resolveModelDisplayLabel(
  modelKey: string,
  list: RawGenerationModel[],
  extraDisplayNames?: Readonly<Record<string, string>> | null,
): string {
  const key = (modelKey || '').trim()
  if (!key) return ''
  const hit = list.find((m) => m.modelKey === key || m.runtimeModelKey === key)
  const hitLabel = (hit?.name || hit?.label || '').trim()
  if (hitLabel && !isOpaqueTeamAliasModelKey(hitLabel)) return hitLabel
  const extra = extraDisplayNames?.[key]?.trim()
  if (extra) return extra
  if (isOpaqueTeamAliasModelKey(key)) return OPAQUE_TEAM_ALIAS_FALLBACK_LABEL
  const parts = key.split('::')
  return parts[parts.length - 1] || key
}

export function extractVideoCapabilities(
  videoModelKey: string,
  rawVideoModels: RawGenerationModel[],
  modelAliases?: Readonly<Record<string, string>> | null,
): ResolvedVideoCapabilities {
  const matched = findMatchingVideoModel(videoModelKey, rawVideoModels, modelAliases)
  return resolveVideoModelMeta(matched, videoModelKey)
}

const STAGE_STATUS_LABELS: Record<string, string> = {
  pending: '待执行',
  running: '运行中',
  waiting_review: '待审阅',
  approved: '已确认',
  completed: '已完成',
  failed: '失败',
  skipped: '已跳过',
}

function stageStatusTooltip(stage: WorkflowStage, state?: BatchStageState | null): string {
  const label = WORKFLOW_STAGE_META[stage].label
  if (state?.qcStatus === 'failed') return `${label}：质量检查未通过`
  if (state?.stale) return `${label}：上游已更新`
  const statusText = STAGE_STATUS_LABELS[state?.status || 'pending'] || '待执行'
  return `${label}：${statusText}`
}

function stageStatusClass(state?: BatchStageState | null, optimisticRunning = false): string {
  if (optimisticRunning) return 'is-running'
  if (!state) return ''
  if (state.qcStatus === 'failed') return 'is-failed'
  if (state.stale) return 'is-stale'
  if (state.status === 'running') return 'is-running'
  if (state.status === 'failed') return 'is-failed'
  if (state.status === 'waiting_review') return 'is-waiting'
  if (state.status === 'approved' || state.status === 'completed') return 'is-done'
  if (state.status === 'skipped') return 'is-skipped'
  return ''
}

function stageOutputBadge(
  stage: WorkflowStage,
  item: BatchItemDTO | null,
  state?: BatchStageState | null,
  optimisticRunning = false,
): string {
  if (optimisticRunning || state?.status === 'running') {
    return '运行中'
  }
  if (state?.qcStatus === 'failed') return '质检未通过'
  if (state?.status === 'failed') return '失败'
  if (state?.status === 'skipped') return '已跳过'
  if (!item) return '待执行'

  if (stage === 'script_analysis') {
    const s1 = item.stageOutputs.script_analysis
    if (s1 && s1.beats.length > 0) return `${s1.beats.length} 拍`
    return state?.status === 'waiting_review' ? '待审阅' : '待导入'
  }
  if (stage === 'script_rewrite') {
    const s2 = item.stageOutputs.script_rewrite
    if (s2 && s2.scenes.length > 0) return `${s2.scenes.length} 场`
    return '待洗稿'
  }
  if (stage === 'asset_extraction') {
    const s3 = item.stageOutputs.asset_extraction
    if (s3 && s3.items.length > 0) {
      const c = s3.items.filter((a) => a.kind === 'character').length
      const l = s3.items.filter((a) => a.kind === 'location').length
      const p = s3.items.filter((a) => a.kind === 'prop').length
      return `${c}角·${l}景·${p}物`
    }
    return '待抽取'
  }
  if (stage === 'storyboard') {
    const s4 = item.stageOutputs.storyboard
    if (s4 && s4.shots.length > 0) return `${s4.shots.length} 镜`
    return '待分镜'
  }
  const s5 = item.stageOutputs.video_gen
  if (s5 && s5.totalCount > 0) return `${s5.readyCount}/${s5.totalCount} 成片`
  return '待生视频'
}

function predictNextAutoStage(
  item: BatchItemDTO | null,
  templateStages?: ReadonlyArray<{ stage: WorkflowStage; enabled?: boolean }> | null,
): WorkflowStage | null {
  if (!item) return null
  const enabledStages = templateStages && templateStages.length > 0
    ? templateStages.filter((s) => s.enabled !== false).map((s) => s.stage)
    : [...WORKFLOW_STAGES]

  const resolveAtIndex = (index: number): WorkflowStage | null => {
    const st = enabledStages[index]
    if (!st) return null
    const state = item.stageStates?.[st]
    if (!state || state.status === 'pending' || state.status === 'failed' || state.status === 'running') {
      return st
    }
    if (state.status === 'waiting_review') {
      if (
        st === 'asset_extraction'
        && item.stageOutputs?.asset_extraction?.items?.some((a) => a.status === 'pending' && !isReverseLocation(a))
      ) {
        return st
      }
      return enabledStages[index + 1] ?? st
    }
    return null
  }

  const currentIdx = item.currentStage ? enabledStages.indexOf(item.currentStage) : -1
  if (currentIdx >= 0) {
    const direct = resolveAtIndex(currentIdx)
    if (direct) return direct
    for (let i = currentIdx + 1; i < enabledStages.length; i += 1) {
      const next = resolveAtIndex(i)
      if (next) return next
    }
    return null
  }

  for (let i = 0; i < enabledStages.length; i += 1) {
    const fallback = resolveAtIndex(i)
    if (fallback) return fallback
  }
  return null
}

function resolveItemCoverThumb(item: BatchItemDTO): string | null {
  const s3Ready = item.stageOutputs.asset_extraction?.items.find((a) => a.imageUrl || a.storageKey)
  if (s3Ready) return toCanvasDisplayImageUrl(s3Ready.imageUrl || s3Ready.storageKey || null, 480)
  const rawVideo = item.inputPayload.sourceVideoUrl || item.inputPayload.sourceVideoStorageKey
  if (rawVideo) return toVideoPosterUrl(rawVideo, 480)
  return null
}

function isItemReadyToAutoContinue(
  item: BatchItemDTO,
  templateStages?: readonly { stage: WorkflowStage; enabled?: boolean }[] | null,
): boolean {
  if (hasItemPendingAsyncTasks(item)) return false
  if (item.status === 'failed' || item.status === 'completed') return false
  const enabledStages = WORKFLOW_STAGES.filter((stage) => {
    const cfg = templateStages?.find((entry) => entry.stage === stage)
    return cfg ? cfg.enabled !== false : true
  })
  for (let idx = 0; idx < enabledStages.length - 1; idx += 1) {
    const stage = enabledStages[idx]
    const nextStage = enabledStages[idx + 1]
    const st = item.stageStates[stage]
    const nextSt = item.stageStates[nextStage]
    const stageDone = Boolean(
      st && (st.status === 'completed' || st.status === 'approved' || st.status === 'waiting_review' || st.status === 'skipped'),
    )
    if (stageDone && nextSt?.status === 'pending') return true
  }
  return false
}

function findAutoContinueItemId(
  run: BatchRunDTO,
  preferredItemId?: string | null,
): string | null {
  if (run.runMode !== 'auto') return null
  const items = run.items || []
  const templateStages = run.templateSnapshot?.stages
  if (preferredItemId) {
    const preferred = items.find((item) => item.id === preferredItemId)
    if (preferred && isItemReadyToAutoContinue(preferred, templateStages)) {
      return preferred.id
    }
  }
  const fallback = items.find((item) => isItemReadyToAutoContinue(item, templateStages))
  return fallback?.id || null
}

let elapsedValue = 0
let elapsedTimer: ReturnType<typeof setInterval> | null = null
const elapsedListeners = new Set<() => void>()
function publishElapsed(value: number) {
  if (elapsedValue === value) return
  elapsedValue = value
  elapsedListeners.forEach((listener) => listener())
}
function setElapsedStartedAt(startedAt: string | number | null | undefined) {
  if (elapsedTimer) clearInterval(elapsedTimer)
  elapsedTimer = null
  const started = typeof startedAt === 'string' ? Date.parse(startedAt) : startedAt
  if (!started || !Number.isFinite(started)) {
    publishElapsed(0)
    return
  }
  const update = () => publishElapsed(Math.max(1, Math.floor((Date.now() - started) / 1000)))
  update()
  elapsedTimer = setInterval(update, 1000)
}
function subscribeElapsed(listener: () => void) {
  elapsedListeners.add(listener)
  return () => elapsedListeners.delete(listener)
}
function getElapsedSnapshot() {
  return elapsedValue
}
function ElapsedSeconds() {
  const elapsed = useSyncExternalStore(subscribeElapsed, getElapsedSnapshot, () => 0)
  return <>{elapsed > 0 ? ` ${elapsed}s` : '…'}</>
}
function WithElapsedSeconds({ active, children }: { active: boolean; children: (elapsed: number) => ReactNode }) {
  const elapsed = useSyncExternalStore(subscribeElapsed, getElapsedSnapshot, () => 0)
  return <>{children(active ? elapsed : 0)}</>
}

const LAST_PROJECT_STORAGE_KEY = 'wf-last-project'

interface BatchWorkflowBootstrapSnapshot {
  projectName: string
  parentWorkId: string | null
  parentWorkName: string
  canDeleteProject: boolean
  skills: WorkflowSkillDTO[]
  templates: WorkflowTemplateDTO[]
  runs: BatchRunDTO[]
  selectedRunId: string | null
  activeRun: BatchRunDTO | null
  selectedItemId: string | null
  activeStage: WorkflowStage
  genConfig: GenerationConfigState
  workOptions: WorkOption[]
  projectOptions: ProjectOption[]
}

const WORKFLOW_BOOTSTRAP_CACHE = new Map<string, BatchWorkflowBootstrapSnapshot>()

const EMPTY_GEN_CONFIG: GenerationConfigState = {
  videoUnderstandingModels: FALLBACK_VIDEO_UNDERSTANDING_OPTIONS,
  textModels: [],
  imageModels: [],
  videoModels: [],
  rawTextModels: [],
  rawImageModels: [],
  rawVideoModels: [],
  modelDisplayNames: {},
  modelAliases: {},
}

const FALLBACK_VIEWER_SESSION_CTX = createContext<
  { data?: ReturnType<typeof NextAuthReact.useSession>['data'] } | undefined
>(undefined)

function useOptionalViewerSession() {
  const rawCtx = (
    NextAuthReact as unknown as { SessionContext?: typeof FALLBACK_VIEWER_SESSION_CTX }
  ).SessionContext
  const ctxVal = useContext(rawCtx ?? FALLBACK_VIEWER_SESSION_CTX)
  if (rawCtx) return ctxVal?.data ?? null
  // eslint-disable-next-line react-hooks/rules-of-hooks -- NextAuthReact.SessionContext is a static module-level constant
  return NextAuthReact.useSession()?.data ?? null
}

export function BatchWorkflowClient({
  projectId,
  canManageSkills = false,
  canPromotePlatformDefaults = false,
  initialOpenStudio = false,
}: {
  projectId?: string
  canManageSkills?: boolean
  canPromotePlatformDefaults?: boolean
  initialOpenStudio?: boolean
}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const viewerSession = useOptionalViewerSession()
  const viewer = viewerSession?.user
  const bootstrapCacheKey = `${viewer?.id || 'loading'}:${canManageSkills ? 'admin' : 'user'}:${projectId || '__standalone__'}`
  const initialBootstrap = WORKFLOW_BOOTSTRAP_CACHE.get(bootstrapCacheKey) ?? null

  const [projectName, setProjectName] = useState(initialBootstrap?.projectName ?? '')
  const [parentWorkId, setParentWorkId] = useState<string | null>(initialBootstrap?.parentWorkId ?? null)
  const [parentWorkName, setParentWorkName] = useState(initialBootstrap?.parentWorkName ?? '')
  const [canDeleteProject, setCanDeleteProject] = useState(initialBootstrap?.canDeleteProject ?? false)
  const canRenameProject = canDeleteProject || viewer?.projectLeader === true
  const [projectLoadError, setProjectLoadError] = useState<string | null>(null)
  const [deletingProject, setDeletingProject] = useState(false)
  const [renamingProject, setRenamingProject] = useState(false)
  const [showPromoteDefaultsModal, setShowPromoteDefaultsModal] = useState(false)
  const [promotingPlatformDefaults, setPromotingPlatformDefaults] = useState(false)
  const [skills, setSkills] = useState<WorkflowSkillDTO[]>(initialBootstrap?.skills ?? [])
  const [skillCacheById, setSkillCacheById] = useState<Record<string, WorkflowSkillDTO>>({})
  const [templates, setTemplates] = useState<WorkflowTemplateDTO[]>(initialBootstrap?.templates ?? [])
  const [runs, setRuns] = useState<BatchRunDTO[]>(initialBootstrap?.runs ?? [])
  const [selectedRunId, setSelectedRunId] = useState<string | null>(initialBootstrap?.selectedRunId ?? null)
  const [activeRun, setActiveRun] = useState<BatchRunDTO | null>(initialBootstrap?.activeRun ?? null)
  const [selectedItemId, setSelectedItemId] = useState<string | null>(initialBootstrap?.selectedItemId ?? null)
  const [activeStage, setActiveStage] = useState<WorkflowStage>(initialBootstrap?.activeStage ?? 'script_analysis')

  const [genConfig, setGenConfig] = useState<GenerationConfigState>(initialBootstrap?.genConfig ?? EMPTY_GEN_CONFIG)

  // Popover & Modal anchors/toggles
  const runSwitcherRef = useRef<HTMLButtonElement>(null)
  const workMenuRef = useRef<HTMLButtonElement>(null)
  const modelMenuBtnRef = useRef<HTMLButtonElement>(null)
  const costBtnRef = useRef<HTMLButtonElement>(null)
  const [runCost, setRunCost] = useState<BatchRunCostDTO | null>(null)
  const [openCostPopover, setOpenCostPopover] = useState(false)
  const stageSkillAnchorRefs = useRef<Record<WorkflowStage, HTMLButtonElement | null>>({
    script_analysis: null,
    script_rewrite: null,
    asset_extraction: null,
    storyboard: null,
    video_gen: null,
  })
  const stageSkillPopoverAnchorRef = useRef<HTMLElement | null>(null)

  const [openRunSwitcher, setOpenRunSwitcher] = useState(false)
  const [openWorkMenu, setOpenWorkMenu] = useState(false)
  const [openModelPopover, setOpenModelPopover] = useState<ModelSlotKind | null>(null)
  // Keep the content edge aligned with the action bar on both overlay and classic scrollbars.
  const alignWorkbench = useCallback((node: HTMLDivElement | null) => {
    if (!node || typeof ResizeObserver === 'undefined') return
    const sync = () => node.style.setProperty('--wf-scroll-width', `${node.offsetWidth - node.clientWidth}px`)
    const observer = new ResizeObserver(sync)
    observer.observe(node)
    sync()
    return () => observer.disconnect()
  }, [])
  const [modelSettingsOpen, setModelSettingsOpen] = useState(false)
  const [openModelMenu, setOpenModelMenu] = useState(false)
  const [openStageSkillPopover, setOpenStageSkillPopover] = useState<WorkflowStage | null>(null)
  const [renamingSkillId, setRenamingSkillId] = useState<string | null>(null)
  const [renamingSkillName, setRenamingSkillName] = useState('')
  const [savingSkillRename, setSavingSkillRename] = useState(false)
  const [visualStylePickerTarget, setVisualStylePickerTarget] = useState<'active_run' | 'new_run' | null>(null)
  const imageChipRef = useRef<HTMLButtonElement>(null)
  const videoChipRef = useRef<HTMLButtonElement>(null)
  const moreModelsChipRef = useRef<HTMLButtonElement>(null)
  const skillChipRef = useRef<HTMLButtonElement>(null)
  const modelPopoverAnchorRef = useRef<HTMLElement | null>(null)
  const [showGallery, setShowGallery] = useState(!projectId && !initialOpenStudio)
  const galleryVisible = !projectId && showGallery
  const gallery = useWorkflowGallery(galleryVisible, viewer?.id)
  const [showCreateRunModal, setShowCreateRunModal] = useState(Boolean(!projectId && searchParams?.get('script')))
  const [showAddItemModal, setShowAddItemModal] = useState(false)

  // Admin-only Skill Refinement & Library state
  const [skillDockOpen, setSkillDockOpen] = useState(false)
  const [skillLibraryOpen, setSkillLibraryOpen] = useState(false)
  const [skillLibraryInitialId, setSkillLibraryInitialId] = useState<string | null>(null)
  const openSkillStudio = useCallback((skillId?: string | null) => {
    setSkillLibraryInitialId(skillId || null)
    setSkillLibraryOpen(true)
  }, [])
  const consumedInitialStudioRef = useRef(false)
  const studioQueryParam = searchParams?.get('studio') ?? null
  useEffect(() => {
    if (!canManageSkills || typeof window === 'undefined') return
    const windowStudioParam = (() => {
      try {
        return new URLSearchParams(window.location.search).get('studio')
      } catch {
        return null
      }
    })()
    const shouldOpenFromInitial = initialOpenStudio && !consumedInitialStudioRef.current
    const shouldOpenFromQuery = studioQueryParam === 'skills' || windowStudioParam === 'skills'
    if (!shouldOpenFromInitial && !shouldOpenFromQuery) return

    if (shouldOpenFromInitial) consumedInitialStudioRef.current = true
    setSkillLibraryOpen(true)

    if (shouldOpenFromQuery) {
      try {
        const nextParams = new URLSearchParams(searchParams?.toString() || window.location.search)
        nextParams.delete('studio')
        const pathname = projectId ? projectBatchWorkflowHref(projectId) : '/batch-workflow'
        const nextQuery = Object.fromEntries(nextParams.entries())
        if (typeof router.replace === 'function') {
          router.replace(
            Object.keys(nextQuery).length > 0 ? { pathname, query: nextQuery } : { pathname },
            { scroll: false },
          )
        } else {
          const url = new URL(window.location.href)
          url.searchParams.delete('studio')
          window.history.replaceState(null, '', url.pathname + (url.search ? url.search : '') + url.hash)
        }
      } catch {
        // Ignore restricted URL contexts.
      }
    }
  }, [canManageSkills, initialOpenStudio, projectId, router, searchParams, studioQueryParam])

  useEffect(() => {
    if (!canManageSkills || typeof window === 'undefined') return
    const handleOpenStudioEvent = () => {
      setSkillLibraryOpen(true)
    }
    window.addEventListener('nori:open-skill-studio', handleOpenStudioEvent)
    return () => window.removeEventListener('nori:open-skill-studio', handleOpenStudioEvent)
  }, [canManageSkills])
  const [quotedSnippet, setQuotedSnippet] = useState<{ label: string; text: string } | null>(null)

  // A/B Trial Comparison State
  const [trialState, setTrialState] = useState<TrialState | null>(null)
  const [trialViewMode, setTrialViewMode] = useState<'original' | 'trial'>('trial')

  // Loading & Mutation Flags
  const [loadingInitial, setLoadingInitial] = useState(!initialBootstrap)
  const [loadingRun, setLoadingRun] = useState(false)
  const [savingModelConfig, setSavingModelConfig] = useState(false)
  const [runningStageKey, setRunningStageKey] = useState<WorkflowStage | null>(null)
  const [submittingVideoKeys, setSubmittingVideoKeys] = useState<ReadonlySet<string>>(() => new Set())
  const submittingVideoKeysRef = useRef<Set<string>>(new Set())
  const confirmingVideoBatchRef = useRef(false)
  const inFlightVideoRequestsRef = useRef(0)
  const [advancingRun, setAdvancingRun] = useState(false)
  const [generatingAssets, setGeneratingAssets] = useState(false)
  const [savingDraft, setSavingDraft] = useState(false)
  const [regenSignal, setRegenSignal] = useState(0)
  const [pastedScriptDraft, setPastedScriptDraft] = useState<{ itemId: string; text: string } | null>(null)
  const [adoptingTrial, setAdoptingTrial] = useState(false)
  const [materializingCanvas, setMaterializingCanvas] = useState(false)
  const [canvasStaleByItemId, setCanvasStaleByItemId] = useState<Record<string, boolean>>({})
  const [dismissedStaleKeys, setDismissedStaleKeys] = useState<Set<string>>(new Set())
  const [draftSyncNonce, setDraftSyncNonce] = useState(0)
  const [optimisticRunningSince, setOptimisticRunningSince] = useState<number | null>(null)
  const runningStage = runningStageKey !== null

  // Create Run / Work Modal State
  const [workOptions, setWorkOptions] = useState<WorkOption[]>(initialBootstrap?.workOptions ?? [])
  const [projectOptions, setProjectOptions] = useState<ProjectOption[]>(initialBootstrap?.projectOptions ?? [])
  const [createModalMode, setCreateModalMode] = useState<'new_work' | 'existing_project'>(projectId ? 'existing_project' : 'new_work')
  const [newWorkParentId, setNewWorkParentId] = useState('')
  const [newRunProjectId, setNewRunProjectId] = useState(projectId || '')
  const [newRunTitle, setNewRunTitle] = useState('')
  const [newRunTemplateId, setNewRunTemplateId] = useState('')
  const [newRunMode, setNewRunMode] = useState<BatchRunMode>('gated')
  const [newSkillSource, setNewSkillSource] = useState<SkillSourceMode>('skill_package')
  const [visionChoice, setNewRunVideoUnderstandingModel] = useState<VideoUnderstandingModelId>()
  const newRunVideoUnderstandingModel = visionChoice ?? VIDEO_UNDERSTANDING_MODEL_OPTIONS.find(opt=>opt.id===genConfig.workflowDefaults?.videoUnderstandingModel)?.id ?? DEFAULT_WORKFLOW_MODEL_CONFIG.videoUnderstandingModel
  const [newRunVisualStyle, setNewRunVisualStyle] = useState<{
    visualStyleId: string | null
    visualStyleName: string | null
    visualStylePrompt: string | null
  }>({ visualStyleId: null, visualStyleName: null, visualStylePrompt: null })
  const [newRunImageModelKey, setNewRunImageModelKey] = useState('')
  const [newRunImageAspectRatio, setNewRunImageAspectRatio] = useState<ImageAspectRatio>(
    DEFAULT_WORKFLOW_MODEL_CONFIG.imageAspectRatio,
  )
  const [newRunImageResolution, setNewRunImageResolution] = useState(DEFAULT_WORKFLOW_MODEL_CONFIG.imageResolution)
  const [newRunVideoAspectRatio, setNewRunVideoAspectRatio] = useState<VideoAspectRatio>(DEFAULT_WORKFLOW_MODEL_CONFIG.videoAspectRatio)
  const [newRunVideoResolution, setNewRunVideoResolution] = useState<string>(CREATE_WORKFLOW_DEFAULT_VIDEO_RESOLUTION)
  const [newRunVideoModelKey, setNewRunVideoModelKey] = useState('')
  const [newRunPastedScript, setNewRunPastedScript] = useState('')
  const [newRunSkipScriptRewrite, setNewRunSkipScriptRewrite] = useState(false)
  const [newSourceMode, setNewSourceMode] = useState<'video' | 'script'>(!projectId && searchParams?.get('script') ? 'script' : 'video')
  const [newRunVideo, setNewRunVideo] = useState<FrameosMaterialItem | null>(null)
  const [newRunUploading, setNewRunUploading] = useState(false)
  const [newRunUploadProgress, setNewRunUploadProgress] = useState<VideoMultipartUploadProgress | null>(null)
  const [newRunUploadingFileName, setNewRunUploadingFileName] = useState<string | null>(null)
  const newRunUploadAbortRef = useRef<AbortController | null>(null)
  const [newRunSourceError, setNewRunSourceError] = useState<string | null>(null)
  const [newRunTitleTouched, setNewRunTitleTouched] = useState(false)
  const [createAdvancedOpen, setCreateAdvancedOpen] = useState(false)
  const createAdvancedPanelRef = useRef<HTMLDivElement>(null)
  const [creatingRun, setCreatingRun] = useState(false)

  // Add Item Modal State
  const [addItemTitle, setAddItemTitle] = useState('')
  const [addItemMode, setAddItemMode] = useState<'video' | 'script'>('video')
  const [addItemVideo, setAddItemVideo] = useState<FrameosMaterialItem | null>(null)
  const [addItemScript, setAddItemScript] = useState('')
  const [addItemSkipScriptRewrite, setAddItemSkipScriptRewrite] = useState(false)
  const [addItemUploading, setAddItemUploading] = useState(false)
  const [addItemUploadProgress, setAddItemUploadProgress] = useState<VideoMultipartUploadProgress | null>(null)
  const [addItemUploadingFileName, setAddItemUploadingFileName] = useState<string | null>(null)
  const addItemUploadAbortRef = useRef<AbortController | null>(null)
  const [addItemTitleTouched, setAddItemTitleTouched] = useState(false)
  const [addItemError, setAddItemError] = useState<string | null>(null)
  const [addingItem, setAddingItem] = useState(false)

  // Floating Toasts (rendered via ViewportDialogLayer)
  const [toasts, setToasts] = useState<ToastMessage[]>([])
  const [canvasSyncPrompt, setCanvasSyncPrompt] = useState<{
    runId: string
    itemId: string
    check: { canvasId?: string; projectId?: string; canvasUrl?: string; href?: string; stale?: boolean }
  } | null>(null)
  const [adoptDerivedModal, setAdoptDerivedModal] = useState<{
    defaultName: string
    value: string
  } | null>(null)

  // Latest draft getter, dirty flag, mutation ordering & in-flight flush guard
  const activeDraftGetterRef = useRef<{ stage: WorkflowStage; get: () => unknown } | null>(null)
  const getStageDraft = useCallback((stage: WorkflowStage): unknown => {
    const registered = activeDraftGetterRef.current
    return registered && registered.stage === stage ? registered.get() : undefined
  }, [])
  const activeStageDirtyRef = useRef(false)
  const activeItemIdRef = useRef<string | null>(null)
  const activeRevisionItemRef = useRef<BatchItemDTO | null>(null)
  const activeRunRef = useRef<BatchRunDTO | null>(activeRun)
  activeRunRef.current = activeRun

  useEffect(() => {
    if (!showPromoteDefaultsModal) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || promotingPlatformDefaults) return
      event.preventDefault()
      setShowPromoteDefaultsModal(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [promotingPlatformDefaults, showPromoteDefaultsModal])
  // Run being navigated to while activeRunRef is cleared; lets its detail response through.
  const selectedRunIdRef = useRef<string | null>(null)
  const activeStageRef = useRef<WorkflowStage>(activeStage)
  activeStageRef.current = activeStage
  const mutationSeqRef = useRef(0)
  const detailRequestSeqRef = useRef(0)
  const loadAllSeqRef = useRef(0)
  const actionBarPrimaryTriggerRef = useRef<(() => boolean) | null>(null)
  const flushInFlightRef = useRef<Promise<void> | null>(null)
  const lastFlushSavedRef = useRef(true)
  const staleConflictHandlerRef = useRef<(() => Promise<void>) | null>(null)
  const flushBeforeSwitchRef = useRef<(() => Promise<void>) | null>(null)
  const realShotTrialGuardRef = useRef(createInFlightKeyGuard())
  const registerActiveDraftGetter = useCallback((stage: WorkflowStage, getter: (() => unknown) | null) => {
    if (!getter) {
      if (activeDraftGetterRef.current?.stage === stage) activeDraftGetterRef.current = null
      return
    }
    activeDraftGetterRef.current = { stage, get: getter }
  }, [])
  const registerS1DraftGetter = useCallback(
    (getter: (() => unknown) | null) => registerActiveDraftGetter('script_analysis', getter),
    [registerActiveDraftGetter],
  )
  const registerS2DraftGetter = useCallback(
    (getter: (() => unknown) | null) => registerActiveDraftGetter('script_rewrite', getter),
    [registerActiveDraftGetter],
  )
  const s2ParamsGetterRef = useRef<(() => ScriptRewriteStageParams | null) | null>(null)
  const registerS2ParamsGetter = useCallback(
    (getter: (() => ScriptRewriteStageParams | null) | null) => {
      s2ParamsGetterRef.current = getter
    },
    [],
  )
  const registerS3DraftGetter = useCallback(
    (getter: (() => unknown) | null) => registerActiveDraftGetter('asset_extraction', getter),
    [registerActiveDraftGetter],
  )
  const registerS4DraftGetter = useCallback(
    (getter: (() => unknown) | null) => registerActiveDraftGetter('storyboard', getter),
    [registerActiveDraftGetter],
  )
  const handleActiveStageDirtyChange = useCallback((isDirty: boolean) => {
    activeStageDirtyRef.current = isDirty
    if (!isDirty && activeRunRef.current && activeItemIdRef.current) {
      const latest = activeRunRef.current.items?.find((item) => item.id === activeItemIdRef.current)
      if (latest) activeRevisionItemRef.current = latest
    }
  }, [])

  const lastToastRef = useRef<{ text: string; tone: string; at: number } | null>(null)
  const notify = useCallback((text: string, tone: 'success' | 'error' | 'info' = 'info') => {
    const now = Date.now()
    if (
      lastToastRef.current
      && lastToastRef.current.tone === tone
      && now - lastToastRef.current.at < 750
      && (
        lastToastRef.current.text === text
        || (text.includes('试跑') && lastToastRef.current.text.includes('试跑'))
      )
    ) {
      return
    }
    lastToastRef.current = { text, tone, at: now }
    const id = `${now}_${Math.random().toString(36).slice(2, 6)}`
    setToasts((prev) => [...prev.slice(-3), { id, text, tone }])
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, 4600)
  }, [])

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])

  const acquireVideoShotSubmissionKeys = useCallback((itemId: string, shotIds: readonly string[]): (() => void) | null => {
    const normalized = Array.from(new Set(shotIds.map((id) => id.trim()).filter(Boolean)))
    if (normalized.length === 0) return () => {}
    const keys = normalized.map((shotId) => `${itemId}:${shotId}`)
    if (keys.some((key) => submittingVideoKeysRef.current.has(key))) {
      return null
    }
    for (const key of keys) submittingVideoKeysRef.current.add(key)
    setSubmittingVideoKeys(new Set(submittingVideoKeysRef.current))
    let released = false
    return () => {
      if (released) return
      released = true
      for (const key of keys) submittingVideoKeysRef.current.delete(key)
      setSubmittingVideoKeys(new Set(submittingVideoKeysRef.current))
    }
  }, [])

  // Sync run helper
  const syncRunState = useCallback((
    updated: BatchRunDTO,
    preferredItemId?: string | null,
    options?: {
      preserveDirtyDraft?: boolean
      requestSeq?: number
      allowConcurrentRevisionMerge?: boolean
    },
  ): boolean => {
    const currentRunId = activeRunRef.current?.id || selectedRunIdRef.current
    if (options?.requestSeq !== undefined) {
      const acceptBySeq = shouldAcceptWorkflowResponse(
        { runId: updated.id, sequence: options.requestSeq },
        activeRunRef.current?.id,
        mutationSeqRef.current,
      )
      const acceptConcurrent = Boolean(
        options.allowConcurrentRevisionMerge
        && updated.id === activeRunRef.current?.id,
      )
      if (!acceptBySeq && !acceptConcurrent) return false
    }
    setRuns((prev) => prev.some((run) => run.id === updated.id)
      ? prev.map((run) => run.id === updated.id ? { ...run, ...updated } : run)
      : prev)
    if (!currentRunId || updated.id !== currentRunId) return false
    const dirtyItemId = options?.preserveDirtyDraft && activeStageDirtyRef.current
      ? activeItemIdRef.current
      : null
    const merged = mergeBatchRunWithRevisionGuard(activeRunRef.current, updated, {
      dirtyItemId,
      dirtyStage: dirtyItemId ? activeStageRef.current : null,
      allowEqualRevisionVideoMerge: Boolean(options?.allowConcurrentRevisionMerge),
    })
    activeRunRef.current = merged
    setActiveRun(merged)
    setRuns((prev) => {
      const exists = prev.some((r) => r.id === merged.id)
      return exists ? prev.map((r) => (r.id === merged.id ? { ...r, ...merged } : r)) : [merged, ...prev]
    })
    const next = syncWorkflowSelection(merged.items || [], preferredItemId, activeItemIdRef, activeRevisionItemRef)
    setSelectedItemId(next)
    return true
  }, [])

  const loadRunDetail = useCallback(async (
    runId: string,
    silent = false,
    signal?: AbortSignal,
    preserveDirtyDraft = false,
    syncPending = false,
  ): Promise<BatchRunDTO | null> => {
    if (!silent) setLoadingRun(true)
    const requestSeq = ++detailRequestSeqRef.current
    const startMutSeq = mutationSeqRef.current
    try {
      const response = syncPending
        ? await apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(runId)}/sync`, { method: 'POST', signal })
        : await apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(runId)}`, { cache: 'no-store', signal })
      if (!response.ok) throw await readWorkflowMutationError(response, '加载工作流批次失败')
      const payload = await response.json() as { run?: BatchRunDTO }
      if (
        payload.run
        && mutationSeqRef.current === startMutSeq
        && shouldAcceptWorkflowResponse(
          { runId, sequence: requestSeq },
          activeRunRef.current?.id || runId,
          detailRequestSeqRef.current,
        )
      ) {
        syncRunState(payload.run, undefined, { preserveDirtyDraft })
        return payload.run
      }
      return null
    } catch (err) {
      if (!silent) notify(err instanceof Error ? err.message : '加载工作流批次失败', 'error')
      return null
    } finally {
      if (!silent) setLoadingRun(false)
    }
  }, [notify, syncRunState])

  const loadSkillsAndTemplates = useCallback(async () => {
    try {
      const [skillsRes, templatesRes] = await Promise.all([
        apiFetch(`/api/batch-workflow/skills${canManageSkills ? '' : '?view=summary'}`, { cache: 'no-store' }),
        apiFetch('/api/batch-workflow/templates', { cache: 'no-store' }),
      ])
      if (skillsRes.ok) {
        const sp = await skillsRes.json() as { skills?: WorkflowSkillDTO[] }
        if (Array.isArray(sp.skills)) {
          setSkills(sp.skills)
          setSkillCacheById((prev) => {
            const next = { ...prev }
            for (const sk of sp.skills!) next[sk.id] = sk
            return next
          })
        }
      }
      if (templatesRes.ok) {
        const tp = await templatesRes.json() as { templates?: WorkflowTemplateDTO[] }
        if (Array.isArray(tp.templates)) setTemplates(tp.templates)
      }
    } catch {
      // Keep existing state on transient error.
    }
  }, [canManageSkills])

  useEffect(() => {
    if (!canManageSkills || !skillLibraryOpen) return
    void loadSkillsAndTemplates()
  }, [canManageSkills, loadSkillsAndTemplates, skillLibraryOpen])

  const loadAll = useCallback(async () => {
    const loadSeq = ++loadAllSeqRef.current
    const hasWarmCache = WORKFLOW_BOOTSTRAP_CACHE.has(bootstrapCacheKey)
    if (!hasWarmCache) setLoadingInitial(true)
    setProjectLoadError(null)
    if (projectId) {
      rememberProjectCreationMode(projectId, 'batch_workflow')
    }
    try {
      const runsQuery = projectId ? `?projectId=${encodeURIComponent(projectId)}&limit=50` : '?scope=mine&limit=50'
      const genConfigQuery = `?module=workflow${projectId ? `&projectId=${encodeURIComponent(projectId)}` : ''}`

      const [skillsRes, templatesRes, runsRes, genConfigRes, projectRes, worksDirectory] = await Promise.all([
        apiFetch(`/api/batch-workflow/skills${canManageSkills ? '' : '?view=summary'}`, { cache: 'no-store' }),
        apiFetch('/api/batch-workflow/templates', { cache: 'no-store' }),
        apiFetch(`/api/batch-workflow/runs${runsQuery}`, { cache: 'no-store' }),
        apiFetch(`/api/frameos/generation-config${genConfigQuery}`, { cache: 'no-store' }).catch(() => null),
        projectId
          ? apiFetch(`/api/projects/${encodeURIComponent(projectId)}`, { cache: 'no-store' }).catch(() => null)
          : Promise.resolve(null),
        !projectId
          ? fetchAllWorks({ pageSize: 50, fallbackErrorMessage: '加载项目目录失败' }).catch(() => null)
          : Promise.resolve(null),
      ])

      if (projectId && ((projectRes && (projectRes.status === 404 || projectRes.status === 403)) || runsRes.status === 404 || runsRes.status === 403)) {
        const message = (projectRes && projectRes.status === 403) || runsRes.status === 403
          ? '当前账号无权访问该视频工作流作品。'
          : '该视频工作流作品不存在，或已被移入回收站。'
        WORKFLOW_BOOTSTRAP_CACHE.delete(bootstrapCacheKey)
        setProjectLoadError(message)
        setRuns([])
        selectedRunIdRef.current = null
        activeRunRef.current = null
        setSelectedRunId(null)
        setActiveRun(null)
        setSelectedItemId(null)
        return
      }

      if (!skillsRes.ok) throw new Error(await readApiErrorMessage(skillsRes, '加载 Skill 列表失败'))
      if (!templatesRes.ok) throw new Error(await readApiErrorMessage(templatesRes, '加载赛道模板失败'))
      if (!runsRes.ok) throw new Error(await readApiErrorMessage(runsRes, '加载工作流批次失败'))

      const skillsPayload = await skillsRes.json() as { skills?: WorkflowSkillDTO[] }
      const templatesPayload = await templatesRes.json() as { templates?: WorkflowTemplateDTO[] }
      const runsPayload = await runsRes.json() as { runs?: BatchRunDTO[] }

      const nextSkills = Array.isArray(skillsPayload.skills) ? skillsPayload.skills : []
      const nextTemplates = Array.isArray(templatesPayload.templates) ? templatesPayload.templates : []
      const nextRuns = Array.isArray(runsPayload.runs) ? runsPayload.runs : []

      setSkills(nextSkills)
      setTemplates(nextTemplates)
      setRuns(nextRuns)
      if (!newRunTemplateId && nextTemplates.length > 0) {
        const defTpl = nextTemplates.find((t) => t.isDefault) || nextTemplates[0]
        setNewRunTemplateId(defTpl.id)
      }

      if (genConfigRes && genConfigRes.ok) {
        const gp = await genConfigRes.json() as {
          workflowDefaults?: Record<string,string>
          videoUnderstandingModels?: RawGenerationModel[]
          textModels?: RawGenerationModel[]
          imageModels?: RawGenerationModel[]
          videoModels?: RawGenerationModel[]
          modelDisplayNames?: Record<string, unknown>
          modelAliases?: Record<string, unknown>
        }
        const rawVu = Array.isArray(gp.videoUnderstandingModels) && gp.videoUnderstandingModels.length > 0
          ? gp.videoUnderstandingModels.map(mapRawToOption)
          : FALLBACK_VIDEO_UNDERSTANDING_OPTIONS
        const rawText = Array.isArray(gp.textModels) ? gp.textModels : []
        const rawImg = Array.isArray(gp.imageModels) ? gp.imageModels : []
        const rawVid = Array.isArray(gp.videoModels) ? gp.videoModels : []
        const mappedText = rawText.map(mapRawToOption)
        const mappedImage = rawImg.map(mapRawToOption)
        const mappedVideo = rawVid.map(mapRawToOption)
        const rawDisplayNames: Record<string, string> = {}
        if (gp.modelDisplayNames && typeof gp.modelDisplayNames === 'object' && !Array.isArray(gp.modelDisplayNames)) {
          for (const [k, v] of Object.entries(gp.modelDisplayNames)) {
            if (typeof v === 'string' && v.trim()) {
              rawDisplayNames[k] = v.trim()
            }
          }
        }
        const rawAliases: Record<string, string> = {}
        if (gp.modelAliases && typeof gp.modelAliases === 'object' && !Array.isArray(gp.modelAliases)) {
          for (const [k, v] of Object.entries(gp.modelAliases)) {
            if (typeof v === 'string' && v.trim()) {
              rawAliases[k] = v.trim()
            }
          }
        }
        setGenConfig({
          workflowDefaults: gp.workflowDefaults,
          videoUnderstandingModels: rawVu,
          textModels: mappedText,
          imageModels: mappedImage,
          videoModels: mappedVideo,
          rawTextModels: rawText,
          rawImageModels: rawImg,
          rawVideoModels: rawVid,
          modelDisplayNames: rawDisplayNames,
          modelAliases: rawAliases,
        })
        if (mappedImage.length > 0) {
          setNewRunImageModelKey((cur) => cur || gp.workflowDefaults?.imageModel || pickCreateWorkflowDefaultImageModelKey(mappedImage))
        }
        if (mappedVideo.length > 0) {
          setNewRunVideoModelKey((cur) => cur || gp.workflowDefaults?.videoModel || pickCreateWorkflowDefaultVideoModelKey(mappedVideo))
        }
      }

      if (projectId && projectRes && projectRes.ok) {
        const projPayload = await projectRes.json() as {
          name?: string
          project?: {
            name?: string
            workId?: string | null
            canDelete?: boolean
            work?: { id?: string; name?: string } | null
          }
          work?: {
            name?: string
            workId?: string | null
            projectId?: string | null
            workName?: string | null
            canDelete?: boolean
          }
        }
        const resolvedName = projPayload.work?.name || projPayload.project?.name || projPayload.name || ''
        const resolvedParentId = projPayload.work?.workId
          || projPayload.work?.projectId
          || projPayload.project?.workId
          || projPayload.project?.work?.id
          || null
        const resolvedParentName = projPayload.work?.workName || projPayload.project?.work?.name || ''
        const resolvedCanDelete = projPayload.project?.canDelete === true || projPayload.work?.canDelete === true
        setProjectName(resolvedName)
        setParentWorkId(resolvedParentId)
        setParentWorkName(resolvedParentName)
        setCanDeleteProject(resolvedCanDelete)
        setNewRunProjectId(projectId)
      } else if (!projectId && worksDirectory) {
        const nextWorks: WorkOption[] = worksDirectory.works
          .filter((work) => !work.virtual)
          .map((work) => ({
            id: work.id,
            name: work.name,
            canCreateProjects: Boolean(work.canCreateProjects),
          }))
        const seenProjectIds = new Set<string>()
        const nextProjects: ProjectOption[] = []
        for (const work of worksDirectory.works) {
          for (const proj of work.projects) {
            if (seenProjectIds.has(proj.id)) continue
            seenProjectIds.add(proj.id)
            nextProjects.push({
              id: proj.id,
              name: proj.name,
              workId: work.virtual ? null : work.id,
              workName: work.virtual ? '未归属项目' : work.name,
              creationMode: proj.creationMode,
              fallbackUrl: work.sharedCoverUrl,
              coverImageUrl: proj.coverImageUrl,
            })
          }
        }
        // Sort batch_workflow works first so standalone creation & switcher feel natural
        nextProjects.sort((a, b) => {
          const aBatch = a.creationMode === 'batch_workflow' ? 0 : 1
          const bBatch = b.creationMode === 'batch_workflow' ? 0 : 1
          return aBatch - bBatch
        })
        setWorkOptions(nextWorks)
        setProjectOptions(nextProjects)
        let lastWorkId = ''
        try { lastWorkId = window.localStorage.getItem(LAST_PROJECT_STORAGE_KEY) || '' } catch { /* storage unavailable */ }
        const creatableWork = nextWorks.find((w) => w.canCreateProjects && w.id === lastWorkId)
          || nextWorks.find((w) => w.canCreateProjects)
          || nextWorks[0]
        if (creatableWork && !newWorkParentId) {
          setNewWorkParentId(creatableWork.id)
        }
        if (nextWorks.some((w) => w.canCreateProjects)) {
          setCreateModalMode('new_work')
        } else if (nextProjects.length > 0) {
          setCreateModalMode('existing_project')
        }
        if (nextProjects.length > 0 && !newRunProjectId) {
          setNewRunProjectId(nextProjects[0].id)
        }
      }

      if (nextRuns.length > 0) {
        const targetId = selectedRunId && nextRuns.some((r) => r.id === selectedRunId)
          ? selectedRunId
          : nextRuns[0].id
        const switchingRun = Boolean(activeRunRef.current && activeRunRef.current.id !== targetId)
        if (switchingRun) {
          await flushBeforeSwitchRef.current?.()
          activeRunRef.current = null
          activeRevisionItemRef.current = null
          activeStageDirtyRef.current = false
          setActiveRun(null)
          setSelectedItemId(null)
        }
        if (loadAllSeqRef.current !== loadSeq) return
        selectedRunIdRef.current = targetId
        setSelectedRunId(targetId)
        // loadRunDetail synchronously selects the first item on initial entry.
        // Only a selection that predates this load should preserve the open stage.
        const previousItemId = switchingRun ? null : activeItemIdRef.current
        const detailed = await loadRunDetail(targetId)
        if (loadAllSeqRef.current !== loadSeq) return
        const preservedItem = previousItemId
          ? detailed?.items?.find((it) => it.id === previousItemId) || null
          : null
        const firstItem = preservedItem || detailed?.items?.[0]
        if (firstItem) {
          setSelectedItemId(firstItem.id)
          if (!preservedItem) {
            setActiveStage(firstItem.currentStage || 'script_analysis')
          }
        }
      } else {
        if (loadAllSeqRef.current !== loadSeq) return
        selectedRunIdRef.current = null
        setSelectedRunId(null)
        setActiveRun(null)
        setSelectedItemId(null)
      }
    } catch (err) {
      if (loadAllSeqRef.current === loadSeq) {
        notify(err instanceof Error ? err.message : '加载视频工作流失败', 'error')
      }
    } finally {
      if (loadAllSeqRef.current === loadSeq) {
        setLoadingInitial(false)
      }
    }
  }, [bootstrapCacheKey, canManageSkills, loadRunDetail, newRunProjectId, newRunTemplateId, notify, projectId, selectedRunId])

  useEffect(() => {
    void loadAll()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  // Keep a warm in-memory snapshot so navigating back from sibling pages opens immediately without a loading flash
  useEffect(() => {
    if (loadingInitial || projectLoadError) return
    WORKFLOW_BOOTSTRAP_CACHE.set(bootstrapCacheKey, {
      projectName,
      parentWorkId,
      parentWorkName,
      canDeleteProject,
      skills,
      templates,
      runs,
      selectedRunId,
      activeRun,
      selectedItemId,
      activeStage,
      genConfig,
      workOptions,
      projectOptions,
    })
  }, [
    activeRun,
    activeStage,
    bootstrapCacheKey,
    canDeleteProject,
    genConfig,
    loadingInitial,
    parentWorkId,
    parentWorkName,
    projectLoadError,
    projectName,
    projectOptions,
    runs,
    selectedItemId,
    selectedRunId,
    skills,
    templates,
    workOptions,
  ])

  useEffect(() => {
    if (!createAdvancedOpen) return
    const timer = window.requestAnimationFrame(() => {
      createAdvancedPanelRef.current?.scrollIntoView({ block: 'nearest' })
    })
    return () => window.cancelAnimationFrame(timer)
  }, [createAdvancedOpen])

  // Derived active item, modelConfig, stage state, and skills
  const items = useMemo(() => {
    const names = { ...genConfig.modelDisplayNames, ...activeRun?.modelDisplayNames }
    return (activeRun?.items || []).map(item => {
      const stageStates = { ...item.stageStates }
      for (const stage of Object.keys(stageStates) as WorkflowStage[]) {
        const state = stageStates[stage]
        if (state?.error) stageStates[stage] = { ...state, error: workflowErrorText(state.error, names) }
      }
      return { ...item, stageStates, errorMessage: item.errorMessage && workflowErrorText(item.errorMessage, names) }
    })
  }, [activeRun?.items, activeRun?.modelDisplayNames, genConfig.modelDisplayNames])
  const activeItem = useMemo(
    () => items.find((i) => i.id === selectedItemId) || items[0] || null,
    [items, selectedItemId],
  )
  const activeItemSubmittingVideoShotIds = useMemo(() => {
    if (!activeItem) return []
    const prefix = `${activeItem.id}:`
    const ids: string[] = []
    for (const key of submittingVideoKeys) {
      if (key.startsWith(prefix)) ids.push(key.slice(prefix.length))
    }
    return ids
  }, [activeItem, submittingVideoKeys])
  useEffect(() => {
    activeItemIdRef.current = activeItem?.id || null
    activeRevisionItemRef.current = activeItem
  }, [activeItem])
  const modelConfig: WorkflowModelConfig = useMemo(
    () => normalizeWorkflowModelConfig(activeRun?.modelConfig, DEFAULT_WORKFLOW_MODEL_CONFIG),
    [activeRun?.modelConfig],
  )
  const activeStageState: BatchStageState = useMemo(() => (
    activeItem?.stageStates?.[activeStage] || {
      status: 'pending',
      skillSlug: '',
      skillVersion: 1,
    }
  ), [activeItem, activeStage])

  const stageSkillsByStage = useMemo(() => {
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

  const resolveStageSkill = useCallback((stage: WorkflowStage): WorkflowSkillDTO | null => {
    if (stage === 'video_gen') return null
    const stageList = stageSkillsByStage[stage]
    const stageCfg = activeRun?.templateSnapshot?.stages?.find((s) => s.stage === stage)
    const itemStage = activeItem?.stageStates?.[stage]
    const targetId = stageCfg?.skillId || itemStage?.skillId || null
    const targetSlug = stageCfg?.skillSlug || itemStage?.skillSlug || ''
    // When a built-in skill has been renamed/overridden in the workspace under the same slug,
    // prefer the workspace override in stageList over the stale builtin-skill:* id.
    if (targetId && targetId.startsWith('builtin-skill:')) {
      const builtinSlug = targetSlug || targetId.slice('builtin-skill:'.length)
      const overrideBySlug = stageList.find((s) => s.slug === builtinSlug)
      if (overrideBySlug) return overrideBySlug
    }
    if (targetId) {
      if (skillCacheById[targetId]) return skillCacheById[targetId]
      const byId = stageList.find((s) => s.id === targetId)
      if (byId) return byId
    }
    if (targetSlug) {
      const bySlug = stageList.find((s) => s.slug === targetSlug)
      if (bySlug) return bySlug
    }
    return stageList.find((s) => s.isDefault) || stageList[0] || null
  }, [activeItem?.stageStates, activeRun?.templateSnapshot?.stages, skillCacheById, stageSkillsByStage])

  // Hydrate rolled-back / non-latest skill versions referenced by activeRun so exact v1 metadata displays after reload
  const fetchedMissingSkillIdsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const candidateIds = new Set<string>()
    for (const s of activeRun?.templateSnapshot?.stages || []) {
      if (s.stage !== 'video_gen' && s.skillId) candidateIds.add(s.skillId)
    }
    for (const st of WORKFLOW_STAGES) {
      if (st === 'video_gen') continue
      const id = activeItem?.stageStates?.[st]?.skillId
      if (id) candidateIds.add(id)
    }
    const overriddenSlugs = new Set(skills.map((s) => s.slug))
    const missing = Array.from(candidateIds).filter((id) => {
      if (skills.some((s) => s.id === id) || skillCacheById[id] || fetchedMissingSkillIdsRef.current.has(id)) {
        return false
      }
      if (id.startsWith('builtin-skill:') && overriddenSlugs.has(id.slice('builtin-skill:'.length))) {
        return false
      }
      return true
    })
    if (missing.length === 0) return
    let cancelled = false
    for (const id of missing) {
      fetchedMissingSkillIdsRef.current.add(id)
      void apiFetch(`/api/batch-workflow/skills/${encodeURIComponent(id)}`, { cache: 'no-store' })
        .then(async (res) => {
          if (!res.ok || cancelled) return
          const payload = await res.json() as { skill?: WorkflowSkillDTO }
          if (payload.skill && !cancelled) {
            setSkillCacheById((prev) => ({ ...prev, [payload.skill!.id]: payload.skill! }))
          }
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
    }
  }, [activeItem?.stageStates, activeRun?.templateSnapshot?.stages, skillCacheById, skills])

  const activeStageSkill = useMemo(
    () => resolveStageSkill(activeStage),
    [activeStage, resolveStageSkill],
  )
  const activeSource = stageSource(activeRun?.templateSnapshot.stageParams, activeStage)
  const manualStage = activeRun?.runMode === 'gated' && activeRun.templateSnapshot.stages.some(s => s.stage === activeStage && s.gateMode === 'manual_review')
  const nextEngine = stageEngine(activeStageSkill, activeStage, activeSource, manualStage)
  const [executionSettings, setExecutionSettings] = useState<Record<string, Partial<ExecutionChoices>>>({})
  const executionKeyFor = (item: BatchItemDTO, skill: WorkflowSkillDTO) => JSON.stringify([item.id,skill.stage,skill.id,skill.version])
  const executionControl = activeItem && activeStageSkill && nextEngine === 'package_agent' ? {
    value: executionChoices(activeStageSkill,activeItem,executionSettings[executionKeyFor(activeItem,activeStageSkill)]),
    change: (patch: Partial<ExecutionChoices>) => {
      const key = executionKeyFor(activeItem,activeStageSkill)
      setExecutionSettings(prev => ({...prev,[key]:{...prev[key],...patch}}))
    },
  } : undefined
  const resolvedStoryboardSkill = useMemo(() => {
    const base = resolveStageSkill('storyboard')
    if (!base) return null
    const newerInWorkspace = stageSkillsByStage.storyboard.find(
      (s) => s.slug === base.slug && s.version > base.version,
    )
    return newerInWorkspace || base
  }, [resolveStageSkill, stageSkillsByStage.storyboard])
  const effectiveActiveStageSkill = useMemo(() => {
    if (!activeStageSkill) return null
    const newerInWorkspace = stageSkillsByStage[activeStage]?.find(
      (s) => s.slug === activeStageSkill.slug && s.version > activeStageSkill.version,
    )
    return newerInWorkspace || activeStageSkill
  }, [activeStage, activeStageSkill, stageSkillsByStage])

  const videoCapabilities = useMemo(() => {
    const matched = findMatchingVideoModel(
      modelConfig.videoModelKey,
      genConfig.videoModels,
      genConfig.modelAliases,
    ) ?? findMatchingVideoModel(
      modelConfig.videoModelKey,
      genConfig.rawVideoModels,
      genConfig.modelAliases,
    )
    const resolved = resolveVideoModelMeta(matched, modelConfig.videoModelKey)
    return {
      ...resolved,
      supportGenerateAudio: resolveVideoSupportGenerateAudio(matched, modelConfig.videoModelKey),
    }
  }, [genConfig.modelAliases, genConfig.rawVideoModels, genConfig.videoModels, modelConfig.videoModelKey])
  const effectiveNewRunImageModelKey = newRunImageModelKey
    || pickCreateWorkflowDefaultImageModelKey(genConfig.imageModels, modelConfig.imageModelKey)
  const effectiveNewRunImageModel = useMemo(
    () => genConfig.imageModels.find((m) => m.modelKey === effectiveNewRunImageModelKey)
      ?? (effectiveNewRunImageModelKey ? { modelKey: effectiveNewRunImageModelKey } : null),
    [effectiveNewRunImageModelKey, genConfig.imageModels],
  )
  const newRunImageAspectRatioOptions = useMemo(
    () => resolveImageAspectRatioOptions(effectiveNewRunImageModel),
    [effectiveNewRunImageModel],
  )
  const safeNewRunImageAspectRatio = useMemo(
    () => normalizeImageAspectRatioForOptions(newRunImageAspectRatio, newRunImageAspectRatioOptions, { allowAuto: false }),
    [newRunImageAspectRatio, newRunImageAspectRatioOptions],
  )
  const effectiveNewRunVideoModelKey = newRunVideoModelKey
    || pickCreateWorkflowDefaultVideoModelKey(genConfig.videoModels, modelConfig.videoModelKey)
  const effectiveNewRunVideoModel = useMemo(
    () => genConfig.videoModels.find((m) => m.modelKey === effectiveNewRunVideoModelKey)
      ?? (effectiveNewRunVideoModelKey ? { modelKey: effectiveNewRunVideoModelKey } : null),
    [effectiveNewRunVideoModelKey, genConfig.videoModels],
  )
  const newRunVideoAspectRatioOptions = useMemo(
    () => resolveVideoAspectRatioOptions(effectiveNewRunVideoModel),
    [effectiveNewRunVideoModel],
  )
  const safeNewRunVideoAspectRatio = useMemo(
    () => normalizeVideoAspectRatioForOptions(newRunVideoAspectRatio, newRunVideoAspectRatioOptions),
    [newRunVideoAspectRatio, newRunVideoAspectRatioOptions],
  )
  const isStageLlmRunning = useCallback((stage: WorkflowStage): boolean => {
    if (runningStageKey === stage) return true
    const st = activeItem?.stageStates?.[stage]
    if (st?.status !== 'running') return false
    if (stage === 'video_gen') return false
    if (stage === 'asset_extraction') {
      const hasAsyncImages = Boolean(
        activeItem?.stageOutputs?.asset_extraction?.items?.some(
          (asset) => asset.status === 'queued' || asset.status === 'processing',
        ),
      )
      return !hasAsyncImages
    }
    return true
  }, [activeItem, runningStageKey])

  const activeStageRunningNow = isStageLlmRunning(activeStage)
  const activeStageStartedAt = runningStageKey === activeStage
    ? (optimisticRunningSince || activeItem?.stageStates?.[activeStage]?.startedAt || null)
    : (activeItem?.stageStates?.[activeStage]?.startedAt || optimisticRunningSince)
  useEffect(() => {
    setElapsedStartedAt(activeStageRunningNow ? activeStageStartedAt : null)
    return () => setElapsedStartedAt(null)
  }, [activeStageRunningNow, activeStageStartedAt])

  const activeTrialForStage = useMemo(() => (
    trialState && activeItem && trialState.stage === activeStage && trialState.itemId === activeItem.id
      && isTrialForSkill(trialState, activeStageSkill)
      ? trialState
      : null
  ), [activeItem, activeStage, activeStageSkill, trialState])

  const isActiveTrialDryRun = Boolean(
    activeTrialForStage
    && (
      activeTrialForStage.stage === 'video_gen'
      || (
        activeTrialForStage.trialOutput
        && typeof activeTrialForStage.trialOutput === 'object'
        && (activeTrialForStage.trialOutput as Record<string, unknown>).dryRun === true
      )
    ),
  )

  const isViewingTrial = Boolean(activeTrialForStage && !isActiveTrialDryRun && trialViewMode === 'trial')

  // Full-Pipeline Auto-Continue Polling when async tasks (S3B images / S5 videos) are in flight
  const hasRunningStages = hasBatchRunRunningStages(activeRun?.items)
  const hasPendingAsync = Boolean(
    activeRun?.hasPendingAsyncTasks || hasBatchRunPendingAsyncTasks(activeRun?.items) || hasRunningStages,
  )
  const costSignature = activeRun
    ? `${activeRun.id}|${activeRun.updatedAt}|${hasPendingAsync ? 'pending' : 'settled'}|${(activeRun.items || []).map((i) => `${i.id}:${i.updatedAt}:${i.revision ?? 0}`).join(',')}`
    : ''
  const costRunIdRef = useRef<string | null>(null)
  useEffect(() => {
    const runId = activeRun?.id || null
    if (costRunIdRef.current !== runId) {
      costRunIdRef.current = runId
      setRunCost(null)
    }
    if (!runId) return undefined
    const controller = new AbortController()
    const delayMs = runCost ? 150 : 0
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const response = await apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(runId)}/cost`, { cache: 'no-store', signal: controller.signal })
          if (!response.ok) return
          const payload = await response.json() as { cost?: BatchRunCostDTO }
          if (payload.cost && !controller.signal.aborted && costRunIdRef.current === runId) {
            setRunCost(payload.cost)
          }
        } catch {
          // Cost is informational; keep the last value on transient errors.
        }
      })()
    }, delayMs)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [costSignature])

  const takeExpectedSeconds = useMemo(() => expectedTakeSeconds(items), [items])
  const stageExpectedSeconds = useMemo(
    () => Object.fromEntries(
      WORKFLOW_STAGES.map((stage) => [
        stage,
        estimateStageActionSeconds({
          stage,
          items,
          item: activeItem,
          action: stage === 'asset_extraction' ? 'run' : undefined,
          takeSeconds: takeExpectedSeconds,
        }),
      ]),
    ) as Record<WorkflowStage, number>,
    [activeItem, items, takeExpectedSeconds],
  )
  const buildStageCost = useCallback((stage: WorkflowStage): StageCostInfo | null => {
    if (!activeItem) return null
    const estimates = runCost?.estimates[activeItem.id]
    const stateTotal = activeItem.stageStates[stage]?.costCnyTotal
    const itemCost = runCost?.items[activeItem.id]
    const fromRun = itemCost?.byStage[stage]
    const hasMediaTasks = stage === 'asset_extraction' || stage === 'video_gen'
    const next = getNextWorkflowStage(stage)
    const nextEstimate = next ? estimates?.stages[next] ?? null : null
    const ownEstimate = estimates?.stages[stage] ?? null
    return {
      // S3/S5 actual spend includes async media tasks fetched via /cost; wait for /cost instead of flashing LLM-only stateTotal.
      spentCny: hasMediaTasks ? (fromRun ?? null) : (fromRun ?? stateTotal ?? null),
      pendingCny: hasMediaTasks ? itemCost?.pendingByStage?.[stage] : undefined,
      nextEstimateCny: nextEstimate,
      ownEstimateCny: ownEstimate,
      actionEstimateCny: stage === 'asset_extraction' ? estimates?.assetImages ?? null : stage === 'video_gen' ? ownEstimate : null,
      singleAssetEstimateCny: stage === 'asset_extraction' ? estimates?.singleAssetImage ?? null : undefined,
      videoPerShotCny: stage === 'video_gen' ? estimates?.videoPerShot : undefined,
      videoByDurationCny: stage === 'video_gen' ? estimates?.videoByDuration : undefined,
      videoAllShotsEstimateCny: stage === 'video_gen' ? estimates?.videoAllShots ?? null : undefined,
    }
  }, [activeItem, runCost])

  activeItemIdRef.current = activeItem?.id || null
  const mountedRunIdRef = useRef<string | null>(activeRun?.id || null)
  useEffect(() => {
    mountedRunIdRef.current = activeRun?.id || null
    return () => {
      mountedRunIdRef.current = null
    }
  }, [activeRun?.id])

  const autoLoopRunningRef = useRef(false)

  const runAutoPipelineLoop = useCallback(async (
    runId: string,
    targetItemId: string,
    initialRun?: BatchRunDTO | null,
    opts?: { silentStart?: boolean },
  ) => {
    if (autoLoopRunningRef.current) return
    autoLoopRunningRef.current = true
    setAdvancingRun(true)
    let totalSteps = 0
    let stoppedWithMessage = false

    try {
      if (flushInFlightRef.current) {
        await flushInFlightRef.current
      }
      mutationSeqRef.current += 1
      let currentRun = (activeRunRef.current?.id === runId ? activeRunRef.current : null) || initialRun
      let currentRevisionItem = currentRun?.items?.find((item) => item.id === targetItemId) || null
      const maxIterations = 8
      for (let iter = 0; iter < maxIterations; iter += 1) {
        if (mountedRunIdRef.current !== runId) break
        const curItem = currentRun?.items?.find((i) => i.id === targetItemId) || currentRun?.items?.[0] || null
        const nextPredicted = predictNextAutoStage(curItem, currentRun?.templateSnapshot?.stages)
        if (nextPredicted) {
          setRunningStageKey(nextPredicted)
          setActiveStage(nextPredicted)
        }

        mutationSeqRef.current += 1
        const requestSeq = mutationSeqRef.current
        const response = await apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(runId)}/advance`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(withExpectedRevision({
            maxSteps: 1,
            itemIds: [targetItemId],
            approveWaitingReview: true,
          }, currentRevisionItem)),
        })
        if (!response.ok) {
          throw await readWorkflowMutationError(response, '推进工作流失败')
        }
        const payload = await response.json() as {
          run?: BatchRunDTO
          hasPendingAsyncTasks?: boolean
          executedSteps?: Array<{ stage: WorkflowStage; outcome: string; error?: string | null }>
          result?: {
            run?: BatchRunDTO
            hasPendingAsyncTasks?: boolean
            executedSteps?: Array<{ stage: WorkflowStage; outcome: string; error?: string | null }>
          }
        }

        const nextRun = payload.run || payload.result?.run || null
        const steps = payload.executedSteps || payload.result?.executedSteps || []
        const pendingAsync = Boolean(
          steps.some((step) => step.outcome === 'running')
          || (payload.hasPendingAsyncTasks
            ?? payload.result?.hasPendingAsyncTasks
            ?? (nextRun ? hasBatchRunPendingAsyncTasks(nextRun.items) : false)),
        )

        if (nextRun) {
          currentRun = nextRun
          currentRevisionItem = nextRun.items?.find((item) => item.id === targetItemId) || null
          syncRunState(nextRun, targetItemId, { requestSeq, preserveDirtyDraft: true })
          const updatedItem = nextRun.items?.find((i) => i.id === targetItemId) || nextRun.items?.[0]
          if (updatedItem && activeRunRef.current?.id === runId && activeItemIdRef.current === targetItemId) {
            setActiveStage(updatedItem.currentStage)
          }
        }

        totalSteps += steps.length
        const failedStep = steps.find((s) => s.outcome === 'failed')
        if (failedStep) {
          notify(failedStep.error || `环节「${WORKFLOW_STAGE_META[failedStep.stage].label}」执行失败`, 'error')
          stoppedWithMessage = true
          break
        }

        if (steps.length === 0) {
          break
        }

        if (pendingAsync) {
          const lastStage = steps[steps.length - 1]?.stage
          notify(
            lastStage === 'video_gen'
              ? '已批量提交分镜视频渲染任务，状态将自动轮询刷新…'
              : lastStage === 'asset_extraction'
                ? '已启动云端异步出图，完成后将自动继续推进分镜与生视频…'
                : `已提交「${lastStage ? WORKFLOW_STAGE_META[lastStage].label : '下一环节'}」后台执行，完成后将自动继续推进…`,
            lastStage === 'video_gen' ? 'success' : 'info',
          )
          stoppedWithMessage = true
          break
        }

        const updatedItem = nextRun?.items?.find((i) => i.id === targetItemId)
        if (!updatedItem || updatedItem.status === 'completed' || updatedItem.status === 'failed') {
          break
        }
      }

      if (!stoppedWithMessage) {
        if (totalSteps === 0) {
          if (!opts?.silentStart) {
            notify('当前条目暂无可自动推进的待执行环节', 'info')
          }
        } else {
          notify(`全流程已连续推进 ${totalSteps} 个环节`, 'success')
        }
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '全流程推进失败', 'error')
    } finally {
      setRunningStageKey(null)
      setAdvancingRun(false)
      autoLoopRunningRef.current = false
    }
  }, [notify, syncRunState])

  const runAutoPipelineLoopRef = useRef(runAutoPipelineLoop)
  runAutoPipelineLoopRef.current = runAutoPipelineLoop

  useEffect(() => {
    const runId = activeRun?.id
    if (!runId) return
    let wasPending = hasPendingAsync

    return startWorkflowSyncPolling(async (signal) => {
      if (mountedRunIdRef.current !== runId || autoLoopRunningRef.current) return
      let refreshed: BatchRunDTO | null = null
      if (wasPending || hasPendingAsync) {
        const startMutSeq = mutationSeqRef.current
        const response = await apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(runId)}/sync`, {
          method: 'POST',
          signal,
        })
        if (!response.ok) {
          if (response.status === 404) {
            refreshed = await loadRunDetail(runId, true, signal, true)
          } else {
            throw await readWorkflowMutationError(response, '同步工作流状态失败')
          }
        } else {
          const payload = await response.json() as { run?: BatchRunDTO }
          if (payload.run && mutationSeqRef.current === startMutSeq) {
            refreshed = payload.run
            if (activeRunRef.current?.id === runId) {
              syncRunState(payload.run, undefined, { preserveDirtyDraft: true })
            }
          }
        }
      } else {
        refreshed = await loadRunDetail(runId, true, signal, true)
      }
      if (!refreshed || mountedRunIdRef.current !== runId || signal.aborted) return
      const stillPending = Boolean(
        refreshed.hasPendingAsyncTasks
        || hasBatchRunPendingAsyncTasks(refreshed.items)
        || hasBatchRunRunningStages(refreshed.items),
      )
      if (wasPending && !stillPending && refreshed.runMode === 'auto') {
        const targetItemId = findAutoContinueItemId(refreshed, activeItemIdRef.current)
        if (targetItemId) {
          notify('异步生成已完成，自动模式继续推进后续环节…', 'info')
          void runAutoPipelineLoopRef.current(runId, targetItemId, refreshed, { silentStart: true })
        }
      }
      wasPending = stillPending
    }, 4000)
  }, [activeRun?.id, hasPendingAsync, loadRunDetail, notify, syncRunState])

  // Mutations
  const handleUpdateStageParams = useCallback(async (
    stage: WorkflowStage,
    patch: Record<string, unknown>,
  ) => {
    if (!activeRun) return
    mutationSeqRef.current += 1
    const requestSeq = mutationSeqRef.current
    try {
      const revisionItem = activeRevisionItemRef.current || activeItem
      const response = await apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(withExpectedRevision({
          stageParams: {
            [stage]: patch,
          },
        }, revisionItem)),
      })
      if (!response.ok) throw await readWorkflowMutationError(response, '更新阶段参数失败')
      const payload = await response.json() as { run?: BatchRunDTO }
      if (payload.run) syncRunState(payload.run, revisionItem?.id, { requestSeq })
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新阶段参数失败', 'error')
      throw err
    }
  }, [activeItem, activeRun, notify, syncRunState])

  const handleApplyModelConfig = useCallback(async (patch: Partial<WorkflowModelConfig>) => {
    if (!activeRun) return
    mutationSeqRef.current += 1
    const requestSeq = mutationSeqRef.current
    setSavingModelConfig(true)
    try {
      const revisionItem = activeRevisionItemRef.current || activeItem
      const response = await apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(withExpectedRevision({ modelConfig: patch }, revisionItem)),
      })
      if (!response.ok) throw await readWorkflowMutationError(response, '更新模型配置失败')
      const payload = await response.json() as { run?: BatchRunDTO }
      if (payload.run) syncRunState(payload.run, revisionItem?.id, { requestSeq })
      const nextVideoKey = typeof patch.videoModelKey === 'string' ? patch.videoModelKey.trim() : ''
      if (nextVideoKey && nextVideoKey !== modelConfig.videoModelKey) {
        const confirmedKey = payload.run?.modelConfig?.videoModelKey || nextVideoKey
        const nextLabel = resolveVideoDisplayName(confirmedKey, genConfig.videoModels, {
          ...genConfig.modelDisplayNames,
          ...(activeRun?.modelDisplayNames || {}),
          ...(payload.run?.modelDisplayNames || {}),
        })
        notify(`已切换视频模型为 ${nextLabel}`, 'success')
      } else {
        notify('已更新工作流模型配置', 'success')
      }
    } catch (err) {
      if (isStaleRevisionError(err) && activeRunRef.current) {
        void loadRunDetail(activeRunRef.current.id, true, undefined, true).catch(() => null)
      }
      notify(err instanceof Error ? err.message : '更新模型配置失败', 'error')
      throw err
    } finally {
      setSavingModelConfig(false)
    }
  }, [activeItem, activeRun, genConfig.modelDisplayNames, genConfig.videoModels, loadRunDetail, modelConfig.videoModelKey, notify, syncRunState])

  const handleToggleRunMode = useCallback(async (nextMode: BatchRunMode) => {
    if (!activeRun || activeRun.runMode === nextMode) return
    mutationSeqRef.current += 1
    const requestSeq = mutationSeqRef.current
    try {
      const revisionItem = activeRevisionItemRef.current || activeItem
      const response = await apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(withExpectedRevision({ runMode: nextMode }, revisionItem)),
      })
      if (!response.ok) throw await readWorkflowMutationError(response, '切换执行模式失败')
      const payload = await response.json() as { run?: BatchRunDTO }
      if (payload.run) syncRunState(payload.run, revisionItem?.id, { requestSeq })
      notify(nextMode === 'auto' ? '已切换为「一键全流程」自动模式' : '已切换为「分阶段审阅」模式', 'info')
    } catch (err) {
      notify(err instanceof Error ? err.message : '切换执行模式失败', 'error')
    }
  }, [activeItem, activeRun, notify, syncRunState])

  const handleStaleConflictChoice = useCallback(async () => {
    const keepLocal = await confirmAction({
      title: '服务器已有更新',
      message: '本地草稿仍保留。选择「保留我的编辑」继续编辑，或选择「刷新服务端版本」放弃未保存修改并载入最新内容。',
      confirmLabel: '保留我的编辑',
      cancelLabel: '刷新服务端版本',
    })
    if (keepLocal) {
      if (activeRunRef.current) await loadRunDetail(activeRunRef.current.id, true, undefined, true)
      return
    }
    if (!activeRunRef.current) return
    activeStageDirtyRef.current = false
    await loadRunDetail(activeRunRef.current.id)
    setDraftSyncNonce((n) => n + 1)
  }, [loadRunDetail])
  staleConflictHandlerRef.current = handleStaleConflictChoice

  // Auto-flush dirty stage draft before switching stage or batch item (awaitable to avoid write-overwrite races)
  const flushDirtyDraftBeforeSwitch = useCallback(async (): Promise<void> => {
    lastFlushSavedRef.current = false
    if (flushInFlightRef.current) await flushInFlightRef.current
    if (!activeStageDirtyRef.current) {
      lastFlushSavedRef.current = true
      return
    }
    if (!activeRun || !activeItem || isViewingTrial || activeStage === 'video_gen') return
    const snapshot = getStageDraft(activeStage)
    if (!snapshot && activeStage === 'storyboard') throw new Error('无法读取当前分镜草稿，请先保存修改。')
    if (!snapshot) return
    mutationSeqRef.current += 1
    const requestSeq = mutationSeqRef.current
    const runId = activeRun.id
    const itemId = activeItem.id
    const stageToSave = activeStage
    const revisionItem = activeRevisionItemRef.current?.id === itemId ? activeRevisionItemRef.current : activeItem

    const runPromise = flushWorkflowDraft({
      request: () => apiFetch(
        `/api/batch-workflow/runs/${encodeURIComponent(runId)}/items/${encodeURIComponent(itemId)}/review`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(withExpectedRevision({
            stage: stageToSave,
            action: 'save_draft',
            editedOutput: snapshot as Record<string, unknown>,
          }, revisionItem)),
        },
      ),
      readError: (response) => readWorkflowMutationError(response, '保存草稿失败'),
      onStaleConflict: async () => {
        notify('服务器已有更新，本地草稿已保留。', 'error')
        await staleConflictHandlerRef.current?.()
      },
      onSaved: (payload) => {
        if (!payload.run) return
        const isSameScope = activeRunRef.current?.id === runId
          && activeItemIdRef.current === itemId
          && activeStageRef.current === stageToSave
        const synced = syncRunState(payload.run, itemId, { requestSeq })
        if (stageToSave === 'storyboard' && (!synced || !isSameScope ||
          JSON.stringify(getStageDraft(stageToSave)) !== JSON.stringify(snapshot))) {
          // Acknowledge the saved revision without replacing newer local edits or starting a paid step.
          throw new Error('分镜已更新，请核对并保存最新修改。')
        }
        if (isSameScope) {
          activeStageDirtyRef.current = false
          lastFlushSavedRef.current = true
          if (synced) setDraftSyncNonce((n) => n + 1)
        }
      },
    })
    const guarded = runPromise.finally(() => {
      if (flushInFlightRef.current === guarded) flushInFlightRef.current = null
    })
    flushInFlightRef.current = guarded
    return guarded
  }, [activeItem, activeRun, activeStage, isViewingTrial, notify, syncRunState])
  flushBeforeSwitchRef.current = flushDirtyDraftBeforeSwitch

  const handleRunStage = useCallback(async (
    stage: WorkflowStage,
    opts?: {
      skillIdOverride?: string | null
      stageParamsOverride?: StageParams | null
      forceRerun?: boolean
      shotIds?: string[]
      pastedScript?: string | null
      sourceVideoMaterialId?: string | null
      sourceVideoStorageKey?: string | null
      sourceVideoUrl?: string | null
      sourceVideoFileName?: string | null
      sourceVideoDurationSec?: number | null
      jumpAfterRun?: WorkflowStage
      silentToast?: boolean
      approvedItem?: BatchItemDTO
      onCancelled?: () => void
    },
  ) => {
    if (!activeRun || !activeItem) throw new Error('当前没有可执行的工作流条目。')
    try {
      const hadDirty = activeStageDirtyRef.current
      await flushDirtyDraftBeforeSwitch()
      if (!shouldClearDirtyAfterRun(hadDirty, lastFlushSavedRef.current)) {
        notify('有未保存的修改，未随本次运行提交', 'info')
      }
      const baseItem = activeRevisionItemRef.current || activeItem
      const itemForBlockCheck: BatchItemDTO = stage === 'script_analysis' && (
        opts?.pastedScript !== undefined
        || opts?.sourceVideoMaterialId !== undefined
        || opts?.sourceVideoStorageKey !== undefined
        || opts?.sourceVideoUrl !== undefined
      )
        ? {
            ...baseItem,
            inputPayload: {
              ...baseItem.inputPayload,
              ...(opts?.pastedScript !== undefined ? { pastedScript: opts.pastedScript } : {}),
              ...(opts?.sourceVideoMaterialId !== undefined ? { sourceVideoMaterialId: opts.sourceVideoMaterialId } : {}),
              ...(opts?.sourceVideoStorageKey !== undefined ? { sourceVideoStorageKey: opts.sourceVideoStorageKey } : {}),
              ...(opts?.sourceVideoUrl !== undefined ? { sourceVideoUrl: opts.sourceVideoUrl } : {}),
            },
          }
        : baseItem
      const blockReason = getStageRunBlockReason(itemForBlockCheck, stage)
      const boardReviewOnly = stage === 'storyboard' && Boolean((opts?.stageParamsOverride as {packageAgentV2?:{boardCheck?:unknown}})?.packageAgentV2?.boardCheck)
      if (boardReviewOnly && activeStageDirtyRef.current) throw Error('请先保存当前分镜草稿，再复核或修订。')
      const reuseWarning = stage === 'storyboard' && !boardReviewOnly && stageConflict(itemForBlockCheck,stage)
      if (!blockReason && reuseWarning && !await confirmAction({title:'沿用现有资产生成分镜？',message:`${reuseWarning} 本次按当前剧本生成并按量计费，不会重新出图。`,cancelLabel:'返回核对',confirmLabel:'沿用资产生成'})) { opts?.onCancelled?.(); return }
      if (blockReason) throw new Error(blockReason)
      const params = (opts?.stageParamsOverride || {}) as Record<string, unknown>
      const binding = resolveStageSkill(stage)
      const source = stageSource(activeRun.templateSnapshot.stageParams, stage)
      const manual = activeRun.runMode === 'gated' && activeRun.templateSnapshot.stages.some(s => s.stage === stage && s.gateMode === 'manual_review')
      if (binding && (!canManageSkills || !opts?.skillIdOverride || opts.skillIdOverride === binding.id) &&
          stageEngine(binding,stage,source,manual) === 'package_agent' && !params.packageAgentV2 && !params.reviewSavedRewrite && !params.reviseSavedRewrite) {
        const choices = executionChoices(binding,baseItem,executionSettings[executionKeyFor(baseItem,binding)])
        const min = choices.stagedReview ? 6 : choices.planBoard ? 2 : 1
        if (!Number.isInteger(choices.limit) || choices.limit < min || choices.limit > 48) throw Error(`请在执行设置中将请求上限调至 ${min}–48 次。`)
        const charge = executionCharge(choices)
        if (charge && !await confirmAction({title:`${STAGE_VERB[stage]} · 确认执行设置`,message:`${charge}合计上限 ${choices.limit + (choices.autoRefine ? 12 : 0)} 次请求，按实际用量收费，失败也可能计费。`,cancelLabel:'返回调整',confirmLabel:'确认按量生成',focusCancel:true})) {
          if (opts?.approvedItem) { setActiveStage(stage); notify('已保存审核，可调整生成设置后继续。','info') }
          opts?.onCancelled?.()
          return
        }
        opts = {...opts, stageParamsOverride: {...params,packageAgentV2:{id:binding.id,version:binding.version,serverMaterials:true,instruction:'',...choices}} as StageParams}
      }
      if (activeStageDirtyRef.current && opts?.forceRerun) {
        const ok = await confirmAction({
          title: '按已保存草稿重新运行？',
          message: '当前有尚未保存的编辑。重新运行会替换当前环节产物，请先保存草稿或取消重跑。',
          confirmLabel: '已了解，仍然重跑',
          cancelLabel: '取消',
        })
        if (!ok) return
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '草稿保存失败，未重跑', 'error')
      throw err
    }
    let requestSeq = 0
    const hadDirty = activeStageDirtyRef.current
    const targetShotIds = stage === 'video_gen' && opts?.shotIds?.length
      ? Array.from(new Set(opts.shotIds.map((id) => id.trim()).filter(Boolean)))
      : []
    const isTargetedVideoShots = stage === 'video_gen' && targetShotIds.length > 0
    let releaseVideoShotKeys: (() => void) | null = null
    if (isTargetedVideoShots) {
      releaseVideoShotKeys = acquireVideoShotSubmissionKeys(activeItem.id, targetShotIds)
      if (!releaseVideoShotKeys) return
    } else {
      setRunningStageKey(stage)
      setOptimisticRunningSince(Date.now())
    }
    let autoChainPayload: { runId: string; itemId: string; run: BatchRunDTO } | null = null
    try {
      if (flushInFlightRef.current) await flushInFlightRef.current
      const revisionItem = activeRevisionItemRef.current
      if (activeRunRef.current?.id !== activeRun.id || revisionItem?.id !== activeItem.id ||
          ((opts?.stageParamsOverride as {packageAgentV2?:unknown})?.packageAgentV2 && revisionItem.revision !== (opts?.approvedItem ?? activeItem).revision) ||
          (opts?.approvedItem && (opts.approvedItem.id !== activeItem.id || revisionItem.revision !== opts.approvedItem.revision))) {
        throw new Error('工作流条目已切换或更新，本次未启动生成，请核对当前内容。')
      }
      mutationSeqRef.current += 1
      requestSeq = mutationSeqRef.current
      const response = await apiFetch(
        `/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}/items/${encodeURIComponent(activeItem.id)}/step`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(withExpectedRevision({
            stage,
            ...stageSkillOverride(canManageSkills, opts?.skillIdOverride),
            ...(opts?.stageParamsOverride ? { stageParamsOverride: opts.stageParamsOverride } : {}),
            ...(opts?.forceRerun ? { forceRerun: true } : {}),
            ...(opts?.shotIds ? { shotIds: opts.shotIds } : {}),
            ...(opts?.pastedScript !== undefined ? { pastedScript: opts.pastedScript } : {}),
            ...(opts?.sourceVideoMaterialId !== undefined ? { sourceVideoMaterialId: opts.sourceVideoMaterialId } : {}),
            ...(opts?.sourceVideoStorageKey !== undefined ? { sourceVideoStorageKey: opts.sourceVideoStorageKey } : {}),
            ...(opts?.sourceVideoUrl !== undefined ? { sourceVideoUrl: opts.sourceVideoUrl } : {}),
            ...(opts?.sourceVideoFileName !== undefined ? { sourceVideoFileName: opts.sourceVideoFileName } : {}),
            ...(opts?.sourceVideoDurationSec !== undefined ? { sourceVideoDurationSec: opts.sourceVideoDurationSec } : {}),
          }, revisionItem)),
        },
      )
      if (!response.ok) {
        const mutationError = await readWorkflowMutationError(
          response,
          `执行「${WORKFLOW_STAGE_META[stage].label}」失败`,
          isTargetedVideoShots ? 'shot' : 'generic',
        )
        if (isStaleRevisionError(mutationError) && activeRunRef.current?.id === activeRun.id && activeItemIdRef.current === activeItem.id) {
          // A real concurrent edit still stops the paid step. Refresh once, never replay it.
          await loadRunDetail(activeRun.id, true, undefined, true)
        }
        if (mutationError.code === 'STAGE_ALREADY_RUNNING') {
          notify(mutationError.message, 'info')
          if (!isTargetedVideoShots || inFlightVideoRequestsRef.current === 0) {
            const synced = await loadRunDetail(activeRun.id, true, undefined, true, true)
            if (!synced) throw mutationError
          }
          return
        }
        throw mutationError
      }
      const payload = await response.json() as { run?: BatchRunDTO; item?: BatchItemDTO; outcome?: string }
      const targetItemId = payload.item?.id || activeItem.id
      const clearDirty = shouldClearDirtyAfterRun(hadDirty, lastFlushSavedRef.current)
      if (clearDirty && activeRunRef.current?.id === activeRun.id && activeItemIdRef.current === targetItemId) {
        activeStageDirtyRef.current = false
      }
      if (payload.run) {
        syncRunState(payload.run, targetItemId, {
          requestSeq,
          preserveDirtyDraft: !clearDirty,
          allowConcurrentRevisionMerge: isTargetedVideoShots,
        })
      }
      if (activeRunRef.current?.id !== activeRun.id || activeItemIdRef.current !== targetItemId) return
      if (trialState?.stage === stage) {
        setTrialState(null)
        setTrialViewMode('original')
      }
      setDismissedStaleKeys(new Set())
      if (clearDirty) {
        setDraftSyncNonce((n) => n + 1)
      }
      if (!opts?.silentToast) {
        notify(payload.outcome === 'running'
          ? `已提交「${WORKFLOW_STAGE_META[stage].label}」，将自动刷新结果…`
          : `已完成「${WORKFLOW_STAGE_META[stage].label}」`, 'success')
      }

      if (
        stage === 'script_rewrite'
        && opts?.stageParamsOverride
      ) {
        const s2Override = opts.stageParamsOverride as ScriptRewriteStageParams
        const prevS2 = activeRun.templateSnapshot?.stageParams?.script_rewrite
        const patchS2: Partial<ScriptRewriteStageParams> = {}
        if ('targetDurationSec' in s2Override && s2Override.targetDurationSec !== undefined && s2Override.targetDurationSec !== prevS2?.targetDurationSec) {
          patchS2.targetDurationSec = s2Override.targetDurationSec
        }
        if ('replaceProduct' in s2Override && s2Override.replaceProduct !== prevS2?.replaceProduct) {
          patchS2.replaceProduct = s2Override.replaceProduct
        }
        if ('isCommerceVideo' in s2Override && s2Override.isCommerceVideo !== prevS2?.isCommerceVideo) {
          patchS2.isCommerceVideo = s2Override.isCommerceVideo
        }
        if (
          'selectedSourceProducts' in s2Override
          && JSON.stringify(s2Override.selectedSourceProducts ?? []) !== JSON.stringify(prevS2?.selectedSourceProducts ?? [])
        ) {
          patchS2.selectedSourceProducts = s2Override.selectedSourceProducts
        }
        if (s2Override.replaceProduct === true && s2Override.productBrief?.productName !== prevS2?.productBrief?.productName) {
          patchS2.productBrief = s2Override.productBrief
        } else if (s2Override.replaceProduct === false && prevS2?.productBrief?.productName) {
          patchS2.productBrief = { ...prevS2.productBrief, productName: '' }
        }
        if (Object.keys(patchS2).length > 0) {
          void apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              stageParams: {
                script_rewrite: patchS2,
              },
            }),
          }).catch(() => undefined)
        }
      }

      if (
        stage === 'storyboard'
        && opts?.stageParamsOverride
      ) {
        const s4Override = opts.stageParamsOverride as StoryboardStageParams
        const prevS4 = activeRun.templateSnapshot?.stageParams?.storyboard
        const patchS4: Partial<StoryboardStageParams> = {}
        if ('maxShotDurationSec' in s4Override && s4Override.maxShotDurationSec !== prevS4?.maxShotDurationSec) {
          patchS4.maxShotDurationSec = s4Override.maxShotDurationSec ?? null
        }
        if (Object.keys(patchS4).length > 0) {
          void apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              stageParams: {
                storyboard: patchS4,
              },
            }),
          }).catch(() => undefined)
        }
      }

      const effectiveRunMode = payload.run?.runMode || activeRun.runMode
      if (
        stage === 'script_analysis'
        && effectiveRunMode === 'auto'
        && payload.outcome !== 'failed'
        && payload.run
      ) {
        autoChainPayload = { runId: activeRun.id, itemId: targetItemId, run: payload.run }
      } else if (opts?.jumpAfterRun) {
        setActiveStage(opts.jumpAfterRun)
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '执行环节失败', 'error')
      throw err
    } finally {
      if (releaseVideoShotKeys) {
        releaseVideoShotKeys()
      } else {
        setRunningStageKey(null)
        setOptimisticRunningSince(null)
      }
    }

    if (autoChainPayload) {
      void runAutoPipelineLoopRef.current(
        autoChainPayload.runId,
        autoChainPayload.itemId,
        autoChainPayload.run,
        { silentStart: true },
      )
    }
    return undefined
  }, [executionSettings, resolveStageSkill, acquireVideoShotSubmissionKeys, activeItem, activeRun, canManageSkills, flushDirtyDraftBeforeSwitch, loadRunDetail, notify, syncRunState, trialState?.stage])

  const reviewStageInternal = useCallback(async (
    stage: WorkflowStage,
    action: 'save_draft' | 'approve' | 'skip',
    editedOutput: unknown,
    options?: boolean | { silent?: boolean; clearStale?: boolean; syncFromStoryboard?: boolean; skipScriptRewrite?: boolean; skipStaleConflictPrompt?: boolean; gateResolution?: GateResolutionMode },
  ): Promise<boolean> => {
    if (!activeRun || !activeItem) throw new Error('当前没有可保存的工作流条目。')
    if (stage === 'storyboard' && action === 'approve') {
      const shots = ((editedOutput as StoryboardArtifact | null) || activeItem.stageOutputs.storyboard)?.shots
      if (shots?.length) {
        const warnings = currentBoardWarnings(activeItem, shots)
        if (warnings.length && !await confirmAction({
          title: '进入视频生成前核对分镜',
          message: `自动检查有 ${warnings.length} 项提示，请核对后决定是否继续。\n${warnings.slice(0,3).join('\n')}${warnings.length>3?'\n更多提示可在分镜页展开查看。':''}`,
          focusCancel: true, cancelLabel:'返回核对', confirmLabel:'仍然进入 S5',
        })) return false
      }
    }
    if (stage === 'script_rewrite' && action === 'approve') {
      const script = (editedOutput as RewrittenScriptArtifact | null) || activeItem.stageOutputs.script_rewrite
      const warning = script && stage3Reminder(activeItem,script)
      if (warning && !await confirmAction({title:'进入资产出图前再核对一下？',message:`${warning}。建议先在「对白核对」中查看。继续将以当前稿件进入 S3。`,cancelLabel:'返回核对',confirmLabel:'仍然进入 S3'})) return false
    }
    const requestRunId = activeRun.id
    const requestItemId = activeItem.id
    const silent = typeof options === 'boolean' ? options : Boolean(options?.silent)
    const clearStale = typeof options === 'object' && options?.clearStale === true
    const syncFromStoryboard = typeof options === 'object' && options?.syncFromStoryboard === true
    const skipScriptRewrite = typeof options === 'object' && options?.skipScriptRewrite === true
    const skipStaleConflictPrompt = typeof options === 'object' && options?.skipStaleConflictPrompt === true
    const gateResolution = typeof options === 'object' ? options?.gateResolution : undefined
    setSavingDraft(true)
    try {
      if (flushInFlightRef.current) await flushInFlightRef.current
      const revisionItem = activeRevisionItemRef.current?.id === activeItem.id ? activeRevisionItemRef.current : activeItem
      mutationSeqRef.current += 1
      const requestSeq = mutationSeqRef.current
      const response = await apiFetch(
        `/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}/items/${encodeURIComponent(activeItem.id)}/review`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(withExpectedRevision({
            stage,
            action,
            ...(editedOutput !== undefined && editedOutput !== null
              ? { editedOutput: editedOutput as Record<string, unknown> }
              : {}),
            ...(clearStale ? { clearStale: true } : {}),
            ...(syncFromStoryboard ? { syncFromStoryboard: true } : {}),
            ...(skipScriptRewrite ? { skipScriptRewrite: true } : {}),
            ...(gateResolution ? { gateResolution } : {}),
          }, revisionItem)),
        },
      )
      if (!response.ok) throw await readWorkflowMutationError(response, '保存审阅状态失败')
      const payload = await response.json() as { run?: BatchRunDTO; item?: BatchItemDTO }
      const accepted = shouldAcceptWorkflowResponse(
        { runId: requestRunId, sequence: requestSeq },
        activeRunRef.current?.id,
        mutationSeqRef.current,
      )
      if (!accepted || activeItemIdRef.current !== requestItemId) {
        if (action === 'save_draft' && activeStageDirtyRef.current && activeStageRef.current === stage) {
          throw new Error('保存请求已被其他操作取消，请重试；本地草稿已保留。')
        }
        return false
      }
      activeStageDirtyRef.current = false
      if (payload.run) syncRunState(payload.run, payload.item?.id || requestItemId, { requestSeq })
      if (action === 'approve' && silent && (!payload.item || payload.item.id !== requestItemId ||
          activeRevisionItemRef.current?.revision !== payload.item.revision)) {
        notify('审核已保存，条目有其他更新，请核对后继续。', 'info')
        return false
      }
      if (activeStageRef.current === stage) {
        setDraftSyncNonce((n) => n + 1)
      }

      if (action === 'approve' || action === 'skip') {
        const serverNext = payload.item?.currentStage && payload.item.currentStage !== stage
          ? payload.item.currentStage
          : null
        const nextStage = serverNext
          || (stage === 'script_analysis' && skipScriptRewrite
            ? 'asset_extraction'
            : getNextWorkflowStage(stage, activeRun.templateSnapshot?.stages))
        if (nextStage) {
          setTrialState((cur) => (cur && cur.stage !== nextStage ? null : cur))
          setTrialViewMode('original')
          setActiveStage(nextStage)
          if (!silent) {
            notify(
              action === 'skip'
                ? `已跳过「${WORKFLOW_STAGE_META[stage].label}」，直接使用原剧本进入「${WORKFLOW_STAGE_META[nextStage].label}」。`
                : skipScriptRewrite
                  ? `已确认原剧本并跳过改编，进入「${WORKFLOW_STAGE_META[nextStage].label}」。`
                  : `已确认「${WORKFLOW_STAGE_META[stage].label}」，进入「${WORKFLOW_STAGE_META[nextStage].label}」。`,
              'success',
            )
          }
        } else if (!silent) {
          notify('已确认当前环节', 'success')
        }
      } else if (!silent) {
        notify('已保存手改内容', 'success')
      }
      return true
    } catch (err) {
      if (isStaleRevisionError(err)) {
        if (!skipStaleConflictPrompt) {
          notify('服务器已有更新，本地草稿已保留。', 'error')
          await handleStaleConflictChoice()
        }
      } else if (!silent) {
        notify(err instanceof Error ? err.message : '保存失败', 'error')
      }
      throw err
    } finally {
      setSavingDraft(false)
    }
  }, [activeItem, activeRun, handleStaleConflictChoice, notify, syncRunState])

  const handleReviewStage = useCallback(async (
    stage: WorkflowStage,
    action: 'save_draft' | 'approve' | 'skip',
    editedOutput: unknown,
    options?: boolean | { silent?: boolean; clearStale?: boolean; syncFromStoryboard?: boolean; skipScriptRewrite?: boolean; skipStaleConflictPrompt?: boolean; gateResolution?: GateResolutionMode },
  ) => {
    await reviewStageInternal(stage, action, editedOutput, options)
  }, [reviewStageInternal])

  const handleGenerateAssets = useCallback(async (assetItemIds?: string[]) => {
    if (!activeRun || !activeItem) return
    setGeneratingAssets(true)
    try {
      if (flushInFlightRef.current) await flushInFlightRef.current
      const revisionItem = activeRevisionItemRef.current
      if (activeRunRef.current?.id !== activeRun.id || revisionItem?.id !== activeItem.id) {
        throw new Error('工作流条目已切换，本次未提交出图。')
      }
      mutationSeqRef.current += 1
      const requestSeq = mutationSeqRef.current
      const response = await apiFetch(
        `/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}/items/${encodeURIComponent(activeItem.id)}/assets`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(withExpectedRevision({
            action: 'generate',
            ...(assetItemIds && assetItemIds.length > 0 ? { assetItemIds } : {}),
          }, revisionItem)),
        },
      )
      if (!response.ok) throw await readWorkflowMutationError(response, '提交资产出图失败', 'asset')
      const payload = await response.json() as { run?: BatchRunDTO; item?: BatchItemDTO }
      if (payload.run) syncRunState(payload.run, payload.item?.id || activeItem.id, { requestSeq })
      notify(assetItemIds?.length ? '已提交单卡资产重新出图，自动轮询进度…' : '已批量提交缺失资产出图任务…', 'success')
    } catch (err) {
      if (isStaleRevisionError(err) && activeRunRef.current?.id === activeRun.id && activeItemIdRef.current === activeItem.id) {
        await loadRunDetail(activeRun.id, true, undefined, true)
      }
      notify(err instanceof Error ? err.message : '资产出图失败', 'error')
      throw err
    } finally {
      setGeneratingAssets(false)
    }
  }, [activeItem, activeRun, loadRunDetail, notify, syncRunState])

  const handleGenerateReverseAngleAsset = useCallback(async (sourceAssetItemId: string) => {
    if (!activeRun || !activeItem) return
    setGeneratingAssets(true)
    try {
      if (flushInFlightRef.current) {
        await flushInFlightRef.current
      }
      mutationSeqRef.current += 1
      const requestSeq = mutationSeqRef.current
      const response = await apiFetch(
        `/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}/items/${encodeURIComponent(activeItem.id)}/assets`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(withExpectedRevision({
            action: 'generate_reverse_angle',
            sourceAssetItemId,
          }, activeRevisionItemRef.current || activeItem)),
        },
      )
      if (!response.ok) throw await readWorkflowMutationError(response, '提交场景反打图失败', 'asset')
      const payload = await response.json() as {
        run?: BatchRunDTO
        item?: BatchItemDTO
        createdAsset?: { name?: string }
      }
      if (payload.run) syncRunState(payload.run, payload.item?.id || activeItem.id, { requestSeq })
      notify(`已基于原场景图提交「${payload.createdAsset?.name || '场景反打图'}」生成，自动轮询进度…`, 'success')
    } catch (err) {
      notify(err instanceof Error ? err.message : '生成场景反打图失败', 'error')
      throw err
    } finally {
      setGeneratingAssets(false)
    }
  }, [activeItem, activeRun, notify, syncRunState])

  const handleExtractVoiceClip = useCallback(async (selection: VoiceClipSelection): Promise<VoiceClipResult> => {
    if (!activeRun || !activeItem) throw new Error('请先选择工作流条目。')
    if (flushInFlightRef.current) await flushInFlightRef.current
    const response = await apiFetch(
      `/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}/items/${encodeURIComponent(activeItem.id)}/voice-clips`,
      {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(withExpectedRevision({ ...selection }, activeRevisionItemRef.current || activeItem)),
      },
    )
    if (!response.ok) throw await readWorkflowMutationError(response, '截取声音失败', 'asset')
    return await response.json() as VoiceClipResult
  }, [activeItem, activeRun])

  const previewVoiceLibrary = useCallback(async (assetItemId: string, voiceMaterialId: string): Promise<VoiceLibraryPlan> => {
    const runId = activeRunRef.current?.id
    const itemId = activeItemIdRef.current
    if (flushInFlightRef.current) await flushInFlightRef.current
    const item = activeRevisionItemRef.current
    if (!runId || !itemId || !item || item.id !== itemId || activeRunRef.current?.id !== runId) throw new Error('请重新选择工作流条目。')
    const response = await apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(runId)}/items/${encodeURIComponent(itemId)}/assets`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(withExpectedRevision({ action: 'previewVoiceLibrary', assetItemId, voiceMaterialId }, item)),
    })
    if (!response.ok) throw await readWorkflowMutationError(response, '无法检查资产库角色', 'asset')
    return (await response.json()).plan
  }, [])

  const handleBindAssetMaterial = useCallback(async (bindPayload: {
    librarySync?: VoiceLibraryConsent
    assetItemId: string
    materialId?: string
    voiceMaterialId?: string
    clearVoice?: boolean
    selectVersionIndex?: number
  }) => {
    if (!activeRun || !activeItem) return
    try {
      if (flushInFlightRef.current) {
        await flushInFlightRef.current
      }
      mutationSeqRef.current += 1
      const requestSeq = mutationSeqRef.current
      const response = await apiFetch(
        `/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}/items/${encodeURIComponent(activeItem.id)}/assets`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(withExpectedRevision({
            action: 'bind',
            ...bindPayload,
          }, activeRevisionItemRef.current || activeItem)),
        },
      )
      if (!response.ok) throw await readWorkflowMutationError(response, '更新资产绑定失败', 'asset')
      const payload = await response.json() as { run?: BatchRunDTO; item?: BatchItemDTO }
      if (payload.run) syncRunState(payload.run, payload.item?.id || activeItem.id, { requestSeq })
      if (bindPayload.materialId) notify('已替换为资产库素材', 'success')
      else if (bindPayload.voiceMaterialId) notify(bindPayload.librarySync ? '角色音色已绑定并同步到资产库' : '已绑定当前条目的角色音色', 'success')
      else if (bindPayload.clearVoice) notify('已解绑角色音色', 'info')
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新资产绑定失败', 'error')
      throw err
    }
  }, [activeItem, activeRun, notify, syncRunState])

  const handleRemoveImageLess = useCallback(async (ids: string[], revision: number) => {
    if (!activeRun || !activeItem || activeRunRef.current?.id !== activeRun.id || activeItemIdRef.current !== activeItem.id ||
        activeStageRef.current !== 'asset_extraction' || activeStageDirtyRef.current || flushInFlightRef.current ||
        (activeRevisionItemRef.current?.revision ?? 0) !== revision) throw Error('资产已变化，请先保存修改并重新确认。')
    setSavingDraft(true)
    try {
      const requestSeq = ++mutationSeqRef.current
      const response = await apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}/items/${encodeURIComponent(activeItem.id)}/assets`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete_imageless', confirmed: true, assetItemIds: ids, expectedRevision: revision }),
      })
      if (!response.ok) throw await readWorkflowMutationError(response, '清理无图资产失败', 'asset')
      const result = await response.json() as { run: BatchRunDTO; removed: number }
      if (!syncRunState(result.run, activeItem.id, { requestSeq })) throw Error('清理已完成，请刷新核对最新清单。')
      return result.removed
    } finally {
      setSavingDraft(false)
    }
  }, [activeItem, activeRun, syncRunState])

  const handleUploadAssetImage = useCallback(async (
    asset: Pick<WorkflowAssetItem, 'id' | 'name' | 'kind'>,
    file: File,
  ) => {
    if (!activeRun || !activeItem) return
    const uploadLock = (action: 'begin_upload' | 'end_upload', token?: string) => apiFetch(
      `/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}/items/${encodeURIComponent(activeItem.id)}/assets`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, assetItemId: asset.id, token }),
      })
    let lease: string | undefined
    try {
      if (flushInFlightRef.current) await flushInFlightRef.current
      const locked = await uploadLock('begin_upload')
      if (!locked.ok) throw await readWorkflowMutationError(locked, '无法开始上传', 'asset')
      lease = (await locked.json()).token
      if (!lease) throw Error('未取得上传保护，请稍后重试。')
      const targetProjectId = activeRun.projectId || projectId
      const uploaded = await uploadStage3AssetImageToProject({
        file,
        assetName: asset.name,
        assetKind: asset.kind,
        projectId: targetProjectId,
        fetcher: apiFetch,
        readError: readApiErrorMessage,
      })
      mutationSeqRef.current += 1
      const requestSeq = mutationSeqRef.current
      const response = await apiFetch(
        `/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}/items/${encodeURIComponent(activeItem.id)}/assets`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(withExpectedRevision({
            action: 'bind',
            assetItemId: asset.id,
            materialId: uploaded.materialId,
          }, activeRevisionItemRef.current || activeItem)),
        },
      )
      if (!response.ok) throw await readWorkflowMutationError(response, '绑定已上传图片失败', 'asset')
      const payload = await response.json() as { run?: BatchRunDTO; item?: BatchItemDTO }
      if (payload.run) syncRunState(payload.run, payload.item?.id || activeItem.id, { requestSeq })
      notify(
        uploaded.projectId === 'personal'
          ? `已上传「${asset.name}」并绑定到当前资产`
          : `已上传「${asset.name}」并存入当前项目资产库`,
        'success',
      )
    } catch (err) {
      notify(err instanceof Error ? err.message : '直接上传资产图片失败', 'error')
      throw err
    } finally {
      if (lease) await uploadLock('end_upload', lease).catch(() => undefined)
    }
  }, [activeItem, activeRun, notify, projectId, syncRunState])

  const handleGenerateVideos = useCallback(async (
    opts?: VideoGenerationOptions & { stageParamsOverride?: VideoGenStageParams | null },
  ) => {
    if (!activeRun || !activeItem) throw new Error('当前没有可生成视频的工作流条目。')
    if (flushInFlightRef.current) await flushInFlightRef.current
    const targetItemId = activeItem.id
    let revisionItem = activeRevisionItemRef.current?.id === targetItemId ? activeRevisionItemRef.current : activeItem
    const targetShotIds = Array.from(new Set((opts?.shotIds || []).map((id) => id.trim()).filter(Boolean)))
    if (opts?.shotIds && !targetShotIds.length) throw Error('请先选择要生成的镜头。')
    if (activeRunRef.current?.id !== activeRun.id || activeRevisionItemRef.current?.id !== targetItemId ||
        (opts?.forceRerun && targetShotIds.length > 1 && revisionItem.revision !== activeItem.revision)) throw Error('条目已更新，请重新核对选镜。')
    const isTargetedShots = targetShotIds.length > 0
    const confirmation = opts?.forceRerun && !isTargetedShots
      ? getRegenerateAllCostConfirmation(revisionItem)
      : null
    // Both the screening room and the action bar submit here. The shot picker
    // already confirms explicit rerolls, while a single-shot reroll stays direct.
    if (!opts?.forceRerun || !isTargetedShots || opts.confirmReroll) {
      if (confirmingVideoBatchRef.current) return
      confirmingVideoBatchRef.current = true
      try {
        const ok = confirmation
          ? await confirmAction({
              title: '确认整体重抽并重新消耗视频额度？',
              message: confirmation,
              confirmLabel: '确认整体重抽',
              cancelLabel: '取消',
              focusCancel: true,
              danger: true,
            })
          : await confirmVideoBatch(
              revisionItem.stageOutputs.storyboard?.shots ?? [], targetShotIds,
              runCost?.estimates[targetItemId]?.videoPerShot, opts?.confirmReroll,
            )
        if (!ok) return
        const latest = activeRevisionItemRef.current
        if (activeRunRef.current?.id !== activeRun.id || latest?.id !== targetItemId ||
            latest.revision !== revisionItem.revision || revisionItem.revision !== activeItem.revision) {
          notify('作品已更新，本次未提交。请重新核对镜头和积分。', 'info')
          return
        }
      } finally {
        confirmingVideoBatchRef.current = false
      }
    }
    let releaseVideoShotKeys: (() => void) | null = null
    if (isTargetedShots) {
      releaseVideoShotKeys = acquireVideoShotSubmissionKeys(targetItemId, targetShotIds)
      if (!releaseVideoShotKeys) return
    } else {
      setRunningStageKey('video_gen')
    }
    inFlightVideoRequestsRef.current += 1
    try {
      if (opts?.updatedStoryboard) {
        try {
          await handleReviewStage('storyboard', 'save_draft', opts.updatedStoryboard, {
            silent: true,
            skipStaleConflictPrompt: isTargetedShots,
          })
        } catch (draftErr) {
          if (!isTargetedShots || !isStaleRevisionError(draftErr)) throw draftErr
        }
        revisionItem = activeRevisionItemRef.current?.id === targetItemId ? activeRevisionItemRef.current : activeItem
      }
      mutationSeqRef.current += 1
      const requestSeq = mutationSeqRef.current
      const derivedOverrides = deriveVideoShotOverrides(opts?.updatedStoryboard, targetShotIds)
      const mergedShotOverrides = mergeVideoShotOverrides(derivedOverrides, opts?.shotOverrides, targetShotIds)
      const baseBody = buildVideoGenerationBody(revisionItem, {
        ...opts,
        ...(isTargetedShots ? { shotIds: targetShotIds } : {}),
        shotOverrides: mergedShotOverrides,
      })
      const body = attachBatchVideoStageParams(baseBody, {
        stageParamsOverride: opts?.stageParamsOverride,
        shotOverrides: mergedShotOverrides,
        isTargetedShots,
      })
      const response = await apiFetch(
        `/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}/items/${encodeURIComponent(targetItemId)}/videos`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(withExpectedRevision(body, revisionItem)),
        },
      )
      if (!response.ok) {
        const mutationError = await readWorkflowMutationError(
          response,
          '提交视频生成任务失败',
          isTargetedShots ? 'shot' : 'generic',
        )
        if (mutationError.code === 'STAGE_ALREADY_RUNNING' && inFlightVideoRequestsRef.current <= 1) {
          await loadRunDetail(activeRun.id, true, undefined, true, true).catch(() => null)
        }
        throw mutationError
      }
      const payload = await response.json() as { run?: BatchRunDTO; item?: BatchItemDTO; outcome?: string }
      if (payload.run) {
        syncRunState(payload.run, payload.item?.id || targetItemId, {
          requestSeq,
          allowConcurrentRevisionMerge: isTargetedShots,
        })
      }
      if (payload.outcome === 'failed') {
        throw new WorkflowMutationError(payload.item?.errorMessage || '视频任务提交失败')
      }
      notify(
        targetShotIds.length === 1
          ? '已提交单镜重新抽卡，新版本将自动刷新…'
          : '已批量提交视频生成任务，自动轮询渲染状态…',
        'success',
      )
    } catch (err) {
      const tone = err instanceof WorkflowMutationError && err.code === 'STAGE_ALREADY_RUNNING' ? 'info' : 'error'
      notify(err instanceof Error ? err.message : '视频任务提交失败', tone)
      throw err
    } finally {
      inFlightVideoRequestsRef.current = Math.max(0, inFlightVideoRequestsRef.current - 1)
      if (releaseVideoShotKeys) {
        releaseVideoShotKeys()
      } else {
        setRunningStageKey(null)
      }
    }
  }, [acquireVideoShotSubmissionKeys, activeItem, activeRun, handleReviewStage, loadRunDetail, notify, runCost, syncRunState])

  const handleUpdateS5ShotDuration = useCallback(async (shotId: string, durationSec: number) => {
    const sb = activeItem?.stageOutputs.storyboard
    if (!sb || !Array.isArray(sb.shots)) return
    const nextShots = sb.shots.map((s) => (s.shotId === shotId ? { ...s, durationSec } : s))
    const nextStoryboard: StoryboardArtifact = {
      ...sb,
      shots: nextShots,
      totalDurationSec: nextShots.reduce((acc, s) => acc + (Number(s.durationSec) || 0), 0),
    }
    await handleReviewStage('storyboard', 'save_draft', nextStoryboard, true)
  }, [activeItem, handleReviewStage])

  const handleRealShotTrial = useCallback(async ({
    shotId,
    skillPatch,
  }: {
    shotId: string
    skillPatch?: StageSkillDraftPatch | null
  }) => {
    if (!activeRun || !activeItem) throw new Error('当前没有可试跑的视频条目。')
    if (flushInFlightRef.current) await flushInFlightRef.current
    const releaseTrial = realShotTrialGuardRef.current.acquire(`${activeItem.id}:${shotId}`)
    try {
      const revisionItem = activeRevisionItemRef.current || activeItem
      const effectivePatch = skillPatch ?? activeTrialForStage?.draftPatch ?? undefined
      const response = await apiFetch(
        `/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}/items/${encodeURIComponent(activeItem.id)}/trial`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(withExpectedRevision({
            stage: 'video_gen',
            ...(activeStageSkill?.id ? { skillIdOverride: activeStageSkill.id } : {}),
            ...(effectivePatch ? { skillPatch: effectivePatch } : {}),
            confirmCost: true,
            shotId,
          }, revisionItem)),
        },
      )
      if (!response.ok) throw await readWorkflowMutationError(response, '真实单镜试跑失败')
      notify('真实单镜试跑已提交并消耗视频额度；新版本将追加到该镜头版本条（不改变当前采用版）。', 'success')
    } finally {
      releaseTrial()
    }
  }, [activeItem, activeRun, activeStageSkill, activeTrialForStage?.draftPatch, notify])

  const handleAcceptHistory = useCallback(async (selections: HistorySelection[], expectedRevision: number) => {
    if (!activeRun || !activeItem || activeItem.revision !== expectedRevision) {
      throw new Error('工作流已更新，请重新核对。')
    }
    const requestSeq = ++mutationSeqRef.current
    const response = await apiFetch(
      `/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}/items/${encodeURIComponent(activeItem.id)}/videos`,
      {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'accept_history', selections, expectedRevision }),
      },
    )
    if (!response.ok) throw await readWorkflowMutationError(response, '批量沿用失败，请刷新后重新核对', 'take')
    const payload = await response.json() as { run: BatchRunDTO }
    syncRunState(payload.run, activeItem.id, { requestSeq })
    notify(`已沿用 ${selections.length} 个镜头，可连播和导出。`, 'success')
  }, [activeItem, activeRun, notify, syncRunState])

  const handleSelectShotTake = useCallback(async (shotId: string, takeIndex: number) => {
    if (!activeRun || !activeItem) return
    const board = activeItem.stageOutputs.storyboard?.shots.find(s=>s.shotId===shotId)
    const assets = activeItem.stageOutputs.asset_extraction?.items
    const take = activeItem.stageOutputs.video_gen?.shots.find(s=>s.shotId===shotId)?.takes[takeIndex]
    const acceptVersion = board && take && !usableMatch(takeMatch(take,board,assets)) ? shotVersion(board,assets) : undefined
    if (acceptVersion && board && take && !await confirmAction({title:'将历史视频用于当前分镜？',message:'确认后本镜计入完成度并可导出，不会重新生成。',details:[['当前分镜',`${board.durationSec} 秒 · ${board.videoPrompt}`],['历史视频',`${take.durationSec} 秒 · ${take.prompt}`]],confirmLabel:'确认沿用',focusCancel:true})) return
    mutationSeqRef.current += 1
    const requestSeq = mutationSeqRef.current
    try {
      const response = await apiFetch(
        `/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}/items/${encodeURIComponent(activeItem.id)}/videos`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(withExpectedRevision({ action: 'select_take', shotId, takeIndex, acceptVersion }, acceptVersion ? activeItem : activeRevisionItemRef.current || activeItem)),
        },
      )
      if (!response.ok) throw await readWorkflowMutationError(response, '切换视频版本失败', 'take')
      const payload = await response.json() as { run?: BatchRunDTO; item?: BatchItemDTO }
      if (payload.run) syncRunState(payload.run, payload.item?.id || activeItem.id, { requestSeq })
    } catch (err) {
      notify(err instanceof Error ? err.message : '切换版本失败', 'error')
      throw err
    }
  }, [activeItem, activeRun, notify, syncRunState])

  const handleSwitchStageSkill = useCallback(async (
    stage: WorkflowStage,
    skillId: string,
    rerunNow: boolean,
    opts?: { silent?: boolean; skillDto?: WorkflowSkillDTO; keepPopoverOpen?: boolean },
  ) => {
    if (!activeRun) return
    if (!opts?.keepPopoverOpen) setOpenStageSkillPopover(null)
    try {
      let requestSeq = 0
      let resolvedSkill: WorkflowSkillDTO | null =
        opts?.skillDto
        || skillCacheById[skillId]
        || skills.find((s) => s.id === skillId)
        || null

      if (!resolvedSkill) {
        const skillRes = await apiFetch(`/api/batch-workflow/skills/${encodeURIComponent(skillId)}`, { cache: 'no-store' }).catch(() => null)
        if (skillRes?.ok) {
          const sp = await skillRes.json() as { skill?: WorkflowSkillDTO }
          if (sp.skill) resolvedSkill = sp.skill
        }
      }
      if (resolvedSkill) {
        setSkillCacheById((prev) => ({ ...prev, [resolvedSkill!.id]: resolvedSkill! }))
      }

      mutationSeqRef.current += 1
      requestSeq = mutationSeqRef.current
      const response = await apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(withExpectedRevision({
          stageSkillOverrides: { [stage]: skillId },
        }, activeItem)),
      })
      if (!response.ok) throw await readWorkflowMutationError(response, '切换环节 Skill 失败')
      const payload = await response.json() as { run?: BatchRunDTO }
      if (payload.run) syncRunState(payload.run, activeItem?.id, { requestSeq })
      if (!opts?.silent) {
        const versionSuffix = resolvedSkill ? ` v${resolvedSkill.version}` : ''
        notify(`已切换「${resolvedSkill?.name || '目标 Skill'}${versionSuffix}」绑定；历史版本未修改。${rerunNow ? '' : '如需更新产物，请确认后重跑本环节。'}`, 'success')
      }
      setTrialState((current) => current && (current.stage !== stage || !isTrialForSkill(current, resolvedSkill)) ? null : current)
      setTrialViewMode('original')
      if (rerunNow && activeItem) {
        setActiveStage(stage)
        await handleRunStage(stage, { skillIdOverride: skillId, forceRerun: true })
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '切换 Skill 失败', 'error')
      throw err
    }
  }, [activeItem, activeRun, handleRunStage, notify, skillCacheById, skills, syncRunState])

  const handleRenameSkillInline = useCallback(async (
    stage: WorkflowStage,
    targetSkill: WorkflowSkillDTO,
    nextNameRaw: string,
  ) => {
    if (!canManageSkills || savingSkillRename) return
    const nextName = nextNameRaw.trim()
    if (!nextName) {
      notify('Skill 名称不能为空', 'error')
      return
    }
    if (nextName === targetSkill.name) {
      setRenamingSkillId(null)
      return
    }
    setSavingSkillRename(true)
    try {
      const response = await apiFetch(`/api/batch-workflow/skills/${encodeURIComponent(targetSkill.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: nextName, changeNote: '管理员重命名' }),
      })
      if (!response.ok) throw await readWorkflowMutationError(response, '重命名 Skill 失败')
      const payload = await response.json() as { skill?: WorkflowSkillDTO }
      const updated = payload.skill
      if (updated) {
        setSkills((prev) => {
          const deduped = prev.filter(
            (s) => s.id !== updated.id && s.id !== targetSkill.id && !(s.slug === updated.slug && s.stage === updated.stage),
          )
          return [updated, ...deduped]
        })
        setSkillCacheById((prev) => {
          const next = { ...prev, [updated.id]: updated }
          if (targetSkill.id !== updated.id) delete next[targetSkill.id]
          return next
        })
        const wasActive = resolveStageSkill(stage)?.id === targetSkill.id
        if (wasActive && activeRun && updated.id !== targetSkill.id) {
          await handleSwitchStageSkill(stage, updated.id, false, {
            silent: true,
            skillDto: updated,
            keepPopoverOpen: true,
          })
        }
      }
      await loadSkillsAndTemplates()
      setRenamingSkillId(null)
      notify(`已将技巧重命名为「${nextName}」`, 'success')
    } catch (err) {
      notify(err instanceof Error ? err.message : '重命名 Skill 失败', 'error')
    } finally {
      setSavingSkillRename(false)
    }
  }, [
    activeRun,
    canManageSkills,
    handleSwitchStageSkill,
    loadSkillsAndTemplates,
    notify,
    resolveStageSkill,
    savingSkillRename,
  ])

  interface CanvasMaterializeResponse {
    canvasId?: string
    projectId?: string
    canvasUrl?: string
    href?: string
    stale?: boolean
    item?: BatchItemDTO
    skippedShots?: Array<{ shotId: string; reason: string }>
  }

  const executeCanvasMaterializeRequest = useCallback(async (
    runId: string,
    itemId: string,
    mode: 'create' | 'sync' | 'check',
    createNew = false,
    errorFallback = '展开至无限画布失败',
  ): Promise<CanvasMaterializeResponse> => {
    const freshRevisionItem = (activeRevisionItemRef.current?.id === itemId ? activeRevisionItemRef.current : null)
      || activeRunRef.current?.items?.find((i) => i.id === itemId)
      || null
    mutationSeqRef.current += 1
    const requestSeq = mutationSeqRef.current
    const response = await apiFetch(
      `/api/batch-workflow/runs/${encodeURIComponent(runId)}/items/${encodeURIComponent(itemId)}/materialize-canvas`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(withExpectedRevision({
          mode,
          ...(createNew ? { forceNew: true } : {}),
        }, freshRevisionItem)),
      },
    )
    if (!response.ok) throw await readWorkflowMutationError(response, errorFallback)
    const payload = await response.json() as CanvasMaterializeResponse
    if (payload.item && activeRunRef.current) {
      const latestItems = activeRunRef.current.items?.map((item) => item.id === itemId ? payload.item! : item) || []
      syncRunState({ ...activeRunRef.current, items: latestItems }, itemId, { preserveDirtyDraft: true, requestSeq })
    }
    if (typeof payload.stale === 'boolean') {
      setCanvasStaleByItemId((prev) => ({ ...prev, [itemId]: payload.stale! }))
    }
    const skippedMessage = describeSkippedCanvasShots(payload.skippedShots?.length || 0)
    if (skippedMessage && mode !== 'check') notify(skippedMessage, 'info')
    return payload
  }, [notify, syncRunState])

  const openMaterializedCanvas = useCallback((payload: CanvasMaterializeResponse) => {
    const targetHref = payload.canvasUrl
      || payload.href
      || (payload.projectId && payload.canvasId
        ? `/canvas/${encodeURIComponent(payload.projectId)}/${encodeURIComponent(payload.canvasId)}`
        : null)
    if (!targetHref) throw new Error('画布已就绪但未返回跳转地址。')
    router.push(targetHref)
  }, [router])

  const handleMaterializeCanvas = useCallback(async (forceNew = false) => {
    if (!activeRun || !activeItem) throw new Error('当前没有可展开的工作流条目。')
    const runId = activeRun.id
    const itemId = activeItem.id

    setMaterializingCanvas(true)
    try {
      if (forceNew) {
        const created = await executeCanvasMaterializeRequest(runId, itemId, 'create', true)
        notify('已新建一份画布，正在进入…', 'success')
        openMaterializedCanvas(created)
        return
      }
      if (activeItem.stageOutputs.canvasId) {
        let check: CanvasMaterializeResponse | null = null
        let checkStatus = 200
        try {
          check = await executeCanvasMaterializeRequest(runId, itemId, 'check', false, '检查画布状态失败')
        } catch (error) {
          if (error instanceof WorkflowMutationError && error.code === 'NOT_FOUND') {
            checkStatus = 404
          } else {
            notify('暂时无法检查画布是否过期，仍可直接打开现有画布。', 'info')
          }
        }
        const decision = decideCanvasAction({
          hasCanvas: true,
          checkStatus,
          stale: check?.stale,
        })
        if (decision === 'open') {
          openMaterializedCanvas(check || { canvasId: activeItem.stageOutputs.canvasId, projectId: activeRun.projectId })
          return
        }
        if (decision === 'offerSync' && check) {
          setCanvasSyncPrompt({ runId, itemId, check })
          return
        }
        // decision === 'create' (e.g., 404 deleted canvas) falls through to create cleanly below
      }
      const created = await executeCanvasMaterializeRequest(runId, itemId, 'create')
      notify('已展开 4 列完整制作链路至无限画布，正在进入…', 'success')
      openMaterializedCanvas(created)
    } catch (err) {
      notify(err instanceof Error ? err.message : '展开画布失败', 'error')
      throw err
    } finally {
      setMaterializingCanvas(false)
    }
  }, [activeItem, activeRun, executeCanvasMaterializeRequest, notify, openMaterializedCanvas])

  const handleResolveCanvasSyncPrompt = useCallback(async (choice: 'sync' | 'create' | 'open') => {
    const prompt = canvasSyncPrompt
    if (!prompt) return
    setCanvasSyncPrompt(null)
    if (choice === 'open') {
      openMaterializedCanvas(prompt.check)
      return
    }
    setMaterializingCanvas(true)
    try {
      if (choice === 'create') {
        const created = await executeCanvasMaterializeRequest(prompt.runId, prompt.itemId, 'create', true)
        notify('已新建一份画布，正在进入…', 'success')
        openMaterializedCanvas(created)
        return
      }
      try {
        const synced = await executeCanvasMaterializeRequest(prompt.runId, prompt.itemId, 'sync')
        notify('已同步当前采用版，保留画布中的手工修改。', 'success')
        openMaterializedCanvas(synced)
      } catch (error) {
        if (!isLegacyCanvasSyncConflict(error)) throw error
        notify('这份画布早于同步功能，无法安全同步。', 'error')
        const createNew = await confirmAction({
          title: '无法同步旧画布',
          message: '这份画布早于同步功能，无法安全同步。是否保留原画布并新建一份当前采用版画布？',
          confirmLabel: '新建一份画布',
          cancelLabel: '取消',
        })
        if (createNew) {
          const created = await executeCanvasMaterializeRequest(prompt.runId, prompt.itemId, 'create', true)
          openMaterializedCanvas(created)
        }
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '展开画布失败', 'error')
    } finally {
      setMaterializingCanvas(false)
    }
  }, [canvasSyncPrompt, executeCanvasMaterializeRequest, notify, openMaterializedCanvas])

  const switchSelectedRun = useCallback(async (nextId: string): Promise<void> => {
    if (nextId === activeRunRef.current?.id) {
      setOpenRunSwitcher(false)
      return
    }
    try {
      await performWithDraftFlush(flushDirtyDraftBeforeSwitch, () => {
        activeRunRef.current = null
        activeRevisionItemRef.current = null
        activeStageDirtyRef.current = false
        setOpenRunSwitcher(false)
        selectedRunIdRef.current = nextId
        setSelectedRunId(nextId)
        setActiveRun(null)
        setSelectedItemId(null)
        setTrialState(null)
        setTrialViewMode('original')
      })
      await loadRunDetail(nextId)
    } catch (err) {
      notify(err instanceof Error ? err.message : '草稿保存失败，未切换批次', 'error')
    }
  }, [flushDirtyDraftBeforeSwitch, loadRunDetail, notify])

  const handleDeleteRun = useCallback(async (run: Pick<BatchRunDTO,'id'|'title'|'createdById'>, confirmed = false) => {
    if (!viewerEntryPermissions(viewer, run.createdById).canDelete) throw new Error('当前账号无权删除此批次。')
    const ok = confirmed || await confirmAction({
      title: `将工作流批次「${run.title}」移入回收站？`,
      message: '批次和中间产出可从视频工作流回收站恢复。所属作品和已同步的素材会保留。',
      confirmLabel: '移入回收站',
      danger: true,
    })
    if (!ok) return
    try {
      const deletingActiveRun = run.id === activeRunRef.current?.id || run.id === selectedRunId
      const response = await apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(run.id)}`, {
        method: 'DELETE',
      })
      if (!response.ok) throw await readWorkflowMutationError(response, '删除工作流批次失败')
      setOpenRunSwitcher(false)
      const remaining = runs.filter((r) => r.id !== run.id)
      setRuns(remaining)
      if (deletingActiveRun) {
        const nextId = remaining[0]?.id || null
        activeRunRef.current = null
        activeRevisionItemRef.current = null
        activeStageDirtyRef.current = false
        selectedRunIdRef.current = nextId
        setSelectedRunId(nextId)
        setTrialState(null)
        setTrialViewMode('original')
        setActiveRun(null)
        setSelectedItemId(null)
        if (nextId) await loadRunDetail(nextId).catch(() => notify('批次已删除，请刷新加载其他批次。', 'info'))
      }
      notify(`已删除批次「${run.title}」`, 'info')
    } catch (err) {
      if (confirmed) throw err
      notify(err instanceof Error ? err.message : '删除批次失败', 'error')
    }
  }, [loadRunDetail, notify, projectId, runs, selectedRunId, viewer])

  async function manageGalleryRun(id: string, name: string | null) {
    const run = gallery.entries.find((item) => item.id === id)
    if (!run) throw new Error('该批次已不存在，请刷新。')
    if (name === null) { await handleDeleteRun(run, true); gallery.refresh(); return }
    const response = await apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(id)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: name }),
    })
    if (!response.ok) throw await readWorkflowMutationError(response, '重命名批次失败')
    const { run: updated } = await response.json() as { run: BatchRunDTO }
    mutationSeqRef.current += 1
    gallery.refresh()
    const patch = { title: updated.title, updatedAt: updated.updatedAt }
    setRuns(prev => prev.map(item => item.id === id ? { ...item, ...patch } : item))
    if (activeRunRef.current?.id === id) {
      activeRunRef.current = { ...activeRunRef.current, ...patch }
      setActiveRun(activeRunRef.current)
    }
  }

  const handleRenameProject = useCallback(async () => {
    if (!projectId || renamingProject) return
    setOpenWorkMenu(false)
    const nextName = await promptText({title:'重命名作品',message:'请输入新的作品名称。',label:'作品名称',initial:projectName || activeRun?.title || '',confirmLabel:'保存名称'})
    if (!nextName || nextName === projectName) return
    setRenamingProject(true)
    try {
      const response = await apiFetch(`/api/projects/${encodeURIComponent(projectId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: nextName }),
      })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '重命名作品失败'))
      setProjectName(nextName)
      notifyProjectChanged(projectId)
      notify(`作品已重命名为「${nextName}」`, 'success')
    } catch (err) {
      notify(err instanceof Error ? err.message : '重命名作品失败', 'error')
    } finally {
      setRenamingProject(false)
    }
  }, [activeRun?.title, notify, projectId, projectName, renamingProject])

  const handleDeleteProject = useCallback(async () => {
    if (!projectId || !canDeleteProject || deletingProject) return
    setOpenWorkMenu(false)
    const displayName = projectName || activeRun?.title || '此视频工作流作品'
    const ok = await confirmAction({
      title: `删除作品「${displayName}」？`,
      message: '作品将移入回收站，15 天内可在「我的项目 → 回收站」中恢复。',
      confirmLabel: '确认删除',
      danger: true,
    })
    if (!ok) return
    setDeletingProject(true)
    try {
      activeStageDirtyRef.current = false
      const response = await apiFetch(`/api/projects/${encodeURIComponent(projectId)}`, {
        method: 'DELETE',
      })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '删除作品失败'))
      notifyProjectChanged(projectId)
      notify(`已将作品「${displayName}」移入回收站`, 'info')
      router.push(parentWorkId ? projectLinkProps(parentWorkId) : { pathname: '/projects' })
    } catch (err) {
      notify(err instanceof Error ? err.message : '删除作品失败', 'error')
    } finally {
      setDeletingProject(false)
    }
  }, [activeRun?.title, canDeleteProject, deletingProject, notify, parentWorkId, projectId, projectName, router])

  const handleDeleteItem = useCallback(async (item: BatchItemDTO) => {
    if (!activeRun) return
    const ok = await confirmAction({
      title: `移除条目「${item.title}」？`,
      message: '将从当前工作流批次中删除该条视频任务及其 5 步产出。',
      confirmLabel: '确认移除',
      danger: true,
    })
    if (!ok) return
    try {
      mutationSeqRef.current += 1
      const requestSeq = mutationSeqRef.current
      const response = await apiFetch(
        `/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}/items?itemId=${encodeURIComponent(item.id)}`,
        { method: 'DELETE' },
      )
      if (!response.ok) throw await readWorkflowMutationError(response, '移除条目失败')
      const payload = await response.json() as { run?: BatchRunDTO }
      if (activeItemIdRef.current === item.id) {
        activeStageDirtyRef.current = false
      }
      if (payload.run) syncRunState(payload.run, undefined, { requestSeq })
      notify(`已移除条目「${item.title}」`, 'info')
    } catch (err) {
      notify(err instanceof Error ? err.message : '移除条目失败', 'error')
    }
  }, [activeRun, notify, syncRunState])

  const uploadWorkflowVideo = async (
    file: File,
    uploadOptions?: {
      signal?: AbortSignal
      onProgress?: (progress: VideoMultipartUploadProgress) => void
    },
  ): Promise<FrameosMaterialItem> => {
    if (file.type && !file.type.startsWith('video/') && !/\.(mp4|mov|webm|avi|mkv)$/i.test(file.name)) {
      throw new Error(SOURCE_COPY.invalidFile)
    }
    return await uploadVideoMaterialWithMultipart(file, {
      title: file.name.replace(/\.[^.]+$/, '').trim() || '参考视频',
      projectId: projectId || activeRun?.projectId || 'personal',
      signal: uploadOptions?.signal,
      onProgress: uploadOptions?.onProgress,
    })
  }

  const newRunAutoTitle = resolveAutoWorkName({
    videoTitle: newSourceMode === 'video' ? newRunVideo?.title : null,
    script: newSourceMode === 'script' ? newRunPastedScript : null,
  })
  const addItemAutoTitle = resolveAutoWorkName({
    videoTitle: addItemMode === 'video' ? addItemVideo?.title : null,
    script: addItemMode === 'script' ? addItemScript : null,
  })

  const addItemHasSource = addItemMode === 'video' ? Boolean(addItemVideo) : Boolean(addItemScript.trim())
  const creatableWorks = workOptions.filter((w) => w.canCreateProjects)
  const modalIsNewWork = !projectId && createModalMode === 'new_work'
  const noProjectAvailable = !projectId && creatableWorks.length === 0 && projectOptions.length === 0
  const showSaveToRow = modalIsNewWork && creatableWorks.length > 1
  const canPickExistingWork = !projectId && projectOptions.length > 0
  const sourceVideoView = (material: FrameosMaterialItem | null) => (material
    ? { title: material.title || '未命名视频', durationSec: readMaterialDurationSec(material) }
    : null)

  const handleCancelNewRunUpload = useCallback(() => {
    newRunUploadAbortRef.current?.abort()
    newRunUploadAbortRef.current = null
  }, [])

  const handleCancelAddItemUpload = useCallback(() => {
    addItemUploadAbortRef.current?.abort()
    addItemUploadAbortRef.current = null
  }, [])

  useEffect(() => () => {
    newRunUploadAbortRef.current?.abort()
    addItemUploadAbortRef.current?.abort()
  }, [])

  const handlePickNewRunFile = async (file: File, options?: { startNow?: boolean }) => {
    newRunUploadAbortRef.current?.abort()
    const controller = new AbortController()
    newRunUploadAbortRef.current = controller
    setNewRunUploading(true)
    setNewRunUploadProgress(null)
    setNewRunUploadingFileName(file.name)
    setNewRunSourceError(null)
    try {
      const material = await uploadWorkflowVideo(file, {
        signal: controller.signal,
        onProgress: setNewRunUploadProgress,
      })
      setNewRunVideo(material)
      setNewSourceMode('video')
      if (options?.startNow) {
        if (projectId) await handleCreateRun({ video: material })
        else setShowCreateRunModal(true)
      }
    } catch (err) {
      if (!isUploadCancelledError(err)) {
        setNewRunSourceError(err instanceof Error ? err.message : SOURCE_COPY.uploadFailed)
      }
    } finally {
      if (newRunUploadAbortRef.current === controller) {
        newRunUploadAbortRef.current = null
      }
      setNewRunUploading(false)
      setNewRunUploadProgress(null)
      setNewRunUploadingFileName(null)
    }
  }

  const resetNewRunDraft = () => {
    setNewSkillSource('skill_package')
    setNewRunTitle('')
    setNewRunTitleTouched(false)
    setNewRunPastedScript('')
    setNewRunSkipScriptRewrite(false)
    setNewRunVideo(null)
    setNewSourceMode('video')
    setNewRunSourceError(null)
  }

  const handleCreateRun = async (override?: { video?: FrameosMaterialItem }) => {
    const creatingNewWork = !projectId && createModalMode === 'new_work'
    const video = override?.video ?? (newSourceMode === 'video' ? newRunVideo : null)
    const script = !video && newSourceMode === 'script' ? newRunPastedScript.trim() : ''
    const skipRewrite = Boolean(script && newRunSkipScriptRewrite)
    const runTitle = override
      ? resolveAutoWorkName({ videoTitle: video?.title })
      : (newRunTitleTouched ? newRunTitle.trim() : '') || newRunAutoTitle
    const seedItem = video
      ? { title: video.title || runTitle, input: buildVideoSeedInput(video, safeNewRunVideoAspectRatio) }
      : script
        ? {
            title: runTitle,
            input: {
              sourceType: 'pasted_script' as const,
              skipVideoAnalysis: true,
              ...(skipRewrite ? { skipScriptRewrite: true } : {}),
              pastedScript: script,
              aspectRatio: safeNewRunVideoAspectRatio,
            },
          }
        : null

    const buildNewRunModelConfig = (): Partial<WorkflowModelConfig> => {
      const effectiveTextModelKey = genConfig.workflowDefaults?.textModel || pickCreateWorkflowDefaultTextModelKey(genConfig.textModels)
      const effectiveImageModelKey = newRunImageModelKey || pickCreateWorkflowDefaultImageModelKey(genConfig.imageModels)
      const effectiveVideoModelKey = newRunVideoModelKey || pickCreateWorkflowDefaultVideoModelKey(genConfig.videoModels)
      const effectiveImageOpt = genConfig.imageModels.find((m) => m.modelKey === effectiveImageModelKey)
        ?? (effectiveImageModelKey ? { modelKey: effectiveImageModelKey } : null)
      const effectiveVideoOpt = genConfig.videoModels.find((m) => m.modelKey === effectiveVideoModelKey)
        ?? (effectiveVideoModelKey ? { modelKey: effectiveVideoModelKey } : null)
      const imageRatio = normalizeImageAspectRatioForOptions(
        newRunImageAspectRatio,
        resolveImageAspectRatioOptions(effectiveImageOpt),
        { allowAuto: false },
      )
      const videoRatio = normalizeVideoAspectRatioForOptions(
        newRunVideoAspectRatio,
        resolveVideoAspectRatioOptions(effectiveVideoOpt),
      )
      const matchedVideoOpt = effectiveVideoModelKey
        ? genConfig.videoModels.find((m) => m.modelKey === effectiveVideoModelKey) ?? null
        : null
      const videoGenerateAudio = resolveVideoSupportGenerateAudio(matchedVideoOpt, effectiveVideoModelKey)
      return {
        videoUnderstandingModel: newRunVideoUnderstandingModel,
        ...(effectiveTextModelKey ? { textModelKey: effectiveTextModelKey } : {}),
        ...(effectiveImageModelKey ? { imageModelKey: effectiveImageModelKey } : {}),
        imageAspectRatio: imageRatio,
        ...(newRunImageResolution ? { imageResolution: newRunImageResolution } : {}),
        videoAspectRatio: videoRatio,
        videoResolution: newRunVideoResolution,
        videoGenerateAudio,
        ...(effectiveVideoModelKey ? { videoModelKey: effectiveVideoModelKey } : {}),
        ...newRunVisualStyle,
      }
    }

    if (creatingNewWork) {
      if (!newWorkParentId) {
        notify('请先选择一个所属项目。', 'error')
        return
      }
      const trimmedName = runTitle
      setCreatingRun(true)
      try {
        await flushDirtyDraftBeforeSwitch()
        const tpl = templates.find((t) => t.id === newRunTemplateId) || templates[0]
        const newRunModelPatch = buildNewRunModelConfig()
        const form = new FormData()
        form.set('name', trimmedName.slice(0, 40))
        form.set('creationMode', 'batch_workflow')
        form.set('parentProjectId', newWorkParentId)
        form.set('workId', newWorkParentId)
        form.set('collaborationMode', 'solo')
        form.set('projectLevel', 'Nori1.0')
        form.set('contentType', 'story')
        form.set('projectStyle', mapVisualStyleToProjectStyle(newRunVisualStyle.visualStyleId))
        form.set('materialType', 'script')
        form.set('targetEpisodeCount', '0')
        form.set('targetAudience', 'zh-platform')
        form.set('videoRatio', newRunModelPatch.videoAspectRatio === '16:9' ? '16:9' : '9:16')
        form.set('videoResolution', newRunVideoResolution || CREATE_WORKFLOW_DEFAULT_VIDEO_RESOLUTION)
        form.set('episodeDurationMode', 'per-episode')
        form.set('episodeDurationValue', '120')
        form.set('targetEpisodeDurationSeconds', '120')
        form.set('batchWorkflow', JSON.stringify({
          templateId: tpl?.id || undefined,
          track: tpl?.track || undefined,
          runMode: newRunMode,
          stageParams: newSkillPreferences(newSkillSource),
          modelConfig: newRunModelPatch,
          ...(seedItem ? { items: [seedItem] } : {}),
          ...(video
            ? {
                initialItem: { ...buildVideoSeedInput(video), title: seedItem?.title },
                sourceVideoMaterialId: video.id,
                sourceVideoStorageKey: video.storageKey,
                sourceVideoUrl: video.url || video.resultUrl,
                sourceVideoFileName: video.title,
              }
            : script
              ? {
                  initialItem: {
                    sourceType: 'pasted_script',
                    title: runTitle,
                    skipVideoAnalysis: true,
                    ...(skipRewrite ? { skipScriptRewrite: true } : {}),
                    pastedScript: script,
                  },
                  pastedScript: script,
                  ...(skipRewrite ? { skipScriptRewrite: true } : {}),
                }
              : {}),
        }))
        const response = await apiFetch('/api/projects', { method: 'POST', body: form })
        if (!response.ok) throw new Error(await readApiErrorMessage(response, '创建视频工作流作品失败'))
        const payload = await response.json() as { work?: { id?: string }; project?: { id?: string } }
        const createdProjectId = payload.work?.id || payload.project?.id
        if (!createdProjectId) throw new Error('创建成功但未返回作品 ID')
        rememberProjectCreationMode(createdProjectId, 'batch_workflow')
        try { window.localStorage.setItem(LAST_PROJECT_STORAGE_KEY, newWorkParentId) } catch { /* storage unavailable */ }
        setShowCreateRunModal(false)
        resetNewRunDraft()
        notify(`已创建「${trimmedName}」，正在进入…`, 'success')
        router.push({ pathname: projectBatchWorkflowHref(createdProjectId) })
      } catch (err) {
        notify(err instanceof Error ? err.message : '创建视频工作流作品失败', 'error')
      } finally {
        setCreatingRun(false)
      }
      return
    }

    const targetProjectId = projectId || newRunProjectId
    if (!targetProjectId) {
      notify('请先选择一个所属作品。', 'error')
      return
    }
    setCreatingRun(true)
    try {
      await flushDirtyDraftBeforeSwitch()
      const tpl = templates.find((t) => t.id === newRunTemplateId) || templates[0]
      const initialItems = [seedItem ?? { title: runTitle, input: { sourceType: 'video' as const } }]

      mutationSeqRef.current += 1
      const response = await apiFetch('/api/batch-workflow/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: targetProjectId,
          templateId: tpl?.id || undefined,
          track: tpl?.track || undefined,
          title: runTitle,
          runMode: newRunMode,
          stageParams: newSkillPreferences(newSkillSource),
          modelConfig: buildNewRunModelConfig(),
          items: initialItems,
        }),
      })
      if (!response.ok) throw await readWorkflowMutationError(response, '新建工作流批次失败')
      const payload = await response.json() as { run?: BatchRunDTO }
      if (payload.run) {
        activeRunRef.current = payload.run
        activeRevisionItemRef.current = null
        activeStageDirtyRef.current = false
        setShowGallery(false)
        setActiveRun(payload.run)
        setSelectedItemId(null)
        setTrialState(null)
        setTrialViewMode('original')
        setShowCreateRunModal(false)
        resetNewRunDraft()
        selectedRunIdRef.current = payload.run.id
        setSelectedRunId(payload.run.id)
        syncRunState(payload.run, payload.run.items?.[0]?.id)
        setActiveStage(payload.run.items?.[0]?.currentStage || 'script_analysis')
        notify(`已新建「${payload.run.title}」`, 'success')
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '新建批次失败', 'error')
    } finally {
      setCreatingRun(false)
    }
  }

  const handleUploadAddItemVideo = async (file: File) => {
    addItemUploadAbortRef.current?.abort()
    const controller = new AbortController()
    addItemUploadAbortRef.current = controller
    setAddItemUploading(true)
    setAddItemUploadProgress(null)
    setAddItemUploadingFileName(file.name)
    setAddItemError(null)
    try {
      const material = await uploadWorkflowVideo(file, {
        signal: controller.signal,
        onProgress: setAddItemUploadProgress,
      })
      setAddItemVideo(material)
      setAddItemMode('video')
    } catch (err) {
      if (!isUploadCancelledError(err)) {
        setAddItemError(err instanceof Error ? err.message : SOURCE_COPY.uploadFailed)
      }
    } finally {
      if (addItemUploadAbortRef.current === controller) {
        addItemUploadAbortRef.current = null
      }
      setAddItemUploading(false)
      setAddItemUploadProgress(null)
      setAddItemUploadingFileName(null)
    }
  }

  const handleAddItemSubmit = async () => {
    if (!activeRun) return
    setAddingItem(true)
    try {
      await flushDirtyDraftBeforeSwitch()
      mutationSeqRef.current += 1
      const requestSeq = mutationSeqRef.current
      const durationSec = addItemVideo ? readMaterialDurationSec(addItemVideo) : null
      const seed = addItemMode === 'script'
        ? {
            title: (addItemTitleTouched ? addItemTitle.trim() : '') || addItemAutoTitle,
            input: {
              sourceType: 'pasted_script' as const,
              skipVideoAnalysis: true,
              ...(addItemSkipScriptRewrite ? { skipScriptRewrite: true } : {}),
              pastedScript: addItemScript.trim() || null,
            },
          }
        : {
            title: (addItemTitleTouched ? addItemTitle.trim() : '') || addItemAutoTitle,
            input: {
              sourceType: 'video' as const,
              sourceVideoMaterialId: addItemVideo?.id || null,
              sourceVideoStorageKey: addItemVideo?.storageKey || null,
              sourceVideoUrl: addItemVideo?.url || addItemVideo?.resultUrl || null,
              sourceVideoFileName: addItemVideo?.title || null,
              ...(durationSec !== null ? { sourceVideoDurationSec: durationSec } : {}),
            },
          }
      const response = await apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}/items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(withExpectedRevision({ items: [seed] }, activeRevisionItemRef.current || activeItem)),
      })
      if (!response.ok) throw await readWorkflowMutationError(response, '追加视频任务失败')
      const payload = await response.json() as { run?: BatchRunDTO; addedItems?: BatchItemDTO[] }
      const addedItem = payload.addedItems?.[0]
      if (payload.run) {
        syncRunState(payload.run, addedItem?.id, { requestSeq })
        setActiveStage(addedItem?.currentStage || 'script_analysis')
      }
      setShowAddItemModal(false)
      setAddItemTitle('')
      setAddItemTitleTouched(false)
      setAddItemVideo(null)
      setAddItemScript('')
      setAddItemSkipScriptRewrite(false)
      setAddItemMode('video')
      setAddItemError(null)
      notify('已加入新视频', 'success')
    } catch (err) {
      notify(err instanceof Error ? err.message : '追加条目失败', 'error')
    } finally {
      setAddingItem(false)
    }
  }

  const switchActiveStage = useCallback(async (targetStage: WorkflowStage): Promise<void> => {
    if (targetStage === activeStage) {
      if (flushInFlightRef.current) await flushInFlightRef.current
      return
    }
    try {
      await performWithDraftFlush(flushDirtyDraftBeforeSwitch, () => {
        setTrialState((cur) => (cur && cur.stage !== targetStage ? null : cur))
        setTrialViewMode('original')
        setActiveStage(targetStage)
      })
    } catch (err) {
      notify(err instanceof Error ? err.message : '草稿保存失败，未切换环节', 'error')
      throw err
    }
  }, [activeStage, flushDirtyDraftBeforeSwitch, notify])

  const switchSelectedItem = useCallback(async (item: BatchItemDTO): Promise<void> => {
    if (item.id === activeItem?.id) return
    try {
      await performWithDraftFlush(flushDirtyDraftBeforeSwitch, () => {
        setTrialState(null)
        setTrialViewMode('original')
        setSelectedItemId(item.id)
        activeItemIdRef.current = item.id
        activeRevisionItemRef.current = item
        activeStageDirtyRef.current = false
        setActiveStage(item.currentStage || 'script_analysis')
      })
    } catch (err) {
      notify(err instanceof Error ? err.message : '草稿保存失败，未切换条目', 'error')
      throw err
    }
  }, [activeItem?.id, flushDirtyDraftBeforeSwitch, notify])

  const handleJumpToAssetsAndGenerate = useCallback(() => {
    const missingAssets = (activeItem?.stageOutputs.asset_extraction?.items || []).filter(needsBatchImage)
    void (async () => {
      try {
        await switchActiveStage('asset_extraction')
      } catch {
        return
      }
      if (missingAssets.length > 0 && !generatingAssets) {
        await handleGenerateAssets().catch(() => {})
      }
    })()
  }, [activeItem?.stageOutputs.asset_extraction?.items, generatingAssets, handleGenerateAssets, switchActiveStage])

  // Global Keyboard Shortcuts: 1-5 stage switch, Cmd/Ctrl+Enter approve & advance, layered Esc close
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // Let nested portaled dialogs (e.g. ImagePreviewModal, confirmAction) handle Esc first
        const modalNodes = document.querySelectorAll('[role="dialog"][aria-modal="true"]')
        const ownModalOpenCount = (showAddItemModal ? 1 : 0)
          + (showCreateRunModal ? 1 : 0)
          + (skillLibraryOpen ? 1 : 0)
          + (canvasSyncPrompt ? 1 : 0)
          + (adoptDerivedModal ? 1 : 0)
        if (modalNodes.length > ownModalOpenCount) return

        if (adoptDerivedModal && !adoptingTrial) setAdoptDerivedModal(null)
        else if (canvasSyncPrompt) setCanvasSyncPrompt(null)
        else if (openModelPopover) setOpenModelPopover(null)
        else if (openModelMenu) setOpenModelMenu(false)
        else if (openStageSkillPopover) setOpenStageSkillPopover(null)
        else if (openRunSwitcher) setOpenRunSwitcher(false)
        else if (openWorkMenu) setOpenWorkMenu(false)
        else if (skillLibraryOpen) setSkillLibraryOpen(false)
        else if (showAddItemModal && !addingItem && !addItemUploading) setShowAddItemModal(false)
        else if (showCreateRunModal && !creatingRun && !newRunUploading) setShowCreateRunModal(false)
        return
      }

      if (galleryVisible || document.querySelector('dialog.studio-finder[open]')) return
      const hasOpenOverlay = Boolean(
        openModelPopover
        || openModelMenu
        || openStageSkillPopover
        || openRunSwitcher
        || openWorkMenu
        || showCreateRunModal
        || showAddItemModal
        || skillLibraryOpen
        || canvasSyncPrompt
        || adoptDerivedModal
        || document.querySelector('[role="dialog"][aria-modal="true"], .wf-popover, .fos-viewport-popover'),
      )

      // ⌘/Ctrl+S: the mounted stage view saves when it has unsaved edits (see SaveState / WF_SAVE_REQUEST_EVENT).
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
        if (hasOpenOverlay || !activeRun || !activeItem) return
        if (event.target instanceof HTMLElement && event.target.closest('.wf-skill-dock')) return
        event.preventDefault()
        if (runningStage || savingDraft || isViewingTrial) return
        window.dispatchEvent(new Event('wf:save-request'))
        return
      }

      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        if (hasOpenOverlay) return
        if (event.target instanceof HTMLElement && event.target.closest('.wf-skill-dock')) return
        if (!activeRun || !activeItem || runningStage || savingDraft || isViewingTrial) return
        if (activeRun.runMode === 'auto') return
        if (actionBarPrimaryTriggerRef.current?.()) {
          event.preventDefault()
        }
        return
      }

      if (hasOpenOverlay) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      const target = event.target
      if (
        target instanceof HTMLElement
        && (target.isContentEditable || target.closest('input, textarea, select'))
      ) {
        return
      }
      if (/^[1-5]$/.test(event.key)) {
        const idx = Number(event.key) - 1
        const targetStage = WORKFLOW_STAGES[idx]
        if (targetStage) {
          event.preventDefault()
          void switchActiveStage(targetStage).catch(() => {})
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    activeItem,
    activeRun,
    activeStage,
    addItemUploading,
    addingItem,
    adoptDerivedModal,
    adoptingTrial,
    canvasSyncPrompt,
    creatingRun,
    getStageDraft,
    handleReviewStage,
    isViewingTrial,
    newRunUploading,
    notify,
    openModelMenu,
    openModelPopover,
    galleryVisible,
    openRunSwitcher,
    openStageSkillPopover,
    openWorkMenu,
    runningStage,
    savingDraft,
    showAddItemModal,
    showCreateRunModal,
    skillLibraryOpen,
    switchActiveStage,
  ])

  const canMaterializeCanvas = Boolean(
    activeItem && (
      activeItem.stageOutputs.asset_extraction
      || activeItem.stageOutputs.storyboard
      || activeItem.stageOutputs.video_gen
    ),
  )
  const activeItemId = activeItem?.id
  const activeCanvasId = activeItem?.stageOutputs.canvasId
  const activeItemRevision = activeItem?.revision
  const activeRunId = activeRun?.id
  useEffect(() => {
    if (!activeRunId || !activeItemId || !activeCanvasId) return
    const runId = activeRunId
    const canvasId = activeCanvasId
    let cancelled = false
    void (async () => {
      try {
        const response = await apiFetch(
          `/api/batch-workflow/runs/${encodeURIComponent(runId)}/items/${encodeURIComponent(activeItemId)}/materialize-canvas`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              mode: 'check',
              expectedRevision: activeItemRevision || 0,
            }),
          },
        )
        if (!response.ok || cancelled) return
        const payload = await response.json() as { canvasId?: string; stale?: boolean }
        if (payload.canvasId === canvasId && typeof payload.stale === 'boolean') {
          setCanvasStaleByItemId((prev) => ({ ...prev, [activeItemId]: payload.stale! }))
        }
      } catch {
        // A failed read-only check must not block opening the existing canvas.
      }
    })()
    return () => { cancelled = true }
  }, [activeCanvasId, activeItemId, activeItemRevision, activeRunId])

  const handleQuoteSnippet = useCallback((snippet: { label: string; text: string }) => {
    if (!canManageSkills) return
    setQuotedSnippet(snippet)
    setSkillDockOpen(true)
  }, [canManageSkills])

  const handleSeedSkillFeedback = useCallback((feedbackText: string) => {
    if (!canManageSkills) return
    setQuotedSnippet({ label: '来自洗稿快捷微调', text: feedbackText })
    setSkillDockOpen(true)
  }, [canManageSkills])

  const handleSkillSavedFromDock = useCallback(async (
    savedSkill: WorkflowSkillDTO,
    appliedOutput?: unknown,
  ) => {
    setSkills((prev) => {
      const deduped = prev.filter(
        (s) => s.id !== savedSkill.id && !(s.slug === savedSkill.slug && s.stage === savedSkill.stage),
      )
      return [savedSkill, ...deduped]
    })
    setSkillCacheById((prev) => ({ ...prev, [savedSkill.id]: savedSkill }))
    if (activeRun) {
      await handleSwitchStageSkill(savedSkill.stage, savedSkill.id, false, {
        silent: true,
        skillDto: savedSkill,
      })
    }
    const isDryRunOutput = Boolean(
      appliedOutput
      && typeof appliedOutput === 'object'
      && (appliedOutput as Record<string, unknown>).dryRun === true,
    )
    if (appliedOutput && savedSkill.stage !== 'video_gen' && !isDryRunOutput && activeRun && activeItem) {
      await handleReviewStage(savedSkill.stage, 'save_draft', appliedOutput, true)
    }
    setTrialState(null)
    setTrialViewMode('original')
    void loadSkillsAndTemplates()
  }, [activeItem, activeRun, handleReviewStage, handleSwitchStageSkill, loadSkillsAndTemplates])

  const commitAdoptTrialFromAbBar = useCallback(async (derivedName?: string) => {
    if (!activeTrialForStage || adoptingTrial || !isTrialForSkill(activeTrialForStage, activeStageSkill)) {
      notify('试跑与当前配方版本不一致，无法采用。请重新试跑。', 'error')
      return
    }
    const targetSkill = activeStageSkill
    if (!targetSkill) {
      setSkillDockOpen(true)
      return
    }
    const nextSystemPrompt = activeTrialForStage.draftPatch.systemPrompt?.trim() || targetSkill.systemPrompt
    if (!nextSystemPrompt) {
      setSkillDockOpen(true)
      return
    }
    setAdoptingTrial(true)
    try {
      const cleanedName = derivedName?.trim()
      const response = await apiFetch(`/api/batch-workflow/skills/${encodeURIComponent(targetSkill.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          saveAsNewVersion: true,
          ...(cleanedName ? { name: cleanedName } : {}),
          changeNote:
            activeTrialForStage.proposal?.changeNote
            || activeTrialForStage.proposal?.changeSummary?.[0]
            || `A/B 对比采纳试跑方案 v${targetSkill.version + 1}`,
          description: activeTrialForStage.proposal?.nextDescription ?? targetSkill.description,
          systemPrompt: nextSystemPrompt,
          fewShotExamples: activeTrialForStage.draftPatch.fewShotExamples ?? targetSkill.fewShotExamples,
          qcRules:
            activeTrialForStage.draftPatch.qcRules !== undefined
              ? activeTrialForStage.draftPatch.qcRules
              : targetSkill.qcRules,
          modelPreferences:
            activeTrialForStage.draftPatch.modelPreferences !== undefined
              ? activeTrialForStage.draftPatch.modelPreferences
              : targetSkill.modelPreferences,
        }),
      })
      if (!response.ok) {
        throw await readWorkflowMutationError(response, '采纳并发布 Skill 新版本失败')
      }
      const payload = await response.json() as { skill?: WorkflowSkillDTO }
      if (!payload.skill) throw new Error('发布成功但未返回 Skill 数据。')
      await handleSkillSavedFromDock(payload.skill, activeTrialForStage.trialOutput)
      setQuotedSnippet(null)
      setAdoptDerivedModal(null)
      notify(`已采纳试跑产出并发布「${payload.skill.name}」v${payload.skill.version}！`, 'success')
    } catch (err) {
      notify(err instanceof Error ? err.message : '采纳试跑失败', 'error')
    } finally {
      setAdoptingTrial(false)
    }
  }, [activeStageSkill, activeTrialForStage, adoptingTrial, handleSkillSavedFromDock, notify])

  const handleAdoptTrialFromAbBar = useCallback(async () => {
    if (!activeTrialForStage || adoptingTrial || !isTrialForSkill(activeTrialForStage, activeStageSkill)) {
      notify('试跑与当前配方版本不一致，无法采用。请重新试跑。', 'error')
      return
    }
    const targetSkill = activeStageSkill
    if (!targetSkill) {
      setSkillDockOpen(true)
      return
    }
    if (targetSkill.isBuiltin) {
      const suggested = `${targetSkill.name} · 团队版`
      setAdoptDerivedModal({ defaultName: suggested, value: suggested })
      return
    }
    await commitAdoptTrialFromAbBar(activeTrialForStage.proposal?.nextName || undefined)
  }, [activeStageSkill, activeTrialForStage, adoptingTrial, commitAdoptTrialFromAbBar, notify])

  // Only rendered in auto mode; in gated mode every step view owns its single primary action.
  const topbarPrimaryCta = useMemo<{
    label: string
    icon: 'play' | 'check'
    disabled: boolean
    busy: boolean
    onClick: () => void
  }>(() => {
    if (!activeRun || !activeItem) {
      return {
        label: '一键全流程运行',
        icon: 'play',
        disabled: true,
        busy: false,
        onClick: () => {},
      }
    }
    const waitingMessage = getAutoWaitingReviewMessage(activeRun, activeItem)
    return {
      label: waitingMessage ? '待确认后继续' : advancingRun ? '全流程运行中…' : '一键全流程运行',
      icon: waitingMessage ? 'check' : 'play',
      disabled: runningStage || advancingRun,
      busy: runningStage || advancingRun,
      onClick: () => {
        if (autoLoopRunningRef.current) return
        void (async () => {
          await flushDirtyDraftBeforeSwitch()
          const waitingMessage = getAutoWaitingReviewMessage(activeRun, activeItem)
          if (waitingMessage) {
            notify(waitingMessage, 'info')
            return
          }
          await runAutoPipelineLoop(activeRun.id, activeItem.id, activeRunRef.current || activeRun)
        })()
      },
    }
  }, [activeItem, activeRun, advancingRun, flushDirtyDraftBeforeSwitch, notify, runAutoPipelineLoop, runningStage])

  const projectNavigation: FosProjectNavigation | undefined = projectId
    ? {
        projectId,
        projectName: projectName || activeRun?.title || '视频工作流作品',
        activeItem: 'batch',
        creationMode: 'batch_workflow',
      }
    : undefined

  const showVideoRail = items.length >= 2
  const staleBannerModel = useMemo(() => getStaleBannerModel({
    activeStage,
    item: activeItem,
    activeStageSkill: effectiveActiveStageSkill,
    storyboardSkill: resolvedStoryboardSkill,
    dismissedKeys: dismissedStaleKeys,
    canManageSkills,
  }), [activeItem, activeStage, canManageSkills, dismissedStaleKeys, effectiveActiveStageSkill, resolvedStoryboardSkill])
  const autoWaitingReviewMessage = activeRun && activeItem ? getAutoWaitingReviewMessage(activeRun, activeItem) : null

  const mergedModelDisplayNames = useMemo(
    () => ({
      ...(genConfig.modelDisplayNames || {}),
      ...(activeRun?.modelDisplayNames || {}),
    }),
    [activeRun?.modelDisplayNames, genConfig.modelDisplayNames],
  )
  const videoUnderstandingLabel = resolveVideoUnderstandingModelLabel(modelConfig.videoUnderstandingModel)
  const textModelLabel = resolveModelDisplayLabel(modelConfig.textModelKey, genConfig.rawTextModels, mergedModelDisplayNames)
  const imageModelLabel = resolveModelDisplayLabel(modelConfig.imageModelKey, genConfig.rawImageModels, mergedModelDisplayNames)
  const videoModelLabel = resolveModelDisplayLabel(modelConfig.videoModelKey, genConfig.rawVideoModels, mergedModelDisplayNames)
  const compactImageModelLabel = compactControlModelLabel(imageModelLabel)
  const compactVideoModelLabel = compactControlModelLabel(videoModelLabel)
  const activeRawImageModel = useMemo(
    () => genConfig.rawImageModels.find((m) => m.modelKey === modelConfig.imageModelKey) || null,
    [genConfig.rawImageModels, modelConfig.imageModelKey],
  )
  const hideImageResolutionInChip = useMemo(
    () => modelDeclaresNoImageResolution(activeRawImageModel || { modelKey: modelConfig.imageModelKey }),
    [activeRawImageModel, modelConfig.imageModelKey],
  )

  const projectOptionById = useMemo(
    () => new Map(projectOptions.map((item) => [item.id, item])),
    [projectOptions],
  )
  const activeRunProjectMeta = activeRun ? projectOptionById.get(activeRun.projectId) || null : null
  const returnToProjectHref = parentWorkId ? projectLinkProps(parentWorkId) : { pathname: '/projects' as const }
  const switcherDisplayLabel = projectId
    ? (runs.length > 1 && activeRun?.title
      ? `${projectName || '视频工作流'} · ${activeRun.title}`
      : projectName || activeRun?.title || '视频工作流')
    : (activeRun
      ? (activeRunProjectMeta ? `${activeRunProjectMeta.name}` : activeRun.title)
      : '视频工作流')

  const stageOutputForDock = activeItem?.stageOutputs?.[activeStage] ?? null
  const stageQcReport = resolveStageQcReport(
    stageOutputForDock as { qc?: WorkflowQcReport } | null,
    activeStageState,
  )
  const qcPanel = useMemo(() => buildQcPanelViewModel(stageQcReport), [stageQcReport])
  const stage4HandlesQcBanner = activeStage === 'storyboard'
    && Boolean(activeItem?.stageOutputs?.storyboard?.qc && activeItem.stageOutputs.storyboard.qc.status !== 'passed')
    && activeStageState.qcStatus !== 'failed'
  const handleLocateQcPath = useCallback((path: string) => {
    const targets = Array.from(document.querySelectorAll<HTMLElement>('[data-qc-path]'))
    const target = targets.find((element) => element.dataset.qcPath === path)
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    notify(`请在 ${path} 处修改`, 'info')
  }, [notify])
  const realTrialShotOptions = useMemo(
    () => (activeItem?.stageOutputs?.storyboard?.shots ?? []).map((shot) => ({
      shotId: shot.shotId,
      label: `镜头 ${shot.shotIndex}${shot.title ? ` · ${shot.title}` : ''}`,
    })),
    [activeItem?.stageOutputs?.storyboard?.shots],
  )

  const modelSlots: Array<{ kind: ModelSlotKind; label: string; value: string }> = [
    { kind: 'video_understanding', label: '视频理解', value: videoUnderstandingLabel },
    { kind: 'text', label: '文本', value: textModelLabel },
    {
      kind: 'image',
      label: '生图',
      value: modelConfig.imageAspectRatio && modelConfig.imageAspectRatio !== 'auto'
        ? `${imageModelLabel} · ${modelConfig.imageAspectRatio}`
        : `${imageModelLabel} · 智能默认`,
    },
    { kind: 'video', label: '生视频', value: `${videoModelLabel} · ${modelConfig.videoAspectRatio} · ${modelConfig.videoResolution}` },
  ]

  const activeModelPopoverList =
    openModelPopover === 'video_understanding'
      ? genConfig.videoUnderstandingModels
      : openModelPopover === 'text'
        ? genConfig.textModels
        : openModelPopover === 'image'
          ? genConfig.imageModels
          : genConfig.videoModels

  const actionBarEligible = Boolean(
    activeRun && activeItem && activeRun.runMode !== 'auto' && !isViewingTrial && !loadingInitial,
  )
  const actionBarCost = actionBarEligible ? buildStageCost(activeStage) : null
  const actionBarNextStage =
    activeStage === 'script_analysis' && activeItem?.stageStates?.script_rewrite?.status === 'skipped'
      ? 'asset_extraction'
      : getNextWorkflowStage(activeStage, activeRun?.templateSnapshot?.stages)
  const activeStageStateForBar = activeItem?.stageStates[activeStage]
  const pendingScriptChars = activeItem && activeStage === 'script_analysis' && !hasMeaningfulStageOutput(activeItem, 'script_analysis')
    ? ((pastedScriptDraft?.itemId === activeItem.id ? pastedScriptDraft.text : activeItem.inputPayload.pastedScript) || '').trim().length
    : 0
  const actionBarState = actionBarEligible && activeItem
    ? deriveActionBar({
      item: activeItem,
      stage: activeStage,
      running: runningStageKey === activeStage || activeStageStateForBar?.status === 'running',
      draft: getStageDraft(activeStage) || activeItem.stageOutputs[activeStage],
      estimate: {
        seconds: estimateStageActionSeconds({
          stage: activeStage,
          items,
          item: activeItem,
          takeSeconds: takeExpectedSeconds,
        }),
        cny: null,
      },
      nextEstimate: actionBarNextStage
        ? {
            seconds: estimateStageActionSeconds({
              stage: actionBarNextStage,
              items,
              item: activeItem,
              takeSeconds: takeExpectedSeconds,
            }),
            cny: null,
          }
        : null,
      stageError: activeStageStateForBar?.status === 'failed' ? (activeStageStateForBar.error || 'unknown') : null,
      stale: Boolean(activeStageStateForBar?.stale),
      pendingScriptChars,
      chain: true,
    })
    : null
  const actionBarBusy = runningStageKey === activeStage
    || savingDraft
    || (activeStage === 'asset_extraction' && generatingAssets)
  const runPendingVideos = useCallback(() => {
    if (!activeItem) return
    const s5 = activeItem.stageOutputs.video_gen
    const s4 = activeItem.stageOutputs.storyboard
    const submittingSet = new Set(activeItemSubmittingVideoShotIds)
    let shotIds: string[] | undefined
    if (s5 && s5.shots.length > 0) {
      const pendingOrFailed = s5.shots
        .filter((shot) => {
          if (submittingSet.has(shot.shotId)) return false
          const takes = Array.isArray(shot.takes) ? shot.takes : []
          return !takes.some(t => ['ready','queued','processing'].includes(t.status))
        })
        .map((shot) => shot.shotId)
      if (pendingOrFailed.length === 0) return
      if (pendingOrFailed.length < s5.shots.length || submittingSet.size > 0) shotIds = pendingOrFailed
    } else if (s4 && s4.shots.length > 0 && submittingSet.size > 0) {
      const remaining = s4.shots.filter((shot) => !submittingSet.has(shot.shotId)).map((shot) => shot.shotId)
      if (remaining.length === 0) return
      shotIds = remaining
    }
    void handleGenerateVideos({ shotIds, forceRerun: false }).catch(() => {})
  }, [activeItem, activeItemSubmittingVideoShotIds, handleGenerateVideos])
  const handleActionBarPrimary = useCallback((primary: ActionBarPrimary) => {
    if (!activeItem || primary.disabled) return
    if (primary.kind === 'run') {
      if (activeStage === 'script_rewrite') {
        const s2Params = s2ParamsGetterRef.current?.()
        if (s2Params?.replaceProduct && !s2Params.productBrief?.productName?.trim()) {
          notify('已开启「替换商品」，请先输入要替换的商品名称。', 'error')
          return
        }
        void handleRunStage('script_rewrite', {
          ...(s2Params ? { stageParamsOverride: s2Params } : {}),
          ...(primary.forceRerun ? { forceRerun: true } : {}),
        }).catch(() => {})
        return
      }
      void handleRunStage(activeStage, primary.forceRerun ? { forceRerun: true } : undefined).catch(() => {})
      return
    }
    if (primary.kind === 'retry') {
      if (activeStage === 'video_gen') {
        runPendingVideos()
      } else if (activeStage === 'asset_extraction' && (activeItem.stageOutputs.asset_extraction?.items.length ?? 0) > 0) {
        void handleGenerateAssets().catch(() => {})
      } else if (activeStage === 'script_rewrite') {
        const s2Params = s2ParamsGetterRef.current?.()
        if (s2Params?.replaceProduct && !s2Params.productBrief?.productName?.trim()) {
          notify('已开启「替换商品」，请先输入要替换的商品名称。', 'error')
          return
        }
        const hasOutput = hasMeaningfulStageOutput(activeItem, activeStage)
        void handleRunStage('script_rewrite', {
          ...(s2Params ? { stageParamsOverride: s2Params } : {}),
          ...(hasOutput ? { forceRerun: true } : {}),
        }).catch(() => {})
      } else {
        const hasOutput = hasMeaningfulStageOutput(activeItem, activeStage)
        void handleRunStage(activeStage, hasOutput ? { forceRerun: true } : undefined).catch(() => {})
      }
      return
    }
    if (primary.kind === 'import_source') {
      const text = ((pastedScriptDraft?.itemId === activeItem.id ? pastedScriptDraft.text : activeItem.inputPayload.pastedScript) || '').trim()
      if (!text) return
      void handleRunStage('script_analysis', {
        pastedScript: text,
        stageParamsOverride: { targetStage: 'script_rewrite' },
        forceRerun: true,
        jumpAfterRun: 'script_rewrite',
      }).catch(() => {})
      return
    }
    if (primary.kind === 'jump_stage' && primary.nextStage) {
      void switchActiveStage(primary.nextStage).catch(() => {})
      return
    }
    if (primary.kind === 'approve') {
      const draft = getStageDraft(activeStage) || activeItem.stageOutputs[activeStage]
      const skipS2 = activeStage === 'script_analysis' && primary.nextStage === 'asset_extraction'
      const expectedNext = skipS2
        ? 'asset_extraction'
        : getNextWorkflowStage(activeStage, activeRun?.templateSnapshot?.stages)
      const chainInto = primary.chained && primary.nextStage && expectedNext === primary.nextStage
        ? primary.nextStage
        : null
      if (!chainInto) {
        void handleReviewStage(activeStage, 'approve', draft, skipS2 ? { skipScriptRewrite: true } : undefined).catch(() => {})
        return
      }
      void (async () => {
        let approved = false
        try {
          approved = await reviewStageInternal(activeStage, 'approve', draft, {
            silent: true,
            ...(skipS2 ? { skipScriptRewrite: true } : {}),
          })
        } catch {
          return
        }
        if (!approved) return
        const fresh = activeRevisionItemRef.current
        if (!fresh || fresh.id !== activeItem.id || fresh.currentStage !== chainInto || expectedRevisionFor(fresh) <= expectedRevisionFor(activeItem)) {
          notify('已保存审核，请核对当前环节后继续。', 'info')
          return
        }
        const canStart = !hasMeaningfulStageOutput(fresh, chainInto) && !getStageRunBlockReason(fresh, chainInto)
        if (!canStart) {
          notify(`已进入「${STAGE_VERB[chainInto]}」`, 'success')
          return
        }
        try {
          let cancelled = false
          await handleRunStage(chainInto, { silentToast: true, approvedItem: fresh, onCancelled: () => { cancelled = true } })
          if (cancelled) return
          notify(`已进入「${STAGE_VERB[chainInto]}」，正在生成`, 'success')
        } catch {
          // handleRunStage already surfaced the error; the bar now shows the retry state.
        }
      })()
      return
    }
    if (primary.kind === 'generate_assets') {
      void handleGenerateAssets().catch(() => {})
      return
    }
    if (primary.kind === 'generate_videos') runPendingVideos()
  }, [activeItem, activeRun, activeStage, getStageDraft, handleGenerateAssets, handleReviewStage, handleRunStage, notify, pastedScriptDraft, reviewStageInternal, runPendingVideos, switchActiveStage])
  actionBarPrimaryTriggerRef.current = () => {
    const primary = actionBarState?.primary
    if (!primary || primary.disabled || actionBarBusy || primary.kind === 'none') return false
    handleActionBarPrimary(primary)
    return true
  }
  const handlePastedScriptChange = useCallback((text: string) => {
    const itemId = activeItemIdRef.current
    if (!itemId) return
    setPastedScriptDraft((prev) => (prev?.itemId === itemId && prev.text === text ? prev : { itemId, text }))
  }, [])
  const handleActionBarSecondary = useCallback((secondary: ActionBarSecondary) => {
    if (secondary.kind === 'regen') setRegenSignal((n) => n + 1)
  }, [])

  const renderStepper = (compact: boolean) => activeRun ? (
    <nav className={`wf-ribbon${compact ? ' is-compact' : ''}${canManageSkills && !compact ? ' has-skills' : ''}`} aria-label="视频工作流步骤">
      <div className="wf-ribbon-track">
        {WORKFLOW_STAGES.map((stage, idx) => {
          const meta = WORKFLOW_STAGE_META[stage]
          const st = activeItem?.stageStates?.[stage]
          const isActive = activeStage === stage
          const isOptimisticRunning = runningStageKey === stage
          const isRunningNow = isOptimisticRunning || st?.status === 'running'
          const stClass = stageStatusClass(st, isOptimisticRunning)
          const skillForStage = resolveStageSkill(stage)
          const skillLabel = skillForStage?.name || st?.skillName || '默认 Skill'
          const hasTrialForStage = Boolean(
            trialState && activeItem && trialState.stage === stage && trialState.itemId === activeItem.id,
          )
          const isLast = idx === WORKFLOW_STAGES.length - 1
          const connectorDone = st?.status === 'completed' || st?.status === 'approved'

          return (
            <div key={stage} data-stage={stage} className={`wf-stage-step${isLast ? ' is-last' : ''}`}>
              <div
                role="button"
                tabIndex={0}
                data-stage={stage}
                aria-current={isActive ? 'step' : undefined}
                className={`wf-stage-node${isActive ? ' is-active' : ''}${stClass ? ` ${stClass}` : ''}`}
                title={compact
                  ? `${meta.label} · ${stageStatusTooltip(stage, st)}`
                  : `${meta.label}（${STAGE_VERB[stage]}）· ${stageStatusTooltip(stage, st)} · ${meta.description}${canManageSkills || stage === 'video_gen' ? '' : `\n配方：${skillLabel}`}`}
                onClick={() => { void switchActiveStage(stage).catch(() => {}) }}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    void switchActiveStage(stage).catch(() => {})
                  } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                    const nodes = Array.from(
                      e.currentTarget.closest('.wf-ribbon-track')?.querySelectorAll<HTMLElement>('.wf-stage-node') ?? [],
                    )
                    const next = nodes[nodes.indexOf(e.currentTarget) + (e.key === 'ArrowRight' ? 1 : -1)]
                    if (next) {
                      e.preventDefault()
                      next.focus()
                    }
                  }
                }}
              >
                <span className="wf-stage-index wf-num" aria-hidden="true">
                  {isRunningNow ? (
                    <span className="wf-spinner" />
                  ) : stClass === 'is-done' ? (
                    <AppIcon name="check" className="h-3 w-3" />
                  ) : stClass === 'is-failed' ? (
                    '!'
                  ) : (
                    idx + 1
                  )}
                </span>
                <span className="wf-stage-text">
                  <span className="wf-stage-title">{({script_analysis:'视频理解', script_rewrite:'剧本改编', asset_extraction:'资产配图', storyboard:'分镜设计', video_gen:'视频生成与审片'})[stage]}</span>
                  {compact && <span className="wf-step-hint">{({
                    script_analysis: '从原片提取剧情',
                    script_rewrite: '改写并确认剧本',
                    asset_extraction: '为角色和场景配图',
                    storyboard: '核对镜头、台词和时长',
                    video_gen: '逐镜生成并检查成片',
                  })[stage]}</span>}
                  {compact ? null : (
                    <>
                  <span className="wf-stage-status-tag wf-num">
                    {stageOutputBadge(stage, activeItem, st, isOptimisticRunning)}
                    {isRunningNow ? <ElapsedSeconds /> : null}
                  </span>
                  {canManageSkills ? (
                    <button
                      ref={(el) => { stageSkillAnchorRefs.current[stage] = el }}
                      type="button"
                      className={`wf-stage-skill-pill${openStageSkillPopover === stage ? ' is-open' : ''}${hasTrialForStage ? ' is-trial' : ''}`}
                      aria-haspopup="menu"
                      aria-expanded={openStageSkillPopover === stage}
                      title={`当前配方：${skillLabel}${skillForStage ? ` v${skillForStage.version}` : ''}（点击切换）`}
                      onClick={(e) => {
                        e.stopPropagation()
                        stageSkillPopoverAnchorRef.current = e.currentTarget
                        setOpenStageSkillPopover((cur) => (cur === stage ? null : stage))
                      }}
                    >
                      <span>{skillLabel}</span>
                      <AppIcon name="chevronDown" className="h-2.5 w-2.5 shrink-0 opacity-60" />
                    </button>
                  ) : null}
                    </>
                  )}
                </span>
              </div>
              {!isLast ? (
                <span
                  className={`wf-stage-connector${connectorDone ? ' is-done' : ''}`}
                  aria-hidden="true"
                />
              ) : null}
            </div>
          )
        })}
      </div>
    </nav>
  ) : null

  const activeVisualStyle = useMemo(
    () => resolveEffectiveWorkflowVisualStyle(modelConfig),
    [modelConfig],
  )
  const newRunEffectiveStyle = useMemo(
    () => resolveEffectiveWorkflowVisualStyle(newRunVisualStyle),
    [newRunVisualStyle],
  )
  const newRunQuickStyleCards = useMemo(() => {
    const featured = getFeaturedWorkflowVisualStyles().slice(0, 4)
    if (!newRunEffectiveStyle.id || newRunEffectiveStyle.isCustom) return featured
    if (featured.some((item) => item.id === newRunEffectiveStyle.id)) return featured
    return [
      {
        id: newRunEffectiveStyle.id,
        name: newRunEffectiveStyle.name || '已选画风',
        description: '当前已选',
        prompt: newRunEffectiveStyle.prompt || '',
        thumbnailUrl: newRunEffectiveStyle.thumbnailUrl || '/images/workflow-styles/realistic-modern.webp',
        category: 'live_action' as const,
      },
      ...featured.slice(0, 3),
    ]
  }, [newRunEffectiveStyle])

  const moreMenuEntries: WorkflowMoreMenuEntry[] = []
  {
    const push = (entry: WorkflowMoreMenuEntry) => { moreMenuEntries.push(entry) }
    if (activeRun) push({ kind: 'item', id: 'add', label: '加一条视频', onSelect: () => setShowAddItemModal(true) })
    if (projectId && !projectLoadError) push({ kind: 'item', id: 'new', label: '新建视频', onSelect: () => setShowCreateRunModal(true) })
    if (activeRun && canMaterializeCanvas && activeStage !== 'video_gen') {
      push({
        kind: 'item',
        id: 'canvas',
        label: '展开到画布',
        disabled: materializingCanvas,
        dot: Boolean(activeItem && canvasStaleByItemId[activeItem.id]),
        onSelect: () => { void handleMaterializeCanvas(false) },
      })
    }
    if (projectId && !projectLoadError) {
      push({
        kind: 'item',
        id: 'canvas-open',
        label: '进入无限画布',
        href: { pathname: projectCanvasHref(projectId) },
        onSelect: () => rememberProjectCreationMode(projectId, 'batch_workflow'),
      })
    }
    if (activeRun) push({ kind: 'item', id: 'refresh', label: '刷新', disabled: loadingRun, onSelect: () => { void loadRunDetail(activeRun.id) } })
    const accountEntries: WorkflowMoreMenuEntry[] = []
    if (projectId && !projectLoadError) {
      if (canRenameProject) accountEntries.push({ kind: 'item', id: 'rename', label: '重命名', disabled: renamingProject, onSelect: () => { void handleRenameProject() } })
      accountEntries.push({ kind: 'item', id: 'work', label: parentWorkName ? `返回「${parentWorkName}」` : '返回我的项目', href: returnToProjectHref })
      if (canDeleteProject) accountEntries.push({ kind: 'item', id: 'delete', label: '删除作品', danger: true, disabled: deletingProject, onSelect: () => { void handleDeleteProject() } })
    } else if (!projectId && activeRun?.projectId) {
      const workProjectId = activeRun.projectId
      accountEntries.push({
        kind: 'item',
        id: 'work',
        label: '进入作品页',
        href: { pathname: projectBatchWorkflowHref(workProjectId) },
        onSelect: () => rememberProjectCreationMode(workProjectId, 'batch_workflow'),
      })
    }
    if (accountEntries.length > 0) {
      if (moreMenuEntries.length > 0) push({ kind: 'separator', id: 'sep-work' })
      accountEntries.forEach(push)
    }
    if (canManageSkills) {
      if (moreMenuEntries.length > 0) push({ kind: 'separator', id: 'sep-skills' })
      if (activeRun && activeItem) {
        push({ kind: 'item', id: 'tune', label: '本环节提示词调优', pressed: skillDockOpen, onSelect: () => setSkillDockOpen((v) => !v) })
      }
      push({ kind: 'item', id: 'skills', label: '系统提示词 & Skill 工作室', onSelect: () => openSkillStudio(activeStageSkill?.id) })
    }
  }

  return (
    <FosShell
      activeKey="batchWorkflow"
      titlebarTitle={projectId ? `${projectName || '作品'} · 视频工作流` : '视频工作流工作台'}
      projectNavigation={projectNavigation}
    >
      {galleryVisible && <StudioGallery title="视频工作流" noun="工作流" loading={gallery.loading || loadingInitial}
        tabs={gallery.tabs} controls={gallery.controls} empty={gallery.empty}
        mutate={gallery.trash ? undefined : manageGalleryRun}
        entries={loadingInitial ? [] : gallery.entries.map(run => {
          const project = projectOptionById.get(run.projectId)
          return {
            canDelete:run.canDelete, canRename:run.canRename,
            id: run.id, name: run.title || project?.name || '未命名工作流',
            group: run.group,
            updatedAt: String(run.updatedAt), createdById: run.createdById, coverImageUrl: project?.coverImageUrl,
            status: gallery.trash ? '点击恢复' : runLabels[run.status as keyof typeof runLabels],
            fallbackUrl: project?.fallbackUrl,
            badge: `${run.completedItems} / ${run.totalItems} 条完成`,
          }
        })}
        create={() => setShowCreateRunModal(true)}
        actions={<>{canManageSkills && <button type="button" onClick={() => openSkillStudio(activeStageSkill?.id)}>提示词工作室</button>}<button type="button" onClick={() => setShowGallery(false)}>进入工作台</button></>}
        onOpen={id => {
          if (gallery.trash) {
            void gallery.restore(id).then(() => notify('已恢复到原作品', 'info')).catch(e => notify(e.message,'error'))
            return
          }
          setShowGallery(false); void switchSelectedRun(id)
        }} />}
      <div className="wf-studio is-unified" data-gallery-hidden={galleryVisible}>
        {/* Unified Command Header (Simple + Expert merged into one clear bar) */}
        <header className="wf-topbar is-simple is-unified" data-testid="wf-unified-topbar">
          <div className="wf-topbar-left">
            {projectId ? (
              <Link
                href={returnToProjectHref}
                className="wf-back-link"
                title={parentWorkName ? `返回项目：${parentWorkName}` : '返回我的项目'}
                aria-label={parentWorkName ? `返回项目：${parentWorkName}` : '返回我的项目'}
                data-testid="wf-back-to-project"
              >
                <AppIcon name="chevronLeft" className="h-4 w-4" />
              </Link>
            ) : (
              <button type="button" className="wf-back-link sg-back" onClick={() => {
                void performWithDraftFlush(flushDirtyDraftBeforeSwitch, () => setShowGallery(true))
                  .catch(() => notify('草稿保存失败，请重试', 'error'))
              }}><AppIcon name="chevronLeft" />工作流列表</button>
            )}
            {!projectLoadError && !activeRun && runs.length === 0 ? (
              <span className="wf-topbar-title">{switcherDisplayLabel}</span>
            ) : !projectLoadError ? (
              <button
                ref={runSwitcherRef}
                type="button"
                className="wf-run-switcher"
                aria-haspopup="menu"
                aria-expanded={openRunSwitcher}
                title={switcherDisplayLabel}
                onClick={() => setOpenRunSwitcher((v) => !v)}
              >
                <span>{switcherDisplayLabel}</span>
                <AppIcon name="chevronDown" className="h-3.5 w-3.5 shrink-0 opacity-70" />
              </button>
            ) : null}
            {hasPendingAsync ? (
              <span className="wf-topbar-status" role="status">
                <span className="wf-spinner" style={{ width: 10, height: 10 }} />
                <span>云端生成中</span>
              </span>
            ) : null}
          </div>

          <div className="wf-topbar-actions">
            {activeRun ? (
              <>
                {(() => {
                  if (!runCost) return null
                  const activeCost = buildStageCost(activeStage)
                  const stageSpentCny = activeCost?.spentCny && activeCost.spentCny > 0 ? activeCost.spentCny : 0
                  if (stageSpentCny <= 0 && runCost.total <= 0) return null
                  return (
                    <button
                      ref={costBtnRef}
                      type="button"
                      className="wf-cost-trigger wf-num"
                      data-testid="wf-run-cost-trigger"
                      aria-haspopup="dialog"
                      aria-expanded={openCostPopover}
                      title={runCost.total > 0
                        ? `本批次累计已消耗 ${formatPointsFromCny(runCost.total)}（点击查看各阶段明细）`
                        : '点击查看本批次各阶段积分消耗明细'}
                      onClick={() => setOpenCostPopover((v) => !v)}
                    >
                      {stageSpentCny > 0 ? (
                        <>
                          <span className="wf-cost-trigger-label">本步已消耗</span>
                          <span>{formatPointsFromCny(stageSpentCny)}</span>
                        </>
                      ) : (
                        <>
                          <span className="wf-cost-trigger-label">累计已消耗</span>
                          <span>{formatPointsFromCny(runCost.total)}</span>
                        </>
                      )}
                    </button>
                  )
                })()}

                <div className="wf-mode-pill" role="group" aria-label="执行方式">
                  <button
                    type="button"
                    className={`wf-mode-pill-btn${activeRun.runMode === 'gated' ? ' is-active' : ''}`}
                    aria-pressed={activeRun.runMode === 'gated'}
                    title="每步生成后由你确认再进入下一步，可随时微调"
                    onClick={() => void handleToggleRunMode('gated')}
                  >
                    {SIMPLE_RUN_MODE_LABEL.gated}
                  </button>
                  <button
                    type="button"
                    className={`wf-mode-pill-btn${activeRun.runMode === 'auto' ? ' is-active' : ''}`}
                    aria-pressed={activeRun.runMode === 'auto'}
                    title="从当前步骤全流程自动连续生成成片"
                    onClick={() => void handleToggleRunMode('auto')}
                  >
                    {SIMPLE_RUN_MODE_LABEL.auto}
                  </button>
                </div>
              </>
            ) : null}

            {canPromotePlatformDefaults ? (
              <button
                type="button"
                className="wf-btn wf-btn-soft wf-btn-sm"
                data-testid="wf-caoshuang-promote-defaults-btn"
                title="caoshuang 专属：将你账号下的全部 S1–S4 个人 Skill 与默认配置一次性同步到全平台"
                disabled={promotingPlatformDefaults}
                onClick={() => {
                  setShowPromoteDefaultsModal(true)
                  void loadSkillsAndTemplates()
                }}
              >
                <AppIcon name="upload" className="h-3.5 w-3.5" />
                <span>{promotingPlatformDefaults ? '同步中...' : '同步为平台默认 Skill'}</span>
              </button>
            ) : null}

            {canManageSkills ? (
              <button
                type="button"
                className="wf-btn wf-btn-ghost wf-btn-sm wf-admin-studio-btn"
                data-testid="wf-admin-studio-entry"
                title="管理员入口：优化各环节系统提示词、Few-Shot 范例、质检规则与 Skill 配方"
                aria-label="系统提示词与 Skill 工作室"
                onClick={() => openSkillStudio(activeStage === 'video_gen' ? undefined : activeStageSkill?.id)}
              >
                <AppIcon name="sparkles" className="h-3.5 w-3.5" />
                <span>提示词 &amp; Skill</span>
              </button>
            ) : null}

            {activeRun?.runMode === 'auto' ? (
              <button
                type="button"
                className="wf-btn wf-btn-primary wf-btn-sm"
                disabled={topbarPrimaryCta.disabled}
                onClick={topbarPrimaryCta.onClick}
              >
                {topbarPrimaryCta.busy ? <span className="wf-spinner" /> : <AppIcon name={topbarPrimaryCta.icon} className="h-3.5 w-3.5" />}
                <span>{SIMPLE_CTA_LABEL[topbarPrimaryCta.label] ?? topbarPrimaryCta.label}</span>
              </button>
            ) : null}

            <WorkflowMoreMenu entries={moreMenuEntries} />
          </div>
        </header>
        {renderStepper(true)}

        {activeRun ? (
          <div className="wf-step-controls" data-testid="wf-control-strip">
            {activeStage !== 'video_gen' && <div className="wf-step-tools" role="group" aria-label="本步设置">
              <button
                ref={skillChipRef}
                type="button"
                className={`wf-ctrl-chip is-skill${openStageSkillPopover === activeStage ? ' is-open' : ''}`}
                data-testid="wf-control-skill"
                aria-haspopup="menu"
                aria-expanded={openStageSkillPopover === activeStage}
                title={`本步技巧（${WORKFLOW_STAGE_META[activeStage].label}）：${activeStageSkill?.name || '默认配方'}${activeStageSkill?.description ? ` — ${activeStageSkill.description}` : ''}`}
                onClick={() => {
                  stageSkillPopoverAnchorRef.current = skillChipRef.current
                  setOpenStageSkillPopover((cur) => (cur === activeStage ? null : activeStage))
                }}
              >
                <AppIcon name="sparkles" className="h-3.5 w-3.5 shrink-0 wf-ctrl-icon" />
                <span className="wf-ctrl-label">本步技巧</span>
                <strong className="wf-ctrl-val">{activeStageSkill?.name || '默认配方'}</strong>
                <AppIcon name="chevronDown" className="h-3 w-3 shrink-0 wf-ctrl-caret" />
              </button>

            {activeItem && (
              <StageSkillSource
                key={`${activeRun.id}:${activeStage}:${activeStageSkill?.id}`}
                stage={activeStage}
                source={activeSource}
                engine={nextEngine}
                lastRun={activeItem.stageStates[activeStage]}
                current={activeStageSkill}
                skills={stageSkillsByStage[activeStage]}
                manage={canManageSkills}
                notify={notify}
                onApply={async (mode, skill) => {
                  const seq = ++mutationSeqRef.current
                  const response = await apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}`, {
                    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(withExpectedRevision({ stageConfigPatch: {
                      stage: activeStage, stageParams: { skillSource: mode },
                      ...(skill ? { skillId: skill.id, skillSlug: skill.slug } : {}),
                    } }, activeItem)),
                  })
                  if (!response.ok) throw await readWorkflowMutationError(response, '本步执行方式保存失败')
                  const { run } = await response.json() as {run: BatchRunDTO}
                  if (skill) {
                    setSkillCacheById((prev) => ({ ...prev, [skill.id]: skill }))
                    void loadSkillsAndTemplates()
                  }
                  syncRunState(run, activeItem.id, { requestSeq: seq, preserveDirtyDraft: true })
                  setTrialState((prev) => prev?.stage === activeStage ? null : prev)
                  notify('已保存本步设置，未重新生成。', 'success')
                }}
              />
            )}
            {activeItem && nextEngine === 'package_agent' && activeStageSkill && (
              <PackageStageControl
                key={`${activeItem.id}:${activeStage}:${activeStageSkill.id}:${activeStageSkill.version}`}
                item={activeItem}
                skill={activeStageSkill}
                manual={manualStage}
                control={executionControl}
                onRun={async (stageParamsOverride) => {
                  await handleRunStage(activeStage, {
                    skillIdOverride: (stageParamsOverride as {packageAgentV2?:{autoRefine?:boolean}}).packageAgentV2?.autoRefine ? undefined : activeStageSkill.id,
                    forceRerun: Boolean(activeItem.stageOutputs[activeStage]),
                    stageParamsOverride,
                  })
                }}
              />
            )}
            <div className="wf-step-options">
              <button type="button" className="wf-ctrl-chip is-model-toggle" aria-expanded={modelSettingsOpen}
                aria-controls="wf-visual-settings" onClick={() => {
                  setOpenModelMenu(false)
                  setOpenModelPopover(null)
                  setModelSettingsOpen(v => !v)
                }}>
                <AppIcon name="settingsHexMinor" className="h-4 w-4" />画风与模型
                <AppIcon name="chevronDown" className="h-3 w-3 wf-ctrl-caret" />
              </button>
              {canManageSkills && activeItem && (
                <button type="button" className={`wf-ctrl-chip is-admin-tune${skillDockOpen ? ' is-open' : ''}`}
                  aria-pressed={skillDockOpen} title="打开提示词与试跑调优面板（管理员）"
                  onClick={() => setSkillDockOpen(v => !v)}>
                  <AppIcon name="sparklesAlt" className="h-3.5 w-3.5" />调优本步
                </button>
              )}
            </div>
            </div>}
            {executionControl && activeStageSkill && activeItem && <ExecutionBar item={activeItem} skill={activeStageSkill} control={executionControl} />}
            <div className="wf-control-strip" id="wf-visual-settings" role="group" aria-label="画风与模型"
              hidden={activeStage !== 'video_gen' && !modelSettingsOpen}>
            <button
              type="button"
              className={`wf-ctrl-chip is-style${activeVisualStyle.id ? ' is-set' : ''}`}
              data-testid="wf-control-style"
              title={activeVisualStyle.prompt ? `${activeVisualStyle.name}：${activeVisualStyle.prompt}` : '点击选择 20 套预设画风或自定义画风'}
              onClick={() => setVisualStylePickerTarget('active_run')}
            >
              {activeVisualStyle.thumbnailUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={activeVisualStyle.thumbnailUrl} alt="" className="wf-ctrl-style-thumb" />
              ) : (
                <AppIcon name="sparklesAlt" className="h-3.5 w-3.5 shrink-0 wf-ctrl-icon" />
              )}
              <span className="wf-ctrl-label">画风</span>
              <strong className="wf-ctrl-val">{activeVisualStyle.name || '跟随原片'}</strong>
              <AppIcon name="chevronDown" className="h-3 w-3 shrink-0 wf-ctrl-caret" />
            </button>
            {/* 3. 理解 / 文本 */}
            <button
              ref={moreModelsChipRef}
              type="button"
              className={`wf-ctrl-chip is-understand${openModelMenu || openModelPopover === 'text' || openModelPopover === 'video_understanding' ? ' is-open' : ''}`}
              data-testid="wf-control-more-models"
              aria-haspopup="menu"
              aria-expanded={openModelMenu}
              title={`视频理解：${videoUnderstandingLabel}\n文本推理：${textModelLabel}`}
              onClick={() => {
                if (openModelPopover === 'text' || openModelPopover === 'video_understanding') {
                  setOpenModelPopover(null)
                  return
                }
                setOpenModelPopover(null)
                modelPopoverAnchorRef.current = moreModelsChipRef.current
                setOpenModelMenu((v) => !v)
              }}
            >
              <AppIcon name="brain" className="h-3.5 w-3.5 shrink-0 wf-ctrl-icon" />
              <span className="wf-ctrl-label">
                {activeStage === 'script_analysis' && !(
                  activeItem?.inputPayload.sourceType === 'pasted_script'
                  || (activeItem?.inputPayload.skipVideoAnalysis && !activeItem?.inputPayload.sourceVideoStorageKey && !activeItem?.inputPayload.sourceVideoMaterialId)
                )
                  ? '视频理解'
                  : '文本推理'}
              </span>
              <strong className="wf-ctrl-val">
                {activeStage === 'script_analysis' && !(
                  activeItem?.inputPayload.sourceType === 'pasted_script'
                  || (activeItem?.inputPayload.skipVideoAnalysis && !activeItem?.inputPayload.sourceVideoStorageKey && !activeItem?.inputPayload.sourceVideoMaterialId)
                )
                  ? videoUnderstandingLabel
                  : textModelLabel}
              </strong>
              <AppIcon name="chevronDown" className="h-3 w-3 shrink-0 wf-ctrl-caret" />
            </button>

            {/* 4. 图片 */}
            <button
              ref={imageChipRef}
              type="button"
              className={`wf-ctrl-chip is-image${openModelPopover === 'image' ? ' is-open' : ''}`}
              data-testid="wf-control-image"
              aria-haspopup="dialog"
              aria-expanded={openModelPopover === 'image'}
              title={hideImageResolutionInChip
                ? `图片模型：${imageModelLabel} · ${modelConfig.imageAspectRatio === 'auto' ? '智能默认' : modelConfig.imageAspectRatio}`
                : `图片模型：${imageModelLabel} · ${modelConfig.imageAspectRatio === 'auto' ? '智能默认' : modelConfig.imageAspectRatio} · ${modelConfig.imageResolution === 'auto' ? '智能' : modelConfig.imageResolution}`}
              onClick={() => {
                setOpenModelMenu(false)
                modelPopoverAnchorRef.current = imageChipRef.current
                setOpenModelPopover((cur) => (cur === 'image' ? null : 'image'))
              }}
            >
              <AppIcon name="image" className="h-3.5 w-3.5 shrink-0 wf-ctrl-icon" />
              <span className="wf-ctrl-label">图片</span>
              <strong className="wf-ctrl-val wf-num">
                {hideImageResolutionInChip
                  ? `${compactImageModelLabel} · ${modelConfig.imageAspectRatio === 'auto' ? '智能' : modelConfig.imageAspectRatio}`
                  : `${compactImageModelLabel} · ${modelConfig.imageAspectRatio === 'auto' ? '智能' : modelConfig.imageAspectRatio} · ${modelConfig.imageResolution === 'auto' ? '智能' : modelConfig.imageResolution}`}
              </strong>
              <AppIcon name="chevronDown" className="h-3 w-3 shrink-0 wf-ctrl-caret" />
            </button>

            {/* 5. 视频 */}
            <button
              ref={videoChipRef}
              type="button"
              className={`wf-ctrl-chip is-video${openModelPopover === 'video' ? ' is-open' : ''}`}
              data-testid="wf-control-video"
              aria-haspopup="dialog"
              aria-expanded={openModelPopover === 'video'}
              title={`视频模型：${videoModelLabel} · ${modelConfig.videoAspectRatio} · ${String(modelConfig.videoResolution).toUpperCase()}`}
              onClick={() => {
                setOpenModelMenu(false)
                modelPopoverAnchorRef.current = videoChipRef.current
                setOpenModelPopover((cur) => (cur === 'video' ? null : 'video'))
              }}
            >
              <AppIcon name="video" className="h-3.5 w-3.5 shrink-0 wf-ctrl-icon" />
              <span className="wf-ctrl-label">视频</span>
              <strong className="wf-ctrl-val wf-num">
                {compactVideoModelLabel} · {modelConfig.videoAspectRatio} · {String(modelConfig.videoResolution).toUpperCase()}
              </strong>
              <AppIcon name="chevronDown" className="h-3 w-3 shrink-0 wf-ctrl-caret" />
            </button>

            </div>
          </div>
        ) : null}

        {/* Main Adaptive Workspace Grid */}
        <div className="wf-body">
          {loadingInitial ? (
            <div className="wf-workbench" aria-busy="true" />
          ) : projectLoadError ? (
            <div className="wf-workbench">
              <div className="wf-empty" style={{ flex: 1 }} role="alert" data-testid="wf-project-unavailable">
                <span className="wf-empty-icon">
                  <AppIcon name="alert" className="h-6 w-6" />
                </span>
                <div className="wf-empty-title">无法打开此视频工作流作品</div>
                <div className="wf-empty-desc">{projectLoadError}</div>
                <div className="wf-empty-actions">
                  <Link href={{ pathname: '/projects' }} className="wf-btn wf-btn-primary">
                    <AppIcon name="chevronLeft" className="h-4 w-4" />返回我的项目
                  </Link>
                  <button
                    type="button"
                    className="wf-btn"
                    onClick={() => void loadAll()}
                  >
                    <AppIcon name="refresh" className="h-4 w-4" />重新加载
                  </button>
                </div>
              </div>
            </div>
          ) : !activeRun ? (
            <div className="wf-workbench">
              <div className="wf-empty wf-empty-hero" style={{ flex: 1 }} data-testid="wf-empty-hero">
                <div className="wf-empty-title">{SOURCE_COPY.heroTitle}</div>
                <div className="wf-empty-source">
                  <SkillSourcePicker value={newSkillSource} change={setNewSkillSource} />
                  <WorkflowSourceInput
                    size="hero"
                    mode={newSourceMode}
                    video={sourceVideoView(newRunVideo)}
                    script={newRunPastedScript}
                    uploading={newRunUploading || creatingRun}
                    uploadProgress={newRunUploading ? newRunUploadProgress : null}
                    uploadingFileName={newRunUploading ? newRunUploadingFileName : null}
                    error={newRunSourceError}
                    onModeChange={setNewSourceMode}
                    onPickFile={(file) => void handlePickNewRunFile(file, { startNow: true })}
                    onClearVideo={() => setNewRunVideo(null)}
                    onCancelUpload={newRunUploading ? handleCancelNewRunUpload : undefined}
                    onScriptChange={setNewRunPastedScript}
                    skipScriptRewrite={newRunSkipScriptRewrite}
                    onSkipScriptRewriteChange={setNewRunSkipScriptRewrite}
                  />
                  {(newSourceMode === 'script' && newRunPastedScript.trim()) || (newSourceMode === 'video' && newRunVideo && !newRunUploading) ? (
                    <button
                      type="button"
                      className="wf-btn wf-btn-primary"
                      data-testid="wf-empty-use-script"
                      disabled={creatingRun}
                      onClick={() => {
                        if (projectId) void handleCreateRun()
                        else setShowCreateRunModal(true)
                      }}
                    >
                      {creatingRun ? <span className="wf-spinner" /> : null}
                      <span>{newSourceMode === 'script' ? '用这段剧本' : '开始'}</span>
                    </button>
                  ) : null}
                </div>
                <div className="wf-empty-verbs" aria-label="5 个步骤">
                  {WORKFLOW_STAGES.map((stage) => STAGE_VERB[stage]).join(' → ')}
                </div>
                <div className="wf-empty-links">
                  {projectId ? (
                    <>
                      <Link href={returnToProjectHref} className="wf-btn wf-btn-ghost wf-btn-sm">
                        <AppIcon name="chevronLeft" className="h-3.5 w-3.5" />
                        {parentWorkName ? `返回「${parentWorkName}」` : '返回我的项目'}
                      </Link>
                      {canDeleteProject ? (
                        <button
                          type="button"
                          className="wf-btn wf-btn-ghost wf-btn-sm is-danger"
                          disabled={deletingProject}
                          onClick={() => void handleDeleteProject()}
                        >
                          <AppIcon name="trash" className="h-3.5 w-3.5" />删除此作品
                        </button>
                      ) : null}
                    </>
                  ) : (
                    <Link href={{ pathname: '/projects' }} className="wf-btn wf-btn-ghost wf-btn-sm">
                      <AppIcon name="folder" className="h-3.5 w-3.5" />前往我的项目
                    </Link>
                  )}
                  {canManageSkills ? (
                    <button
                      type="button"
                      className="wf-btn wf-btn-ghost wf-btn-sm wf-admin-studio-btn"
                      data-testid="wf-empty-admin-studio"
                      onClick={() => openSkillStudio(activeStage === 'video_gen' ? undefined : activeStageSkill?.id)}
                    >
                      <AppIcon name="sparkles" className="h-3.5 w-3.5" />系统提示词 &amp; Skill 工作室
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Adaptive Left Video Rail (Auto-hidden when items.length <= 1) */}
              <aside
                className={`wf-video-rail${showVideoRail ? '' : ' is-hidden'}`}
                aria-label="视频列表"
              >
                <div className="wf-rail-head">
                  <span>视频列表</span>
                  <span className="wf-rail-count wf-num">{items.filter(item => item.status === 'completed').length} / {items.length} 完成</span>
                </div>

                <div className="wf-rail-list">
                  {items.map((item) => {
                    const isSelected = activeItem?.id === item.id
                    const cover = resolveItemCoverThumb(item)
                    return (
                      <div
                        key={item.id}
                        role="button"
                        tabIndex={0}
                        className={`wf-rail-item${isSelected ? ' is-active' : ''}`}
                        onClick={() => { void switchSelectedItem(item).catch(() => {}) }}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            void switchSelectedItem(item).catch(() => {})
                          } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                            const rows = Array.from(
                              e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('.wf-rail-item') ?? [],
                            )
                            const next = rows[rows.indexOf(e.currentTarget) + (e.key === 'ArrowDown' ? 1 : -1)]
                            if (next) {
                              e.preventDefault()
                              next.focus()
                            }
                          }
                        }}
                      >
                        <div className="wf-rail-thumb">
                          {cover ? (
                            <MediaImage src={cover} alt={item.title} className="w-full h-full object-cover" />
                          ) : (
                            <AppIcon
                              name={item.inputPayload.skipVideoAnalysis ? 'fileText' : 'video'}
                              className="h-4 w-4"
                            />
                          )}
                        </div>
                        <div className="wf-rail-meta">
                          <div className="wf-rail-title" title={item.title}>{item.title}</div>
                          <small style={{color:'var(--workspace-muted)', fontSize:11}}>{item.currentStage && `${STAGE_VERB[item.currentStage]} · `}{item.status === 'queued' ? '待执行' : STAGE_STATUS_LABELS[item.status]}</small>
                          <div className="wf-rail-dots" aria-label="5 步进度">
                            {WORKFLOW_STAGES.map((st) => (
                              <span
                                key={st}
                                data-stage={st}
                                className={`wf-rail-dot ${stageStatusClass(item.stageStates?.[st])}`}
                                title={stageStatusTooltip(st, item.stageStates?.[st])}
                              />
                            ))}
                          </div>
                        </div>
                        {items.length > 1 ? (
                          <button
                            type="button"
                            className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-xs is-danger wf-reveal shrink-0"
                            aria-label={`移除 ${item.title}`}
                            title="移除此条目"
                            onClick={(e) => {
                              e.stopPropagation()
                              void handleDeleteItem(item)
                            }}
                          >
                            <AppIcon name="trash" className="h-3 w-3" />
                          </button>
                        ) : null}
                      </div>
                    )
                  })}
                  <button
                    type="button"
                    className="wf-add-row wf-rail-add"
                    title="再加一条参考视频或剧本"
                    onClick={() => setShowAddItemModal(true)}
                  >
                    <AppIcon name="plus" className="h-3.5 w-3.5" />追加视频 / 剧本
                  </button>
                </div>
              </aside>

              {/* Center Stage Workbench (Redundant workbench header removed — active ribbon node displays stage context) */}
              <section className="wf-workbench" data-stage={activeStage}>
                <div className="wf-workbench-scroll" ref={alignWorkbench}>
                  <div className="wf-workbench-inner">
                    {qcPanel && !stage4HandlesQcBanner ? (
                      <div className={`wf-qc-banner is-${qcPanel.level}`} role={qcPanel.level === 'failed' ? 'alert' : 'status'}>
                        <div className="wf-stale-banner-main">
                          <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4" />
                          <span>
                            {activeStageState.qcStatus === 'failed'
                              ? '质量检查未通过，已保留上一版内容；请查看以下违规项后重试或手工修改。'
                              : `质量检查：${qcPanel.level === 'failed' ? '未通过' : '警告'}`}
                          </span>
                        </div>
                        {qcPanel.visibleViolations.length > 0 ? (
                          <ul className="wf-qc-violation-list">
                            {qcPanel.visibleViolations.map((violation, index) => (
                              <li key={`${violation.path}:${violation.rule}:${index}`} className="wf-qc-violation-item">
                                <span className="wf-qc-rule">{violation.rule}</span>
                                <button type="button" className="wf-qc-path wf-qc-path-link" onClick={() => handleLocateQcPath(violation.path)}>
                                  {violation.path}
                                </button>
                                <span className="wf-qc-msg">{violation.message}</span>
                              </li>
                            ))}
                            {qcPanel.hiddenCount > 0 ? <li className="wf-qc-violation-item is-more">另有 {qcPanel.hiddenCount} 条</li> : null}
                          </ul>
                        ) : null}
                      </div>
                    ) : null}
                    {activeStageState.qcStatus === 'failed' && !qcPanel ? (
                      <div className="wf-stale-banner" role="alert">
                        <div className="wf-stale-banner-main">
                          <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4" />
                          <span>
                            {activeStageState.error && activeStageState.error !== '质量检查失败'
                              ? `质量检查未通过：${activeStageState.error}`
                              : '质量检查未通过，已保留上一版内容；请重试或手工修改。'}
                          </span>
                        </div>
                        <span className="wf-badge is-danger">质检未通过</span>
                      </div>
                    ) : null}
                    {autoWaitingReviewMessage ? (
                      <div className="wf-stale-banner" role="status">
                        <div className="wf-stale-banner-main">
                          <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4" />
                          <span>{autoWaitingReviewMessage}</span>
                        </div>
                      </div>
                    ) : null}
                    {/* A/B Trial Comparison Bar (when Admin ran a Skill Trial on active stage) */}
                    {activeTrialForStage ? (
                      <div className="wf-ab-bar" role="region" aria-label="Skill 试跑 A/B 对比">
                        <div className="wf-ab-left">
                          {!isActiveTrialDryRun ? (
                            <div className="wf-ab-seg">
                              <button
                                type="button"
                                className={`wf-ab-seg-btn${trialViewMode === 'original' ? ' is-active' : ''}`}
                                onClick={() => setTrialViewMode('original')}
                              >
                                原产出
                              </button>
                              <button
                                type="button"
                                className={`wf-ab-seg-btn${trialViewMode === 'trial' ? ' is-active' : ''}`}
                                onClick={() => setTrialViewMode('trial')}
                              >
                                试跑产出
                              </button>
                            </div>
                          ) : null}
                          <div className="wf-ab-meta">
                            <span className="wf-badge is-accent">
                              {isActiveTrialDryRun ? '演练试跑（未消耗额度）' : '锁上游 A/B 对比'}
                            </span>
                            <span>
                              {activeTrialForStage.proposal?.changeSummary?.[0]
                                || (isActiveTrialDryRun
                                  ? '演练试跑已完成（仅校验提示词，未触发视频渲染）'
                                  : '正在对比优化后的 Skill 试跑产出（未覆盖正式稿）')}
                            </span>
                          </div>
                        </div>
                        <div className="wf-ab-actions">
                          <button
                            type="button"
                            className="wf-btn wf-btn-primary wf-btn-xs"
                            disabled={adoptingTrial}
                            onClick={() => void handleAdoptTrialFromAbBar()}
                          >
                            {adoptingTrial ? <span className="wf-spinner" /> : <AppIcon name="check" className="h-3 w-3" />}
                            <span>{adoptingTrial ? '保存中…' : isActiveTrialDryRun ? '发布新版本' : '采用并保存此试跑'}</span>
                          </button>
                          <button
                            type="button"
                            className="wf-btn wf-btn-ghost wf-btn-xs"
                            disabled={adoptingTrial}
                            onClick={() => {
                              setTrialState(null)
                              setTrialViewMode('original')
                            }}
                          >
                            放弃试跑
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {/* Stale Downstream / Skill Update Banner */}
                    {staleBannerModel ? (
                      <div className="wf-stale-banner" role="alert">
                        <div className="wf-stale-banner-main">
                          <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4" />
                          <span>
                            <strong>{staleBannerModel.headline}</strong>
                            {staleBannerModel.detail}
                          </span>
                        </div>
                        <div className="wf-stale-banner-actions">
                          <button
                            type="button"
                            className="wf-btn wf-btn-warning wf-btn-xs"
                            disabled={runningStage || savingDraft}
                            onClick={() => {
                              if (!activeItem) return
                              if (staleBannerModel.mode === 's4_skill_to_prompts' || staleBannerModel.mode === 's4_skill_updated') {
                                const blockReason = getStageRunBlockReason(activeItem, 'storyboard')
                                if (blockReason) {
                                  notify(blockReason, 'error')
                                  return
                                }
                                void (async () => {
                                  if (staleBannerModel.targetSkillId && activeRun) {
                                    await handleSwitchStageSkill('storyboard', staleBannerModel.targetSkillId, false, { silent: true })
                                  }
                                  if (activeStage !== 'storyboard') {
                                    await switchActiveStage('storyboard')
                                  }
                                  await handleRunStage('storyboard', {
                                    ...(staleBannerModel.targetSkillId ? { skillIdOverride: staleBannerModel.targetSkillId } : {}),
                                    forceRerun: true,
                                  })
                                })().catch(() => {})
                                return
                              }
                              if (staleBannerModel.mode === 's5_sync_prompts') {
                                void (async () => {
                                  const ok = await reviewStageInternal('video_gen', 'save_draft', null, {
                                    silent: true,
                                    clearStale: true,
                                    syncFromStoryboard: true,
                                  })
                                  if (ok) {
                                    setDismissedStaleKeys((prev) => new Set(prev).add(staleBannerModel.dismissKey))
                                    notify('已同步最新 S4 分镜提示词，已有视频已保留', 'success')
                                  }
                                })().catch(() => {})
                                return
                              }
                              const blockReason = getStageRunBlockReason(activeItem, activeStage)
                              if (blockReason) {
                                notify(blockReason, 'error')
                                return
                              }
                              void handleRunStage(activeStage, {
                                ...(staleBannerModel.targetSkillId ? { skillIdOverride: staleBannerModel.targetSkillId } : {}),
                                forceRerun: true,
                              }).catch(() => {})
                            }}
                          >
                            {staleBannerModel.primaryLabel}
                          </button>
                          {staleBannerModel.secondaryLabel ? (
                            <button
                              type="button"
                              className="wf-btn wf-btn-ghost wf-btn-xs"
                              disabled={runningStage || savingDraft}
                              onClick={() => {
                                if (!activeItem) return
                                if (staleBannerModel.showSyncButton) {
                                  void (async () => {
                                    const ok = await reviewStageInternal('video_gen', 'save_draft', null, {
                                      silent: true,
                                      clearStale: true,
                                      syncFromStoryboard: true,
                                    })
                                    if (ok) {
                                      notify('已同步现有分镜提示词，已有视频已保留', 'success')
                                    }
                                  })().catch(() => {})
                                  return
                                }
                                void switchActiveStage('storyboard').catch(() => {})
                              }}
                            >
                              {staleBannerModel.secondaryLabel}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="wf-btn wf-btn-ghost wf-btn-xs"
                            disabled={savingDraft}
                            onClick={() => {
                              setDismissedStaleKeys((prev) => new Set(prev).add(staleBannerModel.dismissKey))
                              if (staleBannerModel.mode === 's5_sync_prompts' || staleBannerModel.mode === 'stage_stale_rerun') {
                                const existing = getStageDraft(activeStage) || activeItem?.stageOutputs?.[activeStage]
                                if (existing) {
                                  void handleReviewStage(activeStage, 'save_draft', existing, {
                                    silent: true,
                                    clearStale: true,
                                  }).catch(() => {})
                                }
                              }
                            }}
                          >
                            {staleBannerModel.dismissLabel}
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {/* Active Stage Workbench View */}
                    {!activeItem ? (
                      <div className="wf-card">
                        <div className="wf-empty">
                          <div className="wf-empty-title">当前批次还没有视频条目</div>
                          <div className="wf-empty-actions">
                            <button
                              type="button"
                              className="wf-btn wf-btn-primary"
                              onClick={() => setShowAddItemModal(true)}
                            >
                              <AppIcon name="plus" className="h-4 w-4" />加一条
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : activeStage === 'script_analysis' ? (
                      <WithElapsedSeconds active={isStageLlmRunning('script_analysis')}>
                        {(elapsed) => (
                          <Stage1ScriptAnalysisView
                            projectId={projectId || activeRun.projectId}
                            item={activeItem}
                            artifact={
                              (isViewingTrial
                                ? activeTrialForStage?.trialOutput
                                : activeItem.stageOutputs.script_analysis) as OriginalScriptArtifact | null
                            }
                            isTrialView={isViewingTrial}
                            stageState={activeItem.stageStates.script_analysis}
                            stageParams={activeRun.templateSnapshot?.stageParams?.script_analysis}
                            videoUnderstandingModel={modelConfig.videoUnderstandingModel}
                            videoUnderstandingModels={genConfig.videoUnderstandingModels}
                            onChangeVideoUnderstandingModel={(next) => handleApplyModelConfig({ videoUnderstandingModel: next })}
                            runMode={activeRun.runMode}
                            running={isStageLlmRunning('script_analysis')}
                            elapsedSeconds={elapsed}
                            expectedSeconds={stageExpectedSeconds.script_analysis}
                            cost={buildStageCost('script_analysis')}
                            saving={savingDraft}
                            draftSyncNonce={draftSyncNonce}
                            canManageSkills={canManageSkills}
                            onRunStage={(opts) => handleRunStage('script_analysis', opts)}
                            onFlushBeforeRun={flushDirtyDraftBeforeSwitch}
                            regenSignal={regenSignal}
                            simpleMode={false}
                            onPastedScriptChange={handlePastedScriptChange}
                            onSaveDraft={(edited) => handleReviewStage('script_analysis', 'save_draft', edited)}
                            onApproveAndNext={(edited) => handleReviewStage('script_analysis', 'approve', edited)}
                            onSkipRewriteAndNext={(edited) => handleReviewStage('script_analysis', 'approve', edited, { skipScriptRewrite: true })}
                            onRegisterGetDraft={registerS1DraftGetter}
                            onDirtyChange={handleActiveStageDirtyChange}
                            onQuoteSnippet={canManageSkills ? handleQuoteSnippet : undefined}
                            onNotify={notify}
                          />
                        )}
                      </WithElapsedSeconds>
                    ) : activeStage === 'script_rewrite' ? (
                      <WithElapsedSeconds active={isStageLlmRunning('script_rewrite')}>
                        {(elapsed) => (
                          <Stage2ScriptRewriteView
                            canReviewSaved={nextEngine === 'package_agent' && !!activeStageSkill && activeItem.stageOutputs.packageReports?.script_rewrite?.skillId === activeStageSkill.id && activeItem.stageOutputs.packageReports.script_rewrite.version === activeStageSkill.version}
                            item={activeItem}
                            originalArtifact={activeItem.stageOutputs.script_analysis || null}
                            artifact={
                              (isViewingTrial
                                ? activeTrialForStage?.trialOutput
                                : activeItem.stageOutputs.script_rewrite) as RewrittenScriptArtifact | null
                            }
                            isTrialView={isViewingTrial}
                            stageState={activeItem.stageStates.script_rewrite}
                            stageParams={activeRun.templateSnapshot?.stageParams?.script_rewrite}
                            running={isStageLlmRunning('script_rewrite')}
                            elapsedSeconds={elapsed}
                            expectedSeconds={stageExpectedSeconds.script_rewrite}
                            cost={buildStageCost('script_rewrite')}
                            saving={savingDraft}
                            draftSyncNonce={draftSyncNonce}
                            canManageSkills={canManageSkills}
                            onRunStage={(paramsOverride, forceRerun) => handleRunStage('script_rewrite', {
                              stageParamsOverride: paramsOverride,
                              forceRerun,
                            })}
                            onSaveDraft={(edited) => handleReviewStage('script_rewrite', 'save_draft', edited)}
                            onFlushBeforeRun={flushDirtyDraftBeforeSwitch}
                            regenSignal={regenSignal}
                            simpleMode={false}
                            onApproveAndNext={(edited, options) => reviewStageInternal('script_rewrite', 'approve', edited, options)}
                            onRegisterGetDraft={registerS2DraftGetter}
                            onRegisterGetParams={registerS2ParamsGetter}
                            onDirtyChange={handleActiveStageDirtyChange}
                            onQuoteSnippet={canManageSkills ? handleQuoteSnippet : undefined}
                            onSeedSkillFeedback={canManageSkills ? handleSeedSkillFeedback : undefined}
                            onJumpToStage1={() => { void switchActiveStage('script_analysis').catch(() => {}) }}
                            onSkipStage={() => handleReviewStage('script_rewrite', 'skip', null)}
                            onJumpToStage3={() => { void switchActiveStage('asset_extraction').catch(() => {}) }}
                            onNotify={notify}
                          />
                        )}
                      </WithElapsedSeconds>
                    ) : activeStage === 'asset_extraction' ? (
                      <WithElapsedSeconds active={isStageLlmRunning('asset_extraction')}>
                        {(elapsed) => (
                          <Stage3AssetsLookbookView
                            projectId={activeRun.projectId || projectId}
                            item={activeItem}
                            artifact={
                              (isViewingTrial
                                ? activeTrialForStage?.trialOutput
                                : activeItem.stageOutputs.asset_extraction) as AssetsArtifact | null
                            }
                            hasUpstreamScript={Boolean(
                              activeItem.stageOutputs.script_rewrite
                              || activeItem.stageOutputs.script_analysis
                              || activeItem.inputPayload.pastedScript,
                            )}
                            isTrialView={isViewingTrial}
                            stageState={activeItem.stageStates.asset_extraction}
                            stageParams={activeRun.templateSnapshot?.stageParams?.asset_extraction}
                            running={isStageLlmRunning('asset_extraction')}
                            elapsedSeconds={elapsed}
                            expectedSeconds={stageExpectedSeconds.asset_extraction}
                            rollbackTaskIds={runCost?.rollbackTaskIds}
                            cost={buildStageCost('asset_extraction')}
                            generatingAssets={generatingAssets}
                            saving={savingDraft}
                            draftSyncNonce={draftSyncNonce}
                            canManageSkills={canManageSkills}
                            onRunExtract={(paramsOverride, forceRerun) => handleRunStage('asset_extraction', {
                              stageParamsOverride: paramsOverride,
                              forceRerun,
                            })}
                            onGenerateAssets={handleGenerateAssets}
                            onRemoveImageLess={handleRemoveImageLess}
                            onGenerateReverseAngle={handleGenerateReverseAngleAsset}
                            onUploadAssetImage={handleUploadAssetImage}
                            onFlushBeforeRun={flushDirtyDraftBeforeSwitch}
                            imageAspectRatioOptions={(() => {
                              const imgKey = activeRun.modelConfig?.imageModelKey
                              const imgModel = imgKey ? genConfig.imageModels.find((m) => m.modelKey === imgKey) ?? { modelKey: imgKey } : undefined
                              return resolveImageAspectRatioOptions(imgModel).filter((r): r is Exclude<import('@/lib/batch-workflow/types').VideoAspectRatio, 'adaptive'> => r !== '3:2' && r !== '2:3')
                            })()}
                            onBindAssetMaterial={handleBindAssetMaterial}
                            onSaveDraft={(edited) => handleReviewStage('asset_extraction', 'save_draft', edited)}
                            onApproveAndNext={(edited) => handleReviewStage('asset_extraction', 'approve', edited)}
                            onRegisterGetDraft={registerS3DraftGetter}
                            onDirtyChange={handleActiveStageDirtyChange}
                            onQuoteSnippet={canManageSkills ? handleQuoteSnippet : undefined}
                            onNotify={notify}
                            simpleMode={false}
                          />
                        )}
                      </WithElapsedSeconds>
                    ) : activeStage === 'storyboard' ? (
                      <WithElapsedSeconds active={isStageLlmRunning('storyboard')}>
                        {(elapsed) => (
                          <Stage4StoryboardView
                            pacingControl={async body => {
                              if (activeRevisionItemRef.current?.revision !== activeItem.revision || activeItemIdRef.current !== activeItem.id || activeStageDirtyRef.current) throw Error('请先保存当前分镜，再分析或合并。')
                              const response=await apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}/items/${encodeURIComponent(activeItem.id)}/pacing`,{
                                method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(withExpectedRevision(body,activeItem)),
                              })
                              if(!response.ok) throw await readWorkflowMutationError(response,'时长分析或合并失败','generic')
                              const result=await response.json()
                              if(result.run) syncRunState(result.run,activeItem.id,{preserveDirtyDraft:true})
                              return result
                            }}
                            refinement={activeStageSkill && nextEngine === 'package_agent' && supportsRefinement(activeStageSkill) ? {
                              skill:activeStageSkill,
                              submit:async override => {
                                if (activeRevisionItemRef.current?.revision !== activeItem.revision || activeItemIdRef.current !== activeItem.id || activeStageDirtyRef.current) throw Error('请先核对并保存当前分镜。')
                                const response = await apiFetch(`/api/batch-workflow/runs/${encodeURIComponent(activeRun.id)}/items/${encodeURIComponent(activeItem.id)}/step`, {
                                  method:'POST',headers:{'Content-Type':'application/json'},
                                  body:JSON.stringify(withExpectedRevision({stage:'storyboard',stageParamsOverride:override,...(override.packageAgentV2 ? {forceRerun:true} : {})},activeItem)),
                                })
                                if (!response.ok) throw await readWorkflowMutationError(response,'精细化操作失败','generic')
                                const result = await response.json()
                                if (result.run) syncRunState(result.run,activeItem.id,{preserveDirtyDraft:true})
                              },
                            } : undefined}
                            item={activeItem}
                            assetsArtifact={activeItem.stageOutputs.asset_extraction || null}
                            hasUpstreamScript={Boolean(
                              activeItem.stageOutputs.script_rewrite
                              || activeItem.stageOutputs.script_analysis
                              || activeItem.inputPayload.pastedScript,
                            )}
                            artifact={
                              (isViewingTrial
                                ? activeTrialForStage?.trialOutput
                                : activeItem.stageOutputs.storyboard) as StoryboardArtifact | null
                            }
                            modelConfig={modelConfig}
                            videoModels={genConfig.videoModels}
                            modelDisplayNames={mergedModelDisplayNames}
                            videoCapabilities={videoCapabilities}
                            isTrialView={isViewingTrial}
                            stageState={activeItem.stageStates.storyboard}
                            stageParams={activeRun.templateSnapshot?.stageParams?.storyboard}
                            running={isStageLlmRunning('storyboard')}
                            elapsedSeconds={elapsed}
                            expectedSeconds={stageExpectedSeconds.storyboard}
                            cost={buildStageCost('storyboard')}
                            saving={savingDraft}
                            draftSyncNonce={draftSyncNonce}
                            canManageSkills={canManageSkills}
                            onRunStage={(paramsOverride, forceRerun) => handleRunStage('storyboard', {
                              stageParamsOverride: paramsOverride,
                              forceRerun,
                            })}
                            onUpdateModelConfig={handleApplyModelConfig}
                            onUpdateStageParams={(patch) => handleUpdateStageParams('storyboard', patch)}
                            onFlushBeforeRun={flushDirtyDraftBeforeSwitch}
                            regenSignal={regenSignal}
                            simpleMode={false}
                            hasBottomActionBar={Boolean(actionBarState)}
                            onSaveDraft={(edited) => handleReviewStage('storyboard', 'save_draft', edited)}
                            onApproveAndNext={(edited) => reviewStageInternal('storyboard', 'approve', edited)}
                            onRegisterGetDraft={registerS4DraftGetter}
                            onDirtyChange={handleActiveStageDirtyChange}
                            onQuoteSnippet={canManageSkills ? handleQuoteSnippet : undefined}
                            onNotify={notify}
                            onJumpToAssets={handleJumpToAssetsAndGenerate}
                          />
                        )}
                      </WithElapsedSeconds>
                    ) : (
                      <Stage5ScreeningRoomView
                        key={activeItem.id}
                        item={activeItem}
                        assetsArtifact={activeItem.stageOutputs.asset_extraction || null}
                        storyboardArtifact={activeItem.stageOutputs.storyboard || null}
                        artifact={activeItem.stageOutputs.video_gen || null}
                        stageState={activeItem.stageStates.video_gen}
                        running={runningStageKey === 'video_gen'}
                        submittingShotIds={activeItemSubmittingVideoShotIds}
                        materializing={materializingCanvas}
                        cost={buildStageCost('video_gen')}
                        taskCosts={runCost?.taskCosts}
                        expectedTakeSeconds={takeExpectedSeconds}
                        onGenerateVideos={handleGenerateVideos}
                        onUpdateShotDuration={handleUpdateS5ShotDuration}
                        onExtractVoiceClip={handleExtractVoiceClip}
                        onPreviewVoiceLibrary={previewVoiceLibrary}
                        onBindVoiceClip={handleBindAssetMaterial}
                        onSelectTake={handleSelectShotTake}
                        onAcceptHistory={handleAcceptHistory}
                        onMaterializeCanvas={handleMaterializeCanvas}
                        onJumpToStoryboard={() => { void switchActiveStage('storyboard').catch(() => {}) }}
                        onJumpToAssets={handleJumpToAssetsAndGenerate}
                        onNotify={notify}
                        videoCapabilities={videoCapabilities}
                        videoModels={genConfig.videoModels}
                        modelDisplayNames={mergedModelDisplayNames}
                        modelConfig={modelConfig}
                        savingModelConfig={savingModelConfig}
                        onUpdateModelConfig={handleApplyModelConfig}
                        simpleMode={false}
                      />
                    )}
                  </div>
                </div>
                {actionBarState ? (
                  <WorkflowActionBar
                    state={actionBarState}
                    stage={activeStage}
                    busy={actionBarBusy}
                    onPrimary={handleActionBarPrimary}
                    onSecondary={handleActionBarSecondary}
                  />
                ) : null}
              </section>

              {/* Click-away scrim for slide-over Skill Dock on <= 1480px laptops */}
              {canManageSkills && activeItem && activeStage !== 'video_gen' && skillDockOpen ? (
                <div
                  className="wf-dock-scrim"
                  aria-hidden="true"
                  onClick={() => setSkillDockOpen(false)}
                />
              ) : null}

              {/* ADMIN-ONLY Right Collapsible Skill Refinement Dock */}
              {canManageSkills && activeItem && activeStage !== 'video_gen' ? (
                <SkillRefinementDock
                  open={skillDockOpen}
                  stage={activeStage}
                  currentSkill={activeStageSkill}
                  allStageSkills={stageSkillsByStage[activeStage]}
                  runId={activeRun.id}
                  itemId={activeItem.id}
                  itemRevision={expectedRevisionFor(activeRevisionItemRef.current || activeItem)}
                  stageOutput={stageOutputForDock}
                  qcReport={stageQcReport}
                  onLocateQcPath={handleLocateQcPath}
                  quotedSnippet={quotedSnippet}
                  onClearQuotedSnippet={() => setQuotedSnippet(null)}
                  trialShotOptions={realTrialShotOptions}
                  onRealTrial={handleRealShotTrial}
                  onOpenStudio={(id) => openSkillStudio(id)}
                  trialActive={Boolean(activeTrialForStage)}
                  onClose={() => setSkillDockOpen(false)}
                onTrialResult={(result) => {
                    if (!activeStageSkill) {
                      notify('当前没有可绑定的 Skill，无法保存试跑结果。', 'error')
                      return
                    }
                    const isDryRun = Boolean(
                      result.trialOutput
                      && typeof result.trialOutput === 'object'
                      && (result.trialOutput as Record<string, unknown>).dryRun === true,
                    )
                    setTrialState({
                      stage: activeStage,
                      itemId: activeItem.id,
                      skillId: activeStageSkill.id,
                      skillVersion: activeStageSkill.version,
                      trialOutput: result.trialOutput,
                      proposal: result.proposal,
                      draftPatch: result.draftPatch,
                    })
                    setTrialViewMode(isDryRun ? 'original' : 'trial')
                    notify(
                      isDryRun
                        ? '演练试跑已完成，可在上方点击「发布新版本」保存 Skill 配方'
                        : 'Skill 试跑已完成，可在上方切换「原产出 ⇄ 试跑产出」对比效果',
                      'success',
                    )
                  }}
                  onDiscardTrial={() => {
                    setTrialState(null)
                    setTrialViewMode('original')
                  }}
                  onSkillSaved={handleSkillSavedFromDock}
                  onSwitchSkill={(skillId, rerunNow, skillDto) => handleSwitchStageSkill(activeStage, skillId, rerunNow, { skillDto })}
                  onNotify={notify}
                />
              ) : null}
            </>
          )}
        </div>
      </div>

      {/* Zoom-Safe Run Switcher Popover */}
      {openRunSwitcher ? (
        <ViewportPopover
          anchorRef={runSwitcherRef}
          onClose={() => setOpenRunSwitcher(false)}
          width={320}
          maxHeight={420}
          className="wf-popover"
          lockAnchorWhileOpen
        >
          <div className="wf-popover-head">
            <span>工作流批次 ({runs.length})</span>
            <button
              type="button"
              className="wf-btn wf-btn-primary wf-btn-xs"
              onClick={() => {
                setOpenRunSwitcher(false)
                setShowCreateRunModal(true)
              }}
            >
              <AppIcon name="plus" className="h-3 w-3" />新建批次
            </button>
          </div>
          <div className="wf-popover-body">
            {runs.length === 0 ? (
              <div className="p-4 text-center text-[12px] text-[var(--fos-text-4)]">
                暂无工作流批次，点击右上角「新建批次」开始创作。
              </div>
            ) : (
              runs.map((run) => {
                const isCurrent = run.id === activeRun?.id
                const meta = !projectId ? projectOptionById.get(run.projectId) : null
                return (
                  <div
                    key={run.id}
                    role="button"
                    tabIndex={0}
                    className={`wf-popover-item${isCurrent ? ' is-active' : ''}`}
                    onClick={() => {
                      void switchSelectedRun(run.id)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        void switchSelectedRun(run.id)
                      }
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="wf-popover-item-title truncate">
                        {run.title || meta?.name}
                      </div>
                      <div className="wf-popover-item-desc wf-num truncate">
                        {meta?.workName ? `${meta.workName} · ` : ''}
                        {WORKFLOW_TRACK_LABELS[run.track] || run.track} · {run.totalItems} 条任务 · {SIMPLE_RUN_MODE_LABEL[run.runMode]}
                      </div>
                    </div>
                    {!projectId && run.projectId ? (
                      <Link
                        href={{ pathname: projectBatchWorkflowHref(run.projectId) }}
                        className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-sm shrink-0"
                        title="在独立作品页打开"
                        aria-label={`进入作品 ${meta?.name || run.title}`}
                        onClick={(e: { stopPropagation: () => void }) => {
                          e.stopPropagation()
                          setOpenRunSwitcher(false)
                          rememberProjectCreationMode(run.projectId, 'batch_workflow')
                        }}
                      >
                        <AppIcon name="arrowRight" className="h-3.5 w-3.5" />
                      </Link>
                    ) : null}
                    {viewerEntryPermissions(viewer, run.createdById).canDelete && <button
                      type="button"
                      className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-sm shrink-0"
                      aria-label={`删除批次 ${run.title}`}
                      title="删除此批次"
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleDeleteRun(run)
                      }}
                    >
                      <AppIcon name="trash" className="h-3.5 w-3.5" />
                    </button>}
                  </div>
                )
              })
            )}
          </div>
        </ViewportPopover>
      ) : null}

      {/* Work-Level Actions Popover (Rename / Canvas / New Batch / Delete Work) */}
      {openWorkMenu && projectId ? (
        <ViewportPopover
          anchorRef={workMenuRef}
          onClose={() => setOpenWorkMenu(false)}
          width={216}
          maxHeight={320}
          className="wf-popover"
          lockAnchorWhileOpen
        >
          <div className="wf-popover-head">
            <span className="truncate">{projectName || '当前作品'}</span>
          </div>
          <div className="wf-popover-body">
            {canRenameProject && <button
              type="button"
              className="wf-popover-item"
              disabled={renamingProject}
              onClick={() => void handleRenameProject()}
            >
              <AppIcon name="edit" className="h-3.5 w-3.5 shrink-0" />
              <span className="wf-popover-item-title">重命名作品</span>
            </button>}
            <Link
              href={{ pathname: projectCanvasHref(projectId) }}
              className="wf-popover-item"
              onClick={() => {
                setOpenWorkMenu(false)
                rememberProjectCreationMode(projectId, 'batch_workflow')
              }}
            >
              <AppIcon name="monitor" className="h-3.5 w-3.5 shrink-0" />
              <span className="wf-popover-item-title">进入无限画布</span>
            </Link>
            <button
              type="button"
              className="wf-popover-item"
              onClick={() => {
                setOpenWorkMenu(false)
                setShowCreateRunModal(true)
              }}
            >
              <AppIcon name="plus" className="h-3.5 w-3.5 shrink-0" />
              <span className="wf-popover-item-title">新建工作流批次</span>
            </button>
            <Link
              href={returnToProjectHref}
              className="wf-popover-item"
              onClick={() => setOpenWorkMenu(false)}
            >
              <AppIcon name="chevronLeft" className="h-3.5 w-3.5 shrink-0" />
              <span className="wf-popover-item-title">
                {parentWorkName ? `返回「${parentWorkName}」` : '返回我的项目'}
              </span>
            </Link>
            {canDeleteProject ? (
              <button
                type="button"
                className="wf-popover-item"
                style={{ color: 'var(--fos-danger-text)' }}
                disabled={deletingProject}
                onClick={() => void handleDeleteProject()}
              >
                <AppIcon name="trash" className="h-3.5 w-3.5 shrink-0" />
                <span className="wf-popover-item-title" style={{ color: 'inherit' }}>删除作品（移入回收站）</span>
              </button>
            ) : null}
          </div>
        </ViewportPopover>
      ) : null}

      {openCostPopover && activeRun && runCost ? (
        <ViewportPopover
          anchorRef={costBtnRef}
          onClose={() => setOpenCostPopover(false)}
          width={320}
          maxHeight={460}
          className="wf-popover"
          lockAnchorWhileOpen
        >
          <div className="wf-popover-head">
            <span>本批次积分消耗</span>
            <span className="wf-num wf-cost-total">{formatPointsFromCny(runCost.total)}</span>
          </div>
          <div className="wf-popover-body wf-cost-breakdown">
            {WORKFLOW_STAGES.map((stage) => (
              <div key={stage} className="wf-cost-row" data-stage={stage}>
                <span className="wf-cost-dot" aria-hidden="true" />
                <span className="wf-cost-row-label">{WORKFLOW_STAGE_META[stage].shortLabel}</span>
                <span className="wf-cost-row-val wf-num">{formatPointsFromCny(runCost.byStage[stage])}</span>
              </div>
            ))}
            {runCost.pendingCny > 0 ? (
              <div className="wf-cost-note">其中 {formatPointsFromCny(runCost.pendingCny)} 为进行中任务的预扣积分，完成后按实际结算。</div>
            ) : null}
            {runCost.unpricedModels.length > 0 ? (
              <div className="wf-cost-note">未配置价目的模型未计入：{runCost.unpricedModels.join('、')}</div>
            ) : null}
            <div className="wf-cost-note">数据按各阶段模型与媒体任务真实结算口径统计（1 元 = 100 积分）。</div>
          </div>
        </ViewportPopover>
      ) : null}

      {openModelMenu && activeRun ? (
        <ViewportPopover
          anchorRef={moreModelsChipRef}
          onClose={() => setOpenModelMenu(false)}
          width={320}
          maxHeight={320}
          className="wf-popover"
          lockAnchorWhileOpen
        >
          <div className="wf-popover-head">
            <span>视频理解与文本模型</span>
          </div>
          <div className="wf-popover-body" role="menu" aria-label="选择要调整的模型">
            {modelSlots.map((slot) => (
              <button
                key={slot.kind}
                type="button"
                role="menuitem"
                className="wf-popover-item wf-model-menu-row"
                onClick={() => {
                  setOpenModelMenu(false)
                  modelPopoverAnchorRef.current =
                    slot.kind === 'image'
                      ? imageChipRef.current
                      : slot.kind === 'video'
                        ? videoChipRef.current
                        : moreModelsChipRef.current
                  setOpenModelPopover(slot.kind)
                }}
              >
                <span className="wf-model-menu-slot">{slot.label}</span>
                <span className="wf-model-menu-val" title={slot.value}>{slot.value}</span>
                <AppIcon name="chevronRight" className="h-3.5 w-3.5 shrink-0 opacity-50" />
              </button>
            ))}
          </div>
        </ViewportPopover>
      ) : null}

      {/* Zoom-Safe Model Config Popover */}
      {openModelPopover && activeRun ? (
        <ModelConfigPopover
          kind={openModelPopover}
          anchorRef={modelPopoverAnchorRef}
          open={Boolean(openModelPopover)}
          onClose={() => setOpenModelPopover(null)}
          modelConfig={modelConfig}
          models={activeModelPopoverList}
          saving={savingModelConfig}
          onApply={handleApplyModelConfig}
        />
      ) : null}

      {/* Zoom-Safe Per-Stage Skill Technique & Switcher Popover (Visible to all users; switching/editing admin-only) */}
      {openStageSkillPopover && activeRun ? (
        <ViewportPopover
          anchorRef={stageSkillPopoverAnchorRef}
          onClose={() => {
            setOpenStageSkillPopover(null)
            setRenamingSkillId(null)
          }}
          width={368}
          maxHeight={460}
          className="wf-popover"
          lockAnchorWhileOpen
        >
          <div className="wf-popover-head">
            <span>{WORKFLOW_STAGE_META[openStageSkillPopover].label} · Skill 技巧</span>
            <span className="wf-badge is-muted wf-num">
              {stageSkillsByStage[openStageSkillPopover].length} 个配方
            </span>
          </div>
          <div className="wf-popover-body">
            {stageSkillsByStage[openStageSkillPopover].length === 0 ? (
              <div className="wf-dock-readonly" style={{ margin: '4px 6px' }}>
                当前环节使用平台默认内置技巧，结合所选画面风格自动生成。
              </div>
            ) : (
              stageSkillsByStage[openStageSkillPopover].map((sk) => {
                const current = resolveStageSkill(openStageSkillPopover)
                const isSelected = current?.id === sk.id
                const isRenaming = renamingSkillId === sk.id
                return (
                  <div key={sk.id} className={`wf-popover-item flex-col gap-2${isSelected ? ' is-active' : ''}`}>
                    <div className="flex items-start justify-between gap-2 w-full">
                      <div className="min-w-0 flex-1">
                        {isRenaming ? (
                          <div className="flex items-center gap-1.5 w-full">
                            <input
                              type="text"
                              autoFocus
                              maxLength={80}
                              aria-label="重命名 Skill"
                              data-testid="wf-skill-rename-input"
                              className="wf-input wf-input-sm flex-1 min-w-0"
                              value={renamingSkillName}
                              disabled={savingSkillRename}
                              onChange={(e) => setRenamingSkillName(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault()
                                  void handleRenameSkillInline(openStageSkillPopover, sk, renamingSkillName)
                                } else if (e.key === 'Escape') {
                                  e.preventDefault()
                                  setRenamingSkillId(null)
                                }
                              }}
                            />
                            <button
                              type="button"
                              className="wf-btn wf-btn-primary wf-btn-xs shrink-0"
                              data-testid="wf-skill-rename-save"
                              disabled={savingSkillRename || !renamingSkillName.trim()}
                              onClick={() => void handleRenameSkillInline(openStageSkillPopover, sk, renamingSkillName)}
                            >
                              {savingSkillRename ? '保存中' : '保存'}
                            </button>
                            <button
                              type="button"
                              className="wf-btn wf-btn-ghost wf-btn-xs shrink-0"
                              disabled={savingSkillRename}
                              onClick={() => setRenamingSkillId(null)}
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <div className="wf-popover-item-title flex items-center gap-1.5">
                            <span className="truncate">{sk.name}</span>
                            {isSelected ? <span className="wf-badge is-accent">当前生效</span> : null}
                            {canManageSkills ? <span className="wf-badge is-muted wf-num">v{sk.version}</span> : null}
                            {canManageSkills ? (
                              sk.isBuiltin ? <span className="wf-badge is-muted">内置</span> : <span className="wf-badge is-accent">自定义</span>
                            ) : null}
                            {canManageSkills ? (
                              <button
                                type="button"
                                className="wf-btn wf-btn-ghost wf-btn-xs ml-auto shrink-0"
                                data-testid="wf-skill-rename-btn"
                                title="重命名此 Skill"
                                aria-label={`重命名 ${sk.name}`}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setRenamingSkillId(sk.id)
                                  setRenamingSkillName(sk.name)
                                }}
                              >
                                <AppIcon name="edit" className="h-3 w-3" />
                              </button>
                            ) : null}
                          </div>
                        )}
                        {sk.description ? (
                          <div className="wf-popover-item-desc">{sk.description}</div>
                        ) : null}
                      </div>
                    </div>
                    {canManageSkills ? (
                      <div className="flex items-center gap-1.5 w-full">
                        <button
                          type="button"
                          className="wf-btn wf-btn-subtle wf-btn-xs flex-1"
                          onClick={() => void handleSwitchStageSkill(openStageSkillPopover, sk.id, false)}
                        >
                          {isSelected ? '当前默认' : '设为本环节默认'}
                        </button>
                        {activeItem ? (
                          <button
                            type="button"
                            className="wf-btn wf-btn-primary wf-btn-xs flex-1"
                            disabled={runningStage}
                            onClick={() => void handleSwitchStageSkill(openStageSkillPopover, sk.id, true)}
                          >
                            切换并重跑本环节
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                )
              })
            )}
          </div>
          {canManageSkills ? (
            <div className="wf-popover-foot">
              <span className="wf-field-hint">管理员可微调提示词并锁上游试跑</span>
              <button
                type="button"
                className="wf-btn wf-btn-stage wf-btn-xs"
                data-stage={openStageSkillPopover}
                onClick={() => {
                  const targetStage = openStageSkillPopover
                  setOpenStageSkillPopover(null)
                  void switchActiveStage(targetStage).catch(() => {})
                  setSkillDockOpen(true)
                }}
              >
                <AppIcon name="sparkles" className="h-3 w-3" />调优此 Skill
              </button>
            </div>
          ) : (
            <div className="wf-popover-foot">
              <span className="wf-field-hint">本步骤按当前 Skill 技巧 + 所选画风生成，可在下方直接微调阶段参数</span>
            </div>
          )}
        </ViewportPopover>
      ) : null}

      {/* ADMIN-ONLY System Prompt & Skill Studio Modal */}
      {canManageSkills ? (
        <SkillLibraryModal
          open={skillLibraryOpen}
          loading={loadingInitial && skills.length === 0}
          initialStage={activeStage === 'video_gen' ? 'storyboard' : activeStage}
          initialSkillId={skillLibraryInitialId}
          skills={skills}
          templates={templates}
          textModels={genConfig.textModels}
          imageModels={genConfig.imageModels}
          videoModels={genConfig.videoModels}
          canOpenStageTrial={Boolean(activeRun && activeItem)}
          canDeletePlatformCustomSkills={canPromotePlatformDefaults}
          onOpenStageTrial={(stage) => {
            void switchActiveStage(stage).catch(() => {})
            setSkillDockOpen(true)
          }}
          onApplySkillToCurrentRun={activeRun ? async (skill) => {
            await handleSwitchStageSkill(skill.stage, skill.id, false, { skillDto: skill })
          } : undefined}
          onSkillSaved={async (savedSkill) => {
            setSkills((prev) => {
              const deduped = prev.filter(
                (s) => s.id !== savedSkill.id && !(s.slug === savedSkill.slug && s.stage === savedSkill.stage),
              )
              return [savedSkill, ...deduped]
            })
            setSkillCacheById((prev) => ({ ...prev, [savedSkill.id]: savedSkill }))
            const currentRun = activeRunRef.current || activeRun
            if (!currentRun) return
            const currentItemId = activeItemIdRef.current || activeItem?.id
            const currentItem = currentRun.items?.find((i) => i.id === currentItemId) || activeItem
            const stageCfg = currentRun.templateSnapshot?.stages?.find((s) => s.stage === savedSkill.stage)
            const boundStageSkill = stageCfg?.skillId
              ? (skillCacheById[stageCfg.skillId] || skills.find((s) => s.id === stageCfg.skillId) || null)
              : null
            const decision = shouldAutoBindSavedSkillToRun({
              run: currentRun,
              item: currentItem,
              savedSkill,
              boundStageSkill,
            })
            if (decision.shouldSync) {
              try {
                await handleSwitchStageSkill(savedSkill.stage, savedSkill.id, false, { silent: true, skillDto: savedSkill })
                if (savedSkill.stage === 'storyboard' && currentItem && hasMeaningfulStageOutput(currentItem, 'storyboard')) {
                  notify(
                    `已将「${savedSkill.name} v${savedSkill.version}」同步到当前工作流；可在 S4 用新 Skill 重生成分镜提示词`,
                    'success',
                  )
                } else if (decision.isNewDefault && !decision.isBuiltinOverride) {
                  notify(
                    `已将「${savedSkill.name}」设为默认并同步到当前项目的「${WORKFLOW_STAGE_META[savedSkill.stage].shortLabel}」环节`,
                    'success',
                  )
                }
              } catch {
                // handleSwitchStageSkill already notifies user on failure
              }
            }
          }}
          onSkillDeleted={async ({ skill, deletedIds, fallbackSkill }) => {
            const removedSet = new Set(deletedIds)
            for (const id of removedSet) fetchedMissingSkillIdsRef.current.delete(id)
            setSkillCacheById((prev) => {
              const pruned = pruneDeletedSkillIdsFromCache(prev, deletedIds)
              return fallbackSkill ? { ...pruned, [fallbackSkill.id]: fallbackSkill } : pruned
            })
            setSkills((prev) => {
              const filtered = prev.filter((s) => !removedSet.has(s.id))
              if (fallbackSkill && !filtered.some((s) => s.id === fallbackSkill.id)) {
                return [fallbackSkill, ...filtered]
              }
              return filtered
            })
            const currentRun = activeRunRef.current || activeRun
            if (currentRun) {
              const needsRunReload = currentRun.templateSnapshot?.stages?.some(
                (stg) => stg.stage === skill.stage && ((stg.skillId && removedSet.has(stg.skillId)) || stg.skillSlug === skill.slug),
              )
              if (needsRunReload) {
                await loadRunDetail(currentRun.id, true)
              }
            }
          }}
          onClose={() => {
            setSkillLibraryOpen(false)
            setSkillLibraryInitialId(null)
          }}
          onChanged={loadSkillsAndTemplates}
          onNotify={notify}
        />
      ) : null}

      {/* Quick Create Modal (Portalled): source first, everything else behind 更多选项 */}
      {showCreateRunModal ? (
        <ViewportDialogLayer>
          <div
            className="wf-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={SOURCE_COPY.heroTitle}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !creatingRun && !newRunUploading) setShowCreateRunModal(false)
            }}
          >
            <div className="wf-modal is-create" data-testid="wf-create-modal">
              <div className="wf-modal-head">
                <div className="wf-modal-title">
                  <span>新视频</span>
                </div>
                <button
                  type="button"
                  className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-sm"
                  aria-label="关闭"
                  disabled={creatingRun || newRunUploading}
                  onClick={() => setShowCreateRunModal(false)}
                >
                  <AppIcon name="close" className="h-4 w-4" />
                </button>
              </div>
              {noProjectAvailable ? (
                <div className="wf-modal-body wf-modal-empty">
                  <p>还没有项目</p>
                  <Link href={{ pathname: '/projects' }} className="wf-btn wf-btn-primary" onClick={() => setShowCreateRunModal(false)}>
                    去新建项目
                  </Link>
                </div>
              ) : (
                <div className="wf-modal-body">
                  <SkillSourcePicker value={newSkillSource} change={setNewSkillSource} />
                  {newSourceMode === 'script' && <ScriptImport initialId={searchParams?.get('script')} episodeId={searchParams?.get('episode')} disabled={creatingRun} apply={(title,body) => {
                    setNewRunTitle(title); setNewRunTitleTouched(true); setNewRunPastedScript(body); setNewRunSkipScriptRewrite(true)
                  }}/>}
                  <WorkflowSourceInput
                    mode={newSourceMode}
                    video={sourceVideoView(newRunVideo)}
                    script={newRunPastedScript}
                    uploading={newRunUploading}
                    uploadProgress={newRunUploadProgress}
                    uploadingFileName={newRunUploadingFileName}
                    error={newRunSourceError}
                    disabled={creatingRun}
                    onModeChange={setNewSourceMode}
                    onPickFile={(file) => void handlePickNewRunFile(file)}
                    onClearVideo={() => setNewRunVideo(null)}
                    onCancelUpload={newRunUploading ? handleCancelNewRunUpload : undefined}
                    onScriptChange={setNewRunPastedScript}
                    skipScriptRewrite={newRunSkipScriptRewrite}
                    onSkipScriptRewriteChange={setNewRunSkipScriptRewrite}
                  />

                  <div className="bw-cp-field-grid">
                    <label className={`bw-cp-field${showSaveToRow ? '' : ' is-full'}`}>
                      <span className="bw-cp-field-label">{CREATE_COPY.name}</span>
                      <input
                        className="wf-input"
                        value={newRunTitleTouched ? newRunTitle : newRunAutoTitle}
                        maxLength={modalIsNewWork ? 40 : 120}
                        onChange={(e) => { setNewRunTitleTouched(true); setNewRunTitle(e.target.value) }}
                      />
                    </label>

                    {showSaveToRow ? (
                      <label className="bw-cp-field">
                        <span className="bw-cp-field-label">存到</span>
                        <select
                          className="wf-select"
                          value={newWorkParentId}
                          onChange={(e) => setNewWorkParentId(e.target.value)}
                        >
                          {creatableWorks.map((w) => (
                            <option key={w.id} value={w.id}>{w.name}</option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </div>

                  {/* Visual Style & Upfront Initial Params */}
                  <div className="bw-cp-style-section">
                    <div className="bw-cp-style-head">
                      <div className="bw-cp-section-label">
                        <AppIcon name="sparklesAlt" className="h-3.5 w-3.5" />
                        <span>画面风格</span>
                        {newRunEffectiveStyle.name ? (
                          <span className="bw-cp-rec-tag is-active">{newRunEffectiveStyle.name}</span>
                        ) : (
                          <span className="bw-cp-sub-tag">跟随原片</span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="bw-cp-style-all-btn"
                        onClick={() => setVisualStylePickerTarget('new_run')}
                      >
                        <span>全部 20 种画风</span>
                        <AppIcon name="chevronRight" className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="bw-cp-style-strip">
                      {newRunQuickStyleCards.map((preset) => {
                        const active = newRunEffectiveStyle.id === preset.id
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            className={`bw-cp-style-mini${active ? ' is-selected' : ''}`}
                            aria-pressed={active}
                            title={preset.prompt}
                            onClick={() => setNewRunVisualStyle({
                              visualStyleId: preset.id,
                              visualStyleName: preset.name,
                              visualStylePrompt: preset.prompt,
                            })}
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={preset.thumbnailUrl} alt={preset.name} loading="lazy" />
                            <span className="bw-cp-style-mini-scrim" aria-hidden="true" />
                            <span className="bw-cp-style-mini-name">{preset.name}</span>
                          </button>
                        )
                      })}
                      <button
                        type="button"
                        className={`bw-cp-style-mini is-more${newRunEffectiveStyle.isCustom ? ' is-selected' : ''}`}
                        onClick={() => setVisualStylePickerTarget('new_run')}
                      >
                        <AppIcon name="sparkles" className="h-4 w-4" />
                        <span>{newRunEffectiveStyle.isCustom ? newRunEffectiveStyle.name : '更多 / 自定义'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="bw-cp-param-grid">
                    <label className="bw-cp-field">
                      <span className="bw-cp-field-label">
                        <AppIcon name="image" className="h-3.5 w-3.5" />
                        <span>图片模型</span>
                      </span>
                      <select
                        className="wf-select"
                        aria-label="图片模型"
                        data-testid="bw-new-run-image-model"
                        value={effectiveNewRunImageModelKey}
                        onChange={(e) => {
                          const nextModelKey = e.target.value
                          const nextModel = genConfig.imageModels.find((m) => m.modelKey === nextModelKey) ?? { modelKey: nextModelKey }
                          const nextOptions = resolveImageAspectRatioOptions(nextModel)
                          setNewRunImageModelKey(nextModelKey)
                          setNewRunImageAspectRatio((prev) =>
                            normalizeImageAspectRatioForOptions(prev, nextOptions, { allowAuto: false }),
                          )
                        }}
                      >
                        {genConfig.imageModels.length === 0 ? (
                          <option value={effectiveNewRunImageModelKey}>系统默认生图模型</option>
                        ) : (
                          genConfig.imageModels.map((m) => (
                            <option key={m.modelKey} value={m.modelKey} disabled={m.available === false}>
                              {m.name}{m.available === false ? '（不可用）' : ''}
                            </option>
                          ))
                        )}
                      </select>
                    </label>

                    <label className="bw-cp-field">
                      <span className="bw-cp-field-label">
                        <AppIcon name="clapperboard" className="h-3.5 w-3.5" />
                        <span>视频模型</span>
                      </span>
                      <select
                        className="wf-select"
                        aria-label="视频模型"
                        data-testid="bw-new-run-video-model"
                        value={effectiveNewRunVideoModelKey}
                        onChange={(e) => {
                          const nextModelKey = e.target.value
                          const nextModel = genConfig.videoModels.find((m) => m.modelKey === nextModelKey) ?? { modelKey: nextModelKey }
                          const nextOptions = resolveVideoAspectRatioOptions(nextModel)
                          setNewRunVideoModelKey(nextModelKey)
                          setNewRunVideoAspectRatio((prev) =>
                            normalizeVideoAspectRatioForOptions(prev, nextOptions),
                          )
                        }}
                      >
                        {genConfig.videoModels.length === 0 ? (
                          <option value={effectiveNewRunVideoModelKey}>系统默认视频模型</option>
                        ) : (
                          genConfig.videoModels.map((m) => (
                            <option key={m.modelKey} value={m.modelKey} disabled={m.available === false}>
                              {m.name}{m.available === false ? '（不可用）' : ''}
                            </option>
                          ))
                        )}
                      </select>
                    </label>

                    <label className="bw-cp-field">
                      <span className="bw-cp-field-label">
                        <AppIcon name="monitor" className="h-3.5 w-3.5" />
                        <span>图片比例</span>
                      </span>
                      <select
                        className="wf-select"
                        aria-label="图片比例"
                        data-testid="bw-new-run-image-aspect-ratio"
                        value={safeNewRunImageAspectRatio}
                        onChange={(e) => setNewRunImageAspectRatio(e.target.value as ImageAspectRatio)}
                      >
                        {newRunImageAspectRatioOptions.map((ratio) => (
                          <option key={ratio} value={ratio}>{WORKFLOW_IMAGE_RATIO_LABELS[ratio] || ratio}</option>
                        ))}
                      </select>
                    </label>

                    <label className="bw-cp-field">
                      <span className="bw-cp-field-label">
                        <AppIcon name="sparkles" className="h-3.5 w-3.5" />
                        <span>图片分辨率</span>
                      </span>
                      <select
                        className="wf-select"
                        aria-label="图片分辨率"
                        value={newRunImageResolution}
                        onChange={(e) => setNewRunImageResolution(e.target.value)}
                      >
                        <option value="auto">智能默认（推荐）</option>
                        <option value="1K">1K 标准高清</option>
                        <option value="2K">2K 细腻超清</option>
                        <option value="4K">4K 极致细节</option>
                      </select>
                    </label>

                    <label className="bw-cp-field">
                      <span className="bw-cp-field-label">
                        <AppIcon name="film" className="h-3.5 w-3.5" />
                        <span>视频比例</span>
                      </span>
                      <select
                        className="wf-select"
                        aria-label="视频比例"
                        data-testid="bw-new-run-video-aspect-ratio"
                        value={safeNewRunVideoAspectRatio}
                        onChange={(e) => setNewRunVideoAspectRatio(e.target.value as VideoAspectRatio)}
                      >
                        {newRunVideoAspectRatioOptions.map((ratio) => (
                          <option key={ratio} value={ratio}>{WORKFLOW_VIDEO_RATIO_LABELS[ratio] || ratio}</option>
                        ))}
                      </select>
                    </label>

                    <label className="bw-cp-field">
                      <span className="bw-cp-field-label">
                        <AppIcon name="video" className="h-3.5 w-3.5" />
                        <span>视频分辨率</span>
                      </span>
                      <select
                        className="wf-select"
                        aria-label="视频分辨率"
                        value={newRunVideoResolution}
                        onChange={(e) => setNewRunVideoResolution(e.target.value)}
                      >
                        <option value="480p">480P 极速试片（推荐）</option>
                        <option value="720p">720P 高清</option>
                        <option value="1080p">1080P 全高清</option>
                      </select>
                    </label>
                  </div>

                  <div className="wf-disclosure-group">
                    <button
                      type="button"
                      className="wf-disclosure"
                      aria-expanded={createAdvancedOpen}
                      onClick={() => setCreateAdvancedOpen((v) => !v)}
                    >
                      <span className="wf-disclosure-label">{CREATE_COPY.more}</span>
                      <span className="wf-disclosure-summary">
                        {createAdvancedOpen
                          ? ''
                          : [
                              (templates.find((tpl) => tpl.id === newRunTemplateId) || templates[0])?.name,
                              SIMPLE_RUN_MODE_LABEL[newRunMode],
                            ].filter(Boolean).join(' · ')}
                      </span>
                      <AppIcon name={createAdvancedOpen ? 'chevronUp' : 'chevronDown'} className="h-3.5 w-3.5 shrink-0" />
                    </button>

                    {createAdvancedOpen ? (
                      <div ref={createAdvancedPanelRef} className="wf-disclosure-panel">
                        <div className="cpd-track-row">
                          <span className="cpd-row-label">{CREATE_COPY.template}</span>
                          {templates.length > 1 ? (
                            <select
                              id="wf-new-run-template"
                              className="wf-select"
                              aria-label={CREATE_COPY.template}
                              value={newRunTemplateId}
                              onChange={(e) => setNewRunTemplateId(e.target.value)}
                            >
                              {templates.map((tpl) => (
                                <option key={tpl.id} value={tpl.id}>{tpl.name}</option>
                              ))}
                            </select>
                          ) : (
                            <div className="cpd-track-pill">
                              <span className="cpd-track-dot" aria-hidden="true" />
                              <strong>{templates[0]?.name || '短剧带货'}</strong>
                              <small>统一 5 步工作流</small>
                            </div>
                          )}
                        </div>

                        <div className="cpd-section">
                          <span className="cpd-row-label">{CREATE_COPY.runMode}</span>
                          <div className="cpd-runmode-grid" role="radiogroup" aria-label={CREATE_COPY.runMode}>
                            <button
                              type="button"
                              role="radio"
                              aria-checked={newRunMode === 'gated'}
                              className={`cpd-runmode-card${newRunMode === 'gated' ? ' is-selected' : ''}`}
                              onClick={() => setNewRunMode('gated')}
                            >
                              <span className="cpd-runmode-ico"><AppIcon name="playCircle" className="h-4 w-4" /></span>
                              <span className="cpd-runmode-copy">
                                <strong>{SIMPLE_RUN_MODE_LABEL.gated}</strong>
                                <small>每步审阅可微调</small>
                              </span>
                              <span className="cpd-radio-dot" aria-hidden="true">
                                {newRunMode === 'gated' ? <AppIcon name="check" className="h-3 w-3" /> : null}
                              </span>
                            </button>
                            <button
                              type="button"
                              role="radio"
                              aria-checked={newRunMode === 'auto'}
                              className={`cpd-runmode-card${newRunMode === 'auto' ? ' is-selected' : ''}`}
                              onClick={() => setNewRunMode('auto')}
                            >
                              <span className="cpd-runmode-ico"><AppIcon name="bolt" className="h-4 w-4" /></span>
                              <span className="cpd-runmode-copy">
                                <strong>{SIMPLE_RUN_MODE_LABEL.auto}</strong>
                                <small>5 步自动连续生成</small>
                              </span>
                              <span className="cpd-radio-dot" aria-hidden="true">
                                {newRunMode === 'auto' ? <AppIcon name="check" className="h-3 w-3" /> : null}
                              </span>
                            </button>
                          </div>
                        </div>

                        {canPickExistingWork ? (
                          <label className="bw-cp-row">
                            <span className="bw-cp-row-label">放进已有作品</span>
                            <select
                              className="wf-select"
                              value={createModalMode === 'existing_project' ? newRunProjectId : ''}
                              onChange={(e) => {
                                if (!e.target.value) {
                                  setCreateModalMode('new_work')
                                  return
                                }
                                setCreateModalMode('existing_project')
                                setNewRunProjectId(e.target.value)
                              }}
                            >
                              {creatableWorks.length > 0 ? <option value="">不，新建一个</option> : null}
                              {projectOptions.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.workName ? `${p.workName} / ${p.name}` : p.name}
                                </option>
                              ))}
                            </select>
                          </label>
                        ) : null}

                        {canManageSkills ? (
                          <div className="bw-cp-row">
                            <span className="bw-cp-row-label">视频理解</span>
                            <div className="wf-mode-pill wf-mode-pill-lg w-full" role="group" aria-label="视频理解模型">
                              {VIDEO_UNDERSTANDING_MODEL_OPTIONS.map((opt) => {
                                const live = genConfig.videoUnderstandingModels.find((m) => m.modelKey === opt.id)
                                const unavailable = Boolean(live && live.available === false)
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    disabled={unavailable}
                                    aria-pressed={newRunVideoUnderstandingModel === opt.id}
                                    className={`wf-mode-pill-btn flex-1 justify-center${newRunVideoUnderstandingModel === opt.id ? ' is-active' : ''}`}
                                    title={unavailable ? (live?.unavailableReason || '当前模型未配置') : `${opt.providerLabel} · ${opt.description}`}
                                    onClick={() => setNewRunVideoUnderstandingModel(opt.id)}
                                  >
                                    {opt.label}
                                  </button>
                                )
                              })}
                            </div>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              )}
              <div className="wf-modal-foot">
                <button
                  type="button"
                  className="wf-btn wf-btn-ghost"
                  disabled={creatingRun}
                  onClick={() => setShowCreateRunModal(false)}
                >
                  {CREATE_COPY.cancel}
                </button>
                {noProjectAvailable ? null : (
                  <button
                    type="button"
                    className="wf-btn wf-btn-primary"
                    data-testid="wf-create-submit"
                    disabled={creatingRun || newRunUploading}
                    onClick={() => void handleCreateRun()}
                  >
                    {creatingRun ? <span className="wf-spinner" /> : null}
                    <span>{CREATE_COPY.submit}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </ViewportDialogLayer>
      ) : null}

      {/* Add Video / Script Item Modal (Portalled) */}
      {showAddItemModal && activeRun ? (
        <ViewportDialogLayer>
          <div
            className="wf-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="加一条视频"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !addingItem && !addItemUploading) setShowAddItemModal(false)
            }}
          >
            <div className="wf-modal is-sm" data-testid="wf-add-item-modal">
              <div className="wf-modal-head">
                <div className="wf-modal-title">
                  <span>加一条视频</span>
                </div>
                <button
                  type="button"
                  className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-sm"
                  aria-label="关闭"
                  disabled={addingItem || addItemUploading}
                  onClick={() => setShowAddItemModal(false)}
                >
                  <AppIcon name="close" className="h-4 w-4" />
                </button>
              </div>
              <div className="wf-modal-body">
                <WorkflowSourceInput
                  mode={addItemMode}
                  video={sourceVideoView(addItemVideo)}
                  script={addItemScript}
                  uploading={addItemUploading}
                  uploadProgress={addItemUploadProgress}
                  uploadingFileName={addItemUploadingFileName}
                  error={addItemError}
                  disabled={addingItem}
                  onModeChange={setAddItemMode}
                  onPickFile={(file) => void handleUploadAddItemVideo(file)}
                  onClearVideo={() => setAddItemVideo(null)}
                  onCancelUpload={addItemUploading ? handleCancelAddItemUpload : undefined}
                  onScriptChange={setAddItemScript}
                  skipScriptRewrite={addItemSkipScriptRewrite}
                  onSkipScriptRewriteChange={setAddItemSkipScriptRewrite}
                />
                <label className="bw-cp-row">
                  <span className="bw-cp-row-label">{CREATE_COPY.name}</span>
                  <input
                    className="wf-input"
                    value={addItemTitleTouched ? addItemTitle : addItemAutoTitle}
                    onChange={(e) => { setAddItemTitleTouched(true); setAddItemTitle(e.target.value) }}
                  />
                </label>
              </div>
              <div className="wf-modal-foot">
                {addItemHasSource ? null : <span className="wf-modal-foot-note">先放入视频或剧本</span>}
                <button
                  type="button"
                  className="wf-btn wf-btn-ghost"
                  disabled={addingItem || addItemUploading}
                  onClick={() => setShowAddItemModal(false)}
                >
                  {CREATE_COPY.cancel}
                </button>
                <button
                  type="button"
                  className="wf-btn wf-btn-primary"
                  data-testid="wf-add-item-submit"
                  disabled={addingItem || addItemUploading || !addItemHasSource}
                  onClick={() => void handleAddItemSubmit()}
                >
                  {addingItem ? <span className="wf-spinner" /> : null}
                  <span>加入</span>
                </button>
              </div>
            </div>
          </div>
        </ViewportDialogLayer>
      ) : null}

      {/* 3-Choice Canvas Sync Modal (Esc / Backdrop cancels cleanly without creating a duplicate canvas) */}
      {canvasSyncPrompt ? (
        <ViewportDialogLayer>
          <div
            className="wf-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="画布与当前采用版不一致"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setCanvasSyncPrompt(null)
            }}
          >
            <div className="wf-modal is-sm" data-testid="wf-canvas-sync-modal">
              <div className="wf-modal-head">
                <div className="wf-modal-title">
                  <AppIcon name="monitor" className="h-4 w-4" />
                  <span>画布与当前采用版不一致</span>
                </div>
                <button
                  type="button"
                  className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-sm"
                  aria-label="关闭"
                  onClick={() => setCanvasSyncPrompt(null)}
                >
                  <AppIcon name="close" className="h-4 w-4" />
                </button>
              </div>
              <div className="wf-modal-body">
                <p className="text-[13px] leading-relaxed text-[var(--fos-text-2)]">
                  同步将更新画布中的最新采用版媒体与播放列表，同时完整保留你的节点布局、文案和手动添加的节点。
                </p>
              </div>
              <div className="wf-modal-foot" style={{ flexWrap: 'wrap', gap: 8 }}>
                <button
                  type="button"
                  className="wf-btn wf-btn-ghost wf-btn-sm"
                  onClick={() => void handleResolveCanvasSyncPrompt('open')}
                >
                  直接打开旧画布
                </button>
                <button
                  type="button"
                  className="wf-btn wf-btn-sm"
                  onClick={() => void handleResolveCanvasSyncPrompt('create')}
                >
                  另建一份新画布
                </button>
                <button
                  type="button"
                  className="wf-btn wf-btn-primary wf-btn-sm"
                  onClick={() => void handleResolveCanvasSyncPrompt('sync')}
                >
                  <AppIcon name="refresh" className="h-3.5 w-3.5" />
                  <span>同步当前采用版</span>
                </button>
              </div>
            </div>
          </div>
        </ViewportDialogLayer>
      ) : null}

      {/* Adopt Builtin Trial -> Team Derived Skill Name Modal */}
      {adoptDerivedModal ? (
        <ViewportDialogLayer>
          <div
            className="wf-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="派生团队配方"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !adoptingTrial) setAdoptDerivedModal(null)
            }}
          >
            <div className="wf-modal is-sm" data-testid="wf-adopt-derived-modal">
              <div className="wf-modal-head">
                <div className="wf-modal-title">
                  <AppIcon name="sparkles" className="h-4 w-4" />
                  <span>派生团队配方并发布</span>
                </div>
                <button
                  type="button"
                  className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-sm"
                  aria-label="关闭"
                  disabled={adoptingTrial}
                  onClick={() => setAdoptDerivedModal(null)}
                >
                  <AppIcon name="close" className="h-4 w-4" />
                </button>
              </div>
              <div className="wf-modal-body">
                <p className="text-[12px] leading-relaxed text-[var(--fos-text-2)]">
                  系统官方内置版本会永久保留只读。发布后将自动派生为团队专属覆盖版本，随时可在版本历史中一键切回官方版本。
                </p>
                <label className="wf-field">
                  <span className="wf-label">团队配方名称</span>
                  <input
                    className="wf-input"
                    autoFocus
                    value={adoptDerivedModal.value}
                    placeholder={adoptDerivedModal.defaultName}
                    onChange={(e) => setAdoptDerivedModal((prev) => (prev ? { ...prev, value: e.target.value } : prev))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && adoptDerivedModal.value.trim() && !adoptingTrial) {
                        e.preventDefault()
                        void commitAdoptTrialFromAbBar(adoptDerivedModal.value)
                      }
                    }}
                  />
                </label>
              </div>
              <div className="wf-modal-foot">
                <button
                  type="button"
                  className="wf-btn wf-btn-ghost"
                  disabled={adoptingTrial}
                  onClick={() => setAdoptDerivedModal(null)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="wf-btn wf-btn-primary"
                  disabled={adoptingTrial || !adoptDerivedModal.value.trim()}
                  onClick={() => void commitAdoptTrialFromAbBar(adoptDerivedModal.value)}
                >
                  {adoptingTrial ? <span className="wf-spinner" /> : <AppIcon name="check" className="h-3.5 w-3.5" />}
                  <span>发布团队版</span>
                </button>
              </div>
            </div>
          </div>
        </ViewportDialogLayer>
      ) : null}

      <VisualStylePickerModal
        open={visualStylePickerTarget !== null}
        selectedStyleId={
          visualStylePickerTarget === 'new_run'
            ? newRunVisualStyle.visualStyleId
            : modelConfig.visualStyleId
        }
        selectedStyleName={
          visualStylePickerTarget === 'new_run'
            ? newRunVisualStyle.visualStyleName
            : modelConfig.visualStyleName
        }
        selectedStylePrompt={
          visualStylePickerTarget === 'new_run'
            ? newRunVisualStyle.visualStylePrompt
            : modelConfig.visualStylePrompt
        }
        saving={visualStylePickerTarget === 'active_run' && savingModelConfig}
        onSelect={async (selection) => {
          if (visualStylePickerTarget === 'new_run') {
            setNewRunVisualStyle(selection)
            return
          }
          await handleApplyModelConfig({
            visualStyleId: selection.visualStyleId,
            visualStyleName: selection.visualStyleName,
            visualStylePrompt: selection.visualStylePrompt,
          })
        }}
        onClose={() => setVisualStylePickerTarget(null)}
      />

      {/* Exclusive caoshuang Platform Default Skill Promotion Confirmation Modal */}
      {canPromotePlatformDefaults && showPromoteDefaultsModal ? (
        <ViewportDialogLayer>
          <div
            className="wf-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="同步 caoshuang 全部 S1–S4 Skill 到全平台"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget && !promotingPlatformDefaults) {
                setShowPromoteDefaultsModal(false)
              }
            }}
          >
            <div className="wf-modal is-sm" data-testid="wf-caoshuang-promote-defaults-modal">
              <div className="wf-modal-head">
                <div className="wf-modal-title">
                  <AppIcon name="upload" className="h-4 w-4" />
                  <span>同步全部 Skill 到全平台</span>
                </div>
                <button
                  type="button"
                  disabled={promotingPlatformDefaults}
                  onClick={() => setShowPromoteDefaultsModal(false)}
                  aria-label="关闭"
                  className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-sm"
                >
                  <AppIcon name="close" className="h-4 w-4" />
                </button>
              </div>

              <div className="wf-modal-body">
                <p className="text-[12px] leading-relaxed text-[var(--fos-text-3)]">
                  将把 caoshuang 账号下以下全部 S1–S4 个人 Skill 配方与默认选择一次性同步到全平台，所有其他账号与工作流将立即生效（无需手动绑进当前工作流）。
                </p>

                <div className="max-h-[320px] space-y-2 overflow-y-auto rounded-[12px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] p-3">
                  {WORKFLOW_SKILL_STAGES.flatMap((stage, idx) => {
                    const meta = WORKFLOW_STAGE_META[stage]
                    const stageAll = stageSkillsByStage[stage] || []
                    const customList = stageAll.filter((s) => !s.isBuiltin)
                    const fallbackSkill = stageAll[0] || resolveStageSkill(stage)
                    const entries = customList.length > 0
                      ? customList.map((sk) => ({ skill: sk, isCustom: true }))
                      : (fallbackSkill ? [{ skill: fallbackSkill, isCustom: false }] : [])
                    if (entries.length === 0) {
                      return [(
                        <div
                          key={stage}
                          className="flex items-center justify-between gap-3 rounded-[8px] border border-[var(--fos-border-soft)]/70 bg-[var(--fos-bg-2)] px-3 py-2 text-[12px]"
                        >
                          <span className="font-semibold text-[var(--fos-text-2)]">
                            S{idx + 1} · {meta.label}
                          </span>
                          <span className="truncate text-right text-[var(--fos-text-3)]">平台默认</span>
                        </div>
                      )]
                    }
                    return entries.map(({ skill: stSkill, isCustom }) => (
                      <div
                        key={`${stage}:${stSkill.id}`}
                        className="flex items-center justify-between gap-3 rounded-[8px] border border-[var(--fos-border-soft)]/70 bg-[var(--fos-bg-2)] px-3 py-2 text-[12px]"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--fos-text-2)]">
                            S{idx + 1} · {meta.label}
                          </div>
                          <div className="truncate text-[11px] text-[var(--fos-text-3)]">
                            {stSkill.slug}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5 text-right">
                          {stSkill.isDefault ? (
                            <span className="rounded bg-[var(--fos-success-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--fos-success)]">
                              默认
                            </span>
                          ) : null}
                          {!isCustom ? (
                            <span className="rounded bg-[var(--fos-fill-soft)] px-1.5 py-0.5 text-[10px] text-[var(--fos-text-3)]">
                              未改
                            </span>
                          ) : null}
                          <span className="max-w-[190px] truncate text-[var(--fos-text-1)]">
                            {stSkill.name} (v{stSkill.version})
                          </span>
                        </div>
                      </div>
                    ))
                  })}
                </div>
              </div>

              <div className="wf-modal-foot">
                <button
                  type="button"
                  disabled={promotingPlatformDefaults}
                  onClick={() => setShowPromoteDefaultsModal(false)}
                  className="wf-btn wf-btn-ghost wf-btn-sm"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={promotingPlatformDefaults}
                  data-testid="wf-caoshuang-promote-defaults-confirm"
                  onClick={async () => {
                    if (promotingPlatformDefaults) return
                    setPromotingPlatformDefaults(true)
                    try {
                      const res = await apiFetch('/api/batch-workflow/skills/promote-platform-defaults', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                      })
                      const payload = (await res.json().catch(() => ({}))) as {
                        updatedCount?: number
                        unchangedCount?: number
                        totalCount?: number
                        skills?: Array<{
                          stage: WorkflowStage
                          status: 'updated' | 'unchanged'
                          name: string
                          version: number
                          isDefault?: boolean
                        }>
                        stages?: Array<{
                          stage: WorkflowStage
                          status: 'updated' | 'unchanged'
                          name: string
                          version: number
                          isDefault?: boolean
                        }>
                        error?: { message?: string }
                        message?: string
                      }
                      if (!res.ok) {
                        throw new Error(payload?.error?.message || payload?.message || '同步为平台默认 Skill 失败')
                      }
                      const promotedList = Array.isArray(payload.skills) && payload.skills.length > 0
                        ? payload.skills
                        : (payload.stages || [])
                      const updatedItems = promotedList.filter((s) => s.status === 'updated')
                      if (updatedItems.length > 0) {
                        const summary = updatedItems
                          .map((s) => `${WORKFLOW_STAGE_META[s.stage]?.code || s.stage}·${s.name}(v${s.version}${s.isDefault ? ',默认' : ''})`)
                          .join('、')
                        notify(`已将 ${updatedItems.length} 个 Skill 同步到全平台：${summary}`, 'success')
                      } else {
                        notify('你的全部 S1–S4 个人 Skill 与默认配置已与全平台一致，无需重复同步。', 'info')
                      }
                      setShowPromoteDefaultsModal(false)
                      await loadSkillsAndTemplates()
                    } catch (err) {
                      notify(err instanceof Error ? err.message : '同步为平台默认 Skill 失败', 'error')
                    } finally {
                      setPromotingPlatformDefaults(false)
                    }
                  }}
                  className="wf-btn wf-btn-primary wf-btn-sm"
                >
                  {promotingPlatformDefaults ? '正在同步全部 Skill...' : '确认同步全部 Skill 到平台'}
                </button>
              </div>
            </div>
          </div>
        </ViewportDialogLayer>
      ) : null}

      {/* Floating Toasts inside ViewportDialogLayer (never clipped by .fos-app 120% zoom) */}
      {toasts.length > 0 ? (
        <ViewportDialogLayer>
          <div className="wf-toast-stack" role="status" aria-live="polite">
            {toasts.map((toast) => (
              <div
                key={toast.id}
                className={`wf-toast${toast.tone === 'success' ? ' is-success' : toast.tone === 'error' ? ' is-error' : ''}`}
              >
                <span>{toast.tone === 'error' ? workflowErrorText(toast.text, mergedModelDisplayNames) : toast.text}</span>
                <button
                  type="button"
                  className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-sm"
                  aria-label="关闭提示"
                  onClick={() => dismissToast(toast.id)}
                >
                  <AppIcon name="close" className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </ViewportDialogLayer>
      ) : null}
    </FosShell>
  )
}
