import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_WORKFLOW_MODEL_CONFIG,
  VIDEO_UNDERSTANDING_MODEL_OPTIONS,
  normalizeVideoUnderstandingModel,
  normalizeWorkflowModelConfig,
  resolveVideoUnderstandingModelLabel,
} from '@/lib/batch-workflow/types'
import { projectHref, projectLinkProps, toNavigationLinkHref } from '@/lib/projects/navigation'

const openLuxMocks = vi.hoisted(() => ({
  getProviderConfig: vi.fn(),
  getObjectBuffer: vi.fn(),
  startVideoTimingProbe: vi.fn(),
  recordTextUsage: vi.fn(),
  recordServiceUsage: vi.fn(async () => undefined),
}))

vi.mock('@/lib/api-config', () => ({
  getProviderConfig: openLuxMocks.getProviderConfig,
}))
vi.mock('@/lib/storage', () => ({
  getObjectBuffer: openLuxMocks.getObjectBuffer,
}))
vi.mock('@/lib/video-repaint/cut-detection', () => ({
  startVideoTimingProbe: openLuxMocks.startVideoTimingProbe,
}))
vi.mock('@/lib/billing/runtime-usage', () => ({
  recordTextUsage: openLuxMocks.recordTextUsage,
}))
vi.mock('@/lib/platform-services/usage', () => ({
  recordServiceUsage: openLuxMocks.recordServiceUsage,
}))

import {
  resolveOpenLuxGeminiVideoEndpoint,
  understandStorageVideoWithGemini,
} from '@/lib/providers/openlux/video-understanding'

function readSource(relativePath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relativePath), 'utf8')
}

