import { NextRequest, NextResponse } from 'next/server'
import { inflateSync } from 'node:zlib'
import mammoth from 'mammoth'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { requireUserAuth, isErrorResponse } from '@/lib/api-auth'
import { hasAccountPermissions, isManagementRole, normalizeAccountRole } from '@/lib/account/permissions'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { toMoneyNumber } from '@/lib/billing/money'
import { isArtStyleValue, isCustomArtStyleValue } from '@/lib/constants'
import { resolveTaskLocale } from '@/lib/task/resolve-locale'
import { TASK_STATUS } from '@/lib/task/types'
import { buildProjectWorkflowSummary } from '@/lib/projects/workflow-summary'
import { toProductionWork } from '@/lib/projects/hierarchy'
import {
  containsInternalRecordMarker,
  isInternalUsageCostRecord,
} from '@/lib/workspace/internal-record-visibility'
import {
  formatProjectValidationIssue,
  normalizeProjectDraft,
  validateProjectDraft,
  type ProjectDraftInput,
} from '@/lib/projects/validation'
import {
  buildProjectDescription,
  normalizeInitialEpisodeRange,
  normalizeProjectCreationConfig,
  workflowModeForContentType,
  type InitialEpisodeRange,
  type ProjectCreationConfig,
} from '@/lib/projects/creation-config'
import { logError, logInfo } from '@/lib/logging/core'
import {
  getWorkspaceActor,
  projectReadScopeWhere,
  requireWorkProjectCreator,
  workspaceUserWhere,
} from '@/lib/collaboration/access'
import type { AssignmentStage } from '@/lib/collaboration/assignment-policy'
import { inheritMaterialsIntoProject, readInheritAssetsRequest } from '@/lib/frameos/material-inherit-service'
import {
  cleanupUploadedProjectStyleReferences,
  persistProjectStyleReferenceMedia,
  prepareProjectStyleReferences,
  uploadProjectStyleReferences,
  type PreparedStyleReference,
} from '@/lib/projects/style-reference-upload'
import {
  PROJECT_ROLE_ASSIGNEE_ROLES,
  assertProjectRoleAssignee,
  projectAssigneeForStage,
  readProjectRoleAssignees,
  uniqueProjectRoleAssigneeIds,
  type ProjectRoleAssignees,
} from '@/lib/projects/project-role-assignments'
import { setAccountActorContext } from '@/lib/account/request-context'
import { createInitialBatchRunForProject } from '@/lib/batch-workflow/service'
import {
  BATCH_RUN_MODE_VALUES,
  isValidImageAspectRatioInput,
  isValidVideoAspectRatioInput,
  normalizeBatchItemInputPayload,
  type BatchRunItemSeedInput,
  type BatchRunMode,
  type CreateInitialBatchRunForProjectInput,
  type WorkflowModelConfig,
  type WorkflowStageParamsMap,
} from '@/lib/batch-workflow/types'

function normalizeProjectBatchSeedItem(raw: unknown, label: string): BatchRunItemSeedInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError('INVALID_PARAMS', { message: `${label} 必须为对象。` })
  }
  const obj = raw as Record<string, unknown>
  if (obj.input !== undefined && (!obj.input || typeof obj.input !== 'object' || Array.isArray(obj.input))) {
    throw new ApiError('INVALID_PARAMS', { message: `${label}.input 必须为对象。` })
  }
  const rawInput = (obj.input && typeof obj.input === 'object' && !Array.isArray(obj.input)
    ? obj.input
    : obj) as Record<string, unknown>
  if (
    rawInput.aspectRatio !== undefined
    && rawInput.aspectRatio !== null
    && !isValidVideoAspectRatioInput(rawInput.aspectRatio)
  ) {
    throw new ApiError('INVALID_PARAMS', {
      message: `${label}.aspectRatio 不受支持（支持 9:16、16:9、3:4、4:3、1:1、21:9、adaptive）。`,
    })
  }
  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : undefined
  return {
    ...(title ? { title } : {}),
    input: normalizeBatchItemInputPayload(rawInput),
  }
}

function hasSeedItemContent(seed: BatchRunItemSeedInput): boolean {
  const input = seed.input
  return Boolean(
    input.sourceVideoMaterialId
    || input.sourceVideoStorageKey
    || input.sourceVideoUrl
    || input.pastedScript
    || input.productName,
  )
}

