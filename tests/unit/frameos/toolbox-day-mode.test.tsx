// @vitest-environment happy-dom
import fs from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiFetchMock = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>())

vi.mock('next-auth/react', () => ({
  useSession: () => ({
    data: {
      user: {
        id: 'user-1',
        name: '测试创作者',
        role: 'admin',
        permissions: ['assetWrite'],
      },
    },
    status: 'authenticated',
  }),
}))

vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...props }: { href: string; children: ReactNode } & Record<string, unknown>) => (
    <a href={href} {...props}>{children}</a>
  ),
}))

vi.mock('@/lib/api-fetch', () => ({
  apiFetch: (url: string, init?: RequestInit) => apiFetchMock(url, init),
}))

vi.mock('@/components/ui/icons', () => ({
  AppIcon: ({ name, className }: { name: string; className?: string }) => (
    <span data-icon={name} className={className} />
  ),
}))

vi.mock('@/components/frameos/ViewportDialogLayer', () => ({
  ViewportDialogLayer: ({ children }: { children: ReactNode }) => (
    <div className="fos-viewport-theme" data-testid="viewport-dialog-layer">{children}</div>
  ),
}))

vi.mock('@/components/frameos/ProjectDownloadDirectory', () => ({
  ProjectDownloadDirectory: () => <div data-testid="project-download-directory" />,
}))

vi.mock('@/components/frameos/materials/MentionPromptEditor', () => ({
  MentionPromptEditor: ({
    value,
    onChange,
    placeholder,
  }: {
    value: string
    onChange: (next: string) => void
    placeholder?: string
  }) => (
    <textarea
      aria-label="提示词编辑器"
      value={value}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}))

vi.mock('@/components/frameos/materials/MaterialPickerDialog', () => ({
  MaterialPickerDialog: () => null,
}))

vi.mock('@/components/frameos/materials/CharacterMaterialVoiceDialog', () => ({
  CharacterMaterialVoiceDialog: () => null,
}))

import { FosMaterialLibrary } from '@/components/frameos/views/FosMaterialLibrary'
import { FosToolbox } from '@/components/frameos/views/FosToolbox'
import { WorkTraceCard } from '@/components/frameos/views/ToolboxWorkTraceCard'
import { createToolboxDraftKey, writeToolboxDraft } from '@/components/frameos/views/toolbox-draft'
import type { ToolboxWorkTrace } from '@/components/frameos/views/toolbox-work-trace'
import type { FrameosMaterialItem } from '@/components/frameos/materials/contracts'

function jsonResponse(body: unknown, ok = true, status = ok ? 200 : 500): Response {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

async function flushEffects() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 25))
  })
}

function makeMaterial(overrides: Partial<FrameosMaterialItem> = {}): FrameosMaterialItem {
  return {
    id: 'mat-1',
    projectId: 'project-1',
    projectName: '白日测试作品',
    ownerName: '测试创作者',
    title: '未命名素材',
    type: 'image',
    source: 'upload',
    status: 'ready',
    isFavorited: false,
    resultUrl: null,
    storageKey: null,
    url: null,
    metadata: null,
    createdAt: '2026-12-06T12:00:00.000Z',
    updatedAt: '2026-12-06T12:00:00.000Z',
    personal: true,
    personalOwnerId: 'user-1',
    canEdit: true,
    ...overrides,
  }
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear: () => { store.clear() },
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, String(value)) },
    removeItem: (key: string) => { store.delete(key) },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
  }
}

