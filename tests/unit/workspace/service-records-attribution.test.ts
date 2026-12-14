import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const createdUsageRecords = vi.hoisted(() => [] as Array<Record<string, unknown>>)
const logWarnMock = vi.hoisted(() => vi.fn())
const resolveModelSelectionMock = vi.hoisted(() => vi.fn())
const generateOpenLuxImageMock = vi.hoisted(() => vi.fn(async () => ({
  success: true,
  imageUrl: 'https://cdn.example.com/sub-img.png',
  requestId: 'req-img-1',
})))
const runOpenAICompatChatCompletionMock = vi.hoisted(() => vi.fn(async () => ({
  id: 'chat-1',
  choices: [{ message: { role: 'assistant', content: '{"ok":true}' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 120, completion_tokens: 45 },
})))
const getProviderConfigMock = vi.hoisted(() => vi.fn(async () => ({
  id: 'openlux',
  name: 'OpenLux',
  apiKey: 'test-key',
})))

const authState = vi.hoisted(() => ({
  session: {
    user: {
      id: 'owner-1',
      actorId: 'owner-1',
      workspaceOwnerId: 'owner-1',
      role: 'admin',
    },
  } as {
    user: {
      id: string
      actorId?: string
      workspaceOwnerId?: string
      role?: string
    }
  },
}))

const prismaMock = vi.hoisted(() => ({
  serviceUsageRecord: {
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      createdUsageRecords.push(data)
      return { id: BigInt(createdUsageRecords.length), ...data }
    }),
    findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []),
  },
  usageCost: {
    findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []),
  },
  balanceTransaction: {
    findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []),
    groupBy: vi.fn(async () => []),
    aggregate: vi.fn(async () => ({ _sum: { amount: 0 } })),
    count: undefined as undefined | ((args: unknown) => Promise<number>),
  },
  userBalance: {
    upsert: vi.fn(async ({ where }: { where: { userId: string } }) => ({
      id: `bal-${where.userId}`,
      userId: where.userId,
      balance: 50,
      frozenAmount: 0,
      totalSpent: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
  },
  user: {
    findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []),
    findUnique: vi.fn<(...args: unknown[]) => Promise<Record<string, unknown>>>(async () => ({
      role: 'admin',
      workspaceOwnerId: null,
      pointMode: 'unlimited',
    })),
  },
  balanceFreeze: {
    groupBy: vi.fn(async () => []),
    findMany: vi.fn(async () => []),
  },
  project: {
    findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []),
  },
  novelPromotionEpisode: {
    findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []),
  },
  task: {
    findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []),
  },
  frameosToolboxAsset: {
    findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []),
  },
}))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/logging/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/logging/core')>()
  return {
    ...actual,
    logWarn: logWarnMock,
  }
})
vi.mock('@/lib/api-auth', () => ({
  requireUserAuth: vi.fn(async () => ({ session: authState.session })),
  isErrorResponse: (value: unknown) => value instanceof NextResponse,
}))
vi.mock('@/lib/api-config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api-config')>()
  return {
    ...actual,
    resolveModelSelection: resolveModelSelectionMock,
    getProviderConfig: getProviderConfigMock,
  }
})
vi.mock('@/lib/providers/openlux', () => ({
  generateOpenLuxImage: generateOpenLuxImageMock,
}))
vi.mock('@/lib/model-gateway', () => ({
  runOpenAICompatChatCompletion: runOpenAICompatChatCompletionMock,
  runOpenAICompatChatCompletionStream: vi.fn(),
}))
vi.mock('@/lib/nori-model-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/nori-model-catalog')>()
  return {
    ...actual,
    resolveRuntimeModelKey: vi.fn((modelKey: string, viewer?: { actorId?: string | null } | null) => {
      if (modelKey === 'nori::nori-image-fast') {
        return viewer?.actorId === 'child-override'
          ? 'bopbop::gpt-image-2.5'
          : 'openlux::gpt-image-2.5-flare'
      }
      return actual.resolveRuntimeModelKey(modelKey, viewer)
    }),
  }
})
vi.mock('@/lib/billing/runtime-usage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/billing/runtime-usage')>()
  return {
    ...actual,
    recordTextUsage: vi.fn(),
  }
})

import { setAccountActorContext, withAccountPermissionContext, withTaskQuotaContext } from '@/lib/account/request-context'
import { recordServiceUsage } from '@/lib/platform-services/usage'
import { chatCompletion } from '@/lib/llm/chat-completion'
import { chatCompletionWithVision } from '@/lib/llm/vision'
import { generateImage } from '@/lib/generator-api'
import { buildServiceRecordsOverview } from '@/lib/workspace/service-records'
import { GET as getTransactions } from '@/app/api/user/transactions/route'
import { GET as getBalance } from '@/app/api/user/balance/route'

