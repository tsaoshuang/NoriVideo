import { describe, expect, it } from 'vitest'
import {
  compareDialogue,
  continuityPlan,
  extractHandoffText,
  normalizeBibleStructure,
  parseReview,
  reviewKey,
  reviewRules,
} from '@/lib/batch-workflow/rewrite-review'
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

  it('normalizes f66154ba and a5bd505a production carryOver + handoffNotes payloads and object state into 8-1200 char strings', () => {
    const f66154baRepair = {
      handoffs: [
        {
          afterPart: 1,
          toPart: 2,
          sceneRange: '1-7 → 8-17',
          carryOver: {
            timePlace: '顾家餐厅与厨房，家宴进行到一半',
            presentCharacters: ['阿汐', '秦董', '秦婶', '顾明', '顾母', '顾父'],
            positions: '阿汐独自在厨房冲汤，秦董夫妇仍在餐厅主桌',
            knowledgeState: '秦董尚未尝到紫菜虾皮汤，众人不知阿汐已准备反击',
            propsState: '紫菜虾皮汤料罐在厨房操作台，热汤已冲好',
            openThreads: ['阿汐端汤入席后的反差反应', '秦董与顾家合作合同尚未签字', '顾母继续刁难阿汐'],
            productState: '首次自然露出紫菜虾皮汤料罐并冲泡出鲜香热汤',
          },
          handoffNotes: '第2段须从阿汐在厨房冲紫菜虾米汤自食接起，保持阿汐仍在厨房、秦董夫妇仍在席上的空间状态。',
        },
        {
          afterPart: 2,
          toPart: 3,
          sceneRange: '8-17 → 18-26',
          carryOver: {
            timePlace: '顾家餐厅，众人围坐圆桌',
            presentCharacters: ['阿汐', '秦董', '秦婶', '顾明', '顾母'],
            positions: '阿汐已回到餐厅站在桌边，秦婶刚喝完一口汤',
            knowledgeState: '秦董夫妇已尝出汤的鲜味并认出用料讲究',
            propsState: '汤料罐摆在圆桌中央，合作合同仍扣在桌角未签',
            openThreads: ['秦婶回忆四十年熬汤经历', '当众揭穿辞退内幕', '最终签约并自然承接商品介绍'],
            productState: '汤料罐置于桌面核心视觉位，尚未进入集中报价',
          },
          handoffNotes: '第3段须从秦婶讲四十年半夜熬汤的辛苦接起，保持阿汐已回到餐厅、汤料罐在桌中央、合同未签的状态。',
        },
      ],
    }

    const resF = normalizeBibleStructure(f66154baRepair, 3)
    expect(resF.normalizedFromStagingPlan).toBe(0)
    expect(resF.synthesizedFromStagingPlan).toBe(0)
    const planF = continuityPlan(resF.bible.handoffs, 3)
    expect(planF.missing).toEqual([])
    expect(planF.boundaries.size).toBe(2)
    expect(planF.boundaries.get(1)).toContain('交接要点：第2段须从阿汐在厨房冲紫菜虾米汤自食接起')
    expect(planF.boundaries.get(1)).toContain('时间地点：顾家餐厅与厨房')
    expect(planF.boundaries.get(1)).toContain('未竟线索：')
    expect(planF.boundaries.get(2)).toContain('商品状态：汤料罐置于桌面核心视觉位')

    const a5bd505aRepair = {
      handoffs: [
        {
          afterPart: 1,
          toPart: 2,
          carryOver: {
            sceneRange: '1-9 → 10-21',
            endState: '阿汐被赶到厨房自冲热汤，餐厅气氛降至冰点',
            knowledgeState: '秦董对顾家待客态度起疑，尚不知厨师真实身份',
            propsState: '紫菜虾皮汤料罐已开盖放在灶台旁',
            openThreads: ['香气飘出引秦婶进厨房', '顾母试图拦截失败'],
            nextPartEntry: '从热汤香气飘向餐厅、秦婶起身寻味切入第10场',
          },
          handoffNotes: '保持空间分区不变，先写香味外溢再推进人物移步厨房。',
        },
        {
          afterPart: 2,
          toPart: 3,
          carryOver: {
            sceneRange: '10-21 → 22-30',
            endState: '秦婶尝汤大赞，阿汐把汤料罐端到主桌中央',
            knowledgeState: '全场已知这碗汤出自阿汐手艺，但合作去留未定',
            propsState: '合同文件夹放在秦董右手边，汤料罐居于桌面中央',
            openThreads: ['秦董追问碗筷安排', '揭穿辞退并签下新合作'],
            nextPartEntry: '第22场直接接秦董放下汤勺抬眼看向顾母发问',
          },
          handoffNotes: '情绪先完成真相反转与和解，再于终段收口商品信息。',
        },
      ],
    }

    const resA = normalizeBibleStructure(a5bd505aRepair, 3)
    const planA = continuityPlan(resA.bible.handoffs, 3)
    expect(planA.missing).toEqual([])
    expect(planA.boundaries.get(1)).toContain('段末状态：阿汐被赶到厨房自冲热汤')
    expect(planA.boundaries.get(1)).toContain('下段起势：从热汤香气飘向餐厅')
    expect(planA.boundaries.get(2)).toContain('场次衔接：10-21 → 22-30')

    // Object state + overlong structured entry truncation <= 1150 chars
    const longText = '持续描述人物走位与道具状态细节，确保跨段衔接无误。'.repeat(70)
    const flattened = extractHandoffText({
      afterPart: 1,
      state: {
        timePlace: '夜晚老宅正厅',
        positions: longText,
        openThreads: ['线索甲', '线索乙'],
      },
      handoffNotes: '优先保留的核心交接说明',
    })
    expect(flattened).toBeTruthy()
    expect(flattened!.length).toBeGreaterThanOrEqual(8)
    expect(flattened!.length).toBeLessThanOrEqual(1150)
    expect(flattened).toContain('交接要点：优先保留的核心交接说明')

    // Newly supported string whitelist keys
    for (const key of ['handoffNotes', 'notes', 'continuity', 'boundaryState', 'endState', 'carryOverText']) {
      expect(extractHandoffText({ [key]: '主角已站在门外并手持钥匙等待开门' })).toBe('主角已站在门外并手持钥匙等待开门')
    }
  })

  it('deterministically synthesizes missing handoffs from adjacent stagingPlan entries and distinguishes normalized vs synthesized counts', () => {
    const bibleMissingHandoffs = {
      title: '这一勺，才是家里的味道',
      stagingPlan: [
        {
          part: 1,
          sceneRange: '1-7',
          targetSec: 101,
          causalChain: '家宴开场顾母轻视阿汐，阿汐退入厨房自冲热汤',
          knowledgeScope: '秦董夫妇尚不知阿汐是真正的掌勺人',
          props: '紫菜虾皮汤料罐位于厨房台面，热汤碗已备好',
          product: '自然展示紫菜虾皮汤料罐干料饱满',
          directorPrevis: '冷暖色调对比餐厅与厨房空间',
        },
        {
          part: 2,
          sceneRange: '8-17',
          targetSec: 196,
          causalChain: '香气引来秦婶试喝并惊艳，众人围桌质疑顾母',
          knowledgeScope: '秦董确认手艺归属，合同尚未签字',
          props: '汤料罐移至圆桌中央，合同未开封',
          product: '特写干料泡发与配料表信息',
          directorPrevis: '环绕推镜强调众人表情反转',
        },
        {
          part: 3,
          sceneRange: '18-26',
          targetSec: 191,
          causalChain: '真相揭晓后当场签约，温情收口并自然承接商品推荐',
          knowledgeScope: '全员知情，矛盾彻底解决',
          props: '签字笔落纸，汤料罐作为伴手礼递交',
          product: '情绪兑现后口播规格与下单指引',
          directorPrevis: '暖光中景收尾',
        },
      ],
    }

    const res = normalizeBibleStructure(bibleMissingHandoffs, 3)
    expect(res.normalizedFromStagingPlan).toBe(0)
    expect(res.synthesizedFromStagingPlan).toBe(2)
    const plan = continuityPlan(res.bible.handoffs, 3)
    expect(plan.missing).toEqual([])
    expect(plan.boundaries.size).toBe(2)
    expect(plan.boundaries.get(1)).toContain('【第1段(1-7)末→第2段(8-17)交接】')
    expect(plan.boundaries.get(1)).toContain('剧情承接：家宴开场顾母轻视阿汐')
    expect(plan.boundaries.get(1)).toContain('道具位置：紫菜虾皮汤料罐位于厨房台面')
    expect(plan.boundaries.get(1)).toContain('商品进度：自然展示紫菜虾皮汤料罐干料饱满')
    expect(plan.boundaries.get(2)).toContain('【第2段(8-17)末→第3段(18-26)交接】')

    // Explicit stagingPlan[*].handoff should count as normalizedFromStagingPlan, not synthesizedFromStagingPlan
    const explicitStaging = normalizeBibleStructure({
      stagingPlan: [
        { part: 1, sceneRange: '1-7', causalChain: '第一段因果链', handoff: '苏晚把花束交给婆婆后转身走回厨房' },
        { part: 2, sceneRange: '8-14', causalChain: '第二段因果链' },
      ],
    }, 2)
    expect(explicitStaging.normalizedFromStagingPlan).toBe(1)
    expect(explicitStaging.synthesizedFromStagingPlan).toBe(0)
    expect(continuityPlan(explicitStaging.bible.handoffs, 2).boundaries.get(1)).toBe('苏晚把花束交给婆婆后转身走回厨房')
  })
})
