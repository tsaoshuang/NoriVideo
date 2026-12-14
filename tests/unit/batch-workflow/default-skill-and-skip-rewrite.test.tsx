import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  BUILTIN_SHORT_DRAMA_COMMERCE_TEMPLATE,
  BUILTIN_SKILL_ID_PREFIX,
} from '@/lib/batch-workflow/builtin-presets'
import {
  applyWorkspaceDefaultSkillsToTemplateStages,
} from '@/lib/batch-workflow/service'
import {
  applyReviewActionToItemState,
  applyStageOutcomeToItemState,
  composeStage3AssetImagePrompt,
} from '@/lib/batch-workflow/executor'
import {
  WORKFLOW_TRACK_DRAMA_REMAKE,
  WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE,
  createInitialStageStates,
  normalizeBatchItemInputPayload,
  type BatchItemDTO,
  type OriginalScriptArtifact,
  type WorkflowSkillDTO,
  type WorkflowTemplateSnapshot,
} from '@/lib/batch-workflow/types'
import { deriveActionBar } from '@/components/batch-workflow/action-bar'
import { WorkflowSourceInput } from '@/components/batch-workflow/WorkflowSourceInput'
import { Stage1ScriptAnalysisView } from '@/components/batch-workflow/stages/Stage1ScriptAnalysisView'
import { Stage2ScriptRewriteView } from '@/components/batch-workflow/stages/Stage2ScriptRewriteView'

function makeCustomSkill(overrides: Partial<WorkflowSkillDTO> = {}): WorkflowSkillDTO {
  return {
    id: overrides.id || 'custom-skill-s3-v1',
    userId: 'user-1',
    isBuiltin: false,
    slug: overrides.slug || 'skill-s3-custom',
    name: overrides.name || 'S3-实体归并与无限数量视觉资产提取',
    track: overrides.track || WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE,
    stage: overrides.stage || 'asset_extraction',
    version: overrides.version ?? 1,
    parentSkillId: null,
    changeNote: '初始创建',
    isDefault: overrides.isDefault ?? true,
    description: '自定义 S3 配方',
    systemPrompt: 'custom prompt',
    fewShotExamples: [],
    outputSchema: null,
    modelPreferences: null,
    qcRules: null,
    createdAt: '2026-12-02T05:34:54.760Z',
    updatedAt: '2026-12-02T05:34:54.760Z',
  }
}

function makeSampleOriginalScript(): OriginalScriptArtifact {
  return {
    title: '山药棒',
    genre: '短剧',
    summary: '两兄妹重逢的故事',
    hookAnalysis: '直接导入的文字剧本',
    estimatedDurationSec: 120,
    characters: [{ name: '小满', role: '主角', traits: '16岁少女' }],
    locations: [{ name: '海上木船', description: '海面小木船' }],
    props: [{ name: '山药棒', description: '核心商品' }],
    beats: [
      {
        beatIndex: 1,
        sceneHeading: '场景1：海上',
        visualAction: '小满在木船上举着陶罐呼喊。',
        dialogue: '小满：“景明！等等我！”',
        voiceover: '',
        startSec: 0,
        endSec: 15,
      },
    ],
    fullScriptText: '山药棒\n## 场景1：海上\n小满：“景明！等等我！”',
    sourceMode: 'pasted_script',
  }
}

function makeBatchItem(overrides: Partial<BatchItemDTO> = {}): BatchItemDTO {
  const snapshot: WorkflowTemplateSnapshot = {
    ...BUILTIN_SHORT_DRAMA_COMMERCE_TEMPLATE,
    modelConfig: {
      videoUnderstandingModel: 'doubao-seed-2-1-pro',
      textModelKey: 'openlux::deepseek-v4.1-flash',
      textCreativity: 0.6,
      imageModelKey: 'openlux::gpt-image-2.5-sunburst',
      imageAspectRatio: '16:9',
      imageResolution: 'auto',
      imageQuality: 'high',
      videoModelKey: 'topenrouter::doubao-seedance-2-5-260628',
      videoAspectRatio: '9:16',
      videoResolution: '720p',
      videoDurationSeconds: 5,
      videoGenerateAudio: true,
      videoInputMode: 'text',
    },
    stageParams: {},
  }
  const s1 = makeSampleOriginalScript()
  return {
    id: 'item-1',
    batchRunId: 'run-1',
    revision: 1,
    executionKey: null,
    index: 0,
    title: '山药棒',
    inputPayload: normalizeBatchItemInputPayload({
      sourceType: 'pasted_script',
      skipVideoAnalysis: true,
      pastedScript: s1.fullScriptText,
    }),
    currentStage: 'script_analysis',
    status: 'queued',
    stageStates: createInitialStageStates(snapshot),
    stageOutputs: { script_analysis: s1 },
    errorMessage: null,
    hasPendingAsyncTasks: false,
    createdAt: '2026-12-02T06:00:00.000Z',
    updatedAt: '2026-12-02T06:00:00.000Z',
    ...overrides,
  }
}

