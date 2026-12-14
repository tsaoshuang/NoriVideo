type Entry = {
  value: string
  expiresAt: number
}

/**
 * Bounded in-memory TTL key-value fallback store for Redis outage tolerance.
 * Sweeps expired keys on write and evicts oldest entries when capacity is hit.
 */
export class BoundedTtlStore {
  private readonly store = new Map<string, Entry>()

  constructor(private readonly maxKeys = 5_000) {}

  private sweepAndEvictIfNeeded(key: string, now: number): void {
    if (this.store.has(key) || this.store.size < this.maxKeys) return
    for (const [entryKey, entry] of this.store.entries()) {
      if (entry.expiresAt <= now) {
        this.store.delete(entryKey)
      }
    }
    while (this.store.size >= this.maxKeys) {
      const oldestKey = this.store.keys().next().value
      if (!oldestKey) break
      this.store.delete(oldestKey)
    }
  }

  getEntry(key: string, now = Date.now()): Entry | null {
    const item = this.store.get(key)
    if (!item) return null
    if (item.expiresAt <= now) {
      this.store.delete(key)
      return null
    }
    return item
  }

  get(key: string, now = Date.now()): string | null {
    return this.getEntry(key, now)?.value ?? null
  }

  setWithExpiresAt(key: string, value: string, expiresAt: number, now = Date.now()): void {
    this.sweepAndEvictIfNeeded(key, now)
    this.store.set(key, { value, expiresAt })
  }

  set(key: string, value: string, ttlSec: number, now = Date.now()): void {
    this.setWithExpiresAt(key, value, now + ttlSec * 1000, now)
  }

  setNx(key: string, value: string, ttlSec: number, now = Date.now()): boolean {
    if (this.getEntry(key, now) !== null) return false
    this.set(key, value, ttlSec, now)
    return true
  }

  incr(key: string, ttlSec: number, now = Date.now()): number {
    const existing = this.getEntry(key, now)
    if (existing) {
      const next = Number(existing.value || 0) + 1
      this.store.set(key, { value: String(next), expiresAt: existing.expiresAt })
      return next
    }
    this.set(key, '1', ttlSec, now)
    return 1
  }

  delete(key: string): void {
    this.store.delete(key)
  }

  clear(): void {
    this.store.clear()
  }

  size(): number {
    return this.store.size
  }
}
