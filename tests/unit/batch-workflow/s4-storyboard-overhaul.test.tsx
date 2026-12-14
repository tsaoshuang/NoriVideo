import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  BUILTIN_SKILL_ID_PREFIX,
  BUILTIN_WORKFLOW_SKILLS,
  BUILTIN_WORKFLOW_TEMPLATES,
  getBuiltinWorkflowSkillById,
  getBuiltinWorkflowSkillBySlug,
  getBuiltinWorkflowSkills,
} from '@/lib/batch-workflow/builtin-presets'
import { STAGE4_PARALLEL_CHUNK_CONCURRENCY } from '@/lib/batch-workflow/executor'
import { selectResolvedWorkflowSkill } from '@/lib/batch-workflow/service'
import { assertStrictWorkflowArtifact } from '@/lib/batch-workflow/quality'
import {
  DEFAULT_WORKFLOW_MODEL_CONFIG,
  WORKFLOW_TRACK_DRAMA_REMAKE,
  WORKFLOW_TRACK_FILM_STYLE_REMAKE,
  WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE,
  reconcileShotAssetMentions,
  stripAssetMentionsInDialogue,
  type AssetsArtifact,
  type BatchItemDTO,
  type BatchStageState,
  type StoryboardArtifact,
} from '@/lib/batch-workflow/types'
import { Stage4StoryboardView } from '@/components/batch-workflow/stages/Stage4StoryboardView'
import {
  buildMaxShotDurationCapOptions,
  resolveDefaultMaxShotDurationCap,
} from '@/components/batch-workflow/stages/_helpers'
import { compileSeedanceMentionPrompt, type SeedanceMentionReference } from '@/lib/novel-promotion/seedance-prompt-assets'

