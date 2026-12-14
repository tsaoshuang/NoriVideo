// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PromptDiffViewer,
  buildCollapsedDiffHunks,
  computePromptLineDiff,
} from '@/components/batch-workflow/skill-studio/PromptDiffViewer'
import {
  SkillConfigDiffSummary,
  computeSkillConfigDiffs,
} from '@/components/batch-workflow/skill-studio/SkillConfigDiffSummary'
import { SkillLibraryModal } from '@/components/batch-workflow/SkillLibraryModal'
import { SkillRefinementDock } from '@/components/batch-workflow/SkillRefinementDock'
import type { WorkflowSkillDTO } from '@/lib/batch-workflow/types'

vi.mock('@/components/frameos/ViewportDialogLayer', () => ({
  ViewportDialogLayer: ({ children }: { children: ReactNode }) => <div data-testid="dialog-layer">{children}</div>,
}))

vi.mock('@/components/ui/icons', () => ({
  AppIcon: ({ name }: { name: string }) => <span data-icon={name} />,
}))

vi.mock('@/lib/api-fetch', () => ({
  apiFetch: vi.fn(),
}))

import { apiFetch } from '@/lib/api-fetch'

const apiFetchMock = vi.mocked(apiFetch)

const builtinSkill: WorkflowSkillDTO = {
  id: 'builtin:s2-drama',
  userId: null,
  slug: 's2-drama-default',
  name: '短剧带货爆款洗稿',
  stage: 'script_rewrite',
  track: 'short_drama_commerce',
  description: '将原片节奏改写为强反转带货脚本',
  systemPrompt: '你是顶级短视频编剧。\n第1行要求：前3秒必须有情绪钩子。\n第2行要求：输出标准 JSON。',
  fewShotExamples: [],
  qcRules: { maxChars: 1200, minShots: 4, maxShots: 12, maxShotDurationSec: 8 },
  modelPreferences: { llmModelKey: 'nori::nori-gpt', temperature: 0.7 },
  outputSchema: null,
  version: 1,
  isBuiltin: true,
  isDefault: true,
  parentSkillId: null,
  changeNote: null,
  createdAt: '2026-11-28T00:00:00.000Z',
  updatedAt: '2026-11-28T00:00:00.000Z',
}

