import { describe, expect, it } from 'vitest'
import { isSpokenDialogueLine } from '@/lib/video-repaint/storyboard-text'
import { hasHardcodedStoryboardPromptSource } from '@/lib/super-agent/llm-storyboard-pipeline'
import { readSnapshot, restoreRun, snapshotRun } from '@/lib/interactive/saves'
import type { StoryProgram } from '@/lib/interactive/types'
import type { StoryRun } from '@/lib/interactive/engine'

describe('Wave 4 feature module logic fixes', () => {
  it('filters stage cues, sound cues, headings, and bare timecodes out of spoken dialogue', () => {
    expect(isSpokenDialogueLine('儿子 (对口型·愤怒)：{你什么意思？}')).toBe(true)
    expect(isSpokenDialogueLine('画外音：雨越下越大。')).toBe(true)
    expect(isSpokenDialogueLine('△ 他猛地推开门：木屑四溅')).toBe(false)
    expect(isSpokenDialogueLine('（音效）雷声轰鸣：震动窗棂')).toBe(false)
    expect(isSpokenDialogueLine('(音效) 脚步声：渐近')).toBe(false)
    expect(isSpokenDialogueLine('### SH001 [00:00.0-00:02.0]')).toBe(false)
    expect(isSpokenDialogueLine('00:02.8 镜头切换')).toBe(false)
    expect(isSpokenDialogueLine('[时间：00:05] 切换')).toBe(false)
    expect(isSpokenDialogueLine('【旁注：非台词】')).toBe(false)
  })

  it('does not fall back to developer-local hardcoded docx paths when env var is unset', () => {
    if (!process.env.NORI_AGENT_HARDCODED_STORYBOARD_DOCX_PATH?.trim()) {
      expect(hasHardcodedStoryboardPromptSource()).toBe(false)
    }
  })

  it('persists and restores deferred beat pending target across StoryRunSnapshot', () => {
    const program = {
      title: '测试影游',
      aspectRatio: '9:16',
      variables: [],
      chapters: [{
        projectId: 'p1',
        title: '第一章',
        nodes: [
          { id: 'scene-1', kind: 'scene', title: '巷口', media: null, beats: [], effects: [] },
          { id: 'scene-2', kind: 'scene', title: '天台', media: null, beats: [], effects: [] },
        ],
        flows: [],
      }],
      endings: [],
      achievements: [],
      shop: { enabled: false, currencyVariableId: '', items: [] },
      playback: { speeds: [1] },
    } as unknown as StoryProgram
    const run: StoryRun = {
      mode: 'story',
      vars: {},
      stop: { kind: 'scene', projectId: 'p1', node: program.chapters[0].nodes[0] as never },
      trail: [{ projectId: 'p1', nodeId: 'scene-1', kind: 'scene', title: '巷口' }],
      pending: { nodeId: 'scene-2', label: '天台' },
    }

    const snap = snapshotRun(run)
    expect(snap?.pending).toEqual({ nodeId: 'scene-2', label: '天台' })
    const parsed = readSnapshot(JSON.parse(JSON.stringify(snap)))
    expect(parsed?.pending).toEqual({ nodeId: 'scene-2', label: '天台' })
    const restored = restoreRun(program, parsed!)
    expect(restored?.pending).toEqual({ nodeId: 'scene-2', label: '天台' })
  })
})
