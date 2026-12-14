// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NodeProps } from '@xyflow/react'
import type { CanvasFlowNode } from '@/features/canvas/editor-types'
import { canvasThemeColors } from '@/features/canvas/theme-colors'
import { STORY_NODE_HUES } from '@/features/canvas/story/StoryCanvasContext'
import { CanvasViewportLayer } from '@/features/canvas/components/CanvasViewportLayer'
import { ProductionNode } from '@/features/canvas/nodes/ProductionNode'
import { Studio3DNode } from '@/features/canvas/nodes/Studio3DNode'

vi.mock('@xyflow/react', () => ({
  Handle: ({ id, position }: { id?: string; position?: string }) => (
    <div data-testid={`handle-${id ?? 'default'}`} data-position={position} />
  ),
  Position: { Left: 'left', Right: 'right', Top: 'top', Bottom: 'bottom' },
  NodeResizer: () => null,
  NodeToolbar: ({ className, children }: { className?: string; children?: ReactNode }) => (
    <div data-testid="node-toolbar" className={className}>{children}</div>
  ),
  useStore: () => false,
}))

vi.mock('@/features/canvas/CanvasEditorContext', () => ({
  useCanvasEditor: () => ({
    readOnly: false,
    runNodeAction: vi.fn(),
    updateNodeTitle: vi.fn(),
    getNode: vi.fn(),
  }),
  useCanvasMultiSelection: () => false,
}))

vi.mock('@/components/media/MediaImage', () => ({
  MediaImage: ({ src, alt }: { src: string; alt?: string }) => (
    <div data-testid="media-image" data-src={src} aria-label={alt ?? ''} />
  ),
}))

vi.mock('@/features/canvas/nodes/CanvasNodeVideo', () => ({
  CanvasNodeVideo: ({ src }: { src: string }) => <video src={src} />,
}))

const readFeatureFile = (relPath: string) => readFileSync(path.join(process.cwd(), relPath), 'utf8')

function createNodeProps(overrides: Partial<NodeProps<CanvasFlowNode>>): NodeProps<CanvasFlowNode> {
  return {
    id: 'node-1',
    type: 'production_panel',
    data: { title: '分镜画面 01' } as CanvasFlowNode['data'],
    selected: false,
    dragging: false,
    zIndex: 1,
    selectable: true,
    deletable: true,
    draggable: true,
    isConnectable: true,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
    width: 260,
    height: 180,
    ...overrides,
  }
}

