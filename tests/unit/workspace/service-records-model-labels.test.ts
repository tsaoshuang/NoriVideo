import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlatformServiceConfigResponse } from '@/lib/platform-services/config'
import {
  buildAccountModelUsageCsv,
  buildAccountModelUsageRows,
} from '@/lib/workspace/service-records-export'

const platformConfigMock = vi.hoisted(() => vi.fn())

const prismaMock = vi.hoisted(() => ({
  task: { findMany: vi.fn(async () => []) },
  frameosToolboxAsset: { findMany: vi.fn(async () => []) },
  user: {
    findMany: vi.fn(async (args: { where?: { id?: string } }) => (
      args.where?.id === 'child-1'
        ? [{ id: 'child-1', name: '子账号A', role: 'storyboard_artist', roleLabel: '分镜师' }]
        : [
            { id: 'owner-1', name: '管理账号', role: 'manager', roleLabel: '管理账号' },
            { id: 'child-1', name: '子账号A', role: 'storyboard_artist', roleLabel: '分镜师' },
            { id: 'child-2', name: '子账号B', role: 'writer', roleLabel: '编剧' },
          ]
    )),
  },
  project: {
    findMany: vi.fn(async () => [
      { id: 'proj-1', name: '项目一', workId: 'work-1', work: { id: 'work-1', name: '剧集一' } },
    ]),
  },
  serviceUsageRecord: { findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []) },
  usageCost: { findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []) },
  balanceTransaction: {
    findMany: vi.fn<(...args: unknown[]) => Promise<Array<Record<string, unknown>>>>(async () => []),
    aggregate: vi.fn(async () => ({ _sum: { amount: 0 } })),
  },
  novelPromotionEpisode: { findMany: vi.fn(async () => []) },
}))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/billing', () => ({ getBalance: vi.fn(async () => ({ balance: 100, frozenAmount: 0, totalSpent: 0 })) }))
vi.mock('@/lib/billing/reporting', () => ({
  getVisibleUserTotalSpent: vi.fn(async () => 0),
  stripInternalBillingMetadata: (meta: unknown) => meta,
}))
vi.mock('@/lib/model-pricing/catalog', () => ({ listBuiltinPricingCatalog: () => [] }))
vi.mock('@/lib/model-pricing/version', () => ({ BUILTIN_PRICING_VERSION: 'test' }))
vi.mock('@/lib/platform-services/config', () => ({
  getPlatformServiceConfigResponse: platformConfigMock,
}))

import { buildServiceRecordsOverview } from '@/lib/workspace/service-records'

function makePlatformConfig(): PlatformServiceConfigResponse {
  return {
    sourceFile: 'services.test.json',
    updatedAt: null,
    providers: [
      { id: 'topenrouter', name: 'TopenRouter API', hasApiKey: true },
      { id: 'bopbop', name: 'BopBop API', hasApiKey: true },
      { id: 'openlux', name: 'OpenLux API', hasApiKey: true },
    ],
    models: [
      { provider: 'topenrouter', modelId: 'doubao-seedance-2-5-260628', modelKey: 'topenrouter::doubao-seedance-2-5-260628', name: 'Seedance 2.5（TopenRouter）', type: 'video' },
      { provider: 'topenrouter', modelId: 'doubao-seedance-2-5-260628-exp', modelKey: 'topenrouter::doubao-seedance-2-5-260628-exp', name: 'Seedance 2.5 Exp（TopenRouter）', type: 'video' },
      { provider: 'bopbop', modelId: 'happywan-nv', modelKey: 'bopbop::happywan-nv', name: 'HappyWan 仅文生', type: 'video' },
      { provider: 'openlux', modelId: 'gpt-image-2.5-flare', modelKey: 'openlux::gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare', type: 'image' },
      { provider: 'openlux', modelId: 'deepseek-v4.1-flash', modelKey: 'openlux::deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', type: 'llm' },
    ],
    defaultModels: {},
    catalogRoutes: [
      {
        key: 'nori::happywan-nv',
        type: 'video',
        displayName: 'HappyWan 仅文生',
        targetModelKey: 'bopbop::happywan-nv',
        enabled: false,
        sortOrder: 0,
      },
      {
        key: 'nori::happywan-fixed-nv',
        type: 'video',
        displayName: 'HappyWan 仅文生按条',
        targetModelKey: 'bopbop::happywan-fixed-nv',
        enabled: true,
        sortOrder: 1,
      },
    ],
    customerRouteOverrides: {},
    businessModels: [],
    modelRouting: {} as PlatformServiceConfigResponse['modelRouting'],
    modelEnabled: {},
    internalModelViewUserIds: [],
    customerVisibleModels: {},
    customerModelOverrides: {},
    customerModelRoutingOverrides: {},
    teamModelMappings: {
      'owner-1': {
        enabled: true,
        entries: [
          {
            aliasId: 'm_nlnl5hlb',
            type: 'video',
            displayName: 'Seedance-2.5',
            targetModelKey: 'topenrouter::doubao-seedance-2-5-260628',
            enabled: true,
            sortOrder: 0,
          },
          {
            aliasId: 'm_lo4pzkze',
            type: 'video',
            displayName: 'HappyWan 特价版',
            targetModelKey: 'bopbop::happywan-nv',
            enabled: true,
            sortOrder: 1,
          },
          {
            aliasId: 'm_e5u5o0x9',
            type: 'image',
            displayName: '团队出图高速版',
            targetModelKey: 'openlux::gpt-image-2.5-flare',
            enabled: true,
            sortOrder: 2,
          },
          {
            aliasId: 'm_hw_fixed',
            type: 'video',
            displayName: '团队按条视频',
            targetModelKey: 'nori::happywan-fixed-nv',
            enabled: true,
            sortOrder: 3,
          },
        ],
        subaccountOverrides: {
          'child-1': {
            m_nlnl5hlb: {
              displayName: '分镜师专属 Seedance 2.5',
            },
          },
        },
        updatedAt: null,
        updatedBy: 'owner-1',
      },
    },
    agentModels: {},
    canvasAgentModelCatalog: { defaultModelKey: null, models: [] },
    storage: {
      type: 'tos',
      endpoint: '',
      publicEndpoint: '',
      cdnDomain: '',
      cdnAuthType: 'none',
      region: 'cn-beijing',
      bucket: '',
      forcePathStyle: false,
      hasAccessKey: false,
      hasSecretKey: false,
      hasCdnAuthKey: false,
    },
  }
}

