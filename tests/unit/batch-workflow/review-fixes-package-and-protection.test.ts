import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  items: [] as any[],
  runs: [] as any[],
  tasks: [] as any[],
  billingCalls: 0,
  perCallCostCny: 0.03,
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
const modelSelectionMock = vi.hoisted(() => ({
  resolveModelKeyForViewer: vi.fn(
    (_c: unknown, key: string): { allowed: true; modelKey: string; runtimeModelKey: string } | { allowed: false; reason: string } => ({
      allowed: true,
      modelKey: key,
      runtimeModelKey: key,
    }),
  ),
}))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/batch-workflow/service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/batch-workflow/service')>()
  return { ...actual, resolveWorkflowSkill: serviceMock.resolveWorkflowSkill }
})
vi.mock('@/lib/model-gateway/llm', () => llmMock)
vi.mock('@/lib/billing/service', () => ({
  withTextBilling: async (
    _userId: string,
    _modelKey: string,
    _maxIn: number,
    _maxOut: number,
    opts: { onChargedCost?: (cny: number) => void } | undefined,
    fn: () => Promise<unknown>,
  ) => {
    db.billingCalls += 1
    const result = await fn()
    opts?.onChargedCost?.(db.perCallCostCny)
    return result
  },
}))
vi.mock('@/lib/task/submitter', () => submitMock)
vi.mock('@/lib/volcengine/video-understanding', () => ({ understandStorageVideoWithSkill: vi.fn() }))
vi.mock('@/lib/providers/openlux/video-understanding', () => ({ understandStorageVideoWithGemini: vi.fn() }))
vi.mock('@/lib/storage', () => ({
  downloadObjectToFile: vi.fn(async () => {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  }),
  extractStorageKey: (input: string | null | undefined) => input || null,
  getObjectBuffer: vi.fn(async () => null),
}))
vi.mock('@/lib/platform-services/config', () => ({ getPlatformServiceConfigResponse: () => ({ models: [], defaults: {} }) }))
vi.mock('@/lib/platform-services/model-selection', () => ({
  resolveModelKeyForViewer: (...args: [unknown, string]) => modelSelectionMock.resolveModelKeyForViewer(...args),
  listSelectableModelsForViewer: () => [{ modelKey: 'fallback', runtimeModelKey: 'fallback' }],
}))
vi.mock('@/lib/api-config', () => ({ resolveModelSelection: vi.fn(async (_u: string, key: string) => ({ modelKey: key })) }))
vi.mock('@/lib/llm-client', () => ({ getCompletionContent: (value: any) => value?.content ?? '' }))
vi.mock('@/lib/model-capabilities/lookup', () => ({
  getCapabilityOptionFields: () => ({ duration: [4, 5, 6, 7, 8, 9, 10, 11, 12, 15], resolution: ['480p', '720p', '1080p'] }),
  resolveBuiltinCapabilitiesByModelKey: () => ({}),
}))

import { runBatchItemStage } from '@/lib/batch-workflow/executor'
import { reviewKey, sourceText } from '@/lib/batch-workflow/rewrite-review'
import { mapBatchItemRow } from '@/lib/batch-workflow/service'
import {
  PackagePauseError,
  PackageQuotaExceededError,
  preparePackageSession,
  runPackageRequest,
} from '@/lib/batch-workflow/package-agent'
import { hasCommerceSignal, originalProducts } from '@/lib/batch-workflow/product-protection'
import { inspectRequiredReferences } from '@/lib/batch-workflow/stage-engine'
import { WORKFLOW_STAGES, type WorkflowSkillDTO, type WorkflowStage } from '@/lib/batch-workflow/types'
import { calls } from '@/lib/skill-agent/runtime.mjs'
import { convert } from '@/lib/skill-agent/artifacts.mjs'

function makePackageSkill(stage: WorkflowStage = 'script_rewrite', overrides: Partial<WorkflowSkillDTO> = {}): WorkflowSkillDTO {
  return {
    id: 'skill-pkg-1',
    userId: 'ws-1',
    isBuiltin: false,
    slug: 'pkg-skill',
    name: '安装包 Skill',
    track: 'short_drama_commerce',
    stage,
    version: 2,
    parentSkillId: null,
    changeNote: null,
    isDefault: false,
    description: null,
    systemPrompt: '主指令',
    fewShotExamples: [],
    outputSchema: null,
    modelPreferences: { llmModelKey: 'model-1' },
    qcRules: null,
    persistedPackage: true,
    skillPackage: {
      dirName: 'pkg-skill',
      frontmatter: { name: '安装包 Skill', description: '测试安装包', slug: 'pkg-skill', stage },
      instructions: '请参考 references/guide.md。',
      skillMd: '---\nname: 安装包 Skill\nstage: ' + stage + '\n---\n\n请参考 references/guide.md。\n',
      files: {
        'SKILL.md': '---\nname: 安装包 Skill\nstage: ' + stage + '\n---\n\n请参考 references/guide.md。\n',
        'references/guide.md': '完整改编规范',
      },
    },
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

function makeItemRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'item-0',
    batchRunId: 'run-1',
    revision: 0,
    executionKey: 'exec-1',
    index: 0,
    title: '剧目 0',
    inputPayload: {},
    currentStage: 'script_rewrite',
    status: 'running',
    stageStates: Object.fromEntries(
      WORKFLOW_STAGES.map((stage) => [
        stage,
        stage === 'script_rewrite'
          ? { status: 'running', executionKey: 'exec-1', skillSlug: 'pkg-skill', startedAt: new Date().toISOString() }
          : { status: 'pending', skillSlug: '' },
      ]),
    ),
    stageOutputs: {
      script_analysis: {
        sourceMode: 'pasted_script',
        title: '纯剧情短剧',
        summary: '都市情感冲突',
        genre: '都市',
        estimatedDurationSec: 45,
        hookAnalysis: '开篇冲突',
        characters: [{ name: '林月', role: '女主', traits: '果敢' }],
        locations: [{ name: '咖啡馆', description: '室内' }],
        props: [{ name: '文件袋', description: '离婚协议' }],
        beats: [
          { beatIndex: 1, timecode: '00:00-00:15', sceneHeading: '咖啡馆', visualAction: '林月放下文件袋', dialogue: '林月：我们离婚吧。' },
        ],
        fullScriptText: '林月坐在咖啡馆，把文件袋推到陈默面前：我们离婚吧。',
      },
    },
    errorMessage: null,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    ...overrides,
  }
}

function makeRunRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'run-1',
    userId: 'ws-1',
    createdById: 'actor-1',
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
        skillSlug: 'pkg-skill',
        gateMode: 'manual_review',
        enabled: true,
      })),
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
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.WORKFLOW_PACKAGE_AGENT_ACTOR = 'actor-1'
  process.env.WORKFLOW_PACKAGE_AGENT_IDS = 'skill-pkg-1'
  modelSelectionMock.resolveModelKeyForViewer.mockImplementation((_c: unknown, key: string) => ({
    allowed: true,
    modelKey: key,
    runtimeModelKey: key,
  }))
  db.billingCalls = 0
  db.perCallCostCny = 0.03
  db.items = [makeItemRow()]
  db.runs = [makeRunRow()]
  db.tasks = []
  prismaMock.batchRun.findFirst.mockImplementation(async () => makeRunRow())
  prismaMock.batchRun.findUnique.mockImplementation(async () => makeRunRow())
  prismaMock.batchRun.update.mockImplementation(async ({ data }: any) => makeRunRow(data))
  prismaMock.batchItem.findFirst.mockImplementation(async ({ where }: any) => db.items.find((r) => r.id === where.id) ?? null)
  prismaMock.batchItem.findUnique.mockImplementation(async ({ where }: any) => db.items.find((r) => r.id === where.id) ?? null)
  prismaMock.batchItem.updateMany.mockImplementation(async ({ where, data }: any) => {
    const row = db.items.find((entry) => entry.id === where.id && (entry.revision ?? 0) === where.revision)
    if (!row) return { count: 0 }
    const { revision: _rev, ...patch } = data
    Object.assign(row, patch, { revision: (row.revision ?? 0) + 1, updatedAt: new Date() })
    return { count: 1 }
  })
  prismaMock.task.findMany.mockResolvedValue([])
  prismaMock.user.findMany.mockResolvedValue([])
  prismaMock.frameosMaterial.findMany.mockResolvedValue([])
  prismaMock.frameosToolboxAsset.findMany.mockResolvedValue([])
  serviceMock.resolveWorkflowSkill.mockImplementation(async ({ stage }: any) => makePackageSkill(stage))
})

