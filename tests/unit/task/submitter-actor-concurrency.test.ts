import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  resolveGenerationPayerId,
  resolveTaskActorId,
  setAccountActorContext,
  withAccountPermissionContext,
} from '@/lib/account/request-context'
import { TASK_STATUS, TASK_TYPE } from '@/lib/task/types'

const queueMock = vi.hoisted(() => ({
  addTaskJob: vi.fn<(job: { userId: string; payload: Record<string, unknown> }) => Promise<void>>(
    async () => undefined,
  ),
}))

const publisherMock = vi.hoisted(() => ({
  publishTaskEvent: vi.fn(async () => undefined),
}))

const serviceMock = vi.hoisted(() => ({
  createTask: vi.fn(),
  getTaskById: vi.fn(async () => null),
  markTaskEnqueueFailed: vi.fn(async () => undefined),
  markTaskEnqueued: vi.fn(async () => undefined),
  markTaskFailed: vi.fn(async () => undefined),
  rollbackTaskBillingForTask: vi.fn(async () => ({ attempted: false, rolledBack: false })),
  updateTaskBillingInfo: vi.fn(async () => undefined),
  updateTaskPayload: vi.fn(async () => undefined),
}))

const billingMock = vi.hoisted(() => ({
  buildDefaultTaskBillingInfo: vi.fn(() => ({
    billable: true,
    source: 'task',
    taskType: TASK_TYPE.IMAGE_PANEL,
    apiType: 'image',
    model: 'nori::nori-image',
    quantity: 1,
    unit: 'image',
    maxFrozenCost: 1,
    action: 'IMAGE_PANEL',
  })),
  DailyLimitExceededError: class DailyLimitExceededError extends Error {
    limitPoints = 0
    usedPoints = 0
    requestedPoints = 0
    windowEnd = new Date()
  },
  getBillingMode: vi.fn(async () => 'ENFORCE'),
  InsufficientBalanceError: class InsufficientBalanceError extends Error {
    required = 0
    available = 0
  },
  prepareTaskBilling: vi.fn(),
  requireGenerationCredit: vi.fn(),
  requiresTaskBilling: vi.fn(() => false),
}))

vi.mock('@/lib/task/queues', () => queueMock)
vi.mock('@/lib/task/publisher', () => publisherMock)
vi.mock('@/lib/task/service', () => serviceMock)
vi.mock('@/lib/billing', () => billingMock)
vi.mock('@/lib/payments/entitlements', () => ({
  assertWorkspaceConcurrencyAllowed: vi.fn(async () => undefined),
}))
vi.mock('@/lib/run-runtime/service', () => ({
  attachTaskToRun: vi.fn(async () => undefined),
  createRun: vi.fn(async () => ({ id: 'run-1' })),
  findReusableActiveRun: vi.fn(async () => null),
}))
vi.mock('@/lib/run-runtime/workflow', () => ({
  isAiTaskType: vi.fn(() => false),
  workflowTypeFromTaskType: vi.fn(() => 'image'),
}))
vi.mock('@/lib/workspace/workflow-stage-state-store', () => ({
  invalidateDownstreamWorkflowStagesForTask: vi.fn(async () => ({ staleStages: [] })),
}))
vi.mock('@/lib/llm-observe/stage-pipeline', () => ({
  getTaskFlowMeta: vi.fn(() => ({
    flowId: 'image_panel',
    flowStageIndex: 1,
    flowStageTotal: 1,
    flowStageTitle: 'Generate Panel',
  })),
}))
vi.mock('@/lib/logging/core', () => ({
  createScopedLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
  logWarn: vi.fn(),
}))

import { submitTask } from '@/lib/task/submitter'

