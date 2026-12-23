import { it, expect, vi, afterEach } from 'vitest'
import {
  packagePrompt,
  preparePackageSession,
  runPackageRequest,
  truncateSkillMarkdown,
} from '@/lib/batch-workflow/package-agent'
import type { WorkflowSkillDTO } from '@/lib/batch-workflow/types'

function session(files: Record<string, string>) {
  vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'tester')
  vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'custom')
  const skill = {
    id: 'custom',
    version: 1,
    stage: 'storyboard',
    skillPackage: { files },
    persistedPackage: true,
  } as WorkflowSkillDTO
  const opts = { id: 'custom', version: 1, limit: 16, instruction: '', paths: [] }
  expect(preparePackageSession(skill, 'storyboard', undefined, 'tester')).toBeNull()
  expect(() =>
    preparePackageSession({ ...skill, persistedPackage: false }, 'storyboard', opts, 'tester'),
  ).toThrow()
  expect(() => preparePackageSession(skill, 'storyboard', opts, '')).toThrow()
  expect(preparePackageSession(skill, 'storyboard', opts, 'other')?.audit.skillId).toBe(skill.id)
  return preparePackageSession(skill, 'storyboard', opts, 'tester')!
}
afterEach(() => vi.unstubAllEnvs())
it('refuses unauthorized scripts on every separate request without executing a tool or auto-retrying', async () => {
  const s = session({ 'SKILL.md': 'prompt', 'references/test.md': 'abc' })
  const invoke = vi.fn(async () => ({ text: '{"tool":"run_skill_script","args":{}}', modelKey: 'test' }))
  await expect(runPackageRequest(s, 'test', '', invoke)).rejects.toThrow(/未授权/)
  expect(invoke).toHaveBeenCalledOnce()
  await expect(runPackageRequest(s, 'test', '', invoke)).rejects.toThrow(/未授权/)
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(s.audit.events.some(e => e.includes('run_skill_script'))).toBe(false)
})

it('trims preloaded script_rewrite references per step when more than 4 files are loaded', () => {
  vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'tester')
  vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'custom')
  const files: Record<string, string> = {
    'SKILL.md': 'prompt',
    'references/core/causality.md': '因果核心准则',
    'references/core/dialogue.md': '对白原创核心准则',
    'references/review/checklist.md': '超长审校清单内容',
    'references/commerce/villain-rules.md': '带货与反派强约束',
    'references/templates/extra.md': '模板示例内容',
  }
  const skill = {
    id: 'custom',
    version: 1,
    stage: 'script_rewrite',
    skillPackage: { files },
    persistedPackage: true,
  } as WorkflowSkillDTO
  const opts = {
    id: 'custom',
    version: 1,
    limit: 16,
    instruction: '',
    paths: [
      'references/core/causality.md',
      'references/core/dialogue.md',
      'references/review/checklist.md',
      'references/commerce/villain-rules.md',
      'references/templates/extra.md',
    ],
  }
  const s = preparePackageSession(skill, 'script_rewrite', opts, 'tester')!
  s.audit.commerceMode = false

  const chunkPrompt = packagePrompt(s, 'base', 'batch-workflow.script_rewrite.chunk_1')
  expect(chunkPrompt).toContain('对白原创核心准则')
  expect(chunkPrompt).not.toContain('超长审校清单内容')
  expect(chunkPrompt).not.toContain('带货与反派强约束')
  // Trimmed files must appear in dynamic unloaded file directory so the model can still read them on demand
  expect(chunkPrompt).toContain('未预载文件目录')
  const chunkIndexMatch = chunkPrompt.match(/未预载文件目录（标题仅作索引）：(\[[^\n]+\])/)
  expect(chunkIndexMatch).toBeTruthy()
  const chunkUnloadedPaths = (JSON.parse(chunkIndexMatch![1]) as { path: string }[]).map((row) => row.path)
  expect(chunkUnloadedPaths).toContain('references/review/checklist.md')
  expect(chunkUnloadedPaths).toContain('references/commerce/villain-rules.md')
  expect(chunkUnloadedPaths).toContain('references/templates/extra.md')
  expect(chunkUnloadedPaths).not.toContain('references/core/dialogue.md')
  expect(chunkUnloadedPaths).not.toContain('SKILL.md')

  const reviewPrompt = packagePrompt(s, 'base', 'batch-workflow.script_rewrite.g3_1')
  expect(reviewPrompt).toContain('超长审校清单内容')
  expect(reviewPrompt).not.toContain('带货与反派强约束')
  // Real injected paths & preloadCount reflect actual deduped injected files, not all 6 declared preloaded paths
  expect(s.audit.declaredPreloadCount).toBe(6)
  expect(s.audit.preloaded).toHaveLength(6)
  expect(s.audit.injectedPaths).toEqual([
    'SKILL.md',
    'references/core/dialogue.md',
    'references/core/causality.md',
    'references/review/checklist.md',
  ])
  expect(s.audit.preloadCount).toBe(4)
  expect(s.audit.stepPreloads).toEqual([
    { action: 'batch-workflow.script_rewrite.chunk_1', paths: ['SKILL.md', 'references/core/dialogue.md'] },
    {
      action: 'batch-workflow.script_rewrite.g3_1',
      paths: ['SKILL.md', 'references/core/causality.md', 'references/review/checklist.md'],
    },
  ])

  // json_repair omits creation reference docs and SKILL.md
  const repairPrompt = packagePrompt(s, '【总纲结构补正】只输出JSON', 'batch-workflow.script_rewrite.bible_structure_repair')
  expect(repairPrompt).toContain('【总纲结构补正】只输出JSON')
  expect(repairPrompt).toContain('安装包轻量修补')
  expect(repairPrompt).not.toContain('因果核心准则')
  expect(repairPrompt).not.toContain('对白原创核心准则')
  expect(repairPrompt).not.toContain('超长审校清单内容')
  expect(s.audit.stepPreloads?.find((r) => r.action.endsWith('.bible_structure_repair'))?.paths).toEqual([])
})

