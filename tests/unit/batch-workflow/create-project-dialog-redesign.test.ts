import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BUILTIN_WORKFLOW_TEMPLATES,
  getBuiltinWorkflowTemplateById,
  getBuiltinWorkflowTemplates,
} from '@/lib/batch-workflow/builtin-presets'
import {
  DEFAULT_WORKFLOW_MODEL_CONFIG,
  WORKFLOW_TRACK_LABELS,
  WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE,
  pickCreateWorkflowDefaultTextModelKey,
} from '@/lib/batch-workflow/types'
import { CREATE_COPY, SIMPLE_RUN_MODE_LABEL } from '@/components/batch-workflow/stage-copy'

describe('CreateProjectDialog studio redesign & unified workflow defaults', () => {
  it('uses a single unified built-in workflow template named 短剧带货 while preserving legacy lookups', () => {
    expect(BUILTIN_WORKFLOW_TEMPLATES).toHaveLength(1)
    expect(BUILTIN_WORKFLOW_TEMPLATES[0]?.name).toBe('短剧带货')
    expect(BUILTIN_WORKFLOW_TEMPLATES[0]?.track).toBe(WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE)
    expect(getBuiltinWorkflowTemplates()).toHaveLength(1)
    expect(WORKFLOW_TRACK_LABELS[WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE]).toBe('短剧带货')

    // Historical runs referencing removed built-in templates still resolve cleanly
    expect(getBuiltinWorkflowTemplateById('builtin-template:drama-remake-v1')?.name).toBe('短剧带货')
    expect(getBuiltinWorkflowTemplateById('builtin-template:film-style-remake-v1')?.name).toBe('短剧带货')
  })

  it('defaults workflow text LLM to DeepSeek Flash without mistaking DeepSeek Pro for Flash', () => {
    expect(DEFAULT_WORKFLOW_MODEL_CONFIG.textModelKey).toBe('nori::nori-deepseek')

    expect(pickCreateWorkflowDefaultTextModelKey([
      { modelKey: 'nori::nori-gemini', name: 'Nori Gemini', available: true },
      { modelKey: 'nori::nori-deepseek-pro', name: 'Nori DeepSeek Pro', available: true },
      { modelKey: 'nori::nori-deepseek', name: 'Nori DeepSeek', available: true },
    ])).toBe('nori::nori-deepseek')

    expect(pickCreateWorkflowDefaultTextModelKey([
      { modelKey: 'openlux::gemini-3.6-flash', name: 'Gemini 3.6 Flash', available: true },
      { modelKey: 'openlux::deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', available: true },
      { modelKey: 'openlux::deepseek-v4-pro', name: 'DeepSeek V4 Pro', available: true },
    ])).toBe('openlux::deepseek-v4.1-flash')

    expect(pickCreateWorkflowDefaultTextModelKey([
      { modelKey: 'custom::deepseek-flash-v5', name: 'DeepSeek Flash v5', available: true },
      { modelKey: 'openlux::gemini-3.6-flash', name: 'Gemini 3.6 Flash', available: true },
    ])).toBe('custom::deepseek-flash-v5')
  })

  it('unifies execution mode copy to 分段进行 / 一键成片 and wraps CreateProjectDialog in ViewportDialogLayer', () => {
    expect(SIMPLE_RUN_MODE_LABEL.gated).toBe('分段进行')
    expect(SIMPLE_RUN_MODE_LABEL.auto).toBe('一键成片')
    expect(CREATE_COPY.runMode).toBe('执行方式')

    const dialogSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/components/frameos/CreateProjectDialog.tsx'),
      'utf8',
    )
    expect(dialogSrc).toContain("import { ViewportDialogLayer } from './ViewportDialogLayer'")
    expect(dialogSrc).toContain('<ViewportDialogLayer>')
    expect(dialogSrc).toContain('</ViewportDialogLayer>')
    expect(dialogSrc).not.toContain('resolveAutoWorkName')
    expect(dialogSrc).toContain("name: '',")
    expect(dialogSrc).toContain('data-testid="cpd-runmode-gated"')
    expect(dialogSrc).toContain('data-testid="cpd-runmode-auto"')
    expect(dialogSrc).toContain('data-testid="cpd-unified-track"')
    expect(dialogSrc).not.toContain('爆款短剧二创')
    expect(dialogSrc).not.toContain('影视风格翻拍')
  })
})
