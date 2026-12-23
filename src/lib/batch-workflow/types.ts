/**
 * 5-Stage Skill-Pluggable Video Workflow — Shared Contracts & Pure Helpers.
 *
 * Pipeline:
 *   Video (or skipped pasted script)
 *   -> [1. script_analysis 剧本解析] -> OriginalScriptArtifact
 *   -> [2. script_rewrite 剧本洗稿] -> RewrittenScriptArtifact
 *   -> [3. asset_extraction 解析资产 & 批量出图] -> AssetsArtifact (character/location/prop)
 *   -> [4. storyboard 处理分镜] -> StoryboardArtifact (@asset mentions)
 *   -> [5. video_gen 批量生视频] -> VideoGenArtifact (multi-take shots + Materialize to Canvas)
 *
 * IMPORTANT: 100% browser/client-safe. Do NOT import Node built-ins, Prisma, or server modules here.
 */

import { groupedScript, type Cut } from './grouped-script'
import { findQuotedDialogueRanges, isInsideQuotedDialogue } from '@/lib/prompt-mentions'

export const WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE = 'short_drama_commerce' as const
export const WORKFLOW_TRACK_DRAMA_REMAKE = 'drama_remake' as const
export const WORKFLOW_TRACK_FILM_STYLE_REMAKE = 'film_style_remake' as const

export const WORKFLOW_TRACKS = [
  WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE,
  WORKFLOW_TRACK_DRAMA_REMAKE,
  WORKFLOW_TRACK_FILM_STYLE_REMAKE,
] as const

export type WorkflowTrack = (typeof WORKFLOW_TRACKS)[number]

// Backwards-friendly track constant alias
export const BATCH_WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE = WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE

export const WORKFLOW_TRACK_LABELS: Record<string, string> = {
  [WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE]: '短剧带货',
  [WORKFLOW_TRACK_DRAMA_REMAKE]: '短剧带货',
  [WORKFLOW_TRACK_FILM_STYLE_REMAKE]: '短剧带货',
}

export const BATCH_WORKFLOW_TRACK_LABELS = WORKFLOW_TRACK_LABELS

export const WORKFLOW_STAGES = [
  'script_analysis',
  'script_rewrite',
  'asset_extraction',
  'storyboard',
  'video_gen',
] as const

import {
  CUSTOM_VISUAL_STYLE_ID,
  findWorkflowVisualStyle,
} from './visual-styles'

export type WorkflowStage = (typeof WORKFLOW_STAGES)[number]

/** Stages governed by customizable LLM/extraction Skills (S5 video_gen executes S4 prompts directly via global model settings). */
export const WORKFLOW_SKILL_STAGES = [
  'script_analysis',
  'script_rewrite',
  'asset_extraction',
  'storyboard',
] as const satisfies readonly WorkflowStage[]

export function stageUsesWorkflowSkill(stage: WorkflowStage): boolean {
  return stage !== 'video_gen'
}

// Backwards-friendly stage aliases
export const BATCH_WORKFLOW_STAGES = WORKFLOW_STAGES
export type BatchWorkflowStage = WorkflowStage

export type WorkflowGateMode = 'auto' | 'manual_review'
export type BatchRunMode = 'gated' | 'auto'
export type BatchRunStatus = 'draft' | 'running' | 'waiting_review' | 'completed' | 'failed' | 'paused'
export type BatchItemStatus = 'queued' | 'running' | 'waiting_review' | 'completed' | 'failed' | 'skipped'
export type BatchStageExecutionStatus =
  | 'pending'
  | 'running'
  | 'waiting_review'
  | 'approved'
  | 'completed'
  | 'failed'
  | 'skipped'

export const BATCH_RUN_MODE_VALUES: readonly BatchRunMode[] = ['gated', 'auto']
export const BATCH_RUN_STATUS_VALUES: readonly BatchRunStatus[] = [
  'draft',
  'running',
  'waiting_review',
  'completed',
  'failed',
  'paused',
]
export const BATCH_ITEM_STATUS_VALUES: readonly BatchItemStatus[] = [
  'queued',
  'running',
  'waiting_review',
  'completed',
  'failed',
  'skipped',
]
export const WORKFLOW_GATE_MODE_VALUES: readonly WorkflowGateMode[] = ['auto', 'manual_review']

export interface WorkflowStageMeta {
  stage: WorkflowStage
  code: 'S1' | 'S2' | 'S3' | 'S4' | 'S5'
  label: string
  shortLabel: string
  description: string
  accentToken: string
  defaultGateMode: WorkflowGateMode
  consumesImageCredits?: boolean
  consumesVideoCredits?: boolean
}

export type BatchStageMeta = WorkflowStageMeta

export const WORKFLOW_STAGE_META: Record<WorkflowStage, WorkflowStageMeta> = {
  script_analysis: {
    stage: 'script_analysis',
    code: 'S1',
    label: '剧本解析',
    shortLabel: 'S1 解析',
    description: '支持选择 Gemini 3.8 Flash 或 豆包 Seed 2.1 Pro 多模态理解拆解参考视频（或直接粘贴已有剧本跳过视频解析），沉淀结构化原剧本与节奏钩子',
    accentToken: '--fos-hue-project',
    defaultGateMode: 'manual_review',
  },
  script_rewrite: {
    stage: 'script_rewrite',
    code: 'S2',
    label: '剧本洗稿',
    shortLabel: 'S2 洗稿',
    description: '基于风格 Skill 对原剧本进行爆款改编、冲突强化、带货植入或影视风格迁移，并对比展示改编要点',
    accentToken: '--fos-hue-script',
    defaultGateMode: 'manual_review',
  },
  asset_extraction: {
    stage: 'asset_extraction',
    code: 'S3',
    label: '解析资产 & 出图',
    shortLabel: 'S3 资产',
    description: '提取角色、场景、道具与视觉画风规范，支持按需开启工作区资产库复用，并支持批量出图、单卡重抽与角色音色绑定',
    accentToken: '--fos-hue-asset',
    defaultGateMode: 'manual_review',
    consumesImageCredits: true,
  },
  storyboard: {
    stage: 'storyboard',
    code: 'S4',
    label: '处理分镜',
    shortLabel: 'S4 分镜',
    description: '结合目标视频模型能力自动约束时长与模式，生成含 @资产 提及语法的 Seedance 四层运镜分镜提示词',
    accentToken: '--fos-hue-canvas',
    defaultGateMode: 'manual_review',
  },
  video_gen: {
    stage: 'video_gen',
    code: 'S5',
    label: '批量生视频',
    shortLabel: 'S5 视频',
    description: '按分镜挂载参考图与角色音色提交真实视频任务，支持单镜抽卡多版本（Takes）对比选片与一键展开至无限画布',
    accentToken: '--fos-hue-video',
    defaultGateMode: 'auto',
    consumesVideoCredits: true,
  },
}

export const BATCH_STAGE_META = WORKFLOW_STAGE_META

// ============================================================
// Global Model Config & Per-Stage Parameters
// ============================================================

export type VideoAspectRatio = '9:16' | '16:9' | '3:4' | '4:3' | '1:1' | '21:9' | 'adaptive'
export type ImageAspectRatio = 'auto' | '16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '21:9' | '3:2' | '2:3'
export const IMAGE_ASPECT_RATIO_VALUES: readonly Exclude<VideoAspectRatio, 'adaptive'>[] = [
  '16:9',
  '9:16',
  '1:1',
  '4:3',
  '3:4',
  '21:9',
]
export const ALL_IMAGE_ASPECT_RATIO_VALUES: readonly Exclude<ImageAspectRatio, 'auto'>[] = [
  '16:9',
  '9:16',
  '1:1',
  '4:3',
  '3:4',
  '21:9',
  '3:2',
  '2:3',
]
export const VIDEO_ASPECT_RATIO_VALUES: readonly VideoAspectRatio[] = [
  '9:16',
  '16:9',
  '3:4',
  '4:3',
  '1:1',
  '21:9',
  'adaptive',
]
export type VideoInputMode = 'text' | 'image' | 'firstlastframe'
export type ImageQualityLevel = 'low' | 'medium' | 'high'
export type VideoUnderstandingModelId = 'gemini-3.8-flash' | 'doubao-seed-2-1-pro'

export const VIDEO_UNDERSTANDING_MODEL_VALUES: readonly VideoUnderstandingModelId[] = [
  'gemini-3.8-flash',
  'doubao-seed-2-1-pro',
]

export interface VideoUnderstandingModelOption {
  id: VideoUnderstandingModelId
  label: string
  shortLabel: string
  providerLabel: string
  runtimeModelKey: string
  description: string
}

export const VIDEO_UNDERSTANDING_MODEL_OPTIONS: readonly VideoUnderstandingModelOption[] = [
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.6 Flash',
    shortLabel: 'Gemini 3.6 Flash',
    providerLabel: 'OpenLux · 原生视听理解',
    runtimeModelKey: 'openlux::gemini-3.6-flash',
    description: 'Google 原生音视频理解，同步识别画面动作、人声对白与音效；超过 5 分钟自动分段解析并支持断点续传（最高 2GB / 60 分钟）',
  },
  {
    id: 'doubao-seed-2-1-pro',
    label: '豆包 Seed 2.1 Pro',
    shortLabel: '豆包 Seed 2.1 Pro',
    providerLabel: '火山方舟 · 视频理解',
    runtimeModelKey: 'ark::doubao-seed-2-1-pro-260628',
    description: '火山方舟视频理解，超过 5 分钟自动智能切片分段解析、全局角色对齐与断点续传（最高 2GB / 60 分钟）',
  },
]

export interface WorkflowModelConfig {
  videoUnderstandingModel: VideoUnderstandingModelId
  textModelKey: string
  imageModelKey: string
  videoModelKey: string
  textCreativity: number
  imageAspectRatio: ImageAspectRatio
  imageResolution: string
  imageQuality: ImageQualityLevel
  videoAspectRatio: VideoAspectRatio
  videoResolution: string
  videoDurationSeconds: number
  videoGenerateAudio: boolean
  videoInputMode: VideoInputMode
  visualStyleId?: string | null
  visualStyleName?: string | null
  visualStylePrompt?: string | null
}

export const DEFAULT_WORKFLOW_MODEL_CONFIG: WorkflowModelConfig = {
  videoUnderstandingModel: 'doubao-seed-2-1-pro',
  textModelKey: 'nori::nori-deepseek',
  imageModelKey: 'nori::nori-image-fast',
  videoModelKey: 'nori::wan3.0',
  textCreativity: 0.6,
  imageAspectRatio: '16:9',
  imageResolution: 'auto',
  imageQuality: 'high',
  videoAspectRatio: '9:16',
  videoResolution: '480p',
  videoDurationSeconds: 5,
  videoGenerateAudio: true,
  videoInputMode: 'text',
  visualStyleId: null,
  visualStyleName: null,
  visualStylePrompt: null,
}

/** Default video resolution and preferred model keys for the "Create Work / Create Workflow" step. */
export const CREATE_WORKFLOW_DEFAULT_VIDEO_RESOLUTION = '480p' as const

export const PREFERRED_CREATE_WORKFLOW_TEXT_MODEL_KEYS = [
  'nori::nori-deepseek',
  'openlux::deepseek-v4.1-flash',
  'kuaizi::deepseek-v4-flash',
  'nori::nori-gemini',
  'openlux::gemini-3.6-flash',
  'openlux::gemini-3-flash-preview',
  'openlux::gemini-3.1-flash-lite',
] as const

export const PREFERRED_CREATE_WORKFLOW_IMAGE_MODEL_KEYS = [
  'nori::nori-image-fast',
  'nori::nori-image-mini',
  'openlux::gpt-image-2.5-flare',
  'openlux::gpt-image-2.5-flare-c',
  'nori::nori-image-2.6',
  'openlux::gpt-image-2.6-flare-c',
] as const

export const PREFERRED_CREATE_WORKFLOW_VIDEO_MODEL_KEYS = [
  'nori::wan3.0',
  'topenrouter::wan3.0-video',
] as const

/**
 * Picks the default text LLM for creating a new workflow:
 * prefers DeepSeek Flash (`nori::nori-deepseek` / `deepseek-v4.1-flash` / `deepseek-v4-flash`),
 * then Gemini Flash / viewer fallback / first available.
 */
export function pickCreateWorkflowDefaultTextModelKey(
  models: ReadonlyArray<{ modelKey: string; name?: string | null; available?: boolean }>,
  fallbackPreferred?: string | null,
): string {
  const isAvailable = (model: { available?: boolean }) => model.available !== false
  const exactDeepSeekKeys = [
    'nori::nori-deepseek',
    'openlux::deepseek-v4.1-flash',
    'kuaizi::deepseek-v4-flash',
  ] as const
  for (const key of exactDeepSeekKeys) {
    const exact = models.find((model) => model.modelKey === key && isAvailable(model))
    if (exact) return exact.modelKey
  }
  const fuzzyDeepSeekFlash = models.find((model) => {
    if (!isAvailable(model)) return false
    const hay = `${model.modelKey} ${model.name || ''}`
    return /(?:deepseek.*flash|nori-deepseek(?!-pro))/i.test(hay) && !/-(?:image|tts)/i.test(hay)
  })
  if (fuzzyDeepSeekFlash) return fuzzyDeepSeekFlash.modelKey
  for (const key of PREFERRED_CREATE_WORKFLOW_TEXT_MODEL_KEYS) {
    const exact = models.find((model) => model.modelKey === key && isAvailable(model))
    if (exact) return exact.modelKey
  }
  const fuzzyGeminiFlash = models.find((model) => {
    if (!isAvailable(model)) return false
    const hay = `${model.modelKey} ${model.name || ''}`
    return /(gemini.*flash|nori-gemini)/i.test(hay) && !/-(?:image|tts)/i.test(hay)
  })
  if (fuzzyGeminiFlash) return fuzzyGeminiFlash.modelKey
  if (fallbackPreferred && models.some((model) => model.modelKey === fallbackPreferred && isAvailable(model))) {
    return fallbackPreferred
  }
  const firstAvailable = models.find(isAvailable)
  return firstAvailable?.modelKey
    || models[0]?.modelKey
    || fallbackPreferred
    || PREFERRED_CREATE_WORKFLOW_TEXT_MODEL_KEYS[0]
}

/**
 * Picks the default image model for creating a new workflow:
 * strictly selects the cheapest available image model by `unitPriceCny` / `retailPriceCny`
 * (tie-breaking by `PREFERRED_CREATE_WORKFLOW_IMAGE_MODEL_KEYS`), falling back to preferred keys.
 */
export function pickCreateWorkflowDefaultImageModelKey(
  models: ReadonlyArray<{
    modelKey: string
    name?: string | null
    available?: boolean
    unitPriceCny?: number | null
    retailPriceCny?: number | null
  }>,
  fallbackPreferred?: string | null,
): string {
  const isAvailable = (model: { available?: boolean }) => model.available !== false
  const readPrice = (model: { unitPriceCny?: number | null; retailPriceCny?: number | null }): number | null => {
    const raw = typeof model.unitPriceCny === 'number' ? model.unitPriceCny : model.retailPriceCny
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null
  }
  const prefRank = (key: string): number => {
    const idx = PREFERRED_CREATE_WORKFLOW_IMAGE_MODEL_KEYS.indexOf(
      key as (typeof PREFERRED_CREATE_WORKFLOW_IMAGE_MODEL_KEYS)[number],
    )
    return idx >= 0 ? idx : 999
  }

  const pricedAvailable = models
    .filter((model) => isAvailable(model) && readPrice(model) !== null)
    .map((model, idx) => ({ model, price: readPrice(model)!, idx }))
  if (pricedAvailable.length > 0) {
    pricedAvailable.sort((a, b) => {
      if (Math.abs(a.price - b.price) >= 0.001) return a.price - b.price
      const rankDiff = prefRank(a.model.modelKey) - prefRank(b.model.modelKey)
      return rankDiff !== 0 ? rankDiff : a.idx - b.idx
    })
    return pricedAvailable[0].model.modelKey
  }

  for (const key of PREFERRED_CREATE_WORKFLOW_IMAGE_MODEL_KEYS) {
    const exact = models.find((model) => model.modelKey === key && isAvailable(model))
    if (exact) return exact.modelKey
  }
  if (fallbackPreferred && models.some((model) => model.modelKey === fallbackPreferred && isAvailable(model))) {
    return fallbackPreferred
  }
  const firstAvailable = models.find(isAvailable)
  return firstAvailable?.modelKey
    || models[0]?.modelKey
    || fallbackPreferred
    || PREFERRED_CREATE_WORKFLOW_IMAGE_MODEL_KEYS[0]
}

/**
 * Picks the default video model for creating a new video workflow work:
 * prefers Wan 3.0 when available for the current viewer, and gracefully falls back
 * to the viewer's configured default or first available model otherwise.
 */
