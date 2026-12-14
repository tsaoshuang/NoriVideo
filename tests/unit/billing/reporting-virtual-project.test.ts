import { beforeEach, describe, expect, it, vi } from 'vitest'

const prismaMock = vi.hoisted(() => ({
  usageCost: {
    findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []),
    create: vi.fn(async () => ({})),
    count: undefined as undefined | ((args: unknown) => Promise<number>),
  },
  balanceTransaction: {
    findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []),
    create: vi.fn(async () => ({})),
    aggregate: vi.fn(async () => ({ _sum: { amount: 0 } })),
  },
  userBalance: {
    upsert: vi.fn(async ({ where }: { where: { userId: string } }) => ({
      id: `bal-${where.userId}`,
      userId: where.userId,
      balance: 100,
      frozenAmount: 0,
      totalSpent: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
  },
  user: {
    findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []),
  },
  project: {
    findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []),
    findUnique: vi.fn(async () => null),
  },
  serviceUsageRecord: {
    findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []),
  },
  task: {
    findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []),
  },
  frameosToolboxAsset: {
    findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []),
  },
  novelPromotionEpisode: {
    findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []),
  },
}))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/model-pricing/catalog', () => ({ listBuiltinPricingCatalog: () => [] }))
vi.mock('@/lib/model-pricing/version', () => ({ BUILTIN_PRICING_VERSION: 'test' }))

import { recordUsageCostOnly, getUserCostSummary, getUserCostDetails } from '@/lib/billing/reporting'
import { consumeTransactionWhere, transactionWhere, type RecordScope } from '@/lib/billing/actor-scope'
import { buildServiceRecordsOverview } from '@/lib/workspace/service-records'