describe('service records multi-tenant attribution, CST bucketing, and ledger scoping', () => {
  const originalTestUsageEnv = process.env.NORI_TEST_SERVICE_USAGE

  beforeEach(() => {
    vi.clearAllMocks()
    createdUsageRecords.length = 0
    prismaMock.balanceTransaction.count = undefined
    process.env.NORI_TEST_SERVICE_USAGE = 'true'
    authState.session = {
      user: {
        id: 'owner-1',
        actorId: 'owner-1',
        workspaceOwnerId: 'owner-1',
        role: 'admin',
      },
    }
    prismaMock.user.findMany.mockResolvedValue([
      { id: 'owner-1', name: '团队主号', role: 'admin', roleLabel: '管理账号' },
      { id: 'child-1', name: '子账号A', role: 'writer', roleLabel: '编剧' },
    ])
    prismaMock.user.findUnique.mockResolvedValue({
      role: 'admin',
      workspaceOwnerId: null,
      pointMode: 'unlimited',
    })
    prismaMock.project.findMany.mockResolvedValue([
      { id: 'proj-1', name: '测试作品', workId: 'work-1', work: { id: 'work-1', name: '系列A' } },
    ])
    prismaMock.usageCost.findMany.mockResolvedValue([])
    prismaMock.serviceUsageRecord.findMany.mockResolvedValue([])
    prismaMock.balanceTransaction.findMany.mockResolvedValue([])
    prismaMock.task.findMany.mockResolvedValue([])
  })

  afterEach(() => {
    if (originalTestUsageEnv === undefined) delete process.env.NORI_TEST_SERVICE_USAGE
    else process.env.NORI_TEST_SERVICE_USAGE = originalTestUsageEnv
  })

  it('attributes subaccount LLM and image ServiceUsageRecord rows to actorId even when caller passes workspaceOwnerId', async () => {
    resolveModelSelectionMock
      .mockResolvedValueOnce({
        provider: 'openlux',
        modelId: 'claude-sonnet-5',
        modelKey: 'openlux::claude-sonnet-5',
        mediaType: 'llm',
        llmProtocol: 'chat-completions',
      })
      .mockResolvedValueOnce({
        provider: 'openlux',
        modelId: 'claude-sonnet-5',
        modelKey: 'openlux::claude-sonnet-5',
        mediaType: 'llm',
        llmProtocol: 'chat-completions',
      })
      .mockResolvedValueOnce({
        provider: 'openlux',
        modelId: 'gpt-image-2.5-flare',
        modelKey: 'openlux::gpt-image-2.5-flare',
        mediaType: 'image',
      })

    await withAccountPermissionContext([], async () => {
      setAccountActorContext('child-1', 'owner-1')

      // Direct caller passes session.user.id (workspaceOwnerId)
      await recordServiceUsage({
        provider: 'openlux',
        modelKey: 'openlux::claude-sonnet-5',
        serviceType: 'llm',
        operation: 'assistant:tutorial',
        userId: 'owner-1',
        inputTokens: 50,
        outputTokens: 25,
      })

      await chatCompletion(
        'owner-1',
        'nori::nori-gpt',
        [{ role: 'user', content: 'hello' }],
        { projectId: 'proj-1', action: 'story_to_script_run' },
      )

      await chatCompletionWithVision(
        'owner-1',
        'nori::nori-gpt',
        'describe image',
        ['https://cdn.example.com/a.png'],
        { projectId: 'proj-1', action: 'vision_check' },
      )

      await generateImage('owner-1', 'nori::nori-image-fast', 'draw hero', {
        usageOperation: 'workflow_image',
        usageTaskId: 'task-img-1',
      })
    })

    // Also verify task worker quota context without ALS permission context
    await withTaskQuotaContext('owner-1', { meta: { quotaUserId: 'child-1' } }, async () => {
      await recordServiceUsage({
        provider: 'openlux',
        modelKey: 'openlux::gpt-image-2.5-flare',
        serviceType: 'image',
        operation: 'generate-image',
        userId: 'owner-1',
      })
    })

    await vi.waitFor(() => {
      expect(createdUsageRecords).toHaveLength(5)
    })

    for (const row of createdUsageRecords) {
      expect(row.userId).toBe('child-1')
    }

    // Image call must log resolved runtime provider modelKey (not nori::*) and preserve businessModelKey in metadata
    const imgRecord = createdUsageRecords[3]
    expect(imgRecord.provider).toBe('openlux')
    expect(imgRecord.modelKey).toBe('openlux::gpt-image-2.5-flare')
    expect(imgRecord.metadata).toMatchObject({
      taskId: 'task-img-1',
      businessModelKey: 'nori::nori-image-fast',
    })
  })

  it('passes viewer context to resolveRuntimeModelKey in generateImage when resolveModelSelection fails', async () => {
    resolveModelSelectionMock.mockRejectedValueOnce(new Error('MODEL_ROUTE_ERR'))
    await withAccountPermissionContext([], async () => {
      setAccountActorContext('child-override', 'owner-1')
      await expect(generateImage('owner-1', 'nori::nori-image-fast', 'draw')).rejects.toThrow('MODEL_ROUTE_ERR')
    })

    await vi.waitFor(() => {
      expect(createdUsageRecords).toHaveLength(1)
    })
    expect(createdUsageRecords[0]).toMatchObject({
      userId: 'child-override',
      provider: 'bopbop',
      modelKey: 'bopbop::gpt-image-2.5',
      status: 'failed',
      metadata: { businessModelKey: 'nori::nori-image-fast' },
    })
  })

  it('pairs subaccount UsageCost with ServiceUsageRecord without duplicate rows or wholesale fallback, including across CST 00:00-08:00 boundary', async () => {
    // Both timestamps fall on 2026-12-11 in CST (+08:00): 00:10 CST and 08:10 CST (diff = 8h > 5min, different UTC days!)
    const cstEarlyMorningUtc = new Date('2026-12-10T16:10:00.000Z') // 2026-12-11 00:10 CST (UTC: 2026-12-10)
    const cstMorningUtc = new Date('2026-12-11T00:10:00.000Z') // 2026-12-11 08:10 CST (UTC: 2026-12-11)

    prismaMock.usageCost.findMany.mockResolvedValue([
      {
        id: 'uc-sub-1',
        userId: 'child-1',
        projectId: 'proj-1',
        apiType: 'text',
        model: 'nori::nori-gpt',
        action: 'story_to_script_run',
        quantity: 1000,
        unit: 'token',
        cost: 0.42, // retail cost
        metadata: JSON.stringify({
          quotaUserId: 'child-1',
          inputTokens: 700,
          outputTokens: 300,
          __pricingSnapshot: {
            businessModelKey: 'nori::nori-gpt',
            runtimeModelKey: 'openlux::claude-sonnet-5',
            displayName: 'Nori GPT',
          },
        }),
        createdAt: cstEarlyMorningUtc,
      },
    ])

    prismaMock.serviceUsageRecord.findMany.mockResolvedValue([
      {
        id: 101,
        userId: 'child-1',
        projectId: 'proj-1',
        modelKey: 'openlux::claude-sonnet-5',
        serviceType: 'llm',
        operation: 'story_to_script_run',
        status: 'success',
        inputTokens: 700,
        outputTokens: 300,
        units: 1,
        metadata: null,
        createdAt: cstMorningUtc,
      },
      // Unclaimed success telemetry must NEVER expose wholesale calculateUsageCost to customers
      {
        id: 102,
        userId: 'child-1',
        projectId: 'proj-1',
        modelKey: 'openlux::gpt-image-2.5-flare',
        serviceType: 'image',
        operation: 'generate-image',
        status: 'success',
        inputTokens: 0,
        outputTokens: 0,
        units: 1,
        metadata: null,
        createdAt: cstMorningUtc,
      },
    ])

    const overview = await buildServiceRecordsOverview('owner-1')

    expect(overview.report.records).toHaveLength(2)
    const pairedLlm = overview.report.records.find((r) => r.id === '101')
    expect(pairedLlm).toMatchObject({
      accountId: 'child-1',
      cost: 0.42,
      points: 42,
      modelKey: 'nori::nori-gpt',
      inputTokens: 700,
      outputTokens: 300,
    })

    // No wholesale cost leak on unclaimed telemetry for customer viewer
    const unclaimedImg = overview.report.records.find((r) => r.id === '102')
    expect(unclaimedImg).toMatchObject({
      cost: 0,
      points: 0,
    })
  })

  it('flags truncated report and logs warning when query hits > 5000 rows', async () => {
    const rows5001 = Array.from({ length: 5001 }, (_, idx) => ({
      id: idx + 1,
      userId: 'owner-1',
      projectId: 'proj-1',
      modelKey: 'openlux::gpt-image-2.5-flare',
      serviceType: 'image',
      operation: 'generate-image',
      status: 'failed',
      inputTokens: 0,
      outputTokens: 0,
      units: 0,
      metadata: null,
      createdAt: new Date('2026-12-11T04:00:00.000Z'),
    }))
    prismaMock.serviceUsageRecord.findMany.mockResolvedValue(rows5001)

    const overview = await buildServiceRecordsOverview('owner-1')

    expect(overview.report.truncated).toBe(true)
    expect(overview.report.records).toHaveLength(5000)
    expect(logWarnMock).toHaveBeenCalledWith(
      '[ServiceRecords] 服务记录报表查询达到单次上限，部分历史记录已截断',
      expect.objectContaining({ limit: 5000, rawTruncated: true }),
    )
  })

  it('filters /api/user/transactions using CST +08:00 YYYY-MM-DD boundaries, rejects invalid calendar dates, and bounds reads', async () => {
    prismaMock.balanceTransaction.findMany.mockResolvedValue([
      {
        id: 'tx-1',
        userId: 'owner-1',
        type: 'consume',
        amount: -1.5,
        balanceAfter: 48.5,
        description: 'image_panel - nori::nori-image',
        relatedId: null,
        freezeId: null,
        operatorId: null,
        externalOrderId: null,
        idempotencyKey: null,
        projectId: 'proj-1',
        episodeId: null,
        taskType: 'image_panel',
        billingMeta: JSON.stringify({ model: 'nori-image' }),
        createdAt: new Date('2026-12-10T16:05:00.000Z'), // 2026-12-11 00:05 CST
      },
    ])

    const res = await getTransactions(
      new NextRequest('http://localhost/api/user/transactions?startDate=2026-12-11&endDate=2026-12-11&page=1&pageSize=20') as never,
      { params: Promise.resolve({}) },
    )
    expect(res.status).toBe(200)
    expect(prismaMock.balanceTransaction.findMany).toHaveBeenCalledWith(expect.objectContaining({
      take: 50,
      where: {
        AND: [
          { userId: 'owner-1' },
          {
            createdAt: {
              gte: new Date('2026-12-10T16:00:00.000Z'),
              lte: new Date('2026-12-11T15:59:59.999Z'),
            },
          },
        ],
      },
    }))

    // Invalid calendar date (Feb 30) must fail with 400 INVALID_PARAMS
    const badRes = await getTransactions(
      new NextRequest('http://localhost/api/user/transactions?startDate=2026-02-30') as never,
      { params: Promise.resolve({}) },
    )
    expect(badRes.status).toBe(400)
  })

  it('includes subaccount consume rows in team owner /api/user/balance totalSpent and ?type=consume transactions while masking subaccount balanceAfter', async () => {
    prismaMock.balanceTransaction.findMany.mockResolvedValue([
      {
        id: 'tx-owner',
        userId: 'owner-1',
        type: 'consume',
        amount: -2,
        balanceAfter: 48,
        description: 'video_panel - model',
        projectId: 'proj-1',
        episodeId: null,
        taskType: 'video_panel',
        billingMeta: JSON.stringify({ model: 'model' }),
        createdAt: new Date('2026-12-11T01:00:00.000Z'),
      },
      {
        id: 'tx-child',
        userId: 'child-1',
        type: 'consume',
        amount: -3.5,
        balanceAfter: 6.5,
        description: 'image_panel - model',
        projectId: 'proj-1',
        episodeId: null,
        taskType: 'image_panel',
        billingMeta: JSON.stringify({ model: 'model' }),
        createdAt: new Date('2026-12-11T02:00:00.000Z'),
      },
    ])

    const balRes = await getBalance(
      new NextRequest('http://localhost/api/user/balance') as never,
      { params: Promise.resolve({}) },
    )
    expect(balRes.status).toBe(200)
    const balPayload = await balRes.json()
    expect(balPayload.totalSpent).toBe(5.5)
    expect(prismaMock.balanceTransaction.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: { in: ['owner-1', 'child-1'] }, type: 'consume' },
    }))

    const txRes = await getTransactions(
      new NextRequest('http://localhost/api/user/transactions?type=consume') as never,
      { params: Promise.resolve({}) },
    )
    const txPayload = await txRes.json()
    expect(txPayload.transactions).toHaveLength(2)
    expect(txPayload.transactions.find((t: { id: string }) => t.id === 'tx-owner')?.balanceAfter).toBe(48)
    expect(txPayload.transactions.find((t: { id: string }) => t.id === 'tx-child')?.balanceAfter).toBeNull()
  })
})
