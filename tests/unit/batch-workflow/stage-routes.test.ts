import { beforeEach, describe, expect, it, vi } from 'vitest'
import { executionChoices } from '@/components/batch-workflow/ExecutionBar'
import { serverMaterials } from '@/lib/batch-workflow/server-materials'
import type { BatchItemDTO, WorkflowSkillDTO } from '@/lib/batch-workflow/types'
import { NextRequest } from 'next/server'

const auth = vi.hoisted(() => ({
  requireUserAuth: vi.fn(),
  isErrorResponse: (value: unknown) => value instanceof Response,
}))
const access = vi.hoisted(() => ({
  getWorkspaceActor: vi.fn(),
  isProjectHiddenFromActor: vi.fn(async () => false),
}))
const service = vi.hoisted(() => ({
  getBatchRunById: vi.fn(),
  getBatchRunWithStatusSync: vi.fn(),
}))
const executor = vi.hoisted(() => ({
  runBatchItemStage: vi.fn(),
  syncBatchItemTaskStatuses: vi.fn(async () => ({ changed: false, hasPendingAsyncTasks: false })),
  reviewBatchItemStage: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: { opsAuditLog: { findFirst: async () => null } } }))
vi.mock('@/lib/api-auth', () => auth)
vi.mock('@/lib/collaboration/access', () => access)
vi.mock('@/lib/batch-workflow/service', () => service)
vi.mock('@/lib/batch-workflow/executor', () => executor)
vi.mock('@/lib/account/request-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/account/request-context')>()),
  setAccountActorContext: vi.fn(),
}))

import { POST as stepPOST } from '@/app/api/batch-workflow/runs/[runId]/items/[itemId]/step/route'
import { POST as syncPOST } from '@/app/api/batch-workflow/runs/[runId]/sync/route'
import { POST as reviewPOST } from '@/app/api/batch-workflow/runs/[runId]/items/[itemId]/review/route'

const runResult = { id: 'run-1', projectId: 'project-1' }
const itemResult = { id: 'item-1', revision: 3 }
const stepContext = { params: Promise.resolve({ runId: 'run-1', itemId: 'item-1' }) }
const syncContext = { params: Promise.resolve({ runId: 'run-1' }) }

function request(path: string, body: Record<string, unknown>) {
  return new NextRequest(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(body) })
}

beforeEach(() => {
  vi.clearAllMocks()
  auth.requireUserAuth.mockResolvedValue({ session: { user: { id: 'u-1', role: 'owner', permissions: ['admin'] } } })
  access.getWorkspaceActor.mockReturnValue({ actorId: 'u-1', workspaceOwnerId: 'ws-1' })
  service.getBatchRunById.mockResolvedValue(runResult)
  executor.runBatchItemStage.mockResolvedValue({ run: runResult, item: itemResult, stage: 'script_rewrite', outcome: 'running' })
})

