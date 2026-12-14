import React from 'react'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  buildStage3AssetUploadFormData,
  resolveWorkflowAssetUploadProjectId,
  uploadStage3AssetImageToProject,
  validateStage3DirectImageFile,
} from '@/components/batch-workflow/stages/_helpers'
import { Stage3AssetsLookbookView } from '@/components/batch-workflow/stages/Stage3AssetsLookbookView'
import type { AssetsArtifact, BatchItemDTO, WorkflowAssetItem } from '@/lib/batch-workflow/types'

function makeAsset(overrides: Partial<WorkflowAssetItem> = {}): WorkflowAssetItem {
  return {
    id: overrides.id || 'asset-1',
    kind: overrides.kind || 'character',
    name: overrides.name || '林知夏',
    aliases: [],
    roleOrUsage: '女主',
    description: '现代都市女性，气质干练',
    imagePrompt: '真人写实角色定妆照',
    aspectRatio: overrides.aspectRatio || '3:4',
    status: overrides.status || 'pending',
    storageKey: overrides.storageKey !== undefined ? overrides.storageKey : null,
    imageUrl: overrides.imageUrl !== undefined ? overrides.imageUrl : null,
    versions: overrides.versions || [],
    selectedVersionIndex: overrides.selectedVersionIndex ?? -1,
    ...overrides,
  }
}

function makeBatchItem(): BatchItemDTO {
  return {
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
    stageOutputs: {},
    revision: 1,
    createdAt: '2026-12-02T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
  } as unknown as BatchItemDTO
}

