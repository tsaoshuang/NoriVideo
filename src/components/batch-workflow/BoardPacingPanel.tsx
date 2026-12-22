'use client'
import { useRef, useState } from 'react'
import { confirmAction } from '@/lib/ui/feedback'
import type { BatchItemDTO } from '@/lib/batch-workflow/types'
import { mergeKey, type analyseBoard } from '@/lib/batch-workflow/board-merge'
export type PacingControl = (body:Record<string,unknown>)=>Promise<{analysis?:ReturnType<typeof analyseBoard>}>
export function BoardPacingPanel({item,submit,blocked,onPending}:{item:BatchItemDTO;submit:PacingControl;blocked:boolean;onPending:(pending:boolean)=>void}) {
  const [analysis,setAnalysis]=useState<ReturnType<typeof analyseBoard>>()
  const [selected,setSelected]=useState<string[]>([]), [busy,setBusy]=useState(false), [error,setError]=useState('')
  const lock=useRef(false), stale=!!analysis&&analysis.key!==mergeKey(item)
  async function act(action:'preview'|'apply'|'restore'|'keep',historyId?:string) {
    if(blocked||lock.current) return
    const previous=document.activeElement instanceof HTMLElement ? document.activeElement : null
    lock.current=true;setBusy(true);setError('')
    try {
      if(action!=='preview'&&action!=='keep'&&!await confirmAction({title:action==='apply'?'确认合并所选片段？':'恢复合并前分镜？',message:'保留原稿、镜头映射和全部视频历史。更新后请核对，再进行提示词精细化；视频需要另行手动生成。',confirmLabel:action==='apply'?'确认合并':'恢复原稿',focusCancel:true})) return
      const result=await submit({action,...(action==='preview'?{}:{key:mergeKey(item)}),...(action==='apply'?{ids:selected}:{}),...(historyId?{historyId}:{})})
      setAnalysis(result.analysis);setSelected(result.analysis?.candidates.map(c=>c.id)??[])
      onPending(!!result.analysis?.candidates.length)
    } catch(e) {setError(e instanceof Error?e.message:'操作失败，请刷新重试。')}
    finally {lock.current=false;setBusy(false);requestAnimationFrame(()=>{if(previous?.isConnected) previous.focus()})}
  }
  return <details className="wf-card" open={!!analysis}>
    <summary>时长分析与片段合并</summary>
    <div className="space-y-3 p-3 min-w-0 break-words">
      <p className="text-sm text-[var(--fos-text-2)]">分析不调用模型，无需重跑 S1–3。先确认片段编排，再精细化视频提示词。合理的短片可保留。</p>
      <button type="button" className="wf-btn wf-btn-subtle" disabled={blocked||busy} onClick={()=>void act('preview')}>分析已保存分镜</button>
      <button type="button" className="wf-btn wf-btn-subtle" disabled={blocked||busy||!analysis||stale} onClick={()=>void act('keep')}>确认保留当前编排</button>
      {analysis&&<><p>共 {analysis.count} 片 · {analysis.totalSec} 秒 · 短片 {analysis.shortCount} 片（{Math.round(analysis.shortRatio*100)}%）</p>
        <p>当前可选时长：{analysis.allowed.join('、')} 秒；连续剧情优先 {analysis.preferred.join('、')} 秒。短片指低于优先区间下限的片段。</p>
        {stale&&<p role="alert">版本已变化，旧候选已失效，请重新分析。</p>}
        {!analysis.candidates.length&&<p>当前没有可安全合并的候选。场景断点、时长集合、资产上限及提示词长度均会限制合并。</p>}
        {analysis.candidates.map(c=><details key={c.id} className="border-t border-[var(--fos-border-mid)] py-2"><summary>原第 {c.sourceIds.map(id=>item.stageOutputs.storyboard?.shots.find(s=>s.shotId===id)?.shotIndex).join('、')} 镜 → {c.shot.durationSec} 秒连续片段</summary>
          <label className="flex items-center gap-2"><input type="checkbox" className="wf-agent-check" checked={selected.includes(c.id)} disabled={blocked||busy||stale} onChange={e=>setSelected(e.target.checked?[...selected,c.id]:selected.filter(id=>id!==c.id))}/>选择此候选</label>
          <div className="grid gap-3 md:grid-cols-2"><div><p>原稿</p>{c.sourceIds.map(id=><pre className="whitespace-pre-wrap break-words text-sm" key={id}>{item.stageOutputs.storyboard?.shots.find(s=>s.shotId===id)?.videoPrompt}</pre>)}</div><div><p>合并候选 · {c.shot.durationSec} 秒</p><pre className="whitespace-pre-wrap break-words text-sm">{c.shot.videoPrompt}</pre></div></div>
        </details>)}
        {!!analysis.candidates.length&&<div className="flex flex-wrap gap-2"><button type="button" className="wf-btn wf-btn-primary" disabled={blocked||busy||stale||!selected.length} onClick={()=>void act('apply')}>确认合并所选（{selected.length}）</button><button type="button" className="wf-btn wf-btn-subtle" disabled={busy} onClick={()=>void act('keep')}>保留当前编排</button></div>}
      </>}
      {error&&<p role="alert">{error}</p>}
      {!!item.stageOutputs.boardMerges?.length&&<details><summary>合并历史与原镜映射（{item.stageOutputs.boardMerges.length}）</summary>{item.stageOutputs.boardMerges.map(h=><details key={h.id}><summary>{new Date(h.createdAt).toLocaleString()} · {h.before.shots.length} → {h.after.shots.length} 片{h.restoredAt?' · 已恢复':''}</summary><p>{h.mapping.map(m=>`${m.shotId} ← ${m.sourceIds.join('、')}`).join('\n')}</p><div className="grid gap-3 md:grid-cols-2"><pre className="whitespace-pre-wrap break-words text-sm">{h.before.shots.map(s=>`第${s.shotIndex}镜 ${s.durationSec}秒\n${s.videoPrompt}`).join('\n\n')}</pre><pre className="whitespace-pre-wrap break-words text-sm">{h.after.shots.map(s=>`第${s.shotIndex}镜 ${s.durationSec}秒\n${s.videoPrompt}`).join('\n\n')}</pre></div><button type="button" className="wf-btn wf-btn-subtle" disabled={blocked||busy||!!h.restoredAt} onClick={()=>void act('restore',h.id)}>恢复此合并前原稿</button></details>)}</details>}
    </div>
  </details>
}
