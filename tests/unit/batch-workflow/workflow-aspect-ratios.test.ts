import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_WORKFLOW_MODEL_CONFIG,
  isValidImageAspectRatioInput,
  isValidVideoAspectRatioInput,
  normalizeImageAspectRatio,
  normalizeVideoAspectRatio,
  normalizeWorkflowModelConfig,
} from '@/lib/batch-workflow/types'

const mocks = vi.hoisted(() => ({
  novelVideoRatio: '9:16' as string | null,
  selectableImageModels: ['nori::nori-image-fast', 'bopbop::gpt-image-2.5'] as string[],
  selectableVideoModels: ['nori::wan3.0', 'bopbop::seedance2.5'] as string[],
  runtimeKeyOverrides: {} as Record<string, string>,
  createdRuns: [] as Array<Record<string, unknown>>,
  existingRun: null as Record<string, unknown> | null,
  updatedRuns: [] as Array<Record<string, unknown>>,
  updatedNovelProjects: [] as Array<Record<string, unknown>>,
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async () => ({ id: 'ws-1', role: 'admin' })),
      findMany: vi.fn(async () => []),
    },
    novelPromotionProject: {
      findUnique: vi.fn(async () =>
        mocks.novelVideoRatio !== null ? { videoRatio: mocks.novelVideoRatio } : null,
      ),
      updateMany: vi.fn(async (args: { data: Record<string, unknown> }) => {
        mocks.updatedNovelProjects.push(args.data)
        return { count: 1 }
      }),
    },
    workflowSkill: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
    },
    workflowTemplate: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
    },
    batchRun: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const now = new Date()
        const rawItems = ((data.items as { create?: Array<Record<string, unknown>> } | undefined)?.create) || []
        const row = {
          id: `run-${mocks.createdRuns.length + 1}`,
          ...data,
          createdAt: now,
          updatedAt: now,
          items: rawItems.map((item, idx) => ({
            id: `item-${idx + 1}`,
            batchRunId: `run-${mocks.createdRuns.length + 1}`,
            revision: 0,
            executionKey: null,
            ...item,
            errorMessage: null,
            createdAt: now,
            updatedAt: now,
          })),
        }
        mocks.createdRuns.push(row)
        mocks.existingRun = row
        return row
      }),
      findFirst: vi.fn(async () => mocks.existingRun),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const next = {
          ...(mocks.existingRun || {}),
          ...data,
          updatedAt: new Date(),
        }
        mocks.updatedRuns.push(next)
        mocks.existingRun = next
        return next
      }),
    },
    project: {
      findMany: vi.fn(async () => []),
    },
  },
}))

vi.mock('@/lib/payments/entitlements', () => ({
  assertWorkspaceBatchSizeAllowed: vi.fn(async () => undefined),
}))

vi.mock('@/lib/platform-services/config', () => ({
  getPlatformServiceConfigResponse: vi.fn(() => ({ routes: [] })),
}))

vi.mock('@/lib/platform-services/model-selection', () => ({
  listSelectableModelsForViewer: vi.fn((_cfg: unknown, type: 'llm' | 'image' | 'video') => {
    if (type === 'image') {
      return mocks.selectableImageModels.map((modelKey) => ({ modelKey, name: modelKey, available: true }))
    }
    if (type === 'video') {
      return mocks.selectableVideoModels.map((modelKey) => ({ modelKey, name: modelKey, available: true }))
    }
    return [{ modelKey: 'nori::nori-deepseek', name: 'DeepSeek', available: true }]
  }),
  resolveSelectableModelKeyForViewer: vi.fn((_cfg: unknown, modelKey: string) => modelKey),
  resolveModelKeyForViewer: vi.fn((_cfg: unknown, modelKey: string) => ({
    allowed: true,
    modelKey,
    runtimeModelKey: mocks.runtimeKeyOverrides[modelKey] || modelKey,
  })),
}))

import {
  clampImageAspectRatioForCapabilities,
  createBatchRun,
  createInitialBatchRunForProject,
  updateBatchRun,
  updateBatchRunModelConfig,
} from '@/lib/batch-workflow/service'

