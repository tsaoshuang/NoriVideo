import { describe, expect, it } from 'vitest'
import {
  compileSeedanceMentionPrompt,
  compileSeedancePromptForSubmission,
  compileWorkflowVideoPrompt,
  extractSeedanceVideoPromptBody,
  formatSeedancePromptForEditor,
  isSeedanceVideoPromptBody,
  resolveVideoReferenceSyntax,
  stripSeedancePromptAssetMentions,
  type SeedanceMentionReference,
  type SeedancePromptAsset,
} from '@/lib/novel-promotion/seedance-prompt-assets'

const assets: SeedancePromptAsset[] = [
  { kind: 'character', name: '苏晚卿' },
  { kind: 'location', name: '陆府小院' },
  { kind: 'prop', name: '陈阿婆留的银簪' },
]

describe('Seedance asset prompt conventions', () => {
  it('compiles @ asset mentions to bound 图N（名） form in content order', () => {
    const prompt = '@苏晚卿走进@陆府小院，握紧@陈阿婆留的银簪。'

    expect(compileSeedancePromptForSubmission(prompt, assets)).toBe(
      '图1（@图片1）是角色苏晚卿，后文出现 图1（苏晚卿） 时必须始终指代该资产，图2（@图片2）是场景陆府小院，后文出现 图2（陆府小院） 时必须始终指代该资产，图3（@图片3）是道具陈阿婆留的银簪，后文出现 图3（陈阿婆留的银簪） 时必须始终指代该资产\n图1（苏晚卿）走进图2（陆府小院），握紧图3（陈阿婆留的银簪）。',
    )
  })

  it('uses the real content-array index after de-duplicating same-name assets', () => {
    const prompt = '@苏晚卿离开@陆府小院，@Ava 站在 Avarice 标牌旁。'
    const orderedAssets: SeedancePromptAsset[] = [
      { kind: 'location', name: '陆府' },
      { kind: 'location', name: '陆府小院' },
      { kind: 'character', name: '苏晚卿' },
      { kind: 'character', name: '苏晚卿' },
      { kind: 'character', name: 'Ava' },
    ]

    expect(compileSeedancePromptForSubmission(prompt, orderedAssets)).toBe(
      '图1（@图片1）是场景陆府，后文出现 图1（陆府） 时必须始终指代该资产，图2（@图片2）是场景陆府小院，后文出现 图2（陆府小院） 时必须始终指代该资产，图3（@图片3）是角色苏晚卿，后文出现 图3（苏晚卿） 时必须始终指代该资产，图4（@图片4）是角色Ava，后文出现 图4（Ava） 时必须始终指代该资产\n图3（苏晚卿）离开图2（陆府小院），图4（Ava） 站在 Avarice 标牌旁。',
    )
  })

  it('converts bound forms, official image references and legacy names back to @ mentions for the UI', () => {
    expect(formatSeedancePromptForEditor(
      '图片1中的苏晚卿走进图片2所示的陆府小院，银簪仍在袖中。',
      assets,
    )).toBe('@苏晚卿走进@陆府小院，银簪仍在袖中。')
    expect(formatSeedancePromptForEditor(
      '图1（苏晚卿）走进图2（陆府小院）。',
      assets,
    )).toBe('@苏晚卿走进@陆府小院。')
    expect(formatSeedancePromptForEditor(
      '@图片1（苏晚卿）走进@图片2（陆府小院）。',
      assets,
    )).toBe('@苏晚卿走进@陆府小院。')
  })

  it('declares bound voices in their submitted audio order and links matching character image', () => {
    const submitted = compileSeedancePromptForSubmission('@苏晚卿看向@陆府小院。', assets, ['苏晚卿'])

    expect(submitted).toContain(
      '音频1是角色苏晚卿的声音（对应图1（苏晚卿）的音频参考）\n图1（苏晚卿）看向图2（陆府小院）。',
    )
  })

  it('removes UI markers for text/first-frame modes without reference assets', () => {
    expect(stripSeedancePromptAssetMentions('@苏晚卿在@陆府小院醒来。', assets))
      .toBe('苏晚卿在陆府小院醒来。')
    expect(stripSeedancePromptAssetMentions('无角色@的镜头')).toBe('无角色的镜头')
  })

  it('strips segment metadata, negative requirements and output parameters before generation', () => {
    const legacyPrompt = [
      'S01-SEG01',
      '◎ 参考资产',
      '◈ 视频提示词',
      '开场状态：',
      '环境：陆府小院，夜。',
      '苏晚卿：半躺在角落。',
      '',
      'Shot 1',
      'duration: 3.0s',
      '镜头：85mm 大特写，缓慢推近。',
      '画面：苏晚卿惊醒。',
      '光影：高反差侧逆光。',
      '【本分镜负面要求】 不要字幕。',
      '◈ 画风描述',
      '电影感。',
      '◎ 输出参数',
      '720p',
    ].join('\n')

    expect(extractSeedanceVideoPromptBody(legacyPrompt)).toBe([
      '开场状态：',
      '环境：陆府小院，夜。',
      '苏晚卿：半躺在角落。',
      '',
      'Shot 1',
      'duration: 3.0s',
      '镜头：85mm 大特写，缓慢推近。',
      '画面：苏晚卿惊醒。',
      '光影：高反差侧逆光。',
    ].join('\n'))
    expect(isSeedanceVideoPromptBody(legacyPrompt)).toBe(true)
  })

  it('keeps clean canonical bodies and only canonicalizes excess Shot spacing', () => {
    const body = '开场状态：\n环境：陆府小院。\n\n\nShot 1\nduration: 3s\n镜头：推近。\n画面：苏晚卿。\n光影：侧逆光。'
    expect(extractSeedanceVideoPromptBody(body)).toBe('开场状态：\n环境：陆府小院。\n\nShot 1\nduration: 3s\n镜头：推近。\n画面：苏晚卿。\n光影：侧逆光。')
    expect(isSeedanceVideoPromptBody(body)).toBe(true)
  })

  it('does not mistake incomplete prose for a canonical body', () => {
    expect(isSeedanceVideoPromptBody('开场状态：陆府小院，苏晚卿醒来。')).toBe(false)
    expect(extractSeedanceVideoPromptBody('苏晚卿在陆府小院醒来。')).toBe('苏晚卿在陆府小院醒来。')
  })

  it('removes fenced markdown and trailing negative requirements', () => {
    const body = extractSeedanceVideoPromptBody('```text\n开场状态：\n环境：陆府小院。\n\n【本分镜负面要求】\n不要字幕。\n```')
    expect(body).toBe('开场状态：\n环境：陆府小院。')
    expect(body).not.toContain('【本分镜负面要求】')
  })

  it('submits only the body and compiles its @ assets to bound image references', () => {
    const legacyPrompt = [
      'S01-SEG01',
      '◈ 视频提示词',
      '开场状态：',
      '环境：@陆府小院，夜。',
      '@苏晚卿：半躺在角落。',
      '',
      'Shot 1',
      'duration: 3.0s',
      '镜头：85mm 大特写，缓慢推近。',
      '画面：@苏晚卿握紧@陈阿婆留的银簪。',
      '光影：高反差侧逆光。',
      '【本分镜负面要求】 不要字幕。',
    ].join('\n')

    const submitted = compileSeedancePromptForSubmission(
      extractSeedanceVideoPromptBody(legacyPrompt),
      assets,
    )

    expect(submitted).toMatch(/环境：图2（陆府小院），夜。/u)
    expect(submitted).toContain('图1（苏晚卿）握紧图3（陈阿婆留的银簪）')
    expect(submitted).not.toContain('◈ 视频提示词')
    expect(submitted).not.toContain('【本分镜负面要求】')
  })

  it('keeps asset names inside quoted dialogue unbound in submission mode', () => {
    const submitted = compileSeedancePromptForSubmission('苏晚卿说“陆府小院很不错”。', assets)
    expect(submitted).toContain('图1（苏晚卿）说“陆府小院很不错”。')
    expect(submitted).not.toContain('说“图2（陆府小院）')
  })
})

