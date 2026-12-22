import type { BatchItemDTO, StoryboardArtifact, StoryboardShotItem, VideoGenArtifact } from './types'
import { activeRewrite, assetIdentities, identity, scriptIdentity, stageConflict } from './stage-integrity'
import { clipPlan } from './board-pacing'

export type MergeOptions = { allowed: number[]; maxAssets: number; maxAudios?: number; strict: boolean }
export type MergeCandidate = { id: string; sourceIds: string[]; shot: StoryboardShotItem }
export type BoardMerge = {
  id: string; createdAt: string; before: StoryboardArtifact; after: StoryboardArtifact
  context: string; mapping: { shotId: string; sourceIds: string[] }[]; restoredAt?: string
  video?: VideoGenArtifact
}
export function mergeContext(item: BatchItemDTO) { return identity([scriptIdentity(item),assetIdentities(item),item.stageOutputs.asset_extraction?.items.map(a=>[a.id,a.materialId,a.storageKey,a.voiceMaterialId,a.selectedVersionIndex])]) }
export function mergeKey(item: BatchItemDTO) { return identity([mergeContext(item),item.stageOutputs.storyboard]) }
export function assertMergeIdle(item: BatchItemDTO) {
  const conflict=stageConflict(item,'storyboard')
  if(conflict) throw Error(conflict)
  if (!item.stageOutputs.storyboard || item.stageStates.storyboard.stale || item.stageStates.storyboard.status !== 'waiting_review' ||
    Object.values(item.stageStates).some(s=>s.status==='running') || item.stageOutputs.video_gen?.shots.some(s=>s.takes.some(t=>t.status==='queued'||t.status==='processing')) ||
    item.stageOutputs.asset_extraction?.items.some(a=>a.versions?.some(v=>v.status==='queued'||v.status==='processing')))
    throw Error('请先完成当前任务，并核对待审核分镜版本。')
}
function sceneKey(item: BatchItemDTO, index: number) {
  const rewrite=activeRewrite(item)
  if (rewrite) return rewrite.scenes.find(s=>s.sceneIndex===index)?.location?.trim() || `unknown:${index}`
  const beat=item.stageOutputs.script_analysis?.beats.find(s=>s.beatIndex===index)
  return beat?.sceneHeading?.trim() || `unknown:${index}`
}
function sameScene(item: BatchItemDTO, shots: StoryboardShotItem[]) {
  const indices=shots.flatMap(s=>Array.from({length:Math.max(1,(s.sceneEndIndex??s.sceneIndex)-s.sceneIndex+1)},(_,i)=>s.sceneIndex+i))
  if (indices.some(n=>!Number.isInteger(n)||n<1) || indices.some((n,i)=>i>0 && (n<indices[i-1] || n>indices[i-1]+1))) return false
  return new Set(indices.map(i=>sceneKey(item,i))).size===1
}
function combined(item: BatchItemDTO, group: StoryboardShotItem[], options: MergeOptions): MergeCandidate | undefined {
  const seconds=group.reduce((n,s)=>n+s.durationSec,0)
  if(group.length<2 || !options.allowed.includes(seconds) || !sameScene(item,group) || new Set(group.map(s=>s.inputMode)).size!==1) return
  // First/last-frame input cannot represent a union of many independent frame pairs.
  if(group.some(s=>s.inputMode==='firstlastframe' || /闪回|翌日|次日|多年后|时间跳跃|转场至/.test(`${s.title}\n${s.visualDescription}`))) return
  const assets=item.stageOutputs.asset_extraction?.items??[]
  const ids=[...new Set(group.flatMap(s=>s.referencedAssetIds))]
  if(ids.length+(item.inputPayload.referenceMaterialIds?.length??0)>options.maxAssets || ids.some(id=>!assets.some(a=>a.id===id))) return
  const voices=new Set(assets.filter(a=>ids.includes(a.id)&&a.kind==='character'&&a.voiceMaterialId).map(a=>a.voiceMaterialId))
  if(options.maxAudios!==undefined && voices.size>options.maxAudios) return
  let elapsed=0
  const prompt=group.map(s=>{
    const start=elapsed; elapsed+=s.durationSec
    // The source is copied byte-for-byte. Local timecodes remain explicitly scoped to each subclip.
    return `【${start}–${elapsed}秒 · 原第${s.shotIndex}镜，以下时间码以本子片段起点为零】\n${s.videoPrompt}`
  }).join('\n\n')
  if(prompt.length>4000) return
  const sourceIds=group.map(s=>s.shotId), id=identity([sourceIds,group])
  const shot:StoryboardShotItem={...group[0],shotId:`merge-${id}`,title:group.map(s=>s.title).join(' / '),durationSec:seconds,
    sceneEndIndex:group.at(-1)!.sceneEndIndex??group.at(-1)!.sceneIndex,
    shotType:'多镜头连续时间轴',cameraMovement:group.map(s=>s.cameraMovement).join('\n'),
    visualDescription:group.map(s=>s.visualDescription).join('\n'),videoPrompt:prompt,
    dialogue:group.map(s=>s.dialogue??'').join('\n'),onscreenText:group.map(s=>s.onscreenText??'').join('\n'),
    firstFramePrompt:group.map(s=>s.firstFramePrompt??'').join('\n'),
    negativeConstraints:group.map(s=>s.negativeConstraints).join('\n'),referencedAssetIds:ids,
    referencedAssetNames:[...new Set(group.flatMap(s=>s.referencedAssetNames))],sourceShotIds:sourceIds}
  return {id,sourceIds,shot}
}
export function analyseBoard(item: BatchItemDTO, options: MergeOptions) {
  const shots=item.stageOutputs.storyboard?.shots??[]
  const allowed=[...new Set(options.allowed.filter(n=>Number.isFinite(n)&&n>0))].sort((a,b)=>a-b)
  const preferred=clipPlan({clipStrategy:'fill'},allowed,0).preferred
  const floor=preferred[0]??Infinity, candidates:MergeCandidate[]=[]
  if(!options.strict && allowed.length) {
    // Global ordered grouping. Never round a sum to a supported duration or overlap candidates.
    for(let i=0;i<shots.length;) {
      if(shots[i].durationSec>=floor) {i++;continue}
      let best:MergeCandidate|undefined, end=i
      for(let j=i+1;j<shots.length;j++) {
        if(shots.slice(i,j+1).reduce((n,s)=>n+s.durationSec,0)>allowed.at(-1)!) break
        const next=combined(item,shots.slice(i,j+1),{...options,allowed})
        if(next) {best=next;end=j}
      }
      if(best) {candidates.push(best);i=end+1}else i++
    }
  }
  return {key:mergeKey(item),allowed,preferred,totalSec:shots.reduce((n,s)=>n+s.durationSec,0),count:shots.length,
    shortCount:shots.filter(s=>s.durationSec<floor).length,shortRatio:shots.length?shots.filter(s=>s.durationSec<floor).length/shots.length:0,candidates}
}
export function applyMerge(item: BatchItemDTO, key: string, selected: string[], options: MergeOptions): StoryboardArtifact {
  assertMergeIdle(item)
  if(key!==mergeKey(item) || !Array.isArray(selected) || !selected.length || new Set(selected).size!==selected.length) throw Error('预览已失效，请重新分析当前已保存分镜。')
  const analysis=analyseBoard(item,options), candidates=analysis.candidates.filter(c=>selected.includes(c.id))
  if(candidates.length!==selected.length) throw Error('合并候选已失效，请重新分析。')
  const current=item.stageOutputs.storyboard!, consumed=new Set(candidates.flatMap(c=>c.sourceIds))
  const shots=current.shots.flatMap(s=>{
    const match=candidates.find(c=>c.sourceIds[0]===s.shotId)
    return match?[match.shot]:consumed.has(s.shotId)?[]:[s]
  }).map((s,i)=>({...s,shotIndex:i+1}))
  const totalDurationSec=shots.reduce((n,s)=>n+s.durationSec,0)
  if(totalDurationSec!==analysis.totalSec) throw Error('合并总时长不守恒，未应用。')
  return {...current,shots,totalDurationSec,qc:undefined}
}
export function restoreMerge(item: BatchItemDTO, id: string) {
  assertMergeIdle(item)
  const history=item.stageOutputs.boardMerges??[], entry=history.find(h=>h.id===id)
  if(!entry || entry.restoredAt || mergeContext(item)!==entry.context || identity(item.stageOutputs.storyboard)!==identity(entry.after)) throw Error('当前分镜或上游已更改，请先核对历史，未覆盖人工编辑。')
  return entry
}
