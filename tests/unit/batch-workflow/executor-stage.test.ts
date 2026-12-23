import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  items: [] as any[], runs: [] as any[], tasks: [] as any[],
}))
const prismaMock = vi.hoisted(() => ({
  batchRun: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  batchItem: { findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  task: { findUnique: vi.fn(), findMany: vi.fn() },
  user: { findMany: vi.fn() },
  frameosMaterial: { findFirst: vi.fn(), findMany: vi.fn() },
  frameosToolboxAsset: { findMany: vi.fn() },
}))
const serviceMock = vi.hoisted(() => ({ resolveWorkflowSkill: vi.fn() }))
const llmMock = vi.hoisted(() => ({ runModelGatewayTextCompletion: vi.fn() }))
const submitMock = vi.hoisted(() => ({ submitTask: vi.fn() }))
const videoMock = vi.hoisted(() => ({ understandStorageVideoWithSkill: vi.fn() }))
const geminiVideoMock = vi.hoisted(() => ({ understandStorageVideoWithGemini: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/batch-workflow/service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/batch-workflow/service')>()
  return { ...actual, resolveWorkflowSkill: serviceMock.resolveWorkflowSkill }
})
vi.mock('@/lib/model-gateway/llm', () => llmMock)
vi.mock('@/lib/billing/service', () => ({
  withTextBilling: async (_u: string, _m: string, _in: number, _out: number, _r: unknown, fn: () => Promise<unknown>) => await fn(),
}))
vi.mock('@/lib/task/submitter', () => submitMock)
vi.mock('@/lib/volcengine/video-understanding', () => videoMock)
vi.mock('@/lib/providers/openlux/video-understanding', () => geminiVideoMock)
vi.mock('@/lib/storage', () => ({
  downloadObjectToFile: vi.fn(async () => {
    throw Object.assign(new Error('ENOENT: mocked storage object absent'), { code: 'ENOENT' })
  }),
  extractStorageKey: (input: string | null | undefined) => input || null,
  getObjectBuffer: vi.fn(async () => null),
}))
vi.mock('@/lib/platform-services/config', () => ({ getPlatformServiceConfigResponse: () => ({ models: [], defaults: {} }) }))
vi.mock('@/lib/platform-services/model-selection', () => ({
  resolveModelKeyForViewer: (_c: unknown, key: string) => ({ allowed: true, modelKey: key, runtimeModelKey: key }),
  listSelectableModelsForViewer: () => [{ modelKey: 'fallback', runtimeModelKey: 'fallback' }],
}))
vi.mock('@/lib/api-config', () => ({ resolveModelSelection: vi.fn(async (_u: string, key: string) => ({ modelKey: key })) }))
vi.mock('@/lib/llm-client', () => ({ getCompletionContent: (value: any) => value?.content ?? '' }))
vi.mock('@/lib/model-capabilities/lookup', () => ({
  getCapabilityOptionFields: () => ({ duration: [4, 5, 6, 7, 8, 9, 10, 11, 12, 15], resolution: ['480p', '720p', '1080p'] }),
  resolveBuiltinCapabilitiesByModelKey: () => ({}),
}))

import { advanceBatchRun, reviewBatchItemStage, runBatchItemStage, selectShotTake, syncBatchItemTaskStatuses } from '@/lib/batch-workflow/executor'
import { reviewKey } from '@/lib/batch-workflow/rewrite-review'
import { WORKFLOW_STAGES, type StoryboardStageParams, type WorkflowStage } from '@/lib/batch-workflow/types'
import type { RefinementChange } from '@/lib/batch-workflow/shot-refinement'

function itemRow(index = 0, overrides: Record<string, unknown> = {}) {
  return {
    id: `item-${index}`, batchRunId: 'run-1', revision: 0, executionKey: null, index,
    title: `Item ${index}`, inputPayload: {}, currentStage: 'script_rewrite', status: 'queued',
    stageStates: Object.fromEntries(WORKFLOW_STAGES.map((stage) => [stage, { status: 'pending', skillSlug: '' }])),
    stageOutputs: { script_analysis: { fullScriptText: '原始文本', beats: [] } },
    errorMessage: null, createdAt: new Date('2026-11-28T00:00:00.000Z'), updatedAt: new Date('2026-11-28T00:00:00.000Z'),
    ...overrides,
  }
}
function runRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'run-1', userId: 'ws-1', createdById: 'ws-1', workId: null, projectId: 'proj-1', templateId: 'tpl-1',
    templateSnapshot: { id: 'tpl-1', name: 'Template', slug: 'tpl', stages: WORKFLOW_STAGES.map((stage) => ({
      stage, label: stage, skillSlug: '', gateMode: 'manual_review', enabled: true,
    })) }, title: 'Run', track: 'short_drama_commerce', runMode: 'gated', status: 'running',
    totalItems: 0, completedItems: 0, failedItems: 0,
    createdAt: new Date('2026-11-28T00:00:00.000Z'), updatedAt: new Date('2026-11-28T00:00:00.000Z'),
    items: db.items, ...overrides,
  }
}
function scene(text = 'correct') {
  return { sceneIndex: 1, location: '店', beat: '开场', visualAction: text, dialogue: text, durationSec: 5 }
}
function skill(stage: WorkflowStage = 'script_rewrite', qcRules: Record<string, unknown> | null = null) {
  return { id: 'skill-1', slug: 'skill', name: 'Skill', version: 3, stage, track: 'short_drama_commerce',
    systemPrompt: 'prompt', fewShotExamples: [], modelPreferences: { llmModelKey: 'model-1' }, qcRules }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(Math, 'random').mockReturnValue(0)
  db.items = [itemRow()]
  db.runs = [runRow()]
  db.tasks = []
  prismaMock.batchRun.findFirst.mockImplementation(async () => runRow())
  prismaMock.batchRun.findUnique.mockImplementation(async () => runRow())
  prismaMock.batchRun.update.mockImplementation(async ({ data }: any) => runRow(data))
  prismaMock.batchItem.findFirst.mockImplementation(async ({ where }: any) => db.items.find((row) => row.id === where.id) ?? null)
  prismaMock.batchItem.findUnique.mockImplementation(async ({ where }: any) => db.items.find((row) => row.id === where.id) ?? null)
  prismaMock.batchItem.updateMany.mockImplementation(async ({ where, data }: any) => {
    const row = db.items.find((entry) => entry.id === where.id && (entry.revision ?? 0) === where.revision)
    if (!row) return { count: 0 }
    const { revision: _revision, ...patch } = data
    Object.assign(row, patch, { revision: (row.revision ?? 0) + 1, updatedAt: new Date() })
    return { count: 1 }
  })
  prismaMock.task.findUnique.mockImplementation(async ({ where }: any) => db.tasks.find((task) => task.id === where.id) ?? null)
  prismaMock.task.findMany.mockImplementation(async () => db.tasks)
  prismaMock.user.findMany.mockResolvedValue([])
  prismaMock.frameosMaterial.findFirst.mockResolvedValue({ id: 'mat-1', storageKey: 'video.mp4' })
  prismaMock.frameosMaterial.findMany.mockResolvedValue([])
  prismaMock.frameosToolboxAsset.findMany.mockResolvedValue([])
  serviceMock.resolveWorkflowSkill.mockImplementation(async ({ stage }: any) => skill(stage))
  submitMock.submitTask.mockImplementation(async ({ targetId, payload }: any) => {
    const task = { id: `task-${db.tasks.length + 1}`, status: 'queued', targetId, payload }
    db.tasks.push(task)
    return { taskId: task.id }
  })
  llmMock.runModelGatewayTextCompletion.mockImplementation(async () => ({
    content: JSON.stringify({ scenes: [scene()] }),
  }))
})

