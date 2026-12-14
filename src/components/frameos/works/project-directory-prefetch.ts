import type { Session } from 'next-auth'
import { fetchAllWorks } from './fetch-all-works'

export function projectDirectoryScope(user?: Session['user']) {
  if (!user?.id) return ''
  return JSON.stringify([user.id, user.workspaceOwnerId, user.workspaceMode, user.role, user.permissions])
}

type Directory = Awaited<ReturnType<typeof fetchAllWorks>>
let pending: { scope: string; controller: AbortController; result: Promise<Directory | null>; timer: ReturnType<typeof setTimeout> } | undefined

// A single handoff from the canvas link to the project page, never persisted.
export function prefetchProjectDirectory(scope: string) {
  if (!scope || pending?.scope === scope) return
  if (pending) {
    clearTimeout(pending.timer)
    pending.controller.abort()
  }
  const controller = new AbortController()
  const timer = setTimeout(() => {
    if (pending?.controller === controller) pending = undefined
    controller.abort()
  }, 4000)
  const result = fetchAllWorks({ pageSize: 50, signal: controller.signal }).catch(() => null)
  pending = { scope, controller, timer, result }
}

export async function takeProjectDirectory(scope: string, signal: AbortSignal) {
  const entry = pending
  if (!entry || entry.scope !== scope || signal.aborted) return null
  pending = undefined
  clearTimeout(entry.timer)
  const abort = () => entry.controller.abort()
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await entry.result
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