const customSkill: WorkflowSkillDTO = {
  ...builtinSkill,
  id: 'skill-custom-1',
  slug: 's2-custom-1',
  name: '自定义洗稿 Skill',
  isBuiltin: false,
  isDefault: false,
  version: 2,
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  apiFetchMock.mockReset()
  apiFetchMock.mockResolvedValue({
    ok: true,
    json: async () => ({ versions: [] }),
  } as unknown as Response)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('PromptDiffViewer & SkillConfigDiffSummary', () => {
  it('computes line diffs and collapses long unchanged context hunks', () => {
    const before = Array.from({ length: 14 }, (_, i) => `line ${i + 1}`).join('\n')
    const after = Array.from({ length: 14 }, (_, i) => (i === 1 ? 'line 2 UPDATED' : `line ${i + 1}`)).join('\n')
    const lines = computePromptLineDiff(before, after)
    expect(lines.filter((l) => l.kind === 'add')).toHaveLength(1)
    expect(lines.filter((l) => l.kind === 'del')).toHaveLength(1)

    const collapsed = buildCollapsedDiffHunks(lines, 2)
    expect(collapsed.some((item) => item.type === 'collapsed')).toBe(true)

    act(() => root.render(<PromptDiffViewer before={before} after={after} />))
    expect(document.querySelector('.wf-prompt-diff')).not.toBeNull()
    expect(document.querySelector('.wf-prompt-diff-fold')).not.toBeNull()
    act(() => {
      document.querySelector<HTMLButtonElement>('.wf-prompt-diff-fold')?.click()
    })
    expect(document.querySelector('.wf-prompt-diff-fold')).toBeNull()
  })

  it('computes structured config diffs for meta, few-shot, qcRules, and modelPreferences', () => {
    const before = {
      name: '旧名称',
      qcRules: { maxChars: 1200, minShots: 4 },
      modelPreferences: { temperature: 0.7 },
      fewShotExamples: [],
    }
    const after = {
      name: '新名称',
      qcRules: { maxChars: 900, minShots: 4, maxShotDurationSec: 8 },
      modelPreferences: { temperature: 0.5 },
      fewShotExamples: [{ title: '示例1', input: '输入', output: '输出' }],
    }
    const diffs = computeSkillConfigDiffs({ before, after })
    expect(diffs.some((d) => d.category === 'meta' && d.label === '名称')).toBe(true)
    expect(diffs.some((d) => d.category === 'fewshot')).toBe(true)
    expect(diffs.some((d) => d.category === 'qc' && d.label.includes('单镜上限'))).toBe(true)
    expect(diffs.some((d) => d.category === 'model')).toBe(true)

    act(() => root.render(<SkillConfigDiffSummary before={before} after={after} />))
    expect(document.querySelectorAll('.wf-skill-diff-pill').length).toBe(diffs.length)
  })
})

describe('Admin System Prompt & Skill Studio (SkillLibraryModal)', () => {
  it('unlocks builtin skill editing (edit-to-derive), guards save-meta-only when prompt dirty, and runs AI refine', async () => {
    apiFetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/api/batch-workflow/skills/refine')) {
        return {
          ok: true,
          json: async () => ({
            proposal: {
              changeSummary: ['强化了前 3 秒冲突钩子并精简冗长约束', '收敛场景时长上限为 8 秒'],
              nextSystemPrompt: '你是顶级短视频编剧。\n第1行要求：第1秒直接抛冲突钩子。\n第2行要求：输出标准 JSON。',
              modelKey: 'nori::nori-gpt',
            },
          }),
        } as unknown as Response
      }
      return {
        ok: true,
        json: async () => ({ versions: [] }),
      } as unknown as Response
    })

    await act(async () => {
      root.render(
        <SkillLibraryModal
          open
          skills={[builtinSkill, customSkill]}
          templates={[]}
          onClose={vi.fn()}
          onChanged={vi.fn()}
          onNotify={vi.fn()}
        />,
      )
    })

    // Built-in skill textarea must NOT be locked/disabled (edit-to-derive workflow)
    const promptArea = document.querySelector<HTMLTextAreaElement>('.wf-studio-prompt-textarea')
    expect(promptArea).not.toBeNull()
    expect(promptArea?.disabled).toBe(false)
    expect(promptArea?.readOnly).toBe(false)

    // Switch to custom skill: name-only edit shows in-place "保存修改" (never creates a new version),
    // and editing prompt switches primary CTA to "发布新版本".
    const navButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.wf-studio-nav-item'))
    const customBtn = navButtons.find((b) => b.textContent?.includes('自定义洗稿 Skill'))
    expect(customBtn).toBeDefined()
    await act(async () => {
      customBtn?.click()
    })

    const saveMetaBtn = () =>
      document.querySelector<HTMLButtonElement>('[data-testid="wf-studio-save-meta"]')
    const publishSkillBtn = () =>
      document.querySelector<HTMLButtonElement>('[data-testid="wf-studio-publish-skill"]')

    // Initially clean: save-meta is shown & disabled; publish button is hidden
    expect(saveMetaBtn()?.disabled).toBe(true)
    expect(publishSkillBtn()).toBeNull()

    // Edit ONLY Skill name -> save-meta becomes enabled and PATCHes in-place without saveAsNewVersion
    const nameInput = Array.from(document.querySelectorAll<HTMLInputElement>('.wf-studio-editor input')).find(
      (inp) => inp.value === customSkill.name,
    )
    expect(nameInput).toBeDefined()
    apiFetchMock.mockImplementationOnce(async () => ({
      ok: true,
      json: async () => ({ skill: { ...customSkill, name: '自定义洗稿 Skill · 改名' } }),
    }) as unknown as Response)
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(nameInput, '自定义洗稿 Skill · 改名')
      nameInput!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(saveMetaBtn()?.disabled).toBe(false)
    expect(publishSkillBtn()).toBeNull()
    await act(async () => {
      saveMetaBtn()?.click()
    })
    const patchCall = apiFetchMock.mock.calls.find(
      ([url, init]) =>
        typeof url === 'string'
        && url.includes(`/api/batch-workflow/skills/${encodeURIComponent(customSkill.id)}`)
        && (init as RequestInit | undefined)?.method === 'PATCH',
    )
    expect(patchCall).toBeDefined()
    const patchBody = JSON.parse(String((patchCall?.[1] as RequestInit | undefined)?.body || '{}')) as Record<string, unknown>
    expect(patchBody.name).toBe('自定义洗稿 Skill · 改名')
    expect(patchBody.saveAsNewVersion).toBeUndefined()

    // Now modify System Prompt -> primary CTA switches to publish new version (hiding save-meta)
    const textarea = document.querySelector<HTMLTextAreaElement>('.wf-studio-prompt-textarea')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      setter?.call(textarea, `${customSkill.systemPrompt}\n新增一行测试`)
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(saveMetaBtn()).toBeNull()
    expect(publishSkillBtn()?.disabled).toBe(false)

    // AI Optimizer pane posts to /api/batch-workflow/skills/refine
    const aiInput = document.querySelector<HTMLTextAreaElement>('.wf-studio-ai-input')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      setter?.call(aiInput, '让开场钩子更狠，节奏更紧凑')
      aiInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const genBtn = document.querySelector<HTMLButtonElement>('[data-testid="wf-studio-ai-generate"]')!
    expect(genBtn).not.toBeNull()
    await act(async () => {
      genBtn.click()
    })
    expect(apiFetchMock).toHaveBeenCalledWith(
      '/api/batch-workflow/skills/refine',
      expect.objectContaining({ method: 'POST' }),
    )
    expect(document.querySelector('.wf-studio-ai-result')?.textContent).toContain('强化了前 3 秒冲突钩子')
  })

  it('renders SkillRefinementDock with expandable 专业配置 (System Prompt / Few-Shot / QC Rules) inside scrollable dock body', async () => {
    await act(async () => {
      root.render(
        <SkillRefinementDock
          open
          stage="script_rewrite"
          currentSkill={customSkill}
          allStageSkills={[builtinSkill, customSkill]}
          runId="run-1"
          itemId="item-1"
          stageOutput={{ rewrittenScript: '示例剧本' }}
          trialActive={false}
          onClose={vi.fn()}
          onTrialResult={vi.fn()}
          onDiscardTrial={vi.fn()}
          onSkillSaved={vi.fn()}
          onSwitchSkill={vi.fn()}
          onNotify={vi.fn()}
        />,
      )
    })

    const dockBody = host.querySelector('.wf-dock-body')
    expect(dockBody).not.toBeNull()
    const trigger = host.querySelector<HTMLButtonElement>('.wf-accordion-trigger')
    expect(trigger).not.toBeNull()
    expect(trigger?.textContent).toContain('专业配置')
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')

    await act(async () => {
      trigger?.click()
    })
    expect(trigger?.getAttribute('aria-expanded')).toBe('true')
    expect(host.querySelector('.wf-accordion-body')?.textContent).toContain('System Prompt')
    expect(host.querySelector('.wf-accordion-body')?.textContent).toContain('Few-Shot')
    expect(host.querySelector('.wf-accordion-body')?.textContent).toContain('质检规则')
  })

  it('excludes S5 (video_gen) from Skill catalog, stage filters, and client S5 skill controls', async () => {
    const hiddenS5Skill: WorkflowSkillDTO = {
      ...builtinSkill,
      id: 'builtin:vg-default',
      slug: 'vg-seedance-25-default',
      name: 'Seedance 2.5 成片隐藏技能',
      stage: 'video_gen',
    }
    await act(async () => {
      root.render(
        <SkillLibraryModal
          open
          initialStage="video_gen"
          skills={[builtinSkill, hiddenS5Skill]}
          templates={[]}
          onClose={vi.fn()}
          onChanged={vi.fn()}
          onNotify={vi.fn()}
        />,
      )
    })

    const filterStages = Array.from(document.querySelectorAll<HTMLButtonElement>('.wf-studio-catalog .wf-feedback-chip[data-stage]'))
      .map((btn) => btn.getAttribute('data-stage'))
    expect(filterStages).toEqual(['script_analysis', 'script_rewrite', 'asset_extraction', 'storyboard'])
    expect(document.body.textContent).not.toContain('Seedance 2.5 成片隐藏技能')

    const clientSrc = readFileSync(
      path.resolve(process.cwd(), 'src/components/batch-workflow/BatchWorkflowClient.tsx'),
      'utf8',
    )
    expect(clientSrc).toContain("activeStage !== 'video_gen'")
  })
})

