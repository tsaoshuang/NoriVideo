// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_IN_FLIGHT_PREVIEWS, previewLoader } from '@/features/canvas/preview-loader'
import {
  CanvasPosterImage,
  CanvasPreviewImage,
  usePreviewSlot,
} from '@/features/canvas/nodes/CanvasPreviewImage'
import { CanvasNodeVideoPoster } from '@/features/canvas/nodes/CanvasNodeVideoPoster'
import { ReferencePreview } from '@/features/canvas/nodes/CreativeNode'

const activeRoots: Root[] = []
const activeReleases: Array<() => void> = []

function saturatePreviewLoader(): Array<() => void> {
  const releases = Array.from({ length: MAX_IN_FLIGHT_PREVIEWS }, () => previewLoader.request(() => {}))
  activeReleases.push(...releases)
  return releases
}

async function renderIntoDom(element: ReactNode) {
  const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  environment.IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  activeRoots.push(root)
  await act(async () => {
    root.render(element)
  })
  return {
    container,
    rerender: async (next: ReactNode) => {
      await act(async () => {
        root.render(next)
      })
    },
    unmount: async () => {
      await act(async () => {
        root.unmount()
      })
    },
  }
}

afterEach(async () => {
  while (activeRoots.length) {
    const root = activeRoots.pop()!
    await act(async () => {
      root.unmount()
    })
  }
  while (activeReleases.length) {
    activeReleases.pop()!()
  }
  document.body.innerHTML = ''
  expect(previewLoader.inFlight()).toBe(0)
  expect(previewLoader.queued()).toBe(0)
})