describe('Workspace default custom Skill resolution for built-in templates', () => {
  it('binds built-in template stages to highest-version workspace isDefault custom Skills', () => {
    const s3v1 = makeCustomSkill({ id: 'ws-s3-v1', slug: 'skill-s3-cplsdu', stage: 'asset_extraction', version: 1, isDefault: true })
    const s3v2 = makeCustomSkill({ id: 'ws-s3-v2', slug: 'skill-s3-cplsdu', stage: 'asset_extraction', version: 2, isDefault: true })
    const s2NonDefault = makeCustomSkill({ id: 'ws-s2-nd', slug: 'skill-s2-nd', stage: 'script_rewrite', isDefault: false })
    const s4OtherTrack = makeCustomSkill({
      id: 'ws-s4-other',
      slug: 'skill-s4-remake',
      stage: 'storyboard',
      track: WORKFLOW_TRACK_DRAMA_REMAKE,
      isDefault: true,
    })

    const resolved = applyWorkspaceDefaultSkillsToTemplateStages({
      template: BUILTIN_SHORT_DRAMA_COMMERCE_TEMPLATE,
      workspaceSkills: [s3v1, s3v2, s2NonDefault, s4OtherTrack],
    })

    const s3Stage = resolved.find((s) => s.stage === 'asset_extraction')
    const s2Stage = resolved.find((s) => s.stage === 'script_rewrite')
    const s4Stage = resolved.find((s) => s.stage === 'storyboard')

    expect(s3Stage?.skillId).toBe('ws-s3-v2')
    expect(s3Stage?.skillSlug).toBe('skill-s3-cplsdu')
    expect(s2Stage?.skillId).toBe(`${BUILTIN_SKILL_ID_PREFIX}rw-commerce-twist-hook`)
    expect(s4Stage?.skillId).toBe(`${BUILTIN_SKILL_ID_PREFIX}sb-seedance-fast-commerce`)
  })

  it('preserves explicit bindings on custom non-builtin templates', () => {
    const customTemplate = {
      ...BUILTIN_SHORT_DRAMA_COMMERCE_TEMPLATE,
      id: 'tpl-custom-1',
      isBuiltin: false,
    }
    const s3Default = makeCustomSkill({ id: 'ws-s3-def', slug: 'skill-s3-def', stage: 'asset_extraction', isDefault: true })
    const resolved = applyWorkspaceDefaultSkillsToTemplateStages({
      template: customTemplate,
      workspaceSkills: [s3Default],
    })
    expect(resolved.find((s) => s.stage === 'asset_extraction')?.skillId).toBe(
      `${BUILTIN_SKILL_ID_PREFIX}ae-commerce-product-cast`,
    )
  })
})

