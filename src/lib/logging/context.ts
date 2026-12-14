import type { LogContext } from './types'
type AsyncStorageLike<T> = {
  run<R>(store: T, callback: () => R): R
  getStore(): T | undefined
  enterWith(store: T): void
}

function createLogContextStorage(): AsyncStorageLike<LogContext> | null {
  if (typeof window !== 'undefined' && typeof process === 'undefined') return null
  try {
    const getBuiltin = (process as typeof process & {
      getBuiltinModule?: (id: string) => unknown
    }).getBuiltinModule
    if (typeof getBuiltin === 'function') {
      const builtin = getBuiltin('node:async_hooks') as {
        AsyncLocalStorage?: new <T>() => AsyncStorageLike<T>
      } | undefined
      if (builtin?.AsyncLocalStorage) {
        return new builtin.AsyncLocalStorage<LogContext>()
      }
    }

    const runtime = globalThis as typeof globalThis & {
      __non_webpack_require__?: (id: string) => unknown
    }
    const fallbackRequire = new Function('return typeof require !== "undefined" ? require : null')() as
      | ((id: string) => unknown)
      | null
    const requireFn = runtime.__non_webpack_require__ || fallbackRequire
    if (!requireFn) return null

    const asyncHooks = requireFn('async' + '_hooks') as {
      AsyncLocalStorage: new <T>() => AsyncStorageLike<T>
    }
    return new asyncHooks.AsyncLocalStorage<LogContext>()
  } catch {
    return null
  }
}

const logContextStorage = createLogContextStorage()

function getCurrentContext(): LogContext {
  // Never share a module-global mutable fallback across concurrent tasks:
  // when AsyncLocalStorage is unavailable, return an isolated empty context.
  return logContextStorage?.getStore() || {}
}

export function withLogContext<T>(context: LogContext, fn: () => Promise<T>): Promise<T>
export function withLogContext<T>(context: LogContext, fn: () => T): T
export function withLogContext<T>(context: LogContext, fn: () => T | Promise<T>): T | Promise<T> {
  const merged = { ...getCurrentContext(), ...context }
  if (logContextStorage) {
    return logContextStorage.run(merged, fn)
  }
  return fn()
}

export function getLogContext(): LogContext {
  return getCurrentContext()
}

export function setLogContext(context: Partial<LogContext>): void {
  const merged = {
    ...getCurrentContext(),
    ...context,
  }

  if (logContextStorage) {
    logContextStorage.enterWith(merged)
  }
}