function parseBatchWorkflowProjectConfig(rawValue: unknown): CreateInitialBatchRunForProjectInput | null {
  if (rawValue === undefined || rawValue === null || rawValue === '') return null
  let parsed: unknown = rawValue
  if (typeof rawValue === 'string') {
    const trimmed = rawValue.trim()
    if (!trimmed) return null
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      throw new ApiError('INVALID_PARAMS', { message: 'batchWorkflow 配置 JSON 格式无效。' })
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ApiError('INVALID_PARAMS', { message: 'batchWorkflow 配置必须为对象。' })
  }
  const obj = parsed as Record<string, unknown>
  if (obj.runMode !== undefined && !BATCH_RUN_MODE_VALUES.includes(obj.runMode as BatchRunMode)) {
    throw new ApiError('INVALID_PARAMS', { message: 'batchWorkflow.runMode 必须为 gated 或 auto。' })
  }
  if (obj.templateId !== undefined && obj.templateId !== null && typeof obj.templateId !== 'string') {
    throw new ApiError('INVALID_PARAMS', { message: 'batchWorkflow.templateId 必须为字符串。' })
  }
  if (obj.track !== undefined && obj.track !== null && typeof obj.track !== 'string') {
    throw new ApiError('INVALID_PARAMS', { message: 'batchWorkflow.track 必须为字符串。' })
  }
  const rawTitle = obj.title ?? obj.name
  if (rawTitle !== undefined && rawTitle !== null && typeof rawTitle !== 'string') {
    throw new ApiError('INVALID_PARAMS', { message: 'batchWorkflow.title 必须为字符串。' })
  }
  if (
    obj.modelConfig !== undefined
    && obj.modelConfig !== null
    && (typeof obj.modelConfig !== 'object' || Array.isArray(obj.modelConfig))
  ) {
    throw new ApiError('INVALID_PARAMS', { message: 'batchWorkflow.modelConfig 必须为对象。' })
  }
  if (obj.modelConfig && typeof obj.modelConfig === 'object' && !Array.isArray(obj.modelConfig)) {
    const mc = obj.modelConfig as Record<string, unknown>
    if (mc.imageAspectRatio !== undefined && !isValidImageAspectRatioInput(mc.imageAspectRatio)) {
      throw new ApiError('INVALID_PARAMS', {
        message: 'batchWorkflow.modelConfig.imageAspectRatio 不受支持（支持 16:9、9:16、1:1、4:3、3:4、3:2、2:3、21:9、auto）。',
      })
    }
    if (mc.videoAspectRatio !== undefined && !isValidVideoAspectRatioInput(mc.videoAspectRatio)) {
      throw new ApiError('INVALID_PARAMS', {
        message: 'batchWorkflow.modelConfig.videoAspectRatio 不受支持（支持 9:16、16:9、3:4、4:3、1:1、21:9、adaptive）。',
      })
    }
  }
  if (
    obj.stageSkillOverrides !== undefined
    && obj.stageSkillOverrides !== null
    && (typeof obj.stageSkillOverrides !== 'object' || Array.isArray(obj.stageSkillOverrides))
  ) {
    throw new ApiError('INVALID_PARAMS', { message: 'batchWorkflow.stageSkillOverrides 必须为对象。' })
  }
  if (
    obj.stageParams !== undefined
    && obj.stageParams !== null
    && (typeof obj.stageParams !== 'object' || Array.isArray(obj.stageParams))
  ) {
    throw new ApiError('INVALID_PARAMS', { message: 'batchWorkflow.stageParams 必须为对象。' })
  }
  if (
    obj.initialProduct !== undefined
    && obj.initialProduct !== null
    && (typeof obj.initialProduct !== 'object' || Array.isArray(obj.initialProduct))
  ) {
    throw new ApiError('INVALID_PARAMS', { message: 'batchWorkflow.initialProduct 必须为对象。' })
  }
  if (obj.hookAngles !== undefined && obj.hookAngles !== null && !Array.isArray(obj.hookAngles)) {
    throw new ApiError('INVALID_PARAMS', { message: 'batchWorkflow.hookAngles 必须为字符串数组。' })
  }
  if (obj.items !== undefined && obj.items !== null && !Array.isArray(obj.items)) {
    throw new ApiError('INVALID_PARAMS', { message: 'batchWorkflow.items 必须为数组。' })
  }
  if (
    obj.initialItem !== undefined
    && obj.initialItem !== null
    && (typeof obj.initialItem !== 'object' || Array.isArray(obj.initialItem))
  ) {
    throw new ApiError('INVALID_PARAMS', { message: 'batchWorkflow.initialItem 必须为对象。' })
  }
  for (const field of [
    'pastedScript',
    'sourceVideoMaterialId',
    'sourceVideoStorageKey',
    'sourceVideoUrl',
    'sourceVideoFileName',
  ] as const) {
    if (obj[field] !== undefined && obj[field] !== null && typeof obj[field] !== 'string') {
      throw new ApiError('INVALID_PARAMS', { message: `batchWorkflow.${field} 必须为字符串。` })
    }
  }
  if (obj.skipScriptRewrite !== undefined && typeof obj.skipScriptRewrite !== 'boolean') {
    throw new ApiError('INVALID_PARAMS', { message: 'batchWorkflow.skipScriptRewrite 必须为布尔值。' })
  }

  let normalizedItems: BatchRunItemSeedInput[] | null = null
  if (Array.isArray(obj.items) && obj.items.length > 0) {
    normalizedItems = obj.items.map((entry, idx) =>
      normalizeProjectBatchSeedItem(entry, `batchWorkflow.items[${idx}]`),
    )
  } else if (obj.initialItem && typeof obj.initialItem === 'object' && !Array.isArray(obj.initialItem)) {
    const seed = normalizeProjectBatchSeedItem(obj.initialItem, 'batchWorkflow.initialItem')
    if (hasSeedItemContent(seed)) {
      normalizedItems = [seed]
    }
  }

  return {
    templateId: typeof obj.templateId === 'string' ? obj.templateId.trim() || null : null,
    track: typeof obj.track === 'string' ? obj.track.trim() || null : null,
    ...(obj.runMode !== undefined ? { runMode: obj.runMode as BatchRunMode } : {}),
    ...(typeof rawTitle === 'string' && rawTitle.trim() ? { title: rawTitle.trim() } : {}),
    ...(obj.modelConfig !== undefined
      ? { modelConfig: obj.modelConfig as Partial<WorkflowModelConfig> | null }
      : {}),
    ...(obj.stageSkillOverrides !== undefined
      ? { stageSkillOverrides: obj.stageSkillOverrides as Record<string, string> | null }
      : {}),
    ...(obj.stageParams !== undefined
      ? { stageParams: obj.stageParams as WorkflowStageParamsMap | null }
      : {}),
    ...(normalizedItems ? { items: normalizedItems } : {}),
    ...(obj.pastedScript !== undefined ? { pastedScript: obj.pastedScript as string | null } : {}),
    ...(obj.skipScriptRewrite === true ? { skipScriptRewrite: true } : {}),
    ...(obj.sourceVideoMaterialId !== undefined ? { sourceVideoMaterialId: obj.sourceVideoMaterialId as string | null } : {}),
    ...(obj.sourceVideoStorageKey !== undefined ? { sourceVideoStorageKey: obj.sourceVideoStorageKey as string | null } : {}),
    ...(obj.sourceVideoUrl !== undefined ? { sourceVideoUrl: obj.sourceVideoUrl as string | null } : {}),
    ...(obj.sourceVideoFileName !== undefined ? { sourceVideoFileName: obj.sourceVideoFileName as string | null } : {}),
    ...(obj.initialProduct !== undefined ? { initialProduct: obj.initialProduct as Record<string, unknown> | null } : {}),
    ...(obj.hookAngles !== undefined ? { hookAngles: obj.hookAngles as string[] | null } : {}),
  }
}