export function pickCreateWorkflowDefaultVideoModelKey(
  models: ReadonlyArray<{ modelKey: string; name?: string | null; available?: boolean; configured?: boolean; runtimeModelKey?: string | null }>,
  fallbackPreferred?: string | null,
): string {
  const isAvailable = (model: { available?: boolean; configured?: boolean }) => model.available !== false && model.configured !== false
  const special = models.find(m => isAvailable(m) && /^(?:nori|bopbop)::happywan-nv$/i.test(m.runtimeModelKey || m.modelKey))
    ?? models.find(m => isAvailable(m) && /happy\s*wan\s*[（(·-]?\s*特价版/i.test(m.name || ''))
  if (special) return special.modelKey
  for (const key of PREFERRED_CREATE_WORKFLOW_VIDEO_MODEL_KEYS) {
    const exact = models.find((model) => model.modelKey === key && isAvailable(model))
    if (exact) return exact.modelKey
  }
  const standardWan3 = models.find((model) => {
    if (!isAvailable(model)) return false
    const haystack = `${model.modelKey} ${model.name || ''}`
    return /(?:^|[^a-z0-9])wan\s*3(?:\.0)?(?:[^a-z0-9]|$)/i.test(haystack)
      && !/prime|value/i.test(haystack)
  })
  if (standardWan3) return standardWan3.modelKey
  const anyWan3 = models.find((model) =>
    isAvailable(model) && /wan\s*3(?:\.0)?/i.test(`${model.modelKey} ${model.name || ''}`),
  )
  if (anyWan3) return anyWan3.modelKey
  if (fallbackPreferred && models.some((model) => model.modelKey === fallbackPreferred && isAvailable(model))) {
    return fallbackPreferred
  }
  const firstAvailable = models.find(isAvailable)
  return firstAvailable?.modelKey
    || models[0]?.modelKey
    || fallbackPreferred
    || PREFERRED_CREATE_WORKFLOW_VIDEO_MODEL_KEYS[0]
}

export type SkillSourceMode = 'skill_package' | 'system_prompt'

export interface ScriptAnalysisStageParams {
  skillSource?: SkillSourceMode
  videoUnderstandingModel?: VideoUnderstandingModelId
  samplingPreset?: 'standard' | 'detailed' | 'fast'
  detectSceneCuts?: boolean
  customInstruction?: string
  targetStage?: 'script_rewrite' | 'asset_extraction' | null
}

export const WORKFLOW_TARGET_DURATION_MIN_SEC = 5
export const WORKFLOW_TARGET_DURATION_MAX_SEC = 3600
/** Default single-shot duration ceiling (seconds) for workflow storyboard & video generation unless overridden or bounded lower by the selected video model. */
export const DEFAULT_WORKFLOW_MAX_SHOT_DURATION_SEC = 15

export interface ScriptRewriteStageParams {
  skillSource?: SkillSourceMode
  rewriteIntensity?: 'light' | 'medium' | 'heavy'
  /**
   * Target total duration in seconds.
   * - Positive number: explicit preset or custom target duration (`5..3600`).
   * - `null`: explicitly follow source video / S1 original script duration (overrides any saved `durationTargetSec` or preset defaults).
   * - `undefined`: omitted (inherits template / item defaults, otherwise follows source).
   */
  targetDurationSec?: number | null
  tone?: string
  /** Whether S2 script rewrite should replace the original product with a specified e-commerce product. */
  replaceProduct?: boolean
  /** Explicit user toggle: false = pure drama (disable commerce gates & product lock); true = commerce video. */
  isCommerceVideo?: boolean
  /** User-confirmed original product names from S1 props / manual entry. */
  selectedSourceProducts?: string[]
  productBrief?: {
    productName?: string
    sellingPoints?: string[]
    hookAngle?: string
    ctaText?: string
  }
  customInstruction?: string
  /** Optional 1-based chapter indices from a segmented long video; empty/omitted rewrites the full drama. */
  chapterIndices?: number[]
  /** Manual resolution for S2 bible-stage product protection failures (restore original names or waive selected terms). */
  bibleProtectionResolution?: {
    mode: 'restore' | 'waive'
    exemptProtectedNames?: string[]
  }
}

export interface AssetExtractionStageParams {
  skillSource?: SkillSourceMode
  artStyle?: string
  preferWorkspaceReuse?: boolean
  autoGenerateImages?: boolean
  /**
   * @deprecated Asset extraction no longer caps asset counts per kind.
   * Retained strictly for backward compatibility with legacy persisted snapshots.
   */
  maxAssetsPerKind?: number
  customInstruction?: string
}

export type StoryboardMode = 'strict' | 'director' | 'free'
export interface StoryboardStageParams {
  boardMode?: StoryboardMode
  clipStrategy?: 'fill' | 'auto' | 'range'
  clipMinSec?: number | null
  clipMaxSec?: number | null
  boardTargetSec?: number | null
  skillSource?: SkillSourceMode
  targetShotCount?: number
  pacingStyle?: string
  maxShotDurationSec?: number | null
  enforceMaxShotDurationSec?: boolean
  customInstruction?: string
}

export interface VideoGenStageParams {
  videoModelKey?: string
  aspectRatio?: VideoAspectRatio
  resolution?: string
  durationSeconds?: number
  generateAudio?: boolean
  inputMode?: VideoInputMode
  promptExtend?: boolean
  referenceSyntax?: 'auto' | 'seedance' | 'wan'
  customInstruction?: string
}

export interface WorkflowStageParamsMap {
  script_analysis?: ScriptAnalysisStageParams
  script_rewrite?: ScriptRewriteStageParams
  asset_extraction?: AssetExtractionStageParams
  storyboard?: StoryboardStageParams
  video_gen?: VideoGenStageParams
}

export type StageParams =
  | ScriptAnalysisStageParams
  | ScriptRewriteStageParams
  | AssetExtractionStageParams
  | StoryboardStageParams
  | VideoGenStageParams

// ============================================================
// Skill & Template Definitions (Immutable Versioned Skills)
// ============================================================

export interface WorkflowSkillFewShotExample {
  title: string
  input: string
  output: string
}

export interface WorkflowSkillModelPreferences {
  llmModelKey?: string
  imageModelKey?: string
  videoModelKey?: string
  temperature?: number
  aspectRatio?: VideoAspectRatio
  resolution?: string
  durationSeconds?: number
  generateAudio?: boolean
  promptExtend?: boolean
  defaultStageParams?: Record<string, unknown> | null
}

export interface WorkflowSkillQcRules {
  maxChars?: number
  minShots?: number
  maxShots?: number
  maxShotDurationSec?: number
  requiredKeywords?: string[]
  forbiddenKeywords?: string[]
  checklist?: string[]
}

export type WorkflowSkillFileCategory = 'skill_md' | 'scripts' | 'references' | 'assets' | 'other'

export interface WorkflowSkillPackageMetadata {
  name: string
  description: string
  slug: string
  stage: WorkflowStage
  track?: string
  version?: number
  /** Optional progressive-disclosure runtime hint ('auto' | 'progressive_tools' | 'inline') */
  executionMode?: 'auto' | 'progressive_tools' | 'inline'
  /** Optional arbitrary extra metadata keys parsed from SKILL.md YAML frontmatter */
  extra?: Record<string, string>
}

export interface WorkflowSkillPackageEntry {
  path: string
  category: WorkflowSkillFileCategory
  content: string
  summary?: string
}

/**
 * Standard Agent Skill directory layout:
 * ```
 * <slug>/
 * ├── SKILL.md          # Required: YAML metadata + core instructions
 * ├── scripts/          # Optional: executable validation / calculation helpers (e.g. helper.py)
 * ├── references/       # Optional: deep domain rules loaded progressively by LLM
 * ├── assets/           # Optional: templates, schemas, few-shot fixtures
 * └── ...               # Optional: arbitrary custom subdirectories/files
 * ```
 */
export interface WorkflowSkillPackage {
  /** Root directory name (defaults to slug) */
  dirName: string
  /** Parsed SKILL.md YAML frontmatter metadata */
  frontmatter: WorkflowSkillPackageMetadata
  /** Markdown instruction body from SKILL.md (excluding frontmatter) */
  instructions: string
  /** Full raw SKILL.md content */
  skillMd: string
  /** Relative POSIX path -> UTF-8 file content across SKILL.md, scripts/, references/, assets/, ... */
  files: Record<string, string>
}

export interface WorkflowSkillPackageInput {
  dirName?: string
  files: Record<string, string>
}

export interface WorkflowSkillDTO {
  id: string
  userId: string | null
  isBuiltin: boolean
  slug: string
  name: string
  track: string
  stage: WorkflowStage
  version: number
  parentSkillId: string | null
  changeNote: string | null
  isDefault: boolean
  description: string | null
  systemPrompt: string
  fewShotExamples: WorkflowSkillFewShotExample[]
  outputSchema: Record<string, unknown> | null
  modelPreferences: WorkflowSkillModelPreferences | null
  qcRules: WorkflowSkillQcRules | null
  skillPackage?: WorkflowSkillPackage | null
  supportsStagedReview?: boolean
  requiresPacingReview?: boolean
  supportsRefinement?: boolean
  persistedPackage?: boolean
  packageOrigin?: 'stored' | 'builtin' | 'generated'
  executionSource?: SkillSourceMode
  createdAt: string
  updatedAt: string
}

export interface WorkflowTemplateStageConfig {
  stage: WorkflowStage
  label: string
  skillSlug: string
  skillId?: string | null
  gateMode: WorkflowGateMode
  enabled: boolean
  modelKey?: string | null
  options?: Record<string, unknown> | null
}

export interface WorkflowTemplateDTO {
  id: string
  userId: string | null
  isBuiltin: boolean
  slug: string
  name: string
  track: string
  description: string | null
  stages: WorkflowTemplateStageConfig[]
  isDefault: boolean
  createdAt: string
  updatedAt: string
}

export interface WorkflowTemplateSnapshot extends WorkflowTemplateDTO {
  modelConfig: WorkflowModelConfig
  stageParams: WorkflowStageParamsMap
}

export interface SkillRefineProposal {
  skillId: string
  skillSlug: string
  baseVersion: number
  stage: WorkflowStage
  changeSummary: string[]
  nextName?: string
  nextDescription?: string | null
  nextSystemPrompt: string
  nextFewShotExamples: WorkflowSkillFewShotExample[]
  nextQcRules: WorkflowSkillQcRules | null
  nextModelPreferences: WorkflowSkillModelPreferences | null
  nextSkillPackage?: WorkflowSkillPackage | null
  changeNote: string
  modelKey: string
}

// ============================================================
// Batch Item Inputs & 5-Stage Artifact Contracts
// ============================================================

export type BatchItemSourceType = 'video' | 'pasted_script'

export interface BatchItemInputPayload {
  sourceType?: BatchItemSourceType
  // Option A: Start from an uploaded or library video
  sourceVideoMaterialId?: string | null
  sourceVideoStorageKey?: string | null
  sourceVideoUrl?: string | null
  sourceVideoFileName?: string | null
  sourceVideoDurationSec?: number | null
  // Option B: Skip video analysis and paste/import an existing script directly
  skipVideoAnalysis?: boolean
  /** Optional: when importing an existing script directly, skip S2 script rewrite and jump straight to S3 asset extraction. */
  skipScriptRewrite?: boolean
  pastedScript?: string | null
  // Optional creative / commerce brief metadata
  aspectRatio?: VideoAspectRatio
  durationTargetSec?: number
  styleNotes?: string
  productName?: string
  sellingPoints?: string[]
  hookAngle?: string
  ctaText?: string
  extraNotes?: string
  // Pre-bound workspace material IDs (optional)
  referenceMaterialIds?: string[]
}

export interface WorkflowQcViolation {
  rule: string
  message: string
  path: string
}

export interface WorkflowQcReport {
  status: 'passed' | 'warning' | 'failed'
  violations: WorkflowQcViolation[]
  retryCount: number
  checkedAt: string
}

// Stage 1: script_analysis -> OriginalScriptArtifact
export const SCRIPT_DIALOGUE_DELIVERIES = [
  'dialogue',
  'offscreen',
  'voiceover',
  'inner_monologue',
  'group',
] as const

export type ScriptDialogueDelivery = (typeof SCRIPT_DIALOGUE_DELIVERIES)[number]

export const SCRIPT_DIALOGUE_DELIVERY_LABELS: Record<ScriptDialogueDelivery, string> = {
  dialogue: '对白',
  offscreen: '画外音',
  voiceover: '旁白',
  inner_monologue: '内心独白',
  group: '群杂',
}

export const SCRIPT_DIALOGUE_SPANS = [
  'single',
  'continues_from_prev',
  'continues_to_next',
  'cross_beat',
] as const

export type ScriptDialogueSpan = (typeof SCRIPT_DIALOGUE_SPANS)[number]

export const SCRIPT_DIALOGUE_SPAN_LABELS: Record<ScriptDialogueSpan, string> = {
  single: '单镜',
  continues_from_prev: '承接上镜',
  continues_to_next: '延续下镜',
  cross_beat: '跨多镜',
}

export interface ScriptDialogueLine {
  /** 说话人称谓（角色名、旁白、画外音、众人等） */
  speaker: string
  /** 逐字台词文本（不含「说话人：」前缀） */
  text: string
  /** 发声方式：镜头内对白 / 画外音(OS) / 旁白(VO) / 内心独白 / 群杂 */
  delivery: ScriptDialogueDelivery
  /** 跨镜头衔接标记：单镜完整 / 承接上镜 / 延续下镜 / 跨多镜连续 */
  span?: ScriptDialogueSpan
  /** 可选语气或情绪标注（如「冷笑」「低声」「哽咽」） */
  emotion?: string
  /** 可选行级精确时间锚点（秒，用于一镜多台词精确定位） */
  startSec?: number | null
  endSec?: number | null
}

export interface OriginalScriptBeat {
  cuts?: Cut[]
  explicitTiming?: boolean
  directions?: Record<string, string>
  beatIndex: number
  startSec?: number | null
  endSec?: number | null
  timecode?: string
  location?: string
  sceneHeading: string
  visualAction: string
  /** 兼容汇总字段：由 dialogueLines 中对白/画外音/群杂行自动同步聚合 */
  dialogue: string
  /** 兼容汇总字段：由 dialogueLines 中旁白/内心独白行自动同步聚合 */
  voiceover?: string
  /** 结构化台词数组：完整表达一镜多台词、说话人、发声方式与跨镜头衔接 */
  dialogueLines?: ScriptDialogueLine[]
  sfxOrMusic?: string
  hookNote?: string
}

export interface OriginalScriptChapter {
  chapterIndex: number
  title: string
  startSec: number
  endSec: number
  timecode: string
  summary: string
  beatStartIndex: number
  beatEndIndex: number
}

export interface LongVideoMeta {
  segmented: boolean
  videoEngine: VideoUnderstandingModelId
  segmentCount: number
  resumedSegments: number
  durationSec: number
  overlapSec: number
  mergeModelKey?: string | null
  characterAliases?: Record<string, string>
}

export interface LongVideoSegmentCheckpoint {
  segmentIndex: number
  startSec: number
  endSec: number
  coreStartSec: number
  coreEndSec: number
  status: 'completed' | 'failed'
  title?: string
  summary?: string
  genre?: string
  hookAnalysis?: string
  characters?: Array<{
    name: string
    role: string
    traits: string
    visualNote?: string
  }>
  locations?: Array<{
    name: string
    description: string
  }>
  props?: Array<{
    name: string
    description: string
  }>
  beats: OriginalScriptBeat[]
  cutHints?: number[]
  model?: string
  usage?: { inputTokens: number; outputTokens: number }
  completedAt?: string
  error?: string
}

export interface LongVideoAnalysisCheckpoint {
  version: 1
  storageKey: string
  videoEngine: VideoUnderstandingModelId
  durationSec: number
  segmentCount: number
  planHash: string
  segments: Record<string, LongVideoSegmentCheckpoint>
  updatedAt: string
}

export interface LongVideoProgressSummary {
  mode: 'segmented'
  totalSegments: number
  completedSegments: number
  failedSegments: number
  currentPhase: 'downloading' | 'slicing' | 'analyzing' | 'merging' | 'completed'
  durationSec: number
  updatedAt: string
}

export interface OriginalScriptArtifact {
  groupIssue?: string
  sourceMode: 'video_analysis' | 'pasted_script'
  title: string
  summary: string
  genre?: string
  estimatedDurationSec: number
  hookAnalysis?: string
  characters: Array<{
    name: string
    role: string
    traits: string
    visualNote?: string
  }>
  locations: Array<{
    name: string
    description: string
  }>
  props: Array<{
    name: string
    description: string
  }>
  beats: OriginalScriptBeat[]
  chapters?: OriginalScriptChapter[]
  longVideoMeta?: LongVideoMeta
  fullScriptText: string
  editedScriptText?: string
  qc?: WorkflowQcReport
  cutHints?: number[]
  arkFileId?: string | null
  arkModel?: string | null
  rawAnalysisText?: string | null
}

// Stage 2: script_rewrite -> RewrittenScriptArtifact
export interface RewrittenScriptScene {
  sceneIndex: number
  sourceBeatId?: string
  location: string
  beat: string
  visualAction: string
  dialogue: string
  voiceover?: string
  onscreenText?: string
  highlightNote?: string
  durationSec: number
}

export interface RewrittenScriptArtifact {
  title: string
  styleTag: string
  rewriteSummary: string
  changeHighlights: string[]
  hookLine3s: string
  estimatedDurationSec: number
  conflictArc: {
    hook: string
    escalation: string
    twistOrReveal: string
    climaxOrDemo: string
    ctaOrEnding: string
  }
  characters: Array<{
    name: string
    role: string
    persona: string
    voiceTone: string
  }>
  scenes: RewrittenScriptScene[]
  fullScriptText: string
  qc?: WorkflowQcReport
}

// Stage 3: asset_extraction -> AssetsArtifact (character | location | prop + versions[])
export type WorkflowAssetKind = 'character' | 'location' | 'prop'
export type WorkflowAssetImageStatus = 'pending' | 'reused' | 'queued' | 'processing' | 'ready' | 'failed'

export interface WorkflowAssetImageVersion {
  versionIndex: number
  materialId?: string | null
  toolboxAssetId?: string | null
  taskId?: string | null
  imageUrl?: string | null
  storageKey?: string | null
  prompt: string
  modelKey?: string | null
  aspectRatio: string
  resolution?: string | null
  source: 'generated' | 'workspace_reused' | 'manual_bound'
  status: WorkflowAssetImageStatus
  errorMessage?: string | null
  createdAt: string
}

export const LOCATION_REVERSE_ANGLE_PROMPT = [
  '基于参考图生成同一空间的反打视角：相机移动到原视角的正对面，朝原相机所在方向拍摄，呈现原相机背后原本不可见的那半个空间。该侧可能是墙面、窗、门洞，也可能是继续延伸的开放区域，依据原图的光影方向、镜面与玻璃中的反射、家具朝向、地面拼缝与吊顶灯具的延伸线判断，不得默认为一堵墙；若原图有直射光却看不到光源，应结合投影方向判断光源位于画外何处，仅当证据指向原相机背后时，反打图才呈现对应的窗、门洞或其他光源。',
  '保持一致：空间的整体风格、装修档次、材质与色调、光源位置与色温、时间与氛围、镜头焦段、相机视高与透视强弱保持一致，并按照新机位重新建立透视关系。',
  '保持连续：两个机位都能看到的部分（地面、顶面、两侧侧墙的重叠段、两机位之间的物体）与原图一致；原图中可见且空置的地面与墙面不得新增物体；按新机位重新计算各元素的左右位置，原图左侧墙在反打图中成为右侧墙，墙上的门窗与陈设跟着墙走，不得对调两面侧墙。这是三维空间的重新投影，不是对原图进行镜像或翻转。',
  '合理推断：只在原图完全不可见的区域推断门窗、家具与陈设布局，需符合原图可推断出的空间结构与布局逻辑，风格与原图统一；开放或半开放空间不得在近处凭空立墙截断，应保持原图可推断的通透关系，延续原功能区或呈现有证据支持的相邻区域。',
  '禁止：直接镜像或左右翻转原图；复刻原图构图；把原图中已可见的主体作为本图画面中心；无空间证据时默认生成一面正对镜头、平铺满画面的实墙。',
].join('\n')

export interface WorkflowAssetItem {
  id: string
  kind: WorkflowAssetKind
  name: string
  aliases: string[]
  roleOrUsage: string
  description: string
  voiceProfile?: string
  voiceMaterialId?: string | null
  voiceMaterialTitle?: string | null
  voiceMaterialUrl?: string | null
  imagePrompt: string
  aspectRatio: Exclude<ImageAspectRatio, 'auto'> | VideoAspectRatio
  aspectRatioCustomized?: boolean
  /** Optional source asset ID when derived from an existing asset (e.g., character causal variant or location reverse-angle view). */
  sourceAssetId?: string | null
  /** Optional reference image (storageKey or URL) passed to image-to-image generation and retries. */
  referenceImageUrl?: string | null
  /** True when batch generation deferred this variant until its `sourceAssetId` base asset finishes generating. */
  awaitingSourceAsset?: boolean
  /** Actor who originally initiated Wave 1 generation, used to bill Wave 2 variant cascade accurately. */
  requestedByActorId?: string | null
  status: WorkflowAssetImageStatus
  materialId?: string | null
  imageUrl?: string | null
  storageKey?: string | null
  toolboxAssetId?: string | null
  taskId?: string | null
  errorMessage?: string | null
  versions: WorkflowAssetImageVersion[]
  selectedVersionIndex: number
}

export interface AssetsArtifact {
  styleBible: string
  colorPalette: string
  lightingDirection: string
  items: WorkflowAssetItem[]
  readyCount: number
  totalCount: number
  pendingCount: number
  failedCount: number
  qc?: WorkflowQcReport
}

// Stage 4: storyboard -> StoryboardArtifact (shots[] + referencedAssetIds[] + @mention prompts)
export interface StoryboardShotItem {
  sourceShotIds?: string[]
  shotId: string
  shotIndex: number
  sceneIndex: number
  sceneEndIndex?: number
  title: string
  durationSec: number
  shotType: string
  cameraMovement: string
  visualDescription: string
  firstFramePrompt?: string
  videoPrompt: string
  dialogue?: string
  onscreenText?: string
  referencedAssetIds: string[]
  referencedAssetNames: string[]
  inputMode: VideoInputMode
  negativeConstraints: string
}

export interface StoryboardArtifact {
  aspectRatio: VideoAspectRatio
  totalDurationSec: number
  pacingStyle: string
  videoModelKey: string
  supportsFirstLastFrame: boolean
  allowedDurationRange: { min: number; max: number }
  shots: StoryboardShotItem[]
  qc?: WorkflowQcReport
}

// Stage 5: video_gen -> VideoGenArtifact (shots[] + takes[] + selectedTakeIndex)
export type VideoTakeStatus = 'pending' | 'queued' | 'processing' | 'ready' | 'failed'

export interface VideoShotTake {
  sourceVersion?: string
  acceptedVersion?: string
  takeIndex: number
  taskId?: string | null
  assetId?: string | null
  materialId?: string | null
  videoUrl?: string | null
  storageKey?: string | null
  posterUrl?: string | null
  prompt: string
  modelKey: string
  inputMode: VideoInputMode
  aspectRatio: VideoAspectRatio
  resolution: string
  durationSec: number
  generateAudio: boolean
  status: VideoTakeStatus
  errorMessage?: string | null
  submittedAt: string
  completedAt?: string | null
}

export interface VideoGenShotOverride {
  videoModelKey?: string
  durationSeconds?: number
  prompt?: string
  inputMode?: VideoInputMode
  generateAudio?: boolean
}

export interface VideoGenShotEntry {
  shotId: string
  shotIndex: number
  title: string
  durationSec: number
  prompt: string
  referencedAssetIds: string[]
  takes: VideoShotTake[]
  selectedTakeIndex: number
}

export type WorkflowExportKind = 'final_mp4' | 'jianying_project' | 'clips_zip'

export interface WorkflowExportRecord {
  kind: WorkflowExportKind
  taskId: string | null
  status: 'queued' | 'processing' | 'ready' | 'failed'
  progress?: number
  fingerprint: string
  burnSubtitles?: boolean
  storageKey?: string | null
  materialId?: string | null
  fileName?: string | null
  fileSizeBytes?: number | null
  durationMs?: number | null
  clipCount?: number | null
  warning?: string | null
  error?: string | null
  createdAt: string
  completedAt?: string | null
}

export interface VideoGenArtifact {
  archivedShots?: VideoGenShotEntry[]
  modelKey: string
  aspectRatio: VideoAspectRatio
  resolution: string
  generateAudio: boolean
  inputMode: VideoInputMode
  shots: VideoGenShotEntry[]
  readyCount: number
  totalCount: number
  pendingCount: number
  failedCount: number
  exports?: Partial<Record<WorkflowExportKind, WorkflowExportRecord>>
  qc?: WorkflowQcReport
}

// ============================================================
// Batch Item & Run State Contracts
// ============================================================

export interface BatchStageState {
  executionEngine?: import('./stage-engine').StageEngine
  status: BatchStageExecutionStatus
  skillSlug: string
  skillId?: string | null
  skillName?: string | null
  skillVersion?: number
  qcStatus?: WorkflowQcReport['status']
  qcReport?: WorkflowQcReport
  attempt?: number
  modelKey?: string | null
  startedAt?: string | null
  finishedAt?: string | null
  durationMs?: number | null
  error?: string | null
  reviewNote?: string | null
  /** Execution token owned specifically by this stage so concurrent async updates in other stages cannot invalidate it. */
  executionKey?: string | null
  taskIds?: string[]
  /** Append-only audit trail of all historical media task IDs across reruns so cost totals never drop prior billed tasks. */
  historicalTaskIds?: string[]
  stale?: boolean
  staleReason?: string | null
  trialPending?: boolean
  /** Token usage of the latest LLM/vision execution of this stage. */
  usage?: WorkflowStageUsage
  /** Catalog-priced CNY cost of the latest execution (absent when the model is unpriced). */
  costCny?: number
  /** Cumulative CNY cost across every execution of this stage, including regenerations. */
  costCnyTotal?: number
  /** Lightweight segmented analysis progress summary for long videos (> 5 min). */
  storyboardProgressAt?: string | null
  longVideoProgress?: LongVideoProgressSummary | null
}

export interface WorkflowStageUsage {
  inputTokens: number
  outputTokens: number
  calls: number
}

export type BatchCostBasis = 'charged' | 'frozen' | 'estimated'

export interface BatchTaskCostEntry {
  cny: number
  basis: BatchCostBasis
}

export interface BatchItemCostDTO {
  total: number
  byStage: Record<WorkflowStage, number>
  /** Portion of `byStage[stage]` still frozen/quoted for in-flight async tasks of that stage. */
  pendingByStage?: Record<WorkflowStage, number>
}

export interface BatchItemEstimateDTO {
  stages: Record<WorkflowStage, number | null>
  assetImages: number | null
  /** Rough cost of generating a single asset image with the current image model config. */
  singleAssetImage?: number | null
  /** Rough cost of generating one video take for each shot in this item (keyed by shotId). */
  videoPerShot?: Record<string, number | null>
  /** Rough cost of generating one video take by duration seconds (for live UI duration tweaks). */
  videoByDuration?: Record<number, number | null>
  /** Rough cost of generating one take for every shot in this item (used by 全部再抽一版). */
  videoAllShots?: number | null
}

export interface BatchRunCostDTO {
  rollbackTaskIds?: string[]
  currency: 'CNY'
  total: number
  byStage: Record<WorkflowStage, number>
  items: Record<string, BatchItemCostDTO>
  taskCosts: Record<string, BatchTaskCostEntry>
  /** Per item, the rough cost of (re)running each stage with the current model config; null when unpriced. */
  estimates: Record<string, BatchItemEstimateDTO>
  /** Portion of `total` that is still a quote (frozen/estimated), not a settled charge. */
  pendingCny: number
  unpricedModels: string[]
  generatedAt: string
}

export type BatchItemStageState = BatchStageState

export interface BatchItemStageOutputs {
  assetScriptKey?: string
  pacingReviewedKey?: string
  boardMerges?: import('./board-merge').BoardMerge[]
  refinements?: import('./shot-refinement').Refinement[]
  boardReview?: import('./board-direction').BoardReview
  boardReviewHistory?: import('./board-direction').BoardReview[]
  storyboardAssetKey?: string
  rewriteReview?: import('./rewrite-review').RewriteReview
  rewriteHistory?: import('./rewrite-revision').RewriteHistory[]
  rewriteRevision?: import('./rewrite-revision').RevisionResult
  packageReports?: Partial<Record<WorkflowStage, import('./package-agent').PackageAudit>>
  packageFailures?: Partial<Record<WorkflowStage, import('./package-agent').PackageAudit>>
  packageFallback?: Partial<Record<WorkflowStage, { executionKey: string; state: BatchStageState }>>
  script_analysis?: OriginalScriptArtifact
  legacyBoardCheckpoint?: import('./legacy-board-checkpoint').LegacyBoardCheckpoint
  longVideoCheckpoint?: LongVideoAnalysisCheckpoint | null
  script_rewrite?: RewrittenScriptArtifact
  asset_extraction?: AssetsArtifact
  storyboard?: StoryboardArtifact
  video_gen?: VideoGenArtifact
  canvasId?: string | null
}

export interface BatchItemDTO {
  id: string
  batchRunId: string
  revision?: number
  executionKey?: string | null
  index: number
  title: string
  inputPayload: BatchItemInputPayload
  currentStage: WorkflowStage
  status: BatchItemStatus
  stageStates: Record<WorkflowStage, BatchStageState>
  stageOutputs: BatchItemStageOutputs
  errorMessage: string | null
  hasPendingAsyncTasks: boolean
  createdAt: string
  updatedAt: string
}

export interface BatchRunDTO {
  id: string
  userId: string
  createdById: string
  workId: string | null
  projectId: string
  templateId: string
  templateSnapshot: WorkflowTemplateSnapshot
  modelConfig: WorkflowModelConfig
  modelDisplayNames?: Record<string, string>
  title: string
  track: string
  runMode: BatchRunMode
  status: BatchRunStatus
  totalItems: number
  completedItems: number
  failedItems: number
  hasPendingAsyncTasks: boolean
  createdAt: string
  updatedAt: string
  items?: BatchItemDTO[]
}

// ============================================================
// API Input / Response Contracts
// ============================================================

export interface CreateWorkflowSkillInput {
  slug?: string
  name: string
  track?: string
  stage: WorkflowStage
  description?: string | null
  systemPrompt: string
  fewShotExamples?: WorkflowSkillFewShotExample[]
  outputSchema?: Record<string, unknown> | null
  modelPreferences?: WorkflowSkillModelPreferences | null
  qcRules?: WorkflowSkillQcRules | null
  skillPackage?: WorkflowSkillPackageInput | WorkflowSkillPackage | null
  isDefault?: boolean
  cloneFromSkillId?: string | null
  parentSkillId?: string | null
  changeNote?: string | null
}

export interface UpdateWorkflowSkillInput {
  name?: string
  description?: string | null
  systemPrompt?: string
  fewShotExamples?: WorkflowSkillFewShotExample[]
  outputSchema?: Record<string, unknown> | null
  modelPreferences?: WorkflowSkillModelPreferences | null
  qcRules?: WorkflowSkillQcRules | null
  skillPackage?: WorkflowSkillPackageInput | WorkflowSkillPackage | null
  isDefault?: boolean
  changeNote?: string | null
}

export interface PublishWorkflowSkillVersionInput {
  name?: string
  description?: string | null
  systemPrompt?: string
  fewShotExamples?: WorkflowSkillFewShotExample[]
  outputSchema?: Record<string, unknown> | null
  modelPreferences?: WorkflowSkillModelPreferences | null
  qcRules?: WorkflowSkillQcRules | null
  skillPackage?: WorkflowSkillPackageInput | WorkflowSkillPackage | null
  isDefault?: boolean
  changeNote?: string | null
}

export interface CreateWorkflowTemplateInput {
  slug?: string
  name: string
  track?: string
  description?: string | null
  stages: WorkflowTemplateStageConfig[]
  isDefault?: boolean
  cloneFromTemplateId?: string | null
}

export interface UpdateWorkflowTemplateInput {
  name?: string
  description?: string | null
  stages?: WorkflowTemplateStageConfig[]
  isDefault?: boolean
}

export interface BatchRunItemSeedInput {
  title?: string
  input: BatchItemInputPayload
}

export interface CreateBatchRunInput {
  projectId: string
  workId?: string | null
  templateId?: string | null
  track?: string | null
  title?: string
  runMode?: BatchRunMode
  modelConfig?: Partial<WorkflowModelConfig> | null
  stageSkillOverrides?: Record<string, string> | null
  stageParams?: WorkflowStageParamsMap | null
  items?: BatchRunItemSeedInput[]
}

export interface CreateInitialBatchRunForProjectInput {
  templateId?: string | null
  track?: string | null
  runMode?: BatchRunMode
  title?: string | null
  modelConfig?: Partial<WorkflowModelConfig> | null
  stageSkillOverrides?: Record<string, string> | null
  stageParams?: WorkflowStageParamsMap | null
  items?: BatchRunItemSeedInput[] | null
  // Backwards-friendly single-entry shortcut fields
  pastedScript?: string | null
  skipScriptRewrite?: boolean
  sourceVideoMaterialId?: string | null
  sourceVideoStorageKey?: string | null
  sourceVideoUrl?: string | null
  sourceVideoFileName?: string | null
  initialProduct?: Record<string, unknown> | null
  hookAngles?: string[] | null
}

export interface UpdateBatchRunInput {
  title?: string
  runMode?: BatchRunMode
  status?: 'paused' | 'running' | 'draft'
  modelConfig?: Partial<WorkflowModelConfig> | null
  stageSkillOverrides?: Record<string, string> | null
  stageGateOverrides?: Partial<Record<WorkflowStage, WorkflowGateMode>> | null
  stageParams?: WorkflowStageParamsMap | null
}

export interface RunBatchItemStageInput {
  stage: WorkflowStage
  expectedRevision?: number
  skillIdOverride?: string | null
  skillSlugOverride?: string | null
  stageParamsOverride?: StageParams | null
  forceRerun?: boolean
  /** Optional stage-5 subset of shotIds to re-roll (appends takes[]). */
  shotIds?: string[]
  /** Optional stage-1 inline pasted script override. */
  pastedScript?: string | null
  /** Optional target stage when skipping Stage 1 video analysis via pasted script (e.g. 'script_rewrite' or 'asset_extraction'). */
  targetStage?: WorkflowStage | null
  /** Optional stage-1 inline video source override. */
  sourceVideoMaterialId?: string | null
  sourceVideoStorageKey?: string | null
  sourceVideoUrl?: string | null
  sourceVideoFileName?: string | null
}

export interface ReviewBatchItemStageInput {
  stage: WorkflowStage
  expectedRevision?: number
  action: 'approve' | 'reject' | 'save_draft'
  editedOutput?: Record<string, unknown> | null
  reviewNote?: string | null
  clearStale?: boolean
}

export interface StageSkillDraftPatch {
  name?: string
  systemPrompt?: string
  fewShotExamples?: WorkflowSkillFewShotExample[]
  qcRules?: WorkflowSkillQcRules | null
  modelPreferences?: WorkflowSkillModelPreferences | null
  skillPackage?: WorkflowSkillPackageInput | WorkflowSkillPackage | null
}

export interface RunStageSkillTrialInput {
  stage: WorkflowStage
  expectedRevision?: number
  skillIdOverride?: string | null
  skillSlugOverride?: string | null
  skillPatch?: StageSkillDraftPatch | null
  stageParamsOverride?: StageParams | null
  confirmCost?: boolean
  shotId?: string | null
}

export interface RunStageSkillTrialResult {
  stage: WorkflowStage
  baseSkill: Pick<WorkflowSkillDTO, 'id' | 'slug' | 'name' | 'version'> | null
  trialOutput: unknown
  rawSkillPatch: StageSkillDraftPatch
  durationMs: number
}

export interface RefineWorkflowSkillInput {
  skillId: string
  feedback: string
  sampleOutput?: unknown
  projectId?: string
  modelKey?: string | null
}

export interface GenerateBatchItemAssetsInput {
  expectedRevision?: number
  assetItemIds?: string[]
  imageModelKeyOverride?: string | null
  resolutionOverride?: string | null
  qualityOverride?: ImageQualityLevel | null
}

export interface BindBatchItemAssetMaterialInput {
  expectedRevision?: number
  assetItemId: string
  materialId?: string | null
  voiceMaterialId?: string | null
  clearVoice?: boolean
  selectVersionIndex?: number | null
}

export interface SelectShotTakeInput {
  expectedRevision?: number
  shotId: string
  takeIndex: number
}

export interface AdvanceBatchRunInput {
  expectedRevision?: number
  maxSteps?: number
  itemIds?: string[]
  approveWaitingReview?: boolean
}

export interface AdvanceBatchRunResult {
  run: BatchRunDTO
  hasPendingAsyncTasks: boolean
  executedSteps: Array<{
    itemId: string
    itemTitle: string
    stage: WorkflowStage
    outcome: 'completed' | 'waiting_review' | 'failed' | 'running' | 'skipped'
    error?: string | null
  }>
}

export interface MaterializeCanvasResult {
  canvasId: string
  projectId: string
  href: string
  reused: boolean
  nodeCount: number
  edgeCount: number
}

// ============================================================
// Pure Client-Safe Helpers
// ============================================================

export function isWorkflowStage(value: unknown): value is WorkflowStage {
  return typeof value === 'string' && (WORKFLOW_STAGES as readonly string[]).includes(value)
}

export const isBatchWorkflowStage = isWorkflowStage

export function getStageIndex(stage: WorkflowStage): number {
  return WORKFLOW_STAGES.indexOf(stage)
}

export function getNextWorkflowStage(
  stage: WorkflowStage,
  stages?: readonly WorkflowTemplateStageConfig[] | null,
): WorkflowStage | null {
  const ordered = stages && stages.length > 0
    ? stages.filter((item) => item.enabled !== false).map((item) => item.stage)
    : [...WORKFLOW_STAGES]
  const currentIdx = ordered.indexOf(stage)
  if (currentIdx === -1 || currentIdx + 1 >= ordered.length) return null
  return ordered[currentIdx + 1] ?? null
}

export const getNextBatchStage = getNextWorkflowStage

export function getFirstEnabledStage(
  stages?: readonly WorkflowTemplateStageConfig[] | null,
): WorkflowStage {
  if (stages && stages.length > 0) {
    const first = stages.find((item) => item.enabled !== false)
    if (first && isWorkflowStage(first.stage)) return first.stage
  }
  return 'script_analysis'
}

export function createInitialStageStates(
  template: Pick<WorkflowTemplateDTO, 'stages'>,
  bindings: Partial<Record<WorkflowStage, Pick<WorkflowSkillDTO, 'id' | 'slug' | 'version'>>> = {},
): Record<WorkflowStage, BatchStageState> {
  const states = {} as Record<WorkflowStage, BatchStageState>
  for (const stage of WORKFLOW_STAGES) {
    const cfg = template.stages.find((item) => item.stage === stage)
    const binding = bindings[stage]
    states[stage] = {
      status: cfg && cfg.enabled === false ? 'skipped' : 'pending',
      skillSlug: binding?.slug ?? cfg?.skillSlug ?? '',
      skillId: binding?.id ?? cfg?.skillId ?? null,
      skillName: null,
      skillVersion: binding?.version,
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      error: null,
      reviewNote: null,
      taskIds: [],
      stale: false,
      staleReason: null,
      trialPending: false,
    }
  }
  return states
}

function cleanStr(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function cleanStrList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return Array.from(new Set(value.map(cleanStr).filter(Boolean)))
}

export function isValidImageAspectRatioInput(value: unknown): value is ImageAspectRatio {
  if (typeof value !== 'string') return false
  const raw = value.trim()
  return raw === 'auto' || (ALL_IMAGE_ASPECT_RATIO_VALUES as readonly string[]).includes(raw)
}

export function isValidVideoAspectRatioInput(value: unknown): value is VideoAspectRatio {
  if (typeof value !== 'string') return false
  return (VIDEO_ASPECT_RATIO_VALUES as readonly string[]).includes(value.trim())
}

export function normalizeVideoAspectRatio(
  value: unknown,
  fallback: VideoAspectRatio = DEFAULT_WORKFLOW_MODEL_CONFIG.videoAspectRatio,
): VideoAspectRatio {
  const raw = cleanStr(value)
  if (
    raw === '9:16'
    || raw === '16:9'
    || raw === '3:4'
    || raw === '4:3'
    || raw === '1:1'
    || raw === '21:9'
    || raw === 'adaptive'
  ) {
    return raw
  }
  return fallback
}

export function normalizeVideoInputMode(value: unknown, fallback: VideoInputMode = 'text'): VideoInputMode {
  if (value === 'text' || value === 'image' || value === 'firstlastframe') {
    return value
  }
  return fallback
}

export function normalizeVideoUnderstandingModel(
  value: unknown,
  fallback: VideoUnderstandingModelId = DEFAULT_WORKFLOW_MODEL_CONFIG.videoUnderstandingModel,
): VideoUnderstandingModelId {
  const raw = cleanStr(value).toLowerCase()
  if (!raw) return fallback
  if (
    raw === 'gemini-3.8-flash'
    || raw === 'openlux::gemini-3.8-flash'
    || raw === 'gemini'
    || raw.includes('gemini')
  ) {
    return 'gemini-3.8-flash'
  }
  if (
    raw === 'doubao-seed-2-1-pro'
    || raw === 'doubao-seed-2-1-pro-260628'
    || raw === 'ark::doubao-seed-2-1-pro-260628'
    || raw === 'doubao'
    || raw === 'ark'
    || raw.includes('doubao')
  ) {
    return 'doubao-seed-2-1-pro'
  }
  return fallback
}

export function resolveVideoUnderstandingModelLabel(value: unknown): string {
  const id = normalizeVideoUnderstandingModel(value)
  return VIDEO_UNDERSTANDING_MODEL_OPTIONS.find((item) => item.id === id)?.label || '豆包 Seed 2.1 Pro'
}

export function normalizeImageAspectRatio(
  value: unknown,
  fallback: ImageAspectRatio = DEFAULT_WORKFLOW_MODEL_CONFIG.imageAspectRatio,
): ImageAspectRatio {
  const raw = cleanStr(value)
  if (raw === 'auto' || raw === 'adaptive') return 'auto'
  if (
    raw === '16:9'
    || raw === '9:16'
    || raw === '1:1'
    || raw === '4:3'
    || raw === '3:4'
    || raw === '21:9'
    || raw === '3:2'
    || raw === '2:3'
  ) {
    return raw
  }
  return fallback
}

export function normalizeWorkflowModelConfig(
  raw?: Partial<WorkflowModelConfig> | Record<string, unknown> | null,
  fallback: WorkflowModelConfig = DEFAULT_WORKFLOW_MODEL_CONFIG,
): WorkflowModelConfig {
  const obj = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const creativityNum = Number(obj.textCreativity)
  const durationNum = Number(obj.videoDurationSeconds)
  const qualityRaw = cleanStr(obj.imageQuality)
  const imageQuality: ImageQualityLevel =
    qualityRaw === 'low' || qualityRaw === 'medium' || qualityRaw === 'high'
      ? qualityRaw
      : fallback.imageQuality

  const hasExplicitVisualStyle =
    obj.visualStyleId !== undefined
    || obj.visualStyleName !== undefined
    || obj.visualStylePrompt !== undefined

  let visualStyleId: string | null = fallback.visualStyleId ?? null
  let visualStyleName: string | null = fallback.visualStyleName ?? null
  let visualStylePrompt: string | null = fallback.visualStylePrompt ?? null

  if (hasExplicitVisualStyle) {
    const rawId = obj.visualStyleId === null ? '' : cleanStr(obj.visualStyleId)
    const rawName = obj.visualStyleName === null ? '' : cleanStr(obj.visualStyleName).slice(0, 80)
    const rawPrompt = obj.visualStylePrompt === null ? '' : cleanStr(obj.visualStylePrompt).slice(0, 1000)
    if (!rawId && !rawPrompt) {
      visualStyleId = null
      visualStyleName = null
      visualStylePrompt = null
    } else {
      const preset = rawId && rawId !== CUSTOM_VISUAL_STYLE_ID ? findWorkflowVisualStyle(rawId) : null
      if (preset) {
        visualStyleId = preset.id
        visualStyleName = rawName || preset.name
        visualStylePrompt = rawPrompt || preset.prompt
      } else if (rawPrompt) {
        visualStyleId = rawId || CUSTOM_VISUAL_STYLE_ID
        visualStyleName = rawName || '自定义画面风格'
        visualStylePrompt = rawPrompt
      } else {
        visualStyleId = null
        visualStyleName = null
        visualStylePrompt = null
      }
    }
  }

  return {
    videoUnderstandingModel: normalizeVideoUnderstandingModel(
      obj.videoUnderstandingModel,
      fallback.videoUnderstandingModel,
    ),
    textModelKey: cleanStr(obj.textModelKey) || fallback.textModelKey,
    imageModelKey: cleanStr(obj.imageModelKey) || fallback.imageModelKey,
    videoModelKey: cleanStr(obj.videoModelKey) || fallback.videoModelKey,
    textCreativity: Number.isFinite(creativityNum)
      ? Math.max(0, Math.min(1.2, Math.round(creativityNum * 100) / 100))
      : fallback.textCreativity,
    imageAspectRatio: normalizeImageAspectRatio(obj.imageAspectRatio, fallback.imageAspectRatio),
    imageResolution: cleanStr(obj.imageResolution) || fallback.imageResolution,
    imageQuality,
    videoAspectRatio: normalizeVideoAspectRatio(obj.videoAspectRatio, fallback.videoAspectRatio),
    videoResolution: cleanStr(obj.videoResolution) || fallback.videoResolution,
    videoDurationSeconds: Number.isFinite(durationNum)
      ? Math.max(2, Math.min(120, Math.round(durationNum)))
      : fallback.videoDurationSeconds,
    videoGenerateAudio: typeof obj.videoGenerateAudio === 'boolean'
      ? obj.videoGenerateAudio
      : fallback.videoGenerateAudio,
    videoInputMode: normalizeVideoInputMode(obj.videoInputMode, fallback.videoInputMode),
    visualStyleId,
    visualStyleName,
    visualStylePrompt,
  }
}

export function sanitizeTargetDurationSec(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return null
  return Math.max(
    WORKFLOW_TARGET_DURATION_MIN_SEC,
    Math.min(WORKFLOW_TARGET_DURATION_MAX_SEC, Math.round(num)),
  )
}

function parseTimecodeTokenToSec(token: string): number | null {
  const parts = token.trim().split(':').map((p) => Number(p))
  if (parts.length < 2 || parts.length > 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) {
    return null
  }
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  return parts[0] * 3600 + parts[1] * 60 + parts[2]
}

function estimateSelectedChaptersDurationSec(
  chapters: readonly OriginalScriptChapter[] | undefined,
  selectedChapterIndices: readonly number[] | null | undefined,
): number | null {
  if (!chapters || chapters.length === 0 || !selectedChapterIndices || selectedChapterIndices.length === 0) {
    return null
  }
  const wanted = new Set(
    selectedChapterIndices.map((n) => Math.floor(Number(n))).filter((n) => Number.isFinite(n) && n >= 1),
  )
  if (wanted.size === 0) return null
  let total = 0
  let matchedAny = false
  for (const ch of chapters) {
    if (!wanted.has(ch.chapterIndex)) continue
    if (
      typeof ch.startSec === 'number'
      && typeof ch.endSec === 'number'
      && Number.isFinite(ch.startSec)
      && Number.isFinite(ch.endSec)
      && ch.endSec > ch.startSec
    ) {
      total += ch.endSec - ch.startSec
      matchedAny = true
      continue
    }
    const range = typeof ch.timecode === 'string' ? ch.timecode.split(/[-–—~至]/).map((s) => s.trim()) : []
    if (range.length === 2) {
      const start = parseTimecodeTokenToSec(range[0])
      const end = parseTimecodeTokenToSec(range[1])
      if (start !== null && end !== null && end > start) {
        total += end - start
        matchedAny = true
      }
    }
  }
  return matchedAny && total > 0 ? sanitizeTargetDurationSec(total) : null
}

export interface ResolvedStage2Duration {
  mode: 'follow_source' | 'explicit'
  targetSec: number
  sourceSec: number | null
}

/**
 * Resolves the effective Stage 2 rewrite target duration with explicit precedence:
 * 1. `stageParams.targetDurationSec === null`: explicit "跟随原片" -> ALWAYS uses source duration
 *    (`selectedChapters` -> `s1.estimatedDurationSec` -> `inputPayload.sourceVideoDurationSec`),
 *    intentionally bypassing any `inputPayload.durationTargetSec` saved at creation time.
 * 2. `stageParams.targetDurationSec` is a valid positive number: explicit preset/custom target duration.
 * 3. `stageParams.targetDurationSec === undefined`: falls back to `inputPayload.durationTargetSec`,
 *    then source duration, then 30s default.
 */
export function resolveStage2TargetDuration(params: {
  stageParams?: Pick<ScriptRewriteStageParams, 'targetDurationSec' | 'chapterIndices'> | null
  inputPayload?: Pick<BatchItemInputPayload, 'durationTargetSec' | 'sourceVideoDurationSec'> | null
  s1?: Pick<OriginalScriptArtifact, 'estimatedDurationSec' | 'chapters'> | null
  selectedChapterIndices?: readonly number[] | null
}): ResolvedStage2Duration {
  const chapterIndices = params.selectedChapterIndices ?? params.stageParams?.chapterIndices
  const chapterSec = estimateSelectedChaptersDurationSec(params.s1?.chapters, chapterIndices)
  const sourceSec =
    chapterSec
    ?? sanitizeTargetDurationSec(params.s1?.estimatedDurationSec)
    ?? sanitizeTargetDurationSec(params.inputPayload?.sourceVideoDurationSec)
    ?? null

  const rawStageTarget = params.stageParams?.targetDurationSec
  if (rawStageTarget === null) {
    return {
      mode: 'follow_source',
      targetSec: sourceSec ?? 30,
      sourceSec,
    }
  }

  const explicitStageTarget = sanitizeTargetDurationSec(rawStageTarget)
  if (explicitStageTarget !== null) {
    return {
      mode: 'explicit',
      targetSec: explicitStageTarget,
      sourceSec,
    }
  }

  const itemTarget = sanitizeTargetDurationSec(params.inputPayload?.durationTargetSec)
  if (itemTarget !== null) {
    return {
      mode: 'explicit',
      targetSec: itemTarget,
      sourceSec,
    }
  }

  return {
    mode: 'follow_source',
    targetSec: sourceSec ?? 30,
    sourceSec,
  }
}

export function normalizeBatchItemInputPayload(raw?: Partial<BatchItemInputPayload> | Record<string, unknown> | null): BatchItemInputPayload {
  const obj = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const sourceVideoMaterialId = cleanStr(obj.sourceVideoMaterialId) || null
  const sourceVideoStorageKey = cleanStr(obj.sourceVideoStorageKey) || null
  const sourceVideoUrl = cleanStr(obj.sourceVideoUrl) || null
  const sourceVideoFileName = cleanStr(obj.sourceVideoFileName) || null
  const durationRaw = Number(obj.sourceVideoDurationSec)
  const sourceVideoDurationSec = Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : null
  const pastedScript = typeof obj.pastedScript === 'string' && obj.pastedScript.trim()
    ? obj.pastedScript.trim()
    : null
  const hasVideo = Boolean(sourceVideoMaterialId || sourceVideoStorageKey || sourceVideoUrl)
  const skipVideoAnalysis = obj.skipVideoAnalysis === true || (!hasVideo && Boolean(pastedScript))
  const skipScriptRewrite = obj.skipScriptRewrite === true
  const sourceType: BatchItemSourceType = skipVideoAnalysis
    ? 'pasted_script'
    : (hasVideo || obj.sourceType === 'video' ? 'video' : 'pasted_script')

  const durationTargetSec = sanitizeTargetDurationSec(obj.durationTargetSec) ?? undefined

  return {
    sourceType,
    sourceVideoMaterialId,
    sourceVideoStorageKey,
    sourceVideoUrl,
    sourceVideoFileName,
    sourceVideoDurationSec,
    skipVideoAnalysis,
    ...(skipScriptRewrite ? { skipScriptRewrite: true } : {}),
    pastedScript,
    aspectRatio: normalizeVideoAspectRatio(obj.aspectRatio, '9:16'),
    ...(durationTargetSec ? { durationTargetSec } : {}),
    ...(cleanStr(obj.styleNotes) ? { styleNotes: cleanStr(obj.styleNotes) } : {}),
    ...(cleanStr(obj.productName) ? { productName: cleanStr(obj.productName) } : {}),
    ...(cleanStrList(obj.sellingPoints).length > 0 ? { sellingPoints: cleanStrList(obj.sellingPoints) } : {}),
    ...(cleanStr(obj.hookAngle) ? { hookAngle: cleanStr(obj.hookAngle) } : {}),
    ...(cleanStr(obj.ctaText) ? { ctaText: cleanStr(obj.ctaText) } : {}),
    ...(cleanStr(obj.extraNotes) ? { extraNotes: cleanStr(obj.extraNotes) } : {}),
    ...(cleanStrList(obj.referenceMaterialIds).length > 0 ? { referenceMaterialIds: cleanStrList(obj.referenceMaterialIds) } : {}),
  }
}

/**
 * Clamps an image generation prompt cleanly to <= 900 chars (well inside OpenLux's 1000-char hard limit).
 */
export function clampImagePrompt(prompt: string, maxChars = 900): string {
  const normalized = prompt.replace(/\s+/g, ' ').trim()
  if (normalized.length <= maxChars) return normalized
  const slice = normalized.slice(0, maxChars)
  const lastStop = Math.max(
    slice.lastIndexOf('。'),
    slice.lastIndexOf('，'),
    slice.lastIndexOf('.'),
    slice.lastIndexOf(','),
    slice.lastIndexOf('；'),
    slice.lastIndexOf(';'),
  )
  if (lastStop >= Math.floor(maxChars * 0.72)) {
    return slice.slice(0, lastStop + 1).trim()
  }
  return slice.trim()
}

export function normalizeScriptDialogueDelivery(
  value: unknown,
  fallback: ScriptDialogueDelivery = 'dialogue',
): ScriptDialogueDelivery {
  const raw = cleanStr(value).toLowerCase().replace(/\s+/g, '')
  if (!raw) return fallback
  if (raw === 'dialogue' || raw === 'dialog' || raw === 'onscreen' || raw === 'on_screen' || raw === 'speech' || raw === '对白' || raw === '台词' || raw === '对话' || raw === '入画对白') {
    return 'dialogue'
  }
  if (raw === 'offscreen' || raw === 'off_screen' || raw === 'off-screen' || raw === 'os' || raw === 'o.s.' || raw === 'o.s' || raw === '画外音' || raw === '画外' || raw === '场外音' || raw === '电话音') {
    return 'offscreen'
  }
  if (raw === 'voiceover' || raw === 'voice_over' || raw === 'voice-over' || raw === 'vo' || raw === 'v.o.' || raw === 'v.o' || raw === 'narration' || raw === 'narrator' || raw === '旁白' || raw === '解说' || raw === '口播' || raw === '画外旁白') {
    return 'voiceover'
  }
  if (raw === 'inner_monologue' || raw === 'inner-monologue' || raw === 'monologue' || raw === 'inner' || raw === 'thought' || raw === 'internal' || raw === '内心独白' || raw === '内心' || raw === '心声' || raw === '独白' || raw === '内心os' || raw === '心理独白' || raw === '心里话') {
    return 'inner_monologue'
  }
  if (raw === 'group' || raw === 'crowd' || raw === 'chorus' || raw === 'walla' || raw === '群杂' || raw === '众人' || raw === '齐声' || raw === '多人' || raw === '合' || raw === '合唱') {
    return 'group'
  }
  return fallback
}

export function normalizeScriptDialogueSpan(value: unknown): ScriptDialogueSpan {
  const raw = cleanStr(value).toLowerCase().replace(/\s+/g, '')
  if (!raw || raw === 'single' || raw === '单镜' || raw === '本镜完整' || raw === '完整') {
    return 'single'
  }
  if (raw === 'continues_from_prev' || raw === 'from_prev' || raw === 'prev' || raw === 'continue_prev' || raw === 'continued' || raw === '承接上镜' || raw === '承上镜' || raw === '承上' || raw === '续上镜' || raw === '续上' || raw === '接上镜') {
    return 'continues_from_prev'
  }
  if (raw === 'continues_to_next' || raw === 'to_next' || raw === 'next' || raw === 'continue_next' || raw === 'continues' || raw === '延续下镜' || raw === '延下镜' || raw === '续下镜' || raw === '接下镜' || raw === '未完') {
    return 'continues_to_next'
  }
  if (raw === 'cross_beat' || raw === 'cross-beat' || raw === 'cross_shot' || raw === 'cross-shot' || raw === 'both' || raw === 'continuing' || raw === '跨镜' || raw === '跨多镜' || raw === '跨镜头' || raw === '承上启下') {
    return 'cross_beat'
  }
  return 'single'
}

const NON_CHARACTER_SPEAKERS = new Set([
  '台词', '对白', '对话',
  '旁白', '解说', '口播', '画外音', '内心独白', '内心OS', '心声', '独白', '众人', '群杂', '大家', '围观群众', 'OS', 'VO',
])

export function isNamedCharacterSpeaker(speaker: string): boolean {
  const trimmed = speaker.trim()
  if (!trimmed) return false
  return !NON_CHARACTER_SPEAKERS.has(trimmed) && !NON_CHARACTER_SPEAKERS.has(trimmed.toUpperCase())
}

function parseDialogueModifiers(tokens: string[]): {
  delivery?: ScriptDialogueDelivery
  span?: ScriptDialogueSpan
  emotions: string[]
} {
  let delivery: ScriptDialogueDelivery | undefined
  let span: ScriptDialogueSpan | undefined
  const emotions: string[] = []
  for (const rawToken of tokens) {
    const token = rawToken.trim()
    if (!token) continue
    const d = normalizeScriptDialogueDelivery(token, 'dialogue')
    const tokenLower = token.toLowerCase().replace(/\s+/g, '')
    const isExplicitDialogue = tokenLower === 'dialogue' || tokenLower === '对白' || tokenLower === '台词' || tokenLower === '入画对白'
    if (d !== 'dialogue' || isExplicitDialogue) {
      delivery = d
      continue
    }
    const s = normalizeScriptDialogueSpan(token)
    if (s !== 'single' || tokenLower === '单镜' || tokenLower === 'single') {
      span = s
      continue
    }
    emotions.push(token)
  }
  return { delivery, span, emotions }
}

function splitModifierString(raw: string): string[] {
  return raw
    .split(/[·・/|、,，;；]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function parseSingleDialogueLineText(
  rawLine: string,
  defaultDelivery: ScriptDialogueDelivery,
  defaultSpeaker = '',
): ScriptDialogueLine | null {
  let working = rawLine.trim()
  if (!working) return null

  let delivery: ScriptDialogueDelivery = defaultDelivery
  let span: ScriptDialogueSpan = 'single'
  const emotions: string[] = []

  // Optional leading bracket tags such as "[画外音] 林莉：..." or "（承接上镜）旁白：..."
  const leadingTagPattern = /^(?:\[([^\]]{1,24})\]|【([^】]{1,24})】|\(([^)]{1,24})\)|（([^）]{1,24})）)\s*/
  let guard = 0
  while (guard < 3) {
    const match = working.match(leadingTagPattern)
    if (!match) break
    const tagContent = (match[1] || match[2] || match[3] || match[4] || '').trim()
    const parsed = parseDialogueModifiers(splitModifierString(tagContent))
    if (!parsed.delivery && !parsed.span) break
    if (parsed.delivery) delivery = parsed.delivery
    if (parsed.span) span = parsed.span
    if (parsed.emotions.length > 0) emotions.push(...parsed.emotions)
    working = working.slice(match[0].length).trim()
    guard += 1
  }

  // Match "Speaker（optional modifiers）：text" or "Speaker: text"
  const speakerColonPattern = /^([^\s:：，。！？、()（）[\]【】「」"“]{1,16})(?:\s*(?:\(([^)]{1,32})\)|（([^）]{1,32})）))?\s*[:：]\s*(.+)$/
  const m = working.match(speakerColonPattern)
  if (m) {
    const rawSpeaker = m[1].trim()
    const parenContent = (m[2] || m[3] || '').trim()
    const text = m[4].trim()
    if (!text) return null

    if (parenContent) {
      const parsed = parseDialogueModifiers(splitModifierString(parenContent))
      if (parsed.delivery) delivery = parsed.delivery
      if (parsed.span) span = parsed.span
      if (parsed.emotions.length > 0) emotions.push(...parsed.emotions)
    }

    const speakerUpper = rawSpeaker.toUpperCase()
    let speaker = rawSpeaker
    if (rawSpeaker === '旁白' || rawSpeaker === '解说' || rawSpeaker === '口播' || rawSpeaker === '画外旁白' || speakerUpper === 'VO') {
      delivery = 'voiceover'
      speaker = '旁白'
    } else if (rawSpeaker === '画外音' || rawSpeaker === '画外' || speakerUpper === 'OS') {
      delivery = 'offscreen'
      speaker = '画外音'
    } else if (rawSpeaker === '内心独白' || rawSpeaker === '内心OS' || rawSpeaker === '心声' || rawSpeaker === '独白' || rawSpeaker === '心理独白') {
      delivery = 'inner_monologue'
      speaker = defaultSpeaker || '内心独白'
    } else if (rawSpeaker === '众人' || rawSpeaker === '群杂' || rawSpeaker === '大家' || rawSpeaker === '围观群众') {
      delivery = 'group'
      speaker = rawSpeaker
    }

    const emotion = emotions.join(' · ')
    return {
      speaker,
      text,
      delivery,
      ...(span !== 'single' ? { span } : {}),
      ...(emotion ? { emotion } : {}),
    }
  }

  // Unattributed plain line
  const fallbackSpeaker = defaultSpeaker
    || (delivery === 'voiceover' ? '旁白' : delivery === 'offscreen' ? '画外音' : delivery === 'inner_monologue' ? '内心独白' : delivery === 'group' ? '众人' : '')
  const emotion = emotions.join(' · ')
  return {
    speaker: fallbackSpeaker,
    text: working,
    delivery,
    ...(span !== 'single' ? { span } : {}),
    ...(emotion ? { emotion } : {}),
  }
}

/**
 * Hydrates legacy `dialogue` + `voiceover` (+ optional top-level `speaker`) strings into
 * structured `ScriptDialogueLine[]` without losing multi-line turns or delivery hints.
 */
export function parseLegacyBeatDialogueLines(params: {
  dialogue?: string | null
  voiceover?: string | null
  speaker?: string | null
}): ScriptDialogueLine[] {
  const lines: ScriptDialogueLine[] = []
  const defaultSpeaker = cleanStr(params.speaker)

  const dialogueRaw = cleanStr(params.dialogue)
  if (dialogueRaw) {
    for (const part of dialogueRaw.split(/\r?\n/)) {
      const parsed = parseSingleDialogueLineText(part, 'dialogue', defaultSpeaker)
      if (parsed) lines.push(parsed)
    }
  }

  const voiceoverRaw = cleanStr(params.voiceover)
  if (voiceoverRaw) {
    for (const part of voiceoverRaw.split(/\r?\n/)) {
      const parsed = parseSingleDialogueLineText(part, 'voiceover', defaultSpeaker)
      if (parsed) lines.push(parsed)
    }
  }

  return lines
}

/**
 * Normalizes raw LLM/API `dialogueLines` into strict `ScriptDialogueLine[]`, with seamless
 * fallback to legacy `dialogue` / `voiceover` / `speaker` fields.
 */
export function normalizeScriptDialogueLines(
  rawLines: unknown,
  fallback?: { dialogue?: string | null; voiceover?: string | null; speaker?: string | null },
): ScriptDialogueLine[] {
  const normalized: ScriptDialogueLine[] = []
  const defaultSpeaker = cleanStr(fallback?.speaker)

  if (Array.isArray(rawLines)) {
    for (const entry of rawLines) {
      if (typeof entry === 'string') {
        const parsed = parseSingleDialogueLineText(entry, 'dialogue', defaultSpeaker)
        if (parsed) normalized.push(parsed)
        continue
      }
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const obj = entry as Record<string, unknown>
      let text = cleanStr(obj.text ?? obj.line ?? obj.content ?? obj.dialogue)
      if (!text) continue

      const rawSpeaker = cleanStr(obj.speaker ?? obj.character ?? obj.role) || defaultSpeaker
      const delivery = normalizeScriptDialogueDelivery(
        obj.delivery ?? obj.type ?? obj.mode ?? obj.voiceType,
        rawSpeaker === '旁白' || rawSpeaker === '解说'
          ? 'voiceover'
          : rawSpeaker === '画外音'
            ? 'offscreen'
            : rawSpeaker === '内心独白' || rawSpeaker === '心声'
              ? 'inner_monologue'
              : rawSpeaker === '众人' || rawSpeaker === '群杂'
                ? 'group'
                : 'dialogue',
      )
      const span = normalizeScriptDialogueSpan(obj.span ?? obj.continuity ?? obj.crossBeat)
      const emotion = cleanStr(obj.emotion ?? obj.tone ?? obj.mood)
      const speaker = rawSpeaker
        || (delivery === 'voiceover'
          ? '旁白'
          : delivery === 'offscreen'
            ? '画外音'
            : delivery === 'inner_monologue'
              ? '内心独白'
              : delivery === 'group'
                ? '众人'
                : '')

      // Strip redundant "Speaker：" prefix if LLM repeated speaker inside text
      if (speaker) {
        const escaped = speaker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const redundantPrefix = new RegExp(`^${escaped}\\s*[:：]\\s*`)
        const stripped = text.replace(redundantPrefix, '').trim()
        if (stripped) text = stripped
      }

      const startRaw = obj.startSec ?? obj.start_time
      const endRaw = obj.endSec ?? obj.end_time
      const startNum = startRaw !== undefined && startRaw !== null && startRaw !== '' ? Number(startRaw) : NaN
      const endNum = endRaw !== undefined && endRaw !== null && endRaw !== '' ? Number(endRaw) : NaN

      normalized.push({
        speaker,
        text,
        delivery,
        ...(span !== 'single' ? { span } : {}),
        ...(emotion ? { emotion } : {}),
        ...(Number.isFinite(startNum) && startNum >= 0 ? { startSec: startNum } : {}),
        ...(Number.isFinite(endNum) && endNum >= 0 ? { endSec: endNum } : {}),
      })
    }
  }

  if (normalized.length > 0) {
    // Preserve separate legacy voiceover if the model emitted both dialogueLines (only dialogue) and voiceover
    const fallbackVo = cleanStr(fallback?.voiceover)
    const hasVoInLines = normalized.some((l) => l.delivery === 'voiceover' || l.delivery === 'inner_monologue')
    if (fallbackVo && !hasVoInLines) {
      for (const part of fallbackVo.split(/\r?\n/)) {
        const parsed = parseSingleDialogueLineText(part, 'voiceover', defaultSpeaker)
        if (parsed) normalized.push(parsed)
      }
    }
    return normalized
  }

  return parseLegacyBeatDialogueLines({
    dialogue: fallback?.dialogue,
    voiceover: fallback?.voiceover,
    speaker: fallback?.speaker,
  })
}

export function formatScriptDialogueLine(line: ScriptDialogueLine): string {
  const text = line.text.trim()
  if (!text) return ''
  const speaker = line.speaker.trim()
  const tags: string[] = []

  if (line.delivery === 'offscreen' && speaker !== '画外音') {
    tags.push(SCRIPT_DIALOGUE_DELIVERY_LABELS.offscreen)
  } else if (line.delivery === 'voiceover' && speaker !== '旁白') {
    tags.push(SCRIPT_DIALOGUE_DELIVERY_LABELS.voiceover)
  } else if (line.delivery === 'inner_monologue' && speaker !== '内心独白') {
    tags.push(SCRIPT_DIALOGUE_DELIVERY_LABELS.inner_monologue)
  } else if (line.delivery === 'group' && speaker !== '众人' && speaker !== '群杂') {
    tags.push(SCRIPT_DIALOGUE_DELIVERY_LABELS.group)
  }

  if (line.span && line.span !== 'single') {
    tags.push(SCRIPT_DIALOGUE_SPAN_LABELS[line.span])
  }
  if (line.emotion?.trim()) {
    tags.push(line.emotion.trim())
  }

  const tagStr = tags.length > 0 ? `（${tags.join(' · ')}）` : ''
  if (speaker) return `${speaker}${tagStr}：${text}`
  if (tagStr) return `${tagStr}${text}`
  return text
}

/**
 * Returns the structured dialogue lines of a beat, automatically hydrating legacy beats
 * that only stored flat `dialogue` / `voiceover` strings.
 */
export function getBeatDialogueLines(beat: Pick<OriginalScriptBeat, 'dialogue' | 'voiceover' | 'dialogueLines'>): ScriptDialogueLine[] {
  if (Array.isArray(beat.dialogueLines)) {
    return beat.dialogueLines
  }
  return parseLegacyBeatDialogueLines({
    dialogue: beat.dialogue,
    voiceover: beat.voiceover,
  })
}

/**
 * Computes backward-compatible `dialogue` and `voiceover` summary strings from structured `dialogueLines`.
 */
export function deriveLegacyDialogueFields(lines: readonly ScriptDialogueLine[]): {
  dialogue: string
  voiceover?: string
} {
  const spokenParts: string[] = []
  const voiceoverParts: string[] = []

  for (const line of lines) {
    const text = line.text.trim()
    if (!text) continue
    if (line.delivery === 'voiceover' || line.delivery === 'inner_monologue') {
      const isPlainNarrator =
        line.delivery === 'voiceover'
        && (!line.speaker.trim() || line.speaker.trim() === '旁白')
        && (!line.span || line.span === 'single')
        && !line.emotion?.trim()
      voiceoverParts.push(isPlainNarrator ? text : formatScriptDialogueLine(line))
    } else {
      spokenParts.push(formatScriptDialogueLine(line))
    }
  }

  return {
    dialogue: spokenParts.join('\n').trim(),
    ...(voiceoverParts.length > 0 ? { voiceover: voiceoverParts.join('\n').trim() } : {}),
  }
}

/**
 * Updates a beat's structured `dialogueLines` and keeps `dialogue` / `voiceover` cleanly in sync.
 */
export function syncBeatDialogueFields(
  beat: OriginalScriptBeat,
  lines: readonly ScriptDialogueLine[],
  options?: { preserveEmptyRows?: boolean },
): OriginalScriptBeat {
  const cleanedLines = (options?.preserveEmptyRows
    ? lines.map((line) => ({ ...line }))
    : lines
        .filter((line) => line.text.trim().length > 0)
        .map((line) => ({
          speaker: line.speaker.trim(),
          text: line.text.trim(),
          delivery: normalizeScriptDialogueDelivery(line.delivery, 'dialogue'),
          ...(line.span && line.span !== 'single' ? { span: normalizeScriptDialogueSpan(line.span) } : {}),
          ...(line.emotion?.trim() ? { emotion: line.emotion.trim() } : {}),
          ...(typeof line.startSec === 'number' && Number.isFinite(line.startSec) ? { startSec: line.startSec } : {}),
          ...(typeof line.endSec === 'number' && Number.isFinite(line.endSec) ? { endSec: line.endSec } : {}),
        })))

  const derived = deriveLegacyDialogueFields(cleanedLines)
  const next: OriginalScriptBeat = {
    ...beat,
    dialogue: derived.dialogue,
    dialogueLines: cleanedLines,
  }
  if (derived.voiceover) {
    next.voiceover = derived.voiceover
  } else {
    delete next.voiceover
  }
  return next
}

/**
 * Formats a beat's speech lines for full-script / edited-script text export.
 * Uses chronological `dialogueLines` when available; falls back to legacy `dialogue`/`voiceover`.
 */
export function formatBeatDialogueForScript(
  beat: Pick<OriginalScriptBeat, 'dialogue' | 'voiceover' | 'dialogueLines'>,
): string[] {
  if (Array.isArray(beat.dialogueLines) && beat.dialogueLines.length > 0) {
    const formatted = beat.dialogueLines
      .map((line) => {
        const rendered = formatScriptDialogueLine(line)
        if (!rendered) return ''
        if (!line.speaker.trim() && line.delivery === 'dialogue' && (!line.span || line.span === 'single') && !line.emotion?.trim()) {
          return `对白：${rendered}`
        }
        return rendered
      })
      .filter(Boolean)
    if (formatted.length > 0) return formatted
  }
  const fallback: string[] = []
  if (beat.dialogue?.trim()) fallback.push(`对白：${beat.dialogue.trim()}`)
  if (beat.voiceover?.trim()) fallback.push(`旁白：${beat.voiceover.trim()}`)
  return fallback
}

function normalizeScriptSegmentTimecode(
  rawTimecode: string | null | undefined,
  startSec: number | null | undefined,
  endSec: number | null | undefined,
  cursorSec: number,
  fallbackDurationSec: number,
): { label: string; nextCursorSec: number } {
  if (rawTimecode && rawTimecode.trim()) {
    const parsed = parseExplicitTimecodeRange(rawTimecode)
    if (parsed) {
      return {
        label: `${formatPastedScriptTimecode(parsed.startSec)}-${formatPastedScriptTimecode(parsed.endSec)}`,
        nextCursorSec: Math.max(cursorSec, parsed.endSec),
      }
    }
    const compact = rawTimecode.trim().replace(/\s*[-–—~至]\s*/g, '-')
    return {
      label: compact,
      nextCursorSec: cursorSec + Math.max(2, Math.round(fallbackDurationSec)),
    }
  }
  const start = typeof startSec === 'number' && Number.isFinite(startSec) && startSec >= 0
    ? Math.round(startSec)
    : Math.max(0, Math.round(cursorSec))
  const end = typeof endSec === 'number' && Number.isFinite(endSec) && endSec > start
    ? Math.round(endSec)
    : start + Math.max(2, Math.round(fallbackDurationSec))
  return {
    label: `${formatPastedScriptTimecode(start)}-${formatPastedScriptTimecode(end)}`,
    nextCursorSec: end,
  }
}

function formatDialogueSpokenLinesForSegment(rawDialogue: string, rawVoiceover?: string): string[] {
  const out: string[] = []
  const pushDialogueLine = (rawLine: string) => {
    const line = rawLine.trim()
    if (!line) return
    if (/^【(?:台词|旁白|画外音|内心独白|花字)】/.test(line)) {
      out.push(line)
      return
    }
    const cleaned = line.replace(/^(?:对白|台词)[：:]\s*/, '').trim()
    const match = cleaned.match(/^([^：:「“"\n]{1,24}?)[：:]\s*(.+)$/)
    if (match) {
      const speaker = match[1].trim()
      const spokenRaw = match[2].trim().replace(/^[“"「『]+|[”"」』]+$/g, '').trim()
      if (!spokenRaw) return
      if (/^(?:旁白|解说)$/.test(speaker)) {
        out.push(`【旁白】：“${spokenRaw}”`)
      } else if (/^(?:画外音|画外)$/.test(speaker)) {
        out.push(`【画外音】：“${spokenRaw}”`)
      } else if (/^(?:内心独白|独白)$/.test(speaker)) {
        out.push(`【内心独白】：“${spokenRaw}”`)
      } else {
        out.push(`【台词】：${speaker}：“${spokenRaw}”`)
      }
      return
    }
    const stripped = cleaned.replace(/^[“"「『]+|[”"」』]+$/g, '').trim()
    if (stripped) out.push(`【台词】：“${stripped}”`)
  }

  for (const line of (rawDialogue || '').split(/\r?\n/)) {
    pushDialogueLine(line)
  }
  if (rawVoiceover && rawVoiceover.trim()) {
    for (const line of rawVoiceover.split(/\r?\n/)) {
      const trimmed = line.trim().replace(/^【?旁白】?[：:]?\s*/, '').replace(/^[“"「『]+|[”"」』]+$/g, '').trim()
      if (trimmed) out.push(`【旁白】：“${trimmed}”`)
    }
  }
  return out
}

function mergeLocationAndVisual(location: string | undefined, visualAction: string | undefined): string {
  const loc = (location || '').trim()
  const vis = (visualAction || '').trim()
  if (!loc) return vis
  if (!vis) return loc
  const normLoc = loc.replace(/[\s，,。：:；;]+$/g, '')
  if (normLoc && vis.startsWith(normLoc)) return vis
  return `${normLoc}，${vis}`
}

/**
 * Formats S1 original script into standard segmented screenplay text:
 *   ### **第1段 [00:00-00:10]**
 *   【场景】：...
 *   【台词】：角色：“...”
 */
export function formatOriginalScriptSegments(
  original: OriginalScriptArtifact | null | undefined,
  fallbackPasted?: string | null,
): string {
  if (!original) return (fallbackPasted || '').trim()
  const rawPreferred = (original.editedScriptText || original.fullScriptText || '').trim()
  if (rawPreferred && (/###\s*\*{0,2}第\s*\d+\s*段/.test(rawPreferred) || /【场景】\s*[：:]/.test(rawPreferred))) {
    return rawPreferred
  }
  const beats = Array.isArray(original.beats) ? original.beats : []
  if (beats.length === 0) return rawPreferred || (fallbackPasted || '').trim()

  const fallbackPerBeatSec = original.estimatedDurationSec > 0
    ? Math.max(4, Math.round(original.estimatedDurationSec / beats.length))
    : 10
  let cursorSec = 0
  const blocks: string[] = []
  beats.forEach((beat, idx) => {
    const tc = normalizeScriptSegmentTimecode(
      beat.timecode,
      beat.startSec,
      beat.endSec,
      cursorSec,
      fallbackPerBeatSec,
    )
    cursorSec = tc.nextCursorSec
    const lines: string[] = [`### **第${idx + 1}段 [${tc.label}]**`]
    const sceneLine = mergeLocationAndVisual(beat.sceneHeading, beat.visualAction)
    if (sceneLine) lines.push(`【场景】：${sceneLine}`)
    const structured = getBeatDialogueLines(beat)
    if (structured.length > 0) {
      for (const dl of structured) {
        const text = dl.text.trim().replace(/^[“"「『]+|[”"」』]+$/g, '').trim()
        if (!text) continue
        const speaker = dl.speaker.trim()
        if (dl.delivery === 'voiceover') {
          lines.push(`【旁白】：“${text}”`)
        } else if (dl.delivery === 'inner_monologue') {
          lines.push(`【内心独白】：${speaker ? `${speaker}：` : ''}“${text}”`)
        } else if (dl.delivery === 'offscreen') {
          lines.push(`【画外音】：${speaker ? `${speaker}：` : ''}“${text}”`)
        } else if (speaker) {
          lines.push(`【台词】：${speaker}：“${text}”`)
        } else {
          lines.push(`【台词】：“${text}”`)
        }
      }
    } else {
      lines.push(...formatDialogueSpokenLinesForSegment(beat.dialogue, beat.voiceover))
    }
    blocks.push(lines.join('\n'))
  })
  return blocks.join('\n\n').trim()
}

/**
 * Formats S2 rewritten script into standard segmented screenplay text matching the
 * side-by-side script adaptation layout (`### **第N段 [MM:SS-MM:SS]**`, `【场景】：...`, `【台词】：...`).
 */
export function formatRewrittenScriptSegments(
  artifact: Pick<RewrittenScriptArtifact, 'scenes' | 'fullScriptText'>,
  _originalBeats?: readonly OriginalScriptBeat[],
  legacyClock = false,
): string {
  const scenes = Array.isArray(artifact.scenes) ? artifact.scenes : []
  if (scenes.length === 0) return (artifact.fullScriptText || '').trim()

  // Source timecodes describe the original edit. The rewrite has its own clock.

  let cursorSec = 0
  const blocks: string[] = []
  scenes.forEach((sc, idx) => {
    const dur = Math.max(2, Math.round(Number(sc.durationSec) || 10))
    let startSec = cursorSec
    let endSec = cursorSec + dur
    // Reproduce old headers only when validating a stored pre-upgrade revision.
    if (legacyClock) {
      const original = _originalBeats?.find(b=>String(b.beatIndex)===sc.sourceBeatId?.trim())
      const tc = original?.timecode && parseExplicitTimecodeRange(original.timecode)
      if (tc && tc.endSec > tc.startSec && Math.abs(tc.endSec-tc.startSec-dur)<=2 && tc.startSec>=cursorSec-1) {
        startSec=tc.startSec
        endSec=tc.endSec
      }
    }
    cursorSec = endSec

    const lines: string[] = [
      `### **第${idx + 1}段 [${formatPastedScriptTimecode(startSec)}-${formatPastedScriptTimecode(endSec)}]**`,
    ]
    const sceneLine = mergeLocationAndVisual(sc.location, sc.visualAction)
    if (sceneLine) lines.push(`【场景】：${sceneLine}`)
    lines.push(...formatDialogueSpokenLinesForSegment(sc.dialogue, sc.voiceover))
    if (sc.onscreenText && sc.onscreenText.trim()) {
      lines.push(`【花字】：${sc.onscreenText.trim()}`)
    }
    blocks.push(lines.join('\n'))
  })
  return blocks.join('\n\n').trim()
}

export function matchesSegmentedScript(script: RewrittenScriptArtifact, beats?: readonly OriginalScriptBeat[]) {
  const text = script.fullScriptText.trim()
  return formatRewrittenScriptSegments(script).trim() === text ||
    (!!beats?.length && formatRewrittenScriptSegments(script,beats,true).trim() === text)
}

/**
 * Parses an edited segmented screenplay (`### **第N段 [MM:SS-MM:SS]**` / `【场景】：...` / `【台词】：...`)
 * back into `RewrittenScriptScene[]` while preserving alignment metadata from `existingScenes`.
 */
export function parseSegmentedRewrittenScript(
  scriptText: string,
  existingScenes: readonly RewrittenScriptScene[] = [],
  previousText = '',
): RewrittenScriptScene[] {
  const trimmed = (scriptText || '').trim()
  if (existingScenes.length && previousText.trim() === trimmed) return [...existingScenes]
  if (!trimmed) return [...existingScenes]

  const segmentHeaderRe = /^(?:#{1,4}\s*\*{0,2}\s*第\s*\d+\s*[段场幕节].*|【(?:场|段|拍)\s*\d+[^】]*】|场景\s*\d+\s*[·:：].*)$/
  const rawLines = trimmed.split(/\r?\n/)
  const hasExplicitHeaders = rawLines.some((line) => segmentHeaderRe.test(line.trim()))

  const chunks: Array<{ header: string; bodyLines: string[] }> = []
  if (hasExplicitHeaders) {
    let current: { header: string; bodyLines: string[] } | null = null
    for (const rawLine of rawLines) {
      const line = rawLine.trim()
      if (!line) continue
      if (segmentHeaderRe.test(line)) {
        if (current) chunks.push(current)
        current = { header: line, bodyLines: [] }
      } else {
        if (!current) current = { header: '', bodyLines: [] }
        current.bodyLines.push(line)
      }
    }
    if (current) chunks.push(current)
  } else {
    const paragraphs = trimmed.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
    for (const para of paragraphs) {
      const pLines = para.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      if (pLines.length > 0) chunks.push({ header: '', bodyLines: pLines })
    }
  }

  const previousHeaders = previousText.split(/\r?\n/).map(line => line.trim()).filter(line => segmentHeaderRe.test(line))
  const parsedScenes: RewrittenScriptScene[] = []
  chunks.forEach((chunk, idx) => {
    const prev = existingScenes[idx]
    const tcRange = parseExplicitTimecodeRange(chunk.header)
    let durationSec = prev?.durationSec || 10
    if (tcRange && tcRange.endSec > tcRange.startSec) {
      durationSec = Math.max(2, Math.min(180, Math.round(tcRange.endSec - tcRange.startSec)))
    } else {
      const secMatch = chunk.header.match(/(\d+)\s*[s秒]/)
      if (secMatch) {
        const parsedSec = Number.parseInt(secMatch[1], 10)
        if (Number.isFinite(parsedSec) && parsedSec >= 2 && parsedSec <= 180) durationSec = parsedSec
      }
    }

    if (prev && previousHeaders.length === chunks.length && previousHeaders[idx] === chunk.header) durationSec = prev.durationSec
    const visualParts: string[] = []
    const dialogueParts: string[] = []
    const voiceoverParts: string[] = []
    const onscreenParts: string[] = []

    for (const line of chunk.bodyLines) {
      const sceneMatch = line.match(/^【?(?:场景|画面)】?[：:]\s*(.+)$/)
      if (sceneMatch) {
        visualParts.push(sceneMatch[1].trim())
        continue
      }
      const dialogueMatch = line.match(/^【?(?:台词|对白)】?[：:]\s*(.+)$/)
      if (dialogueMatch) {
        dialogueParts.push(dialogueMatch[1].trim())
        continue
      }
      const offscreenMatch = line.match(/^【?(?:画外音|画外)】?[：:]\s*(.+)$/)
      if (offscreenMatch) {
        const body = offscreenMatch[1].trim()
        dialogueParts.push(body.includes('：') || body.includes(':') ? body.replace(/([：:])/, '（画外音）$1') : `画外音：${body}`)
        continue
      }
      const voMatch = line.match(/^【?(?:旁白|内心独白|独白)】?[：:]\s*(.+)$/)
      if (voMatch) {
        voiceoverParts.push(voMatch[1].trim().replace(/^[“"「『]+|[”"」』]+$/g, '').trim())
        continue
      }
      const textMatch = line.match(/^【?(?:花字|字幕)】?[：:]\s*(.+)$/)
      if (textMatch) {
        onscreenParts.push(textMatch[1].trim())
        continue
      }
      // Heuristic: speaker：“line” -> dialogue, otherwise visual action
      if (/^[^：:，,。；;\n]{1,18}[：:]\s*[“"「『]/.test(line)) {
        dialogueParts.push(line)
      } else {
        visualParts.push(line)
      }
    }

    const fullVisual = visualParts.join('；').trim()
    const unchangedVisual = prev && fullVisual === mergeLocationAndVisual(prev.location, prev.visualAction)
    const keepLocation = prev?.location && fullVisual.startsWith(`${prev.location}，`)
    let location = prev?.location || ''
    if (fullVisual && !unchangedVisual && !keepLocation) {
      const firstSeg = fullVisual.split(/[，,；;。：:]/)[0]?.trim() || ''
      if (firstSeg && firstSeg.length >= 2 && firstSeg.length <= 28) {
        location = firstSeg
      } else if (!location) {
        location = `场景 ${idx + 1}`
      }
    } else if (!location) {
      location = `场景 ${idx + 1}`
    }

    const spoken = chunk.bodyLines.filter(line => /^【(?:台词|画外音|旁白)】/.test(line))
    const sameSpeech = prev && spoken.length > 0 && spoken.length === dialogueParts.length + voiceoverParts.length &&
      spoken.join('\n') === formatDialogueSpokenLinesForSegment(prev.dialogue, prev.voiceover).join('\n')
    const dialogue = sameSpeech ? prev.dialogue : dialogueParts.join('\n').trim()
    const voiceover = sameSpeech ? prev.voiceover : voiceoverParts.join('\n').trim()
    const onscreenText = onscreenParts.join('\n').trim()

    parsedScenes.push({
      sceneIndex: idx + 1,
      ...(prev?.sourceBeatId ? { sourceBeatId: prev.sourceBeatId } : {}),
      location,
      beat: prev?.beat || `第${idx + 1}段`,
      visualAction: unchangedVisual ? prev.visualAction : keepLocation ? fullVisual.slice(location.length + 1) : fullVisual || prev?.visualAction || '',
      dialogue,
      ...(voiceover ? { voiceover } : {}),
      ...(onscreenText ? { onscreenText } : {}),
      ...(prev?.highlightNote ? { highlightNote: prev.highlightNote } : {}),
      durationSec,
    })
  })

  return parsedScenes.length > 0 ? parsedScenes : [...existingScenes]
}

export function formatPastedScriptTimecode(sec: number): string {
  const safe = Math.max(0, Math.round(sec * 1000)) / 1000
  const hours = Math.floor(safe / 3600)
  const mins = Math.floor((safe % 3600) / 60)
  const secs = String(Math.floor(safe) % 60).padStart(2, '0') + (safe % 1 ? String(safe).slice(String(safe).indexOf('.')) : '')
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

const pastedTimeRange = /(?<![\d:])(\d{1,5}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\s*(?:-->|[-–—~至])\s*(\d{1,5}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)(?![\d:]|[.,]\d)/

export function parseExplicitTimecodeRange(text: string): { startSec: number; endSec: number } | null {
  const match = text.match(pastedTimeRange)
  if (!match) return null
  const tokens = match.slice(1).map(t => t.replace(',', '.'))
  if (tokens.some(t => t.split(':').slice(1).some(part => Number(part) >= 60))) return null
  const startSec = parseTimecodeTokenToSec(tokens[0])
  const endSec = parseTimecodeTokenToSec(tokens[1])
  if (startSec === null || endSec === null || endSec <= startSec) return null
  return { startSec, endSec }
}

function estimatePastedBeatDurationSec(
  visualAction: string,
  structuredLines: readonly ScriptDialogueLine[],
): number {
  const dialogueChars = structuredLines.reduce(
    (sum, line) => sum + line.text.replace(/[\s“”"'‘’《》【】()（）]/g, '').length,
    0,
  )
  const actionChars = visualAction.replace(/\s+/g, '').length
  if (dialogueChars > 0) {
    const speechSec = dialogueChars / 5.5
    const actionSec = actionChars > 0 ? Math.min(8, Math.max(1.8, actionChars / 24)) : 1.2
    return Math.max(3, Math.round(speechSec + actionSec))
  }
  if (actionChars > 0) {
    return Math.max(3, Math.min(20, Math.round(actionChars / 18) + 2))
  }
  return 4
}

function stripScenePrefixAndTime(text: string): string {
  return text
    .replace(/^[【[]\s*/, '')
    .replace(/\s*[】\]]$/, '')
    .replace(/^(?:第\s*[0-9一二三四五六七八九十百千零两]+\s*[场幕镜集段拍]|场景\s*[0-9一二三四五六七八九十百千零两]+|场次\s*[0-9一二三四五六七八九十百千零两]+|场\s*[0-9一二三四五六七八九十百千零两]+|幕\s*[0-9一二三四五六七八九十百千零两]+|镜\s*[0-9一二三四五六七八九十百千零两]+|Scene\s*\d+|Act\s*\d+|Part\s*\d+|Chapter\s*\d+|Shot\s*\d+|S\d+)\s*[:：·•\-—.\s]*/i, '')
    .replace(/^\d{1,2}:\d{2}(?::\d{2})?\s*[-–—~至]\s*\d{1,2}:\d{2}(?::\d{2})?\s*[·•\-—\s]*/, '')
    .trim()
}

function stripTimeOfDayAndIntExt(text: string): string {
  let out = text.trim()
  for (let i = 0; i < 3; i += 1) {
    const next = out
      .replace(/^(?:INT\.?\s*\/\s*EXT\.?|EXT\.?\s*\/\s*INT\.?|INT\.?|EXT\.?|内景|外景|内\/外|外\/内|内|外)\s*[:：·•\-—.\s]*/i, '')
      .replace(/^(?:夜晚|白天|清晨|黄昏|傍晚|深夜|凌晨|正午|午后|夜里|夜间|日间|日|夜|晨|昏|DAY|NIGHT|MORNING|EVENING|DUSK|DAWN)\s*[:：·•\-—.\s]*/i, '')
      .replace(/\s*[·•\-—\s]*(?:夜晚|白天|清晨|黄昏|傍晚|深夜|凌晨|正午|午后|日|夜|晨|昏|DAY|NIGHT|MORNING|EVENING|DUSK|DAWN)$/i, '')
      .trim()
    if (next === out) break
    out = next
  }
  return out
}

function parseSceneHeadingMeta(rawHeading: string): {
  sceneHeading: string
  locationName: string | null
  castNames: string[]
} {
  const cleanedHeading = rawHeading.replace(/^#+\s*/, '').trim()
  const pipeParts = cleanedHeading.split(/[｜|]/).map((p) => p.trim()).filter(Boolean)
  const leftPart = pipeParts[0] || cleanedHeading
  let castPart = pipeParts.length > 1 ? pipeParts.slice(1).join('、') : ''

  // Extract location name from patterns like "场景1：海上（小木船与游轮）" or "第一场｜没有到账的工资（00:00—00:18）夜晚·出租屋"
  let locationCandidate = stripScenePrefixAndTime(leftPart)
  if (!locationCandidate && pipeParts.length > 1) {
    const rightSegment = pipeParts[1]
    const afterParenTime = rightSegment.replace(/^.*?[（(]\s*\d{1,2}:\d{2}(?::\d{2})?\s*[-–—~至]\s*\d{1,2}:\d{2}(?::\d{2})?\s*[）)]\s*/, '').trim()
    const candidateFromRight = stripTimeOfDayAndIntExt(
      afterParenTime && afterParenTime !== rightSegment ? afterParenTime : stripScenePrefixAndTime(rightSegment),
    )
    if (candidateFromRight) {
      locationCandidate = candidateFromRight
      castPart = pipeParts.length > 2 ? pipeParts.slice(2).join('、') : ''
    }
  } else {
    const stripped = stripTimeOfDayAndIntExt(locationCandidate)
    if (stripped) locationCandidate = stripped
  }

  const isPseudo = /^(?:段落|片段|部分|小节|镜头|节拍|分镜|场次|场景|幕|场|镜|part|section|act|chapter|scene|shot|beat)\s*[0-9一二三四五六七八九十百千零两]*$/i.test(locationCandidate)
  const locationName =
    locationCandidate.length >= 2 && locationCandidate.length <= 40 && !isPseudo
      ? locationCandidate
      : null

  const castNames: string[] = []
  if (castPart) {
    for (const token of castPart.split(/[、,，/]+/)) {
      const normalized = token.replace(/[（(][^）)]{0,16}[）)]/g, '').trim()
      if (
        normalized.length >= 1
        && normalized.length <= 12
        && !/(?:们|群众|众人|群杂|路人|围观)$/.test(normalized)
        && isNamedCharacterSpeaker(normalized)
      ) {
        castNames.push(normalized)
      }
    }
  }

  return {
    sceneHeading: cleanedHeading,
    locationName,
    castNames,
  }
}

// Normalize only complete, unambiguous speaker records. Keep the original source separately.
function normalizeDialogueLayouts(source: string): { normalized: string; dialogueRecords: Set<string> } {
  const lines = source.split('\n')
  const result: string[] = []
  const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(s => s.trim())
  const validName = (name: string) => /^[\p{L}·][\p{L}\d·_-]{0,15}$/u.test(name)
    && !/^(?:场景|镜头|动作|画面|地点|时间|人物|角色|场次|分镜|场景与动作)/.test(name)
  const validText = (text: string) => text && !/^(?:[（(【]?\s*(?:无|无台词|无对白|静默|沉默|留白)\s*[）)】]?|[-—]+)$/.test(text)
  const validTone = (tone: string) => !/[()（）]/.test(tone) && tone.length <= 32
  const dialogueRecords = new Set<string>()
  const format = (name: string, tone: string, text: string) => {
    const record = `${name}${tone ? `（${tone}）` : ''}：${text}`
    dialogueRecords.add(record)
    return record
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    const label = line.match(/^(?:【([^】]+)】|(?:人物|角色|说话人)\s*[:：]\s*(.+))$/)
    const name = (label?.[1] || label?.[2] || '').trim()
    if (validName(name)) {
      const tone = lines[i + 1]?.trim().match(/^(?:语气|情绪|台词情绪)\s*[:：]\s*(.+)$/)?.[1] || ''
      const end = i + (tone ? 2 : 1)
      const text = lines[end]?.trim().match(/^(?:台词|对白|对话)\s*[:：]\s*(.+)$/)?.[1]
      if (text && validTone(tone) && validText(text)) {
        result.push(format(name, tone, text))
        i = end
        continue
      }
    }
    if (line.includes('|')) {
      const headers = cells(line)
      const speaker = headers.findIndex(c => /^(人物|角色|说话人)$/.test(c))
      const dialogue = headers.findIndex(c => /^(台词|对白|对话)$/.test(c))
      const emotion = headers.findIndex(c => /^(语气|情绪|台词情绪)$/.test(c))
      if (speaker >= 0 && dialogue >= 0 && headers.length === (emotion >= 0 ? 3 : 2)) {
        let row = i + 1
        if (lines[row] && cells(lines[row]).every(c => /^:?-{3,}:?$/.test(c))) row++
        const first = row
        while (row < lines.length && lines[row].includes('|')) {
          const values = cells(lines[row])
          const tone = values[emotion] || ''
          if (values.length !== headers.length || !validName(values[speaker]) || !validText(values[dialogue]) || !validTone(tone)) break
          result.push(format(values[speaker], tone, values[dialogue]))
          row++
        }
        if (row > first) { i = row - 1; continue }
      }
    }
    result.push(lines[i])
  }
  return { normalized: result.join('\n'), dialogueRecords }
}

/**
 * Deterministically converts a user-pasted script into a clean `OriginalScriptArtifact`
 * so users can skip Stage 1 video analysis completely and jump straight to Stage 2 or Stage 3.
 */
export function buildOriginalScriptFromPastedText(params: {
  title?: string
  pastedScript: string
  durationTargetSec?: number
}): OriginalScriptArtifact {
  const fullScriptText = params.pastedScript.replace(/\r\n?/g, '\n').trim()
  // Check explicit shot headings, leaving dialogue containing clock times alone.
  const invalidLine = fullScriptText.split('\n').findIndex(line => {
    if (!/^\s*(?:[#【\[（(]*\s*)?(?:shot\b|cut\b|镜头|镜组|镜号|分镜|小镜|大镜|时间码|\d{1,5}:\d{2})/i.test(line)) return false
    const match = line.match(pastedTimeRange)
    return !!match && !parseExplicitTimecodeRange(match[0])
  })
  const groupIssue = invalidLine < 0 ? undefined : `第 ${invalidLine + 1} 行时间码无效，请检查分秒范围并确保结束时间晚于开始时间。`
  const grouped = groupedScript(fullScriptText,params.title,parseExplicitTimecodeRange)
  if (grouped) return groupIssue ? { ...grouped, groupIssue } : grouped
  const { normalized, dialogueRecords } = normalizeDialogueLayouts(fullScriptText)
  const rawBlocks = normalized
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)

  const headingPattern = /^(?:场次|场景|场\s*\d+|幕\s*\d+|镜\s*\d+|第\s*[0-9一二三四五六七八九十百]+\s*[场幕镜集段拍]|Scene|Shot|S\d+|【|\[|#)/i
  const explicitSceneHeadingPattern =
    /^(?:#{1,6}\s*\*{0,2}\s*|【\s*|\[)?(?:(?:场次|场景|场|幕|镜头|分镜|镜)\s*[0-9一二三四五六七八九十百]+|第\s*[0-9一二三四五六七八九十百]+\s*[场幕镜段拍]|(?:Scene|Shot)\s*\d+|S\d+(?=[\s:：·•\]】]|$))(?:[\s:：·•\-—.\[\]()（）【】\*\uff5c|]|$)/i
  const actionMarkerPattern = /^(?:【(?:场景与动作|场景动作|画面与动作|画面|动作|镜头|演出|场景描述|旁白画面)】|\[(?:场景与动作|画面|动作|镜头)\]|(?:画面|动作|场景与动作|镜头)\s*[:：])\s*(.*)$/
  const metadataLabelPattern = /^(?:画面描述|微表情|表情|台词情绪|语气|节奏|衔接|转场|与下一镜头衔接|与下一镜衔接|镜头运动|画面|动作|场景|场次|场\d+|镜\d+|地点|音效|配乐|声音|音效\/配乐|字幕|镜头|时间|时间码|花字|亮点|钩子|备注|情绪|景别|运镜)$/
  const taggedOrSpeakerLinePattern = /^(?:(?:\[[^\]]{1,24}\]|【[^】]{1,24}】|\([^)]{1,24}\)|（[^）]{1,24}）)\s*)*([^\s:：，。！？、()（）[\]【】「」"“]{1,16})(?:\s*(?:\([^)]{1,32}\)|（[^）]{1,32}）))?\s*[:：]\s*(.+)$/
  const preambleHeaderPattern =
    /^(?:#{1,6}\s*\*{0,2}\s*|【\s*|\[)?(?:人物|角色|主角|配角|演员|卡司|道具|物品|产品|商品|故事|剧情|背景|梗概|简介|大纲|提要|卖点|亮点|风格|说明|备注|前言|导语|目录|总览|设定|片名|剧名|标题|创作|基础信息|剧本信息)/i
  const preambleMetaKeyPattern =
    /^(?:\*{0,2}(?:片名|剧名|标题|题材|类型|风格|画风|时长|集数|字数|人物|角色|主角|配角|演员|道具|产品|商品|卖点|核心卖点|背景|故事背景|梗概|剧情梗概|简介|故事简介|大纲|提要|亮点|核心冲突|主题|受众|平台|备注|说明)\*{0,2})\s*[:：]/i
  const dividerOnlyPattern = /^[-*_=─━═—·\s]+$/
  const quotedDialogueLinePattern =
    /^[^\s:：，。！？、()（）[\]【】「」"“]{1,16}(?:\s*(?:\([^)]{1,32}\)|（[^）]{1,32}）))?\s*[:：]\s*[“"「『]/m

  // Split blocks on blank lines AND right before single-newline explicit scene headings so
  // preamble text above "## 场景1..." never gets merged into Beat #1.
  const splitBlocks: string[] = []
  for (const rawParagraph of rawBlocks) {
    const paraLines = rawParagraph.split('\n').map((l) => l.trim()).filter(Boolean)
    if (paraLines.length === 0) continue
    let current: string[] = []
    for (const line of paraLines) {
      if (
        current.length > 0
        && explicitSceneHeadingPattern.test(line)
        && !actionMarkerPattern.test(line)
      ) {
        splitBlocks.push(current.join('\n'))
        current = [line]
      } else {
        current.push(line)
      }
    }
    if (current.length > 0) splitBlocks.push(current.join('\n'))
  }

  // Merge standalone explicit scene-heading lines ("## 场景1：...\n\n【场景与动作】...") with their body block
  // so Markdown blank lines after headings don't spawn empty 4s heading-only beats.
  const mergedBlocks: string[] = []
  for (let i = 0; i < splitBlocks.length; i += 1) {
    const cur = splitBlocks[i]
    const curLines = cur.split('\n').map((l) => l.trim()).filter(Boolean)
    if (
      curLines.length === 1
      && explicitSceneHeadingPattern.test(curLines[0])
      && !actionMarkerPattern.test(curLines[0])
      && i + 1 < splitBlocks.length
    ) {
      const nextFirstLine = splitBlocks[i + 1].split('\n').map((l) => l.trim()).find(Boolean) || ''
      if (
        !explicitSceneHeadingPattern.test(nextFirstLine)
        && !preambleHeaderPattern.test(nextFirstLine)
        && !dividerOnlyPattern.test(nextFirstLine)
      ) {
        mergedBlocks.push(`${cur}\n${splitBlocks[i + 1]}`)
        i += 1
        continue
      }
    }
    mergedBlocks.push(cur)
  }

  // Blank lines between labelled fields of the same timed shot are formatting, not new beats.
  const shotBlocks: string[] = []
  let timedHeading = false
  for (const block of mergedBlocks) {
    if (timedHeading && /^(?:景别|运镜|画面描述|微表情|台词|对白|台词情绪|节奏|转场|与下一镜头衔接)\s*[:：]/.test(block)) {
      shotBlocks[shotBlocks.length - 1] += `\n${block}`
      continue
    }
    const heading = block.split('\n', 1)[0]
    timedHeading = explicitSceneHeadingPattern.test(heading) && !!parseExplicitTimecodeRange(heading)
    shotBlocks.push(block)
  }
  // Strip pure setup/preamble blocks (title, metadata, cast bios, synopsis, dividers) before the first
  // explicit scene heading so they never become junk beats or inflate estimatedDurationSec.
  let inferredBlockTitle = ''
  let effectiveBlocks = shotBlocks.length > 0 ? shotBlocks : [fullScriptText]
  const firstSceneBlockIdx = effectiveBlocks.findIndex((block) => {
    const firstLine = block.split('\n').map((l) => l.trim()).find(Boolean) || ''
    return explicitSceneHeadingPattern.test(firstLine) && !actionMarkerPattern.test(firstLine)
  })
  if (firstSceneBlockIdx > 0) {
    const firstBlockFirstLine = effectiveBlocks[0].split('\n').map((l) => l.trim()).find(Boolean) || ''
    if (
      firstBlockFirstLine.length > 0
      && firstBlockFirstLine.length <= 40
      && !dividerOnlyPattern.test(firstBlockFirstLine)
      && !preambleHeaderPattern.test(firstBlockFirstLine)
      && !preambleMetaKeyPattern.test(firstBlockFirstLine)
      && !taggedOrSpeakerLinePattern.test(firstBlockFirstLine)
      && !actionMarkerPattern.test(firstBlockFirstLine)
    ) {
      inferredBlockTitle = firstBlockFirstLine.replace(/^#+\s*/, '').trim()
    }
    const keptBeforeScene = effectiveBlocks.slice(0, firstSceneBlockIdx).filter((block) => {
      if (dividerOnlyPattern.test(block)) return false
      const lines = block.split('\n').map((l) => l.trim()).filter(Boolean)
      if (lines.length === 0) return false
      if (preambleHeaderPattern.test(lines[0])) return false
      const looksLikeRealSceneContent =
        lines.some((l) => actionMarkerPattern.test(l))
        || parseExplicitTimecodeRange(block) !== null
        || quotedDialogueLinePattern.test(block)
        || lines.some(line => dialogueRecords.has(line))
      return looksLikeRealSceneContent
    })
    effectiveBlocks = [...keptBeforeScene, ...effectiveBlocks.slice(firstSceneBlockIdx)]
  } else if (firstSceneBlockIdx === -1 && effectiveBlocks.length >= 2) {
    const firstLines = effectiveBlocks[0].split('\n').map((l) => l.trim()).filter(Boolean)
    const secondFirstLine = effectiveBlocks[1].split('\n').map((l) => l.trim()).find(Boolean) || ''
    if (
      firstLines.length === 1
      && firstLines[0].length <= 40
      && !taggedOrSpeakerLinePattern.test(firstLines[0])
      && !actionMarkerPattern.test(firstLines[0])
      && headingPattern.test(secondFirstLine)
    ) {
      inferredBlockTitle = firstLines[0].replace(/^#+\s*/, '').trim()
      effectiveBlocks = effectiveBlocks.slice(1)
    }
  }

  const characterNames = new Set<string>()
  const locationMap = new Map<string, string>()
  const beats: OriginalScriptBeat[] = []
  const sceneGroups: Array<{
    heading: string
    locationName: string | null
    beatStartIndex: number
    beatEndIndex: number
    summary: string
  }> = []

  const appendSubBeat = (sub: {
    sceneHeading: string
    locationName?: string | null
    actionLines: string[]
    structuredLines: ScriptDialogueLine[]
    explicitRange: { startSec: number; endSec: number } | null
    rawFallback: string
  }) => {
    const visualAction = sub.actionLines.join(' ').trim() || sub.rawFallback.trim()
    if (!visualAction && sub.structuredLines.length === 0) return
    const beatIndex = beats.length + 1
    const baseBeat: OriginalScriptBeat = {
      beatIndex,
      ...(sub.explicitRange
        ? {
            explicitTiming: true,
            startSec: sub.explicitRange.startSec,
            endSec: sub.explicitRange.endSec,
            timecode: `${formatPastedScriptTimecode(sub.explicitRange.startSec)} - ${formatPastedScriptTimecode(sub.explicitRange.endSec)}`,
          }
        : {}),
      ...(sub.locationName ? { location: sub.locationName } : {}),
      sceneHeading: sub.sceneHeading,
      visualAction,
      dialogue: '',
      ...(beatIndex === 1 ? { hookNote: '跳过视频解析，直接导入原剧本开场段落' } : {}),
    }
    beats.push(
      sub.structuredLines.length > 0
        ? syncBeatDialogueFields(baseBeat, sub.structuredLines)
        : baseBeat,
    )
  }

  let currentSceneHeading: string | null = null
  let currentLocationName: string | null = null

  for (let blockIdx = 0; blockIdx < effectiveBlocks.length && beats.length < 2000; blockIdx += 1) {
    const block = effectiveBlocks[blockIdx]
    if (dividerOnlyPattern.test(block)) continue
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean)
    if (lines.length === 0) continue

    const firstLine = lines[0] || ''
    const looksLikeHeading = headingPattern.test(firstLine) && !actionMarkerPattern.test(firstLine)
    const headingMeta: { sceneHeading: string; locationName: string | null; castNames: string[] } = looksLikeHeading
      ? parseSceneHeadingMeta(firstLine)
      : {
          sceneHeading: currentSceneHeading || '场景 1',
          locationName: currentLocationName,
          castNames: [],
        }
    if (looksLikeHeading) {
      currentSceneHeading = headingMeta.sceneHeading
      if (headingMeta.locationName) {
        currentLocationName = headingMeta.locationName
      }
    }
    const directions: Record<string,string> = {}
    const bodyLines: string[] = []
    for (const line of looksLikeHeading ? lines.slice(1) : lines) {
      const field = line.match(/^(景别|运镜|镜头运动|画面描述|微表情|表情|台词情绪|语气|节奏|衔接|转场|与下一镜头衔接|与下一镜衔接|场景|音效|配乐|音效\/配乐|字幕|花字|台词|对白|对话)\s*[:：]\s*(.*)$/)
      if (!field) { bodyLines.push(line); continue }
      const [,label,value] = field
      if (/^(台词|对白|对话)$/.test(label)) {
        if (value && !/^(?:[（(【]?\s*(?:无|无台词|无对白|静默|留白|沉默)\s*[）)】]?|[-—]+)$/.test(value)) {
          bodyLines.push(taggedOrSpeakerLinePattern.test(value) ? value : `对白：${value}`)
        }
        continue
      }
      if (label === '字幕' || label === '花字') continue
      directions[label] = directions[label] ? `${directions[label]}\n${value}` : value
      bodyLines.push(line)
    }

    if (headingMeta.locationName && !locationMap.has(headingMeta.locationName)) {
      locationMap.set(headingMeta.locationName, `来自剧本场景「${headingMeta.sceneHeading}」`)
    }
    for (const cast of headingMeta.castNames) {
      characterNames.add(cast)
    }

    const blockStartBeatIndex = beats.length + 1
    const blockHeadingTimeRange = looksLikeHeading ? parseExplicitTimecodeRange(firstLine) : null

    // Check if this scene block contains multiple explicit action markers interleaved with dialogue
    // (e.g. multiple "【场景与动作】..." sections inside "## 场景1：...").
    const actionMarkerCount = bodyLines.filter((l) => actionMarkerPattern.test(l)).length
    if (actionMarkerCount >= 2) {
      let curActionLines: string[] = []
      let curDialogueLines: ScriptDialogueLine[] = []
      let curTimeRange: { startSec: number; endSec: number } | null = null

      const flushCurrentSubBeat = () => {
        if (curActionLines.length === 0 && curDialogueLines.length === 0) return
        appendSubBeat({
          sceneHeading: headingMeta.sceneHeading,
          locationName: headingMeta.locationName,
          actionLines: curActionLines,
          structuredLines: curDialogueLines,
          explicitRange: curTimeRange,
          rawFallback: curDialogueLines[0]?.text || '',
        })
        curActionLines = []
        curDialogueLines = []
        curTimeRange = null
      }

      for (const line of bodyLines) {
        if (beats.length >= 2000) break
        const actionMatch = line.match(actionMarkerPattern)
        if (actionMatch) {
          // Starting a new action block after dialogue (or after an existing action block) begins a new shot beat.
          if (curActionLines.length > 0 || curDialogueLines.length > 0) {
            flushCurrentSubBeat()
          }
          const actionText = (actionMatch[1] || '').trim()
          const lineRange = parseExplicitTimecodeRange(line)
          if (lineRange && !curTimeRange) curTimeRange = lineRange
          if (actionText) curActionLines.push(actionText)
          continue
        }

        const m = line.match(taggedOrSpeakerLinePattern)
        if (m && !metadataLabelPattern.test(m[1])) {
          const parsed = parseSingleDialogueLineText(line, 'dialogue')
          if (parsed) {
            if (isNamedCharacterSpeaker(parsed.speaker)) {
              characterNames.add(parsed.speaker)
            }
            curDialogueLines.push(parsed)
            continue
          }
        }

        const lineRange = parseExplicitTimecodeRange(line)
        if (lineRange && !curTimeRange) curTimeRange = lineRange
        curActionLines.push(line)
      }
      flushCurrentSubBeat()
    } else {
      const structuredLines: ScriptDialogueLine[] = []
      const actionLines: string[] = []
      let explicitRange = blockHeadingTimeRange
      for (const line of bodyLines) {
        const actionMatch = line.match(actionMarkerPattern)
        if (actionMatch) {
          const actionText = (actionMatch[1] || '').trim()
          if (actionText) actionLines.push(actionText)
          continue
        }
        const m = line.match(taggedOrSpeakerLinePattern)
        if (m && !metadataLabelPattern.test(m[1])) {
          const parsed = parseSingleDialogueLineText(line, 'dialogue')
          if (parsed) {
            if (isNamedCharacterSpeaker(parsed.speaker)) {
              characterNames.add(parsed.speaker)
            }
            structuredLines.push(parsed)
            continue
          }
        }
        const lineRange = parseExplicitTimecodeRange(line)
        if (lineRange && !explicitRange) explicitRange = lineRange
        actionLines.push(line)
      }

      appendSubBeat({
        sceneHeading: headingMeta.sceneHeading,
        locationName: headingMeta.locationName,
        actionLines,
        structuredLines,
        explicitRange,
        rawFallback: bodyLines.join(' ').trim() || block,
      })
    }

    if (Object.keys(directions).length) {
      for (let j = blockStartBeatIndex - 1; j < beats.length; j++) beats[j].directions = directions
    }
    if (looksLikeHeading && beats.length >= blockStartBeatIndex) {
      const firstBeatOfGroup = beats[blockStartBeatIndex - 1]
      sceneGroups.push({
        heading: headingMeta.locationName || headingMeta.sceneHeading,
        locationName: headingMeta.locationName,
        beatStartIndex: blockStartBeatIndex,
        beatEndIndex: beats.length,
        summary: (firstBeatOfGroup?.visualAction || '').slice(0, 72),
      })
    }
  }

  // Ensure at least 1 beat
  if (beats.length === 0) {
    beats.push({
      beatIndex: 1,
      sceneHeading: '场景 1',
      visualAction: fullScriptText,
      dialogue: '',
      hookNote: '跳过视频解析，直接导入原剧本开场段落',
    })
  }

  // Backfill cumulative startSec / endSec / timecode when explicit timecodes were not supplied
  const hasExplicitTimecodes = beats.some((b) => typeof b.endSec === 'number' && b.endSec > 0)
  let cursorSec = 0
  for (const beat of beats) {
    if (typeof beat.startSec === 'number' && typeof beat.endSec === 'number' && beat.endSec >= beat.startSec) {
      cursorSec = Math.max(cursorSec, beat.endSec)
      continue
    }
    const dur = estimatePastedBeatDurationSec(beat.visualAction, beat.dialogueLines || [])
    const startSec = cursorSec
    const endSec = cursorSec + dur
    beat.startSec = startSec
    beat.endSec = endSec
    beat.timecode = `${formatPastedScriptTimecode(startSec)} - ${formatPastedScriptTimecode(endSec)}`
    cursorSec = endSec
  }

  const maxExplicitEnd = hasExplicitTimecodes
    ? Math.max(...beats.map((b) => (typeof b.endSec === 'number' ? b.endSec : 0)))
    : 0
  const timedSpan = beats.length && beats.every(b=>b.explicitTiming && Number(b.endSec)>Number(b.startSec))
    ? Number(beats.reduce((sum,b)=>sum+Number(b.endSec)-Number(b.startSec),0).toFixed(3)) : 0
  const naturalDurationSec = timedSpan || Math.max(maxExplicitEnd, cursorSec)
  const inferredDuration = sanitizeTargetDurationSec(params.durationTargetSec)
    ?? (hasExplicitTimecodes ? Math.min(WORKFLOW_TARGET_DURATION_MAX_SEC, naturalDurationSec)
      : Math.max(15, Math.min(WORKFLOW_TARGET_DURATION_MAX_SEC, Math.round(naturalDurationSec))))

  // Auto-generate logical chapters for multi-scene long pasted scripts (>= 300s and >= 3 scene headings)
  const chapters: OriginalScriptChapter[] | undefined =
    inferredDuration >= 300 && sceneGroups.length >= 3
      ? sceneGroups.map((group, idx) => {
          const firstBeat = beats[group.beatStartIndex - 1]
          const lastBeat = beats[group.beatEndIndex - 1]
          const startSec = typeof firstBeat?.startSec === 'number' ? firstBeat.startSec : 0
          const endSec = typeof lastBeat?.endSec === 'number' ? lastBeat.endSec : startSec
          return {
            chapterIndex: idx + 1,
            title: group.heading,
            startSec,
            endSec: Math.max(startSec, endSec),
            timecode: `${formatPastedScriptTimecode(startSec)} - ${formatPastedScriptTimecode(Math.max(startSec, endSec))}`,
            summary: group.summary,
            beatStartIndex: group.beatStartIndex,
            beatEndIndex: group.beatEndIndex,
          }
        })
      : undefined

  const firstMeaningfulLine = fullScriptText.split('\n').map((l) => l.trim()).find(Boolean) || ''
  const title = cleanStr(params.title) || inferredBlockTitle || firstMeaningfulLine.replace(/^#+\s*/, '').slice(0, 32) || '粘贴导入剧本'

  return {
    sourceMode: 'pasted_script',
    title,
    summary: fullScriptText.slice(0, 140) + (fullScriptText.length > 140 ? '…' : ''),
    ...(groupIssue ? { groupIssue } : {}),
    estimatedDurationSec: inferredDuration,
    hookAnalysis:
      sceneGroups.length === 0
        ? '已降级为本地规则分段（未检测到标准场头，建议通过 S1 Skill 重新解析并补齐结构）'
        : '本地规则导入的文字剧本（若需按 S1 Skill 标准化资产与节拍，可在 S1 重新解析）',
    characters: Array.from(characterNames).map((name, idx) => ({
      name,
      role: idx === 0 ? '主角' : '角色',
      traits: '来自粘贴剧本对话角色',
    })),
    locations: Array.from(locationMap.entries()).map(([name, description]) => ({
      name,
      description,
    })),
    props: [],
    beats,
    ...(chapters && chapters.length > 0 ? { chapters } : {}),
    fullScriptText,
    cutHints: [],
    arkFileId: null,
    arkModel: null,
    rawAnalysisText: null,
  }
}

export const MAX_RAW_ANALYSIS_TEXT_CHARS = 120_000

export function truncateRawAnalysisText(
  rawText: string,
  maxChars = MAX_RAW_ANALYSIS_TEXT_CHARS,
): string {
  if (rawText.length <= maxChars) return rawText
  return `${rawText.slice(0, maxChars)}\n...[已截断：原始长度 ${rawText.length} 字符，保留前 ${maxChars} 字符]`
}

export function hasItemPendingAsyncTasks(
  item: Pick<BatchItemDTO, 'stageOutputs' | 'stageStates'> & { hasPendingAsyncTasks?: boolean },
): boolean {
  if (item.hasPendingAsyncTasks === true) return true

  for (const stage of WORKFLOW_STAGES) {
    const st = item.stageStates?.[stage]
    if (st?.status === 'running' && Array.isArray(st.taskIds) && st.taskIds.length > 0) {
      return true
    }
  }

  const s3Items = item.stageOutputs?.asset_extraction?.items || []
  for (const asset of s3Items) {
    if (asset.status === 'queued' || asset.status === 'processing' || asset.awaitingSourceAsset === true) return true
    if (asset.versions?.some((v) => v.status === 'queued' || v.status === 'processing')) return true
  }

  const s5Shots = item.stageOutputs?.video_gen?.shots || []
  for (const shot of s5Shots) {
    if (shot.takes?.some((t) => t.status === 'queued' || t.status === 'processing')) return true
  }

  return false
}

export function hasBatchRunPendingAsyncTasks(
  items?: readonly Pick<BatchItemDTO, 'stageOutputs' | 'stageStates'>[] | null,
): boolean {
  if (!items || items.length === 0) return false
  return items.some((item) => hasItemPendingAsyncTasks(item))
}

interface ShotMentionCandidate {
  lower: string
  length: number
  endsWithAsciiWord: boolean
  assetId: string
  assetName: string
  order: number
}

function buildShotMentionCandidates(
  assets: readonly Pick<WorkflowAssetItem, 'id' | 'name' | 'aliases'>[],
): ShotMentionCandidate[] {
  const candidates: ShotMentionCandidate[] = []
  let order = 0
  for (const asset of assets) {
    const id = cleanStr(asset.id)
    const canonicalName = cleanStr(asset.name)
    if (!id || !canonicalName) continue

    const rawTokens = [canonicalName, ...(Array.isArray(asset.aliases) ? asset.aliases : [])]
    const seenForAsset = new Set<string>()
    for (const raw of rawTokens) {
      const token = cleanStr(raw).replace(/^@+/, '')
      if (!token) continue
      const lower = token.toLowerCase()
      if (seenForAsset.has(lower)) continue
      seenForAsset.add(lower)
      candidates.push({
        lower,
        length: lower.length,
        endsWithAsciiWord: /[a-z0-9_]$/i.test(lower),
        assetId: id,
        assetName: canonicalName,
        order,
      })
      order += 1
    }
  }

  // Longest match first so `@林晚妈妈` beats `@林晚`, tie-break by original asset/name order.
  candidates.sort((a, b) => b.length - a.length || a.order - b.order)
  return candidates
}

function matchShotMentionCandidate(
  promptLower: string,
  afterAt: number,
  candidates: readonly ShotMentionCandidate[],
): ShotMentionCandidate | null {
  for (const cand of candidates) {
    if (!promptLower.startsWith(cand.lower, afterAt)) continue
    if (cand.endsWithAsciiWord) {
      const nextChar = promptLower[afterAt + cand.length]
      if (nextChar && /[a-z0-9_]/i.test(nextChar)) {
        continue
      }
    }
    return cand
  }
  return null
}

/**
 * Strips `@` before known S3 asset names/aliases inside spoken dialogue spans
 * (`{...}`, `“...”`, `‘...’`, `「...」`, `『...』`, `"..."`, `'...'`) so spoken
 * lines never contain `@资产名` tokens or bind dialogue-only characters to visual refs.
 */
export function stripAssetMentionsInDialogue(
  videoPrompt: string,
  assets: readonly Pick<WorkflowAssetItem, 'id' | 'name' | 'aliases'>[],
): { videoPrompt: string; strippedAssetIds: string[] } {
  if (typeof videoPrompt !== 'string' || !videoPrompt || !videoPrompt.includes('@') || !Array.isArray(assets) || assets.length === 0) {
    return { videoPrompt: typeof videoPrompt === 'string' ? videoPrompt : '', strippedAssetIds: [] }
  }

  const dialogueRanges = findQuotedDialogueRanges(videoPrompt)
  if (dialogueRanges.length === 0) {
    return { videoPrompt, strippedAssetIds: [] }
  }

  const candidates = buildShotMentionCandidates(assets)
  if (candidates.length === 0) {
    return { videoPrompt, strippedAssetIds: [] }
  }

  const promptLower = videoPrompt.toLowerCase()
  const strippedAssetIds: string[] = []
  const seenIds = new Set<string>()
  let result = ''
  let writeCursor = 0
  let cursor = 0

  while (cursor < promptLower.length) {
    const atIndex = promptLower.indexOf('@', cursor)
    if (atIndex === -1) break

    const afterAt = atIndex + 1
    if (!isInsideQuotedDialogue(dialogueRanges, atIndex)) {
      cursor = afterAt
      continue
    }

    const matched = matchShotMentionCandidate(promptLower, afterAt, candidates)
    if (matched) {
      result += videoPrompt.slice(writeCursor, atIndex)
      writeCursor = afterAt
      if (!seenIds.has(matched.assetId)) {
        seenIds.add(matched.assetId)
        strippedAssetIds.push(matched.assetId)
      }
      cursor = afterAt + matched.length
    } else {
      cursor = afterAt
    }
  }

  if (strippedAssetIds.length === 0) {
    return { videoPrompt, strippedAssetIds: [] }
  }

  result += videoPrompt.slice(writeCursor)
  return { videoPrompt: result, strippedAssetIds }
}

/**
 * Reconciles `@AssetName` and `@Alias` mentions inside a shot's `videoPrompt` against
 * S3 assets. Matches case-insensitively with longest-match-first precedence, preserving
 * first-appearance order in `videoPrompt` and deduplicating by asset ID.
 * Mentions inside spoken dialogue spans (`{...}`, `“...”`, `「...」`, etc.) are ignored.
 */
export function reconcileShotAssetMentions(
  videoPrompt: string,
  assets: readonly Pick<WorkflowAssetItem, 'id' | 'name' | 'aliases'>[],
): { referencedAssetIds: string[]; referencedAssetNames: string[] } {
  if (typeof videoPrompt !== 'string' || !videoPrompt || !Array.isArray(assets) || assets.length === 0) {
    return { referencedAssetIds: [], referencedAssetNames: [] }
  }

  const candidates = buildShotMentionCandidates(assets)
  if (candidates.length === 0) {
    return { referencedAssetIds: [], referencedAssetNames: [] }
  }

  const dialogueRanges = findQuotedDialogueRanges(videoPrompt)
  const promptLower = videoPrompt.toLowerCase()
  const referencedAssetIds: string[] = []
  const referencedAssetNames: string[] = []
  const seenIds = new Set<string>()

  let cursor = 0
  while (cursor < promptLower.length) {
    const atIndex = promptLower.indexOf('@', cursor)
    if (atIndex === -1) break

    const afterAt = atIndex + 1
    if (isInsideQuotedDialogue(dialogueRanges, atIndex)) {
      cursor = afterAt
      continue
    }

    const matched = matchShotMentionCandidate(promptLower, afterAt, candidates)
    if (matched) {
      if (!seenIds.has(matched.assetId)) {
        seenIds.add(matched.assetId)
        referencedAssetIds.push(matched.assetId)
        referencedAssetNames.push(matched.assetName)
      }
      cursor = afterAt + matched.length
    } else {
      cursor = afterAt
    }
  }

  return { referencedAssetIds, referencedAssetNames }
}