describe('virtual project billing reporting and retail service-records reconciliation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.usageCost.count = undefined
    prismaMock.usageCost.findMany.mockResolvedValue([])
    prismaMock.balanceTransaction.findMany.mockResolvedValue([])
    prismaMock.serviceUsageRecord.findMany.mockResolvedValue([])
    prismaMock.project.findMany.mockResolvedValue([])
    prismaMock.user.findMany.mockResolvedValue([
      { id: 'owner-1', name: '管理账号', role: 'admin', roleLabel: '管理账号' },
      { id: 'child-1', name: '分镜师', role: 'writer', roleLabel: '分镜师' },
    ])
  })

  it('recordUsageCostOnly skips UsageCost FK write for virtual projects and preserves virtualProjectId + actual tokens in billingMeta', async () => {
    await recordUsageCostOnly(prismaMock as never, {
      projectId: 'video-repaint',
      userId: 'child-1',
      action: 'video_repaint_understand',
      apiType: 'text',
      model: 'nori::nori-gpt',
      quantity: 2000,
      unit: 'token',
      cost: 0.88,
      balanceAfter: 99.12,
      freezeId: 'freeze-vr-1',
      metadata: {
        taskId: 'task-vr-1',
        inputTokens: 4000,
        outputTokens: 6000,
        actualInputTokens: 1500,
        actualOutputTokens: 500,
        upstreamCost: 0.3,
      },
    })

    expect(prismaMock.usageCost.create).not.toHaveBeenCalled()
    expect(prismaMock.balanceTransaction.create).toHaveBeenCalledTimes(1)
    const txData = (prismaMock.balanceTransaction.create.mock.calls[0] as Array<{ data: Record<string, unknown> }>)[0].data
    expect(txData.projectId).toBeNull()
    expect(txData.amount).toBe(-0.88)
    const billingMeta = JSON.parse(String(txData.billingMeta)) as Record<string, unknown>
    expect(billingMeta).toMatchObject({
      virtualProjectId: 'video-repaint',
      taskId: 'task-vr-1',
      apiType: 'text',
      modelKey: 'nori::nori-gpt',
      inputTokens: 1500,
      outputTokens: 500,
      upstreamCost: 0.3,
    })
  })

  it('includes virtual-project retail BalanceTransactions in getUserCostSummary and getUserCostDetails while stripping internal metadata', async () => {
    const tReal = new Date('2026-12-11T01:00:00.000Z')
    const tVirtual = new Date('2026-12-11T02:00:00.000Z')

    prismaMock.usageCost.findMany.mockResolvedValue([
      {
        id: 'uc-real-1',
        projectId: 'proj-real',
        userId: 'owner-1',
        apiType: 'image',
        model: 'nori::nori-image',
        action: 'image_panel',
        quantity: 1,
        unit: 'image',
        cost: 0.5,
        metadata: null,
        createdAt: tReal,
      },
    ])
    prismaMock.balanceTransaction.findMany.mockResolvedValue([
      {
        id: 'tx-virtual-1',
        userId: 'owner-1',
        type: 'consume',
        amount: -0.88,
        description: 'video_repaint_understand - nori::nori-gpt (Asset Hub)',
        projectId: null,
        taskType: 'video_repaint_understand',
        billingMeta: JSON.stringify({
          virtualProjectId: 'video-repaint',
          apiType: 'text',
          modelKey: 'nori::nori-gpt',
          quantity: 2000,
          unit: 'token',
          upstreamCost: 0.3,
        }),
        createdAt: tVirtual,
      },
      // Internal agent row must remain excluded
      {
        id: 'tx-internal-agent',
        userId: 'owner-1',
        type: 'consume',
        amount: -99,
        description: 'super_agent_execute',
        projectId: null,
        taskType: 'super_agent_execute',
        billingMeta: JSON.stringify({ action: 'NORI_AGENT_BACKGROUND' }),
        createdAt: tVirtual,
      },
    ])

    const summary = await getUserCostSummary('owner-1')
    expect(summary.total).toBeCloseTo(1.38)
    expect(summary.byProject).toEqual(
      expect.arrayContaining([
        { projectId: 'proj-real', _sum: { cost: 0.5 }, _count: 1 },
        { projectId: 'video-repaint', _sum: { cost: 0.88 }, _count: 1 },
      ]),
    )

    const details = await getUserCostDetails('owner-1', 1, 10, undefined, undefined, { isInternalViewer: false })
    expect(details.total).toBe(2)
    expect(details.records[0]).toMatchObject({
      id: 'tx-tx-virtual-1',
      projectId: 'video-repaint',
      cost: 0.88,
    })
    expect(String(details.records[0].metadata)).not.toContain('upstreamCost')
  })

  it('pairs virtual-project ServiceUsageRecord rows with retail BalanceTransaction instead of wholesale calculateUsageCost', async () => {
    const tCall = new Date('2026-12-11T03:00:00.000Z')

    prismaMock.balanceTransaction.findMany.mockResolvedValue([
      {
        id: 'tx-vr-child',
        userId: 'child-1',
        type: 'consume',
        amount: -1.48, // retail amount charged
        balanceAfter: 8.52,
        description: 'video_repaint_understand - nori::nori-gpt (Asset Hub)',
        relatedId: null,
        freezeId: 'freeze-1',
        operatorId: null,
        externalOrderId: null,
        idempotencyKey: null,
        projectId: null,
        episodeId: null,
        taskType: 'video_repaint_understand',
        billingMeta: JSON.stringify({
          virtualProjectId: 'video-repaint',
          apiType: 'text',
          modelKey: 'nori::nori-gpt',
          runtimeModelKey: 'openlux::claude-sonnet-5',
          displayName: 'Nori GPT',
          quantity: 1200,
          unit: 'token',
          inputTokens: 900,
          outputTokens: 300,
          upstreamCost: 0.4,
        }),
        createdAt: tCall,
      },
    ])

    prismaMock.serviceUsageRecord.findMany.mockResolvedValue([
      {
        id: 801,
        userId: 'child-1',
        projectId: 'video-repaint',
        modelKey: 'openlux::claude-sonnet-5',
        serviceType: 'video-repaint',
        operation: 'video-repaint-understand',
        status: 'success',
        inputTokens: 900,
        outputTokens: 300,
        units: 1,
        metadata: null,
        createdAt: new Date(tCall.getTime() + 500),
      },
    ])

    const overview = await buildServiceRecordsOverview('owner-1')

    expect(overview.report.records).toHaveLength(1)
    expect(overview.report.records[0]).toMatchObject({
      id: '801',
      accountId: 'child-1',
      projectId: null,
      projectName: '视频转绘',
      modelKey: 'nori::nori-gpt',
      cost: 1.48,
      points: 148,
      inputTokens: 900,
      outputTokens: 300,
    })
    expect(overview.usageSummary).toMatchObject({
      source: 'billing',
      totalCost: 1.48,
    })
    expect(overview.balance.totalSpent).toBe(1.48)
  })

  it('keeps transactionWhere(team) scoped to owner wallet while consumeTransactionWhere(team) spans team accounts', () => {
    const teamScope: RecordScope = {
      kind: 'team',
      ownerId: 'owner-1',
      accountIds: ['owner-1', 'child-1'],
    }
    expect(transactionWhere(teamScope)).toEqual({ userId: 'owner-1' })
    expect(consumeTransactionWhere(teamScope)).toEqual({ userId: { in: ['owner-1', 'child-1'] }, type: 'consume' })
  })
})
