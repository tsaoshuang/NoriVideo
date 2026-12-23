import { describe, expect, it } from 'vitest'
import { cleanDialogueTags, continuityWarnings } from '@/lib/batch-workflow/rewrite-continuity'
import { safeRewriteChange } from '@/lib/batch-workflow/product-protection'
import { quoteMatchesEvidence, stagedChecks } from '@/lib/batch-workflow/rewrite-gates'
import type { PackageAudit } from '@/lib/batch-workflow/package-agent'

const scene = { sceneIndex: 1, durationSec: 14, location: '厨房', visualAction: '她起身端起盘子', dialogue: '妈妈：饭已经做好了', beat: '摆桌' }
const source = JSON.stringify([[1,'厨房','她起身端起盘子','妈妈：饭已经做好了']])
const audit = () => ({ events: [], issues: [] } as unknown as PackageAudit)

describe('S2 continuity', () => {
  it('only cleans the isolated speaker delivery tag', () => {
    expect(cleanDialogueTags('甲（dialogue）：好\n乙（喘）：dialogue\n丙(dialogue):慢些')).toBe('甲：好\n乙（喘）：dialogue\n丙:慢些')
  })
  it('uses intervening seconds and explicit cues, including the beat of a time transition', () => {
    const warnings = continuityWarnings([
      { ...scene, visualAction:'蒸锅开火，门外传来急促脚步声', onscreenText:'留言条：我们已进城', dialogue:'卧室在这，不用爬楼梯' },
      { ...scene, sceneIndex: 2, durationSec: 172, beat: '到点揭锅', visualAction: '揭开蒸锅盖' },
      { ...scene, sceneIndex: 3, visualAction:'推门进屋', dialogue:'那纸条我看了，收拾二楼的卧室', highlightNote:'他以为娘还在家' },
    ])
    expect(warnings).toHaveLength(3)
    expect(warnings.every(w => w.scenes.join() === '1,3')).toBe(true)
    expect(warnings.some(w => w.message.includes('172 秒'))).toBe(true)
  })
})

