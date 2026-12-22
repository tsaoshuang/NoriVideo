import { describe, expect, it } from 'vitest'
import { analyseBoard, applyMerge, mergeKey } from '@/lib/batch-workflow/board-merge'
import type { BatchItemDTO, StoryboardShotItem } from '@/lib/batch-workflow/types'
function fixture(durations = [5,6,4,7,5,6]) {
  return {inputPayload:{pastedScript:'甲乙对话'},stageStates:{storyboard:{status:'waiting_review'}},stageOutputs:{storyboard:{videoModelKey:'test',shots:durations.map((durationSec,i)=>({shotId:`s${i}`,shotIndex:i+1,sceneIndex:1,title:`镜${i+1}`,durationSec,videoPrompt:`甲：“原话${i}。” @甲`,dialogue:`甲：“原话${i}。”`,visualDescription:`动作${i}`,referencedAssetIds:['a'],referencedAssetNames:['甲'],inputMode:'image',negativeConstraints:'无字幕',shotType:'中景',cameraMovement:'固定'} satisfies StoryboardShotItem)),totalDurationSec:durations.reduce((a,b)=>a+b,0)},asset_extraction:{items:[{id:'a',name:'甲',kind:'character'}]}}} as BatchItemDTO
}
const options={allowed:Array.from({length:45},(_,i)=>i+1),maxAssets:9,strict:false}
describe('free S4 duration analysis and merge',()=>{
  it('proposes a 33 second multi-cut without changing dialogue, references or source',()=>{
    const item=fixture(), before=structuredClone(item), result=analyseBoard(item,options)
    expect(result.shortRatio).toBe(1)
    expect(result.candidates).toHaveLength(1)
    const c=result.candidates[0]
    expect(c.shot.durationSec).toBe(33)
    expect(c.shot.videoPrompt).toContain('27–33秒')
    expect(c.sourceIds).toEqual(['s0','s1','s2','s3','s4','s5'])
    for(const shot of item.stageOutputs.storyboard!.shots) expect(c.shot.videoPrompt).toContain(shot.videoPrompt)
    expect(item).toEqual(before)
    const merged=applyMerge(item,result.key,[c.id],options)
    expect(merged.shots).toHaveLength(1)
    expect(merged.totalDurationSec).toBe(33)
    expect(merged.shots[0].dialogue).toBe(before.stageOutputs.storyboard!.shots.map(s=>s.dialogue).join('\n'))
  })
  it('respects discrete durations, scene breaks, strict mode and asset limits',()=>{
    const item=fixture()
    expect(analyseBoard(item,{...options,allowed:[4,6,10,15,30,45]}).candidates.some(c=>c.shot.durationSec===33)).toBe(false)
    expect(analyseBoard(item,{...options,strict:true}).candidates).toHaveLength(0)
    item.stageOutputs.storyboard!.shots[3].sceneIndex=2
    expect(analyseBoard(item,options).candidates.every(c=>!c.sourceIds.includes('s2') || !c.sourceIds.includes('s3'))).toBe(true)
    item.stageOutputs.storyboard!.shots[1].referencedAssetIds=['b']
    expect(analyseBoard(item,{...options,maxAssets:1}).candidates.every(c=>!c.sourceIds.includes('s1'))).toBe(true)
  })
  it('rejects stale previews and any stage or media in flight',()=>{
    const item=fixture(), result=analyseBoard(item,options), ids=result.candidates.map(c=>c.id)
    item.stageOutputs.storyboard!.shots[0].title='人工编辑'
    expect(mergeKey(item)).not.toBe(result.key)
    expect(()=>applyMerge(item,result.key,ids,options)).toThrow()
    const fresh=fixture(), key=mergeKey(fresh)
    fresh.stageStates.storyboard.status='running'
    expect(()=>applyMerge(fresh,key,ids,options)).toThrow()
  })
  it('does not silently truncate long prompts or guess unknown scene continuity',()=>{
    const item=fixture()
    item.stageOutputs.storyboard!.shots[0].videoPrompt='长'.repeat(4000)
    expect(analyseBoard(item,options).candidates.every(c=>!c.sourceIds.includes('s0'))).toBe(true)
    item.stageOutputs.storyboard!.shots.forEach((s,i)=>{s.sceneIndex=i+1})
    expect(analyseBoard(item,options).candidates).toHaveLength(0)
  })
})
