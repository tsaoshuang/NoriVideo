import { currentBoardWarnings, type Direction } from './board-direction'
import { discoverSteps, type StepResult } from './skill-steps'
import { boardScenes } from './board-source'
import { resolveReuse, shotWarnings, stageConflict, type AssetReuse } from './stage-integrity'
import { calls, digest, inspect } from '../skill-agent/runtime.mjs'
import { convert } from '../skill-agent/artifacts.mjs'
import { inspectRequiredReferences, selectReferencesForScriptRewriteStep, classifyScriptRewriteAction } from './stage-engine'
import { filterSkillGuide, nativePackagePrompt, skillGuide } from './skill-guide'
import { adaptStageRows, PackageFormatError } from './skill-output'
import { repairCandidates } from './board-repair'
import { artifactBody, parseArtifact } from './skill-artifact'
import type { WorkflowSkillDTO, BatchItemDTO, WorkflowStage, RewrittenScriptArtifact, RewrittenScriptScene } from './types'
import type {
  GateResolutionAudit,
  PendingBibleProtection,
  PendingGateEdit,
} from './stage2-gate-recovery'

export type PackageQuestion = { id: string; text: string; action: string; inputHash: string }
export type PackageAudit = {
  // Summary-only fields. Never used to authorize a replay.
  freeAssembly?: boolean
  preloadCount?: number
  declaredPreloadCount?: number
  injectedPaths?: string[]
  stepPreloads?: { action: string; paths: string[] }[]
  deliveryCount?: number
  segments?: { index:number; key:string; shots:Record<string,unknown>[]; pacingStyle:string }[]
  durationExceptions?: number[]
  sceneBudget?: boolean
  segmentPlanKey?: string
  segmentCount?: number
  checkpointExecution?: string
  planBoard?: boolean
  parallelScenes?: boolean
  directions?: Direction[]
  directionNotices?: string[]
  boundaries?: number[]
  steps?: string[]
  stepResults?: StepResult[]
  reuse?: AssetReuse
  skillId: string
  version: number
  hash: string
  preloaded: string[]
  routePaths?: string[]
  stagedReview?: boolean
  commerceMode?: boolean
  gates?: import('./rewrite-gates').GateRecord[]
  pendingDraft?: RewrittenScriptArtifact
  pendingEdits?: PendingGateEdit[]
  pendingGateScenes?: RewrittenScriptScene[]
  pendingBibleProtection?: PendingBibleProtection
  gateResolution?: GateResolutionAudit
  events: string[]
  issues: string[]
  turns: { action: string; text: string; inputHash: string; modelKey: string; truncated?: boolean }[]
  question?: PackageQuestion
  questions?: PackageQuestion[]
  answers?: Record<string, string>
  requests: number
  limit: number
  instruction: string
  resumedFrom?: number
  failedAction?: string
  failure?: string
  failureCostCny?: number
  contextKey?: string
  fingerprintVersion?: 2
  pacingVersion?: 1
  contractVersion?: 1 | 2
  guide?: { required?: string[]; missing?: string[]; responses?: string[]; steps: string[]; linked: string[]; deliveries: { action:string; paths:string[] }[] }
}
export type PackageSession = {
  audit: PackageAudit
  prompt: string
  guide?: ReturnType<typeof skillGuide>
  fullGuide?: ReturnType<typeof skillGuide>
  files: Record<string, string>
  stopped: boolean
  paused: boolean
  cache: Map<string, PackageAudit['turns'][number]>
  replay?: Map<string, Set<string>>
  replayStarted?: boolean
  onChunk?: (index:number,total:number) => Promise<void>
  onRequest?: (action:string, index:number, limit:number) => Promise<void>
  stage: WorkflowStage
}
export class PackageResumeError extends Error {}
export class PackagePauseError extends Error {}
export class PackageQuotaExceededError extends Error {}
export const isPackagePauseError = (err: unknown): boolean => err instanceof PackagePauseError
export const isNonRetryablePackageError = (err: unknown): boolean =>
  err instanceof PackageFormatError || err instanceof PackagePauseError || err instanceof PackageQuotaExceededError || err instanceof PackageResumeError

