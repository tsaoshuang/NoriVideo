// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Stage3AssetsLookbookView } from '@/components/batch-workflow/stages/Stage3AssetsLookbookView'
import { Stage4StoryboardView } from '@/components/batch-workflow/stages/Stage4StoryboardView'
import {
  DEFAULT_WORKFLOW_MODEL_CONFIG,
  type AssetsArtifact,
  type BatchItemDTO,
  type BatchStageState,
  type StoryboardArtifact,
  type WorkflowAssetItem,
} from '@/lib/batch-workflow/types'

vi.mock('@/components/ui/icons', () => ({ AppIcon: () => null, Maximize2: () => null }))
vi.mock('@/components/frameos/materials/MaterialPickerDialog', () => ({ MaterialPickerDialog: () => null }))
vi.mock('@/components/ui/ImagePreviewModal', () => ({ default: () => null }))
vi.mock('@/lib/ui/feedback', () => ({ confirmAction: vi.fn(async () => true) }))
vi.mock('@/components/ui/viewport-popover', () => ({
  ViewportPopover: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

import { confirmAction } from '@/lib/ui/feedback'

const confirmActionMock = vi.mocked(confirmAction)

const waitingStageState: BatchStageState = {
  status: 'waiting_review',
  skillSlug: 'default-skill',
  skillVersion: 1,
}

function makeItem(id = 'item-1'): BatchItemDTO {
  return {
    id,
    batchRunId: 'run-1',
    revision: 1,
    index: 0,
    title: '测试条目',
    inputPayload: { sourceType: 'pasted_script', pastedScript: '剧本正文' },
    currentStage: 'asset_extraction',
    status: 'waiting_review',
    stageStates: {
      script_analysis: waitingStageState,
      script_rewrite: waitingStageState,
      asset_extraction: waitingStageState,
      storyboard: waitingStageState,
      video_gen: { status: 'pending', skillSlug: 's5', skillVersion: 1 },
    },
    stageOutputs: {},
    errorMessage: null,
    hasPendingAsyncTasks: false,
    createdAt: '2026-12-05T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z',
  }
}

function makeAsset(overrides: Partial<WorkflowAssetItem> & Pick<WorkflowAssetItem, 'id' | 'kind' | 'name'>): WorkflowAssetItem {
  return {
    aliases: [],
    roleOrUsage: '主角',
    description: `${overrides.name} 描述`,
    imagePrompt: `${overrides.name} 提示词`,
    aspectRatio: overrides.kind === 'character' ? '3:4' : overrides.kind === 'location' ? '16:9' : '1:1',
    status: 'pending',
    materialId: null,
    imageUrl: null,
    storageKey: null,
    toolboxAssetId: null,
    taskId: null,
    errorMessage: null,
    versions: [],
    selectedVersionIndex: -1,
    ...overrides,
  }
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function setSelectValue(el: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
  setter.call(el, value)
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('S3 Asset & S4 Storyboard full CRUD + Insert-Between-Shots', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    confirmActionMock.mockReset()
    confirmActionMock.mockResolvedValue(true)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    document.body.innerHTML = ''
    vi.clearAllMocks()
  })

  describe('Stage 3 Assets CRUD', () => {
    it('supports manual add from empty state (without upstream script) and initializes clean AssetsArtifact', async () => {
      const onSaveDraft = vi.fn<(edited: AssetsArtifact) => Promise<void>>(async () => {})
      const onNotify = vi.fn()

      await act(async () => {
        root.render(
          <Stage3AssetsLookbookView
            projectId="proj-1"
            item={makeItem('s3-empty')}
            artifact={null}
            hasUpstreamScript={false}
            isTrialView={false}
            stageState={{ status: 'pending', skillSlug: 's3', skillVersion: 1 }}
            running={false}
            generatingAssets={false}
            saving={false}
            canManageSkills={false}
            onRunExtract={vi.fn(async () => {})}
            onGenerateAssets={vi.fn(async () => {})}
            onBindAssetMaterial={vi.fn(async () => {})}
            onSaveDraft={onSaveDraft}
            onApproveAndNext={vi.fn(async () => {})}
            onNotify={onNotify}
          />,
        )
      })

      const emptyAddBtn = container.querySelector<HTMLButtonElement>('[data-testid="wf-s3-empty-manual-add"]')
      expect(emptyAddBtn).not.toBeNull()
      expect(emptyAddBtn?.textContent).toContain('手动添加资产')
      expect(emptyAddBtn?.disabled).toBe(false)

      await act(async () => {
        emptyAddBtn!.click()
      })

      const modal = document.body.querySelector<HTMLElement>('[data-testid="wf-s3-add-modal"]')
      expect(modal).not.toBeNull()

      // Switch kind to location -> aspectRatio automatically switches to 16:9
      const locPill = modal!.querySelector<HTMLButtonElement>('[data-testid="wf-add-asset-kind-location"]')!
      await act(async () => {
        locPill.click()
      })
      const ratio16x9 = modal!.querySelector<HTMLButtonElement>('[data-testid="wf-add-asset-ratio-16:9"]')!
      expect(ratio16x9.className).toContain('is-active')

      const nameInput = modal!.querySelector<HTMLInputElement>('input[aria-label="新增资产名称"]')!
      const roleInput = modal!.querySelector<HTMLInputElement>('input[aria-label="新增资产定位"]')!
      const aliasInput = modal!.querySelector<HTMLInputElement>('input[aria-label="新增资产别名"]')!
      const descInput = modal!.querySelector<HTMLTextAreaElement>('textarea[aria-label="新增资产设定描述"]')!
      const promptInput = modal!.querySelector<HTMLTextAreaElement>('textarea[aria-label="新增资产生图提示词"]')!

      await act(async () => {
        setInputValue(nameInput, '雨夜天台')
        setInputValue(roleInput, '主冲突场景')
        setInputValue(aliasInput, '天台, 顶楼')
        setInputValue(descInput, '暴雨夜湿滑水泥天台，远处霓虹')
        setInputValue(promptInput, '写实电影空镜，暴雨夜高楼天台')
      })

      const submitBtn = Array.from(modal!.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        b.textContent?.includes('添加到资产清单'),
      )!
      await act(async () => {
        submitBtn.click()
      })

      expect(onSaveDraft).toHaveBeenCalledOnce()
      const saved = onSaveDraft.mock.calls[0][0] as AssetsArtifact
      expect(saved.styleBible.length).toBeGreaterThan(0)
      expect(saved.colorPalette.length).toBeGreaterThan(0)
      expect(saved.lightingDirection.length).toBeGreaterThan(0)
      expect(saved.totalCount).toBe(1)
      expect(saved.items).toHaveLength(1)
      expect(saved.items[0]).toMatchObject({
        kind: 'location',
        name: '雨夜天台',
        aliases: ['天台', '顶楼'],
        roleOrUsage: '主冲突场景',
        aspectRatio: '16:9',
        description: '暴雨夜湿滑水泥天台，远处霓虹',
        imagePrompt: '写实电影空镜，暴雨夜高楼天台',
      })
      // Modal closed and card is visible
      expect(document.body.querySelector('[data-testid="wf-s3-add-modal"]')).toBeNull()
      expect(container.textContent).toContain('雨夜天台')
      expect(container.textContent).toContain('天台、顶楼')
    })

    it('supports top toolbar add with space-separated aliases, custom aspectRatio, and optional image upload', async () => {
      const existing: AssetsArtifact = {
        styleBible: '写实短剧',
        colorPalette: '暖灰',
        lightingDirection: '柔光',
        items: [makeAsset({ id: 'char-1', kind: 'character', name: '林小满' })],
        readyCount: 0,
        totalCount: 1,
        pendingCount: 1,
        failedCount: 0,
      }
      const onSaveDraft = vi.fn<(edited: AssetsArtifact) => Promise<void>>(async () => {})
      const onUploadAssetImage = vi.fn<(asset: WorkflowAssetItem, file: File) => Promise<void>>(async () => {})

      await act(async () => {
        root.render(
          <Stage3AssetsLookbookView
            projectId="proj-1"
            item={makeItem('s3-toolbar')}
            artifact={existing}
            hasUpstreamScript
            isTrialView={false}
            stageState={waitingStageState}
            running={false}
            generatingAssets={false}
            saving={false}
            canManageSkills={false}
            onRunExtract={vi.fn(async () => {})}
            onGenerateAssets={vi.fn(async () => {})}
            onUploadAssetImage={onUploadAssetImage}
            onBindAssetMaterial={vi.fn(async () => {})}
            onSaveDraft={onSaveDraft}
            onApproveAndNext={vi.fn(async () => {})}
            onNotify={vi.fn()}
          />,
        )
      })

      const toolbarAddBtn = container.querySelector<HTMLButtonElement>('[data-testid="wf-s3-toolbar-add-asset"]')!
      expect(toolbarAddBtn).not.toBeNull()
      expect(toolbarAddBtn.textContent).toContain('新增资产')

      await act(async () => {
        toolbarAddBtn.click()
      })

      const modal = document.body.querySelector<HTMLElement>('[data-testid="wf-s3-add-modal"]')!
      await act(async () => {
        modal.querySelector<HTMLButtonElement>('[data-testid="wf-add-asset-kind-prop"]')!.click()
        modal.querySelector<HTMLButtonElement>('[data-testid="wf-add-asset-ratio-4:3"]')!.click()
      })

      const nameInput = modal.querySelector<HTMLInputElement>('input[aria-label="新增资产名称"]')!
      const aliasInput = modal.querySelector<HTMLInputElement>('input[aria-label="新增资产别名"]')!
      const fileInput = modal.querySelector<HTMLInputElement>('[data-testid="wf-manual-asset-file-input"]')!
      const file = new File(['png-bytes'], 'jade-pendant.png', { type: 'image/png' })

      await act(async () => {
        setInputValue(nameInput, '翡翠吊坠')
        setInputValue(aliasInput, '吊坠 玉佩')
        Object.defineProperty(fileInput, 'files', { value: [file], configurable: true })
        fileInput.dispatchEvent(new Event('change', { bubbles: true }))
      })

      const submitBtn = Array.from(modal.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        b.textContent?.includes('创建并上传图片'),
      )!
      await act(async () => {
        submitBtn.click()
      })

      expect(onSaveDraft).toHaveBeenCalledOnce()
      const saved = onSaveDraft.mock.calls[0][0] as AssetsArtifact
      expect(saved.items).toHaveLength(2)
      const added = saved.items[1]
      expect(added.kind).toBe('prop')
      expect(added.name).toBe('翡翠吊坠')
      expect(added.aliases).toEqual(['吊坠', '玉佩'])
      expect(added.aspectRatio).toBe('4:3')
      expect(added.aspectRatioCustomized).toBe(true)
      expect(onUploadAssetImage).toHaveBeenCalledOnce()
      expect(onUploadAssetImage.mock.calls[0][0].id).toBe(added.id)
      expect(onUploadAssetImage.mock.calls[0][1]).toBe(file)
    })

    it('edits kind, name, aliases, roleOrUsage, aspectRatio, description, and imagePrompt inline with 保存修改', async () => {
      const artifact: AssetsArtifact = {
        styleBible: '写实短剧',
        colorPalette: '自然色',
        lightingDirection: '侧光',
        items: [makeAsset({ id: 'a1', kind: 'character', name: '旧角色', aliases: ['阿旧'], roleOrUsage: '配角' })],
        readyCount: 0,
        totalCount: 1,
        pendingCount: 1,
        failedCount: 0,
      }
      const onSaveDraft = vi.fn<(edited: AssetsArtifact) => Promise<void>>(async () => {})

      await act(async () => {
        root.render(
          <Stage3AssetsLookbookView
            projectId="proj-1"
            item={makeItem('s3-edit')}
            artifact={artifact}
            hasUpstreamScript
            isTrialView={false}
            stageState={waitingStageState}
            running={false}
            generatingAssets={false}
            saving={false}
            canManageSkills={false}
            onRunExtract={vi.fn(async () => {})}
            onGenerateAssets={vi.fn(async () => {})}
            onBindAssetMaterial={vi.fn(async () => {})}
            onSaveDraft={onSaveDraft}
            onApproveAndNext={vi.fn(async () => {})}
            onNotify={vi.fn()}
          />,
        )
      })

      // Card action button upgraded from 提示词 to 编辑
      const editBtn = container.querySelector<HTMLButtonElement>('[data-testid="wf-asset-edit-btn"]')!
      expect(editBtn.textContent).toContain('编辑')
      expect(editBtn.textContent).not.toContain('提示词')

      // Delete button is always discoverable without .wf-reveal
      const deleteBtn = container.querySelector<HTMLButtonElement>('[data-testid="wf-asset-delete-btn"]')!
      expect(deleteBtn).not.toBeNull()
      expect(deleteBtn.className).not.toContain('wf-reveal')
      expect(deleteBtn.textContent).toContain('删除')

      await act(async () => {
        editBtn.click()
      })

      const editor = container.querySelector<HTMLElement>('[data-testid="wf-asset-editor"]')!
      expect(editor).not.toBeNull()
      expect(editor.querySelector('[data-testid="wf-asset-editor-delete"]')?.textContent).toContain('删除资产')

      // Change kind from character -> prop (not aspectRatioCustomized -> auto-updates 3:4 -> 1:1)
      // Note: changing kind moves the card into the 物品 section while keeping expandedAssetId open!
      await act(async () => {
        editor.querySelector<HTMLButtonElement>('[data-testid="wf-asset-edit-kind-prop"]')!.click()
      })

      const movedEditor = container.querySelector<HTMLElement>('[data-testid="wf-asset-editor"]')!
      expect(movedEditor).not.toBeNull()
      expect(movedEditor.closest('section')?.getAttribute('aria-label')).toBe('物品')

      const nameInput = movedEditor.querySelector<HTMLInputElement>('input[aria-label="资产名称"]')!
      const roleInput = movedEditor.querySelector<HTMLInputElement>('input[aria-label="定位/用途"]')!
      const aliasInput = movedEditor.querySelector<HTMLInputElement>('input[aria-label="别名"]')!
      const descInput = movedEditor.querySelector<HTMLTextAreaElement>('textarea[aria-label="外观/设定"]')!
      const promptInput = movedEditor.querySelector<HTMLTextAreaElement>('textarea[aria-label="生图提示词"]')!

      await act(async () => {
        setInputValue(nameInput, '银色打火机')
        setInputValue(roleInput, '关键证物')
        setInputValue(aliasInput, '打火机, 银火机')
        setInputValue(descInput, '刻有缩写字母的旧银色金属打火机')
        setInputValue(promptInput, '特写静物摄影，旧银色金属打火机，纯白背景')
      })

      const saveInsideEditor = movedEditor.querySelector<HTMLButtonElement>('[data-testid="wf-asset-editor-save"]')!
      expect(saveInsideEditor.textContent).toContain('保存修改')
      await act(async () => {
        saveInsideEditor.click()
      })

      expect(onSaveDraft).toHaveBeenCalledOnce()
      const saved = onSaveDraft.mock.calls[0][0] as AssetsArtifact
      expect(saved.items[0]).toMatchObject({
        id: 'a1',
        kind: 'prop',
        name: '银色打火机',
        aliases: ['打火机', '银火机'],
        roleOrUsage: '关键证物',
        aspectRatio: '1:1',
        description: '刻有缩写字母的旧银色金属打火机',
        imagePrompt: '特写静物摄影，旧银色金属打火机，纯白背景',
      })
    })

    it('clears sourceAssetId and awaitingSourceAsset on child assets when deleting parent asset', async () => {
      const artifact: AssetsArtifact = {
        styleBible: '写实短剧',
        colorPalette: '自然色',
        lightingDirection: '柔光',
        items: [
          makeAsset({ id: 'char_base', kind: 'character', name: '林月-常态', status: 'ready' }),
          makeAsset({
            id: 'char_var',
            kind: 'character',
            name: '林月-雨夜湿衣',
            sourceAssetId: 'char_base',
            awaitingSourceAsset: true,
          }),
        ],
        readyCount: 1,
        totalCount: 2,
        pendingCount: 1,
        failedCount: 0,
      }
      const onSaveDraft = vi.fn<(edited: AssetsArtifact) => Promise<void>>(async () => {})

      await act(async () => {
        root.render(
          <Stage3AssetsLookbookView
            projectId="proj-1"
            item={makeItem('s3-delete-cascade')}
            artifact={artifact}
            hasUpstreamScript
            isTrialView={false}
            stageState={waitingStageState}
            running={false}
            generatingAssets={false}
            saving={false}
            canManageSkills={false}
            onRunExtract={vi.fn(async () => {})}
            onGenerateAssets={vi.fn(async () => {})}
            onBindAssetMaterial={vi.fn(async () => {})}
            onSaveDraft={onSaveDraft}
            onApproveAndNext={vi.fn(async () => {})}
            onNotify={vi.fn()}
          />,
        )
      })

      const deleteBtns = container.querySelectorAll<HTMLButtonElement>('[data-testid="wf-asset-delete-btn"]')
      expect(deleteBtns).toHaveLength(2)

      await act(async () => {
        deleteBtns[0].click()
      })

      expect(confirmActionMock).toHaveBeenCalledOnce()
      expect(onSaveDraft).toHaveBeenCalledOnce()
      const saved = onSaveDraft.mock.calls[0][0] as AssetsArtifact
      expect(saved.items).toHaveLength(1)
      expect(saved.items[0].id).toBe('char_var')
      expect(saved.items[0].sourceAssetId).toBeNull()
      expect(saved.items[0].awaitingSourceAsset).toBe(false)

      // Also delete remaining asset via inline editor "删除资产" danger button
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="wf-asset-edit-btn"]')!.click()
      })
      const editorDeleteBtn = container.querySelector<HTMLButtonElement>('[data-testid="wf-asset-editor-delete"]')!
      expect(editorDeleteBtn.textContent).toContain('删除资产')
      await act(async () => {
        editorDeleteBtn.click()
      })
      expect(onSaveDraft).toHaveBeenCalledTimes(2)
      expect((onSaveDraft.mock.calls[1][0] as AssetsArtifact).items).toHaveLength(0)
    })
  })

  describe('Stage 4 Storyboard CRUD & Insert-Between-Shots', () => {
    const s3Assets: AssetsArtifact = {
      styleBible: '写实短剧',
      colorPalette: '自然光',
      lightingDirection: '侧光',
      items: [
        makeAsset({ id: 'char_1', kind: 'character', name: '林小满', status: 'ready', materialId: 'm1' }),
        makeAsset({ id: 'loc_1', kind: 'location', name: '便利店门口', status: 'ready', materialId: 'm2' }),
      ],
      readyCount: 2,
      totalCount: 2,
      pendingCount: 0,
      failedCount: 0,
    }

    it('creates a manual StoryboardArtifact from empty state even without upstream script', async () => {
      const onSaveDraft = vi.fn<(edited: StoryboardArtifact) => Promise<void>>(async () => {})

      await act(async () => {
        root.render(
          <Stage4StoryboardView
            item={makeItem('s4-empty')}
            assetsArtifact={s3Assets}
            hasUpstreamScript={false}
            artifact={null}
            modelConfig={DEFAULT_WORKFLOW_MODEL_CONFIG}
            videoCapabilities={{ supportsFirstLastFrame: true, minDurationSec: 4, maxDurationSec: 15 }}
            isTrialView={false}
            stageState={{ status: 'pending', skillSlug: 's4', skillVersion: 1 }}
            running={false}
            saving={false}
            canManageSkills={false}
            onRunStage={vi.fn(async () => {})}
            onUpdateModelConfig={vi.fn(async () => {})}
            onSaveDraft={onSaveDraft}
            onApproveAndNext={vi.fn(async () => {})}
          />,
        )
      })

      const emptyCreateBtn = container.querySelector<HTMLButtonElement>('[data-testid="wf-s4-empty-manual-create"]')!
      expect(emptyCreateBtn).not.toBeNull()
      expect(emptyCreateBtn.textContent).toContain('手动新建分镜')
      expect(emptyCreateBtn.disabled).toBe(false)

      await act(async () => {
        emptyCreateBtn.click()
      })

      expect(container.querySelectorAll('[data-testid="wf-shot-card"]')).toHaveLength(1)
      expect(container.textContent).toContain('S01')
      const saveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        b.textContent?.includes('保存修改'),
      )!
      expect(saveBtn).toBeTruthy()

      await act(async () => {
        saveBtn.click()
      })

      expect(onSaveDraft).toHaveBeenCalledOnce()
      const saved = onSaveDraft.mock.calls[0][0] as StoryboardArtifact
      expect(saved.shots).toHaveLength(1)
      expect(saved.shots[0].shotIndex).toBe(1)
      expect(saved.totalDurationSec).toBe(saved.shots[0].durationSec)
    })

    it('supports end add, inserting between shot 1 and shot 2 with shotIndex renumbering (1, 2, 3), and inserting before shot 1', async () => {
      const initialStoryboard: StoryboardArtifact = {
        aspectRatio: '9:16',
        totalDurationSec: 12,
        pacingStyle: '快节奏',
        videoModelKey: 'nori::wan3.0',
        supportsFirstLastFrame: true,
        allowedDurationRange: { min: 4, max: 15 },
        shots: [
          {
            shotId: 'shot_first',
            shotIndex: 1,
            sceneIndex: 3,
            title: '第一镜原题',
            durationSec: 5,
            shotType: '中景',
            cameraMovement: '固定',
            visualDescription: '开场画面',
            videoPrompt: '@林小满 站在 @便利店门口。',
            referencedAssetIds: ['char_1', 'loc_1'],
            referencedAssetNames: ['林小满', '便利店门口'],
            inputMode: 'text',
            negativeConstraints: '无字幕',
          },
          {
            shotId: 'shot_second',
            shotIndex: 2,
            sceneIndex: 4,
            title: '第二镜原题',
            durationSec: 7,
            shotType: '特写',
            cameraMovement: '推镜',
            visualDescription: '特写反应',
            videoPrompt: '@林小满 抬头皱眉。',
            referencedAssetIds: ['char_1'],
            referencedAssetNames: ['林小满'],
            inputMode: 'text',
            negativeConstraints: '无字幕',
          },
        ],
      }
      const onSaveDraft = vi.fn<(edited: StoryboardArtifact) => Promise<void>>(async () => {})

      await act(async () => {
        root.render(
          <Stage4StoryboardView
            item={makeItem('s4-insert')}
            assetsArtifact={s3Assets}
            hasUpstreamScript
            artifact={initialStoryboard}
            modelConfig={DEFAULT_WORKFLOW_MODEL_CONFIG}
            videoCapabilities={{ supportsFirstLastFrame: true, minDurationSec: 4, maxDurationSec: 15 }}
            isTrialView={false}
            stageState={waitingStageState}
            running={false}
            saving={false}
            canManageSkills={false}
            onRunStage={vi.fn(async () => {})}
            onUpdateModelConfig={vi.fn(async () => {})}
            onSaveDraft={onSaveDraft}
            onApproveAndNext={vi.fn(async () => {})}
          />,
        )
      })

      // Two insert controls: position 0 (before shot 1) and position 1 (between shot 1 & shot 2)
      const insertBtns = container.querySelectorAll<HTMLButtonElement>('[data-testid="wf-shot-insert-between"]')
      expect(insertBtns).toHaveLength(2)
      expect(insertBtns[0].dataset.insertPosition).toBe('0')
      expect(insertBtns[1].dataset.insertPosition).toBe('1')

      // Click insert between shot 1 and shot 2
      await act(async () => {
        insertBtns[1].click()
      })

      const cards = container.querySelectorAll<HTMLElement>('[data-testid="wf-shot-card"]')
      expect(cards).toHaveLength(3)
      expect(cards[0].dataset.shotId).toBe('shot_first')
      expect(cards[2].dataset.shotId).toBe('shot_second')
      const insertedShotId = cards[1].dataset.shotId!
      expect(insertedShotId).toBeTruthy()
      expect(insertedShotId).not.toBe('shot_first')
      expect(insertedShotId).not.toBe('shot_second')
      // New shot is selected and renumbered S01, S02, S03
      expect(cards[1].className).toContain('is-selected')
      expect(cards[0].textContent).toContain('S01')
      expect(cards[1].textContent).toContain('S02')
      expect(cards[2].textContent).toContain('S03')

      // Toolbar Save button active -> save and inspect exact order & shotIndex
      const saveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        b.textContent?.includes('保存修改'),
      )!
      await act(async () => {
        saveBtn.click()
      })

      expect(onSaveDraft).toHaveBeenCalledOnce()
      const savedBetween = onSaveDraft.mock.calls[0][0] as StoryboardArtifact
      expect(savedBetween.shots.map((s) => s.shotIndex)).toEqual([1, 2, 3])
      expect(savedBetween.shots[0].shotId).toBe('shot_first')
      expect(savedBetween.shots[1].shotId).toBe(insertedShotId)
      expect(savedBetween.shots[1].sceneIndex).toBe(3)
      expect(savedBetween.shots[1].referencedAssetIds).toEqual(['char_1', 'loc_1'])
      expect(savedBetween.shots[2].shotId).toBe('shot_second')

      // Toolbar add appends at end
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="wf-s4-toolbar-add-shot"]')!.click()
      })
      expect(container.querySelectorAll('[data-testid="wf-shot-card"]')).toHaveLength(4)

      // Insert before first shot (position 0)
      await act(async () => {
        container.querySelectorAll<HTMLButtonElement>('[data-testid="wf-shot-insert-between"]')[0].click()
      })
      const afterPrepend = container.querySelectorAll<HTMLElement>('[data-testid="wf-shot-card"]')
      expect(afterPrepend).toHaveLength(5)
      expect(afterPrepend[1].dataset.shotId).toBe('shot_first')
      expect(afterPrepend[1].textContent).toContain('S02')
    })

    it('opens enlarged prompt modal in S4, edits prompt & reconciles @mentions, and saves', async () => {
      const storyboard: StoryboardArtifact = {
        aspectRatio: '9:16',
        totalDurationSec: 12,
        pacingStyle: '快节奏',
        videoModelKey: 'nori::wan3.0',
        supportsFirstLastFrame: true,
        allowedDurationRange: { min: 4, max: 15 },
        shots: [
          {
            shotId: 'shot_1',
            shotIndex: 1,
            sceneIndex: 1,
            title: '镜一',
            durationSec: 5,
            shotType: '中景',
            cameraMovement: '固定',
            visualDescription: '画面1',
            videoPrompt: '旧提示词1',
            referencedAssetIds: [],
            referencedAssetNames: [],
            inputMode: 'text',
            negativeConstraints: '',
          },
          {
            shotId: 'shot_2',
            shotIndex: 2,
            sceneIndex: 2,
            title: '镜二原题',
            durationSec: 7,
            shotType: '特写',
            cameraMovement: '推镜',
            visualDescription: '画面2',
            videoPrompt: '旧提示词2',
            referencedAssetIds: [],
            referencedAssetNames: [],
            inputMode: 'text',
            negativeConstraints: '',
          },
        ],
      }
      const onSaveDraft = vi.fn<(edited: StoryboardArtifact) => Promise<void>>(async () => {})

      await act(async () => {
        root.render(
          <Stage4StoryboardView
            item={makeItem('s4-modal')}
            assetsArtifact={s3Assets}
            hasUpstreamScript
            artifact={storyboard}
            modelConfig={DEFAULT_WORKFLOW_MODEL_CONFIG}
            videoCapabilities={{ supportsFirstLastFrame: true, minDurationSec: 4, maxDurationSec: 15 }}
            isTrialView={false}
            stageState={waitingStageState}
            running={false}
            saving={false}
            canManageSkills={false}
            onRunStage={vi.fn(async () => {})}
            onUpdateModelConfig={vi.fn(async () => {})}
            onSaveDraft={onSaveDraft}
            onApproveAndNext={vi.fn(async () => {})}
          />,
        )
      })

      const expandBtns = container.querySelectorAll<HTMLButtonElement>('[data-testid="wf-s4-expand-prompt-btn"]')
      expect(expandBtns).toHaveLength(2)

      await act(async () => {
        expandBtns[1].click()
      })

      const modal = document.body.querySelector<HTMLElement>('[data-testid="wf-s4-prompt-modal"]')!
      expect(modal).not.toBeNull()
      expect(modal.textContent).toContain('S02 · 镜二原题')

      const modalTitle = modal.querySelector<HTMLInputElement>('input[aria-label="弹窗镜头标题"]')!
      const modalPrompt = modal.querySelector<HTMLTextAreaElement>('textarea')!
      const modalDuration = modal.querySelector<HTMLSelectElement>('select[aria-label="弹窗镜头时长"]')!
      expect(modalPrompt.value).toBe('旧提示词2')

      await act(async () => {
        setInputValue(modalTitle, '镜二放大更新')
        setInputValue(modalPrompt, '@林小满 推开 @便利店门口 玻璃门。')
        setSelectValue(modalDuration, '10')
      })

      const modalSaveBtn = modal.querySelector<HTMLButtonElement>('[data-testid="wf-s4-prompt-modal-save"]')!
      await act(async () => {
        modalSaveBtn.click()
      })

      expect(onSaveDraft).toHaveBeenCalledOnce()
      const saved = onSaveDraft.mock.calls[0][0] as StoryboardArtifact
      expect(saved.shots[1]).toMatchObject({
        shotId: 'shot_2',
        title: '镜二放大更新',
        durationSec: 10,
        videoPrompt: '@林小满 推开 @便利店门口 玻璃门。',
        referencedAssetIds: ['char_1', 'loc_1'],
        referencedAssetNames: ['林小满', '便利店门口'],
      })
      expect(saved.totalDurationSec).toBe(15)
      expect(document.body.querySelector('[data-testid="wf-s4-prompt-modal"]')).toBeNull()
    })

    it('keeps delete button visible without .wf-reveal, allows deleting the last shot back to empty state, and renumbers after delete', async () => {
      const singleShotStoryboard: StoryboardArtifact = {
        aspectRatio: '9:16',
        totalDurationSec: 5,
        pacingStyle: '快节奏',
        videoModelKey: 'nori::wan3.0',
        supportsFirstLastFrame: true,
        allowedDurationRange: { min: 4, max: 15 },
        shots: [
          {
            shotId: 'only_shot',
            shotIndex: 1,
            sceneIndex: 1,
            title: '唯一镜头',
            durationSec: 5,
            shotType: '中景',
            cameraMovement: '固定',
            visualDescription: '画面',
            videoPrompt: '提示词',
            referencedAssetIds: [],
            referencedAssetNames: [],
            inputMode: 'text',
            negativeConstraints: '',
          },
        ],
      }
      const onSaveDraft = vi.fn<(edited: StoryboardArtifact) => Promise<void>>(async () => {})
      let registeredGetDraft: (() => StoryboardArtifact | null) | null | undefined

      await act(async () => {
        root.render(
          <Stage4StoryboardView
            item={makeItem('s4-delete')}
            assetsArtifact={s3Assets}
            hasUpstreamScript
            artifact={singleShotStoryboard}
            modelConfig={DEFAULT_WORKFLOW_MODEL_CONFIG}
            videoCapabilities={{ supportsFirstLastFrame: true, minDurationSec: 4, maxDurationSec: 15 }}
            isTrialView={false}
            stageState={waitingStageState}
            running={false}
            saving={false}
            canManageSkills={false}
            onRunStage={vi.fn(async () => {})}
            onUpdateModelConfig={vi.fn(async () => {})}
            onSaveDraft={onSaveDraft}
            onApproveAndNext={vi.fn(async () => {})}
            onRegisterGetDraft={(fn) => {
              registeredGetDraft = fn
            }}
          />,
        )
      })

      const singleDeleteBtn = container.querySelector<HTMLButtonElement>('[data-testid="wf-shot-delete-btn"]')!
      expect(singleDeleteBtn).not.toBeNull()
      expect(singleDeleteBtn.className).not.toContain('wf-reveal')
      expect(singleDeleteBtn.disabled).toBe(false)
      expect(singleDeleteBtn.title).toBe('删除镜头')

      await act(async () => {
        singleDeleteBtn.click()
      })
      expect(confirmActionMock).toHaveBeenCalledOnce()
      expect(confirmActionMock.mock.calls[0]?.[0]).toMatchObject({
        message: '删除最后一个镜头后将恢复为空白分镜状态，保存后生效。',
      })
      expect(container.querySelector('[data-testid="wf-s4-empty-manual-create"]')).not.toBeNull()
      expect(container.querySelector('[data-testid="wf-shot-card"]')).toBeNull()
      expect(registeredGetDraft?.()?.shots).toEqual([])
      confirmActionMock.mockClear()

      // Now render 3 shots and delete shot 2
      const threeShotStoryboard: StoryboardArtifact = {
        ...singleShotStoryboard,
        totalDurationSec: 18,
        shots: [
          { ...singleShotStoryboard.shots[0], shotId: 's1', shotIndex: 1, title: '镜1', durationSec: 5 },
          { ...singleShotStoryboard.shots[0], shotId: 's2', shotIndex: 2, title: '镜2', durationSec: 6 },
          { ...singleShotStoryboard.shots[0], shotId: 's3', shotIndex: 3, title: '镜3', durationSec: 7 },
        ],
      }

      await act(async () => {
        root.render(
          <Stage4StoryboardView
            item={makeItem('s4-delete-3')}
            assetsArtifact={s3Assets}
            hasUpstreamScript
            artifact={threeShotStoryboard}
            modelConfig={DEFAULT_WORKFLOW_MODEL_CONFIG}
            videoCapabilities={{ supportsFirstLastFrame: true, minDurationSec: 4, maxDurationSec: 15 }}
            isTrialView={false}
            stageState={waitingStageState}
            running={false}
            saving={false}
            canManageSkills={false}
            onRunStage={vi.fn(async () => {})}
            onUpdateModelConfig={vi.fn(async () => {})}
            onSaveDraft={onSaveDraft}
            onApproveAndNext={vi.fn(async () => {})}
          />,
        )
      })

      const deleteBtns = container.querySelectorAll<HTMLButtonElement>('[data-testid="wf-shot-delete-btn"]')
      expect(deleteBtns).toHaveLength(3)
      expect(Array.from(deleteBtns).every((b) => !b.disabled && !b.className.includes('wf-reveal'))).toBe(true)

      await act(async () => {
        deleteBtns[1].click()
      })

      expect(confirmActionMock).toHaveBeenCalledOnce()
      const remainingCards = container.querySelectorAll<HTMLElement>('[data-testid="wf-shot-card"]')
      expect(remainingCards).toHaveLength(2)
      expect(remainingCards[0].dataset.shotId).toBe('s1')
      expect(remainingCards[0].textContent).toContain('S01')
      expect(remainingCards[1].dataset.shotId).toBe('s3')
      expect(remainingCards[1].textContent).toContain('S02')

      const saveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        b.textContent?.includes('保存修改'),
      )!
      await act(async () => {
        saveBtn.click()
      })

      expect(onSaveDraft).toHaveBeenCalledOnce()
      const saved = onSaveDraft.mock.calls[0][0] as StoryboardArtifact
      expect(saved.shots.map((s) => ({ id: s.shotId, shotIndex: s.shotIndex }))).toEqual([
        { id: 's1', shotIndex: 1 },
        { id: 's3', shotIndex: 2 },
      ])
      expect(saved.totalDurationSec).toBe(12)
    })
  })
})
