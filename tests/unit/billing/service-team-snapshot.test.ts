import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as serviceConfig from '@/lib/service-config'
import type { ServiceConfigLlm } from '@/lib/service-config'

const ledgerMock = vi.hoisted(() => ({
  confirmChargeWithRecord: vi.fn(),
  freezeBalance: vi.fn(),
  getBalance: vi.fn(),
  getSpendableBalance: vi.fn(),
  getFreezeByIdempotencyKey: vi.fn(),
  increasePendingFreezeAmount: vi.fn(),
  recordShadowUsage: vi.fn(),
  resolveFundingSource: vi.fn(),
  rollbackFreeze: vi.fn(),
}))

const modeMock = vi.hoisted(() => ({
  getBillingMode: vi.fn(),
}))

const prismaMock = vi.hoisted(() => ({
  userPreference: { findUnique: vi.fn(async () => null) },
  user: { findMany: vi.fn(async () => []) },
  balanceTransaction: { groupBy: vi.fn(async () => []) },
  balanceFreeze: {
    groupBy: vi.fn(async () => []),
    findUnique: vi.fn(async () => ({ userId: 'child-1' })),
  },
}))

vi.mock('@/lib/billing/ledger', () => ledgerMock)
vi.mock('@/lib/billing/mode', () => modeMock)
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))

import { setAccountActorContext, withAccountPermissionContext } from '@/lib/account/request-context'
import { prepareTaskBilling } from '@/lib/billing/service'
import {
  resetTeamModelMappingsCache,
  saveTeamSubaccountModelMapping,
} from '@/lib/platform-services/team-model-mappings-store'
import { TASK_TYPE } from '@/lib/task/types'

function mockServiceLlmConfig(llm: ServiceConfigLlm | undefined) {
  return vi.spyOn(serviceConfig, 'getServiceLlmConfig').mockReturnValue(llm)
}

