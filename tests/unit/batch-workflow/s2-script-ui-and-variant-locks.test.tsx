// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  formatOriginalScriptSegments,
  formatRewrittenScriptSegments,
  parseSegmentedRewrittenScript,
  type AssetsArtifact,
  type BatchItemDTO,
  type BatchStageState,
  type OriginalScriptArtifact,
  type RewrittenScriptArtifact,
} from '@/lib/batch-workflow/types'
import { composeStage3AssetImagePrompt } from '@/lib/batch-workflow/executor'
import { Stage2ScriptRewriteView } from '@/components/batch-workflow/stages/Stage2ScriptRewriteView'
import { Stage3AssetsLookbookView } from '@/components/batch-workflow/stages/Stage3AssetsLookbookView'

vi.mock('@/components/ui/icons', () => ({ AppIcon: () => null }))
vi.mock('@/components/frameos/materials/MaterialPickerDialog', () => ({ MaterialPickerDialog: () => null }))
vi.mock('@/components/frameos/ViewportDialogLayer', () => ({
  ViewportDialogLayer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))
vi.mock('@/lib/ui/feedback', () => ({ confirmAction: vi.fn(async () => true) }))

const sampleOriginal: OriginalScriptArtifact = {
  sourceMode: 'video_analysis',
  title: '棉垛风波',
  summary: '滞销棉垛风波',
  estimatedDurationSec: 20,
  hookAnalysis: '退单引发危机',
  characters: [],
  locations: [],
  props: [],
  beats: [
    {
      beatIndex: 1,
      timecode: '00:00-00:10',
      sceneHeading: '镇口棉麻代收点门前',
      visualAction: '葛验级靠着卷帘门，田老栓和赵大奎围在身前；近景：葛验级皱着眉摆手。',
      dialogue: '葛验级：“外国人给咱单子退了，没人收。”\n田老栓：“那这一堆堆可咋办？”',
    },
    {
      beatIndex: 2,
      timecode: '00:10-00:20',
      sceneHeading: '河坝边棉垛旁',
      visualAction: '孙有福坐在棉包上叹气，田老栓蹲在一旁。',
      dialogue: '孙有福：“干耗着不是事儿。”',
    },
  ],
  fullScriptText: '',
}

const sampleRewritten: RewrittenScriptArtifact = {
  title: '籽棉风波',
  styleTag: '实拍带货短剧',
  rewriteSummary: '全片人物场景统一换皮',
  changeHighlights: ['人物统一换皮', '实拍景别动作链'],
  hookLine3s: '外贸单子退了，没人收货。',
  estimatedDurationSec: 20,
  conflictArc: {
    hook: '退单危机',
    escalation: '无人收货',
    twistOrReveal: '顾承业拍板收棉',
    climaxOrDemo: '车间直播卖棉袜',
    ctaOrEnding: '乡亲共吃庆功饭',
  },
  characters: [{ name: '贺守成', role: '代收员', persona: '急躁推脱', voiceTone: '干涩中年男音' }],
  scenes: [
    {
      sceneIndex: 1,
      sourceBeatId: '1',
      location: '村东收粮棚门口',
      beat: '退单开场',
      visualAction: '村东收粮棚门口，铁皮棚门半拉着，贺守成靠着门框；近景：贺守成皱着眉头摆手。',
      dialogue: '贺守成：“外贸单子退了，没人收货。”\n鲁长根：“这一垛一垛可咋整？”',
      durationSec: 10,
    },
    {
      sceneIndex: 2,
      sourceBeatId: '2',
      location: '村北河坝边棉堆旁',
      beat: '发愁压篷布',
      visualAction: '村北河坝边棉堆旁，冯有粮坐在籽棉袋上叹气。',
      dialogue: '冯有粮：“这么拖着不是个法。”',
      durationSec: 10,
    },
  ],
  fullScriptText: '',
}

const baseStageState: BatchStageState = { status: 'waiting_review', skillSlug: 'rw-commerce-twist-hook' }

const baseItem: BatchItemDTO = {
  id: 'item-s2-script',
  batchRunId: 'run-1',
  index: 0,
  title: '籽棉风波',
  currentStage: 'script_rewrite',
  status: 'waiting_review',
  inputPayload: { sourceType: 'video', sourceVideoFileName: 'demo.mp4' },
  stageStates: {
    script_analysis: { status: 'approved', skillSlug: 'sa-commerce-viral-deconstruct' },
    script_rewrite: baseStageState,
    asset_extraction: { status: 'waiting_review', skillSlug: 'ae-commerce-product-cast' },
    storyboard: { status: 'pending', skillSlug: 'sb-seedance-fast-commerce' },
    video_gen: { status: 'pending', skillSlug: 'vg-seedance-25-default' },
  },
  stageOutputs: {
    script_analysis: sampleOriginal,
    script_rewrite: sampleRewritten,
  },
  errorMessage: null,
  hasPendingAsyncTasks: false,
  createdAt: '2026-12-04T00:00:00.000Z',
  updatedAt: '2026-12-04T00:00:00.000Z',
}

describe('S2 segmented screenplay formatter, parser & side-by-side script editor', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.clearAllMocks()
  })

  it('formats original & rewritten scripts into standard segmented screenplay text and round-trips user edits', () => {
    const origText = formatOriginalScriptSegments(sampleOriginal)
    expect(origText).toContain('### **第1段 [00:00-00:10]**')
    expect(origText).toContain('【场景】：镇口棉麻代收点门前，葛验级靠着卷帘门')
    expect(origText).toContain('【台词】：葛验级：“外国人给咱单子退了，没人收。”')
    expect(origText).toContain('### **第2段 [00:10-00:20]**')

    const rewrittenText = formatRewrittenScriptSegments(sampleRewritten, sampleOriginal.beats)
    expect(rewrittenText).toContain('### **第1段 [00:00-00:10]**')
    expect(rewrittenText).toContain('【场景】：村东收粮棚门口，铁皮棚门半拉着')
    expect(rewrittenText).toContain('【台词】：贺守成：“外贸单子退了，没人收货。”')

    const editedText = rewrittenText
      .replace('外贸单子退了，没人收货。', '外贸订单全退了，没地方收货。')
      .replace('[00:10-00:20]', '[00:10-00:22]')
    const parsedScenes = parseSegmentedRewrittenScript(editedText, sampleRewritten.scenes)
    expect(parsedScenes).toHaveLength(2)
    expect(parsedScenes[0].sourceBeatId).toBe('1')
    expect(parsedScenes[0].location).toBe('村东收粮棚门口')
    expect(parsedScenes[0].dialogue).toContain('外贸订单全退了，没地方收货。')
    expect(parsedScenes[1].durationSec).toBe(12)
  })

  it('defaults Stage2ScriptRewriteView to side-by-side screenplay view and persists direct script edits', async () => {
    const onSaveDraft = vi.fn(async () => {})
    await act(async () => {
      root.render(
        <Stage2ScriptRewriteView
          item={baseItem}
          originalArtifact={sampleOriginal}
          artifact={sampleRewritten}
          isTrialView={false}
          stageState={baseStageState}
          running={false}
          saving={false}
          canManageSkills={false}
          onRunStage={vi.fn(async () => {})}
          onSaveDraft={onSaveDraft}
          onApproveAndNext={vi.fn(async () => {})}
          onJumpToStage1={vi.fn()}
        />,
      )
    })

    const origBox = host.querySelector('[data-testid="wf-s2-original-script"]')
    const editor = host.querySelector<HTMLTextAreaElement>('[data-testid="wf-s2-script-editor"]')
    expect(origBox).not.toBeNull()
    expect(editor).not.toBeNull()
    expect(origBox?.textContent).toContain('### **第1段 [00:00-00:10]**')
    expect(editor?.value).toContain('【台词】：贺守成：“外贸单子退了，没人收货。”')

    const nextScript = editor!.value.replace('这一垛一垛可咋整？', '这一堆堆籽棉咋办才好？')
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(editor, nextScript)
      editor!.dispatchEvent(new Event('input', { bubbles: true }))
    })

    const saveBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('保存修改'))
    expect(saveBtn).toBeTruthy()
    await act(async () => {
      saveBtn!.click()
    })

    expect(onSaveDraft).toHaveBeenCalledTimes(1)
    const saved = (onSaveDraft.mock.calls[0] as unknown as [RewrittenScriptArtifact])[0]
    expect(saved.fullScriptText).toContain('这一堆堆籽棉咋办才好？')
    expect(saved.scenes[0].dialogue).toContain('这一堆堆籽棉咋办才好？')
  })
})