export type PackageUsageSnapshot = {
  modelKey?: string
  usage?: { inputTokens: number; outputTokens: number; calls?: number }
  chargedCostCny?: number
  recorded?: boolean
}
const PACKAGE_USAGE_KEY = Symbol.for('nori.packageRequestUsage')

export function attachPackageUsageToError(err: unknown, snapshot: PackageUsageSnapshot): void {
  if (!err || typeof err !== 'object') return
  const carrier = err as Record<symbol, PackageUsageSnapshot | undefined>
  const prev = carrier[PACKAGE_USAGE_KEY]
  const prevActive = prev && !prev.recorded ? prev : undefined
  const nextIn = (prevActive?.usage?.inputTokens ?? 0) + (snapshot.usage?.inputTokens ?? 0)
  const nextOut = (prevActive?.usage?.outputTokens ?? 0) + (snapshot.usage?.outputTokens ?? 0)
  const nextCalls = (prevActive?.usage?.calls ?? 0) + (snapshot.usage?.calls ?? 0)
  const hasPrevCost = typeof prevActive?.chargedCostCny === 'number' && Number.isFinite(prevActive.chargedCostCny)
  const hasNextCost = typeof snapshot.chargedCostCny === 'number' && Number.isFinite(snapshot.chargedCostCny)
  const mergedCost = hasPrevCost || hasNextCost
    ? (hasPrevCost ? prevActive!.chargedCostCny! : 0) + (hasNextCost ? snapshot.chargedCostCny! : 0)
    : undefined
  carrier[PACKAGE_USAGE_KEY] = {
    modelKey: snapshot.modelKey || prevActive?.modelKey,
    ...(nextIn > 0 || nextOut > 0 || nextCalls > 0
      ? { usage: { inputTokens: nextIn, outputTokens: nextOut, calls: nextCalls } }
      : {}),
    ...(mergedCost !== undefined ? { chargedCostCny: mergedCost } : {}),
  }
}

export function consumePackageUsageFromError(err: unknown): Omit<PackageUsageSnapshot, 'recorded'> | null {
  if (!err || typeof err !== 'object') return null
  const carrier = err as Record<symbol, PackageUsageSnapshot | undefined>
  const snapshot = carrier[PACKAGE_USAGE_KEY]
  if (!snapshot || snapshot.recorded) return null
  snapshot.recorded = true
  return {
    ...(snapshot.modelKey ? { modelKey: snapshot.modelKey } : {}),
    ...(snapshot.usage ? { usage: snapshot.usage } : {}),
    ...(snapshot.chargedCostCny !== undefined ? { chargedCostCny: snapshot.chargedCostCny } : {}),
  }
}

const sessions = new WeakMap<WorkflowSkillDTO, PackageSession>()
export const currentPackageSession = (skill?: WorkflowSkillDTO | null) =>
  skill ? sessions.get(skill) : undefined
