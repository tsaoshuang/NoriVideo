import { describe, expect, it } from 'vitest'
import { compareDialogue, continuityPlan, parseReview, reviewKey, reviewRules } from '@/lib/batch-workflow/rewrite-review'
import type { RewrittenScriptArtifact, RewrittenScriptScene } from '@/lib/batch-workflow/types'

const line = '当时我把账本交给你的时候你为什么没有告诉我真相'
const scene = (dialogue: string, sceneIndex = 1) => ({ sceneIndex, dialogue, visualAction: '捡起账本。' } as RewrittenScriptScene)
const script = { title: '账本', scenes: [scene(line), scene('这袋酱今天下单全国包邮', 2)] } as RewrittenScriptArtifact
const check = { rule: '跨场道具与动作', scenes: [1], evidence: '捡起账本之前无人放下', result: 'issue' }
const edit = { scene: 1, field: 'visualAction', before: '捡起账本。', after: '他抽出抽屉里的账本。', reason: '交代来源' }

describe('review saved S2', () => {
  it('uses the same handoff on both sides of a boundary and rejects ambiguous or absent states', () => {
    const state = '苏晚站在门外，花束已交给婆婆。'
    const plan = continuityPlan([{ afterPart: 1, state }, { afterPart: 2, state }, { afterPart: 2, state }], 4)
    expect(plan.boundaries.get(1)).toBe(state)
    expect(plan.missing).toEqual([2, 3])
  })
  it('counts overlapping windows once, excludes speakers, and separates sales lines', () => {
    const c = compareDialogue(`甲：“${line}。”\n这袋酱今天下单全国包邮`, [scene(`乙（低声）：${line}！`), script.scenes[1]])
    expect(c.story).toEqual({ matched: line.length, total: line.length })
    expect(c.sales.matched).toBeGreaterThan(0)
    expect(c.rows.map(r => r.flagged)).toEqual([true, false])
  })
  it('does not stitch speakers or short phrases into matches, flags repeated endings even without source', () => {
    const c = compareDialogue('甲：一二三四五\n乙：六七八九十', [scene('一二三四五六七八九十'), scene(line, 2), scene(line, 3)])
    expect(c.story.matched).toEqual(0)
    expect(c.rows[2].duplicate).toBe(2)
  })
  it('invalidates edits on source or action changes and requires evidence from existing scenes', () => {
    expect(reviewKey('a', script)).not.toBe(reviewKey('b', script))
    expect(reviewKey('a', script)).not.toBe(reviewKey('a', { ...script, scenes: [scene('别动！')] }))
    const rules = 'G1 到 G4、FD01—FD12、五视角'
    expect(reviewRules(rules)).toHaveLength(21)
    expect(reviewRules(rules)[0]).toBe('源事实与商品承诺')
    expect(reviewRules(rules, false)).toHaveLength(21)
    expect(reviewRules(rules, false)[0]).toBe('源事实与授权边界')
    for (const bad of [{ ...check, scenes: [0] }, { ...check, evidence: '通过' }, { ...check, result: 'ok' }]) {
      const result = parseReview(JSON.stringify({ checks: [bad], edits: [edit] }), '', script, rules)
      expect(result.checks).toHaveLength(0)
      expect(result.edits).toHaveLength(0)
      expect(result.issues.length).toBe(21)
    }
  })
  it('filters commercial, invented, mismatched, unsupported, and conflicting changes', () => {
    const edits = [{ ...edit, field: 'durationSec' }, { ...edit, before: '原文不符' }, { ...edit, after: '现在只要9块9' },
      { ...edit, scene: 2, field: 'dialogue', before: script.scenes[1].dialogue }, edit, edit]
    const r = parseReview(JSON.stringify({ checks: [check], edits }), '', script, '')
    expect(r.edits).toEqual([edit])
    expect(r.checks).toEqual([check])
  })
})