describe('composeStage3AssetImagePrompt (no style-anchor pollution)', () => {
  const artifact = {
    styleBible: '真人现代短剧电影级质感，电影大画幅摄影风格，8K超高清，商业短剧高质感实拍。',
    colorPalette: '海上场景以灰蓝、白浪为主，豪门场景以冷黑与金属色为主，食养坊以暖黄为主。',
    lightingDirection: '室内暖光与窗外冷光形成层次，硬光强调冲突时刻。',
  }
  const visualStyle = {
    prompt: '真人短剧电影级质感，电影大画幅摄影风格，8K超高清，自然电影景深与真实光影，自然皮肤与服饰纹理，写实人物',
  }

  it('keeps self-contained custom S3 turnaround prompts clean without appending multi-scene palette/lighting', () => {
    const customPrompt =
      '真人短剧电影级质感，电影大画幅摄影风格，8K超高清，自然电影景深与真实光影，自然皮肤与服饰纹理，写实人物。角色三视图设定图，约16岁少女，黑色长直发，穿粗布浅色上衣与深色长裤，正面、侧面、背面并列展示，站立姿态，纯浅灰背景，均匀柔光，无文字，无水印。'
    const composed = composeStage3AssetImagePrompt({
      asset: { kind: 'character', name: '林知夏少女时期', description: '16岁少女', imagePrompt: customPrompt },
      artifact,
      visualStyle,
    })

    expect(composed).toBe(customPrompt)
    expect(composed).not.toContain('统一风格锚点')
    expect(composed).not.toContain('海上场景')
    expect(composed).not.toContain('豪门场景')
  })

  it('does not duplicate 统一风格锚点 on regeneration if prompt already contains it', () => {
    const alreadyAnchored = '简短描述。统一风格锚点：电影写实风格'
    const composed = composeStage3AssetImagePrompt({
      asset: { kind: 'character', name: '甲', description: '甲', imagePrompt: alreadyAnchored },
      artifact,
      visualStyle,
    })
    expect(composed.match(/统一风格锚点：/g)?.length).toBe(1)
  })

  it('still appends the shared style anchor for brief/bare asset prompts', () => {
    const composed = composeStage3AssetImagePrompt({
      asset: { kind: 'character', name: 'A0', description: 'x', imagePrompt: 'original' },
      artifact: { styleBible: 'ink-style', colorPalette: 'blue', lightingDirection: 'soft' },
      visualStyle: null,
    })
    expect(composed).toContain('ink-style')
    expect(composed).toContain('blue')
    expect(composed).toContain('soft')
  })

  it('prepends identity-preserving causal anchor for derived character stages when reference image is present', () => {
    const derivedPrompt = '16:9横版角色视觉参考资产图，额角擦伤渗血，左臂缠白色医用绷带，白衬衫肩部撕裂沾灰。'
    const withRef = composeStage3AssetImagePrompt({
      asset: {
        kind: 'character',
        name: '林月受伤后',
        description: '车祸受伤后状态',
        imagePrompt: derivedPrompt,
        sourceAssetId: 'char_1',
      },
      artifact,
      visualStyle,
      hasReferenceImage: true,
    })
    expect(withRef).toContain('基于参考图中同一人物的五官、肤色、发色、发型与身形严格保持同一身份')
    expect(withRef).toContain(derivedPrompt)
    expect(withRef.length).toBeLessThanOrEqual(900)

    const withoutRef = composeStage3AssetImagePrompt({
      asset: {
        kind: 'character',
        name: '林月受伤后',
        description: '车祸受伤后状态',
        imagePrompt: derivedPrompt,
        sourceAssetId: 'char_1',
      },
      artifact,
      visualStyle,
      hasReferenceImage: false,
    })
    expect(withoutRef).not.toContain('基于参考图中同一人物')
  })
})

describe('Skip S2 script rewrite state transitions & action bar', () => {
  it('preserves skipScriptRewrite in normalizeBatchItemInputPayload', () => {
    const payload = normalizeBatchItemInputPayload({
      pastedScript: '场景1 客厅\n甲：你好',
      skipScriptRewrite: true,
    })
    expect(payload.skipVideoAnalysis).toBe(true)
    expect(payload.skipScriptRewrite).toBe(true)
  })

  it('marks S2 skipped and jumps to S3 when reviewing S2 with action=skip', () => {
    const item = makeBatchItem({ currentStage: 'script_rewrite' })
    const transition = applyReviewActionToItemState({
      item,
      stage: 'script_rewrite',
      templateStages: BUILTIN_SHORT_DRAMA_COMMERCE_TEMPLATE.stages,
      action: 'skip',
    })
    expect(transition.stageStates.script_rewrite.status).toBe('skipped')
    expect(transition.currentStage).toBe('asset_extraction')
    expect(transition.status).toBe('queued')
  })

  it('approves S1, marks S2 skipped, and jumps directly to S3 when skipScriptRewrite=true', () => {
    const item = makeBatchItem({ currentStage: 'script_analysis' })
    const edited = { ...makeSampleOriginalScript(), title: '山药棒（确认版）' }
    const transition = applyReviewActionToItemState({
      item,
      stage: 'script_analysis',
      templateStages: BUILTIN_SHORT_DRAMA_COMMERCE_TEMPLATE.stages,
      action: 'approve',
      editedOutput: edited as unknown as Record<string, unknown>,
      skipScriptRewrite: true,
    })
    expect(transition.stageStates.script_analysis.status).toBe('approved')
    expect(transition.stageStates.script_rewrite.status).toBe('skipped')
    expect(transition.currentStage).toBe('asset_extraction')
    expect((transition.stageOutputs.script_analysis as OriginalScriptArtifact).title).toBe('山药棒（确认版）')
  })

  it('marks S2 skipped when pasted-script S1 runs with nextStageOverride=asset_extraction', () => {
    const item = makeBatchItem()
    const transition = applyStageOutcomeToItemState({
      item,
      stage: 'script_analysis',
      runMode: 'gated',
      templateStages: BUILTIN_SHORT_DRAMA_COMMERCE_TEMPLATE.stages,
      skill: { id: 'builtin-skill:sa', slug: 'sa', name: 'S1', version: 1 },
      stageOutput: makeSampleOriginalScript(),
      startedAtIso: '2026-12-02T08:00:00.000Z',
      finishedAtIso: '2026-12-02T08:00:01.000Z',
      durationMs: 1000,
      skipReview: true,
      nextStageOverride: 'asset_extraction',
    })
    expect(transition.stageStates.script_rewrite.status).toBe('skipped')
    expect(transition.currentStage).toBe('asset_extraction')
  })

  it('updates deriveActionBar labels for S1 and S2 when S2 is skipped', () => {
    const baseItem = makeBatchItem()
    const skippedItem: BatchItemDTO = {
      ...baseItem,
      stageStates: {
        ...baseItem.stageStates,
        script_rewrite: {
          ...baseItem.stageStates.script_rewrite,
          status: 'skipped',
        },
      },
    }

    const s1Bar = deriveActionBar({ item: skippedItem, stage: 'script_analysis', running: false, chain: true })
    expect(s1Bar.primary).toMatchObject({ kind: 'approve', label: '下一步：配图', nextStage: 'asset_extraction' })

    const s2Bar = deriveActionBar({ item: skippedItem, stage: 'script_rewrite', running: false, chain: true })
    expect(s2Bar.summary).toBe('已跳过改编 · 直接使用原剧本')
    expect(s2Bar.primary).toMatchObject({ kind: 'jump_stage', label: '前往配图', nextStage: 'asset_extraction' })
  })
})