describe('POST step async contract', () => {
  it('returns queued/running immediately and forwards expectedRevision', async () => {
    const res = await stepPOST(request('/api/batch-workflow/runs/run-1/items/item-1/step', {
      stage: 'script_rewrite', expectedRevision: 2,
    }), stepContext)
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({
      queued: true, run: runResult, item: itemResult, stage: 'script_rewrite',
      outcome: 'running', stageOutcome: 'running',
    })
    expect(executor.runBatchItemStage).toHaveBeenCalledWith(expect.objectContaining({
      workspaceOwnerId: 'ws-1', actorId: 'u-1', expectedRevision: 2, stage: 'script_rewrite',
    }))
  })

  it('keeps legacy result fields for synchronous terminal outcomes', async () => {
    executor.runBatchItemStage.mockResolvedValue({ run: runResult, item: itemResult, stage: 'video_gen', outcome: 'waiting_review' })
    const res = await stepPOST(request('/api/batch-workflow/runs/run-1/items/item-1/step', { stage: 'video_gen' }), stepContext)
    await expect(res.json()).resolves.toMatchObject({ queued: false, outcome: 'waiting_review', stageOutcome: 'waiting_review' })
  })

  it('maps duplicate submissions to 409 STAGE_ALREADY_RUNNING', async () => {
    const { ApiError } = await import('@/lib/api-errors')
    executor.runBatchItemStage.mockRejectedValue(new ApiError('STAGE_ALREADY_RUNNING'))
    const res = await stepPOST(request('/api/batch-workflow/runs/run-1/items/item-1/step', { stage: 'script_rewrite' }), stepContext)
    expect(res.status).toBe(409)
    await expect(res.json()).resolves.toMatchObject({ code: 'STAGE_ALREADY_RUNNING' })
  })

  it('maps revision conflicts to 409 STALE_REVISION', async () => {
    const { ApiError } = await import('@/lib/api-errors')
    executor.runBatchItemStage.mockRejectedValue(new ApiError('STALE_REVISION'))
    const res = await stepPOST(request('/api/batch-workflow/runs/run-1/items/item-1/step', { stage: 'script_rewrite', expectedRevision: 1 }), stepContext)
    expect(res.status).toBe(409)
    await expect(res.json()).resolves.toMatchObject({ code: 'STALE_REVISION' })
  })

  it('rejects a hidden project before scheduling', async () => {
    access.isProjectHiddenFromActor.mockResolvedValueOnce(true)
    const res = await stepPOST(request('/api/batch-workflow/runs/run-1/items/item-1/step', { stage: 'script_rewrite' }), stepContext)
    expect(res.status).toBe(403)
    expect(executor.runBatchItemStage).not.toHaveBeenCalled()
  })

  it('rejects a negative or fractional expectedRevision', async () => {
    const res = await stepPOST(request('/api/batch-workflow/runs/run-1/items/item-1/step', { stage: 'script_rewrite', expectedRevision: 1.5 }), stepContext)
    expect(res.status).toBe(400)
    expect(executor.runBatchItemStage).not.toHaveBeenCalled()
  })

  describe('S4 package execution settings', () => {
    const skill: WorkflowSkillDTO = {
      id: 'bound', version: 2, stage: 'storyboard', persistedPackage: true,
      name: 'board', slug: 'board', userId: 'u-1', isBuiltin: false, isDefault: false, track: 'test',
      parentSkillId: null, changeNote: null, description: null, systemPrompt: '', fewShotExamples: [],
      outputSchema: null, modelPreferences: null, qcRules: null, createdAt: '2026-01-01', updatedAt: '2026-01-01',
      packageOrigin: 'stored', skillPackage: {
        dirName: 'board', frontmatter: { name: 'board', description: '', slug: 'board', stage: 'storyboard' },
        instructions: 'Storyboard', skillMd: 'Storyboard', files: { 'SKILL.md': 'Storyboard' },
      },
    }
    const item = { stageOutputs: {} } as BatchItemDTO
    const base = { serverMaterials: true, id: skill.id, version: skill.version, instruction: '', limit: 16, planBoard: true }
    function submit(options: Record<string, unknown>, stage = 'storyboard') {
      return stepPOST(request('/api/batch-workflow/runs/run-1/items/item-1/step', {
        stage, stageParamsOverride: { packageAgentV2: options },
      }), stepContext)
    }
    beforeEach(() => {
      auth.requireUserAuth.mockResolvedValue({ session: { user: { id: 'u-1', role: 'storyboard', permissions: [] } } })
    })

    it('preserves bound member settings at 45s across planning and second-pass requests', async () => {
      const post = (stageParamsOverride:Record<string,unknown>) => stepPOST(request('/api/batch-workflow/runs/run-1/items/item-1/step', {
        stage:'storyboard', expectedRevision:3, stageParamsOverride,
      }),stepContext)
      const capable = {...skill,skillPackage:undefined,supportsRefinement:true}
      for (const saved of [{planBoard:false}, {planBoard:true,smart:false,parallelScenes:false}, {smart:true,planBoard:true,parallelScenes:true}, {autoRefine:true}]) {
        const choices = executionChoices(capable,item,saved)
        const options = {...base,...choices}
        expect('parallelScenes' in options).toBe(saved.planBoard !== false)
        expect(!!choices.autoRefine).toBe('autoRefine' in saved)
        const payload = {maxShotDurationSec:45,packageAgentV2:options}
        expect((await post(payload)).status).toBe(200)
        expect(executor.runBatchItemStage).toHaveBeenLastCalledWith(expect.objectContaining({stageParamsOverride:payload,expectedRevision:3}))
        const expanded = serverMaterials(skill,'storyboard','skill_package',true,item,options)
        expect(!!expanded.planBoard).toBe(choices.planBoard)
        expect(!!expanded.parallelScenes).toBe(!!choices.parallelScenes)
        expect(!!expanded.autoRefine).toBe(!!choices.autoRefine)
      }
      for (const ids of [['a'],['a','b']]) {
        const options = {serverMaterials:true,id:skill.id,version:skill.version,instruction:'',limit:ids.length,refine:{ids,note:'保持低机位'}}
        expect((await post({packageAgentV2:options})).status).toBe(200)
        expect(serverMaterials(skill,'storyboard','skill_package',true,item,options).refine).toEqual(options.refine)
        for (const patch of [{modelKey:'other'},{paths:[]},{resume:true},{autoRefine:true},{parallelScenes:true}]) {
          expect((await post({packageAgentV2:{...options,...patch}})).status).toBe(403)
        }
      }
      const change = {refinementChange:{batch:'b',ids:['a'],action:'apply'}}
      expect((await post(change)).status).toBe(200)
      for (const patch of [{modelKey:'other'},{skillId:'other'},{systemPrompt:'x'}]) {
        expect((await post({...change,...patch})).status).toBe(403)
        expect((await post({packageAgentV2:base,...patch})).status).toBe(403)
      }
    })

    it.each(['storyboard', 'personal', 'writer', 'owner'])('forwards default, serial and legacy settings for %s', async role => {
      auth.requireUserAuth.mockResolvedValue({ session: { user: { id: 'u-1', role, permissions: role === 'owner' ? ['admin'] : [] } } })
      for (const options of [
        { ...base, ...executionChoices(skill, item) },
        { ...base, ...executionChoices(skill, item, { parallelScenes: false }) },
        base, { ...base, resume: true },
      ]) {
        expect((await submit(options)).status).toBe(200)
        expect(executor.runBatchItemStage).toHaveBeenLastCalledWith(expect.objectContaining({
          stage: 'storyboard', stageParamsOverride: { packageAgentV2: options },
        }))
      }
    })

    it.each([
      { parallelScenes: 'true' }, { parallelScenes: null }, { planBoard: false }, { planBoard: undefined },
      { resume: true }, { assembleOnly: true }, { replyTo: 'question' }, { paths: [] },
      { serverMaterials: false }, { instruction: 'override' }, { unexpected: 1 },
    ])('blocks invalid member requests before execution %j', async patch => {
      expect((await submit({ ...base, parallelScenes: true, ...patch })).status).toBe(403)
      expect(executor.runBatchItemStage).not.toHaveBeenCalled()
    })

    it('allows explicit admin materials but rejects changing parallel mode on resume', async () => {
      auth.requireUserAuth.mockResolvedValue({ session: { user: { id: 'u-1', role: 'owner', permissions: ['admin'] } } })
      const admin = { id: skill.id, version: skill.version, paths: [], planBoard: true, parallelScenes: true, limit: 16 }
      expect((await submit(admin)).status).toBe(200)
      expect((await submit({ ...admin, resume: true })).status).toBe(400)
      expect(executor.runBatchItemStage).toHaveBeenCalledOnce()
    })

    it('restricts parallel settings to S4 and preserves server binding checks', async () => {
      const options = { ...base, parallelScenes: false }
      expect((await submit(options, 'script_rewrite')).status).toBe(403)
      expect(executor.runBatchItemStage).not.toHaveBeenCalled()
      for (const patch of [{ version: 1 }, { id: 'other' }]) {
        expect(() => serverMaterials(skill, 'storyboard', 'skill_package', true, item, { ...options, ...patch }))
          .toThrow('当前步骤绑定的安装包已变化')
      }
    })
  })

  it.each(['personal','writer','storyboard'])('allows %s to execute a server-managed package without exposing its internals', async role => {
    auth.requireUserAuth.mockResolvedValue({ session: { user: { id: 'u-1', role, permissions: [] } } })
    const report = {
      skillId: 'bound',
      version: 1,
      requests: 2,
      limit: 16,
      preloaded: ['private.md', 'private-unused-1.md', 'private-unused-2.md'],
      injectedPaths: ['private.md'],
      stepPreloads: [{ action: 'batch-workflow.script_rewrite.g1_1', paths: ['private.md'] }],
      turns: [{ text: 'PRIVATE_RAW' }],
      guide: { steps: ['PRIVATE_STEP'] },
    }
    const plan = { ...report, directions: [{ design: 'PRIVATE_RAW'.repeat(450) }], directionNotices: ['PRIVATE_RAW'] }
    const item = { ...itemResult, stageOutputs: { packageReports: { script_rewrite:report }, packageFailures: { storyboard: plan } } }
    executor.runBatchItemStage.mockResolvedValue({run:{...runResult,items:[item]}, item,stage:'script_rewrite',outcome:'waiting_review'})
    const opts = { serverMaterials:true,id:'bound',version:1,limit:16,instruction:'' }
    const submit = (options:unknown) => stepPOST(request('/api/batch-workflow/runs/run-1/items/item-1/step', {
      stage:'script_rewrite',stageParamsOverride:{packageAgentV2:options},
    }),stepContext)
    const res = await submit(opts)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.item.stageOutputs.packageReports.script_rewrite.preloadCount).toBe(1)
    expect(body.item.stageOutputs.packageReports.script_rewrite.declaredPreloadCount).toBe(3)
    expect(body.item.stageOutputs.packageFailures.storyboard.directionNotices).toEqual(['第 1 段镜头设计较长（4950 字），已完整保留。'])
    expect(JSON.stringify(body)).not.toMatch(/PRIVATE_RAW|PRIVATE_STEP|private\.md|private-unused/)
    expect(report.turns[0].text).toBe('PRIVATE_RAW')
    expect((await submit({...opts,paths:['private.md']})).status).toBe(403)
    expect(executor.runBatchItemStage).toHaveBeenCalledTimes(1)
  })

  it('rejects non-admin skill overrides with 403 FORBIDDEN', async () => {
    auth.requireUserAuth.mockResolvedValueOnce({ session: { user: { id: 'u-2', role: 'user', permissions: [] } } })
    const res = await stepPOST(request('/api/batch-workflow/runs/run-1/items/item-1/step', {
      stage: 'script_rewrite',
      skillIdOverride: 'skill-override',
    }), stepContext)
    expect(res.status).toBe(403)
    expect(executor.runBatchItemStage).not.toHaveBeenCalled()
  })

  it('forwards explicit targetDurationSec: null (follow source) and custom positive values, and rejects non-positive values', async () => {
    const resFollow = await stepPOST(request('/api/batch-workflow/runs/run-1/items/item-1/step', {
      stage: 'script_rewrite',
      stageParamsOverride: { rewriteIntensity: 'medium', targetDurationSec: null },
    }), stepContext)
    expect(resFollow.status).toBe(200)
    expect(executor.runBatchItemStage).toHaveBeenCalledWith(expect.objectContaining({
      stageParamsOverride: { rewriteIntensity: 'medium', targetDurationSec: null },
    }))

    const resCustom = await stepPOST(request('/api/batch-workflow/runs/run-1/items/item-1/step', {
      stage: 'script_rewrite',
      stageParamsOverride: { rewriteIntensity: 'medium', targetDurationSec: 95 },
    }), stepContext)
    expect(resCustom.status).toBe(200)

    const resBad = await stepPOST(request('/api/batch-workflow/runs/run-1/items/item-1/step', {
      stage: 'script_rewrite',
      stageParamsOverride: { rewriteIntensity: 'medium', targetDurationSec: -10 },
    }), stepContext)
    expect(resBad.status).toBe(400)
  })
})