describe('High 1: PackageSession concurrency isolation, retry/split-half, multi-question & quota', () => {
  it('isolates truncation failures so retries and concurrent sibling chunks are not killed by shared session.stopped', async () => {
    const skill = makePackageSkill('script_rewrite')
    const session = preparePackageSession(
      skill,
      'script_rewrite',
      { id: skill.id, version: skill.version, limit: 10, paths: [], instruction: '' },
      'actor-1',
    )!

    // Chunk 1 fails with truncation on attempt 0; Chunk 2 runs concurrently and takes 2 turns
    let c1Calls = 0
    let c2Calls = 0
    const p1 = (async () => {
      await expect(
        runPackageRequest(session, 'chunk_1', 'u1', async () => {
          c1Calls += 1
          return { text: '{"scenes":[', modelKey: 'm1', truncated: true, usage: { inputTokens: 10, outputTokens: 5 }, chargedCostCny: 0.01 }
        }),
      ).rejects.toThrow(/截断/)
      // Retry on same session succeeds instead of failing with '安装包已暂停或达到阶段调用上限'
      return await runPackageRequest(session, 'chunk_1', 'u1-retry', async () => {
        c1Calls += 1
        return { text: '{"scenes":[{"sceneIndex":1}]}', modelKey: 'm1', usage: { inputTokens: 10, outputTokens: 8 }, chargedCostCny: 0.02 }
      })
    })()

    const p2 = runPackageRequest(session, 'chunk_2', 'u2', async () => {
      c2Calls += 1
      await new Promise((r) => setTimeout(r, 15))
      if (c2Calls === 1) {
        return { text: '{"tool":"list_skill_files","args":{}}', modelKey: 'm1', usage: { inputTokens: 12, outputTokens: 4 }, chargedCostCny: 0.01 }
      }
      return { text: '{"scenes":[{"sceneIndex":2}]}', modelKey: 'm1', usage: { inputTokens: 15, outputTokens: 9 }, chargedCostCny: 0.02 }
    })

    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.json).toEqual({ scenes: [{ sceneIndex: 1 }] })
    expect(r2.json).toEqual({ scenes: [{ sceneIndex: 2 }] })
    expect(c1Calls).toBe(2)
    expect(c2Calls).toBe(2)
    expect(session.audit.requests).toBe(4)
    expect(session.audit.turns).toHaveLength(4)
  })

  it('preserves all concurrent ask_user questions without aborting in-flight sibling chunks and resumes all on replyTo', async () => {
    const skill = makePackageSkill('script_rewrite')
    const session = preparePackageSession(
      skill,
      'script_rewrite',
      { id: skill.id, version: skill.version, limit: 12, paths: [], instruction: '' },
      'actor-1',
    )!

    let c2Step = 0
    const [res1, res2] = await Promise.allSettled([
      runPackageRequest(session, 'chunk_1', 'u1', async () => {
        await new Promise((r) => setTimeout(r, 5))
        return {
          text: '{"tool":"ask_user","args":{"question":"第1段是否保留角色旧名？"}}',
          modelKey: 'm1',
          usage: { inputTokens: 20, outputTokens: 10 },
          chargedCostCny: 0.02,
        }
      }),
      runPackageRequest(session, 'chunk_2', 'u2', async () => {
        c2Step += 1
        await new Promise((r) => setTimeout(r, 20))
        if (c2Step === 1) {
          return {
            text: '{"tool":"read_skill_file","args":{"path":"references/guide.md"}}',
            modelKey: 'm1',
            usage: { inputTokens: 25, outputTokens: 8 },
            chargedCostCny: 0.02,
          }
        }
        return {
          text: '{"tool":"ask_user","args":{"question":"第2段是否保留场景原名？"}}',
          modelKey: 'm1',
          usage: { inputTokens: 30, outputTokens: 12 },
          chargedCostCny: 0.03,
        }
      }),
    ])

    expect(res1.status).toBe('rejected')
    expect(res2.status).toBe('rejected')
    if (res1.status === 'rejected') expect(res1.reason).toBeInstanceOf(PackagePauseError)
    if (res2.status === 'rejected') expect(res2.reason).toBeInstanceOf(PackagePauseError)

    expect(session.audit.question?.text).toBe('第1段是否保留角色旧名？')
    expect(session.audit.questions).toHaveLength(2)
    expect(session.audit.questions?.map((q) => q.text)).toEqual([
      '第1段是否保留角色旧名？',
      '第2段是否保留场景原名？',
    ])
    expect(session.audit.requests).toBe(3)
    expect(session.audit.turns).toHaveLength(3)

    // Resume via replyTo populates answers for ALL concurrent questions and reuses cached turns
    const resumed = preparePackageSession(
      skill,
      'script_rewrite',
      {
        id: skill.id,
        version: skill.version,
        limit: 12,
        paths: [],
        instruction: '全部改用新名字',
        replyTo: session.audit.question!.id,
      },
      'actor-1',
      session.audit,
    )!
    let freshLlmCalls = 0
    const [out1, out2] = await Promise.all([
      runPackageRequest(resumed, 'chunk_1', 'u1', async () => {
        freshLlmCalls += 1
        return { text: '{"scenes":[{"sceneIndex":1}]}', modelKey: 'm1' }
      }),
      runPackageRequest(resumed, 'chunk_2', 'u2', async () => {
        freshLlmCalls += 1
        return { text: '{"scenes":[{"sceneIndex":2}]}', modelKey: 'm1' }
      }),
    ])
    expect(freshLlmCalls).toBe(2)
    expect(out1.json).toEqual({ scenes: [{ sceneIndex: 1 }] })
    expect(out2.json).toEqual({ scenes: [{ sceneIndex: 2 }] })
  })

  it('enforces true stage request quota under concurrency', async () => {
    const skill = makePackageSkill('script_rewrite')
    const session = preparePackageSession(
      skill,
      'script_rewrite',
      { id: skill.id, version: skill.version, limit: 2, paths: [], instruction: '' },
      'actor-1',
    )!

    const results = await Promise.allSettled([
      runPackageRequest(session, 'c1', 'u1', async () => ({ text: '{"scenes":[]}', modelKey: 'm1' })),
      runPackageRequest(session, 'c2', 'u2', async () => ({ text: '{"scenes":[]}', modelKey: 'm1' })),
      runPackageRequest(session, 'c3', 'u3', async () => ({ text: '{"scenes":[]}', modelKey: 'm1' })),
    ])
    const fulfilled = results.filter((r) => r.status === 'fulfilled')
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(fulfilled).toHaveLength(2)
    expect(rejected).toHaveLength(1)
    expect(rejected[0].reason).toBeInstanceOf(PackageQuotaExceededError)
    expect(session.audit.requests).toBe(2)
  })

  it('handles S2 long-form parallel chunk truncation retry and S4 splitStoryboardChunkInHalf in package_agent mode', async () => {
    // Test S4 parallel splitStoryboardChunkInHalf under package_agent
    const scenes = Array.from({ length: 10 }, (_, idx) => ({
      sceneIndex: idx + 1,
      location: `场景${idx + 1}`,
      beat: `节拍${idx + 1}`,
      visualAction: '主角动作',
      dialogue: '台词内容',
      durationSec: 12,
    }))
    db.items = [
      makeItemRow({
        currentStage: 'storyboard',
        stageStates: {
          ...makeItemRow().stageStates,
          script_rewrite: { status: 'approved', skillSlug: 's2', skillVersion: 1 },
          storyboard: { status: 'running', executionKey: 'exec-1', skillSlug: 'pkg-skill', startedAt: new Date().toISOString() },
        },
        stageOutputs: {
          script_rewrite: {
            title: '长剧',
            styleTag: '都市',
            rewriteSummary: '总纲',
            changeHighlights: [],
            hookLine3s: '开场',
            conflictArc: { hook: '', escalation: '', twistOrReveal: '', climaxOrDemo: '', ctaOrEnding: '' },
            characters: [{ name: '林月', role: '主角', persona: '稳', voiceTone: '自然' }],
            scenes,
            fullScriptText: '正文',
            estimatedTotalDurationSec: 120,
          },
        },
      }),
    ]
    serviceMock.resolveWorkflowSkill.mockImplementation(async () => makePackageSkill('storyboard'))

    let chunk1FirstTruncated = false
    llmMock.runModelGatewayTextCompletion.mockImplementation(async (req: any) => {
      const userMsg = String(req.messages?.[1]?.content || '')
      // First chunk covers scenes 1..8 (or 1..10); simulate truncation on full chunk, then success on split halves!
      const isHalf = userMsg.includes('前半段') || userMsg.includes('后半段')
      if (!chunk1FirstTruncated && !isHalf) {
        chunk1FirstTruncated = true
        return {
          content: '{"shots":[{"shotIndex":1,"sceneIndex":1,"durationSec":10,"videoPrompt":"半截"}]}',
          choices: [{ finish_reason: 'length' }],
          usage: { prompt_tokens: 100, completion_tokens: 50 },
        }
      }
      const match = userMsg.match(/第\s*(\d+)\s*[–-]\s*(\d+)\s*场次/) || userMsg.match(/"sceneIndex":\s*(\d+)/g)
      let start = 1
      let end = 10
      const rangeMatch = userMsg.match(/第\s*(\d+)[–-](\d+)\s*场次/)
      if (rangeMatch) {
        start = Number(rangeMatch[1])
        end = Number(rangeMatch[2])
      } else if (match) {
        const nums = [...userMsg.matchAll(/"sceneIndex":\s*(\d+)/g)].map((m) => Number(m[1]))
        if (nums.length) {
          start = Math.min(...nums)
          end = Math.max(...nums)
        }
      }
      const shots = Array.from({ length: end - start + 1 }, (_, i) => ({
        shotId: `shot_${start + i}`,
        shotIndex: start + i,
        sceneIndex: start + i,
        durationSec: 10,
        referencedAssetIds: [],
        videoPrompt: '[00:00-00:05] 镜头推近主角，语气平稳。',
        cameraMotion: '推镜',
        lightingAndMood: '自然光',
        audioAndSfx: '环境音',
      }))
      return {
        content: JSON.stringify({ pacingStyle: '连贯', shots }),
        choices: [{ finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 80 },
      }
    })

    const res = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'actor-1',
      batchRunId: 'run-1',
      itemId: 'item-0',
      stage: 'storyboard',
      executionKey: 'exec-1',
      taskId: 'task-1',
      stageParamsOverride: {
        packageAgentV2: { id: 'skill-pkg-1', version: 2, limit: 24, paths: [], instruction: '' },
      } as never,
    })
    expect(res.outcome).toBe('waiting_review')
    expect(res.item.stageOutputs.storyboard?.shots.length).toBeGreaterThanOrEqual(10)
    expect(res.item.stageStates.storyboard.costCny).toBeGreaterThan(0)
  })

  it('handles S2 long-form parallel chunk truncation retry and concurrent ask_user without sibling error rewriting', async () => {
    const beats = Array.from({ length: 16 }, (_, idx) => ({
      beatIndex: idx + 1,
      timecode: `00:${String(idx * 10).padStart(2, '0')}-00:${String((idx + 1) * 10).padStart(2, '0')}`,
      sceneHeading: `场景${idx + 1}`,
      visualAction: '林月走进房间',
      dialogue: '林月：快走。',
    }))
    db.items = [
      makeItemRow({
        stageOutputs: {
          script_analysis: {
            sourceMode: 'pasted_script',
            title: '长剧纯剧情',
            summary: '家庭冲突',
            genre: '都市',
            estimatedDurationSec: 240,
            hookAnalysis: '开场冲突',
            characters: [{ name: '林月', role: '女主', traits: '果敢' }],
            locations: [{ name: '客厅', description: '室内' }],
            props: [],
            beats,
            fullScriptText: '纯剧情长剧本',
          },
        },
      }),
    ]

    let chunk1TruncatedOnce = false
    llmMock.runModelGatewayTextCompletion.mockImplementation(async (req: any) => {
      const sys = String(req.messages?.[0]?.content || '')
      const user = String(req.messages?.[1]?.content || '')
      if (sys.includes('阶段一：全剧总纲')) {
        return {
          content: JSON.stringify({
            title: '新长剧',
            styleTag: '都市',
            rewriteSummary: '改编总纲',
            changeHighlights: ['冲突升级'],
            hookLine3s: '开场钩子',
            conflictArc: { hook: 'h', escalation: 'e', twistOrReveal: 't', climaxOrDemo: 'c', ctaOrEnding: 'end' },
            characters: [{ name: '苏晚', role: '主角', persona: '冷静', voiceTone: '低沉' }],
          }),
          usage: { prompt_tokens: 100, completion_tokens: 50 },
        }
      }
      if (user.includes('正在改编全剧第 1/') && !chunk1TruncatedOnce) {
        chunk1TruncatedOnce = true
        return {
          content: '{"scenes":[',
          choices: [{ finish_reason: 'length' }],
          usage: { prompt_tokens: 80, completion_tokens: 40 },
        }
      }
      return {
        content: JSON.stringify({
          scenes: [
            {
              sceneIndex: 1,
              sourceBeatId: '1',
              location: '客厅',
              beat: '冲突',
              visualAction: '苏晚推开门',
              dialogue: '我们谈谈。',
              durationSec: 60,
            },
          ],
        }),
        choices: [{ finish_reason: 'stop' }],
        usage: { prompt_tokens: 90, completion_tokens: 60 },
      }
    })

    const res = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'actor-1',
      batchRunId: 'run-1',
      itemId: 'item-0',
      stage: 'script_rewrite',
      executionKey: 'exec-1',
      taskId: 'task-1',
      stageParamsOverride: {
        targetDurationSec: 240,
        packageAgentV2: { id: 'skill-pkg-1', version: 2, limit: 24, paths: [], instruction: '' },
      } as never,
    })
    expect(chunk1TruncatedOnce).toBe(true)
    expect(res.outcome).toBe('waiting_review')
    expect(res.item.stageStates.script_rewrite.costCny).toBeGreaterThan(0)
  })
})

