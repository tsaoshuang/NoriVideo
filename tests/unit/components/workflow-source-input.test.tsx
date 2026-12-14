// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  WorkflowSourceInput,
  resolveWorkflowSourceState,
  type WorkflowSourceInputProps,
} from '@/components/batch-workflow/WorkflowSourceInput'

vi.mock('@/components/ui/icons', () => ({ AppIcon: () => null }))

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render(overrides: Partial<WorkflowSourceInputProps> = {}) {
  const props: WorkflowSourceInputProps = {
    mode: 'video',
    video: null,
    script: '',
    onModeChange: vi.fn(),
    onPickFile: vi.fn(),
    onOpenLibrary: vi.fn(),
    onClearVideo: vi.fn(),
    onScriptChange: vi.fn(),
    ...overrides,
  }
  act(() => root.render(<WorkflowSourceInput {...props} />))
  return props
}

const state = () => host.querySelector('[data-testid="wf-source-input"]')?.getAttribute('data-state')
const click = (testId: string) => act(() => {
  host.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
})

describe('resolveWorkflowSourceState', () => {
  it('orders uploading > script > ready > error > dragover > empty', () => {
    const video = { title: 'a.mp4' }
    expect(resolveWorkflowSourceState({ mode: 'video', video: null })).toBe('empty')
    expect(resolveWorkflowSourceState({ mode: 'video', video: null, dragOver: true })).toBe('dragover')
    expect(resolveWorkflowSourceState({ mode: 'video', video: null, error: 'x', dragOver: true })).toBe('error')
    expect(resolveWorkflowSourceState({ mode: 'video', video })).toBe('ready')
    expect(resolveWorkflowSourceState({ mode: 'script', video })).toBe('script')
    expect(resolveWorkflowSourceState({ mode: 'video', video, uploading: true })).toBe('uploading')
  })
})

describe('WorkflowSourceInput', () => {
  it('renders the empty dropzone with only video upload and script upload links (no asset library)', () => {
    render()
    expect(state()).toBe('empty')
    expect(host.textContent).toContain('拖入参考视频')
    expect(host.querySelector('[data-testid="wf-source-pick"]')?.textContent).toBe('上传视频')
    expect(host.querySelector('[data-testid="wf-source-script"]')?.textContent).toBe('上传剧本')
    expect(host.querySelector('[data-testid="wf-source-library"]')).toBeNull()
    expect(host.textContent).not.toContain('资产库')
  })

  it('switches to script mode, imports a local .txt script file, rejects binary files, and switches back', async () => {
    const props = render()
    click('wf-source-script')
    expect(props.onModeChange).toHaveBeenCalledWith('script')

    const onScriptChange = vi.fn()
    const scriptProps = render({ mode: 'script', script: '你好', onScriptChange })
    expect(state()).toBe('script')
    expect(host.querySelector<HTMLTextAreaElement>('[data-testid="wf-source-script-input"]')?.value).toBe('你好')
    expect(host.querySelector('[data-testid="wf-source-script-upload"]')?.textContent).toBe('导入剧本文件')

    // Valid .txt file import
    const scriptFile = new File(['第一场：深夜天台反转对峙'], 'script.txt', { type: 'text/plain' })
    Object.defineProperty(scriptFile, 'text', { value: async () => '第一场：深夜天台反转对峙' })
    const fileInput = host.querySelector<HTMLInputElement>('[data-testid="wf-source-script-file"]')!
    await act(async () => {
      Object.defineProperty(fileInput, 'files', { value: [scriptFile], configurable: true })
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(onScriptChange).toHaveBeenCalledWith('第一场：深夜天台反转对峙')

    // Invalid binary file rejected inline
    const badFile = new File(['binary'], 'clip.mp4', { type: 'video/mp4' })
    await act(async () => {
      Object.defineProperty(fileInput, 'files', { value: [badFile], configurable: true })
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('.txt')

    click('wf-source-video')
    expect(scriptProps.onModeChange).toHaveBeenCalledWith('video')
  })

  it('shows the chosen video with its duration and lets the user replace it', () => {
    const props = render({ video: { title: '同款口播.mp4', durationSec: 42 } })
    expect(state()).toBe('ready')
    expect(host.textContent).toContain('同款口播.mp4')
    expect(host.textContent).toContain('0:42')
    click('wf-source-clear')
    expect(props.onClearVideo).toHaveBeenCalledTimes(1)
  })

  it('shows uploading and an inline error without extra chrome', () => {
    render({ uploading: true, video: { title: 'a.mp4' } })
    expect(state()).toBe('uploading')
    expect(host.textContent).toContain('上传中…')

    render({ error: '上传失败，再试一次' })
    expect(state()).toBe('error')
    expect(host.textContent).toContain('上传失败，再试一次')
  })

  it('shows byte-level progress bar, speed, ETA, and cancel button while uploading', () => {
    const onCancelUpload = vi.fn()
    render({
      uploading: true,
      uploadingFileName: '爆款原片.mp4',
      uploadProgress: {
        percent: 42,
        uploadedBytes: 210 * 1024 * 1024,
        totalBytes: 500 * 1024 * 1024,
        completedParts: 13,
        totalParts: 32,
        mode: 'direct',
        bytesPerSecond: 10 * 1024 * 1024,
        etaSeconds: 29,
        resumedParts: 4,
        phase: 'uploading',
      },
      onCancelUpload,
    })
    expect(state()).toBe('uploading')
    const bar = host.querySelector('[role="progressbar"]')
    expect(bar?.getAttribute('aria-valuenow')).toBe('42')
    expect(host.textContent).toContain('上传中 42%')
    expect(host.textContent).toContain('爆款原片.mp4')
    expect(host.textContent).toContain('10.0 MB/s')
    expect(host.textContent).toContain('约剩 29 秒')
    expect(host.textContent).toContain('极速直传')
    expect(host.textContent).toContain('断点续传')
    click('wf-source-cancel')
    expect(onCancelUpload).toHaveBeenCalledTimes(1)
  })

  it('reports a dropped file', () => {
    const props = render()
    const file = new File(['x'], 'a.mp4', { type: 'video/mp4' })
    const drop = (target: Element) => {
      const event = new Event('drop', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'dataTransfer', { value: { files: [file] } })
      act(() => { target.dispatchEvent(event) })
    }
    drop(host.querySelector('.wf-source-drop')!)
    expect(props.onPickFile).toHaveBeenCalledWith(file)
  })
})
