import React from 'react'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildStage2ProductReplacementInstruction } from '@/lib/batch-workflow/executor'
import { Stage2ScriptRewriteView } from '@/components/batch-workflow/stages/Stage2ScriptRewriteView'
import type { BatchItemDTO, OriginalScriptArtifact } from '@/lib/batch-workflow/types'

function makeOriginalScript(): OriginalScriptArtifact {
  return {
    sourceMode: 'pasted_script',
    title: '爆款原片',
    summary: '家庭冲突带货短剧',
    genre: '带货短剧',
    estimatedDurationSec: 45,
    hookAnalysis: '前 3 秒强冲突',
    characters: [{ name: '林知夏', role: '女主', traits: '果敢干练' }],
    locations: [{ name: '客厅', description: '现代家居客厅' }],
    props: [{ name: '旧商品', description: '原剧本中的商品道具' }],
    beats: [
      {
        beatIndex: 1,
        timecode: '00:00-00:15',
        sceneHeading: '客厅冲突',
        visualAction: '主角展示商品',
        dialogue: '你先试试这个！',
      },
    ],
    fullScriptText: '客厅冲突：主角展示商品。',
  }
}

function makeBatchItem(): BatchItemDTO {
  return {
    id: 'item-s2-1',
    batchRunId: 'run-s2-1',
    index: 0,
    title: '山药棒',
    inputPayload: {
      sourceType: 'pasted_script',
      skipVideoAnalysis: true,
      pastedScript: '原剧本正文',
    },
    currentStage: 'script_rewrite',
    status: 'waiting_review',
    stageStates: {
      script_analysis: { status: 'approved', skillSlug: 's1', skillVersion: 1 },
      script_rewrite: { status: 'pending', skillSlug: 's2', skillVersion: 1 },
      asset_extraction: { status: 'pending', skillSlug: 's3', skillVersion: 1 },
      storyboard: { status: 'pending', skillSlug: 's4', skillVersion: 1 },
      video_gen: { status: 'pending', skillSlug: 's5', skillVersion: 1 },
    },
    stageOutputs: {
      script_analysis: makeOriginalScript(),
    },
    revision: 1,
    createdAt: '2026-12-02T14:00:00.000Z',
    updatedAt: '2026-12-02T14:00:00.000Z',
  } as unknown as BatchItemDTO
}

describe('buildStage2ProductReplacementInstruction', () => {
  it('builds a dedicated e-commerce replacement prompt when replaceProduct is true with productName', () => {
    const res = buildStage2ProductReplacementInstruction({
      stageParams: {
        replaceProduct: true,
        productBrief: {
          productName: '高钙铁棍山药棒',
          sellingPoints: ['0蔗糖', '独立小包装'],
        },
      },
      inputPayload: {},
    })

    expect(res.replaceProduct).toBe(true)
    expect(res.targetProductName).toBe('高钙铁棍山药棒')
    expect(res.productBrief?.productName).toBe('高钙铁棍山药棒')
    expect(res.promptBlock).toContain('带货商品替换要求')
    expect(res.promptBlock).toContain('高钙铁棍山药棒')
    expect(res.promptBlock).toContain('严禁在改编后的任何场次')
    expect(res.promptBlock).toContain('0蔗糖、独立小包装')
  })

  it('disables product replacement completely when replaceProduct is explicitly false', () => {
    const res = buildStage2ProductReplacementInstruction({
      stageParams: {
        replaceProduct: false,
        productBrief: { productName: '旧商品' },
      },
      inputPayload: {
        productName: '历史商品',
      },
    })

    expect(res.replaceProduct).toBe(false)
    expect(res.targetProductName).toBeNull()
    expect(res.productBrief).toBeUndefined()
    expect(res.promptBlock).toBe('')
  })

  it('preserves legacy inputPayload.productName behavior when replaceProduct is omitted', () => {
    const res = buildStage2ProductReplacementInstruction({
      stageParams: {},
      inputPayload: {
        productName: '蓝铜肽精华',
      },
    })

    expect(res.replaceProduct).toBe(false)
    expect(res.targetProductName).toBe('蓝铜肽精华')
    expect(res.promptBlock).toContain('带货/商品植入信息')
    expect(res.promptBlock).toContain('蓝铜肽精华')
  })
})

describe('Stage2ScriptRewriteView product replacement UI', () => {
  it('renders 不替换 / 替换商品 pills and reveals product input when replaceProduct is active', () => {
    const baseProps = {
      item: makeBatchItem(),
      originalArtifact: makeOriginalScript(),
      artifact: null,
      isTrialView: false,
      stageState: { status: 'pending' as const, skillSlug: 's2', skillVersion: 1 },
      running: false,
      saving: false,
      canManageSkills: false,
      onRunStage: vi.fn(async () => {}),
      onSaveDraft: vi.fn(async () => {}),
      onApproveAndNext: vi.fn(async () => {}),
      onJumpToStage1: vi.fn(),
      onNotify: vi.fn(),
    }

    const dramaHtml = renderToStaticMarkup(
      <Stage2ScriptRewriteView
        {...baseProps}
        stageParams={{ isCommerceVideo: false }}
      />,
    )
    expect(dramaHtml).toContain('data-testid="wf-s2-commerce-no"')
    expect(dramaHtml).toContain('data-testid="wf-s2-commerce-yes"')
    expect(dramaHtml).not.toContain('data-testid="wf-s2-commerce-panel"')

    const offHtml = renderToStaticMarkup(
      <Stage2ScriptRewriteView
        {...baseProps}
        stageParams={{ isCommerceVideo: true, replaceProduct: false }}
      />,
    )
    expect(offHtml).toContain('data-testid="wf-s2-commerce-panel"')
    expect(offHtml).toContain('data-testid="wf-s2-replace-product-no"')
    expect(offHtml).toContain('data-testid="wf-s2-replace-product-yes"')
    expect(offHtml).toContain('替换为新商品')
    expect(offHtml).not.toContain('data-testid="wf-s2-replace-product-input"')

    const onHtml = renderToStaticMarkup(
      <Stage2ScriptRewriteView
        {...baseProps}
        stageParams={{
          isCommerceVideo: true,
          replaceProduct: true,
          productBrief: { productName: '深海鱼油软胶囊' },
        }}
      />,
    )
    expect(onHtml).toContain('data-testid="wf-s2-replace-product-input"')
    expect(onHtml).toContain('value="深海鱼油软胶囊"')
  })

  it('wires BatchWorkflowClient S2 params getter and product replacement persistence', () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), 'src/components/batch-workflow/BatchWorkflowClient.tsx'),
      'utf8',
    )
    expect(source).toContain('registerS2ParamsGetter')
    expect(source).toContain('onRegisterGetParams={registerS2ParamsGetter}')
    expect(source).toContain('patchS2.replaceProduct')
  })
})
