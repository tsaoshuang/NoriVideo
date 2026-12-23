'use client'
import type { ExecutionControl } from './ExecutionBar'
import { MemberAgentControl } from './MemberAgentControl'
import { planReferences, suggestReferences } from '@/lib/batch-workflow/reference-plan'
import { repairPlan } from '@/lib/batch-workflow/board-repair'
import { boardKey, currentBoardWarnings } from '@/lib/batch-workflow/board-direction'
import { discoverSteps } from '@/lib/batch-workflow/skill-steps'
import { activeRewrite, stageConflict, shotWarnings, type AssetReuse } from '@/lib/batch-workflow/stage-integrity'
import { currentWarnings, estimatedCharge } from '@/lib/batch-workflow/rewrite-revision'
import { confirmAction } from '@/lib/ui/feedback'
import { AppIcon } from '@/components/ui/icons'
import { useEffect, useMemo, useState } from 'react'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import type { BatchItemDTO, WorkflowSkillDTO, StageParams } from '@/lib/batch-workflow/types'
import { inspectRequiredReferences, stageEngine } from '@/lib/batch-workflow/stage-engine'

export function PackageStageControl({
  skill,
  item,
  manual,
  control,
  onRun,
}: {
  control?: ExecutionControl
  skill: WorkflowSkillDTO
  item: BatchItemDTO
  manual: boolean
  onRun: (options: StageParams) => Promise<void>
}) {
  const pkg = skill.skillPackage
  const files = pkg?.files
  const instructions = pkg?.instructions || files?.['SKILL.md'] || ''
  const { required, routed, missing: missingRequired } = useMemo(
    () => inspectRequiredReferences(instructions, files, skill.stage),
    [instructions, files, skill.stage],
  )
  const fileSignature = useMemo(() => {
    if (!files) return ''
    return Object.keys(files)
      .sort()
      .map((key) => `${key}:${Boolean(files[key]?.trim()) ? '1' : '0'}`)
      .join('|')
  }, [files])
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [instruction, setInstruction] = useState('')
  const [localPlan,setPlanBoard]=useState(false)
  const [customTargets,setTargets]=useState<number[] | undefined>()
  const [localStaged, setStaged] = useState(false)
  const [localLimit, setLimit] = useState(16)
  const [localSmart, setSmart] = useState(false)
  const {smart, stagedReview: staged, planBoard, limit} = control?.value ?? {smart:localSmart,stagedReview:localStaged,planBoard:localPlan,limit:localLimit}
  const [limitInput, setLimitInput] = useState(() => String(limit))
  useEffect(() => {
    setLimitInput(String(limit))
  }, [limit])
  const applyLimitValue = (next: number) => {
    const clamped = Math.max(1, Math.min(48, Math.round(next)))
    setLimitInput(String(clamped))
    if (control) {
      control.change({ limit: clamped })
    } else {
      setLimit(clamped)
    }
    return clamped
  }
  const handleLimitInputChange = (rawValue: string) => {
    const digitsOnly = rawValue.replace(/[^\d]/g, '')
    setLimitInput(digitsOnly)
    if (!digitsOnly) return
    const parsed = Number.parseInt(digitsOnly, 10)
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 48) {
      if (control) control.change({ limit: parsed })
      else setLimit(parsed)
    }
  }
  const commitLimitInput = (): number => {
    const trimmed = limitInput.trim()
    if (!trimmed) {
      return applyLimitValue(limit >= 1 && limit <= 48 ? limit : 16)
    }
    const parsed = Number.parseInt(trimmed, 10)
    if (!Number.isFinite(parsed)) {
      return applyLimitValue(limit >= 1 && limit <= 48 ? limit : 16)
    }
    return applyLimitValue(parsed)
  }
  const parsedLimitInput = limitInput.trim() ? Number.parseInt(limitInput.trim(), 10) : NaN
  const effectiveLimitValid = Number.isInteger(parsedLimitInput) && parsedLimitInput >= 1 && parsedLimitInput <= 48
  const effectiveLimit = effectiveLimitValid ? parsedLimitInput : limit
  const parallelScenes = planBoard && control?.value.parallelScenes === true
  const planDescription = parallelScenes ? '转场按全剧规划衔接，最多并行 3 组，组内依次传入上一段实际末镜。' : '分批时逐段传入上一段实际末镜，耗时更长。'
  const [paths, setPaths] = useState<string[]>(required)
  const candidates = useMemo(()=>discoverSteps(instructions),[instructions])
  const [steps,setSteps] = useState<string[]>([])
  const [reuse,setReuse] = useState<AssetReuse>({excluded:[],roles:{}})
  const assets = item.stageOutputs.asset_extraction?.items || []
  const cast = activeRewrite(item)?.characters || []
  const currentShotWarnings = useMemo(()=>{
    const shots = item.stageOutputs.storyboard?.shots
    if (!open || skill.stage !== 'storyboard' || !shots?.length) return []
    const audit = item.stageOutputs.packageReports?.storyboard
    return [...new Set([...currentBoardWarnings(item,shots),...shotWarnings(item,shots,audit?.reuse)])]
  },[item,open,skill.stage])
  const warning = stageConflict(item,skill.stage)
  useEffect(() => {
    setSmart(false)
    setPaths(required)
    setPlanBoard(false)
    setTargets(undefined)
    setSteps([])
    setReuse({excluded:[],roles:{}})
    setInstruction('')
    setLimit(16)
    setStaged(false)
  }, [skill.id, skill.version, item.id, instructions, fileSignature, required])
  useEffect(() => {
    setOpen(false)
  }, [item.id])
  const upstreamRisks = useMemo(()=>{
    const script=skill.stage==='storyboard' && open ? activeRewrite(item) : undefined
    return script?.scenes?.length ? currentWarnings(item,script).scenes : []
  },[open,skill.stage,item])
  const suggestions = useMemo(() => {
    if (!open || !files) return []
    const rewrite = skill.stage !== 'script_rewrite' && activeRewrite(item)
    const source = rewrite && Array.isArray(rewrite.scenes) && rewrite.scenes.length ? rewrite.scenes.map(s=>[s.beat,s.visualAction,s.dialogue].join(' ')).join('\n') :
      item.stageOutputs.script_analysis?.fullScriptText || item.inputPayload?.pastedScript || ''
    return suggestReferences(instructions,files,required,source)
  },[open,files,instructions,required,skill.stage,item])
  if (stageEngine(skill,skill.stage,skill.executionSource,manual) !== 'package_agent') return null
  if (!pkg) return <MemberAgentControl control={control} skill={skill} item={item} onRun={onRun} />
  const existing = item.stageOutputs.packageReports?.[skill.stage]
  const report = existing?.skillId === skill.id && existing.version === skill.version ? existing : null
  const state = item.stageStates[skill.stage]
  const active = state?.status === 'running'
  const pending = item.stageOutputs.packageFailures?.[skill.stage]
  const lastFailure = active ? undefined : pending ?? (state?.status === 'failed' && (report?.failure || !item.stageOutputs.packageFallback?.[skill.stage]) ? report : undefined)
  const failure = lastFailure?.skillId === skill.id && lastFailure.version === skill.version ? lastFailure : undefined
  const saved = new Set(failure?.segments?.map(s=>s.index))
  const missing = Array.from({length:failure?.segmentCount || 0},(_,i)=>i+1).filter(n=>!saved.has(n))
  const repair = skill.stage==='storyboard' ? repairPlan(failure, item) : undefined
  const assemble = !!failure?.segmentCount && !!failure.segmentPlanKey && (!missing.length || repair)
  const remaining = limit - (failure?.requests || 0)
  const failureLabel = typeof failure?.failureCostCny === 'number' ? `本次失败记录费用 ¥${failure.failureCostCny.toFixed(4)}。` : ''
  const question = report?.question
  const resume = async () => {
    if (!failure || busy || active || (!assemble && remaining <= 0)) return
    setBusy(true)
    try {
      if (!await confirmAction(assemble ? {title:'重新合并已保存分镜？',message:[...(repair?.notes ?? []),'将重新核对输入与全部分段。不会发起新模型请求，校验失败会停止。'].join('\n'),confirmLabel:'免费重新合并'} : { title:'继续上次安装包任务？',
        message:`将沿用原有资料、补充要求和${failure.parallelScenes?'全剧预规划与按场景并行':failure.planBoard?'全剧预规划与逐段交接':failure.stagedReview ? '分阶段审核' : '普通生成'}模式。上次已用 ${failure.requests} 次，最多再请求 ${remaining} 次。匹配的有效返回会重新校验，复用不扣费。新请求按量计费，失败也可能产生费用。`,
        confirmLabel:'确认继续并按量计费' })) return
      await onRun({ packageAgentV2:{ id:skill.id,version:skill.version,limit:assemble ? failure.requests : limit,paths:failure.preloaded,
        instruction:failure.instruction,resume:true,...(assemble ? {assembleOnly:true} : {}),stagedReview:!!failure.stagedReview } } as StageParams)
      setOpen(false)
    } catch { /* The stage runner displays the error. */ } finally { setBusy(false) }
  }
  const canStage = skill.stage === 'script_rewrite' && /G1/.test(instructions) && /G4/.test(instructions)
  const stagedReview = question ? !!report?.stagedReview : canStage && staged
  const selected = paths.filter(
    (path) => Boolean(files && Object.hasOwn(files, path) && files[path]?.trim()),
  )
  const plan = planReferences(pkg.files,selected,suggestions)
  const validSelectedPaths = smart && !question ? [...selected,...plan.paths] : selected
  const preloadSize = ['SKILL.md', ...validSelectedPaths].map(p => `【${p}】\n${pkg.files[p]}`).join('\n').length
  const board=item.stageOutputs.boardReview
  const currentKey=skill.stage==='storyboard' && item.stageOutputs.storyboard?.shots?.length ? boardKey(item) : ''
  const checked=board && board.key===currentKey && board.skillId===skill.id && board.version===skill.version ? board : null
  const targets = customTargets ?? checked?.checks.filter(c=>c.result==='issue').slice(0,12).map(c=>c.shot) ?? []
  const reviewBoard=async (repair:boolean)=>{
    const calls=repair?2:1
    setBusy(true)
    try {
      if (!await confirmAction({title:repair?'修订所选分镜并复查？':'独立复核已保存分镜？',
        message:`${repair?`仅为第 ${targets.join('、')} 镜提出局部动作修订，再复查整稿，最多 2 次模型请求。`:'按当前安装包复核整稿，1 次模型请求。'}按量计费，失败也可能收费。更新上一次复核结果，保留原分镜和生成记录，不会生成视频。`,confirmLabel:'确认按量计费'})) return
      await onRun({packageAgentV2:{id:skill.id,version:skill.version,paths:validSelectedPaths,instruction,limit:calls,
        boardCheck:{key:currentKey,...(repair?{targets,review:checked?.createdAt}:{})}}} as StageParams)
      setTargets(undefined)
      setOpen(false)
    } catch {
      // The stage runner displays the submission error.
    } finally { setBusy(false) }
  }
  const submit = async () => {
    setBusy(true)
    try {
      if (!question && !stagedReview && !planBoard && !steps.length && smart && plan.chars && !await confirmAction({title:'按设置生成？',message:`智能预载每次新增 ${plan.chars} 字符，上限 ${limit} 次请求，按实际用量收费。`,confirmLabel:'确认生成',focusCancel:true})) return
      if (stagedReview && !await confirmAction({ title: question ? '继续付费审核？' : '生成并分阶段审核？',
        message: `在总纲及正文之外，增加 4 次模型审核，最多 2 轮局部修订和复查。工具续读和重试也会计费。整个阶段最多 ${limit} 次请求，按实际用量结算。审核未通过仍会收取已用费用，保留原稿。${estimatedCharge(item,question ? limit-(report?.requests || 0) : limit)}`,
        confirmLabel: '确认按量计费' })) return
      if (question && report?.planBoard && !await confirmAction({title:'继续按原规划设置生成分镜？',message:`沿用原规划选项，剩余上限 ${limit-report.requests} 次请求，新请求按量计费。`,confirmLabel:'确认按量计费'})) return
      if (!question && planBoard && !await confirmAction({title:parallelScenes?'预规划后按场景并行生成？':'预规划后逐段生成分镜？',message:`增加 1 次全剧规划请求。${planDescription}工具续读、重试和准备步骤合计上限 ${limit} 次，失败也可能计费。`,confirmLabel:'确认按量计费'})) return
      if (!question && steps.length && !await confirmAction({title:'执行选中的准备步骤？',message:`生成前增加 ${steps.length} 次基础请求，工具续读和重试另计，合计上限 ${limit} 次。缺少原文证据将停止，已用请求照常计费。`,confirmLabel:'确认按量计费'})) return
      const autoRefine = !question && skill.stage === 'storyboard' && control?.value.autoRefine
      if (autoRefine && !await confirmAction({title:'生成后再精细化？',message:'首轮预算外，前 12 镜每镜另发一次完整资料请求，失败也可能计费。只生成候选，不会自动应用或生成视频。',confirmLabel:'确认额外计费',focusCancel:true})) return
      await onRun({
        packageAgentV2: {
          ...(autoRefine ? {autoRefine:true} : {}),
          id: skill.id,
          version: skill.version,
          limit,
          paths: question ? report!.preloaded : validSelectedPaths,
          instruction,
          ...(!question && steps.length ? {steps:candidates.filter(s=>steps.includes(s))} : {}),
          ...(!question && skill.stage === 'storyboard' && (reuse.excluded.length || Object.keys(reuse.roles).length) ? {reuse} : {}),
          ...(!question && planBoard ? {planBoard:true,...(parallelScenes ? {parallelScenes:true} : {})} : {}),
          ...(stagedReview ? { stagedReview: true } : {}),
          replyTo: question?.id,
        },
      } as StageParams)
      setInstruction('')
      setStaged(false)
      setPlanBoard(false)
      setSteps([])
      setReuse({excluded:[],roles:{}})
      setOpen(false)
    } catch {
      /* Original stage runner displays the error. */
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button
        type="button"
        className={`wf-ctrl-chip is-package-report${question || failure || report?.issues.length ? ' needs-review' : ''}`}
        data-testid="wf-package-stage-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="查看核对提示、调整阶段请求上限、选择参考资料或运行安装包"
        onClick={() => setOpen(true)}
      >
        <AppIcon name={question || failure || report?.issues.length ? 'alert' : 'folder'} className="h-3.5 w-3.5" />
        <span>
          {control && '执行设置 · '}
          {repair ? '免费修复分镜' : question ? '回答问题' : failure ? '上次执行失败' : report?.issues.length && skill.stage !== 'storyboard' ? `${report.issues.length} 项待核对` : report ? '执行记录' : '资料与执行'}
        </span>
        <span className="ml-1 rounded bg-black/10 px-1.5 py-0.5 text-[11px] font-medium">
          上限 {limit} 次
        </span>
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
                  {skill.name} · V{skill.version}
                </strong>
                <button type="button" className="wf-btn wf-btn-xs" onClick={() => setOpen(false)}>
                  关闭
                </button>
              </div>
              <div className="wf-modal-body space-y-4 overflow-auto text-sm">
                {!!report?.durationExceptions?.length && <p role="status">生成时有 {report.durationExceptions.length} 场不符合本次时长要求。结构检查通过仍需核对第 {report.durationExceptions.join('、')} 场。</p>}
                {active && pending?.checkpointExecution === state.executionKey && pending?.segmentCount && <p>已保存 {pending.segments?.length || 0}/{pending.segmentCount} 段分镜，等待全稿校验。</p>}
                {failure && !question && <section className="wf-engine-summary space-y-2 break-words">
                  <strong>上次执行失败{state.status === 'waiting_review' ? ' · 已保留待审成果' : ''}</strong>
                  <p>{failure.failure || state.error}</p>
                  {!!failure.segmentCount && <p>已保存 {saved.size}/{failure.segmentCount} 段分镜。{missing.length ? `待补第 ${missing.join('、')} 段。` : '全部分段已保存。'}</p>}
                  {repair && <div className="wf-engine-summary">
                    <strong>可免费修复 · 第 {missing.join('、')} 段</strong>
                    {repair.notes.map((note,i)=><p key={i}>{note}</p>)}
                    <p>保留模型原始返回。全稿校验通过后生成新的待审稿，失败保留原稿。请在生成视频前核对剪辑点和对白。</p>
                  </div>}
                  {assemble ? <p>{failureLabel}重新合并不调用模型。</p> : <p>{failureLabel}累计已用 {failure.requests} 次请求。{remaining > 0 ? `按下方上限，最多再请求 ${remaining} 次。` : '如需继续，请先调整下方请求上限。'}续跑沿用上次设置，下方资料选择和补充要求只用于重新生成。</p>}
                  {failure !== report && <details><summary>失败任务原始返回（{failure.turns.length}）</summary>
                    {failure.turns.map((t,i)=><details key={i}><summary>{t.action}</summary><pre className="whitespace-pre-wrap break-all">{t.text}</pre></details>)}
                  </details>}
                  {failure.turns.length > 0 && <button type="button" className="wf-btn wf-btn-sm" onClick={resume}
                    disabled={busy || active || (!assemble && remaining <= 0) || state.stale || !['waiting_review','failed'].includes(state.status)}>{assemble ? '免费重新合并' : '从失败处继续 · 按量计费'}</button>}
                </section>}
                {upstreamRisks.length>0 && <details className="wf-engine-summary"><summary>上游剧本有 {upstreamRisks.length} 条提示 · 不影响继续生成</summary>
                  {upstreamRisks.map((risk,i)=><p className="break-words" key={i}>第 {risk.scenes.join('、')} 场　{risk.message}</p>)}
                </details>}
                {skill.stage==='storyboard' && !!item.stageOutputs.boardReviewHistory?.length && <details className="wf-engine-summary">
                  <summary>历史分镜复核 · 最近 {item.stageOutputs.boardReviewHistory.length} 份，只读</summary>
                  {item.stageOutputs.boardReviewHistory.map(r=><details key={r.createdAt}>
                    <summary>{new Date(r.createdAt).toLocaleString()} · {r.key===currentKey?'同一稿件':'历史版本'} · {r.calls} 次请求 {r.cost!=null?`¥${r.cost.toFixed(4)}`:''}</summary>
                    {r.error && <p>{r.error}</p>}
                    {r.edits?.map(e=><p key={e.shot}>第 {e.shot} 镜　{e.before} → {e.after}</p>)}
                    <pre className="whitespace-pre-wrap break-all">{r.raw.join('\n')}</pre>
                  </details>)}
                </details>}
                {skill.stage==='storyboard' && report && !question && currentKey && <div className="wf-engine-summary">
                  <strong>复核已保存分镜</strong>
                  <p>沿用生成时的资产选择。每镜核对首尾引文，检查相邻动作、运镜和节奏。复核结果仅供人工判断。</p>
                  <button type="button" className="wf-btn wf-btn-subtle wf-btn-xs" disabled={active||busy||state?.status!=='waiting_review'||state?.stale||preloadSize>200000} onClick={()=>void reviewBoard(false)}>独立复核整稿 · 付费 1 次</button>
                  {checked && <>
                    <p>模型报告　{checked.checks.filter(c=>c.result==='issue').length} 镜有疑点 · {checked.checks.filter(c=>c.result==='unknown').length} 镜缺证 · 本次请求 {checked.calls} 次 {checked.cost!=null?`¥${checked.cost.toFixed(4)}`:''}</p>
                    {checked.error && <p role="alert">{checked.error}</p>}
                    {checked.checks.filter(c=>c.result!=='pass').map(c=><label key={c.shot} className="block break-words">
                      {c.result==='issue' && <input type="checkbox" className="wf-agent-check" checked={targets.includes(c.shot)} disabled={active||busy||(!targets.includes(c.shot)&&targets.length>=12)} onChange={e=>setTargets(e.target.checked?[...targets,c.shot]:targets.filter(n=>n!==c.shot))}/>}
                      第 {c.shot} 镜　{c.finding}
                    </label>)}
                    {checked.checks.some(c=>c.result==='issue') && <button type="button" className="wf-btn wf-btn-subtle wf-btn-xs" disabled={!targets.length||active||busy||state?.status!=='waiting_review'||state.stale||preloadSize>200000} onClick={()=>void reviewBoard(true)}>修订选中镜头（{targets.length}/12）并复查 · 最多付费 2 次</button>}
                    <details><summary>逐镜证据与模型原文</summary>{[checked.checks,checked.verified||[]].map((rows,i)=><div key={i}>{rows.length>0 && <strong>{i?'修订后复查':'原稿复核'}</strong>}{rows.map(c=><p key={c.shot} className="break-words">第 {c.shot} 镜 · {c.result==='pass'?'通过':c.result==='issue'?'问题':'缺证'}　{c.opening} → {c.closing}　{c.finding}</p>)}</div>)}<pre className="whitespace-pre-wrap break-all">{checked.raw.join('\n')}</pre></details>
                  </>}
                  {report.directions?.length && <details><summary>全剧预规划与分段交接</summary>{report.directions.map(d=><p key={d.start} className="break-words">第 {d.start}–{d.end} 场　{d.design}　{d.opening} → {d.closing}　原文「{d.quote}」</p>)}</details>}
                </div>}
                {skill.stage==='storyboard' && !question && <label className="block break-words"><input type="checkbox" className="wf-agent-check" checked={planBoard} disabled={busy||active} onChange={e=>control ? control.change({planBoard:e.target.checked}) : setPlanBoard(e.target.checked)}/> 下次生成前规划全剧 · 额外计费 1 次。{planDescription}</label>}
                {skill.stage === 'storyboard' && (warning || currentShotWarnings.length>0) && <details className="wf-engine-summary">
                  <summary>当前分镜与资产核对 · 只读，不收费</summary>
                  {warning && <p>{warning}</p>}
                  {currentShotWarnings.map(line=><p className="break-words" key={line}>{line}</p>)}
                </details>}
                {report && (() => {
                  const actualPreloadPaths = report.injectedPaths ?? report.preloaded
                  const actualPreloadCount = report.preloadCount ?? report.injectedPaths?.length ?? report.preloaded.length
                  const declaredPreloadCount = report.declaredPreloadCount ?? report.preloaded.length
                  return (
                  <section className="space-y-2">
                    <strong>
                      {report.resumedFrom ? `安装包 Agent · 累计 ${report.requests} 次请求，本次新增 ${report.requests-report.resumedFrom} 次` : report.requests ? `安装包 Agent · ${report.requests} 次请求 · ${actualPreloadCount} 个预载文件` : '历史回放 · 无请求记录'}
                    </strong>
                    <p>预载表示资料已加入上下文。文件调用和程序检查以记录为准，不代表已完成独立专业审核。</p>
                    {report.requests > 0 && <div className="wf-engine-summary">
                      <strong>执行步骤</strong>
                      {[...new Set(report.turns.map(turn => turn.action))].map(action => <p key={action}>{action} · {report.turns.filter(turn => turn.action === action).length} 次返回</p>)}
                      {report.guide ? <details>
                        <summary>资料记录 · 预载 {actualPreloadCount} 份 · 按需送达 {new Set(report.guide.deliveries.flatMap(row=>row.paths)).size} 份</summary>
                        <p>仅记录已加入模型请求并收到返回的文件，不代表模型采纳了其中的规则。</p>
                        {report.guide.responses && <>
                          <p>累计收到模型返回 {report.guide.responses.length} 次，覆盖 {new Set(report.guide.responses).size} 个执行环节。缓存复用不重复计数，收到返回不代表已采纳资料。</p>
                          <p className="break-all">自动预载 · {report.guide.required?.join('、') || '仅主文件'}</p>
                          {!!report.guide.missing?.length && <p className="break-all">声明缺失 · {report.guide.missing.join('、')}</p>}
                          <p className="break-all">返回记录 · {report.guide.responses.join('、') || '暂无'}</p>
                        </>}
                        <p className="break-all">预载文件 · {actualPreloadPaths.join('、') || '无'}{declaredPreloadCount > actualPreloadCount ? `（按步裁剪，声明池 ${declaredPreloadCount} 份）` : ''}</p>
                        {report.guide.deliveries.map((row,i)=><p key={i}>{row.action} · {row.paths.join('、')}</p>)}
                        {report.guide.linked.filter(path=>!report.guide?.deliveries.some(row=>row.paths.includes(path))).map(path=><p key={path}>主文件引用，未见全文送达记录 · {path}</p>)}
                        {!!report.guide.steps.length && <p>主文件流程线索（仅供核对） · {report.guide.steps.join(' / ')}</p>}
                      </details> : <p>预载 {actualPreloadCount} 份文件 · 工具读取 {report.events.filter(e=>e.includes(' · read_skill_file ')).length} 次。预载仅表示已提供给模型。</p>}
                      {report.events.map((event, index) => <p key={index}>{event}</p>)}
                      {report.gates?.length ? <>
                        <p>同一模型分次审核，摘录已与相应输入文本核对。结论仍需人工判断。</p>
                        {report.gates.map((gate, i) => <details key={i}>
                          <summary>{gate.gate} · 第 {gate.round} 次 · {gate.passed ? '可继续' : '未通过'} · {gate.results.length} 项有依据</summary>
                          {gate.missing.length > 0 && <p>缺少有效证据　{gate.missing.join('、')}</p>}
                          {gate.results.map(row => <p key={row.rule} className="break-words"><b>{row.rule}　{row.result === 'pass' ? '模型通过' : row.result === 'unknown' ? '证据不足' : row.severity}</b>　{row.scene ? `第 ${row.scene} 场　` : ''}「{row.quote}」 {row.finding}</p>)}
                        </details>)}
                      </> : canStage && <p>暂无 G1–G4 审核证据。成稿复核请查看剧本上方的「对白核对」。</p>}
                    </div>}
                    {report.stepResults?.map((r,i)=><details key={i}><summary>准备 {i+1} · {r.step}</summary><p>{r.finding}</p><p>原文　{r.quote}</p></details>)}
                    {skill.stage === 'storyboard' && report.issues.length > 0 ? <details>
                      <summary>生成时的检查记录 · {report.issues.length} 条</summary>
                      <p>保留当时的检查结果。当前稿请查看「分镜核对」。</p>
                      {report.issues.map((line,i)=><p className="break-words" key={i}>{line}</p>)}
                    </details> : report.issues.map((line,i)=><p key={i}>{line}</p>)}
                    <details>
                      <summary>读取与转换记录</summary>
                      <pre className="whitespace-pre-wrap break-all">
                        {[...report.preloaded, ...report.events].join('\n')}
                      </pre>
                    </details>
                    <details>
                      <summary>模型原始返回（{report.turns.length}）</summary>
                      {report.turns.map(({ action, text }, i) => (
                        <details key={i}>
                          <summary>{action}</summary>
                          <pre className="whitespace-pre-wrap break-all">{text}</pre>
                        </details>
                      ))}
                    </details>
                  </section>
                  )
                })()}
                {question ? (
                  <div className="space-y-1">
                    <p>等待答复 · {question.text}（沿用已预载的资料，请求上限需要大于已用次数）</p>
                    {(report?.questions?.length ?? 0) > 1 && (
                      <ul className="list-disc pl-5 text-xs opacity-80">
                        {report!.questions!.slice(1).map((q) => (
                          <li key={q.id}>
                            {q.action}：{q.text}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : (
                  <div>
                    {suggestions.length > 0 && <div className="wf-engine-summary">
                      <strong>按稿件推荐资料</strong>
                      <p>按主文件用途与稿件中的相同词语推荐，最多 4 份。未勾选的资料仍可按需读取。</p>
                      <label className="block py-1"><input type="checkbox" className="wf-agent-check" checked={smart} onChange={e=>control ? control.change({smart:e.target.checked}) : setSmart(e.target.checked)}/> 智能预载 · 自动加入匹配资料及其必读依赖</label>
                      <p>每次请求{smart?'已选':'预计'}增加 {plan.paths.length} 份，共 {plan.chars.toLocaleString('zh-CN')} 字符。最多额外 2 万字符，会增加输入费用。关闭可恢复手选清单。</p>
                      {smart && plan.paths.map(path=><p className="break-all" key={path}>自动加入 · {path}</p>)}
                      {smart && plan.skipped.map(reason=><p className="break-all" key={reason}>已跳过 · {reason}</p>)}
                      {suggestions.map(({path,hits,chars})=><label key={path} className="block break-all py-1">
                        <input type="checkbox" className="wf-agent-check" disabled={smart} checked={validSelectedPaths.includes(path)} onChange={e=>setPaths(e.target.checked?[...validSelectedPaths,path]:validSelectedPaths.filter(p=>p!==path))}/> {path} · {chars.toLocaleString('zh-CN')} 字符 · 匹配「{hits.join('、')}」
                      </label>)}
                    </div>}
                  <details>
                    <summary>随主指令预载 {validSelectedPaths.length} 份资料</summary>
                    <p>新任务按安装包决定创作方法。模型可按需批量读取包内文件，续答计入请求上限。正文支持阶段 JSON、单条对象、同字段数组、单张 Markdown 表格或编号分节（每行一个字段）。</p>
                    <p>已自动加入 {required.length} 份资料{routed.length ? `，其中洗稿路径 ${routed.filter(p => required.includes(p)).length}/${routed.length} 份（含条件资料）` : ''}。可手选补充，脚本不会执行。</p>
                    {missingRequired.length > 0 && (
                      <p role="alert" className="py-1 text-xs text-[var(--fos-danger-text,#f59e0b)]">
                        以下声明的必读资料在当前安装包中缺失或为空，已自动跳过，不会阻断执行：
                        {missingRequired.join('、')}
                      </p>
                    )}
                    {Object.keys(pkg.files)
                      .filter((path) => path !== 'SKILL.md')
                      .map((path) => {
                        const nonEmpty = Boolean(pkg.files[path]?.trim())
                        const isRequired = required.includes(path)
                        return (
                          <label key={path} className="block break-all py-1">
                            <input
                              type="checkbox"
                              className="wf-agent-check"
                              disabled={isRequired || !nonEmpty || smart}
                              checked={nonEmpty && validSelectedPaths.includes(path)}
                              onChange={(e) =>
                                setPaths(
                                  e.target.checked
                                    ? Array.from(new Set([...validSelectedPaths, path]))
                                    : validSelectedPaths.filter((k) => k !== path),
                                )
                              }
                            />{' '}
                            {path}
                            {isRequired ? routed.includes(path) ? ' · 洗稿路径' : path.startsWith('templates/') ? ' · 规划与审核模板' : ' · 必读' : !nonEmpty ? ' · 空文件（跳过）' : ''}
                          </label>
                        )
                      })}
                  </details>
                  </div>
                )}
                {!question && <p role={preloadSize > 200000 ? 'alert' : undefined}>
                  每次请求预载约 {preloadSize.toLocaleString('zh-CN')} 字符，{preloadSize > 200000 ? '超过 20 万上限，请减少选读资料。' : '资料越多，输入费用越高。'}
                </p>}
                {skill.stage === 'storyboard' && !question && assets.length > 0 && <details className="wf-engine-summary">
                  <summary>本次复用资产 · 指定造型或排除道具（已排除 {reuse.excluded.length}）</summary>
                  {warning && <p>{warning}</p>}
                  <p>勾选的资产会提供给模型。人物可指定对应角色，未指定时保留原名称供核对。仅本次有效。</p>
                  {assets.map(a=><div key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-1">
                    <label className="break-all"><input type="checkbox" className="wf-agent-check" checked={!reuse.excluded.includes(a.id)} onChange={e=>{
                      const roles={...reuse.roles}; delete roles[a.id]
                      setReuse({roles,excluded:e.target.checked ? reuse.excluded.filter(id=>id!==a.id) : [...reuse.excluded,a.id]})
                    }}/> {a.name}</label>
                    {a.kind==='character' && cast.length>0 && <select className="max-w-full" aria-label={`${a.name} 对应角色`} disabled={reuse.excluded.includes(a.id)} value={reuse.roles[a.id] || ''} onChange={e=>{
                      const roles={...reuse.roles}; if(e.target.value) roles[a.id]=e.target.value; else delete roles[a.id]
                      setReuse({...reuse,roles})
                    }}><option value="">不指定</option>{cast.map((c,i)=><option key={i} value={c.name}>{c.name}</option>)}</select>}
                  </div>)}
                </details>}
                {!question && candidates.length>0 && <details className="wf-engine-summary">
                  <summary>从 SKILL.md 选择准备步骤 · 已选 {steps.length}，额外计费</summary>
                  <p>只选择适合在生成前根据剧本文字执行的步骤。按原文顺序逐项调用，每步至少一次，最多六步。后续步骤会收到前面的结果，缺证停止。与分阶段审核二选一。</p>
                  {candidates.map(step=><label key={step} className="block break-words"><input type="checkbox" className="wf-agent-check" disabled={staged || (!steps.includes(step) && steps.length>=6)} checked={steps.includes(step)} onChange={e=>setSteps(e.target.checked?[...steps,step]:steps.filter(s=>s!==step))}/> {step}</label>)}
                </details>}
                {canStage && !question && <div className="wf-engine-summary">
                  <label className="flex items-center gap-2"><input type="checkbox" className="wf-agent-check" checked={staged} disabled={!!steps.length || !!missingRequired.length || !item.stageOutputs.script_analysis?.beats?.length || busy || active} onChange={e => control ? control.change({stagedReview:e.target.checked}) : setStaged(e.target.checked)} />
                    <strong>分阶段审核与局部修订 · 额外计费</strong></label>
                  <p>{missingRequired.length ? '资料不完整，暂不能启用。' : !item.stageOutputs.script_analysis?.beats?.length ? '请先完成 S1 剧本解析。' : 'G1 核对源事实，G2 核对总纲，G3 逐场检查，G4 复核全稿。增加 4 次审核，最多再用 6 次请求修订和复查。'}</p>
                  {staged && <p>仅审核的 4 次基础调用，{estimatedCharge(item,4)} 另计生成、工具续读、返工和重试。</p>}
                  {staged && <p>最多修订两轮，限问题场次的对白、动作和导演提示。缺证、超限或仍有严重问题时停止交付，已用请求照常计费。</p>}
                </div>}
                <label className="block">
                  补充要求或答复
                  <textarea
                    className="block w-full rounded border bg-transparent p-2"
                    rows={3}
                    maxLength={4000}
                    value={instruction}
                    onChange={(e) => setInstruction(e.target.value)}
                  />
                </label>
                <div className="wf-engine-summary space-y-2 rounded border border-[var(--fos-accent-soft,rgba(99,102,241,0.35))] p-3" data-testid="wf-package-limit-section">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="font-medium" htmlFor={`wf-package-limit-input-${skill.stage}`}>
                      阶段请求上限（1–48 次）
                    </label>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {[16, 24, 32, 48].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          data-testid={`wf-package-limit-preset-${preset}`}
                          className={`wf-btn wf-btn-xs ${effectiveLimit === preset ? 'wf-btn-stage font-semibold' : 'wf-btn-subtle'}`}
                          disabled={busy || active}
                          onClick={() => applyLimitValue(preset)}
                        >
                          {preset} 次
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      id={`wf-package-limit-input-${skill.stage}`}
                      data-testid="wf-package-limit-input"
                      type="text"
                      inputMode="numeric"
                      aria-label="阶段请求上限"
                      className="w-24 rounded border bg-transparent px-2 py-1 text-sm"
                      value={limitInput}
                      disabled={busy || active}
                      onChange={(e) => handleLimitInputChange(e.target.value)}
                      onBlur={() => commitLimitInput()}
                    />
                    <span className="text-xs opacity-80">
                      短剧/单场默认 16 次；长视频、多场全剧预规划或分阶段审核建议调至 24–48 次。
                    </span>
                  </div>
                  {!effectiveLimitValid && (
                    <p role="alert" className="text-xs text-[var(--fos-danger-text,#f59e0b)]">
                      请输入 1–48 之间的整数请求上限。
                    </p>
                  )}
                  {effectiveLimitValid && stagedReview && effectiveLimit < 6 && (
                    <p role="alert" className="text-xs text-[var(--fos-danger-text,#f59e0b)]">
                      开启分阶段审核时，阶段请求上限至少需要 6 次。
                    </p>
                  )}
                  {effectiveLimitValid && !question && steps.length + Number(planBoard) >= effectiveLimit && (
                    <p role="alert" className="text-xs text-[var(--fos-danger-text,#f59e0b)]">
                      当前预规划/准备步骤已占 {steps.length + Number(planBoard)} 次，请将上限调高于 {steps.length + Number(planBoard)} 次。
                    </p>
                  )}
                </div>
                <p>
                  {manual
                    ? '只对本次运行生效。沿用本阶段模型和计费，结果进入原审核页。S3 仅提取资产，确认后手动出图。'
                    : '此版本需要项目和当前阶段开启人工审核。'}
                </p>
                <button
                  type="button"
                  disabled={
                    !manual ||
                    active ||
                    busy ||
                    !effectiveLimitValid ||
                    (Boolean(question) && (!instruction.trim() || effectiveLimit <= (report?.requests ?? 0))) ||
                    (!question && (preloadSize > 200000 || steps.length + Number(planBoard) >= effectiveLimit)) ||
                    (stagedReview && effectiveLimit < 6)
                  }
                  className="wf-btn wf-btn-primary"
                  onClick={submit}
                >
                  {active
                    ? '执行中'
                    : question
                      ? '答复并继续执行'
                      : parallelScenes ? '预规划并按场景生成 · 按量计费' : planBoard ? '预规划并逐段生成 · 按量计费'
                      : stagedReview ? '生成并分阶段审核 · 按量计费'
                      : steps.length ? `准备 ${steps.length} 步并生成 · 按量计费`
                      : item.stageOutputs[skill.stage]
                        ? '按安装包重新生成本阶段'
                        : '按安装包运行本阶段'}
                </button>
              </div>
            </section>
          </div>
        </ViewportDialogLayer>
      )}
    </>
  )
}