describe('batch-workflow.css regression invariants', () => {
  const css = readFileSync(
    path.resolve(process.cwd(), 'src/components/batch-workflow/batch-workflow.css'),
    'utf8',
  )

  it('never hides 3-dot more trigger, admin studio pill, or expert toggle at <= 1240px', () => {
    const idx = css.indexOf('@container wfstudio (max-width: 1240px)')
    expect(idx).toBeGreaterThan(-1)
    const block = css.slice(idx, idx + 700)
    expect(block).toContain(':not(.wf-more-trigger)')
    expect(block).toContain(':not(.wf-admin-studio-btn)')
    expect(block).toContain(':not(.wf-expert-toggle)')
    expect(block).toContain('> span:not(.wf-more-dots)')
  })

  it('never hides .wf-action-bar-summary at <= 1040px', () => {
    const idx = css.indexOf('@container wfstudio (max-width: 1040px)')
    expect(idx).toBeGreaterThan(-1)
    const nextIdx = css.indexOf('@container wfstudio (max-width: 900px)', idx)
    const block = css.slice(idx, nextIdx)
    expect(block).not.toMatch(/\.wf-action-bar-summary\s*\{[^}]*display:\s*none/)
  })

  it('keeps popover scrollability, scoped media-only dark player tokens, top-right toasts, and valid font/focus tokens', () => {
    expect(css).toMatch(/\.wf-popover-body\s*\{[^}]*min-height:\s*0;/)
    expect(css).toMatch(/\.wf-s1-player-frame\.nori-force-dark,\s*\n\.wf-screening-viewport\.nori-force-dark,\s*\n\.wf-reel-media\.nori-force-dark\s*\{[^}]*--fos-text-1:/)
    expect(css).toMatch(/\.fos-viewport-theme\s+\.wf-toast-stack\s*\{[^}]*top:\s*16px;[^}]*bottom:\s*auto;/)
    expect(css).not.toContain('var(--wf-mono')
    expect(css).toMatch(/:focus-visible\s*\{\s*outline:\s*2px solid var\(--fos-primary\);/)
  })

  it('prevents flex-shrink clipping in dock/modals, uses sleek scrollbars, removes entrance animations, and stacks style picker above modals', () => {
    expect(css).toMatch(/\.wf-dock-body\s*>\s*\*[\s\S]*?\.wf-modal-body\s*>\s*\*[\s\S]*?flex-shrink:\s*0;/)
    expect(css).toContain('.wf-modal-body, .wf-modal-main')
    expect(css).toContain('.wf-modal.is-create')
    expect(css).toMatch(/\.wf-style-picker-backdrop\s*\{\s*z-index:\s*100180;/)
    expect(css).toContain('.wf-asset-picker-popover')
    expect(css).toContain('.wf-shot-asset-chips.is-compact')
    expect(css).toContain('.wf-shot-prompt-wrap .mention-prompt-highlight__asset')
    expect(css).toContain('.wf-prompt-mention-token')
    expect(css).toContain('.wf-cost-chip.is-estimate')
    expect(css).not.toContain('wf-fade-in')
    expect(css).not.toContain('wf-pop-in')
    expect(css).not.toContain('wf-modal-in')
    expect(css).not.toContain('wf-toast-in')
  })

  it('omits asset-library picker and splash loading text from workflow creation modals', () => {
    const clientSrc = readFileSync(
      path.resolve(process.cwd(), 'src/components/batch-workflow/BatchWorkflowClient.tsx'),
      'utf8',
    )
    const createDialogSrc = readFileSync(
      path.resolve(process.cwd(), 'src/components/frameos/CreateProjectDialog.tsx'),
      'utf8',
    )
    expect(clientSrc).not.toContain('正在初始化 5 步视频工作流工作台')
    expect(clientSrc).not.toContain('onOpenLibrary=')
    expect(createDialogSrc).not.toContain('onOpenLibrary=')
  })
})
