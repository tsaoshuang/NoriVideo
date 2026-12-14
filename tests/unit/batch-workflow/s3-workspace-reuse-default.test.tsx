// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  items: [] as any[],
  runs: [] as any[],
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
vi.mock('@/lib/platform-services/config', () => ({ getPlatformServiceConfigResponse: () => ({ models: [], defaults: {} }) }))
vi.mock('@/lib/platform-services/model-selection', () => ({
  resolveModelKeyForViewer: (_c: unknown, key: string) => ({ allowed: true, modelKey: key, runtimeModelKey: key }),
  listSelectableModelsForViewer: () => [{ modelKey: 'fallback', runtimeModelKey: 'fallback' }],
}))
vi.mock('@/lib/api-config', () => ({ resolveModelSelection: vi.fn(async (_u: string, key: string) => ({ modelKey: key })) }))
vi.mock('@/lib/llm-client', () => ({ getCompletionContent: (value: any) => value?.content ?? '' }))
vi.mock('@/lib/model-capabilities/lookup', () => ({
  getCapabilityOptionFields: () => ({ duration: [5, 10], resolution: ['720p'] }),
  resolveBuiltinCapabilitiesByModelKey: () => ({}),
}))
vi.mock('@/components/ui/icons', () => ({ AppIcon: () => null }))
vi.mock('@/components/frameos/materials/MaterialPickerDialog', () => ({ MaterialPickerDialog: () => null }))
vi.mock('@/lib/ui/feedback', () => ({ confirmAction: vi.fn(async () => true) }))

import { BUILTIN_WORKFLOW_SKILLS, BUILTIN_WORKFLOW_TEMPLATES } from '@/lib/batch-workflow/builtin-presets'
import { runBatchItemStage } from '@/lib/batch-workflow/executor'
import { WORKFLOW_STAGES, type AssetsArtifact, type BatchItemDTO } from '@/lib/batch-workflow/types'
import { Stage3AssetsLookbookView } from '@/components/batch-workflow/stages/Stage3AssetsLookbookView'

function makeBatchItemDTO(): BatchItemDTO {
  return {
    id: 'item-1',
    batchRunId: 'run-1',
    index: 0,
    title: '默认关闭资产库复用测试',
    inputPayload: { sourceType: 'pasted_script', skipVideoAnalysis: true, pastedScript: '女主林知夏走进咖啡馆。' },
    currentStage: 'asset_extraction',
    status: 'waiting_review',
    stageStates: {
      script_analysis: { status: 'completed', skillSlug: 's1', skillVersion: 1 },
      script_rewrite: { status: 'approved', skillSlug: 's2', skillVersion: 1 },
      asset_extraction: { status: 'pending', skillSlug: 'ae-commerce-product-cast', skillVersion: 1 },
      storyboard: { status: 'pending', skillSlug: 's4', skillVersion: 1 },
      video_gen: { status: 'pending', skillSlug: 's5', skillVersion: 1 },
    },
    stageOutputs: {},
    revision: 1,
    createdAt: '2026-12-03T08:00:00.000Z',
    updatedAt: '2026-12-03T08:00:00.000Z',
  } as unknown as BatchItemDTO
}

function makeArtifact(): AssetsArtifact {
  return {
    styleBible: '现代都市实拍',
    colorPalette: '自然暖调',
    lightingDirection: '柔和自然光',
    items: [
      {
        id: 'char_1',
        kind: 'character',
        name: '林知夏',
        aliases: [],
        roleOrUsage: '女主',
        description: '干练职场女性',
        imagePrompt: '真人写实角色定妆照',
        aspectRatio: '3:4',
        status: 'pending',
        storageKey: null,
        imageUrl: null,
        versions: [],
        selectedVersionIndex: -1,
      },
    ],
    totalCount: 1,
    readyCount: 0,
    pendingCount: 1,
    failedCount: 0,
  }
}

