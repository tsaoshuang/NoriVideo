import { beforeEach, describe, expect, it, vi } from 'vitest'

const now = new Date('2026-07-24T08:00:00.000Z')
type MockServiceUsageRow = {
  id: number
  userId: string
  projectId: string | null
  modelKey: string
  serviceType: string
  operation: string
  status: string
  inputTokens: number
  outputTokens: number
  units: number
  metadata?: Record<string, unknown> | null
  createdAt: Date
}
const usageRows = [
  {
    id: 'cost-owner', userId: 'owner', projectId: 'project-1', apiType: 'text', model: 'nori::nori-gpt',
    action: 'story_to_script_run', quantity: 30, unit: 'token', cost: 1,
    metadata: JSON.stringify({ inputTokens: 20, outputTokens: 10 }), createdAt: now,
  },
  {
    id: 'cost-child', userId: 'owner', projectId: 'project-1', apiType: 'text', model: 'nori::nori-gpt',
    action: 'script_to_storyboard_run', quantity: 70, unit: 'token', cost: 2,
    metadata: JSON.stringify({ inputTokens: 40, outputTokens: 30, quotaUserId: 'child' }), createdAt: now,
  },
]

const transactionsRows: Array<Record<string, unknown>> = []
const prismaMock = vi.hoisted(() => {
  const initialServiceUsageRows: MockServiceUsageRow[] = [
    { id: 1, userId: 'owner', projectId: 'project-1', modelKey: 'nori::nori-gpt', serviceType: 'text', operation: 'story_to_script_run', status: 'success', inputTokens: 20, outputTokens: 10, units: 30, createdAt: new Date('2026-07-24T08:00:00.000Z') },
    { id: 2, userId: 'child', projectId: 'project-1', modelKey: 'nori::nori-gpt', serviceType: 'text', operation: 'script_to_storyboard_run', status: 'success', inputTokens: 40, outputTokens: 30, units: 70, createdAt: new Date('2026-07-24T08:00:00.000Z') },
  ]
  return {
  task: { findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []) },
  frameosToolboxAsset: { findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []) },
  user: { findMany: vi.fn(async (args: { where?: { id?: string } }) => args.where?.id === 'child'
    ? [{ id: 'child', name: '分镜师', role: 'storyboard_artist', roleLabel: '分镜师' }]
    : [
    { id: 'owner', name: '蓝喵', role: 'manager', roleLabel: '管理账号' },
    { id: 'child', name: '分镜师', role: 'storyboard_artist', roleLabel: '分镜师' },
  ]) },
  project: { findMany: vi.fn(async (args: { select?: { work?: unknown } }) => args.select?.work
    ? [{ id: 'project-1', name: '海外短剧', workId: 'work-1', work: { id: 'work-1', name: '短剧作品' } }]
    : [{ id: 'project-1', name: '海外短剧' }]) },
  serviceUsageRecordRows: initialServiceUsageRows,
  serviceUsageRecord: { findMany: vi.fn(async () => initialServiceUsageRows) },
  usageCost: { findMany: vi.fn(async (args: { where?: { OR?: Array<{ userId?: string; metadata?: { contains?: string } }>; AND?: Array<unknown>; userId?: string | { in?: string[] } } }) => {
    if (args.where?.OR) {
      const direct = args.where.OR.find((clause) => clause.userId && !clause.metadata)?.userId
      const managerTag = args.where.OR.find((clause) => clause.metadata)?.metadata?.contains
      return usageRows.filter((row) => row.userId === direct || (row.userId === 'owner' && row.metadata.includes(managerTag || '')))
    }
    if (args.where?.AND) {
      const scope = args.where.AND[0] as { OR?: Array<{ userId?: string; metadata?: { contains?: string } }> }
      const direct = scope.OR?.find((clause) => clause.userId && !clause.metadata)?.userId
      const managerTag = scope.OR?.find((clause) => clause.metadata)?.metadata?.contains
      return usageRows.filter((row) => row.userId === direct || (row.userId === 'owner' && row.metadata.includes(managerTag || '')))
    }
    return typeof args.where?.userId === 'string' ? usageRows.filter((row) => row.userId === args.where?.userId) : usageRows
  }) },
  balanceTransaction: {
    findMany: vi.fn(async (args: { where?: { OR?: Array<{ userId?: string; billingMeta?: { contains?: string }; description?: { contains?: string } }> } }) => {
      if (!args.where?.OR) return []
      const direct = args.where.OR.find((clause) => clause.userId && !clause.billingMeta && !clause.description)?.userId
      const tag = args.where.OR.find((clause) => clause.billingMeta)?.billingMeta?.contains
      const counterpartTag = args.where.OR.find((clause) => clause.description)?.description?.contains
      return transactionsRows.filter((row) => row.userId === direct || (row.userId === 'owner' && (String(row.billingMeta).includes(tag || '') || String(row.description).includes(counterpartTag || ''))))
    }),
    aggregate: vi.fn(async () => ({ _sum: { amount: -2.1 } })),
  },
  novelPromotionEpisode: { findMany: vi.fn(async () => []) },
  }
})

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/billing', () => ({ getBalance: vi.fn(async () => ({ balance: 100, frozenAmount: 0, totalSpent: 0 })) }))
vi.mock('@/lib/billing/reporting', () => ({
  getVisibleUserTotalSpent: vi.fn(async () => 3),
  stripInternalBillingMetadata: (meta: unknown) => meta,
}))
vi.mock('@/lib/model-pricing/catalog', () => ({ listBuiltinPricingCatalog: () => [] }))
vi.mock('@/lib/model-pricing/version', () => ({ BUILTIN_PRICING_VERSION: 'test' }))

