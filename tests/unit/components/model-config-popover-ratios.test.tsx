// @vitest-environment happy-dom
import { act } from 'react'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ModelConfigPopover, type GenerationConfigOption } from '@/components/batch-workflow/ModelConfigPopover'
import { DEFAULT_WORKFLOW_MODEL_CONFIG, type WorkflowModelConfig } from '@/lib/batch-workflow/types'

vi.mock('@/components/ui/icons', () => ({
  AppIcon: ({ name }: { name: string }) => <span data-icon={name} />,
}))

vi.mock('@/components/ui/viewport-popover', () => ({
  ViewportPopover: ({ children, role, ...rest }: { children: ReactNode; role?: string } & Record<string, unknown>) => (
    <div role={role} aria-label={rest['aria-label'] as string} className={rest.className as string}>
      {children}
    </div>
  ),
}))

const IMAGE_MODELS: GenerationConfigOption[] = [
  {
    modelKey: 'nori::nori-image',
    name: 'Nori Image Pro',
    available: true,
    configured: true,
    options: {
      aspectRatio: ['16:9', '9:16', '21:9', '4:3', '3:4', '1:1'],
      resolution: ['1K', '2K'],
      quality: ['medium', 'high'],
    },
  },
  {
    modelKey: 'bopbop::gpt-image-2.5',
    name: 'GPT Image 2.5',
    available: true,
    configured: true,
    options: {
      aspectRatio: ['1:1', '3:2', '2:3', '16:9', '9:16', '4:3', '3:4'],
      resolution: ['1K'],
      quality: ['high'],
    },
  },
]

const VIDEO_MODELS: GenerationConfigOption[] = [
  {
    modelKey: 'nori::norivideo2.5',
    name: 'Seedance 2.5 Legacy',
    available: true,
    configured: true,
    firstLastFrame: true,
    supportGenerateAudio: true,
    supportsAdaptiveAspectRatio: true,
    options: {
      aspectRatio: ['16:9', '9:16', '1:1', 'adaptive'],
      resolution: ['480p', '720p'],
      duration: [5, 10],
    },
  },
  {
    modelKey: 'bopbop::seedance2.5',
    name: 'Seedance 2.5 (BopBop)',
    available: true,
    configured: true,
    firstLastFrame: false,
    supportGenerateAudio: false,
    supportsFirstFrame: false,
    supportsAdaptiveAspectRatio: false,
    options: {
      aspectRatio: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'],
      resolution: ['480p', '720p', '1080p'],
      duration: [4, 5, 10],
    },
  },
]

let host: HTMLDivElement
let root: Root
const noopRef = { current: null }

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

function findButtonByText(text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
    (btn) => btn.textContent?.includes(text),
  )
}

function findExactButton(text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
    (btn) => btn.textContent?.trim() === text,
  )
}

