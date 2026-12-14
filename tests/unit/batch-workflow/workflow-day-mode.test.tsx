// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Stage1ScriptAnalysisView } from '@/components/batch-workflow/stages/Stage1ScriptAnalysisView'
import { Stage5ScreeningRoomView } from '@/components/batch-workflow/stages/Stage5ScreeningRoomView'
import type {
  BatchItemDTO,
  BatchStageState,
  OriginalScriptArtifact,
  VideoGenArtifact,
} from '@/lib/batch-workflow/types'

vi.mock('@/components/ui/icons', () => ({ AppIcon: () => null, Maximize2: () => null }))
vi.mock('@/components/frameos/materials/MaterialPickerDialog', () => ({ MaterialPickerDialog: () => null }))
vi.mock('@/lib/ui/feedback', () => ({ confirmAction: vi.fn(async () => true) }))
vi.mock('@/components/ui/viewport-popover', () => ({
  ViewportPopover: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

const stageState: BatchStageState = { status: 'waiting_review', skillSlug: 's1' }

function makeItem(overrides?: Partial<BatchItemDTO>): BatchItemDTO {
  return {
    id: 'day-item-1',
    batchRunId: 'run-1',
    index: 0,
    title: '第 1 集',
    currentStage: 'script_analysis',
    status: 'running',
    inputPayload: {
      sourceType: 'video',
      sourceVideoUrl: 'https://example.com/ref.mp4',
      sourceVideoFileName: 'ref.mp4',
    },
    stageStates: {
      script_analysis: stageState,
      script_rewrite: stageState,
      asset_extraction: stageState,
      storyboard: stageState,
      video_gen: stageState,
    },
    stageOutputs: {},
    errorMessage: null,
    hasPendingAsyncTasks: false,
    createdAt: '2026-12-06T00:00:00.000Z',
    updatedAt: '2026-12-06T00:00:00.000Z',
    ...overrides,
  }
}

const s1Artifact: OriginalScriptArtifact = {
  sourceMode: 'video_analysis',
  title: '参考短剧片段',
  summary: '测试梗概',
  estimatedDurationSec: 18,
  cutHints: [2, 6, 12],
  characters: [],
  locations: [],
  props: [],
  fullScriptText: '原始文本',
  beats: [
    {
      beatIndex: 1,
      startSec: 2,
      endSec: 6,
      sceneHeading: '开场冲突',
      visualAction: '主角推门而入',
      dialogue: '你终于来了',
    },
  ],
}

function makeVideoArtifact(): VideoGenArtifact {
  return {
    modelKey: 'nori::wan3.0',
    aspectRatio: '16:9',
    resolution: '480p',
    generateAudio: true,
    inputMode: 'text',
    readyCount: 2,
    totalCount: 4,
    pendingCount: 1,
    failedCount: 1,
    shots: [
      {
        shotId: 'S01',
        shotIndex: 1,
        title: '第一镜有成片',
        durationSec: 5,
        prompt: 'p1',
        referencedAssetIds: [],
        selectedTakeIndex: 0,
        takes: [{
          takeIndex: 1,
          prompt: 'p1',
          modelKey: 'nori::wan3.0',
          inputMode: 'text',
          aspectRatio: '16:9',
          resolution: '480p',
          durationSec: 5,
          generateAudio: true,
          status: 'ready',
          submittedAt: '2026-12-06T00:00:00.000Z',
          videoUrl: 'https://example.com/s01.mp4',
        }],
      },
      {
        shotId: 'S02',
        shotIndex: 2,
        title: '第二镜排队中',
        durationSec: 5,
        prompt: 'p2',
        referencedAssetIds: [],
        selectedTakeIndex: 0,
        takes: [{
          takeIndex: 1,
          prompt: 'p2',
          modelKey: 'nori::wan3.0',
          inputMode: 'text',
          aspectRatio: '16:9',
          resolution: '480p',
          durationSec: 5,
          generateAudio: true,
          status: 'queued',
          submittedAt: '2026-12-06T00:00:00.000Z',
          videoUrl: null,
        }],
      },
      {
        shotId: 'S03',
        shotIndex: 3,
        title: '第三镜失败',
        durationSec: 5,
        prompt: 'p3',
        referencedAssetIds: [],
        selectedTakeIndex: 0,
        takes: [{
          takeIndex: 1,
          prompt: 'p3',
          modelKey: 'nori::wan3.0',
          inputMode: 'text',
          aspectRatio: '16:9',
          resolution: '480p',
          durationSec: 5,
          generateAudio: true,
          status: 'failed',
          errorMessage: '生成超时',
          submittedAt: '2026-12-06T00:00:00.000Z',
          videoUrl: null,
        }],
      },
      {
        shotId: 'S04',
        shotIndex: 4,
        title: '第四镜仅封面',
        durationSec: 5,
        prompt: 'p4',
        referencedAssetIds: [],
        selectedTakeIndex: 0,
        takes: [{
          takeIndex: 1,
          prompt: 'p4',
          modelKey: 'nori::wan3.0',
          inputMode: 'text',
          aspectRatio: '16:9',
          resolution: '480p',
          durationSec: 5,
          generateAudio: true,
          status: 'ready',
          submittedAt: '2026-12-06T00:00:00.000Z',
          videoUrl: null,
          posterUrl: 'https://example.com/s04-poster.jpg',
        }],
      },
    ],
  }
}

describe('Batch Workflow Day Mode (html[data-nori-theme="light"]) fixes', () => {
  const css = readFileSync(
    path.resolve(process.cwd(), 'src/components/batch-workflow/batch-workflow.css'),
    'utf8',
  )
  const clientSrc = readFileSync(
    path.resolve(process.cwd(), 'src/components/batch-workflow/BatchWorkflowClient.tsx'),
    'utf8',
  )
  const s1Src = readFileSync(
    path.resolve(process.cwd(), 'src/components/batch-workflow/stages/Stage1ScriptAnalysisView.tsx'),
    'utf8',
  )
  const s5Src = readFileSync(
    path.resolve(process.cwd(), 'src/components/batch-workflow/stages/Stage5ScreeningRoomView.tsx'),
    'utf8',
  )

  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    document.documentElement.dataset.noriTheme = 'light'
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    delete document.documentElement.dataset.noriTheme
    vi.clearAllMocks()
  })

  it('keeps nori-force-dark off S1 player wrapper and S5 screening stage in TSX & CSS', () => {
    expect(s1Src).not.toContain('wf-s1-player-wrap nori-force-dark')
    expect(s1Src).toContain('wf-s1-player-frame nori-force-dark')
    expect(s5Src).not.toContain('wf-screening-stage nori-force-dark')
    expect(s5Src).toContain("hasScreeningVideo ? ' has-video nori-force-dark' : ''")
    expect(s5Src).toContain("hasReelMedia ? ' has-media nori-force-dark' : ''")

    expect(css).not.toContain('.wf-s1-player-wrap.nori-force-dark')
    expect(css).toMatch(/\.wf-s1-player-frame\.nori-force-dark,\s*\n\.wf-screening-viewport\.nori-force-dark,\s*\n\.wf-reel-media\.nori-force-dark\s*\{[^}]*--fos-danger:/)
    expect(css).toMatch(/\.wf-s1-player-frame\.nori-force-dark,\s*\n\.wf-screening-viewport\.nori-force-dark,\s*\n\.wf-reel-media\.nori-force-dark\s*\{[^}]*--fos-info:/)
    expect(css).toMatch(/\.wf-s1-player-frame\.nori-force-dark,\s*\n\.wf-screening-viewport\.nori-force-dark,\s*\n\.wf-reel-media\.nori-force-dark\s*\{[^}]*--fos-text-5:/)
  })

  it('replaces undefined --wf-text-2 and dark Tailwind tokens in BatchWorkflowClient.tsx', () => {
    expect(clientSrc).not.toContain('--wf-text-2')
    expect(clientSrc).not.toContain('text-emerald-300')
    expect(clientSrc).not.toContain('bg-white/5')
    expect(clientSrc).toContain('text-[var(--fos-text-2)]')
    expect(clientSrc).toContain('bg-[var(--fos-success-soft)]')
    expect(clientSrc).toContain('text-[var(--fos-success)]')
    expect(clientSrc).toContain('bg-[var(--fos-fill-soft)]')
  })

  it('defines complete Day-Mode overrides for popovers, S1/S5 media chrome, S3 empty badges/hover, dialogue tags, asset picker, and creation dialogs', () => {
    // Portalled .wf-popover & .nori-viewport-popover.wf-popover
    expect(css).toMatch(/\.wf-popover,\s*\n\.nori-viewport-popover\.wf-popover\s*\{[^}]*color-scheme:\s*var\(--nori-color-scheme\);/)
    const lightPopoverMatch = css.match(
      /html\[data-nori-theme="light"\]\s+\.wf-popover,\s*\nhtml\[data-nori-theme="light"\]\s+\.nori-viewport-popover\.wf-popover\s*\{([^}]+)\}/,
    )
    expect(lightPopoverMatch).not.toBeNull()
    const lightPopoverBlock = lightPopoverMatch![1]
    expect(lightPopoverBlock).toContain('--fos-danger: #c42b31;')
    expect(lightPopoverBlock).toContain('--fos-danger-text: #c42b31;')
    expect(lightPopoverBlock).toContain('--fos-danger-soft: #fceded;')
    expect(lightPopoverBlock).toContain('--fos-warning-soft: #fcf1df;')
    expect(lightPopoverBlock).toContain('--fos-success-soft: #e9f5ee;')
    expect(lightPopoverBlock).toContain('--fos-shadow-pop: var(--wf-shadow-pop);')

    // Asset picker popover light shadow & semantic status tokens
    expect(css).toMatch(/html\[data-nori-theme="light"\]\s+\.wf-asset-picker-popover[\s\S]*?box-shadow:\s*var\(--wf-shadow-pop\);/)
    expect(css).not.toContain('#4ade80')
    expect(css).not.toContain('rgba(34, 197, 94')
    expect(css).toMatch(/\.wf-asset-picker-ready-toggle\.is-active\s*\{[^}]*color:\s*var\(--fos-success\);/)

    // S3 direct upload hover & empty frame badge light rules
    expect(css).toMatch(/\.wf-asset-overlay\.is-visible\s+\.wf-asset-overlay-btn\.is-direct-upload:hover\s*\{[^}]*background:\s*var\(--fos-primary\);[^}]*color:\s*var\(--fos-on-cta\);/)
    expect(css).toContain('html[data-nori-theme="light"] .wf-asset-frame:not(:has(img)) .wf-asset-status')

    // S5 screening stage & empty reel tile light rules
    expect(css).toContain('html[data-nori-theme="light"] .wf-screening-stage')
    expect(css).toContain('html[data-nori-theme="light"] .wf-screening-viewport:not(.has-video)')
    expect(css).toContain('html[data-nori-theme="light"] .wf-screening-seg::before')
    expect(css).toContain('.wf-reel-media:not(.has-media)')
    expect(css).toContain('.wf-reel-media:not(.has-media) .wf-reel-state-overlay')

    // Select option reset & dialogue delivery light borders/bgs
    expect(css).toMatch(/\.wf-select option\s*\{\s*color:\s*var\(--fos-text-1\);\s*background:\s*var\(--fos-bg-2\);\s*\}/)
    expect(css).toContain('html[data-nori-theme="light"] .wf-dialogue-row.is-offscreen')

    // Create modal (.bw-cp-*), VisualStylePicker, CreateProjectDialog (.cpd-*), backdrop/switch polish
    expect(css).not.toContain('--wf-accent')
    expect(css).not.toContain('#818cf8')
    expect(css).not.toContain('#10b981')
    expect(css).not.toContain('#f87171')
    expect(css).toContain('.bw-cp-style-mini:not(.is-more)')
    expect(css).toContain('html[data-nori-theme="light"] .wf-style-card:hover')
    expect(css).toContain('html[data-nori-theme="light"] .fos-viewport-theme .create-project-overlay.cpd-overlay')
    expect(css).toContain('html[data-nori-theme="light"] .fos-viewport-theme .create-project-dialog.is-compact.cpd-studio')
    expect(css).toContain('html[data-nori-theme="light"] .fos-viewport-theme .wf-modal-backdrop')
    expect(css).toContain('html[data-nori-theme="light"] .bw-cp-switch')
    expect(css).toContain('html[data-nori-theme="light"] .wf-dock-scrim')
  })

  it('renders Stage1ScriptAnalysisView with dark scope strictly on video frame and light Paper metadata/cut markers', async () => {
    const renderS1 = (artifact: OriginalScriptArtifact | null) => root.render(
      <Stage1ScriptAnalysisView
        item={makeItem()}
        artifact={artifact}
        isTrialView={false}
        stageState={stageState}
        running={false}
        saving={false}
        canManageSkills={false}
        onRunStage={vi.fn()}
        onSaveDraft={vi.fn()}
        onApproveAndNext={vi.fn()}
        onDirtyChange={vi.fn()}
        onNotify={vi.fn()}
      />,
    )

    // Unparsed video preview card
    await act(async () => renderS1(null))
    const unparsedWrap = container.querySelector('.wf-s1-player-wrap')!
    expect(unparsedWrap).not.toBeNull()
    expect(unparsedWrap.classList.contains('nori-force-dark')).toBe(false)
    const unparsedFrame = unparsedWrap.querySelector('.wf-s1-player-frame')!
    expect(unparsedFrame.classList.contains('nori-force-dark')).toBe(true)
    expect(unparsedFrame.querySelector('video.wf-s1-video')).not.toBeNull()

    // Parsed split view with media metadata and cut markers outside nori-force-dark
    await act(async () => renderS1(s1Artifact))
    const parsedWrap = container.querySelector('.wf-s1-player-wrap')!
    expect(parsedWrap).not.toBeNull()
    expect(parsedWrap.classList.contains('nori-force-dark')).toBe(false)
    const parsedFrame = parsedWrap.querySelector('.wf-s1-player-frame')!
    expect(parsedFrame.classList.contains('nori-force-dark')).toBe(true)
    expect(parsedFrame.querySelector('video.wf-s1-video')).not.toBeNull()

    const meta = parsedWrap.querySelector('.wf-s1-media-meta')!
    const markers = parsedWrap.querySelector('.wf-s1-cut-markers')!
    const cutBtn = markers.querySelector('.wf-timecode-btn')!
    expect(meta.closest('.nori-force-dark')).toBeNull()
    expect(markers.closest('.nori-force-dark')).toBeNull()
    expect(cutBtn.closest('.nori-force-dark')).toBeNull()
  })

  it('renders Stage5ScreeningRoomView with dark matte scoped strictly to playable video/poster tiles', async () => {
    await act(async () => root.render(
      <Stage5ScreeningRoomView
        item={makeItem({ currentStage: 'video_gen' })}
        storyboardArtifact={null}
        artifact={makeVideoArtifact()}
        stageState={stageState}
        running={false}
        materializing={false}
        onGenerateVideos={vi.fn()}
        onSelectTake={vi.fn()}
        onMaterializeCanvas={vi.fn()}
        onJumpToStoryboard={vi.fn()}
      />,
    ))

    // Stage section, controls, and timeline stay in Day Mode (not forced dark)
    const stage = container.querySelector('.wf-screening-stage')!
    expect(stage).not.toBeNull()
    expect(stage.classList.contains('nori-force-dark')).toBe(false)
    expect(stage.querySelector('.wf-screening-controls')?.closest('.nori-force-dark')).toBeNull()
    expect(stage.querySelector('.wf-screening-timeline')?.closest('.nori-force-dark')).toBeNull()

    // Shot 01 has video -> viewport has has-video + nori-force-dark
    const viewport = stage.querySelector('.wf-screening-viewport')!
    expect(viewport.classList.contains('has-video')).toBe(true)
    expect(viewport.classList.contains('nori-force-dark')).toBe(true)

    // Reel cards: S01 (video) & S04 (ready poster) have has-media + nori-force-dark; S02 (queued) & S03 (failed) do not
    const reelMedia = Array.from(container.querySelectorAll<HTMLElement>('.wf-shot-reel .wf-reel-media'))
    expect(reelMedia).toHaveLength(4)
    expect(reelMedia[0].classList.contains('has-media')).toBe(true)
    expect(reelMedia[0].classList.contains('nori-force-dark')).toBe(true)
    expect(reelMedia[1].classList.contains('has-media')).toBe(false)
    expect(reelMedia[1].classList.contains('nori-force-dark')).toBe(false)
    expect(reelMedia[2].classList.contains('has-media')).toBe(false)
    expect(reelMedia[2].classList.contains('nori-force-dark')).toBe(false)
    expect(reelMedia[3].classList.contains('has-media')).toBe(true)
    expect(reelMedia[3].classList.contains('nori-force-dark')).toBe(true)

    // Triggering video error on active viewport drops has-video + nori-force-dark cleanly for Day-Mode error card
    const mainVideo = viewport.querySelector<HTMLVideoElement>('video.wf-screening-video')!
    await act(async () => mainVideo.dispatchEvent(new Event('error', { bubbles: true })))
    expect(viewport.classList.contains('has-video')).toBe(false)
    expect(viewport.classList.contains('nori-force-dark')).toBe(false)
    expect(viewport.querySelector('.wf-screening-state')).not.toBeNull()

    // Triggering video error on S01 reel thumbnail drops has-media + nori-force-dark cleanly
    const reelVideo = reelMedia[0].querySelector<HTMLVideoElement>('video')!
    await act(async () => reelVideo.dispatchEvent(new Event('error', { bubbles: true })))
    expect(reelMedia[0].classList.contains('has-media')).toBe(false)
    expect(reelMedia[0].classList.contains('nori-force-dark')).toBe(false)

    // Selecting empty/failed shot S03 keeps screening viewport in Day Mode (no has-video / nori-force-dark)
    const reelCards = Array.from(container.querySelectorAll<HTMLElement>('.wf-shot-reel .wf-reel-card'))
    await act(async () => reelCards[2].dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(viewport.classList.contains('has-video')).toBe(false)
    expect(viewport.classList.contains('nori-force-dark')).toBe(false)
    expect(viewport.querySelector('.wf-screening-state')?.textContent).toContain('尚未成片')
  })
})