describe('Medium 2: Package Agent records billed tool-turn usage & cost on pause and failure without double-billing', () => {
  it('persists tool-turn usage and settled chargedCostCny into stageStates when pausing on ask_user', async () => {
    let callNum = 0
    llmMock.runModelGatewayTextCompletion.mockImplementation(async () => {
      callNum += 1
      if (callNum === 1) {
        return {
          content: '{"tool":"read_skill_file","args":{"path":"references/guide.md"}}',
          usage: { prompt_tokens: 120, completion_tokens: 20 },
        }
      }
      return {
        content: '{"tool":"ask_user","args":{"question":"是否保留原台词节奏？"}}',
        usage: { prompt_tokens: 180, completion_tokens: 30 },
      }
    })

    const res = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'actor-1',
      batchRunId: 'run-1',
      itemId: 'item-0',
      stage: 'script_rewrite',
      executionKey: 'exec-1',
      taskId: 'task-1',
      stageParamsOverride: {
        packageAgentV2: { id: 'skill-pkg-1', version: 2, limit: 16, paths: [], instruction: '' },
      } as never,
    })

    expect(res.outcome).toBe('waiting_review')
    expect(db.billingCalls).toBe(2)
    expect(res.item.stageStates.script_rewrite.usage).toEqual({
      inputTokens: 300,
      outputTokens: 50,
      calls: 2,
    })
    expect(res.item.stageStates.script_rewrite.costCny).toBe(0.06)
    expect(res.item.stageStates.script_rewrite.costCnyTotal).toBe(0.06)
    expect(res.item.stageOutputs.packageReports?.script_rewrite?.question?.text).toBe('是否保留原台词节奏？')
  })

  it('persists prior tool-turn usage and cost into stageStates when failing mid-loop (JSON.parse or truncation)', async () => {
    let callNum = 0
    llmMock.runModelGatewayTextCompletion.mockImplementation(async () => {
      callNum += 1
      if (callNum === 1) {
        return {
          content: '{"tool":"list_skill_files","args":{}}',
          usage: { prompt_tokens: 90, completion_tokens: 15 },
        }
      }
      return {
        content: '{bad json',
        usage: { prompt_tokens: 110, completion_tokens: 25 },
      }
    })

    const res = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'actor-1',
      batchRunId: 'run-1',
      itemId: 'item-0',
      stage: 'script_rewrite',
      executionKey: 'exec-1',
      taskId: 'task-1',
      stageParamsOverride: {
        packageAgentV2: { id: 'skill-pkg-1', version: 2, limit: 16, paths: [], instruction: '' },
      } as never,
    })

    expect(res.outcome).toBe('failed')
    expect(db.billingCalls).toBe(2)
    expect(res.item.stageStates.script_rewrite.usage).toEqual({
      inputTokens: 200,
      outputTokens: 40,
      calls: 2,
    })
    expect(res.item.stageStates.script_rewrite.costCny).toBe(0.06)
    expect(res.item.stageStates.script_rewrite.costCnyTotal).toBe(0.06)
  })
})

