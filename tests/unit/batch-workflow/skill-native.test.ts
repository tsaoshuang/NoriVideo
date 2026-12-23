import { it, expect, vi, afterEach } from 'vitest'
import { adaptStageRows, PackageFormatError } from '@/lib/batch-workflow/skill-output'
import { preparePackageSession, runPackageRequest, packagePrompt } from '@/lib/batch-workflow/package-agent'
import { buildStage4SingleStoryboardPrompts } from '@/lib/batch-workflow/executor'
import { directionNotices } from '@/lib/batch-workflow/direction-notices'
import { readDirections, recheckDirectionPlan } from '@/lib/batch-workflow/board-direction'
import { assertStrictWorkflowArtifact } from '@/lib/batch-workflow/quality'
import { workflowSkill } from './workflow-skill.fixture'
const action = 'batch-workflow.storyboard'
const table = '|镜头ID|来源场号|时长|视频提示词|引用资产ID|\n|---|---|---|---|---|\n|001|2|2.5秒|甲\\|乙<br>风|a,b|'
const main = '## Workflow\n1. Choose\n2. Deliver\nOptional [form](forms/a.md)'
const files = { 'SKILL.md': main, 'forms/a.md': '# Form\nFORM-A', 'notes/b.txt': 'NOTE-B' }
const opts = { id: 'custom', version: 1, limit: 4, paths: [], instruction: '' }
function open(limit = 4) {
  vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'tester')
  vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'custom')
  const skill = workflowSkill({
    id: 'custom',
    version: 1,
    stage: 'storyboard',
    systemPrompt: '[出镜角色-物品-场景]',
    skillPackage: { files },
    persistedPackage: true,
  })
  const s = preparePackageSession(skill, 'storyboard', { ...opts, limit }, 'tester')!
  return { s, skill }
}
afterEach(() => vi.unstubAllEnvs())

it('rechecks long direction plans without buying the same answer again, only for identical inputs', async () => {
  const { s, skill } = open()
  const planAction = `${action}.direction_plan`
  const ranges = [{ start: 1, end: 2, units: [{ dialogue: '请你打开这扇门' }] }]
  const row = { start: 1, end: 2, opening: '走向房门', closing: '站在门边', design: '镜'.repeat(4500), quote: '打开这扇门' }
  const text = JSON.stringify({ plan: [row] })
  await runPackageRequest(s, planAction, 'source', async () => ({ text, modelKey: 'm' }))
  Object.assign(s.audit, { contextKey: 'context', planBoard: true, failedAction: planAction })
  const resume = () => preparePackageSession(skill, 'storyboard', { ...opts, resume: true }, 'tester', s.audit)!
  const next = resume()
  expect(next.cache.size).toBe(0)
  recheckDirectionPlan(next, planAction, ranges)
  const invoke = vi.fn(async () => ({ text, modelKey: 'm' }))
  await runPackageRequest(next, planAction, 'source', invoke)
  expect(next.audit.requests).toBe(1)
  const changed = resume()
  recheckDirectionPlan(changed, planAction, ranges)
  await expect(runPackageRequest(changed, planAction, 'changed', invoke)).rejects.toThrow('输入发生变化')
  expect(invoke).not.toHaveBeenCalled()
  const invalid = resume()
  recheckDirectionPlan(invalid, planAction, [{ ...ranges[0], start: 99, units: [] }])
  expect(invalid.cache.size).toBe(0)
  expect(readDirections({ plan: [row] }, [{ ...ranges[0], units: [{ cuts: [{ line: row.quote }] }] }])).toEqual([row])
  expect(directionNotices([row])).toEqual(['第 1 段镜头设计较长（4500 字），已完整保留。'])
  const long = { ...row, opening: '起'.repeat(2001), closing: '尾'.repeat(2002), quote: '原'.repeat(601) }
  const plan = readDirections({ plan: [long] }, [{ ...ranges[0], units: [{ dialogue: long.quote }] }])
  expect(plan).toEqual([long])
  expect(directionNotices(plan)).toHaveLength(4)
  expect(directionNotices([{ ...row, design: '镜'.repeat(4000) }])).toEqual([])
  expect(directionNotices(readDirections({ plan: [{ ...row, design: '推近' }] }, ranges))[0]).toContain('较简略')
  expect(() => readDirections({ plan: [] }, ranges)).toThrow('覆盖')
  expect(readDirections({ plan: [long] }, ranges)).toHaveLength(1)
  for (const [patch, reason] of [[{ design: '  ' }, '镜头设计'],
    [{ opening: '' }, '开场交接'], [{ closing: '' }, '收尾交接'], [{ start: 2 }, '场次范围']] as const) {
    expect(() => readDirections({ plan: [{ ...row, ...patch }] }, ranges)).toThrow(reason)
  }
})
it('still stops truncated responses and blocks excess total context before the next request', async () => {
  const { s } = open()
  const invoke = vi.fn(async () => ({ text: '{"plan":[]}', truncated: true, modelKey: 'm' }))
  await expect(runPackageRequest(s, `${action}.direction_plan`, 'source', invoke)).rejects.toThrow('截断')
  expect(s.audit.turns[0].truncated).toBe(true)
  const fresh = open().s
  fresh.prompt += '文'.repeat(400000)
  await expect(runPackageRequest(fresh, action, 'source', invoke)).rejects.toThrow('40 万')
  expect(invoke).toHaveBeenCalledTimes(1)
  expect(fresh.audit.requests).toBe(0)
})
const read = JSON.stringify({ tool: 'read_skill_files', args: { paths: ['forms/a.md', 'notes/b.txt'] } })
it('indexes optional links and records files only after the next model response', async () => {
  const { s } = open()
  expect(s.prompt).not.toContain('FORM-A')
  expect(s.audit.guide).toMatchObject({ steps: ['Choose', 'Deliver'], linked: ['forms/a.md'] })
  const invoke = vi.fn(async (context: string) => ({
    text: context.includes('FORM-A') ? table : read,
    modelKey: 'm',
    chargedCostCny: 1,
  }))
  const result = await runPackageRequest(s, action, 'batch', invoke)
  expect(result.chargedCostCny).toBe(2)
  expect(invoke.mock.calls[1][0]).toContain('NOTE-B')
  expect(s.audit.turns[1].text).toBe(table)
  expect(s.audit.guide?.deliveries).toEqual([{ action, paths: ['forms/a.md', 'notes/b.txt'] }])
  expect(result.json.shots).toEqual([
    { shotId: '001', sceneIndex: 2, durationSec: 2.5, videoPrompt: '甲|乙\n风', referencedAssetIds: ['a', 'b'] },
  ])
  assertStrictWorkflowArtifact('storyboard', result.json, ['a', 'b'])
  expect(() => assertStrictWorkflowArtifact('storyboard', result.json, ['a'])).toThrow(/非法资产/)
})
it('does not send a parallel scene request stopped during its progress callback', async () => {
  const { s } = open()
  Object.assign(s.audit, {planBoard:true, parallelScenes:true})
  s.onRequest = async () => { s.stopped = true }
  let invoked = false
  await expect(runPackageRequest(s, 'batch-workflow.storyboard.chunk_2', 'test', async () => {
    invoked = true
    return {text:'{}',modelKey:'test'}
  })).rejects.toThrow(/停止/)
  expect(invoked).toBe(false)
  expect(s.audit.requests).toBe(0)
})

