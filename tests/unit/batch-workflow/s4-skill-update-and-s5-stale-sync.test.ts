import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  getStaleBannerModel,
  getUpdatedStageSkillInfo,
  shouldAutoBindSavedSkillToRun,
} from '@/components/batch-workflow/workflow-client-utils'
import { syncVideoGenArtifactWithStoryboard } from '@/lib/batch-workflow/executor'
import type {
  BatchItemDTO,
  BatchRunDTO,
  BatchStageState,
  StoryboardArtifact,
  VideoGenArtifact,
  WorkflowSkillDTO,
  WorkflowStage,
} from '@/lib/batch-workflow/types'

function makeSkill(overrides: Partial<WorkflowSkillDTO> = {}): WorkflowSkillDTO {
  return {
    id: 'skill-s4-v11',
    userId: 'user-1',
    isBuiltin: false,
    slug: 'sb-seedance-fast-commerce',
    name: 'S4-分镜视频提示词',
    track: 'short_drama_commerce',
    stage: 'storyboard',
    version: 11,
    parentSkillId: 'skill-s4-v10',
    changeNote: '发布 v11',
    isDefault: true,
    description: '分镜视频提示词生成',
    systemPrompt: 'v11 system prompt',
    fewShotExamples: [],
    outputSchema: null,
    modelPreferences: null,
    qcRules: null,
    createdAt: '2026-12-05T11:08:26.546Z',
    updatedAt: '2026-12-05T11:08:26.546Z',
    ...overrides,
  }
}

function makeStageState(overrides: Partial<BatchStageState> = {}): BatchStageState {
  return {
    status: 'waiting_review',
    skillSlug: 'sb-seedance-fast-commerce',
    skillId: 'skill-s4-v10',
    skillName: 'S4-分镜视频提示词',
    skillVersion: 10,
    stale: false,
    staleReason: null,
    ...overrides,
  }
}

function makeItem(overrides: Partial<BatchItemDTO> = {}): BatchItemDTO {
  const storyboard: StoryboardArtifact = {
    aspectRatio: '9:16',
    totalDurationSec: 16,
    pacingStyle: '快节奏',
    videoModelKey: 'openlux::wan3.0',
    supportsFirstLastFrame: false,
    allowedDurationRange: { min: 4, max: 12 },
    shots: [
      {
        shotId: 'shot_1',
        shotIndex: 1,
        sceneIndex: 1,
        title: '镜头 1',
        durationSec: 8,
        shotType: '特写',
        cameraMovement: '推进',
        visualDescription: '特写镜头 1',
        videoPrompt: '旧分镜提示词 1',
        inputMode: 'text',
        referencedAssetIds: ['char-1'],
        referencedAssetNames: ['角色A'],
        negativeConstraints: '',
      },
      {
        shotId: 'shot_2',
        shotIndex: 2,
        sceneIndex: 1,
        title: '镜头 2',
        durationSec: 8,
        shotType: '中景',
        cameraMovement: '横摇',
        visualDescription: '中景镜头 2',
        videoPrompt: '旧分镜提示词 2',
        inputMode: 'text',
        referencedAssetIds: ['char-1'],
        referencedAssetNames: ['角色A'],
        negativeConstraints: '',
      },
    ],
  }

  return {
    id: 'item-1',
    batchRunId: 'run-1',
    index: 0,
    title: '山药棒',
    currentStage: 'video_gen',
    status: 'completed',
    inputPayload: { sourceType: 'pasted_script', pastedScript: '剧本原文' },
    stageStates: {
      script_analysis: makeStageState({ stage: 'script_analysis', status: 'approved', skillSlug: 'sa', skillId: 'sa-1', skillVersion: 1 } as Partial<BatchStageState>),
      script_rewrite: makeStageState({ status: 'skipped', skillSlug: 'rw', skillId: 'rw-1', skillVersion: 1 }),
      asset_extraction: makeStageState({ status: 'approved', skillSlug: 'ae', skillId: 'ae-1', skillVersion: 1 }),
      storyboard: makeStageState(),
      video_gen: makeStageState({ status: 'completed', skillSlug: 'vg', skillId: 'builtin-skill:vg', skillVersion: 1 }),
    } as Record<WorkflowStage, BatchStageState>,
    stageOutputs: { storyboard },
    errorMessage: null,
    hasPendingAsyncTasks: false,
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-05T11:00:00.000Z',
    ...overrides,
  }
}