describe('ModelConfigPopover independent image & video ratio behavior', () => {
  it('defaults imageAspectRatio to 16:9, clamps unsupported 21:9 to 16:9 on gpt-image-2.5, and applies only image fields', async () => {
    const onApply = vi.fn<(patch: Partial<WorkflowModelConfig>) => Promise<void>>(async () => undefined)
    const initialConfig: WorkflowModelConfig = {
      ...DEFAULT_WORKFLOW_MODEL_CONFIG,
      imageModelKey: 'nori::nori-image',
      imageAspectRatio: '21:9',
      imageResolution: '2K',
      videoAspectRatio: '9:16',
    }

    await act(async () => {
      root.render(
        <ModelConfigPopover
          kind="image"
          anchorRef={noopRef}
          open
          onClose={vi.fn()}
          modelConfig={initialConfig}
          models={IMAGE_MODELS}
          onApply={onApply}
        />,
      )
    })

    expect(findExactButton('21:9')?.classList.contains('is-active')).toBe(true)

    await act(async () => {
      findButtonByText('GPT Image 2.5')?.click()
    })

    expect(findExactButton('21:9')).toBeUndefined()
    expect(findExactButton('3:2')).toBeDefined()
    expect(findExactButton('2:3')).toBeDefined()
    expect(findExactButton('16:9')?.classList.contains('is-active')).toBe(true)

    await act(async () => {
      findButtonByText('应用配置')?.click()
    })

    expect(onApply).toHaveBeenCalledTimes(1)
    expect(onApply).toHaveBeenCalledWith({
      imageModelKey: 'bopbop::gpt-image-2.5',
      imageAspectRatio: '16:9',
      imageResolution: '1K',
      imageQuality: 'high',
    })
    const patch = onApply.mock.calls[0]?.[0] as Record<string, unknown>
    expect(patch.videoAspectRatio).toBeUndefined()
  })

  it('defaults videoAspectRatio to 9:16, clamps unsupported adaptive to 9:16 on bopbop::seedance2.5, and leaves imageAspectRatio untouched', async () => {
    const onApply = vi.fn<(patch: Partial<WorkflowModelConfig>) => Promise<void>>(async () => undefined)
    const initialConfig: WorkflowModelConfig = {
      ...DEFAULT_WORKFLOW_MODEL_CONFIG,
      imageAspectRatio: '3:4',
      videoModelKey: 'nori::norivideo2.5',
      videoAspectRatio: 'adaptive',
      videoResolution: '480p',
    }

    await act(async () => {
      root.render(
        <ModelConfigPopover
          kind="video"
          anchorRef={noopRef}
          open
          onClose={vi.fn()}
          modelConfig={initialConfig}
          models={VIDEO_MODELS}
          onApply={onApply}
        />,
      )
    })

    expect(findExactButton('自适应')?.classList.contains('is-active')).toBe(true)

    await act(async () => {
      findButtonByText('Seedance 2.5 (BopBop)')?.click()
    })

    expect(findExactButton('自适应')).toBeUndefined()
    expect(findExactButton('9:16')?.classList.contains('is-active')).toBe(true)

    await act(async () => {
      findButtonByText('应用配置')?.click()
    })

    expect(onApply).toHaveBeenCalledTimes(1)
    expect(onApply).toHaveBeenCalledWith({
      videoModelKey: 'bopbop::seedance2.5',
      videoAspectRatio: '9:16',
      videoResolution: '480p',
      videoDurationSeconds: 5,
      videoGenerateAudio: false,
      videoInputMode: 'text',
    })
    const patch = onApply.mock.calls[0]?.[0] as Record<string, unknown>
    expect(patch.imageAspectRatio).toBeUndefined()
  })

  it('clamps videoDurationSeconds & videoResolution on model switch and apply, including maxDurationSeconds > 15', async () => {
    const onApply = vi.fn<(patch: Partial<WorkflowModelConfig>) => Promise<void>>(async () => undefined)
    const models: GenerationConfigOption[] = [
      {
        modelKey: 'nori::wan3.0',
        name: 'Wan 3.0',
        available: true,
        configured: true,
        firstLastFrame: true,
        supportGenerateAudio: true,
        options: {
          aspectRatio: ['9:16', '16:9'],
          resolution: ['480p', '720p', '1080p'],
          maxDurationSeconds: 20,
        },
      },
      {
        modelKey: 'veo::veo-3.1',
        name: 'Veo 3.1',
        available: true,
        configured: true,
        firstLastFrame: true,
        supportGenerateAudio: false,
        options: {
          aspectRatio: ['16:9'],
          resolution: ['720p', '1080p'],
          duration: [4, 6, 8],
        },
      },
    ]

    const initialConfig: WorkflowModelConfig = {
      ...DEFAULT_WORKFLOW_MODEL_CONFIG,
      videoModelKey: 'nori::wan3.0',
      videoAspectRatio: '9:16',
      videoResolution: '480p',
      videoDurationSeconds: 18,
      videoInputMode: 'firstlastframe',
      videoGenerateAudio: true,
    }

    await act(async () => {
      root.render(
        <ModelConfigPopover
          kind="video"
          anchorRef={noopRef}
          open
          onClose={vi.fn()}
          modelConfig={initialConfig}
          models={models}
          onApply={onApply}
        />,
      )
    })

    // First apply directly on Wan 3.0 -> 18s is preserved (maxDurationSeconds: 20)
    await act(async () => {
      findButtonByText('应用配置')?.click()
    })
    expect(onApply).toHaveBeenLastCalledWith({
      videoModelKey: 'nori::wan3.0',
      videoAspectRatio: '9:16',
      videoResolution: '480p',
      videoDurationSeconds: 18,
      videoGenerateAudio: true,
      videoInputMode: 'firstlastframe',
    })

    // Switch to Veo 3.1 -> clamps 18s -> 8s, 480p -> 720p, 9:16 -> 16:9, audio -> false
    await act(async () => {
      findButtonByText('Veo 3.1')?.click()
    })
    await act(async () => {
      findButtonByText('应用配置')?.click()
    })
    expect(onApply).toHaveBeenLastCalledWith({
      videoModelKey: 'veo::veo-3.1',
      videoAspectRatio: '16:9',
      videoResolution: '720p',
      videoDurationSeconds: 8,
      videoGenerateAudio: false,
      videoInputMode: 'firstlastframe',
    })
  })

  it('syncs external modelConfig changes while clean without clobbering user edits, and avoids forcing flags on unknown models', async () => {
    const onApply = vi.fn<(patch: Partial<WorkflowModelConfig>) => Promise<void>>(async () => undefined)
    const initialConfig: WorkflowModelConfig = {
      ...DEFAULT_WORKFLOW_MODEL_CONFIG,
      videoModelKey: 'unknown::custom-video',
      videoAspectRatio: '16:9',
      videoResolution: '4k',
      videoDurationSeconds: 22,
      videoInputMode: 'firstlastframe',
      videoGenerateAudio: true,
    }

    await act(async () => {
      root.render(
        <ModelConfigPopover
          kind="video"
          anchorRef={noopRef}
          open
          onClose={vi.fn()}
          modelConfig={initialConfig}
          models={[]}
          onApply={onApply}
        />,
      )
    })

    // Unknown model should not overwrite explicit config flags on apply
    await act(async () => {
      findButtonByText('应用配置')?.click()
    })
    expect(onApply).toHaveBeenLastCalledWith({
      videoModelKey: 'unknown::custom-video',
      videoAspectRatio: '16:9',
      videoResolution: '4k',
      videoDurationSeconds: 22,
      videoGenerateAudio: true,
      videoInputMode: 'firstlastframe',
    })

    // Re-render with loaded models while clean -> syncs draft cleanly
    const updatedConfig: WorkflowModelConfig = {
      ...DEFAULT_WORKFLOW_MODEL_CONFIG,
      videoModelKey: 'nori::norivideo2.5',
      videoAspectRatio: '16:9',
      videoResolution: '480p',
      videoDurationSeconds: 5,
    }
    await act(async () => {
      root.render(
        <ModelConfigPopover
          kind="video"
          anchorRef={noopRef}
          open
          onClose={vi.fn()}
          modelConfig={updatedConfig}
          models={VIDEO_MODELS}
          onApply={onApply}
        />,
      )
    })
    expect(findExactButton('16:9')?.classList.contains('is-active')).toBe(true)

    // User edits draft to 720p -> polling prop update must not clobber mid-edit draft
    await act(async () => {
      findExactButton('720p')?.click()
    })
    await act(async () => {
      root.render(
        <ModelConfigPopover
          kind="video"
          anchorRef={noopRef}
          open
          onClose={vi.fn()}
          modelConfig={{ ...updatedConfig }}
          models={[...VIDEO_MODELS]}
          onApply={onApply}
        />,
      )
    })
    expect(findExactButton('720p')?.classList.contains('is-active')).toBe(true)
  })

  it('restores videoGenerateAudio to true when switching from silent or muted models to an audio-capable video model', async () => {
    const onApply = vi.fn<(patch: Partial<WorkflowModelConfig>) => Promise<void>>(async () => undefined)
    const models: GenerationConfigOption[] = [
      {
        modelKey: 'veo::veo-3.1',
        name: 'Veo 3.1',
        available: true,
        configured: true,
        firstLastFrame: true,
        supportGenerateAudio: false,
        options: { aspectRatio: ['16:9'], resolution: ['720p'], duration: [5] },
      },
      {
        modelKey: 'nori::wan3.0',
        name: 'Wan 3.0',
        available: true,
        configured: true,
        firstLastFrame: true,
        supportGenerateAudio: true,
        options: { aspectRatio: ['9:16', '16:9'], resolution: ['480p', '720p'], duration: [5, 10] },
      },
      {
        modelKey: 'nori::norivideo2.5',
        name: 'Seedance 2.5',
        available: true,
        configured: true,
        firstLastFrame: true,
        supportGenerateAudio: true,
        options: { aspectRatio: ['9:16', '16:9'], resolution: ['480p', '720p'], duration: [5, 10] },
      },
    ]

    const startOnSilent: WorkflowModelConfig = {
      ...DEFAULT_WORKFLOW_MODEL_CONFIG,
      videoModelKey: 'veo::veo-3.1',
      videoAspectRatio: '16:9',
      videoResolution: '720p',
      videoDurationSeconds: 5,
      videoGenerateAudio: false,
    }

    await act(async () => {
      root.render(
        <ModelConfigPopover
          kind="video"
          anchorRef={noopRef}
          open
          onClose={vi.fn()}
          modelConfig={startOnSilent}
          models={models}
          onApply={onApply}
        />,
      )
    })

    // Switch from non-audio model to Wan 3.0 -> audio resets to true
    await act(async () => {
      findButtonByText('Wan 3.0')?.click()
    })
    const audioToggle = host.querySelector<HTMLInputElement>('input[aria-label="生成声音"]')!
    expect(audioToggle.checked).toBe(true)

    // Uncheck audio on Wan 3.0, then switch to Seedance 2.5 -> audio resets to true on new audio model
    await act(async () => {
      audioToggle.click()
    })
    expect(host.querySelector<HTMLInputElement>('input[aria-label="生成声音"]')?.checked).toBe(false)

    await act(async () => {
      findButtonByText('Seedance 2.5')?.click()
    })
    expect(host.querySelector<HTMLInputElement>('input[aria-label="生成声音"]')?.checked).toBe(true)

    await act(async () => {
      findButtonByText('应用配置')?.click()
    })
    expect(onApply).toHaveBeenLastCalledWith(expect.objectContaining({
      videoModelKey: 'nori::norivideo2.5',
      videoGenerateAudio: true,
    }))
  })

  it('preserves explicit videoGenerateAudio: false when ModelConfigPopover opens before models finish loading', async () => {
    const onApply = vi.fn(async () => {})
    const mutedAudioRun: WorkflowModelConfig = {
      ...DEFAULT_WORKFLOW_MODEL_CONFIG,
      videoModelKey: 'nori::wan3.0',
      videoAspectRatio: '9:16',
      videoResolution: '480p',
      videoDurationSeconds: 5,
      videoGenerateAudio: false,
    }

    await act(async () => {
      root.render(
        <ModelConfigPopover
          kind="video"
          anchorRef={noopRef}
          open
          onClose={vi.fn()}
          modelConfig={mutedAudioRun}
          models={[]}
          onApply={onApply}
        />,
      )
    })

    const loadedModels: GenerationConfigOption[] = [
      {
        modelKey: 'nori::wan3.0',
        name: 'Wan 3.0',
        available: true,
        configured: true,
        firstLastFrame: true,
        supportGenerateAudio: true,
        options: { aspectRatio: ['9:16', '16:9'], resolution: ['480p', '720p'], duration: [5, 10] },
      },
    ]

    await act(async () => {
      root.render(
        <ModelConfigPopover
          kind="video"
          anchorRef={noopRef}
          open
          onClose={vi.fn()}
          modelConfig={mutedAudioRun}
          models={loadedModels}
          onApply={onApply}
        />,
      )
    })

    const audioToggle = host.querySelector<HTMLInputElement>('input[aria-label="生成声音"]')!
    expect(audioToggle).not.toBeNull()
    expect(audioToggle.disabled).toBe(false)
    expect(audioToggle.checked).toBe(false)
  })
})
