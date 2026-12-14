import { describe, expect, it } from 'vitest'
import {
  assertNormalizedWorkflowArtifact,
  assertStrictWorkflowArtifact,
  buildQcCorrectionPrompt,
  evaluateWorkflowQuality,
  WORKFLOW_MAX_SHOTS,
} from '@/lib/batch-workflow/quality'

const shot = { shotId: 's1', videoPrompt: '推近', visualDescription: '人物出现', durationSec: 5, referencedAssetIds: ['asset-1'] }

describe('workflow quality rules', () => {
  it('passes when length, count and keyword rules all match', () => {
    const report = evaluateWorkflowQuality({
      stage: 'storyboard',
      artifact: { shots: [shot] },
      qcRules: { maxChars: 1000, minShots: 1, maxShots: 2, requiredKeywords: ['推近'], forbiddenKeywords: ['水印'] },
      retryCount: 1,
      checkedAt: new Date('2026-11-28T00:00:00.000Z'),
    })
    expect(report).toEqual({ status: 'passed', violations: [], retryCount: 1, checkedAt: '2026-11-28T00:00:00.000Z' })
  })

  it('reports maxChars and minShots with stable collection paths', () => {
    const report = evaluateWorkflowQuality({
      stage: 'script_rewrite',
      artifact: { fullScriptText: '过长', scenes: [] },
      qcRules: { maxChars: 1, minShots: 2 },
    })
    expect(report.status).toBe('failed')
    expect(report.violations.map((entry) => [entry.rule, entry.path])).toEqual([
      ['maxChars', 'scenes'], ['minShots', 'scenes'],
    ])
  })

  it('reports maxShots and missing required keywords', () => {
    const report = evaluateWorkflowQuality({
      stage: 'storyboard', artifact: { shots: [shot, shot] },
      qcRules: { maxShots: 1, requiredKeywords: ['必须出现'] },
    })
    expect(report.violations.map((entry) => entry.rule)).toEqual(['maxShots', 'requiredKeywords'])
    expect(buildQcCorrectionPrompt(report)).toContain('maxShots')
    expect(buildQcCorrectionPrompt(report)).toContain('shots')
  })

  it('matches required and forbidden keywords case-insensitively', () => {
    const report = evaluateWorkflowQuality({
      stage: 'script_analysis', artifact: { fullScriptText: 'Launch', beats: [] },
      qcRules: { requiredKeywords: ['launch'], forbiddenKeywords: ['LAUNCH'] },
    })
    expect(report.violations).toHaveLength(1)
    expect(report.violations[0].rule).toBe('forbiddenKeywords')
  })

  it('uses edited S1 text and never treats checklist prose as a machine failure', () => {
    const report = evaluateWorkflowQuality({
      stage: 'script_analysis',
      artifact: { fullScriptText: '禁用原文', editedScriptText: '已修正文本', beats: [] },
      qcRules: { forbiddenKeywords: ['禁用'], checklist: ['这段自然语言不应参与自动判定'] },
    })
    expect(report.status).toBe('passed')
    expect(report.violations).toEqual([])
  })

  it('checks maxChars per asset imagePrompt for asset_extraction instead of full JSON length', () => {
    const sixAssets = ['许暖', '周琳', '豆豆', '婆婆', '家宴厨房', '梅菜蒸酱'].map((name, index) => ({
      id: `asset-${index + 1}`,
      kind: index < 4 ? 'character' : index === 4 ? 'scene' : 'prop',
      name,
      imagePrompt: `${name}的生图提示词：${'高清实拍自然光细节质感'.repeat(12)}`,
    }))
    const artifact = {
      styleBible: '写实家庭短剧电影感，暖色调厨房氛围，自然肌肤质感，干净景深构图'.repeat(3),
      colorPalette: '暖金、木棕、酱红、瓷白、柔米灰',
      lightingDirection: '侧逆暖窗光配合顶置厨房暖白补光',
      items: sixAssets,
    }
    expect(JSON.stringify(artifact).length).toBeGreaterThan(900)

    const passed = evaluateWorkflowQuality({
      stage: 'asset_extraction',
      artifact,
      qcRules: { maxChars: 900 },
    })
    expect(passed.status).toBe('passed')
    expect(passed.violations).toEqual([])

    const oversized = evaluateWorkflowQuality({
      stage: 'asset_extraction',
      artifact: {
        ...artifact,
        items: [
          sixAssets[0],
          { ...sixAssets[1], imagePrompt: '超'.repeat(901) },
        ],
      },
      qcRules: { maxChars: 900 },
    })
    expect(oversized.status).toBe('failed')
    expect(oversized.violations).toHaveLength(1)
    expect(oversized.violations[0]).toMatchObject({
      rule: 'maxChars',
      path: 'items[1].imagePrompt',
    })
    expect(oversized.violations[0].message).toContain('周琳')
    expect(oversized.violations[0].message).toContain('901')
  })

  it('checks maxChars per shot videoPrompt for storyboard instead of full JSON length', () => {
    const manyShots = Array.from({ length: 6 }, (_, index) => ({
      ...shot,
      shotId: `s${index + 1}`,
      videoPrompt: `镜头${index + 1}运镜：${'平滑推近特写展示细节'.repeat(8)}`,
      visualDescription: `画面描述：${'主体人物与产品同框清晰呈现'.repeat(10)}`,
    }))
    expect(JSON.stringify({ shots: manyShots }).length).toBeGreaterThan(1500)

    const passed = evaluateWorkflowQuality({
      stage: 'storyboard',
      artifact: { shots: manyShots },
      qcRules: { maxChars: 300 },
    })
    expect(passed.status).toBe('passed')
    expect(passed.violations).toEqual([])

    const failed = evaluateWorkflowQuality({
      stage: 'storyboard',
      artifact: {
        shots: [
          manyShots[0],
          { ...manyShots[1], videoPrompt: '长'.repeat(305) },
        ],
      },
      qcRules: { maxChars: 300 },
    })
    expect(failed.status).toBe('failed')
    expect(failed.violations).toHaveLength(1)
    expect(failed.violations[0]).toMatchObject({
      rule: 'maxChars',
      path: 'shots[1].videoPrompt',
    })
    expect(failed.violations[0].message).toContain('s2')
  })

  it('enforces maxShotDurationSec on S2 scenes and S4 shots', () => {
    const s2Failed = evaluateWorkflowQuality({
      stage: 'script_rewrite',
      artifact: {
        scenes: [
          { sceneIndex: 0, location: '客厅', durationSec: 5 },
          { sceneIndex: 1, location: '主卧', durationSec: 12 },
        ],
      },
      qcRules: { maxShotDurationSec: 8 },
    })
    expect(s2Failed.status).toBe('failed')
    expect(s2Failed.violations).toHaveLength(1)
    expect(s2Failed.violations[0]).toMatchObject({
      rule: 'maxShotDurationSec',
      path: 'scenes[1].durationSec',
    })

    const s4Failed = evaluateWorkflowQuality({
      stage: 'storyboard',
      artifact: {
        shots: [
          { ...shot, shotId: 's1', durationSec: 6 },
          { ...shot, shotId: 's2', durationSec: 11 },
        ],
      },
      qcRules: { maxShotDurationSec: 8 },
    })
    expect(s4Failed.status).toBe('failed')
    expect(s4Failed.violations).toHaveLength(1)
    expect(s4Failed.violations[0]).toMatchObject({
      rule: 'maxShotDurationSec',
      path: 'shots[1].durationSec',
    })
  })
})