describe('POST sync write-only status reconciliation', () => {
  it('calls executor sync and returns the complete run from the read accessor', async () => {
    const fullRun = {
      id: 'run-1',
      items: [{ id: 'item-1', stageOutputs: { script_analysis: { fullScriptText: '完整剧本' } } }],
    }
    service.getBatchRunById.mockResolvedValueOnce(runResult).mockResolvedValueOnce(fullRun)
    const res = await syncPOST(request('/api/batch-workflow/runs/run-1/sync', {}), syncContext)
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({ run: fullRun })
    expect(executor.syncBatchItemTaskStatuses).toHaveBeenCalledWith({ workspaceOwnerId: 'ws-1', batchRunId: 'run-1' })
    expect(service.getBatchRunWithStatusSync).not.toHaveBeenCalled()
    expect(service.getBatchRunById).toHaveBeenLastCalledWith({ workspaceOwnerId: 'ws-1', runId: 'run-1', includeItems: true })
  })

  it('rejects cross-workspace runs without syncing', async () => {
    service.getBatchRunById.mockResolvedValue(null)
    const res = await syncPOST(request('/api/batch-workflow/runs/run-1/sync', {}), syncContext)
    expect(res.status).toBe(404)
    expect(executor.syncBatchItemTaskStatuses).not.toHaveBeenCalled()
  })

  it('rejects hidden projects without syncing', async () => {
    access.isProjectHiddenFromActor.mockResolvedValueOnce(true)
    const res = await syncPOST(request('/api/batch-workflow/runs/run-1/sync', {}), syncContext)
    expect(res.status).toBe(403)
    expect(executor.syncBatchItemTaskStatuses).not.toHaveBeenCalled()
  })
})