it('does not count tools stranded by the limit', async () => {
  const { s } = open(1)
  await expect(runPackageRequest(s, action, 'batch', async () => ({ text: read, modelKey: 'm' }))).rejects.toThrow(
    /上限/,
  )
  expect(s.audit.guide?.deliveries).toEqual([])
})
it('rejects unknown files as one batch', async () => {
  const { s } = open()
  await expect(
    runPackageRequest(s, action, 'batch', async () => ({
      text: read.replace('notes/b.txt', '../bad'),
      modelKey: 'm',
    })),
  ).rejects.toThrow(PackageFormatError)
  expect(s.audit.requests).toBe(1)
})
it('keeps platform constraints without a fixed shooting style', () => {
  const { skill, s } = open()
  const prompts = buildStage4SingleStoryboardPrompts({
    skill,
    maxShotDuration: 15,
    videoModelKey: 'test',
    videoCaps: { supportsFirstLastFrame: true, durationRange: { min: 4, max: 15, allowed: [4, 6, 15] } },
    aspectRatio: '9:16',
    visualStyle: { name: '', prompt: '' },
    stageParams: { boardMode: 'strict' },
    upstreamUnitCount: 1,
    upstreamDurationSec: 6,
    expectedShots: 1,
    effectiveRequestedShotCount: 0,
    assetContextJson: '{}',
    compactUpstreamJson: '{}',
  })
  const text = packagePrompt(s, prompts.systemPrompt) + prompts.userPrompt
  expect(text).toContain('禁止生成字幕')
  expect(text).toContain('逐条一对一')
  expect(text).not.toMatch(/六段式|run_skill_script|严禁细碎|常规优先/)
  expect(text.split(main)).toHaveLength(2)
})
it('retains pre-upgrade prompts on resume', () => {
  const { s, skill } = open()
  delete s.audit.contractVersion
  delete s.audit.guide
  s.audit.requests = 1
  s.audit.turns.push({ action, modelKey: 'm', inputHash: 'old', text: '{}' })
  const next = preparePackageSession(skill, 'storyboard', { ...opts, resume: true }, 'tester', s.audit)!
  expect(next.prompt).not.toContain('read_skill_files')
  expect(next.audit.contractVersion).toBeUndefined()
})
it('adapts only complete rows for the requested final stage', () => {
  expect(
    adaptStageRows(
      'asset_extraction',
      'batch-workflow.asset_extraction',
      '```md\n资产ID|类型|名称|图片提示词\n---|---|---|---\nA|角色|甲|雨中\n```',
    )?.json.items,
  ).toEqual([{ id: 'A', kind: 'character', name: '甲', imagePrompt: '雨中' }])
  const rows = [{ sceneIndex: 1, location: '内', beat: '雨', visualAction: '看', durationSec: 12 }]
  expect(
    adaptStageRows('script_rewrite', 'batch-workflow.script_rewrite.chunk_2', JSON.stringify(rows))?.json.scenes,
  ).toEqual(rows)
  expect(adaptStageRows('storyboard', action + '.direction_plan', table)).toBeUndefined()
  expect(adaptStageRows('storyboard', action, read)).toBeUndefined()
})
it.each([
  table.replace('时长', '来源场号'),
  table + '\n尾注',
  table.replace('2.5秒', '-1'),
  table.replace('镜头ID', '未知字段'),
  '[{"tool":"ask_user"}]',
])('rejects ambiguous output %#', (raw) =>
  expect(() => adaptStageRows('storyboard', action, raw)).toThrow(PackageFormatError),
)
