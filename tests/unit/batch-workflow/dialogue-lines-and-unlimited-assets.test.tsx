// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  items: [] as any[],
  runs: [] as any[],
  tasks: [] as any[],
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
const longVideoMock = vi.hoisted(() => ({ analyzeStorageVideoForStage1: vi.fn() }))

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
vi.mock('@/lib/batch-workflow/long-video-understanding', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/batch-workflow/long-video-understanding')>()
  return { ...actual, analyzeStorageVideoForStage1: longVideoMock.analyzeStorageVideoForStage1 }
})
vi.mock('@/lib/platform-services/config', () => ({ getPlatformServiceConfigResponse: () => ({ models: [], defaults: {} }) }))
vi.mock('@/lib/platform-services/model-selection', () => ({
  resolveModelKeyForViewer: (_c: unknown, key: string) => ({ allowed: true, modelKey: key, runtimeModelKey: key }),
  listSelectableModelsForViewer: () => [{ modelKey: 'fallback', runtimeModelKey: 'fallback' }],
}))
const modelSelectionMock = vi.hoisted(() => ({ resolveModelSelection: vi.fn(async (_u: string, key: string) => ({ modelKey: key })) }))
vi.mock('@/lib/api-config', () => modelSelectionMock)
vi.mock('@/lib/llm-client', () => ({ getCompletionContent: (value: any) => value?.content ?? '' }))
vi.mock('@/lib/model-capabilities/lookup', () => ({
  getCapabilityOptionFields: () => ({ duration: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 20, 25, 30], resolution: ['480p', '720p', '1080p'] }),
  resolveBuiltinCapabilitiesByModelKey: () => ({}),
}))
vi.mock('@/components/ui/icons', () => ({ AppIcon: () => null }))
vi.mock('@/components/frameos/materials/MaterialPickerDialog', () => ({ MaterialPickerDialog: () => null }))
vi.mock('@/lib/ui/feedback', () => ({ confirmAction: vi.fn(async () => true) }))

import { BUILTIN_WORKFLOW_SKILLS } from '@/lib/batch-workflow/builtin-presets'
import { reviewBatchItemStage, runBatchItemStage } from '@/lib/batch-workflow/executor'
import { applyCharacterAliasMap, offsetSegmentBeats } from '@/lib/batch-workflow/long-video-understanding'
import {
  WORKFLOW_STAGES,
  buildOriginalScriptFromPastedText,
  formatBeatDialogueForScript,
  normalizeScriptDialogueLines,
  parseLegacyBeatDialogueLines,
  syncBeatDialogueFields,
  type BatchItemDTO,
  type BatchStageState,
  type OriginalScriptArtifact,
  type OriginalScriptBeat,
  type WorkflowStage,
} from '@/lib/batch-workflow/types'
import { buildStage1Payload } from '@/components/batch-workflow/stages/_helpers'
import { Stage1ScriptAnalysisView } from '@/components/batch-workflow/stages/Stage1ScriptAnalysisView'

function makeItemRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'item-1',
    batchRunId: 'run-1',
    revision: 0,
    executionKey: 'exec-1',
    index: 0,
    title: '测试剧目',
    inputPayload: { sourceVideoStorageKey: 'videos/demo.mp4', sourceVideoFileName: 'demo.mp4' },
    currentStage: 'asset_extraction',
    status: 'running',
    stageStates: Object.fromEntries(WORKFLOW_STAGES.map((stage) => [stage, { status: 'pending', skillSlug: '' }])),
    stageOutputs: {},
    errorMessage: null,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    ...overrides,
  }
}

function makeRunRow(stageOverrides: Record<string, unknown> = {}) {
  return {
    id: 'run-1',
    userId: 'ws-1',
    createdById: 'ws-1',
    workId: null,
    projectId: 'proj-1',
    templateId: 'tpl-1',
    templateSnapshot: {
      id: 'tpl-1',
      name: 'Template',
      slug: 'tpl',
      stages: WORKFLOW_STAGES.map((stage) => ({
        stage,
        label: stage,
        skillSlug: '',
        gateMode: 'manual_review',
        enabled: true,
        ...(stageOverrides[stage] ? { options: stageOverrides[stage] } : {}),
      })),
      stageParams: stageOverrides,
    },
    title: 'Run',
    track: 'short_drama_commerce',
    runMode: 'gated',
    status: 'running',
    totalItems: 1,
    completedItems: 0,
    failedItems: 0,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    items: db.items,
  }
}

function makeSkill(stage: WorkflowStage) {
  return {
    id: `skill-${stage}`,
    slug: `skill-${stage}`,
    name: `Skill ${stage}`,
    version: 1,
    stage,
    track: 'short_drama_commerce',
    systemPrompt: 'system prompt',
    fewShotExamples: [],
    modelPreferences: { llmModelKey: 'model-1' },
    qcRules: null,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  db.items = []
  db.runs = []
  db.tasks = [{ id: 'task-1', status: 'processing', targetId: 'item-1' }]
  prismaMock.batchRun.findFirst.mockImplementation(async () => db.runs[0] ?? makeRunRow())
  prismaMock.batchRun.findUnique.mockImplementation(async () => db.runs[0] ?? makeRunRow())
  prismaMock.batchRun.update.mockImplementation(async ({ data }: any) => ({ ...(db.runs[0] ?? makeRunRow()), ...data }))
  prismaMock.batchItem.findFirst.mockImplementation(async ({ where }: any) => db.items.find((r) => r.id === where.id) ?? null)
  prismaMock.batchItem.findUnique.mockImplementation(async ({ where }: any) => db.items.find((r) => r.id === where.id) ?? null)
  prismaMock.batchItem.updateMany.mockImplementation(async ({ where, data }: any) => {
    const row = db.items.find((entry) => entry.id === where.id && (entry.revision ?? 0) === where.revision)
    if (!row) return { count: 0 }
    const { revision: _rev, ...patch } = data
    Object.assign(row, patch, { revision: (row.revision ?? 0) + 1, updatedAt: new Date() })
    return { count: 1 }
  })
  prismaMock.task.findUnique.mockImplementation(async ({ where }: any) => db.tasks.find((t) => t.id === where.id) ?? null)
  prismaMock.task.findMany.mockImplementation(async () => db.tasks)
  prismaMock.user.findMany.mockResolvedValue([])
  prismaMock.frameosMaterial.findFirst.mockResolvedValue({ id: 'mat-1', storageKey: 'videos/demo.mp4' })
  prismaMock.frameosMaterial.findMany.mockResolvedValue([])
  prismaMock.frameosToolboxAsset.findMany.mockResolvedValue([])
  serviceMock.resolveWorkflowSkill.mockImplementation(async ({ stage }: any) => makeSkill(stage))
})

