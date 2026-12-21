'use client'
import { executionCharge, type ExecutionControl } from './ExecutionBar'
import { useState } from 'react'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import { confirmAction } from '@/lib/ui/feedback'
import type { BatchItemDTO, StageParams, WorkflowSkillDTO } from '@/lib/batch-workflow/types'

export function MemberAgentControl({
  item,
  skill,
  control,
  onRun,
}: {
  control?: ExecutionControl
  item: BatchItemDTO
  skill: WorkflowSkillDTO
  onRun: (options: StageParams) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [localSmart, setSmart] = useState(true)
  const smart = control?.value.smart ?? localSmart
  const [answer, setAnswer] = useState('')
  const state = item.stageStates[skill.stage]
  const report = item.stageOutputs.packageFailures?.[skill.stage] ?? item.stageOutputs.packageReports?.[skill.stage]
  const current = report?.skillId === skill.id && report.version === skill.version ? report : undefined
  const question = current?.question
  const free = current?.failure && current.freeAssembly
  const [resumeLimit, setLimit] = useState(Math.min(48, Math.max(16, (current?.requests ?? 0) + 1)))
  const fresh = !question && !current?.failure
  const limit = fresh && control ? control.value.limit : resumeLimit
  const remaining = limit - (question || current?.failure ? (current?.requests ?? 0) : 0)
  const label = free ? '免费重新合并' : question ? '回答并继续' : current?.failure ? '继续执行' : '按设置生成'
  const disabled =
    busy ||
    state?.status === 'running' ||
    (!free && (!Number.isInteger(limit) || limit > 48 || remaining <= 0)) ||
    Boolean(question && !answer.trim())
  async function submit() {
    if (disabled) return
    setBusy(true)
    try {
      if (
        !(await confirmAction({
          title: label,
          message: free
            ? '仅复用本次任务的已保存结果，不新增模型请求。'
            : `最多新增 ${remaining} 次模型请求，按实际用量收费，失败也可能产生费用。${fresh && control ? executionCharge(control.value) : ''}`,
          confirmLabel: free ? '确认免费合并' : '确认按量计费',
          focusCancel: true,
        }))
      )
        return
      await onRun({
        packageAgentV2: {
          id: skill.id,
          version: skill.version,
          serverMaterials: true,
          limit: free ? current.requests : limit,
          instruction: question ? answer.trim() : '',
          smart,
          ...(fresh && control ? {stagedReview:control.value.stagedReview,planBoard:control.value.planBoard,parallelScenes:control.value.parallelScenes} : {}),
          ...(fresh && control?.value.autoRefine ? {autoRefine:true} : {}),
          ...(question ? { replyTo: question.id } : {}),
          ...(current?.failure ? { resume: true } : {}),
          ...(free ? { assembleOnly: true } : {}),
        },
      } as StageParams)
      setAnswer('')
      setOpen(false)
    } catch {
      /* The stage handler displays the request error. */
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button
        type="button"
        className="wf-ctrl-chip is-package-report"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        {question || current?.failure ? label : current ? '执行设置与记录' : '执行设置'}
      </button>
      {open && (
        <ViewportDialogLayer>
          <div className="wf-modal-backdrop" onClick={() => setOpen(false)}>
            <section
              className="wf-modal is-create"
              role="dialog"
              aria-modal="true"
              aria-label="安装包执行"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="wf-modal-head">
                <strong className="wf-modal-title">
                  安装包 Agent · {skill.name} v{skill.version}
                </strong>
                <button type="button" className="wf-btn wf-btn-xs" onClick={() => setOpen(false)}>
                  关闭
                </button>
              </div>
              <div className="wf-modal-body space-y-4 overflow-auto text-sm">
                {current && (
                  <section className="wf-engine-summary">
                    已用 {current.requests} 次请求 · 预载 {current.preloadCount ?? 0} 份资料 · 按需送达{' '}
                    {current.deliveryCount ?? 0} 份资料
                  </section>
                )}
                {question && (
                  <label className="block break-words">
                    {question.text}
                    <textarea
                      className="wf-textarea w-full"
                      value={answer}
                      maxLength={4000}
                      onChange={(e) => setAnswer(e.target.value)}
                    />
                  </label>
                )}
                {!question && !current?.failure && (
                  <label className="block">
                    <input type="checkbox" className="wf-agent-check" checked={smart} onChange={(e) => control ? control.change({smart:e.target.checked}) : setSmart(e.target.checked)} />{' '}
                    智能预载匹配资料及必读依赖，每次最多增加 2 万字符，可能增加费用。
                  </label>
                )}
                {!free && (
                  <label className="block">
                    本次任务累计请求上限（1–48）{' '}
                    <input
                      className="wf-input"
                      type="number"
                      min={1}
                      max={48}
                      value={limit || ''}
                      onChange={(e) => fresh && control ? control.change({limit:Number(e.target.value)}) : setLimit(Number(e.target.value))}
                    />
                  </label>
                )}
                <p>
                  {free
                    ? '只复用已保存结果，不新增模型费用。'
                    : '资料由服务器读取。生成、工具续读和重试按实际用量计费。'}
                </p>
                <button type="button" className="wf-btn wf-btn-primary" disabled={disabled} onClick={submit}>
                  {label}
                </button>
              </div>
            </section>
          </div>
        </ViewportDialogLayer>
      )}
    </>
  )
}
