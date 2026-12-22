import { beforeEach, describe, expect, it, vi } from 'vitest'

type MockDbItem = ReturnType<typeof makeDbItem>
type MockDbRun = ReturnType<typeof makeDbRun>

const db = vi.hoisted(() => ({
  items: [] as MockDbItem[],
  runs: [] as MockDbRun[],
}))
const prismaMock = vi.hoisted(() => ({
  batchRun: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  batchItem: { findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  task: { findUnique: vi.fn(), findMany: vi.fn() },
  user: { findMany: vi.fn() },
  frameosMaterial: { findFirst: vi.fn(), findMany: vi.fn() },
  frameosToolboxAsset: { findMany: vi.fn() },
}))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/batch-workflow/service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/batch-workflow/service')>()
  return { ...actual, resolveWorkflowSkill: vi.fn() }
})
vi.mock('@/lib/model-gateway/llm', () => ({ runModelGatewayTextCompletion: vi.fn() }))
vi.mock('@/lib/billing/service', () => ({
  withTextBilling: async (_u: string, _m: string, _in: number, _out: number, _r: unknown, fn: () => Promise<unknown>) => await fn(),
}))
vi.mock('@/lib/task/submitter', () => ({ submitTask: vi.fn() }))
vi.mock('@/lib/volcengine/video-understanding', () => ({ understandStorageVideoWithSkill: vi.fn() }))
vi.mock('@/lib/providers/openlux/video-understanding', () => ({ understandStorageVideoWithGemini: vi.fn() }))
vi.mock('@/lib/storage', () => ({
  downloadObjectToFile: vi.fn(),
  extractStorageKey: (input: string | null | undefined) => input || null,
  getObjectBuffer: vi.fn(async () => null),
}))
vi.mock('@/lib/platform-services/config', () => ({ getPlatformServiceConfigResponse: () => ({ models: [], defaults: {} }) }))
vi.mock('@/lib/platform-services/model-selection', () => ({
  resolveModelKeyForViewer: (_c: unknown, key: string) => ({ allowed: true, modelKey: key, runtimeModelKey: key }),
  listSelectableModelsForViewer: () => [{ modelKey: 'nori::wan3.0', runtimeModelKey: 'nori::wan3.0' }],
}))
vi.mock('@/lib/api-config', () => ({ resolveModelSelection: vi.fn(async (_u: string, key: string) => ({ modelKey: key })) }))
vi.mock('@/lib/llm-client', () => ({ getCompletionContent: (value: { content?: string } | null | undefined) => value?.content ?? '' }))
vi.mock('@/lib/model-capabilities/lookup', () => ({
  getCapabilityOptionFields: () => ({ duration: [4, 5, 6, 8, 10], resolution: ['720p'] }),
  resolveBuiltinCapabilitiesByModelKey: () => ({}),
}))

import { deriveActionBar } from '@/components/batch-workflow/action-bar'
import { hasMeaningfulStageOutput } from '@/components/batch-workflow/workflow-client-utils'
import { reviewBatchItemStage } from '@/lib/batch-workflow/executor'
import { assertNormalizedWorkflowArtifact } from '@/lib/batch-workflow/quality'
import {
  DEFAULT_WORKFLOW_MODEL_CONFIG,
  WORKFLOW_STAGES,
  type BatchItemDTO,
  type StoryboardArtifact,
} from '@/lib/batch-workflow/types'

function makeStageStates() {
  return Object.fromEntries(
    WORKFLOW_STAGES.map((stage) => [
      stage,
      {
        status: stage === 'asset_extraction' ? 'approved' : stage === 'storyboard' ? 'pending' : 'completed',
        skillSlug: `skill-${stage}`,
        stale: false,
      },
    ]),
  )
}

function makeDbRun() {
  return {
    id: 'run-1',
    userId: 'user-1',
    workspaceId: 'ws-1',
    title: 'Test Run',
    track: 'short_drama_commerce',
    status: 'draft',
    modelConfig: { ...DEFAULT_WORKFLOW_MODEL_CONFIG, videoModelKey: 'nori::wan3.0' },
    templateSnapshot: {
      stages: WORKFLOW_STAGES.map((stage) => ({ stage, enabled: true, skillSlug: `skill-${stage}`, options: {} })),
      stageParams: {},
    },
    createdAt: new Date(),
    updatedAt: new Date(),
  }
}