function readProjectDraftBody(body: unknown): ProjectDraftInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { name: '' }
  }

  const payload = body as Record<string, unknown>
  return {
    name: typeof payload.name === 'string' ? payload.name : '',
    description: typeof payload.description === 'string' ? payload.description : null,
  }
}

const INITIAL_IMPORT_TEXT_MAX_LENGTH = 200_000
const INITIAL_IMPORT_EPISODE_NAME_MAX_LENGTH = 100
const CREATE_PROJECT_SCRIPT_MAX_BYTES = 10 * 1024 * 1024

interface ParsedCreateProjectBody {
  rawBody: Record<string, unknown>
  draft: ProjectDraftInput
  initialImportDraft: {
    pendingImportText: string | null
    pendingImportEpisodeName: string | null
  }
  initialEpisodeRange: InitialEpisodeRange | null
  config: ProjectCreationConfig
  preparedStyleReferences: PreparedStyleReference[]
}

function startInitialProjectImport(input: { projectId: string; userId: string }): void {
  void import('@/lib/novel-promotion/project-import-pipeline')
    .then(({ runProjectImportPipeline }) => runProjectImportPipeline({
      projectId: input.projectId,
      userId: input.userId,
    }))
    .then((result) => {
      logInfo('[Projects API] 初始剧本导入后台完成', {
        projectId: input.projectId,
        episodes: result.episodes.length,
        assets: result.assets,
      })
    })
    .catch((err) => {
      logError('[Projects API] 初始剧本导入后台失败', {
        projectId: input.projectId,
        error: err,
      })
    })
}

function normalizeOptionalText(value: unknown, maxLength: number, field: string): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.length > maxLength) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'FIELD_TOO_LONG',
      field,
      limit: maxLength,
      message: `${field} is too long`,
    })
  }
  return trimmed
}

function readStringField(source: Record<string, unknown>, field: string): string | null {
  const value = source[field]
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed || null
}

function decodePdfLiteral(value: string): string {
  return value
    .replace(/\\([nrtbf()\\])/g, (_, ch: string) => {
      if (ch === 'n') return '\n'
      if (ch === 'r') return '\r'
      if (ch === 't') return '\t'
      if (ch === 'b') return '\b'
      if (ch === 'f') return '\f'
      return ch
    })
    .replace(/\\([0-7]{1,3})/g, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)))
}

function extractPdfTextFromSource(source: string): string {
  const chunks: string[] = []
  for (const match of source.matchAll(/\((?:\\.|[^\\)])*\)\s*Tj/g)) {
    chunks.push(decodePdfLiteral(match[0].replace(/\)\s*Tj$/, '').slice(1)))
  }
  for (const match of source.matchAll(/\[([\s\S]*?)\]\s*TJ/g)) {
    const segment = match[1]
    for (const part of segment.matchAll(/\((?:\\.|[^\\)])*\)/g)) {
      chunks.push(decodePdfLiteral(part[0].slice(1, -1)))
    }
  }
  return chunks.join('\n')
}

function extractPdfStreams(buffer: Buffer): string[] {
  const source = buffer.toString('latin1')
  const streams: string[] = [source]
  const streamPattern = /(<<[\s\S]{0,2000}?>>)\s*stream\r?\n([\s\S]*?)\r?\nendstream/g
  for (const match of source.matchAll(streamPattern)) {
    const dictionary = match[1]
    const raw = Buffer.from(match[2], 'latin1')
    if (!dictionary.includes('/FlateDecode')) {
      streams.push(raw.toString('latin1'))
      continue
    }
    try {
      streams.push(inflateSync(raw).toString('latin1'))
    } catch {
      // Ignore streams we cannot inflate; other streams may still contain text.
    }
  }
  return streams
}