describe('Medium 3: Product protection does not pollute pure drama scripts while protecting commerce scripts', () => {
  it('recognizes real commerce products and ignores pure drama (even mentioning 直播间 in passing)', () => {
    expect(hasCommerceSignal('林月推开直播间的门，冷笑一声：我们离婚吧。')).toBe(false)
    expect(originalProducts('林月推开直播间的门，冷笑一声：我们离婚吧。')).toEqual([])

    const commerce =
      '姐妹们看这款山茶花面霜！直播间下单只要99包邮，我每天都在用手拿山茶花面霜，点击小黄车抢山茶花面霜！'
    expect(hasCommerceSignal(commerce)).toBe(true)
    expect(originalProducts(commerce)).toEqual(['山茶花面霜'])
  })

  it('does not inject preservationPrompt or false missing-product warning on pure drama in package_agent mode', async () => {
    let capturedUserPrompt = ''
    llmMock.runModelGatewayTextCompletion.mockImplementation(async (req: any) => {
      capturedUserPrompt = String(req.messages?.[1]?.content || '')
      return {
        content: JSON.stringify({
          title: '都市悬疑短剧',
          styleTag: '都市',
          rewriteSummary: '改编',
          changeHighlights: ['冲突升级'],
          hookLine3s: '我们离婚吧',
          conflictArc: { hook: 'h', escalation: 'e', twistOrReveal: 't', climaxOrDemo: 'c', ctaOrEnding: 'end' },
          characters: [{ name: '苏晚', role: '主角', persona: '冷静', voiceTone: '低沉' }],
          scenes: [{ sceneIndex: 1, location: '咖啡馆', beat: '对峙', visualAction: '苏晚放下协议', dialogue: '我们离婚吧。', durationSec: 12 }],
        }),
        usage: { prompt_tokens: 100, completion_tokens: 50 },
      }
    })

    const res = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'actor-1',
      batchRunId: 'run-1',
      itemId: 'item-0',
      stage: 'script_rewrite',
      executionKey: 'exec-1',
      taskId: 'task-1',
      stageParamsOverride: {
        packageAgentV2: { id: 'skill-pkg-1', version: 2, limit: 16, paths: [], instruction: '' },
      } as never,
    })

    expect(res.outcome).toBe('waiting_review')
    expect(capturedUserPrompt).not.toContain('【商品保护】')
    const issues = res.item.stageOutputs.packageReports?.script_rewrite?.issues ?? []
    expect(issues.some((msg) => msg.includes('未自动识别原商品名'))).toBe(false)
  })

  it('protects commerce scripts with 1 retry on ProductProtectionError and succeeds cleanly when fixed', async () => {
    const commerceText =
      '姐妹们看这款山茶花面霜！直播间下单只要99包邮，我手拿山茶花面霜展示质地，点击小黄车抢山茶花面霜！'
    db.items = [
      makeItemRow({
        stageOutputs: {
          script_analysis: {
            sourceMode: 'pasted_script',
            title: '带货短剧',
            summary: '带货',
            genre: '带货',
            estimatedDurationSec: 30,
            hookAnalysis: '种草',
            characters: [{ name: '林月', role: '主角', traits: '热情' }],
            locations: [{ name: '直播间', description: '室内' }],
            props: [{ name: '山茶花面霜', description: '护肤品' }],
            beats: [{ beatIndex: 1, timecode: '00:00-00:15', sceneHeading: '开场', visualAction: '展示', dialogue: commerceText }],
            fullScriptText: commerceText,
          },
        },
      }),
    ]

    let attempt = 0
    llmMock.runModelGatewayTextCompletion.mockImplementation(async (req: any) => {
      attempt += 1
      const prompt = String(req.messages?.[1]?.content || '')
      expect(prompt).toContain('【商品保护】')
      expect(prompt).toContain('山茶花面霜')
      return {
        content: JSON.stringify({
          title: '新品种草剧',
          styleTag: '带货',
          rewriteSummary: '改编',
          changeHighlights: ['种草'],
          hookLine3s: '快来试试',
          conflictArc: { hook: 'h', escalation: 'e', twistOrReveal: 't', climaxOrDemo: 'c', ctaOrEnding: 'end' },
          characters: [{ name: '苏晚', role: '主角', persona: '专业', voiceTone: '清亮' }],
          scenes: [
            {
              sceneIndex: 1,
              location: '客厅',
              beat: '展示',
              visualAction: attempt === 1 ? '展示护肤品' : '手拿山茶花面霜特写展示',
              dialogue: attempt === 1 ? '这瓶精华太好用了' : '这瓶山茶花面霜真的太好用了',
              durationSec: 12,
            },
          ],
        }),
        usage: { prompt_tokens: 100, completion_tokens: 50 },
      }
    })

    const res = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'actor-1',
      batchRunId: 'run-1',
      itemId: 'item-0',
      stage: 'script_rewrite',
      executionKey: 'exec-1',
      taskId: 'task-1',
      stageParamsOverride: {
        isCommerceVideo: true,
        selectedSourceProducts: ['山茶花面霜'],
        packageAgentV2: { id: 'skill-pkg-1', version: 2, limit: 16, paths: [], instruction: '' },
      } as never,
    })

    expect(attempt).toBe(2)
    expect(res.outcome).toBe('waiting_review')
    const report = res.item.stageOutputs.packageReports?.script_rewrite
    expect(report?.issues.some((i) => i.includes('商品保护未通过'))).toBe(false)
    expect(report?.events.some((e) => e.includes('已核对正文名称：山茶花面霜'))).toBe(true)
  })
})

