// @vitest-environment happy-dom
import { act } from 'react'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiFetchMock = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>())
const confirmActionMock = vi.hoisted(() => vi.fn<() => Promise<boolean>>(async () => true))

vi.mock('@/lib/api-fetch', () => ({
  apiFetch: (url: string, init?: RequestInit) => apiFetchMock(url, init),
}))

vi.mock('@/lib/ui/feedback', () => ({
  confirmAction: () => confirmActionMock(),
}))

vi.mock('@/components/ui/icons', () => ({
  AppIcon: ({ name }: { name: string }) => <span data-icon={name} />,
}))

vi.mock('@/components/frameos/ViewportDialogLayer', () => ({
  ViewportDialogLayer: ({ children }: { children: ReactNode }) => <div data-testid="dialog-layer">{children}</div>,
}))

vi.mock('@/components/batch-workflow/VisualStylePickerModal', () => ({
  VisualStylePickerModal: () => null,
}))

vi.mock('@/components/batch-workflow/WorkflowSourceInput', () => ({
  WorkflowSourceInput: () => <div data-testid="wf-source-input" />,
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

import { CreateProjectDialog, type CreateProjectDraft } from '@/components/frameos/CreateProjectDialog'

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

const TEMPLATES_PAYLOAD = {
  templates: [
    {
      id: 'tpl-commerce',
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
    {
      id: 'tpl-film',
      userId: null,
      isBuiltin: true,
      slug: 'film-style-remake-v1',
      name: '影视横屏模板',
      track: 'film_style_remake',
      description: '影视横屏',
      isDefault: false,
      stages: [
        { stage: 'script_analysis', label: 'S1', skillSlug: 'sa-1', gateMode: 'manual_review', enabled: true, options: {} },
        { stage: 'script_rewrite', label: 'S2', skillSlug: 'rw-film', gateMode: 'manual_review', enabled: true, options: {} },
        { stage: 'asset_extraction', label: 'S3', skillSlug: 'ae-1', gateMode: 'manual_review', enabled: true, options: {} },
        { stage: 'storyboard', label: 'S4', skillSlug: 'sb-1', gateMode: 'manual_review', enabled: true, options: {} },
        { stage: 'video_gen', label: 'S5', skillSlug: '', gateMode: 'auto', enabled: true, options: { aspectRatio: '16:9' } },
      ],
      createdAt: '',
      updatedAt: '',
    },
  ],
}

const GEN_CONFIG_PAYLOAD = {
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
      options: { aspectRatio: ['16:9', '9:16', '1:1', 'adaptive'] },
    },
    {
      modelKey: 'bopbop::seedance2.5',
      name: 'Seedance 2.5 (BopBop)',
      available: true,
      supportsAdaptiveAspectRatio: false,
      options: { aspectRatio: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'] },
    },
  ],
  defaults: {
    textModel: 'nori::nori-deepseek',
    imageModel: 'bopbop::gpt-image-2.5',
    videoModel: 'nori::wan3.0',
  },
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  apiFetchMock.mockReset()
  apiFetchMock.mockImplementation(async (url: string) => {
    if (url.includes('/api/batch-workflow/templates')) return jsonResponse(TEMPLATES_PAYLOAD)
    if (url.includes('/api/batch-workflow/skills')) return jsonResponse({ skills: [] })
    if (url.includes('/api/frameos/generation-config')) return jsonResponse(GEN_CONFIG_PAYLOAD)
    return jsonResponse({})
  })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function flushRender() {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve()
    }
  })
}

function changeSelect(select: HTMLSelectElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    setter?.call(select, value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

function setInputValue(input: HTMLInputElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

describe('CreateProjectDialog separate image & video aspect ratio controls (batch_workflow)', () => {
  it('defaults imageAspectRatio to 16:9 (first option) and videoAspectRatio to 9:16 independently', async () => {
    const onCreate = vi.fn<(draft: CreateProjectDraft) => Promise<boolean>>(async () => true)
    await act(async () => {
      root.render(
        <CreateProjectDialog
          workName="测试项目"
          onClose={vi.fn()}
          onCreate={onCreate}
        />,
      )
    })
    await flushRender()

    const imageSelect = host.querySelector<HTMLSelectElement>('[data-testid="cpd-image-aspect-ratio"]')!
    const videoSelect = host.querySelector<HTMLSelectElement>('[data-testid="cpd-video-aspect-ratio"]')!
    expect(imageSelect).not.toBeNull()
    expect(videoSelect).not.toBeNull()

    // Cheapest image model is gpt-image-2.5: 16:9 must still be first & selected; 21:9 excluded
    const imageValues = Array.from(imageSelect.options).map((o) => o.value)
    expect(imageValues[0]).toBe('16:9')
    expect(imageValues).not.toContain('21:9')
    expect(imageValues).toContain('3:2')
    expect(imageValues).toContain('2:3')
    expect(imageSelect.value).toBe('16:9')

    // Wan 3.0 default video model: 9:16 first & selected; no adaptive
    const videoValues = Array.from(videoSelect.options).map((o) => o.value)
    expect(videoValues[0]).toBe('9:16')
    expect(videoValues).not.toContain('adaptive')
    expect(videoSelect.value).toBe('9:16')

    // Fill project name and submit directly with defaults
    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="作品名称"]')!
    setInputValue(nameInput, '山药棒第 1 期')

    await act(async () => {
      host.querySelector<HTMLFormElement>('form')?.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      )
      await Promise.resolve()
    })

    expect(onCreate).toHaveBeenCalledTimes(1)
    const submitted = onCreate.mock.calls[0]?.[0] as CreateProjectDraft
    expect(submitted.creationMode).toBe('batch_workflow')
    expect(submitted.videoRatio).toBe('9:16')
    expect(submitted.batchWorkflow?.modelConfig?.imageAspectRatio).toBe('16:9')
    expect(submitted.batchWorkflow?.modelConfig?.videoAspectRatio).toBe('9:16')
  })

  it('allows independent image/video ratio selection and clamps per model capabilities without cross-clobbering', async () => {
    const onCreate = vi.fn<(draft: CreateProjectDraft) => Promise<boolean>>(async () => true)
    await act(async () => {
      root.render(
        <CreateProjectDialog
          workName="测试项目"
          onClose={vi.fn()}
          onCreate={onCreate}
        />,
      )
    })
    await flushRender()

    const imageModelSelect = host.querySelector<HTMLSelectElement>('[data-testid="cpd-image-model"]')!
    const videoModelSelect = host.querySelector<HTMLSelectElement>('[data-testid="cpd-video-model"]')!
    const imageSelect = host.querySelector<HTMLSelectElement>('[data-testid="cpd-image-aspect-ratio"]')!
    const videoSelect = host.querySelector<HTMLSelectElement>('[data-testid="cpd-video-aspect-ratio"]')!

    // Switch to Nori Image Pro (supports 21:9), pick 21:9, then switch back to gpt-image-2.5 -> clamps to 16:9
    changeSelect(imageModelSelect, 'nori::nori-image-pro')
    expect(Array.from(imageSelect.options).map((o) => o.value)).toContain('21:9')
    changeSelect(imageSelect, '21:9')
    expect(imageSelect.value).toBe('21:9')
    expect(videoSelect.value).toBe('9:16')

    changeSelect(imageModelSelect, 'bopbop::gpt-image-2.5')
    expect(imageSelect.value).toBe('16:9')
    expect(videoSelect.value).toBe('9:16')

    // Switch video model to legacy seedance (supports adaptive), pick adaptive, then switch to bopbop::seedance2.5 -> clamps to 9:16
    changeSelect(videoModelSelect, 'nori::norivideo2.5')
    expect(Array.from(videoSelect.options).map((o) => o.value)).toContain('adaptive')
    changeSelect(videoSelect, 'adaptive')
    expect(videoSelect.value).toBe('adaptive')

    changeSelect(videoModelSelect, 'bopbop::seedance2.5')
    expect(Array.from(videoSelect.options).map((o) => o.value)).not.toContain('adaptive')
    expect(videoSelect.value).toBe('9:16')

    // Set image=3:4 and video=16:9 independently, verify both survive submit without clobbering
    changeSelect(imageSelect, '3:4')
    changeSelect(videoSelect, '16:9')
    expect(imageSelect.value).toBe('3:4')
    expect(videoSelect.value).toBe('16:9')

    // Also switch to image=1:1 and video=9:16 to verify video does not overwrite image
    changeSelect(imageSelect, '3:2')
    changeSelect(videoSelect, '9:16')
    expect(imageSelect.value).toBe('3:2')
    expect(videoSelect.value).toBe('9:16')

    // Switch template with S5 aspectRatio=16:9 -> updates ONLY videoAspectRatio, preserves imageAspectRatio='3:2'
    const tplSelect = host.querySelector<HTMLSelectElement>('select[aria-label="工作流类型"]')!
    changeSelect(tplSelect, 'tpl-film')
    await flushRender()
    expect(imageSelect.value).toBe('3:2')
    expect(videoSelect.value).toBe('16:9')

    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="作品名称"]')!
    setInputValue(nameInput, '双比例独立提交')

    await act(async () => {
      host.querySelector<HTMLFormElement>('form')?.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      )
      await Promise.resolve()
    })

    expect(onCreate).toHaveBeenCalledTimes(1)
    const submitted = onCreate.mock.calls[0]?.[0] as CreateProjectDraft
    expect(submitted.videoRatio).toBe('16:9')
    expect(submitted.batchWorkflow?.modelConfig?.imageAspectRatio).toBe('3:2')
    expect(submitted.batchWorkflow?.modelConfig?.videoAspectRatio).toBe('16:9')
  })
})