describe('strict and normalized workflow artifacts', () => {
  it('rejects empty or truncated S2/S3/S4 collections', () => {
    expect(() => assertStrictWorkflowArtifact('script_rewrite', { scenes: [] })).toThrow('非空 scenes')
    expect(() => assertStrictWorkflowArtifact('asset_extraction', { items: [{ id: 'a', kind: 'prop', name: '杯' }] })).toThrow('imagePrompt')
    expect(() => assertStrictWorkflowArtifact('storyboard', { shots: [] })).toThrow('可能已被截断')
  })

  it('rejects duplicate IDs and excessive shots', () => {
    expect(() => assertStrictWorkflowArtifact('storyboard', { shots: [shot, shot] }, ['asset-1'])).toThrow('shotId 重复')
    const tooMany = Array.from({ length: WORKFLOW_MAX_SHOTS + 1 }, (_, index) => ({ ...shot, shotId: `s${index}` }))
    expect(() => assertStrictWorkflowArtifact('storyboard', { shots: tooMany }, ['asset-1'])).toThrow('超过上限')
  })

  it('rejects invalid duration, unknown asset references and missing required shot text', () => {
    expect(() => assertStrictWorkflowArtifact('storyboard', { shots: [{ ...shot, durationSec: 0 }] }, ['asset-1'])).toThrow('durationSec 非法')
    expect(() => assertStrictWorkflowArtifact('storyboard', { shots: [{ ...shot, referencedAssetIds: ['missing'] }] }, ['asset-1'])).toThrow('非法资产')
    expect(() => assertStrictWorkflowArtifact('storyboard', { shots: [{ ...shot, referencedAssetIds: ['missing'] }] }, [])).toThrow('非法资产')
    expect(() => assertStrictWorkflowArtifact('storyboard', { shots: [{ ...shot, referencedAssetIds: ['  '] }] }, ['asset-1'])).toThrow('非法资产')
    expect(() => assertStrictWorkflowArtifact('storyboard', { shots: [{ ...shot, referencedAssetIds: 'asset-1' }] }, ['asset-1'])).toThrow('非法资产')
    expect(() => assertStrictWorkflowArtifact('storyboard', { shots: [{ ...shot, videoPrompt: '' }] }, ['asset-1'])).toThrow('videoPrompt')
  })

  it('backfills omitted or null referencedAssetIds to [] so shots without asset refs do not fail strict validation', () => {
    const omittedShot: Record<string, unknown> = {
      shotId: 's1',
      videoPrompt: '空镜俯拍城市夜景',
      visualDescription: '高空航拍城市车流',
      durationSec: 5,
    }
    const nullShot: Record<string, unknown> = {
      shotId: 's2',
      videoPrompt: '转场黑屏淡入',
      visualDescription: '黑场过渡',
      durationSec: 4,
      referencedAssetIds: null,
    }
    const frozenShot = Object.freeze({
      shotId: 's3',
      videoPrompt: '日出延时',
      visualDescription: '天空渐亮',
      durationSec: 5,
    })

    expect(() => assertStrictWorkflowArtifact('storyboard', { shots: [omittedShot, nullShot, frozenShot] }, ['asset-1'])).not.toThrow()
    expect(omittedShot.referencedAssetIds).toEqual([])
    expect(nullShot.referencedAssetIds).toEqual([])

    expect(() => assertStrictWorkflowArtifact('storyboard', { shots: [{ ...omittedShot }] }, [])).not.toThrow()
    expect(() => assertNormalizedWorkflowArtifact('storyboard', { shots: [{ ...omittedShot }] }, ['asset-1'])).not.toThrow()
  })

  it('validates normalized artifacts after JSON repair instead of trusting repair success', () => {
    expect(() => assertNormalizedWorkflowArtifact('storyboard', { shots: [shot] }, [])).toThrow('不存在的资产')
    expect(() => assertNormalizedWorkflowArtifact('storyboard', { shots: [{ ...shot, referencedAssetIds: [] }] }, ['asset-1'])).not.toThrow()
    expect(() => assertNormalizedWorkflowArtifact('script_rewrite', {
      scenes: [{ sceneIndex: 1, durationSec: 5, visualAction: 'x' }, { sceneIndex: 1, durationSec: 5, visualAction: 'y' }],
    })).toThrow('sceneIndex 重复')
  })
})
