import { expect, it } from 'vitest'
import { boardWarnings, containsQuote, readChecks, readDirections, readFixes, readyEdits, patchedShots } from '@/lib/batch-workflow/board-direction'
import { assertStoryboardCoverage } from '@/lib/batch-workflow/quality'

const shots=[{shotIndex:1,videoPrompt:'走到门边，右手持杯，轻声说“请进房间”，镜尾背对窗户。',durationSec:8},{shotIndex:2,videoPrompt:'左手把杯放回桌面，朝门外望去。',durationSec:5}] as any
const item={stageOutputs:{storyboard:{shots}}} as any
it('finds adjacent hand differences and respects explicit handovers',()=>{
  expect(boardWarnings(shots).join()).toContain('「杯」')
  expect(boardWarnings([shots[0],{...shots[1],videoPrompt:'换手后，'+shots[1].videoPrompt}])).toEqual([])
})
const plans = ['明早去看日出。', '请记得带雨伞。', '我们明天见。'].map((quote,i) => ({
  start:i+1,end:i+1,opening:'门前',closing:'屋里',design:'近景',quote,
}))
const segments = plans.map(({start,end,quote}) => ({ start,end,units:[{ dialogueLines:[{speaker:'门外的旅客',text:`“${quote}”`}] }] }))
it('accepts plans without quote and validates opening/closing/design and ordered ranges',()=>{
  const noQuotePlans = plans.map(({ start, end, opening, closing, design }) => ({ start, end, opening, closing, design }))
  expect(readDirections({plan:noQuotePlans},segments)).toEqual(noQuotePlans)
  expect(readDirections({plan:[{...plans[0],quote:'任意跨段或改写引文'},plans[1],plans[2]]},segments)).toHaveLength(3)
  const ranges=[{start:3,end:4,units:[{visualAction:'He opens the door'}]}]
  const row={start:3,end:4,opening:'Hallway',closing:'Bedroom',design:'close up'}
  expect(readDirections({plan:[row]},ranges)).toEqual([row])
  for (const bad of [{start:1},{design:''},{opening:''}]) expect(()=>readDirections({plan:[{...row,...bad}]},ranges)).toThrow()
})
it('checks shot result and finding without brittle half-prompt substring locking',()=>{
  const c={shot:1,result:'pass',opening:'任意开场简述',closing:'任意收尾简述',finding:'站位与前镜关系明确'}
  expect(readChecks({checks:[c]},shots).map(x=>x.result)).toEqual(['pass','unknown'])
  expect(readChecks({checks:[c,c]},shots)[0].result).toBe('unknown')
  expect(readChecks({checks:[{...c,opening:'背对窗户'}]},shots)[0].result).toBe('pass')
  expect(readChecks({checks:[{...c,finding:'ok'}]},shots)[0].result).toBe('unknown')
  expect(readyEdits({edits:[{shot:1}],checks:[c],verified:readChecks({checks:[c]},shots)} as any)).toBe(false)
})
it('skips single invalid edits in readFixes, enforces product rules only in commerce mode, and keeps original intact',()=>{
  const safe={shot:1,before:'右手持杯',after:'左手持杯'}
  const commerceItem = {
    inputPayload: { stageParamsOverride: { script_rewrite: { isCommerceVideo: true, selectedSourceProducts: ['紫菜虾皮汤料罐'] } } },
    stageStates: { script_rewrite: { status: 'approved' } },
    stageOutputs: {
      script_analysis: { fullScriptText: '拿起这款紫菜虾皮汤料罐展示，点小黄车下单只要9块9。' },
      script_rewrite: { scenes: [{ sceneIndex: 1, visualAction: '展示紫菜虾皮汤料罐', dialogue: '下单紫菜虾皮汤料罐只要9块9' }] },
      storyboard: { shots },
    },
  } as unknown as Parameters<typeof readFixes>[1]
  for (const bad of [{shot:2},{before:'请进房间'},{after:'@花瓶'},{after:'字幕出现'}]) {
    expect(()=>readFixes({edits:[{...safe,...bad}]},item,[1])).toThrow()
    expect(readFixes({edits:[{...safe,...bad},safe]},item,[1,3])).toEqual([safe])
  }
  expect(()=>readFixes({edits:[{...safe,after:'价格九块'}]},commerceItem,[1])).toThrow()
  expect(readFixes({edits:[{...safe,after:'价格九块'}]},item,[1])).toEqual([{...safe,after:'价格九块'}])
  const next=patchedShots(shots,readFixes({edits:[safe]},item,[1]))
  expect(next[1]).toBe(shots[1]);expect(next[0].videoPrompt).toContain('左手持杯');expect(shots[0].videoPrompt).toContain('右手持杯')
})
it('normalizes quote styles, full-width punctuation and whitespace in containsQuote while rejecting fabrications', () => {
  const unit = {
    dialogueLines: [{ speaker: '林小满', text: '“钱会断，账不会。”' }],
    visualAction: '她轻轻打开了桌上的账本',
  }
  expect(containsQuote(unit, '「钱会断，账不会。」')).toBe(true)
  expect(containsQuote(unit, '“钱会断, 账不会.”')).toBe(true)
  expect(containsQuote(unit, '她轻轻 打开了 桌上的账本')).toBe(true)
  expect(containsQuote(unit, '完全编造的台词')).toBe(false)
  expect(containsQuote(unit, '钱会')).toBe(false)
})

it('soft-warns when 1-2 internal beats omit sceneEndIndex while still blocking truncated or large gaps', () => {
  const warnings: string[] = []
  expect(() =>
    assertStoryboardCoverage({
      shots: [
        { sceneIndex: 1, durationSec: 6 },
        { sceneIndex: 3, durationSec: 6 },
        { sceneIndex: 4, durationSec: 6 },
        { sceneIndex: 5, durationSec: 6 },
      ],
      expectedUnitIndices: [1, 2, 3, 4, 5],
      requireExplicitCoverage: true,
      truncated: false,
      warnings,
    }),
  ).not.toThrow()
  expect(warnings).toHaveLength(1)
  expect(warnings[0]).toContain('第 2 场')

  expect(() =>
    assertStoryboardCoverage({
      shots: [{ sceneIndex: 1, durationSec: 6 }],
      expectedUnitIndices: [1, 2, 3, 4, 5],
      requireExplicitCoverage: true,
      truncated: true,
    }),
  ).toThrow(/截断|未覆盖/)
})
