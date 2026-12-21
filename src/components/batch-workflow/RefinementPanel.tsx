'use client'
import { useRef, useState } from 'react'
import { confirmAction } from '@/lib/ui/feedback'
import type { BatchItemDTO, WorkflowSkillDTO } from '@/lib/batch-workflow/types'
import type { Refinement, RefinementChange } from '@/lib/batch-workflow/shot-refinement'

export type RefinementControl = { skill: WorkflowSkillDTO; submit: (override: Record<string, unknown>) => Promise<void> }
export function RefinementPanel({ item, control, dirty, running }: {
  item: BatchItemDTO; control: RefinementControl; dirty: boolean; running: boolean
}) {
  const [ids, select] = useState<string[]>([])
  const [note, setNote] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const shots = item.stageOutputs.storyboard?.shots ?? []
  const blocked = pending || dirty || running || item.stageStates.storyboard.status !== 'waiting_review' || item.stageStates.storyboard.stale
  async function send(title:string, message:string, override: Record<string,unknown>) {
    if (lock.current) return
    lock.current = true
    setPending(true)
    setError('')
    try {
      if (await confirmAction({title,message,confirmLabel:'确认',focusCancel:true})) await control.submit(override)
    } catch (e) { setError(e instanceof Error ? e.message : '操作失败，请刷新核对。') }
    finally { lock.current = false; setPending(false) }
  }
  function generate(targets:string[], retry?:Refinement) {
    const skill = control.skill
    return send(`精细化 ${targets.length} 镜？`, `每镜一次完整资料请求，最多 ${targets.length} 次，并行 2 镜。按实际用量收费，失败也可能计费。仅生成候选。`, {
      packageAgentV2:{serverMaterials:true,id:skill.id,version:skill.version,limit:targets.length,instruction:'',
        refine:{ids:targets,note:retry?.note ?? note.trim(),...(retry ? {retry:retry.id} : {})}},
    })
  }
  function change(batch:string, action:RefinementChange['action'], targets:string[]) {
    return send(action === 'cancel' ? '取消剩余精细化？' : action === 'restore' ? '恢复原提示词？' : '应用候选提示词？',
      action === 'cancel' ? '已发出的请求可能继续计费，已完成结果保留。' : '仅更新所选镜头提示词，保留已有视频版本，不会提交视频。',
      {refinementChange:{batch,action,ids:targets}})
  }
  return <details className="wf-card" open={!!item.stageOutputs.refinements?.length}>
    <summary>视频提示词精细化 · 每镜另计一次文本请求</summary>
    {dirty && <p>请先保存草稿，避免覆盖本地编辑。</p>}
    <textarea className="wf-input" aria-label="精细化补充要求" placeholder="补充拍摄要求（可选）" maxLength={1000} value={note} onChange={e=>setNote(e.target.value)}/>
    <div className="flex flex-wrap gap-2 max-h-40 overflow-auto">{shots.map(s=><span key={s.shotId}>
      <label><input className="wf-agent-check" type="checkbox" disabled={blocked || (!ids.includes(s.shotId) && ids.length>=12)} checked={ids.includes(s.shotId)} onChange={e=>select(e.target.checked ? [...ids,s.shotId] : ids.filter(id=>id!==s.shotId))}/> 第{s.shotIndex}镜 </label>
      <button type="button" className="wf-btn wf-btn-xs" disabled={blocked} onClick={()=>generate([s.shotId])}>单镜精细化</button>
    </span>)}</div>
    <button type="button" className="wf-btn wf-btn-subtle" disabled={blocked || !ids.length} onClick={()=>generate(ids)}>精细化所选（{ids.length}/12）</button>
    {error && <p role="alert">{error}</p>}
    <p>最近 8 批 · 对照原稿核对剧情和声音，确认后才应用。完成后可在对应批次恢复。</p>
    {item.stageOutputs.refinements?.map(b=>{
      const failed = b.entries.filter(e=>e.status==='failed' || e.status==='cancelled').map(e=>e.id)
      return <details key={b.id} open={!b.finished}><summary>{new Date(b.createdAt).toLocaleString()} · 已就绪 {b.entries.filter(e=>e.status==='ready').length}/{b.entries.length} · 失败或取消 {failed.length}</summary>
        <p>{b.note}</p>
        {!b.finished && running && <button type="button" className="wf-btn wf-btn-subtle wf-btn-xs" disabled={pending || b.cancelled} onClick={()=>change(b.id,'cancel',[])}>取消剩余请求</button>}
        {b.finished && !!failed.length && <button type="button" className="wf-btn wf-btn-subtle wf-btn-xs" disabled={blocked} onClick={()=>generate(failed,b)}>仅重试失败和取消项</button>}
        {b.entries.map(e=>{
          const original = b.source.shots.find(s=>s.shotId===e.id)
          const applied = shots.find(s=>s.shotId===e.id)?.videoPrompt === e.prompt
          return <div className="whitespace-pre-wrap break-words" key={e.id}>第{original?.shotIndex}镜 {e.error || (e.status==='running'?'处理中':e.status==='pending'?'等待中':'')}
            {e.prompt && <><p>原稿　{original?.videoPrompt}</p><p>候选　{e.prompt}</p>
              <button className="wf-btn wf-btn-subtle" type="button" disabled={blocked || !b.finished} onClick={()=>change(b.id,applied?'restore':'apply',[e.id])}>{applied?'恢复原稿':'应用候选'}</button></>}
          </div>
        })}
      </details>
    })}
  </details>
}
