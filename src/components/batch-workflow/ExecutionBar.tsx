'use client'
import type { BatchItemDTO, WorkflowSkillDTO } from '@/lib/batch-workflow/types'
import { requiresPacingReview, supportsRefinement } from '@/lib/batch-workflow/shot-refinement'
import { directionNotices } from '@/lib/batch-workflow/direction-notices'
import { inspectRequiredReferences } from '@/lib/batch-workflow/stage-engine'

export type ExecutionChoices = { smart: boolean; stagedReview: boolean; planBoard: boolean; parallelScenes?: boolean; autoRefine?: boolean; limit: number }
export type ExecutionControl = { value: ExecutionChoices; change: (patch: Partial<ExecutionChoices>) => void }

export function executionChoices(skill: WorkflowSkillDTO, item: BatchItemDTO, saved?: Partial<ExecutionChoices>) {
  const files = skill.skillPackage?.files
  const main = skill.skillPackage?.instructions || files?.['SKILL.md'] || ''
  const canReview =
    skill.stage === 'script_rewrite' &&
    Boolean(item.stageOutputs.script_analysis?.beats?.length) &&
    (files
      ? /G1/.test(main) && /G4/.test(main) && !inspectRequiredReferences(main, files, skill.stage).missing.length
      : !!skill.supportsStagedReview)
  return {
    smart: saved?.smart ?? true,
    stagedReview: canReview && (saved?.stagedReview ?? true),
    planBoard: skill.stage === 'storyboard' && (saved?.planBoard ?? true),
    ...(skill.stage === 'storyboard' && saved?.planBoard !== false ? { parallelScenes: saved?.parallelScenes ?? true } : {}),
    ...(supportsRefinement(skill) && !requiresPacingReview(skill) && saved?.autoRefine ? {autoRefine:true} : {}),
    limit: saved?.limit ?? 16,
  }
}

export function executionCharge(value: ExecutionChoices) {
  return [
    value.autoRefine && '另加第二轮精细化，前 12 镜每镜最多 1 次，完整资料按量收费，仅生成候选。',
    value.smart && '智能预载每次最多增加 2 万字符，可能增加输入费用。',
    value.stagedReview && '增加 4 次审核，最多再用 6 次请求局部修订和复查。',
    value.planBoard && (value.parallelScenes ? '全剧预规划增加 1 次请求，转场时最多并行 3 组，组内逐段承接实际末镜。' : '全剧预规划增加 1 次请求，后续分段依次生成。'),
  ]
    .filter(Boolean)
    .join('')
}

export function ExecutionBar({
  skill,
  item,
  control,
}: {
  skill: WorkflowSkillDTO
  item: BatchItemDTO
  control: ExecutionControl
}) {
  const { value, change } = control
  const report = item.stageOutputs.packageFailures?.[skill.stage] ?? item.stageOutputs.packageReports?.[skill.stage]
  const notices =
    skill.stage === 'storyboard' && report?.skillId === skill.id && report.version === skill.version
      ? (report.directionNotices ?? directionNotices(report.directions))
      : []
  const locked = item.stageStates[skill.stage]?.status === 'running'
  const option = (key: 'smart' | 'stagedReview' | 'planBoard' | 'parallelScenes', label: string, detail: string) => (
    <label>
      <input
        type="checkbox"
        className="wf-agent-check"
        checked={value[key]}
        disabled={locked}
        onChange={(e) => change({ [key]: e.target.checked })}
      />
      {label}
      <small>{detail}</small>
    </label>
  )
  return (
    <div className="wf-execution-bar" role="group" aria-label="生成设置">
      <strong>生成设置</strong>
      {option('smart', '智能预载', '按输入计费')}
      {executionChoices(skill, item).stagedReview && option('stagedReview', '分阶段审核与局部修订', '额外计费')}
      {skill.stage === 'storyboard' && option('planBoard', '全剧预规划', '增加 1 次')}
      {skill.stage === 'storyboard' && value.planBoard && option('parallelScenes', '按场景并行', '转场最多 3 组，关闭后逐段衔接')}
      {supportsRefinement(skill) && !requiresPacingReview(skill) && <label><input type="checkbox" className="wf-agent-check" checked={!!value.autoRefine}
        disabled={locked} onChange={e => change({autoRefine:e.target.checked})}/>生成后精细化<small>前 12 镜 · 额外按量计费 · 仅候选</small></label>}
      {requiresPacingReview(skill) && <small>先确认片段编排，再在分镜中选择精细化。</small>}
      <small className="inline-flex max-w-full flex-wrap items-center gap-x-1 gap-y-0.5 rounded border border-[var(--fos-border-soft,rgba(255,255,255,0.14))] px-2 py-0.5 font-medium" data-testid="wf-execution-limit-badge">
        <span className="whitespace-nowrap shrink-0">
          {value.autoRefine ? '首轮' : ''}请求上限 <strong>{value.limit}</strong>/48 次
        </span>
        <span className="text-[var(--fos-text-2)]">
          · {locked ? '正在执行' : '长剧建议 24–48 次（点上方「执行设置」调整）'}
        </span>
      </small>
      {report && report.skillId === skill.id && report.version === skill.version && (
        <small>
          最近执行 · 预载 {report.preloadCount ?? report.injectedPaths?.length ?? report.preloaded?.length ?? 0} 份 · 请求 {report.requests} 次
        </small>
      )}
      {notices.length > 0 && (
        <details className="w-full min-w-0 break-words" key={`${item.id}:${report?.requests}`}>
          <summary className="cursor-pointer">预规划提醒 · {notices.length} 项，不影响继续生成</summary>
          {notices.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </details>
      )}
    </div>
  )
}
