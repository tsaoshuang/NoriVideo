import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  buildReverseAngleLocationAsset,
  composeStage3AssetImagePrompt,
} from '@/lib/batch-workflow/executor'
import {
  LOCATION_REVERSE_ANGLE_PROMPT,
  type AssetsArtifact,
  type BatchItemDTO,
  type WorkflowAssetItem,
} from '@/lib/batch-workflow/types'
import { Stage3AssetsLookbookView } from '@/components/batch-workflow/stages/Stage3AssetsLookbookView'

function makeAsset(overrides: Partial<WorkflowAssetItem> = {}): WorkflowAssetItem {
  return {
    id: overrides.id || 'loc-1',
    kind: overrides.kind || 'location',
    name: overrides.name || '豪门客厅',
    aliases: [],
    roleOrUsage: '核心场景',
    description: '宽敞现代豪门客厅',
    imagePrompt: '空镜场景摄影，豪门客厅',
    aspectRatio: overrides.aspectRatio || '16:9',
    status: overrides.status || 'ready',
    storageKey: overrides.storageKey !== undefined ? overrides.storageKey : 'toolbox-image/living-room.png',
    imageUrl: overrides.imageUrl !== undefined ? overrides.imageUrl : 'toolbox-image/living-room.png',
    versions: overrides.versions || [
      {
        versionIndex: 1,
        materialId: 'mat-1',
        toolboxAssetId: 'tb-1',
        taskId: 'task-1',
        imageUrl: 'toolbox-image/living-room.png',
        storageKey: 'toolbox-image/living-room.png',
        prompt: '空镜场景摄影，豪门客厅',
        modelKey: 'openlux::gpt-image-2.5-sunburst',
        aspectRatio: '16:9',
        resolution: '2K',
        source: 'generated',
        status: 'ready',
        errorMessage: null,
        createdAt: '2026-12-02T09:00:00.000Z',
      },
    ],
    selectedVersionIndex: overrides.selectedVersionIndex ?? 0,
    ...overrides,
  }
}

describe('buildReverseAngleLocationAsset', () => {
  it('derives a sibling location asset with exact reverse-angle prompt and unique numbering', () => {
    const source = makeAsset({ id: 'loc-1', name: '豪门客厅', aspectRatio: '16:9' })
    const first = buildReverseAngleLocationAsset({
      sourceAsset: source,
      existingItems: [source],
      idOverride: 'loc-rev-1',
    })

    expect(first.kind).toBe('location')
    expect(first.name).toBe('豪门客厅反打')
    expect(first.aspectRatio).toBe('16:9')
    expect(first.aspectRatioCustomized).toBe(true)
    expect(first.sourceAssetId).toBe('loc-1')
    expect(first.referenceImageUrl).toBe('toolbox-image/living-room.png')
    expect(first.imagePrompt).toContain('基于参考图生成同一空间的反打视角')
    expect(first.imagePrompt).toContain('三维空间的重新投影，不是对原图进行镜像或翻转')
    expect(first.imagePrompt).toContain('无空间证据时默认生成一面正对镜头、平铺满画面的实墙')
    expect(LOCATION_REVERSE_ANGLE_PROMPT.length).toBeLessThanOrEqual(900)

    const second = buildReverseAngleLocationAsset({
      sourceAsset: source,
      existingItems: [source, first],
      idOverride: 'loc-rev-2',
    })
    expect(second.name).toBe('豪门客厅反打2')
  })

  it('rejects non-location assets and location assets without an existing image', () => {
    const character = makeAsset({ id: 'char-1', kind: 'character', name: '林知夏' })
    expect(() =>
      buildReverseAngleLocationAsset({ sourceAsset: character, existingItems: [character] }),
    ).toThrow(/仅支持对「场景」/)

    const pendingLocation = makeAsset({
      id: 'loc-empty',
      kind: 'location',
      name: '空场景',
      status: 'pending',
      storageKey: null,
      imageUrl: null,
      versions: [],
      selectedVersionIndex: -1,
    })
    expect(() =>
      buildReverseAngleLocationAsset({ sourceAsset: pendingLocation, existingItems: [pendingLocation] }),
    ).toThrow(/请先生成或绑定该场景的参考图/)
  })

  it('does not append style anchor pollution when hasReferenceImage is true', () => {
    const composed = composeStage3AssetImagePrompt({
      asset: {
        kind: 'location',
        name: '豪门客厅反打',
        description: '反打视角',
        imagePrompt: LOCATION_REVERSE_ANGLE_PROMPT,
      },
      artifact: {
        styleBible: '全片画风规范',
        colorPalette: '海上灰蓝，食养坊暖黄',
        lightingDirection: '窗外冷光',
      },
      visualStyle: { prompt: '真人短剧电影级质感' },
      hasReferenceImage: true,
    })
    expect(composed).toContain('基于参考图生成同一空间的反打视角')
    expect(composed).not.toContain('统一风格锚点')
    expect(composed).not.toContain('食养坊暖黄')
  })
})