describe('workflow execution queue and recovery', () => {
  function runningItemForRace() {
    db.items = [itemRow(0, { executionKey: 'exec', status: 'running', stageStates: { script_rewrite: { status: 'running', taskIds: ['task-1'], startedAt: new Date().toISOString() } } })]
    db.tasks = [{ id: 'task-1', status: 'processing' }]
  }
  function runWorkerForRace() {
    return runBatchItemStage({ workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_rewrite', executionKey: 'exec', taskId: 'task-1' })
  }

  it.each(['storyboard','script_rewrite'] as const)('keeps %s alive while its worker is processing and expires a stopped heartbeat', async stage=>{
    db.items=[itemRow(0,{currentStage:stage,status:'running',executionKey:'exec',stageStates:{[stage]:{status:'running',taskIds:['job'],executionKey:'exec',startedAt:new Date(Date.now()-24*60000).toISOString()}}})]
    db.tasks=[{id:'job',status:'processing',heartbeatAt:new Date()}]
    const sync=()=>syncBatchItemTaskStatuses({workspaceOwnerId:'ws-1',batchRunId:'run-1'})
    await sync()
    expect(db.items[0].executionKey).toBe('exec')
    db.tasks[0].heartbeatAt=new Date(Date.now()-11*60000)
    await sync()
    expect(db.items[0].status).toBe('failed')
  })

  it('sends legacy DeepSeek S4 reference text and downstream constraints without attaching tools', async () => {
    const { compileSkillSystemPromptForLlm, resolveSkillPackage } = await import('@/lib/batch-workflow/skill-package')
    const { callWorkflowLlmJson } = await import('@/lib/batch-workflow/executor')
    const base = { ...skill('storyboard'), description: '', outputSchema: null,
      systemPrompt: '镜头规则\n-> 详见 `references/guide.md`\n## Skill 目录与按需工具导航\nread_skill_file' }
    const pkg = resolveSkillPackage(base as any)
    pkg.files['references/guide.md'] = '逐段核对原文'
    const board = { ...base, skillPackage: pkg } as any
    const systemPrompt = compileSkillSystemPromptForLlm(board, { mode: 'progressive_tools' }) + '\n\n---\n\n保持场次和总时长'
    llmMock.runModelGatewayTextCompletion.mockResolvedValueOnce({ content: '{"shots":[{"text":"<tool_call>"}]}' })
    const result = await callWorkflowLlmJson({ workspaceOwnerId: 'ws-1', actorId: 'ws-1', projectId: 'proj-1',
      action: 'batch-workflow.storyboard.chunk_7', modelKey: 'openlux::deepseek-v4.1-flash', skill: board,
      systemPrompt, userPrompt: '生成分镜', boardRequest: { stopped: false } })
    const request = llmMock.runModelGatewayTextCompletion.mock.calls[0][0]
    expect(request.messages[0].content).toContain('逐段核对原文')
    expect(request.messages[0].content).toContain('保持场次和总时长')
    expect(request.messages[0].content).not.toContain('read_skill_file')
    expect(request.options.tools).toBeUndefined()
    expect(request.options.maxRetries).toBe(0)
    expect(result.json.shots).toEqual([{ text: '<tool_call>' }])
  })

  it.each(['tool', 'empty', 'changed', 'asset', 'billing'] as const)('legacy S4 limits retries and revalidates partial results (%s)', async mode => {
    const scenes = Array.from({ length: 20 }, (_, i) => ({
      ...scene('人物走向小桌'), sceneIndex: i + 1, location: `room ${Math.floor(i / 4)}`, durationSec: 12,
    }))
    const previous = { shots: [{ shotId: 'old', videoPrompt: '已审核的旧版' }] }
    db.items = [itemRow(0, {
      currentStage: 'storyboard',
      stageStates: { storyboard: { status: 'pending' }, script_rewrite: { status: 'approved' }, asset_extraction: { status: 'approved' } },
      stageOutputs: { storyboard: previous, script_rewrite: { title: '测试', scenes, fullScriptText: '测试', estimatedDurationSec: 240 }, asset_extraction: { items: [] } },
    })]
    const args = { workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'storyboard' as const, skillIdOverride: 'skill-1' }
    const calls: number[] = []
    let retry = false
    const { InsufficientBalanceError } = await import('@/lib/billing/errors')
    llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
      const text = messages.at(-1).content
      const units = JSON.parse(text.split('\n').find((l: string) => l.startsWith('[{"sceneIndex"')))
      const start = units[0].sceneIndex
      calls.push(start)
      if (!retry && start === 1 && mode === 'billing') throw new InsufficientBalanceError(1, 0)
      if (!retry && start === 1) return { content: mode === 'empty' ? '' : '<｜DSML｜ calls>\n<｜DSML｜ invoke name="read_skill_file">' }
      return { content: JSON.stringify({ shots: units.map(({ sceneIndex: n }: { sceneIndex: number }) => ({
        shotId: `s${n}`, shotIndex: n, sceneIndex: n, durationSec: 12, videoPrompt: `人物走向小桌，镜尾实拍交接点${n}。`, referencedAssetIds: [],
      })) }) }
    })
    async function run() {
      await runBatchItemStage(args)
      const { id, payload } = db.tasks.at(-1)
      return runBatchItemStage({ ...args, taskId: id, executionKey: payload.executionKey, stageParamsOverride: payload.stageParamsOverride })
    }
    const failed = await run()
    expect(failed.outcome).toBe('failed')
    expect(calls.filter(start => start === 1)).toHaveLength(mode === 'billing' ? 1 : 2)
    expect(failed.item.stageOutputs.storyboard).toEqual(previous)
    expect(failed.item.errorMessage).toContain('已暂存')
    expect(failed.item.stageOutputs.legacyBoardCheckpoint?.segments.length).toBeGreaterThan(0)
    if (mode === 'tool') {
      expect(failed.item.errorMessage).toContain('工具指令')
      expect(llmMock.runModelGatewayTextCompletion.mock.calls.some(([req]) => req.messages.at(-1).content.includes('禁止输出工具调用'))).toBe(true)
    }
    if (mode === 'changed') db.items[0].stageOutputs.script_rewrite.scenes[0].dialogue = '新台词'
    if (mode === 'asset') db.items[0].stageOutputs.asset_extraction.styleBible = '新画风'
    retry = true
    calls.length = 0
    const done = await run()
    expect(done.item.errorMessage).toBeFalsy()
    expect(done.item.stageOutputs.storyboard?.shots).toHaveLength(20)
    expect(done.item.stageOutputs.legacyBoardCheckpoint).toBeUndefined()
    if (mode === 'changed' || mode === 'asset') expect(calls.length).toBeGreaterThan(1)
    else expect(calls).toEqual([1])
  })

  it('keeps ambiguous, same-location and continuous speech boundaries serial', async()=>{
    const { separateBoardScenes } = await import('@/lib/batch-workflow/executor')
    const beat = (sceneHeading:string, extra={}) => ({payload:{sceneHeading,...extra}} as any)
    const left = beat('场景1：客厅｜甲')
    expect(separateBoardScenes(left,beat('场景2：车站｜乙'))).toBe(true)
    for (const next of [beat('场景2：客厅｜乙'),beat(''),beat('接上场'),beat('车站',{cuts:[{}]}),
      beat('车站',{dialogueLines:[{span:'continues_from_prev'}]})]) expect(separateBoardScenes(left,next)).toBe(false)
  })

  it.each([false,true])('checkpoints out-of-order S4 batches and resumes only the missing first batch (planned: %s)',async planned=>{
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR','ws-1');vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS','skill-1')
    try {
      const instructions='Scene directions'
      serviceMock.resolveWorkflowSkill.mockResolvedValue({...skill('storyboard'),version:1,persistedPackage:true,packageOrigin:'stored',skillPackage:{files:{'SKILL.md':instructions},instructions,frontmatter:{}}})
      const scenes=Array.from({length:20},(_,i)=>({...scene('人物走向小桌'),sceneIndex:i+1,location:`room ${Math.floor(i/4)}`,durationSec:12}))
      db.items=[itemRow(0,{currentStage:'storyboard',stageStates:{storyboard:{status:'pending'},script_rewrite:{status:'approved'},asset_extraction:{status:'approved'}},stageOutputs:{script_rewrite:{title:'测试',scenes,fullScriptText:'测试',estimatedDurationSec:240},asset_extraction:{items:[]}}})]
      const args={workspaceOwnerId:'ws-1',actorId:'ws-1',batchRunId:'run-1',itemId:'item-0',stage:'storyboard' as const,skillIdOverride:'skill-1'}
      const paid:number[]=[]
      let resume=false
      let plans=0
      llmMock.runModelGatewayTextCompletion.mockImplementation(async ({messages})=>{
        if (messages.at(-1).content.startsWith('{"ranges"')) {
          plans++
          const {ranges}=JSON.parse(messages.at(-1).content)
          return {content:JSON.stringify({plan:ranges.map(({start,end}:any)=>({start,end,opening:'门前',closing:'门后',design:'推近',quote:'人物走向小桌'}))})}
        }
        const units=JSON.parse(messages.at(-1).content.split('\n').find((l:string)=>l.startsWith('[{"sceneIndex"')))
        const start=units[0].sceneIndex
        paid.push(start)
        if (!resume && start===1) return {content:'{"shots":[]}'}
        return {content:JSON.stringify({shots:units.map(({sceneIndex:n}:any)=>({shotId:`s${n}`,shotIndex:n,sceneIndex:n,durationSec:12,videoPrompt:`人物走向小桌，镜尾实拍交接点${n}。`,referencedAssetIds:[]}))})}
      })
      async function run(limit=30){
        await runBatchItemStage({...args,stageParamsOverride:{packageAgentV2:{id:'skill-1',version:1,limit,paths:[],instruction:'',...(resume?{resume:true}:planned?{planBoard:true,parallelScenes:true}:{}),...(limit!==30?{assembleOnly:true}:{})}} as any})
        const {id,payload}=db.tasks.at(-1)
        return runBatchItemStage({...args,taskId:id,executionKey:payload.executionKey,stageParamsOverride:payload.stageParamsOverride})
      }
      const failed=await run()
      expect(failed.outcome).toBe('failed')
      expect(prismaMock.batchItem.updateMany.mock.calls.some(([q])=>q.data.stageOutputs?.packageFailures?.storyboard?.segments?.length)).toBe(true)
      resume=true;paid.length=0
      const ok=await run()
      expect(ok.item.errorMessage).toBeFalsy()
      expect(ok.outcome).toBe('waiting_review')
      expect(paid).toEqual([1])
      expect(ok.item.stageOutputs.storyboard?.shots).toHaveLength(20)
      expect(ok.item.stageOutputs.packageFailures?.storyboard).toBeUndefined()
      const complete = prismaMock.batchItem.updateMany.mock.calls.map(([q])=>q.data.stageOutputs?.packageFailures?.storyboard).find(a=>a?.segmentCount && a.segments?.length===a.segmentCount)
      expect(complete).toBeDefined()
      expect(ok.item.stageOutputs.packageReports?.storyboard?.segments).toBeUndefined()
      db.items[0].stageOutputs.packageFailures={storyboard:JSON.parse(JSON.stringify(complete))}
      paid.length=0
      await expect(run(complete.requests+1)).rejects.toThrow()
      const assembled=await run(complete.requests)
      expect(assembled.outcome).toBe('waiting_review')
      expect(assembled.item.stageOutputs.storyboard?.shots.map(s=>s.videoPrompt)).toEqual(ok.item.stageOutputs.storyboard?.shots.map(s=>s.videoPrompt))
      expect(paid).toEqual([])
      expect(assembled.item.stageStates.storyboard.costCny).toBe(0)
      expect(plans).toBe(planned ? 1 : 0)
      db.items[0].stageOutputs.packageFailures={storyboard:complete}
      db.items[0].stageOutputs.script_rewrite.scenes[0].visualAction='Different action'
      await expect(run(complete.requests)).rejects.toThrow(/变化|INVALID_PARAMS/)
      expect(paid).toEqual([])
    } finally {vi.unstubAllEnvs()}
  })

  it('does not silently rebill an empty package review',async()=>{
    const {callWorkflowLlmJson}=await import('@/lib/batch-workflow/executor')
    const {consumePackageUsageFromError}=await import('@/lib/batch-workflow/package-agent')
    llmMock.runModelGatewayTextCompletion.mockResolvedValueOnce({content:'',usage:{prompt_tokens:30,completion_tokens:8}})
    const error=await callWorkflowLlmJson({workspaceOwnerId:'ws-1',actorId:'ws-1',projectId:'proj-1',modelKey:'model-1',packageTextOnly:true,enableSkillTools:false,action:'batch-workflow.storyboard.board_review',systemPrompt:'Review',userPrompt:'Document',temperature:0.2} as any).catch(e=>e)
    expect(error.message).toContain('为空')
    expect(llmMock.runModelGatewayTextCompletion).toHaveBeenCalledTimes(1)
    expect(consumePackageUsageFromError(error)?.usage).toEqual({inputTokens:30,outputTokens:8,calls:1})
    expect(consumePackageUsageFromError(error)).toBeNull()
  })

  it.each(['failed','completed','canceled','processing'])('restores the saved board and retains the checkpoint once for a %s worker with no pulse',async status=>{
    const saved={status:'waiting_review',skillId:'test',skillVersion:1,costCnyTotal:1}
    const progress={skillId:'test',version:1,checkpointExecution:'job',failureCostCny:0.2,segmentCount:2,segments:[{index:2}]}
    db.items=[itemRow(0,{currentStage:'storyboard',status:'running',executionKey:'job',stageStates:{storyboard:{status:'running',executionKey:'job',costCnyTotal:1,startedAt:new Date(Date.now()-14*60000).toISOString(),taskIds:['ended']}},stageOutputs:{storyboard:{shots:[]},packageReports:{storyboard:{skillId:'test',version:1}},packageFallback:{storyboard:{executionKey:'job',state:saved}},packageFailures:{storyboard:progress}}})]
    db.tasks=[{id:'ended',status,heartbeatAt:status==='processing'?null:new Date()}]
    const sync=()=>syncBatchItemTaskStatuses({workspaceOwnerId:'ws-1',batchRunId:'run-1'})
    await sync();await sync()
    expect(db.items[0].stageStates.storyboard).toMatchObject({status:'waiting_review',costCnyTotal:1.2})
    expect(db.items[0].stageOutputs.packageFailures.storyboard.segments).toEqual(progress.segments)
    expect(db.items[0].executionKey).toBeNull()
  })

  it('renews a long storyboard only on actual progress and expires after ten idle minutes',async()=>{
    const {isTimedOutStageExecution}=await import('@/lib/batch-workflow/executor')
    const {mapBatchItemRow}=await import('@/lib/batch-workflow/service')
    const now=Date.now()
    const current=mapBatchItemRow(itemRow(0,{stageStates:{storyboard:{status:'running',startedAt:new Date(now-25*60000).toISOString(),storyboardProgressAt:new Date(now-180000).toISOString()}}}) as any)
    expect(isTimedOutStageExecution(current,'storyboard',now)).toBe(false)
    expect(isTimedOutStageExecution(current,'storyboard',now+8*60000)).toBe(true)
  })

  it.each(['serial','parallel','mixed'])('preserves S4 plan order and bounded concurrency (%s)', async mode=>{
    const parallelScenes = mode !== 'serial'
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR','ws-1');vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS','skill-1')
    try {
      const instructions='Scene directions'
      serviceMock.resolveWorkflowSkill.mockResolvedValue({...skill('storyboard'),version:1,persistedPackage:true,packageOrigin:'stored',skillPackage:{files:{'SKILL.md':instructions},instructions,frontmatter:{}}})
      const scenes=Array.from({length:20},(_,i)=>({...scene('人物走向小桌'),sceneIndex:i+1,location:`room ${Math.floor(i/4)}`,durationSec:12,onscreenText:'POST_ONLY',...(mode==='mixed' && i<8 ? {dialogueLines:[{speaker:'甲',text:'继续',span:'cross_beat'}]} : {})}))
      db.items=[itemRow(0,{currentStage:'storyboard',stageStates:{storyboard:{status:'pending'},script_rewrite:{status:'approved'},asset_extraction:{status:'approved'}},stageOutputs:{script_rewrite:{title:'测试',scenes,fullScriptText:'POST_ONLY',estimatedDurationSec:240},asset_extraction:{items:[]}}})]
      let ranges:any[]=[]
      const prompts=new Map<number,string>()
      const generated:Array<{start:number;end:number}>=[]
      const sent:string[]=[]
      let running=0, peak=0
      llmMock.runModelGatewayTextCompletion.mockImplementation(async ({messages})=>{
        sent.push(JSON.stringify(messages))
        if (sent.length===1) {
          ranges=JSON.parse(messages.at(-1).content).ranges
          return {content:JSON.stringify({plan:ranges.map(({start,end})=>({start,end,opening:'持笔面向窗户',closing:'背对柜台站好',design:'推近人物侧脸',quote:'人物走向小桌'}))})}
        }
        const units=JSON.parse(messages.at(-1).content.split('\n').find((line:string)=>line.startsWith('[{"sceneIndex"')))
        const start=units[0].sceneIndex
        const range=ranges.find(r=>r.start<=start && r.end>=start)
        expect(range).toBeDefined()
        generated.push({start,end:units.at(-1).sceneIndex})
        prompts.set(start,JSON.stringify(messages))
        peak=Math.max(peak,++running)
        await new Promise(resolve=>setTimeout(resolve,range.start===1?25:1))
        running--
        return {content:JSON.stringify({shots:units.map(({sceneIndex:n}:any)=>({shotId:`s${n}`,shotIndex:n,sceneIndex:n,durationSec:12,videoPrompt:`人物走向小桌，镜尾实拍交接点${n}。`,referencedAssetIds:[]}))})}
      })
      const args={workspaceOwnerId:'ws-1',actorId:'ws-1',batchRunId:'run-1',itemId:'item-0',stage:'storyboard' as const,skillIdOverride:'skill-1'}
      await runBatchItemStage({...args,stageParamsOverride:{packageAgentV2:{id:'skill-1',version:1,limit:16,paths:[],instruction:'',planBoard:true,...(parallelScenes?{parallelScenes:true}:{})}} as any})
      const {id,payload}=db.tasks[0]
      const done=await runBatchItemStage({...args,taskId:id,executionKey:payload.executionKey,stageParamsOverride:payload.stageParamsOverride})
      expect(done.item.errorMessage).toBeFalsy(); expect(done.outcome).toBe('waiting_review')
      generated.sort((a,b)=>a.start-b.start)
      expect(ranges.length).toBeGreaterThan(1);expect(sent.length).toBe(1+generated.length)
      expect(sent.join()).not.toContain('POST_ONLY')
      const independent = generated.filter((r,i)=>!i || (parallelScenes && ranges.some(p=>p.start===r.start)))
      expect(peak).toBe(Math.min(3,independent.length))
      expect(done.item.stageOutputs.storyboard?.shots.map(s=>s.sceneIndex)).toEqual(scenes.map(s=>s.sceneIndex))
      for (let i=1;i<generated.length;i++) {
        const prompt=prompts.get(generated[i].start)
        expect(prompt).toContain('推近人物侧脸')
        if (independent.includes(generated[i])) expect(prompt).not.toContain('上一段真实末镜')
        else expect(prompt).toContain(`实拍交接点${generated[i-1].end}。`)
      }
      expect(done.item.stageOutputs.packageReports?.storyboard?.boundaries).toEqual(generated.slice(0,-1).map(r=>r.end))
    } finally {vi.unstubAllEnvs()}
  })

  it('runs member auto refinement only after the planned board, never submitting video',async()=>{
    const instructions='S4_REFINE_V1'
    serviceMock.resolveWorkflowSkill.mockResolvedValue({...skill('storyboard'),persistedPackage:true,packageOrigin:'stored',skillPackage:{files:{'SKILL.md':instructions,'references/seedance-prompt-refinement.md':'member reference'},instructions,frontmatter:{}}})
    const scenes=Array.from({length:20},(_,i)=>({...scene('人物走向小桌'),sceneIndex:i+1,location:`room ${Math.floor(i/4)}`,durationSec:12}))
    db.items=[itemRow(0,{currentStage:'storyboard',stageStates:{storyboard:{status:'pending'},script_rewrite:{status:'approved'},asset_extraction:{status:'approved'}},stageOutputs:{script_rewrite:{title:'测试',scenes,fullScriptText:'剧本',estimatedDurationSec:240},asset_extraction:{items:[]}}})]
    let ranges:Array<{start:number;end:number;units:Array<{sceneIndex:number}>}>=[]
    llmMock.runModelGatewayTextCompletion.mockImplementation(async ({messages})=>{
      const user=messages.at(-1).content
      if (!ranges.length) {
        ranges=JSON.parse(user).ranges
        return {content:JSON.stringify({plan:ranges.map(({start,end})=>({start,end,opening:'持笔面向窗户',closing:'背对柜台站好',design:'推近人物侧脸',quote:'人物走向小桌'}))})}
      }
      if (user.startsWith('{"operation":"refine_shot"')) {
        const {locked}=JSON.parse(user)
        return {content:JSON.stringify({...locked,videoPrompt:`第${locked.shotIndex}镜 0–${locked.durationSec}s\n人物走向小桌。\n镜尾停在桌前。`})}
      }
      const start=JSON.parse(user.split('\n').find((line:string)=>line.startsWith('[{"sceneIndex"')))[0].sceneIndex
      const range=ranges.find(r=>r.start===start)
      if (!range) throw new Error(`Missing planned scene range for ${start}`)
      return {content:JSON.stringify({shots:range.units.map(({sceneIndex:n})=>({shotId:`s${n}`,shotIndex:n,sceneIndex:n,durationSec:12,videoPrompt:`人物走向小桌，镜尾实拍交接点${n}。`,referencedAssetIds:[]}))})}
    })
    const args={workspaceOwnerId:'ws-1',actorId:'member',batchRunId:'run-1',itemId:'item-0',stage:'storyboard' as const}
    const stageParamsOverride={maxShotDurationSec:45,boardMode:'director' as const,packageAgentV2:{id:'skill-1',version:3,limit:16,serverMaterials:true,smart:true,autoRefine:true,instruction:'',planBoard:true,parallelScenes:true}}
    await runBatchItemStage({...args,expectedRevision:0,stageParamsOverride})
    const {id,payload}=db.tasks[0]
    const done=await runBatchItemStage({...args,taskId:id,executionKey:payload.executionKey,refinementSource:payload.refinementSource,stageParamsOverride:payload.stageParamsOverride})
    expect(done.item.errorMessage).toBeFalsy()
    const batch=done.item.stageOutputs.refinements?.[0]
    expect(batch?.entries).toHaveLength(12)
    expect(batch?.entries.filter(e=>e.status!=='ready')).toEqual([])
    expect(batch?.source.shots).toEqual(done.item.stageOutputs.storyboard?.shots)
    expect(db.tasks).toHaveLength(1)
  })

  it('queues a bound member refinement once, retains source and applies and restores with revision checks',async()=>{
    const instructions='S4_REFINE_V1'
    serviceMock.resolveWorkflowSkill.mockResolvedValue({...skill('storyboard'),persistedPackage:true,packageOrigin:'stored',skillPackage:{files:{'SKILL.md':instructions,'references/seedance-prompt-refinement.md':'isolated reference'},instructions,frontmatter:{}}})
    const locked={shotId:'a',shotIndex:1,durationSec:6,dialogue:'父亲电话画外：“到家了吗？”',referencedAssetIds:[],visualDescription:'仍端着锅'}
    const original='餐厅，低机位跟拍下摇，仍端着锅。'+locked.dialogue
    const videoPrompt=`第1镜 0–6s\n低机位跟拍下摇。${locked.dialogue}\n餐厅里，镜尾仍端着黑砂锅。`
    const board={shots:[{...locked,sceneIndex:1,inputMode:'text',videoPrompt:original}]}
    db.items=[itemRow(0,{currentStage:'storyboard',status:'waiting_review',stageStates:{storyboard:{status:'waiting_review'},script_rewrite:{status:'approved'},asset_extraction:{status:'approved'}},stageOutputs:{script_rewrite:{fullScriptText:'剧本',scenes:[scene()]},storyboard:board,video_gen:{shots:[]}}})]
    const args={workspaceOwnerId:'ws-1',actorId:'member',batchRunId:'run-1',itemId:'item-0',stage:'storyboard' as const,forceRerun:true}
    const options={id:'skill-1',version:3,serverMaterials:true,instruction:'',limit:1,refine:{ids:['a'],note:'低机位'}}
    const stageParamsOverride:StoryboardStageParams & {packageAgentV2:typeof options}={packageAgentV2:options}
    const submit=()=>runBatchItemStage({...args,expectedRevision:db.items[0].revision,stageParamsOverride})
    await submit()
    const {payload,id}=db.tasks.at(-1)
    await expect(submit()).rejects.toThrow()
    llmMock.runModelGatewayTextCompletion.mockResolvedValueOnce({content:JSON.stringify({...locked,videoPrompt})})
    const worker=()=>runBatchItemStage({...args,taskId:id,executionKey:payload.executionKey,refinementSource:payload.refinementSource,stageParamsOverride:payload.stageParamsOverride})
    const result=await worker()
    expect(result.item.stageOutputs.refinements?.[0].entries[0]).toMatchObject({status:'ready',prompt:videoPrompt})
    expect(result.item.stageOutputs.storyboard).toEqual(board)
    await worker()
    await expect(submit()).rejects.toThrow()
    expect(llmMock.runModelGatewayTextCompletion).toHaveBeenCalledTimes(1)
    const edit=(action:RefinementChange['action'],expectedRevision=db.items[0].revision)=>{
      const stageParamsOverride:StoryboardStageParams & {refinementChange:RefinementChange}={refinementChange:{batch:payload.executionKey,action,ids:['a']}}
      return runBatchItemStage({...args,expectedRevision,stageParamsOverride})
    }
    await expect(edit('apply',0)).rejects.toThrow()
    const applied=await edit('apply')
    expect(applied.item.stageOutputs.storyboard?.shots[0].videoPrompt).toBe(videoPrompt)
    expect(applied.item.stageStates.video_gen.stale).toBe(true)
    expect((await edit('restore')).item.stageOutputs.storyboard).toEqual(board)
    expect(db.tasks).toHaveLength(1)
  })

  it('reviews the saved board then verifies a bounded patch without overwriting the draft, asset choices or generation report',async()=>{
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR','ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS','skill-1')
    try {
      const {boardKey,readyEdits}=await import('@/lib/batch-workflow/board-direction')
      const instructions='Follow stage direction.'
      serviceMock.resolveWorkflowSkill.mockResolvedValue({...skill('storyboard'),version:1,persistedPackage:true,packageOrigin:'stored',skillPackage:{files:{'SKILL.md':instructions},instructions,frontmatter:{}}})
      const board={shots:[{shotId:'a',shotIndex:1,sceneIndex:1,videoPrompt:'人物走向小桌，左手持笔，背对窗户，镜尾右手放下笔。',durationSec:6,referencedAssetIds:[]}]}
      const report={skillId:'skill-1',version:1,events:[],turns:[{text:'original'}]}
      db.items=[itemRow(0,{currentStage:'storyboard',status:'waiting_review',stageStates:{storyboard:{status:'waiting_review'},script_rewrite:{status:'approved'},asset_extraction:{status:'approved'}},stageOutputs:{script_rewrite:{fullScriptText:'剧本',scenes:[{...scene('人物走向小桌'),onscreenText:'HIDDEN_POST_TEXT'}]},storyboard:board,packageReports:{storyboard:report}}})]
      const args={workspaceOwnerId:'ws-1',actorId:'ws-1',batchRunId:'run-1',itemId:'item-0',stage:'storyboard' as const,forceRerun:true,skillIdOverride:'skill-1'}
      const key=boardKey(db.items[0])
      const run=async (boardCheck:object,limit=1)=>{
        await runBatchItemStage({...args,stageParamsOverride:{packageAgentV2:{id:'skill-1',version:1,limit,paths:[],instruction:'',boardCheck}} as any})
        const {payload,id}=db.tasks.at(-1)
        return (await runBatchItemStage({...args,taskId:id,executionKey:payload.executionKey,stageParamsOverride:payload.stageParamsOverride})).item.stageOutputs
      }
      const checks=(pass:boolean)=>({checks:[{shot:1,result:pass?'pass':'issue',opening:'人物走向小桌',closing:pass?'左手放下笔':'右手放下笔',finding:'检查前后持笔手是否一致'}]})
      const respond=(data:object)=>llmMock.runModelGatewayTextCompletion.mockResolvedValueOnce({content:JSON.stringify(data),usage:{prompt_tokens:12,completion_tokens:8}})
      await expect(run({key:'stale'})).rejects.toThrow()
      respond(checks(false))
      const first=await run({key})
      expect(first.boardReview?.error).toBeUndefined()
      expect(first.boardReview?.checks[0].result).toBe('issue')
      const request={key,targets:[1],review:first.boardReview?.createdAt}
      await expect(run({...request,targets:[2]},2)).rejects.toThrow()
      respond({edits:[{shot:1,before:'右手放下笔',after:'左手放下笔'}]});respond(checks(true))
      const second=await run(request,2)
      expect(second.boardReviewHistory).toEqual([first.boardReview])
      expect(second.boardReview?.error).toBeUndefined()
      expect(readyEdits(second.boardReview!)).toBe(true)
      expect(second.storyboard).toEqual(board)
      expect(second.packageReports?.storyboard).toEqual(report)
      expect(llmMock.runModelGatewayTextCompletion).toHaveBeenCalledTimes(3)
      expect(JSON.stringify(llmMock.runModelGatewayTextCompletion.mock.calls[2][0].messages)).toContain('左手放下笔')
      expect(JSON.stringify(llmMock.runModelGatewayTextCompletion.mock.calls.map(c=>c[0].messages))).not.toContain('HIDDEN_POST_TEXT')
    } finally {vi.unstubAllEnvs()}
  })

  it.each(['pass','missing'])('runs ordered package steps in the original queue with independent evidence (%s)',async mode=>{
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR','ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS','skill-1')
    try {
      const instructions='## Workflow\n1. Extract dates\n2. Verify dates'
      serviceMock.resolveWorkflowSkill.mockResolvedValue({...skill(),version:1,persistedPackage:true,packageOrigin:'stored',skillPackage:{files:{'SKILL.md':instructions},instructions,frontmatter:{}}})
      const args={workspaceOwnerId:'ws-1',actorId:'ws-1',batchRunId:'run-1',itemId:'item-0',stage:'script_rewrite' as const,forceRerun:true,skillIdOverride:'skill-1'}
      const request={id:'skill-1',version:1,limit:5,paths:[],instruction:'',steps:['Extract dates','Verify dates']}
      await expect(runBatchItemStage({...args,stageParamsOverride:{packageAgentV2:{...request,steps:['invented']}} as any})).rejects.toThrow()
      await runBatchItemStage({...args,stageParamsOverride:{packageAgentV2:request} as any})
      const {payload,id}=db.tasks[0]
      for (const finding of (mode==='pass'?['first finding','second finding']:['first finding'])) llmMock.runModelGatewayTextCompletion.mockResolvedValueOnce({content:JSON.stringify({finding,result:'pass',quote:mode==='pass'?'原始文本':'其他文本'}),usage:{prompt_tokens:12,completion_tokens:8}})
      const done=await runBatchItemStage({...args,taskId:id,executionKey:payload.executionKey,stageParamsOverride:payload.stageParamsOverride})
      const report=done.item.stageOutputs.packageReports?.script_rewrite
      expect(done.outcome).toBe(mode==='pass'?'waiting_review':'failed')
      expect(report?.requests).toBe(mode==='pass'?3:1)
      expect(report?.stepResults).toHaveLength(mode==='pass'?2:0)
      if(mode==='pass') {
        expect(JSON.stringify(llmMock.runModelGatewayTextCompletion.mock.calls[1][0].messages)).toContain('first finding')
        expect(JSON.stringify(llmMock.runModelGatewayTextCompletion.mock.calls[2][0].messages)).toContain('second finding')
      }
    } finally {vi.unstubAllEnvs()}
  })

  it.each(['ws-1', 'team-member', 'personal-creator'])('routes %s through the bound Agent on ordinary rerun and persists actual execution evidence', async actorId => {
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'prior-tester')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'unrelated-package')
    try {
      const instructions = '强制先读取 `references/rules.md`，再读取 `references/check.md`。'
      const files = { 'SKILL.md': instructions, 'references/rules.md': '原稿核对协议', 'references/check.md': '审核记录规范' }
      serviceMock.resolveWorkflowSkill.mockResolvedValue({ ...skill(), persistedPackage: true, packageOrigin: 'stored',
        skillPackage: { files, instructions, skillMd: instructions, dirName: 'test', frontmatter: { name: 'test', stage: 'script_rewrite' } },
      })
      const args = { workspaceOwnerId: 'ws-1', actorId, batchRunId: 'run-1', itemId: 'item-0', stage: 'script_rewrite' as const, forceRerun: true }
      await runBatchItemStage(args)
      const { payload, id } = db.tasks[0]
      expect(payload.actorId).toBe(actorId)
      expect(payload.stageParamsOverride.packageAgentV2.paths).toEqual(['references/rules.md','references/check.md'])
      const done = await runBatchItemStage({ ...args, taskId: id, executionKey: payload.executionKey, stageParamsOverride: payload.stageParamsOverride })
      expect(done.outcome).toBe('waiting_review')
      expect(done.item.stageStates.script_rewrite.executionEngine).toBe('package_agent')
      const report = done.item.stageOutputs.packageReports?.script_rewrite
      expect(report?.preloaded).toEqual(['SKILL.md','references/rules.md','references/check.md'])
      expect(report?.requests).toBe(1)
      expect(llmMock.runModelGatewayTextCompletion.mock.calls[0][0].messages[0].content).toContain('审核记录规范')
    } finally { vi.unstubAllEnvs() }
  })

  it.each(['valid', 'invalid', 'error'])('reviews saved Agent scenes in a separate request without rerunning or replacing them (%s)', async mode => {
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'skill-1')
    try {
      const instructions = '必读 `references/rules.md`'
      serviceMock.resolveWorkflowSkill.mockResolvedValue({ ...skill(), persistedPackage: true, packageOrigin: 'stored',
        skillPackage: { files: { 'SKILL.md': instructions, 'references/rules.md': '核对资料' }, instructions, frontmatter: {} } })
      const args = { workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_rewrite' as const, forceRerun: true }
      await runBatchItemStage(args)
      const worker = (task: any) => runBatchItemStage({ ...args, taskId: task.id, executionKey: task.payload.executionKey, stageParamsOverride: task.payload.stageParamsOverride })
      const first = await worker(db.tasks[0])
      const saved = first.item.stageOutputs.script_rewrite!
      const submit = (key: string) => runBatchItemStage({ ...args, stageParamsOverride: { reviewSavedRewrite: key } as any })
      await expect(submit('invalid-key')).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
      await submit(reviewKey('原始文本', saved))
      const raw = JSON.stringify({ checks: [{ rule: '跨场道具与动作', scenes: [1], result: 'issue', evidence: '道具没有交接动作' }], edits: [] })
      if (mode === 'error') llmMock.runModelGatewayTextCompletion.mockRejectedValue(new Error('模型不可用'))
      else llmMock.runModelGatewayTextCompletion.mockResolvedValueOnce({ content: mode === 'valid' ? raw : 'bad json', usage: { inputTokens: 150, outputTokens: 60 } })
      const done = await worker(db.tasks[1])
      expect(done.outcome).toBe('waiting_review')
      expect(done.item.stageOutputs.script_rewrite).toEqual(saved)
      expect(done.item.stageStates.asset_extraction).toEqual(first.item.stageStates.asset_extraction)
      expect(done.item.stageStates.script_rewrite.qcStatus).toEqual(first.item.stageStates.script_rewrite.qcStatus)
      expect(done.item.stageOutputs.packageReports).toEqual(first.item.stageOutputs.packageReports)
      expect(done.item.stageOutputs.rewriteReview?.checks).toHaveLength(mode === 'valid' ? 1 : 0)
      expect(done.item.stageOutputs.rewriteReview?.issues.length).toBeGreaterThan(0)
      expect(llmMock.runModelGatewayTextCompletion).toHaveBeenCalledTimes(2)
      expect(llmMock.runModelGatewayTextCompletion.mock.calls[1][0].messages[0].content).toContain('核对资料')
      expect(llmMock.runModelGatewayTextCompletion.mock.calls[1][0].messages[1].content).toContain('原始文本')
    } finally { vi.unstubAllEnvs() }
  })

  it.each(['ok','commercial','badEvidence','unresolved','offScope','failure'])('revises only the selected saved issues and never overwrites the script (%s)', async mode => {
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR','ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS','skill-1')
    try {
      serviceMock.resolveWorkflowSkill.mockResolvedValue({ ...skill(), persistedPackage:true, packageOrigin:'stored', skillPackage:{ files:{ 'SKILL.md':'原说明','references/rules.md':'资料' }, instructions:'原说明', frontmatter:{} } })
      const args = {workspaceOwnerId:'ws-1',actorId:'ws-1',batchRunId:'run-1',itemId:'item-0',stage:'script_rewrite' as const,forceRerun:true}
      async function execute(options?:unknown) {
        await runBatchItemStage({...args,stageParamsOverride:options as any})
        const task = db.tasks.at(-1)!
        return runBatchItemStage({...args,taskId:task.id,executionKey:task.payload.executionKey,stageParamsOverride:task.payload.stageParamsOverride})
      }
      const first=await execute()
      const saved=first.item.stageOutputs.script_rewrite!
      const reviewSavedRewrite=reviewKey('原始文本',saved)
      const rule='跨场道具与动作'
      const respond=(value:unknown)=>llmMock.runModelGatewayTextCompletion.mockResolvedValueOnce({ content:JSON.stringify(value), usage:{prompt_tokens:130,completion_tokens:55} })
      respond({checks:[{rule,scenes:[1],result:'issue',evidence:'缺少道具交接动作'}],edits:[]})
      const review=(await execute({reviewSavedRewrite})).item.stageOutputs.rewriteReview!
      const request={review:review.createdAt,rules:[rule],limit:2}
      for (const invalid of [{...request,review:'old'},{...request,rules:['G1']},{...request,limit:1}]) {
        await expect(execute({reviewSavedRewrite,reviseSavedRewrite:invalid})).rejects.toMatchObject({code:'INVALID_PARAMS'})
      }
      const edit={scene:mode==='offScope'?2:1,field:'visualAction',before:saved.scenes[0].visualAction,after:mode==='commercial'?'今天包邮':'从桌上拿起包袱，再递给母亲。',reason:'交代来源'}
      respond({edits:[edit]})
      const stopped = mode==='offScope'||mode==='commercial'
      if (mode==='failure') llmMock.runModelGatewayTextCompletion.mockRejectedValueOnce(new Error('复查不可用'))
      else if (!stopped) respond({verification:[rule,'1/visualAction'].map(rule=>({rule,scene:1,result:mode==='unresolved'?'issue':'fixed',quote:mode==='badEvidence'?'无效的原文':'从桌上拿起包袱',finding:'已补齐包袱的交接动作'}))})
      const done=await execute({reviewSavedRewrite,reviseSavedRewrite:request})
      expect(done.outcome).toBe('waiting_review')
      expect(done.item.stageOutputs.script_rewrite).toEqual(saved)
      expect(done.item.stageOutputs.rewriteReview).toEqual(review)
      expect(done.item.stageStates.asset_extraction).toEqual(first.item.stageStates.asset_extraction)
      const revision=done.item.stageOutputs.rewriteRevision!
      expect(revision.calls).toBe(stopped?1:2)
      expect(revision.edits).toEqual(mode==='ok'?[edit]:[])
      expect(revision.issues.length>0).toBe(mode!=='ok')
      if (mode==='unresolved') {
        const previous=revision.createdAt
        const repaired={...edit,after:'母亲从桌上拿起包袱，交给女儿。'}
        respond({edits:[repaired]})
        respond({verification:[rule,'1/visualAction'].map(rule=>({rule,scene:1,source:'change',result:'fixed',quote:'母亲从桌上拿起包袱',finding:'动作与交接顺序一致'}))})
        const retried=await execute({reviewSavedRewrite,reviseSavedRewrite:{...request,continueFrom:previous}})
        expect(retried.item.stageOutputs.rewriteRevision).toMatchObject({calls:2,edits:[repaired],issues:[]})
        expect(retried.item.stageOutputs.script_rewrite).toEqual(saved)
        expect(retried.item.stageOutputs.rewriteHistory?.at(-1)?.revisionResult).toEqual(revision)
        expect(retried.item.stageStates.script_rewrite.usage).toMatchObject({calls:2,inputTokens:260,outputTokens:110})
      }
      if (mode==='failure' || mode==='badEvidence') {
        expect(revision.proposals).toEqual([edit])
        const calls=llmMock.runModelGatewayTextCompletion.mock.calls.length
        const previous=revision.createdAt
        const options={...request,continueFrom:previous,recheck:true}
        await expect(execute({reviewSavedRewrite,reviseSavedRewrite:{...options,continueFrom:'stale'}})).rejects.toMatchObject({code:'INVALID_PARAMS'})
        respond({verification:[rule,'1/visualAction'].map(rule=>({rule,scene:1,source:'change',result:'fixed',quote:'从桌上拿起包袱',finding:'已补齐包袱的交接动作'}))})
        const checked=await execute({reviewSavedRewrite,reviseSavedRewrite:options})
        expect(llmMock.runModelGatewayTextCompletion.mock.calls.length).toBe(calls+1)
        expect(checked.item.stageOutputs.rewriteRevision).toMatchObject({calls:1,edits:[edit],recheck:true,issues:[]})
        expect(checked.item.stageOutputs.rewriteHistory?.at(-1)?.revisionResult).toEqual(revision)
        expect(checked.item.stageOutputs.script_rewrite).toEqual(saved)
        expect(checked.item.stageStates.script_rewrite.usage).toMatchObject({calls:1,inputTokens:130,outputTokens:55})
      }
      if (mode==='ok') {
        expect(done.item.stageStates.script_rewrite.usage).toMatchObject({calls:2,inputTokens:260,outputTokens:110})
        expect(llmMock.runModelGatewayTextCompletion.mock.calls[2][0].messages[1].content).toContain('缺少道具交接动作')
        expect(llmMock.runModelGatewayTextCompletion.mock.calls[3][0].messages[1].content).toContain(edit.after)
        const next=await execute()
        expect(next.item.stageOutputs.rewriteHistory?.at(-1)).toMatchObject({script:saved,review,revisionResult:revision})
        expect(next.item.stageOutputs.rewriteRevision).toBeUndefined()
        expect(next.item.stageOutputs.rewriteReview).toBeUndefined()
      }
    } finally { vi.unstubAllEnvs() }
  })

  it('retains the last reviewable result, records a failed attempt separately and resumes exactly once', async()=>{
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR','ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS','skill-1')
    try {
      serviceMock.resolveWorkflowSkill.mockResolvedValue({...skill(),persistedPackage:true,packageOrigin:'stored',
        skillPackage:{files:{'SKILL.md':'Output short scenes.'},instructions:'Output short scenes.',frontmatter:{}}})
      const args={workspaceOwnerId:'ws-1',actorId:'ws-1',batchRunId:'run-1',itemId:'item-0',stage:'script_rewrite' as const,forceRerun:true}
      const execute=async (resume=false)=>{
        const opts={id:'skill-1',version:3,instruction:'',paths:[],limit:resume?3:1,...(resume?{resume:true}:{})}
        await runBatchItemStage({...args,stageParamsOverride:{packageAgentV2:opts} as any})
        const {payload,id}=db.tasks.at(-1)!
        return runBatchItemStage({...args,taskId:id,executionKey:payload.executionKey,stageParamsOverride:payload.stageParamsOverride})
      }
      const first=await execute()
      expect(first.outcome).toBe('waiting_review')
      llmMock.runModelGatewayTextCompletion.mockResolvedValueOnce({content:'{"tool":"list_skill_files","args":{}}',usage:{prompt_tokens:50,completion_tokens:20}})
      const failed=await execute()
      expect(failed.outcome).toBe('failed')
      expect(failed.item.stageStates.script_rewrite.status).toBe('waiting_review')
      expect(failed.item.stageOutputs.packageReports).toEqual(first.item.stageOutputs.packageReports)
      expect(failed.item.stageOutputs.script_rewrite).toEqual(first.item.stageOutputs.script_rewrite)
      expect(failed.item.stageOutputs.packageFailures?.script_rewrite?.requests).toBe(1)
      llmMock.runModelGatewayTextCompletion.mockResolvedValueOnce({content:JSON.stringify({scenes:[scene('重试完成')]}),usage:{prompt_tokens:80,completion_tokens:50}})
      const resumed=await execute(true)
      expect(resumed.outcome).toBe('waiting_review')
      expect(resumed.item.stageOutputs.packageFailures?.script_rewrite).toBeUndefined()
      expect(resumed.item.stageOutputs.packageReports?.script_rewrite?.requests).toBe(2)
      expect(resumed.item.stageStates.script_rewrite.usage).toEqual({calls:1,inputTokens:80,outputTokens:50})
      expect(llmMock.runModelGatewayTextCompletion.mock.calls.at(-1)![0].messages[1].content).toContain('上轮资料请求的结果')
      expect(llmMock.runModelGatewayTextCompletion).toHaveBeenCalledTimes(3)
    } finally {vi.unstubAllEnvs()}
  })

  it.each(['pass', 'repair', 'blocked', 'missing', 'budget', 'resume'])('runs opted-in S2 gates through the queued package and keeps previous work on failure (%s)', async mode => {
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'skill-1')
    try {
      const beats = Array.from({ length: 20 }, (_, i) => ({ beatIndex: i + 1, visualAction: `源动作第${i + 1}拍`, dialogue: '进屋坐坐吧', durationSec: 12 }))
      const old = { title: '原有成果', scenes: [scene('不应变动')] }
      db.items = [itemRow(0, { stageOutputs: { script_analysis: { fullScriptText: '旧稿', beats, estimatedDurationSec: 240 }, script_rewrite: old } })]
      const instructions = 'G1 G2 G3 G4 FD01 FD12 五视角\n- 洗稿：references/A.md'
      serviceMock.resolveWorkflowSkill.mockResolvedValue({ ...skill(), persistedPackage: true, packageOrigin: 'stored',
        skillPackage: { files: { 'SKILL.md': instructions, 'references/A.md': '审核资料', 'tests/fixtures/s2-batch.json': '场次示例' }, instructions, frontmatter: {} } })
      const args = { workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_rewrite' as const }
      const option = { id: 'skill-1', version: 3, paths: [], instruction: '', stagedReview: true, limit: mode === 'budget' ? 7 : 16 }
      await runBatchItemStage({ ...args, stageParamsOverride: { targetDurationSec: 240, packageAgentV2: option } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'] })
      const { payload, id } = db.tasks[0]
      const handoffs = [{ afterPart: 1, state: '苏晚已把花束交给婆婆。' }, { afterPart: 2, state: '陆沉带着蛋糕回家了。' }]
      let usedTool = false
      let firstAttempt = true
      llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
        const text = messages[1].content as string
        if (mode==='resume' && firstAttempt && text.includes('原剧本总览')) {
          firstAttempt=false
          return {content:'{"planning":"broken'}
        }
        const match = text.match(/rule 必须逐字对应 (\[.*?\])。/)
        const gate = text.match(/(G[1-4]) 第 (\d+) 次审核/)
        const result = (json: unknown) => ({ content: JSON.stringify(json), usage: { inputTokens: 10, outputTokens: 20 } })
        if (match && gate) {
          const rules = JSON.parse(match[1]) as string[]
          return result({ checks: rules.map((rule, i) => {
            const issue = (mode === 'repair' || mode === 'blocked') && gate[1] === 'G4' && gate[2] === '1' && i === 0
            return { rule, scene: gate[1] === 'G3' ? i + 1 : 1, result: issue ? 'issue' : 'pass', severity: issue ? 'P1' : 'none',
              finding: mode === 'missing' && gate[1] === 'G3' && i === 0 ? '' : `${rule}核验交接物件的场次`, quote: gate[1] === 'G1' ? '源动作第' : gate[1] === 'G2' ? '花束交给' : '把花递给婆婆' }
          }) })
        }
        if (text.includes('可修订指明场次')) return result({ edits: [{ scene: mode === 'blocked' ? 99 : 1, field: 'visualAction', before: '把花递给婆婆', after: '起身把花递给婆婆' }] })
        if (text.includes('原剧本总览')) return result({ title: '改编', stagingPlan: '交接花束', handoffs })
        if (!usedTool) { usedTool = true; return { content: '\n\nread_skill_file\n{"path":"tests/fixtures/s2-batch.json"}' } }
        return result({ scenes: [{ ...scene('把花递给婆婆'), dialogue: '苏晚（dialogue）：进屋坐坐吧' }] })
      })
      let done = await runBatchItemStage({ ...args, taskId: id, executionKey: payload.executionKey, stageParamsOverride: payload.stageParamsOverride })
      if (mode==='resume') {
        expect(done.outcome).toBe('failed')
        const failed = db.items[0].stageOutputs.packageReports.script_rewrite
        expect(failed.requests).toBe(2)
        // Simulate a persisted pre-recovery response with one missing delimiter.
        failed.turns[1].text = JSON.stringify({title:'改编',handoffs,stagingPlan:'交接花束'}).slice(0,-2)+'\n}'
        const opts={...option,resume:true,paths:failed.preloaded}
        await expect(runBatchItemStage({...args,stageParamsOverride:{targetDurationSec:120,packageAgentV2:opts} as any})).rejects.toMatchObject({code:'INVALID_PARAMS'})
        await runBatchItemStage({...args,stageParamsOverride:{targetDurationSec:240,packageAgentV2:opts} as any})
        const next=db.tasks.at(-1)!
        done=await runBatchItemStage({...args,taskId:next.id,executionKey:next.payload.executionKey,stageParamsOverride:next.payload.stageParamsOverride})
        const audit=done.item.stageOutputs.packageReports?.script_rewrite
        expect(done.outcome).toBe('waiting_review')
        expect(audit?.requests).toBe(9)
        expect(audit?.gates?.map(g=>g.gate)).toEqual(['G1','G2','G3','G4'])
        expect(audit?.events.filter(e=>e.includes('复用已完成'))).toHaveLength(2)
        expect(llmMock.runModelGatewayTextCompletion.mock.calls[2][0].messages[1].content).toContain('G2 第 1 次审核')
        expect(llmMock.runModelGatewayTextCompletion).toHaveBeenCalledTimes(9)
        return
      }
      const report = done.item.stageOutputs.packageReports?.script_rewrite
      if (mode === 'pass' || mode === 'repair') {
        expect(done.item.errorMessage).toBeFalsy()
        expect(done.outcome).toBe('waiting_review')
        expect(report?.requests).toBe(mode === 'pass' ? 9 : 12)
        expect(report?.gates?.map(g => g.gate)).toEqual(mode === 'pass' ? ['G1','G2','G3','G4'] : ['G1','G2','G3','G4','G3','G4'])
        expect(report?.gates?.at(-1)?.results).toHaveLength(20)
        expect(report?.events.join(' ')).toContain('read_skill_file tests/fixtures/s2-batch.json')
        expect(llmMock.runModelGatewayTextCompletion.mock.calls.some(([call]) => call.messages[1].content.includes('场次示例'))).toBe(true)
        const saved = done.item.stageOutputs.script_rewrite!
        expect(saved.fullScriptText).not.toContain('dialogue')
        expect(saved.scenes[0].visualAction).toBe(mode === 'pass' ? '把花递给婆婆' : '起身把花递给婆婆')
        expect(saved.scenes[1].visualAction).toBe('把花递给婆婆')
      } else {
        expect(done.outcome).toBe('failed')
        expect(done.item.stageOutputs.script_rewrite).toEqual(old)
        expect(report?.requests).toBe(mode === 'budget' ? 0 : mode === 'missing' ? 9 : 10)
        if (mode === 'missing') {
          expect(report?.pendingDraft?.scenes?.length).toBeGreaterThan(0)
        }
        await expect(reviewBatchItemStage({ ...args, action: 'approve' })).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
      }
    } finally { vi.unstubAllEnvs() }
  })

  it('repairs bible on G2 Round 1 P1 via bible_repair -> G2 Round 2 and passes repaired stagingPlan to chunks', async () => {
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'skill-1')
    try {
      const beats = Array.from({ length: 20 }, (_, i) => ({ beatIndex: i + 1, visualAction: `源动作第${i + 1}拍`, dialogue: '进屋坐坐吧', durationSec: 12 }))
      db.items = [itemRow(0, { stageOutputs: { script_analysis: { fullScriptText: '旧稿', beats, estimatedDurationSec: 240 } } })]
      const instructions = 'G1 G2 G3 G4\n- 洗稿：references/A.md'
      serviceMock.resolveWorkflowSkill.mockResolvedValue({ ...skill(), persistedPackage: true, packageOrigin: 'stored',
        skillPackage: { files: { 'SKILL.md': instructions, 'references/A.md': '审核资料' }, instructions, frontmatter: {} } })
      const args = { workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_rewrite' as const }
      const option = { id: 'skill-1', version: 3, paths: [], instruction: '', stagedReview: true, limit: 16 }
      await runBatchItemStage({ ...args, stageParamsOverride: { targetDurationSec: 240, packageAgentV2: option } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'] })
      const { payload, id } = db.tasks[0]
      const handoffs = [{ afterPart: 1, state: '苏晚已把花束交给婆婆。' }, { afterPart: 2, state: '陆沉带着蛋糕回家了。' }]
      const repairedHandoffs = [{ afterPart: 1, state: '苏晚把花束放在玄关柜后进屋。' }, { afterPart: 2, state: '陆沉带着蛋糕回家了。' }]
      llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
        const text = messages[1].content as string
        const result = (json: unknown) => ({ content: JSON.stringify(json), usage: { inputTokens: 10, outputTokens: 20 } })
        if (text.includes('请根据 G2 审核指出的 P0/P1 问题定向修订总纲')) {
          return result({ title: '改编', stagingPlan: '花束放在玄关柜交接', handoffs: repairedHandoffs })
        }
        const match = text.match(/rule 必须逐字对应 (\[.*?\])。/)
        const gate = text.match(/(G[1-4]) 第 (\d+) 次审核/)
        if (match && gate) {
          const rules = JSON.parse(match[1]) as string[]
          return result({ checks: rules.map((rule, i) => {
            const g2Issue = gate[1] === 'G2' && gate[2] === '1' && i === 2
            return {
              rule,
              scene: gate[1] === 'G3' ? i + 1 : 1,
              result: g2Issue ? 'issue' : 'pass',
              severity: g2Issue ? 'P1' : 'none',
              finding: g2Issue ? '花束在玄关交接存在矛盾' : `${rule}核验第${gate[2]}轮通过`,
              quote: gate[1] === 'G1' ? '源动作第' : gate[1] === 'G2' ? (gate[2] === '1' ? '花束交给' : '玄关柜交接') : '把花递给婆婆',
            }
          }) })
        }
        if (text.includes('原剧本总览')) return result({ title: '改编', stagingPlan: '交接花束', handoffs })
        return result({ scenes: [{ ...scene('把花递给婆婆'), dialogue: '苏晚：进屋坐坐吧' }] })
      })
      const done = await runBatchItemStage({ ...args, taskId: id, executionKey: payload.executionKey, stageParamsOverride: payload.stageParamsOverride })
      expect(done.outcome).toBe('waiting_review')
      const report = done.item.stageOutputs.packageReports?.script_rewrite
      expect(report?.requests).toBe(10)
      expect(report?.gates?.map(g => `${g.gate}:${g.round}:${g.passed}`)).toEqual(['G1:1:true', 'G2:1:false', 'G2:2:true', 'G3:1:true', 'G4:1:true'])
      expect(report?.events.some(e => e.includes('总纲修订 · 第 1 次'))).toBe(true)
      const chunkPrompt = llmMock.runModelGatewayTextCompletion.mock.calls.find(
        ([call]) => typeof call.messages[1].content === 'string' && call.messages[1].content.includes('依照总纲预演计划和 G2 审核结论写作'),
      )?.[0].messages[1].content as string
      expect(chunkPrompt).toContain('花束放在玄关柜交接')
      expect(chunkPrompt).toContain('核验第2轮通过')
    } finally { vi.unstubAllEnvs() }
  })

  it('shares each outline handoff with its two adjacent writers and keeps long Agent requests bounded', async () => {
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'skill-1')
    try {
      const beats = Array.from({ length: 20 }, (_, i) => ({ beatIndex: i + 1, visualAction: `源动作第${i + 1}拍`, dialogue: '进屋坐坐吧', durationSec: 12 }))
      db.items = [itemRow(0, { stageOutputs: { script_analysis: { fullScriptText: '旧稿', beats, estimatedDurationSec: 240 } } })]
      serviceMock.resolveWorkflowSkill.mockResolvedValue({ ...skill(), persistedPackage: true, packageOrigin: 'stored',
        skillPackage: { files: { 'SKILL.md': 'prompt', 'references/A.md': 'ref' }, instructions: 'prompt', frontmatter: {} } })
      const args = { workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_rewrite' as const }
      await runBatchItemStage({ ...args, stageParamsOverride: { targetDurationSec: 240 } })
      const { payload, id } = db.tasks[0]
      const handoffs = [{ afterPart: 1, state: '苏晚已把花束交给婆婆。' }, { afterPart: 2, state: '陆沉带着蛋糕回家了。' }]
      llmMock.runModelGatewayTextCompletion.mockResolvedValueOnce({ content: JSON.stringify({ title: '新稿', handoffs }) })
      const done = await runBatchItemStage({ ...args, taskId: id, executionKey: payload.executionKey, stageParamsOverride: payload.stageParamsOverride })
      const prompts = llmMock.runModelGatewayTextCompletion.mock.calls.map(call => call[0].messages[1].content)
      expect(prompts).toHaveLength(4)
      expect(prompts[0]).toContain('源动作第20拍')
      for (const h of handoffs) expect(prompts.slice(1).map(p => p.includes(h.state))).toEqual(h.afterPart === 1 ? [true, true, false] : [false, true, true])
      expect(done.item.stageOutputs.packageReports?.script_rewrite?.events.join(' ')).toContain('2/2 条段落交接说明')
    } finally { vi.unstubAllEnvs() }
  })

  it.each([false, true])('blocks a product swap at outline or after a single short-form correction (long=%s)', async (long) => {
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'skill-1')
    try {
      const script = '撕开一袋清香蒸炒酱，拿起这款清香蒸炒酱，手拿清香蒸炒酱，点小黄车下单。'
      const beats = Array.from({ length: long ? 20 : 1 }, (_, i) => ({ beatIndex: i + 1, visualAction: '拿出酱包', dialogue: script, durationSec: 12 }))
      db.items = [itemRow(0, { stageOutputs: { script_analysis: { fullScriptText: script, beats, estimatedDurationSec: beats.length * 12 }, script_rewrite: { title: '保留旧稿', scenes: [scene('清香蒸炒酱')] } } })]
      serviceMock.resolveWorkflowSkill.mockResolvedValue({ ...skill(), persistedPackage: true, packageOrigin: 'stored',
        skillPackage: { files: { 'SKILL.md': 'prompt', 'references/A.md': 'ref' }, instructions: 'prompt', frontmatter: {} } })
      const args = { workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_rewrite' as const, forceRerun: true }
      await runBatchItemStage({ ...args, stageParamsOverride: { replaceProduct: false, isCommerceVideo: true, selectedSourceProducts: ['清香蒸炒酱'], targetDurationSec: beats.length * 12 } })
      const { payload, id } = db.tasks[0]
      llmMock.runModelGatewayTextCompletion.mockResolvedValueOnce({ content: JSON.stringify(long ? { propRenameMap: { 清香蒸炒酱: '老鸭汤' } } : { scenes: [scene('老鸭汤')] }) })
      const done = await runBatchItemStage({ ...args, taskId: id, executionKey: payload.executionKey, stageParamsOverride: payload.stageParamsOverride })
      expect(done.item.errorMessage).toContain(long ? '总纲商品保护' : '终稿商品保护')
      expect(done.item.stageStates.script_rewrite.qcStatus).toBe('failed')
      expect(done.item.stageOutputs.packageReports?.script_rewrite?.issues[0]).toContain('清香蒸炒酱')
      expect(done.item.stageOutputs.script_rewrite?.title).toBe('保留旧稿')
      expect(llmMock.runModelGatewayTextCompletion).toHaveBeenCalledTimes(2)
      expect(llmMock.runModelGatewayTextCompletion.mock.calls[0][0].messages[1].content).toContain('replaceProduct=false')
    } finally { vi.unstubAllEnvs() }
  })

  it('keeps the original queue, model and review path for an opted-in stored package', async () => {
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'skill-1')
    try {
      const files = { 'SKILL.md': 'prompt', 'references/A.md': '必读事实', 'references/B.md': '按需事实' }
      serviceMock.resolveWorkflowSkill.mockResolvedValue({ ...skill(), persistedPackage: true,
        skillPackage: { files, instructions: 'prompt', skillMd: 'prompt', dirName: 'test', frontmatter: { name: 'test', stage: 'script_rewrite' } },
      })
      const args = { workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_rewrite' as const }
      const option = { id: 'skill-1', version: 3, paths: ['references/A.md'], limit: 4, instruction: '保留商品' }
      await expect(runBatchItemStage({ ...args, stageParamsOverride: { packageAgentV2: { ...option, version: 2 } } as any })).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
      expect(submitMock.submitTask).not.toHaveBeenCalled()
      const start = await runBatchItemStage({ ...args, stageParamsOverride: { packageAgentV2: option } as any })
      expect(start.outcome).toBe('running')
      const payload = db.tasks[0].payload
      expect(payload.stageParamsOverride.packageAgentV2).toEqual(option)
      llmMock.runModelGatewayTextCompletion.mockResolvedValueOnce({ content: '<｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke name="read_skill_file"><｜｜DSML｜｜ parameter name="path" string="true">references/B.md</｜｜DSML｜｜ parameter></｜｜DSML｜｜ invoke></｜｜DSML｜｜ calls>' })
      const done = await runBatchItemStage({ ...args, stageParamsOverride: payload.stageParamsOverride, executionKey: payload.executionKey, taskId: db.tasks[0].id })
      expect(done.item.errorMessage).toBeFalsy()
      expect(done.outcome).toBe('waiting_review')
      expect(done.item.stageOutputs.packageReports?.script_rewrite?.turns).toHaveLength(2)
      expect(done.item.stageOutputs.script_rewrite?.scenes).toHaveLength(1)
      expect(llmMock.runModelGatewayTextCompletion.mock.calls[0][0].messages[0].content).toContain('必读事实')
      expect(llmMock.runModelGatewayTextCompletion.mock.calls[1][0].messages[1].content).toContain('按需事实')
    } finally { vi.unstubAllEnvs() }
  })

  it('parks an unanswered package question without approving the previous artifact and resumes through the same worker', async () => {
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'skill-1')
    try {
      const files = { 'SKILL.md': 'prompt', 'references/A.md': '参考事实' }
      serviceMock.resolveWorkflowSkill.mockResolvedValue({ ...skill(), persistedPackage: true,
        skillPackage: { files, instructions: 'prompt', skillMd: 'prompt', dirName: 'test', frontmatter: { name: 'test', stage: 'script_rewrite' } },
      })
      const args = { workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_rewrite' as const }
      const option = { id: 'skill-1', version: 3, paths: [], limit: 4, instruction: '' }
      const work = async (opts: object) => {
        await runBatchItemStage({ ...args, stageParamsOverride: { packageAgentV2: opts } as any })
        const task = db.tasks.at(-1)
        return runBatchItemStage({ ...args, stageParamsOverride: task.payload.stageParamsOverride, executionKey: task.payload.executionKey, taskId: task.id })
      }
      llmMock.runModelGatewayTextCompletion.mockResolvedValueOnce({ content: JSON.stringify({ tool:'ask_user', args:{question:'保留原商品吗？'} }) })
      const paused = await work(option)
      const report = paused.item.stageOutputs.packageReports?.script_rewrite
      expect(report?.question?.text).toBe('保留原商品吗？')
      expect(paused.item.stageStates.script_rewrite.status).toBe('pending')
      expect(paused.item.stageOutputs.script_rewrite).toBeUndefined()
      await expect(reviewBatchItemStage({ ...args,action:'approve' })).rejects.toMatchObject({code:'INVALID_PARAMS'})
      const result = await work({...option,replyTo:report?.question?.id,instruction:'保留原商品'})
      expect(result.item.errorMessage).toBeFalsy()
      expect(result.item.stageStates.script_rewrite.status).toBe('waiting_review')
      expect(result.item.stageOutputs.packageReports?.script_rewrite?.question).toBeUndefined()
      expect(llmMock.runModelGatewayTextCompletion).toHaveBeenCalledTimes(2)
      expect(llmMock.runModelGatewayTextCompletion.mock.calls[1][0].messages[1].content).toContain('保留原商品')
    } finally { vi.unstubAllEnvs() }
  })

  it('queues S1-S4 and returns before invoking the LLM', async () => {
    const result = await runBatchItemStage({ workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_rewrite' })
    expect(result.outcome).toBe('running')
    expect(submitMock.submitTask).toHaveBeenCalledOnce()
    expect(llmMock.runModelGatewayTextCompletion).not.toHaveBeenCalled()
    expect(db.items[0]).toMatchObject({ status: 'running', revision: 2 })
  })

  it('discards a duplicate worker job whose executionKey is stale', async () => {
    db.items = [itemRow(0, { executionKey: 'current', status: 'running', stageStates: { script_rewrite: { status: 'running', taskIds: ['task-current'] } } })]
    const result = await runBatchItemStage({ workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_rewrite', executionKey: 'old', taskId: 'task-old' })
    expect(result.outcome).toBe('skipped')
    expect(prismaMock.batchItem.updateMany).not.toHaveBeenCalled()
    expect(llmMock.runModelGatewayTextCompletion).not.toHaveBeenCalled()
  })

  it('rejects an active non-expired run and recovers a timed-out run without an active task', async () => {
    db.tasks = [{ id: 'active', status: 'processing', targetId: 'item-0' }]
    db.items = [itemRow(0, { executionKey: 'exec', status: 'running', stageStates: { script_rewrite: { status: 'running', taskIds: ['active'], startedAt: new Date().toISOString() } } })]
    await expect(runBatchItemStage({ workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_rewrite' })).rejects.toMatchObject({ code: 'STAGE_ALREADY_RUNNING' })
    db.tasks = []
    db.items[0].stageStates.script_rewrite.startedAt = new Date(Date.now() - 11 * 60 * 1000).toISOString()
    const result = await runBatchItemStage({ workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_rewrite' })
    expect(result.outcome).toBe('running')
    expect(db.items[0].executionKey).not.toBe('exec')
  })

  it('skips a worker whose executionKey changed while its LLM call was in flight', async () => {
    runningItemForRace()
    llmMock.runModelGatewayTextCompletion.mockImplementation(async () => {
      db.items[0].executionKey = 'replacement'
      return { content: JSON.stringify({ scenes: [scene()] }) }
    })
    const result = await runWorkerForRace()
    expect(result.outcome).toBe('skipped')
    expect(db.items[0].stageOutputs.script_rewrite).toBeUndefined()
    expect(db.items[0].executionKey).toBe('replacement')
  })

  it('marks a disabled stage skipped without invoking the LLM', async () => {
    db.runs = [runRow()]
    const templateSnapshot = { ...runRow().templateSnapshot, stages: WORKFLOW_STAGES.map((stage) => ({ stage, label: stage, skillSlug: '', gateMode: 'manual_review', enabled: stage !== 'script_rewrite' })) }
    prismaMock.batchRun.findFirst.mockResolvedValue(runRow({ templateSnapshot }))
    const result = await runBatchItemStage({ workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_rewrite' })
    expect(result.outcome).toBe('skipped')
    expect(db.items[0].stageStates.script_rewrite.status).toBe('skipped')
    expect(llmMock.runModelGatewayTextCompletion).not.toHaveBeenCalled()
  })

  it('executes a legacy template snapshot with missing QC and stage params', async () => {
    db.items = [itemRow(0, { executionKey: 'exec', status: 'running', stageStates: { script_rewrite: { status: 'running', taskIds: ['task-1'], startedAt: new Date().toISOString() } } })]
    db.tasks = [{ id: 'task-1', status: 'processing' }]
    const templateSnapshot = { id: 'legacy', stages: [{ stage: 'script_rewrite', skillSlug: '', gateMode: 'manual_review' }] }
    prismaMock.batchRun.findFirst.mockResolvedValue(runRow({ templateSnapshot }))
    const result = await runBatchItemStage({ workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_rewrite', executionKey: 'exec', taskId: 'task-1' })
    expect(result.outcome).toBe('waiting_review')
    expect(db.items[0].stageOutputs.script_rewrite.scenes).toHaveLength(1)
  })
})

describe('workflow QC correction and model failures', () => {
  function runningItem(previous?: Record<string, unknown>) {
    db.items = [itemRow(0, { executionKey: 'exec', status: 'running',
      stageOutputs: { script_analysis: { fullScriptText: '原始文本', beats: [] }, ...(previous ? { script_rewrite: previous } : {}) },
      stageStates: { script_rewrite: { status: 'running', taskIds: ['task-1'], startedAt: new Date().toISOString() } },
    })]
    db.tasks = [{ id: 'task-1', status: 'processing' }]
  }
  function runWorker() {
    return runBatchItemStage({ workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_rewrite', executionKey: 'exec', taskId: 'task-1' })
  }

  it('invokes the LLM exactly twice and attaches passed QC after one correction', async () => {
    runningItem()
    serviceMock.resolveWorkflowSkill.mockResolvedValue(skill('script_rewrite', { requiredKeywords: ['required'] }))
    llmMock.runModelGatewayTextCompletion
      .mockResolvedValueOnce({ content: JSON.stringify({ scenes: [scene('wrong')] }) })
      .mockResolvedValueOnce({ content: JSON.stringify({ scenes: [scene('required')] }) })
    const result = await runWorker()
    expect(llmMock.runModelGatewayTextCompletion).toHaveBeenCalledTimes(2)
    const correctionPrompt = llmMock.runModelGatewayTextCompletion.mock.calls[1][0].messages.at(-1).content
    expect(correctionPrompt).toContain('requiredKeywords')
    expect(result.outcome).toBe('waiting_review')
    expect(db.items[0].stageOutputs.script_rewrite.qc).toMatchObject({ status: 'passed', retryCount: 1 })
    expect(db.items[0].stageStates.script_rewrite).toMatchObject({ qcStatus: 'passed', attempt: 2, skillVersion: 3, modelKey: 'nori::nori-deepseek' })
  })

  it('keeps the prior approved artifact and uses the worker QC failure sentinel after two failures', async () => {
    const previous = { scenes: [scene('approved')], fullScriptText: 'approved' }
    runningItem(previous)
    serviceMock.resolveWorkflowSkill.mockResolvedValue(skill('script_rewrite', { forbiddenKeywords: ['wrong'] }))
    llmMock.runModelGatewayTextCompletion.mockResolvedValue({ content: JSON.stringify({ scenes: [scene('wrong')] }) })
    const result = await runWorker()
    expect(llmMock.runModelGatewayTextCompletion).toHaveBeenCalledTimes(2)
    expect(result.outcome).toBe('failed')
    expect(result.item.errorMessage).toContain('包含禁用关键词「wrong」')
    expect(db.items[0].stageOutputs.script_rewrite).toEqual(previous)
    expect(db.items[0].stageStates.script_rewrite).toMatchObject({
      qcStatus: 'failed',
      attempt: 2,
      skillVersion: 3,
      qcReport: {
        status: 'failed',
        retryCount: 1,
        violations: [expect.objectContaining({ rule: 'forbiddenKeywords', path: 'scenes' })],
      },
    })
    expect(result.item.stageStates.script_rewrite.qcReport?.violations).toHaveLength(1)
  })

  it('uses edited S1 text and preserves sourceBeatId during worker normalization', async () => {
    runningItem()
    db.items[0].stageOutputs.script_analysis = { fullScriptText: 'old source', editedScriptText: 'edited source', beats: [] }
    llmMock.runModelGatewayTextCompletion.mockResolvedValue({ content: JSON.stringify({ scenes: [{ ...scene(), sourceBeatId: 'beat-7' }] }) })
    const result = await runWorker()
    expect(result.outcome).toBe('waiting_review')
    const prompt = llmMock.runModelGatewayTextCompletion.mock.calls[0][0].messages.at(-1).content
    expect(prompt).toContain('edited source')
    expect(prompt).not.toContain('old source')
    expect(db.items[0].stageOutputs.script_rewrite.scenes[0].sourceBeatId).toBe('beat-7')
  })

  it('fails instead of accepting a repaired but incomplete S2 JSON response', async () => {
    runningItem()
    llmMock.runModelGatewayTextCompletion.mockResolvedValue({ content: '{"scenes":[{"sceneIndex":1,"location":"店"}]}' })
    const result = await runWorker()
    expect(result.outcome).toBe('failed')
    expect(result.item.errorMessage).toContain('缺少 beat')
    expect(llmMock.runModelGatewayTextCompletion).toHaveBeenCalledTimes(2)
    expect(db.items[0].stageOutputs.script_rewrite).toBeUndefined()
  })

  it.each(['system_prompt', 'skill_package'] as const)('passes only the selected S1 instruction source to video analysis (%s)', async (skillSource) => {
    db.items = [itemRow(0, { executionKey: 'exec', currentStage: 'script_analysis', status: 'running', inputPayload: { sourceVideoStorageKey: 'video.mp4' }, stageStates: { script_analysis: { status: 'running', taskIds: ['task-1'] } } })]
    db.tasks = [{ id: 'task-1', status: 'processing' }]
    const build = () => runRow({ templateSnapshot: { ...runRow().templateSnapshot, stageParams: { script_analysis: {skillSource} } } })
    prismaMock.batchRun.findFirst.mockImplementation(async () => build())
    prismaMock.batchRun.findUnique.mockImplementation(async () => build())
    serviceMock.resolveWorkflowSkill.mockResolvedValue({ ...skill('script_analysis'), systemPrompt:'纯提示词', skillPackage:{dirName:'reverse',instructions:'视频反推',skillMd:'视频反推',frontmatter:{name:'reverse',stage:'script_analysis'},files:{'SKILL.md':'视频反推','references/spec.md':'只属于包的参考规则'}} })
    videoMock.understandStorageVideoWithSkill.mockResolvedValueOnce({json:{fullScriptText:'正确',beats:[]},text:'正确',durationSeconds:30,cutHints:[]})
    const result = await runBatchItemStage({workspaceOwnerId:'ws-1',actorId:'ws-1',batchRunId:'run-1',itemId:'item-0',stage:'script_analysis',executionKey:'exec',taskId:'task-1'})
    expect(result.outcome).toBe('waiting_review')
    const sent=videoMock.understandStorageVideoWithSkill.mock.calls[0][0].systemPrompt
    if(skillSource==='system_prompt')expect(sent).toBe('纯提示词')
    else {expect(sent).toContain('视频反推'); expect(sent).toContain('只属于包的参考规则')}
  })

  it('retries S1 video analysis once with concrete QC violations', async () => {
    db.items = [itemRow(0, { executionKey: 'exec', currentStage: 'script_analysis', status: 'running', inputPayload: { sourceVideoStorageKey: 'video.mp4' }, stageStates: { script_analysis: { status: 'running', taskIds: ['task-1'], startedAt: new Date().toISOString() } } })]
    db.tasks = [{ id: 'task-1', status: 'processing' }]
    serviceMock.resolveWorkflowSkill.mockResolvedValue(skill('script_analysis', { requiredKeywords: ['corrected'] }))
    videoMock.understandStorageVideoWithSkill
      .mockResolvedValueOnce({ json: { fullScriptText: 'wrong', beats: [] }, text: 'wrong', durationSeconds: 30, cutHints: [] })
      .mockResolvedValueOnce({ json: { fullScriptText: 'corrected', beats: [] }, text: 'corrected', durationSeconds: 30, cutHints: [] })
    const result = await runBatchItemStage({ workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_analysis', executionKey: 'exec', taskId: 'task-1' })
    expect(result.outcome).toBe('waiting_review')
    expect(videoMock.understandStorageVideoWithSkill).toHaveBeenCalledTimes(2)
    expect(videoMock.understandStorageVideoWithSkill.mock.calls[1][0].userPrompt).toContain('requiredKeywords')
    expect(db.items[0].stageOutputs.script_analysis.qc.retryCount).toBe(1)
  })

  it('dispatches S1 video analysis to Gemini 3.8 Flash when videoUnderstandingModel is gemini-3.8-flash', async () => {
    db.items = [itemRow(0, { executionKey: 'exec', currentStage: 'script_analysis', status: 'running', inputPayload: { sourceVideoStorageKey: 'video.mp4' }, stageStates: { script_analysis: { status: 'running', taskIds: ['task-1'], startedAt: new Date().toISOString() } } })]
    db.tasks = [{ id: 'task-1', status: 'processing' }]
    const buildGeminiRun = () => runRow({
      templateSnapshot: {
        ...runRow().templateSnapshot,
        modelConfig: { videoUnderstandingModel: 'gemini-3.8-flash' },
      },
    })
    prismaMock.batchRun.findFirst.mockImplementation(async () => buildGeminiRun())
    prismaMock.batchRun.findUnique.mockImplementation(async () => buildGeminiRun())
    serviceMock.resolveWorkflowSkill.mockResolvedValue(skill('script_analysis'))
    geminiVideoMock.understandStorageVideoWithGemini.mockResolvedValueOnce({
      fileId: '',
      model: 'openlux::gemini-3.8-flash',
      fps: 1.5,
      durationSeconds: 18,
      cutHints: [4.5],
      text: '{"title":"Gemini解析","summary":"摘要","beats":[{"beatIndex":1,"sceneHeading":"场景1","visualAction":"动作","dialogue":"台词"}]}',
      json: { title: 'Gemini解析', summary: '摘要', beats: [{ beatIndex: 1, sceneHeading: '场景1', visualAction: '动作', dialogue: '台词' }] },
      usage: { inputTokens: 200, outputTokens: 80 },
      incomplete: false,
    })

    const result = await runBatchItemStage({ workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_analysis', executionKey: 'exec', taskId: 'task-1' })
    expect(result.outcome).toBe('waiting_review')
    expect(geminiVideoMock.understandStorageVideoWithGemini).toHaveBeenCalledOnce()
    expect(videoMock.understandStorageVideoWithSkill).not.toHaveBeenCalled()
    expect(db.items[0].stageOutputs.script_analysis.arkModel).toBe('openlux::gemini-3.8-flash')
    expect(db.items[0].stageStates.script_analysis.modelKey).toBe('openlux::gemini-3.8-flash')
  })

  it('fails without a provider fallback when the selected text model is unavailable', async () => {
    runningItem()
    llmMock.runModelGatewayTextCompletion.mockRejectedValue(new Error('provider offline'))
    const result = await runWorker()
    expect(result.outcome).toBe('failed')
    expect(llmMock.runModelGatewayTextCompletion).toHaveBeenCalledOnce()
    expect(db.items[0].errorMessage).toContain('不会自动切换模型')
    expect(submitMock.submitTask).not.toHaveBeenCalled()
  })

  it('normalizes saved S4 durations and rejects stale user revision', async () => {
    db.items = [itemRow(0, { revision: 2, currentStage: 'storyboard', stageOutputs: { script_analysis: { fullScriptText: 'edited', beats: [] } } })]
    const editedOutput = { shots: [{ shotId: 's1', durationSec: 7, videoPrompt: '近景', visualDescription: '近景', referencedAssetIds: [] }] }
    const result = await reviewBatchItemStage({ workspaceOwnerId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'storyboard', action: 'save_draft', editedOutput, expectedRevision: 2 })
    expect(result.item.revision).toBe(3)
    expect([4, 5, 6, 7, 8, 9, 10, 11, 12, 15]).toContain(db.items[0].stageOutputs.storyboard.shots[0].durationSec)
    expect(db.items[0].stageOutputs.storyboard.totalDurationSec).toBe(db.items[0].stageOutputs.storyboard.shots[0].durationSec)
    const cleared = await reviewBatchItemStage({ workspaceOwnerId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'storyboard', action: 'save_draft', editedOutput: { shots: [] }, expectedRevision: 3 })
    expect(cleared.item.revision).toBe(4)
    expect(db.items[0].stageOutputs.storyboard.shots).toEqual([])
    await expect(reviewBatchItemStage({ workspaceOwnerId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'storyboard', action: 'approve', editedOutput: { shots: [] }, expectedRevision: 4 })).rejects.toThrow('非空 shots')
    db.items[0].stageOutputs = { video_gen: {
      modelKey: 'video', aspectRatio: '9:16', resolution: '720p', generateAudio: false, inputMode: 'text', readyCount: 0, totalCount: 1, pendingCount: 0, failedCount: 0,
      shots: [{ shotId: 's1', takes: [{ takeIndex: 0, status: 'ready', videoUrl: 'url', prompt: 'p', modelKey: 'm', inputMode: 'text', aspectRatio: '9:16', resolution: '720p', durationSec: 5, generateAudio: false, submittedAt: new Date().toISOString() }], selectedTakeIndex: 0 }],
    } }
    await expect(selectShotTake({ workspaceOwnerId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', shotId: 's1', takeIndex: 0, expectedRevision: 1 })).rejects.toMatchObject({ code: 'STALE_REVISION', status: 409 })
    expect(db.items[0].stageOutputs.video_gen.shots[0].selectedTakeIndex).toBe(0)
  })
})

describe('workflow advance and sync concurrency', () => {
  it('schedules all candidates in batches with an in-flight peak of at most four', async () => {
    db.items = Array.from({ length: 6 }, (_, index) => itemRow(index))
    let active = 0
    let peak = 0
    submitMock.submitTask.mockImplementation(async ({ targetId, payload }: any) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      const task = { id: `task-${db.tasks.length + 1}`, status: 'queued', targetId, payload }
      db.tasks.push(task)
      return { taskId: task.id }
    })
    const result = await advanceBatchRun({ workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1' })
    expect(peak).toBeLessThanOrEqual(4)
    expect(peak).toBe(4)
    expect(result.executedSteps).toHaveLength(6)
    expect(db.items.every((item) => item.status === 'running')).toBe(true)
  })

  it('does not reschedule non-expired running items during advance', async () => {
    db.items = [itemRow(0, { executionKey: 'exec', status: 'running', stageStates: { script_rewrite: { status: 'running', taskIds: ['task-1'], startedAt: new Date().toISOString() } } })]
    db.tasks = [{ id: 'task-1', status: 'processing' }]
    const result = await advanceBatchRun({ workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1' })
    expect(result.executedSteps).toEqual([])
    expect(submitMock.submitTask).not.toHaveBeenCalled()
  })

  it('clears a text worker executionKey when async S3 output is saved', async () => {
    db.items = [itemRow(0, { executionKey: 'exec', status: 'running' })]
    db.tasks = [{ id: 'task-1', status: 'processing' }]
    db.items[0].currentStage = 'asset_extraction'
    db.items[0].stageStates = { asset_extraction: { status: 'running', taskIds: ['task-1'], startedAt: new Date().toISOString() } }
    serviceMock.resolveWorkflowSkill.mockResolvedValue(skill('asset_extraction'))
    llmMock.runModelGatewayTextCompletion.mockResolvedValue({ content: JSON.stringify({ items: [{ id: 'asset-1', kind: 'character', name: '主角', imagePrompt: 'portrait' }] }) })
    const result = await runBatchItemStage({ workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'asset_extraction', executionKey: 'exec', taskId: 'task-1' })
    expect(result.outcome).toBe('waiting_review')
    expect(db.items[0].executionKey).toBeNull()
    expect(db.items[0].stageOutputs.asset_extraction.items).toHaveLength(1)
  })

  it('recomputes the latest row after a sync CAS conflict without losing another stage save', async () => {
    db.items = [itemRow(0, { executionKey: 'exec', currentStage: 'script_rewrite', status: 'running', stageStates: {
      script_analysis: { status: 'completed' },
      script_rewrite: { status: 'running', taskIds: ['task-1'], startedAt: new Date(Date.now() - 11 * 60 * 1000).toISOString() },
    }, stageOutputs: {
      script_analysis: { sourceMode: 'pasted_script', title: 'old', summary: '', estimatedDurationSec: 30, characters: [], locations: [], props: [], beats: [], fullScriptText: 'old' },
      script_rewrite: { scenes: [scene('keep')] },
    } })]
    const firstUpdate = prismaMock.batchItem.updateMany.getMockImplementation()!
    let injectedSave = false
    prismaMock.batchItem.updateMany.mockImplementation(async (args: any) => {
      if (!injectedSave && args.data.status === 'failed') {
        injectedSave = true
        db.items[0].revision += 1
        db.items[0].stageOutputs.script_rewrite = { scenes: [scene('latest-save')] }
        return { count: 0 }
      }
      return await firstUpdate(args)
    })
    const saved = await reviewBatchItemStage({ workspaceOwnerId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'storyboard', action: 'save_draft', editedOutput: { shots: [{ shotId: 's1', durationSec: 5, videoPrompt: 'x', visualDescription: 'x', referencedAssetIds: [] }] } })
    const syncResult = await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws-1', batchRunId: 'run-1' })
    expect(injectedSave).toBe(true)
    expect(syncResult.changed).toBe(true)
    expect(db.items[0].stageOutputs.script_rewrite.scenes[0].visualAction).toBe('latest-save')
    expect(saved.item.stageOutputs.storyboard?.shots).toHaveLength(1)
  })
})

describe('S1-S4 timeout recovery during sync', () => {
  it('leaves an unexpired text-stage execution completely unchanged', async () => {
    db.items = [itemRow(0, { executionKey: 'exec', status: 'running', stageStates: { script_rewrite: { status: 'running', taskIds: [], startedAt: new Date().toISOString() } } })]
    const before = JSON.stringify(db.items[0])
    const result = await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws-1', batchRunId: 'run-1' })
    expect(result.changed).toBe(false)
    expect(JSON.stringify(db.items[0])).toBe(before)
    expect(prismaMock.batchItem.updateMany).not.toHaveBeenCalled()
  })

  it('fails a timed-out text stage without media changes and clears executionKey', async () => {
    db.items = [itemRow(0, { executionKey: 'exec', status: 'running', stageStates: { script_rewrite: { status: 'running', taskIds: ['gone'], startedAt: new Date(Date.now() - 11 * 60 * 1000).toISOString() } } })]
    const result = await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws-1', batchRunId: 'run-1' })
    expect(result.changed).toBe(true)
    expect(db.items[0]).toMatchObject({ status: 'failed', executionKey: null, currentStage: 'script_rewrite' })
    expect(db.items[0].stageStates.script_rewrite).toMatchObject({ status: 'failed', error: '执行超时或中断，可重试。' })
  })

  it('recovers an expired S5 stage only after its async task has disappeared', async () => {
    db.items = [itemRow(0, { executionKey: 'exec', currentStage: 'video_gen', status: 'running', stageStates: { video_gen: { status: 'running', taskIds: ['video-task'], startedAt: new Date(Date.now() - 11 * 60 * 1000).toISOString() } }, stageOutputs: { video_gen: { shots: [{ shotId: 's1', takes: [{ takeIndex: 0, taskId: 'video-task', status: 'queued' }], selectedTakeIndex: 0 }] } } })]
    db.tasks = [{ id: 'video-task', status: 'processing' }]
    await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws-1', batchRunId: 'run-1' })
    expect(db.items[0]).toMatchObject({ status: 'running', executionKey: 'exec' })
    expect(db.items[0].stageOutputs.video_gen.shots[0].takes[0].status).toBe('processing')
    db.tasks = []
    expect((await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws-1', batchRunId: 'run-1' })).changed).toBe(true)
    expect(db.items[0]).toMatchObject({ status: 'failed', executionKey: null })
  })
})

describe('step revision guard and stageState traceability fields', () => {
  const stepParams = { workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_rewrite' as const }

  it('rejects a step whose expectedRevision is older than the stored revision without queueing anything', async () => {
    db.items = [itemRow(0, { revision: 5 })]
    await expect(runBatchItemStage({ ...stepParams, expectedRevision: 4 })).rejects.toMatchObject({ code: 'STALE_REVISION', status: 409 })
    expect(prismaMock.batchItem.updateMany).not.toHaveBeenCalled()
    expect(submitMock.submitTask).not.toHaveBeenCalled()
    expect(db.items[0]).toMatchObject({ revision: 5, status: 'queued', executionKey: null })
  })

  it('queues normally when expectedRevision matches, and when no expectedRevision is supplied', async () => {
    db.items = [itemRow(0, { revision: 5 })]
    const matched = await runBatchItemStage({ ...stepParams, expectedRevision: 5 })
    expect(matched.outcome).toBe('running')
    expect(submitMock.submitTask).toHaveBeenCalledOnce()

    db.items = [itemRow(0, { revision: 9 })]
    db.tasks = []
    submitMock.submitTask.mockClear()
    const legacy = await runBatchItemStage(stepParams)
    expect(legacy.outcome).toBe('running')
    expect(submitMock.submitTask).toHaveBeenCalledOnce()
  })

  it('does not report a spurious conflict after timeout recovery bumps the revision', async () => {
    db.items = [itemRow(0, {
      revision: 3, executionKey: 'exec', status: 'running',
      stageStates: { script_rewrite: { status: 'running', taskIds: ['gone'], startedAt: new Date(Date.now() - 11 * 60 * 1000).toISOString() } },
    })]
    const result = await runBatchItemStage({ ...stepParams, expectedRevision: 3 })
    expect(result.outcome).toBe('running')
    expect(db.items[0].executionKey).not.toBe('exec')
  })

  it('keeps qcStatus, qcReport, attempt and modelKey when mapping a row, and adds no keys for legacy rows', async () => {
    const { mapBatchItemRow } = await import('@/lib/batch-workflow/service')
    const sampleReport = {
      status: 'failed' as const,
      violations: [{ rule: 'maxChars', message: '资产「许暖」的生图提示词长度 950 超过上限 900。', path: 'items[0].imagePrompt' }],
      retryCount: 1,
      checkedAt: '2026-11-29T00:00:00.000Z',
    }
    const traced = mapBatchItemRow(itemRow(0, {
      stageStates: { script_rewrite: { status: 'waiting_review', skillSlug: 's', qcStatus: 'failed', qcReport: sampleReport, attempt: 2, modelKey: 'model-1' } },
    }) as any)
    expect(traced.stageStates.script_rewrite).toMatchObject({ qcStatus: 'failed', qcReport: sampleReport, attempt: 2, modelKey: 'model-1' })

    const legacy = mapBatchItemRow(itemRow(0, {
      stageStates: { script_rewrite: { status: 'completed', skillSlug: 's', qcStatus: 'bogus', qcReport: { status: 'bogus' }, attempt: 'x' } },
    }) as any)
    expect(legacy.stageStates.script_rewrite).not.toHaveProperty('qcStatus')
    expect(legacy.stageStates.script_rewrite).not.toHaveProperty('qcReport')
    expect(legacy.stageStates.script_rewrite).not.toHaveProperty('attempt')
    expect(legacy.stageStates.script_rewrite).not.toHaveProperty('modelKey')
    expect(legacy.stageStates.script_rewrite).not.toHaveProperty('executionKey')
  })
})

describe('cross-stage executionKey isolation and orphaned running recovery', () => {
  it('preserves S2 executionKey and taskIds when concurrent S3 asset images finish during sync and commits S2 output', async () => {
    db.items = [itemRow(0, {
      currentStage: 'script_rewrite',
      status: 'waiting_review',
      stageStates: {
        ...Object.fromEntries(WORKFLOW_STAGES.map((s) => [s, { status: 'pending', skillSlug: '' }])),
        script_analysis: { status: 'approved', skillSlug: 's1' },
        script_rewrite: { status: 'waiting_review', skillSlug: 's2' },
        asset_extraction: { status: 'waiting_review', skillSlug: 's3', taskIds: ['img-task-1'] },
      },
      stageOutputs: {
        script_analysis: { fullScriptText: '山药棒原稿', beats: [] },
        script_rewrite: { scenes: [scene('old-51-scenes')] },
        asset_extraction: {
          styleBible: '写实', colorPalette: '暖色', lightingDirection: '自然光',
          totalCount: 1, readyCount: 0, pendingCount: 1, failedCount: 0,
          items: [{
            id: 'a1', kind: 'prop', name: '山药棒', aliases: [], roleOrUsage: '商品', description: '山药棒',
            imagePrompt: '山药棒静物', aspectRatio: '1:1', status: 'processing',
            toolboxAssetId: 'tb-img-1', taskId: 'img-task-1', imageUrl: null, storageKey: null, materialId: null, errorMessage: null,
            versions: [{
              versionIndex: 1, source: 'generated', status: 'processing',
              toolboxAssetId: 'tb-img-1', taskId: 'img-task-1', imageUrl: null, storageKey: null, materialId: null,
              prompt: '山药棒静物', modelKey: 'img-m', aspectRatio: '1:1', resolution: '1K', errorMessage: null, createdAt: new Date().toISOString(),
            }],
            selectedVersionIndex: 0,
          }],
        },
      },
    })]

    // 1. User starts S2 rewrite
    const started = await runBatchItemStage({
      workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'script_rewrite',
    })
    expect(started.outcome).toBe('running')
    const s2ExecKey = db.items[0].executionKey
    const s2TaskId = db.items[0].stageStates.script_rewrite.taskIds[0]
    expect(s2ExecKey).toBeTruthy()
    expect(db.items[0].stageStates.script_rewrite.executionKey).toBe(s2ExecKey)
    expect(s2TaskId).toBeTruthy()
    db.tasks = [
      { id: s2TaskId, status: 'processing' },
      { id: 'img-task-1', status: 'completed' },
    ]
    prismaMock.frameosToolboxAsset.findMany.mockResolvedValue([
      { id: 'tb-img-1', status: 'ready', resultUrl: 'tos://yam-stick.png', materialId: 'mat-yam', errorMessage: null, params: {}, updatedAt: new Date() },
    ])

    // 2. While S2 LLM is in flight, polling invokes syncBatchItemTaskStatuses as S3 image becomes ready
    llmMock.runModelGatewayTextCompletion.mockImplementationOnce(async () => {
      const syncRes = await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0' })
      expect(syncRes.changed).toBe(true)
      // S3 image updated, yet S2 executionKey, stage executionKey, taskIds, currentStage, status are all intact!
      expect(db.items[0].stageOutputs.asset_extraction.items[0]).toMatchObject({ status: 'ready', imageUrl: 'tos://yam-stick.png' })
      expect(db.items[0].executionKey).toBe(s2ExecKey)
      expect(db.items[0].stageStates.script_rewrite.executionKey).toBe(s2ExecKey)
      expect(db.items[0].stageStates.script_rewrite.taskIds).toEqual([s2TaskId])
      expect(db.items[0].currentStage).toBe('script_rewrite')
      expect(db.items[0].status).toBe('running')
      return { content: JSON.stringify({ scenes: [scene('new-rewritten-script')] }) }
    })

    // 3. Worker finishes S2 and commits new script instead of skipping
    const finished = await runBatchItemStage({
      workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0',
      stage: 'script_rewrite', executionKey: s2ExecKey, taskId: s2TaskId,
    })
    expect(finished.outcome).toBe('waiting_review')
    expect(db.items[0].stageOutputs.script_rewrite.scenes[0].visualAction).toBe('new-rewritten-script')
    expect(db.items[0].stageStates.script_rewrite.status).toBe('waiting_review')
    expect(db.items[0].executionKey).toBeNull()
    expect(db.items[0].stageStates.script_rewrite.executionKey).toBeNull()
  })

  it('transitions S3 from running to waiting_review without clobbering a concurrently running S2', async () => {
    db.items = [itemRow(0, {
      executionKey: 'exec-s2',
      currentStage: 'script_rewrite',
      status: 'running',
      stageStates: {
        ...Object.fromEntries(WORKFLOW_STAGES.map((s) => [s, { status: 'pending', skillSlug: '' }])),
        script_rewrite: { status: 'running', executionKey: 'exec-s2', taskIds: ['task-s2'], startedAt: new Date().toISOString() },
        asset_extraction: { status: 'running', taskIds: ['img-task-1'], startedAt: new Date().toISOString() },
      },
      stageOutputs: {
        script_analysis: { fullScriptText: '原稿', beats: [] },
        asset_extraction: {
          styleBible: '写实', colorPalette: '', lightingDirection: '',
          totalCount: 1, readyCount: 0, pendingCount: 1, failedCount: 0,
          items: [{
            id: 'a1', kind: 'character', name: '主角', aliases: [], roleOrUsage: '', description: '',
            imagePrompt: 'p', aspectRatio: '9:16', status: 'processing',
            toolboxAssetId: 'tb-img-1', taskId: 'img-task-1', imageUrl: null, storageKey: null, materialId: null, errorMessage: null,
            versions: [{
              versionIndex: 1, source: 'generated', status: 'processing',
              toolboxAssetId: 'tb-img-1', taskId: 'img-task-1', imageUrl: null, storageKey: null, materialId: null,
              prompt: 'p', modelKey: 'm', aspectRatio: '9:16', resolution: '1K', errorMessage: null, createdAt: new Date().toISOString(),
            }],
            selectedVersionIndex: 0,
          }],
        },
      },
    })]
    db.tasks = [
      { id: 'task-s2', status: 'processing' },
      { id: 'img-task-1', status: 'completed' },
    ]
    prismaMock.frameosToolboxAsset.findMany.mockResolvedValue([
      { id: 'tb-img-1', status: 'ready', resultUrl: 'tos://hero.png', materialId: 'mat-hero', errorMessage: null, params: {}, updatedAt: new Date() },
    ])

    const syncRes = await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0' })
    expect(syncRes.changed).toBe(true)
    expect(db.items[0].stageStates.asset_extraction.status).toBe('waiting_review')
    expect(db.items[0].stageStates.asset_extraction.taskIds).toEqual([])
    expect(db.items[0].executionKey).toBe('exec-s2')
    expect(db.items[0].currentStage).toBe('script_rewrite')
    expect(db.items[0].status).toBe('running')
    expect(db.items[0].stageStates.script_rewrite).toMatchObject({ status: 'running', executionKey: 'exec-s2', taskIds: ['task-s2'] })
  })

  it('preserves S4 executionKey when a concurrent S5 video take settles during sync', async () => {
    db.items = [itemRow(0, {
      executionKey: 'exec-s4',
      currentStage: 'storyboard',
      status: 'running',
      stageStates: {
        ...Object.fromEntries(WORKFLOW_STAGES.map((s) => [s, { status: 'pending', skillSlug: '' }])),
        storyboard: { status: 'running', executionKey: 'exec-s4', taskIds: ['task-s4'], startedAt: new Date().toISOString() },
        video_gen: { status: 'running', taskIds: ['vid-task-1'], startedAt: new Date().toISOString() },
      },
      stageOutputs: {
        script_analysis: { fullScriptText: '原稿', beats: [] },
        video_gen: {
          modelKey: 'v', aspectRatio: '9:16', resolution: '480p', generateAudio: false, inputMode: 'text',
          totalCount: 1, readyCount: 0, pendingCount: 1, failedCount: 0,
          shots: [{
            shotId: 's1', shotIndex: 1, title: 'S1', durationSec: 5, prompt: 'p', referencedAssetIds: [],
            takes: [{ takeIndex: 0, status: 'processing', assetId: 'tb-vid-1', taskId: 'vid-task-1', videoUrl: null }],
            selectedTakeIndex: 0,
          }],
        },
      },
    })]
    db.tasks = [
      { id: 'task-s4', status: 'processing' },
      { id: 'vid-task-1', status: 'completed' },
    ]
    prismaMock.frameosToolboxAsset.findMany.mockResolvedValue([
      { id: 'tb-vid-1', status: 'ready', resultUrl: 'tos://shot1.mp4', materialId: 'mat-v1', errorMessage: null, params: {}, updatedAt: new Date() },
    ])

    const syncRes = await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0' })
    expect(syncRes.changed).toBe(true)
    expect(db.items[0].stageStates.video_gen.status).toBe('waiting_review')
    expect(db.items[0].executionKey).toBe('exec-s4')
    expect(db.items[0].currentStage).toBe('storyboard')
    expect(db.items[0].status).toBe('running')
    expect(db.items[0].stageStates.storyboard.taskIds).toEqual(['task-s4'])
  })

  it('allows S2 to commit via its per-stage executionKey even if another stage concurrently updated item.executionKey', async () => {
    db.items = [itemRow(0, {
      executionKey: 'exec-s2',
      currentStage: 'script_rewrite',
      status: 'running',
      stageStates: {
        ...Object.fromEntries(WORKFLOW_STAGES.map((s) => [s, { status: 'pending', skillSlug: '' }])),
        script_rewrite: { status: 'running', executionKey: 'exec-s2', taskIds: ['task-s2'], startedAt: new Date().toISOString() },
      },
    })]
    db.tasks = [{ id: 'task-s2', status: 'processing' }]
    llmMock.runModelGatewayTextCompletion.mockImplementationOnce(async () => {
      // Simulate another stage (S5) starting concurrently and claiming item.executionKey
      db.items[0].executionKey = 'exec-s5'
      db.items[0].currentStage = 'video_gen'
      db.items[0].stageStates.video_gen = { status: 'running', executionKey: 'exec-s5', taskIds: ['task-s5'], startedAt: new Date().toISOString() }
      return { content: JSON.stringify({ scenes: [scene('isolated-s2')] }) }
    })

    const res = await runBatchItemStage({
      workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0',
      stage: 'script_rewrite', executionKey: 'exec-s2', taskId: 'task-s2',
    })
    expect(res.outcome).toBe('waiting_review')
    expect(db.items[0].stageOutputs.script_rewrite.scenes[0].visualAction).toBe('isolated-s2')
    expect(db.items[0].stageStates.script_rewrite.status).toBe('waiting_review')
    expect(db.items[0].stageStates.script_rewrite.executionKey).toBeNull()
    // S5's item-level executionKey and running status are preserved untouched
    expect(db.items[0].executionKey).toBe('exec-s5')
    expect(db.items[0].currentStage).toBe('video_gen')
    expect(db.items[0].status).toBe('running')
  })

  it('still skips an older S2 worker when a newer S2 run replaced stageStates.script_rewrite.executionKey', async () => {
    db.items = [itemRow(0, {
      executionKey: 'exec-s2-old',
      currentStage: 'script_rewrite',
      status: 'running',
      stageStates: {
        ...Object.fromEntries(WORKFLOW_STAGES.map((s) => [s, { status: 'pending', skillSlug: '' }])),
        script_rewrite: { status: 'running', executionKey: 'exec-s2-old', taskIds: ['task-old'], startedAt: new Date().toISOString() },
      },
    })]
    db.tasks = [{ id: 'task-old', status: 'processing' }]
    llmMock.runModelGatewayTextCompletion.mockImplementationOnce(async () => {
      db.items[0].executionKey = 'exec-s2-new'
      db.items[0].stageStates.script_rewrite.executionKey = 'exec-s2-new'
      db.items[0].stageStates.script_rewrite.taskIds = ['task-new']
      return { content: JSON.stringify({ scenes: [scene('stale-s2')] }) }
    })

    const res = await runBatchItemStage({
      workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0',
      stage: 'script_rewrite', executionKey: 'exec-s2-old', taskId: 'task-old',
    })
    expect(res.outcome).toBe('skipped')
    expect(db.items[0].stageOutputs.script_rewrite).toBeUndefined()
    expect(db.items[0].stageStates.script_rewrite.executionKey).toBe('exec-s2-new')
  })

  it('heals an orphaned running text stage whose executionKey was cleared or whose worker task already completed without commit', async () => {
    // Case A: Exact "山药棒" stuck state — status='running', executionKey=null, taskIds=[]
    db.items = [itemRow(0, {
      executionKey: null,
      currentStage: 'script_rewrite',
      status: 'running',
      stageStates: {
        ...Object.fromEntries(WORKFLOW_STAGES.map((s) => [s, { status: 'pending', skillSlug: '' }])),
        script_rewrite: { status: 'running', taskIds: [], startedAt: new Date().toISOString() },
      },
      stageOutputs: {
        script_analysis: { fullScriptText: '原稿', beats: [] },
        script_rewrite: { scenes: [scene('keep-prior-51-scenes')] },
      },
    })]
    const resA = await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0' })
    expect(resA.changed).toBe(true)
    expect(db.items[0].status).toBe('failed')
    expect(db.items[0].stageStates.script_rewrite.status).toBe('failed')
    expect(db.items[0].stageOutputs.script_rewrite.scenes[0].visualAction).toBe('keep-prior-51-scenes')

    // Case B: Worker task already COMPLETED in DB (e.g. skipped write) while stage stayed running
    db.items = [itemRow(0, {
      executionKey: 'exec-s2',
      currentStage: 'script_rewrite',
      status: 'running',
      stageStates: {
        ...Object.fromEntries(WORKFLOW_STAGES.map((s) => [s, { status: 'pending', skillSlug: '' }])),
        script_rewrite: { status: 'running', executionKey: 'exec-s2', taskIds: ['task-done'], startedAt: new Date().toISOString() },
      },
    })]
    db.tasks = [{ id: 'task-done', status: 'completed' }]
    const resB = await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0' })
    expect(resB.changed).toBe(true)
    expect(db.items[0]).toMatchObject({ status: 'failed', executionKey: null, currentStage: 'script_rewrite' })
    expect(db.items[0].stageStates.script_rewrite).toMatchObject({ status: 'failed', taskIds: [], executionKey: null })
  })

  it('still clears executionKey when S3 itself owns executionKey and settles with no other running stage', async () => {
    db.items = [itemRow(0, {
      executionKey: 'exec-s3',
      currentStage: 'asset_extraction',
      status: 'running',
      stageStates: {
        ...Object.fromEntries(WORKFLOW_STAGES.map((s) => [s, { status: 'pending', skillSlug: '' }])),
        asset_extraction: { status: 'running', executionKey: 'exec-s3', taskIds: ['img-task-1'], startedAt: new Date().toISOString() },
      },
      stageOutputs: {
        asset_extraction: {
          styleBible: '写实', colorPalette: '', lightingDirection: '',
          totalCount: 1, readyCount: 0, pendingCount: 1, failedCount: 0,
          items: [{
            id: 'a1', kind: 'prop', name: '山药棒', aliases: [], roleOrUsage: '', description: '',
            imagePrompt: 'p', aspectRatio: '1:1', status: 'processing',
            toolboxAssetId: 'tb-img-1', taskId: 'img-task-1', imageUrl: null, storageKey: null, materialId: null, errorMessage: null,
            versions: [{
              versionIndex: 1, source: 'generated', status: 'processing',
              toolboxAssetId: 'tb-img-1', taskId: 'img-task-1', imageUrl: null, storageKey: null, materialId: null,
              prompt: 'p', modelKey: 'm', aspectRatio: '1:1', resolution: '1K', errorMessage: null, createdAt: new Date().toISOString(),
            }],
            selectedVersionIndex: 0,
          }],
        },
      },
    })]
    db.tasks = [{ id: 'img-task-1', status: 'completed' }]
    prismaMock.frameosToolboxAsset.findMany.mockResolvedValue([
      { id: 'tb-img-1', status: 'ready', resultUrl: 'tos://yam.png', materialId: 'mat-1', errorMessage: null, params: {}, updatedAt: new Date() },
    ])

    const res = await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0' })
    expect(res.changed).toBe(true)
    expect(db.items[0]).toMatchObject({ status: 'waiting_review', currentStage: 'asset_extraction', executionKey: null })
    expect(db.items[0].stageStates.asset_extraction).toMatchObject({ status: 'waiting_review', taskIds: [], executionKey: null })
  })
})

describe('S4 DeepSeek-Flash empty-content P0/P1 fixes', () => {
  it('forwards maxTokens in callWorkflowLlmJson, fixes DeepSeek empty-content copy, and splits chunk in half on reasoning exhaustion', async () => {
    const baseStages = WORKFLOW_STAGES.map((stage) => ({
      stage,
      enabled: true,
      skillSlug: `skill-${stage}`,
      options: {},
    }))
    db.runs = [{
      id: 'run-ds',
      userId: 'ws-1',
      workspaceId: 'ws-1',
      title: 'DeepSeek S4 Run',
      track: 'short_drama_commerce',
      status: 'draft',
      modelConfig: {
        textModelKey: 'openlux::deepseek-v4.1-flash',
        imageModelKey: 'nori::nori-image-fast',
        videoModelKey: 'nori::wan3.0',
        videoAspectRatio: '9:16',
        videoDurationSeconds: 5,
      },
      templateSnapshot: {
        stages: baseStages,
        stageParams: {},
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    }]
    prismaMock.batchRun.findFirst.mockImplementation(async () => ({ ...db.runs[0], items: db.items }))
    prismaMock.batchRun.findUnique.mockImplementation(async () => ({ ...db.runs[0], items: db.items }))
    prismaMock.batchRun.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      ...db.runs[0],
      ...data,
      items: db.items,
    }))
    prismaMock.batchItem.findFirst.mockImplementation(async () => db.items[0] || null)
    prismaMock.batchItem.findUnique.mockImplementation(async () => db.items[0] || null)
    prismaMock.batchItem.updateMany.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      db.items[0] = { ...db.items[0], ...data, revision: (db.items[0].revision || 0) + 1 }
      return { count: 1 }
    })

    const scenes8 = Array.from({ length: 8 }, (_, idx) => ({
      sceneIndex: idx + 1,
      location: `场景${idx + 1}`,
      durationSec: 15,
      visualAction: `动作 ${idx + 1}`,
      dialogue: `台词 ${idx + 1}`,
    }))
    db.items = [itemRow(0, {
      batchRunId: 'run-ds',
      currentStage: 'storyboard',
      status: 'running',
      executionKey: 'exec-ds',
      stageStates: {
        ...Object.fromEntries(WORKFLOW_STAGES.map((s) => [s, { status: 'approved', skillSlug: `skill-${s}` }])),
        storyboard: { status: 'running', skillSlug: 'skill-storyboard', executionKey: 'exec-ds', taskIds: ['task-ds'] },
      },
      stageOutputs: {
        script_analysis: { fullScriptText: '剧本', beats: [] },
        script_rewrite: { title: '测试', scenes: scenes8 },
        asset_extraction: { items: [], totalCount: 0, readyCount: 0, pendingCount: 0, failedCount: 0 },
      },
    })]
    serviceMock.resolveWorkflowSkill.mockResolvedValue({
      id: 'skill-s4',
      slug: 'skill-storyboard',
      name: 'S4 Skill',
      stage: 'storyboard',
      systemPrompt: 'sys',
      fewShotExamples: [],
      qcRules: {},
      version: 1,
    })

    const seenMaxTokens: Array<number | undefined> = []
    llmMock.runModelGatewayTextCompletion.mockImplementation(async (req: { options?: { maxTokens?: number }; messages?: Array<{ role?: string; content?: string }> }) => {
      seenMaxTokens.push(req.options?.maxTokens)
      const userText = req.messages?.find((m) => m.role === 'user')?.content || ''
      const sceneCount = (userText.match(/"sceneIndex":/g) || []).length
      if (sceneCount >= 4) {
        return {
          model: 'deepseek-v4.1-flash',
          content: '',
          choices: [{ finish_reason: 'length', message: { content: '', reasoning_content: '很长的思考...' } }],
          usage: { prompt_tokens: 100, completion_tokens: 8192 },
        }
      }
      const matchedIndices = Array.from(userText.matchAll(/"sceneIndex":\s*(\d+)/g)).map((m) => Number(m[1]))
      const shots = matchedIndices.map((sceneIndex, i) => ({
        shotId: `shot_${sceneIndex}_${i}`,
        shotIndex: i + 1,
        sceneIndex,
        title: `镜${sceneIndex}`,
        durationSec: 15,
        shotType: '中景',
        cameraMovement: '固定',
        visualDescription: `画面 ${sceneIndex}`,
        videoPrompt: `视频提示词 ${sceneIndex}`,
        inputMode: 'text',
        referencedAssetIds: [],
      }))
      return {
        model: 'deepseek-v4.1-flash',
        content: JSON.stringify({ shots }),
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ shots }) } }],
        usage: { prompt_tokens: 100, completion_tokens: 500 },
      }
    })

    const res = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-ds',
      itemId: 'item-0',
      stage: 'storyboard',
      executionKey: 'exec-ds',
      taskId: 'task-ds',
    })

    expect(seenMaxTokens.some((t) => typeof t === 'number' && t >= 8000)).toBe(true)
    expect(res.outcome, String(db.items[0].errorMessage)).toBe('waiting_review')
    expect(db.items[0].stageOutputs.storyboard.shots).toHaveLength(8)

    db.items[0].stageStates.storyboard = { status: 'running', skillSlug: 'skill-storyboard', executionKey: 'exec-ds-2', taskIds: ['task-ds-2'] }
    db.items[0].executionKey = 'exec-ds-2'
    llmMock.runModelGatewayTextCompletion.mockResolvedValue({
      model: 'deepseek-v4.1-flash',
      content: '',
      choices: [{ finish_reason: 'length', message: { content: '', reasoning_content: '思考过长...' } }],
      usage: { prompt_tokens: 100, completion_tokens: 8192 },
    })
    const failedRes = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-ds',
      itemId: 'item-0',
      stage: 'storyboard',
      executionKey: 'exec-ds-2',
      taskId: 'task-ds-2',
    })
    expect(failedRes.outcome).toBe('failed')
    expect(db.items[0].errorMessage).toContain('非深度思考文本模型（如 Gemini Flash）')
    expect(db.items[0].errorMessage).not.toContain('如 DeepSeek v4.1')
  })
})

describe('S4 contractVersion chunk duration budget retry and 1-2s trim', () => {
  function setup1582StoryboardItem() {
    const beats = [
      ...[2, 2, 4, 4, 6, 4].map((durationSec, idx) => ({
        beatIndex: idx + 1,
        sceneHeading: '第一场｜客厅',
        action: `动作 ${idx + 1}`,
        dialogue: `台词 ${idx + 1}`,
        durationSec,
        explicitTiming: true,
        startSec: 0,
        endSec: durationSec,
      })),
      ...[6, 5, 5, 6].map((durationSec, idx) => ({
        beatIndex: idx + 7,
        sceneHeading: '第二场｜卧室',
        action: `动作 ${idx + 7}`,
        dialogue: `台词 ${idx + 7}`,
        durationSec,
        explicitTiming: true,
        startSec: 0,
        endSec: durationSec,
      })),
    ]
    db.items = [
      itemRow(0, {
        currentStage: 'storyboard',
        stageStates: {
          script_analysis: { status: 'approved' },
          script_rewrite: { status: 'failed' },
          asset_extraction: { status: 'approved' },
          storyboard: { status: 'pending' },
        },
        stageOutputs: {
          script_analysis: {
            title: '158.2',
            fullScriptText: '测试剧本',
            beats,
          },
          asset_extraction: { items: [] },
        },
      }),
    ]
  }

  it('retries attempt=0 fragmentation/over-budget in contractVersion=2 instead of throwing PackageFormatError immediately', async () => {
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'skill-1')
    try {
      const instructions = 'Storyboard contract v2'
      serviceMock.resolveWorkflowSkill.mockResolvedValue({
        ...skill('storyboard'),
        version: 2,
        persistedPackage: true,
        packageOrigin: 'stored',
        skillPackage: { files: { 'SKILL.md': instructions }, instructions, frontmatter: {} },
      })
      setup1582StoryboardItem()
      const args = {
        workspaceOwnerId: 'ws-1',
        actorId: 'ws-1',
        batchRunId: 'run-1',
        itemId: 'item-0',
        stage: 'storyboard' as const,
        skillIdOverride: 'skill-1',
      }
      let chunk1Calls = 0
      const chunk1Prompts: string[] = []
      llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
        const userText = String(messages.at(-1)?.content || '')
        if (userText.startsWith('{"ranges"')) {
          const { ranges } = JSON.parse(userText)
          return {
            content: JSON.stringify({
              plan: ranges.map(({ start, end, units }: { start: number; end: number; units?: Array<{ dialogue?: string }> }) => ({
                start,
                end,
                opening: '开场',
                closing: '收尾',
                design: '连贯合并',
                quote: units?.[0]?.dialogue || `台词 ${start}`,
              })),
            }),
          }
        }
        const units = JSON.parse(userText.split('\n').find((l: string) => l.startsWith('[{')) || '[]')
        const start = units[0]?.beatIndex ?? units[0]?.sceneIndex
        if (start === 1) {
          chunk1Calls += 1
          chunk1Prompts.push(userText)
          if (chunk1Calls === 1) {
            // 7 shots > fragmentationRetryCap (6), total = 28s > 25s budget
            const sevenShots = [4, 4, 4, 4, 4, 4, 4].map((durationSec, idx) => ({
              shotId: `s${idx + 1}`,
              shotIndex: idx + 1,
              sceneIndex: Math.min(6, idx + 1),
              durationSec,
              videoPrompt: `片段 ${idx + 1}`,
              referencedAssetIds: [],
            }))
            return { content: JSON.stringify({ shots: sevenShots }) }
          }
          const mergedShots = [
            { shotId: 's1', shotIndex: 1, sceneIndex: 1, sceneEndIndex: 2, durationSec: 8, videoPrompt: '合并1-2', referencedAssetIds: [] },
            { shotId: 's2', shotIndex: 2, sceneIndex: 3, sceneEndIndex: 4, durationSec: 7, videoPrompt: '合并3-4', referencedAssetIds: [] },
            { shotId: 's3', shotIndex: 3, sceneIndex: 5, sceneEndIndex: 6, durationSec: 7, videoPrompt: '合并5-6', referencedAssetIds: [] },
          ]
          return { content: JSON.stringify({ shots: mergedShots }) }
        }
        return {
          content: JSON.stringify({
            shots: units.map(({ sceneIndex: n, durationSec }: { sceneIndex: number; durationSec: number }) => ({
              shotId: `s${n}`,
              shotIndex: n,
              sceneIndex: n,
              durationSec,
              videoPrompt: `片段 ${n}`,
              referencedAssetIds: [],
            })),
          }),
        }
      })

      await runBatchItemStage({
        ...args,
        stageParamsOverride: {
          packageAgentV2: { id: 'skill-1', version: 2, limit: 16, paths: [], instruction: '', planBoard: true, parallelScenes: true },
        } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'],
      })
      const { id, payload } = db.tasks.at(-1)
      const res = await runBatchItemStage({
        ...args,
        taskId: id,
        executionKey: payload.executionKey,
        stageParamsOverride: payload.stageParamsOverride,
      })
      expect(chunk1Calls).toBe(2)
      expect(chunk1Prompts[1]).toContain('超过本段预算 25 秒')
      expect(chunk1Prompts[1]).toContain('19–25 秒')
      expect(res.outcome).toBe('waiting_review')
      expect(res.item.stageOutputs.storyboard?.shots).toHaveLength(7)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('throws PackageFormatError when attempt=1 still returns 6 shots / 27s over 25s budget', async () => {
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'skill-1')
    try {
      const instructions = 'Storyboard contract v2'
      serviceMock.resolveWorkflowSkill.mockResolvedValue({
        ...skill('storyboard'),
        version: 2,
        persistedPackage: true,
        packageOrigin: 'stored',
        skillPackage: { files: { 'SKILL.md': instructions }, instructions, frontmatter: {} },
      })
      setup1582StoryboardItem()
      const args = {
        workspaceOwnerId: 'ws-1',
        actorId: 'ws-1',
        batchRunId: 'run-1',
        itemId: 'item-0',
        stage: 'storyboard' as const,
        skillIdOverride: 'skill-1',
      }
      let chunk1Calls = 0
      llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
        const userText = String(messages.at(-1)?.content || '')
        if (userText.startsWith('{"ranges"')) {
          const { ranges } = JSON.parse(userText)
          return {
            content: JSON.stringify({
              plan: ranges.map(({ start, end, units }: { start: number; end: number; units?: Array<{ dialogue?: string }> }) => ({
                start,
                end,
                opening: '开场',
                closing: '收尾',
                design: '连贯合并',
                quote: units?.[0]?.dialogue || `台词 ${start}`,
              })),
            }),
          }
        }
        const units = JSON.parse(userText.split('\n').find((l: string) => l.startsWith('[{')) || '[]')
        const start = units[0]?.beatIndex ?? units[0]?.sceneIndex
        if (start === 1) {
          chunk1Calls += 1
          const sevenShots = [4, 4, 4, 4, 4, 4, 4].map((durationSec, idx) => ({
            shotId: `s${idx + 1}`,
            shotIndex: idx + 1,
            sceneIndex: Math.min(6, idx + 1),
            durationSec,
            videoPrompt: `片段 ${idx + 1}`,
            referencedAssetIds: [],
          }))
          return { content: JSON.stringify({ shots: sevenShots }) }
        }
        return {
          content: JSON.stringify({
            shots: units.map(({ sceneIndex: n, durationSec }: { sceneIndex: number; durationSec: number }) => ({
              shotId: `s${n}`,
              shotIndex: n,
              sceneIndex: n,
              durationSec,
              videoPrompt: `片段 ${n}`,
              referencedAssetIds: [],
            })),
          }),
        }
      })

      await runBatchItemStage({
        ...args,
        stageParamsOverride: {
          packageAgentV2: { id: 'skill-1', version: 2, limit: 16, paths: [], instruction: '', planBoard: true, parallelScenes: true },
        } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'],
      })
      const { id, payload } = db.tasks.at(-1)
      const res = await runBatchItemStage({
        ...args,
        taskId: id,
        executionKey: payload.executionKey,
        stageParamsOverride: payload.stageParamsOverride,
      })
      expect(chunk1Calls).toBe(2)
      expect(res.outcome).toBe('waiting_review')
      const report = res.item.stageOutputs.packageReports?.storyboard
      expect(report?.issues.some((i) => i.includes('第 1 段共 7 镜、28 秒，超过本段预算 25 秒') && i.includes('已放行交付'))).toBe(true)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('auto-trims 1-2s excess when shot count is within fragmentationRetryCap and above minShotSec', async () => {
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'skill-1')
    try {
      const instructions = 'Storyboard contract v2'
      serviceMock.resolveWorkflowSkill.mockResolvedValue({
        ...skill('storyboard'),
        version: 2,
        persistedPackage: true,
        packageOrigin: 'stored',
        skillPackage: { files: { 'SKILL.md': instructions }, instructions, frontmatter: {} },
      })
      setup1582StoryboardItem()
      const args = {
        workspaceOwnerId: 'ws-1',
        actorId: 'ws-1',
        batchRunId: 'run-1',
        itemId: 'item-0',
        stage: 'storyboard' as const,
        skillIdOverride: 'skill-1',
      }
      let chunk1Calls = 0
      llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
        const userText = String(messages.at(-1)?.content || '')
        if (userText.startsWith('{"ranges"')) {
          const { ranges } = JSON.parse(userText)
          return {
            content: JSON.stringify({
              plan: ranges.map(({ start, end, units }: { start: number; end: number; units?: Array<{ dialogue?: string }> }) => ({
                start,
                end,
                opening: '开场',
                closing: '收尾',
                design: '连贯合并',
                quote: units?.[0]?.dialogue || `台词 ${start}`,
              })),
            }),
          }
        }
        const units = JSON.parse(userText.split('\n').find((l: string) => l.startsWith('[{')) || '[]')
        const start = units[0]?.beatIndex ?? units[0]?.sceneIndex
        if (start === 1) {
          chunk1Calls += 1
          // 4 shots <= fragmentationRetryCap (5), total = 27s (2s over 25s budget)
          const fourShots = [
            { shotId: 's1', shotIndex: 1, sceneIndex: 1, sceneEndIndex: 2, durationSec: 8, videoPrompt: '合并1-2', referencedAssetIds: [] },
            { shotId: 's2', shotIndex: 2, sceneIndex: 3, durationSec: 6, videoPrompt: '镜3', referencedAssetIds: [] },
            { shotId: 's3', shotIndex: 3, sceneIndex: 4, durationSec: 6, videoPrompt: '镜4', referencedAssetIds: [] },
            { shotId: 's4', shotIndex: 4, sceneIndex: 5, sceneEndIndex: 6, durationSec: 7, videoPrompt: '合并5-6', referencedAssetIds: [] },
          ]
          return { content: JSON.stringify({ shots: fourShots }) }
        }
        return {
          content: JSON.stringify({
            shots: units.map(({ sceneIndex: n, durationSec }: { sceneIndex: number; durationSec: number }) => ({
              shotId: `s${n}`,
              shotIndex: n,
              sceneIndex: n,
              durationSec,
              videoPrompt: `片段 ${n}`,
              referencedAssetIds: [],
            })),
          }),
        }
      })

      await runBatchItemStage({
        ...args,
        stageParamsOverride: {
          packageAgentV2: { id: 'skill-1', version: 2, limit: 16, paths: [], instruction: '', planBoard: true, parallelScenes: true },
        } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'],
      })
      const { id, payload } = db.tasks.at(-1)
      const res = await runBatchItemStage({
        ...args,
        taskId: id,
        executionKey: payload.executionKey,
        stageParamsOverride: payload.stageParamsOverride,
      })
      expect(chunk1Calls).toBe(1)
      expect(res.outcome).toBe('waiting_review')
      const firstChunkShots = res.item.stageOutputs.storyboard?.shots.slice(0, 4) ?? []
      expect(firstChunkShots.reduce((sum, s) => sum + s.durationSec, 0)).toBe(25)
      expect(firstChunkShots.every((s) => s.durationSec >= 4)).toBe(true)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('does not mutate shots when trimChunkShotsDurationToBudget cannot stay >= minShotSec', async () => {
    const { trimChunkShotsDurationToBudget } = await import('@/lib/batch-workflow/executor')
    const shots = [
      { shotId: 's1', durationSec: 4 },
      { shotId: 's2', durationSec: 4 },
      { shotId: 's3', durationSec: 4 },
      { shotId: 's4', durationSec: 4 },
      { shotId: 's5', durationSec: 4 },
    ]
    const result = trimChunkShotsDurationToBudget({
      shots,
      maxTotalSec: 18,
      minShotSec: 4,
      allowedClips: [4, 5, 6, 7, 8],
    })
    expect(result).toEqual({ trimmed: false, total: 20 })
    expect(shots.map((s) => s.durationSec)).toEqual([4, 4, 4, 4, 4])
  })

  it('retries direction_plan once with correctionInstruction when quote is missing, and fails strictly if retry still fails or budget is exhausted', async () => {
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'skill-1')
    try {
      const scenes = [
        { ...scene('人物走向小桌，拿起账本翻看'), sceneIndex: 1, location: '书房', durationSec: 10, dialogue: '' },
        { ...scene('人物合上账本，抬头看向窗外'), sceneIndex: 2, location: '书房', durationSec: 10, dialogue: '' },
      ]
      const makeStoryboardItem = () =>
        itemRow(0, {
          currentStage: 'storyboard',
          stageStates: {
            storyboard: { status: 'pending' },
            script_rewrite: { status: 'approved' },
            asset_extraction: { status: 'approved' },
          },
          stageOutputs: {
            script_rewrite: { title: '测试', scenes, fullScriptText: '剧本', estimatedDurationSec: 20 },
            asset_extraction: { items: [] },
          },
        })
      serviceMock.resolveWorkflowSkill.mockResolvedValue({
        ...skill('storyboard'),
        version: 2,
        persistedPackage: true,
        packageOrigin: 'stored',
        skillPackage: { files: { 'SKILL.md': 'S4_PLAN_RETRY' }, instructions: 'S4_PLAN_RETRY', frontmatter: {} },
      })

    // 1. attempt=0 omits quote -> attempt=1 includes correctionInstruction & supplies quote -> succeeds
    db.items = [makeStoryboardItem()]
    db.tasks = []
    const planPrompts: string[] = []
    llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
      const user = String(messages.at(-1)?.content || '')
      if (user.startsWith('{"ranges"')) {
        const parsed = JSON.parse(user)
        planPrompts.push(user)
        const ranges = parsed.ranges as Array<{ start: number; end: number }>
        if (planPrompts.length === 1) {
          return {
            content: JSON.stringify({
              plan: ranges.map(({ start, end }) => ({
                start,
                end,
                opening: '站在书桌前',
                closing: '合上账本',
                design: '中景推近',
              })),
            }),
          }
        }
        return {
          content: JSON.stringify({
            plan: ranges.map(({ start, end }) => ({
              start,
              end,
              opening: '站在书桌前',
              closing: '合上账本',
              design: '中景推近',
              quote: '人物走向小桌，拿起账本翻看',
            })),
          }),
        }
      }
      return {
        content: JSON.stringify({
          shots: scenes.map(({ sceneIndex: n }) => ({
            shotId: `s${n}`,
            shotIndex: n,
            sceneIndex: n,
            durationSec: 10,
            videoPrompt: `第${n}镜，人物走向小桌。`,
            referencedAssetIds: [],
          })),
        }),
      }
    })

    const args = { workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'storyboard' as const, skillIdOverride: 'skill-1' }
    await runBatchItemStage({
      ...args,
      stageParamsOverride: { packageAgentV2: { id: 'skill-1', version: 2, limit: 16, paths: [], instruction: '', planBoard: true } } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'],
    })
    const firstTask = db.tasks.at(-1)
    const okRes = await runBatchItemStage({
      ...args,
      taskId: firstTask.id,
      executionKey: firstTask.payload.executionKey,
      stageParamsOverride: firstTask.payload.stageParamsOverride,
    })
    expect(okRes.item.errorMessage).toBeFalsy()
    expect(okRes.outcome).toBe('waiting_review')
    expect(planPrompts).toHaveLength(1)

    // 2. Malformed plan (missing opening) -> retries once with correctionInstruction, then degrades to direct chunked generation cleanly
    db.items = [makeStoryboardItem()]
    db.tasks = []
    let retryPlanCalls = 0
    const retryPlanPrompts: string[] = []
    llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
      const text = String(messages.at(-1).content)
      if (text.startsWith('{"ranges"')) {
        retryPlanCalls += 1
        retryPlanPrompts.push(text)
        return { content: JSON.stringify({ plan: [] }) }
      }
      return {
        content: JSON.stringify({
          shots: scenes.map(({ sceneIndex: n }) => ({
            shotId: `s${n}`,
            shotIndex: n,
            sceneIndex: n,
            durationSec: 10,
            videoPrompt: `第${n}镜，人物走向小桌。`,
            referencedAssetIds: [],
          })),
        }),
      }
    })
    await runBatchItemStage({
      ...args,
      stageParamsOverride: { packageAgentV2: { id: 'skill-1', version: 2, limit: 16, paths: [], instruction: '', planBoard: true } } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'],
    })
    const secondTask = db.tasks.at(-1)
    const res = await runBatchItemStage({
      ...args,
      taskId: secondTask.id,
      executionKey: secondTask.payload.executionKey,
      stageParamsOverride: secondTask.payload.stageParamsOverride,
    })
    expect(res.outcome).toBe('waiting_review')
    expect(retryPlanCalls).toBe(2)
    expect(JSON.parse(retryPlanPrompts[1]).correctionInstruction).toContain('预规划未完整覆盖全部分段')
    expect(res.item.stageOutputs.packageReports?.storyboard?.issues.some((i) => i.includes('已自动降级为直接分段生成'))).toBe(true)

    // 3. Budget exhausted on malformed plan -> degrades immediately without crashing
    db.items = [makeStoryboardItem()]
    db.tasks = []
    let exhaustedCalls = 0
    llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
      exhaustedCalls += 1
      const text = String(messages.at(-1).content)
      if (exhaustedCalls === 1) {
        return {
          content: JSON.stringify({ tool: 'read_skill_file', args: { path: 'SKILL.md' } }),
        }
      }
      if (text.startsWith('{"ranges"')) {
        return { content: JSON.stringify({ plan: [] }) }
      }
      return {
        content: JSON.stringify({
          shots: scenes.map(({ sceneIndex: n }) => ({
            shotId: `s${n}`,
            shotIndex: n,
            sceneIndex: n,
            durationSec: 10,
            videoPrompt: `第${n}镜，人物走向小桌。`,
            referencedAssetIds: [],
          })),
        }),
      }
    })
    await runBatchItemStage({
      ...args,
      stageParamsOverride: { packageAgentV2: { id: 'skill-1', version: 2, limit: 4, paths: [], instruction: '', planBoard: true } } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'],
    })
    const thirdTask = db.tasks.at(-1)
    const thirdRes = await runBatchItemStage({
      ...args,
      taskId: thirdTask.id,
      executionKey: thirdTask.payload.executionKey,
      stageParamsOverride: thirdTask.payload.stageParamsOverride,
    })
    expect(thirdRes.outcome).toBe('waiting_review')
    expect(thirdRes.item.stageOutputs.packageReports?.storyboard?.issues.some((i) => i.includes('已自动降级为直接分段生成'))).toBe(true)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('packs high-frequency location switches into bounded execution chunks within limit=16 and passes only adjacent plan slices', async () => {
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'skill-1')
    try {
      const fastCutScenes = Array.from({ length: 17 }, (_, i) => ({
        sceneIndex: i + 1,
        location: `校园地点_${i + 1}`,
        beat: '快剪',
        visualAction: `角色在地点${i + 1}快速切换动作`,
        dialogue: `第${i + 1}句旁白`,
        durationSec: 5,
      }))
      db.items = [
        itemRow(0, {
          stageOutputs: {
            script_rewrite: {
              title: '学校宣传',
              estimatedDurationSec: 85,
              fullScriptText: '学校宣传片',
              scenes: fastCutScenes,
            },
            assets: { items: [] },
          },
        }),
      ]
      serviceMock.resolveWorkflowSkill.mockResolvedValue({
        ...skill('storyboard'),
        persistedPackage: true,
        packageOrigin: 'stored',
        qcRules: { maxChars: 10, minShots: 999 },
        skillPackage: { files: { 'SKILL.md': 'prompt' }, instructions: 'prompt', frontmatter: {} },
      })

      const chunkPrompts: string[] = []
      let planRangeCount = 0
      llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
        const text = String(messages.at(-1).content)
        if (text.startsWith('{"ranges"')) {
          const parsed = JSON.parse(text)
          planRangeCount = parsed.ranges.length
          return {
            content: JSON.stringify({
              plan: parsed.ranges.map(({ start, end }: { start: number; end: number }) => ({
                start,
                end,
                opening: `第${start}场开场`,
                closing: `第${end}场收尾`,
                design: `分段${start}-${end}设计`,
              })),
            }),
          }
        }
        chunkPrompts.push(text)
        const unitsLine = text.split('\n').find((l: string) => l.startsWith('[{"sceneIndex"')) || '[]'
        const units = JSON.parse(unitsLine) as Array<{ sceneIndex: number }>
        return {
          content: JSON.stringify({
            shots: units.map(({ sceneIndex: n }) => ({
              shotId: `s${n}`,
              shotIndex: n,
              sceneIndex: n,
              durationSec: 5,
              videoPrompt: `地点${n}镜头`,
              referencedAssetIds: [],
            })),
          }),
        }
      })

      const args = { workspaceOwnerId: 'ws-1', actorId: 'ws-1', batchRunId: 'run-1', itemId: 'item-0', stage: 'storyboard' as const, skillIdOverride: 'skill-1' }
      await runBatchItemStage({
        ...args,
        stageParamsOverride: { packageAgentV2: { id: 'skill-1', version: 3, limit: 16, paths: [], instruction: '', planBoard: true } } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'],
      })
      const task = db.tasks.at(-1)
      const res = await runBatchItemStage({
        ...args,
        taskId: task.id,
        executionKey: task.payload.executionKey,
        stageParamsOverride: task.payload.stageParamsOverride,
      })
      expect(res.outcome).toBe('waiting_review')
      expect(planRangeCount).toBeLessThanOrEqual(4)
      expect(chunkPrompts.length).toBeLessThanOrEqual(6)
      expect(chunkPrompts[0]).toContain('本段包含多处地点切换')
      expect(chunkPrompts[0]).toContain('本段及相邻预规划切片')
      expect(chunkPrompts[0]).not.toContain('全剧分段设计')
      const report = res.item.stageOutputs.packageReports?.storyboard
      expect(report?.issues.some((i) => i.includes('质量软提示'))).toBe(true)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('allows manual gateResolution approval on failed S2 stagedReview item, marks downstream stale, and still blocks without gateResolution or on protected product violation', async () => {
    const { reviewBatchItemStage } = await import('@/lib/batch-workflow/executor')
    const draftArtifact = {
      title: '人工裁决剧本',
      estimatedDurationSec: 20,
      fullScriptText: '第1场 客厅\n甲：原台词',
      scenes: [
        { sceneIndex: 1, location: '客厅', beat: '起', visualAction: '甲坐在沙发上', dialogue: '甲：原台词', durationSec: 10 },
        { sceneIndex: 2, location: '书房', beat: '承', visualAction: '乙翻开账本', dialogue: '乙：补充开支', durationSec: 10 },
      ],
    }

    const makeFailedS2Item = (pastedScript = '纯剧情对白测试') =>
      itemRow(0, {
        currentStage: 'script_rewrite',
        status: 'failed',
        inputPayload: { pastedScript },
        stageStates: {
          script_analysis: { status: 'approved', executionKey: null, error: null },
          script_rewrite: { status: 'failed', executionKey: null, error: '两轮定向修订后仍有 P0/P1' },
          asset_extraction: { status: 'approved', executionKey: null, error: null, stale: false },
          storyboard: { status: 'waiting_review', executionKey: null, error: null, stale: false },
          video_gen: { status: 'pending', executionKey: null, error: null, stale: false },
        },
        stageOutputs: {
          script_analysis: { title: '原剧本', beats: [], fullScriptText: pastedScript, estimatedDurationSec: 20 },
          asset_extraction: { items: [{ id: 'a1', kind: 'character', name: '甲', prompt: 'p' }] },
          storyboard: { shots: [] },
          packageReports: {
            script_rewrite: {
              skillId: 'skill-1',
              version: 3,
              hash: 'h',
              preloaded: [],
              stagedReview: true,
              events: [],
              issues: [],
              turns: [],
              requests: 6,
              limit: 16,
              instruction: '',
              pendingDraft: draftArtifact,
              pendingEdits: [{ scene: 2, field: 'dialogue', before: '乙：补充开支', after: '乙：房租水电已补充' }],
            },
          },
        },
      })

    // 1. Without gateResolution -> still strictly rejected
    db.items = [makeFailedS2Item()]
    await expect(
      reviewBatchItemStage({
        workspaceOwnerId: 'ws-1',
        actorId: 'actor-1',
        batchRunId: 'run-1',
        itemId: 'item-0',
        stage: 'script_rewrite',
        action: 'approve',
        editedOutput: draftArtifact as unknown as Record<string, unknown>,
      }),
    ).rejects.toThrow('本次分阶段审核未完成，无法批准失败的任务。')

    // 2. With gateResolution='accepted_ai_edits' -> approves, writes script_rewrite, marks S3/S4 stale, records gateResolution
    db.items = [makeFailedS2Item()]
    const approved = await reviewBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'actor-1',
      batchRunId: 'run-1',
      itemId: 'item-0',
      stage: 'script_rewrite',
      action: 'approve',
      editedOutput: draftArtifact as unknown as Record<string, unknown>,
      gateResolution: 'accepted_ai_edits',
    })
    expect(approved.item.stageStates.script_rewrite.status).toBe('approved')
    expect(approved.item.currentStage).toBe('asset_extraction')
    expect(approved.item.stageOutputs.script_rewrite?.scenes).toHaveLength(2)
    expect(approved.item.stageStates.asset_extraction.stale).toBe(true)
    expect(approved.item.stageStates.storyboard.stale).toBe(true)
    expect(approved.item.stageOutputs.packageReports?.script_rewrite?.gateResolution).toMatchObject({
      mode: 'accepted_ai_edits',
      resolvedBy: 'actor-1',
    })

    // 3. Commerce mode with protected product removed -> still rejected even with gateResolution
    db.items = [makeFailedS2Item('主播小黄车推荐：这款星辰蛋白肽真不错，手拿星辰蛋白肽展示，今天下单星辰蛋白肽只要99元包邮。')]
    await expect(
      reviewBatchItemStage({
        workspaceOwnerId: 'ws-1',
        actorId: 'actor-1',
        batchRunId: 'run-1',
        itemId: 'item-0',
        stage: 'script_rewrite',
        action: 'approve',
        editedOutput: draftArtifact as unknown as Record<string, unknown>,
        gateResolution: 'waived',
      }),
    ).rejects.toThrow(/星辰蛋白肽/)
  })

  it('runs rewrite_overlap_guard once in medium mode when dialogue overlap > 55% and budget allows, and skips when budget is tight', async () => {
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'skill-1')
    try {
      const longSourceDialogue =
        '甲：今天房租水电和伙食费一共要三千块钱，如果收入暂时停下来我们必须提前算清楚还能撑多少天。'
      const longScene = {
        sceneIndex: 1,
        location: '客厅',
        beat: '起',
        visualAction: '林小川坐在桌前翻看账本',
        dialogue: '林小川：今天房租水电和伙食费一共要三千块钱，如果收入暂时停下来我们必须提前算清楚还能撑多少天。',
        durationSec: 15,
      }
      const makeS2Item = () =>
        itemRow(0, {
          currentStage: 'script_rewrite',
          stageStates: {
            script_analysis: { status: 'approved' },
            script_rewrite: { status: 'pending' },
          },
          stageOutputs: {
            script_analysis: {
              title: '原剧本',
              summary: '摘要',
              fullScriptText: longSourceDialogue,
              estimatedDurationSec: 200,
              beats: Array.from({ length: 16 }, (_, idx) => ({
                beatIndex: idx + 1,
                sceneHeading: '客厅',
                visualAction: '甲看账本',
                dialogue: idx === 0 ? longSourceDialogue : `甲：第${idx + 1}段对白`,
                startSec: idx * 12,
                endSec: (idx + 1) * 12,
              })),
            },
          },
        })
      serviceMock.resolveWorkflowSkill.mockResolvedValue({
        ...skill('script_rewrite'),
        version: 2,
        persistedPackage: true,
        packageOrigin: 'stored',
        skillPackage: { files: { 'SKILL.md': 'S2_OVERLAP_TEST' }, instructions: 'S2_OVERLAP_TEST', frontmatter: {} },
      })

      let guardCalled = 0
      llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
        const sys = String(messages[0]?.content || '')
        const usr = String(messages.at(-1)?.content || '')
        if (sys.includes('台词口语化去重改写')) {
          guardCalled += 1
          return {
            content: JSON.stringify({
              edits: [
                {
                  scene: 1,
                  dialogue: '林小川：把房租、水电和吃饭三千块摊开一算，真要断了进账心里也有底能扛多久。',
                },
              ],
            }),
          }
        }
        if (sys.includes('阶段一：全剧总纲')) {
          return {
            content: JSON.stringify({
              title: '新剧',
              styleTag: '剧情',
              rewriteSummary: '改写总纲',
              changeHighlights: ['亮点1'],
              hookLine3s: '开场钩子',
              conflictArc: { hook: 'h', escalation: 'e', twistOrReveal: 't', climaxOrDemo: 'c', ctaOrEnding: 'end' },
              characters: [{ name: '林小川', role: '主角', persona: '理性', voiceTone: '沉稳' }],
              characterRenameMap: { 甲: '林小川' },
              locationRenameMap: {},
              propRenameMap: {},
            }),
          }
        }
        return {
          content: JSON.stringify({
            title: '新剧',
            styleTag: '剧情',
            rewriteSummary: '改写总纲',
            changeHighlights: ['亮点1'],
            hookLine3s: '开场钩子',
            conflictArc: { hook: 'h', escalation: 'e', twistOrReveal: 't', climaxOrDemo: 'c', ctaOrEnding: 'end' },
            characters: [{ name: '林小川', role: '主角', persona: '理性', voiceTone: '沉稳' }],
            scenes: [longScene],
            estimatedDurationSec: 15,
            fullScriptText: '第1场 客厅\n' + longScene.dialogue,
          }),
        }
      })

      // 1. Sufficient budget (limit: 16) -> overlap guard runs and rewrites dialogue
      db.items = [makeS2Item()]
      db.tasks = []
      const args = {
        workspaceOwnerId: 'ws-1',
        actorId: 'ws-1',
        batchRunId: 'run-1',
        itemId: 'item-0',
        stage: 'script_rewrite' as const,
        skillIdOverride: 'skill-1',
      }
      await runBatchItemStage({
        ...args,
        stageParamsOverride: {
          rewriteIntensity: 'medium',
          packageAgentV2: { id: 'skill-1', version: 2, limit: 16, paths: [], instruction: '' },
        } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'],
      })
      const t1 = db.tasks.at(-1)
      const res1 = await runBatchItemStage({
        ...args,
        taskId: t1.id,
        executionKey: t1.payload.executionKey,
        stageParamsOverride: t1.payload.stageParamsOverride,
      })
      expect(res1.outcome).toBe('waiting_review')
      expect(guardCalled).toBe(1)
      expect(res1.item.stageOutputs.script_rewrite?.scenes[0].dialogue).toContain('摊开一算')

      // 2. Tight budget (limit: 5, remaining < 4 after bible + chunks) -> skips overlap guard safely
      guardCalled = 0
      db.items = [makeS2Item()]
      db.tasks = []
      await runBatchItemStage({
        ...args,
        stageParamsOverride: {
          rewriteIntensity: 'medium',
          packageAgentV2: { id: 'skill-1', version: 2, limit: 5, paths: [], instruction: '' },
        } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'],
      })
      const t2 = db.tasks.at(-1)
      const res2 = await runBatchItemStage({
        ...args,
        taskId: t2.id,
        executionKey: t2.payload.executionKey,
        stageParamsOverride: t2.payload.stageParamsOverride,
      })
      expect(res2.outcome).toBe('waiting_review')
      expect(guardCalled).toBe(0)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('auto-retries bible_product_repair once, saves pendingBibleProtection on failure, and resumes via restore or waive skipping G1/bible', async () => {
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'skill-1')
    try {
      const commerceLine = '主角拿起这款紫菜虾皮汤料罐，手拿紫菜虾皮汤料罐展示，直播间小黄车下单紫菜虾皮汤料罐只要12块9包邮！'
      const makeCommerceS2Item = () =>
        itemRow(0, {
          currentStage: 'script_rewrite',
          stageStates: {
            script_analysis: { status: 'approved' },
            script_rewrite: { status: 'pending' },
          },
          stageOutputs: {
            script_analysis: {
              title: '一碗清汤',
              summary: '带货摘要',
              fullScriptText: commerceLine,
              estimatedDurationSec: 200,
              beats: Array.from({ length: 16 }, (_, idx) => ({
                beatIndex: idx + 1,
                sceneHeading: '客厅',
                visualAction: '展示汤料',
                dialogue: idx === 0 ? commerceLine : `甲：第${idx + 1}段台词`,
                startSec: idx * 12,
                endSec: (idx + 1) * 12,
              })),
            },
          },
        })
      serviceMock.resolveWorkflowSkill.mockResolvedValue({
        ...skill('script_rewrite'),
        version: 2,
        persistedPackage: true,
        packageOrigin: 'stored',
        skillPackage: { files: { 'SKILL.md': 'S2_BIBLE_PRODUCT' }, instructions: 'S2_BIBLE_PRODUCT', frontmatter: {} },
      })

      const baseBible = {
        title: '新剧',
        styleTag: '带货',
        rewriteSummary: '摘要',
        changeHighlights: ['亮点1'],
        hookLine3s: '开场',
        conflictArc: { hook: 'h', escalation: 'e', twistOrReveal: 't', climaxOrDemo: 'c', ctaOrEnding: 'end' },
        characters: [{ name: '林小川', role: '主角', persona: '热情', voiceTone: '自然' }],
        characterRenameMap: { 甲: '林小川' },
        locationRenameMap: {},
      }

      // 1. bible renames product -> bible_product_repair fixes it -> succeeds
      let repairCalls = 0
      llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
        const sys = String(messages[0]?.content || '')
        const usr = String(messages.at(-1)?.content || '')
        if (sys.includes('总纲商品名称纠偏')) {
          repairCalls += 1
          return { content: JSON.stringify({ ...baseBible, propRenameMap: { 紫菜虾皮汤料罐: '紫菜虾皮汤料罐' } }) }
        }
        if (sys.includes('阶段一：全剧总纲')) {
          return { content: JSON.stringify({ ...baseBible, propRenameMap: { 紫菜虾皮汤料罐: '紫菜虾米汤料罐' } }) }
        }
        return {
          content: JSON.stringify({
            ...baseBible,
            scenes: [
              {
                sceneIndex: 1,
                location: '客厅',
                beat: '起',
                visualAction: '林小川手拿紫菜虾皮汤料罐展示',
                dialogue: '林小川：小黄车下单紫菜虾皮汤料罐只要12块9包邮！',
                durationSec: 15,
              },
            ],
            estimatedDurationSec: 15,
            fullScriptText: '第1场 客厅\n林小川：紫菜虾皮汤料罐',
          }),
        }
      })

      db.items = [makeCommerceS2Item()]
      db.tasks = []
      const args = {
        workspaceOwnerId: 'ws-1',
        actorId: 'ws-1',
        batchRunId: 'run-1',
        itemId: 'item-0',
        stage: 'script_rewrite' as const,
        skillIdOverride: 'skill-1',
      }
      await runBatchItemStage({
        ...args,
        stageParamsOverride: {
          isCommerceVideo: true,
          selectedSourceProducts: ['紫菜虾皮汤料罐'],
          packageAgentV2: { id: 'skill-1', version: 2, limit: 16, paths: [], instruction: '' },
        } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'],
      })
      const t1 = db.tasks.at(-1)
      const res1 = await runBatchItemStage({
        ...args,
        taskId: t1.id,
        executionKey: t1.payload.executionKey,
        stageParamsOverride: t1.payload.stageParamsOverride,
      })
      expect(res1.outcome).toBe('waiting_review')
      expect(repairCalls).toBe(1)

      // 2. bible_product_repair still fails -> saves pendingBibleProtection -> restore resumes without calling bible LLM
      llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
        const sys = String(messages[0]?.content || '')
        const usr = String(messages.at(-1)?.content || '')
        if (sys.includes('总纲商品名称纠偏') || sys.includes('阶段一：全剧总纲')) {
          return { content: JSON.stringify({ ...baseBible, propRenameMap: { 紫菜虾皮汤料罐: '紫菜虾米汤料罐' } }) }
        }
        return {
          content: JSON.stringify({
            ...baseBible,
            scenes: [
              {
                sceneIndex: 1,
                location: '客厅',
                beat: '起',
                visualAction: '林小川手拿紫菜虾皮汤料罐展示',
                dialogue: '林小川：小黄车下单紫菜虾皮汤料罐只要12块9包邮！',
                durationSec: 15,
              },
            ],
            estimatedDurationSec: 15,
            fullScriptText: '第1场 客厅\n林小川：紫菜虾皮汤料罐',
          }),
        }
      })

      db.items = [makeCommerceS2Item()]
      db.tasks = []
      await runBatchItemStage({
        ...args,
        stageParamsOverride: {
          isCommerceVideo: true,
          selectedSourceProducts: ['紫菜虾皮汤料罐'],
          packageAgentV2: { id: 'skill-1', version: 2, limit: 16, paths: [], instruction: '' },
        } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'],
      })
      const tFail = db.tasks.at(-1)
      const failedRes = await runBatchItemStage({
        ...args,
        taskId: tFail.id,
        executionKey: tFail.payload.executionKey,
        stageParamsOverride: tFail.payload.stageParamsOverride,
      })
      expect(failedRes.outcome).toBe('failed')
      expect(failedRes.item.stageOutputs.packageReports?.script_rewrite?.pendingBibleProtection).toMatchObject({
        protectedNames: ['紫菜虾皮汤料罐'],
      })

      let bibleCallsOnResume = 0
      llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
        const sys = String(messages[0]?.content || '')
        if (sys.includes('阶段一：全剧总纲')) bibleCallsOnResume += 1
        return {
          content: JSON.stringify({
            ...baseBible,
            scenes: [
              {
                sceneIndex: 1,
                location: '客厅',
                beat: '起',
                visualAction: '林小川手拿紫菜虾皮汤料罐展示',
                dialogue: '林小川：小黄车下单紫菜虾皮汤料罐只要12块9包邮！',
                durationSec: 15,
              },
            ],
            estimatedDurationSec: 15,
            fullScriptText: '第1场 客厅\n林小川：紫菜虾皮汤料罐',
          }),
        }
      })

      db.tasks = []
      await runBatchItemStage({
        ...args,
        forceRerun: true,
        stageParamsOverride: {
          isCommerceVideo: true,
          selectedSourceProducts: ['紫菜虾皮汤料罐'],
          bibleProtectionResolution: { mode: 'restore' },
          packageAgentV2: { id: 'skill-1', version: 2, limit: 16, paths: [], instruction: '' },
        } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'],
      })
      const tResume = db.tasks.at(-1)
      const resumedRes = await runBatchItemStage({
        ...args,
        taskId: tResume.id,
        executionKey: tResume.payload.executionKey,
        stageParamsOverride: tResume.payload.stageParamsOverride,
      })
      expect(resumedRes.outcome).toBe('waiting_review')
      expect(bibleCallsOnResume).toBe(0)
      expect(resumedRes.item.stageOutputs.packageReports?.script_rewrite?.pendingBibleProtection).toBeUndefined()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('normalizes stagingPlan[*].handoff without extra LLM calls and retries bible_structure_repair once when missing', async () => {
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'skill-1')
    try {
      const beats = Array.from({ length: 20 }, (_, i) => ({
        beatIndex: i + 1,
        visualAction: `林小川拿起保温杯第${i + 1}拍`,
        dialogue: '林小川：进屋坐坐吧',
        durationSec: 12,
      }))
      const makeItem = () => itemRow(0, {
        stageOutputs: {
          script_analysis: { fullScriptText: '旧稿', beats, estimatedDurationSec: 240 },
        },
      })
      const instructions = 'G1 G2 G3 G4\n- 洗稿：references/A.md'
      serviceMock.resolveWorkflowSkill.mockResolvedValue({
        ...skill(),
        persistedPackage: true,
        packageOrigin: 'stored',
        skillPackage: { files: { 'SKILL.md': instructions, 'references/A.md': '审核资料' }, instructions, frontmatter: {} },
      })
      const args = {
        workspaceOwnerId: 'ws-1',
        actorId: 'ws-1',
        batchRunId: 'run-1',
        itemId: 'item-0',
        stage: 'script_rewrite' as const,
      }
      const option = { id: 'skill-1', version: 3, paths: [], instruction: '', stagedReview: true, limit: 16 }

      // 1. stagingPlan[*].handoff -> zero bible_structure_repair calls
      db.items = [makeItem()]
      db.tasks = []
      let structureRepairCalls = 0
      llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
        const sys = String(messages[0]?.content || '')
        const usr = String(messages.at(-1)?.content || '')
        if (sys.includes('总纲结构补正')) {
          structureRepairCalls += 1
        }
        const match = usr.match(/rule 必须逐字对应 (\[.*?\])。/)
        const gate = usr.match(/(G[1-4]) 第 (\d+) 次审核/)
        if (match && gate) {
          const rules = JSON.parse(match[1]) as string[]
          return {
            content: JSON.stringify({
              checks: rules.map((rule, i) => ({
                rule,
                scene: gate[1] === 'G3' ? i + 1 : 1,
                result: 'pass',
                severity: 'none',
                finding: `${rule}核验通过`,
              })),
            }),
          }
        }
        if (usr.includes('原剧本总览')) {
          return {
            content: JSON.stringify({
              title: '改编',
              stagingPlan: [
                { part: 1, handoff: '苏晚已经把花束稳稳交给婆婆' },
                { part: 2, handoff: '陆沉拎着生日蛋糕推门回家' },
              ],
            }),
          }
        }
        return {
          content: JSON.stringify({
            scenes: [{ ...scene('林小川拿起保温杯'), dialogue: '林小川：进屋坐坐吧' }],
          }),
        }
      })
      await runBatchItemStage({
        ...args,
        stageParamsOverride: {
          isCommerceVideo: false,
          targetDurationSec: 240,
          packageAgentV2: option,
        } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'],
      })
      const t1 = db.tasks.at(-1)!
      const r1 = await runBatchItemStage({
        ...args,
        taskId: t1.id,
        executionKey: t1.payload.executionKey,
        stageParamsOverride: t1.payload.stageParamsOverride,
      })
      expect(r1.item.errorMessage).toBeFalsy()
      expect(r1.outcome).toBe('waiting_review')
      expect(structureRepairCalls).toBe(0)

      // 2. Missing stagingPlan -> retries bible_structure_repair once; if still missing -> QC_FAILED with exact field
      db.items = [makeItem()]
      db.tasks = []
      structureRepairCalls = 0
      llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
        const sys = String(messages[0]?.content || '')
        const usr = String(messages.at(-1)?.content || '')
        if (sys.includes('总纲结构补正')) {
          structureRepairCalls += 1
          return { content: JSON.stringify({ title: '改编', handoffs: [{ afterPart: 1, state: '仍缺stagingPlan' }] }) }
        }
        const match = usr.match(/rule 必须逐字对应 (\[.*?\])。/)
        const gate = usr.match(/(G[1-4]) 第 (\d+) 次审核/)
        if (match && gate) {
          const rules = JSON.parse(match[1]) as string[]
          return {
            content: JSON.stringify({
              checks: rules.map(rule => ({ rule, scene: 1, result: 'pass', severity: 'none', finding: `${rule}核验通过` })),
            }),
          }
        }
        if (usr.includes('原剧本总览')) {
          return { content: JSON.stringify({ title: '改编' }) }
        }
        return { content: JSON.stringify({ scenes: [scene('林小川拿起保温杯')] }) }
      })
      await runBatchItemStage({
        ...args,
        stageParamsOverride: {
          isCommerceVideo: false,
          targetDurationSec: 240,
          packageAgentV2: option,
        } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'],
      })
      const t2 = db.tasks.at(-1)!
      const r2 = await runBatchItemStage({
        ...args,
        taskId: t2.id,
        executionKey: t2.payload.executionKey,
        stageParamsOverride: t2.payload.stageParamsOverride,
      })
      expect(structureRepairCalls).toBe(1)
      expect(r2.outcome).toBe('failed')
      expect(r2.item.errorMessage).toContain('stagingPlan')

      // 3. Complete stagingPlan without handoffs (f66154ba/a5bd505a pattern) -> synthesizes handoffs at 0 LLM cost
      db.items = [makeItem()]
      db.tasks = []
      structureRepairCalls = 0
      llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
        const sys = String(messages[0]?.content || '')
        const usr = String(messages.at(-1)?.content || '')
        if (sys.includes('总纲结构补正')) {
          structureRepairCalls += 1
        }
        const match = usr.match(/rule 必须逐字对应 (\[.*?\])。/)
        const gate = usr.match(/(G[1-4]) 第 (\d+) 次审核/)
        if (match && gate) {
          const rules = JSON.parse(match[1]) as string[]
          return {
            content: JSON.stringify({
              checks: rules.map((rule, i) => ({
                rule,
                scene: gate[1] === 'G3' ? i + 1 : 1,
                result: 'pass',
                severity: 'none',
                finding: `${rule}核验通过`,
              })),
            }),
          }
        }
        if (usr.includes('原剧本总览')) {
          return {
            content: JSON.stringify({
              title: '改编',
              stagingPlan: [
                {
                  part: 1,
                  sceneRange: '1-10',
                  targetSec: 120,
                  causalChain: '林小川带着保温杯登门拜访并被冷遇',
                  knowledgeScope: '众人尚不知保温杯里装的是秘制老汤',
                  props: '保温杯放在厨房台面',
                  directorPrevis: '冷色调中景交代隔阂',
                },
                {
                  part: 2,
                  sceneRange: '11-20',
                  targetSec: 120,
                  causalChain: '老汤飘香化解误会并完成最终和解',
                  knowledgeScope: '全员得知真相',
                  props: '保温杯端上餐桌中央',
                  directorPrevis: '暖光近景收尾',
                },
              ],
            }),
          }
        }
        return {
          content: JSON.stringify({
            scenes: [{ ...scene('林小川拿起保温杯'), dialogue: '林小川：进屋坐坐吧' }],
          }),
        }
      })
      await runBatchItemStage({
        ...args,
        stageParamsOverride: {
          isCommerceVideo: false,
          targetDurationSec: 240,
          packageAgentV2: option,
        } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'],
      })
      const t3 = db.tasks.at(-1)!
      const r3 = await runBatchItemStage({
        ...args,
        taskId: t3.id,
        executionKey: t3.payload.executionKey,
        stageParamsOverride: t3.payload.stageParamsOverride,
      })
      expect(r3.item.errorMessage).toBeFalsy()
      expect(r3.outcome).toBe('waiting_review')
      expect(structureRepairCalls).toBe(0)
      expect(r3.item.stageOutputs.packageReports?.script_rewrite?.events.some((e) => e.includes('总纲跨段交接已从 stagingPlan 自动合成兜底'))).toBe(true)

      // 4. When bible_structure_repair IS triggered: prompt carries strict handoffs schema, omits reference docs, and accepts carryOver + handoffNotes
      db.items = [makeItem()]
      db.tasks = []
      structureRepairCalls = 0
      let capturedRepairSystemPrompt = ''
      llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
        const sys = String(messages[0]?.content || '')
        const usr = String(messages.at(-1)?.content || '')
        if (sys.includes('总纲结构补正')) {
          structureRepairCalls += 1
          capturedRepairSystemPrompt = sys
          return {
            content: JSON.stringify({
              stagingPlan: [
                { part: 1, sceneRange: '1-10', causalChain: '第一段因果' },
                { part: 2, sceneRange: '11-20', causalChain: '第二段因果' },
              ],
              handoffs: [
                {
                  afterPart: 1,
                  toPart: 2,
                  sceneRange: '1-10 → 11-20',
                  carryOver: {
                    timePlace: '客厅傍晚',
                    positions: '林小川站门边',
                    knowledgeState: '众人未察觉真相',
                    propsState: '保温杯在桌上',
                    openThreads: ['揭晓老汤来历'],
                  },
                  handoffNotes: '第2段从林小川打开保温杯盖切入，保持桌上道具位置一致。',
                },
              ],
            }),
          }
        }
        const match = usr.match(/rule 必须逐字对应 (\[.*?\])。/)
        const gate = usr.match(/(G[1-4]) 第 (\d+) 次审核/)
        if (match && gate) {
          const rules = JSON.parse(match[1]) as string[]
          return {
            content: JSON.stringify({
              checks: rules.map((rule, i) => ({
                rule,
                scene: gate[1] === 'G3' ? i + 1 : 1,
                result: 'pass',
                severity: 'none',
                finding: `${rule}核验通过`,
              })),
            }),
          }
        }
        if (usr.includes('原剧本总览')) {
          return { content: JSON.stringify({ title: '改编' }) }
        }
        return {
          content: JSON.stringify({
            scenes: [{ ...scene('林小川拿起保温杯'), dialogue: '林小川：进屋坐坐吧' }],
          }),
        }
      })
      await runBatchItemStage({
        ...args,
        stageParamsOverride: {
          isCommerceVideo: false,
          targetDurationSec: 240,
          packageAgentV2: option,
        } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'],
      })
      const t4 = db.tasks.at(-1)!
      const r4 = await runBatchItemStage({
        ...args,
        taskId: t4.id,
        executionKey: t4.payload.executionKey,
        stageParamsOverride: t4.payload.stageParamsOverride,
      })
      expect(structureRepairCalls).toBe(1)
      expect(capturedRepairSystemPrompt).toContain('"handoffs":[{"afterPart":1,"state":"单段纯文本字符串（8-1200字）')
      expect(capturedRepairSystemPrompt).toContain('禁止将 state 写成嵌套子对象')
      expect(capturedRepairSystemPrompt).toContain('stagingPlan 精确 JSON 模板')
      expect(capturedRepairSystemPrompt).not.toContain('审核资料')
      expect(r4.item.errorMessage).toBeFalsy()
      expect(r4.outcome).toBe('waiting_review')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('handles isCommerceVideo three-way branching and preserves pendingDraft after soft-gate polish failure', async () => {
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'ws-1')
    vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'skill-1')
    try {
      const beats = Array.from({ length: 20 }, (_, i) => ({
        beatIndex: i + 1,
        visualAction: `主角手拿清香蒸炒酱第${i + 1}拍`,
        dialogue: '点小黄车下单清香蒸炒酱',
        durationSec: 12,
      }))
      const makeItem = () => itemRow(0, {
        stageOutputs: {
          script_analysis: { fullScriptText: '拿起清香蒸炒酱点小黄车下单', beats, estimatedDurationSec: 240 },
        },
      })
      const instructions = 'G1 G2 G3 G4\n- 洗稿：references/A.md'
      serviceMock.resolveWorkflowSkill.mockResolvedValue({
        ...skill(),
        persistedPackage: true,
        packageOrigin: 'stored',
        skillPackage: { files: { 'SKILL.md': instructions, 'references/A.md': '审核资料' }, instructions, frontmatter: {} },
      })
      const args = {
        workspaceOwnerId: 'ws-1',
        actorId: 'ws-1',
        batchRunId: 'run-1',
        itemId: 'item-0',
        stage: 'script_rewrite' as const,
      }
      const option = { id: 'skill-1', version: 3, paths: [], instruction: '', stagedReview: true, limit: 16 }

      // 1. isCommerceVideo === undefined without explicit product does NOT hard-throw QC_FAILED on regex-guessed prop
      db.items = [makeItem()]
      db.tasks = []
      llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
        const usr = String(messages.at(-1)?.content || '')
        const match = usr.match(/rule 必须逐字对应 (\[.*?\])。/)
        const gate = usr.match(/(G[1-4]) 第 (\d+) 次审核/)
        if (match && gate) {
          const rules = JSON.parse(match[1]) as string[]
          return {
            content: JSON.stringify({
              checks: rules.map((rule, i) => ({
                rule,
                scene: gate[1] === 'G3' ? i + 1 : 1,
                result: 'pass',
                severity: 'none',
                finding: `${rule}核验通过`,
              })),
            }),
          }
        }
        if (usr.includes('原剧本总览')) {
          return {
            content: JSON.stringify({
              title: '改编',
              stagingPlan: '分段规划',
              handoffs: [{ afterPart: 1, state: '苏晚已经把花束稳稳交给婆婆' }, { afterPart: 2, state: '陆沉拎着生日蛋糕推门回家' }],
              propRenameMap: { 清香蒸炒酱: '老鸭汤' },
            }),
          }
        }
        return { content: JSON.stringify({ scenes: [{ ...scene('把老鸭汤端上桌'), dialogue: '林小川：趁热喝' }] }) }
      })
      await runBatchItemStage({
        ...args,
        stageParamsOverride: { targetDurationSec: 240, packageAgentV2: option } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'],
      })
      const tUndef = db.tasks.at(-1)!
      const rUndef = await runBatchItemStage({
        ...args,
        taskId: tUndef.id,
        executionKey: tUndef.payload.executionKey,
        stageParamsOverride: tUndef.payload.stageParamsOverride,
      })
      expect(rUndef.item.errorMessage).toBeFalsy()
      expect(rUndef.outcome).toBe('waiting_review')

      // 2. G3/G4 soft-gate polish (max 1 round) still has P1 -> fails with pendingDraft & pendingEdits preserved
      db.items = [makeItem()]
      db.tasks = []
      llmMock.runModelGatewayTextCompletion.mockImplementation(async ({ messages }) => {
        const usr = String(messages.at(-1)?.content || '')
        const match = usr.match(/rule 必须逐字对应 (\[.*?\])。/)
        const gate = usr.match(/(G[1-4]) 第 (\d+) 次审核/)
        if (match && gate) {
          const rules = JSON.parse(match[1]) as string[]
          return {
            content: JSON.stringify({
              checks: rules.map((rule, i) => {
                const isG4Issue = gate[1] === 'G4' && i === 0
                return {
                  rule,
                  scene: gate[1] === 'G3' ? i + 1 : 1,
                  result: isG4Issue ? 'issue' : 'pass',
                  severity: isG4Issue ? 'P1' : 'none',
                  finding: isG4Issue ? '台词略显生硬' : `${rule}核验通过`,
                }
              }),
            }),
          }
        }
        if (usr.includes('可修订指明场次')) {
          return { content: JSON.stringify({ edits: [{ scene: 1, field: 'dialogue', before: '林小川：趁热喝', after: '林小川：赶紧趁热尝尝' }] }) }
        }
        if (usr.includes('原剧本总览')) {
          return {
            content: JSON.stringify({
              title: '改编',
              stagingPlan: '分段规划',
              handoffs: [{ afterPart: 1, state: '苏晚已经把花束稳稳交给婆婆' }, { afterPart: 2, state: '陆沉拎着生日蛋糕推门回家' }],
            }),
          }
        }
        return { content: JSON.stringify({ scenes: [{ ...scene('把菜端上桌'), dialogue: '林小川：趁热喝' }] }) }
      })
      await runBatchItemStage({
        ...args,
        stageParamsOverride: {
          isCommerceVideo: false,
          targetDurationSec: 240,
          packageAgentV2: option,
        } as unknown as Parameters<typeof runBatchItemStage>[0]['stageParamsOverride'],
      })
      const tSoft = db.tasks.at(-1)!
      const rSoft = await runBatchItemStage({
        ...args,
        taskId: tSoft.id,
        executionKey: tSoft.payload.executionKey,
        stageParamsOverride: tSoft.payload.stageParamsOverride,
      })
      expect(rSoft.outcome).toBe('failed')
      const softReport = rSoft.item.stageOutputs.packageReports?.script_rewrite
      expect(softReport?.pendingDraft?.scenes?.length).toBe(3)
      expect(rSoft.item.errorMessage).toContain('1 轮定向润色后仍有 P0/P1')
      expect(softReport?.issues?.length).toBeGreaterThan(0)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