describe('S3 unlimited asset extraction', () => {
  it('builtin S3 preset is unified to caoshuang unlimited asset extraction without maxAssetsPerKind caps', () => {
    const s3Skills = BUILTIN_WORKFLOW_SKILLS.filter((s) => s.stage === 'asset_extraction')
    expect(s3Skills).toHaveLength(1)
    expect(s3Skills[0].name).toBe('S3-实体归并与无限数量视觉资产提取')
    expect(s3Skills[0].systemPrompt).toContain('纯白色方块完全遮挡')
    for (const skill of s3Skills) {
      const defaults = (skill.modelPreferences?.defaultStageParams || {}) as Record<string, unknown>
      expect(defaults.maxAssetsPerKind).toBeUndefined()
      expect(skill.systemPrompt).toContain('不限')
    }
  })

  it('preserves >10 characters, locations, and props without truncation even if legacy maxAssetsPerKind is stored', async () => {
    const rawItems = [
      ...Array.from({ length: 14 }, (_, i) => ({
        id: `char_${i + 1}`,
        kind: 'character',
        name: `角色${i + 1}`,
        description: `角色${i + 1}描述`,
        imagePrompt: `角色${i + 1}清晰定妆照`,
      })),
      ...Array.from({ length: 12 }, (_, i) => ({
        id: `loc_${i + 1}`,
        kind: 'location',
        name: `场景${i + 1}`,
        description: `场景${i + 1}描述`,
        imagePrompt: `场景${i + 1}空镜摄影`,
      })),
      ...Array.from({ length: 11 }, (_, i) => ({
        id: `prop_${i + 1}`,
        kind: 'prop',
        name: `道具${i + 1}`,
        description: `道具${i + 1}描述`,
        imagePrompt: `道具${i + 1}棚拍静物`,
      })),
      // Duplicate name should still be deduplicated cleanly
      {
        id: 'char_dup',
        kind: 'character',
        name: '角色1',
        description: '重复项',
        imagePrompt: '重复项',
      },
    ]

    db.items = [
      makeItemRow({
        currentStage: 'asset_extraction',
        stageStates: {
          ...Object.fromEntries(WORKFLOW_STAGES.map((stage) => [stage, { status: 'pending', skillSlug: '' }])),
          asset_extraction: { status: 'running', taskIds: ['task-1'], startedAt: new Date().toISOString() },
        },
        stageOutputs: {
          script_rewrite: {
            title: '群像大戏',
            styleTag: '群像',
            rewriteSummary: '群像多角色剧本',
            changeHighlights: ['群像'],
            hookLine3s: '开场',
            estimatedDurationSec: 120,
            conflictArc: { hook: 'h', escalation: 'e', twistOrReveal: 't', climaxOrDemo: 'c', ctaOrEnding: 'end' },
            characters: Array.from({ length: 14 }, (_, i) => ({ name: `角色${i + 1}`, role: '角色', persona: 'p', voiceTone: 'v' })),
            scenes: [{ sceneIndex: 1, location: '场景1', beat: '开场', visualAction: '动作', dialogue: '台词', durationSec: 5 }],
            fullScriptText: '完整剧本',
          },
        },
      }),
    ]
    // Legacy persisted template snapshot with maxAssetsPerKind: 4 must NOT truncate anymore!
    db.runs = [makeRunRow({ asset_extraction: { maxAssetsPerKind: 4, preferWorkspaceReuse: false } })]

    llmMock.runModelGatewayTextCompletion.mockResolvedValue({
      content: JSON.stringify({
        styleBible: '电影写实画风',
        colorPalette: '暖金与深青',
        lightingDirection: '柔光主灯',
        items: rawItems,
      }),
    })

    const result = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'asset_extraction',
      executionKey: 'exec-1',
      taskId: 'task-1',
    })

    expect(result.outcome).toBe('waiting_review')
    const saved = db.items[0].stageOutputs.asset_extraction
    expect(saved.items).toHaveLength(37)
    expect(saved.totalCount).toBe(37)
    expect(saved.items.filter((a: any) => a.kind === 'character')).toHaveLength(14)
    expect(saved.items.filter((a: any) => a.kind === 'location')).toHaveLength(12)
    expect(saved.items.filter((a: any) => a.kind === 'prop')).toHaveLength(11)

    const userPromptSent = llmMock.runModelGatewayTextCompletion.mock.calls[0][0].messages.at(-1).content as string
    expect(userPromptSent).not.toContain('每类资产最多提取数量')
    expect(userPromptSent).toContain('不限制角色')
    expect(userPromptSent).toContain('受伤前与受伤后')
    expect(userPromptSent).toContain('sourceAssetId')
  })

  it('preserves valid same-kind causal sourceAssetId links while stripping self, cross-kind, and cyclic links', async () => {
    db.items = [
      makeItemRow({
        currentStage: 'asset_extraction',
        stageStates: {
          ...Object.fromEntries(WORKFLOW_STAGES.map((stage) => [stage, { status: 'pending', skillSlug: '' }])),
          asset_extraction: { status: 'running', taskIds: ['task-causal-1'], startedAt: new Date().toISOString() },
        },
        stageOutputs: {
          script_rewrite: {
            title: '暴雨夜受伤反转',
            styleTag: '短剧',
            rewriteSummary: '林月车祸受伤前后与康复',
            changeHighlights: ['受伤前后因果'],
            hookLine3s: '开场',
            estimatedDurationSec: 45,
            conflictArc: { hook: 'h', escalation: 'e', twistOrReveal: 't', climaxOrDemo: 'c', ctaOrEnding: 'end' },
            characters: [{ name: '林月', role: '女主', persona: '坚韧', voiceTone: '清晰' }],
            scenes: [{ sceneIndex: 1, location: '医院走廊', beat: '受伤后醒来', visualAction: '缠绷带', dialogue: '我还活着', durationSec: 10 }],
            fullScriptText: '林月车祸前穿白衬衫，车祸后额头擦伤左臂缠绷带，康复后额角留浅疤。',
          },
        },
      }),
    ]
    db.runs = [makeRunRow({ asset_extraction: { preferWorkspaceReuse: false } })]

    llmMock.runModelGatewayTextCompletion.mockResolvedValue({
      content: JSON.stringify({
        styleBible: '写实短剧',
        colorPalette: '冷暖对比',
        lightingDirection: '自然柔光',
        items: [
          {
            id: 'char_1',
            kind: 'character',
            name: '林月受伤前',
            aliases: [],
            roleOrUsage: '主要角色 · 车祸受伤前',
            description: '26岁女性，白衬衫干净完好无伤',
            imagePrompt: '16:9横版角色视觉参考资产图，林月受伤前洁净状态',
          },
          {
            id: 'char_2',
            kind: 'character',
            name: '林月受伤后',
            aliases: [],
            roleOrUsage: '主要角色 · 车祸受伤后',
            sourceAssetId: 'char_1',
            description: '26岁女性，同人基础五官与白衬衫，额角擦伤渗血，左臂缠白色绷带',
            imagePrompt: '16:9横版角色视觉参考资产图，林月受伤后额角擦伤左臂绷带',
          },
          {
            id: 'char_3',
            kind: 'character',
            name: '林月康复后',
            aliases: [],
            roleOrUsage: '主要角色 · 康复出院后',
            sourceAssetId: 'char_2',
            description: '26岁女性，同人基础五官，额角留浅疤，绷带移除',
            imagePrompt: '16:9横版角色视觉参考资产图，林月康复后额角浅疤',
          },
          {
            id: 'char_self',
            kind: 'character',
            name: '路人甲',
            aliases: [],
            roleOrUsage: '配角',
            sourceAssetId: 'char_self',
            description: '自引用非法测试',
            imagePrompt: '路人甲',
          },
          {
            id: 'char_cross',
            kind: 'character',
            name: '路人乙',
            aliases: [],
            roleOrUsage: '配角',
            sourceAssetId: 'loc_1',
            description: '跨类型非法测试',
            imagePrompt: '路人乙',
          },
          {
            id: 'char_cyc_a',
            kind: 'character',
            name: '循环甲',
            aliases: [],
            roleOrUsage: '配角',
            sourceAssetId: 'char_cyc_b',
            description: '环路A',
            imagePrompt: '循环甲',
          },
          {
            id: 'char_cyc_b',
            kind: 'character',
            name: '循环乙',
            aliases: [],
            roleOrUsage: '配角',
            sourceAssetId: 'char_cyc_a',
            description: '环路B',
            imagePrompt: '循环乙',
          },
          {
            id: 'loc_1',
            kind: 'location',
            name: '医院走廊',
            aliases: [],
            roleOrUsage: '核心场景',
            description: '白色医院长廊',
            imagePrompt: '空镜医院长廊',
          },
        ],
      }),
    })

    const result = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'asset_extraction',
      executionKey: 'exec-1',
      taskId: 'task-causal-1',
    })

    expect(result.outcome).toBe('waiting_review')
    const byId = new Map<string, any>(db.items[0].stageOutputs.asset_extraction.items.map((a: any) => [a.id, a]))
    expect(byId.get('char_1').sourceAssetId).toBeUndefined()
    expect(byId.get('char_2').sourceAssetId).toBe('char_1')
    expect(byId.get('char_3').sourceAssetId).toBe('char_2')
    expect(byId.get('char_self').sourceAssetId).toBeUndefined()
    expect(byId.get('char_cross').sourceAssetId).toBeUndefined()
    // Cycle must be broken: char_cyc_a -> char_cyc_b succeeds, then char_cyc_b -> char_cyc_a is rejected
    expect(byId.get('char_cyc_a').sourceAssetId).toBe('char_cyc_b')
    expect(byId.get('char_cyc_b').sourceAssetId).toBeUndefined()
  })
})

