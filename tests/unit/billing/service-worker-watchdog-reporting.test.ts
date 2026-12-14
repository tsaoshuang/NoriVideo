import { readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Job } from 'bullmq'
import { TASK_STATUS, type TaskBillingInfo, type TaskJobData } from '@/lib/task/types'

const prismaMock = vi.hoisted(() => ({
  userPreference: {
    findUnique: vi.fn(async (_args?: { where: { userId: string } }) => null as { customModels?: string | null } | null),
  },
  user: {
    findMany: vi.fn(async () => []),
    findUnique: vi.fn(async () => null),
  },
  balanceTransaction: {
    groupBy: vi.fn(async () => []),
    findMany: vi.fn(async () => []),
  },
  balanceFreeze: {
    groupBy: vi.fn(async () => []),
    findUnique: vi.fn(async () => null as { userId: string } | null),
    findMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  },
  usageCost: {
    findMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  },
  task: {
    findMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
    findUnique: vi.fn(async () => null as Record<string, unknown> | null),
    update: vi.fn(async () => ({})),
    updateMany: vi.fn(async () => ({ count: 1 })),
  },
  project: {
    findUnique: vi.fn(async () => null),
  },
  $disconnect: vi.fn(async () => {}),
}))

const ledgerMock = vi.hoisted(() => ({
  confirmChargeWithRecord: vi.fn(async () => true),
  freezeBalance: vi.fn(async () => 'freeze_1'),
  getBalance: vi.fn(async () => ({ balance: 100 })),
  getSpendableBalance: vi.fn(async () => ({
    own: { balance: 100 },
    spendableCny: 100,
    isMember: false,
    pointMode: null,
    ownerUserId: null,
  })),
  getFreezeByIdempotencyKey: vi.fn(async () => null),
  increasePendingFreezeAmount: vi.fn(async () => true),
  recordShadowUsage: vi.fn(async () => true),
  resolveFundingSource: vi.fn(async () => ({ isMember: false, pointMode: null, ownerUserId: null })),
  rollbackFreeze: vi.fn(async () => true),
}))

const modeMock = vi.hoisted(() => ({
  getBillingMode: vi.fn(async () => 'ENFORCE'),
}))

const logErrorMock = vi.hoisted(() => vi.fn())
const updateTaskBillingInfoMock = vi.hoisted(() => vi.fn(async () => {}))
const tryMarkTaskCompletedMock = vi.hoisted(() => vi.fn(async () => true))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/billing/ledger', () => ledgerMock)
vi.mock('@/lib/billing/mode', () => modeMock)
vi.mock('@/lib/logging/core', () => ({
  logInfo: vi.fn(),
  logWarn: vi.fn(),
  logError: logErrorMock,
  createScopedLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}))
vi.mock('@/lib/logging/file-writer', () => ({
  onProjectNameAvailable: vi.fn(),
  cleanupAllProjectLogs: vi.fn(),
}))
vi.mock('@/lib/redis', () => ({
  redis: { quit: vi.fn(async () => {}) },
}))
vi.mock('@/lib/mp/jobs', () => ({
  runMpJobs: vi.fn(async () => {}),
}))
vi.mock('@/lib/task/queues', () => ({
  addTaskJob: vi.fn(async () => {}),
  removeTaskJob: vi.fn(async () => {}),
}))
vi.mock('@/lib/task/publisher', () => ({
  publishTaskEvent: vi.fn(async () => {}),
  publishTaskStreamEvent: vi.fn(async () => {}),
}))
vi.mock('@/lib/run-runtime/publisher', () => ({
  publishRunEvent: vi.fn(async () => {}),
}))
vi.mock('@/lib/prompt-i18n/user-overrides', () => ({
  loadUserPromptOverrides: vi.fn(async () => ({})),
}))
vi.mock('@/lib/platform-services/usage', () => ({
  recordServiceUsage: vi.fn(async () => {}),
}))
vi.mock('@/lib/task/service', () => ({
  rollbackTaskBillingForTask: vi.fn(async () => ({ attempted: false, rolledBack: true, billingInfo: null })),
  touchTaskHeartbeat: vi.fn(async () => true),
  tryMarkTaskCompleted: tryMarkTaskCompletedMock,
  tryMarkTaskFailed: vi.fn(async () => true),
  tryMarkTaskProcessing: vi.fn(async () => true),
  tryUpdateTaskProgress: vi.fn(async () => true),
  updateTaskBillingInfo: updateTaskBillingInfoMock,
}))

