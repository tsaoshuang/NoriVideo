import { MAX_WORKFLOW_CONCURRENCY } from '@/lib/workflow-concurrency'

export type ConcurrencyScope = 'image' | 'video' | 'analysis' | 'voice'

interface WaitingEntry {
  limit: number
  resolve: () => void
}

interface GateState {
  active: number
  waitingResolvers: Array<WaitingEntry>
}

const gateStateMap = new Map<string, GateState>()

function getGateState(key: string): GateState {
  const existing = gateStateMap.get(key)
  if (existing) return existing
  const created: GateState = { active: 0, waitingResolvers: [] }
  gateStateMap.set(key, created)
  return created
}

function cleanupGateStateIfIdle(key: string) {
  const state = gateStateMap.get(key)
  if (!state) return
  if (state.active === 0 && state.waitingResolvers.length === 0) {
    gateStateMap.delete(key)
  }
}

function normalizeGateLimit(limit: number): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) {
    throw new Error(`WORKFLOW_CONCURRENCY_INVALID: ${limit}`)
  }
  const floored = Math.floor(limit)
  if (floored <= 0) {
    throw new Error(`WORKFLOW_CONCURRENCY_INVALID: ${limit}`)
  }
  return Math.min(floored, MAX_WORKFLOW_CONCURRENCY)
}

async function acquireSlot(key: string, limit: number): Promise<void> {
  const effectiveLimit = normalizeGateLimit(limit)
  const state = getGateState(key)

  if (state.waitingResolvers.length === 0 && state.active < effectiveLimit) {
    state.active += 1
    return
  }

  await new Promise<void>((resolve) => {
    state.waitingResolvers.push({ limit: effectiveLimit, resolve })
  })
}

function releaseSlot(key: string) {
  const state = gateStateMap.get(key)
  if (!state) return

  // Always decrement first so if an admin lowers a user's limit mid-burst,
  // active count smoothly drains down to <= the queued waiter's lowered limit.
  state.active = Math.max(0, state.active - 1)

  while (state.waitingResolvers.length > 0 && state.active < state.waitingResolvers[0].limit) {
    const nextEntry = state.waitingResolvers.shift()
    if (!nextEntry) break
    state.active += 1
    nextEntry.resolve()
  }

  cleanupGateStateIfIdle(key)
}

export function getConcurrencyGateSnapshot(): Record<string, { active: number; queued: number }> {
  const snapshot: Record<string, { active: number; queued: number }> = {}
  for (const [key, state] of gateStateMap.entries()) {
    snapshot[key] = {
      active: state.active,
      queued: state.waitingResolvers.length,
    }
  }
  return snapshot
}

export async function withUserConcurrencyGate<T>(input: {
  scope: ConcurrencyScope
  userId: string
  limit: number
  run: () => Promise<T>
}): Promise<T> {
  const effectiveLimit = normalizeGateLimit(input.limit)
  const key = `${input.scope}:${input.userId}`
  await acquireSlot(key, effectiveLimit)
  try {
    return await input.run()
  } finally {
    releaseSlot(key)
  }
}
