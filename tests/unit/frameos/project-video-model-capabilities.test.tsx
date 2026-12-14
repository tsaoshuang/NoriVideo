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

vi.mock('@/lib/projects/change-client', () => ({
  notifyProjectChanged: vi.fn(),
}))

vi.mock('@/components/ui/icons', () => ({
  AppIcon: ({ name }: { name: string }) => <span data-icon={name} />,
}))

vi.mock('@/components/frameos/ViewportDialogLayer', () => ({
  ViewportDialogLayer: ({ children }: { children: ReactNode }) => <div data-testid="dialog-layer">{children}</div>,
}))

vi.mock('@/components/frameos/ProjectDownloadDirectory', () => ({
  ProjectDownloadDirectory: () => null,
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
import { FosProjectModelConfigDialog } from '@/components/frameos/FosProjectModelConfigDialog'

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  apiFetchMock.mockReset()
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

describe('CreateProjectDialog & FosProjectModelConfigDialog dynamic video model capabilities', () => {
  it('dynamically filters and clamps CreateProjectDialog video resolutions & capabilities on model switch', async () => {
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/api/batch-workflow/templates')) return jsonResponse({ templates: [] })
      if (url.includes('/api/batch-workflow/skills')) return jsonResponse({ skills: [] })
      if (url.includes('/api/frameos/generation-config')) {
        return jsonResponse({
          textModels: [{ modelKey: 'nori::nori-deepseek', name: 'DeepSeek', available: true }],
          imageModels: [{ modelKey: 'nori::nori-image-fast', name: 'Nori Image', available: true }],
          videoModels: [
            {
              modelKey: 'nori::wan3.0',
              name: 'Wan 3.0',
              available: true,
              firstLastFrame: true,
              supportGenerateAudio: true,
              options: {
                aspectRatio: ['9:16', '16:9'],
                resolution: ['480p', '720p', '1080p', '4k'],
                duration: [5, 10],
              },
            },
            {
              modelKey: 'kuaizi::happyhorse-1.0-i2v',
              name: 'HappyHorse I2V',
              available: true,
              firstLastFrame: false,
              supportGenerateAudio: false,
              options: {
                aspectRatio: ['16:9'],
                resolution: ['720p', '1080p'],
                duration: [5],
              },
            },
            {
              modelKey: 'bopbop::seedance2.5-flash',
              name: 'Seedance 2.5 Flash',
              available: true,
              firstLastFrame: false,
              supportGenerateAudio: false,
              supportsFirstFrame: false,
              options: {
                aspectRatio: ['9:16', '16:9'],
                resolution: ['480p', '720p'],
                duration: [4, 5, 10],
              },
            },
          ],
        })
      }
      return jsonResponse({})
    })

    const onCreate = vi.fn<(draft: CreateProjectDraft) => Promise<boolean>>(async () => true)
    await act(async () => {
      root.render(<CreateProjectDialog workName="测试" onClose={vi.fn()} onCreate={onCreate} />)
    })
    await flushRender()

    const videoModelSelect = host.querySelector<HTMLSelectElement>('[data-testid="cpd-video-model"]')!
    const videoRatioSelect = host.querySelector<HTMLSelectElement>('[data-testid="cpd-video-aspect-ratio"]')!
    const videoResSelect = host.querySelector<HTMLSelectElement>('[data-testid="cpd-video-resolution"]')!

    expect(Array.from(videoResSelect.options).map((o) => o.value)).toEqual(['480p', '720p', '1080p', '4k'])
    changeSelect(videoResSelect, '4k')
    expect(videoResSelect.value).toBe('4k')

    // Switch to HappyHorse I2V (only 16:9 and 720p/1080p) -> clamps 9:16->16:9 and 4k->720p
    changeSelect(videoModelSelect, 'kuaizi::happyhorse-1.0-i2v')
    expect(Array.from(videoRatioSelect.options).map((o) => o.value)).toEqual(['16:9'])
    expect(videoRatioSelect.value).toBe('16:9')
    expect(Array.from(videoResSelect.options).map((o) => o.value)).toEqual(['720p', '1080p'])
    expect(videoResSelect.value).toBe('720p')

    // Switch to 1080p then switch to Seedance 2.5 Flash (only 480p/720p) -> clamps 1080p->480p
    changeSelect(videoResSelect, '1080p')
    changeSelect(videoModelSelect, 'bopbop::seedance2.5-flash')
    expect(Array.from(videoResSelect.options).map((o) => o.value)).toEqual(['480p', '720p'])
    expect(videoResSelect.value).toBe('480p')

    setInputValue(host.querySelector<HTMLInputElement>('input[aria-label="作品名称"]')!, '动态分辨率作品')
    await act(async () => {
      host.querySelector<HTMLFormElement>('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await Promise.resolve()
    })

    expect(onCreate).toHaveBeenCalledTimes(1)
    const submitted = onCreate.mock.calls[0]?.[0] as CreateProjectDraft
    expect(submitted.videoResolution).toBe('480p')
    expect(submitted.batchWorkflow?.modelConfig?.videoModelKey).toBe('bopbop::seedance2.5-flash')
    expect(submitted.batchWorkflow?.modelConfig?.videoResolution).toBe('480p')
    expect(submitted.batchWorkflow?.modelConfig?.videoGenerateAudio).toBe(false)
    expect(submitted.batchWorkflow?.modelConfig?.videoInputMode).toBe('text')
  })

  it('dynamically filters and clamps FosProjectModelConfigDialog video ratios & resolutions on load and switch', async () => {
    const patchPayloads: Array<Record<string, unknown>> = []
    apiFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/user/models') {
        return jsonResponse({
          text: [{ value: 'nori::nori-deepseek', label: 'DeepSeek' }],
          image: [{ value: 'nori::nori-image-fast', label: 'Nori Image' }],
          video: [
            {
              value: 'bopbop::seedance2.5',
              label: 'Seedance 2.5',
              capabilities: {
                video: {
                  resolutionOptions: ['480p', '720p', '1080p', '4k'],
                  durationOptions: [4, 5, 10, 15],
                  firstlastframe: false,
                  supportGenerateAudio: false,
                },
              },
            },
            {
              value: 'bopbop::seedance2.5-flash',
              label: 'Seedance 2.5 Flash',
              capabilities: {
                video: {
                  resolutionOptions: ['480p', '720p'],
                  durationOptions: [4, 5, 10],
                  firstlastframe: false,
                  supportGenerateAudio: false,
                },
              },
            },
            {
              value: 'kuaizi::happyhorse-1.0-i2v',
              label: 'HappyHorse I2V',
              capabilities: {
                video: {
                  aspectRatioOptions: ['16:9'],
                  resolutionOptions: ['720p', '1080p'],
                  durationOptions: [5],
                  firstlastframe: false,
                  supportGenerateAudio: false,
                },
              },
            },
          ],
        })
      }
      if (url === '/api/novel-promotion/proj-1' && (!init || init.method === undefined)) {
        return jsonResponse({
          modelConfig: {
            analysisModel: 'nori::nori-deepseek',
            characterModel: 'nori::nori-image-fast',
            locationModel: 'nori::nori-image-fast',
            editModel: 'nori::nori-image-fast',
            videoModel: 'bopbop::seedance2.5',
          },
          projectStyle: 'live-action',
          targetAudience: 'global-platform',
          videoRatio: '9:16',
          videoResolution: '4K',
          episodeDurationMode: 'per-episode',
          episodeDurationValue: 120,
          artStylePrompt: '',
        })
      }
      if (url === '/api/projects/proj-1') {
        return jsonResponse({ project: { name: '测试作品', description: '' } })
      }
      if (url === '/api/novel-promotion/proj-1' && init?.method === 'PATCH') {
        patchPayloads.push(JSON.parse(String(init.body)))
        return jsonResponse({ project: { id: 'proj-1' } })
      }
      return jsonResponse({})
    })

    await act(async () => {
      root.render(<FosProjectModelConfigDialog projectId="proj-1" open onClose={vi.fn()} />)
    })
    await flushRender()

    const ratioSelect = Array.from(host.querySelectorAll<HTMLSelectElement>('select')).find(
      (sel) => sel.closest('label')?.textContent?.includes('视频比例'),
    )!
    const resolutionSelect = Array.from(host.querySelectorAll<HTMLSelectElement>('select')).find(
      (sel) => sel.closest('label')?.textContent?.includes('视频分辨率'),
    )!
    const videoModelSelect = host.querySelector<HTMLSelectElement>('select[aria-label="分镜视频"]')!

    expect(Array.from(resolutionSelect.options).map((o) => o.value)).toEqual(['480p', '720p', '1080p', '4K'])
    expect(resolutionSelect.value).toBe('4K')

    // Switch to seedance2.5-flash -> 4K clamps to 480p and options shrink to 480p/720p
    changeSelect(videoModelSelect, 'bopbop::seedance2.5-flash')
    expect(Array.from(resolutionSelect.options).map((o) => o.value)).toEqual(['480p', '720p'])
    expect(resolutionSelect.value).toBe('480p')

    // Switch to HappyHorse I2V -> 9:16 clamps to 16:9 and 480p clamps to 720p
    changeSelect(videoModelSelect, 'kuaizi::happyhorse-1.0-i2v')
    expect(Array.from(ratioSelect.options).map((o) => o.value)).toEqual(['16:9'])
    expect(ratioSelect.value).toBe('16:9')
    expect(Array.from(resolutionSelect.options).map((o) => o.value)).toEqual(['720p', '1080p'])
    expect(resolutionSelect.value).toBe('720p')

    const saveBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.includes('保存作品'),
    )!
    await act(async () => {
      saveBtn.click()
      await Promise.resolve()
    })

    expect(patchPayloads).toHaveLength(1)
    expect(patchPayloads[0]).toMatchObject({
      videoModel: 'kuaizi::happyhorse-1.0-i2v',
      videoRatio: '16:9',
      videoResolution: '720p',
    })
  })
})