describe('Dual-engine S1 video understanding contract', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('normalizes Gemini and Doubao video understanding model ids and aliases', () => {
    expect(VIDEO_UNDERSTANDING_MODEL_OPTIONS.map((item) => item.id)).toEqual([
      'gemini-3.8-flash',
      'doubao-seed-2-1-pro',
    ])
    expect(normalizeVideoUnderstandingModel('gemini-3.8-flash')).toBe('gemini-3.8-flash')
    expect(normalizeVideoUnderstandingModel('openlux::gemini-3.8-flash')).toBe('gemini-3.8-flash')
    expect(normalizeVideoUnderstandingModel('gemini')).toBe('gemini-3.8-flash')
    expect(normalizeVideoUnderstandingModel('doubao-seed-2-1-pro')).toBe('doubao-seed-2-1-pro')
    expect(normalizeVideoUnderstandingModel('doubao-seed-2-1-pro-260628')).toBe('doubao-seed-2-1-pro')
    expect(normalizeVideoUnderstandingModel('ark::doubao-seed-2-1-pro-260628')).toBe('doubao-seed-2-1-pro')
    expect(normalizeVideoUnderstandingModel(undefined)).toBe(DEFAULT_WORKFLOW_MODEL_CONFIG.videoUnderstandingModel)

    expect(resolveVideoUnderstandingModelLabel('openlux::gemini-3.8-flash')).toBe('Gemini 3.6 Flash')
    expect(resolveVideoUnderstandingModelLabel('openlux::gemini-3.6-flash')).toBe('Gemini 3.6 Flash')
    expect(resolveVideoUnderstandingModelLabel('doubao-seed-2-1-pro-260628')).toBe('豆包 Seed 2.1 Pro')

    const cfg = normalizeWorkflowModelConfig({ videoUnderstandingModel: 'gemini-3.8-flash' })
    expect(cfg.videoUnderstandingModel).toBe('gemini-3.8-flash')
  })

  it('builds the OpenLux native Gemini v1beta generateContent endpoint cleanly', () => {
    expect(resolveOpenLuxGeminiVideoEndpoint('https://api.openlux.ai/v1')).toBe(
      'https://api.openlux.ai/v1beta/models/gemini-3.6-flash:generateContent',
    )
    expect(resolveOpenLuxGeminiVideoEndpoint('https://api.openlux.ai/v1/')).toBe(
      'https://api.openlux.ai/v1beta/models/gemini-3.6-flash:generateContent',
    )
    expect(resolveOpenLuxGeminiVideoEndpoint('https://custom.proxy.example')).toBe(
      'https://custom.proxy.example/v1beta/models/gemini-3.6-flash:generateContent',
    )
  })

  it('calls OpenLux Gemini native generateContent with inline_data, timing hints, and thinkingBudget=0', async () => {
    openLuxMocks.getProviderConfig.mockResolvedValue({
      id: 'openlux',
      name: 'OpenLux',
      apiKey: 'sk-test-openlux-key',
      baseUrl: 'https://api.openlux.ai/v1',
    })
    openLuxMocks.getObjectBuffer.mockResolvedValue(Buffer.from('fake-mp4-bytes'))
    const dispose = vi.fn(async () => undefined)
    openLuxMocks.startVideoTimingProbe.mockReturnValue({
      duration: Promise.resolve(12.5),
      cuts: Promise.resolve({ status: 'done', cutTimes: [3.2, 7.8] }),
      dispose,
    })

    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => (
      new Response(JSON.stringify({
        candidates: [{
          finishReason: 'STOP',
          content: {
            parts: [{
              text: JSON.stringify({
                title: '测试短片',
                summary: '开场反转',
                beats: [{ beatIndex: 1, sceneHeading: '办公室', visualAction: '特写', dialogue: '你好' }],
              }),
            }],
          },
        }],
        usageMetadata: {
          promptTokenCount: 320,
          candidatesTokenCount: 110,
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    )) as unknown as typeof fetch

    const result = await understandStorageVideoWithGemini({
      userId: 'ws-1',
      projectId: 'proj-1',
      storageKey: 'uploads/demo.mp4',
      fileName: 'demo.mp4',
      systemPrompt: '你是专业剧本拆解导演',
      userPrompt: '输出 JSON',
      samplingPreset: 'standard',
      fetchImpl,
      compressVideo: async ({ buffer }) => ({ buffer, mimeType: 'video/mp4', fps: 1.5 }),
    })

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [calledUrl, calledInit] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(calledUrl).toBe('https://api.openlux.ai/v1beta/models/gemini-3.6-flash:generateContent')
    expect((calledInit.headers as Record<string, string>)['x-goog-api-key']).toBe('sk-test-openlux-key')

    const body = JSON.parse(String(calledInit.body))
    expect(body.systemInstruction.parts[0].text).toBe('你是专业剧本拆解导演')
    expect(body.generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 })
    expect(body.contents[0].parts[0].inline_data).toEqual({
      mime_type: 'video/mp4',
      data: Buffer.from('fake-mp4-bytes').toString('base64'),
    })
    expect(body.contents[0].parts[1].text).toContain('12.50 秒')
    expect(body.contents[0].parts[1].text).toContain('00:03.2')

    expect(result.model).toBe('openlux::gemini-3.6-flash')
    expect(result.durationSeconds).toBe(12.5)
    expect(result.cutHints).toEqual([3.2, 7.8])
    expect(result.json).toMatchObject({ title: '测试短片' })
    expect(result.usage).toEqual({ inputTokens: 320, outputTokens: 110 })
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(openLuxMocks.recordTextUsage).toHaveBeenCalledWith({
      model: 'openlux::gemini-3.6-flash',
      inputTokens: 320,
      outputTokens: 110,
    })
  })
})

describe('Workflow navigation 404 prevention & lifecycle guards', () => {
  it('splits query-bearing hrefs so next-intl Link never double-encodes ? into %3F', () => {
    expect(toNavigationLinkHref(projectHref('work-123'))).toEqual(projectLinkProps('work-123'))
    expect(toNavigationLinkHref('/projects?work_id=w%201&tab=all')).toEqual({
      pathname: '/projects',
      query: { work_id: 'w 1', tab: 'all' },
    })
    expect(toNavigationLinkHref('/projects')).toEqual({ pathname: '/projects' })
  })

  it('prevents { pathname: parentProjectHref } double-encoding in CanvasChrome and EmptyCanvasChrome', () => {
    const emptyChrome = readSource('src/features/canvas/components/EmptyCanvasChrome.tsx')
    const canvasChrome = readSource('src/features/canvas/components/CanvasChrome.tsx')

    expect(emptyChrome).not.toContain('{ pathname: parentProjectHref }')
    expect(canvasChrome).not.toContain('{ pathname: parentProjectHref }')
    expect(emptyChrome).toContain('toNavigationLinkHref(parentProjectHref)')
    expect(canvasChrome).toContain('toNavigationLinkHref(parentProjectHref)')
    expect(emptyChrome).toContain('canvas-return-batch-workflow')
    expect(canvasChrome).toContain('canvas-return-batch-workflow')
  })

  it('provides back-to-project navigation, work actions, and deleted-project guard in BatchWorkflowClient', () => {
    const client = readSource('src/components/batch-workflow/BatchWorkflowClient.tsx')
    const moreMenu = readSource('src/components/batch-workflow/WorkflowMoreMenu.tsx')
    expect(client).toContain('data-testid="wf-back-to-project"')
    expect(client).toContain('<WorkflowMoreMenu entries={moreMenuEntries} />')
    expect(moreMenu).toContain('data-testid="wf-more-menu-trigger"')
    expect(client).toContain("id: 'rename'")
    expect(client).toContain("id: 'delete'")
    expect(client).toContain('data-testid="wf-project-unavailable"')
    expect(client).toContain("openModelPopover === 'video_understanding'")
    expect(client).toContain('rememberProjectCreationMode(projectId, \'batch_workflow\')')
  })
})
