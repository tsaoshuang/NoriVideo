import { describe, expect, it } from 'vitest'
import {
  getConcurrencyGateSnapshot,
  withUserConcurrencyGate,
} from '@/lib/workers/user-concurrency-gate'

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve
    reject = nextReject
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks() {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

describe('user concurrency gate', () => {
  it('serializes same-scope work for the same user when limit is 1', async () => {
    const firstDone = deferred<void>()
    const events: string[] = []

    const first = withUserConcurrencyGate({
      scope: 'image',
      userId: 'user-1',
      limit: 1,
      run: async () => {
        events.push('first:start')
        await firstDone.promise
        events.push('first:end')
      },
    })

    const second = withUserConcurrencyGate({
      scope: 'image',
      userId: 'user-1',
      limit: 1,
      run: async () => {
        events.push('second:start')
        events.push('second:end')
      },
    })

    await flushMicrotasks()
    expect(events).toEqual(['first:start'])
    expect(getConcurrencyGateSnapshot()['image:user-1']).toEqual({ active: 1, queued: 1 })

    firstDone.resolve()
    await Promise.all([first, second])

    expect(events).toEqual([
      'first:start',
      'first:end',
      'second:start',
      'second:end',
    ])
    expect(getConcurrencyGateSnapshot()['image:user-1']).toBeUndefined()
  })

  it('supports analysis and voice scopes independently per user and per scope', async () => {
    const gateA = deferred<void>()
    const gateB = deferred<void>()
    const events: string[] = []

    const analysisTask = withUserConcurrencyGate({
      scope: 'analysis',
      userId: 'user-scope-test',
      limit: 1,
      run: async () => {
        events.push('analysis:start')
        await gateA.promise
      },
    })

    const voiceTask = withUserConcurrencyGate({
      scope: 'voice',
      userId: 'user-scope-test',
      limit: 1,
      run: async () => {
        events.push('voice:start')
        await gateB.promise
      },
    })

    await flushMicrotasks()
    expect(events).toEqual(['analysis:start', 'voice:start'])
    expect(getConcurrencyGateSnapshot()['analysis:user-scope-test']).toEqual({ active: 1, queued: 0 })
    expect(getConcurrencyGateSnapshot()['voice:user-scope-test']).toEqual({ active: 1, queued: 0 })

    gateA.resolve()
    gateB.resolve()
    await Promise.all([analysisTask, voiceTask])
  })

  it('clamps limits above MAX_WORKFLOW_CONCURRENCY (10) and queues in FIFO order', async () => {
    const blockers = Array.from({ length: 10 }, () => deferred<void>())
    const started: number[] = []

    const tasks = blockers.map((blocker, idx) =>
      withUserConcurrencyGate({
        scope: 'video',
        userId: 'user-clamp',
        limit: 99,
        run: async () => {
          started.push(idx)
          await blocker.promise
        },
      }),
    )

    const eleventh = withUserConcurrencyGate({
      scope: 'video',
      userId: 'user-clamp',
      limit: 99,
      run: async () => {
        started.push(10)
      },
    })

    await flushMicrotasks()
    expect(started).toHaveLength(10)
    expect(getConcurrencyGateSnapshot()['video:user-clamp']).toEqual({ active: 10, queued: 1 })

    blockers[0].resolve()
    await flushMicrotasks()
    expect(started).toContain(10)

    blockers.slice(1).forEach((b) => b.resolve())
    await Promise.all([...tasks, eleventh])
    expect(getConcurrencyGateSnapshot()['video:user-clamp']).toBeUndefined()
  })

  it('drains smoothly when limit is lowered mid-burst without exceeding the lowered limit', async () => {
    const burst = Array.from({ length: 4 }, () => deferred<void>())
    const queuedGate = deferred<void>()
    let activeNow = 0
    let maxObservedAfterLowering = 0
    let loweringActive = false
    const events: string[] = []

    const initialTasks = burst.map((b, i) =>
      withUserConcurrencyGate({
        scope: 'voice',
        userId: 'user-drain',
        limit: 4,
        run: async () => {
          activeNow += 1
          events.push(`init-${i}:start`)
          await b.promise
          activeNow -= 1
          events.push(`init-${i}:end`)
        },
      }),
    )

    await flushMicrotasks()
    expect(activeNow).toBe(4)

    loweringActive = true
    const loweredTasks = [0, 1, 2].map((i) =>
      withUserConcurrencyGate({
        scope: 'voice',
        userId: 'user-drain',
        limit: 2,
        run: async () => {
          activeNow += 1
          if (loweringActive) {
            maxObservedAfterLowering = Math.max(maxObservedAfterLowering, activeNow)
          }
          events.push(`low-${i}:start`)
          await queuedGate.promise
          activeNow -= 1
          events.push(`low-${i}:end`)
        },
      }),
    )

    await flushMicrotasks()
    expect(getConcurrencyGateSnapshot()['voice:user-drain']).toEqual({ active: 4, queued: 3 })

    // Finishing 1st -> active=3 (still >= 2, so lowered tasks remain queued)
    burst[0].resolve()
    await flushMicrotasks()
    expect(activeNow).toBe(3)
    expect(getConcurrencyGateSnapshot()['voice:user-drain']).toEqual({ active: 3, queued: 3 })

    // Finishing 2nd -> active=2 (still >= 2, so lowered tasks remain queued)
    burst[1].resolve()
    await flushMicrotasks()
    expect(activeNow).toBe(2)
    expect(getConcurrencyGateSnapshot()['voice:user-drain']).toEqual({ active: 2, queued: 3 })

    // Finishing 3rd -> active=1 < 2 -> low-0 wakes (active=2), low-1 stays queued!
    burst[2].resolve()
    await flushMicrotasks()
    expect(activeNow).toBe(2)
    expect(events).toContain('low-0:start')
    expect(events).not.toContain('low-1:start')
    expect(getConcurrencyGateSnapshot()['voice:user-drain']).toEqual({ active: 2, queued: 2 })

    // Finishing 4th -> active=1 < 2 -> low-1 wakes (active=2), low-2 stays queued!
    burst[3].resolve()
    await flushMicrotasks()
    expect(activeNow).toBe(2)
    expect(events).toContain('low-1:start')
    expect(events).not.toContain('low-2:start')
    expect(maxObservedAfterLowering).toBeLessThanOrEqual(2)

    queuedGate.resolve()
    await Promise.all([...initialTasks, ...loweredTasks])
    expect(events.indexOf('low-0:start')).toBeLessThan(events.indexOf('low-1:start'))
    expect(events.indexOf('low-1:start')).toBeLessThan(events.indexOf('low-2:start'))
    expect(getConcurrencyGateSnapshot()['voice:user-drain']).toBeUndefined()
  })

  it('releases slot on error and rejects invalid non-positive limits', async () => {
    await expect(
      withUserConcurrencyGate({
        scope: 'analysis',
        userId: 'user-err',
        limit: 0,
        run: async () => 'nope',
      }),
    ).rejects.toThrow('WORKFLOW_CONCURRENCY_INVALID')

    await expect(
      withUserConcurrencyGate({
        scope: 'analysis',
        userId: 'user-err',
        limit: Number.NaN,
        run: async () => 'nope',
      }),
    ).rejects.toThrow('WORKFLOW_CONCURRENCY_INVALID')

    await expect(
      withUserConcurrencyGate({
        scope: 'analysis',
        userId: 'user-err',
        limit: 1,
        run: async () => {
          throw new Error('boom')
        },
      }),
    ).rejects.toThrow('boom')

    expect(getConcurrencyGateSnapshot()['analysis:user-err']).toBeUndefined()

    const afterError = await withUserConcurrencyGate({
      scope: 'analysis',
      userId: 'user-err',
      limit: 1,
      run: async () => 'ok',
    })
    expect(afterError).toBe('ok')
  })
})