describe('Seedance @mention compilation (production regressions)', () => {
  it('binds submitted image aliases and Unicode names with original-text boundaries', () => {
    const references = [
      { type: 'image', index: 1, names: [], fallbackNames: ['Lin Xia'], aliases: ['Xiaxia'], kind: 'character' },
      { type: 'image', index: 2, names: [], fallbackNames: ['İpek'], kind: 'character' },
    ] satisfies SeedanceMentionReference[]
    const { prompt } = compileSeedanceMentionPrompt('İİİ“Xiaxia，i\u0307pek”之后，Xiaxia 和 i\u0307pek 走进门。', references, { mediaReferences: true })
    expect(prompt).toContain('图1（@图片1）是角色Lin Xia')
    expect(prompt).toContain('图2（@图片2）是角色İpek')
    expect(prompt).toContain('İİİ“Xiaxia，i\u0307pek”之后，图1（Xiaxia） 和 图2（i\u0307pek） 走进门。')
  })

  it('prefers exact titles to aliases and leaves equally ranked aliases unbound', () => {
    const references = [
      { type: 'image', index: 1, names: [], fallbackNames: ['Lin Xia'], aliases: ['Xiaxia', 'Lin'] },
      { type: 'image', index: 2, names: [], fallbackNames: ['Xiaxia'], aliases: ['Lin'] },
    ] satisfies SeedanceMentionReference[]
    const { prompt } = compileSeedanceMentionPrompt('Xiaxia 和 Lin', references, { mediaReferences: true })
    const body = prompt.split('\n').slice(1).join('\n')
    expect(prompt).toContain('图1（@图片1）是资产Lin Xia')
    expect(prompt).toContain('图2（@图片2）是资产Xiaxia')
    expect(body).toBe('图2（Xiaxia） 和 Lin')
    expect(body).not.toContain('图1（')
  })

  it('does not bind single-character or numeric aliases after Unicode folding', () => {
    const { prompt } = compileSeedanceMentionPrompt('İ １２', [
      { type: 'image', index: 1, names: [], fallbackNames: ['角色'], aliases: ['İ', '１２'] },
    ], { mediaReferences: true })
    expect(prompt).toBe('图1（@图片1）是资产角色，后文出现 图1（角色） 时必须始终指代该资产\nİ １２')
  })
  const reference = (
    type: SeedanceMentionReference['type'],
    index: number,
    names: string[],
    fallbackNames: string[] = [],
    kind?: SeedanceMentionReference['kind'],
  ): SeedanceMentionReference => ({ type, index, names, fallbackNames, kind })

  it('binds bare asset names outside dialogue but never inside quotes (user example)', () => {
    const result = compileSeedanceMentionPrompt(
      '@外军军官在@荒漠沙地种棉花，@外军军官说“@荒漠沙地很不错”',
      [
        reference('image', 1, ['外军军官'], [], 'character'),
        reference('image', 2, ['荒漠沙地'], [], 'location'),
      ],
      { mediaReferences: true },
    )
    expect(result.prompt).toBe(
      '图1（@图片1）是角色外军军官，后文出现 图1（外军军官） 时必须始终指代该资产，图2（@图片2）是场景荒漠沙地，后文出现 图2（荒漠沙地） 时必须始终指代该资产\n图1（外军军官）在图2（荒漠沙地）种棉花，图1（外军军官）说“@荒漠沙地很不错”',
    )
    expect(result.unresolved).toEqual([])
  })

  it('binds bare names without any @ markers and shields 「」 and English-quote dialogue', () => {
    const result = compileSeedanceMentionPrompt(
      '外军军官在荒漠沙地种棉花，外军军官说「荒漠沙地很不错」，又用英文引号说"荒漠沙地真好"',
      [
        reference('image', 1, ['外军军官'], [], 'character'),
        reference('image', 2, ['荒漠沙地'], [], 'location'),
      ],
      { mediaReferences: true },
    )
    expect(result.prompt).toContain('图1（外军军官）在图2（荒漠沙地）种棉花')
    expect(result.prompt).toContain('说「荒漠沙地很不错」')
    expect(result.prompt).toContain('说"荒漠沙地真好"')
    expect(result.prompt).not.toContain('「图2')
    expect(result.prompt).not.toContain('"图2')
  })

  it('never lets a bare title claim the tail of a longer, unknown @mention', () => {
    const result = compileSeedanceMentionPrompt(
      '@女主_萧令仪 抬头看向萧令仪的倒影',
      [reference('image', 1, [], ['萧令仪'])],
      { mediaReferences: true },
    )
    expect(result.prompt).toBe(
      '图1（@图片1）是资产萧令仪，后文出现 图1（萧令仪） 时必须始终指代该资产\n@女主_萧令仪 抬头看向图1（萧令仪）的倒影',
    )
    expect(result.unresolved.map((item) => item.text)).toEqual(['女主_萧令仪'])
  })

  it('compiles editor-generated duplicate names to the submitted image position', () => {
    const result = compileSeedanceMentionPrompt(
      '@剪贴板素材-1·图片2 站在@剪贴板素材-1·图片1 身后',
      [
        reference('image', 1, ['剪贴板素材-1·图片1'], ['剪贴板素材-1']),
        reference('image', 2, ['剪贴板素材-1·图片2'], ['剪贴板素材-1']),
      ],
      { mediaReferences: true },
    )
    expect(result.prompt).toContain('图2（剪贴板素材-1·图片2） 站在图1（剪贴板素材-1·图片1） 身后')
    expect(result.unresolved).toEqual([])
  })

  it('compiles audio and video mentions only when those media are actually submitted', () => {
    const references = [
      reference('image', 1, ['蒙面人']),
      reference('audio', 1, ['蒙面人音色(1)']),
      reference('video', 1, ['打斗参考']),
    ]
    expect(compileSeedanceMentionPrompt('@蒙面人 模仿@打斗参考，用@蒙面人音色(1)说话', references, { mediaReferences: true }).prompt)
      .toContain('图1（蒙面人） 模仿视频1，用音频1说话')
    expect(compileSeedanceMentionPrompt('@蒙面人 用@蒙面人音色(1)说话', references, { mediaReferences: false }).prompt)
      .toBe('蒙面人 用蒙面人音色(1)说话')
  })

  it('never lets a voice title claim a character name in bare text (沈娇 production case)', () => {
    const references = [
      reference('image', 1, ['沈娇'], ['沈娇-59集'], 'character'),
      reference('image', 2, ['孟雨菲'], ['51-女主-吴欣琳'], 'character'),
      reference('audio', 1, ['沈娇音频'], ['沈娇']),
    ]
    const result = compileSeedanceMentionPrompt(
      '沈娇@沈娇-59集，沈娇音频@沈娇，孟雨菲@51-女主-吴欣琳，\n沈娇站在一旁看着姐姐，沈娇音频低沉。',
      references,
      { mediaReferences: true },
    )
    expect(result.prompt).toContain('图1（沈娇）站在一旁看着姐姐')
    expect(result.prompt).toContain('音频1是沈娇音频的声音')
    expect(result.prompt).not.toContain('音频1站在')
    expect(result.prompt).not.toContain('音频1音频')
    expect(result.unresolved).toEqual([])
  })

  it('keeps character text bound to the image even when the voice owns the exact name', () => {
    const references = [
      reference('image', 1, [], ['沈娇'], 'character'),
      reference('audio', 1, ['沈娇'], ['沈娇']),
    ]
    const result = compileSeedanceMentionPrompt(
      '沈娇@沈娇，沈娇音频@沈娇，\n沈娇掏出手机，沈娇说“我姐这么累”。',
      references,
      { mediaReferences: true },
    )
    expect(result.prompt).toContain('图1（沈娇）掏出手机')
    expect(result.prompt).toContain('说“我姐这么累”')
    expect(result.prompt).not.toContain('音频1掏出手机')
    expect(result.prompt).not.toContain('音频1音频')
  })

  it('binds an explicit voice @mention but leaves the same bare name for the image', () => {
    const references = [
      reference('image', 1, ['沈娇'], ['沈娇-59集'], 'character'),
      reference('audio', 1, ['沈娇音色'], ['沈娇']),
    ]
    const result = compileSeedanceMentionPrompt(
      '沈娇看着姐姐，用@沈娇音色说话',
      references,
      { mediaReferences: true },
    )
    expect(result.prompt).toContain('图1（沈娇）看着姐姐')
    expect(result.prompt).toContain('用音频1说话')
  })

  it('keeps @沈娇 on the voice when the image only carries 沈娇 as a title fallback', () => {
    const references = [
      reference('image', 1, ['沈娇-59集'], ['沈娇'], 'character'),
      reference('audio', 1, ['沈娇'], []),
    ]
    const result = compileSeedanceMentionPrompt(
      '沈娇看着姐姐，用@沈娇说话',
      references,
      { mediaReferences: true },
    )
    expect(result.prompt).toContain('图1（沈娇）看着姐姐')
    expect(result.prompt).toContain('用音频1说话')
    expect(result.prompt).not.toContain('用图1（沈娇）说话')
  })

  it('leaves bare video titles literal; only explicit @ binds 视频N', () => {
    const references = [
      reference('image', 1, ['蒙面人'], [], 'character'),
      reference('video', 1, ['打斗参考']),
    ]
    const result = compileSeedanceMentionPrompt(
      '蒙面人模仿打斗参考的动作，再@打斗参考一次',
      references,
      { mediaReferences: true },
    )
    expect(result.prompt).toContain('图1（蒙面人）模仿打斗参考的动作')
    expect(result.prompt).toContain('再视频1一次')
  })

  it('prefers the exact editor name over another reference whose title is the same', () => {
    const result = compileSeedanceMentionPrompt(
      '@林夏 回头',
      [reference('image', 1, [], ['林夏']), reference('image', 2, ['林夏'], ['林夏 定妆照'])],
      { mediaReferences: true },
    )
    expect(result.prompt).toContain('图2（林夏） 回头')
  })

  it('names the asset itself in declarations, dropping the editor ·图片/·音频 suffix and linking audio to image', () => {
    const result = compileSeedanceMentionPrompt(
      '@米娅·图片 看向远方，@米娅·音频 低声说话',
      [
        reference('image', 1, ['米娅·图片'], ['米娅']),
        reference('audio', 1, ['米娅·音频'], ['米娅']),
      ],
      { mediaReferences: true },
    )
    expect(result.prompt).toBe(
      '图1（@图片1）是资产米娅，后文出现 图1（米娅） 时必须始终指代该资产，音频1是米娅的声音（对应图1（米娅）的音频参考）\n图1（米娅·图片） 看向远方，音频1 低声说话',
    )
    expect(result.unresolved).toEqual([])
  })

  it('never doubles the @ marker in image declarations', () => {
    const result = compileSeedanceMentionPrompt(
      '@米娅·图片 回头',
      [reference('image', 1, ['米娅·图片'], ['米娅'])],
      { mediaReferences: true },
    )
    expect(result.prompt).toContain('图1（@图片1）是资产米娅')
    expect(result.prompt).not.toContain('@@')
  })

  it('keeps numbered editor labels intact because the suffix is their only identity', () => {
    const result = compileSeedanceMentionPrompt(
      '@剪贴板素材-1·图片2 站在@剪贴板素材-1·图片1 身后',
      [
        reference('image', 1, ['剪贴板素材-1·图片1'], ['剪贴板素材-1']),
        reference('image', 2, ['剪贴板素材-1·图片2'], ['剪贴板素材-1']),
      ],
      { mediaReferences: true },
    )
    expect(result.prompt).toContain('是资产剪贴板素材-1·图片1')
    expect(result.prompt).toContain('是资产剪贴板素材-1·图片2')
  })

  it('strips the ·音频 suffix from bound-voice declarations in submission mode and links matching image', () => {
    const submitted = compileSeedancePromptForSubmission('@苏晚卿看向@陆府小院。', assets, ['苏晚卿·音频'])
    expect(submitted).toContain('音频1是角色苏晚卿的声音（对应图1（苏晚卿）的音频参考）')
    expect(submitted).not.toContain('苏晚卿·音频的声音')
  })

  it('leaves pure-digit and single-character names out of bare binding but keeps explicit @', () => {
    const references = [reference('image', 1, ['1']), reference('image', 2, ['剑'])]
    const result = compileSeedanceMentionPrompt('时长2秒，9:16，镜头1，@1 出鞘，剑光一闪', references, { mediaReferences: true })
    expect(result.prompt).toContain('时长2秒，9:16，镜头1')
    expect(result.prompt).toContain('图1（1） 出鞘')
    expect(result.prompt).toContain('剑光一闪')
    expect(result.prompt).not.toContain('图2（剑）光')
  })

  it('does not rebind names already inside a written binding', () => {
    const result = compileSeedanceMentionPrompt(
      '图1（外军军官）站在荒漠沙地上',
      [reference('image', 1, ['外军军官']), reference('image', 2, ['荒漠沙地'])],
      { mediaReferences: true },
    )
    expect(result.prompt).toContain('图1（外军军官）站在图2（荒漠沙地）上')
    expect(result.prompt).not.toContain('图1（图1')
  })

  it('shields dialogue when a curly closing quote is missing (rest of paragraph stays literal)', () => {
    const result = compileSeedanceMentionPrompt(
      '外军军官说“荒漠沙地很不错\n荒漠沙地的全景镜头\n\n荒漠沙地全貌',
      [reference('image', 1, ['外军军官']), reference('image', 2, ['荒漠沙地'])],
      { mediaReferences: true },
    )
    expect(result.prompt).toContain('图1（外军军官）说“荒漠沙地很不错')
    expect(result.prompt).toContain('\n荒漠沙地的全景镜头')
    expect(result.prompt).toContain('图2（荒漠沙地）全貌')
  })

  it('shields only the current line when a straight closing quote is missing', () => {
    const result = compileSeedanceMentionPrompt(
      '外军军官说"荒漠沙地很不错\n荒漠沙地的全景镜头',
      [reference('image', 1, ['外军军官']), reference('image', 2, ['荒漠沙地'])],
      { mediaReferences: true },
    )
    expect(result.prompt).toContain('说"荒漠沙地很不错')
    expect(result.prompt).toContain('图2（荒漠沙地）的全景镜头')
  })

  it('never rewrites bare names or @mentions inside workflow curly-brace {dialogue} or 『dialogue』', () => {
    const refs = [
      reference('image', 1, ['曼妮'], [], 'character'),
      reference('image', 2, ['苏晚'], [], 'character'),
      reference('image', 3, ['陆总'], [], 'character'),
    ]
    const raw = '【主体】@曼妮 冷笑看向 @苏晚 。【音频】@曼妮 冷声开口：{就你？也配给陆总和 @陆总 上汤？}，又补了一句『陆总不会见你』<罐体轻响>'
    const result = compileSeedanceMentionPrompt(raw, refs, { mediaReferences: true })
    const body = result.prompt.split('\n').slice(1).join('\n')
    expect(body).toContain('【主体】图1（曼妮） 冷笑看向 图2（苏晚） 。')
    expect(body).toContain('【音频】图1（曼妮） 冷声开口：{就你？也配给陆总和 @陆总 上汤？}，又补了一句『陆总不会见你』')
    expect(body).not.toContain('图3（陆总）')
    // All submitted images stay declared in 1..N order by default; requireMentionedOnly omits unmentioned image 3.
    expect(result.prompt).toContain('图3（@图片3）是角色陆总')
    const omitted = compileSeedanceMentionPrompt(raw, refs, { mediaReferences: true, requireMentionedOnly: true })
    expect(omitted.prompt).not.toContain('图3（@图片3）')
    expect(result.unresolved).toEqual([])
  })

  it('declares every unmentioned attached image in exact 1..N index order so media indices never desync', () => {
    const result = compileSeedanceMentionPrompt(
      '镜头缓慢推进，@小宇 站在门前。',
      [
        reference('image', 1, ['风格参考图'], [], 'location'),
        reference('image', 2, ['小宇'], [], 'character'),
        reference('image', 3, [], ['神秘道具'], 'prop'),
      ],
      { mediaReferences: true },
    )
    const [header, body] = result.prompt.split('\n')
    expect(header).toBe(
      '图1（@图片1）是场景风格参考图，后文出现 图1（风格参考图） 时必须始终指代该资产，图2（@图片2）是角色小宇，后文出现 图2（小宇） 时必须始终指代该资产，图3（@图片3）是道具神秘道具，后文出现 图3（神秘道具） 时必须始终指代该资产',
    )
    expect(body).toBe('镜头缓慢推进，图2（小宇） 站在门前。')
  })

  it('indexes ·图片 stripped bare names and cleanly binds adjacent @X·图片是X forms', () => {
    const result = compileSeedanceMentionPrompt(
      '画面左侧@宋守灯·图片是宋守灯，右侧小央走向@小央·图片旁。',
      [
        reference('image', 1, ['小央·图片'], [], 'character'),
        reference('image', 5, ['宋守灯·图片'], [], 'character'),
        reference('audio', 1, ['宋守灯·音频'], [], undefined),
      ],
      { mediaReferences: true },
    )
    const [header, body] = result.prompt.split('\n')
    expect(header).toContain('图1（@图片1）是角色小央，后文出现 图1（小央） 时必须始终指代该资产')
    expect(header).toContain('图5（@图片5）是角色宋守灯，后文出现 图5（宋守灯） 时必须始终指代该资产')
    expect(header).toContain('音频1是宋守灯的声音（对应图5（宋守灯）的音频参考）')
    expect(body).toBe('画面左侧图5（宋守灯·图片）是图5（宋守灯），右侧图1（小央）走向图1（小央·图片）旁。')
    expect(result.unresolved).toEqual([])
  })

  it('scans directly adjacent bound expressions without skipping the second binding', () => {
    const result = compileSeedanceMentionPrompt(
      '图1（小央·图片）图2（宋守灯）站在小央和宋守灯面前',
      [
        reference('image', 1, ['小央·图片'], [], 'character'),
        reference('image', 2, ['宋守灯'], [], 'character'),
      ],
      { mediaReferences: true },
    )
    const body = result.prompt.split('\n').slice(1).join('\n')
    expect(body).toBe('图1（小央·图片）图2（宋守灯）站在图1（小央）和图2（宋守灯）面前')
  })

  it('compiles unified video prompts in reference mode and strips declarations/@mentions cleanly in frame modes', () => {
    const refs = [
      reference('image', 1, ['苏晚卿'], [], 'character'),
      reference('audio', 1, ['苏晚卿'], [], undefined),
    ]
    const compiled = compileWorkflowVideoPrompt(
      '@苏晚卿 在庭院说话，联系 test@example.com',
      refs,
      { mediaReferences: true },
    )
    expect(compiled.prompt).toBe(
      '图1（@图片1）是角色苏晚卿，后文出现 图1（苏晚卿） 时必须始终指代该资产，音频1是苏晚卿的声音（对应图1（苏晚卿）的音频参考）\n图1（苏晚卿） 在庭院说话，联系 test@example.com',
    )

    const frameMode = compileWorkflowVideoPrompt(
      '图1（@图片1）是角色苏晚卿，后文出现 图1（苏晚卿） 时必须始终指代该资产，音频1是苏晚卿的声音（对应图1（苏晚卿）的音频参考）\n图1（苏晚卿） 踢翻 @水桶，联系 test@example.com',
      refs,
      { mediaReferences: false },
    )
    expect(frameMode.prompt).toBe('苏晚卿 踢翻 水桶，联系 test@example.com')
  })

  it('keeps Wan 3.0 prompts natural without 图1 declarations, 图N（...） wrappers, or strict @ errors', () => {
    expect(resolveVideoReferenceSyntax('topenrouter::wan3.0-video')).toBe('wan')
    expect(resolveVideoReferenceSyntax('topenrouter::wan3.0-video-prime')).toBe('wan')
    expect(resolveVideoReferenceSyntax('huimengi::wan3.0-video')).toBe('wan')
    expect(resolveVideoReferenceSyntax('nori::wan3.0')).toBe('wan')
    expect(resolveVideoReferenceSyntax('nori::wan3.0-prime')).toBe('wan')
    expect(resolveVideoReferenceSyntax('topenrouter::doubao-seedance-2-5-260628')).toBe('seedance')

    const refs = [
      reference('image', 1, ['苏晚卿'], [], 'character'),
      reference('video', 1, ['运镜参考'], [], undefined),
      reference('audio', 1, ['苏晚卿'], [], undefined),
    ]
    const raw = '@苏晚卿 在庭院说话，模仿 @运镜参考，路过 @未知路人，联系 test@example.com'

    const wanWorkflow = compileWorkflowVideoPrompt(
      raw,
      refs,
      { mediaReferences: true, referenceSyntax: 'wan' },
    )
    expect(wanWorkflow).toEqual({
      prompt: '苏晚卿 在庭院说话，模仿 运镜参考，路过 未知路人，联系 test@example.com',
      unresolved: [],
    })
    expect(wanWorkflow.prompt).not.toContain('图1')
    expect(wanWorkflow.prompt).not.toContain('视频1')
    expect(wanWorkflow.prompt).not.toContain('音频1')

    const wanDirect = compileSeedanceMentionPrompt(
      raw,
      refs,
      { mediaReferences: true, referenceSyntax: 'wan' },
    )
    expect(wanDirect).toEqual({
      prompt: '苏晚卿 在庭院说话，模仿 运镜参考，路过 未知路人，联系 test@example.com',
      unresolved: [],
    })

    const legacyWanBound = compileWorkflowVideoPrompt(
      '图1是角色苏晚卿（对应后文 图1（苏晚卿）），音频1是苏晚卿的声音（对应图1（苏晚卿）的音频参考）\n图1（苏晚卿） 在庭院说话，@路人 走过，联系 test@example.com',
      refs,
      { mediaReferences: true, referenceSyntax: 'wan' },
    )
    expect(legacyWanBound).toEqual({
      prompt: '苏晚卿 在庭院说话，路人 走过，联系 test@example.com',
      unresolved: [],
    })

    const legacySeedanceBound = compileSeedanceMentionPrompt(
      '图1（@图片1）是角色苏晚卿，后文出现 图1（苏晚卿） 时必须始终指代该资产\n图1（苏晚卿） 在庭院说话，联系 test@example.com',
      refs,
      { mediaReferences: false, referenceSyntax: 'wan' },
    )
    expect(legacySeedanceBound).toEqual({
      prompt: '苏晚卿 在庭院说话，联系 test@example.com',
      unresolved: [],
    })

    const frameMode = compileWorkflowVideoPrompt(raw, refs, { mediaReferences: false, referenceSyntax: 'wan' })
    expect(frameMode).toEqual({
      prompt: '苏晚卿 在庭院说话，模仿 运镜参考，路过 未知路人，联系 test@example.com',
      unresolved: [],
    })
  })
})