export function preparePackageSession(
  skill: WorkflowSkillDTO | null,
  stage: WorkflowStage,
  request: unknown,
  actor: string,
  previous?: PackageAudit,
  item?: BatchItemDTO,
) {
  if (request === undefined) return null
  const options = request as {
    id: string
    version: number
    paths: string[]
    instruction?: string
    planBoard?: boolean
    parallelScenes?: boolean
    steps?: string[]
    reuse?: AssetReuse
    replyTo?: string
    resume?: boolean
    assembleOnly?: boolean
    stagedReview?: boolean
    limit: number
  }
  const pkg = skill?.skillPackage
  if (
    !actor?.trim() ||
    !skill?.persistedPackage ||
    !pkg ||
    skill.stage !== stage ||
    !['script_rewrite', 'asset_extraction', 'storyboard'].includes(stage) ||
    !pkg.files['SKILL.md']?.trim() || skill.packageOrigin === 'generated' || skill.packageOrigin === 'builtin' ||
    !options ||
    options.id !== skill.id ||
    options.version !== skill.version
  )
    throw Error('安装包与当前环节或绑定版本不符，请检查 Skill 设置。')
  if (
    !Number.isInteger(options.limit) ||
    options.limit < 1 ||
    options.limit > 48 ||
    !Array.isArray(options.paths) ||
    options.paths.length > 256 ||
    typeof options.instruction !== 'string' ||
    options.instruction.length > 4000
  )
    throw Error('安装包执行参数无效')
  const repairs = options.assembleOnly && stage==='storyboard' ? repairCandidates(previous, item) : undefined
  if (options.assembleOnly!==undefined && (options.assembleOnly!==true || stage!=='storyboard' || !options.resume || !previous?.segmentPlanKey || !previous.segmentCount || (!repairs && previous.segments?.length!==previous.segmentCount) || options.limit!==previous.requests)) throw new PackageResumeError('免费合并需要同一份完整分段记录。')
  if (options.resume !== undefined && (options.resume !== true || options.replyTo || !previous || previous.question)) throw Error('没有可续跑的失败记录。')
  const files = pkg.files
  const stagedReview = options.replyTo ? !!previous?.stagedReview : options.stagedReview === true
  const instructions = pkg.instructions || files['SKILL.md'] || ''
  if (options.stagedReview !== undefined && typeof options.stagedReview !== 'boolean') throw Error('审核选项无效')
  if (stagedReview && (stage !== 'script_rewrite' || !/G1/.test(instructions) || !/G4/.test(instructions))) throw Error('本包未声明分阶段审核。')
  const { required, missing, routed } = inspectRequiredReferences(instructions, files, stage)
  if (stagedReview && missing.length) throw Error('分阶段审核缺少资料：' + missing.join('、'))
  // Keep an outstanding question tied to the original package material and order.
  const preloaded = (options.replyTo || options.resume) && previous ? [...previous.preloaded] : Array.from(new Set(['SKILL.md', ...required, ...options.paths]))
  const body = preloaded
    .map((path) => {
      if (typeof path !== 'string' || !Object.hasOwn(files, path) || !files[path].trim())
        throw Error('预载资料不存在或为空：' + path)
      return `【${path}】\n${files[path]}`
    })
    .join('\n')
  if (body.length > 200000) throw Error('预载资料超过 20 万字符，请调整选项，不会截断文件。')
  const continuing = options.replyTo || options.resume
  const planBoard = continuing ? previous?.planBoard : options.planBoard
  const parallelScenes = continuing ? previous?.parallelScenes : options.parallelScenes
  if (parallelScenes !== undefined && (typeof parallelScenes !== 'boolean' || (parallelScenes && !planBoard))) throw Error('按场景并行需要开启全剧预规划。')
  if (planBoard !== undefined && (typeof planBoard !== 'boolean' || stage !== 'storyboard')) throw Error('全剧预规划只适用于分镜。')
  const steps = continuing ? previous?.steps : options.steps
  const reuse = continuing ? previous?.reuse : options.reuse
  if (reuse && stage !== 'storyboard') throw Error('只能在分镜阶段选择复用资产。')
  if (steps !== undefined) {
    const available = discoverSteps(instructions)
    if (!Array.isArray(steps) || !steps.length || steps.length > 6 || stagedReview || options.limit <= steps.length ||
        steps.some((step,i) => !available.includes(step) || (i > 0 && available.indexOf(step) <= available.indexOf(steps[i-1])))) {
      throw Error('准备步骤必须来自当前安装包并按原顺序选择，最多六步，请为生成保留请求预算。')
    }
  }
  const contractVersion = continuing ? previous?.contractVersion : 2
  const fullGuide = contractVersion ? skillGuide(instructions, files, [], contractVersion === 2) : undefined
  const guide = fullGuide ? filterSkillGuide(fullGuide, preloaded) : undefined
  const evidence = contractVersion === 2 ? {required,missing,responses:[...(continuing ? previous?.guide?.responses ?? [] : [])]} : {}
  const audit: PackageAudit = {
    ...(guide ? {contractVersion,guide:{...evidence,steps:guide.steps,linked:guide.linked,deliveries:[...(continuing ? previous?.guide?.deliveries ?? [] : [])]}} : {}),
    ...(stage==='script_rewrite' && (!continuing || previous?.sceneBudget) ? {sceneBudget:true} : {}),
    ...(stage === 'storyboard' && (!continuing || previous?.pacingVersion) ? { pacingVersion: 1 as const } : {}),
    ...(planBoard ? {planBoard:true} : {}),
    ...(parallelScenes ? {parallelScenes:true} : {}),
    ...(steps ? {steps,stepResults:[]} : {}),
    ...(reuse ? {reuse} : {}),
    skillId: skill.id,
    version: skill.version,
    fingerprintVersion: options.resume || options.replyTo ? previous?.fingerprintVersion : 2,
    hash: inspect(files).hash,
    preloaded,
    declaredPreloadCount: preloaded.length,
    ...(continuing && previous?.injectedPaths ? { injectedPaths: [...previous.injectedPaths], preloadCount: previous.injectedPaths.length } : {}),
    ...(continuing && previous?.stepPreloads ? { stepPreloads: previous.stepPreloads.map((row) => ({ action: row.action, paths: [...row.paths] })) } : {}),
    ...(stage === 'script_rewrite' ? { routePaths: routed, stagedReview } : {}),
    events: routed.length ? [`洗稿路径 · ${routed.filter(p => preloaded.includes(p)).length}/${routed.length} 份正文预载，含条件资料`] : [],
    issues: missing.length
      ? [`主指令声明的必读资料在安装包中缺失或为空，已跳过预载：${missing.join('、')}`]
      : [],
    turns: [],
    requests: 0,
    limit: options.limit,
    instruction: options.instruction,
  }
  const cache: PackageSession['cache'] = new Map()
  const replay: PackageSession['replay'] = new Map()
  if (options.resume && previous) {
    const completeBoard = stage === 'storyboard' && !!previous.contextKey && !!previous.segmentCount &&
      previous.segments?.length === previous.segmentCount && new Set(previous.segments.map(s=>s.index)).size === previous.segmentCount
    for (const turn of repairs || []) cache.set(turn.inputHash,turn)
    if (repairs) audit.events.push(`免费重解析 ${repairs.length} 段原始返回，禁止新增请求。`)
    if (previous.hash !== audit.hash || previous.skillId !== skill.id || previous.version !== skill.version ||
        options.instruction !== previous.instruction || !!previous.stagedReview !== stagedReview ||
        (options.limit <= previous.requests && !((completeBoard || repairs) && options.limit===previous.requests)) || !previous.turns.length || required.some(p => !preloaded.includes(p)) ||
        digest(preloaded) !== digest([...new Set(['SKILL.md', ...options.paths])])) {
      throw new PackageResumeError('安装包、审核模式或输入资料变化，或剩余预算不足，无法续跑。')
    }
    if (stage === 'storyboard' && previous.contextKey && previous.segmentCount) {
      audit.segments = [...(previous.segments || [])]
      audit.segmentPlanKey = previous.segmentPlanKey
      audit.segmentCount = previous.segmentCount
    }
    if (previous.contextKey) audit.contextKey = previous.contextKey
    audit.requests = audit.resumedFrom = previous.requests
    audit.events.push(`续跑前已用 ${previous.requests} 次，复用结果仍需通过当前校验。`)
    audit.turns = [...previous.turns]
    if (previous.answers) audit.answers = { ...previous.answers }
    for (const turn of previous.turns) {
      // Validated board segments replay as units. Failed ones may have no turn.
      if (audit.segmentCount && /^batch-workflow\.storyboard\.chunk_\d+$/.test(turn.action)) continue
      const keys = replay.get(turn.action) ?? new Set<string>()
      cache.delete(turn.inputHash)
      keys.add(turn.inputHash)
      replay.set(turn.action, keys)
      if (turn.truncated) continue
      try {
        const adapted = guide && adaptStageRows(stage,turn.action,turn.text)
        const tools = adapted ? [] : calls({content:turn.text})
        if (!tools.length && !artifactBody(turn.text).startsWith('{') && !adapted) continue
        // A failed semantic validation must get a fresh answer, not replay itself.
        if (!tools.length && (turn.action === previous.failedAction || (!previous.segmentCount && !previous.failedAction && turn === previous.turns.at(-1)))) continue
        cache.set(turn.inputHash,turn)
      } catch {
        try { if (parseArtifact(turn.text).change) cache.set(turn.inputHash,turn) } catch { /* request a fresh result */ }
      }
    }
  }
  if (options.replyTo) {
    const matchesPendingQuestion =
      previous?.question?.id === options.replyTo
      || Boolean(previous?.questions?.some((q) => q.id === options.replyTo))
    const submitted = Array.from(new Set(['SKILL.md', ...options.paths]))
    const withRequired = Array.from(new Set(['SKILL.md', ...required, ...options.paths]))
    if (
      !previous?.question ||
      !matchesPendingQuestion ||
      previous.hash !== audit.hash ||
      previous.skillId !== skill.id ||
      previous.version !== skill.version ||
      !options.instruction.trim() ||
      options.limit <= previous.requests ||
      (digest(previous.preloaded) !== digest(submitted) && digest(previous.preloaded) !== digest(withRequired))
    )
      throw Error('问题已过期、配置变化或预算不足，请重新打开阶段。')
    for (const turn of previous.turns) if (!turn.truncated) cache.set(turn.inputHash, turn)
    audit.instruction = previous.instruction
    if (previous.contextKey) audit.contextKey = previous.contextKey
    audit.requests = previous.requests
    audit.turns = [...previous.turns]
    const pendingQuestions = previous.questions?.length ? previous.questions : [previous.question]
    const nextAnswers: Record<string, string> = {
      ...previous.answers,
      [previous.question.inputHash]: options.instruction,
    }
    for (const q of pendingQuestions) nextAnswers[q.inputHash] = options.instruction
    audit.answers = nextAnswers
    audit.events = [...previous.events, '收到答复：' + options.instruction]
  }
  const session: PackageSession = {
    stage,
    audit,
    cache,
    ...(options.resume ? { replay } : {}),
    files,
    stopped: false,
    paused: false,
    ...(guide ? { guide } : {}),
    ...(fullGuide ? { fullGuide } : {}),
    prompt: guide ? nativePackagePrompt(stage,body,guide,audit.instruction) : `${body}\n可用资料 ${JSON.stringify(Object.keys(files))}\n只允许只读工具。需要时单独输出 {"tool":"read_skill_file","args":{"path":"资料路径"}} 或 list_skill_files、search_skill_files(query)。禁止执行脚本。请遵照本批场次、输出契约和确认稿。需要确认时用 ask_user(question)。\n人工补充要求：${audit.instruction}`,
  }
  sessions.set(skill, session)
  return session
}
export function packageContextKey(value:unknown) {
  // MySQL JSON may reorder keys. Array order remains significant.
  return digest(JSON.stringify(value,(_key,v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v))
}

export function truncateSkillMarkdown(raw: string, cap: number): string {
  if (raw.length <= cap) return raw
  const notice = '\n\n[... SKILL.md 其余内容已按本步上下文预算安全截断，如需查阅完整原文请使用 read_skill_file("SKILL.md") ...]'
  const budget = Math.max(1, cap - notice.length)
  const slice = raw.slice(0, budget)
  const lastNewline = slice.lastIndexOf('\n')
  const cut = lastNewline > 0 ? slice.slice(0, lastNewline) : slice
  return `${cut}${notice}`
}

function recordStepPreload(audit: PackageAudit, action: string, loadedPaths: readonly string[]): void {
  audit.declaredPreloadCount = audit.preloaded.length
  const injected = new Set(audit.injectedPaths ?? [])
  for (const path of loadedPaths) injected.add(path)
  audit.injectedPaths = [...injected]
  audit.preloadCount = audit.injectedPaths.length
  audit.stepPreloads ??= []
  const existingIdx = audit.stepPreloads.findIndex((row) => row.action === action)
  const entry = { action, paths: [...loadedPaths] }
  if (existingIdx >= 0) audit.stepPreloads[existingIdx] = entry
  else audit.stepPreloads.push(entry)
}

export function packagePrompt(
  session: PackageSession,
  system: string,
  action?: string,
  options?: { recordAudit?: boolean },
) {
  const shouldRecord = options?.recordAudit !== false
  const step = session.stage === 'script_rewrite' ? classifyScriptRewriteAction(action) : 'other'

  if (step === 'json_repair') {
    if (shouldRecord) recordStepPreload(session.audit, action || step, [])
    return [
      system,
      `【安装包轻量修补 · ${session.stage}】当前为纯 JSON 结构/字段修补步骤，不预载创作参考文档；严格遵守上方修补模板与硬约束，只输出合法 JSON 对象，禁止执行脚本。`,
      session.audit.instruction.trim() ? `人工补充要求：${session.audit.instruction}` : '',
    ]
      .filter(Boolean)
      .join('\n')
  }

  if (step !== 'other' && session.audit.preloaded.length > 4) {
    const selectedPaths = selectReferencesForScriptRewriteStep(
      session.audit.preloaded,
      step,
      session.audit.commerceMode ?? true,
    )
    const maxTotalChars = step === 'chunk' ? 36000 : 48000
    const skillCap = step === 'chunk' ? 12000 : 18000
    let usedChars = 0
    const sections: string[] = []
    const loadedPaths: string[] = []
    for (const path of selectedPaths) {
      const raw = session.files[path]
      if (typeof raw !== 'string' || !raw.trim()) continue
      const content = path === 'SKILL.md' && raw.length > skillCap ? truncateSkillMarkdown(raw, skillCap) : raw
      if (usedChars + content.length > maxTotalChars && sections.length > 0) break
      sections.push(`【${path}】\n${content}`)
      loadedPaths.push(path)
      usedChars += content.length
    }
    if (shouldRecord) recordStepPreload(session.audit, action || step, loadedPaths)
    const stepBody = sections.join('\n')
    const stepGuide = session.fullGuide
      ? filterSkillGuide(session.fullGuide, loadedPaths)
      : session.guide
        ? skillGuide(session.files['SKILL.md'] || '', session.files, loadedPaths, session.audit.contractVersion === 2)
        : undefined
    if (session.audit.contractVersion && stepGuide) {
      return system + '\n' + nativePackagePrompt(session.stage, stepBody, stepGuide, session.audit.instruction)
    }
    const main = session.files['SKILL.md']
    const instructions = main.replace(/^---\r?\n[\s\S]*?\r?\n---\s*/, '').trim()
    const baseSystem =
      instructions && system.includes(instructions)
        ? system.replace(instructions, '（见下方原始 SKILL.md）')
        : system
    const toolSuffix = `${stepBody}\n可用资料 ${JSON.stringify(Object.keys(session.files))}\n只允许只读工具。需要时单独输出 {"tool":"read_skill_file","args":{"path":"资料路径"}} 或 list_skill_files、search_skill_files(query)。禁止执行脚本。请遵照本批场次、输出契约和确认稿。需要确认时用 ask_user(question)。\n人工补充要求：${session.audit.instruction}`
    return baseSystem + '\n' + toolSuffix
  }

  if (shouldRecord) recordStepPreload(session.audit, action || session.stage, session.audit.preloaded)
  if (session.audit.contractVersion) return system + '\n' + session.prompt
  const main = session.files['SKILL.md']
  const instructions = main.replace(/^---\r?\n[\s\S]*?\r?\n---\s*/, '').trim()
  const baseSystem =
    instructions && system.includes(instructions)
      ? system.replace(instructions, '（见下方原始 SKILL.md）')
      : system

  return baseSystem + '\n' + session.prompt
}
export async function runPackageRequest(
  session: PackageSession,
  action: string,
  user: string,
  invoke: (user: string) => Promise<{
    text: string
    modelKey: string
    usage?: { inputTokens: number; outputTokens: number }
    chargedCostCny?: number
    truncated?: boolean
  }>,
  requestIdentity = '',
) {
  if (session.paused) {
    throw new PackagePauseError('等待安装包答复')
  }
  const { audit, files } = session
  let context = user,
    cost = 0,
    hasChargedCost = false,
    inputTokens = 0,
    outputTokens = 0,
    uncachedCalls = 0,
    lastModelKey = '',
    requestStopped = false
  try {
    let pendingPaths:string[]=[]
    for (let turn = 0; turn < 8; turn++) {
      if (audit.contractVersion && context.length + session.prompt.length + requestIdentity.length > 400000) throw new PackageFormatError('本批指令与资料合计超过 40 万字符，已在请求前停止。')
      const inputHash = digest([action, requestIdentity, context])
      const keys = session.replay?.get(action)
      if (session.replay && (keys?.size ? !keys.has(inputHash) : !keys && !session.replayStarted)) {
        throw new PackageResumeError('模型、系统指令或任务输入发生变化，已停止续跑。')
      }
      if (keys?.delete(inputHash)) session.replayStarted = true
      const saved = session.cache.get(inputHash)
      if (saved) session.cache.delete(inputHash)
      if (requestStopped) {
        throw new PackageQuotaExceededError(
          `已达到阶段请求上限（已用 ${audit.requests}/${audit.limit} 次），未切换到其他 Skill。请点击「执行设置」按钮，在弹窗中调高「阶段请求上限」（最多 48 次）后从失败处继续或重新生成。`,
        )
      }
      if (!saved) {
        if (audit.parallelScenes && session.stopped) throw new PackageQuotaExceededError('并行分镜已停止，未继续请求。')
        if (audit.requests >= audit.limit) {
          session.stopped = true
          throw new PackageQuotaExceededError(
            `已达到阶段请求上限（已用 ${audit.requests}/${audit.limit} 次），未切换到其他 Skill。请点击「执行设置」按钮，在弹窗中调高「阶段请求上限」（最多 48 次）后从失败处继续或重新生成。`,
          )
        }
        audit.requests++
        if (session.onRequest) await session.onRequest(action,audit.requests,audit.limit)
        if (audit.parallelScenes && session.stopped) {
          audit.requests--
          throw new PackageQuotaExceededError('并行分镜已停止，未继续请求。')
        }
      }
      const result = saved ? { ...saved, chargedCostCny: 0, usage: undefined } : await invoke(context)
      if (!saved) audit.guide?.responses?.push(action)
      if (!saved && pendingPaths.length) audit.guide?.deliveries.push({action,paths:pendingPaths})
      pendingPaths=[]
      if (saved) {
        audit.events.push(`${action} · 复用已完成的请求`)
      } else {
        uncachedCalls += 1
        lastModelKey = result.modelKey
        if (typeof result.chargedCostCny === 'number' && Number.isFinite(result.chargedCostCny)) {
          cost += result.chargedCostCny
          hasChargedCost = true
        }
        inputTokens += result.usage?.inputTokens ?? 0
        outputTokens += result.usage?.outputTokens ?? 0
        audit.turns.push({
          action,
          text: result.text,
          inputHash,
          modelKey: result.modelKey,
          ...(result.truncated ? { truncated: true } : {}),
        })
      }
      if (result.truncated) throw Error('模型返回被截断，请减少单批内容。')
      let list: ReturnType<typeof calls>
      const adapted = audit.contractVersion ? adaptStageRows(session.stage,action,result.text) : undefined
      if(adapted) audit.events.push(`${action} · ${adapted.event}`)
      let recovered: Record<string, unknown> | undefined = adapted?.json
      try { list = adapted ? [] : calls({ content: result.text }) }
      catch (error) {
        if (!(error instanceof SyntaxError)) throw error
        const { value, change } = parseArtifact(result.text)
        if (!change) throw error
        audit.events.push(`${action} · 第 ${change.line} 行第 ${change.column} 列 · ${change.kind}，已保留原始返回`)
        recovered = value as Record<string,unknown>
        list = []
      }
      if (!list.length) {
        const body = artifactBody(result.text)
        if (!recovered && !body.startsWith('{')) {
          const message = '原始成果已保留，尚未提供此阶段所需的结构化数据。'
          throw audit.contractVersion ? new PackageFormatError(message) : Error(message)
        }
        const json = recovered ?? JSON.parse(body) as Record<string, unknown>
        if (session.stage === 'storyboard' && Array.isArray(json.shots))
          for (const shot of json.shots) {
            if (Array.isArray(shot.negativeConstraints)) {
              if (!shot.negativeConstraints.every((v: unknown) => typeof v === 'string' && v.trim()))
                throw Error('镜头限制格式不完整，请检查原文。')
              audit.events.push(
                `${action} · 镜 ${shot.shotIndex} 保留 ${shot.negativeConstraints.length} 条限制`,
              )
              shot.negativeConstraints = shot.negativeConstraints.join('；')
            } else if (shot.negativeConstraints != null && typeof shot.negativeConstraints !== 'string')
              throw Error('镜头限制类型不支持，已保留原文。')
          }
        if (session.stage === 'asset_extraction' && Array.isArray(json.items))
          for (const a of json.items)
            if (a.kind === 'character' && !a.voiceProfile && typeof a.voiceTone === 'string')
              a.voiceProfile = a.voiceTone
        return {
          json,
          modelKey: result.modelKey,
          usage: { inputTokens, outputTokens, calls: uncachedCalls },
          ...(hasChargedCost ? { chargedCostCny: cost } : {}),
        }
      }
      if (list.length > 32) throw Error('单轮文件调用过多')
      const responses = []
      for (const rawCall of list) {
        const tool = typeof rawCall?.tool === 'string' ? rawCall.tool : ''
        const args =
          rawCall?.args && typeof rawCall.args === 'object' && !Array.isArray(rawCall.args)
            ? (rawCall.args as Record<string, unknown>)
            : {}
        const { path, query, question } = args
        let value: unknown
        if (tool === 'read_skill_files' && audit.contractVersion) {
          const paths=args.paths
          if (!Array.isArray(paths) || !paths.length || paths.length>12 || new Set(paths).size!==paths.length || paths.some(p=>typeof p!=='string'||!Object.hasOwn(files,p))) throw new PackageFormatError('批量读取仅允许 1–12 个不同的包内文件。')
          pendingPaths.push(...paths)
          value=paths.map(p=>({path:p,content:files[p]}))
        } else if (tool === 'read_skill_file' && typeof path === 'string' && Object.hasOwn(files, path)) {
          pendingPaths.push(path)
          value = files[path]
        }
        else if (tool === 'list_skill_files') value = Object.keys(files)
        else if (tool === 'search_skill_files' && typeof query === 'string' && query.trim())
          value = Object.keys(files).filter((k) => files[k].includes(query))
        else if (tool === 'ask_user' && typeof question === 'string') {
          const answer = audit.answers?.[inputHash]
          if (answer) value = answer
          else {
            const nextQuestion: PackageQuestion = { id: crypto.randomUUID(), text: question, action, inputHash }
            audit.questions ??= []
            if (!audit.questions.some((q) => q.inputHash === inputHash)) {
              audit.questions.push(nextQuestion)
            }
            audit.question ??= nextQuestion
            session.paused = true
            session.stopped = true
            requestStopped = true
            throw new PackagePauseError('等待安装包答复')
          }
        } else throw Error('工具未授权或文件不存在：' + tool)
        if (audit.contractVersion && (pendingPaths.length>32 || pendingPaths.reduce((n,p)=>n+files[p].length,0)>400000)) throw new PackageFormatError('本轮读取资料过多，请缩小范围。')
        audit.events.push(`${action} · ${tool} ${path ?? query ?? ''}`)
        responses.push({ tool, args, value })
      }
      context += `\n上轮资料请求的结果：${JSON.stringify(responses)}\n资料已提供，请继续当前批次。`
      if (context.length > 400000) throw Error('单批资料超过上下文上限，已停止。')
    }
    throw Error('单批超过八轮调用，已停止。')
  } catch (e) {
    requestStopped = true
    audit.failedAction = action
    if (uncachedCalls > 0 || hasChargedCost || inputTokens > 0 || outputTokens > 0) {
      attachPackageUsageToError(e, {
        ...(lastModelKey ? { modelKey: lastModelKey } : {}),
        usage: { inputTokens, outputTokens, calls: uncachedCalls },
        ...(hasChargedCost ? { chargedCostCny: cost } : {}),
      })
    }
    throw e
  }
}
export function auditStage(
  session: PackageSession,
  stage: WorkflowStage,
  output: unknown,
  item: BatchItemDTO,
) {
  const upstream = item.stageOutputs
  const { selected } = resolveReuse(item,session.audit.reuse)
  const project = { scenes: stage==='storyboard' ? boardScenes(item) : upstream.script_rewrite?.scenes, items: selected,
    maxShotDuration: stage==='storyboard' ? (output as import('./types').StoryboardArtifact).allowedDurationRange?.max : undefined }
  if (stage === 'storyboard') {
    const warning = stageConflict(item,stage)
    if (warning) session.audit.issues.push(warning)
    const shots=(output as import('./types').StoryboardArtifact).shots || []
    session.audit.issues.push(...currentBoardWarnings(item,shots),...shotWarnings(item,shots,session.audit.reuse))
    if(project.scenes?.length) session.audit.events.push(`核对来源 · ${project.scenes.length} 条剧本 · 覆盖与对白`)
  }
  const result = convert(stage, output, project)
  session.audit.events.push(`阶段成果 · ${stage} 结构检查完成，${result.issues.length} 项提示`)
  session.audit.issues.push(...result.issues.filter((issue:string)=>!session.audit.issues.includes(issue)))
  return session.audit
}
