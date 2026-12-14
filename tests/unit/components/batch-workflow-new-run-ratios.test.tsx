// @vitest-environment happy-dom
import { act } from 'react'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiFetchMock = vi.hoisted(() => vi.fn())
const fetchAllWorksMock = vi.hoisted(() => vi.fn())
const routerMock = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }))

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(''),
}))

vi.mock('@/i18n/navigation', () => ({
  Link: ({ children, ...rest }: { children: ReactNode } & Record<string, unknown>) => <a href="#link" {...rest}>{children}</a>,
  useRouter: () => routerMock,
}))

vi.mock('@/components/frameos/FosShell', () => ({
  FosShell: ({ children }: { children: ReactNode }) => <div data-testid="fos-shell">{children}</div>,
  rememberProjectCreationMode: vi.fn(),
}))

vi.mock('@/components/frameos/works/fetch-all-works', () => ({
  fetchAllWorks: (...args: unknown[]) => fetchAllWorksMock(...args),
}))

vi.mock('@/components/frameos/ViewportDialogLayer', () => ({
  ViewportDialogLayer: ({ children }: { children: ReactNode }) => <div data-testid="dialog-layer">{children}</div>,
}))

vi.mock('@/components/ui/viewport-popover', () => ({
  ViewportPopover: ({ children, ...rest }: { children: ReactNode } & Record<string, unknown>) => (
    <div data-testid="viewport-popover" {...rest}>{children}</div>
  ),
}))

vi.mock('@/components/ui/icons', () => ({
  AppIcon: ({ name }: { name: string }) => <span data-icon={name} />,
}))

vi.mock('@/components/media/MediaImage', () => ({
  MediaImage: () => <div data-testid="media-image" />,
}))

vi.mock('@/lib/api-fetch', () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}))

vi.mock('@/lib/ui/feedback', () => ({
  confirmAction: vi.fn(async () => true),
}))

vi.mock('@/lib/projects/change-client', () => ({
  notifyProjectChanged: vi.fn(),
}))

vi.mock('@/lib/frameos/multipart-upload-client', () => ({
  isUploadCancelledError: () => false,
  uploadVideoMaterialWithMultipart: vi.fn(),
}))

vi.mock('@/components/batch-workflow/stages/Stage1ScriptAnalysisView', () => ({
  Stage1ScriptAnalysisView: () => <div data-testid="stage1-view" />,
}))
vi.mock('@/components/batch-workflow/stages/Stage2ScriptRewriteView', () => ({
  Stage2ScriptRewriteView: () => <div data-testid="stage2-view" />,
}))
vi.mock('@/components/batch-workflow/stages/Stage3AssetsLookbookView', () => ({
  Stage3AssetsLookbookView: () => <div data-testid="stage3-view" />,
}))
vi.mock('@/components/batch-workflow/stages/Stage4StoryboardView', () => ({
  Stage4StoryboardView: () => <div data-testid="stage4-view" />,
}))
vi.mock('@/components/batch-workflow/stages/Stage5ScreeningRoomView', () => ({
  Stage5ScreeningRoomView: () => <div data-testid="stage5-view" />,
}))
vi.mock('@/components/batch-workflow/SkillRefinementDock', () => ({
  SkillRefinementDock: () => null,
}))
vi.mock('@/components/batch-workflow/SkillLibraryModal', () => ({
  SkillLibraryModal: () => null,
}))
vi.mock('@/components/batch-workflow/WorkflowActionBar', () => ({
  WorkflowActionBar: () => null,
}))
vi.mock('@/components/batch-workflow/VisualStylePickerModal', () => ({
  VisualStylePickerModal: () => null,
}))
vi.mock('@/components/batch-workflow/WorkflowSourceInput', () => ({
  WorkflowSourceInput: ({ onScriptChange, onModeChange }: {
    onScriptChange?: (s: string) => void
    onModeChange?: (mode: 'video' | 'script') => void
  }) => (
    <div data-testid="wf-source-input">
      <button type="button" data-testid="mock-switch-script" onClick={() => onModeChange?.('script')}>script</button>
      <textarea data-testid="mock-script-textarea" onChange={(e) => onScriptChange?.(e.target.value)} />
    </div>
  ),
}))

import { BatchWorkflowClient } from '@/components/batch-workflow/BatchWorkflowClient'
import { DEFAULT_WORKFLOW_MODEL_CONFIG } from '@/lib/batch-workflow/types'

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