describe('S3 asset_extraction workspace library reuse defaults to OFF', () => {
  let container: HTMLDivElement | null = null
  let root: Root | null = null

  beforeEach(() => {
    ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.clearAllMocks()
    db.items = []
    db.runs = []

    prismaMock.batchRun.findFirst.mockImplementation(async ({ where }: any) => {
      const found = db.runs.find((r) => (!where?.id || r.id === where.id) && (!where?.userId || r.userId === where.userId))
      return found ? { ...found, items: db.items.filter((i) => i.batchRunId === found.id) } : null
    })
    prismaMock.batchRun.findUnique.mockImplementation(async ({ where }: any) => {
      const found = db.runs.find((r) => r.id === where?.id)
      return found ? { ...found, items: db.items.filter((i) => i.batchRunId === found.id) } : null
    })
    prismaMock.batchRun.update.mockImplementation(async ({ where, data }: any) => {
      const target = db.runs.find((r) => r.id === where?.id)
      if (!target) throw new Error('run not found')
      Object.assign(target, data)
      return target
    })
    prismaMock.batchItem.findFirst.mockImplementation(async ({ where }: any) =>
      db.items.find((i) => (!where?.id || i.id === where.id) && (!where?.batchRunId || i.batchRunId === where.batchRunId)) || null,
    )
    prismaMock.batchItem.findUnique.mockImplementation(async ({ where }: any) =>
      db.items.find((i) => i.id === where?.id) || null,
    )
    prismaMock.batchItem.updateMany.mockImplementation(async ({ where, data }: any) => {
      const target = db.items.find((i) => i.id === where?.id)
      if (!target) return { count: 0 }
      Object.assign(target, { ...data, revision: (target.revision ?? 0) + 1 })
      return { count: 1 }
    })
    prismaMock.user.findMany.mockResolvedValue([{ id: 'ws-1' }])
    prismaMock.task.findUnique.mockResolvedValue(null)
    prismaMock.task.findMany.mockResolvedValue([])
    prismaMock.frameosToolboxAsset.findMany.mockResolvedValue([])
    prismaMock.frameosMaterial.findMany.mockResolvedValue([
      {
        id: 'mat-char-1',
        userId: 'ws-1',
        projectId: 'proj-1',
        type: 'image',
        title: '林知夏',
        storageKey: 'uploads/lin-zhixia.png',
        resultUrl: 'https://cdn.example.com/lin-zhixia.png',
        metadata: { assetCategory: 'character', aliases: [] },
        updatedAt: new Date('2026-12-03T00:00:00.000Z'),
      },
    ])

    const s3Skill = BUILTIN_WORKFLOW_SKILLS.find((s) => s.stage === 'asset_extraction')!
    serviceMock.resolveWorkflowSkill.mockResolvedValue(s3Skill)
    llmMock.runModelGatewayTextCompletion.mockResolvedValue({
      content: JSON.stringify({
        styleBible: '现代商业实拍',
        colorPalette: '自然暖调',
        lightingDirection: '柔光',
        items: [
          {
            id: 'char_1',
            kind: 'character',
            name: '林知夏',
            aliases: [],
            roleOrUsage: '女主',
            description: '干练女性',
            imagePrompt: '角色定妆照，现代都市实拍',
          },
        ],
      }),
    })
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount()
      })
      root = null
    }
    container?.remove()
    container = null
  })

  it('defaults preferWorkspaceReuse to false across all builtin S3 skills and templates', () => {
    const s3Skills = BUILTIN_WORKFLOW_SKILLS.filter((s) => s.stage === 'asset_extraction')
    expect(s3Skills.length).toBeGreaterThan(0)
    for (const skill of s3Skills) {
      expect(skill.modelPreferences?.defaultStageParams?.preferWorkspaceReuse).toBe(false)
    }

    expect(BUILTIN_WORKFLOW_TEMPLATES.length).toBeGreaterThan(0)
    for (const tpl of BUILTIN_WORKFLOW_TEMPLATES) {
      const s3Stage = tpl.stages.find((st) => st.stage === 'asset_extraction')
      expect(s3Stage).toBeDefined()
      expect((s3Stage?.options as Record<string, unknown> | undefined)?.preferWorkspaceReuse).toBe(false)
    }
  })

  it('renders Stage3AssetsLookbookView switch unchecked by default and passes preferWorkspaceReuse accurately on extract', async () => {
    const onRunExtract = vi.fn(async () => {})
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    const baseProps = {
      projectId: 'proj-1',
      item: makeBatchItemDTO(),
      hasUpstreamScript: true,
      isTrialView: false,
      stageState: { status: 'pending' as const, skillSlug: 'ae-commerce-product-cast', skillVersion: 1 },
      running: false,
      elapsedSeconds: 0,
      expectedSeconds: 30,
      generatingAssets: false,
      saving: false,
      draftSyncNonce: 0,
      canManageSkills: false,
      onRunExtract,
      onGenerateAssets: vi.fn(async () => {}),
      onBindAssetMaterial: vi.fn(async () => {}),
      onSaveDraft: vi.fn(async () => {}),
      onApproveAndNext: vi.fn(async () => {}),
      onNotify: vi.fn(),
    }

    // 1) Empty state with omitted stageParams -> switch OFF, clicking start sends preferWorkspaceReuse: false
    await act(async () => {
      root!.render(<Stage3AssetsLookbookView {...baseProps} artifact={null} />)
    })
    const emptySwitch = container.querySelector('input[role="switch"]') as HTMLInputElement | null
    expect(emptySwitch).not.toBeNull()
    expect(emptySwitch!.checked).toBe(false)

    const startBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('开始解析资产清单'),
    )
    expect(startBtn).toBeDefined()
    await act(async () => {
      startBtn!.click()
    })
    expect(onRunExtract).toHaveBeenLastCalledWith({ preferWorkspaceReuse: false }, true)

    // 2) Draft state with omitted stageParams -> switch OFF; toggling ON passes preferWorkspaceReuse: true
    await act(async () => {
      root!.render(<Stage3AssetsLookbookView {...baseProps} artifact={makeArtifact()} />)
    })
    const toolbarSwitch = container.querySelector('input[role="switch"]') as HTMLInputElement | null
    expect(toolbarSwitch).not.toBeNull()
    expect(toolbarSwitch!.checked).toBe(false)

    await act(async () => {
      toolbarSwitch!.click()
    })
    expect(toolbarSwitch!.checked).toBe(true)

    const rerunBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('重新抽取'),
    )
    expect(rerunBtn).toBeDefined()
    await act(async () => {
      rerunBtn!.click()
    })
    expect(onRunExtract).toHaveBeenLastCalledWith({ preferWorkspaceReuse: true }, true)
  })

  it('skips workspace material lookup/reuse when preferWorkspaceReuse is omitted and reuses only when explicitly enabled', async () => {
    const baseRun = {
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
        track: 'short_drama_commerce',
        stages: [
          {
            stage: 'asset_extraction',
            label: 'S3',
            skillSlug: 'ae-commerce-product-cast',
            gateMode: 'manual_review',
            enabled: true,
            options: {},
          },
        ],
        modelConfig: {
          textModelKey: 'nori::nori-gpt',
          imageModelKey: 'nori::image',
          videoModelKey: 'nori::video',
          videoAspectRatio: '9:16',
          imageAspectRatio: 'auto',
        },
        stageParams: {},
      },
      title: 'Test Run',
      track: 'short_drama_commerce',
      runMode: 'gated',
      status: 'running',
      totalItems: 1,
      completedItems: 0,
      failedItems: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    }
    const makeDbItem = () => ({
      id: 'item-1',
      batchRunId: 'run-1',
      revision: 0,
      executionKey: 'exec-1',
      index: 0,
      title: '测试剧目',
      inputPayload: { sourceType: 'pasted_script', pastedScript: '女主林知夏走进咖啡馆。' },
      currentStage: 'asset_extraction',
      status: 'running',
      stageStates: {
        ...Object.fromEntries(WORKFLOW_STAGES.map((stage) => [stage, { status: 'pending', skillSlug: '' }])),
        asset_extraction: { status: 'running', taskIds: ['task-1'], startedAt: new Date().toISOString() },
      },
      stageOutputs: {},
      errorMessage: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })

    // Case A: omitted preferWorkspaceReuse -> MUST NOT query workspace materials or mark reused
    db.runs = [structuredClone(baseRun)]
    db.items = [makeDbItem()]
    const resDefault = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'asset_extraction',
      executionKey: 'exec-1',
      taskId: 'task-1',
    })
    expect(resDefault.outcome).toBe('waiting_review')
    expect(prismaMock.frameosMaterial.findMany).not.toHaveBeenCalled()
    expect(resDefault.item.stageOutputs.asset_extraction?.items[0].status).toBe('pending')
    expect(resDefault.item.stageOutputs.asset_extraction?.items[0].materialId).toBeNull()

    // Case B: explicit preferWorkspaceReuse: true -> queries workspace materials and reuses matching asset
    db.runs = [structuredClone(baseRun)]
    db.items = [makeDbItem()]
    const resOptIn = await runBatchItemStage({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-1',
      itemId: 'item-1',
      stage: 'asset_extraction',
      executionKey: 'exec-1',
      taskId: 'task-1',
      stageParamsOverride: { preferWorkspaceReuse: true },
    })
    expect(resOptIn.outcome).toBe('waiting_review')
    expect(prismaMock.frameosMaterial.findMany).toHaveBeenCalledTimes(1)
    expect(resOptIn.item.stageOutputs.asset_extraction?.items[0].status).toBe('reused')
    expect(resOptIn.item.stageOutputs.asset_extraction?.items[0].materialId).toBe('mat-char-1')
  })
})