describe('Stage3AssetsLookbookView reverse-angle button rendering', () => {
  it('shows reverse-angle button ONLY on ready location cards, never on characters or pending locations', () => {
    const readyLocation = makeAsset({ id: 'loc-ready', kind: 'location', name: '豪门客厅', status: 'ready' })
    const pendingLocation = makeAsset({
      id: 'loc-pending',
      kind: 'location',
      name: '未出图场景',
      status: 'pending',
      storageKey: null,
      imageUrl: null,
      versions: [],
      selectedVersionIndex: -1,
    })
    const readyCharacter = makeAsset({ id: 'char-ready', kind: 'character', name: '林知夏', status: 'ready' })

    const artifact: AssetsArtifact = {
      styleBible: '写实短剧',
      colorPalette: '暖灰',
      lightingDirection: '柔光',
      items: [readyLocation, pendingLocation, readyCharacter],
      readyCount: 2,
      totalCount: 3,
      pendingCount: 1,
      failedCount: 0,
    }
    const item = {
      id: 'item-1',
      batchRunId: 'run-1',
      index: 0,
      title: '山药棒',
      inputPayload: { sourceType: 'pasted_script', skipVideoAnalysis: true, pastedScript: 'test' },
      currentStage: 'asset_extraction',
      status: 'waiting_review',
      stageStates: {
        script_analysis: { status: 'completed', skillSlug: 's1', skillVersion: 1 },
        script_rewrite: { status: 'approved', skillSlug: 's2', skillVersion: 1 },
        asset_extraction: { status: 'waiting_review', skillSlug: 's3', skillVersion: 1 },
        storyboard: { status: 'pending', skillSlug: 's4', skillVersion: 1 },
        video_gen: { status: 'pending', skillSlug: 's5', skillVersion: 1 },
      },
      stageOutputs: { asset_extraction: artifact },
      errorMessage: null,
      hasPendingAsyncTasks: false,
      createdAt: '2026-12-02T09:00:00.000Z',
      updatedAt: '2026-12-02T09:00:00.000Z',
    } as unknown as BatchItemDTO

    const html = renderToStaticMarkup(
      <Stage3AssetsLookbookView
        projectId="proj-1"
        item={item}
        artifact={artifact}
        hasUpstreamScript={true}
        isTrialView={false}
        stageState={item.stageStates.asset_extraction}
        running={false}
        generatingAssets={false}
        saving={false}
        canManageSkills={true}
        onRunExtract={vi.fn(async () => {})}
        onGenerateAssets={vi.fn(async () => {})}
        onGenerateReverseAngle={vi.fn(async () => {})}
        onBindAssetMaterial={vi.fn(async () => {})}
        onSaveDraft={vi.fn(async () => {})}
        onApproveAndNext={vi.fn(async () => {})}
        onNotify={vi.fn()}
      />,
    )

    // Exactly 1 overlay button + 1 micro-toolbar button (only for readyLocation, not char-ready or loc-pending)
    expect(html.match(/data-testid="wf-asset-reverse-angle"/g)?.length).toBe(1)
    expect(html.match(/data-testid="wf-asset-reverse-angle-bar"/g)?.length).toBe(1)
    expect(html).toContain('生成反打图')
  })
})
