// @vitest-environment happy-dom
import { act } from 'react'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiFetchMock = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>())
const confirmActionMock = vi.hoisted(() => vi.fn<() => Promise<boolean>>(async () => true))

vi.mock('next-auth/react', () => ({
  useSession: () => ({
    data: {
      user: {
        id: 'user-1',
        name: '测试创作者',
        role: 'admin',
        permissions: ['assetWrite', 'storyboardWrite'],
      },
    },
    status: 'authenticated',
  }),
}))

vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...props }: { href: string; children: ReactNode } & Record<string, unknown>) => (
    <a href={typeof href === 'string' ? href : '#'} {...props}>{children}</a>
  ),
}))

vi.mock('@/lib/api-fetch', () => ({
  apiFetch: (url: string, init?: RequestInit) => apiFetchMock(url, init),
}))

vi.mock('@/lib/ui/feedback', () => ({
  confirmAction: () => confirmActionMock(),
}))

vi.mock('@/hooks/common/useAccountBalance', () => ({
  useAccountBalance: () => ({
    generationAllowed: true,
    generationDisabledReason: null,
    generationDisabledLabel: '生成',
  }),
}))

vi.mock('@/components/ui/icons', async () => {
  const Icon = ({ name }: { name?: string }) => <span data-icon={name || 'icon'} />
  return {
    AppIcon: Icon,
    ArrowLeft: Icon,
    Box: Icon,
    ChevronDown: Icon,
    Film: Icon,
    Focus: Icon,
    FolderOpen: Icon,
    ImageIcon: Icon,
    LayoutGrid: Icon,
    LoaderCircle: Icon,
    Maximize2: Icon,
    Minimize2: Icon,
    Music2: Icon,
    Plus: Icon,
    SlidersHorizontal: Icon,
    Sparkles: Icon,
    Type: Icon,
    Upload: Icon,
    X: Icon,
  }
})

