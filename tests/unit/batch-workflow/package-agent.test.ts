import { it, expect, vi, afterEach } from 'vitest'
import { packagePrompt, preparePackageSession, runPackageRequest } from '@/lib/batch-workflow/package-agent'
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

  const reviewPrompt = packagePrompt(s, 'base', 'batch-workflow.script_rewrite.g3_1')
  expect(reviewPrompt).toContain('超长审校清单内容')
  expect(reviewPrompt).not.toContain('带货与反派强约束')
})