describe('S4 storyboard overhaul — single skill, Wan 3.0 / Seedance 2.5 prompt format, speed & UI', () => {
  it('consolidates built-in S4 skills into a single unified skill shared across all tracks with legacy aliases', () => {
    const s4Skills = BUILTIN_WORKFLOW_SKILLS.filter((s) => s.stage === 'storyboard')
    expect(s4Skills).toHaveLength(1)
    expect(s4Skills[0].slug).toBe('sb-seedance-fast-commerce')
    expect(s4Skills[0].version).toBe(3)
    expect(s4Skills[0].isDefault).toBe(true)
    expect(s4Skills[0].qcRules?.maxShotDurationSec).toBeUndefined()
    expect(s4Skills[0].qcRules?.requiredKeywords).toBeUndefined()
    // Absorbs anti-continuity-error structure: asset/voice bindings, spatial state, motion isolation, performance arc & end-of-shot lock
    expect(s4Skills[0].systemPrompt).toContain('[出镜角色-物品-场景]')
    expect(s4Skills[0].systemPrompt).toContain('角色-声线绑定')
    expect(s4Skills[0].systemPrompt).toContain('【素材与场景状态】')
    expect(s4Skills[0].systemPrompt).toContain('【表演】')
    expect(s4Skills[0].systemPrompt).toContain('【关键锁定】')
    expect(s4Skills[0].systemPrompt).toContain('运动隔离硬规则')
    expect(s4Skills[0].systemPrompt).toContain('固定机位不等于拍摄角度')
    expect(s4Skills[0].systemPrompt).toContain('画面拍到听者不等于听者说话')
    // Preserves Wan 3.0 / Seedance 2.5 multi-cut timeline format
    expect(s4Skills[0].systemPrompt).toContain('｜镜头1｜')
    expect(s4Skills[0].systemPrompt).toContain('机位与运镜：')
    expect(s4Skills[0].systemPrompt).toContain('主体动作/表情：')
    expect(s4Skills[0].systemPrompt).toContain('【音效】：')

    // All 3 tracks see the exact single S4 skill
    for (const track of [
      WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE,
      WORKFLOW_TRACK_DRAMA_REMAKE,
      WORKFLOW_TRACK_FILM_STYLE_REMAKE,
    ]) {
      const list = getBuiltinWorkflowSkills({ stage: 'storyboard', track })
      expect(list).toHaveLength(1)
      expect(list[0].slug).toBe('sb-seedance-fast-commerce')
    }

    // All 3 built-in templates bind S4 to the single unified skill without maxShotDurationSec caps
    for (const tpl of BUILTIN_WORKFLOW_TEMPLATES) {
      const s4 = tpl.stages.find((st) => st.stage === 'storyboard')
      expect(s4?.skillSlug).toBe('sb-seedance-fast-commerce')
      expect(s4?.skillId).toBe(`${BUILTIN_SKILL_ID_PREFIX}sb-seedance-fast-commerce`)
      expect((s4?.options as Record<string, unknown> | undefined)?.maxShotDurationSec).toBeUndefined()
    }

    // Legacy built-in & retired custom v6 slugs/IDs still resolve seamlessly to the unified default S4 skill
    expect(getBuiltinWorkflowSkillBySlug('sb-drama-cinematic-cuts')?.slug).toBe('sb-seedance-fast-commerce')
    expect(getBuiltinWorkflowSkillBySlug('sb-film-longtake-grammar')?.slug).toBe('sb-seedance-fast-commerce')
    expect(getBuiltinWorkflowSkillBySlug('skill-s4-sdn2je')?.slug).toBe('sb-seedance-fast-commerce')
    expect(getBuiltinWorkflowSkillById(`${BUILTIN_SKILL_ID_PREFIX}sb-drama-cinematic-cuts`)?.slug).toBe('sb-seedance-fast-commerce')
    expect(getBuiltinWorkflowSkillById(`${BUILTIN_SKILL_ID_PREFIX}sb-film-longtake-grammar`)?.slug).toBe('sb-seedance-fast-commerce')
    expect(
      selectResolvedWorkflowSkill({
        workspaceSkills: [],
        skillSlug: 'skill-s4-sdn2je',
        track: WORKFLOW_TRACK_DRAMA_REMAKE,
        stage: 'storyboard',
      })?.slug,
    ).toBe('sb-seedance-fast-commerce')
    // Cross-track default resolution always picks the single built-in default S4 skill across all tracks
    for (const track of [
      WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE,
      WORKFLOW_TRACK_DRAMA_REMAKE,
      WORKFLOW_TRACK_FILM_STYLE_REMAKE,
    ]) {
      expect(
        selectResolvedWorkflowSkill({
          workspaceSkills: [],
          track,
          stage: 'storyboard',
        })?.slug,
      ).toBe('sb-seedance-fast-commerce')
    }
  })

  it('consolidates built-in S2 skills into the single unified S2-带货短剧洗稿 skill across all tracks and prefers renamed workspace overrides', () => {
    const s2Skills = BUILTIN_WORKFLOW_SKILLS.filter((s) => s.stage === 'script_rewrite')
    expect(s2Skills).toHaveLength(1)
    expect(s2Skills[0].slug).toBe('rw-commerce-twist-hook')
    expect(s2Skills[0].name).toBe('S2-带货短剧洗稿')
    expect(s2Skills[0].isDefault).toBe(true)

    for (const track of [
      WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE,
      WORKFLOW_TRACK_DRAMA_REMAKE,
      WORKFLOW_TRACK_FILM_STYLE_REMAKE,
    ]) {
      const list = getBuiltinWorkflowSkills({ stage: 'script_rewrite', track })
      expect(list).toHaveLength(1)
      expect(list[0].slug).toBe('rw-commerce-twist-hook')
      expect(
        selectResolvedWorkflowSkill({ workspaceSkills: [], track, stage: 'script_rewrite' })?.slug,
      ).toBe('rw-commerce-twist-hook')
    }

    for (const tpl of BUILTIN_WORKFLOW_TEMPLATES) {
      const s2 = tpl.stages.find((st) => st.stage === 'script_rewrite')
      expect(s2?.skillSlug).toBe('rw-commerce-twist-hook')
      expect(s2?.skillId).toBe(`${BUILTIN_SKILL_ID_PREFIX}rw-commerce-twist-hook`)
    }

    for (const legacySlug of ['rw-commerce-bestie-talk', 'rw-drama-plot-remake', 'rw-film-style-transfer', 'skill-s2-ockr9r']) {
      expect(getBuiltinWorkflowSkillBySlug(legacySlug, 'script_rewrite')?.slug).toBe('rw-commerce-twist-hook')
    }

    // When an admin renames the built-in S2 skill (creating a same-slug workspace override),
    // runs referencing either builtin-skill:rw-commerce-twist-hook or legacy skill-s2-ockr9r resolve to the renamed skill!
    const renamedOverride = {
      ...s2Skills[0],
      id: 'ws-s2-renamed-1',
      userId: 'ws-1',
      isBuiltin: false,
      name: '短剧带货洗稿 · 内部精选版',
      version: s2Skills[0].version + 1,
    }
    expect(
      selectResolvedWorkflowSkill({
        workspaceSkills: [renamedOverride],
        skillId: `${BUILTIN_SKILL_ID_PREFIX}rw-commerce-twist-hook`,
        skillSlug: 'rw-commerce-twist-hook',
        track: WORKFLOW_TRACK_DRAMA_REMAKE,
        stage: 'script_rewrite',
      })?.name,
    ).toBe('短剧带货洗稿 · 内部精选版')
    expect(
      selectResolvedWorkflowSkill({
        workspaceSkills: [renamedOverride],
        skillSlug: 'skill-s2-ockr9r',
        track: WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE,
        stage: 'script_rewrite',
      })?.name,
    ).toBe('短剧带货洗稿 · 内部精选版')
  })

  it('unifies built-in S1 and S3 system default skills to caoshuang standards across all tracks with legacy aliases', () => {
    const s1Skills = BUILTIN_WORKFLOW_SKILLS.filter((s) => s.stage === 'script_analysis')
    expect(s1Skills).toHaveLength(1)
    expect(s1Skills[0].slug).toBe('sa-commerce-viral-deconstruct')
    expect(s1Skills[0].name).toBe('S1-视频剧本分析与台词说话人校正')
    expect(s1Skills[0].version).toBe(2)
    expect(s1Skills[0].isDefault).toBe(true)
    expect(s1Skills[0].systemPrompt).toContain('说话人证据优先级')
    expect(s1Skills[0].systemPrompt).toContain('说话人未明')

    const s3Skills = BUILTIN_WORKFLOW_SKILLS.filter((s) => s.stage === 'asset_extraction')
    expect(s3Skills).toHaveLength(1)
    expect(s3Skills[0].slug).toBe('ae-commerce-product-cast')
    expect(s3Skills[0].name).toBe('S3-实体归并与无限数量视觉资产提取')
    expect(s3Skills[0].version).toBe(5)
    expect(s3Skills[0].isDefault).toBe(true)
    expect(s3Skills[0].systemPrompt).toContain('角色资产固定三视图构图')
    expect(s3Skills[0].systemPrompt).toContain('纯白色方块完全遮挡')
    expect(s3Skills[0].systemPrompt).toContain('阶段与因果关系')
    expect(s3Skills[0].systemPrompt).toContain('林月受伤前')
    expect(s3Skills[0].systemPrompt).toContain('林月受伤后')
    expect(s3Skills[0].systemPrompt).toContain('严禁倒果为因')
    expect(s3Skills[0].systemPrompt).toContain('sourceAssetId')
    expect(s3Skills[0].systemPrompt).toContain('主体图（文生图）与变体图（图生图）')
    expect(s3Skills[0].systemPrompt).toContain('场景变体图')
    expect(s3Skills[0].systemPrompt).toContain('物品变体图')

    const s4Skill = BUILTIN_WORKFLOW_SKILLS.find((s) => s.stage === 'storyboard')
    expect(s4Skill?.systemPrompt).toContain('多阶段角色因果切换防穿帮')
    expect(s4Skill?.systemPrompt).toContain('物品因果状态防穿帮')
    expect(s4Skill?.systemPrompt).toContain('环境因果状态防穿帮')

    for (const track of [
      WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE,
      WORKFLOW_TRACK_DRAMA_REMAKE,
      WORKFLOW_TRACK_FILM_STYLE_REMAKE,
    ]) {
      expect(getBuiltinWorkflowSkills({ stage: 'script_analysis', track }).map((s) => s.slug)).toEqual(['sa-commerce-viral-deconstruct'])
      expect(getBuiltinWorkflowSkills({ stage: 'asset_extraction', track }).map((s) => s.slug)).toEqual(['ae-commerce-product-cast'])
      expect(selectResolvedWorkflowSkill({ workspaceSkills: [], track, stage: 'script_analysis' })?.slug).toBe('sa-commerce-viral-deconstruct')
      expect(selectResolvedWorkflowSkill({ workspaceSkills: [], track, stage: 'asset_extraction' })?.slug).toBe('ae-commerce-product-cast')
    }

    for (const tpl of BUILTIN_WORKFLOW_TEMPLATES) {
      expect(tpl.stages.find((st) => st.stage === 'script_analysis')?.skillSlug).toBe('sa-commerce-viral-deconstruct')
      expect(tpl.stages.find((st) => st.stage === 'asset_extraction')?.skillSlug).toBe('ae-commerce-product-cast')
    }

    for (const legacyS1 of ['sa-drama-beat-extract', 'sa-film-cinematography-parse', 'skill-s1-fui894']) {
      expect(getBuiltinWorkflowSkillBySlug(legacyS1, 'script_analysis')?.slug).toBe('sa-commerce-viral-deconstruct')
      expect(getBuiltinWorkflowSkillById(`${BUILTIN_SKILL_ID_PREFIX}${legacyS1}`)?.slug).toBe('sa-commerce-viral-deconstruct')
    }

    for (const legacyS3 of [
      'ae-anime-manhua-assets',
      'ae-cinematic-realism-assets',
      'skill-s3-cplsdu',
      'ae-commerce-product-cast-custom-juhq',
      'ae-commerce-product-cast-custom-iau6',
    ]) {
      expect(getBuiltinWorkflowSkillBySlug(legacyS3, 'asset_extraction')?.slug).toBe('ae-commerce-product-cast')
      expect(getBuiltinWorkflowSkillById(`${BUILTIN_SKILL_ID_PREFIX}${legacyS3}`)?.slug).toBe('ae-commerce-product-cast')
    }
  })

  it('binds @mentions in Wan 3.0 multi-cut speaker tags while protecting spoken dialogue inside Chinese quotes', () => {
    const s3Assets = [
      { id: 'char_xiaoyu', name: '小宇-名牌便装', aliases: ['小宇'] },
      { id: 'char_customer', name: '洗车顾客', aliases: [] },
      { id: 'prop_car', name: '黑色豪车', aliases: [] },
      { id: 'prop_ticket', name: '机票', aliases: [] },
      { id: 'prop_bucket', name: '水桶', aliases: [] },
      { id: 'prop_washed_car', name: '刚洗好的车', aliases: [] },
      { id: 'char_dad', name: '父亲', aliases: ['爸'] },
    ]

    const wanPrompt = [
      '【开场状态】',
      '角色物品：@小宇-名牌便装 站在水泥地左侧，右手攥着 @机票，面朝路边的 @黑色豪车。',
      '环境光影：午后自然侧逆日光，人物侧脸受光清晰。',
      '',
      '｜镜头1｜ 0–3秒｜中景｜',
      '机位与运镜：摄影机在洗车店门前侧前方，平视拍 @小宇-名牌便装，固定镜头。',
      '主体动作/表情：@黑色豪车 猛地发动，沿门前道路驶远。@小宇-名牌便装 攥着 @机票 冲豪车方向开口。',
      '【 @小宇-名牌便装 台词】（盯着驶远的车，又急又气）：“@父亲 你疯了？你把我扔洗车店！”',
      '【音效】：汽车发动声、尘土扬起声。',
      '',
      '｜镜头2｜ 3–5秒｜中景｜',
      '机位与运镜：切至 @小宇-名牌便装 侧后方中景，固定镜头。',
      '主体动作/表情：@小宇-名牌便装 踢翻脚边的 @水桶，水花溅到 @刚洗好的车 上。',
      '',
      '｜镜头3｜ 5–9秒｜中近景｜',
      '机位与运镜：切至 @洗车顾客 斜前方中近景，固定镜头。',
      '【 @洗车顾客 台词】（带着看热闹的笑，慢悠悠打趣）：“哟，宾利少爷，这是谁家的孩子，让人扔这儿了？”',
    ].join('\n')

    const sanitized = stripAssetMentionsInDialogue(wanPrompt, s3Assets)
    expect(sanitized.videoPrompt).toContain('【 @小宇-名牌便装 台词】（盯着驶远的车，又急又气）：“父亲 你疯了？你把我扔洗车店！”')
    expect(sanitized.strippedAssetIds).toEqual(['char_dad'])

    const reconciled = reconcileShotAssetMentions(sanitized.videoPrompt, s3Assets)
    expect(reconciled.referencedAssetIds).toEqual([
      'char_xiaoyu',
      'prop_ticket',
      'prop_car',
      'prop_bucket',
      'prop_washed_car',
      'char_customer',
    ])
    expect(reconciled.referencedAssetIds).not.toContain('char_dad')

    const refs: SeedanceMentionReference[] = [
      { type: 'image', index: 1, names: ['小宇-名牌便装'], aliases: ['小宇'], kind: 'character' },
      { type: 'image', index: 2, names: ['洗车顾客'], aliases: [], kind: 'character' },
    ]
    const compiled = compileSeedanceMentionPrompt(sanitized.videoPrompt, refs, { mediaReferences: true })
    expect(compiled.prompt).toContain('【 图1（小宇-名牌便装） 台词】（盯着驶远的车，又急又气）：“父亲 你疯了？你把我扔洗车店！”')
    expect(compiled.prompt).toContain('【 图2（洗车顾客） 台词】')
  })

  it('allows lean S4 LLM shot payloads without redundant visualDescription and runs parallel chunks at concurrency 8', () => {
    expect(STAGE4_PARALLEL_CHUNK_CONCURRENCY).toBe(8)
    expect(() =>
      assertStrictWorkflowArtifact(
        'storyboard',
        {
          shots: [
            {
              shotId: 'shot_1',
              shotIndex: 1,
              sceneIndex: 1,
              title: '洗车店门前',
              durationSec: 13,
              shotType: '中景切中近景',
              cameraMovement: '固定镜头',
              videoPrompt: '｜镜头1｜ 0–3秒｜中景｜\n机位与运镜：固定镜头。',
              referencedAssetIds: ['char_1'],
            },
          ],
        },
        ['char_1'],
      ),
    ).not.toThrow()
  })

  it('renders clean S4 UI without duration preference, shot-count dropdown, 花字, or 换一版, with top split regenerate button', () => {
    const stageState: BatchStageState = { status: 'waiting_review', skillSlug: 'sb-seedance-fast-commerce', attempt: 1 }
    const item = {
      id: 'item-1',
      batchRunId: 'run-1',
      revision: 1,
      executionKey: null,
      index: 0,
      title: '洗车店冲突',
      inputPayload: { sourceType: 'pasted_script' },
      currentStage: 'storyboard',
      status: 'waiting_review',
      stageStates: {
        script_analysis: stageState,
        script_rewrite: stageState,
        asset_extraction: stageState,
        storyboard: stageState,
        video_gen: { status: 'pending', skillSlug: 'vg-seedance-25-default', attempt: 0 },
      },
      stageOutputs: {},
      errorMessage: null,
      hasPendingAsyncTasks: false,
      createdAt: '',
      updatedAt: '',
    } as unknown as BatchItemDTO

    const assetsArtifact: AssetsArtifact = {
      styleBible: '写实短剧',
      colorPalette: '自然日光',
      lightingDirection: '自然侧光',
      items: [
        {
          id: 'char_xiaoyu',
          kind: 'character',
          name: '小宇-名牌便装',
          aliases: [],
          roleOrUsage: '主角',
          description: '少年',
          imagePrompt: '少年定妆',
          aspectRatio: '3:4',
          status: 'ready',
          materialId: 'mat-1',
          imageUrl: '/img/xiaoyu.jpg',
          versions: [],
          selectedVersionIndex: 0,
        },
        {
          id: 'prop_unbound',
          kind: 'prop',
          name: '未引用道具',
          aliases: [],
          roleOrUsage: '配角道具',
          description: '此镜头未引用',
          imagePrompt: '道具图',
          aspectRatio: '1:1',
          status: 'pending',
          materialId: null,
          imageUrl: null,
          versions: [],
          selectedVersionIndex: 0,
        },
      ],
      readyCount: 1,
      totalCount: 2,
      pendingCount: 1,
      failedCount: 0,
    }

    const storyboardArtifact: StoryboardArtifact = {
      aspectRatio: '9:16',
      totalDurationSec: 13,
      pacingStyle: '按场景景别连贯切镜',
      videoModelKey: 'nori::wan3.0',
      supportsFirstLastFrame: true,
      allowedDurationRange: { min: 2, max: 15 },
      shots: [
        {
          shotId: 'shot_1',
          shotIndex: 1,
          sceneIndex: 1,
          title: '洗车店门前被丢下与口角',
          durationSec: 13,
          shotType: '中景切中近景',
          cameraMovement: '固定机位切镜',
          visualDescription: '洗车店门前冲突',
          videoPrompt: '｜镜头1｜ 0–3秒｜中景｜\n机位与运镜：平视拍 @小宇-名牌便装 与 @豪华游艇甲板、@粗陶罐，固定镜头。',
          referencedAssetIds: ['char_xiaoyu'],
          referencedAssetNames: ['小宇-名牌便装'],
          inputMode: 'text',
          negativeConstraints: '无画面字幕、无花字、无水印',
        },
      ],
    }

    // With draft + bottom action bar: split regenerate button visible, no duplicate top CTA, no 花字 / 单镜时长偏好 / 换一版
    const withDraftHtml = renderToStaticMarkup(
      <Stage4StoryboardView
        item={item}
        assetsArtifact={assetsArtifact}
        hasUpstreamScript
        artifact={storyboardArtifact}
        modelConfig={DEFAULT_WORKFLOW_MODEL_CONFIG}
        videoCapabilities={{ supportsFirstLastFrame: true, minDurationSec: 2, maxDurationSec: 15 }}
        isTrialView={false}
        stageState={stageState}
        running={false}
        cost={{ spentCny: 0.36, ownEstimateCny: 0.12, nextEstimateCny: 6.09 }}
        saving={false}
        canManageSkills={false}
        hasBottomActionBar
        onRunStage={vi.fn(async () => {})}
        onUpdateModelConfig={vi.fn(async () => {})}
        onSaveDraft={vi.fn(async () => {})}
        onApproveAndNext={vi.fn(async () => {})}
      />,
    )

    expect(withDraftHtml).toContain('data-testid="wf-s4-regenerate"')
    expect(withDraftHtml).toContain('data-testid="wf-s4-regen-options"')
    expect(withDraftHtml).toContain('wf-shot-asset-chips is-compact')
    expect(withDraftHtml).toContain('@小宇-名牌便装')
    expect(withDraftHtml).not.toContain('@未引用道具')
    expect(withDraftHtml).toContain('data-testid="wf-shot-add-asset-btn"')
    expect(withDraftHtml).toContain('添加资产')
    // Video prompt highlights EVERY @asset token in blue (both S3-matched and extra/historical @mentions) without capturing punctuation
    expect(withDraftHtml).toContain('<mark class="mention-prompt-highlight__asset">@小宇-名牌便装</mark>')
    expect(withDraftHtml).toContain('<mark class="mention-prompt-highlight__asset">@豪华游艇甲板</mark>')
    expect(withDraftHtml).toContain('<mark class="mention-prompt-highlight__asset">@粗陶罐</mark>')
    // Actual spend displays strictly in points (积分) without confusing estimate badges or RMB (¥)
    expect(withDraftHtml).toContain('本步已消耗 36 积分')
    expect(withDraftHtml).not.toContain('预估 12 积分')
    expect(withDraftHtml).not.toContain('¥')
    expect(withDraftHtml).toContain('data-testid="wf-s4-max-duration-chip"')
    expect(withDraftHtml).toContain('单镜上限 15s（模型上限）')
    expect(withDraftHtml).toContain('重新生成')
    expect(withDraftHtml).not.toContain('换一版')
    expect(withDraftHtml).not.toContain('单镜时长偏好')
    expect(withDraftHtml).not.toContain('目标镜头数')
    expect(withDraftHtml).not.toContain('花字')
    expect(withDraftHtml).not.toContain('台词 / 旁白')
    expect(withDraftHtml).not.toContain('确认并进入视频生成')

    // Empty state on 30s-capable model: defaults to 15s · 默认 while still offering 30s · 模型上限
    const empty30Html = renderToStaticMarkup(
      <Stage4StoryboardView
        item={item}
        assetsArtifact={assetsArtifact}
        hasUpstreamScript
        artifact={null}
        modelConfig={DEFAULT_WORKFLOW_MODEL_CONFIG}
        videoCapabilities={{ supportsFirstLastFrame: true, minDurationSec: 4, maxDurationSec: 30 }}
        isTrialView={false}
        stageState={stageState}
        running={false}
        cost={{ spentCny: 0.36, ownEstimateCny: 0.12, nextEstimateCny: 6.09 }}
        saving={false}
        canManageSkills={false}
        hasBottomActionBar
        onRunStage={vi.fn(async () => {})}
        onUpdateModelConfig={vi.fn(async () => {})}
        onSaveDraft={vi.fn(async () => {})}
        onApproveAndNext={vi.fn(async () => {})}
      />,
    )
    expect(empty30Html).toContain('data-testid="wf-s4-max-duration-pills"')
    expect(empty30Html).toContain('单镜上限')
    expect(empty30Html).toContain('15s · 默认')
    expect(empty30Html).toContain('30s · 模型上限')
    expect(empty30Html).toContain('当前单镜上限 15s')
    expect(empty30Html).toContain('资产绑定模式')
    expect(empty30Html).not.toContain('单镜时长偏好')
    expect(empty30Html).not.toContain('目标镜头数')

    // Default cap helper defaults to 15s (bounded by [min, modelMax]) when unset and clamps user caps within [min, modelMax]
    expect(buildMaxShotDurationCapOptions({ min: 4, max: 30 })).toEqual([10, 15, 20, 30])
    expect(resolveDefaultMaxShotDurationCap({ min: 4, max: 30 })).toBe(15)
    expect(resolveDefaultMaxShotDurationCap({ min: 4, max: 30 }, null)).toBe(15)
    expect(resolveDefaultMaxShotDurationCap({ min: 4, max: 30 }, 15)).toBe(15)
    expect(resolveDefaultMaxShotDurationCap({ min: 4, max: 30 }, 20)).toBe(20)
    expect(resolveDefaultMaxShotDurationCap({ min: 4, max: 30 }, 30)).toBe(30)
    expect(resolveDefaultMaxShotDurationCap({ min: 4, max: 30 }, 45)).toBe(30)
    expect(resolveDefaultMaxShotDurationCap({ min: 4, max: 15 }, 30)).toBe(15)
    expect(resolveDefaultMaxShotDurationCap({ min: 4, max: 10 })).toBe(10)
  })
})