vi.mock('@/components/ui/viewport-popover', () => ({
  ViewportPopover: ({ children }: { children: ReactNode }) => <div>{children}</div>,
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

vi.mock('@/components/frameos/ProjectDownloadDirectory', () => ({
  ProjectDownloadDirectory: () => null,
}))

vi.mock('@/components/frameos/useEpisodeVideoReview', () => ({
  useEpisodeVideoReview: () => ({
    loading: false,
    error: null,
    assignment: null,
    context: null,
  }),
}))

vi.mock('@/components/frameos/views/FosProductionModeTabs', () => ({
  FosProductionModeTabs: () => null,
}))

vi.mock('@/components/frameos/ViewportDialogLayer', () => ({
  ViewportDialogLayer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

vi.mock('@/components/batch-workflow/VisualStylePickerModal', () => ({
  VisualStylePickerModal: () => null,
}))

vi.mock('@/components/batch-workflow/WorkflowSourceInput', () => ({
  WorkflowSourceInput: () => null,
}))

vi.mock('@/components/frameos/ProjectStyleReferencePicker', () => ({
  ProjectStyleReferencePicker: () => null,
  toProjectStyleReferenceDraftFiles: () => [],
}))

vi.mock('@/components/frameos/works/InheritAssetsSection', () => ({
  InheritAssetsSection: () => null,
}))

vi.mock('@/components/frameos/works/useInheritAssets', () => ({
  useInheritAssets: () => ({ issue: null, request: null }),
}))

vi.mock('@/lib/frameos/multipart-upload-client', () => ({
  isUploadCancelledError: () => false,
  uploadVideoMaterialWithMultipart: vi.fn(),
}))

import { CanvasGenerator, type CanvasGenerateRequest } from '@/features/canvas/components/CanvasGenerator'
import { FosToolbox } from '@/components/frameos/views/FosToolbox'
import { FosProductionShot } from '@/components/frameos/views/FosProductionShot'
import { CreateProjectDialog, type CreateProjectDraft } from '@/components/frameos/CreateProjectDialog'
import { createToolboxDraftKey, readToolboxDraft, writeToolboxDraft } from '@/components/frameos/views/toolbox-draft'
import type { CanvasFlowNode } from '@/features/canvas/editor-types'
import type { FosProjectData } from '@/components/frameos/useFosProject'

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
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

async function flushMicrotasks(ms = 20) {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

function setTextValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = element instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  act(() => {
    setter?.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

function changeSelect(select: HTMLSelectElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    setter?.call(select, value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

describe('Video UI default audio ON behavior without sticky-OFF regressions', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const memStorage = createMemoryStorage()
    Object.defineProperty(window, 'localStorage', { value: memStorage, configurable: true })
    Object.defineProperty(globalThis, 'localStorage', { value: memStorage, configurable: true })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    apiFetchMock.mockReset()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('CanvasGenerator keeps generateAudio ON across silent -> audio model switches and never sticks OFF', async () => {
    const configPayload = {
      textModels: [],
      imageModels: [],
      audioModels: [],
      model3dModels: [],
      videoModels: [
        {
          modelKey: 'nori::wan3.0',
          name: 'Wan 3.0',
          provider: 'nori',
          available: true,
          firstLastFrame: true,
          supportGenerateAudio: true,
          options: { aspectRatio: ['9:16', '16:9'], resolution: ['480p', '720p'], duration: [5, 10] },
        },
        {
          modelKey: 'veo::veo-3.1',
          name: 'Veo 3.1 (Silent)',
          provider: 'veo',
          available: true,
          firstLastFrame: true,
          supportGenerateAudio: false,
          options: { aspectRatio: ['16:9'], resolution: ['720p'], duration: [5] },
        },
        {
          modelKey: 'nori::seedance2.5',
          name: 'Seedance 2.5',
          provider: 'nori',
          available: true,
          firstLastFrame: true,
          supportGenerateAudio: true,
          options: { aspectRatio: ['9:16', '16:9'], resolution: ['720p'], duration: [5] },
        },
      ],
      defaults: {
        textModel: null,
        imageModel: null,
        editModel: null,
        storyboardModel: null,
        videoModel: 'veo::veo-3.1',
        audioModel: null,
        model3dModel: null,
        aspectRatio: '16:9',
        resolution: '720p',
      },
    }
    apiFetchMock.mockImplementation(async (url) => {
      if (url.includes('/api/frameos/generation-config')) return jsonResponse(configPayload)
      if (url.includes('/api/frameos/generation-quote')) return jsonResponse({ points: 10, costCny: 0.5 })
      if (url.includes('/api/asset-hub/voices')) return jsonResponse({ voices: [] })
      return jsonResponse({})
    })

    const onGenerate = vi.fn<(req: CanvasGenerateRequest) => Promise<void>>(async () => undefined)
    const onDraftChange = vi.fn()
    const node: CanvasFlowNode = {
      id: 'canvas-video-1',
      type: 'video',
      position: { x: 0, y: 0 },
      data: {
        title: '视频节点',
        prompt: '主角推门而入',
        generation: {
          modelKey: 'veo::veo-3.1',
          modelLabel: 'Veo 3.1 (Silent)',
          inputMode: 'text',
          aspectRatio: '16:9',
          resolution: '720p',
          duration: 5,
          generateAudio: false,
          count: 1,
          referenceNodeIds: [],
        },
      },
    }

    await act(async () => {
      root.render(
        <CanvasGenerator
          projectId="proj-1"
          canvasId="canvas-1"
          node={node}
          incomingNodes={[]}
          referenceNodes={[]}
          onDraftChange={onDraftChange}
          onGenerate={onGenerate}
          onReplace={vi.fn()}
          onClose={vi.fn()}
          onFocus={vi.fn()}
          onSelectLibraryMaterial={vi.fn(() => null)}
          panelWidth={480}
          onPanelWidthChange={vi.fn()}
        />,
      )
    })
    await flushMicrotasks()

    const audioCheckbox = () => host.querySelector<HTMLInputElement>('.nori-canvas-generator-sound input[type="checkbox"]')!
    expect(audioCheckbox().checked).toBe(false)
    expect(audioCheckbox().disabled).toBe(true)

    // Open model selector and switch from silent model -> Wan 3.0 (supports audio)
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="选择生成模型"]')?.click()
    })
    await act(async () => {
      Array.from(host.querySelectorAll<HTMLButtonElement>('button[role="menuitemradio"]'))
        .find((btn) => btn.textContent?.includes('Wan 3.0'))
        ?.click()
    })
    expect(audioCheckbox().disabled).toBe(false)
    expect(audioCheckbox().checked).toBe(true)

    // Switch back to silent model -> unchecked/disabled without poisoning sticky audio
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="选择生成模型"]')?.click()
    })
    await act(async () => {
      Array.from(host.querySelectorAll<HTMLButtonElement>('button[role="menuitemradio"]'))
        .find((btn) => btn.textContent?.includes('Veo 3.1'))
        ?.click()
    })
    expect(audioCheckbox().disabled).toBe(true)
    expect(audioCheckbox().checked).toBe(false)

    // Switch to Seedance 2.5 -> restored to checked ON and submits generateAudio: true
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="选择生成模型"]')?.click()
    })
    await act(async () => {
      Array.from(host.querySelectorAll<HTMLButtonElement>('button[role="menuitemradio"]'))
        .find((btn) => btn.textContent?.includes('Seedance 2.5'))
        ?.click()
    })
    expect(audioCheckbox().checked).toBe(true)

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button.nori-canvas-generate-button')?.click()
    })
    await flushMicrotasks()
    expect(onGenerate).toHaveBeenCalledTimes(1)
    expect(onGenerate.mock.calls[0]?.[0].generateAudio).toBe(true)

    // After 250ms debounce, onDraftChange persists generateAudio: true on the switched model
    await flushMicrotasks(280)
    expect(onDraftChange).toHaveBeenCalled()
    expect(onDraftChange.mock.calls.at(-1)?.[0]?.generation).toMatchObject({
      modelKey: 'nori::seedance2.5',
      generateAudio: true,
    })

    // Re-rendering with a node explicitly muted on Wan 3.0 preserves false on Wan 3.0,
    // and switching to Seedance 2.5 restores true.
    const mutedWanNode: CanvasFlowNode = {
      id: 'canvas-video-2',
      type: 'video',
      position: { x: 0, y: 0 },
      data: {
        title: '静音节点',
        prompt: '主角推门',
        generation: {
          modelKey: 'nori::wan3.0',
          modelLabel: 'Wan 3.0',
          inputMode: 'text',
          aspectRatio: '16:9',
          resolution: '720p',
          duration: 5,
          generateAudio: false,
          count: 1,
          referenceNodeIds: [],
        },
      },
    }
    await act(async () => {
      root.render(
        <CanvasGenerator
          projectId="proj-1"
          canvasId="canvas-1"
          node={mutedWanNode}
          incomingNodes={[]}
          referenceNodes={[]}
          onDraftChange={onDraftChange}
          onGenerate={onGenerate}
          onReplace={vi.fn()}
          onClose={vi.fn()}
          onFocus={vi.fn()}
          onSelectLibraryMaterial={vi.fn(() => null)}
          panelWidth={480}
          onPanelWidthChange={vi.fn()}
        />,
      )
    })
    await flushMicrotasks()
    expect(audioCheckbox().checked).toBe(false)

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="选择生成模型"]')?.click()
    })
    await act(async () => {
      Array.from(host.querySelectorAll<HTMLButtonElement>('button[role="menuitemradio"]'))
        .find((btn) => btn.textContent?.includes('Seedance 2.5'))
        ?.click()
    })
    expect(audioCheckbox().checked).toBe(true)
  })

  it('FosToolbox avoids mount-race localStorage false poisoning while config is loading and defaults audio ON on model switch & regen', async () => {
    let resolveConfig!: (response: Response) => void
    const pendingConfig = new Promise<Response>((resolve) => {
      resolveConfig = resolve
    })
    const generateBodies: Array<Record<string, unknown>> = []
    const historyAsset = {
      id: 'hist-1',
      projectId: 'proj-1',
      materialId: 'mat-1',
      type: 'video',
      status: 'completed',
      modelId: 'retired-silent-model',
      resultUrl: '/old.mp4',
      url: '/old.mp4',
      errorMessage: null,
      params: {
        title: '旧静音视频',
        prompt: '旧提示词',
        modelKey: 'retired::silent-model',
        inputMode: 'reference',
        aspectRatio: '16:9',
        resolution: '720p',
        duration: 5,
        generateAudio: false,
      },
      createdAt: '2026-12-09T00:00:00.000Z',
    }

    apiFetchMock.mockImplementation(async (url, init) => {
      if (url.startsWith('/api/projects')) {
        return jsonResponse({
          works: [{ id: 'proj-1', name: '测试作品', workId: 'work-1', workName: '测试项目' }],
          pagination: { totalPages: 1 },
        })
      }
      if (url.startsWith('/api/frameos/generation-config')) {
        return pendingConfig
      }
      if (url.startsWith('/api/frameos/toolbox/assets')) {
        return jsonResponse({ assets: [historyAsset], pagination: { nextCursor: null, total: 1 } })
      }
      if (url === '/api/frameos/toolbox/generate' && init?.method === 'POST') {
        generateBodies.push(JSON.parse(String(init.body)))
        return jsonResponse({ taskId: 'task-1' })
      }
      return jsonResponse({})
    })

    const draftKey = createToolboxDraftKey('user-1', 'proj-1', 'video')

    await act(async () => {
      root.render(<FosToolbox initialTab="video" />)
    })
    // Wait longer than the 180ms draft debounce while generation-config is STILL pending
    await flushMicrotasks(240)

    const duringLoadingDraft = readToolboxDraft(window.localStorage, draftKey)
    expect(duringLoadingDraft?.generateAudio ?? true).toBe(true)

    // Now resolve generation-config with an audio-capable default model + a silent model
    await act(async () => {
      resolveConfig(jsonResponse({
        imageModels: [],
        videoModels: [
          {
            modelKey: 'nori::wan3.0',
            name: 'Wan 3.0',
            options: { aspectRatio: ['16:9', '9:16'], resolution: ['720p'], duration: [5, 10] },
            firstLastFrame: true,
            supportGenerateAudio: true,
            available: true,
          },
          {
            modelKey: 'veo::veo-3.1',
            name: 'Veo 3.1',
            options: { aspectRatio: ['16:9'], resolution: ['720p'], duration: [5] },
            firstLastFrame: true,
            supportGenerateAudio: false,
            available: true,
          },
        ],
        defaults: {
          imageModel: null,
          videoModel: 'nori::wan3.0',
          aspectRatio: '16:9',
          resolution: '720p',
        },
      }))
    })
    await flushMicrotasks(220)

    const soundCheckbox = () => Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
      .find((input) => input.closest('label')?.textContent?.includes('同步生成声音'))
    expect(soundCheckbox()?.checked).toBe(true)
    expect(readToolboxDraft(window.localStorage, draftKey)?.generateAudio).toBe(true)

    // Switch to silent model -> switch back to audio model (even fast < 180ms): audio stays ON
    const modelSelect = Array.from(host.querySelectorAll<HTMLSelectElement>('select'))
      .find((sel) => sel.closest('label')?.textContent?.includes('模型'))!
    changeSelect(modelSelect, 'veo::veo-3.1')
    expect(soundCheckbox()).toBeUndefined()
    changeSelect(modelSelect, 'nori::wan3.0')
    expect(soundCheckbox()?.checked).toBe(true)

    // Load history asset from retired silent model (params.generateAudio=false) falling back to Wan 3.0 -> defaults ON
    const histBtn = host.querySelector<HTMLButtonElement>('button[aria-label*="选择历史素材"]')!
    await act(async () => {
      histBtn.click()
    })
    expect(soundCheckbox()?.checked).toBe(true)

    // Switch to text mode and submit -> sends options.generateAudio: true
    const modeSelect = Array.from(host.querySelectorAll<HTMLSelectElement>('select'))
      .find((sel) => sel.closest('label')?.textContent?.includes('视频生成模式'))!
    changeSelect(modeSelect, 'text')
    const submitBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
      .find((btn) => btn.textContent?.trim() === '生成视频')!
    await act(async () => {
      submitBtn.click()
    })
    await flushMicrotasks()
    expect(generateBodies).toHaveLength(1)
    expect((generateBodies[0]?.options as Record<string, unknown>)?.generateAudio).toBe(true)

    // Explicit mute followed by mode switch must still preserve explicit false on submit
    soundCheckbox()!.click()
    changeSelect(modeSelect, 'reference')
    const titleInput = host.querySelector<HTMLInputElement>('aside input')!
    setTextValue(titleInput, '显式静音镜头')
    await act(async () => {
      submitBtn.click()
    })
    await flushMicrotasks()
    expect(generateBodies).toHaveLength(2)
    expect((generateBodies[1]?.options as Record<string, unknown>)?.generateAudio).toBe(false)

    writeToolboxDraft(window.localStorage, draftKey, {
      version: 1,
      title: '显式静音镜头',
      prompt: '旧提示词',
      modelKey: 'nori::wan3.0',
      ratio: '16:9',
      resolution: '720p',
      quality: 'high',
      inputMode: 'text',
      duration: 5,
      fps: null,
      generateAudio: false,
      assetCategory: 'shot',
      references: [],
    })
    expect(soundCheckbox()?.checked).toBe(false)
  })

  it('FosProductionShot defaults generateAudio ON on load and when switching from silent to audio-capable model', async () => {
    const generatePayloads: Array<Record<string, unknown>> = []
    apiFetchMock.mockImplementation(async (url, init) => {
      if (url.includes('/storyboards')) {
        return jsonResponse({
          storyboards: [{
            id: 'sb-1',
            clip: { location: '街头' },
            panels: [{
              id: 'panel-1',
              panelIndex: 0,
              panelNumber: 1,
              shotType: '中景',
              description: '角色走在街头',
              duration: 5,
              videoPrompt: '角色走在雨夜街头',
              assetBindings: [],
            }],
          }],
        })
      }
      if (url.includes('/api/frameos/generation-config')) {
        return jsonResponse({
          videoModels: [
            {
              modelKey: 'veo::veo-3.1',
              name: 'Veo 3.1',
              options: { resolution: ['720p'], duration: [5] },
              firstLastFrame: false,
              supportGenerateAudio: false,
              available: true,
            },
            {
              modelKey: 'nori::wan3.0',
              name: 'Wan 3.0',
              options: { resolution: ['480p', '720p'], duration: [5, 10] },
              firstLastFrame: true,
              supportGenerateAudio: true,
              available: true,
            },
            {
              modelKey: 'nori::seedance2.5',
              name: 'Seedance 2.5',
              options: { resolution: ['720p'], duration: [5] },
              firstLastFrame: true,
              supportGenerateAudio: true,
              available: true,
            },
          ],
          defaults: {
            videoModel: 'veo::veo-3.1',
            resolution: '720p',
          },
        })
      }
      if (url.includes('/api/tasks')) return jsonResponse({ tasks: [] })
      if (url.includes('/api/novel-promotion/proj-1/panel') && init?.method === 'PATCH') {
        return jsonResponse({ ok: true })
      }
      if (url.includes('/api/novel-promotion/proj-1/generate-video') && init?.method === 'POST') {
        generatePayloads.push(JSON.parse(String(init.body)))
        return jsonResponse({ taskId: 'vid-task-1' })
      }
      return jsonResponse({})
    })

    const projectData: FosProjectData = {
      projectId: 'proj-1',
      projectName: '测试项目',
      canDelete: true,
      loading: false,
      scriptImportStatus: null,
      episodes: [{ id: 'ep-1', episodeNumber: 1, name: '第一集', novelText: '', wordCount: 0 }],
      characters: [],
      items: [],
      environments: [],
      world: null,
      scriptApproved: true,
      refetch: vi.fn(),
    }

    await act(async () => {
      root.render(<FosProductionShot data={projectData} initialEpisodeId="ep-1" />)
    })
    await flushMicrotasks()

    const modelSelect = Array.from(host.querySelectorAll<HTMLSelectElement>('select'))
      .find((sel) => sel.closest('label')?.textContent?.includes('视频模型'))!
    expect(modelSelect.value).toBe('veo::veo-3.1')

    // Switch to audio-capable model -> checkbox appears checked ON
    changeSelect(modelSelect, 'nori::wan3.0')
    const soundCheckbox = Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
      .find((input) => input.closest('label')?.textContent?.includes('同步生成声音'))!
    expect(soundCheckbox).toBeDefined()
    expect(soundCheckbox.checked).toBe(true)

    const generateBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
      .find((btn) => btn.textContent?.trim() === '生成视频')!
    await act(async () => {
      generateBtn.click()
    })
    await flushMicrotasks()

    expect(generatePayloads).toHaveLength(1)
    expect((generatePayloads[0]?.generationOptions as Record<string, unknown>)?.generateAudio).toBe(true)

    // Unchecking on Wan 3.0 disables audio, and switching to Seedance 2.5 resets it back ON
    await act(async () => {
      soundCheckbox.click()
    })
    expect(soundCheckbox.checked).toBe(false)
    changeSelect(modelSelect, 'nori::seedance2.5')
    const nextSoundCheckbox = Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
      .find((input) => input.closest('label')?.textContent?.includes('同步生成声音'))!
    expect(nextSoundCheckbox.checked).toBe(true)
  })

  it('CreateProjectDialog restores videoGenerateAudio to true when switching from non-audio to audio-capable video model', async () => {
    apiFetchMock.mockImplementation(async (url) => {
      if (url.includes('/api/batch-workflow/templates')) return jsonResponse({ templates: [] })
      if (url.includes('/api/batch-workflow/skills')) return jsonResponse({ skills: [] })
      if (url.includes('/api/frameos/generation-config')) {
        return jsonResponse({
          textModels: [{ modelKey: 'nori::nori-deepseek', name: 'DeepSeek', available: true }],
          imageModels: [{ modelKey: 'nori::nori-image-fast', name: 'Nori Image', available: true }],
          videoModels: [
            {
              modelKey: 'kuaizi::happyhorse-1.0-i2v',
              name: 'HappyHorse I2V',
              available: true,
              firstLastFrame: false,
              supportGenerateAudio: false,
              options: { aspectRatio: ['16:9'], resolution: ['720p'], duration: [5] },
            },
            {
              modelKey: 'nori::wan3.0',
              name: 'Wan 3.0',
              available: true,
              firstLastFrame: true,
              supportGenerateAudio: true,
              options: { aspectRatio: ['9:16', '16:9'], resolution: ['480p', '720p'], duration: [5, 10] },
            },
          ],
          defaults: {
            textModel: 'nori::nori-deepseek',
            imageModel: 'nori::nori-image-fast',
            videoModel: 'kuaizi::happyhorse-1.0-i2v',
          },
        })
      }
      return jsonResponse({})
    })

    const onCreate = vi.fn<(draft: CreateProjectDraft) => Promise<boolean>>(async () => true)
    await act(async () => {
      root.render(<CreateProjectDialog workName="测试" onClose={vi.fn()} onCreate={onCreate} />)
    })
    await flushMicrotasks()

    // Initial default was non-audio (HappyHorse I2V), switch to Wan 3.0 -> videoGenerateAudio must be true
    const videoModelSelect = host.querySelector<HTMLSelectElement>('[data-testid="cpd-video-model"]')!
    changeSelect(videoModelSelect, 'nori::wan3.0')

    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="作品名称"]')!
    setTextValue(nameInput, '默认有声项目')

    await act(async () => {
      host.querySelector<HTMLFormElement>('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushMicrotasks()

    expect(onCreate).toHaveBeenCalledTimes(1)
    expect(onCreate.mock.calls[0]?.[0].batchWorkflow?.modelConfig?.videoModelKey).toBe('nori::wan3.0')
    expect(onCreate.mock.calls[0]?.[0].batchWorkflow?.modelConfig?.videoGenerateAudio).toBe(true)
  })
})
