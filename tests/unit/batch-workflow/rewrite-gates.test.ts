import { describe, expect, it } from 'vitest'
import { cleanDialogueTags, continuityWarnings } from '@/lib/batch-workflow/rewrite-continuity'
import { stagedChecks } from '@/lib/batch-workflow/rewrite-gates'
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
})
