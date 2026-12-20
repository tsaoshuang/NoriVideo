import { expect, it, vi } from 'vitest'
import { GET } from '@/app/api/system/availability/route'
import { availability } from '@/lib/system/maintenance'

vi.mock('@/lib/system/maintenance', () => ({ availability: vi.fn() }))

it('returns the current public phase without caching', async () => {
  vi.mocked(availability).mockResolvedValueOnce({ phase: 'normal' })
  const response = await GET()
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toEqual({ phase: 'normal' })
})

it('reports an unavailable status without exposing an internal failure', async () => {
  vi.mocked(availability).mockRejectedValueOnce(new Error('private details'))
  const response = await GET()
  expect(response.status).toBe(503)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toEqual({ phase: 'unavailable' })
})