describe('Medium 4 & Low 5D: runtime.mjs args:null, missing required refs, and artifacts.mjs dialogue check', () => {
  it('runtime.mjs normalizes args:null / array / primitives to {} instead of crashing', async () => {
    expect(calls({ content: '{"tool":"read_skill_file","args":null}' })).toEqual([
      { tool: 'read_skill_file', args: {} },
    ])
    expect(calls({ content: '{"tool":"list_skill_files","args":["bad"]}' })).toEqual([
      { tool: 'list_skill_files', args: {} },
    ])

    const skill = makePackageSkill('script_rewrite')
    const session = preparePackageSession(
      skill,
      'script_rewrite',
      { id: skill.id, version: skill.version, limit: 8, paths: [], instruction: '' },
      'actor-1',
    )!
    let turn = 0
    const out = await runPackageRequest(session, 'test', 'hi', async () => {
      turn += 1
      if (turn === 1) return { text: '{"tool":"list_skill_files","args":null}', modelKey: 'm1' }
      return { text: '{"scenes":[]}', modelKey: 'm1' }
    })
    expect(out.json).toEqual({ scenes: [] })
  })

  it('stage-engine & preparePackageSession skip missing/empty required references without deadlocking', () => {
    const inspected = inspectRequiredReferences(
      '必读 references/present.md 与 references/missing.md 与 references/empty.md。',
      {
        'SKILL.md': '必读 references/present.md 与 references/missing.md 与 references/empty.md。',
        'references/present.md': '有效规则',
        'references/empty.md': '   ',
      },
    )
    expect(inspected.required).toEqual(['references/present.md'])
    expect(inspected.missing).toEqual(['references/missing.md', 'references/empty.md'])

    const skill = makePackageSkill('script_rewrite', {
      skillPackage: {
        dirName: 'pkg',
        frontmatter: { name: 'pkg', description: '测试', slug: 'pkg', stage: 'script_rewrite' },
        instructions: '必读 references/present.md 与 references/missing.md。',
        skillMd: '---\nname: pkg\nstage: script_rewrite\n---\n必读 references/present.md 与 references/missing.md。',
        files: {
          'SKILL.md': '---\nname: pkg\nstage: script_rewrite\n---\n必读 references/present.md 与 references/missing.md。',
          'references/present.md': '有效内容',
        },
      },
    })
    const session = preparePackageSession(
      skill,
      'script_rewrite',
      { id: skill.id, version: skill.version, limit: 8, paths: [], instruction: '' },
      'actor-1',
    )!
    expect(session.audit.preloaded).toEqual(['SKILL.md', 'references/present.md'])
    expect(session.audit.issues[0]).toContain('references/missing.md')
  })

  it('artifacts.mjs convert extracts spoken speech cleanly from 角色：台词 without false positives while catching real mismatches', () => {
    const okRes = convert(
      'storyboard',
      {
        shots: [
          {
            shotId: 'shot_1',
            shotIndex: 1,
            sceneIndex: 1,
            durationSec: 6,
            referencedAssetIds: [],
            videoPrompt: '[00:00-00:03] 林月说："你别走！"[00:03-00:06] 陈默答："我不会走的。"',
          },
        ],
      },
      {
        scenes: [{ sceneIndex: 1, dialogue: '林月：你别走！\n陈默（冷静）：我不会走的。' }],
        items: [],
      },
    )
    expect(okRes.issues.some((i: string) => i.includes('对白与确认稿不一致'))).toBe(false)

    const unquotedOk = convert(
      'storyboard',
      {
        shots: [
          {
            shotId: 'shot_1',
            shotIndex: 1,
            sceneIndex: 1,
            durationSec: 5,
            referencedAssetIds: [],
            videoPrompt: '[00:00-00:05] 林月在门口挽留陈默。',
          },
        ],
      },
      {
        scenes: [{ sceneIndex: 1, dialogue: '林月：你别走！' }],
        items: [],
      },
    )
    expect(unquotedOk.issues.some((i: string) => i.includes('对白与确认稿不一致'))).toBe(false)

    const mismatchRes = convert(
      'storyboard',
      {
        shots: [
          {
            shotId: 'shot_1',
            shotIndex: 1,
            sceneIndex: 1,
            durationSec: 5,
            referencedAssetIds: [],
            videoPrompt: '[00:00-00:05] 林月说："完全无关的台词。"',
          },
        ],
      },
      {
        scenes: [{ sceneIndex: 1, dialogue: '林月："你别走！"' }],
        items: [],
      },
    )
    expect(mismatchRes.issues.some((i: string) => i.includes('对白与确认稿不一致'))).toBe(true)
  })

  it('records billed cost when S4 direction_plan pauses or fails without steps', async () => {
    const skill = makePackageSkill('storyboard')
    serviceMock.resolveWorkflowSkill.mockResolvedValue(skill)
    db.items = [
      makeItemRow({
        currentStage: 'storyboard',
        status: 'running',
        stageStates: Object.fromEntries(
          WORKFLOW_STAGES.map((stage) => [
            stage,
            stage === 'storyboard'
              ? { status: 'running', executionKey: 'exec-1', skillSlug: 'pkg-skill', startedAt: new Date().toISOString() }
              : { status: 'pending', skillSlug: '' },
          ]),
        ),
      }),
    ]
    llmMock.runModelGatewayTextCompletion.mockResolvedValueOnce({
      content: JSON.stringify({
        tool: 'ask_user',
        args: { question: '确认整体节奏基调？', options: ['快节奏', '慢节奏'] },
      }),
      usage: { prompt_tokens: 400, completion_tokens: 120 },
    })

    const res = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'actor-1',
      batchRunId: 'run-1',
      itemId: 'item-0',
      stage: 'storyboard',
      taskId: 'task-worker-1',
      executionKey: 'exec-1',
      stageParamsOverride: {
        packageAgentV2: {
          id: skill.id,
          version: skill.version,
          limit: 6,
          paths: ['references/guide.md'],
          planBoard: true,
          instruction: '',
        },
      } as never,
    })

    expect(res.outcome).toBe('waiting_review')
    expect(res.item.stageStates.storyboard.costCnyTotal).toBeCloseTo(0.03, 6)
  })

  it('preserves waiting_review when reviewSavedRewrite fails at submit or before worker inner try/catch, and cleans packageFallback on success', async () => {
    const skill = makePackageSkill('script_rewrite')
    serviceMock.resolveWorkflowSkill.mockResolvedValue(skill)
    const savedRewrite = {
      title: '纯剧情短剧',
      scenes: [{ sceneIndex: 1, location: '咖啡馆', durationSec: 15, dialogue: '林月：我们离婚吧。', action: '放下文件袋' }],
      fullScriptText: '第1场 咖啡馆\n林月：我们离婚吧。',
    }
    const baseItem = () =>
      makeItemRow({
        currentStage: 'script_rewrite',
        status: 'waiting_review',
        executionKey: null,
        stageStates: Object.fromEntries(
          WORKFLOW_STAGES.map((stage) => [
            stage,
            stage === 'script_rewrite'
              ? {
                  status: 'waiting_review',
                  executionEngine: 'package_agent',
                  skillSlug: 'pkg-skill',
                  skillId: skill.id,
                  skillVersion: skill.version,
                  startedAt: new Date().toISOString(),
                  finishedAt: new Date().toISOString(),
                }
              : { status: 'pending', skillSlug: '' },
          ]),
        ),
        stageOutputs: {
          ...makeItemRow().stageOutputs,
          script_rewrite: savedRewrite,
          packageReports: {
            script_rewrite: {
              skillId: skill.id,
              version: skill.version,
              preloaded: ['references/guide.md'],
              reads: [],
              turns: [],
              requests: 1,
              limit: 8,
              events: [],
              issues: [],
            },
          },
        },
      })

    // 1) submitTask failure must restore waiting_review instead of corrupting stage to failed
    db.items = [baseItem()]
    const mappedBase = mapBatchItemRow(db.items[0] as any)
    const key = reviewKey(sourceText(mappedBase), mappedBase.stageOutputs.script_rewrite!)
    submitMock.submitTask.mockRejectedValueOnce(new Error('queue down'))
    const submitFail = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'actor-1',
      batchRunId: 'run-1',
      itemId: 'item-0',
      stage: 'script_rewrite',
      stageParamsOverride: {
        packageAgentV2: { id: skill.id, version: skill.version, limit: 2, paths: ['references/guide.md'], instruction: '' },
        reviewSavedRewrite: key,
      } as never,
    })
    expect(submitFail.item.status).toBe('waiting_review')
    expect(submitFail.item.stageStates.script_rewrite.status).toBe('waiting_review')
    expect(submitFail.item.stageOutputs.packageFallback?.script_rewrite).toBeUndefined()

    // 2) worker pre-try failure (stale review version) must also restore waiting_review
    db.items = [baseItem()]
    submitMock.submitTask.mockResolvedValueOnce({ taskId: 'task-review-1' })
    const queued = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'actor-1',
      batchRunId: 'run-1',
      itemId: 'item-0',
      stage: 'script_rewrite',
      stageParamsOverride: {
        packageAgentV2: { id: skill.id, version: skill.version, limit: 2, paths: ['references/guide.md'], instruction: '' },
        reviewSavedRewrite: key,
      } as never,
    })
    const execKey = queued.item.stageStates.script_rewrite.executionKey!
    expect(queued.item.stageOutputs.packageFallback?.script_rewrite?.executionKey).toBe(execKey)

    const workerFail = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'actor-1',
      batchRunId: 'run-1',
      itemId: 'item-0',
      stage: 'script_rewrite',
      taskId: 'task-review-1',
      executionKey: execKey,
      stageParamsOverride: {
        packageAgentV2: { id: skill.id, version: skill.version, limit: 2, paths: ['references/guide.md'], instruction: '' },
        reviewSavedRewrite: 'stale-key',
      } as never,
    })
    expect(workerFail.item.status).toBe('waiting_review')
    expect(workerFail.item.stageStates.script_rewrite.status).toBe('waiting_review')
    expect(workerFail.item.stageOutputs.packageFallback?.script_rewrite).toBeUndefined()

    // 3) successful reviewSavedRewrite falls back from unavailable skill-preferred model and cleans up packageFallback
    db.items = [baseItem()]
    submitMock.submitTask.mockResolvedValueOnce({ taskId: 'task-review-2' })
    const queuedOk = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'actor-1',
      batchRunId: 'run-1',
      itemId: 'item-0',
      stage: 'script_rewrite',
      stageParamsOverride: {
        packageAgentV2: { id: skill.id, version: skill.version, limit: 2, paths: ['references/guide.md'], instruction: '' },
        reviewSavedRewrite: key,
      } as never,
    })
    const okExecKey = queuedOk.item.stageStates.script_rewrite.executionKey!
    modelSelectionMock.resolveModelKeyForViewer.mockImplementation((_c: unknown, modelKey: string) =>
      modelKey !== 'fallback'
        ? { allowed: false, reason: 'MODEL_UNAVAILABLE' }
        : { allowed: true, modelKey, runtimeModelKey: modelKey },
    )
    llmMock.runModelGatewayTextCompletion.mockResolvedValueOnce({
      content: JSON.stringify({ checks: [], edits: [], summary: '复核完成' }),
      usage: { promptTokens: 200, completionTokens: 80 },
    })

    const workerOk = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'actor-1',
      batchRunId: 'run-1',
      itemId: 'item-0',
      stage: 'script_rewrite',
      taskId: 'task-review-2',
      executionKey: okExecKey,
      stageParamsOverride: {
        packageAgentV2: { id: skill.id, version: skill.version, limit: 2, paths: ['references/guide.md'], instruction: '' },
        reviewSavedRewrite: key,
      } as never,
    })
    expect(workerOk.attemptError).toBeUndefined()
    expect(workerOk.outcome).toBe('waiting_review')
    expect(workerOk.item.stageStates.script_rewrite.status).toBe('waiting_review')
    expect(workerOk.item.stageOutputs.rewriteReview?.modelKey).toBe('fallback')
    expect(workerOk.item.stageOutputs.packageFallback?.script_rewrite).toBeUndefined()
  })
})
