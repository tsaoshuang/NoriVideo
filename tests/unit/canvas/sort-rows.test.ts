import { describe, expect, it } from 'vitest'
import { sortAndStripCreatedAt } from '@/lib/canvas/sort-rows'

describe('sortAndStripCreatedAt', () => {
  it('sorts rows ascending by Date or ISO string createdAt and removes createdAt', () => {
    const input = [
      { id: 'c', createdAt: new Date('2026-11-30T10:00:03.000Z'), payload: 3 },
      { id: 'a', createdAt: '2026-11-30T10:00:01.000Z', payload: 1 },
      { id: 'b', createdAt: new Date('2026-11-30T10:00:02.000Z'), payload: 2 },
    ]
    const result = sortAndStripCreatedAt(input)
    expect(result).toEqual([
      { id: 'a', payload: 1 },
      { id: 'b', payload: 2 },
      { id: 'c', payload: 3 },
    ])
    expect('createdAt' in result[0]).toBe(false)
  })

  it('preserves original order when createdAt is omitted (unit test mocks)', () => {
    const input = [{ id: 'first' }, { id: 'second' }, { id: 'third' }]
    expect(sortAndStripCreatedAt(input)).toEqual([
      { id: 'first' },
      { id: 'second' },
      { id: 'third' },
    ])
  })
})
