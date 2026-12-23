import type { WorkflowSkillDTO, WorkflowStage, SkillSourceMode } from './types'
import { collectRequirements, collectSkillLinks } from './skill-references'

export type StageEngine = 'package_agent' | 'system_prompt' | 'legacy'
export const ENGINE_LABELS = { package_agent: '安装包 Agent', system_prompt: 'System Prompt', legacy: '系统提示词' }

// Summary readers only receive a capability flag. The executor separately checks
// the actual workspace package, stage, actor, files and version on every request.
export function stageEngine(skill: WorkflowSkillDTO | null | undefined, stage: WorkflowStage,
  source: SkillSourceMode | undefined, manual: boolean): StageEngine {
  if (source === 'system_prompt') return 'system_prompt'
  if (manual && skill?.stage === stage && skill.persistedPackage &&
      skill.packageOrigin !== 'generated' && skill.packageOrigin !== 'builtin' &&
      ['script_rewrite', 'asset_extraction', 'storyboard'].includes(stage) &&
      (skill.skillPackage ? skill.skillPackage.files['SKILL.md']?.trim() : skill.packageOrigin === 'stored')) return 'package_agent'
  return 'legacy'
}

export function inspectRequiredReferences(instructions: string, files?: Record<string, string>, stage?: WorkflowStage) {
  const declared = new Set<string>()
  const route = new Set<string>()
  const collect = (text: string, output: Set<string>) => collectSkillLinks(text,'SKILL.md',files,output)
  // Preserve the order of the named route, including conditional references. The
  // package decides which conditions apply; loading a file does not certify use.
  const lines = instructions.split(/\r?\n/)
  if (stage === 'script_rewrite') {
    let continuing = false
    for (const line of lines) {
      const active = /^\s*(?:[-*+]\s*)?(?:\*\*)?(?:洗稿|剧本洗稿|script_rewrite)(?:\*\*)?\s*[:：]/i.test(line)
      if (active || (continuing && /^\s*(?:→|->|`?(?:references|templates)\/)/.test(line))) {
        collect(line, route)
        continuing = /(?:→|->)\s*$/.test(line)
      } else continuing = false
    }
    for (const path of route) declared.add(path)
  }
  collectRequirements(instructions,'SKILL.md',files,declared)
  for (const sentence of instructions.split(/[。；;\n]/)) {
    const common = stage === 'script_rewrite' && /所有(?:完整)?剧情任务.{0,10}读取|洗稿(?:\/参考视频)?任务追加|重点场景读取|跨场移动.{0,50}追加|先用\s*`?templates\/|模板见\s*`?templates\/|使用\s*`?templates\//.test(sentence)
    if (common) collect(sentence, declared)
  }
  // Set iteration visits new dependencies once, even with cycles. Only scan prose.
  if (files) for (const path of declared) {
    if (/\.(md|mdx|txt)$/i.test(path) && Object.hasOwn(files,path) && typeof files[path] === 'string') {
      collectRequirements(files[path],path,files,declared)
    }
  }
  const all = [...declared]
  const routed = [...route]
  if (!files) return { required: all, missing: [] as string[], declared: all, routed }
  const required: string[] = []
  const missing: string[] = []
  for (const refPath of all) {
    if (Object.hasOwn(files, refPath) && typeof files[refPath] === 'string' && files[refPath].trim().length > 0) {
      required.push(refPath)
    } else {
      missing.push(refPath)
    }
  }
  return { required, missing, declared: all, routed }
}

export function requiredReferences(instructions: string, files?: Record<string, string>, stage?: WorkflowStage) {
  return inspectRequiredReferences(instructions, files, stage).required
}

export type ScriptRewriteStep = 'bible' | 'chunk' | 'review' | 'json_repair' | 'other'

export function classifyScriptRewriteAction(action?: string): ScriptRewriteStep {
  if (!action) return 'other'
  if (/\.(?:bible_product_repair|bible_structure_repair)$/.test(action)) return 'json_repair'
  if (/\.bible$/.test(action)) return 'bible'
  if (/\.(?:chunk_\d+|rewrite_overlap_guard)$/.test(action)) return 'chunk'
  if (/\.(?:g[1-4]_\d+|g[1-4]_missing_retry|repair_\d+|bible_repair)$/.test(action)) return 'review'
  return 'other'
}

export function selectReferencesForScriptRewriteStep(
  paths: string[],
  step: ScriptRewriteStep,
  commerceMode = true,
): string[] {
  if (step === 'json_repair') return []
  if (step === 'other' || paths.length <= 4) {
    return commerceMode
      ? paths
      : paths.filter((p) => !/(?:product|commerce|daihuo)/i.test(p) || p === 'SKILL.md')
  }
  const filtered = paths.filter((p) => {
    if (p === 'SKILL.md') return true
    if (!commerceMode && /(?:product|commerce|daihuo)/i.test(p)) return false
    if (step === 'bible') {
      return /(?:causality|continuity|outline|bible|story-product|product|character|hook|pacing)/i.test(p)
        && !/(?:quality-review|templates\/|shot|storyboard|export)/i.test(p)
    }
    if (step === 'chunk') {
      return /(?:dialogue|action|script|character|hook|pacing|writing|story-product)/i.test(p)
        && !/(?:quality-review|templates\/|five-workflows|logical-continuity-and-causality)/i.test(p)
    }
    // review
    return /(?:quality-review|continuity|causality|five-workflows|review)/i.test(p)
      && !/templates\//i.test(p)
  })
  return filtered.length > 0 ? filtered : ['SKILL.md']
}
