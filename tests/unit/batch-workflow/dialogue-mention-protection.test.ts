import { describe, expect, it } from 'vitest'
import {
  reconcileShotAssetMentions,
  stripAssetMentionsInDialogue,
} from '@/lib/batch-workflow/types'
import { compileSeedanceMentionPrompt, type SeedanceMentionReference } from '@/lib/novel-promotion/seedance-prompt-assets'

describe('batch-workflow spoken dialogue asset mention protection', () => {
  const s3Assets = [
    { id: 'char_manni', name: '曼妮', aliases: ['曼妮姐'] },
    { id: 'char_suwan', name: '苏晚', aliases: ['帮厨'] },
    { id: 'char_lu', name: '陆总', aliases: ['陆先生'] },
    { id: 'loc_kitchen', name: '豪宅开放式厨房', aliases: ['厨房'] },
    { id: 'prop_soup', name: '保温汤罐', aliases: [] },
  ]

  it('ignores @mentions inside {dialogue} and quotes when reconciling referencedAssetIds', () => {
    const prompt = [
      '【主体】在 @豪宅开放式厨房 内，@曼妮 将 @保温汤罐 推到 @苏晚 面前。',
      '【音频】@曼妮 冷声开口：{就你？也配给 @陆总 上汤？}又讥讽道“@陆先生 绝不会见你”<罐体轻响与衣料摩擦声>，no music, no subtitles',
    ].join('')

    const reconciled = reconcileShotAssetMentions(prompt, s3Assets)
    expect(reconciled.referencedAssetIds).toEqual([
      'loc_kitchen',
      'char_manni',
      'prop_soup',
      'char_suwan',
    ])
    expect(reconciled.referencedAssetIds).not.toContain('char_lu')
    expect(reconciled.referencedAssetNames).not.toContain('陆总')
  })

  it('strips @ before known asset names inside {dialogue} while preserving visual @mentions outside', () => {
    const prompt = '【主体】@曼妮 指向 @苏晚 。【音频】@曼妮 冷声开口：{就你？也配给 @陆总 上汤？}<罐体轻响>'
    const stripped = stripAssetMentionsInDialogue(prompt, s3Assets)

    expect(stripped.videoPrompt).toBe(
      '【主体】@曼妮 指向 @苏晚 。【音频】@曼妮 冷声开口：{就你？也配给 陆总 上汤？}<罐体轻响>',
    )
    expect(stripped.strippedAssetIds).toEqual(['char_lu'])
  })

  it('keeps an asset bound when it appears visually outside dialogue AND is spoken inside {dialogue}', () => {
    const prompt = '【主体】@陆总 站在门口看着 @曼妮 。【音频】@曼妮 笑着说：{欢迎 @陆总 回来！}'
    const stripped = stripAssetMentionsInDialogue(prompt, s3Assets)
    const reconciled = reconcileShotAssetMentions(stripped.videoPrompt, s3Assets)

    expect(stripped.videoPrompt).toBe('【主体】@陆总 站在门口看着 @曼妮 。【音频】@曼妮 笑着说：{欢迎 陆总 回来！}')
    expect(reconciled.referencedAssetIds).toEqual(['char_lu', 'char_manni'])

    // Even when 陆总 IS submitted as 图1 because he appears on screen, spoken dialogue must stay natural Chinese.
    const refs: SeedanceMentionReference[] = [
      { type: 'image', index: 1, names: ['陆总'], aliases: ['陆先生'], kind: 'character' },
      { type: 'image', index: 2, names: ['曼妮'], aliases: ['曼妮姐'], kind: 'character' },
    ]
    const compiled = compileSeedanceMentionPrompt(stripped.videoPrompt, refs, { mediaReferences: true })
    expect(compiled.prompt).toContain('【主体】图1（陆总） 站在门口看着 图2（曼妮） 。')
    expect(compiled.prompt).toContain('【音频】图2（曼妮） 笑着说：{欢迎 陆总 回来！}')
    expect(compiled.prompt).not.toContain('{欢迎 图1')
    expect(compiled.unresolved).toEqual([])
  })
})
