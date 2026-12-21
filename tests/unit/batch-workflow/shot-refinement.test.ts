import { describe, expect, it } from 'vitest'
import { changeBoard, checkedPrompt, checkRefinement, lockedShot, readRefined, refinementPath } from '@/lib/batch-workflow/shot-refinement'
import { fullRefinementPrompt, refineShots, startRefinement } from '@/lib/batch-workflow/refine-shots'
import type { BatchItemDTO, StoryboardArtifact, StoryboardShotItem } from '@/lib/batch-workflow/types'
import { executionChoices } from '@/components/batch-workflow/ExecutionBar'
import { mergeKey } from '@/lib/batch-workflow/board-merge'
import { workflowSkill } from './workflow-skill.fixture'

const files = {'SKILL.md':'S4_REFINE_V1', [refinementPath]:'second pass', 'references/extra.md':'extra proof'}
const skill = workflowSkill({stage:'storyboard',persistedPackage:true,packageOrigin:'stored',skillPackage:{files}})
const cases = [
  ['餐厅低机位跟拍下摇，镜尾仍端黑砂锅','父亲电话画外：“到家了吗？”','餐厅里贴桌沿低机位起幅，跟拍服务员，随手臂下摇。父亲电话画外：“到家了吗？”\n碗筷声里，镜尾双手仍端着黑砂锅。'],
  ['对话','甲：“好。”乙：“走吧。”','双人中景，甲：“好。”乙：“走吧。”\n门响，两人看向门外。'],
  ['情绪','','固定近景，眼里泛起泪光。\n吸气声后垂下眼睛。'],
  ['动作','','侧面全景，屈膝起跳。\n鞋底落地轻响，膝盖弯曲缓冲。'],
  ['空镜','','窗外雨丝静静斜落。\n雨声渐密，画面停在积水上。'],
  ['复杂运镜','','横移绕柱，焦点从柱面转向远山。\n风声渐强，升起越过屋檐停在山脊。'],
]
const shots = cases.map(([visualDescription,dialogue],i):StoryboardShotItem=>({shotId:`id${i}`,shotIndex:i+1,sceneIndex:1,title:visualDescription,durationSec:6,shotType:'全景',cameraMovement:'',visualDescription,dialogue,videoPrompt:visualDescription+dialogue,referencedAssetIds:[],referencedAssetNames:[],inputMode:'image',negativeConstraints:''}))
const source = {shots,videoModelKey:'test'} as StoryboardArtifact
function fixture() {
  return {stageOutputs:{storyboard:source},stageStates:{storyboard:{status:'waiting_review'}},inputPayload:{pastedScript:'剧本'}} as BatchItemDTO
}
const answer = (i:number) => ({...lockedShot(shots[i]),videoPrompt:`第${i+1}镜 0–6s\n${cases[i][2]}`})
const request = {ids:shots.map(s=>s.shotId),note:'保持原意'}
describe('S4 refinement',()=>{
  it.each(cases.map(([label],i)=>[label,i] as const))('accepts %s without template movement',(_,i)=>{
    expect(readRefined(JSON.stringify(answer(i)),shots[i],fixture())).toBe(answer(i).videoPrompt)
  })
  it('rejects changed facts, references, dialogue, time, extra output and overflow',()=>{
    for (const patch of [{durationSec:8},{visualDescription:'新剧情'},{shotId:'other'},{referencedAssetIds:['x']},{dialogue:'改'},{debug:true},
      ...['第1镜 0–6s\n无声',answer(0).videoPrompt+' @人物',answer(0).videoPrompt.replace('6s','9s'),answer(0).videoPrompt+'以下是解释'].map(videoPrompt=>({videoPrompt}))]) {
      expect(()=>readRefined(JSON.stringify({...answer(0),...patch}),shots[0],fixture())).toThrow()
    }
    expect(checkedPrompt('a'.repeat(4000))).toHaveLength(4000)
    expect(()=>checkedPrompt('a'.repeat(4000)+'规则')).toThrow()
  })
  it('keeps ordered S3 mentions in the shot and rejects replacements, additions and removals',()=>{
    const item=fixture()
    item.stageOutputs.asset_extraction={styleBible:'',lightingDirection:'',colorPalette:'',readyCount:0,totalCount:1,pendingCount:1,failedCount:0,
      items:[{id:'pot',name:'黑砂锅',aliases:[],kind:'prop',roleOrUsage:'道具',description:'黑砂锅',imagePrompt:'黑砂锅',aspectRatio:'1:1',status:'pending',versions:[],selectedVersionIndex:0}]}
    const shot={...shots[0],referencedAssetIds:['pot'],referencedAssetNames:['黑砂锅'],videoPrompt:'@黑砂锅 '+shots[0].videoPrompt}
    const read=(name:string)=>readRefined(JSON.stringify({...lockedShot(shot),videoPrompt:answer(0).videoPrompt.replace('餐厅里',name+' 餐厅里')}),shot,item)
    expect(read('@黑砂锅')).toContain('@黑砂锅')
    for (const name of ['','@茶杯','@黑砂锅 @茶杯','@黑砂锅 @黑砂锅']) expect(()=>read(name)).toThrow()
  })
  it('requires a confirmed saved arrangement for the new private pacing package',()=>{
    const item=fixture(), newer={...skill,requiresPacingReview:true}
    expect(executionChoices(newer,item,{autoRefine:true}).autoRefine).toBeUndefined()
    expect(()=>checkRefinement(item,newer,request,false)).toThrow('编排')
    item.stageOutputs.pacingReviewedKey=mergeKey(item)
    checkRefinement(item,newer,request,false)
    item.stageOutputs.storyboard={...source,shots:source.shots.map((s,i)=>i? s:{...s,title:'人工修改'})}
    expect(()=>checkRefinement(item,newer,request,false)).toThrow('编排')
  })
  it('allows independently timed dialogue lines in a merged clip without adding or dropping quotes',()=>{
    const shot={...shots[0],durationSec:33,dialogue:'甲：“好。”\n乙：“走吧。”',videoPrompt:'0–15秒 甲：“好。”\n15–33秒 乙：“走吧。”'}
    const output={...lockedShot(shot),videoPrompt:'第1镜 0–33s\n0–15秒 甲：“好。”\n15–33秒 乙：“走吧。”'}
    expect(readRefined(JSON.stringify(output),shot,fixture())).toBe(output.videoPrompt)
    expect(()=>readRefined(JSON.stringify({...output,videoPrompt:output.videoPrompt.replace('乙：','甲：')}),shot,fixture())).toThrow()
  })
  it('bounds concurrency and keeps cancelled work unclaimed',async()=>{
    const item=fixture(), batch=startRefinement('one',item,source,skill,request)
    let active=0,peak=0,count=0
    await refineShots({batch,item,skill,model:{},reuse:undefined,script:'剧本',claim:async()=>++count<=3,
      call:async(system,user)=>{
        expect(system).toContain('extra proof')
        const input=JSON.parse(user)
        expect(input.note).toBe(request.note)
        const i=input.shot.shotIndex-1
        expect(input.previous).toEqual(shots[i-1]??null)
        peak=Math.max(peak,++active)
        await new Promise(resolve=>setTimeout(resolve,5))
        active--
        return {text:i===1?'invalid':JSON.stringify(answer(i)),model:'fake'}
      },save:async e=>{Object.assign(batch.entries.find(r=>r.id===e.id)!,e)}})
    expect(peak).toBe(2)
    expect(batch.entries.map(e=>e.status)).toEqual(['ready','failed','ready','pending','pending','pending'])
    expect(()=>fullRefinementPrompt({...skill,skillPackage:undefined})).toThrow()
  })
  it('allows only failure retries, protects edits and restores one shot',()=>{
    const item=fixture(), batch=startRefinement('one',item,source,skill,request)
    batch.finished=true
    Object.assign(batch.entries[0],{status:'ready',prompt:answer(0).videoPrompt})
    batch.entries[1].status='failed'
    item.stageOutputs.refinements=[batch]
    expect(()=>checkRefinement(item,skill,{...request,retry:'one'},false)).toThrow()
    checkRefinement(item,skill,{...request,ids:['id1'],retry:'one'},false)
    const change={batch:'one',ids:['id0'],action:'apply' as const}
    item.stageOutputs.storyboard=changeBoard(item,change,skill)
    expect(item.stageOutputs.storyboard.shots[0].videoPrompt).toBe(answer(0).videoPrompt)
    expect(changeBoard(item,{...change,action:'restore'},skill)).toEqual(source)
    item.stageOutputs.storyboard.shots[0].videoPrompt='人工修改'
    expect(()=>changeBoard(item,change,skill)).toThrow()
  })
})
