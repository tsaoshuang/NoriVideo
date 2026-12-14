/**
 * Sorts canvas DB rows ascending by `createdAt` in JS memory and strips
 * `createdAt` from the returned objects.
 *
 * Avoids MySQL `ORDER BY createdAt ASC` filesorts over wide JSON `data`
 * columns, which otherwise trigger MySQL error 1038 (`Out of sort memory`)
 * whenever a single node's JSON payload approaches `sort_buffer_size`.
 */
export function sortAndStripCreatedAt<T extends object>(
  rows: readonly T[],
): Array<Omit<T, 'createdAt'>> {
  const toMs = (value: unknown): number => {
    if (value instanceof Date) return value.getTime()
    if (typeof value === 'string') {
      const parsed = Date.parse(value)
      return Number.isFinite(parsed) ? parsed : 0
    }
    return 0
  }
  return [...rows]
    .sort((a, b) => toMs((a as { createdAt?: unknown }).createdAt) - toMs((b as { createdAt?: unknown }).createdAt))
    .map((row) => {
      const { createdAt: _createdAt, ...rest } = row as T & { createdAt?: unknown }
      return rest as Omit<T, 'createdAt'>
    })
}