function normalizeExtractedText(text: string): string {
  return text
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function extractPdfText(buffer: Buffer): string {
  const text = normalizeExtractedText(extractPdfStreams(buffer).map(extractPdfTextFromSource).join('\n'))
  if (!text) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'SCRIPT_FILE_UNREADABLE',
      field: 'scriptFile',
      message: '无法从该 PDF 提取文本；请上传文本型 PDF，或先转换为 txt/docx。',
    })
  }
  return text
}

async function extractScriptTextFromFile(file: File): Promise<string> {
  if (file.size > CREATE_PROJECT_SCRIPT_MAX_BYTES) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'SCRIPT_FILE_TOO_LARGE',
      field: 'scriptFile',
      limit: CREATE_PROJECT_SCRIPT_MAX_BYTES,
      message: 'Script file is too large',
    })
  }
  const name = file.name.toLowerCase()
  const buffer = Buffer.from(await file.arrayBuffer())
  let text = ''
  if (name.endsWith('.txt') || file.type.startsWith('text/')) {
    text = buffer.toString('utf8')
  } else if (name.endsWith('.docx') || file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    const result = await mammoth.extractRawText({ buffer })
    text = result.value
  } else if (name.endsWith('.pdf') || file.type === 'application/pdf') {
    text = extractPdfText(buffer)
  } else {
    throw new ApiError('INVALID_PARAMS', {
      code: 'SCRIPT_FILE_TYPE_UNSUPPORTED',
      field: 'scriptFile',
      message: 'Only txt, docx and text-based pdf files are supported',
    })
  }
  return normalizeOptionalText(text, INITIAL_IMPORT_TEXT_MAX_LENGTH, 'initialNovelText') || ''
}

function readInitialImportDraftBody(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { pendingImportText: null, pendingImportEpisodeName: null }
  }

  const payload = body as Record<string, unknown>
  return {
    pendingImportText: normalizeOptionalText(
      payload.initialNovelText ?? payload.pendingImportText,
      INITIAL_IMPORT_TEXT_MAX_LENGTH,
      'initialNovelText',
    ),
    pendingImportEpisodeName: normalizeOptionalText(
      payload.initialEpisodeName ?? payload.pendingImportEpisodeName,
      INITIAL_IMPORT_EPISODE_NAME_MAX_LENGTH,
      'initialEpisodeName',
    ),
  }
}

async function readCreateProjectBody(request: NextRequest): Promise<ParsedCreateProjectBody> {
  const contentType = request.headers.get('content-type') || ''
  if (contentType.includes('multipart/form-data')) {
    const form = await request.formData()
    const preparedStyleReferences = await prepareProjectStyleReferences(form)
    const rawBody: Record<string, unknown> = {}
    for (const [key, value] of form.entries()) {
      if (typeof value === 'string') rawBody[key] = value
    }
    const scriptFile = form.get('scriptFile')
    if (scriptFile instanceof File && scriptFile.size > 0) {
      rawBody.initialNovelText = await extractScriptTextFromFile(scriptFile)
      rawBody.initialEpisodeName = readStringField(rawBody, 'initialEpisodeName') || scriptFile.name.replace(/\.[^.]+$/, '')
    }
    const explicitDescription = readStringField(rawBody, 'description')
    const config = normalizeProjectCreationConfig(rawBody)
    rawBody.description = buildProjectDescription(config, explicitDescription)
    return {
      rawBody,
      draft: readProjectDraftBody(rawBody),
      initialImportDraft: readInitialImportDraftBody(rawBody),
      initialEpisodeRange: normalizeInitialEpisodeRange(rawBody),
      config,
      preparedStyleReferences,
    }
  }

  const json = await request.json()
  const rawBody = json && typeof json === 'object' && !Array.isArray(json)
    ? json as Record<string, unknown>
    : {}
  const explicitDescription = readStringField(rawBody, 'description')
  const config = normalizeProjectCreationConfig(rawBody)
  if (
    rawBody.projectLevel !== undefined ||
    rawBody.contentType !== undefined ||
    rawBody.projectStyle !== undefined ||
    rawBody.materialType !== undefined ||
    rawBody.targetEpisodeCount !== undefined ||
    rawBody.targetAudience !== undefined ||
    rawBody.videoResolution !== undefined ||
    rawBody.targetEpisodeDurationSeconds !== undefined
  ) {
    rawBody.description = buildProjectDescription(config, explicitDescription)
  }
  return {
    rawBody,
    draft: readProjectDraftBody(rawBody),
    initialImportDraft: readInitialImportDraftBody(rawBody),
    initialEpisodeRange: normalizeInitialEpisodeRange(rawBody),
    config,
    preparedStyleReferences: [],
  }
}

async function validateProjectRoleAssignees(
  workspaceOwnerId: string,
  assignees: ProjectRoleAssignees,
): Promise<ProjectRoleAssignees> {
  const userIds = uniqueProjectRoleAssigneeIds(assignees)
  if (userIds.length === 0) return assignees
  const users = await prisma.user.findMany({
    where: {
      id: { in: userIds },
      status: 'active',
      ...workspaceUserWhere(workspaceOwnerId),
    },
    select: { id: true, role: true, permissions: true, status: true },
  })
  const byId = new Map(users.map((user) => [user.id, user]))
  for (const role of PROJECT_ROLE_ASSIGNEE_ROLES) {
    const userId = assignees[role]
    assertProjectRoleAssignee(assignees, userId ? byId.get(userId) : null, role)
  }
  return assignees
}

