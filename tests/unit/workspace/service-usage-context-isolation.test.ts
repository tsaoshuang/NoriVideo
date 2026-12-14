import { beforeEach, describe, expect, it, vi } from 'vitest'

const createdRows = vi.hoisted(() => [] as Array<Record<string, unknown>>)

vi.mock('@/lib/prisma', () => ({
  prisma: {
    serviceUsageRecord: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        createdRows.push(data)
        return { id: BigInt(createdRows.length), ...data }
      }),
      findMany: vi.fn(async () => []),
    },
  },
}))

import { getLogContext, withLogContext } from '@/lib/logging/context'
import { recordServiceUsage } from '@/lib/platform-services/usage'

describe('Async worker log context isolation & explicit user attribution', () => {
  beforeEach(() => {
    createdRows.length = 0
  })

  it('keeps withLogContext isolated across concurrent async tasks', async () => {
    const observed: Array<{ label: string; userId?: string; projectId?: string }> = []

    await Promise.all([
      withLogContext({ userId: 'user-a', projectId: 'proj-a', taskId: 'task-a' }, async () => {
        await new Promise((r) => setTimeout(r, 20))
        const ctx = getLogContext()
        observed.push({ label: 'a', userId: ctx.userId, projectId: ctx.projectId })
      }),
      withLogContext({ userId: 'user-b', projectId: 'proj-b', taskId: 'task-b' }, async () => {
        await new Promise((r) => setTimeout(r, 5))
        const ctx = getLogContext()
        observed.push({ label: 'b', userId: ctx.userId, projectId: ctx.projectId })
      }),
    ])

    const a = observed.find((x) => x.label === 'a')
    const b = observed.find((x) => x.label === 'b')
    expect(a).toEqual({ label: 'a', userId: 'user-a', projectId: 'proj-a' })
    expect(b).toEqual({ label: 'b', userId: 'user-b', projectId: 'proj-b' })
    expect(getLogContext().userId).toBeUndefined()
  })

  it('prioritizes explicit input.userId over ambient logContext.userId when recording service usage', async () => {
    await withLogContext({ userId: 'wrong-ambient-user', projectId: 'wrong-proj' }, async () => {
      await recordServiceUsage({
        provider: 'topenrouter',
        modelKey: 'topenrouter::doubao-seedance-2-5-260628',
        serviceType: 'video',
        operation: 'toolbox_video:video-input',
        userId: 'actual-task-actor',
        projectId: 'actual-project',
        units: 27,
      })
    })

    expect(createdRows).toHaveLength(1)
    expect(createdRows[0]).toMatchObject({
      userId: 'actual-task-actor',
      projectId: 'actual-project',
      modelKey: 'topenrouter::doubao-seedance-2-5-260628',
    })
  })
})
