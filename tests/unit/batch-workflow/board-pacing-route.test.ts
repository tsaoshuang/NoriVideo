import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { BatchItemDTO, StoryboardShotItem } from '@/lib/batch-workflow/types'
const mocks=vi.hoisted(()=>({auth:vi.fn(),get:vi.fn(),hidden:vi.fn(),write:vi.fn(),caps:vi.fn()}))
vi.mock('@/lib/prisma',()=>({prisma:{opsAuditLog:{findFirst:async()=>null}}}))
vi.mock('@/lib/api-auth',()=>({requireUserAuth:mocks.auth,isErrorResponse:(v:unknown)=>v instanceof Response}))
vi.mock('@/lib/collaboration/access',()=>({getWorkspaceActor:()=>({workspaceOwnerId:'ws',actorId:'member'}),isProjectHiddenFromActor:mocks.hidden}))
vi.mock('@/lib/batch-workflow/service',()=>({getBatchRunById:mocks.get,mapBatchItemRow:(v:unknown)=>v}))
vi.mock('@/lib/batch-workflow/item-store',()=>({updateBatchItemForUser:mocks.write}))
vi.mock('@/lib/batch-workflow/executor',()=>({resolveVideoCapabilitiesSummary:mocks.caps,syncVideoGenArtifactWithStoryboard:vi.fn()}))
import { POST } from '@/app/api/batch-workflow/runs/[runId]/items/[itemId]/pacing/route'
let item:BatchItemDTO
function call(body:Record<string,unknown>) {return POST(new NextRequest('http://localhost/api/batch-workflow/runs/run/items/item/pacing',{method:'POST',body:JSON.stringify({expectedRevision:3,...body})}),{params:Promise.resolve({runId:'run',itemId:'item'})})}
beforeEach(()=>{
  vi.clearAllMocks()
  item={id:'item',revision:3,inputPayload:{pastedScript:'甲说原话'},stageStates:{storyboard:{status:'waiting_review'},video_gen:{status:'pending'}},stageOutputs:{storyboard:{totalDurationSec:33,videoModelKey:'test',shots:[5,6,4,7,5,6].map((durationSec,i)=>({shotId:`s${i}`,shotIndex:i+1,sceneIndex:1,title:'原镜',durationSec,videoPrompt:`甲：“原话${i}。”`,referencedAssetIds:[],referencedAssetNames:[],inputMode:'text',shotType:'中景',cameraMovement:'固定',visualDescription:'动作',negativeConstraints:''} satisfies StoryboardShotItem))}}} as unknown as BatchItemDTO
  mocks.auth.mockResolvedValue({session:{user:{id:'member',role:'storyboard'}}})
  mocks.hidden.mockResolvedValue(false)
  mocks.get.mockImplementation(async()=>({id:'run',projectId:'project',items:[item],templateSnapshot:{stageParams:{storyboard:{boardMode:'director',maxShotDurationSec:45}}}}))
  mocks.caps.mockReturnValue({durationRange:{min:1,max:45,allowed:Array.from({length:45},(_,i)=>i+1)},maxImages:9})
  mocks.write.mockImplementation(async({patch})=>({...item,...patch,revision:4}))
})
describe('free pacing endpoint',()=>{
  it('lets an ordinary creator preview without any writes, then CAS applies and restores exact source',async()=>{
    const preview=await call({action:'preview'}), result=await preview.json()
    expect(preview.status).toBe(200)
    expect(result.analysis.candidates[0].shot.durationSec).toBe(33)
    expect(mocks.write).not.toHaveBeenCalled()
    const applied=await call({action:'apply',key:result.analysis.key,ids:result.analysis.candidates.map((c:{id:string})=>c.id)})
    expect(applied.status).toBe(200)
    const saved=(await applied.json()).item
    expect(saved.stageOutputs.storyboard.shots).toHaveLength(1)
    expect(saved.stageOutputs.boardMerges[0].before).toEqual(item.stageOutputs.storyboard)
    expect(mocks.write).toHaveBeenCalledWith(expect.objectContaining({workspaceOwnerId:'ws',expectedRevision:3}))
    item={...saved,revision:3}
    const next=await (await call({action:'preview'})).json()
    const restored=await call({action:'restore',key:next.analysis.key,historyId:item.stageOutputs.boardMerges![0].id})
    expect(restored.status).toBe(200)
    expect((await restored.json()).item.stageOutputs.storyboard.shots).toHaveLength(6)
  })
  it('rejects hidden projects, foreign workspaces, stale revisions, in-flight work and injected options',async()=>{
    mocks.hidden.mockResolvedValue(true)
    expect((await call({action:'preview'})).status).toBe(403)
    mocks.hidden.mockResolvedValue(false);mocks.get.mockResolvedValueOnce(null)
    expect((await call({action:'preview'})).status).toBe(404)
    expect((await call({action:'preview',expectedRevision:2})).status).toBe(400)
    item.stageStates.video_gen.status='running'
    expect((await call({action:'preview'})).status).toBe(400)
    item.stageStates.video_gen.status='pending'
    expect((await call({action:'preview',allowed:[33],maxAssets:999})).status).toBe(400)
    expect(mocks.write).not.toHaveBeenCalled()
  })
})