describe('Toolbox Day Mode (data-nori-theme="light") UI contrast and tokens', () => {
  let container: HTMLDivElement
  let root: Root | null = null
  let previousTheme: string | undefined

  beforeEach(() => {
    ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
    const memStorage = createMemoryStorage()
    Object.defineProperty(window, 'localStorage', { value: memStorage, configurable: true })
    Object.defineProperty(globalThis, 'localStorage', { value: memStorage, configurable: true })
    previousTheme = document.documentElement.dataset.noriTheme
    document.documentElement.dataset.noriTheme = 'light'
    apiFetchMock.mockReset()
    container = document.createElement('div')
    container.className = 'fos-app'
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    const activeRoot = root
    root = null
    if (activeRoot) {
      await act(async () => {
        activeRoot.unmount()
      })
    }
    container?.remove()
    if (previousTheme === undefined) delete document.documentElement.dataset.noriTheme
    else document.documentElement.dataset.noriTheme = previousTheme
  })

  it('renders ToolboxWorkTraceCard with semantic Day Mode status, reference, prompt, and failure tokens', async () => {
    const baseTrace: ToolboxWorkTrace = {
      title: '雨夜镜头留痕',
      prompt: '雨夜霓虹街道，@苏晚卿 回头看镜头',
      status: 'failed',
      statusLabel: '失败',
      statusTone: 'failure',
      model: 'Seedance 2.5',
      mode: '全能参考（图片 / 视频 / 音色）',
      options: [{ label: '画面比例', value: '9:16' }],
      assetCategoryLabel: '镜头素材',
      createdAtLabel: '2026-12-06 12:00:00',
      costPoints: null,
      costLabel: '无扣费记录',
      taskId: 'task-trace-1',
      cgtid: 'cgt-1',
      errorCode: 'DAY_ERR',
      errorMessage: '上游服务超时',
      references: [
        { title: '苏晚卿', type: 'image', typeLabel: '图片', roleLabel: '参考', durationLabel: null },
        { title: '运镜参考', type: 'video', typeLabel: '视频', roleLabel: '参考', durationLabel: '5 秒' },
        { title: '角色音色', type: 'audio', typeLabel: '音频', roleLabel: '参考', durationLabel: '3 秒' },
      ],
    }

    await act(async () => {
      root?.render(
        <div className="fos-app">
          <WorkTraceCard trace={baseTrace} copyState="idle" onCopy={vi.fn()} />
          <WorkTraceCard
            trace={{ ...baseTrace, statusTone: 'success', statusLabel: '已完成', errorCode: null, errorMessage: null }}
            copyState="copied"
            onCopy={vi.fn()}
          />
          <WorkTraceCard
            trace={{ ...baseTrace, statusTone: 'active', statusLabel: '生成中', errorCode: null, errorMessage: null }}
            copyState="idle"
            onCopy={vi.fn()}
          />
        </div>,
      )
    })

    const html = container.innerHTML
    expect(html).toContain('--fos-danger-soft')
    expect(html).toContain('--fos-danger-text')
    expect(html).toContain('--fos-success-soft')
    expect(html).toContain('--fos-success')
    expect(html).toContain('--fos-info-soft')
    expect(html).toContain('--fos-info')
    expect(html).toContain('--fos-hue-video')
    expect(html).toContain('bg-[var(--fos-bg-4)]')

    for (const forbidden of [
      'text-emerald-200',
      'text-red-200',
      'text-red-100',
      'text-sky-200',
      'text-violet-200',
      'bg-black/20',
    ]) {
      expect(html).not.toContain(forbidden)
    }
  })

  it('renders FosToolbox references, voice badges, failure cards, history cards, and loaded trace tips without dark-only traps', async () => {
    const draftKey = createToolboxDraftKey('user-1', 'project-1', 'video')
    writeToolboxDraft(window.localStorage, draftKey, {
      version: 1,
      title: '测试视频',
      prompt: '',
      modelKey: 'kuaizi::seedance-2-5',
      ratio: '16:9',
      resolution: '720p',
      quality: 'high',
      inputMode: 'reference',
      duration: 5,
      fps: 24,
      generateAudio: true,
      assetCategory: 'shot',
      references: [
        makeMaterial({
          id: 'char-bound',
          title: '苏晚卿',
          type: 'image',
          metadata: { assetCategory: 'character', voiceMaterialId: 'v-1' },
          voice: { materialId: 'v-1', title: '苏晚卿音色', url: '/voice.mp3' },
        }),
        makeMaterial({
          id: 'char-missing',
          title: '顾北辰',
          type: 'image',
          metadata: { assetCategory: 'character' },
          voice: null,
        }),
        makeMaterial({
          id: 'ref-video',
          title: '参考运镜',
          type: 'video',
          url: null,
        }),
        makeMaterial({
          id: 'ref-audio',
          title: '参考音色',
          type: 'audio',
          url: null,
          metadata: { durationSeconds: 4 },
        }),
        makeMaterial({
          id: 'ref-prop',
          title: '参考道具',
          type: 'image',
          url: null,
          metadata: { assetCategory: 'prop' },
        }),
      ],
    })

    const failedAsset = {
      id: 'asset-fail-1',
      projectId: 'project-1',
      materialId: null,
      type: 'video' as const,
      status: 'failed',
      modelId: 'kuaizi::seedance-2-5',
      resultUrl: null,
      url: null,
      errorMessage: '生成失败原因详情',
      params: {
        title: '失败视频任务',
        prompt: '雨夜追逐镜头',
        inputMode: 'reference',
        assetCategory: 'shot',
        aspectRatio: '16:9',
      },
      createdAt: '2026-12-06T12:00:00.000Z',
      task: {
        id: 'task-fail-1',
        status: 'failed',
        progress: 0,
        cgtid: null,
        errorCode: 'MODEL_FAIL',
        errorMessage: '生成失败原因详情',
        costPoints: null,
      },
    }

    apiFetchMock.mockImplementation(async (url) => {
      if (url.startsWith('/api/projects')) {
        return jsonResponse({
          works: [{ id: 'project-1', name: '白日测试作品', workId: 'work-1', workName: '测试项目' }],
          pagination: { totalPages: 1 },
        })
      }
      if (url.startsWith('/api/user/balance')) {
        return jsonResponse({ balancePoints: 1000, generationAllowed: true })
      }
      if (url.startsWith('/api/frameos/generation-config')) {
        return jsonResponse({
          imageModels: [],
          videoModels: [
            {
              modelKey: 'kuaizi::seedance-2-5',
              name: 'Seedance 2.5',
              options: { aspectRatio: ['16:9', '9:16'], resolution: ['720p'], duration: [5, 8], fps: [24] },
              firstLastFrame: true,
              supportGenerateAudio: true,
              supportsAudioOnlyReference: true,
              available: true,
              inputSchema: {
                image: { min: 0, max: 9 },
                video: { min: 0, max: 3 },
                audio: { min: 0, max: 3, maxTotalDurationSeconds: 15 },
              },
            },
          ],
          defaults: {
            imageModel: null,
            videoModel: 'kuaizi::seedance-2-5',
            aspectRatio: '16:9',
            resolution: '720p',
          },
        })
      }
      if (url.startsWith('/api/frameos/toolbox/assets')) {
        return jsonResponse({ assets: [failedAsset], pagination: { nextCursor: null, total: 1 } })
      }
      if (url === '/api/frameos/toolbox/generate') {
        return jsonResponse({ error: '模拟提交生成失败' }, false, 400)
      }
      return jsonResponse({})
    })

    await act(async () => {
      root?.render(
        <div className="fos-app">
          <FosToolbox initialTab="video" />
        </div>,
      )
    })
    await flushEffects()

    // Check ReferenceStrip tiles, fallback icons, voice badges, paper pills, and warning hint BEFORE loading history
    const preHistoryHtml = container.innerHTML
    const badges = container.querySelectorAll('.toolbox-ref-voice-badge')
    expect(badges).toHaveLength(2)
    expect(badges[0]?.className).toContain('--fos-info')
    expect(badges[0]?.className).toContain('--fos-info-soft')
    expect(badges[1]?.className).toContain('--fos-warning')
    expect(badges[1]?.className).toContain('--fos-warning-soft')
    expect(preHistoryHtml).toContain('bg-[var(--fos-bg-4)]')
    expect(preHistoryHtml).toContain('text-[var(--fos-hue-video)]')
    expect(preHistoryHtml).toContain('text-[var(--fos-hue-audio)]')
    expect(preHistoryHtml).toContain('text-[var(--fos-hue-image)]')
    expect(preHistoryHtml).toContain('text-[var(--fos-info)]')
    expect(preHistoryHtml).toContain('bg-[rgb(var(--nori-bg-2)/0.92)]')
    expect(preHistoryHtml).toContain('text-[var(--fos-warning)]')
    expect(preHistoryHtml).not.toContain('bg-black/30')
    expect(preHistoryHtml).not.toContain('bg-violet-950/90')
    expect(preHistoryHtml).not.toContain('bg-amber-950/90')
    expect(preHistoryHtml).not.toContain('text-amber-300/90')

    // Select failed history card so selectedHistoryTrace error + tip banners render
    const historyBtn = container.querySelector('button[aria-label*="选择历史素材"]') as HTMLButtonElement | null
    expect(historyBtn).not.toBeNull()
    await act(async () => {
      historyBtn?.click()
    })
    await flushEffects()

    // Trigger form submit error banner
    const submitBtn = Array.from(container.querySelectorAll('button')).find((btn) => btn.textContent?.includes('生成视频'))
    expect(submitBtn).toBeDefined()
    await act(async () => {
      submitBtn?.click()
    })
    await flushEffects()

    const html = container.innerHTML
    expect(html).toContain('模拟提交生成失败')
    expect(html).toContain('text-[var(--fos-warning)]')
    expect(html).toContain('bg-[var(--fos-warning-soft)]')
    expect(html).toContain('bg-[var(--fos-danger-soft)]')
    expect(html).toContain('text-[var(--fos-danger-text)]')
    expect(html).toContain('text-[var(--fos-text-5)]')
    expect(html).toContain('text-[#ffffff]')

    for (const forbidden of [
      'text-amber-300/80',
      'text-amber-300/90',
      'text-amber-200',
      'text-amber-100/80',
      'bg-black/30',
      'bg-black/35',
      'bg-violet-950/90',
      'bg-amber-950/90',
      'text-violet-100',
      'text-violet-200/60',
      'text-emerald-200/60',
      'text-sky-200/45',
      'text-white/15',
      'text-white/70',
      'text-red-100',
      'text-red-200',
      'text-red-300',
    ]) {
      expect(html).not.toContain(forbidden)
    }
  })

  it('renders FosToolbox missing-model hint and project load error with Day Mode tokens', async () => {
    apiFetchMock.mockImplementation(async (url) => {
      if (url.startsWith('/api/projects')) {
        return jsonResponse({ error: '项目列表加载失败' }, false, 500)
      }
      if (url.startsWith('/api/user/balance')) {
        return jsonResponse({ balancePoints: 1000, generationAllowed: true })
      }
      if (url.startsWith('/api/frameos/generation-config')) {
        return jsonResponse({
          imageModels: [],
          videoModels: [],
          defaults: { imageModel: null, videoModel: null, aspectRatio: null, resolution: null },
        })
      }
      return jsonResponse({})
    })

    await act(async () => {
      root?.render(
        <div className="fos-app">
          <FosToolbox initialTab="image" />
        </div>,
      )
    })
    await flushEffects()

    const html = container.innerHTML
    expect(container.textContent).toContain('请让平台管理员先在“服务配置 → 业务模型路由”中接入对应模型。')
    expect(html).toContain('text-[var(--fos-warning)]')
    expect(html).toContain('text-[var(--fos-danger-text)]')
    expect(html).not.toContain('text-amber-300/80')
    expect(html).not.toContain('text-red-300')
  })

  it('renders FosMaterialLibrary cards, edit/move dialogs without text-on-brand traps, upload dialog, and status/error banners', async () => {
    const personalItem = makeMaterial({
      id: 'mat-personal',
      title: '测试人物图',
      type: 'image',
      url: null,
      personal: true,
      personalOwnerId: 'user-1',
    })
    const videoItem = makeMaterial({
      id: 'mat-video',
      title: '测试镜头视频',
      type: 'video',
      source: 'toolbox',
      url: null,
      personal: false,
      personalOwnerId: null,
    })

    let failPatch = true
    apiFetchMock.mockImplementation(async (url, init) => {
      if (url.startsWith('/api/projects')) {
        return jsonResponse({
          works: [
            { id: 'project-1', name: '白日测试作品', workId: 'work-1', workName: '测试项目' },
            { id: 'project-2', name: '目标迁移作品', workId: 'work-1', workName: '测试项目' },
          ],
          pagination: { totalPages: 1 },
        })
      }
      if (url.startsWith('/api/frameos/materials?') || url === '/api/frameos/materials') {
        return jsonResponse({
          materials: [personalItem, videoItem],
          creators: [{ name: '测试创作者' }],
          pagination: { nextCursor: null },
        })
      }
      if (url.startsWith('/api/frameos/materials/') && init?.method === 'PATCH') {
        if (failPatch) {
          return jsonResponse({ error: '移动失败测试' }, false, 400)
        }
        return jsonResponse({
          material: { ...personalItem, personal: false, projectId: 'global-asset-hub', projectName: '账号素材' },
          canvasSync: null,
        })
      }
      return jsonResponse({})
    })

    await act(async () => {
      root?.render(
        <div className="fos-app">
          <FosMaterialLibrary initialProjectId="project-1" />
        </div>,
      )
    })
    await flushEffects()

    // Check card fallback icons, type badge, hover icons, and unselected checkbox
    const initialHtml = container.innerHTML
    expect(initialHtml).toContain('text-[var(--fos-text-4)] opacity-45')
    expect(initialHtml).toContain('bg-black/70 px-1.5 py-0.5 text-[10px] font-bold text-[#ffffff]')
    expect(initialHtml).toContain('border-[var(--fos-border-strong)] bg-[rgb(var(--nori-bg-2)/0.92)] text-[var(--fos-text-2)]')
    expect(initialHtml).toContain('hover:text-[var(--fos-danger-text)]')
    expect(initialHtml).toContain('hover:text-[var(--fos-text-1)]')
    expect(initialHtml).not.toContain('text-white/15')
    expect(initialHtml).not.toContain('bg-black/65')

    // Toggle checkbox selected state
    const selectBtn = container.querySelector('button[aria-label="选择 测试人物图"]') as HTMLButtonElement | null
    expect(selectBtn).not.toBeNull()
    await act(async () => {
      selectBtn?.click()
    })
    const selectedBtn = container.querySelector('button[aria-label="取消选择 测试人物图"]') as HTMLButtonElement | null
    expect(selectedBtn?.className).toContain('bg-[var(--fos-brand-solid)]')
    expect(selectedBtn?.className).toContain('text-[#ffffff]')
    expect(selectedBtn?.className).not.toContain('text-on-brand')

    // Open MaterialEditDialog and verify labels + validation error
    const editBtn = container.querySelector('button[aria-label="编辑素材 测试人物图"]') as HTMLButtonElement | null
    expect(editBtn).not.toBeNull()
    await act(async () => {
      editBtn?.click()
    })
    const editDialog = container.querySelector('section[role="dialog"][aria-label="编辑素材"]') as HTMLElement | null
    expect(editDialog).not.toBeNull()
    const editLabels = Array.from(editDialog?.querySelectorAll('span.font-bold') || [])
      .map((el) => ({ text: el.textContent, className: el.className }))
    expect(editLabels).toEqual([
      { text: '素材名称', className: expect.stringContaining('text-[var(--fos-text-1)]') },
      { text: '素材归属', className: expect.stringContaining('text-[var(--fos-text-1)]') },
    ])
    expect(editDialog?.innerHTML).not.toContain('text-on-brand')

    // Submit empty title to verify validation error color
    const titleInput = editDialog?.querySelector('input[aria-label="编辑素材名称"]') as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(titleInput, '   ')
      titleInput.dispatchEvent(new Event('input', { bubbles: true }))
      titleInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => {
      editDialog?.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    const editAlert = editDialog?.querySelector('[role="alert"]')
    expect(editAlert?.className).toContain('text-[var(--fos-danger-text)]')
    expect(editAlert?.className).not.toContain('text-red-200')

    // Close edit dialog
    await act(async () => {
      (editDialog?.querySelector('button[aria-label="关闭编辑素材"]') as HTMLButtonElement)?.click()
    })

    // Open preview -> open MaterialMoveDialog
    const cardOpenBtn = Array.from(container.querySelectorAll('article button')).find((btn) => btn.textContent?.includes('测试人物图')) as HTMLButtonElement | undefined
    expect(cardOpenBtn).toBeDefined()
    await act(async () => {
      cardOpenBtn?.click()
    })
    await flushEffects()

    const moveTrigger = Array.from(container.querySelectorAll('button')).find((btn) => btn.textContent?.includes('变更位置')) as HTMLButtonElement | undefined
    expect(moveTrigger).toBeDefined()
    await act(async () => {
      moveTrigger?.click()
    })

    const moveDialog = container.querySelector('section[role="dialog"][aria-label="变更素材位置"]') as HTMLElement | null
    expect(moveDialog).not.toBeNull()
    const moveLabels = Array.from(moveDialog?.querySelectorAll('span.font-bold') || [])
      .map((el) => ({ text: el.textContent, className: el.className }))
    expect(moveLabels).toEqual([
      { text: '素材', className: expect.stringContaining('text-[var(--fos-text-1)]') },
      { text: '移动到', className: expect.stringContaining('text-[var(--fos-text-1)]') },
    ])
    expect(moveDialog?.innerHTML).not.toContain('text-on-brand')

    // Change destination to 'global' and test error, then success notice banner
    const moveSelect = moveDialog?.querySelector('select[aria-label="素材新位置"]') as HTMLSelectElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
      setter?.call(moveSelect, 'global')
      moveSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => {
      moveDialog?.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushEffects()
    const moveAlert = moveDialog?.querySelector('[role="alert"]')
    expect(moveAlert?.className).toContain('text-[var(--fos-danger-text)]')
    expect(moveAlert?.className).not.toContain('text-red-200')

    failPatch = false
    await act(async () => {
      moveDialog?.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushEffects()

    const noticeBanner = container.querySelector('[role="status"]')
    expect(noticeBanner?.className).toContain('bg-[var(--fos-success-soft)]')
    expect(noticeBanner?.className).toContain('text-[var(--fos-success)]')
    expect(noticeBanner?.className).not.toContain('text-emerald-100')

    // Open Upload dialog and inspect character voice pairing border
    await act(async () => {
      (container.querySelector('button[aria-label="关闭大图预览"]') as HTMLButtonElement | null)?.click()
    })
    const uploadBtn = Array.from(container.querySelectorAll('button')).find((btn) => btn.textContent?.includes('本地上传')) as HTMLButtonElement | undefined
    await act(async () => {
      uploadBtn?.click()
    })
    const uploadDialog = container.querySelector('section[role="dialog"][aria-label="批量上传素材"]') as HTMLElement | null
    expect(uploadDialog).not.toBeNull()
    const catSelect = uploadDialog?.querySelector('select[aria-label="资产归类"]') as HTMLSelectElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
      setter?.call(catSelect, 'character')
      catSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(uploadDialog?.innerHTML).toContain('border-[var(--fos-border-mid)]')
    expect(uploadDialog?.innerHTML).not.toContain('border-violet-300/20')
  })

  it('keeps Toolbox component sources free of Day Mode dark-only color traps', () => {
    const files = [
      'src/components/frameos/views/FosToolbox.tsx',
      'src/components/frameos/views/ToolboxWorkTraceCard.tsx',
      'src/components/frameos/views/FosMaterialLibrary.tsx',
    ]
    const traps = [
      'text-red-100',
      'text-red-200',
      'text-red-300',
      'text-amber-100',
      'text-amber-200',
      'text-amber-300',
      'text-emerald-100',
      'text-emerald-200',
      'text-sky-200',
      'text-violet-100',
      'text-violet-200',
      'bg-violet-950',
      'bg-amber-950',
      'bg-black/20',
      'bg-black/30',
      'bg-black/35',
      'bg-black/65',
      'text-white/15',
      'text-white/60',
      'text-white/70',
      'text-on-brand',
      'border-violet-300/20',
    ]
    for (const file of files) {
      const source = fs.readFileSync(path.join(process.cwd(), file), 'utf8')
      for (const trap of traps) {
        expect(source, `${file} must not contain ${trap}`).not.toContain(trap)
      }
    }
  })
})
