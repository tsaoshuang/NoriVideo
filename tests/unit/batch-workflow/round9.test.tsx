// @vitest-environment happy-dom
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {expect,it,vi} from 'vitest'
import {PackageStageControl} from '@/components/batch-workflow/PackageStageControl'
import {continuityWarnings} from '@/lib/batch-workflow/rewrite-continuity'
import {assertStoryboardCoverage} from '@/lib/batch-workflow/quality'
import {confirmAction} from '@/lib/ui/feedback'
vi.mock('@/lib/ui/feedback',()=>({confirmAction:vi.fn()}))

it.each([1,2])('offers only the matching recovery action for %i of 2 segments',async count=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  const skill={id:'mini',stage:'storyboard',packageOrigin:'stored',version:1,persistedPackage:true,skillPackage:{files:{'SKILL.md':'Direct scenes.'}}}
  const report={skillId:'mini',version:1,issues:[],events:[],preloaded:['SKILL.md'],turns:[{action:'batch-workflow.storyboard.chunk_2',text:'result'}],requests:3,segmentPlanKey:'key',segmentCount:2,segments:[{index:2},{index:1}].slice(0,count),failure:'stopped'}
  const item={stageStates:{storyboard:{status:'failed'}},stageOutputs:{packageReports:{storyboard:report}}}
  const host=document.createElement('div'),root=createRoot(host),onRun=vi.fn()
  try {
    await act(async()=>root.render(<PackageStageControl skill={skill as any} manual item={item as any} onRun={onRun}/>))
    await act(async()=>host.querySelector('button')!.click())
    const dialog=document.querySelector('[aria-label="安装包执行"]')!
    expect(dialog.textContent).toContain(count===2?'全部分段已保存':'待补第 1 段')
    const button=Array.from(dialog.querySelectorAll('button')).find(b=>b.textContent?.includes(count===2?'免费重新合并':'从失败处继续'))!
    vi.mocked(confirmAction).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await act(async()=>button.click());expect(onRun).not.toHaveBeenCalled()
    await act(async()=>button.click());expect(onRun.mock.calls[0][0].packageAgentV2).toMatchObject(count===2?{assembleOnly:true,resume:true,limit:3}:{resume:true,limit:16})
  } finally {await act(async()=>root.unmount());vi.unstubAllGlobals()}
})

it('requires explicit first and middle scene coverage in checkpoint mode and accepts merged ranges',()=>{
  const check=(shots:any[], expected = [1,2,3,4])=>assertStoryboardCoverage({shots,expectedUnitIndices:expected,requireExplicitCoverage:true})
  expect(()=>check([{sceneIndex:2,sceneEndIndex:4}])).toThrow('未覆盖第 1 场')
  expect(()=>check([{sceneIndex:1},{sceneIndex:5}], [1,2,3,4,5])).toThrow('未覆盖第 2、3、4 场')
  expect(()=>check([{sceneIndex:1},{sceneIndex:4}])).not.toThrow()
  expect(()=>check([{sceneIndex:1,sceneEndIndex:4,durationSec:12}])).not.toThrow()
})

it('uses explicit outline order and character cues without assuming a particular script',()=>{
  const scenes=['林乐跑出车站','赵梅把地图往身后藏','赵梅怀里地图滑落','林乐冲进候车厅','两人拥抱'].map((visualAction,i)=>({sceneIndex:i+1,visualAction,durationSec:95,beat:'候车',dialogue:i===0?'林乐：等我回来。':i===2?'赵梅：点击购买。':''})) as any
  const hints=continuityWarnings(scenes,'',{conflictArc:{ctaOrEnding:'和解后再引导购买'}})
  expect(hints.map(w=>w.scenes)).toEqual(expect.arrayContaining([[3,5],[1,4],[2,3]]))
  expect(continuityWarnings(scenes).some(w=>w.message.includes('总纲'))).toBe(false)
})