describe('staged evidence and bounded repairs', () => {
  it.each(['duplicate', 'unrelated', 'unknown', 'wrong-scene', 'empty', 'P0'])('stops on %s evidence', async mode => {
    const report = audit()
    const gates = stagedChecks(report, 'G1 G4', source, async () => ({ checks: ['源事件与人物关系','核心事实与授权边界','商品与承诺'].map(rule => ({
      rule, quote: mode === 'unrelated' ? '从未出现' : '她起身端起盘子', result: mode === 'unknown' ? 'unknown' : mode === 'P0' ? 'issue' : 'pass',
      severity: mode === 'P0' ? 'P0' : 'none', finding: mode === 'duplicate' ? '重复同一条结论' : mode === 'empty' ? '' : `核对过${rule}的证据`,
    })) }), [])
    await expect(gates.check(mode === 'wrong-scene' ? 'G3' : 'G1', null, [scene])).rejects.toThrow()
    expect(report.gates?.[0].passed).toBe(false)
  })
  it.each(['protected','commercial','persistent'])('never applies %s edits to the original draft', async mode => {
    const report = audit()
    let repairs = 0
    const gates = stagedChecks(report, 'G1 G4', source, async (action, prompt) => {
      if (action.startsWith('repair_')) {
        const before = '她起身端起盘子' + '。'.repeat(repairs++)
        return { edits: [{ scene: 1, field: 'visualAction', before, after: before + (mode === 'commercial' ? '下单包邮' : '。') }] }
      }
      expect(prompt).toContain('逐场审核')
      return { checks: [{ rule: '场1', scene: 1, quote:'她起身端起盘子', finding: '人物没有起身的空间', result:'issue', severity:'P1' }] }
    }, mode === 'protected' ? ['盘子'] : [])
    await expect(gates.finish({}, [scene])).rejects.toThrow(mode === 'persistent' ? '两轮' : '受保护')
    expect(repairs).toBe(mode === 'persistent' ? 2 : 1)
    expect(scene.visualAction).toBe('她起身端起盘子')
  })

  it('omits 商品与承诺 from G1/G2 in pure drama mode (commerceMode: false) while keeping strict checks in commerce mode', async () => {
    const dramaSource = JSON.stringify([[1, '书房', '他翻开《见人识相》', '主角：这本书写得真透彻']])
    const dramaAudit = audit()
    const dramaGates = stagedChecks(dramaAudit, 'G1 G4', dramaSource, async (_action, prompt) => {
      expect(prompt).not.toContain('商品与承诺')
      expect(prompt).not.toContain('商品规划与导演预演')
      const isG1 = prompt.includes('G1 第')
      const rules = isG1
        ? ['源事件与人物关系', '核心事实与授权边界']
        : ['主线与反转', '人物动机与知情状态', '道具与空间交接', '导演预演']
      return {
        checks: rules.map(rule => ({
          rule,
          quote: isG1 ? '他翻开《见人识相》' : '总纲保留《见人识相》书名线索',
          result: 'pass',
          severity: 'none',
          finding: `已核对${rule}并确认无误`,
        })),
      }
    }, [], { commerceMode: false })

    await expect(dramaGates.check('G1', null)).resolves.toEqual([])
    expect(dramaAudit.gates?.[0].passed).toBe(true)
    await expect(dramaGates.check('G2', { summary: '总纲保留《见人识相》书名线索' })).resolves.toEqual([])
    expect(dramaAudit.gates?.[1].passed).toBe(true)

    const commerceAudit = audit()
    const commerceGates = stagedChecks(commerceAudit, 'G1 G4', dramaSource, async () => ({
      checks: ['源事件与人物关系', '核心事实与授权边界', '商品与承诺'].map(rule => ({
        rule,
        quote: '他翻开《见人识相》',
        result: rule === '商品与承诺' ? 'unknown' : 'pass',
        severity: rule === '商品与承诺' ? 'P1' : 'none',
        finding: rule === '商品与承诺' ? '缺少外部商品资料' : `已核对${rule}并确认`,
      })),
    }), ['见人识相'], { commerceMode: true })

    await expect(commerceGates.check('G1', null)).rejects.toThrow('G1 缺少可核验的证据')
    expect(commerceAudit.gates?.[0].passed).toBe(false)
  })

  it('normalizes pass with non-none severity and pure-drama guardrail false-positive P1 while keeping real P0/P1/unknown blocks with detail', async () => {
    const sciDramaSource = JSON.stringify([
      [1, '出租屋', '工资会停，账单不会，大壮看着房租提醒发愁', '大壮：这个月工资又延后了'],
      [2, '模拟空间', '模拟每月必要支出：3000元，咕噜挥手展开账单面板', '咕噜：先算清不靠工资你能撑几天'],
    ])

    // 1. Prompt defines G1 pass/issue boundary + normalizes result:"pass" with severity:"P1" -> "none"
    const passSeverityAudit = audit()
    const passSeverityGates = stagedChecks(passSeverityAudit, 'G1 G4', sciDramaSource, async (_action, prompt) => {
      expect(prompt).toContain('G1 判定边界')
      expect(prompt).toContain('result: "pass", severity: "none"')
      return {
        checks: [
          {
            rule: '源事件与人物关系',
            quote: '工资会停，账单不会',
            result: 'pass',
            severity: 'P1',
            finding: '源事实清楚，无第三方反派，改编须保留大壮初次意识到生存时长问题的起点',
          },
          {
            rule: '核心事实与授权边界',
            quote: '模拟每月必要支出：3000元',
            result: 'pass',
            severity: 'none',
            finding: '纯剧情科普改编，受保护核心事实完整自洽',
          },
        ],
      }
    }, [], { commerceMode: false })
    await expect(passSeverityGates.check('G1', null)).resolves.toEqual([])
    expect(passSeverityAudit.gates?.[0].passed).toBe(true)
    expect(passSeverityAudit.gates?.[0].results[0].severity).toBe('none')

    // 2. Pure-drama guardrail summary mislabeled as issue/P1 without source defects is normalized to pass/none
    const guardrailAudit = audit()
    const guardrailGates = stagedChecks(guardrailAudit, 'G1 G4', sciDramaSource, async () => ({
      checks: [
        {
          rule: '源事件与人物关系',
          quote: '工资会停，账单不会',
          result: 'issue',
          severity: 'P1',
          finding: '源事实为夜晚出租屋中，大壮因收入延后、房租提醒而焦虑；咕噜为非人引导者，以大壮本人财务状况为唯一主线，无第三方反派或支线。故改编须保留“初次意识到生存时长问题”的认知起点；不得提前让大壮懂预算或让咕噜变成现实债权人。',
        },
        {
          rule: '核心事实与授权边界',
          quote: '模拟每月必要支出：3000元',
          result: 'pass',
          severity: 'none',
          finding: '纯剧情改编，无带货商品，受保护核心事实清晰',
        },
      ],
    }), [], { commerceMode: false })
    await expect(guardrailGates.check('G1', null)).resolves.toEqual([])
    expect(guardrailAudit.gates?.[0].passed).toBe(true)
    expect(guardrailAudit.gates?.[0].results[0]).toMatchObject({ result: 'pass', severity: 'none' })

    // 3. Real source defect (missing/contradiction) as P1 in pure drama MUST still block and surface rule + finding
    const realDefectAudit = audit()
    const realDefectGates = stagedChecks(realDefectAudit, 'G1 G4', sciDramaSource, async () => ({
      checks: [
        {
          rule: '源事件与人物关系',
          quote: '工资会停，账单不会',
          result: 'issue',
          severity: 'P1',
          finding: '源稿缺少关键人物关系交代，且第2节拍金额与第1节拍存在事实矛盾，无法核实主线',
        },
        {
          rule: '核心事实与授权边界',
          quote: '模拟每月必要支出：3000元',
          result: 'pass',
          severity: 'none',
          finding: '其余受保护金额与台词清晰',
        },
      ],
    }), [], { commerceMode: false })
    await expect(realDefectGates.check('G1', null)).rejects.toThrow(
      'G1 有阻断问题（源事件与人物关系（P1）：源稿缺少关键人物关系交代，且第2节拍金额与第1节拍存在事实矛盾，无法核实主线），请核对源稿或总纲后再运行。',
    )
    expect(realDefectAudit.gates?.[0].passed).toBe(false)

    // 4. P0 issue even with guardrail wording MUST still block
    const p0Audit = audit()
    const p0Gates = stagedChecks(p0Audit, 'G1 G4', sciDramaSource, async () => ({
      checks: [
        {
          rule: '源事件与人物关系',
          quote: '工资会停，账单不会',
          result: 'issue',
          severity: 'P0',
          finding: '源事实为大壮焦虑，改编须保留核心设定但存在重大未授权风险',
        },
        {
          rule: '核心事实与授权边界',
          quote: '模拟每月必要支出：3000元',
          result: 'pass',
          severity: 'none',
          finding: '核心数字已确认',
        },
      ],
    }), [], { commerceMode: false })
    await expect(p0Gates.check('G1', null)).rejects.toThrow('G1 有阻断问题（源事件与人物关系（P0）：')

    // 5. G2 blocking error also surfaces rule + finding
    const g2Audit = audit()
    const g2Gates = stagedChecks(g2Audit, 'G1 G4', sciDramaSource, async () => ({
      checks: ['主线与反转', '人物动机与知情状态', '道具与空间交接', '导演预演'].map(rule => ({
        rule,
        quote: '总纲第1段大壮已经提前掌握预算表',
        result: rule === '人物动机与知情状态' ? 'issue' : 'pass',
        severity: rule === '人物动机与知情状态' ? 'P1' : 'none',
        finding: rule === '人物动机与知情状态' ? '总纲提前泄露人物认知，违背起点设定' : `已核对${rule}并确认无误`,
      })),
    }), [], { commerceMode: false })
    await expect(g2Gates.check('G2', { summary: '总纲第1段大壮已经提前掌握预算表' })).rejects.toThrow(
      'G2 有阻断问题（人物动机与知情状态（P1）：总纲提前泄露人物认知，违背起点设定）',
    )
  })

  it('omits "scene":1 and enforces 1:1 rule mapping in G1/G2/G4 prompts while keeping "scene":1 for G3', async () => {
    const multiSceneSource = JSON.stringify([
      [1, '书房', '他翻开《见人识相》', '主角：这本书写得真透彻'],
    ])
    const prompts: Record<string, string> = {}
    const report = audit()
    const gates = stagedChecks(report, 'G1 G4 五视角', multiSceneSource, async (action, prompt) => {
      prompts[action] = prompt
      if (action.startsWith('g1_')) {
        return {
          checks: ['源事件与人物关系', '核心事实与授权边界'].map(rule => ({
            rule,
            quote: '他翻开《见人识相》',
            result: 'pass',
            severity: 'none',
            finding: `已核对${rule}并确认无误`,
          })),
        }
      }
      if (action.startsWith('g2_')) {
        return {
          checks: ['主线与反转', '人物动机与知情状态', '道具与空间交接', '导演预演'].map(rule => ({
            rule,
            quote: '总纲保留《见人识相》书名线索',
            result: 'pass',
            severity: 'none',
            finding: `已核对${rule}并确认无误`,
          })),
        }
      }
      if (action.startsWith('g3_')) {
        return {
          checks: [{
            rule: '场1',
            scene: 1,
            quote: '她起身端起盘子',
            result: 'pass',
            severity: 'none',
            finding: '第1场戏剧功能与道具衔接完整',
          }],
        }
      }
      return {
        checks: ['源事实与授权边界', '总纲兑现与人物动机', '跨场道具与动作', '对白重合与结尾重复', '原片事实', '编剧因果', '导演执行', '普通观众理解'].map(rule => ({
          rule,
          quote: '她起身端起盘子',
          result: 'pass',
          severity: 'none',
          finding: `终审${rule}已核对无误`,
        })),
      }
    }, [], { commerceMode: false })

    await expect(gates.check('G1', null)).resolves.toEqual([])
    await expect(gates.check('G2', { summary: '总纲保留《见人识相》书名线索' })).resolves.toEqual([])
    await expect(gates.check('G3', null, [scene])).resolves.toEqual([])
    await expect(gates.check('G4', null, [scene])).resolves.toEqual([])

    for (const action of ['g1_1', 'g2_1']) {
      expect(prompts[action]).not.toContain('"scene":1')
      expect(prompts[action]).toContain('checks 数组必须与 rules 一一对应')
      expect(prompts[action]).toContain('每条 rule 仅输出 1 个对象，不要按场次拆分同一条 rule')
    }
    expect(prompts.g4_1).toContain('"scene":1')
    expect(prompts.g4_1).toContain('scene 为可选整数场号')
    expect(prompts.g4_1).toContain('checks 数组必须与 rules 一一对应')
    expect(prompts.g3_1).toContain('"scene":1')
    expect(prompts.g3_1).not.toContain('不要按场次拆分同一条 rule')
  })

  it('aggregates valid multi-scene checks per rule for non-G3 gates (158.2 scenario) while blocking severe/unknown/unlocatable/extra-rule checks', async () => {
    const sixSceneSource = JSON.stringify([
      [1, '出租屋', '第1场大壮看着房租提醒发愁', '大壮：这个月工资又延后了'],
      [2, '模拟空间', '第2场咕噜挥手展开账单面板', '咕噜：先算清不靠工资你能撑几天'],
      [3, '便利店', '第3场大壮核对兼职排班表', '大壮：晚上去便利店顶班'],
      [4, '公交站', '第4场大壮计算每日通勤花销', '大壮：走路能省四块钱'],
      [5, '厨房', '第5场大壮自己做饭减少外卖', '大壮：一顿只要八块钱'],
      [6, '出租屋', '第6场大壮盘点月底结余', '大壮：终于把房租凑齐了'],
    ])

    // 1. 158.2 reproduction: 6 checks for rule 1 + 2 checks for rule 2, all pass/none with scene 1..6
    const passAudit = audit()
    const passGates = stagedChecks(passAudit, 'G1 G4', sixSceneSource, async () => ({
      checks: [
        ...[
          { scene: 1, quote: '第1场大壮看着房租提醒发愁', finding: '第1场确立大壮因工资延后与房租压力陷入焦虑' },
          { scene: 2, quote: '第2场咕噜挥手展开账单面板', finding: '第2场咕噜以模拟面板引导计算生存天数' },
          { scene: 3, quote: '第3场大壮核对兼职排班表', finding: '第3场大壮主动寻找便利店兼职机会' },
          { scene: 4, quote: '第4场大壮计算每日通勤花销', finding: '第4场大壮通过步行压缩日常通勤支出' },
          { scene: 5, quote: '第5场大壮自己做饭减少外卖', finding: '第5场大壮改为自炊控制餐饮成本' },
          { scene: 6, quote: '第6场大壮盘点月底结余', finding: '第6场大壮月底结余足以覆盖房租' },
        ].map(item => ({
          rule: '源事件与人物关系',
          scene: item.scene,
          result: 'pass',
          severity: 'none',
          quote: item.quote,
          finding: item.finding,
        })),
        {
          rule: '核心事实与授权边界',
          scene: 1,
          result: 'pass',
          severity: 'none',
          quote: '这个月工资又延后了',
          finding: '第1场工资延后与房租核心事实清晰',
        },
        {
          rule: '核心事实与授权边界',
          scene: 6,
          result: 'pass',
          severity: 'none',
          quote: '终于把房租凑齐了',
          finding: '第6场纯剧情收束且无未授权商品承诺',
        },
      ],
    }), [], { commerceMode: false })

    await expect(passGates.check('G1', null)).resolves.toEqual([])
    expect(passAudit.gates?.[0].passed).toBe(true)
    expect(passAudit.gates?.[0].missing).toEqual([])
    expect(passAudit.gates?.[0].results).toHaveLength(2)
    expect(passAudit.gates?.[0].results[0]).toMatchObject({ rule: '源事件与人物关系', result: 'pass', severity: 'none' })
    expect(passAudit.gates?.[0].results[0].finding).toContain('第1场确立大壮')
    expect(passAudit.gates?.[0].results[0].finding).toContain('第6场大壮月底结余')

    // 2. Aggregating when one of the multi-checks is issue/P1 keeps P1 and blocks
    const p1Audit = audit()
    const p1Gates = stagedChecks(p1Audit, 'G1 G4', sixSceneSource, async () => ({
      checks: [
        {
          rule: '源事件与人物关系',
          scene: 1,
          result: 'pass',
          severity: 'none',
          quote: '第1场大壮看着房租提醒发愁',
          finding: '第1场人物关系交代清楚',
        },
        {
          rule: '源事件与人物关系',
          scene: 2,
          result: 'issue',
          severity: 'P1',
          quote: '第2场咕噜挥手展开账单面板',
          finding: '第2场咕噜身份与第1场设定存在明显矛盾，缺少衔接说明',
        },
        {
          rule: '核心事实与授权边界',
          scene: 6,
          result: 'pass',
          severity: 'none',
          quote: '终于把房租凑齐了',
          finding: '核心事实与授权边界完整',
        },
      ],
    }), [], { commerceMode: false })

    await expect(p1Gates.check('G1', null)).rejects.toThrow('G1 有阻断问题（源事件与人物关系（P1）：')
    expect(p1Audit.gates?.[0].passed).toBe(false)
    expect(p1Audit.gates?.[0].results[0]).toMatchObject({ rule: '源事件与人物关系', result: 'issue', severity: 'P1' })

    // 3. Aggregating when one of the multi-checks is unknown keeps unknown (highest priority) and blocks as incomplete
    const unknownAudit = audit()
    const unknownGates = stagedChecks(unknownAudit, 'G1 G4', sixSceneSource, async () => ({
      checks: [
        {
          rule: '源事件与人物关系',
          scene: 1,
          result: 'issue',
          severity: 'P0',
          quote: '第1场大壮看着房租提醒发愁',
          finding: '第1场存在重大事实冲突',
        },
        {
          rule: '源事件与人物关系',
          scene: 2,
          result: 'unknown',
          severity: 'P1',
          quote: '第2场咕噜挥手展开账单面板',
          finding: '第2场账单来源缺少源文支撑无法核实',
        },
        {
          rule: '核心事实与授权边界',
          scene: 6,
          result: 'pass',
          severity: 'none',
          quote: '终于把房租凑齐了',
          finding: '第6场核心事实完整',
        },
      ],
    }), [], { commerceMode: false })

    await expect(unknownGates.check('G1', null)).rejects.toThrow('G1 缺少可核验的证据或检查范围不完整')
    expect(unknownAudit.gates?.[0].passed).toBe(false)
    expect(unknownAudit.gates?.[0].results[0]).toMatchObject({ rule: '源事件与人物关系', result: 'unknown' })

    // 4. Unlocatable quote in any split check still pushes the rule into missing and blocks
    const unlocatableAudit = audit()
    const unlocatableGates = stagedChecks(unlocatableAudit, 'G1 G4', sixSceneSource, async () => ({
      checks: [
        {
          rule: '源事件与人物关系',
          scene: 1,
          result: 'pass',
          severity: 'none',
          quote: '第1场大壮看着房租提醒发愁',
          finding: '第1场人物关系交代清楚',
        },
        {
          rule: '源事件与人物关系',
          scene: 2,
          result: 'pass',
          severity: 'none',
          quote: '这段原文根本不存在于源节拍中',
          finding: '第2场伪造摘录不应放行',
        },
        {
          rule: '核心事实与授权边界',
          scene: 6,
          result: 'pass',
          severity: 'none',
          quote: '终于把房租凑齐了',
          finding: '第6场核心事实完整',
        },
      ],
    }), [], { commerceMode: false })

    await expect(unlocatableGates.check('G1', null)).rejects.toThrow('缺证项：源事件与人物关系')
    expect(unlocatableAudit.gates?.[0].passed).toBe(false)
    expect(unlocatableAudit.gates?.[0].missing).toContain('源事件与人物关系')

    // 5. Extra unknown rule fabricated by the model still triggers incomplete
    const extraRuleAudit = audit()
    const extraRuleGates = stagedChecks(extraRuleAudit, 'G1 G4', sixSceneSource, async () => ({
      checks: [
        {
          rule: '源事件与人物关系',
          result: 'pass',
          severity: 'none',
          quote: '第1场大壮看着房租提醒发愁',
          finding: '源事件与人物关系清楚',
        },
        {
          rule: '核心事实与授权边界',
          result: 'pass',
          severity: 'none',
          quote: '终于把房租凑齐了',
          finding: '核心事实与授权边界清楚',
        },
        {
          rule: '模型编造的未知规则',
          result: 'pass',
          severity: 'none',
          quote: '第2场咕噜挥手展开账单面板',
          finding: '不应该被放行的未知规则',
        },
      ],
    }), [], { commerceMode: false })

    await expect(extraRuleGates.check('G1', null)).rejects.toThrow('G1 缺少可核验的证据或检查范围不完整')
    expect(extraRuleAudit.gates?.[0].passed).toBe(false)
  })

  it('reproduces 158.2 pure-drama repair: allows 1200元/九千块/保证, skips no-op edits, and tolerates \\ufffd replacement chars', async () => {
    const dramaSource = JSON.stringify([
      [1, '出租屋', '陆野看着房租账单发愁', '陆野：这个月工资又延后了'],
      [5, '模拟空间', '屏幕显示紧急维修 1200元', '陆野：九千块存款撑不了多久'],
      [6, '出租屋', '零柒站在身旁安慰', '陆野：没有人能保证未来永远顺利，但提前了解自己的财务状况很重要'],
    ])
    const draft = [
      { sceneIndex: 1, durationSec: 12, location: '出租屋', visualAction: '陆野盯着手机账单', dialogue: '陆野：这个月工资又延后了', beat: '开篇困境' },
      {
        sceneIndex: 5,
        durationSec: 15,
        location: '模拟空间',
        visualAction: '画面\ufffd\ufffd\ufffd侧大壮过肩构图，弹窗显示紧急维修 1200元，指向故障的设备',
        dialogue: '陆野：这九千块存款到底能撑多久？',
        highlightNote: '故障标签出现时同步弹出 1200元 提示',
        beat: '突发支出',
      },
      {
        sceneIndex: 6,
        durationSec: 14,
        location: '出租屋',
        visualAction: '零柒在大壮身旁轻声开口',
        dialogue: '陆野：没有人能保证未来永远顺利，但提前了解自己的财务状况很重要',
        beat: '收束',
      },
    ]
    let g3Round = 0
    const report = audit()
    const gates = stagedChecks(report, 'G1 G4', dramaSource, async (action) => {
      if (action.startsWith('g3_')) {
        g3Round++
        return {
          checks: draft.map(s => ({
            rule: `场${s.sceneIndex}`,
            scene: s.sceneIndex,
            quote: s.sceneIndex === 5 ? '紧急维修 1200元' : s.sceneIndex === 6 ? '零柒在大壮身旁' : '陆野盯着手机账单',
            result: g3Round === 1 && (s.sceneIndex === 5 || s.sceneIndex === 6) ? 'issue' : 'pass',
            severity: g3Round === 1 && (s.sceneIndex === 5 || s.sceneIndex === 6) ? 'P1' : 'none',
            finding: g3Round === 1 && s.sceneIndex === 5
              ? '视觉描述残留源角色名大壮且设备口径不统一'
              : g3Round === 1 && s.sceneIndex === 6
                ? '视觉描述残留大壮且收束台词略啰嗦'
                : `第${s.sceneIndex}场剧本衔接与人物设定完整`,
          })),
        }
      }
      if (action.startsWith('g4_')) {
        return {
          checks: ['源事实与授权边界', '总纲兑现与人物动机', '跨场道具与动作', '对白重合与结尾重复'].map(rule => ({
            rule,
            quote: '陆野盯着手机账单',
            result: 'pass',
            severity: 'none',
            finding: `终审${rule}已核对无误`,
          })),
        }
      }
      return {
        edits: [
          {
            scene: 5,
            field: 'visualAction',
            before: '画面右侧大壮过肩构图，弹窗显示紧急维修 1200元，指向故障的设备',
            after: '画面右侧陆野过肩构图，弹窗显示紧急维修 1200元，指向故障的电池设备',
          },
          {
            scene: 5,
            field: 'dialogue',
            before: '陆野：这九千块存款到底能撑多久？',
            after: '  陆野：这九千块存款到底能撑多久？  ',
          },
          {
            scene: 6,
            field: 'dialogue',
            before: '没有人能保证未来永远顺利，但提前了解自己的财务状况很重要'.replace(/^/, '陆野：'),
            after: '陆野：没有人能保证未来永远顺利，但心里有数很重要',
          },
        ],
      }
    }, [], { commerceMode: false })

    const finalScenes = await gates.finish({}, draft)
    expect(finalScenes[1].visualAction).toBe('画面右侧陆野过肩构图，弹窗显示紧急维修 1200元，指向故障的电池设备')
    expect(finalScenes[1].dialogue).toBe('陆野：这九千块存款到底能撑多久？')
    expect(finalScenes[2].dialogue).toBe('陆野：没有人能保证未来永远顺利，但心里有数很重要')
  })

  it('uses incremental diff protection in commerceMode: allows non-price edits while blocking price/product/claim tampering', async () => {
    expect(safeRewriteChange('dialogue', '现在只要99元，错字改掉', '现在只要99元，错别字已改', ['胶原蛋白肽'])).toBe(true)
    expect(safeRewriteChange('dialogue', '现在只要99元，错字改掉', '现在只要19元，错字改掉', ['胶原蛋白肽'])).toBe(false)
    expect(safeRewriteChange('dialogue', '这盒胶原蛋白肽只要99元', '这盒普通饮品只要99元', ['胶原蛋白肽'])).toBe(false)
    expect(safeRewriteChange('dialogue', '这句台词很自然', '这句台词很自然，下单包邮', ['胶原蛋白肽'])).toBe(false)

    const commerceSource = JSON.stringify([[1, '直播间', '她举起胶原蛋白肽', '主播：现在只要99元，错字改掉']])
    const baseScene = { sceneIndex: 1, durationSec: 12, location: '直播间', visualAction: '她举起胶原蛋白肽', dialogue: '主播：现在只要99元，错字改掉', beat: '卖点' }

    // 1. Editing non-price typo in a field containing 99元 passes
    let round = 0
    const passGates = stagedChecks(audit(), 'G1 G4', commerceSource, async (action) => {
      if (action.startsWith('g3_')) {
        round++
        return { checks: [{ rule: '场1', scene: 1, quote: '现在只要99元', result: round === 1 ? 'issue' : 'pass', severity: round === 1 ? 'P1' : 'none', finding: round === 1 ? '台词存在错别字需要修正' : '台词错别字已修正完毕' }] }
      }
      if (action.startsWith('g4_')) {
        return { checks: ['源事实与商品承诺', '总纲兑现与人物动机', '跨场道具与动作', '对白重合与结尾重复'].map(rule => ({ rule, quote: '她举起胶原蛋白肽', result: 'pass', severity: 'none', finding: `终审${rule}通过` })) }
      }
      return { edits: [{ scene: 1, field: 'dialogue', before: '主播：现在只要99元，错字改掉', after: '主播：现在只要99元，错别字已改' }] }
    }, ['胶原蛋白肽'], { commerceMode: true })
    const fixed = await passGates.finish({}, [baseScene])
    expect(fixed[0].dialogue).toBe('主播：现在只要99元，错别字已改')

    // 2. Tampering price 99元 -> 19元 is blocked with granular error
    const priceGates = stagedChecks(audit(), 'G1 G4', commerceSource, async (action) => {
      if (action.startsWith('g3_')) {
        return { checks: [{ rule: '场1', scene: 1, quote: '现在只要99元', result: 'issue', severity: 'P1', finding: '台词需要调整表述' }] }
      }
      return { edits: [{ scene: 1, field: 'dialogue', before: '主播：现在只要99元，错字改掉', after: '主播：现在只要19元，错字改掉' }] }
    }, ['胶原蛋白肽'], { commerceMode: true })
    await expect(priceGates.finish({}, [baseScene])).rejects.toThrow('定向修订失败（场1 · dialogue）：涉及受保护商品、价格或承诺篡改，请人工处理。')

    // 3. Removing/altering product name in visualAction is blocked
    const productGates = stagedChecks(audit(), 'G1 G4', commerceSource, async (action) => {
      if (action.startsWith('g3_')) {
        return { checks: [{ rule: '场1', scene: 1, quote: '她举起胶原蛋白肽', result: 'issue', severity: 'P1', finding: '动作需要调整' }] }
      }
      return { edits: [{ scene: 1, field: 'visualAction', before: '她举起胶原蛋白肽', after: '她举起普通水杯' }] }
    }, ['胶原蛋白肽'], { commerceMode: true })
    await expect(productGates.finish({}, [baseScene])).rejects.toThrow('定向修订失败（场1 · visualAction）：涉及受保护商品、价格或承诺篡改，请人工处理。')
  })

  it('reports granular errors for non-target scene, deviated before, and all-noop repairs', async () => {
    const scenes = [
      { sceneIndex: 1, durationSec: 10, location: '客厅', visualAction: '画面\ufffd\ufffd侧他放下杯子', dialogue: '甲：没事', beat: '起' },
      { sceneIndex: 2, durationSec: 10, location: '厨房', visualAction: '她站在水池边洗碗', dialogue: '乙：好', beat: '承' },
    ]
    const makeGates = (edit: Record<string, unknown>) => stagedChecks(audit(), 'G1 G4', source, async (action) => {
      if (action.startsWith('g3_')) {
        return {
          checks: [
            { rule: '场1', scene: 1, quote: '他放下杯子', result: 'issue', severity: 'P1', finding: '第1场动作不够清晰' },
            { rule: '场2', scene: 2, quote: '她站在水池边洗碗', result: 'pass', severity: 'none', finding: '第2场动作与台词正常' },
          ],
        }
      }
      return { edits: [edit] }
    }, [], { commerceMode: false })

    await expect(makeGates({ scene: 2, field: 'visualAction', before: '她站在水池边洗碗', after: '她擦桌子' }).finish({}, scenes))
      .rejects.toThrow('定向修订失败（场2 · visualAction）：非目标问题场次，请人工处理。')

    await expect(makeGates({ scene: 1, field: 'visualAction', before: '完全无关的原文', after: '改后' }).finish({}, scenes))
      .rejects.toThrow('定向修订失败（场1 · visualAction）：原文不匹配，请人工处理。')

    await expect(makeGates({ scene: 1, field: 'dialogue', before: '甲：没事', after: '  甲：没事  ' }).finish({}, scenes))
      .rejects.toThrow('定向修订未产生有效修订（所有修改均与原文一致），请人工处理。')
  })

  it('defines G2 P0/P1 vs P2 boundary in prompt, passes P2-only suggestions without repair, repairs P1 via bible_repair + g2_2, and blocks persistent P0/P1 or insufficient budget', async () => {
    const sciDramaSource = JSON.stringify([
      [1, '出租屋', '大壮看着手机里的房租提醒发愁', '大壮：这个月工资又延后了'],
      [2, '沙盘空间', '氪氪挥手展开账单面板', '氪氪：先算清不靠工资你能撑几天'],
    ])
    const baseBible = {
      title: '房租倒计时',
      stagingPlan: {
        propsLedger: '第1段大壮持手机查看房租提醒',
        directorPrevis: '第1段平视固定机位接第2段仰拍沙盘',
      },
      handoffs: [{ afterPart: 1, state: '大壮持手机进入沙盘空间' }],
    }

    // 1. G2 prompt contains G2 判定边界 + P0/P1 vs P2 boundary, and P2-only passes directly without bible_repair
    const p2Audit = audit()
    const p2Actions: string[] = []
    const p2Gates = stagedChecks(p2Audit, 'G1 G4', sciDramaSource, async (action, prompt) => {
      p2Actions.push(action)
      expect(prompt).toContain('G2 判定边界')
      expect(prompt).toContain('P0/P1')
      expect(prompt).toContain('P2')
      expect(prompt).toContain('directorPrevis')
      return {
        checks: [
          { rule: '主线与反转', quote: '房租倒计时', result: 'pass', severity: 'none', finding: '主线与反转结构清晰' },
          { rule: '人物动机与知情状态', quote: '大壮持手机进入沙盘空间', result: 'pass', severity: 'none', finding: '人物知情起点符合设定' },
          { rule: '道具与空间交接', quote: '第1段大壮持手机查看房租提醒', result: 'issue', severity: 'P2', finding: '总纲已声明手机归属，逐拍搁置手部过渡可在正文阶段细化' },
          { rule: '导演预演', quote: '第1段平视固定机位接第2段仰拍沙盘', result: 'issue', severity: 'P2', finding: '总纲已给出总体机位方向，非屏幕替代音效细节待正文落实' },
        ],
      }
    }, [], { commerceMode: false })

    const p2Result = await p2Gates.verifyOutline(baseBible)
    expect(p2Result).toBe(baseBible)
    expect(p2Actions).toEqual(['g2_1'])
    expect(p2Audit.gates?.[0].passed).toBe(true)

    // 2. G2 Round 1 P1 triggers bible_repair -> G2 Round 2 (g2_2) and returns repairedBible when Round 2 passes
    const repairAudit = audit()
    const repairActions: string[] = []
    const repairGates = stagedChecks(repairAudit, 'G1 G4', sciDramaSource, async (action, prompt) => {
      repairActions.push(action)
      if (action === 'g2_1') {
        return {
          checks: [
            { rule: '主线与反转', quote: '房租倒计时', result: 'pass', severity: 'none', finding: '主线结构完整' },
            { rule: '人物动机与知情状态', quote: '大壮持手机进入沙盘空间', result: 'pass', severity: 'none', finding: '人物知情状态自洽' },
            { rule: '道具与空间交接', quote: '第1段大壮持手机查看房租提醒', result: 'issue', severity: 'P1', finding: '第1段手机与第2段沙盘空间交接存在矛盾' },
            { rule: '导演预演', quote: '第1段平视固定机位接第2段仰拍沙盘', result: 'pass', severity: 'none', finding: '导演预演方向明确' },
          ],
        }
      }
      if (action === 'bible_repair') {
        expect(prompt).toContain('第1段手机与第2段沙盘空间交接存在矛盾')
        return {
          ...baseBible,
          stagingPlan: {
            propsLedger: '第1段末大壮将手机放入裤兜，第2段沙盘空间中不再手持手机',
            directorPrevis: '第1段平视固定机位接第2段仰拍沙盘',
          },
          handoffs: [{ afterPart: 1, state: '大壮将手机放入裤兜后进入沙盘空间' }],
        }
      }
      expect(action).toBe('g2_2')
      expect(prompt).toContain('G2 第 2 次审核')
      return {
        checks: [
          { rule: '主线与反转', quote: '房租倒计时', result: 'pass', severity: 'none', finding: '修订后主线结构完整' },
          { rule: '人物动机与知情状态', quote: '大壮将手机放入裤兜后进入沙盘空间', result: 'pass', severity: 'none', finding: '修订后知情线自洽' },
          { rule: '道具与空间交接', quote: '第1段末大壮将手机放入裤兜', result: 'pass', severity: 'none', finding: '修订后道具交接矛盾已消除' },
          { rule: '导演预演', quote: '第1段平视固定机位接第2段仰拍沙盘', result: 'pass', severity: 'none', finding: '修订后导演预演方向完整' },
        ],
      }
    }, [], { commerceMode: false })

    const repaired = await repairGates.verifyOutline(baseBible)
    expect(repairActions).toEqual(['g2_1', 'bible_repair', 'g2_2'])
    expect(repaired).not.toBe(baseBible)
    expect((repaired.stagingPlan as Record<string, string>).propsLedger).toContain('放入裤兜')
    expect(repairAudit.events.some(e => e.includes('总纲修订 · 第 1 次'))).toBe(true)
    expect(repairAudit.gates?.map(g => `${g.gate}:${g.round}:${g.passed}`)).toEqual(['G2:1:false', 'G2:2:true'])

    // 3. Persistent P0/P1 on G2 Round 2 strictly blocks with detailed error message
    const persistentAudit = audit()
    const persistentActions: string[] = []
    const persistentGates = stagedChecks(persistentAudit, 'G1 G4', sciDramaSource, async (action) => {
      persistentActions.push(action)
      if (action === 'bible_repair') {
        return {
          ...baseBible,
          stagingPlan: {
            propsLedger: '第1段大壮手机仍未说明去向',
            directorPrevis: '第1段平视固定机位接第2段仰拍沙盘',
          },
        }
      }
      return {
        checks: [
          { rule: '主线与反转', quote: '房租倒计时', result: 'pass', severity: 'none', finding: '主线结构完整' },
          { rule: '人物动机与知情状态', quote: '大壮持手机进入沙盘空间', result: 'pass', severity: 'none', finding: '人物知情状态自洽' },
          {
            rule: '道具与空间交接',
            quote: action === 'g2_1' ? '第1段大壮持手机查看房租提醒' : '第1段大壮手机仍未说明去向',
            result: 'issue',
            severity: 'P1',
            finding: action === 'g2_1' ? '跨段手机归属矛盾' : '修订后跨段手机归属仍未解决',
          },
          { rule: '导演预演', quote: '第1段平视固定机位接第2段仰拍沙盘', result: 'pass', severity: 'none', finding: '导演预演方向明确' },
        ],
      }
    }, [], { commerceMode: false })

    await expect(persistentGates.verifyOutline(baseBible)).rejects.toThrow(
      'G2 有阻断问题（道具与空间交接（P1）：修订后跨段手机归属仍未解决），请核对源稿或总纲后再运行。',
    )
    expect(persistentActions).toEqual(['g2_1', 'bible_repair', 'g2_2'])
    expect(persistentAudit.gates?.map(g => `${g.gate}:${g.round}:${g.passed}`)).toEqual(['G2:1:false', 'G2:2:false'])

    // 4. Insufficient remaining budget blocks immediately without calling bible_repair
    const tightAudit = { ...audit(), requests: 3, limit: 4 } as PackageAudit
    const tightActions: string[] = []
    const tightGates = stagedChecks(tightAudit, 'G1 G4', sciDramaSource, async (action) => {
      tightActions.push(action)
      return {
        checks: [
          { rule: '主线与反转', quote: '房租倒计时', result: 'pass', severity: 'none', finding: '主线结构完整' },
          { rule: '人物动机与知情状态', quote: '大壮持手机进入沙盘空间', result: 'pass', severity: 'none', finding: '人物知情状态自洽' },
          { rule: '道具与空间交接', quote: '第1段大壮持手机查看房租提醒', result: 'issue', severity: 'P1', finding: '跨段手机归属矛盾' },
          { rule: '导演预演', quote: '第1段平视固定机位接第2段仰拍沙盘', result: 'pass', severity: 'none', finding: '导演预演方向明确' },
        ],
      }
    }, [], { commerceMode: false })

    await expect(tightGates.verifyOutline(baseBible)).rejects.toThrow(
      'G2 有阻断问题（道具与空间交接（P1）：跨段手机归属矛盾），请核对源稿或总纲后再运行。',
    )
    expect(tightActions).toEqual(['g2_1'])
  })

  it('filters commerce rules in G4 when commerceMode is false and allows G4 quotes from source/outline/scenes while blocking fabricated quotes (158.2 G4 scenario)', async () => {
    const instructions = 'G1 到 G4、FD01—FD12、五视角'
    const dramaSource = JSON.stringify([
      [1, '路口', '大壮站在两个储备罐前', '大壮（不假思索）：那肯定是右边啊。'],
      [2, '控制室', '屏幕显示储备变化', '系统：一个月后，左侧储备罐见底。'],
    ])
    const dramaOutline = {
      rewriteSummary: '把这些抽象理财规则转成可操作的虚拟城市闯关戏',
      conflictArc: { payoff: '一个月后，左侧储备罐见底，右侧储备罐仍有金色能源' },
    }
    const dramaScenes = [
      {
        sceneIndex: 1,
        durationSec: 12,
        location: '路口',
        visualAction: '程野站在左右两个储备罐前',
        dialogue: '程野：我先看清两边储备再选右边。',
        beat: '抉择起点',
      },
    ]

    // 1. Non-commerce G4: excludes 商品融合 & 源事实与商品承诺, includes 源事实与授权边界 & 4 perspectives,
    //    and locates quotes from source, outline, and scenes (with or without scene).
    const dramaAudit = audit()
    let dramaPrompt = ''
    const dramaGates = stagedChecks(dramaAudit, instructions, dramaSource, async (_action, prompt) => {
      dramaPrompt = prompt
      const expectedRules = [
        '源事实与授权边界', '总纲兑现与人物动机', '跨场道具与动作', '对白重合与结尾重复',
        'FD01', 'FD02', 'FD03', 'FD04', 'FD05', 'FD06', 'FD07', 'FD08', 'FD09', 'FD10', 'FD11', 'FD12',
        '原片事实', '编剧因果', '导演执行', '普通观众理解',
      ]
      return {
        checks: expectedRules.map(rule => ({
          rule,
          ...(rule === '源事实与授权边界' ? { scene: 1 } : {}),
          quote: rule === 'FD03'
            ? '大壮（不假思索）：那肯定是右边啊。'
            : rule === 'FD08'
              ? '一个月后，左侧储备罐见底，右侧储备罐仍有金色能源'
              : rule === 'FD12'
                ? '把这些抽象理财规则转成可操作的虚拟城市闯关戏'
                : '程野站在左右两个储备罐前',
          result: 'pass',
          severity: 'none',
          finding: `终审${rule}已核对源稿、总纲与正文`,
        })),
      }
    }, [], { commerceMode: false })

    await expect(dramaGates.check('G4', dramaOutline, dramaScenes)).resolves.toEqual([])
    expect(dramaPrompt).not.toContain('商品融合')
    expect(dramaPrompt).not.toContain('源事实与商品承诺')
    expect(dramaPrompt).toContain('源事实与授权边界')
    expect(dramaPrompt).toContain('四视角')
    expect(dramaAudit.gates?.[0].passed).toBe(true)
    expect(dramaAudit.gates?.[0].missing).toEqual([])
    expect(dramaAudit.gates?.[0].results).toHaveLength(20)

    // 2. Commerce mode G4: retains 源事实与商品承诺 & 商品融合
    const commerceAudit = audit()
    let commercePrompt = ''
    const commerceGates = stagedChecks(commerceAudit, instructions, dramaSource, async (_action, prompt) => {
      commercePrompt = prompt
      const expectedRules = [
        '源事实与商品承诺', '总纲兑现与人物动机', '跨场道具与动作', '对白重合与结尾重复',
        'FD01', 'FD02', 'FD03', 'FD04', 'FD05', 'FD06', 'FD07', 'FD08', 'FD09', 'FD10', 'FD11', 'FD12',
        '原片事实', '编剧因果', '导演执行', '商品融合', '普通观众理解',
      ]
      return {
        checks: expectedRules.map(rule => ({
          rule,
          quote: '程野站在左右两个储备罐前',
          result: 'pass',
          severity: 'none',
          finding: `带货终审${rule}已核对`,
        })),
      }
    }, ['金色能源卡'], { commerceMode: true })

    await expect(commerceGates.check('G4', dramaOutline, dramaScenes)).resolves.toEqual([])
    expect(commercePrompt).toContain('源事实与商品承诺')
    expect(commercePrompt).toContain('商品融合')
    expect(commerceAudit.gates?.[0].results).toHaveLength(21)

    // 3. Fabricated quote absent from scenes, outline, and source still blocks in missing
    const fabricatedAudit = audit()
    const fabricatedGates = stagedChecks(fabricatedAudit, 'G1 G4', dramaSource, async () => ({
      checks: [
        { rule: '源事实与授权边界', quote: '这段台词在正文总纲源稿里都不存在', result: 'pass', severity: 'none', finding: '伪造证据不应通过' },
        { rule: '总纲兑现与人物动机', quote: '把这些抽象理财规则转成可操作的虚拟城市闯关戏', result: 'pass', severity: 'none', finding: '总纲兑现已核对' },
        { rule: '跨场道具与动作', quote: '程野站在左右两个储备罐前', result: 'pass', severity: 'none', finding: '道具动作连贯' },
        { rule: '对白重合与结尾重复', quote: '程野：我先看清两边储备再选右边。', result: 'pass', severity: 'none', finding: '对白无重合且结尾无重复' },
      ],
    }), [], { commerceMode: false })

    await expect(fabricatedGates.check('G4', dramaOutline, dramaScenes)).rejects.toThrow('缺证项：源事实与授权边界')
    expect(fabricatedAudit.gates?.[0].passed).toBe(false)
    expect(fabricatedAudit.gates?.[0].missing).toEqual(['源事实与授权边界'])
  })

  it('matches quotes across quote-style/punctuation differences and local multi-clause compression (FD12/FD08) while rejecting fabrications (FD06)', () => {
    const evidence = '总纲核心台词：“钱会断，账不会”。第4场画面：左罐标注3000元、右罐标注9000元，金色液位差异明显。'

    // FD12: corner quotes vs curly double quotes + punctuation normalization
    expect(quoteMatchesEvidence(evidence, '「钱会断，账不会」')).toBe(true)
    expect(quoteMatchesEvidence(evidence, '钱会断, 账不会')).toBe(true)

    // FD08: compressed multi-clause quote within local 200-char window
    expect(quoteMatchesEvidence(evidence, '储备罐标注3000元、9000元，金色液位差异明显')).toBe(true)

    // FD06: fabricated quote or partial fabrication must be rejected
    expect(quoteMatchesEvidence(evidence, '表示动作“表示止损”')).toBe(false)
    expect(quoteMatchesEvidence(evidence, '金色液位差异明显，表示止损')).toBe(false)
    expect(quoteMatchesEvidence(evidence, '左罐标注3000元、右罐标注9000元，最后表示止损')).toBe(false)
    expect(quoteMatchesEvidence(evidence, '表示止损3000元，9000元')).toBe(false)

    // Distance > 200 chars between clauses must be rejected
    const farApart = `左罐标注3000元，${'填充'.repeat(120)}金色液位差异明显`
    expect(quoteMatchesEvidence(farApart, '左罐标注3000元，金色液位差异明显')).toBe(false)
  })

  it('allows unknown with severity "none" when quote is valid, surfaces specific finding, and injects G4 dialogue-evidence boundary in prompt', async () => {
    const dramaSource = JSON.stringify([
      [1, '路口', '大壮站在两个储备罐前', '大壮：我把情境卡片递给你。'],
    ])
    const dramaScenes = [
      { sceneIndex: 1, durationSec: 12, location: '路口', visualAction: '程野站在左右两个储备罐前', dialogue: '程野：我先看清两边。', beat: '起点' },
    ]
    const report = audit()
    let capturedPrompt = ''
    const gates = stagedChecks(report, 'G1 G4', dramaSource, async (_action, prompt) => {
      capturedPrompt = prompt
      return {
        checks: [
          { rule: '源事实与授权边界', quote: '大壮：我把情境卡片递给你。', result: 'unknown', severity: 'none', finding: '情境卡片仅在源稿对白提及，正文未体现卡片去向' },
          { rule: '总纲兑现与人物动机', quote: '程野站在左右两个储备罐前', result: 'pass', severity: 'none', finding: '人物动机与总纲一致' },
          { rule: '跨场道具与动作', quote: '程野站在左右两个储备罐前', result: 'pass', severity: 'none', finding: '道具动作连贯' },
          { rule: '对白重合与结尾重复', quote: '程野：我先看清两边。', result: 'pass', severity: 'none', finding: '对白无重合且无结尾重复' },
        ],
      }
    }, [], { commerceMode: false })

    await expect(gates.check('G4', null, dramaScenes)).rejects.toThrow(
      'G4 缺少可核验的证据或检查范围不完整（源事实与授权边界（证据不足）：情境卡片仅在源稿对白提及，正文未体现卡片去向），已停止交付。',
    )
    expect(capturedPrompt).toContain('源稿任何字段（包含对白台词、旁白或声效）中出现过的道具/设定/元素即为有效源证据')
    expect(report.gates?.[0].passed).toBe(false)
    expect(report.gates?.[0].missing).toEqual([])
    expect(report.gates?.[0].results.find(r => r.rule === '源事实与授权边界')).toMatchObject({
      result: 'unknown',
      severity: 'none',
    })
  })

  it('performs 1 targeted missing_retry when budget allows (passing on recovery, blocking if still missing or budget exhausted)', async () => {
    const dramaSource = JSON.stringify([
      [1, '路口', '左罐标注3000元、右罐标注9000元，金色液位差异明显', '大壮：钱会断，账不会'],
    ])
    const dramaScenes = [
      { sceneIndex: 1, durationSec: 12, location: '路口', visualAction: '左罐标注3000元、右罐标注9000元，金色液位差异明显', dialogue: '程野：“钱会断，账不会”', beat: '对比' },
    ]

    // 1. Recovery succeeds on g4_missing_retry
    const recoverAudit = { ...audit(), requests: 1, limit: 5 } as PackageAudit
    const recoverActions: string[] = []
    let retryPrompt = ''
    const recoverGates = stagedChecks(recoverAudit, 'G1 G4', dramaSource, async (action, prompt) => {
      recoverActions.push(action)
      if (action === 'g4_1') {
        return {
          checks: [
            { rule: '源事实与授权边界', quote: '左罐标注3000元、右罐标注9000元，金色液位差异明显', result: 'pass', severity: 'none', finding: '源事实核对通过' },
            { rule: '总纲兑现与人物动机', quote: '完全编造的摘录', result: 'pass', severity: 'none', finding: '首轮误摘应触发补摘' },
            { rule: '跨场道具与动作', quote: '程野：“钱会断，账不会”', result: 'pass', severity: 'none', finding: '道具动作核对通过' },
            { rule: '对白重合与结尾重复', quote: '大壮：钱会断，账不会', result: 'pass', severity: 'none', finding: '对白无重合且无结尾重复' },
          ],
        }
      }
      retryPrompt = prompt
      return {
        checks: [
          { rule: '总纲兑现与人物动机', quote: '程野：“钱会断，账不会”', result: 'pass', severity: 'none', finding: '补摘后总纲兑现核对通过' },
        ],
      }
    }, [], { commerceMode: false })

    await expect(recoverGates.check('G4', null, dramaScenes)).resolves.toEqual([])
    expect(recoverActions).toEqual(['g4_1', 'g4_missing_retry'])
    expect(retryPrompt).toContain('missing 定向补摘')
    expect(retryPrompt).toContain('["总纲兑现与人物动机"]')
    expect(recoverAudit.gates?.[0].passed).toBe(true)
    expect(recoverAudit.gates?.[0].missing).toEqual([])
    expect(recoverAudit.gates?.[0].results).toHaveLength(4)

    // 2. Still missing after 1 retry strictly blocks without a 2nd retry
    const failAudit = { ...audit(), requests: 1, limit: 5 } as PackageAudit
    const failActions: string[] = []
    const failGates = stagedChecks(failAudit, 'G1 G4', dramaSource, async (action) => {
      failActions.push(action)
      if (action === 'g4_1') {
        return {
          checks: [
            { rule: '源事实与授权边界', quote: '左罐标注3000元、右罐标注9000元，金色液位差异明显', result: 'pass', severity: 'none', finding: '源事实核对通过' },
            { rule: '总纲兑现与人物动机', quote: '完全编造的摘录', result: 'pass', severity: 'none', finding: '首轮误摘应触发补摘' },
            { rule: '跨场道具与动作', quote: '程野：“钱会断，账不会”', result: 'pass', severity: 'none', finding: '道具动作核对通过' },
            { rule: '对白重合与结尾重复', quote: '大壮：钱会断，账不会', result: 'pass', severity: 'none', finding: '对白无重合且无结尾重复' },
          ],
        }
      }
      return {
        checks: [
          { rule: '总纲兑现与人物动机', quote: '二次依然编造', result: 'pass', severity: 'none', finding: '二次补摘仍无法定位' },
        ],
      }
    }, [], { commerceMode: false })

    await expect(failGates.check('G4', null, dramaScenes)).rejects.toThrow('缺证项：总纲兑现与人物动机')
    expect(failActions).toEqual(['g4_1', 'g4_missing_retry'])
    expect(failAudit.gates?.[0].passed).toBe(false)

    // 3. Exhausted budget (requests >= limit) skips missing_retry and blocks immediately
    const noBudgetAudit = { ...audit(), requests: 5, limit: 5 } as PackageAudit
    const noBudgetActions: string[] = []
    const noBudgetGates = stagedChecks(noBudgetAudit, 'G1 G4', dramaSource, async (action) => {
      noBudgetActions.push(action)
      return {
        checks: [
          { rule: '源事实与授权边界', quote: '完全编造的摘录', result: 'pass', severity: 'none', finding: '预算已满不应补摘' },
          { rule: '总纲兑现与人物动机', quote: '程野：“钱会断，账不会”', result: 'pass', severity: 'none', finding: '总纲兑现核对通过' },
          { rule: '跨场道具与动作', quote: '左罐标注3000元、右罐标注9000元，金色液位差异明显', result: 'pass', severity: 'none', finding: '道具动作核对通过' },
          { rule: '对白重合与结尾重复', quote: '大壮：钱会断，账不会', result: 'pass', severity: 'none', finding: '对白无重合' },
        ],
      }
    }, [], { commerceMode: false })

    await expect(noBudgetGates.check('G4', null, dramaScenes)).rejects.toThrow('缺证项：源事实与授权边界')
    expect(noBudgetActions).toEqual(['g4_1'])
  })

  it('enforces 1:1 per-scene hint in G3 prompts and aggregates multiple valid checks for the same scene (158.2 场6 scenario)', async () => {
    const scene6 = {
      sceneIndex: 6,
      durationSec: 16,
      location: '书房',
      visualAction: '林小满坐在书桌前拿出纸笔，低头整理房租、饮食、水电、交通等必要开支，一笔一笔写下。镜头缓慢拉远，画面渐暗，落在林小满从容笃定的状态。',
      dialogue: '林小满：现在才明白，我还得知道，万一收入暂时停了，我还能撑多长时间。',
      beat: '复盘收尾',
    }
    const multiSource = JSON.stringify([[6, '书房', '桌上的账本缓缓合上', '林小满：现在才明白，我还得知道，万一收入暂时停了，我还能撑多长时间。']])

    const prompts: Record<string, string> = {}
    const report = audit()
    const gates = stagedChecks(report, 'G1 G4', multiSource, async (action, prompt) => {
      prompts[action] = prompt
      if (action === 'g3_1') {
        // 158.2 场6 scenario: g3_1 quote misses 1 char ('桌上的账本缓缓合上' -> '桌上账本缓缓合上')
        return {
          checks: [
            { rule: '场6', scene: 6, quote: '桌上账本缓缓合上', result: 'pass', severity: 'none', finding: '首轮漏字应触发补摘' },
          ],
        }
      }
      // g3_missing_retry returns 3 valid pass objects for 场6
      return {
        checks: [
          {
            rule: '场6',
            scene: 6,
            quote: '林小满坐在书桌前拿出纸笔，低头整理房租、饮食、水电、交通等必要开支，一笔一笔写下',
            result: 'pass',
            severity: 'none',
            finding: '动作与道具整理清晰',
          },
          {
            rule: '场6',
            scene: 6,
            quote: '现在才明白，我还得知道，万一收入暂时停了，我还能撑多长时间。',
            result: 'pass',
            severity: 'none',
            finding: '对白紧扣核心主题',
          },
          {
            rule: '场6',
            scene: 6,
            quote: '镜头缓慢拉远，画面渐暗，落在林小满从容笃定的状态。',
            result: 'pass',
            severity: 'none',
            finding: '结尾镜头状态收束到位',
          },
        ],
      }
    }, [], { commerceMode: false })

    await expect(gates.check('G3', null, [scene6])).resolves.toEqual([])
    expect(prompts.g3_1).toContain('每场仅输出 1 个对象，不得为同一场次输出多条对象')
    expect(prompts.g3_1).toContain('"scene":1')
    expect(prompts.g3_missing_retry).toContain('每场仅输出 1 个对象，不得为同一场次输出多条对象')
    expect(prompts.g3_missing_retry).toContain('"scene":1')
    expect(report.gates?.[0].passed).toBe(true)
    expect(report.gates?.[0].missing).toEqual([])
    expect(report.gates?.[0].results).toHaveLength(1)
    expect(report.gates?.[0].results[0]).toMatchObject({
      rule: '场6',
      scene: 6,
      result: 'pass',
      severity: 'none',
    })

    // Fabricated quote in one of the multiple G3 objects still strictly blocks into missing
    const badReport = audit()
    const badGates = stagedChecks(badReport, 'G1 G4', multiSource, async (action) => {
      if (action === 'g3_1') {
        return { checks: [{ rule: '场6', scene: 6, quote: '桌上账本缓缓合上', result: 'pass', severity: 'none', finding: '首轮漏字触发补摘' }] }
      }
      return {
        checks: [
          { rule: '场6', scene: 6, quote: '林小满坐在书桌前拿出纸笔', result: 'pass', severity: 'none', finding: '真实动作描写' },
          { rule: '场6', scene: 6, quote: '完全不存在的伪造对白', result: 'pass', severity: 'none', finding: '伪造证据必须拦截' },
        ],
      }
    }, [], { commerceMode: false })

    await expect(badGates.check('G3', null, [scene6])).rejects.toThrow('缺证项：场6')
    expect(badReport.gates?.[0].passed).toBe(false)
    expect(badReport.gates?.[0].missing).toEqual(['场6'])
  })

  it('allows repair when G4 problems omit scene numbers (Set {} instead of Set { undefined }) and preserves pendingGateScenes/pendingEdits on repair failure', async () => {
    const multiSource = JSON.stringify([
      [1, '客厅', '咕噜站在桌前', '咕噜：先算清房租、吃饭、水电。'],
      [2, '书房', '大壮低头记账', '大壮：我记下来了。'],
    ])
    const draftScenes = [
      { sceneIndex: 1, durationSec: 12, location: '客厅', visualAction: '咕噜站在桌前', dialogue: '咕噜：先算清必要开支。', beat: '起' },
      { sceneIndex: 2, durationSec: 12, location: '书房', visualAction: '大壮低头记账', dialogue: '大壮：先记一笔。', beat: '承' },
    ]

    // 1. G4 returns P1 without scene -> repair_1 edits scene 2 -> succeeds on round 2
    const okAudit = audit()
    const okGates = stagedChecks(okAudit, 'G1 G4', multiSource, async (action) => {
      if (action.startsWith('g3_')) {
        return {
          checks: [
            { rule: '场1', scene: 1, quote: '咕噜站在桌前', result: 'pass', severity: 'none', finding: '第1场结构完整' },
            { rule: '场2', scene: 2, quote: '大壮低头记账', result: 'pass', severity: 'none', finding: '第2场结构完整' },
          ],
        }
      }
      if (action === 'g4_1') {
        return {
          checks: [
            { rule: '源事实与授权边界', quote: '大壮低头记账', result: 'issue', severity: 'P1', finding: '场2对白未明示房租、吃饭、水电' },
            { rule: '总纲兑现与人物动机', quote: '咕噜站在桌前', result: 'pass', severity: 'none', finding: '总纲动机一致' },
            { rule: '跨场道具与动作', quote: '大壮低头记账', result: 'pass', severity: 'none', finding: '道具动作连贯' },
            { rule: '对白重合与结尾重复', quote: '大壮：先记一笔。', result: 'pass', severity: 'none', finding: '对白无重合且无重复' },
          ],
        }
      }
      if (action === 'repair_1') {
        return {
          edits: [
            { scene: 2, field: 'dialogue', before: '大壮：先记一笔。', after: '大壮：房租、吃饭、水电我都记下了。' },
          ],
        }
      }
      return {
        checks: [
          { rule: '源事实与授权边界', quote: '大壮：房租、吃饭、水电我都记下了。', result: 'pass', severity: 'none', finding: '已补齐房租吃饭水电' },
          { rule: '总纲兑现与人物动机', quote: '咕噜站在桌前', result: 'pass', severity: 'none', finding: '总纲动机一致' },
          { rule: '跨场道具与动作', quote: '大壮低头记账', result: 'pass', severity: 'none', finding: '道具动作连贯' },
          { rule: '对白重合与结尾重复', quote: '大壮：房租、吃饭、水电我都记下了。', result: 'pass', severity: 'none', finding: '对白无重合且无重复' },
        ],
      }
    }, [], { commerceMode: false })

    const finished = await okGates.finish({}, draftScenes)
    expect(finished[1].dialogue).toBe('大壮：房租、吃饭、水电我都记下了。')

    // 2. When repair_2 fails (e.g. before mismatch), pendingGateScenes retains repair_1 edits and pendingEdits captures repair_2 suggestions
    const failAudit = audit()
    const failGates = stagedChecks(failAudit, 'G1 G4', multiSource, async (action) => {
      if (action.startsWith('g3_')) {
        return {
          checks: [
            { rule: '场1', scene: 1, quote: '咕噜站在桌前', result: 'pass', severity: 'none', finding: '第1场结构完整' },
            { rule: '场2', scene: 2, quote: '大壮低头记账', result: 'pass', severity: 'none', finding: '第2场结构完整' },
          ],
        }
      }
      if (action === 'g4_1' || action === 'g4_2') {
        return {
          checks: [
            { rule: '源事实与授权边界', scene: 2, quote: '大壮低头记账', result: 'issue', severity: 'P1', finding: '场2需要补充细节' },
            { rule: '总纲兑现与人物动机', quote: '咕噜站在桌前', result: 'pass', severity: 'none', finding: '总纲动机一致' },
            { rule: '跨场道具与动作', quote: '大壮低头记账', result: 'pass', severity: 'none', finding: '道具动作连贯' },
            { rule: '对白重合与结尾重复', quote: '大壮低头记账', result: 'pass', severity: 'none', finding: '对白无重合且无重复' },
          ],
        }
      }
      if (action === 'repair_1') {
        return {
          edits: [
            { scene: 2, field: 'dialogue', before: '大壮：先记一笔。', after: '大壮：第一轮已修订对白。' },
          ],
        }
      }
      return {
        edits: [
          { scene: 2, field: 'dialogue', before: '不存在的旧原文', after: '大壮：第二轮建议对白。' },
        ],
      }
    }, [], { commerceMode: false })

    await expect(failGates.finish({}, draftScenes)).rejects.toThrow('原文不匹配')
    expect(failAudit.pendingGateScenes?.[1].dialogue).toBe('大壮：第一轮已修订对白。')
    expect(failAudit.pendingEdits).toHaveLength(1)
    expect(failAudit.pendingEdits?.[0]).toMatchObject({
      scene: 2,
      field: 'dialogue',
      rejectReason: '原文不匹配',
    })
  })

  it('isolates G3 g3_missing_retry payload to only missing scenes without source/outline and injects non-light rewrite boundary', async () => {
    const multiSource = JSON.stringify([
      [1, '客厅', '咕噜站在客厅', '咕噜：第一场旧台词'],
      [2, '书房', '大壮打开账本', '大壮：第二场旧台词'],
    ])
    const scenes = [
      { sceneIndex: 1, durationSec: 12, location: '客厅', visualAction: '周师傅站在客厅', dialogue: '周师傅：第一场新台词', beat: '起' },
      { sceneIndex: 2, durationSec: 12, location: '书房', visualAction: '林小川打开账本', dialogue: '林小川：第二场新台词', beat: '承' },
    ]
    const outline = { title: '新版', characterRenameMap: { 咕噜: '周师傅', 大壮: '林小川' } }
    const prompts: Record<string, string> = {}
    const report = audit()
    const gates = stagedChecks(report, 'G1 G4', multiSource, async (action, prompt) => {
      prompts[action] = prompt
      if (action === 'g3_1') {
        return {
          checks: [
            { rule: '场1', scene: 1, quote: '周师傅站在客厅', result: 'pass', severity: 'none', finding: '第1场结构完整' },
            { rule: '场2', scene: 2, quote: '腕师傅打开账本', result: 'pass', severity: 'none', finding: '第2场错字触发补摘' },
          ],
        }
      }
      if (action === 'g3_missing_retry') {
        return {
          checks: [
            { rule: '场2', scene: 2, quote: '林小川打开账本', result: 'pass', severity: 'none', finding: '第2场补摘定位成功' },
          ],
        }
      }
      return {
        checks: [
          { rule: '源事实与授权边界', quote: '林小川打开账本', result: 'pass', severity: 'none', finding: '源事实保留完整' },
          { rule: '总纲兑现与人物动机', quote: '周师傅站在客厅', result: 'pass', severity: 'none', finding: '总纲兑现一致' },
          { rule: '跨场道具与动作', quote: '林小川打开账本', result: 'pass', severity: 'none', finding: '道具动作连贯' },
          { rule: '对白重合与结尾重复', quote: '林小川：第二场新台词', result: 'pass', severity: 'none', finding: '对白无重合且无重复' },
        ],
      }
    }, [], { commerceMode: false, rewriteIntensity: 'medium' })

    await expect(gates.finish(outline, scenes)).resolves.toHaveLength(2)

    // G3 missing_retry must NOT contain source, outline, or unrelated scene 1
    const retryPayload = JSON.parse(prompts.g3_missing_retry.split('\n').at(-1)!)
    expect(retryPayload.missingRules).toEqual(['场2'])
    expect(retryPayload.source).toBeUndefined()
    expect(retryPayload.outline).toBeUndefined()
    expect(retryPayload.scenes).toHaveLength(1)
    expect(retryPayload.scenes[0].sceneIndex).toBe(2)
    expect(prompts.g3_missing_retry).toContain('严禁引用 source/outline 中的旧角色名')

    // G3 & G4 prompts in medium mode include the non-light rewrite flexibility boundary
    expect(prompts.g3_1).toContain('二创改写边界（非轻度模式）')
    expect(prompts.g4_1).toContain('二创改写边界（非轻度模式）')
  })
})