describe('batch workflow separate image & video aspect ratio contracts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.novelVideoRatio = '9:16'
    mocks.selectableImageModels = ['nori::nori-image-fast', 'bopbop::gpt-image-2.5']
    mocks.selectableVideoModels = ['nori::wan3.0', 'bopbop::seedance2.5', 'bopbop::happywan', 'bopbop::happywan-nv']
    mocks.runtimeKeyOverrides = {}
    mocks.createdRuns = []
    mocks.existingRun = null
    mocks.updatedRuns = []
    mocks.updatedNovelProjects = []
  })

  it('defaults imageAspectRatio to 16:9 and videoAspectRatio to 9:16 cleanly across normalizers', () => {
    expect(DEFAULT_WORKFLOW_MODEL_CONFIG.imageAspectRatio).toBe('16:9')
    expect(DEFAULT_WORKFLOW_MODEL_CONFIG.videoAspectRatio).toBe('9:16')

    expect(normalizeImageAspectRatio(undefined)).toBe('16:9')
    expect(normalizeImageAspectRatio('auto')).toBe('auto')
    expect(normalizeImageAspectRatio('adaptive')).toBe('auto')
    expect(normalizeImageAspectRatio('3:2')).toBe('3:2')
    expect(normalizeImageAspectRatio('2:3')).toBe('2:3')
    expect(normalizeImageAspectRatio('bad-ratio')).toBe('16:9')

    expect(normalizeVideoAspectRatio(undefined)).toBe('9:16')
    expect(normalizeVideoAspectRatio('adaptive')).toBe('adaptive')
    expect(normalizeVideoAspectRatio('3:2')).toBe('9:16')
    expect(normalizeVideoAspectRatio('auto')).toBe('9:16')
    expect(normalizeVideoAspectRatio('16:9')).toBe('16:9')

    expect(isValidImageAspectRatioInput('3:2')).toBe(true)
    expect(isValidImageAspectRatioInput('2:3')).toBe(true)
    expect(isValidImageAspectRatioInput('auto')).toBe(true)
    expect(isValidImageAspectRatioInput('adaptive')).toBe(false)
    expect(isValidVideoAspectRatioInput('adaptive')).toBe(true)
    expect(isValidVideoAspectRatioInput('3:2')).toBe(false)
    expect(isValidVideoAspectRatioInput('auto')).toBe(false)

    const onlyVideoSet = normalizeWorkflowModelConfig({ videoAspectRatio: '9:16' })
    expect(onlyVideoSet.imageAspectRatio).toBe('16:9')
    expect(onlyVideoSet.videoAspectRatio).toBe('9:16')

    const onlyImageSet = normalizeWorkflowModelConfig({ imageAspectRatio: '3:2' })
    expect(onlyImageSet.imageAspectRatio).toBe('3:2')
    expect(onlyImageSet.videoAspectRatio).toBe('9:16')
  })

  it('clamps unsupported model aspect ratios per capabilities without mixing image and video', () => {
    expect(
      clampImageAspectRatioForCapabilities({
        modelKey: 'bopbop::gpt-image-2.5',
        aspectRatio: '3:2',
      }),
    ).toBe('3:2')
    expect(
      clampImageAspectRatioForCapabilities({
        modelKey: 'bopbop::gpt-image-2.5',
        aspectRatio: '21:9',
      }),
    ).toBe('16:9')
    expect(
      clampImageAspectRatioForCapabilities({
        modelKey: 'nori::nori-image-fast',
        aspectRatio: 'adaptive',
      }),
    ).toBe('16:9')
  })

  it('never lets novelPromotionProject.videoRatio overwrite imageAspectRatio when resolving project defaults in createBatchRun', async () => {
    mocks.novelVideoRatio = '9:16'
    const portraitRun = await createBatchRun({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      input: {
        projectId: 'proj-portrait',
        items: [{ input: { pastedScript: '竖屏项目默认测试' } }],
      },
    })
    expect(portraitRun.modelConfig.imageAspectRatio).toBe('16:9')
    expect(portraitRun.modelConfig.videoAspectRatio).toBe('9:16')

    mocks.novelVideoRatio = '16:9'
    const landscapeRun = await createBatchRun({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      input: {
        projectId: 'proj-landscape',
        items: [{ input: { pastedScript: '横屏项目默认测试' } }],
      },
    })
    expect(landscapeRun.modelConfig.imageAspectRatio).toBe('16:9')
    expect(landscapeRun.modelConfig.videoAspectRatio).toBe('16:9')
  })

  it('creates initial batch run with imageAspectRatio 16:9 and videoAspectRatio 9:16 and keeps independent ratios', async () => {
    const defaultRun = await createInitialBatchRunForProject({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      projectId: 'proj-1',
      projectName: '默认比例项目',
      config: {
        pastedScript: '第1集 测试剧本内容',
      },
    })
    expect(defaultRun.modelConfig.imageAspectRatio).toBe('16:9')
    expect(defaultRun.modelConfig.videoAspectRatio).toBe('9:16')
    expect(defaultRun.items?.[0]?.inputPayload.aspectRatio).toBe('9:16')

    const customRun = await createInitialBatchRunForProject({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      projectId: 'proj-2',
      projectName: '自定义比例项目',
      config: {
        pastedScript: '第1集 自定义比例剧本',
        modelConfig: {
          imageModelKey: 'bopbop::gpt-image-2.5',
          imageAspectRatio: '3:2',
          videoAspectRatio: '9:16',
        },
      },
    })
    expect(customRun.modelConfig.imageAspectRatio).toBe('3:2')
    expect(customRun.modelConfig.videoAspectRatio).toBe('9:16')
    expect(customRun.items?.[0]?.inputPayload.aspectRatio).toBe('9:16')
  })

  it('clamps GPT Image 21:9 -> 16:9 and Seedance2.5 adaptive -> 9:16 on createBatchRun, and rejects invalid ratios', async () => {
    const clamped = await createBatchRun({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      input: {
        projectId: 'proj-1',
        title: 'Clamped Run',
        modelConfig: {
          imageModelKey: 'bopbop::gpt-image-2.5',
          imageAspectRatio: '21:9',
          videoModelKey: 'bopbop::seedance2.5',
          videoAspectRatio: 'adaptive',
        },
        items: [{ input: { pastedScript: 'test script' } }],
      },
    })
    expect(clamped.modelConfig.imageAspectRatio).toBe('16:9')
    expect(clamped.modelConfig.videoAspectRatio).toBe('9:16')

    const happywanRun = await createBatchRun({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      input: {
        projectId: 'proj-1',
        title: 'HappyWan 45s Run',
        modelConfig: {
          videoModelKey: 'bopbop::happywan',
          videoAspectRatio: 'adaptive',
          videoDurationSeconds: 45,
          videoInputMode: 'firstlastframe',
          videoGenerateAudio: true,
        },
        items: [{ input: { pastedScript: 'happywan 45s script' } }],
      },
    })
    expect(happywanRun.modelConfig.videoAspectRatio).toBe('9:16')
    expect(happywanRun.modelConfig.videoDurationSeconds).toBe(45)
    expect(happywanRun.modelConfig.videoInputMode).toBe('text')
    expect(happywanRun.modelConfig.videoGenerateAudio).toBe(false)

    const seedanceClampedDuration = await createBatchRun({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      input: {
        projectId: 'proj-1',
        title: 'Seedance 2.5 Clamped Duration',
        modelConfig: {
          videoModelKey: 'bopbop::seedance2.5',
          videoDurationSeconds: 45,
        },
        items: [{ input: { pastedScript: 'seedance 2.5 clamped' } }],
      },
    })
    expect(seedanceClampedDuration.modelConfig.videoDurationSeconds).toBe(30)

    await expect(
      createBatchRun({
        workspaceOwnerId: 'ws-1',
        actorId: 'ws-1',
        input: {
          projectId: 'proj-1',
          modelConfig: {
            imageAspectRatio: 'adaptive' as unknown as '16:9',
          },
          items: [{ input: { pastedScript: 'bad image ratio' } }],
        },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' })

    await expect(
      createBatchRun({
        workspaceOwnerId: 'ws-1',
        actorId: 'ws-1',
        input: {
          projectId: 'proj-1',
          modelConfig: {
            videoAspectRatio: '3:2' as unknown as '9:16',
          },
          items: [{ input: { pastedScript: 'bad video ratio' } }],
        },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
  })

  it('updates imageAspectRatio and videoAspectRatio independently on updateBatchRunModelConfig & updateBatchRun', async () => {
    await createBatchRun({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      input: {
        projectId: 'proj-1',
        modelConfig: {
          imageAspectRatio: '3:4',
          videoAspectRatio: '9:16',
        },
        items: [{ input: { pastedScript: 'seed' } }],
      },
    })

    const afterVideoChange = await updateBatchRunModelConfig({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      runId: 'run-1',
      modelConfig: {
        videoAspectRatio: '16:9',
      },
    })
    expect(afterVideoChange.modelConfig.imageAspectRatio).toBe('3:4')
    expect(afterVideoChange.modelConfig.videoAspectRatio).toBe('16:9')
    expect(mocks.updatedNovelProjects.at(-1)).toMatchObject({ videoRatio: '16:9' })

    const afterImageChange = await updateBatchRun({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      runId: 'run-1',
      input: {
        modelConfig: {
          imageModelKey: 'bopbop::gpt-image-2.5',
          imageAspectRatio: '21:9',
        },
      },
    })
    expect(afterImageChange.modelConfig.imageAspectRatio).toBe('16:9')
    expect(afterImageChange.modelConfig.videoAspectRatio).toBe('16:9')

    await expect(
      updateBatchRun({
        workspaceOwnerId: 'ws-1',
        actorId: 'ws-1',
        runId: 'run-1',
        input: {
          modelConfig: {
            videoAspectRatio: 'auto' as unknown as '9:16',
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
  })
})
