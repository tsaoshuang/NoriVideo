import { describe, expect, it } from 'vitest'
import { originalProducts, verifyProducts } from '@/lib/batch-workflow/product-protection'
import {
  classifyScriptRewriteAction,
  requiredReferences,
  selectReferencesForScriptRewriteStep,
  stageEngine,
} from '@/lib/batch-workflow/stage-engine'
import type { WorkflowSkillDTO } from '@/lib/batch-workflow/types'

const skill = { stage: 'script_rewrite', persistedPackage: true, packageOrigin: 'stored',
  skillPackage: { files: { 'SKILL.md': 'x', 'references/rules.md': 'x' } } } as unknown as WorkflowSkillDTO

describe('manual package execution', () => {
  it('keeps explicit prompt, auto mode and generated packages outside the agent', () => {
    expect(stageEngine(skill, 'script_rewrite', undefined, true)).toBe('package_agent')
    expect(stageEngine(skill, 'script_rewrite', 'system_prompt', true)).toBe('system_prompt')
    expect(stageEngine(skill, 'script_rewrite', undefined, false)).toBe('legacy')
    expect(stageEngine({ ...skill, packageOrigin: 'generated' }, 'script_rewrite', undefined, true)).toBe('legacy')
    expect(stageEngine({ ...skill, persistedPackage: false }, 'script_rewrite', undefined, true)).toBe('legacy')
    expect(stageEngine(skill, 'storyboard', 'skill_package', true)).toBe('legacy')
  })
  it('keeps reading order and leaves optional files on demand', () => {
    expect(requiredReferences('强制先读取 `references/z.md`，再读取 `references/a.md`。按需 references/b.md；必读 references/a.md')).toEqual(['references/z.md','references/a.md'])
  })
  it('classifies bible_structure_repair and bible_product_repair as lightweight json_repair with zero injected references', () => {
    expect(classifyScriptRewriteAction('batch-workflow.script_rewrite.bible')).toBe('bible')
    expect(classifyScriptRewriteAction('batch-workflow.script_rewrite.bible_structure_repair')).toBe('json_repair')
    expect(classifyScriptRewriteAction('batch-workflow.script_rewrite.bible_product_repair')).toBe('json_repair')
    expect(classifyScriptRewriteAction('batch-workflow.script_rewrite.g1_1')).toBe('review')
    expect(classifyScriptRewriteAction('batch-workflow.script_rewrite.chunk_1')).toBe('chunk')

    const paths = [
      'SKILL.md',
      'references/logical-continuity-and-causality.md',
      'references/story-product-integration.md',
      'references/duration-and-pacing.md',
      'references/quality-review.md',
    ]
    expect(selectReferencesForScriptRewriteStep(paths, 'json_repair', true)).toEqual([])
    expect(selectReferencesForScriptRewriteStep(paths.slice(0, 2), 'json_repair', false)).toEqual([])
    expect(selectReferencesForScriptRewriteStep(paths, 'bible', true)).toContain('references/story-product-integration.md')
  })
})

describe('S2 source merchandise', () => {
  const script = '买一盘梅菜扣肉。今天做梅菜扣肉，端出梅菜扣肉。撕开一袋清香蒸炒酱。拿起这款清香蒸炒酱。手拿清香蒸炒酱，点小黄车下单。'
  const names = originalProducts(script)
  it('tracks the product and the demo independently and avoids ordinary scripts', () => {
    expect(names).toEqual(['梅菜扣肉','清香蒸炒酱'])
    expect(originalProducts('端来一盘水果，孩子吃水果，再买水果。')).toEqual([])
    expect(originalProducts(script.replaceAll('清香蒸炒酱','五六十'))).toEqual(['梅菜扣肉'])
  })
  it('blocks a rename before parallel work and a missing product even if the title contains it', () => {
    expect(() => verifyProducts(names, '总纲', { propRenameMap: { 梅菜扣肉酱袋: '老鸭汤料包' } })).toThrow('总纲商品保护')
    expect(() => verifyProducts(names, '终稿', { title: '清香蒸炒酱', scenes: [{ dialogue: '梅菜扣肉' }] })).toThrow('缺少「清香蒸炒酱」')
    expect(() => verifyProducts(names, '终稿', { scenes: [{ visualAction: '拿出清香蒸炒酱', dialogue: '梅菜扣肉' }] })).not.toThrow()
  })

  it('distinguishes real commerce products from ordinary props far from commerce context', () => {
    const longDramaWithCommerce = [
      '她手拿白棕保温壶倒了一杯热水。桌上放着这个白棕保温壶。',
      '镜头转向客厅，她又拿起白棕保温壶，最后把白棕保温壶收进柜子。',
      '两人继续在餐桌旁聊家常。'.repeat(12),
      '主播拿起这款紫菜虾皮汤料罐，手拿紫菜虾皮汤料罐展示配料，直播间点击小黄车下单紫菜虾皮汤料罐只要12块9包邮，再买紫菜虾皮汤料罐更划算！',
    ].join('')
    expect(originalProducts(longDramaWithCommerce)).toEqual(['紫菜虾皮汤料罐'])
  })
})
