import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CUSTOM_VISUAL_STYLE_ID,
  WORKFLOW_VISUAL_STYLE_PRESETS,
  findWorkflowVisualStyle,
  mapVisualStyleToProjectStyle,
  resolveEffectiveWorkflowVisualStyle,
} from '@/lib/batch-workflow/visual-styles'
import { normalizeWorkflowModelConfig } from '@/lib/batch-workflow/types'

describe('workflow visual style presets & modelConfig normalization', () => {
  it('exposes 20 complete presets whose local thumbnail assets exist under public/', () => {
    expect(WORKFLOW_VISUAL_STYLE_PRESETS).toHaveLength(20)
    const ids = new Set<string>()
    for (const preset of WORKFLOW_VISUAL_STYLE_PRESETS) {
      expect(ids.has(preset.id)).toBe(false)
      ids.add(preset.id)
      expect(preset.name.trim().length).toBeGreaterThan(0)
      expect(preset.description.trim().length).toBeGreaterThan(0)
      expect(preset.prompt.trim().length).toBeGreaterThan(10)
      expect(preset.thumbnailUrl).toBe(`/images/workflow-styles/${preset.id}.webp`)
      const diskPath = path.join(process.cwd(), 'public', preset.thumbnailUrl.replace(/^\/+/, ''))
      expect(fs.existsSync(diskPath), `missing thumbnail on disk: ${diskPath}`).toBe(true)
    }
  })

  it('auto-populates name and prompt when normalizing a preset visualStyleId', () => {
    const cfg = normalizeWorkflowModelConfig({ visualStyleId: 'republican-wong-kar-wai' })
    const preset = findWorkflowVisualStyle('republican-wong-kar-wai')!
    expect(cfg.visualStyleId).toBe('republican-wong-kar-wai')
    expect(cfg.visualStyleName).toBe(preset.name)
    expect(cfg.visualStylePrompt).toBe(preset.prompt)
  })

  it('preserves custom visual styles and supports explicit clearing', () => {
    const custom = normalizeWorkflowModelConfig({
      visualStyleId: CUSTOM_VISUAL_STYLE_ID,
      visualStyleName: '霓虹雨夜',
      visualStylePrompt: '赛博朋克雨夜霓虹，潮湿地面反射，高反差光影',
    })
    expect(custom.visualStyleId).toBe(CUSTOM_VISUAL_STYLE_ID)
    expect(custom.visualStyleName).toBe('霓虹雨夜')
    expect(resolveEffectiveWorkflowVisualStyle(custom)).toMatchObject({
      id: CUSTOM_VISUAL_STYLE_ID,
      name: '霓虹雨夜',
      isCustom: true,
      thumbnailUrl: null,
    })

    const cleared = normalizeWorkflowModelConfig({ visualStyleId: null, visualStyleName: null, visualStylePrompt: null }, custom)
    expect(cleared.visualStyleId).toBeNull()
    expect(cleared.visualStyleName).toBeNull()
    expect(cleared.visualStylePrompt).toBeNull()
  })

  it('maps presets to legacy projectStyle buckets accurately', () => {
    expect(mapVisualStyleToProjectStyle('realistic-modern')).toBe('live-action')
    expect(mapVisualStyleToProjectStyle('chinese-3d-anime')).toBe('anime-3d')
    expect(mapVisualStyleToProjectStyle('korean-fantasy-cg')).toBe('anime-2.5d')
    expect(mapVisualStyleToProjectStyle('anime-cel-shading')).toBe('anime-2d')
    expect(mapVisualStyleToProjectStyle(null)).toBe('live-action')
  })
})