describe('S1 structured dialogueLines schema, parsers, and cross-stage propagation', () => {
  it('normalizes multi-line, offscreen, voiceover, inner_monologue, group, and cross-beat spans', () => {
    const lines = normalizeScriptDialogueLines([
      { speaker: '林莉', delivery: 'OS', text: '林莉：三分钟后见大客户，', span: '延续下镜', emotion: '冷笑', startSec: 0.5, endSec: 2.0 },
      { speaker: '苏晚', delivery: '内心独白', text: '这杯咖啡你早有预谋。', span: 'single' },
      { speaker: '众人', delivery: '群杂', text: '哇，居然真的擦干净了！' },
    ], {
      voiceover: '命运的齿轮从此转动。',
    })

    expect(lines).toEqual([
      { speaker: '林莉', delivery: 'offscreen', text: '三分钟后见大客户，', span: 'continues_to_next', emotion: '冷笑', startSec: 0.5, endSec: 2.0 },
      { speaker: '苏晚', delivery: 'inner_monologue', text: '这杯咖啡你早有预谋。' },
      { speaker: '众人', delivery: 'group', text: '哇，居然真的擦干净了！' },
    ])

    const beat: OriginalScriptBeat = syncBeatDialogueFields({
      beatIndex: 1,
      sceneHeading: '茶水间',
      visualAction: '咖啡泼在衬衫上',
      dialogue: '',
    }, lines)

    expect(beat.dialogue).toContain('林莉（画外音 · 延续下镜 · 冷笑）：三分钟后见大客户，')
    expect(beat.dialogue).toContain('众人：哇，居然真的擦干净了！')
    expect(beat.voiceover).toBe('苏晚（内心独白）：这杯咖啡你早有预谋。')

    const formatted = formatBeatDialogueForScript(beat)
    expect(formatted).toEqual([
      '林莉（画外音 · 延续下镜 · 冷笑）：三分钟后见大客户，',
      '苏晚（内心独白）：这杯咖啡你早有预谋。',
      '众人：哇，居然真的擦干净了！',
    ])
  })

  it('hydrates legacy flat dialogue and voiceover strings seamlessly', () => {
    const hydrated = parseLegacyBeatDialogueLines({
      dialogue: '林莉（画外音）：别想逃！\n苏晚：我从没打算逃。',
      voiceover: '三年前的真相浮出水面。',
    })
    expect(hydrated).toEqual([
      { speaker: '林莉', delivery: 'offscreen', text: '别想逃！' },
      { speaker: '苏晚', delivery: 'dialogue', text: '我从没打算逃。' },
      { speaker: '旁白', delivery: 'voiceover', text: '三年前的真相浮出水面。' },
    ])
  })

  it('parses pasted scripts with speaker/delivery/span tags and preserves >12 characters', () => {
    const castLines = Array.from({ length: 15 }, (_, idx) => `人物${idx + 1}：第${idx + 1}句台词`).join('\n')
    const pasted = [
      '【场1 · 宴会厅】',
      '画面：全场寂静，灯光打在舞台中央。',
      '林莉（画外音 · 延续下镜）：你以为今天能全身而退？',
      '苏晚（内心独白）：好戏才刚开始。',
      '旁白：所有人都没料到接下来的反转。',
      '',
      '【场2 · 群像走廊】',
      '[承接上镜] 林莉：把协议签了吧！',
      castLines,
    ].join('\n')

    const artifact = buildOriginalScriptFromPastedText({ pastedScript: pasted })
    expect(artifact.characters).toHaveLength(17) // 林莉 + 苏晚 + 15 characters (旁白 excluded from characters)
    expect(artifact.beats).toHaveLength(2)
    expect(artifact.beats[0].dialogueLines).toEqual([
      { speaker: '林莉', delivery: 'offscreen', text: '你以为今天能全身而退？', span: 'continues_to_next' },
      { speaker: '苏晚', delivery: 'inner_monologue', text: '好戏才刚开始。' },
      { speaker: '旁白', delivery: 'voiceover', text: '所有人都没料到接下来的反转。' },
    ])
    expect(artifact.beats[1].dialogueLines?.[0]).toEqual({
      speaker: '林莉',
      delivery: 'dialogue',
      text: '把协议签了吧！',
      span: 'continues_from_prev',
    })
  })

  it('offsets per-line timestamps and canonicalizes dialogueLines speakers in long-video pipeline', () => {
    const shifted = offsetSegmentBeats(
      [
        {
          startSec: 10,
          endSec: 25,
          sceneHeading: '会议室',
          visualAction: '白衣男子推门进入',
          dialogueLines: [
            { speaker: '白衣男子', delivery: 'offscreen', text: '白衣男子先说一句', span: 'continues_to_next', startSec: 11, endSec: 15 },
            { speaker: '苏晚', delivery: 'dialogue', text: '白衣男子来了', startSec: 16, endSec: 22 },
          ],
        },
      ],
      { segmentIndex: 1, startSec: 300, endSec: 600, durationSec: 300 },
      1200,
    )

    expect(shifted[0].dialogueLines?.[0]).toMatchObject({
      speaker: '白衣男子',
      delivery: 'offscreen',
      span: 'continues_to_next',
      startSec: 311,
      endSec: 315,
    })

    const canonical = applyCharacterAliasMap(shifted, { 白衣男子: '陆沉' })
    expect(canonical[0].dialogueLines?.[0].speaker).toBe('陆沉')
    expect(canonical[0].dialogueLines?.[0].text).toBe('陆沉先说一句')
    expect(canonical[0].dialogueLines?.[1].text).toBe('陆沉来了')
    expect(canonical[0].dialogue).toContain('陆沉（画外音 · 延续下镜）：陆沉先说一句')
    expect(canonical[0].dialogue).not.toContain('白衣男子')
  })

  it('normalizes S1 video analysis output with dialogueLines and forwards them to S2 prompt', async () => {
    db.items = [
      makeItemRow({
        currentStage: 'script_analysis',
        stageStates: {
          ...Object.fromEntries(WORKFLOW_STAGES.map((stage) => [stage, { status: 'pending', skillSlug: '' }])),
          script_analysis: { status: 'running', taskIds: ['task-1'], startedAt: new Date().toISOString() },
        },
      }),
    ]
    db.runs = [makeRunRow()]

    longVideoMock.analyzeStorageVideoForStage1.mockResolvedValue({
      mode: 'single_pass',
      durationSec: 20,
      rawResult: {
        fileId: 'ark-1',
        model: 'doubao-seed-2-1-pro',
        text: '{}',
        durationSeconds: 20,
        cutHints: [],
        json: {
          title: '跨镜台词示例',
          summary: '测试一镜多台词与跨镜台词',
          estimatedDurationSec: 20,
          characters: [],
          locations: [{ name: '茶水间', description: '现代办公茶水间' }],
          props: [],
          beats: [
            {
              beatIndex: 1,
              startSec: 0,
              endSec: 5,
              sceneHeading: '茶水间',
              visualAction: '同事泼咖啡',
              dialogueLines: [
                { speaker: '林莉', delivery: 'dialogue', text: '真不好意思啊，', span: 'continues_to_next' },
                { speaker: '苏晚', delivery: 'inner_monologue', text: '果然冲我来的。' },
              ],
            },
            {
              beatIndex: 2,
              startSec: 5,
              endSec: 10,
              sceneHeading: '茶水间特写',
              visualAction: '切女主眼神特写',
              dialogueLines: [
                { speaker: '林莉', delivery: 'offscreen', text: '要不我替你去见客户？', span: 'continues_from_prev' },
              ],
            },
          ],
        },
      },
    })

    const s1Res = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'script_analysis',
      executionKey: 'exec-1',
      taskId: 'task-1',
    })

    expect(s1Res.outcome).toBe('waiting_review')
    const s1Out: OriginalScriptArtifact = db.items[0].stageOutputs.script_analysis
    expect(s1Out.beats[0].dialogueLines).toHaveLength(2)
    expect(s1Out.beats[1].dialogueLines?.[0]).toMatchObject({
      speaker: '林莉',
      delivery: 'offscreen',
      span: 'continues_from_prev',
    })
    // Auto-populated named speakers when raw.characters was empty
    expect(s1Out.characters.map((c) => c.name)).toEqual(['林莉', '苏晚'])
    expect(s1Out.fullScriptText).toContain('林莉（延续下镜）：真不好意思啊，')
    expect(s1Out.fullScriptText).toContain('苏晚（内心独白）：果然冲我来的。')
    expect(s1Out.fullScriptText).toContain('林莉（画外音 · 承接上镜）：要不我替你去见客户？')

    // Now execute S2 and verify structured dialogueLines are forwarded in the prompt
    db.items[0].currentStage = 'script_rewrite'
    db.items[0].status = 'running'
    db.items[0].executionKey = 'exec-2'
    db.items[0].stageStates.script_rewrite = { status: 'running', taskIds: ['task-1'], startedAt: new Date().toISOString() }
    llmMock.runModelGatewayTextCompletion.mockResolvedValue({
      content: JSON.stringify({
        title: '改写后',
        scenes: [{ sceneIndex: 1, sourceBeatId: '1', location: '茶水间', beat: '钩子', visualAction: '泼咖啡', dialogue: '林莉：新台词', durationSec: 5 }],
      }),
    })

    await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'script_rewrite',
      executionKey: 'exec-2',
      taskId: 'task-1',
    })

    const s2Prompt = llmMock.runModelGatewayTextCompletion.mock.calls[0][0].messages.at(-1).content as string
    expect(s2Prompt).toContain('"dialogueLines"')
    expect(s2Prompt).toContain('"continues_from_prev"')
    expect(s2Prompt).toContain('"offscreen"')
  })
})

describe('S1 structured dialogue UI editing and payload persistence', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it('lets users add offscreen/voiceover lines, edit speaker/span, and persists synced dialogueLines', async () => {
    const stageState: BatchStageState = { status: 'waiting_review', skillSlug: 's1' }
    const itemDto: BatchItemDTO = {
      id: 'item-ui',
      batchRunId: 'run-1',
      index: 0,
      title: 'UI测试',
      currentStage: 'script_analysis',
      status: 'waiting_review',
      inputPayload: { sourceType: 'pasted_script', pastedScript: '原稿' },
      stageStates: {
        script_analysis: stageState,
        script_rewrite: stageState,
        asset_extraction: stageState,
        storyboard: stageState,
        video_gen: stageState,
      },
      stageOutputs: {},
      errorMessage: null,
      hasPendingAsyncTasks: false,
      createdAt: '2026-12-01',
      updatedAt: '2026-12-01',
    }
    const baseArtifact: OriginalScriptArtifact = {
      sourceMode: 'pasted_script',
      title: '测试剧目',
      summary: '梗概',
      estimatedDurationSec: 15,
      characters: [{ name: '苏晚', role: '主角', traits: '冷静' }],
      locations: [],
      props: [],
      fullScriptText: '原稿全文',
      beats: [
        {
          beatIndex: 1,
          sceneHeading: '茶水间',
          visualAction: '泼咖啡',
          dialogue: '林莉：真不小心',
          dialogueLines: [{ speaker: '林莉', delivery: 'dialogue', text: '真不小心' }],
        },
      ],
    }

    const onSaveDraft = vi.fn(async (_edited: OriginalScriptArtifact) => {})
    await act(async () => {
      root.render(
        <Stage1ScriptAnalysisView
          item={itemDto}
          artifact={baseArtifact}
          isTrialView={false}
          stageState={stageState}
          running={false}
          saving={false}
          canManageSkills={false}
          onRunStage={vi.fn()}
          onSaveDraft={onSaveDraft}
          onApproveAndNext={vi.fn()}
          onNotify={vi.fn()}
        />,
      )
    })

    // Click "+ 画外音" to add a second structured line in the same beat
    const addOsBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('+ 画外音'))!
    await act(async () => addOsBtn.click())

    const textareas = container.querySelectorAll<HTMLTextAreaElement>('textarea.wf-dialogue-text')
    expect(textareas).toHaveLength(2)

    const textareaSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    const selectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
    const spanSelect = container.querySelectorAll<HTMLSelectElement>('select.wf-dialogue-span')[1]

    await act(async () => {
      textareaSetter.call(textareas[1], '三分钟后见大客户')
      textareas[1].dispatchEvent(new Event('input', { bubbles: true }))
      selectSetter.call(spanSelect, 'continues_to_next')
      spanSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('保存修改'))!
    await act(async () => saveBtn.click())

    expect(onSaveDraft).toHaveBeenCalledOnce()
    const saved = onSaveDraft.mock.calls[0][0] as OriginalScriptArtifact
    expect(saved.beats[0].dialogueLines).toEqual([
      { speaker: '林莉', delivery: 'dialogue', text: '真不小心' },
      { speaker: '苏晚', delivery: 'offscreen', text: '三分钟后见大客户', span: 'continues_to_next' },
    ])
    expect(saved.beats[0].dialogue).toContain('苏晚（画外音 · 延续下镜）：三分钟后见大客户')
    expect(saved.editedScriptText).toContain('苏晚（画外音 · 延续下镜）：三分钟后见大客户')
    expect(saved.fullScriptText).toBe('原稿全文')
  })

  it('buildStage1Payload detects structured dialogueLines metadata edits and strips blank rows', () => {
    const baseline: OriginalScriptArtifact = {
      sourceMode: 'video_analysis',
      title: '片名',
      summary: '梗概',
      estimatedDurationSec: 10,
      characters: [],
      locations: [],
      props: [],
      fullScriptText: '原始全文',
      beats: [
        {
          beatIndex: 1,
          sceneHeading: '场景1',
          visualAction: '画面',
          dialogue: '林莉：你好',
          dialogueLines: [{ speaker: '林莉', delivery: 'dialogue', text: '你好' }],
        },
      ],
    }

    const edited: OriginalScriptArtifact = {
      ...baseline,
      beats: [
        {
          ...baseline.beats[0],
          dialogueLines: [
            { speaker: '林莉', delivery: 'offscreen', text: '你好', span: 'continues_from_prev' },
            { speaker: '旁白', delivery: 'voiceover', text: '   ' }, // empty placeholder should be stripped
          ],
        },
      ],
    }

    const payload = buildStage1Payload(edited, baseline)
    expect(payload.beats[0].dialogueLines).toEqual([
      { speaker: '林莉', delivery: 'offscreen', text: '你好', span: 'continues_from_prev' },
    ])
    expect(payload.editedScriptText).toContain('林莉（画外音 · 承接上镜）：你好')
  })
})