describe('S3 direct image upload helpers', () => {
  it('uploads into the workflow project asset library (not personal) with matching category and title', () => {
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'lin-zhixia.png', { type: 'image/png' })
    const built = buildStage3AssetUploadFormData({
      file,
      assetName: '林知夏',
      assetKind: 'character',
      projectId: 'proj-yam-001',
    })

    expect(built.projectId).toBe('proj-yam-001')
    expect(built.assetCategory).toBe('character')
    expect(built.title).toBe('林知夏')
    expect(built.formData.get('projectId')).toBe('proj-yam-001')
    expect(built.formData.get('assetCategory')).toBe('character')
    expect(built.formData.get('title')).toBe('林知夏')
    expect(built.formData.get('file')).toBe(file)

    const locationBuilt = buildStage3AssetUploadFormData({
      file: new File([new Uint8Array([1, 2, 3])], 'living-room.webp', { type: 'image/webp' }),
      assetName: '  ',
      assetKind: 'location',
      projectId: 'proj-yam-001',
    })
    expect(locationBuilt.assetCategory).toBe('location')
    expect(locationBuilt.title).toBe('living-room')
    expect(resolveWorkflowAssetUploadProjectId('')).toBe('personal')
  })

  it('rejects non-image or empty files before uploading', () => {
    const videoFile = new File([new Uint8Array([0, 0, 0, 1])], 'clip.mp4', { type: 'video/mp4' })
    expect(validateStage3DirectImageFile(videoFile)).toContain('请上传图片文件')
    expect(() =>
      buildStage3AssetUploadFormData({
        file: videoFile,
        assetName: '山药棒道具',
        assetKind: 'prop',
        projectId: 'proj-yam-001',
      }),
    ).toThrow(/请上传图片文件/)

    const emptyFile = new File([], 'empty.png', { type: 'image/png' })
    expect(validateStage3DirectImageFile(emptyFile)).toContain('图片文件为空')
  })

  it('posts multipart upload to /api/frameos/materials and returns created materialId', async () => {
    const file = new File([new Uint8Array([1, 2, 3, 4])], 'prop.jpg', { type: 'image/jpeg' })
    let capturedUrl = ''
    let capturedInit: RequestInit | undefined
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      capturedUrl = url
      capturedInit = init
      return new Response(
        JSON.stringify({
          success: true,
          material: { id: 'mat-proj-99', title: '山药棒礼盒' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const result = await uploadStage3AssetImageToProject({
      file,
      assetName: '山药棒礼盒',
      assetKind: 'prop',
      projectId: 'proj-yam-001',
      fetcher,
    })

    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(capturedUrl).toBe('/api/frameos/materials')
    expect(capturedInit?.method).toBe('POST')
    const sentBody = capturedInit?.body as FormData
    expect(sentBody.get('projectId')).toBe('proj-yam-001')
    expect(sentBody.get('assetCategory')).toBe('prop')
    expect(sentBody.get('title')).toBe('山药棒礼盒')
    expect(result).toEqual({
      materialId: 'mat-proj-99',
      title: '山药棒礼盒',
      projectId: 'proj-yam-001',
      assetCategory: 'prop',
    })
  })
})

describe('Stage3AssetsLookbookView 1-step direct image upload UI', () => {
  it('renders 1-step direct upload buttons and hidden file input on character, location, and prop cards', () => {
    const artifact: AssetsArtifact = {
      styleBible: '写实短剧',
      colorPalette: '暖灰',
      lightingDirection: '柔光',
      items: [
        makeAsset({ id: 'char-1', kind: 'character', name: '林知夏', status: 'pending' }),
        makeAsset({
          id: 'loc-1',
          kind: 'location',
          name: '豪门客厅',
          aspectRatio: '16:9',
          status: 'ready',
          imageUrl: 'toolbox-image/living.png',
          storageKey: 'toolbox-image/living.png',
        }),
        makeAsset({ id: 'prop-1', kind: 'prop', name: '山药棒', aspectRatio: '1:1', status: 'pending' }),
      ],
      readyCount: 1,
      totalCount: 3,
      pendingCount: 2,
      failedCount: 0,
    }

    const html = renderToStaticMarkup(
      <Stage3AssetsLookbookView
        projectId="proj-yam-001"
        item={makeBatchItem()}
        artifact={artifact}
        hasUpstreamScript={true}
        isTrialView={false}
        stageState={{ status: 'waiting_review', skillSlug: 's3', skillVersion: 1 }}
        running={false}
        generatingAssets={false}
        saving={false}
        canManageSkills={false}
        onRunExtract={vi.fn(async () => {})}
        onGenerateAssets={vi.fn(async () => {})}
        onUploadAssetImage={vi.fn(async () => {})}
        onBindAssetMaterial={vi.fn(async () => {})}
        onSaveDraft={vi.fn(async () => {})}
        onApproveAndNext={vi.fn(async () => {})}
        onNotify={vi.fn()}
      />,
    )

    expect(html.match(/data-testid="wf-asset-upload-image"/g)?.length).toBe(3)
    expect(html).not.toContain('data-testid="wf-asset-upload-bar"')
    expect(html.match(/wf-asset-overlay-preview-btn/g)?.length).toBe(1)
    expect(html.match(/data-testid="wf-asset-direct-upload-input"/g)?.length).toBe(1)
    expect(html).toContain('上传图片')
    expect(html).toContain('资产库')
    expect(html).not.toContain('改词重画')
    expect(html).toContain('拖拽或直接上传图片')

    const trialHtml = renderToStaticMarkup(
      <Stage3AssetsLookbookView
        projectId="proj-yam-001"
        item={makeBatchItem()}
        artifact={artifact}
        hasUpstreamScript={true}
        isTrialView={true}
        stageState={{ status: 'waiting_review', skillSlug: 's3', skillVersion: 1 }}
        running={false}
        generatingAssets={false}
        saving={false}
        canManageSkills={false}
        onRunExtract={vi.fn(async () => {})}
        onGenerateAssets={vi.fn(async () => {})}
        onUploadAssetImage={vi.fn(async () => {})}
        onBindAssetMaterial={vi.fn(async () => {})}
        onSaveDraft={vi.fn(async () => {})}
        onApproveAndNext={vi.fn(async () => {})}
        onNotify={vi.fn()}
      />,
    )
    expect(trialHtml).not.toContain('data-testid="wf-asset-upload-image"')
    expect(trialHtml).not.toContain('data-testid="wf-asset-direct-upload-input"')
  })

  it('wires BatchWorkflowClient handleUploadAssetImage to workflow projectId and S3 bind endpoint', () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), 'src/components/batch-workflow/BatchWorkflowClient.tsx'),
      'utf8',
    )
    expect(source).toContain('const handleUploadAssetImage = useCallback')
    expect(source).toContain('const targetProjectId = activeRun.projectId || projectId')
    expect(source).toContain('uploadStage3AssetImageToProject')
    expect(source).toContain('onUploadAssetImage={handleUploadAssetImage}')
    expect(source).toContain('存入当前项目资产库')
  })
})