describe('canvas preview slot loading & reference strip previews', () => {
  it('forces loading="eager" on granted CanvasPreviewImage slots even when loading="lazy" is passed', async () => {
    const onLoad = vi.fn()
    const { container } = await renderIntoDom(
      createElement(CanvasPreviewImage, {
        src: '/api/storage/sign?key=images%2Fcard.jpg&thumbnail=480',
        alt: 'card',
        loading: 'lazy',
        onLoad,
      }),
    )

    expect(previewLoader.inFlight()).toBe(1)
    const img = container.querySelector('img')
    expect(img).not.toBeNull()
    expect(img?.getAttribute('src')).toBe('/api/storage/sign?key=images%2Fcard.jpg&thumbnail=480')
    expect(img?.getAttribute('loading')).toBe('eager')
    expect(img?.getAttribute('draggable')).toBe('false')
    expect(img?.hasAttribute('priority')).toBe(false)

    await act(async () => {
      img?.dispatchEvent(new Event('load'))
    })
    expect(onLoad).toHaveBeenCalledTimes(1)
    expect(previewLoader.inFlight()).toBe(0)
  })

  it('queues non-priority CanvasPreviewImage behind full slots and loads eagerly once a slot frees', async () => {
    const releases = saturatePreviewLoader()
    expect(previewLoader.inFlight()).toBe(MAX_IN_FLIGHT_PREVIEWS)

    const { container } = await renderIntoDom(
      createElement(CanvasPreviewImage, {
        src: '/api/storage/sign?key=images%2Fqueued.jpg&thumbnail=480',
        alt: 'queued',
      }),
    )

    expect(previewLoader.queued()).toBe(1)
    expect(container.querySelector('img')).toBeNull()

    await act(async () => {
      releases.shift()!()
    })

    const img = container.querySelector('img')
    expect(img).not.toBeNull()
    expect(img?.getAttribute('loading')).toBe('eager')
    expect(previewLoader.queued()).toBe(0)
    expect(previewLoader.inFlight()).toBe(MAX_IN_FLIGHT_PREVIEWS)

    await act(async () => {
      img?.dispatchEvent(new Event('error'))
    })
    expect(previewLoader.inFlight()).toBe(MAX_IN_FLIGHT_PREVIEWS - 1)
  })

  it('bypasses previewLoader when priority is true on usePreviewSlot, CanvasPreviewImage, and CanvasPosterImage', async () => {
    saturatePreviewLoader()

    let hookValue: ReturnType<typeof usePreviewSlot> | null = null
    function HookProbe({ src, immediate }: { src: string | null; immediate?: boolean }) {
      hookValue = usePreviewSlot(src, immediate)
      return null
    }

    await renderIntoDom(
      createElement(
        'div',
        null,
        createElement(HookProbe, { src: '/api/storage/sign?key=images%2Fprobe.jpg', immediate: true }),
        createElement(CanvasPreviewImage, {
          priority: true,
          src: '/api/storage/sign?key=images%2Fstrip.jpg&thumbnail=480',
          alt: 'strip',
          loading: 'lazy',
        }),
        createElement(CanvasPosterImage, {
          priority: true,
          src: '/api/storage/sign?key=video%2Fclip.mp4&poster=480',
          alt: 'poster',
          loading: 'lazy',
        }),
      ),
    )

    expect(hookValue).not.toBeNull()
    expect(hookValue!.src).toBe('/api/storage/sign?key=images%2Fprobe.jpg')
    expect(() => hookValue!.settle()).not.toThrow()
    expect(previewLoader.inFlight()).toBe(MAX_IN_FLIGHT_PREVIEWS)
    expect(previewLoader.queued()).toBe(0)

    const imgs = Array.from(document.querySelectorAll('img'))
    expect(imgs).toHaveLength(2)
    for (const img of imgs) {
      expect(img.getAttribute('loading')).toBe('eager')
      expect(img.hasAttribute('priority')).toBe(false)
    }
    expect(imgs[0]?.getAttribute('src')).toBe('/api/storage/sign?key=images%2Fstrip.jpg&thumbnail=480')
    expect(imgs[1]?.getAttribute('src')).toBe('/api/storage/sign?key=video%2Fclip.mp4&poster=480')
  })

  it('forces loading="eager" on CanvasPosterImage and CanvasNodeVideoPoster when granted a slot', async () => {
    const onPosterError = vi.fn()
    const { container } = await renderIntoDom(
      createElement(
        'div',
        null,
        createElement(CanvasPosterImage, {
          src: '/api/storage/sign?key=video%2Fposter-a.mp4&poster=480',
          loading: 'lazy',
          onError: onPosterError,
        }),
        createElement(CanvasNodeVideoPoster, {
          posterUrl: '/api/storage/sign?key=video%2Fposter-b.mp4&poster=480',
          onPlay: () => {},
        }),
      ),
    )

    expect(previewLoader.inFlight()).toBe(2)
    const imgs = Array.from(container.querySelectorAll('img'))
    expect(imgs).toHaveLength(2)
    expect(imgs[0]?.getAttribute('loading')).toBe('eager')
    expect(imgs[1]?.getAttribute('loading')).toBe('eager')

    await act(async () => {
      imgs[0]?.dispatchEvent(new Event('error'))
      imgs[1]?.dispatchEvent(new Event('load'))
    })
    expect(onPosterError).toHaveBeenCalledTimes(1)
    expect(previewLoader.inFlight()).toBe(0)
  })

  it('renders ReferencePreview image thumbnails immediately at thumbnail=480, falls back on error, and resets when previewUrl changes', async () => {
    saturatePreviewLoader()

    const { container, rerender } = await renderIntoDom(
      createElement(ReferencePreview, {
        reference: {
          id: 'ref-1',
          title: '角色图',
          type: 'image',
          previewUrl: '/api/storage/sign?key=images%2Fref-1.jpg&expires=3600',
        },
      }),
    )

    expect(previewLoader.queued()).toBe(0)
    const img = container.querySelector('img')
    expect(img).not.toBeNull()
    expect(img?.getAttribute('loading')).toBe('eager')
    expect(img?.getAttribute('src')).toBe('/api/storage/sign?key=images%2Fref-1.jpg&thumbnail=480')

    await act(async () => {
      img?.dispatchEvent(new Event('error'))
    })
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      '/api/storage/sign?key=images%2Fref-1.jpg&expires=3600',
    )

    await rerender(
      createElement(ReferencePreview, {
        reference: {
          id: 'ref-2',
          title: '场景图',
          type: 'image',
          previewUrl: '/api/storage/sign?key=images%2Fref-2.jpg&expires=3600',
        },
      }),
    )
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      '/api/storage/sign?key=images%2Fref-2.jpg&thumbnail=480',
    )

    // Returning to ref-1 retries thumbnail=480 cleanly after reset.
    await rerender(
      createElement(ReferencePreview, {
        reference: {
          id: 'ref-1',
          title: '角色图',
          type: 'image',
          previewUrl: '/api/storage/sign?key=images%2Fref-1.jpg&expires=3600',
        },
      }),
    )
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      '/api/storage/sign?key=images%2Fref-1.jpg&thumbnail=480',
    )
  })

  it('renders ReferencePreview video posters with priority and eager loading without starving behind saturated slots', async () => {
    saturatePreviewLoader()

    const { container } = await renderIntoDom(
      createElement(ReferencePreview, {
        reference: {
          id: 'ref-vid',
          title: '参考视频',
          type: 'video',
          previewUrl: '/api/storage/sign?key=video%2Fref-vid.mp4&expires=3600',
        },
      }),
    )

    expect(previewLoader.queued()).toBe(0)
    const img = container.querySelector('img')
    expect(img).not.toBeNull()
    expect(img?.getAttribute('src')).toBe('/api/storage/sign?key=video%2Fref-vid.mp4&poster=480')
    expect(img?.getAttribute('loading')).toBe('eager')
  })
})