describe('Long-form S1 pasted-script parsing and S2 12-minute rewrite fidelity', () => {
  it('parses a 12-minute multi-scene pasted script without capping duration at 180s or creating junk title beats', () => {
    // Construct a ~6,000-char, 9-scene script mirroring real drama formatting ("标题\n\n## 场景N：地点｜角色\n【场景与动作】...")
    const sceneBlocks = Array.from({ length: 9 }, (_, sIdx) => {
      const subBeats = Array.from({ length: 4 }, (_, bIdx) => [
        `【场景与动作】第${sIdx + 1}场第${bIdx + 1}镜，人物神情凝重走入画面并展示关键信物。`,
        `小满：“这是第${sIdx + 1}场第${bIdx + 1}句核心台词，十六年前你说的话我一直记在心里，今天所有真相都会在大家面前揭晓，绝不退让一步。”`,
        `景明：“小满，这些年我从未放弃寻找你，当年没能护住你是我最大的遗憾，这一次无论谁阻拦，我都站在你身边。”`,
      ].join('\n')).join('\n')
      return `## 场景${sIdx + 1}：核心场景${sIdx + 1}｜小满、景明、反派配角${sIdx + 1}\n${subBeats}`
    })
    const longPasted = `测试长剧本\n\n${sceneBlocks.join('\n\n')}`

    const artifact = buildOriginalScriptFromPastedText({ pastedScript: longPasted })

    // Standalone title line must NOT become a junk beat
    expect(artifact.title).toBe('测试长剧本')
    expect(artifact.beats[0].sceneHeading).toContain('场景1')
    expect(artifact.beats[0].visualAction).not.toBe('测试长剧本')
    // Sub-beats split cleanly per 【场景与动作】 (9 scenes * 4 sub-beats = 36 beats)
    expect(artifact.beats).toHaveLength(36)
    expect(artifact.beats[0].dialogueLines).toHaveLength(2)
    expect(artifact.beats[0].timecode).toBeTruthy()
    // Locations extracted from headings
    expect(artifact.locations).toHaveLength(9)
    expect(artifact.locations[0].name).toBe('核心场景1')
    // Realistic ~11-14 min duration (NEVER clamped to 180s!)
    expect(artifact.estimatedDurationSec).toBeGreaterThan(500)
    expect(artifact.estimatedDurationSec).toBeLessThan(1100)
    // Auto-generated logical chapters for multi-scene long script
    expect(artifact.chapters).toHaveLength(9)
    expect(artifact.chapters?.[0]).toMatchObject({
      chapterIndex: 1,
      title: '核心场景1',
      beatStartIndex: 1,
      beatEndIndex: 4,
    })
  })

  it('honors explicit timecodes in pasted scripts when present (e.g. 12:00 = 720s)', () => {
    const timedScript = [
      '【场1 · 00:00 - 06:00 · 码头】',
      '画面：开场雨夜离别。',
      '小满：等你回来。',
      '',
      '【场2 · 06:00 - 12:00 · 酒店】',
      '画面：重逢揭晓真相。',
      '景明：终于找到你了。',
    ].join('\n')

    const artifact = buildOriginalScriptFromPastedText({ pastedScript: timedScript })
    expect(artifact.estimatedDurationSec).toBe(720)
    expect(artifact.beats[0].startSec).toBe(0)
    expect(artifact.beats[0].endSec).toBe(360)
    expect(artifact.beats[1].startSec).toBe(360)
    expect(artifact.beats[1].endSec).toBe(720)
  })

  it('strips pure setup/preamble blocks before the first ## 场景 heading so preamble never inflates estimatedDurationSec', () => {
    const pastedWithPreamble = [
      '# 山药棒',
      '',
      '题材：都市带货短剧',
      '预计时长：约 12 秒',
      '',
      '## 人物设定',
      '小满：16岁少女，坚韧聪慧',
      '景明：28岁总裁，外冷内热',
      '',
      '## 剧情梗概',
      '兄妹失散十年后在新品推介会上意外重逢，拆穿竞品骗局。',
      '',
      '---',
      '',
      '## 场景1：海上木船｜小满、景明',
      '',
      '【场景与动作】海浪翻涌，小满紧抓船桨。',
      '小满：“抓紧了！”',
      '',
      '## 场景2：酒店大厅｜小满、景明',
      '【场景与动作】灯光聚焦舞台。',
      '景明：“这批货全包了。”',
    ].join('\n')

    const artifact = buildOriginalScriptFromPastedText({ pastedScript: pastedWithPreamble })
    expect(artifact.title).toBe('山药棒')
    expect(artifact.beats).toHaveLength(2)
    expect(artifact.beats[0].sceneHeading).toContain('场景1')
    expect(artifact.beats[1].sceneHeading).toContain('场景2')
    // Only the 2 actual scenes contribute duration (~6–10s clamped to min 15s), NOT ~40s+ from preamble!
    expect(artifact.estimatedDurationSec).toBe(15)
    expect(artifact.characters.map((c) => c.name)).toEqual(['小满', '景明'])
  })

  it('builtin S2 skills do not enforce short-video maxShots caps and S2 executor preserves 12-min duration and >20s scenes', async () => {
    const s2BuiltinSkills = BUILTIN_WORKFLOW_SKILLS.filter((s) => s.stage === 'script_rewrite')
    expect(s2BuiltinSkills).toHaveLength(1)
    expect(s2BuiltinSkills[0].slug).toBe('rw-commerce-twist-hook')
    expect(s2BuiltinSkills[0].name).toBe('S2-带货短剧洗稿')
    for (const sk of s2BuiltinSkills) {
      expect(sk.qcRules?.maxShots).toBeUndefined()
    }

    // Simulate a legacy custom skill that still carries maxShots: 7 and verify S2 relaxes it for a 720s script
    serviceMock.resolveWorkflowSkill.mockResolvedValue({
      ...makeSkill('script_rewrite'),
      qcRules: { minShots: 4, maxShots: 7, maxChars: 2000 },
    })

    const beats = Array.from({ length: 24 }, (_, idx) => ({
      beatIndex: idx + 1,
      startSec: idx * 30,
      endSec: (idx + 1) * 30,
      timecode: `${String(Math.floor((idx * 30) / 60)).padStart(2, '0')}:${String((idx * 30) % 60).padStart(2, '0')} - ${String(Math.floor(((idx + 1) * 30) / 60)).padStart(2, '0')}:${String(((idx + 1) * 30) % 60).padStart(2, '0')}`,
      sceneHeading: `场景${idx + 1}`,
      visualAction: `动作${idx + 1}`,
      dialogue: `角色A：对白${idx + 1}`,
    }))
    const chapters = Array.from({ length: 6 }, (_, idx) => ({
      chapterIndex: idx + 1,
      title: `第${idx + 1}幕`,
      startSec: idx * 120,
      endSec: (idx + 1) * 120,
      timecode: `${String(idx * 2).padStart(2, '0')}:00 - ${String((idx + 1) * 2).padStart(2, '0')}:00`,
      summary: `第${idx + 1}幕概要`,
      beatStartIndex: idx * 4 + 1,
      beatEndIndex: (idx + 1) * 4,
    }))

    db.items = [
      makeItemRow({
        currentStage: 'script_rewrite',
        stageStates: {
          ...Object.fromEntries(WORKFLOW_STAGES.map((stage) => [stage, { status: 'pending', skillSlug: '' }])),
          script_rewrite: { status: 'running', taskIds: ['task-1'], startedAt: new Date().toISOString() },
        },
        stageOutputs: {
          script_analysis: {
            sourceMode: 'pasted_script',
            title: '12分钟原剧本',
            summary: '12分钟长剧',
            estimatedDurationSec: 720,
            characters: [{ name: '角色A', role: '主角', traits: '坚定' }],
            locations: [{ name: '场景1', description: '室内' }],
            props: [],
            beats,
            chapters,
            fullScriptText: '原剧本正文'.repeat(1200),
          },
        },
      }),
    ]
    db.runs = [makeRunRow({ script_rewrite: { targetDurationSec: null, rewriteIntensity: 'medium' } })]

    // Phase 1: Bible & cast lock; Phase 2: Parallel chunk scene calls
    llmMock.runModelGatewayTextCompletion.mockImplementation(async (callArg: any) => {
      const action = callArg?.options?.action || ''
      if (action === 'batch-workflow.script_rewrite.bible') {
        return {
          content: JSON.stringify({
            title: '12分钟改编版',
            styleTag: '爽文反转带货',
            rewriteSummary: '12分钟全剧并行改编',
            changeHighlights: ['全剧换皮', '冲突加码'],
            hookLine3s: '开场第一句',
            conflictArc: { hook: 'h', escalation: 'e', twistOrReveal: 't', climaxOrDemo: 'c', ctaOrEnding: 'end' },
            characters: [{ name: '苏晚', role: '主角', persona: '果决', voiceTone: '清亮' }],
            characterRenameMap: { 角色A: '苏晚' },
          }),
          usage: { prompt_tokens: 500, completion_tokens: 200 },
        }
      }
      const chunkMatch = action.match(/chunk_(\d+)$/)
      const chunkNum = chunkMatch ? Number(chunkMatch[1]) : 1
      const chunkScenes = Array.from({ length: 8 }, (_, idx) => ({
        sceneIndex: idx + 1,
        sourceBeatId: String((chunkNum - 1) * 8 + idx + 1),
        location: `新场景${chunkNum}-${idx + 1}`,
        beat: `第${chunkNum}段第${idx + 1}拍`,
        visualAction: `改编后画面动作${chunkNum}-${idx + 1}`,
        dialogue: `苏晚：第${chunkNum}段第${idx + 1}句对白`,
        durationSec: 30,
      }))
      return {
        content: JSON.stringify({ scenes: chunkScenes }),
        usage: { prompt_tokens: 1000, completion_tokens: 800 },
      }
    })

    const res = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'script_rewrite',
      executionKey: 'exec-1',
      taskId: 'task-1',
    })

    expect(res.outcome).toBe('waiting_review')
    const s2Out = db.items[0].stageOutputs.script_rewrite
    // 1 bible call + 3 parallel chunk calls = 4 calls, stitching 24 scenes * 30s = 720s!
    expect(llmMock.runModelGatewayTextCompletion.mock.calls.length).toBeGreaterThanOrEqual(4)
    const bibleCall = llmMock.runModelGatewayTextCompletion.mock.calls.find(
      (c: any[]) => c[0]?.options?.action === 'batch-workflow.script_rewrite.bible',
    )
    expect(bibleCall?.[0]?.options?.maxTokens).toBe(12000)
    expect(s2Out.title).toBe('12分钟改编版')
    expect(s2Out.scenes).toHaveLength(24)
    expect(s2Out.scenes[0].sceneIndex).toBe(1)
    expect(s2Out.scenes[23].sceneIndex).toBe(24)
    // Per-scene durationSec must NOT be clamped to 20s!
    expect(s2Out.scenes[0].durationSec).toBe(30)
    expect(s2Out.estimatedDurationSec).toBe(720)
    // Deterministically rebuilt fullScriptText from stitched scenes in segmented screenplay format
    expect(s2Out.fullScriptText).toContain('### **第24段')
    expect(s2Out.fullScriptText).toContain('新场景3-8')
    // Locked character name forwarded into every chunk prompt
    const chunkCalls = llmMock.runModelGatewayTextCompletion.mock.calls.filter(
      (c: any[]) => String(c[0]?.options?.action || '').includes('chunk_'),
    )
    expect(chunkCalls.length).toBe(3)
    for (const call of chunkCalls) {
      expect(call[0].messages.at(-1).content).toContain('"苏晚"')
      expect(call[0].options.reasoning).toBe(false)
    }
  })

  it('S1 video analysis prefers measured video duration over LLM-guessed estimatedDurationSec', async () => {
    db.items = [
      makeItemRow({
        currentStage: 'script_analysis',
        inputPayload: {
          sourceVideoStorageKey: 'videos/4min.mp4',
          sourceVideoFileName: '4min.mp4',
          sourceVideoDurationSec: 240,
        },
        stageStates: {
          ...Object.fromEntries(WORKFLOW_STAGES.map((stage) => [stage, { status: 'pending', skillSlug: '' }])),
          script_analysis: { status: 'running', taskIds: ['task-1'], startedAt: new Date().toISOString() },
        },
      }),
    ]
    db.runs = [makeRunRow()]

    longVideoMock.analyzeStorageVideoForStage1.mockResolvedValue({
      mode: 'single_pass',
      durationSec: 240,
      rawResult: {
        fileId: 'ark-240',
        model: 'doubao-seed-2-1-pro',
        text: '{}',
        durationSeconds: 240,
        cutHints: [],
        json: {
          title: '四分钟原片',
          summary: '测试实测时长优先',
          estimatedDurationSec: 30, // LLM mistakenly echoed schema example 30s
          characters: [],
          locations: [],
          props: [],
          beats: [{ beatIndex: 1, startSec: 0, endSec: 240, sceneHeading: '全景', visualAction: '动作', dialogue: '台词' }],
        },
      },
    })

    const res = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'script_analysis',
      executionKey: 'exec-1',
      taskId: 'task-1',
    })

    expect(res.outcome).toBe('waiting_review')
    expect(db.items[0].stageOutputs.script_analysis.estimatedDurationSec).toBe(240)
  })

  it('S4 storyboard relaxes legacy targetShotCount=5 and maxShots=10 for a 12-minute drama', async () => {
    const s4BuiltinSkills = BUILTIN_WORKFLOW_SKILLS.filter((s) => s.stage === 'storyboard')
    expect(s4BuiltinSkills).toHaveLength(1)
    for (const sk of s4BuiltinSkills) {
      expect(sk.qcRules?.maxShots).toBeUndefined()
      expect(sk.qcRules?.maxShotDurationSec).toBeUndefined()
      expect((sk.modelPreferences?.defaultStageParams as Record<string, unknown> | undefined)?.targetShotCount).toBeUndefined()
      expect((sk.modelPreferences?.defaultStageParams as Record<string, unknown> | undefined)?.maxShotDurationSec).toBeUndefined()
    }

    serviceMock.resolveWorkflowSkill.mockResolvedValue({
      ...makeSkill('storyboard'),
      qcRules: { minShots: 3, maxShots: 10, requiredKeywords: ['no subtitles'] },
    })

    const scenes = Array.from({ length: 24 }, (_, idx) => ({
      sceneIndex: idx + 1,
      location: `场景${idx + 1}`,
      beat: `节拍${idx + 1}`,
      visualAction: `动作${idx + 1}`,
      dialogue: `台词${idx + 1}`,
      durationSec: 30,
    }))
    db.items = [
      makeItemRow({
        currentStage: 'storyboard',
        stageStates: {
          ...Object.fromEntries(WORKFLOW_STAGES.map((stage) => [stage, { status: 'pending', skillSlug: '' }])),
          storyboard: { status: 'running', taskIds: ['task-1'], startedAt: new Date().toISOString() },
        },
        stageOutputs: {
          script_rewrite: {
            title: '12分钟剧本',
            styleTag: '短剧',
            rewriteSummary: '摘要',
            changeHighlights: ['亮点'],
            hookLine3s: '开场',
            estimatedDurationSec: 720,
            conflictArc: { hook: 'h', escalation: 'e', twistOrReveal: 't', climaxOrDemo: 'c', ctaOrEnding: 'end' },
            characters: [],
            scenes,
            fullScriptText: '全文',
          },
          asset_extraction: {
            styleBible: '实拍',
            colorPalette: '暖色',
            lightingDirection: '自然光',
            items: [
              { id: 'char_1', kind: 'character', name: '小满', aliases: [], roleOrUsage: '主角', description: '主角', imagePrompt: '定妆', aspectRatio: '3:4', status: 'ready', versions: [], selectedVersionIndex: 0 },
            ],
            readyCount: 1,
            totalCount: 1,
            pendingCount: 0,
            failedCount: 0,
          },
        },
      }),
    ]
    // Legacy template snapshot with targetShotCount: 5 must NOT crush or
    // artificially cap a 12-min (720s) storyboard; duration-balanced chunking splits into 7 chunks (1 wave <= 8)!
    db.runs = [makeRunRow({ storyboard: { targetShotCount: 5 } })]

    llmMock.runModelGatewayTextCompletion.mockImplementation(async (input: { messages: Array<{ content: string }> }) => {
      const userMsg = input.messages.at(-1)?.content || ''
      const rangeMatch = userMsg.match(/第\s*(\d+)[–-](\d+)\s*场次/)
      const startScene = rangeMatch ? Number(rangeMatch[1]) : 1
      const endScene = rangeMatch ? Number(rangeMatch[2]) : 24
      const chunkShots = []
      for (let sc = startScene; sc <= endScene; sc += 1) {
        chunkShots.push({
          shotId: `shot_${sc}_a`,
          shotIndex: chunkShots.length + 1,
          sceneIndex: sc,
          title: `场${sc}-镜1`,
          durationSec: 8,
          shotType: '中景',
          cameraMovement: '推镜',
          visualDescription: `描述${sc}`,
          firstFramePrompt: `首帧${sc}`,
          videoPrompt: `@小满 演出动作${sc}，no music, no subtitles`,
          dialogue: `台词${sc}`,
          referencedAssetIds: ['char_1'],
          inputMode: 'text',
        })
      }
      return {
        content: JSON.stringify({ aspectRatio: '9:16', pacingStyle: '标准', shots: chunkShots }),
      }
    })

    const res = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'storyboard',
      executionKey: 'exec-1',
      taskId: 'task-1',
    })

    expect(res.outcome).toBe('waiting_review')
    expect(llmMock.runModelGatewayTextCompletion).toHaveBeenCalledTimes(7)
    expect(db.items[0].stageOutputs.storyboard.shots).toHaveLength(24)
    expect(db.items[0].stageOutputs.storyboard.shots.map((s: { sceneIndex: number }) => s.sceneIndex))
      .toEqual(Array.from({ length: 24 }, (_, i) => i + 1))
    expect(db.items[0].stageOutputs.storyboard.shots.map((s: { shotId: string }) => s.shotId))
      .toEqual(Array.from({ length: 24 }, (_, i) => `shot_${i + 1}`))
    const promptSent = llmMock.runModelGatewayTextCompletion.mock.calls[0][0].messages.at(-1).content as string
    expect(promptSent).not.toContain('期望镜头总数：约 5 镜')
    expect(promptSent).toContain('本段覆盖与节奏要求')
    // Video model natively supports 4-30s, while S4 ceiling defaults to 15s when maxShotDurationSec is unset
    expect(promptSent).toContain('原生支持单镜时长 4–30 秒')
    expect(promptSent).toContain('模型允许单镜时长：4–15 秒')
    expect(db.items[0].stageOutputs.storyboard.allowedDurationRange).toEqual({ min: 4, max: 15 })
  })

  it('auto-splits a truncated S4 parallel chunk in half and still covers all 24 scenes completely', async () => {
    const scenes = Array.from({ length: 24 }, (_, idx) => ({
      sceneIndex: idx + 1,
      location: `场景${idx + 1}`,
      beat: '推进',
      visualAction: `第 ${idx + 1} 场动作`,
      dialogue: `第 ${idx + 1} 场对白`,
      onscreenText: '',
      highlightNote: '',
      durationSec: 30,
    }))
    db.items = [
      makeItemRow({
        currentStage: 'storyboard',
        status: 'running',
        executionKey: 'exec-split',
        stageStates: {
          ...Object.fromEntries(WORKFLOW_STAGES.map((stage) => [stage, { status: 'pending', skillSlug: '' }])),
          storyboard: { status: 'running', taskIds: ['task-split'], startedAt: new Date().toISOString() },
        },
        stageOutputs: {
          script_rewrite: {
            title: '24场长剧',
            styleTag: '短剧',
            rewriteSummary: '摘要',
            changeHighlights: ['亮点'],
            hookLine3s: '开场',
            estimatedDurationSec: 720,
            conflictArc: { hook: 'h', escalation: 'e', twistOrReveal: 't', climaxOrDemo: 'c', ctaOrEnding: 'end' },
            characters: [],
            scenes,
            fullScriptText: '全文',
          },
          asset_extraction: {
            styleBible: '实拍',
            colorPalette: '暖色',
            lightingDirection: '自然光',
            items: [
              { id: 'char_1', kind: 'character', name: '小满', aliases: [], roleOrUsage: '主角', description: '主角', imagePrompt: '定妆', aspectRatio: '3:4', status: 'ready', versions: [], selectedVersionIndex: 0 },
            ],
            readyCount: 1,
            totalCount: 1,
            pendingCount: 0,
            failedCount: 0,
          },
        },
      }),
    ]
    db.runs = [makeRunRow({ storyboard: { maxShotDurationSec: 10 } })]

    let simulatedTruncatedChunkRange: [number, number] | null = null
    llmMock.runModelGatewayTextCompletion.mockImplementation(async (input: { messages: Array<{ content: string }> }) => {
      const userMsg = input.messages.at(-1)?.content || ''
      const rangeMatch = userMsg.match(/第\s*(\d+)[–-](\d+)\s*场次/)
      const startScene = rangeMatch ? Number(rangeMatch[1]) : 1
      const endScene = rangeMatch ? Number(rangeMatch[2]) : 24
      // Simulate the first 4-scene middle chunk hitting maxTokens truncation after only its first 2 scenes
      if (!simulatedTruncatedChunkRange && startScene > 1 && endScene - startScene >= 3) {
        simulatedTruncatedChunkRange = [startScene, endScene]
        return {
          choices: [{ finish_reason: 'length' }],
          content: JSON.stringify({
            aspectRatio: '9:16',
            shots: [startScene, startScene + 1].map((sc, i) => ({
              shotId: `shot_${sc}`,
              shotIndex: i + 1,
              sceneIndex: sc,
              title: `场${sc}`,
              durationSec: 12,
              shotType: '中景',
              cameraMovement: '固定',
              videoPrompt: `@小满 动作${sc}，no music, no subtitles`,
              referencedAssetIds: ['char_1'],
              inputMode: 'text',
            })),
          }),
        }
      }
      const chunkShots = []
      for (let sc = startScene; sc <= endScene; sc += 1) {
        chunkShots.push({
          shotId: `shot_${sc}`,
          shotIndex: chunkShots.length + 1,
          sceneIndex: sc,
          title: `场${sc}`,
          durationSec: 8,
          shotType: '中景',
          cameraMovement: '推镜',
          visualDescription: `描述${sc}`,
          videoPrompt: `@小满 动作${sc}，no music, no subtitles`,
          referencedAssetIds: ['char_1'],
          inputMode: 'text',
        })
      }
      return {
        choices: [{ finish_reason: 'stop' }],
        content: JSON.stringify({ aspectRatio: '9:16', shots: chunkShots }),
      }
    })

    const res = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'storyboard',
      executionKey: 'exec-split',
      taskId: 'task-split',
    })

    expect(res.outcome).toBe('waiting_review')
    expect(simulatedTruncatedChunkRange).not.toBeNull()
    // 7 initial duration-balanced chunks + 2 half-chunks for the truncated 4-scene chunk = 9 LLM calls
    expect(llmMock.runModelGatewayTextCompletion).toHaveBeenCalledTimes(9)
    expect(db.items[0].stageOutputs.storyboard.shots).toHaveLength(24)
    expect(db.items[0].stageOutputs.storyboard.shots.map((s: { sceneIndex: number }) => s.sceneIndex))
      .toEqual(Array.from({ length: 24 }, (_, i) => i + 1))
  })

  it('retries once when a chunk over-fragments micro-rows and preserves merged sceneEndIndex in normalized storyboard', async () => {
    // 14 short micro-rows (5–6s each, 80s total) + 6 office scenes (14s each, 84s total) = 20 rows, 164s
    const scenes = [
      ...Array.from({ length: 14 }, (_, idx) => ({
        sceneIndex: idx + 1,
        location: idx < 6 ? '海上风浪区' : '豪华游艇甲板',
        beat: '冲突',
        visualAction: `海上动作${idx + 1}`,
        dialogue: `海上台词${idx + 1}`,
        durationSec: idx % 2 === 0 ? 5 : 6,
      })),
      ...Array.from({ length: 6 }, (_, idx) => ({
        sceneIndex: idx + 15,
        location: '顾氏集团总裁办公室',
        beat: '推进',
        visualAction: `办公室动作${idx + 1}`,
        dialogue: `办公室台词${idx + 1}`,
        durationSec: 14,
      })),
    ]
    db.items = [
      makeItemRow({
        currentStage: 'storyboard',
        status: 'running',
        executionKey: 'exec-merge',
        stageStates: {
          ...Object.fromEntries(WORKFLOW_STAGES.map((stage) => [stage, { status: 'pending', skillSlug: '' }])),
          storyboard: { status: 'running', taskIds: ['task-merge'], startedAt: new Date().toISOString() },
        },
        stageOutputs: {
          script_rewrite: {
            title: '短拍合并测试剧',
            styleTag: '短剧',
            rewriteSummary: '摘要',
            changeHighlights: ['亮点'],
            hookLine3s: '开场',
            estimatedDurationSec: 164,
            conflictArc: { hook: 'h', escalation: 'e', twistOrReveal: 't', climaxOrDemo: 'c', ctaOrEnding: 'end' },
            characters: [],
            scenes,
            fullScriptText: '全文',
          },
          asset_extraction: {
            styleBible: '实拍',
            colorPalette: '暖色',
            lightingDirection: '自然光',
            items: [
              { id: 'char_1', kind: 'character', name: '小满', aliases: [], roleOrUsage: '主角', description: '主角', imagePrompt: '定妆', aspectRatio: '3:4', status: 'ready', versions: [], selectedVersionIndex: 0 },
            ],
            readyCount: 1,
            totalCount: 1,
            pendingCount: 0,
            failedCount: 0,
          },
        },
      }),
    ]
    // On a 30s-capable video model, explicit maxShotDurationSec: 15 caps chunk budgets & normalized durations at 15s
    db.runs = [makeRunRow({ storyboard: { targetShotCount: 5, maxShotDurationSec: 15 } })]

    let chunk1Attempts = 0
    llmMock.runModelGatewayTextCompletion.mockImplementation(async (input: { messages: Array<{ content: string }> }) => {
      const userMsg = input.messages.at(-1)?.content || ''
      const rangeMatch = userMsg.match(/第\s*(\d+)[–-](\d+)\s*场次/)
      const startScene = rangeMatch ? Number(rangeMatch[1]) : 1
      const endScene = rangeMatch ? Number(rangeMatch[2]) : 20

      if (startScene === 1) {
        chunk1Attempts += 1
        if (chunk1Attempts === 1) {
          // Attempt 0 over-fragments 14 micro-rows into 18 tiny 5s shots -> triggers merge retry
          return {
            choices: [{ finish_reason: 'stop' }],
            content: JSON.stringify({
              aspectRatio: '9:16',
              shots: Array.from({ length: 18 }, (_, i) => ({
                shotId: `s_${i + 1}`,
                shotIndex: i + 1,
                sceneIndex: Math.min(endScene, Math.floor((i * endScene) / 18) + 1),
                title: `碎片${i + 1}`,
                durationSec: 5,
                shotType: '中景',
                cameraMovement: '固定',
                videoPrompt: `｜镜头1｜ 0–5秒｜中景｜\n机位与运镜：固定拍 @小满，no music, no subtitles`,
                referencedAssetIds: ['char_1'],
                inputMode: 'text',
              })),
            }),
          }
        }
        // Retry merges chunk 1 (#1–endScene) into 3 clean multi-cut clips using sceneEndIndex (including an over-cap 25s shot to verify clamping to 20s)
        const spans: Array<[number, number, number]> = [
          [1, Math.min(3, endScene), 14],
          [Math.min(4, endScene), Math.min(5, endScene), 12],
          [Math.min(6, endScene), endScene, 25],
        ]
        return {
          choices: [{ finish_reason: 'stop' }],
          content: JSON.stringify({
            aspectRatio: '9:16',
            shots: spans.map(([s, e, d], i) => ({
              shotId: `m_${i + 1}`,
              shotIndex: i + 1,
              sceneIndex: s,
              sceneEndIndex: e,
              title: `海难连贯段落${i + 1}`,
              durationSec: d,
              shotType: '全景切中近景',
              cameraMovement: '固定切镜',
              videoPrompt: `｜镜头1｜ 0–${d}秒｜中景｜\n机位与运镜：拍 @小满，no music, no subtitles`,
              referencedAssetIds: ['char_1'],
              inputMode: 'text',
            })),
          }),
        }
      }

      // Chunk 2 (#15–#20) returns 6 scene-based 14s clips
      const shots = []
      for (let sc = startScene; sc <= endScene; sc += 1) {
        shots.push({
          shotId: `o_${sc}`,
          shotIndex: shots.length + 1,
          sceneIndex: sc,
          title: `办公室场${sc}`,
          durationSec: 14,
          shotType: '中景切特写',
          cameraMovement: '缓推',
          videoPrompt: `｜镜头1｜ 0–14秒｜中景｜\n机位与运镜：拍 @小满，no music, no subtitles`,
          referencedAssetIds: ['char_1'],
          inputMode: 'text',
        })
      }
      return {
        choices: [{ finish_reason: 'stop' }],
        content: JSON.stringify({ aspectRatio: '9:16', shots }),
      }
    })

    const res = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'storyboard',
      stageParamsOverride: { maxShotDurationSec: 20 },
      executionKey: 'exec-merge',
      taskId: 'task-merge',
    })

    expect(res.outcome).toBe('waiting_review')
    expect(chunk1Attempts).toBe(2)
    const firstChunkPrompt = llmMock.runModelGatewayTextCompletion.mock.calls[0][0].messages.at(-1).content as string
    expect(firstChunkPrompt).toContain('模型允许单镜时长：4–20 秒')
    const outShots = db.items[0].stageOutputs.storyboard.shots as Array<{ sceneIndex: number; sceneEndIndex?: number; durationSec: number }>
    expect(outShots.length).toBeGreaterThanOrEqual(8)
    expect(outShots[0].sceneIndex).toBe(1)
    expect(outShots[0].sceneEndIndex).toBe(3)
    expect(outShots[0].durationSec).toBe(14)
    // Shot 3 returned 25s when ceiling was overridden to 20s -> clamped to 20s (still <= 30s model ceiling)!
    expect(outShots[2].durationSec).toBe(20)
    expect(Math.max(...outShots.map((s) => s.durationSec))).toBeLessThanOrEqual(20)
    expect(db.items[0].stageOutputs.storyboard.allowedDurationRange).toEqual({ min: 4, max: 20 })
  })

  it('preserves manual S4 shot durations up to real video model ceiling while clamping > modelMax to modelMax', async () => {
    serviceMock.resolveWorkflowSkill.mockResolvedValue(makeSkill('storyboard'))
    db.items = [
      makeItemRow({
        currentStage: 'storyboard',
        status: 'waiting_review',
        revision: 1,
        stageStates: {
          ...Object.fromEntries(WORKFLOW_STAGES.map((stage) => [stage, { status: 'waiting_review', skillSlug: 'sb-seedance-fast-commerce' }])),
          video_gen: { status: 'pending', skillSlug: '' },
        },
        stageOutputs: {
          asset_extraction: {
            styleBible: '实拍',
            colorPalette: '暖色',
            lightingDirection: '自然光',
            items: [],
            readyCount: 0,
            totalCount: 0,
            pendingCount: 0,
            failedCount: 0,
          },
        },
      }),
    ]
    // Even when stageParams.maxShotDurationSec is unset/null on a 30s model, manual S4 slider edits up to 30s are preserved (never truncated to 15s)
    db.runs = [makeRunRow({ storyboard: {} })]
    const savedUnset = await reviewBatchItemStage({
      workspaceOwnerId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'storyboard',
      action: 'save_draft',
      expectedRevision: 1,
      editedOutput: {
        aspectRatio: '9:16',
        pacingStyle: '标准',
        shots: [
          { shotId: 's1', sceneIndex: 1, title: '镜1', durationSec: 25, shotType: '中景', cameraMovement: '固定', visualDescription: '1', videoPrompt: '动作1', referencedAssetIds: [], inputMode: 'text', negativeConstraints: '' },
        ],
      },
    })
    expect(savedUnset.item.stageOutputs.storyboard?.allowedDurationRange).toEqual({ min: 4, max: 30 })
    expect(savedUnset.item.stageOutputs.storyboard?.shots[0].durationSec).toBe(25)

    // Even when generation cap maxShotDurationSec is 12, manual shot edits remain free up to the real model max (30s)
    db.runs = [makeRunRow({ storyboard: { maxShotDurationSec: 12 } })]
    const savedWithGenCap12 = await reviewBatchItemStage({
      workspaceOwnerId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'storyboard',
      action: 'save_draft',
      expectedRevision: savedUnset.item.revision,
      editedOutput: {
        aspectRatio: '9:16',
        pacingStyle: '标准',
        shots: [
          { shotId: 's1', sceneIndex: 1, title: '镜1', durationSec: 25, shotType: '中景', cameraMovement: '固定', visualDescription: '1', videoPrompt: '动作1', referencedAssetIds: [], inputMode: 'text', negativeConstraints: '' },
        ],
      },
    })
    expect(savedWithGenCap12.item.stageOutputs.storyboard?.allowedDurationRange).toEqual({ min: 4, max: 30 })
    expect(savedWithGenCap12.item.stageOutputs.storyboard?.shots[0].durationSec).toBe(25)

    // Values exceeding model native max (30s) are strictly clamped to 30s
    db.runs = [makeRunRow({ storyboard: { maxShotDurationSec: 45 } })]
    const savedClamped = await reviewBatchItemStage({
      workspaceOwnerId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'storyboard',
      action: 'save_draft',
      expectedRevision: savedWithGenCap12.item.revision,
      editedOutput: {
        aspectRatio: '9:16',
        pacingStyle: '标准',
        shots: [
          { shotId: 's1', sceneIndex: 1, title: '镜1', durationSec: 42, shotType: '中景', cameraMovement: '固定', visualDescription: '1', videoPrompt: '动作1', referencedAssetIds: [], inputMode: 'text', negativeConstraints: '' },
        ],
      },
    })
    expect(savedClamped.item.stageOutputs.storyboard?.allowedDurationRange).toEqual({ min: 4, max: 30 })
    expect(savedClamped.item.stageOutputs.storyboard?.shots[0].durationSec).toBe(30)

    // Draft-save offline fallback infers known model bounds (2-30s for default Wan 3.0, 4-45s for HappyWan) instead of truncating to 15s,
    // and only falls back to 15s for truly unknown models without prior allowedDurationRange.
    db.runs = [makeRunRow({ storyboard: {} })]
    delete db.items[0].stageOutputs.storyboard
    modelSelectionMock.resolveModelSelection.mockRejectedValueOnce(new Error('model lookup offline'))
    const savedOfflineKnown = await reviewBatchItemStage({
      workspaceOwnerId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'storyboard',
      action: 'save_draft',
      expectedRevision: savedClamped.item.revision,
      editedOutput: {
        aspectRatio: '9:16',
        pacingStyle: '标准',
        shots: [
          { shotId: 's1', sceneIndex: 1, title: '镜1', durationSec: 25, shotType: '中景', cameraMovement: '固定', visualDescription: '1', videoPrompt: '动作1', referencedAssetIds: [], inputMode: 'text', negativeConstraints: '' },
        ],
      },
    })
    expect(savedOfflineKnown.item.stageOutputs.storyboard?.allowedDurationRange).toEqual({ min: 2, max: 30 })
    expect(savedOfflineKnown.item.stageOutputs.storyboard?.shots[0].durationSec).toBe(25)

    const baseHappywanRun = makeRunRow({ storyboard: {} })
    const happywanRun = {
      ...baseHappywanRun,
      templateSnapshot: {
        ...baseHappywanRun.templateSnapshot,
        modelConfig: { videoModelKey: 'bopbop::happywan-nv' },
      },
    }
    db.runs = [happywanRun]
    delete db.items[0].stageOutputs.storyboard
    modelSelectionMock.resolveModelSelection.mockRejectedValueOnce(new Error('model lookup offline'))
    const savedOfflineHappywan = await reviewBatchItemStage({
      workspaceOwnerId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'storyboard',
      action: 'save_draft',
      expectedRevision: savedOfflineKnown.item.revision,
      editedOutput: {
        aspectRatio: '9:16',
        pacingStyle: '标准',
        shots: [
          { shotId: 's1', sceneIndex: 1, title: '镜1', durationSec: 42, shotType: '中景', cameraMovement: '固定', visualDescription: '1', videoPrompt: '动作1', referencedAssetIds: [], inputMode: 'text', negativeConstraints: '' },
        ],
      },
    })
    expect(savedOfflineHappywan.item.stageOutputs.storyboard?.allowedDurationRange).toEqual({ min: 4, max: 45 })
    expect(savedOfflineHappywan.item.stageOutputs.storyboard?.shots[0].durationSec).toBe(42)

    const baseUnknownRun = makeRunRow({ storyboard: {} })
    const unknownModelRun = {
      ...baseUnknownRun,
      templateSnapshot: {
        ...baseUnknownRun.templateSnapshot,
        modelConfig: { videoModelKey: 'custom::unknown-video' },
      },
    }
    db.runs = [unknownModelRun]
    delete db.items[0].stageOutputs.storyboard
    modelSelectionMock.resolveModelSelection.mockRejectedValueOnce(new Error('model lookup offline'))
    const savedOfflineUnknown = await reviewBatchItemStage({
      workspaceOwnerId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'storyboard',
      action: 'save_draft',
      expectedRevision: savedOfflineHappywan.item.revision,
      editedOutput: {
        aspectRatio: '9:16',
        pacingStyle: '标准',
        shots: [
          { shotId: 's1', sceneIndex: 1, title: '镜1', durationSec: 25, shotType: '中景', cameraMovement: '固定', visualDescription: '1', videoPrompt: '动作1', referencedAssetIds: [], inputMode: 'text', negativeConstraints: '' },
        ],
      },
    })
    expect(savedOfflineUnknown.item.stageOutputs.storyboard?.allowedDurationRange).toEqual({ min: 4, max: 15 })
    expect(savedOfflineUnknown.item.stageOutputs.storyboard?.shots[0].durationSec).toBe(15)
  })

  it('S4 parallel storyboard respects S1 3–6s beat durations and edited s1.estimatedDurationSec when S2 is skipped', async () => {
    serviceMock.resolveWorkflowSkill.mockResolvedValue(makeSkill('storyboard'))

    // 35 beats of 5–6s (sum = 192s), then user edits s1.estimatedDurationSec down to 120s
    const pattern = [5, 6, 5, 6, 5, 6, 5]
    let cursor = 0
    const beats35 = Array.from({ length: 35 }, (_, idx) => {
      const dur = idx === 34 ? pattern[idx % pattern.length] + 2 : pattern[idx % pattern.length]
      const startSec = cursor
      const endSec = cursor + dur
      cursor = endSec
      return {
        beatIndex: idx + 1,
        startSec,
        endSec,
        sceneHeading: `场景${Math.floor(idx / 5) + 1}`,
        visualAction: `动作${idx + 1}`,
        dialogue: `小满：第${idx + 1}句`,
      }
    })
    expect(cursor).toBe(192)

    db.items = [
      makeItemRow({
        currentStage: 'storyboard',
        status: 'running',
        executionKey: 'exec-s1-s4-parallel',
        stageStates: {
          ...Object.fromEntries(WORKFLOW_STAGES.map((stage) => [stage, { status: 'pending', skillSlug: '' }])),
          script_rewrite: { status: 'skipped', skillSlug: '' },
          storyboard: { status: 'running', taskIds: ['task-s1-s4-1'], startedAt: new Date().toISOString() },
        },
        stageOutputs: {
          script_analysis: {
            sourceMode: 'pasted_script',
            title: '35节拍短拍剧',
            summary: '摘要',
            estimatedDurationSec: 120,
            characters: [],
            locations: [],
            props: [],
            beats: beats35,
            fullScriptText: '正文',
          },
          asset_extraction: {
            styleBible: '实拍',
            colorPalette: '暖色',
            lightingDirection: '自然光',
            items: [{ id: 'char_1', kind: 'character', name: '小满', aliases: [], roleOrUsage: '主角', description: '主角', imagePrompt: '定妆', aspectRatio: '3:4', status: 'ready', versions: [], selectedVersionIndex: 0 }],
            readyCount: 1,
            totalCount: 1,
            pendingCount: 0,
            failedCount: 0,
          },
        },
      }),
    ]
    db.runs = [makeRunRow({ storyboard: {} })]
    db.tasks = [{ id: 'task-s1-s4-1', status: 'processing', targetId: 'item-1' }]

    llmMock.runModelGatewayTextCompletion.mockImplementation(async (input: { messages: Array<{ content: string }> }) => {
      const userMsg = input.messages.at(-1)?.content || ''
      const rangeMatch = userMsg.match(/第\s*(\d+)[–-](\d+)\s*节拍/)
      const startBeat = rangeMatch ? Number(rangeMatch[1]) : 1
      const endBeat = rangeMatch ? Number(rangeMatch[2]) : 35
      return {
        content: JSON.stringify({
          aspectRatio: '9:16',
          pacingStyle: '紧凑',
          shots: [
            {
              shotId: `shot_${startBeat}`,
              shotIndex: 1,
              sceneIndex: startBeat,
              sceneEndIndex: endBeat,
              title: `合并${startBeat}-${endBeat}`,
              durationSec: 12,
              shotType: '中景',
              cameraMovement: '固定',
              videoPrompt: `@小满 动作，no music, no subtitles`,
              referencedAssetIds: ['char_1'],
              inputMode: 'text',
            },
          ],
        }),
      }
    })

    const parallelRes = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'storyboard',
      executionKey: 'exec-s1-s4-parallel',
      taskId: 'task-s1-s4-1',
    })
    expect(parallelRes.outcome).toBe('waiting_review')
    const chunkPrompts = (llmMock.runModelGatewayTextCompletion.mock.calls as Array<[{ messages: Array<{ content: string }> }]>).map((c) => ({
      system: String(c[0].messages[0]?.content || ''),
      user: String(c[0].messages.at(-1)?.content || ''),
    }))
    const promptTargetSum = chunkPrompts.reduce((sum: number, p: { user: string }) => {
      const m = p.user.match(/本段目标总时长约\s*(\d+)\s*秒/)
      return sum + (m ? Number(m[1]) : 0)
    }, 0)
    // Rescaled cleanly to user-edited 120s (NOT 192s, and definitely NOT 350s!)
    expect(promptTargetSum).toBe(120)
    for (const p of chunkPrompts) {
      expect(p.system).toContain('±15%')
      expect(p.user).toContain('±15%')
      expect(p.user).toContain('优先选择 10、11、12、13、14、15 秒')
    }
  })

  it('S4 single-call storyboard includes ±15% duration budget and rescaled S1 beats when S2 is skipped', async () => {
    serviceMock.resolveWorkflowSkill.mockResolvedValue(makeSkill('storyboard'))

    const beats5 = Array.from({ length: 5 }, (_, idx) => ({
      beatIndex: idx + 1,
      startSec: idx * 5,
      endSec: (idx + 1) * 5,
      sceneHeading: `场景${idx + 1}`,
      visualAction: `动作${idx + 1}`,
      dialogue: `小满：台词${idx + 1}`,
    }))
    db.items = [
      makeItemRow({
        currentStage: 'storyboard',
        status: 'running',
        executionKey: 'exec-s1-s4-single',
        stageStates: {
          ...Object.fromEntries(WORKFLOW_STAGES.map((stage) => [stage, { status: 'pending', skillSlug: '' }])),
          script_rewrite: { status: 'skipped', skillSlug: '' },
          storyboard: { status: 'running', taskIds: ['task-s1-s4-2'], startedAt: new Date().toISOString() },
        },
        stageOutputs: {
          script_analysis: {
            sourceMode: 'pasted_script',
            title: '5节拍短剧',
            summary: '摘要',
            estimatedDurationSec: 40,
            characters: [],
            locations: [],
            props: [],
            beats: beats5,
            fullScriptText: '正文',
          },
          asset_extraction: {
            styleBible: '实拍',
            colorPalette: '暖色',
            lightingDirection: '自然光',
            items: [{ id: 'char_1', kind: 'character', name: '小满', aliases: [], roleOrUsage: '主角', description: '主角', imagePrompt: '定妆', aspectRatio: '3:4', status: 'ready', versions: [], selectedVersionIndex: 0 }],
            readyCount: 1,
            totalCount: 1,
            pendingCount: 0,
            failedCount: 0,
          },
        },
      }),
    ]
    db.runs = [makeRunRow({ storyboard: {} })]
    db.tasks = [{ id: 'task-s1-s4-2', status: 'processing', targetId: 'item-1' }]
    llmMock.runModelGatewayTextCompletion.mockResolvedValue({
      content: JSON.stringify({
        aspectRatio: '9:16',
        pacingStyle: '紧凑',
        shots: [
          { shotId: 'shot_1', shotIndex: 1, sceneIndex: 1, sceneEndIndex: 3, title: '段1', durationSec: 15, shotType: '中景', cameraMovement: '固定', videoPrompt: '@小满 动作', referencedAssetIds: ['char_1'], inputMode: 'text' },
          { shotId: 'shot_2', shotIndex: 2, sceneIndex: 4, sceneEndIndex: 5, title: '段2', durationSec: 15, shotType: '中景', cameraMovement: '固定', videoPrompt: '@小满 动作', referencedAssetIds: ['char_1'], inputMode: 'text' },
        ],
      }),
    })

    const singleRes = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'storyboard',
      executionKey: 'exec-s1-s4-single',
      taskId: 'task-s1-s4-2',
    })
    expect(singleRes.outcome).toBe('waiting_review')
    expect(llmMock.runModelGatewayTextCompletion).toHaveBeenCalledTimes(1)
    const singleSys = String(llmMock.runModelGatewayTextCompletion.mock.calls[0][0].messages[0]?.content || '')
    const singleUser = String(llmMock.runModelGatewayTextCompletion.mock.calls[0][0].messages.at(-1)?.content || '')
    expect(singleSys).toContain('±15%')
    expect(singleSys).toContain('34–46 秒')
    expect(singleUser).toContain('34–46 秒')
    expect(singleUser).toContain('优先选择 10、11、12、13、14、15 秒')
    expect(singleUser).toContain('"durationSec":8')
  })
})