describe('service-records friendly model label resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    platformConfigMock.mockReturnValue(makePlatformConfig())
    prismaMock.task.findMany.mockResolvedValue([])
    prismaMock.frameosToolboxAsset.findMany.mockResolvedValue([])
    prismaMock.balanceTransaction.findMany.mockResolvedValue([])
    prismaMock.usageCost.findMany.mockResolvedValue([])
    prismaMock.serviceUsageRecord.findMany.mockResolvedValue([])
  })

  it('resolves team::m_* aliases (with subaccount overrides), disabled catalog routes, raw upstream failures, and deleted aliases without showing m_xxxx mojibake', async () => {
    const t0 = new Date('2026-12-12T01:00:00.000Z').getTime()

    prismaMock.usageCost.findMany.mockResolvedValue([
      {
        id: 'uc-team-child-override',
        userId: 'owner-1',
        projectId: 'proj-1',
        apiType: 'video',
        model: 'team::m_nlnl5hlb',
        action: 'toolbox_video',
        quantity: 1,
        unit: 'video',
        cost: 3.5,
        metadata: JSON.stringify({ quotaUserId: 'child-1', duration: 5 }),
        createdAt: new Date(t0),
      },
      {
        id: 'uc-team-default-sub',
        userId: 'owner-1',
        projectId: 'proj-1',
        apiType: 'video',
        model: 'team::m_nlnl5hlb',
        action: 'toolbox_video',
        quantity: 1,
        unit: 'video',
        cost: 4.0,
        metadata: JSON.stringify({ quotaUserId: 'child-2', duration: 6 }),
        createdAt: new Date(t0 - 60_000),
      },
      {
        id: 'uc-team-disabled-route',
        userId: 'owner-1',
        projectId: 'proj-1',
        apiType: 'video',
        model: 'team::m_lo4pzkze',
        action: 'toolbox_video',
        quantity: 1,
        unit: 'video',
        cost: 1.2,
        metadata: null,
        createdAt: new Date(t0 - 120_000),
      },
      {
        id: 'uc-team-image',
        userId: 'owner-1',
        projectId: 'proj-1',
        apiType: 'image',
        model: 'team::m_e5u5o0x9',
        action: 'toolbox_image',
        quantity: 1,
        unit: 'image',
        cost: 0.25,
        metadata: null,
        createdAt: new Date(t0 - 180_000),
      },
      {
        id: 'uc-team-legacy-nori-snap',
        userId: 'owner-1',
        projectId: 'proj-1',
        apiType: 'video',
        model: 'team::m_hw_fixed',
        action: 'toolbox_video',
        quantity: 1,
        unit: 'video',
        cost: 5.5,
        metadata: JSON.stringify({
          __pricingSnapshot: {
            businessModelKey: 'nori::happywan-fixed-nv',
            runtimeModelKey: 'bopbop::happywan-fixed-nv',
            displayName: 'HappyWan 仅文生按条',
          },
        }),
        createdAt: new Date(t0 - 240_000),
      },
      {
        id: 'uc-team-deleted-alias',
        userId: 'owner-1',
        projectId: 'proj-1',
        apiType: 'video',
        model: 'team::m_deleted99',
        action: 'toolbox_video',
        quantity: 1,
        unit: 'video',
        cost: 1.0,
        metadata: null,
        createdAt: new Date(t0 - 300_000),
      },
    ])

    prismaMock.serviceUsageRecord.findMany.mockResolvedValue([
      {
        id: 501,
        userId: 'child-2',
        projectId: 'proj-1',
        modelKey: 'topenrouter::doubao-seedance-2-5-260628',
        serviceType: 'video',
        operation: 'generate-video',
        status: 'failed',
        inputTokens: 0,
        outputTokens: 0,
        units: 0,
        metadata: { businessModelKey: 'team::m_nlnl5hlb' },
        createdAt: new Date(t0 - 360_000),
      },
      {
        id: 502,
        userId: 'owner-1',
        projectId: 'proj-1',
        modelKey: 'topenrouter::doubao-seedance-2-5-260628-exp',
        serviceType: 'video',
        operation: 'generate-video',
        status: 'failed',
        inputTokens: 0,
        outputTokens: 0,
        units: 0,
        metadata: null,
        createdAt: new Date(t0 - 420_000),
      },
      {
        id: 503,
        userId: 'owner-1',
        projectId: 'proj-1',
        modelKey: 'openlux::deepseek-v4.1-flash',
        serviceType: 'llm',
        operation: 'chat-completion',
        status: 'failed',
        inputTokens: 0,
        outputTokens: 0,
        units: 0,
        metadata: null,
        createdAt: new Date(t0 - 480_000),
      },
      {
        id: 504,
        userId: 'owner-1',
        projectId: 'proj-1',
        modelKey: 'bopbop::happywan-nv',
        serviceType: 'video',
        operation: 'generate-video',
        status: 'failed',
        inputTokens: 0,
        outputTokens: 0,
        units: 0,
        metadata: null,
        createdAt: new Date(t0 - 540_000),
      },
    ])

    const { report } = await buildServiceRecordsOverview('owner-1')

    const byId = new Map(report.records.map((r) => [r.id, r]))
    expect(byId.get('billing-uc-team-child-override')?.modelName).toBe('分镜师专属 Seedance 2.5')
    expect(byId.get('billing-uc-team-default-sub')?.modelName).toBe('Seedance-2.5')
    expect(byId.get('billing-uc-team-disabled-route')?.modelName).toBe('HappyWan 特价版')
    expect(byId.get('billing-uc-team-image')?.modelName).toBe('团队出图高速版')
    expect(byId.get('billing-uc-team-legacy-nori-snap')?.modelName).toBe('团队按条视频')
    expect(byId.get('billing-uc-team-deleted-alias')?.modelName).toBe('团队自定义模型')

    expect(byId.get('501')).toMatchObject({
      modelKey: 'team::m_nlnl5hlb',
      modelName: 'Seedance-2.5',
    })
    expect(byId.get('502')?.modelName).toBe('Seedance 2.5 Exp')
    expect(byId.get('503')?.modelName).toBe('DeepSeek V4.1 Flash')
    expect(byId.get('504')?.modelName).toBe('HappyWan 仅文生')

    for (const record of report.records) {
      expect(record.modelName).not.toMatch(/^m[ _][a-z0-9]{4,}$/i)
      expect(record.modelName).not.toMatch(/\b(?:topenrouter|bopbop|openlux)\b/i)
    }

    const modelOptionLabels = report.options.models.map((opt) => opt.name)
    expect(modelOptionLabels).not.toEqual(expect.arrayContaining(['m nlnl5hlb', 'm lo4pzkze', 'm e5u5o0x9', 'm deleted99']))
    expect(modelOptionLabels).toEqual(expect.arrayContaining(['HappyWan 特价版', '团队出图高速版', 'Seedance 2.5 Exp']))

    const csv = buildAccountModelUsageCsv(buildAccountModelUsageRows(report.records))
    expect(csv).not.toContain('m nlnl5hlb')
    expect(csv).not.toContain('m lo4pzkze')
    expect(csv).not.toContain('m deleted99')
    expect(csv).toContain('分镜师专属 Seedance 2.5')
    expect(csv).toContain('HappyWan 特价版')
  })
})