const PROD_OVERLAID_TEMPLATES_PAYLOAD = {
  templates: [
    {
      id: 'builtin-template:short-drama-commerce-v2',
      userId: null,
      isBuiltin: true,
      slug: 'short-drama-commerce-v2',
      name: '短剧带货',
      track: 'short_drama_commerce',
      description: '默认模板',
      isDefault: true,
      stages: [
        { stage: 'script_analysis', label: 'S1 解析', skillSlug: 'sa-commerce-viral-deconstruct', gateMode: 'manual_review', enabled: true, options: {} },
        { stage: 'script_rewrite', label: 'S2 洗稿', skillSlug: 'rw-jike-shootable-drama', gateMode: 'manual_review', enabled: true, options: {} },
        { stage: 'asset_extraction', label: 'S3 资产', skillSlug: 'ae-commerce-product-cast', gateMode: 'manual_review', enabled: true, options: {} },
        { stage: 'storyboard', label: 'S4 分镜', skillSlug: 'sb-seedance-fast-commerce', gateMode: 'manual_review', enabled: true, options: {} },
        { stage: 'video_gen', label: 'S5 视频', skillSlug: '', gateMode: 'auto', enabled: true, options: {} },
      ],
      createdAt: '',
      updatedAt: '',
    },
  ],
}

