import { ApiError } from '@/lib/api-errors'
import { planReferences, suggestReferences } from './reference-plan'
import { requiredReferences, stageEngine } from './stage-engine'
import { activeRewrite } from './stage-integrity'
import type { PackageAudit } from './package-agent'
import type { BatchItemDTO, WorkflowSkillDTO, WorkflowStage, SkillSourceMode } from './types'

// Expand a summary reader's choices once, before enqueueing. Never accept file
// paths from this form or re-plan dependencies in a worker or on resume.
export function serverMaterials(
  skill: WorkflowSkillDTO | null,
  stage: WorkflowStage,
  source: SkillSourceMode | undefined,
  manual: boolean,
  item: BatchItemDTO,
  options: Record<string, unknown>,
  previous?: PackageAudit,
) {
  if (
    !skill?.skillPackage ||
    stageEngine(skill, stage, source, manual) !== 'package_agent' ||
    skill.id !== options.id ||
    skill.version !== options.version
  ) {
    throw new ApiError('INVALID_PARAMS', { message: '当前步骤绑定的安装包已变化，请刷新确认。' })
  }
  const { files, instructions } = skill.skillPackage
  const main = instructions || files['SKILL.md']
  const paths = requiredReferences(main, files, stage)
  const continuing = options.resume === true || !!options.replyTo
  if (continuing && (!previous || previous.skillId !== skill.id || previous.version !== skill.version)) {
    throw new ApiError('INVALID_PARAMS', { message: '没有当前版本的执行记录，请重新核对。' })
  }
  if (!continuing && options.smart === true) {
    const rewrite = stage !== 'script_rewrite' && activeRewrite(item)
    const text =
      rewrite && rewrite.scenes?.length
        ? rewrite.scenes.map((s) => [s.beat, s.visualAction, s.dialogue].join(' ')).join('\n')
        : item.stageOutputs.script_analysis?.fullScriptText || item.inputPayload?.pastedScript || ''
    const plan = planReferences(files, paths, suggestReferences(main, files, paths, text))
    paths.push(...plan.paths)
  }
  return {
    id: skill.id,
    version: skill.version,
    limit: options.limit,
    paths: continuing && previous ? previous.preloaded : paths,
    instruction: options.resume === true ? previous?.instruction : options.instruction,
    ...(options.refine !== undefined ? { refine: options.refine } : {}),
    ...(options.autoRefine === true ? { autoRefine: true } : {}),
    ...(options.resume !== undefined ? { resume: options.resume, stagedReview: !!previous?.stagedReview } : {}),
    ...(options.assembleOnly !== undefined ? { assembleOnly: options.assembleOnly } : {}),
    ...(options.replyTo !== undefined ? { replyTo: options.replyTo } : {}),
    ...(!continuing && options.stagedReview === true ? { stagedReview: true } : {}),
    ...(!continuing && options.planBoard === true ? { planBoard: true, ...(options.parallelScenes === true ? { parallelScenes: true } : {}) } : {}),
  }
}
