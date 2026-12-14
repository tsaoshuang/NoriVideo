import { describe, expect, it } from 'vitest'
import { resolveAutoWorkName } from '@/lib/batch-workflow/auto-name'

const now = new Date(2026, 10, 30, 14, 5)

describe('resolveAutoWorkName', () => {
  it('prefers what the user typed and caps it at 40 characters', () => {
    expect(resolveAutoWorkName({ typed: '  我的片子 ', videoTitle: 'x.mp4', now })).toBe('我的片子')
    expect(resolveAutoWorkName({ typed: 'a'.repeat(60), now })).toHaveLength(40)
  })

  it('treats whitespace-only typed text as empty', () => {
    expect(resolveAutoWorkName({ typed: '   ', videoTitle: '同款口播.mp4', now })).toBe('同款口播')
  })

  it('uses the video title without its extension', () => {
    expect(resolveAutoWorkName({ videoTitle: '同款口播.MP4', now })).toBe('同款口播')
    expect(resolveAutoWorkName({ videoTitle: '无扩展名', now })).toBe('无扩展名')
  })

  it('uses the first meaningful script line, stripped of brackets and capped at 16', () => {
    expect(resolveAutoWorkName({ script: '\n\n【客厅·傍晚】\n林晚推门而入', now })).toBe('客厅·傍晚')
    expect(resolveAutoWorkName({ script: '一二三四五六七八九十一二三四五六七八九十', now })).toHaveLength(16)
  })

  it('falls back to a timestamp name', () => {
    expect(resolveAutoWorkName({ now })).toBe('新视频 11-30 14:05')
    expect(resolveAutoWorkName({ script: '   \n  ', videoTitle: '', now })).toBe('新视频 11-30 14:05')
  })
})
