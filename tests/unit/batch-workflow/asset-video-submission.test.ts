import { beforeEach, describe, expect, it, vi } from 'vitest'
const db = vi.hoisted(() => ({ items: [] as any[], assets: [] as any[], tasks: [] as any[], run: {} as any }))
const prismaMock = vi.hoisted(() => ({
  batchRun: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() }, batchItem: { findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  task: { findUnique: vi.fn(), findMany: vi.fn() }, user: { findMany: vi.fn() }, frameosMaterial: { findMany: vi.fn() },
  frameosToolboxAsset: { create: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
}))
const submitMock = vi.hoisted(() => ({ submitTask: vi.fn() }))
const serviceMock = vi.hoisted(() => ({ resolveWorkflowSkill: vi.fn() }))
const llmMock = vi.hoisted(() => ({ runModelGatewayTextCompletion: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/task/submitter', () => submitMock)
vi.mock('@/lib/model-gateway/llm', () => llmMock)
vi.mock('@/lib/billing/service', () => ({
  withTextBilling: async (_u: string, _m: string, _in: number, _out: number, _r: unknown, fn: () => Promise<unknown>) => await fn(),
}))
vi.mock('@/lib/batch-workflow/service', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/batch-workflow/service')>()), resolveWorkflowSkill: serviceMock.resolveWorkflowSkill }))
vi.mock('@/lib/platform-services/config', () => ({ getPlatformServiceConfigResponse: () => ({ models: [], defaults: {} }) }))
vi.mock('@/lib/platform-services/model-selection', () => ({ resolveModelKeyForViewer: vi.fn(), listSelectableModelsForViewer: vi.fn(() => [{ modelKey: 'fallback', runtimeModelKey: 'fallback' }]) }))
vi.mock('@/lib/api-config', () => ({ resolveModelSelection: vi.fn(async (_u: string, key: string) => ({ modelKey: key })) }))
vi.mock('@/lib/llm-client', () => ({ getCompletionContent: (value: any) => value?.content ?? '' }))
vi.mock('@/lib/model-capabilities/lookup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/model-capabilities/lookup')>()
  return {
    getCapabilityOptionFields: (type: 'llm' | 'image' | 'video', capabilities?: Record<string, unknown>) =>
      capabilities && Object.keys(capabilities).length > 0
        ? actual.getCapabilityOptionFields(type, capabilities)
        : { duration: [4, 5, 6, 7, 8, 9, 10, 11, 12, 15], resolution: ['480p', '720p', '1080p'] },
    resolveBuiltinCapabilitiesByModelKey: () => ({}),
  }
})
import {
  generateBatchItemAssets,
  generateBatchItemReverseAngleAsset,
  generateBatchItemVideos,
  resolveImageGenerationOptionsForCapabilities,
  reviewBatchItemStage,
  runBatchItemStage,
  runStageSkillTrial,
  syncBatchItemTaskStatuses,
} from '@/lib/batch-workflow/executor'
import { resolveModelKeyForViewer } from '@/lib/platform-services/model-selection'
import { BUILTIN_WORKFLOW_SKILLS } from '@/lib/batch-workflow/builtin-presets'
import { LOCATION_REVERSE_ANGLE_PROMPT, WORKFLOW_STAGES, type WorkflowSkillDTO } from '@/lib/batch-workflow/types'

const now = new Date().toISOString()
function shot(index: number) { return { shotId: `s${index}`, shotIndex: index, sceneIndex: 1, title: `S${index}`, durationSec: 7, shotType: '近景', cameraMovement: '固定', visualDescription: '视觉', videoPrompt: `prompt-${index}`, referencedAssetIds: [], referencedAssetNames: [], inputMode: 'text', negativeConstraints: '' } }
function skill(modelPreferences: Record<string, unknown> = {}) { return { id: 'skill', userId: null, isBuiltin: true, slug: 'skill', name: 'S', track: 'short_drama_commerce', stage: 'video_gen', version: 1, parentSkillId: null, changeNote: null, isDefault: true, description: null, systemPrompt: '', fewShotExamples: [], outputSchema: null, modelPreferences, qcRules: null, createdAt: now, updatedAt: now } as WorkflowSkillDTO }
function setup(count = 1, output?: Record<string, unknown>, skillPrefs?: Record<string, unknown>) {
  db.items = [{ id: 'item', batchRunId: 'run', revision: 0, executionKey: null, index: 0, title: 'Item', inputPayload: {}, currentStage: 'video_gen', status: 'queued', stageStates: Object.fromEntries(WORKFLOW_STAGES.map((s) => [s, { status: 'pending', skillSlug: '' }])), stageOutputs: output || { storyboard: { aspectRatio: '9:16', totalDurationSec: count * 5, pacingStyle: '', videoModelKey: '', supportsFirstLastFrame: true, allowedDurationRange: { min: 4, max: 15 }, shots: Array.from({ length: count }, (_, i) => shot(i + 1)) } }, errorMessage: null, createdAt: new Date(now), updatedAt: new Date(now) }]
  db.run = {
    id: 'run', userId: 'ws', createdById: 'ws', workId: null, projectId: 'p', templateId: 't',
    templateSnapshot: {
      id: 't', modelConfig: { videoModelKey: 'run-video', videoDurationSeconds: 5, videoAspectRatio: '16:9' },
      stageParams: { video_gen: { resolution: '480p' } },
      stages: WORKFLOW_STAGES.map((stage) => ({
        stage, label: stage, skillSlug: '', gateMode: 'manual_review', enabled: true,
        ...(stage === 'video_gen' ? { options: { aspectRatio: '1:1' } } : {}),
      })),
    },
    title: 'R', track: 'short_drama_commerce', runMode: 'gated', status: 'running', totalItems: 1, completedItems: 0, failedItems: 0,
    createdAt: new Date(now), updatedAt: new Date(now), items: db.items,
  }
  db.assets = []; db.tasks = []
  serviceMock.resolveWorkflowSkill.mockResolvedValue(skill(skillPrefs || { videoModelKey: 'skill-video', durationSeconds: 8, generateAudio: true, defaultStageParams: { resolution: '1080p', generateAudio: true } }))
}
beforeEach(() => {
  vi.clearAllMocks(); setup()
  prismaMock.batchRun.findFirst.mockImplementation(async () => db.run); prismaMock.batchRun.findUnique.mockImplementation(async () => db.run); prismaMock.batchRun.update.mockImplementation(async ({ data }: any) => ({ ...db.run, ...data }))
  prismaMock.batchItem.findUnique.mockImplementation(async () => db.items[0]); prismaMock.batchItem.findFirst.mockImplementation(async () => db.items[0])
  prismaMock.batchItem.updateMany.mockImplementation(async ({ where, data }: any) => { if (db.items[0].revision !== where.revision) return { count: 0 }; const { revision, ...patch } = data; Object.assign(db.items[0], patch, { revision: db.items[0].revision + 1 }); return { count: 1 } })
  prismaMock.task.findUnique.mockResolvedValue(null); prismaMock.task.findMany.mockResolvedValue([]); prismaMock.user.findMany.mockResolvedValue([]); prismaMock.frameosMaterial.findMany.mockResolvedValue([])
  prismaMock.frameosToolboxAsset.create.mockImplementation(async ({ data }: any) => { const row = { id: `asset-${db.assets.length + 1}`, ...data, updatedAt: new Date(now) }; db.assets.push(row); return row })
  prismaMock.frameosToolboxAsset.updateMany.mockResolvedValue({ count: 1 })
  prismaMock.frameosToolboxAsset.findMany.mockResolvedValue([])
  submitMock.submitTask.mockImplementation(async ({ targetId }: any) => ({ taskId: `task-${targetId}` }))
  vi.mocked(resolveModelKeyForViewer).mockImplementation((_c, key) => ({ allowed: true, modelKey: key, runtimeModelKey: key }))
})
function videos(overrides: Record<string, unknown> = {}) { return generateBatchItemVideos({ workspaceOwnerId: 'ws', actorId: 'ws', batchRunId: 'run', itemId: 'item', ...overrides }) }

describe('S5 skill precedence and bounded submission', () => {
  it('applies skill/template < run modelConfig < per-shot override and clamps durations', async () => {
    const result = await videos({ shotIds: ['s1'], shotOverrides: { s1: { prompt: 'override', durationSeconds: 99, inputMode: 'firstlastframe' } } })
    expect(result.outcome).toBe('running')
    expect(submitMock.submitTask).toHaveBeenCalledOnce()
    const request = submitMock.submitTask.mock.calls[0][0]
    expect(request.payload).toMatchObject({ prompt: 'override', aspectRatio: '16:9', resolution: '480p', inputMode: 'text', videoModel: 'run-video', duration: 15 })
    expect(result.item.stageOutputs.video_gen?.shots[0]).toMatchObject({ durationSec: 15, prompt: 'override' })
  })
  it('honors user modelConfig videoResolution/aspectRatio/generateAudio over stale template 720p stageParams', async () => {
    db.run.templateSnapshot.modelConfig = {
      videoModelKey: 'run-video',
      videoDurationSeconds: 5,
      videoAspectRatio: '16:9',
      videoResolution: '1080p',
      videoGenerateAudio: false,
      videoInputMode: 'text',
    }
    db.run.templateSnapshot.stageParams = {
      video_gen: { resolution: '720p', aspectRatio: '9:16', generateAudio: true, inputMode: 'text' },
    }
    db.run.templateSnapshot.stages = db.run.templateSnapshot.stages.map((s: any) =>
      s.stage === 'video_gen' ? { ...s, options: { resolution: '720p', aspectRatio: '9:16', generateAudio: true } } : s)

    const res1080 = await videos({ shotIds: ['s1'] })
    expect(res1080.outcome).toBe('running')
    expect(submitMock.submitTask.mock.calls[0][0].payload).toMatchObject({
      resolution: '1080p',
      aspectRatio: '16:9',
      generateAudio: false,
    })
    expect(res1080.item.stageOutputs.video_gen?.resolution).toBe('1080p')

    // Switching modelConfig to 480p must submit 480p even though stale stageParams still says 720p
    db.run.templateSnapshot.modelConfig.videoResolution = '480p'
    db.items[0].stageOutputs.video_gen = undefined
    const res480 = await videos({ shotIds: ['s1'] })
    expect(res480.outcome).toBe('running')
    expect(submitMock.submitTask.mock.calls[1][0].payload).toMatchObject({ resolution: '480p' })
    expect(res480.item.stageOutputs.video_gen?.resolution).toBe('480p')

    // Explicit per-call stageParamsOverride still wins over modelConfig
    db.items[0].stageOutputs.video_gen = undefined
    const resOverride = await runBatchItemStage({
      workspaceOwnerId: 'ws',
      actorId: 'ws',
      batchRunId: 'run',
      itemId: 'item',
      stage: 'video_gen',
      shotIds: ['s1'],
      stageParamsOverride: { resolution: '720p' },
    })
    expect(resOverride.outcome).toBe('running')
    expect(submitMock.submitTask.mock.calls[2][0].payload).toMatchObject({ resolution: '720p' })
  })
  it('does not silently fall back when an explicit stage video model is unavailable', async () => {
    db.run.templateSnapshot.stages = db.run.templateSnapshot.stages.map((s: any) =>
      s.stage === 'video_gen' ? { ...s, modelKey: 'explicit-stage-video' } : s)
    vi.mocked(resolveModelKeyForViewer).mockReturnValue({ allowed: false, reason: 'disabled' })
    const result = await videos()
    expect(result.outcome).toBe('failed'); expect(result.item.errorMessage).toContain('不可用'); expect(submitMock.submitTask).not.toHaveBeenCalled()
  })
  it('submits only explicit shotIds and rejects unconfirmed full regeneration', async () => {
    setup(2, { storyboard: { shots: [shot(1), shot(2)], aspectRatio: '9:16' }, video_gen: { shots: [{ shotId: 's1', takes: [{ takeIndex: 0, status: 'ready', videoUrl: 'old' }], selectedTakeIndex: 0 }, { shotId: 's2', takes: [], selectedTakeIndex: -1 }] } })
    await expect(videos()).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
    const result = await videos({ shotIds: ['s1'] })
    expect(submitMock.submitTask).toHaveBeenCalledOnce(); expect(submitMock.submitTask.mock.calls[0][0].payload.prompt).toBe('prompt-1')
    expect(result.item.stageOutputs.video_gen?.shots[0].takes).toHaveLength(2)
  })
  it('passes regenerateAll to the S5 core when ready takes exist, while the default remains rejected', async () => {
    setup(1, { storyboard: { shots: [shot(1)] }, video_gen: { shots: [{ shotId: 's1', takes: [{ takeIndex: 0, status: 'ready', videoUrl: 'old' }], selectedTakeIndex: 0 }] } })
    await expect(videos()).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
    const result = await videos({ regenerateAll: true })
    expect(result.outcome).toBe('running')
    expect(submitMock.submitTask).toHaveBeenCalledOnce()
    expect(result.item.stageOutputs.video_gen?.shots[0].takes).toHaveLength(2)
  })
  it('bounds concurrent submits to four, isolates failures and reports partial failure', async () => {
    setup(6); let active = 0, peak = 0, calls = 0
    submitMock.submitTask.mockImplementation(async ({ payload }: any) => {
      calls += 1
      active++; peak = Math.max(peak, active)
      await new Promise((r) => setTimeout(r, 5))
      active--
      if (payload.prompt === 'prompt-2') throw new Error('one failure')
      db.tasks.push({})
      return { taskId: `task-${calls}` }
    })
    const result = await videos()
    expect(peak).toBe(4); expect(submitMock.submitTask).toHaveBeenCalledTimes(6)
    expect(result.item.stageOutputs.video_gen?.shots.map((entry) => entry.takes.at(-1)!.status)).toContain('failed')
    expect(result.item.stageOutputs.video_gen?.shots.filter((entry) => entry.takes.at(-1)!.status === 'queued')).toHaveLength(5)
    expect(result.item.stageStates.video_gen.status).toBe('running')
    const synced = await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws', batchRunId: 'run', itemId: 'item' })
    expect(synced.hasPendingAsyncTasks).toBe(true)
    expect(result.item.stageOutputs.video_gen?.shots.map((entry) => entry.takes.at(-1)!.status)).toContain('failed')
  })
  it('late-registers a paid S5 take after executionKey replacement without changing state or selection', async () => {
    db.items[0].executionKey = 'exec'; db.items[0].status = 'running'
    db.items[0].stageStates.video_gen = { status: 'running', taskIds: ['worker'], startedAt: now }
    db.tasks = [{ id: 'worker', status: 'processing' }]
    submitMock.submitTask.mockImplementationOnce(async ({ targetId }: any) => {
      db.items[0].executionKey = 'replacement'; db.items[0].status = 'queued'; db.items[0].currentStage = 'storyboard'
      db.items[0].stageOutputs.video_gen = { modelKey: 'v', aspectRatio: '9:16', resolution: '720p', generateAudio: false, inputMode: 'text', readyCount: 0, totalCount: 1, pendingCount: 0, failedCount: 0, shots: [{ shotId: 's1', shotIndex: 1, title: 'S1', durationSec: 5, prompt: 'p', referencedAssetIds: [], takes: [], selectedTakeIndex: 0 }] }
      return { taskId: `task-${targetId}` }
    })
    const result = await runBatchItemStage({ workspaceOwnerId: 'ws', actorId: 'ws', batchRunId: 'run', itemId: 'item', stage: 'video_gen', executionKey: 'exec', taskId: 'worker' })
    expect(result.outcome).toBe('skipped')
    expect(db.items[0]).toMatchObject({ status: 'queued', currentStage: 'storyboard', executionKey: 'replacement' })
    expect(db.items[0].stageOutputs.video_gen.shots[0].selectedTakeIndex).toBe(0)
    expect(db.items[0].stageOutputs.video_gen.shots[0].takes).toHaveLength(1)
    expect(db.items[0].stageStates.video_gen.taskIds).toEqual(['worker', 'task-asset-1'])
  })
  it('late-registers a submitted S3 version after executionKey replacement without changing item state', async () => {
    setup(1, { asset_extraction: { styleBible: 'style', colorPalette: 'blue', lightingDirection: 'soft', items: [{ id: 'a1', kind: 'character', name: 'A', description: 'd', imagePrompt: 'p', aspectRatio: '1:1', status: 'pending', versions: [], selectedVersionIndex: -1 }] } })
    db.items[0].currentStage = 'asset_extraction'; db.items[0].status = 'running'; db.items[0].executionKey = 'exec'
    db.items[0].stageStates.asset_extraction = { status: 'running', taskIds: ['worker'], startedAt: now }
    db.items[0].stageOutputs.script_analysis = { fullScriptText: 'source', beats: [] }
    db.tasks = [{ id: 'worker', status: 'processing' }]
    llmMock.runModelGatewayTextCompletion.mockResolvedValue({ content: JSON.stringify({ items: [{ id: 'a1', kind: 'character', name: 'A', imagePrompt: 'p' }] }) })
    db.run.runMode = 'auto'
    db.run.templateSnapshot.stageParams = { asset_extraction: { autoGenerateImages: true } }
    submitMock.submitTask.mockImplementationOnce(async ({ targetId }: any) => {
      db.items[0].executionKey = 'replacement'; db.items[0].status = 'queued'
      db.items[0].stageOutputs.asset_extraction = { ...db.items[0].stageOutputs.asset_extraction, items: [{ id: 'a1', kind: 'character', name: 'A', description: 'd', imagePrompt: 'p', aspectRatio: '1:1', status: 'pending', versions: [], selectedVersionIndex: -1 }] }
      return { taskId: `task-${targetId}` }
    })
    const result = await runBatchItemStage({ workspaceOwnerId: 'ws', actorId: 'ws', batchRunId: 'run', itemId: 'item', stage: 'asset_extraction', executionKey: 'exec', taskId: 'worker' })
    expect(result.item.errorMessage).toBeNull()
    expect(result.outcome).toBe('skipped')
    expect(db.items[0]).toMatchObject({ status: 'queued', executionKey: 'replacement' })
    expect(db.items[0].stageOutputs.asset_extraction.items[0].versions).toHaveLength(1)
    expect(db.items[0].stageOutputs.asset_extraction.items[0].versions[0]).toMatchObject({ taskId: 'task-asset-1', status: 'queued' })
    expect(db.items[0].stageStates.asset_extraction.taskIds).toEqual(['worker', 'task-asset-1'])
  })
  it('deduplicates active shots on repeated submission', async () => {
    setup(1, { storyboard: { shots: [shot(1)], aspectRatio: '9:16' }, video_gen: { shots: [{ shotId: 's1', shotIndex: 1, takes: [{ takeIndex: 0, status: 'queued', taskId: 'old-task', videoUrl: null }], selectedTakeIndex: 0 }] } })
    const result = await videos()
    expect(submitMock.submitTask).not.toHaveBeenCalled(); expect(result.item.stageStates.video_gen.taskIds).toContain('old-task')
  })
})

describe('S3 bounded prompts and trial', () => {
  it('injects the shared style anchor into every bounded asset prompt', async () => {
    setup(1, {
      asset_extraction: {
        styleBible: 'ink-style',
        colorPalette: 'blue',
        lightingDirection: 'soft',
        items: Array.from({ length: 5 }, (_, i) => ({
          id: `a${i}`,
          kind: 'character',
          name: `A${i}`,
          description: 'x',
          imagePrompt: 'original',
          aspectRatio: i % 2 ? '1:1' : '3:4',
          aspectRatioCustomized: true,
          status: 'pending',
          versions: [],
          selectedVersionIndex: -1,
        })),
      },
    })
    const result = await generateBatchItemAssets({ workspaceOwnerId: 'ws', actorId: 'ws', batchRunId: 'run', itemId: 'item' })
    expect(result.submittedCount).toBe(5)
    for (const call of submitMock.submitTask.mock.calls) { expect(call[0].payload.prompt).toContain('ink-style'); expect(call[0].payload.prompt).toContain('blue'); expect(call[0].payload.prompt.length).toBeLessThanOrEqual(900) }
    expect(new Set(submitMock.submitTask.mock.calls.map((call) => call[0].payload.aspectRatio))).toEqual(new Set(['1:1', '3:4']))
  })

  it('uses modelConfig.imageAspectRatio (default 16:9) for non-customized S3 assets independently of videoAspectRatio (9:16)', async () => {
    setup(1, {
      asset_extraction: {
        styleBible: 'cinematic',
        items: [
          {
            id: 'char-1',
            kind: 'character',
            name: 'Hero',
            description: 'lead',
            imagePrompt: 'hero portrait',
            aspectRatio: '3:4',
            aspectRatioCustomized: false,
            status: 'pending',
            versions: [],
            selectedVersionIndex: -1,
          },
          {
            id: 'loc-custom',
            kind: 'location',
            name: 'Rooftop',
            description: 'night rooftop',
            imagePrompt: 'night city rooftop',
            aspectRatio: '3:2',
            aspectRatioCustomized: true,
            status: 'pending',
            versions: [],
            selectedVersionIndex: -1,
          },
        ],
      },
      storyboard: {
        aspectRatio: '9:16',
        totalDurationSec: 5,
        pacingStyle: '',
        videoModelKey: '',
        supportsFirstLastFrame: true,
        allowedDurationRange: { min: 4, max: 15 },
        shots: [shot(1)],
      },
    })
    db.run.templateSnapshot.modelConfig = {
      ...db.run.templateSnapshot.modelConfig,
      videoAspectRatio: '9:16',
    }
    const result = await generateBatchItemAssets({ workspaceOwnerId: 'ws', actorId: 'ws', batchRunId: 'run', itemId: 'item' })
    expect(result.submittedCount).toBe(2)
    expect(submitMock.submitTask.mock.calls[0][0].payload.aspectRatio).toBe('16:9')
    expect(submitMock.submitTask.mock.calls[1][0].payload.aspectRatio).toBe('3:2')

    submitMock.submitTask.mockClear()
    const videoRes = await videos()
    expect(videoRes.outcome).toBe('running')
    expect(submitMock.submitTask.mock.calls[0][0].payload.aspectRatio).toBe('9:16')
  })
  it('generates a sibling reverse-angle location asset anchored on the source scene image with exact prompt', async () => {
    setup(1, {
      asset_extraction: {
        styleBible: 'ink-style',
        colorPalette: '海上灰蓝，豪门冷黑',
        lightingDirection: '室内暖光',
        items: [
          {
            id: 'loc-1',
            kind: 'location',
            name: '豪门客厅',
            aliases: [],
            roleOrUsage: '核心场景',
            description: '豪华客厅',
            imagePrompt: '空镜场景摄影',
            aspectRatio: '16:9',
            status: 'ready',
            storageKey: 'toolbox-image/living-room.png',
            imageUrl: 'toolbox-image/living-room.png',
            versions: [{ versionIndex: 1, status: 'ready', storageKey: 'toolbox-image/living-room.png', imageUrl: 'toolbox-image/living-room.png', prompt: 'p', modelKey: 'm', aspectRatio: '16:9', source: 'generated', createdAt: '2026-12-02T00:00:00.000Z' }],
            selectedVersionIndex: 0,
          },
          {
            id: 'prop-1',
            kind: 'prop',
            name: '山药棒',
            aliases: [],
            roleOrUsage: '核心商品',
            description: '商品',
            imagePrompt: '静物摄影',
            aspectRatio: '1:1',
            status: 'pending',
            versions: [],
            selectedVersionIndex: -1,
          },
        ],
      },
    })
    const result = await generateBatchItemReverseAngleAsset({
      workspaceOwnerId: 'ws',
      actorId: 'ws',
      batchRunId: 'run',
      itemId: 'item',
      sourceAssetItemId: 'loc-1',
    })
    expect(result.submittedCount).toBe(1)
    expect(result.createdAsset.kind).toBe('location')
    expect(result.createdAsset.name).toBe('豪门客厅反打')
    expect(result.createdAsset.sourceAssetId).toBe('loc-1')
    expect(result.createdAsset.referenceImageUrl).toBe('toolbox-image/living-room.png')
    expect(submitMock.submitTask).toHaveBeenCalledOnce()
    const payload = submitMock.submitTask.mock.calls[0][0].payload
    expect(payload.referenceImages).toEqual(['toolbox-image/living-room.png'])
    expect(payload.aspectRatio).toBe('16:9')
    expect(payload.prompt).toContain('基于参考图生成同一空间的反打视角')
    expect(payload.prompt).toContain('无空间证据时默认生成一面正对镜头、平铺满画面的实墙')
    expect(payload.prompt).not.toContain('统一风格锚点')
    expect(payload.prompt.length).toBeLessThanOrEqual(900)
    expect(LOCATION_REVERSE_ANGLE_PROMPT.length).toBeLessThanOrEqual(900)
    // Sibling card inserted immediately after source location (index 1, before prop-1)
    const savedIds = db.items[0].stageOutputs.asset_extraction.items.map((a: { id: string }) => a.id)
    expect(savedIds).toEqual(['loc-1', result.createdAsset.id, 'prop-1'])
  })
  it('dry-runs normalized S5 parameters without submitting', async () => {
    const result = await runStageSkillTrial({ workspaceOwnerId: 'ws', actorId: 'ws', batchRunId: 'run', itemId: 'item', stage: 'video_gen' })
    expect(result.trialOutput).toMatchObject({ dryRun: true, modelKey: 'run-video', aspectRatio: '16:9', resolution: '480p', durationSeconds: 5, shotCount: 1 })
    expect(submitMock.submitTask).not.toHaveBeenCalled(); expect(db.items[0].revision).toBe(0)
  })
  it('requires explicit single-shot confirmation before real trial', async () => {
    await expect(runStageSkillTrial({ workspaceOwnerId: 'ws', actorId: 'ws', batchRunId: 'run', itemId: 'item', stage: 'video_gen', shotId: 's1' })).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
    await expect(runStageSkillTrial({ workspaceOwnerId: 'ws', actorId: 'ws', batchRunId: 'run', itemId: 'item', stage: 'video_gen', confirmCost: true })).rejects.toThrow()
    const result = await runStageSkillTrial({ workspaceOwnerId: 'ws', actorId: 'ws', batchRunId: 'run', itemId: 'item', stage: 'video_gen', confirmCost: true, shotId: 's1' })
    expect(result.trialOutput).toMatchObject({ dryRun: false, shotCount: 1, shotId: 's1' }); expect(submitMock.submitTask).toHaveBeenCalledOnce()
  })
  it('registers a real trial take without selecting it and rejects a double submission', async () => {
    setup(1, { storyboard: { shots: [shot(1)] }, video_gen: {
      modelKey: 'video', aspectRatio: '9:16', resolution: '720p', generateAudio: false, inputMode: 'text', readyCount: 1, totalCount: 1, pendingCount: 0, failedCount: 0,
      shots: [{ shotId: 's1', shotIndex: 1, title: 'S1', durationSec: 7, prompt: 'prompt-1', referencedAssetIds: [], takes: [{ takeIndex: 0, status: 'ready', videoUrl: 'old', taskId: 'old-task' }], selectedTakeIndex: 0 }],
    } })
    db.items[0].status = 'waiting_review'
    const trial = { workspaceOwnerId: 'ws', actorId: 'ws', batchRunId: 'run', itemId: 'item', stage: 'video_gen' as const, confirmCost: true, shotId: 's1' }
    const result = await runStageSkillTrial(trial)
    expect(result.trialOutput).toMatchObject({ dryRun: false, shotCount: 1 })
    expect(db.items[0].stageOutputs.video_gen.shots[0].takes).toHaveLength(2)
    expect(db.items[0].stageOutputs.video_gen.shots[0].selectedTakeIndex).toBe(0)
    expect(db.items[0].stageStates.video_gen.taskIds).toEqual(['task-asset-1'])
    expect(db.items[0]).toMatchObject({ status: 'waiting_review', currentStage: 'video_gen', executionKey: null })

    await expect(runStageSkillTrial(trial)).rejects.toMatchObject({ code: 'STAGE_ALREADY_RUNNING', message: '该镜头正在生成，请稍候。' })
    expect(submitMock.submitTask).toHaveBeenCalledOnce()
  })
  it('preserves concurrent shots and selections when registering the trial take', async () => {
    setup(2, { storyboard: { shots: [shot(1), shot(2)] } })
    submitMock.submitTask.mockImplementationOnce(async ({ targetId }: any) => {
      db.items[0].stageOutputs.video_gen = { shots: [
        { shotId: 's1', shotIndex: 1, takes: [], selectedTakeIndex: 0 },
        { shotId: 's2', shotIndex: 2, takes: [{ takeIndex: 0, taskId: 'other', status: 'ready', videoUrl: 'other-url' }], selectedTakeIndex: 0 },
      ] }
      return { taskId: `task-${targetId}` }
    })
    await runStageSkillTrial({ workspaceOwnerId: 'ws', actorId: 'ws', batchRunId: 'run', itemId: 'item', stage: 'video_gen', confirmCost: true, shotId: 's1' })
    const video = db.items[0].stageOutputs.video_gen
    expect(video.shots[0].selectedTakeIndex).toBe(0)
    expect(video.shots[0].takes.at(-1)).toMatchObject({ taskId: 'task-asset-1', status: 'queued' })
    expect(video.shots[1]).toMatchObject({ selectedTakeIndex: 0 })
    expect(video.shots[1].takes).toHaveLength(1)
  })
  it('removes redundant built-in S5 skills and never calls resolveWorkflowSkill for video_gen', async () => {
    const s5Skills = BUILTIN_WORKFLOW_SKILLS.filter((entry) => entry.stage === 'video_gen')
    expect(s5Skills).toEqual([])
    const res = await videos()
    expect(res.outcome).toBe('running')
    expect(serviceMock.resolveWorkflowSkill).not.toHaveBeenCalled()
  })
  it('keeps concurrently saved unrelated stage data during sync', async () => {
    setup(1, { storyboard: { shots: [shot(1)] }, video_gen: { shots: [{ shotId: 's1', takes: [{ takeIndex: 0, taskId: 't', assetId: 'a', status: 'queued' }], selectedTakeIndex: 0 }] } })
    prismaMock.batchItem.findFirst.mockImplementationOnce(async () => { db.items[0].stageOutputs.script_rewrite = { title: 'concurrent' }; return db.items[0] })
    prismaMock.task.findMany.mockResolvedValue([{ id: 't', status: 'processing', errorMessage: null }])
    await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws', batchRunId: 'run', itemId: 'item' })
    expect(db.items[0].stageOutputs.script_rewrite.title).toBe('concurrent')
  })

  it('enforces base-before-variant image generation: rejects single variant without base image, defers variant in batch wave 1, and auto-cascades wave 2 with base reference image', async () => {
    setup(1, {
      asset_extraction: {
        styleBible: '写实短剧',
        colorPalette: '自然',
        lightingDirection: '柔光',
        items: [
          {
            id: 'char_1',
            kind: 'character',
            name: '林月受伤前',
            aliases: [],
            roleOrUsage: '主要角色 · 车祸受伤前',
            description: '26岁女性，白衬衫干净完好',
            imagePrompt: '16:9横版角色视觉参考资产图，林月受伤前洁净状态',
            aspectRatio: '16:9',
            status: 'pending',
            versions: [],
            selectedVersionIndex: -1,
          },
          {
            id: 'char_2',
            kind: 'character',
            name: '林月受伤后',
            aliases: [],
            roleOrUsage: '主要角色 · 车祸受伤后',
            sourceAssetId: 'char_1',
            description: '26岁女性，额角擦伤渗血，左臂缠绷带',
            imagePrompt: '16:9横版角色视觉参考资产图，额角擦伤左臂绷带',
            aspectRatio: '16:9',
            status: 'pending',
            versions: [],
            selectedVersionIndex: -1,
          },
        ],
        readyCount: 0,
        totalCount: 2,
        pendingCount: 2,
        failedCount: 0,
      },
    })

    // 1. Explicitly requesting ONLY the variant when base image is missing -> rejected (400)
    await expect(
      generateBatchItemAssets({
        workspaceOwnerId: 'ws',
        actorId: 'ws',
        batchRunId: 'run',
        itemId: 'item',
        assetItemIds: ['char_2'],
      }),
    ).rejects.toThrow('请先生成主体参考图「林月受伤前」')
    expect(submitMock.submitTask).not.toHaveBeenCalled()

    // 2. Batch generation submits ONLY Wave 1 base asset (text-to-image, no referenceImages) and defers char_2
    const wave1 = await generateBatchItemAssets({
      workspaceOwnerId: 'ws',
      actorId: 'ws',
      batchRunId: 'run',
      itemId: 'item',
    })
    expect(wave1.submittedCount).toBe(1)
    expect(submitMock.submitTask).toHaveBeenCalledTimes(1)
    expect(submitMock.submitTask.mock.calls[0][0].payload.title).toBe('林月受伤前')
    expect(submitMock.submitTask.mock.calls[0][0].payload.referenceImages).toEqual([])
    const s3AfterWave1 = db.items[0].stageOutputs.asset_extraction
    expect(s3AfterWave1.items[0].status).toBe('queued')
    expect(s3AfterWave1.items[1].status).toBe('pending')
    expect(s3AfterWave1.items[1].awaitingSourceAsset).toBe(true)

    // 3. Once Wave 1 base asset becomes ready, syncBatchItemTaskStatuses auto-cascades Wave 2 with base image as referenceImages!
    const baseToolboxAssetId = s3AfterWave1.items[0].toolboxAssetId
    prismaMock.frameosToolboxAsset.findMany.mockResolvedValueOnce([
      {
        id: baseToolboxAssetId,
        status: 'ready',
        resultUrl: 'cos/char1-base.png',
        materialId: 'mat-char-1',
        errorMessage: null,
        params: {},
        updatedAt: new Date(),
      },
    ])
    const syncRes = await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws', batchRunId: 'run', itemId: 'item' })
    expect(syncRes.changed).toBe(true)
    expect(syncRes.hasPendingAsyncTasks).toBe(true)
    expect(submitMock.submitTask).toHaveBeenCalledTimes(2)
    const wave2Payload = submitMock.submitTask.mock.calls[1][0].payload
    expect(wave2Payload.title).toBe('林月受伤后')
    expect(wave2Payload.referenceImages).toEqual(['cos/char1-base.png'])
    expect(wave2Payload.prompt).toContain('基于参考图中同一人物的五官、肤色、发色、发型与身形严格保持同一身份')
    const s3AfterWave2 = db.items[0].stageOutputs.asset_extraction
    expect(s3AfterWave2.items[0].status).toBe('ready')
    expect(s3AfterWave2.items[1].status).toBe('queued')
    expect(s3AfterWave2.items[1].awaitingSourceAsset).toBe(false)
  })

  it('cleanly unblocks and fails deferred variant when base asset fails during sync (no infinite hang)', async () => {
    setup(1, {
      asset_extraction: {
        styleBible: '写实短剧',
        colorPalette: '自然',
        lightingDirection: '柔光',
        items: [
          {
            id: 'char_1',
            kind: 'character',
            name: '林月受伤前',
            aliases: [],
            roleOrUsage: '主要角色',
            description: '主图',
            imagePrompt: '主图',
            aspectRatio: '16:9',
            status: 'queued',
            toolboxAssetId: 'tb-base-fail',
            taskId: 'task-base-fail',
            versions: [{
              versionIndex: 1,
              toolboxAssetId: 'tb-base-fail',
              taskId: 'task-base-fail',
              prompt: '主图',
              aspectRatio: '16:9',
              source: 'generated',
              status: 'queued',
              createdAt: '2026-12-03T00:00:00.000Z',
            }],
            selectedVersionIndex: 0,
          },
          {
            id: 'char_2',
            kind: 'character',
            name: '林月受伤后',
            aliases: [],
            roleOrUsage: '主要角色',
            sourceAssetId: 'char_1',
            awaitingSourceAsset: true,
            description: '变体',
            imagePrompt: '变体',
            aspectRatio: '16:9',
            status: 'pending',
            versions: [],
            selectedVersionIndex: -1,
          },
        ],
        readyCount: 0,
        totalCount: 2,
        pendingCount: 1,
        failedCount: 0,
      },
    })

    prismaMock.frameosToolboxAsset.findMany.mockResolvedValueOnce([
      {
        id: 'tb-base-fail',
        status: 'failed',
        resultUrl: null,
        materialId: null,
        errorMessage: '上游出图失败',
        params: {},
        updatedAt: new Date(),
      },
    ])
    const syncRes = await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws', batchRunId: 'run', itemId: 'item' })
    expect(syncRes.changed).toBe(true)
    expect(syncRes.hasPendingAsyncTasks).toBe(false)
    expect(submitMock.submitTask).not.toHaveBeenCalled()
    const s3 = db.items[0].stageOutputs.asset_extraction
    expect(s3.items[1].status).toBe('failed')
    expect(s3.items[1].awaitingSourceAsset).toBe(false)
    expect(s3.items[1].errorMessage).toContain('前置主体图「林月受伤前」生成失败')
  })

  it('enforces base-before-variant (Wave 1 text-to-image -> Wave 2 image-to-image) for BOTH prop and location causal variants', async () => {
    setup(1, {
      asset_extraction: {
        styleBible: '写实乡村电影质感',
        colorPalette: '暖土黄与冷雨灰',
        lightingDirection: '自然光',
        items: [
          {
            id: 'prop_1',
            kind: 'prop',
            name: '籽棉垛_晴天干燥',
            aliases: [],
            roleOrUsage: '核心道具 · 完好干燥态',
            description: '麻绳捆扎饱满干燥的籽棉包',
            imagePrompt: '16:9横版物品主体参考图，干燥饱满的籽棉垛',
            aspectRatio: '16:9',
            status: 'pending',
            versions: [],
            selectedVersionIndex: -1,
          },
          {
            id: 'prop_2',
            kind: 'prop',
            name: '籽棉垛_暴雨淋湿',
            aliases: [],
            roleOrUsage: '核心道具 · 淋湿受潮态',
            sourceAssetId: 'prop_1',
            description: '被雨水浸透变暗发沉、塑料布扯开一角的同款籽棉垛',
            imagePrompt: '16:9横版物品状态变体图，籽棉垛淋湿发暗',
            aspectRatio: '16:9',
            status: 'pending',
            versions: [],
            selectedVersionIndex: -1,
          },
          {
            id: 'loc_1',
            kind: 'location',
            name: '村北河坝棉堆旁_晴日',
            aliases: [],
            roleOrUsage: '核心场景 · 晴天初始态',
            description: '河坝土坡空地，晴日自然光',
            imagePrompt: '16:9横版环境主体参考图，村北河坝空地晴日',
            aspectRatio: '16:9',
            status: 'pending',
            versions: [],
            selectedVersionIndex: -1,
          },
          {
            id: 'loc_2',
            kind: 'location',
            name: '村北河坝棉堆旁_暴雨泥泞',
            aliases: [],
            roleOrUsage: '核心场景 · 暴雨泥泞态',
            sourceAssetId: 'loc_1',
            description: '同一处河坝空地，乌云暴雨积水泥泞',
            imagePrompt: '16:9横版环境状态变体图，暴雨泥泞的河坝',
            aspectRatio: '16:9',
            status: 'pending',
            versions: [],
            selectedVersionIndex: -1,
          },
        ],
        readyCount: 0,
        totalCount: 4,
        pendingCount: 4,
        failedCount: 0,
      },
    })

    // 1. Direct generation of prop variant or location variant without base image must be rejected with kind-aware error
    await expect(
      generateBatchItemAssets({
        workspaceOwnerId: 'ws',
        actorId: 'ws',
        batchRunId: 'run',
        itemId: 'item',
        assetItemIds: ['prop_2'],
      }),
    ).rejects.toThrow('以保证同一物品造型材质一致、前后不穿帮')

    await expect(
      generateBatchItemAssets({
        workspaceOwnerId: 'ws',
        actorId: 'ws',
        batchRunId: 'run',
        itemId: 'item',
        assetItemIds: ['loc_2'],
      }),
    ).rejects.toThrow('以保证同一环境空间结构一致、前后不穿帮')
    expect(submitMock.submitTask).not.toHaveBeenCalled()

    // 2. Batch generation submits ONLY Wave 1 bases (prop_1 and loc_1, text-to-image) and defers prop_2 / loc_2
    const wave1 = await generateBatchItemAssets({
      workspaceOwnerId: 'ws',
      actorId: 'ws',
      batchRunId: 'run',
      itemId: 'item',
    })
    expect(wave1.submittedCount).toBe(2)
    expect(submitMock.submitTask).toHaveBeenCalledTimes(2)
    expect(submitMock.submitTask.mock.calls[0][0].payload.title).toBe('籽棉垛_晴天干燥')
    expect(submitMock.submitTask.mock.calls[0][0].payload.referenceImages).toEqual([])
    expect(submitMock.submitTask.mock.calls[1][0].payload.title).toBe('村北河坝棉堆旁_晴日')
    expect(submitMock.submitTask.mock.calls[1][0].payload.referenceImages).toEqual([])

    const s3Wave1 = db.items[0].stageOutputs.asset_extraction
    expect(s3Wave1.items.find((x: any) => x.id === 'prop_2')?.awaitingSourceAsset).toBe(true)
    expect(s3Wave1.items.find((x: any) => x.id === 'loc_2')?.awaitingSourceAsset).toBe(true)

    // 3. When Wave 1 bases finish, syncBatchItemTaskStatuses auto-cascades Wave 2 prop_2 & loc_2 as image-to-image
    const propBaseTbId = s3Wave1.items.find((x: any) => x.id === 'prop_1')?.toolboxAssetId
    const locBaseTbId = s3Wave1.items.find((x: any) => x.id === 'loc_1')?.toolboxAssetId
    prismaMock.frameosToolboxAsset.findMany.mockResolvedValueOnce([
      {
        id: propBaseTbId,
        status: 'ready',
        resultUrl: 'cos/prop1-base.png',
        materialId: 'mat-prop-1',
        errorMessage: null,
        params: {},
        updatedAt: new Date(),
      },
      {
        id: locBaseTbId,
        status: 'ready',
        resultUrl: 'cos/loc1-base.png',
        materialId: 'mat-loc-1',
        errorMessage: null,
        params: {},
        updatedAt: new Date(),
      },
    ])

    const syncRes = await syncBatchItemTaskStatuses({ workspaceOwnerId: 'ws', batchRunId: 'run', itemId: 'item' })
    expect(syncRes.changed).toBe(true)
    expect(syncRes.hasPendingAsyncTasks).toBe(true)
    expect(submitMock.submitTask).toHaveBeenCalledTimes(4)

    const wave2PropPayload = submitMock.submitTask.mock.calls[2][0].payload
    expect(wave2PropPayload.title).toBe('籽棉垛_暴雨淋湿')
    expect(wave2PropPayload.referenceImages).toEqual(['cos/prop1-base.png'])
    expect(wave2PropPayload.prompt).toContain('基于参考图中同一物品的造型轮廓、比例、材质与表面纹理严格保持同一物件')

    const wave2LocPayload = submitMock.submitTask.mock.calls[3][0].payload
    expect(wave2LocPayload.title).toBe('村北河坝棉堆旁_暴雨泥泞')
    expect(wave2LocPayload.referenceImages).toEqual(['cos/loc1-base.png'])
    expect(wave2LocPayload.prompt).toContain('基于参考图中同一空间的建筑结构、门窗方位、固定陈设与空间比例严格保持同一场景（纯空镜无人物）')
  })

  it('defaults promptExtend to false for S5 Wan video models, honors explicit true/false overrides, and omits it for non-Wan models', async () => {
    for (const modelKey of ['topenrouter::wan3.0-video', 'topenrouter::wan3.0-video-prime', 'huimengi::wan3.0-video-value']) {
      setup(1)
      db.run.templateSnapshot.modelConfig.videoModelKey = modelKey
      const dryRun = await runStageSkillTrial({
        workspaceOwnerId: 'ws',
        actorId: 'ws',
        batchRunId: 'run',
        itemId: 'item',
        stage: 'video_gen',
      })
      expect((dryRun.trialOutput as Record<string, unknown>).promptExtend, `${modelKey} dryRun`).toBe(false)

      const res = await videos({ shotIds: ['s1'] })
      expect(res.outcome).toBe('running')
      const submittedPayload = submitMock.submitTask.mock.calls.at(-1)?.[0]?.payload
      expect(submittedPayload.promptExtend, `${modelKey} submit`).toBe(false)
    }

    // Explicit true override enables promptExtend
    setup(1)
    db.run.templateSnapshot.modelConfig.videoModelKey = 'topenrouter::wan3.0-video'
    db.run.templateSnapshot.stageParams = { video_gen: { resolution: '480p', promptExtend: true } }
    const trueDryRun = await runStageSkillTrial({
      workspaceOwnerId: 'ws',
      actorId: 'ws',
      batchRunId: 'run',
      itemId: 'item',
      stage: 'video_gen',
    })
    expect((trueDryRun.trialOutput as Record<string, unknown>).promptExtend).toBe(true)
    await videos({ shotIds: ['s1'] })
    expect(submitMock.submitTask.mock.calls.at(-1)?.[0]?.payload.promptExtend).toBe(true)

    // Explicit false override disables promptExtend
    setup(1)
    db.run.templateSnapshot.modelConfig.videoModelKey = 'topenrouter::wan3.0-video'
    db.run.templateSnapshot.stageParams = { video_gen: { resolution: '480p', promptExtend: false } }
    await videos({ shotIds: ['s1'] })
    expect(submitMock.submitTask.mock.calls.at(-1)?.[0]?.payload.promptExtend).toBe(false)

    // Non-Wan models never receive promptExtend even if set in stageParams
    setup(1)
    db.run.templateSnapshot.modelConfig.videoModelKey = 'topenrouter::doubao-seedance-2-5-260628'
    db.run.templateSnapshot.stageParams = { video_gen: { resolution: '480p', promptExtend: true } }
    const seedanceDryRun = await runStageSkillTrial({
      workspaceOwnerId: 'ws',
      actorId: 'ws',
      batchRunId: 'run',
      itemId: 'item',
      stage: 'video_gen',
    })
    expect(seedanceDryRun.trialOutput).not.toHaveProperty('promptExtend')
    await videos({ shotIds: ['s1'] })
    expect(submitMock.submitTask.mock.calls.at(-1)?.[0]?.payload).not.toHaveProperty('promptExtend')
  })

  it('clamps GPT Image 21:9 -> 16:9, preserves 3:2/2:3 orientation buckets, and uses imageAspectRatio default 16:9 on manual S3 review', async () => {
    const gptClamped = resolveImageGenerationOptionsForCapabilities({
      modelKey: 'bopbop::gpt-image-2.5',
      aspectRatio: '21:9',
    })
    expect(gptClamped.aspectRatio).toBe('16:9')

    const gptLandscape = resolveImageGenerationOptionsForCapabilities({
      modelKey: 'bopbop::gpt-image-2.5',
      aspectRatio: '3:2',
    })
    expect(gptLandscape.aspectRatio).toBe('3:2')

    const pixelCaps = {
      image: {
        resolutionOptions: ['1536x1024', '1024x1536', '1024x1024'],
      },
    }
    const openluxLandscape = resolveImageGenerationOptionsForCapabilities({
      capabilities: pixelCaps,
      preferredResolution: '2K',
      aspectRatio: '3:2',
    })
    expect(openluxLandscape.aspectRatio).toBe('3:2')
    expect(openluxLandscape.resolution).toBe('1536x1024')

    const openluxPortrait = resolveImageGenerationOptionsForCapabilities({
      capabilities: pixelCaps,
      preferredResolution: '2K',
      aspectRatio: '2:3',
    })
    expect(openluxPortrait.aspectRatio).toBe('2:3')
    expect(openluxPortrait.resolution).toBe('1024x1536')

    setup(1, { asset_extraction: { items: [] } })
    db.run.templateSnapshot.modelConfig = {
      ...db.run.templateSnapshot.modelConfig,
      videoAspectRatio: '9:16',
    }
    const reviewRes = await reviewBatchItemStage({
      workspaceOwnerId: 'ws',
      actorId: 'ws',
      batchRunId: 'run',
      itemId: 'item',
      stage: 'asset_extraction',
      action: 'save_draft',
      editedOutput: {
        items: [
          { id: 'manual-default', kind: 'character', name: '林晚', description: '主角', imagePrompt: 'portrait' },
          { id: 'manual-3-2', kind: 'location', name: '海边', description: '外景', imagePrompt: 'beach', aspectRatio: '3:2' },
        ],
      },
    })
    expect(reviewRes.item.stageOutputs.asset_extraction?.items[0]?.aspectRatio).toBe('16:9')
    expect(reviewRes.item.stageOutputs.asset_extraction?.items[1]?.aspectRatio).toBe('3:2')
  })
})