describe('canvas Day Mode palette & semantic CSS contracts', () => {
  it('uses Paper v2 + Miao blue palette for light canvasThemeColors', () => {
    expect(canvasThemeColors('light')).toEqual({
      background: 'rgba(23,24,28,.16)',
      edge: '#8e9098',
      minimapMask: 'rgba(246,246,243,.72)',
      minimapMaskStroke: '#2a6fbf',
      minimapStroke: '#2a6fbf',
    })
    expect(canvasThemeColors('dark')).toEqual({
      background: 'rgba(163,172,255,.12)',
      edge: 'rgba(163,172,255,.4)',
      minimapMask: 'rgba(4,6,10,.58)',
      minimapMaskStroke: 'rgba(126,159,255,.92)',
      minimapStroke: 'rgba(255,255,255,.2)',
    })
  })

  it('uses CSS custom properties for STORY_NODE_HUES so light mode overrides take effect', () => {
    for (const value of Object.values(STORY_NODE_HUES)) {
      expect(value).toMatch(/^var\(--story-hue-/)
    }
  })

  it('redeclares forced-dark --dm-* and --canvas-* variables and fixes light overrides in canvas.css', () => {
    const css = readFeatureFile('src/features/canvas/canvas.css')

    expect(css).toContain('html[data-nori-theme="light"] {')
    expect(css).toContain('--dm-hue-image: #2a6fbf;')
    expect(css).toContain('.nori-force-dark,\nhtml[data-nori-theme="light"] .nori-force-dark {')
    expect(css).toContain('--dm-line: rgb(var(--nori-s-34343f));')
    expect(css).toContain('--canvas-text: rgb(var(--nori-text-1));')
    expect(css).toContain('--canvas-muted: rgb(var(--nori-text-3));')
    expect(css).toContain('--canvas-primary: rgb(var(--nori-primary));')
    expect(css).toContain('.nori-canvas-production-node {')
    expect(css).toContain('.nori-canvas-production-node-badge.is-success')
    expect(css).toContain('.nori-canvas-production-node-badge.is-warning')
    expect(css).toContain('.nori-canvas-breadcrumbs > .nori-canvas-return-workflow')
    expect(css).toContain('.nori-canvas-minimap text { fill: rgb(var(--nori-text-1));')

    expect(css).not.toMatch(/color:\s*white\s*;/)
    expect(css).not.toContain('#1b1c26')
    expect(css).not.toContain('#252634')
    expect(css).not.toContain('#b5b6ff')
    expect(css).not.toContain('#b6adff')
    expect(css).not.toContain('#acaaff')
    expect(css).not.toMatch(/\.canvas-editor-manager\{[^}]*color-scheme:dark/)
  })

  it('updates story-canvas.css, interactive.css, and canvas-agent.css for light theme readability', () => {
    const storyCss = readFeatureFile('src/features/canvas/story/story-canvas.css')
    const ixCss = readFeatureFile('src/features/interactive/interactive.css')
    const agentCss = readFeatureFile('src/features/canvas/agent/canvas-agent.css')

    expect(storyCss).toContain('--story-on-hue: var(--fos-on-cta, #ffffff);')
    expect(storyCss).toContain('html[data-nori-theme="light"] .nori-story-preview.is-empty .nori-story-preview-overlay')
    expect(storyCss).toContain('.nori-story-bar button.is-primary { color: var(--fos-on-cta, #fff);')
    expect(storyCss).not.toContain('--nori-s-16161d')
    expect(storyCss).not.toContain('--nori-s-18181f')
    expect(storyCss).not.toContain('--nori-s-0b0b10')

    expect(ixCss).toContain('--ix-cta: var(--nori-ix-cta, rgb(var(--nori-primary)));')
    expect(ixCss).toContain('.nori-player-card button {\n')
    expect(ixCss).toContain('.nori-player-card.is-halt > div > button:not(:last-child) { border: .5px solid rgb(var(--nori-ink) / calc(0.24 * var(--nori-a))); color: var(--ix-text); background: transparent; }')

    expect(agentCss).not.toContain('#ff6b74')
    expect(agentCss).toContain('var(--fos-danger-text, rgb(var(--nori-t-ef4444)))')
  })

  it('keeps Miao blue minimap/overview & no hardcoded purple on TSX Chrome/Studio/Dialogs', () => {
    const graphTsx = readFeatureFile('src/features/canvas/CanvasGraph.tsx')
    const creativeTsx = readFeatureFile('src/features/canvas/nodes/CreativeNode.tsx')
    const studioTsx = readFeatureFile('src/features/canvas/components/CanvasStudio3D.tsx')
    const panoramaTsx = readFeatureFile('src/features/canvas/components/CanvasPanoramaDialog.tsx')
    const chromeTsx = readFeatureFile('src/features/canvas/components/CanvasChrome.tsx')
    const emptyChromeTsx = readFeatureFile('src/features/canvas/components/EmptyCanvasChrome.tsx')
    const dialogsTsx = readFeatureFile('src/features/canvas/components/CanvasDialogs.tsx')
    const generatorTsx = readFeatureFile('src/features/canvas/components/CanvasGenerator.tsx')
    const menuPortalTsx = readFeatureFile('src/features/canvas/components/CanvasMenuPortal.tsx')

    expect(graphTsx).toContain("resolvedTheme === 'light' ? '#2a6fbf'")
    expect(graphTsx).toContain("resolvedTheme === 'light' ? 'rgba(23, 24, 28, .75)'")
    expect(graphTsx).not.toContain('#5b67f5')
    expect(graphTsx).not.toContain('#6366f1')
    expect(graphTsx).not.toContain('#7c5ce0')

    const creativeToolbarMatch = creativeTsx.match(/<NodeToolbar[\s\S]*?>/)?.[0] ?? ''
    expect(creativeToolbarMatch).not.toContain('nori-force-dark')
    expect(creativeTsx).toContain('nori-canvas-node-toolbar-menu fos-viewport-theme')

    expect(studioTsx).toContain("'nori-canvas-studio-dialog nori-force-dark fos-viewport-theme'")
    expect(studioTsx).toContain('nori-canvas-studio-picker-shell fos-viewport-theme')
    const dockMatches = studioTsx.match(/nori-canvas-studio-dock-menu[^"]*/g) ?? []
    expect(dockMatches).toHaveLength(4)
    for (const cls of dockMatches) {
      expect(cls).toContain('nori-force-dark')
      expect(cls).toContain('fos-viewport-theme')
    }

    expect(panoramaTsx).toContain('nori-canvas-panorama-overlay nori-force-dark fos-viewport-theme')
    expect(chromeTsx).toContain('nori-canvas-work-link nori-canvas-return-workflow')
    expect(chromeTsx).not.toContain('rgba(108, 92, 255')
    expect(chromeTsx).toContain('nori-canvas-dropdown nori-canvas-list-dropdown fos-viewport-theme')
    expect(emptyChromeTsx).toContain('nori-canvas-work-link nori-canvas-return-workflow')
    expect(emptyChromeTsx).not.toContain('rgba(108, 92, 255')

    expect(dialogsTsx).not.toContain('text-white/75')
    expect(dialogsTsx).toContain('text-[var(--fos-text-2)]')
    expect(generatorTsx).not.toContain('text-white/55')
    expect(generatorTsx).toContain('text-[var(--fos-text-3)]')
    expect(generatorTsx).toContain('canvas-editor-model-popover fos-viewport-theme')
    expect(menuPortalTsx).toContain('nori-canvas-menu-portal fos-viewport-theme')
  })
})

describe('canvas Day Mode rendered DOM behavior', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  let prevActEnv: boolean | undefined

  beforeEach(() => {
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    prevActEnv = env.IS_REACT_ACT_ENVIRONMENT
    env.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevActEnv
  })

  it('renders ProductionNode with semantic classes and without nori-force-dark or dark hex styles', async () => {
    const props = createNodeProps({
      type: 'production_video',
      selected: true,
      data: {
        title: '镜头 12',
        subtitle: '景别 · 特写',
        description: '主角推开门走出雨幕',
        prompt: 'close up rain neon',
        hasVideo: true,
        stats: { 时长: '4s' },
      } as unknown as CanvasFlowNode['data'],
    })

    await act(async () => {
      root.render(<ProductionNode {...props} />)
    })

    const card = container.firstElementChild as HTMLElement
    expect(card.className).toContain('nori-canvas-production-node')
    expect(card.className).toContain('nori-canvas-production-node--video')
    expect(card.className).toContain('is-selected')
    expect(card.className).not.toContain('nori-force-dark')
    expect(card.getAttribute('style') ?? '').toBe('')

    const badges = Array.from(container.querySelectorAll('.nori-canvas-production-node-badge'))
    expect(badges).toHaveLength(2)
    expect(badges[0]?.className).toContain('is-success')
    expect(badges[1]?.className).toContain('is-neutral')
    for (const el of Array.from(container.querySelectorAll('[style]'))) {
      const styleAttr = el.getAttribute('style') ?? ''
      expect(styleAttr).not.toContain('#24242e')
      expect(styleAttr).not.toContain('#1b1b23')
      expect(styleAttr).not.toContain('255,255,255')
    }
  })

  it('renders Studio3DNode toolbar without nori-force-dark', async () => {
    const props = createNodeProps({
      type: 'studio_3d',
      selected: true,
      data: { title: '3D 场景 01' } as CanvasFlowNode['data'],
    })

    await act(async () => {
      root.render(<Studio3DNode {...props} />)
    })

    const toolbar = container.querySelector('[data-testid="node-toolbar"]')
    expect(toolbar).not.toBeNull()
    expect(toolbar?.className).toContain('nori-canvas-node-toolbar')
    expect(toolbar?.className).toContain('nodrag nowheel')
    expect(toolbar?.className).not.toContain('nori-force-dark')
  })

  it('portals CanvasViewportLayer with fos-viewport-theme class', async () => {
    await act(async () => {
      root.render(
        <CanvasViewportLayer>
          <div data-testid="viewport-child">popover</div>
        </CanvasViewportLayer>,
      )
    })

    const child = document.body.querySelector('[data-testid="viewport-child"]')
    const wrapper = child?.parentElement
    expect(wrapper?.className).toContain('nori-canvas-viewport-layer')
    expect(wrapper?.className).toContain('fos-viewport-theme')
  })
})