async function createInitialWorkflowAssignment(
  tx: Prisma.TransactionClient,
  input: {
    workspaceOwnerId: string
    projectId: string
    episodeId: string | null
    scopeId: string
    stage: AssignmentStage
    matched: boolean
    createdById: string
    assignees: ProjectRoleAssignees
  },
): Promise<void> {
  const assigneeUserId = projectAssigneeForStage(input.assignees, input.stage)
  const status = assigneeUserId ? 'in_progress' : 'unassigned'
  const assignedAt = assigneeUserId ? new Date() : null
  await tx.workflowAssignment.create({
    data: {
      workspaceOwnerId: input.workspaceOwnerId,
      projectId: input.projectId,
      episodeId: input.episodeId,
      scopeId: input.scopeId,
      stage: input.stage,
      status,
      matched: input.matched,
      assigneeUserId,
      assignedById: assigneeUserId ? input.createdById : null,
      assignedAt,
      events: {
        create: {
          workspaceOwnerId: input.workspaceOwnerId,
          actorUserId: input.createdById,
          eventType: assigneeUserId ? 'assigned' : 'created',
          toStatus: status,
          payload: {
            source: 'project_create',
            stage: input.stage,
            scopeId: input.scopeId,
            ...(assigneeUserId ? { assigneeUserId } : {}),
          },
        },
      },
    },
  })
}