describe('POST review revision forwarding', () => {
  it('saves an ordinary storyboard member draft without submitting a paid step',async()=>{
    auth.requireUserAuth.mockResolvedValue({session:{user:{id:'u-1',role:'storyboard',permissions:[]}}})
    executor.reviewBatchItemStage.mockResolvedValue({run:runResult,item:itemResult})
    const draft={stage:'storyboard',action:'save_draft',expectedRevision:3,editedOutput:{shots:[{shotId:'a',durationSec:6,inputMode:'text',videoPrompt:'人工编辑'}]}}
    const response=await reviewPOST(request('/api/batch-workflow/runs/run-1/items/item-1/review',draft),stepContext)
    expect(response.status).toBe(200)
    expect(executor.reviewBatchItemStage).toHaveBeenCalledWith(expect.objectContaining({...draft,workspaceOwnerId:'ws-1'}))
    expect(executor.runBatchItemStage).not.toHaveBeenCalled()
  })
  it('passes expectedRevision to the executor', async () => {
    executor.reviewBatchItemStage.mockResolvedValue({ run: runResult, item: itemResult })
    const res = await reviewPOST(request('/api/batch-workflow/runs/run-1/items/item-1/review', {
      stage: 'script_rewrite', action: 'approve', expectedRevision: 7,
    }), stepContext)
    expect(res.status).toBe(200)
    expect(executor.reviewBatchItemStage).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 7 }))
  })
})
