import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDefaultTaskBillingInfo } from '@/lib/billing/task-policy'
import { TASK_TYPE } from '@/lib/task/types'
import { isResumableAsyncExternalId } from '@/lib/workers/utils'

const ledgerMock = vi.hoisted(() => ({
  rollbackFreeze: vi.fn(),
  confirmChargeWithRecord: vi.fn(),
  freezeBalance: vi.fn(),
  getBalance: vi.fn(),
  increasePendingFreezeAmount: vi.fn(),
  recordTextUsage: vi.fn(),
  requireGenerationCredit: vi.fn(),
}))

vi.mock('@/lib/billing/ledger', () => ledgerMock)

describe('Wave 2 billing, resume, and lifecycle guards', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('marks rollbackTaskBilling failed when rollbackFreeze returns false and skips already settled info', async () => {
    const { rollbackTaskBilling } = await import('@/lib/billing/service')
    ledgerMock.rollbackFreeze.mockResolvedValueOnce(false)

    const failed = await rollbackTaskBilling({
      id: 'task-1',
      billingInfo: {
        billable: true,
        source: 'task',
        taskType: TASK_TYPE.IMAGE_PANEL,
        apiType: 'image',
        model: 'fal::banana',
        quantity: 1,
        unit: 'image',
        maxFrozenCost: 1,
        action: 'IMAGE_PANEL',
        freezeId: 'freeze-1',
        modeSnapshot: 'ENFORCE',
        status: 'frozen',
      },
    })
    expect(failed).toMatchObject({ status: 'failed' })

    const settled = await rollbackTaskBilling({
      id: 'task-2',
      billingInfo: {
        billable: true,
        source: 'task',
        taskType: TASK_TYPE.IMAGE_PANEL,
        apiType: 'image',
        model: 'fal::banana',
        quantity: 1,
        unit: 'image',
        maxFrozenCost: 1,
        action: 'IMAGE_PANEL',
        freezeId: 'freeze-2',
        modeSnapshot: 'ENFORCE',
        status: 'settled',
      },
    })
    expect(settled).toMatchObject({ status: 'settled' })
    expect(ledgerMock.rollbackFreeze).toHaveBeenCalledTimes(1)
  })

  it('prioritizes firstLastFrame.flModel over payload.videoModel when quoting video billing', () => {
    const info = buildDefaultTaskBillingInfo(TASK_TYPE.VIDEO_PANEL, {
      videoModel: 'kuaizi::doubao-seedance-1-5-pro',
      firstLastFrame: {
        flModel: 'kuaizi::doubao-seedance-2-5-260628',
        lastFrameImageUrl: 'images/last.png',
      },
    })
    expect(info).toMatchObject({
      billable: true,
      model: 'kuaizi::doubao-seedance-2-5-260628',
      metadata: expect.objectContaining({ generationMode: 'firstlastframe' }),
    })
  })

  it('distinguishes pollable namespaced externalIds from bare provider requestIds', () => {
    expect(isResumableAsyncExternalId('image-request-1')).toBe(false)
    expect(isResumableAsyncExternalId('req_123456')).toBe(false)
    expect(isResumableAsyncExternalId('')).toBe(false)
    expect(isResumableAsyncExternalId(null)).toBe(false)
    expect(isResumableAsyncExternalId('KUAIZI:VIDEO:prov:mod:task-1')).toBe(true)
    expect(isResumableAsyncExternalId('HUIMENGI:IMAGE:prov:mod:task-2')).toBe(true)
    expect(isResumableAsyncExternalId('OPENAI:VIDEO:prov:vid_1')).toBe(true)
  })
})
