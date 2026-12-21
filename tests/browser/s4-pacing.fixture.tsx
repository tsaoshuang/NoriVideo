import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ConfirmHost } from '../../src/components/ui/ConfirmHost'
import { Stage4StoryboardView } from '../../src/components/batch-workflow/stages/Stage4StoryboardView'
import { analyseBoard, applyMerge, mergeContext, restoreMerge, type MergeOptions } from '../../src/lib/batch-workflow/board-merge'
import { createInitialStageStates, DEFAULT_WORKFLOW_MODEL_CONFIG, type BatchItemDTO, type StoryboardArtifact } from '../../src/lib/batch-workflow/types'
import '../../src/styles/frameos-replica.css'
import '../../src/components/batch-workflow/batch-workflow.css'
import '../../src/components/batch-workflow/workflow-layout.css'
import '../../src/components/batch-workflow/skill-source.css'
const theme=new URLSearchParams(location.search).get('theme')??'light'
document.documentElement.dataset.noriThemePref=theme
document.documentElement.dataset.noriTheme=theme==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):theme
const options:MergeOptions={allowed:Array.from({length:45},(_,i)=>i+1),maxAssets:9,strict:false}
const board:StoryboardArtifact={aspectRatio:'9:16',videoModelKey:'fixture',supportsFirstLastFrame:false,allowedDurationRange:{min:1,max:45},totalDurationSec:33,pacingStyle:'连续对话',shots:[5,6,4,7,5,6].map((durationSec,i)=>({shotId:`s${i}`,shotIndex:i+1,sceneIndex:1,title:`原镜${i+1}`,durationSec,videoPrompt:`固定中景，甲在窗边。甲低声：“原话${i+1}。”镜尾仍在窗边。`,dialogue:`甲：“原话${i+1}。”`,referencedAssetIds:[],referencedAssetNames:[],inputMode:'text',shotType:'中景',cameraMovement:'固定',visualDescription:'窗边对话',negativeConstraints:'无字幕'}))}
function App(){
  const [item,setItem]=useState<BatchItemDTO>({id:'fixture',title:'外星人科普分镜剧本｜命不是剧本（模拟片段）',revision:1,inputPayload:{pastedScript:'同一场景连续对话'},stageStates:{...createInitialStageStates({stages:[]}),storyboard:{...createInitialStageStates({stages:[]}).storyboard,status:'waiting_review'}},stageOutputs:{storyboard:board}} as BatchItemDTO)
  return <><ConfirmHost/><main className="fos-app wf-studio mx-auto max-w-6xl p-4" style={{color:'var(--fos-text-1)',background:'var(--fos-bg-0)'}}><p>本地组件验证 · 所有生成操作禁用</p><Stage4StoryboardView item={item} artifact={item.stageOutputs.storyboard!} assetsArtifact={null} hasUpstreamScript modelConfig={{...DEFAULT_WORKFLOW_MODEL_CONFIG,videoModelKey:'fixture'}} videoCapabilities={{supportsFirstLastFrame:false,minDurationSec:1,maxDurationSec:45,durationOptions:options.allowed}} isTrialView={false} stageState={item.stageStates.storyboard} stageParams={{boardMode:'director',clipStrategy:'fill',maxShotDurationSec:45,enforceMaxShotDurationSec:true}} running={false} saving={false} canManageSkills={false}
    onRunStage={async()=>{throw Error('本地验证不执行生成')}} onUpdateModelConfig={async()=>{}} onSaveDraft={async edited=>setItem({...item,revision:(item.revision??0)+1,stageOutputs:{...item.stageOutputs,storyboard:edited}})} onApproveAndNext={async()=>false}
    pacingControl={async body=>{
      if(body.action==='preview') return {analysis:analyseBoard(item,options)}
      let storyboard=item.stageOutputs.storyboard!, history=item.stageOutputs.boardMerges??[]
      if(body.action==='apply') {storyboard=applyMerge(item,String(body.key),body.ids as string[],options);history=[{id:'merge1',createdAt:new Date().toISOString(),before:item.stageOutputs.storyboard!,after:storyboard,context:mergeContext(item),mapping:storyboard.shots.map(s=>({shotId:s.shotId,sourceIds:s.sourceShotIds??[s.shotId]}))},...history]}
      else if(body.action==='restore') {const entry=restoreMerge(item,String(body.historyId));storyboard=entry.before;history=history.map(h=>h.id===entry.id?{...h,restoredAt:new Date().toISOString()}:h)}
      setItem({...item,revision:(item.revision??0)+1,stageOutputs:{...item.stageOutputs,storyboard,boardMerges:history}})
      return {}
    }}/></main></>
}
createRoot(document.getElementById('root')!).render(<App/> )