const GEN_CONFIG = {
  videoUnderstandingModels: [
    { modelKey: 'doubao-seed-2-1-pro', name: '豆包 Seed 2.1 Pro', available: true },
  ],
  textModels: [
    { modelKey: 'nori::nori-deepseek', name: 'DeepSeek Flash', available: true },
  ],
  imageModels: [
    {
      modelKey: 'nori::nori-image-pro',
      name: 'Nori Image Pro',
      available: true,
      unitPriceCny: 0.3,
      options: { aspectRatio: ['16:9', '9:16', '21:9', '4:3', '3:4', '1:1'] },
    },
    {
      modelKey: 'bopbop::gpt-image-2.5',
      name: 'GPT Image 2.5',
      available: true,
      unitPriceCny: 0.2,
      options: { aspectRatio: ['1:1', '3:2', '2:3', '16:9', '9:16', '4:3', '3:4'] },
    },
  ],
  videoModels: [
    {
      modelKey: 'nori::wan3.0',
      name: 'Wan 3.0',
      available: true,
      supportsAdaptiveAspectRatio: false,
      options: { aspectRatio: ['16:9', '9:16', '3:4', '4:3', '1:1'] },
    },
    {
      modelKey: 'nori::norivideo2.5',
      name: 'Seedance 2.5 Legacy',
      available: true,
      supportsAdaptiveAspectRatio: true,
      options: { aspectRatio: ['16:9', '9:16', 'adaptive'] },
    },
    {
      modelKey: 'bopbop::seedance2.5',
      name: 'Seedance 2.5',
      available: true,
      supportsAdaptiveAspectRatio: false,
      options: { aspectRatio: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'] },
    },
  ],
}

const TEMPLATE_LIST = [
  {
    id: 'tpl-default',
    userId: null,
    isBuiltin: true,
    slug: 'short-drama-commerce-v2',
    name: '短剧带货',
    track: 'short_drama_commerce',
    description: '默认模板',
    isDefault: true,
    stages: [
      { stage: 'script_analysis', label: 'S1', skillSlug: 'sa-1', gateMode: 'manual_review', enabled: true, options: {} },
      { stage: 'script_rewrite', label: 'S2', skillSlug: 'rw-1', gateMode: 'manual_review', enabled: true, options: {} },
      { stage: 'asset_extraction', label: 'S3', skillSlug: 'ae-1', gateMode: 'manual_review', enabled: true, options: {} },
      { stage: 'storyboard', label: 'S4', skillSlug: 'sb-1', gateMode: 'manual_review', enabled: true, options: {} },
      { stage: 'video_gen', label: 'S5', skillSlug: '', gateMode: 'auto', enabled: true, options: {} },
    ],
    createdAt: '',
    updatedAt: '',
  },
]

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  apiFetchMock.mockReset()
  fetchAllWorksMock.mockReset()
  routerMock.push.mockReset()
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function flushRender() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function changeSelect(select: HTMLSelectElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    setter?.call(select, value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

describe('BatchWorkflowClient separate image (16:9) & video (9:16) ratios', () => {
  it('renders separate image & video ratio controls in standalone creation modal and submits both to POST /api/projects', async () => {
    fetchAllWorksMock.mockResolvedValue({
      works: [{ id: 'work-1', name: '主力项目', canCreateProjects: true, virtual: false, projects: [] }],
    })
    apiFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/api/batch-workflow/skills')) return jsonResponse({ skills: [] })
      if (url.includes('/api/batch-workflow/templates')) return jsonResponse({ templates: TEMPLATE_LIST })
      if (url.includes('/api/batch-workflow/runs') && (!init?.method || init.method === 'GET')) {
        return jsonResponse({ runs: [] })
      }
      if (url.includes('/api/frameos/generation-config')) return jsonResponse(GEN_CONFIG)
      if (url === '/api/projects' && init?.method === 'POST') {
        return jsonResponse({ project: { id: 'created-proj-1' } })
      }
      return jsonResponse({})
    })

    await act(async () => {
      root.render(<BatchWorkflowClient />)
    })
    await flushRender()

    // Enter pasted script in empty hero to open the creation modal
    act(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="mock-switch-script"]')?.click()
    })
    const scriptArea = host.querySelector<HTMLTextAreaElement>('[data-testid="mock-script-textarea"]')!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      setter?.call(scriptArea, '第一场：客厅带货开场')
      scriptArea.dispatchEvent(new Event('input', { bubbles: true }))
      scriptArea.dispatchEvent(new Event('change', { bubbles: true }))
    })
    act(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="wf-empty-use-script"]')?.click()
    })

    const modal = host.querySelector('[data-testid="wf-create-modal"]')
    expect(modal).not.toBeNull()

    const imageModelSelect = host.querySelector<HTMLSelectElement>('[data-testid="bw-new-run-image-model"]')!
    const videoModelSelect = host.querySelector<HTMLSelectElement>('[data-testid="bw-new-run-video-model"]')!
    const imageSelect = host.querySelector<HTMLSelectElement>('[data-testid="bw-new-run-image-aspect-ratio"]')!
    const videoSelect = host.querySelector<HTMLSelectElement>('[data-testid="bw-new-run-video-aspect-ratio"]')!
    expect(imageSelect.value).toBe('16:9')
    expect(Array.from(imageSelect.options)[0]?.value).toBe('16:9')
    expect(Array.from(imageSelect.options).map((o) => o.value)).not.toContain('21:9')
    expect(videoSelect.value).toBe('9:16')
    expect(Array.from(videoSelect.options).map((o) => o.value)).not.toContain('adaptive')

    // Switch to 21:9-capable image model, pick 21:9, switch back to gpt-image-2.5 -> clamps to 16:9 independently
    changeSelect(imageModelSelect, 'nori::nori-image-pro')
    expect(Array.from(imageSelect.options).map((o) => o.value)).toContain('21:9')
    changeSelect(imageSelect, '21:9')
    expect(imageSelect.value).toBe('21:9')
    changeSelect(imageModelSelect, 'bopbop::gpt-image-2.5')
    expect(imageSelect.value).toBe('16:9')
    expect(videoSelect.value).toBe('9:16')

    // Switch to adaptive-capable video model, pick adaptive, switch to bopbop::seedance2.5 -> clamps to 9:16 independently
    changeSelect(videoModelSelect, 'nori::norivideo2.5')
    expect(Array.from(videoSelect.options).map((o) => o.value)).toContain('adaptive')
    changeSelect(videoSelect, 'adaptive')
    expect(videoSelect.value).toBe('adaptive')
    changeSelect(videoModelSelect, 'bopbop::seedance2.5')
    expect(videoSelect.value).toBe('9:16')
    expect(imageSelect.value).toBe('16:9')

    // Change ratios independently and verify submitted payload
    changeSelect(imageSelect, '3:4')
    changeSelect(videoSelect, '16:9')
    expect(imageSelect.value).toBe('3:4')
    expect(videoSelect.value).toBe('16:9')

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="wf-create-submit"]')?.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    const postCall = apiFetchMock.mock.calls.find(
      ([url, init]) => url === '/api/projects' && (init as RequestInit | undefined)?.method === 'POST',
    )
    expect(postCall).toBeDefined()
    const form = (postCall?.[1] as RequestInit).body as FormData
    const batchWorkflow = JSON.parse(String(form.get('batchWorkflow'))) as {
      modelConfig: { imageAspectRatio?: string; videoAspectRatio?: string }
    }
    expect(form.get('videoRatio')).toBe('16:9')
    expect(batchWorkflow.modelConfig.imageAspectRatio).toBe('3:4')
    expect(batchWorkflow.modelConfig.videoAspectRatio).toBe('16:9')
  })

  it('shows image 16:9 in header control chip and passes both imageAspectRatio & videoAspectRatio to POST /api/batch-workflow/runs', async () => {
    const existingRun = {
      id: 'run-existing-1',
      projectId: 'proj-existing-1',
      templateId: 'tpl-default',
      templateSnapshot: {
        id: 'tpl-default',
        name: '短剧带货',
        slug: 'short-drama-commerce-v2',
        track: 'short_drama_commerce',
        stages: TEMPLATE_LIST[0].stages,
        modelConfig: {
          ...DEFAULT_WORKFLOW_MODEL_CONFIG,
          imageModelKey: 'bopbop::gpt-image-2.5',
          videoModelKey: 'nori::wan3.0',
        },
        stageParams: {},
      },
      title: '首期批次',
      track: 'short_drama_commerce',
      runMode: 'gated',
      status: 'waiting_review',
      modelConfig: {
        ...DEFAULT_WORKFLOW_MODEL_CONFIG,
        imageModelKey: 'bopbop::gpt-image-2.5',
        videoModelKey: 'nori::wan3.0',
      },
      totalItems: 1,
      completedItems: 0,
      failedItems: 0,
      items: [{
        id: 'item-1',
        batchRunId: 'run-existing-1',
        index: 0,
        title: '条目 1',
        inputPayload: { sourceType: 'pasted_script', pastedScript: 'test', aspectRatio: '9:16' },
        currentStage: 'script_analysis',
        status: 'waiting_review',
        stageStates: {
          script_analysis: { status: 'waiting_review', skillSlug: 'sa-1', skillVersion: 1 },
          script_rewrite: { status: 'pending', skillSlug: 'rw-1', skillVersion: 1 },
          asset_extraction: { status: 'pending', skillSlug: 'ae-1', skillVersion: 1 },
          storyboard: { status: 'pending', skillSlug: 'sb-1', skillVersion: 1 },
          video_gen: { status: 'pending', skillSlug: '', skillVersion: 1 },
        },
        stageOutputs: {},
        revision: 1,
        createdAt: '2026-12-06T00:00:00.000Z',
        updatedAt: '2026-12-06T00:00:00.000Z',
      }],
      createdAt: '2026-12-06T00:00:00.000Z',
      updatedAt: '2026-12-06T00:00:00.000Z',
    }

    apiFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/api/batch-workflow/skills')) return jsonResponse({ skills: [] })
      if (url.includes('/api/batch-workflow/templates')) return jsonResponse({ templates: TEMPLATE_LIST })
      if (url.startsWith('/api/batch-workflow/runs?')) return jsonResponse({ runs: [existingRun] })
      if (url === '/api/batch-workflow/runs/run-existing-1') return jsonResponse({ run: existingRun })
      if (url.includes('/api/frameos/generation-config')) return jsonResponse(GEN_CONFIG)
      if (url === '/api/projects/proj-existing-1') {
        return jsonResponse({ project: { id: 'proj-existing-1', name: '既有作品' } })
      }
      if (url === '/api/batch-workflow/runs' && init?.method === 'POST') {
        return jsonResponse({ run: existingRun })
      }
      return jsonResponse({})
    })

    await act(async () => {
      root.render(<BatchWorkflowClient projectId="proj-existing-1" />)
    })
    await flushRender()

    const imageChip = host.querySelector<HTMLButtonElement>('[data-testid="wf-control-image"]')
    const videoChip = host.querySelector<HTMLButtonElement>('[data-testid="wf-control-video"]')
    expect(imageChip?.textContent).toContain('16:9')
    expect(videoChip?.textContent).toContain('9:16')

    // Also verify modelSlots menu displays image 16:9 cleanly
    act(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="wf-control-more-models"]')?.click()
    })
    const menuItems = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    const imageSlotRow = menuItems.find((b) => b.textContent?.includes('生图'))
    expect(imageSlotRow?.textContent).toContain('16:9')

    // Open run switcher -> click "新建批次"
    act(() => {
      host.querySelector<HTMLButtonElement>('.wf-run-switcher')?.click()
    })
    const newBatchBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('新建批次'),
    )
    expect(newBatchBtn).toBeDefined()
    act(() => {
      newBatchBtn?.click()
    })

    const imageSelect = host.querySelector<HTMLSelectElement>('[data-testid="bw-new-run-image-aspect-ratio"]')!
    const videoSelect = host.querySelector<HTMLSelectElement>('[data-testid="bw-new-run-video-aspect-ratio"]')!
    expect(imageSelect.value).toBe('16:9')
    expect(videoSelect.value).toBe('9:16')

    changeSelect(imageSelect, '1:1')
    changeSelect(videoSelect, '9:16')

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="wf-create-submit"]')?.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    const postRunCall = apiFetchMock.mock.calls.find(
      ([url, init]) => url === '/api/batch-workflow/runs' && (init as RequestInit | undefined)?.method === 'POST',
    )
    expect(postRunCall).toBeDefined()
    const body = JSON.parse(String((postRunCall?.[1] as RequestInit).body)) as {
      modelConfig: { imageAspectRatio?: string; videoAspectRatio?: string }
    }
    expect(body.modelConfig.imageAspectRatio).toBe('1:1')
    expect(body.modelConfig.videoAspectRatio).toBe('9:16')
  })
})