describe('S3 base-before-variant image-to-image locks across character, prop, and location', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.clearAllMocks()
  })

  it('prepends kind-specific reference consistency anchors for character, prop, and location variants', () => {
    const style = { styleBible: '实拍', colorPalette: '自然', lightingDirection: '柔光' }

    const propPrompt = composeStage3AssetImagePrompt({
      asset: {
        kind: 'prop',
        name: '籽棉袋-裂口漏棉',
        description: '编织袋撕裂漏出籽棉',
        imagePrompt: '编织袋口撕裂敞开露出蓬松白色籽棉，纯白背景商业静物。',
        sourceAssetId: 'prop_1',
      },
      artifact: style,
      hasReferenceImage: true,
    })
    expect(propPrompt).toContain('基于参考图中同一物品的造型轮廓、比例、材质与表面纹理严格保持同一物件')

    const locPrompt = composeStage3AssetImagePrompt({
      asset: {
        kind: 'location',
        name: '洗车店门口-暴雨夜',
        description: '暴雨夜湿滑地面与暖灯外溢',
        imagePrompt: '暴雨夜晚湿滑水泥地，店内暖光外溢，纯空镜无人物。',
        sourceAssetId: 'loc_1',
      },
      artifact: style,
      hasReferenceImage: true,
    })
    expect(locPrompt).toContain('基于参考图中同一空间的建筑结构、门窗方位、固定陈设与空间比例严格保持同一场景')
  })

  it('blocks generating prop and location variants in Stage3AssetsLookbookView until their base asset is ready', async () => {
    const s3Artifact: AssetsArtifact = {
      styleBible: '实拍短剧质感',
      colorPalette: '自然写实',
      lightingDirection: '自然侧逆光',
      totalCount: 4,
      readyCount: 0,
      pendingCount: 4,
      failedCount: 0,
      items: [
        {
          id: 'loc_1',
          kind: 'location',
          name: '洗车店门口-白天',
          aliases: [],
          roleOrUsage: '核心场景 · 白天常态',
          description: '白天洗车店门前水泥地',
          imagePrompt: '洗车店门口白天纯空镜',
          aspectRatio: '16:9',
          status: 'pending',
          versions: [],
          selectedVersionIndex: -1,
        },
        {
          id: 'loc_2',
          kind: 'location',
          name: '洗车店门口-暴雨夜',
          aliases: [],
          roleOrUsage: '核心场景 · 暴雨夜变体',
          sourceAssetId: 'loc_1',
          description: '暴雨夜洗车店门前',
          imagePrompt: '洗车店门口暴雨夜纯空镜',
          aspectRatio: '16:9',
          status: 'pending',
          versions: [],
          selectedVersionIndex: -1,
        },
        {
          id: 'prop_1',
          kind: 'prop',
          name: '籽棉袋-封口完整',
          aliases: [],
          roleOrUsage: '关键物品 · 完好主体',
          description: '鼓胀封口的编织籽棉袋',
          imagePrompt: '鼓胀编织籽棉袋静物',
          aspectRatio: '1:1',
          status: 'pending',
          versions: [],
          selectedVersionIndex: -1,
        },
        {
          id: 'prop_2',
          kind: 'prop',
          name: '籽棉袋-裂口漏棉',
          aliases: [],
          roleOrUsage: '关键物品 · 摔裂变体',
          sourceAssetId: 'prop_1',
          description: '裂口漏出棉絮的编织袋',
          imagePrompt: '裂口漏棉编织袋静物',
          aspectRatio: '1:1',
          status: 'pending',
          versions: [],
          selectedVersionIndex: -1,
        },
      ],
    }

    await act(async () => {
      root.render(
        <Stage3AssetsLookbookView
          item={baseItem}
          artifact={s3Artifact}
          hasUpstreamScript
          isTrialView={false}
          stageState={baseItem.stageStates.asset_extraction}
          running={false}
          generatingAssets={false}
          saving={false}
          canManageSkills={false}
          onRunExtract={vi.fn(async () => {})}
          onGenerateAssets={vi.fn(async () => {})}
          onBindAssetMaterial={vi.fn(async () => {})}
          onSaveDraft={vi.fn(async () => {})}
          onApproveAndNext={vi.fn(async () => {})}
          onNotify={vi.fn()}
        />,
      )
    })

    expect(host.textContent).toContain('需先生成主体图「洗车店门口-白天」，再图生图锁空间')
    expect(host.textContent).toContain('需先生成主体图「籽棉袋-封口完整」，再图生图锁造型')

    const blockedBtns = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).filter((b) =>
      b.textContent?.includes('需先出主图'),
    )
    expect(blockedBtns).toHaveLength(2)
    expect(blockedBtns.every((b) => b.disabled)).toBe(true)
  })
})