import { buildServiceRecordsOverview } from '@/lib/workspace/service-records'

describe('filterable team service report', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    transactionsRows.length = 0
    prismaMock.task.findMany.mockResolvedValue([])
    prismaMock.frameosToolboxAsset.findMany.mockResolvedValue([])
  })

  it('uses each management and child account exact billing bucket', async () => {
    const report = (await buildServiceRecordsOverview('owner')).report

    expect(report.options.accounts).toEqual([
      { id: 'owner', name: '蓝喵', role: '管理账号' },
      { id: 'child', name: '分镜师', role: '分镜师' },
    ])
    expect(prismaMock.serviceUsageRecord.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: { in: ['owner', 'child'] }, createdAt: { gte: expect.any(Date) } },
    }))
    expect(report.records).toHaveLength(2)
    expect(report.records.find((row) => row.accountId === 'owner')).toMatchObject({
      inputTokens: 20,
      outputTokens: 10,
      cost: 1,
      points: 100,
    })
    expect(report.records.find((row) => row.accountId === 'child')).toMatchObject({
      inputTokens: 40,
      outputTokens: 30,
      cost: 2,
      points: 200,
    })
  })

  it('shows a member only their own usage and manager-paid history', async () => {
    transactionsRows.push(
      {
        id: 'tx-manager-paid', userId: 'owner', type: 'consume', amount: -0.1, balanceAfter: 99.9,
        description: 'image_generation - test', relatedId: 'freeze-old', freezeId: 'freeze-old',
        operatorId: null, externalOrderId: null, idempotencyKey: null, projectId: 'project-1',
        episodeId: null, taskType: 'image_generation',
        billingMeta: JSON.stringify({ quotaUserId: 'child' }), createdAt: now,
      },
      {
        id: 'tx-other', userId: 'other', type: 'consume', amount: -0.2, balanceAfter: 50,
        description: null, relatedId: null, freezeId: null, operatorId: null,
        externalOrderId: null, idempotencyKey: null, projectId: null, episodeId: null,
        taskType: null, billingMeta: null, createdAt: now,
      },
    )
    prismaMock.serviceUsageRecord.findMany.mockResolvedValue([prismaMock.serviceUsageRecordRows[1]])
    const overview = await buildServiceRecordsOverview('owner', { actorId: 'child' })

    expect(prismaMock.usageCost.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { OR: [
        { userId: 'child' },
        { userId: 'owner', metadata: { contains: '"quotaUserId":"child"' } },
      ] },
    }))
    expect(prismaMock.balanceTransaction.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { OR: [
        { userId: 'child' },
        { userId: 'owner', type: 'consume', billingMeta: { contains: '"quotaUserId":"child"' } },
      ] },
    }))
    expect(prismaMock.balanceTransaction.aggregate).toHaveBeenCalledWith({
      where: { AND: [expect.objectContaining({ OR: expect.any(Array) }), { type: 'consume' }] },
      _sum: { amount: true },
    })
    expect(prismaMock.serviceUsageRecord.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: 'child', createdAt: { gte: expect.any(Date) } },
    }))
    expect(overview.report.options.accounts).toEqual([{ id: 'child', name: '分镜师', role: '分镜师' }])
    expect(overview.report.records.map((row) => row.id)).toEqual(['2'])
    expect(overview.report.records[0]).toMatchObject({ accountId: 'child', accountName: '分镜师' })
    expect(overview.transactions).toEqual([expect.objectContaining({
      id: 'tx-manager-paid', paidBy: 'manager', balanceAfter: null,
    })])
    expect(overview.balance.totalSpent).toBe(2.1)
  })

  it('reconciles routed video models and null-project image telemetry without duplicates, wholesale leak, or toolbox mislabeling', async () => {
    const t16Cost = new Date('2026-12-04T15:32:15.263Z')
    const t16Raw = new Date('2026-12-04T15:32:15.272Z')
    const t21Cost = new Date('2026-12-04T14:59:37.622Z')
    const t21Raw = new Date('2026-12-04T14:59:37.636Z')
    const tToolboxCost = new Date('2026-12-04T14:20:00.000Z')
    const tImgRaw = new Date('2026-12-04T14:53:52.829Z')
    const tImgCost = new Date('2026-12-04T14:54:11.335Z')

    prismaMock.usageCost.findMany.mockResolvedValue([
      {
        id: 'uc-wf-16', userId: 'owner', projectId: 'project-1', apiType: 'video', model: 'nori::wan3.0',
        action: 'toolbox_video', quantity: 1, unit: 'video', cost: 3.05472,
        metadata: JSON.stringify({
          duration: 16,
          taskId: 'task-wf-16',
          upstreamCost: 2.064,
          __pricingSnapshot: {
            businessModelKey: 'nori::wan3.0',
            runtimeModelKey: 'topenrouter::wan3.0-video',
            displayName: 'Wan 3.0',
            retailMultiplier: 1.48,
          },
        }),
        createdAt: t16Cost,
      },
      {
        id: 'uc-wf-21', userId: 'owner', projectId: 'project-1', apiType: 'video', model: 'nori::wan3.0',
        action: 'toolbox_video', quantity: 1, unit: 'video', cost: 3.98223,
        metadata: JSON.stringify({
          duration: 21,
          taskId: 'task-wf-21',
          upstreamCost: 2.709,
          __pricingSnapshot: {
            businessModelKey: 'nori::wan3.0',
            runtimeModelKey: 'topenrouter::wan3.0-video',
            displayName: 'Wan 3.0',
            retailMultiplier: 1.47,
          },
        }),
        createdAt: t21Cost,
      },
      {
        id: 'uc-real-toolbox', userId: 'owner', projectId: 'project-1', apiType: 'video', model: 'nori::wan3.0',
        action: 'toolbox_video', quantity: 1, unit: 'video', cost: 1.5,
        metadata: JSON.stringify({
          duration: 8,
          taskId: 'task-real-toolbox',
          __pricingSnapshot: {
            businessModelKey: 'nori::wan3.0',
            runtimeModelKey: 'topenrouter::wan3.0-video',
            displayName: 'Wan 3.0',
          },
        }),
        createdAt: tToolboxCost,
      },
      {
        id: 'uc-wf-img', userId: 'owner', projectId: 'project-1', apiType: 'image', model: 'nori::nori-image-fast',
        action: 'toolbox_image', quantity: 1, unit: 'image', cost: 0.03,
        metadata: JSON.stringify({
          taskId: 'task-wf-img',
          __pricingSnapshot: {
            businessModelKey: 'nori::nori-image-fast',
            runtimeModelKey: 'openlux::gpt-image-2.5-flare',
            displayName: 'GPT Image 2.5 Fast',
          },
        }),
        createdAt: tImgCost,
      },
    ])

    prismaMock.serviceUsageRecord.findMany.mockResolvedValue([
      {
        id: 4657, userId: 'owner', projectId: 'project-1', modelKey: 'topenrouter::wan3.0-video',
        serviceType: 'video', operation: 'toolbox_video:no-video-input', status: 'success',
        inputTokens: 0, outputTokens: 0, units: 16,
        metadata: {
          duration: 16,
          __pricingSnapshot: {
            businessModelKey: 'nori::wan3.0',
            runtimeModelKey: 'topenrouter::wan3.0-video',
            displayName: 'Wan 3.0',
          },
        },
        createdAt: t16Raw,
      },
      {
        id: 4656, userId: 'owner', projectId: 'project-1', modelKey: 'topenrouter::wan3.0-video',
        serviceType: 'video', operation: 'toolbox_video:no-video-input', status: 'success',
        inputTokens: 0, outputTokens: 0, units: 21,
        metadata: {
          duration: 21,
          __pricingSnapshot: {
            businessModelKey: 'nori::wan3.0',
            runtimeModelKey: 'topenrouter::wan3.0-video',
            displayName: 'Wan 3.0',
          },
        },
        createdAt: t21Raw,
      },
      {
        id: 4649, userId: 'owner', projectId: null, modelKey: 'nori::nori-image-fast',
        serviceType: 'image', operation: 'generate-image', status: 'success',
        inputTokens: 0, outputTokens: 0, units: 1,
        metadata: { resolution: '1024x1536' },
        createdAt: tImgRaw,
      },
      {
        id: 4648, userId: 'owner', projectId: 'project-1', modelKey: 'tos',
        serviceType: 'storage', operation: 'upload', status: 'success',
        inputTokens: 0, outputTokens: 0, units: 1,
        metadata: null,
        createdAt: tImgRaw,
      },
    ])

    prismaMock.task.findMany.mockImplementation(async (args: unknown) => {
      const where = (args as { where?: { id?: { in?: string[] } } })?.where
      if (where?.id?.in) {
        return [
          { id: 'task-wf-16', targetType: 'FrameosToolboxAsset', targetId: 'asset-wf-16' },
          { id: 'task-wf-21', targetType: 'FrameosToolboxAsset', targetId: 'asset-wf-21' },
          { id: 'task-real-toolbox', targetType: 'FrameosToolboxAsset', targetId: 'asset-real-toolbox' },
          { id: 'task-wf-img', targetType: 'FrameosToolboxAsset', targetId: 'asset-wf-img' },
        ]
      }
      return []
    })

    prismaMock.frameosToolboxAsset.findMany.mockResolvedValue([
      { id: 'asset-wf-16', params: { batchRunId: 'run-1', batchItemId: 'item-1', shotId: 'shot-1' } },
      { id: 'asset-wf-21', params: { batchRunId: 'run-1', batchItemId: 'item-1', shotId: 'shot-2' } },
      { id: 'asset-real-toolbox', params: { title: 'standalone toolbox clip' } },
      { id: 'asset-wf-img', params: { batchRunId: 'run-1', batchItemId: 'item-1', workflowAssetId: 'a-1' } },
    ])

    const report = (await buildServiceRecordsOverview('owner')).report

    expect(report.records).toHaveLength(4)
    expect(report.records[0]).toMatchObject({
      id: '4657',
      operation: 'workflow_video',
      modelKey: 'nori::wan3.0',
      modelName: 'Wan 3.0',
      units: 16,
      cost: 3.05472,
      points: 305.472,
    })
    expect(report.records[1]).toMatchObject({
      id: '4656',
      operation: 'workflow_video',
      modelKey: 'nori::wan3.0',
      modelName: 'Wan 3.0',
      units: 21,
      cost: 3.98223,
      points: 398.223,
    })
    expect(report.records[2]).toMatchObject({
      id: '4649',
      projectId: 'project-1',
      projectName: '海外短剧',
      operation: 'workflow_image',
      modelKey: 'nori::nori-image-fast',
      modelName: 'GPT Image 2.5 Fast',
      units: 1,
      cost: 0.03,
      points: 3,
    })
    expect(report.records[3]).toMatchObject({
      id: 'billing-uc-real-toolbox',
      operation: 'toolbox_video',
      modelKey: 'nori::wan3.0',
      modelName: 'Wan 3.0',
      units: 8,
      cost: 1.5,
      points: 150,
    })
  })
})