describe('billing capturePricingSnapshot team model display names & BILL-036 preservation', () => {
  let tempDir = ''
  const prevTeamPath = process.env.NORI_TEAM_MODEL_MAPPINGS_PATH

  beforeEach(() => {
    vi.clearAllMocks()
    modeMock.getBillingMode.mockResolvedValue('ENFORCE')
    ledgerMock.getFreezeByIdempotencyKey.mockResolvedValue(null)
    ledgerMock.freezeBalance.mockResolvedValue('freeze_team_1')
    ledgerMock.getBalance.mockResolvedValue({ balance: 100 })
    ledgerMock.getSpendableBalance.mockResolvedValue({
      own: { balance: 100 },
      spendableCny: 100,
      isMember: false,
      pointMode: null,
      ownerUserId: null,
    })
    ledgerMock.resolveFundingSource.mockResolvedValue({ isMember: false, pointMode: null, ownerUserId: null })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    resetTeamModelMappingsCache()
    if (prevTeamPath === undefined) delete process.env.NORI_TEAM_MODEL_MAPPINGS_PATH
    else process.env.NORI_TEAM_MODEL_MAPPINGS_PATH = prevTeamPath
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true })
      tempDir = ''
    }
  })

  it('captures team alias and subaccount override displayName on __pricingSnapshot without altering pricing or BILL-036', async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'nori-team-snap-'))
    process.env.NORI_TEAM_MODEL_MAPPINGS_PATH = path.join(tempDir, 'team-model-mappings.json')
    resetTeamModelMappingsCache()

    mockServiceLlmConfig({
      catalogRoutes: [
        {
          key: 'nori::happywan-fixed-nv',
          type: 'video',
          displayName: 'HappyWan 仅文生按条',
          targetModelKey: 'bopbop::happywan-fixed-nv',
          enabled: true,
          sortOrder: 0,
          pricingMode: 'multiplier',
          retailMultiplier: 1.5,
        },
      ],
    })

    saveTeamSubaccountModelMapping('mgr-1', {
      enabled: true,
      entries: [
        {
          aliasId: 'm_hw_fixed',
          type: 'video',
          displayName: '团队按条视频',
          targetModelKey: 'nori::happywan-fixed-nv',
          enabled: true,
          sortOrder: 0,
        },
        {
          aliasId: 'm_hw_direct_fixed',
          type: 'video',
          displayName: '团队直连按条视频',
          targetModelKey: 'bopbop::happywan-fixed-nv',
          enabled: true,
          sortOrder: 1,
        },
        {
          aliasId: 'm_nlnl5hlb',
          type: 'video',
          displayName: 'Seedance-2.5',
          targetModelKey: 'topenrouter::doubao-seedance-2-5-260628',
          enabled: true,
          sortOrder: 2,
        },
      ],
      subaccountOverrides: {
        'child-1': {
          m_hw_fixed: { displayName: '分镜组按条通道' },
        },
      },
      updatedAt: null,
      updatedBy: 'mgr-1',
    })

    const subNoriPrepared = await withAccountPermissionContext([], async () => {
      setAccountActorContext('child-1', 'mgr-1')
      return await prepareTaskBilling({
        id: 'task_team_nori',
        userId: 'mgr-1',
        projectId: 'proj-1',
        billingInfo: {
          billable: true,
          source: 'task',
          taskType: TASK_TYPE.TOOLBOX_VIDEO,
          apiType: 'video',
          model: 'team::m_hw_fixed',
          quantity: 1,
          unit: 'video',
          maxFrozenCost: 8.25,
          action: 'toolbox_video',
          metadata: { resolution: '480p', duration: 5 },
        },
      })
    })

    expect(subNoriPrepared).toMatchObject({
      billable: true,
      maxFrozenCost: 8.25,
      metadata: {
        __pricingSnapshot: {
          businessModelKey: 'nori::happywan-fixed-nv',
          runtimeModelKey: 'bopbop::happywan-fixed-nv',
          displayName: '分镜组按条通道',
          retailMultiplier: 1.5,
        },
      },
    })

    const directReverseMappedPrepared = await withAccountPermissionContext([], async () => {
      setAccountActorContext('child-2', 'mgr-1')
      return await prepareTaskBilling({
        id: 'task_team_direct_bill036',
        userId: 'mgr-1',
        projectId: 'proj-1',
        billingInfo: {
          billable: true,
          source: 'task',
          taskType: TASK_TYPE.TOOLBOX_VIDEO,
          apiType: 'video',
          model: 'team::m_hw_direct_fixed',
          quantity: 1,
          unit: 'video',
          maxFrozenCost: 8.25,
          action: 'toolbox_video',
          metadata: { resolution: '480p', duration: 5 },
        },
      })
    })

    expect(directReverseMappedPrepared).toMatchObject({
      billable: true,
      maxFrozenCost: 8.25,
      metadata: {
        __pricingSnapshot: {
          businessModelKey: 'nori::happywan-fixed-nv',
          runtimeModelKey: 'bopbop::happywan-fixed-nv',
          displayName: '团队直连按条视频',
          retailMultiplier: 1.5,
        },
      },
    })

    const unroutedDirectPrepared = await withAccountPermissionContext([], async () => {
      setAccountActorContext('child-1', 'mgr-1')
      return await prepareTaskBilling({
        id: 'task_team_unrouted_direct',
        userId: 'mgr-1',
        projectId: 'proj-1',
        billingInfo: {
          billable: true,
          source: 'task',
          taskType: TASK_TYPE.TOOLBOX_VIDEO,
          apiType: 'video',
          model: 'team::m_nlnl5hlb',
          quantity: 1,
          unit: 'video',
          maxFrozenCost: 4.0,
          action: 'toolbox_video',
          metadata: { resolution: '720p', duration: 5 },
        },
      })
    })

    expect(unroutedDirectPrepared).toMatchObject({
      billable: true,
      maxFrozenCost: 4.0,
    })
    expect((unroutedDirectPrepared as { metadata?: Record<string, unknown> }).metadata?.__pricingSnapshot).toBeUndefined()
  })
})