describe('S4 Skill update & S5 stale synchronization behavior', () => {
  it('detects when bound S4 storyboard Skill version changed relative to generated S4 output', () => {
    const item = makeItem()
    const v11 = makeSkill({ id: 'skill-s4-v11', version: 11 })
    const info = getUpdatedStageSkillInfo('storyboard', item, v11)
    expect(info).toMatchObject({
      stage: 'storyboard',
      usedVersion: 10,
      targetSkillVersion: 11,
      targetSkillId: 'skill-s4-v11',
    })

    const v10Same = makeSkill({ id: 'skill-s4-v10', version: 10 })
    expect(getUpdatedStageSkillInfo('storyboard', item, v10Same)).toBeNull()
    expect(getUpdatedStageSkillInfo('video_gen', item, v11)).toBeNull()
  })

  it('steers S5 banner to S4 prompt regeneration when S4 Skill updated (never full video regeneration)', () => {
    const item = makeItem({
      stageStates: {
        ...makeItem().stageStates,
        video_gen: makeStageState({
          status: 'completed',
          stale: true,
          staleReason: '上游「处理分镜」内容已手动编辑，下游结果可能已过期',
          finishedAt: '2026-12-04T03:33:10.491Z',
        }),
      },
    })
    const v11 = makeSkill({ id: 'skill-s4-v11', version: 11 })

    const s5Banner = getStaleBannerModel({
      activeStage: 'video_gen',
      item,
      activeStageSkill: null,
      storyboardSkill: v11,
      dismissedKeys: new Set(),
    })

    expect(s5Banner).not.toBeNull()
    expect(s5Banner?.mode).toBe('s4_skill_to_prompts')
    expect(s5Banner?.primaryLabel).toContain('分镜提示词')
    expect(s5Banner?.targetSkillId).toBe('skill-s4-v11')
    expect(s5Banner?.showSyncButton).toBe(true)

    const dismissed = getStaleBannerModel({
      activeStage: 'video_gen',
      item,
      activeStageSkill: null,
      storyboardSkill: v11,
      dismissedKeys: new Set([s5Banner!.dismissKey]),
    })
    expect(dismissed?.mode).toBe('s5_sync_prompts')
    expect(dismissed?.primaryLabel).toBe('同步分镜提示词')
  })

  it('uses prompt sync rather than full video rerun on S5 when only S4 prompts edited', () => {
    const item = makeItem({
      stageStates: {
        ...makeItem().stageStates,
        storyboard: makeStageState({ skillId: 'skill-s4-v11', skillVersion: 11 }),
        video_gen: makeStageState({
          status: 'completed',
          stale: true,
          staleReason: '上游「处理分镜」内容已手动编辑，下游结果可能已过期',
          finishedAt: '2026-12-04T03:33:10.491Z',
        }),
      },
    })
    const v11 = makeSkill({ id: 'skill-s4-v11', version: 11 })

    const banner = getStaleBannerModel({
      activeStage: 'video_gen',
      item,
      activeStageSkill: null,
      storyboardSkill: v11,
      dismissedKeys: new Set(),
    })
    expect(banner?.mode).toBe('s5_sync_prompts')
    expect(banner?.primaryLabel).toBe('同步分镜提示词')
    expect(banner?.secondaryLabel).toBe('去 S4 重生成提示词')
  })

  it('offers one-click S4 prompt regeneration on S4 when S4 Skill updated', () => {
    const item = makeItem()
    const v11 = makeSkill({ id: 'skill-s4-v11', version: 11 })
    const banner = getStaleBannerModel({
      activeStage: 'storyboard',
      item,
      activeStageSkill: v11,
      storyboardSkill: v11,
      dismissedKeys: new Set(),
    })
    expect(banner?.mode).toBe('s4_skill_updated')
    expect(banner?.primaryLabel).toBe('用新 Skill 重生成分镜提示词')
    expect(banner?.targetSkillId).toBe('skill-s4-v11')
  })

  it('syncs updated S4 prompts into S5 artifact while preserving ready takes and pruning removed shots', () => {
    const existingVideoGen: VideoGenArtifact = {
      modelKey: 'openlux::wan3.0',
      aspectRatio: '9:16',
      resolution: '480p',
      generateAudio: true,
      inputMode: 'text',
      totalCount: 3,
      readyCount: 1,
      pendingCount: 2,
      failedCount: 0,
      shots: [
        {
          shotId: 'shot_1',
          shotIndex: 1,
          title: '旧镜头 1',
          durationSec: 5,
          prompt: '旧提示词 1',
          referencedAssetIds: ['char-1'],
          selectedTakeIndex: 0,
          takes: [
            {
              takeIndex: 1,
              taskId: 'task-1',
              assetId: 'asset-1',
              materialId: 'mat-1',
              videoUrl: 'https://cdn.example/shot1.mp4',
              storageKey: 'shot1.mp4',
              posterUrl: null,
              prompt: '旧提示词 1',
              modelKey: 'openlux::wan3.0',
              inputMode: 'text',
              aspectRatio: '9:16',
              resolution: '480p',
              durationSec: 5,
              generateAudio: true,
              status: 'ready',
              errorMessage: null,
              submittedAt: '2026-12-04T00:00:00.000Z',
              completedAt: '2026-12-04T00:01:00.000Z',
            },
          ],
        },
        {
          shotId: 'shot_2',
          shotIndex: 2,
          title: '旧镜头 2',
          durationSec: 5,
          prompt: '旧提示词 2',
          referencedAssetIds: ['char-1'],
          selectedTakeIndex: -1,
          takes: [],
        },
        {
          shotId: 'shot_removed',
          shotIndex: 3,
          title: '已删除镜头',
          durationSec: 5,
          prompt: '应移除',
          referencedAssetIds: [],
          selectedTakeIndex: -1,
          takes: [],
        },
      ],
    }

    const updatedStoryboard: StoryboardArtifact = {
      aspectRatio: '9:16',
      totalDurationSec: 18,
      pacingStyle: '快节奏',
      videoModelKey: 'openlux::wan3.0',
      supportsFirstLastFrame: false,
      allowedDurationRange: { min: 4, max: 12 },
      shots: [
        {
          shotId: 'shot_1',
          shotIndex: 1,
          sceneIndex: 1,
          title: '新镜头 1',
          durationSec: 6,
          shotType: '特写',
          cameraMovement: '推进',
          visualDescription: '新特写 1',
          videoPrompt: '新版 S4 Skill 提示词 1 @角色A @场景B',
          inputMode: 'text',
          referencedAssetIds: ['char-1', 'loc-1'],
          referencedAssetNames: ['角色A', '场景B'],
          negativeConstraints: '',
        },
        {
          shotId: 'shot_2',
          shotIndex: 2,
          sceneIndex: 1,
          title: '新镜头 2',
          durationSec: 6,
          shotType: '中景',
          cameraMovement: '跟拍',
          visualDescription: '新中景 2',
          videoPrompt: '新版 S4 Skill 提示词 2',
          inputMode: 'text',
          referencedAssetIds: ['char-1'],
          referencedAssetNames: ['角色A'],
          negativeConstraints: '',
        },
        {
          shotId: 'shot_new',
          shotIndex: 3,
          sceneIndex: 2,
          title: '新增镜头 3',
          durationSec: 6,
          shotType: '全景',
          cameraMovement: '拉远',
          visualDescription: '新全景 3',
          videoPrompt: '新增分镜提示词 3',
          inputMode: 'text',
          referencedAssetIds: ['loc-1'],
          referencedAssetNames: ['场景B'],
          negativeConstraints: '',
        },
      ],
    }

    const synced = syncVideoGenArtifactWithStoryboard({
      existingVideoGen,
      storyboard: updatedStoryboard,
      syncPromptMetadataOnReadyShots: true,
    })

    expect(synced.shots).toHaveLength(3)
    expect(synced.shots.map((s) => s.shotId)).toEqual(['shot_1', 'shot_2', 'shot_new'])
    expect(synced.shots[0].prompt).toBe('新版 S4 Skill 提示词 1 @角色A @场景B')
    expect(synced.shots[0].takes).toHaveLength(1)
    expect(synced.shots[0].takes[0].status).toBe('ready')
    expect(synced.shots[0].takes[0].prompt).toBe('旧提示词 1')
    expect(synced.shots[1].prompt).toBe('新版 S4 Skill 提示词 2')
    expect(synced.shots[2].prompt).toBe('新增分镜提示词 3')
    expect(synced.readyCount).toBe(1)
    expect(synced.pendingCount).toBe(2)
    expect(synced.totalCount).toBe(3)
    expect(synced.archivedShots).toEqual(existingVideoGen.shots.filter(s=>!updatedStoryboard.shots.some(b=>b.shotId===s.shotId)))
    const restored=syncVideoGenArtifactWithStoryboard({existingVideoGen:synced,storyboard:{...updatedStoryboard,shots:existingVideoGen.shots.map(s=>({...updatedStoryboard.shots[0],shotId:s.shotId,shotIndex:s.shotIndex}))}})
    for(const original of existingVideoGen.shots) expect(restored.shots.find(s=>s.shotId===original.shotId)?.takes).toEqual(original.takes)
    const again=syncVideoGenArtifactWithStoryboard({existingVideoGen:restored,storyboard:updatedStoryboard})
    expect(again.archivedShots?.map(s=>s.shotId)).toEqual(synced.archivedShots?.map(s=>s.shotId))
  })

  it('auto-binds newly published versions under same custom or builtin slug so platform default promotion works on first click', () => {
    const run = {
      id: 'run-1',
      templateSnapshot: {
        id: 'tpl-1',
        slug: 'short-drama-commerce-v2',
        name: '短剧带货',
        track: 'short_drama_commerce',
        stages: [
          { stage: 'script_analysis', label: '看懂', skillSlug: 'sa-commerce-viral-deconstruct', skillId: 'builtin-skill:sa-commerce-viral-deconstruct', gateMode: 'manual_review', enabled: true },
          { stage: 'script_rewrite', label: '改编', skillSlug: 'rw-commerce-twist-hook', skillId: 'skill-s2-v7', gateMode: 'manual_review', enabled: true },
          { stage: 'asset_extraction', label: '配图', skillSlug: '', skillId: 'skill-s3-v7', gateMode: 'manual_review', enabled: true },
          { stage: 'storyboard', label: '分镜', skillSlug: 'sb-seedance-fast-commerce', skillId: 'skill-s4-v10', gateMode: 'manual_review', enabled: true },
        ],
      },
    } as unknown as BatchRunDTO
    const approvedItem = makeItem()

    // 1. Custom skill upgrade under same slug binds even on approved/waiting_review stages and isDefault=false
    const s2V8 = makeSkill({
      id: 'skill-s2-v8',
      stage: 'script_rewrite',
      slug: 'rw-commerce-twist-hook',
      version: 8,
      isDefault: false,
    })
    expect(shouldAutoBindSavedSkillToRun({ run, item: approvedItem, savedSkill: s2V8 })).toMatchObject({
      shouldSync: true,
      isSameSlugUpgrade: true,
    })

    // 2. Custom skill upgrade also works when templateSnapshot stageCfg omitted skillSlug (via boundStageSkill fallback)
    const s3Bound = makeSkill({ id: 'skill-s3-v7', stage: 'asset_extraction', slug: 'ae-commerce-product-cast', version: 7, isDefault: false })
    const s3V8 = makeSkill({ id: 'skill-s3-v8', stage: 'asset_extraction', slug: 'ae-commerce-product-cast', version: 8, isDefault: false })
    expect(shouldAutoBindSavedSkillToRun({
      run,
      item: approvedItem,
      savedSkill: s3V8,
      boundStageSkill: s3Bound,
    })).toMatchObject({
      shouldSync: true,
      isSameSlugUpgrade: true,
    })

    // 3. Builtin stage bound via builtin-skill:* binds when team override is first derived even with isDefault=false
    const s1V4 = makeSkill({ id: 'skill-s1-v4', stage: 'script_analysis', slug: 'sa-commerce-viral-deconstruct', version: 4, isDefault: false })
    expect(shouldAutoBindSavedSkillToRun({ run, item: approvedItem, savedSkill: s1V4 })).toMatchObject({
      shouldSync: true,
      isBuiltinOverride: true,
    })

    // 4. Different slug custom skill is NOT forced onto an already-generated run
    const unrelatedS4 = makeSkill({ id: 'skill-other-v2', stage: 'storyboard', slug: 'sb-gemini-wan3-continuity', version: 2, isDefault: false })
    expect(shouldAutoBindSavedSkillToRun({ run, item: approvedItem, savedSkill: unrelatedS4 }).shouldSync).toBe(false)
  })

  it('keeps floating toasts non-blocking and promote-defaults modal layered above shell chrome', () => {
    const css = readFileSync(path.resolve(process.cwd(), 'src/components/batch-workflow/batch-workflow.css'), 'utf8')
    const client = readFileSync(path.resolve(process.cwd(), 'src/components/batch-workflow/BatchWorkflowClient.tsx'), 'utf8')
    expect(css).toMatch(/\.fos-viewport-theme\s+\.wf-toast-stack\s*\{[^}]*left:\s*50%;[^}]*right:\s*auto;/)
    expect(css).toMatch(/\.wf-toast\s*\{[^}]*pointer-events:\s*none;/)
    expect(css).toMatch(/\.wf-toast\s*>\s*button\s*\{[^}]*pointer-events:\s*auto;/)
    expect(client).toContain('data-testid="wf-caoshuang-promote-defaults-modal"')
    expect(client).toContain('WORKFLOW_SKILL_STAGES.flatMap((stage, idx)')
    expect(client).toContain('/api/batch-workflow/skills/promote-platform-defaults')
    expect(client).toContain('{canPromotePlatformDefaults ? (')
    expect(client).toContain('{canPromotePlatformDefaults && showPromoteDefaultsModal ? (')
  })
})