function makeDbItem(stageOutputs: Record<string, unknown>) {
  return {
    id: 'item-1',
    batchRunId: 'run-1',
    revision: 1,
    executionKey: null,
    index: 0,
    title: 'Item 1',
    inputPayload: {},
    currentStage: 'storyboard',
    status: 'queued',
    stageStates: makeStageStates(),
    stageOutputs,
    errorMessage: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  }
}

describe('S4 delete-to-empty backend & ActionBar integration', () => {
  beforeEach(() => {
    db.runs = [makeDbRun()]
    db.items = []
    vi.clearAllMocks()

    prismaMock.batchRun.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) => {
      const run = db.runs.find((r) => r.id === where.id)
      return run ? { ...run, items: db.items } : null
    })
    prismaMock.batchRun.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
      const run = db.runs.find((r) => r.id === where.id)
      return run ? { ...run, items: db.items } : null
    })
    prismaMock.batchRun.update.mockImplementation(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const idx = db.runs.findIndex((r) => r.id === where.id)
      if (idx === -1) return null
      db.runs[idx] = { ...db.runs[idx], ...data }
      return { ...db.runs[idx], items: db.items }
    })
    prismaMock.batchItem.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) =>
      db.items.find((i) => i.id === where.id) || null,
    )
    prismaMock.batchItem.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      db.items.find((i) => i.id === where.id) || null,
    )
    prismaMock.batchItem.updateMany.mockImplementation(async ({ where, data }: { where: { id: string; revision: number }; data: Record<string, unknown> }) => {
      const idx = db.items.findIndex((i) => i.id === where.id && i.revision === where.revision)
      if (idx === -1) return { count: 0 }
      db.items[idx] = {
        ...db.items[idx],
        ...data,
        revision: db.items[idx].revision + 1,
      }
      return { count: 1 }
    })
  })

  it('allows save_draft with empty shots[] and archives existing S5 video_gen shots without dangling references', async () => {
    const existingShot = {
      shotId: 'shot_1',
      shotIndex: 1,
      sceneIndex: 1,
      title: '新增分镜 1',
      durationSec: 5,
      shotType: '中景',
      cameraMovement: '固定',
      visualDescription: '',
      videoPrompt: '',
      referencedAssetIds: [],
      referencedAssetNames: [],
      inputMode: 'text',
      negativeConstraints: '',
    }
    db.items = [
      makeDbItem({
        asset_extraction: { items: [], totalCount: 0, readyCount: 0, pendingCount: 0, failedCount: 0 },
        storyboard: {
          aspectRatio: '9:16',
          totalDurationSec: 5,
          pacingStyle: '手动编排',
          videoModelKey: 'nori::wan3.0',
          supportsFirstLastFrame: false,
          shots: [existingShot],
        },
        video_gen: {
          totalCount: 1,
          readyCount: 1,
          pendingCount: 0,
          failedCount: 0,
          shots: [
            {
              shotId: 'shot_1',
              shotIndex: 1,
              title: '新增分镜 1',
              prompt: 'old prompt',
              durationSec: 5,
              status: 'completed',
              selectedTakeIndex: 0,
              takes: [
                {
                  takeIndex: 0,
                  taskId: 't1',
                  status: 'completed',
                  videoUrl: 'https://example.com/v1.mp4',
                  storageKey: 'v1.mp4',
                },
              ],
            },
          ],
        },
      }),
    ]

    const { item: updated } = await reviewBatchItemStage({
      batchRunId: 'run-1',
      itemId: 'item-1',
      workspaceOwnerId: 'user-1',
      actorId: 'user-1',
      stage: 'storyboard',
      action: 'save_draft',
      expectedRevision: 1,
      editedOutput: {
        aspectRatio: '9:16',
        totalDurationSec: 0,
        pacingStyle: '手动编排',
        videoModelKey: 'nori::wan3.0',
        supportsFirstLastFrame: false,
        shots: [],
      },
    })

    expect(updated.stageOutputs.storyboard?.shots).toEqual([])
    expect(updated.stageOutputs.storyboard?.totalDurationSec).toBe(0)
    expect(updated.stageOutputs.video_gen?.shots).toEqual([])
    expect(updated.stageOutputs.video_gen?.archivedShots).toHaveLength(1)
    expect(updated.stageOutputs.video_gen?.archivedShots?.[0]?.shotId).toBe('shot_1')
  })

  it('rejects approve when storyboard shots are empty (both editedOutput shots:[] and editedOutput:null)', async () => {
    db.items = [
      makeDbItem({
        asset_extraction: { items: [], totalCount: 0, readyCount: 0, pendingCount: 0, failedCount: 0 },
        storyboard: {
          aspectRatio: '9:16',
          totalDurationSec: 0,
          pacingStyle: '手动编排',
          videoModelKey: 'nori::wan3.0',
          supportsFirstLastFrame: false,
          shots: [],
        },
      }),
    ]

    await expect(
      reviewBatchItemStage({
        batchRunId: 'run-1',
        itemId: 'item-1',
        workspaceOwnerId: 'user-1',
        actorId: 'user-1',
        stage: 'storyboard',
        action: 'approve',
        expectedRevision: 1,
        editedOutput: {
          aspectRatio: '9:16',
          totalDurationSec: 0,
          pacingStyle: '手动编排',
          videoModelKey: 'nori::wan3.0',
          supportsFirstLastFrame: false,
          shots: [],
        },
      }),
    ).rejects.toThrow('S4 规范化结果缺少非空 shots')

    await expect(
      reviewBatchItemStage({
        batchRunId: 'run-1',
        itemId: 'item-1',
        workspaceOwnerId: 'user-1',
        actorId: 'user-1',
        stage: 'storyboard',
        action: 'approve',
        expectedRevision: 1,
        editedOutput: null,
      }),
    ).rejects.toThrow('S4 分镜为空')

    expect(() => assertNormalizedWorkflowArtifact('storyboard', { shots: [] })).toThrow('S4 规范化结果缺少非空 shots')
    expect(() => assertNormalizedWorkflowArtifact('storyboard', { shots: [] }, [], { allowEmptyShots: true })).not.toThrow()
  })

  it('switches ActionBar back to "生成分镜" when draft shots are deleted to empty', () => {
    const item = {
      id: 'item-1',
      index: 0,
      title: '158',
      inputPayload: {},
      currentStage: 'storyboard',
      status: 'queued',
      stageStates: makeStageStates(),
      stageOutputs: {
        asset_extraction: {
          items: [{ id: 'a1', name: '角色A', category: 'character', imageStatus: 'completed', imageUrl: 'https://x/a.png' }],
          totalCount: 1,
          readyCount: 1,
          pendingCount: 0,
          failedCount: 0,
        },
        storyboard: {
          aspectRatio: '16:9',
          totalDurationSec: 10,
          pacingStyle: '手动编排',
          videoModelKey: 'team::m_lo4pzkze',
          supportsFirstLastFrame: false,
          shots: [
            {
              shotId: 'shot_1',
              shotIndex: 1,
              sceneIndex: 1,
              title: '新增分镜 1',
              durationSec: 10,
              shotType: '中景',
              cameraMovement: '固定',
              visualDescription: '',
              videoPrompt: '',
              referencedAssetIds: [],
              referencedAssetNames: [],
              inputMode: 'text',
              negativeConstraints: '',
            },
          ],
        },
      },
      errorMessage: null,
      createdAt: '2026-12-22T00:00:00.000Z',
      updatedAt: '2026-12-22T00:00:00.000Z',
    } as unknown as BatchItemDTO

    const withOneShot = deriveActionBar({
      item,
      stage: 'storyboard',
      running: false,
      draft: item.stageOutputs.storyboard,
    })
    expect(withOneShot.primary?.label).toBe('下一步：生成视频')

    const emptyDraft: StoryboardArtifact = {
      ...(item.stageOutputs.storyboard as StoryboardArtifact),
      totalDurationSec: 0,
      shots: [],
    }
    expect(hasMeaningfulStageOutput(item, 'storyboard', emptyDraft)).toBe(false)

    const afterDeleteAll = deriveActionBar({
      item,
      stage: 'storyboard',
      running: false,
      draft: emptyDraft,
    })
    expect(afterDeleteAll.primary?.label).toBe('生成分镜')
    expect(afterDeleteAll.primary?.kind).toBe('run')
  })
})