const S2_SKILLS_LIST = [
  {
    id: 'sk-rw-jike',
    userId: 'ws-1',
    isBuiltin: false,
    slug: 'rw-jike-shootable-drama',
    name: '即刻可拍短剧洗稿',
    track: 'short_drama_commerce',
    stage: 'script_rewrite',
    version: 1,
    parentSkillId: null,
    changeNote: null,
    isDefault: true,
    description: null,
    createdAt: '',
    updatedAt: '',
  },
  {
    id: 'builtin-skill:rw-commerce-twist-hook',
    userId: null,
    isBuiltin: true,
    slug: 'rw-commerce-twist-hook',
    name: '反转钩子洗稿',
    track: 'short_drama_commerce',
    stage: 'script_rewrite',
    version: 1,
    parentSkillId: null,
    changeNote: null,
    isDefault: false,
    description: null,
    createdAt: '',
    updatedAt: '',
  },
]

async function submitForm() {
  await act(async () => {
    host.querySelector<HTMLFormElement>('form')?.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    )
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve()
    }
  })
}

function openAdvancedDetails() {
  act(() => {
    const advancedDetails = host.querySelector<HTMLDetailsElement>('[data-testid="bw-cp-more"]')
    if (advancedDetails) advancedDetails.open = true
  })
}

