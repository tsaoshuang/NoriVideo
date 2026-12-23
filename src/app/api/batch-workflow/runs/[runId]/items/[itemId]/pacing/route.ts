import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { getWorkspaceActor, isProjectHiddenFromActor } from '@/lib/collaboration/access'
import { getBatchRunById, mapBatchItemRow } from '@/lib/batch-workflow/service'
import { resolveVideoCapabilitiesSummary, syncVideoGenArtifactWithStoryboard } from '@/lib/batch-workflow/executor'
import { updateBatchItemForUser } from '@/lib/batch-workflow/item-store'
import { analyseBoard, applyMerge, assertMergeIdle, mergeContext, mergeKey, restoreMerge, type BoardMerge } from '@/lib/batch-workflow/board-merge'
import { modeFor } from '@/lib/batch-workflow/board-source'
import { workflowJson } from '@/lib/batch-workflow/workflow-response'

// Pure analysis and explicit CAS edits only. This endpoint never queues generation or calls a model.
export const POST=apiHandler(async(request:NextRequest,context:{params:Promise<{runId:string;itemId:string}>})=>{
  const auth=await requireUserAuth()
  if(isErrorResponse(auth)) return auth
  const actor=getWorkspaceActor(auth.session), {runId,itemId}=await context.params
  const run=await getBatchRunById({workspaceOwnerId:actor.workspaceOwnerId,runId,includeItems:true})
  if(!run) throw new ApiError('NOT_FOUND')
  if(await isProjectHiddenFromActor(actor,run.projectId)) throw new ApiError('FORBIDDEN')
  const item=run.items?.find(i=>i.id===itemId)
  if(!item?.stageOutputs.storyboard) throw new ApiError('NOT_FOUND')
  const body=await request.json().catch(()=>null)
  if(!body || typeof body!=='object' || Array.isArray(body) || !['preview','apply','restore','keep'].includes(body.action) ||
    Object.keys(body).some(k=>!['action','expectedRevision','key','ids','historyId'].includes(k)) ||
    !Number.isInteger(body.expectedRevision) || body.expectedRevision!==(item.revision??0)) throw new ApiError('INVALID_PARAMS',{message:'分镜版本已变化，请刷新后重新分析。'})
  const board=item.stageOutputs.storyboard, p=run.templateSnapshot.stageParams?.storyboard??{}
  const caps=resolveVideoCapabilitiesSummary(board.videoModelKey, {
    userId: actor.actorId,
    actorId: actor.actorId,
    workspaceOwnerId: actor.workspaceOwnerId,
  })
  const ceiling=p.enforceMaxShotDurationSec!==false && p.maxShotDurationSec ? p.maxShotDurationSec : board.allowedDurationRange?.max??caps.durationRange.max
  const options={allowed:caps.durationRange.allowed.filter(d=>d<=ceiling),maxAssets:caps.maxImages,maxAudios:caps.maxAudios,strict:modeFor(item,p.boardMode)==='strict'}
  try {
    assertMergeIdle(item)
    if(body.action==='preview') return workflowJson(auth.session,{analysis:analyseBoard(item,options)})
    if(typeof body.key!=='string' || body.key!==mergeKey(item)) throw Error('预览已失效，请重新分析。')
    const stageOutputs={...item.stageOutputs}, history=stageOutputs.boardMerges??[]
    if(body.action==='apply') {
      if(!Array.isArray(body.ids) || body.ids.some((id:unknown)=>typeof id!=='string')) throw Error('请选择有效候选。')
      const after=applyMerge(item,body.key,body.ids,options)
      const entry:BoardMerge={id:randomUUID(),createdAt:new Date().toISOString(),before:board,after,context:mergeContext(item),
        mapping:after.shots.map(s=>({shotId:s.shotId,sourceIds:s.sourceShotIds??[s.shotId]})),video:stageOutputs.video_gen}
      stageOutputs.storyboard=after
      stageOutputs.boardMerges=[entry,...history]
    } else if(body.action==='restore') {
      if(typeof body.historyId!=='string') throw Error('请选择有效历史。')
      const entry=restoreMerge(item,body.historyId)
      stageOutputs.storyboard=entry.before
      stageOutputs.boardMerges=history.map(h=>h.id===entry.id?{...h,restoredAt:new Date().toISOString()}:h)
      // Never roll back later takes. S5 content and all historical media stay available.
    }
    stageOutputs.pacingReviewedKey=mergeKey({...item,stageOutputs})
    if(body.action!=='keep' && stageOutputs.video_gen) stageOutputs.video_gen=syncVideoGenArtifactWithStoryboard({existingVideoGen:stageOutputs.video_gen,storyboard:stageOutputs.storyboard!,previousStoryboard:board})
    const stageStates=body.action==='keep'?item.stageStates:{...item.stageStates,video_gen:{...item.stageStates.video_gen,stale:true,staleReason:'分镜编排已更新，所有原视频与历史保留，请核对后手动生成。'}}
    const updated=mapBatchItemRow(await updateBatchItemForUser({itemId,workspaceOwnerId:actor.workspaceOwnerId,expectedRevision:body.expectedRevision,patch:{stageOutputs,stageStates}}))
    return workflowJson(auth.session,{item:updated,run:{...run,items:run.items?.map(i=>i.id===updated.id?updated:i)}})
  } catch(e) {
    if(e instanceof ApiError) throw e
    throw new ApiError('INVALID_PARAMS',{message:e instanceof Error?e.message:'时长分析失败，请刷新核对。'})
  }
})