// GET - 获取用户的作品（支持分页和搜索）
export const GET = apiHandler(async (request: NextRequest) => {
  // 🔐 统一权限验证
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult
  const { session } = authResult

  // 获取查询参数并钳制分页边界（防 NaN / 负页 / 超大拖库）
  const { searchParams } = new URL(request.url)
  const rawPage = Number.parseInt(searchParams.get('page') || '1', 10)
  const rawPageSize = Number.parseInt(searchParams.get('pageSize') || '12', 10)
  const page = Number.isFinite(rawPage) && rawPage > 0 ? Math.min(10_000, rawPage) : 1
  const pageSize = Number.isFinite(rawPageSize) && rawPageSize > 0 ? Math.min(100, rawPageSize) : 12
  const search = searchParams.get('search') || ''

  // 构建查询条件
  const projectScope = projectReadScopeWhere(session)
  let where: Prisma.ProjectWhereInput = projectScope

  // 如果有搜索关键词，搜索名称和描述
  // 注意：SQLite 不支持 mode: 'insensitive'，但 SQLite 的 LIKE 默认即大小写不敏感（ASCII 范围）
  if (search.trim()) {
    where = {
      AND: [
        projectScope,
        { OR: [
          { name: { contains: search.trim() } },
          { description: { contains: search.trim() } },
        ] },
      ],
    }
  }

  // ⚡ 并行执行：获取总数 + 分页数据
  // 排序优先级：最近访问时间（有值的优先） > 更新时间
  const [total, allProjects] = await Promise.all([
    prisma.project.count({ where }),
    prisma.project.findMany({
      where,
      orderBy: { updatedAt: 'desc' },  // 先按更新时间排序获取所有匹配作品
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { work: { select: { name: true } } },
    })
  ])

  // 在应用层重新排序：
  // 1. 新创建但未访问过的作品（无 lastAccessedAt）按创建时间降序排在最前
  // 2. 访问过的作品按访问时间降序
  const projects = [...allProjects].sort((a, b) => {
    // 两个都没有访问时间，按创建时间降序（新创建的排前面）
    if (!a.lastAccessedAt && !b.lastAccessedAt) {
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    }
    // 只有 a 没有访问时间（新创建），a 排前面
    if (!a.lastAccessedAt && b.lastAccessedAt) return -1
    // 只有 b 没有访问时间（新创建），b 排前面
    if (a.lastAccessedAt && !b.lastAccessedAt) return 1
    // 两个都有访问时间，按访问时间降序
    return new Date(b.lastAccessedAt!).getTime() - new Date(a.lastAccessedAt!).getTime()
  })

  // 获取作品 ID 列表
  const projectIds = projects.map(p => p.id)

  // ⚡ 并行获取：费用 + 作品统计 + 后端工作流状态
  const [costsByProject, novelProjects, workflowStageRows, activeTasksByProject] = await Promise.all([
    // 一次性获取所有作品的费用（代替 N+1 查询）
    projectIds.length > 0 ? prisma.usageCost.findMany({
      where: {
        projectId: { in: projectIds },
      },
      select: {
        projectId: true,
        cost: true,
        action: true,
        apiType: true,
        model: true,
        metadata: true,
      },
    }) : Promise.resolve([]),
    // 一次性获取所有作品的统计数据
    projectIds.length > 0 ? prisma.novelPromotionProject.findMany({
      where: { projectId: { in: projectIds } },
      select: {
        projectId: true,
        _count: {
          select: {
            episodes: true,
            characters: true,
            locations: true
          }
        },
        episodes: {
          orderBy: { episodeNumber: 'asc' },
          select: {
            episodeNumber: true,
            novelText: true,
            storyboards: {
              select: {
                _count: {
                  select: { panels: true }
                },
                panels: {
                  where: {
                    OR: [
                      { imageUrl: { not: null } },
                      { videoUrl: { not: null } },
                    ]
                  },
                  select: {
                    imageUrl: true,
                    videoUrl: true
                  }
                }
              }
            }
          }
        }
      }
    }) : Promise.resolve([]),
    projectIds.length > 0 ? prisma.workflowStageState.findMany({
      where: {
        projectId: { in: projectIds },
      },
      select: {
        projectId: true,
        scopeId: true,
        stageKey: true,
        status: true,
        progress: true,
        reviewState: true,
        blocker: true,
        errorMessage: true,
        approvedAt: true,
        updatedAt: true,
      },
      orderBy: {
        updatedAt: 'desc',
      },
    }) : Promise.resolve([]),
    projectIds.length > 0 ? prisma.task.findMany({
      where: {
        projectId: { in: projectIds },
        status: { in: [TASK_STATUS.QUEUED, TASK_STATUS.PROCESSING] },
      },
      select: {
        projectId: true,
        type: true,
        targetType: true,
        errorMessage: true,
      },
    }) : Promise.resolve([]),
  ])

  // 构建费用映射表
  const costMap = new Map<string, number>()
  for (const item of costsByProject) {
    if (isInternalUsageCostRecord(item)) continue
    costMap.set(item.projectId, (costMap.get(item.projectId) ?? 0) + toMoneyNumber(item.cost))
  }

  // 构建统计映射表 + 第一集预览
  const statsMap = new Map<string, { episodes: number; images: number; videos: number; panels: number; firstEpisodePreview: string | null }>(
    novelProjects.map(np => {
      let imageCount = 0
      let videoCount = 0
      let panelCount = 0
      for (const ep of np.episodes) {
        for (const sb of ep.storyboards) {
          panelCount += sb._count.panels
          for (const panel of sb.panels) {
            if (panel.imageUrl) imageCount++
            if (panel.videoUrl) videoCount++
          }
        }
      }
      // 取第一集的 novelText 前 100 字作为预览
      const firstEp = np.episodes[0]
      const preview = firstEp?.novelText ? firstEp.novelText.slice(0, 100) : null
      return [np.projectId, {
        episodes: np._count.episodes,
        images: imageCount,
        videos: videoCount,
        panels: panelCount,
        firstEpisodePreview: preview
      }]
    })
  )

  const workflowStageMap = new Map<string, typeof workflowStageRows>()
  for (const row of workflowStageRows) {
    const current = workflowStageMap.get(row.projectId) || []
    current.push(row)
    workflowStageMap.set(row.projectId, current)
  }

  const activeTaskCountMap = new Map<string, number>()
  for (const task of activeTasksByProject) {
    if (containsInternalRecordMarker(task.type, task.targetType, task.errorMessage)) continue
    activeTaskCountMap.set(task.projectId, (activeTaskCountMap.get(task.projectId) ?? 0) + 1)
  }

  // 合并作品、费用与统计
  const projectsWithStats = projects.map(project => ({
    ...project,
    totalCost: costMap.get(project.id) ?? 0,
    stats: statsMap.get(project.id) ?? { episodes: 0, images: 0, videos: 0, panels: 0, firstEpisodePreview: null },
    workflowSummary: buildProjectWorkflowSummary({
      stats: statsMap.get(project.id) ?? { episodes: 0, images: 0, videos: 0, panels: 0 },
      stages: workflowStageMap.get(project.id) ?? [],
      activeTaskCount: activeTaskCountMap.get(project.id) ?? 0,
    }),
  }))

  return NextResponse.json({
    works: projectsWithStats.map((project) => toProductionWork(project)),
    projects: projectsWithStats,
    pagination: {
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize)
    }
  })
})