describe('CreateProjectDialog S2 stageSkillOverrides RBAC & fallback->live sync', () => {
  it('syncs same-id fallback->live template S2 default, hides S2 selector for non-admin, and omits stageSkillOverrides', async () => {
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/api/batch-workflow/templates')) return jsonResponse(PROD_OVERLAID_TEMPLATES_PAYLOAD)
      if (url.includes('/api/batch-workflow/skills')) return jsonResponse({ skills: S2_SKILLS_LIST, canManageSkills: false })
      if (url.includes('/api/frameos/generation-config')) return jsonResponse(GEN_CONFIG_PAYLOAD)
      return jsonResponse({})
    })

    const onCreate = vi.fn<(draft: CreateProjectDraft) => Promise<boolean>>(async () => true)
    await act(async () => {
      root.render(
        <CreateProjectDialog
          workName="测试项目"
          canManageSkills={false}
          onClose={vi.fn()}
          onCreate={onCreate}
        />,
      )
    })
    await flushRender()

    openAdvancedDetails()
    expect(host.querySelector('select[aria-label="改编风格"]')).toBeNull()

    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="作品名称"]')!
    setInputValue(nameInput, '个人账号新建项目')

    await submitForm()

    expect(onCreate).toHaveBeenCalledTimes(1)
    const submitted = onCreate.mock.calls[0]?.[0] as CreateProjectDraft
    expect(submitted.batchWorkflow?.templateId).toBe('builtin-template:short-drama-commerce-v2')
    expect(submitted.batchWorkflow?.stageSkillOverrides).toBeUndefined()
  })

  it('does not emit stageSkillOverrides on fast submit before templates resolve', async () => {
    let resolveTemplates!: (res: Response) => void
    const pendingTemplates = new Promise<Response>((resolve) => {
      resolveTemplates = resolve
    })

    apiFetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/api/batch-workflow/templates')) return pendingTemplates
      if (url.includes('/api/batch-workflow/skills')) return jsonResponse({ skills: S2_SKILLS_LIST, canManageSkills: false })
      if (url.includes('/api/frameos/generation-config')) return jsonResponse(GEN_CONFIG_PAYLOAD)
      return jsonResponse({})
    })

    const onCreate = vi.fn<(draft: CreateProjectDraft) => Promise<boolean>>(async () => true)
    await act(async () => {
      root.render(
        <CreateProjectDialog
          workName="测试项目"
          onClose={vi.fn()}
          onCreate={onCreate}
        />,
      )
    })

    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="作品名称"]')!
    setInputValue(nameInput, '极速提交项目')

    await submitForm()

    expect(onCreate).toHaveBeenCalledTimes(1)
    const submitted = onCreate.mock.calls[0]?.[0] as CreateProjectDraft
    expect(submitted.batchWorkflow?.templateId).toBe('builtin-template:short-drama-commerce-v2')
    expect(submitted.batchWorkflow?.stageSkillOverrides).toBeUndefined()

    await act(async () => {
      resolveTemplates(jsonResponse(PROD_OVERLAID_TEMPLATES_PAYLOAD))
      for (let i = 0; i < 6; i += 1) {
        await Promise.resolve()
      }
    })
  })

  it('allows admin to explicitly select another S2 skill while emitting none when default is kept', async () => {
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/api/batch-workflow/templates')) return jsonResponse(PROD_OVERLAID_TEMPLATES_PAYLOAD)
      if (url.includes('/api/batch-workflow/skills')) return jsonResponse({ skills: S2_SKILLS_LIST, canManageSkills: true })
      if (url.includes('/api/frameos/generation-config')) return jsonResponse(GEN_CONFIG_PAYLOAD)
      return jsonResponse({})
    })

    const onCreate = vi.fn<(draft: CreateProjectDraft) => Promise<boolean>>(async () => false)
    await act(async () => {
      root.render(
        <CreateProjectDialog
          workName="测试项目"
          canManageSkills={true}
          onClose={vi.fn()}
          onCreate={onCreate}
        />,
      )
    })
    await flushRender()

    openAdvancedDetails()
    const s2Select = host.querySelector<HTMLSelectElement>('select[aria-label="改编风格"]')!
    expect(s2Select).not.toBeNull()
    expect(s2Select.value).toBe('rw-jike-shootable-drama')

    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="作品名称"]')!
    setInputValue(nameInput, '管理员默认与覆盖验证')

    // 1. Leave default selected -> emits no stageSkillOverrides
    await submitForm()
    expect(onCreate).toHaveBeenCalledTimes(1)
    expect((onCreate.mock.calls[0]?.[0] as CreateProjectDraft).batchWorkflow?.stageSkillOverrides).toBeUndefined()

    // 2. Explicitly choose non-default S2 skill -> emits stageSkillOverrides
    changeSelect(s2Select, 'rw-commerce-twist-hook')
    await submitForm()
    expect(onCreate).toHaveBeenCalledTimes(2)
    expect((onCreate.mock.calls[1]?.[0] as CreateProjectDraft).batchWorkflow?.stageSkillOverrides).toEqual({
      script_rewrite: 'rw-commerce-twist-hook',
    })

    // 3. Switch back to default S2 skill -> emits no stageSkillOverrides
    changeSelect(s2Select, 'rw-jike-shootable-drama')
    await submitForm()
    expect(onCreate).toHaveBeenCalledTimes(3)
    expect((onCreate.mock.calls[2]?.[0] as CreateProjectDraft).batchWorkflow?.stageSkillOverrides).toBeUndefined()
  })

  it('defaults videoGenerateAudio: true when model metadata omits audio flag and disables it for bopbop::*', async () => {
    const onCreate = vi.fn<(draft: CreateProjectDraft) => Promise<boolean>>(async () => false)
    await act(async () => {
      root.render(
        <CreateProjectDialog
          workName="测试项目"
          onClose={vi.fn()}
          onCreate={onCreate}
        />,
      )
    })
    await flushRender()

    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="作品名称"]')!
    setInputValue(nameInput, '默认音频验证')

    await submitForm()
    expect(onCreate).toHaveBeenCalledTimes(1)
    const wanDraft = onCreate.mock.calls[0]?.[0] as CreateProjectDraft
    expect(wanDraft.batchWorkflow?.modelConfig?.videoModelKey).toBe('nori::wan3.0')
    expect(wanDraft.batchWorkflow?.modelConfig?.videoGenerateAudio).toBe(true)

    openAdvancedDetails()
    const videoModelSelect = host.querySelector<HTMLSelectElement>('select[data-testid="cpd-video-model"]')!
    changeSelect(videoModelSelect, 'bopbop::seedance2.5')

    await submitForm()
    expect(onCreate).toHaveBeenCalledTimes(2)
    const bopbopDraft = onCreate.mock.calls[1]?.[0] as CreateProjectDraft
    expect(bopbopDraft.batchWorkflow?.modelConfig?.videoModelKey).toBe('bopbop::seedance2.5')
    expect(bopbopDraft.batchWorkflow?.modelConfig?.videoGenerateAudio).toBe(false)
  })
})