import { setAccountActorContext, withAccountPermissionContext } from '@/lib/account/request-context'
import { DailyLimitExceededError } from '@/lib/billing/errors'
import { getUserCostDetails } from '@/lib/billing/reporting'
import {
  prepareTaskBilling,
  rollbackTaskBilling,
  settleTaskBilling,
  withImageBilling,
  withTextBilling,
} from '@/lib/billing/service'
import { withTaskLifecycle } from '@/lib/workers/shared'
import { retryCompletedFailedSettlements, sweepTerminalPendingFreezes } from '../../../scripts/watchdog'

describe('billing service, worker, watchdog, and reporting hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    modeMock.getBillingMode.mockResolvedValue('ENFORCE')
    ledgerMock.confirmChargeWithRecord.mockResolvedValue(true)
    ledgerMock.freezeBalance.mockResolvedValue('freeze_1')
    ledgerMock.getBalance.mockResolvedValue({ balance: 100 })
    ledgerMock.getFreezeByIdempotencyKey.mockResolvedValue(null)
    ledgerMock.increasePendingFreezeAmount.mockResolvedValue(true)
    ledgerMock.rollbackFreeze.mockResolvedValue(true)
    prismaMock.userPreference.findUnique.mockResolvedValue(null)
    prismaMock.balanceFreeze.findUnique.mockResolvedValue({ userId: 'u1' })
    tryMarkTaskCompletedMock.mockResolvedValue(true)
  })

  it('B3: resolves customPricing by payerId first across prepare/settle and sync wrappers, persisting payerId metadata', async () => {
    prismaMock.userPreference.findUnique.mockImplementation(async (args?: { where: { userId: string } }) => {
      const uid = args?.where.userId
      if (uid === 'child_byok') {
        return {
          customModels: JSON.stringify([
            {
              modelKey: 'openai-compatible::child-model',
              customPricing: {
                llm: { inputPerMillion: 10, outputPerMillion: 20 },
                image: { basePrice: 0.42 },
                video: { basePrice: 1.25 },
              },
            },
          ]),
        }
      }
      if (uid === 'owner_boss') {
        return {
          customModels: JSON.stringify([
            {
              modelKey: 'openai-compatible::owner-model',
              customPricing: { image: { basePrice: 0.77 }, video: { basePrice: 2.1 } },
            },
          ]),
        }
      }
      return null
    })

    // 1. Sync withTextBilling uses child_byok custom pricing
    await withAccountPermissionContext([], async () => {
      setAccountActorContext('child_byok', 'owner_boss')
      await withTextBilling(
        'owner_boss',
        'openai-compatible::child-model',
        100_000,
        50_000,
        { projectId: 'p1', action: 'chat' },
        async () => ({ ok: true }),
      )
    })
    // 0.1M * 10 + 0.05M * 20 = 2.0
    expect(ledgerMock.freezeBalance).toHaveBeenCalledWith('child_byok', 2, expect.any(Object))

    // 2. Sync withImageBilling falls back to owner_boss custom pricing when child has none for owner-model
    await withAccountPermissionContext([], async () => {
      setAccountActorContext('child_byok', 'owner_boss')
      await withImageBilling(
        'owner_boss',
        'openai-compatible::owner-model',
        2,
        { projectId: 'p1', action: 'img' },
        async () => ({ ok: true }),
      )
    })
    expect(ledgerMock.freezeBalance).toHaveBeenLastCalledWith('child_byok', 1.54, expect.any(Object))

    // 3. Sync withVideoBilling uses child_byok custom pricing
    const { withVideoBilling } = await import('@/lib/billing/service')
    await withAccountPermissionContext([], async () => {
      setAccountActorContext('child_byok', 'owner_boss')
      await withVideoBilling(
        'owner_boss',
        'openai-compatible::child-model',
        '720p',
        2,
        { projectId: 'p1', action: 'vid' },
        async () => ({ ok: true }),
      )
    })
    expect(ledgerMock.freezeBalance).toHaveBeenLastCalledWith('child_byok', 2.5, expect.any(Object))

    // 4. prepareTaskBilling persists payerId in metadata and settleTaskBilling uses it outside ALS
    const prepared = await withAccountPermissionContext([], () => {
      setAccountActorContext('child_byok', 'owner_boss')
      return prepareTaskBilling({
        id: 't_b3',
        userId: 'owner_boss',
        projectId: 'p1',
        billingInfo: {
          billable: true,
          source: 'task',
          taskType: 'image_panel',
          apiType: 'image',
          model: 'openai-compatible::child-model',
          quantity: 1,
          unit: 'image',
          maxFrozenCost: 0,
          action: 'img_panel',
        },
      })
    })
    const prepInfo = prepared as Extract<TaskBillingInfo, { billable: true }>
    expect(prepInfo.maxFrozenCost).toBeCloseTo(0.42, 6)
    expect(prepInfo.metadata?.payerId).toBe('child_byok')

    const settled = await settleTaskBilling({
      id: 't_b3',
      projectId: 'p1',
      userId: 'owner_boss',
      billingInfo: prepInfo,
    })
    expect((settled as Extract<TaskBillingInfo, { billable: true }>).chargedCost).toBeCloseTo(0.42, 6)
  })

  it('BILL-010 & BILL-024: settleTaskBilling with deferRollbackOnConfirmFailure NEVER rolls back completed task, and DailyLimitExceededError triggers partial settle', async () => {
    ledgerMock.confirmChargeWithRecord.mockRejectedValueOnce(new Error('db deadlock persisted'))

    await expect(
      settleTaskBilling({
        id: 't_completed_defer',
        projectId: 'p1',
        userId: 'u1',
        billingInfo: {
          billable: true,
          source: 'task',
          taskType: 'image_panel',
          apiType: 'image',
          model: 'nori::nori-image',
          quantity: 1,
          unit: 'image',
          maxFrozenCost: 0.5,
          action: 'img',
          modeSnapshot: 'ENFORCE',
          status: 'frozen',
          freezeId: 'f_defer',
        },
      }, { deferRollbackOnConfirmFailure: true }),
    ).rejects.toThrow('db deadlock persisted')
    expect(ledgerMock.rollbackFreeze).not.toHaveBeenCalled()

    // DailyLimitExceededError on overage expansion with allowPartialSettle settles frozen amount instead of failing
    ledgerMock.confirmChargeWithRecord.mockResolvedValueOnce(true)
    ledgerMock.increasePendingFreezeAmount.mockRejectedValueOnce(
      new DailyLimitExceededError({ limitPoints: 100, usedPoints: 90, requestedPoints: 50 }),
    )
    const partial = await settleTaskBilling({
      id: 't_daily_cap_partial',
      projectId: 'p1',
      userId: 'u1',
      billingInfo: {
        billable: true,
        source: 'task',
        taskType: 'voice_line',
        apiType: 'voice',
        model: 'nori::nori-audio',
        quantity: 5,
        unit: 'second',
        maxFrozenCost: 0.1,
        action: 'voice',
        modeSnapshot: 'ENFORCE',
        status: 'frozen',
        freezeId: 'f_cap',
      },
    }, {
      result: { actualDurationSeconds: 50 },
      deferRollbackOnConfirmFailure: true,
    })
    expect((partial as Extract<TaskBillingInfo, { billable: true }>).chargedCost).toBeCloseTo(0.1, 6)
    const confirmCalls = ledgerMock.confirmChargeWithRecord.mock.calls as unknown[][]
    const confirmMeta = (confirmCalls.at(-1)?.[1] as { metadata?: Record<string, unknown> } | undefined)?.metadata || {}
    expect(Number(confirmMeta.uncollectedOverage)).toBeGreaterThan(0)
  })

  it('BILL-010: worker runTaskLifecycle passes deferRollbackOnConfirmFailure and persists failed status + pendingSettle payloads without rolling back', async () => {
    ledgerMock.confirmChargeWithRecord.mockRejectedValue(new Error('confirm write conflict'))
    const job = {
      id: 'j_complete_fail',
      queueName: 'image',
      attempts: 1,
      opts: {},
      data: {
        taskId: 't_worker_defer',
        type: 'image_panel',
        locale: 'zh',
        projectId: 'p1',
        targetType: 'panel',
        targetId: 'panel_1',
        userId: 'u1',
        payload: {},
        billingInfo: {
          billable: true,
          source: 'task',
          taskType: 'image_panel',
          apiType: 'image',
          model: 'nori::nori-image',
          quantity: 1,
          unit: 'image',
          maxFrozenCost: 0.5,
          action: 'img',
          modeSnapshot: 'ENFORCE',
          status: 'frozen',
          freezeId: 'f_worker_defer',
        },
      },
    } as unknown as Job<TaskJobData>

    await withTaskLifecycle(job, async () => ({ imageUrl: 'https://cdn.example/a.png' }))

    expect(ledgerMock.rollbackFreeze).not.toHaveBeenCalled()
    expect(updateTaskBillingInfoMock).toHaveBeenCalledWith(
      't_worker_defer',
      expect.objectContaining({
        status: 'failed',
        metadata: expect.objectContaining({
          settleError: 'confirm write conflict',
          pendingSettleResult: { imageUrl: 'https://cdn.example/a.png' },
        }),
      }),
    )
  })

  it('B4: rollbackTaskBilling stores rollbackError on metadata & withSyncBillingCore logs rollback failures', async () => {
    ledgerMock.rollbackFreeze.mockResolvedValueOnce(false)
    const failedFalse = await rollbackTaskBilling({
      id: 't_rb_false',
      billingInfo: {
        billable: true,
        source: 'task',
        taskType: 'image_panel',
        apiType: 'image',
        model: 'nori::nori-image',
        quantity: 1,
        unit: 'image',
        maxFrozenCost: 0.5,
        action: 'img',
        modeSnapshot: 'ENFORCE',
        status: 'frozen',
        freezeId: 'f_rb_false',
      },
    })
    expect(failedFalse).toMatchObject({
      status: 'failed',
      metadata: expect.objectContaining({ rollbackError: 'rollbackFreeze returned false' }),
    })

    // Sync billing logs rollbackFreeze failure without swallowing original execution error
    ledgerMock.freezeBalance.mockResolvedValueOnce('f_sync_rb_fail')
    ledgerMock.rollbackFreeze.mockResolvedValueOnce(false)
    await expect(
      withImageBilling('u1', 'nori::nori-image', 1, { projectId: 'p1', action: 'img' }, async () => {
        throw new Error('upstream boom')
      }),
    ).rejects.toThrow('upstream boom')
    expect(logErrorMock).toHaveBeenCalledWith(
      '[Billing] sync billing rollback returned false',
      expect.objectContaining({ freezeId: 'f_sync_rb_fail' }),
    )
  })

  it('B4/BILL-010: watchdog sweeps terminal & orphan freezes (>10m / >30m), skips active/completed tasks, and retries failed completed settlements', async () => {
    const now = new Date('2026-12-05T12:00:00Z')
    const elevenMinsAgo = new Date(now.getTime() - 11 * 60_000)
    const twentyMinsAgo = new Date(now.getTime() - 20 * 60_000)
    const thirtyOneMinsAgo = new Date(now.getTime() - 31 * 60_000)

    prismaMock.balanceFreeze.findMany.mockResolvedValueOnce([
      { id: 'f_failed', userId: 'u1', source: 'task', taskId: 't_failed', createdAt: elevenMinsAgo },
      { id: 'f_active', userId: 'u1', source: 'task', taskId: 't_active', createdAt: thirtyOneMinsAgo },
      { id: 'f_completed', userId: 'u1', source: 'task', taskId: 't_completed', createdAt: thirtyOneMinsAgo },
      { id: 'f_missing_task', userId: 'u1', source: 'task', taskId: 't_deleted', createdAt: elevenMinsAgo },
      { id: 'f_sync_recent', userId: 'u1', source: 'sync', taskId: null, createdAt: twentyMinsAgo },
      { id: 'f_sync_old', userId: 'u1', source: 'sync', taskId: null, createdAt: thirtyOneMinsAgo },
    ])
    prismaMock.task.findMany.mockResolvedValueOnce([
      {
        id: 't_failed',
        status: TASK_STATUS.FAILED,
        billingInfo: {
          billable: true, source: 'task', taskType: 'image_panel', apiType: 'image', model: 'nori::nori-image',
          quantity: 1, unit: 'image', maxFrozenCost: 0.5, action: 'img', modeSnapshot: 'ENFORCE', status: 'frozen', freezeId: 'f_failed',
        },
      },
      { id: 't_active', status: TASK_STATUS.PROCESSING, billingInfo: null },
      { id: 't_completed', status: TASK_STATUS.COMPLETED, billingInfo: null },
    ])

    const sweepStats = await sweepTerminalPendingFreezes(now)
    expect(sweepStats).toEqual({
      scanned: 6,
      rolledBack: 3, // f_failed, f_missing_task, f_sync_old
      skippedActive: 1,
      skippedCompleted: 1,
      skippedRecentSync: 1,
      failed: 0,
    })
    expect(ledgerMock.rollbackFreeze).toHaveBeenCalledTimes(3)
    expect(ledgerMock.rollbackFreeze).toHaveBeenCalledWith('f_failed')
    expect(ledgerMock.rollbackFreeze).toHaveBeenCalledWith('f_missing_task')
    expect(ledgerMock.rollbackFreeze).toHaveBeenCalledWith('f_sync_old')
    expect(ledgerMock.rollbackFreeze).not.toHaveBeenCalledWith('f_active')
    expect(ledgerMock.rollbackFreeze).not.toHaveBeenCalledWith('f_completed')
    expect(ledgerMock.rollbackFreeze).not.toHaveBeenCalledWith('f_sync_recent')

    // Now test retryCompletedFailedSettlements
    vi.clearAllMocks()
    ledgerMock.confirmChargeWithRecord.mockResolvedValueOnce(true)
    prismaMock.balanceFreeze.findMany.mockResolvedValueOnce([{ taskId: 't_retry_1' }])
    prismaMock.task.findMany
      .mockResolvedValueOnce([
        {
          id: 't_retry_1',
          userId: 'u1',
          projectId: 'p1',
          episodeId: null,
          status: TASK_STATUS.COMPLETED,
          result: null,
          finishedAt: elevenMinsAgo,
          billingInfo: {
            billable: true,
            source: 'task',
            taskType: 'story_to_script_run',
            apiType: 'text',
            model: 'nori::nori-deepseek',
            quantity: 2000,
            unit: 'token',
            maxFrozenCost: 1.0,
            action: 'story_to_script_run',
            modeSnapshot: 'ENFORCE',
            status: 'failed',
            freezeId: 'f_retry_1',
            metadata: {
              settleError: 'transient error',
              pendingSettleTextUsage: [{ model: 'deepseek-chat', inputTokens: 1000, outputTokens: 1000 }],
            },
          },
        },
      ])
      .mockResolvedValueOnce([])

    const retryStats = await retryCompletedFailedSettlements(now)
    expect(retryStats).toEqual({ scanned: 1, settled: 1, failed: 0 })
    expect(ledgerMock.confirmChargeWithRecord).toHaveBeenCalledWith(
      'f_retry_1',
      expect.any(Object),
      expect.any(Object),
    )
    expect(prismaMock.task.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 't_retry_1' },
        data: {
          billingInfo: expect.objectContaining({
            status: 'settled',
          }),
        },
      }),
    )
  })

  it('B4: billing-cleanup-pending-freezes uses real rollbackFreeze instead of raw userBalance.update', () => {
    const scriptSrc = readFileSync(path.join(process.cwd(), 'scripts/billing-cleanup-pending-freezes.ts'), 'utf8')
    expect(scriptSrc).toContain("import { rollbackFreeze } from '@/lib/billing/ledger'")
    expect(scriptSrc).toContain('await rollbackFreeze(freeze.id)')
    expect(scriptSrc).not.toContain('userBalance.update')
  })

  it('R6-03: getUserCostDetails applies SQL internal exclusion and bounded take in fallback path', async () => {
    prismaMock.usageCost.findMany.mockResolvedValueOnce([])
    await getUserCostDetails('u1', 1, 20)
    expect(prismaMock.usageCost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 50,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        where: expect.objectContaining({
          AND: expect.any(Array),
        }),
      }),
    )
  })
})