// POST - 创建新作品
export const POST = apiHandler(async (request: NextRequest) => {
  // 🔐 统一权限验证
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult
  const { session } = authResult

  const {
    rawBody,
    draft,
    initialImportDraft,
    initialEpisodeRange,
    config,
    preparedStyleReferences,
  } = await readCreateProjectBody(request)
  if (initialImportDraft.pendingImportText && initialEpisodeRange) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'INITIAL_PROJECT_SOURCE_CONFLICT',
      message: '导入剧本与指定空白集数范围不能同时提交。',
    })
  }
  const validationIssue = validateProjectDraft(draft)
  if (validationIssue) {
    const locale = resolveTaskLocale(request, rawBody) ?? 'zh'
    throw new ApiError('INVALID_PARAMS', {
      code: validationIssue.code,
      field: validationIssue.field,
      ...(typeof validationIssue.limit === 'number' ? { limit: validationIssue.limit } : {}),
      message: formatProjectValidationIssue(validationIssue, locale),
    })
  }

  const { name, description } = normalizeProjectDraft(draft)
  const actor = getWorkspaceActor(session)

  const rawWorkId = rawBody.parentProjectId ?? rawBody.workId ?? rawBody.work_id
  const requestedWorkId = typeof rawWorkId === 'string' ? rawWorkId.trim() : ''
  if (
    rawBody.creationMode !== undefined
    && rawBody.creationMode !== 'canvas'
    && rawBody.creationMode !== 'workflow'
    && rawBody.creationMode !== 'batch_workflow'
  ) {
    throw new ApiError('INVALID_PARAMS', { message: '创作方式必须为 canvas、workflow 或 batch_workflow。' })
  }
  if (rawBody.createBlankCanvas !== undefined && typeof rawBody.createBlankCanvas !== 'boolean' && rawBody.createBlankCanvas !== 'true' && rawBody.createBlankCanvas !== 'false') {
    throw new ApiError('INVALID_PARAMS', { message: 'createBlankCanvas 必须为布尔值。' })
  }
  const creationMode = rawBody.creationMode || (rawBody.createBlankCanvas === true || rawBody.createBlankCanvas === 'true' ? 'canvas' : 'workflow')
  const createBlankCanvas = creationMode === 'canvas' || rawBody.createBlankCanvas === true || rawBody.createBlankCanvas === 'true'
  const batchWorkflowConfig = creationMode === 'batch_workflow'
    ? parseBatchWorkflowProjectConfig(rawBody.batchWorkflow)
    : null
  const inheritRequest = readInheritAssetsRequest(rawBody)
  if (inheritRequest && !createBlankCanvas && creationMode !== 'batch_workflow') {
    throw new ApiError('INVALID_PARAMS', {
      code: 'INHERIT_REQUIRES_CANVAS',
      message: '只有以画布或风格工作流方式创建作品时才能继承资产。',
    })
  }
  const parentIds = [rawBody.parentProjectId, rawBody.workId, rawBody.work_id]
    .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
    .map((value) => value.trim())
  if (new Set(parentIds).size > 1) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'PARENT_PROJECT_CONFLICT',
      message: '所属项目不一致，请重新选择项目。',
    })
  }
  const rawCollaborationMode = rawBody.collaborationMode ?? rawBody.collaboration_mode
  if (rawCollaborationMode !== undefined && rawCollaborationMode !== 'solo' && rawCollaborationMode !== 'team') {
    throw new ApiError('INVALID_PARAMS', { message: '协作模式必须为 solo 或 team。' })
  }
  const collaborationMode = rawCollaborationMode === 'team' ? 'team' : 'solo'
  const requestedProjectAssignees = readProjectRoleAssignees(rawBody, collaborationMode)

  if (!requestedWorkId) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'PROJECT_WORK_REQUIRED',
      message: '请先创建或选择项目，再在该项目中创建作品。',
    })
  }
  const workId = requestedWorkId
  const workAccess = await requireWorkProjectCreator(session, workId)
  if (workAccess.work.productLine === 'story') {
    throw new ApiError('CONFLICT', { message: '影游章节请在影游画布里新建' })
  }

  const projectAssignees = await validateProjectRoleAssignees(
    actor.workspaceOwnerId,
    requestedProjectAssignees,
  )

  // 获取用户偏好配置
  const userPreference = await prisma.userPreference.findUnique({
    where: { userId: session.user.id }
  })

  const uploadedStyleReferences = await uploadProjectStyleReferences(
    preparedStyleReferences,
    actor.workspaceOwnerId,
  )

  // 基础作品和模式数据必须原子创建，避免任一写入失败后留下半成品作品。
  let created
  try {
    created = await prisma.$transaction(async (tx) => {
      const createdProject = await tx.project.create({
        data: {
          name: name.trim(),
          description: description?.trim() || null,
          userId: actor.workspaceOwnerId,
          workId,
          createdById: actor.actorId,
          collaborationMode,
          creationMode,
        },
      })

      const artStyleReferences = await persistProjectStyleReferenceMedia(
        tx.mediaObject,
        uploadedStyleReferences,
      )

      for (const userId of new Set([...uniqueProjectRoleAssigneeIds(projectAssignees), actor.actorId])) {
        await tx.projectMember.create({
          data: {
            projectId: createdProject.id,
            userId,
            role: userId === actor.actorId ? 'owner' : 'member',
          },
        })
      }

      // 注意：不再自动创建默认剧集，由用户在选择界面决定。
      const novelProject = await tx.novelPromotionProject.create({
        data: {
          projectId: createdProject.id,
          importStatus: initialImportDraft.pendingImportText
            ? 'pending'
            : initialEpisodeRange
              ? 'completed'
              : null,
          pendingImportText: initialImportDraft.pendingImportText,
          pendingImportEpisodeName: initialImportDraft.pendingImportEpisodeName,
          ...(userPreference && {
            analysisModel: userPreference.analysisModel,
            characterModel: userPreference.characterModel,
            locationModel: userPreference.locationModel,
            storyboardModel: userPreference.storyboardModel,
            editModel: userPreference.editModel,
            videoModel: userPreference.videoModel,
            audioModel: userPreference.audioModel,
            videoRatio: userPreference.videoRatio,
            videoResolution: userPreference.videoResolution,
            artStyle: (isArtStyleValue(userPreference.artStyle) || isCustomArtStyleValue(userPreference.artStyle)) ? userPreference.artStyle : 'american-comic',
            ttsRate: userPreference.ttsRate,
          }),
          projectLevel: config.projectLevel,
          contentType: config.contentType,
          materialType: config.materialType,
          targetEpisodeCount: config.targetEpisodeCount,
          workflowMode: workflowModeForContentType(config.contentType),
          projectStyle: config.projectStyle,
          targetAudience: config.targetAudience,
          videoRatio: config.videoRatio,
          videoResolution: config.videoResolution,
          episodeDurationMode: config.episodeDurationMode,
          episodeDurationValue: config.episodeDurationValue,
          targetEpisodeDurationSeconds: config.targetEpisodeDurationSeconds,
          artStyle: config.artStyle,
          artStylePrompt: config.artStylePrompt,
          ...(artStyleReferences.length > 0
            ? { artStyleReferences: artStyleReferences as unknown as Prisma.InputJsonValue }
            : {}),
        },
      })
      if (initialEpisodeRange) {
        let firstEpisodeId = ''
        for (let episodeNumber = initialEpisodeRange.start; episodeNumber <= initialEpisodeRange.end; episodeNumber += 1) {
          const episode = await tx.novelPromotionEpisode.create({
            data: {
              novelPromotionProjectId: novelProject.id,
              episodeNumber,
              name: `第 ${episodeNumber} 集`,
              novelText: '',
            },
            select: { id: true },
          })
          if (!firstEpisodeId) firstEpisodeId = episode.id
          if (collaborationMode === 'team') {
            await createInitialWorkflowAssignment(tx, {
              workspaceOwnerId: actor.workspaceOwnerId,
              projectId: createdProject.id,
              episodeId: episode.id,
              scopeId: episode.id,
              stage: 'storyboard',
              matched: false,
              createdById: actor.actorId,
              assignees: projectAssignees,
            })
            await createInitialWorkflowAssignment(tx, {
              workspaceOwnerId: actor.workspaceOwnerId,
              projectId: createdProject.id,
              episodeId: episode.id,
              scopeId: episode.id,
              stage: 'video',
              matched: false,
              createdById: actor.actorId,
              assignees: projectAssignees,
            })
          }
        }
        await tx.novelPromotionProject.update({
          where: { id: novelProject.id },
          data: { lastEpisodeId: firstEpisodeId || null },
        })
      }
      if (collaborationMode === 'team') {
        await createInitialWorkflowAssignment(tx, {
          workspaceOwnerId: actor.workspaceOwnerId,
          projectId: createdProject.id,
          episodeId: null,
          scopeId: 'project',
          stage: 'script',
          matched: true,
          createdById: actor.actorId,
          assignees: projectAssignees,
        })
        await createInitialWorkflowAssignment(tx, {
          workspaceOwnerId: actor.workspaceOwnerId,
          projectId: createdProject.id,
          episodeId: null,
          scopeId: 'project',
          stage: 'asset',
          matched: true,
          createdById: actor.actorId,
          assignees: projectAssignees,
        })
      }
      const canvas = createBlankCanvas
        ? await tx.canvas.create({
          data: {
            projectId: createdProject.id,
            userId: actor.actorId,
            title: '主画布',
            viewport: { x: 0, y: 0, zoom: 1 },
          },
          select: { id: true, projectId: true, title: true },
        })
        : null
      const inheritedAssets = inheritRequest
        ? await inheritMaterialsIntoProject(tx, { session, request: inheritRequest, targetProjectId: createdProject.id })
        : null
      return { ...createdProject, canvas, inheritedAssets }
    })
  } catch (error) {
    await cleanupUploadedProjectStyleReferences(uploadedStyleReferences)
    throw error
  }
  const { inheritedAssets, ...project } = created

  let batchRun = null
  if (creationMode === 'batch_workflow') {
    setAccountActorContext(actor.actorId, actor.workspaceOwnerId)
    try {
      const isWorkflowAdmin =
        isManagementRole(normalizeAccountRole(session.user.role))
        && hasAccountPermissions(session.user, ['admin'])
      const hasNonEmptyStageSkillOverrides = Object.values(batchWorkflowConfig?.stageSkillOverrides ?? {}).some(
        (v) => typeof v === 'string' && v.trim().length > 0,
      )
      if (hasNonEmptyStageSkillOverrides && !isWorkflowAdmin) {
        throw new ApiError('FORBIDDEN', { message: '仅工作区管理员可指定阶段 Skill 覆盖配置。' })
      }
      batchRun = await createInitialBatchRunForProject({
        workspaceOwnerId: actor.workspaceOwnerId,
        actorId: actor.actorId,
        workId,
        projectId: project.id,
        projectName: project.name,
        config: batchWorkflowConfig,
      })
    } catch (error) {
      await Promise.allSettled([
        prisma.batchRun.deleteMany({ where: { projectId: project.id } }),
        prisma.frameosMaterial.deleteMany({ where: { projectId: project.id } }),
      ])
      await prisma.project.delete({ where: { id: project.id } }).catch((rollbackErr) => {
        logError('[Projects API] 初始工作流批次创建失败后回滚作品异常', {
          projectId: project.id,
          error: rollbackErr,
        })
      })
      await cleanupUploadedProjectStyleReferences(uploadedStyleReferences)
      throw error
    }
  }

  if (initialImportDraft.pendingImportText) {
    startInitialProjectImport({
      projectId: project.id,
      userId: session.user.id,
    })
  }

  return NextResponse.json({
    work: toProductionWork(project, workId),
    project,
    canvas: project.canvas,
    initialEpisodesCreated: initialEpisodeRange?.count ?? 0,
    inheritedAssets,
    batchRun,
    batchRunId: batchRun?.id ?? null,
  }, { status: 201 })
})
