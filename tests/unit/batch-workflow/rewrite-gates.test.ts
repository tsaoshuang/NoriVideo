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
})