it('truncates SKILL.md at the last newline before skillCap with a notice instead of slicing lines mid-path', () => {
  const repeatedLine = '- 必读规则：`references/dialogue-redundancy-and-scene-register.md`（禁止腰斩路径）\n'
  const hugeSkill = repeatedLine.repeat(400) // > 18000 chars
  const truncated = truncateSkillMarkdown(hugeSkill, 18000)
  expect(truncated.length).toBeLessThanOrEqual(18000)
  expect(truncated).toContain('SKILL.md 其余内容已按本步上下文预算安全截断')
  const [body] = truncated.split('\n\n[... SKILL.md')
  const lines = body.split('\n')
  expect(lines.every((line) => line === repeatedLine.trimEnd())).toBe(true)

  vi.stubEnv('WORKFLOW_PACKAGE_AGENT_ACTOR', 'tester')
  vi.stubEnv('WORKFLOW_PACKAGE_AGENT_IDS', 'custom')
  const files: Record<string, string> = {
    'SKILL.md': hugeSkill,
    'references/a-causality.md': '因果规则',
    'references/b-dialogue.md': '对白规则',
    'references/c-review.md': '审核规则',
    'references/d-pacing.md': '节奏规则',
    'references/e-extra.md': '补充资料',
  }
  const skill = {
    id: 'custom',
    version: 1,
    stage: 'script_rewrite',
    skillPackage: { files },
    persistedPackage: true,
  } as WorkflowSkillDTO
  const s = preparePackageSession(
    skill,
    'script_rewrite',
    { id: 'custom', version: 1, limit: 16, instruction: '', paths: Object.keys(files).filter((k) => k !== 'SKILL.md') },
    'tester',
  )!
  const biblePrompt = packagePrompt(s, 'base', 'batch-workflow.script_rewrite.bible')
  expect(biblePrompt).toContain('SKILL.md 其余内容已按本步上下文预算安全截断')
  expect(biblePrompt).not.toMatch(/references\/dialogue-redundancy-and-scene-reg(?!ister\.md)/)
})