describe('submitTask independent actor attribution & anti-spoofing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    serviceMock.createTask.mockImplementation(async (input: { payload: Record<string, unknown> }) => ({
      task: {
        id: 'task-1',
        status: TASK_STATUS.QUEUED,
        priority: 0,
        maxAttempts: 1,
        payload: input.payload,
        billingInfo: null,
      },
      deduped: false,
    }))
    billingMock.requireGenerationCredit.mockResolvedValue(undefined)
    billingMock.prepareTaskBilling.mockImplementation(async (task: { billingInfo: unknown }) => task.billingInfo)
  })

  it('strips forged actorId/personalOwnerId/quotaUserId from authenticated subaccount requests and stamps verified subaccount actor', async () => {
    const seenCreditPayers: string[] = []
    const seenBillingPayers: string[] = []
    billingMock.requireGenerationCredit.mockImplementation(async (walletUserId: string) => {
      seenCreditPayers.push(resolveGenerationPayerId(walletUserId))
    })
    billingMock.prepareTaskBilling.mockImplementation(async (task: { userId: string; billingInfo: unknown }) => {
      seenBillingPayers.push(resolveGenerationPayerId(task.userId))
      return task.billingInfo
    })

    await withAccountPermissionContext([], async () => {
      setAccountActorContext('sub-1', 'mgr-1')
      await submitTask({
        userId: 'mgr-1',
        locale: 'zh',
        projectId: 'proj-1',
        type: TASK_TYPE.IMAGE_PANEL,
        targetType: 'NovelPromotionPanel',
        targetId: 'panel-1',
        payload: {
          actorId: 'victim-1',
          personalOwnerId: 'victim-2',
          meta: { quotaUserId: 'victim-3' },
        },
      })
    })

    const createdInput = serviceMock.createTask.mock.calls[0]?.[0] as {
      userId: string
      payload: Record<string, unknown>
    }
    expect(createdInput.userId).toBe('mgr-1')
    expect(createdInput.payload.actorId).toBeUndefined()
    expect(createdInput.payload.personalOwnerId).toBeUndefined()
    expect(resolveTaskActorId('mgr-1', createdInput.payload)).toBe('sub-1')

    const enqueuedJob = queueMock.addTaskJob.mock.calls[0]?.[0] as {
      userId: string
      payload: Record<string, unknown>
    }
    expect(resolveTaskActorId(enqueuedJob.userId, enqueuedJob.payload)).toBe('sub-1')
    expect(seenCreditPayers).toEqual(['sub-1'])
    expect(seenBillingPayers).toEqual(['sub-1'])
  })

  it('strips forged subaccount actor fields when workspace owner submits a task directly', async () => {
    await withAccountPermissionContext([], async () => {
      setAccountActorContext('mgr-1', 'mgr-1')
      await submitTask({
        userId: 'mgr-1',
        locale: 'zh',
        projectId: 'proj-1',
        type: TASK_TYPE.IMAGE_PANEL,
        targetType: 'NovelPromotionPanel',
        targetId: 'panel-1',
        payload: {
          actorId: 'sub-1',
          personalOwnerId: 'sub-1',
          meta: { quotaUserId: 'sub-1' },
        },
      })
    })

    const createdInput = serviceMock.createTask.mock.calls[0]?.[0] as {
      payload: Record<string, unknown>
    }
    expect(createdInput.payload.actorId).toBeUndefined()
    expect(createdInput.payload.personalOwnerId).toBeUndefined()
    expect((createdInput.payload.meta as Record<string, unknown>).quotaUserId).toBeUndefined()
    expect(resolveTaskActorId('mgr-1', createdInput.payload)).toBe('mgr-1')
  })

  it('propagates internal non-ALS subaccount actorId into meta.quotaUserId and wraps credit/billing in withTaskQuotaContext', async () => {
    const seenCreditPayers: string[] = []
    const seenBillingPayers: string[] = []
    billingMock.requireGenerationCredit.mockImplementation(async (walletUserId: string) => {
      seenCreditPayers.push(resolveGenerationPayerId(walletUserId))
    })
    billingMock.prepareTaskBilling.mockImplementation(async (task: { userId: string; billingInfo: unknown }) => {
      seenBillingPayers.push(resolveGenerationPayerId(task.userId))
      return task.billingInfo
    })

    await submitTask({
      userId: 'mgr-1',
      locale: 'zh',
      projectId: 'proj-1',
      type: TASK_TYPE.IMAGE_PANEL,
      targetType: 'NovelPromotionPanel',
      targetId: 'panel-1',
      payload: {
        actorId: 'sub-1',
      },
    })

    const enqueuedJob = queueMock.addTaskJob.mock.calls[0]?.[0] as {
      userId: string
      payload: Record<string, unknown>
    }
    expect((enqueuedJob.payload.meta as Record<string, unknown>).quotaUserId).toBe('sub-1')
    expect(resolveTaskActorId(enqueuedJob.userId, enqueuedJob.payload)).toBe('sub-1')
    expect(seenCreditPayers).toEqual(['sub-1'])
    expect(seenBillingPayers).toEqual(['sub-1'])
  })
})