describe('Skip S2 UI controls render cleanly', () => {
  it('renders skip-rewrite checkbox in WorkflowSourceInput script mode', () => {
    const html = renderToStaticMarkup(
      <WorkflowSourceInput
        mode="script"
        video={null}
        script="场景1 测试"
        skipScriptRewrite={true}
        onModeChange={vi.fn()}
        onPickFile={vi.fn()}
        onClearVideo={vi.fn()}
        onScriptChange={vi.fn()}
        onSkipScriptRewriteChange={vi.fn()}
      />,
    )
    expect(html).toContain('data-testid="wf-source-skip-rewrite"')
    expect(html).toContain('跳过改编，直接进入配图')
  })

  it('renders skip-rewrite button in S1 toolbar and S2 empty state', () => {
    const item = makeBatchItem()
    const s1Html = renderToStaticMarkup(
      <Stage1ScriptAnalysisView
        item={item}
        artifact={item.stageOutputs.script_analysis || null}
        isTrialView={false}
        stageState={item.stageStates.script_analysis}
        running={false}
        saving={false}
        canManageSkills={true}
        onRunStage={vi.fn(async () => {})}
        onSaveDraft={vi.fn(async () => {})}
        onApproveAndNext={vi.fn(async () => {})}
        onSkipRewriteAndNext={vi.fn(async () => {})}
        onNotify={vi.fn()}
      />,
    )
    expect(s1Html).toContain('data-testid="wf-s1-skip-rewrite"')
    expect(s1Html).toContain('跳过改编，直接配图')

    const s2IdleHtml = renderToStaticMarkup(
      <Stage2ScriptRewriteView
        item={item}
        originalArtifact={item.stageOutputs.script_analysis || null}
        artifact={null}
        isTrialView={false}
        stageState={item.stageStates.script_rewrite}
        running={false}
        saving={false}
        canManageSkills={true}
        onRunStage={vi.fn(async () => {})}
        onSaveDraft={vi.fn(async () => {})}
        onApproveAndNext={vi.fn(async () => {})}
        onJumpToStage1={vi.fn()}
        onSkipStage={vi.fn(async () => {})}
        onJumpToStage3={vi.fn()}
      />,
    )
    expect(s2IdleHtml).toContain('data-testid="wf-s2-skip-rewrite"')

    const s2SkippedHtml = renderToStaticMarkup(
      <Stage2ScriptRewriteView
        item={item}
        originalArtifact={item.stageOutputs.script_analysis || null}
        artifact={null}
        isTrialView={false}
        stageState={{ ...item.stageStates.script_rewrite, status: 'skipped' }}
        running={false}
        saving={false}
        canManageSkills={true}
        onRunStage={vi.fn(async () => {})}
        onSaveDraft={vi.fn(async () => {})}
        onApproveAndNext={vi.fn(async () => {})}
        onJumpToStage1={vi.fn()}
        onSkipStage={vi.fn(async () => {})}
        onJumpToStage3={vi.fn()}
      />,
    )
    expect(s2SkippedHtml).toContain('已跳过剧本改编')
    expect(s2SkippedHtml).toContain('data-testid="wf-s2-goto-s3"')
  })
})
