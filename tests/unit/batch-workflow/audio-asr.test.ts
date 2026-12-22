import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildAsrPromptBlock,
  extractAndTranscribeAudio,
  parseTotalSilenceDurationSec,
  resolveAsrConfig,
  sliceAsrTranscriptForWindow,
  transcribeWithOpenAiCompatible,
  transcribeWithVolcengineAuc,
  type AsrTranscriptArtifact,
} from '@/lib/batch-workflow/audio-asr'
import { understandStorageVideoWithSkill } from '@/lib/volcengine/video-understanding'
import { understandStorageVideoWithGemini } from '@/lib/providers/openlux/video-understanding'
import { analyzeStorageVideoForStage1 } from '@/lib/batch-workflow/long-video-understanding'

vi.mock('@/lib/storage', () => ({
  getObjectBuffer: vi.fn(async () => Buffer.from('fake-mp4-data')),
  downloadObjectToFile: vi.fn(async (_key: string, outPath: string) => {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(outPath, Buffer.from('fake-long-mp4'))
  }),
  uploadObject: vi.fn(async () => ({ key: 'tmp/asr/mock.mp3' })),
  getSignedObjectUrl: vi.fn(async (key: string) => `https://tos.example.com/${key}`),
  deleteObject: vi.fn(async () => undefined),
}))

vi.mock('@/lib/api-config', () => ({
  getProviderConfig: vi.fn(async () => ({
    id: 'openlux',
    apiKey: 'openlux-test-key',
    baseUrl: 'https://openlux.example.com',
  })),
}))

vi.mock('@/lib/video-repaint/cut-detection', () => ({
  startVideoTimingProbe: () => ({
    duration: Promise.resolve(12),
    cuts: Promise.resolve({ status: 'done' as const, cutTimes: [4.2] }),
    dispose: async () => undefined,
  }),
}))

describe('audio-asr module & S1 prompt injection', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    vi.restoreAllMocks()
    process.env = { ...originalEnv }
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it('resolves provider config cleanly and skips when disabled or unconfigured', () => {
    expect(resolveAsrConfig({} as NodeJS.ProcessEnv)).toBeNull()
    expect(
      resolveAsrConfig({
        ASR_PROVIDER: 'disabled',
        VOLCENGINE_ASR_APP_ID: 'app-1',
        VOLCENGINE_ASR_ACCESS_TOKEN: 'tok-1',
      } as unknown as NodeJS.ProcessEnv),
    ).toBeNull()

    expect(
      resolveAsrConfig({
        VOLCENGINE_ASR_APP_ID: 'app-1',
        VOLCENGINE_ASR_ACCESS_TOKEN: 'tok-1',
      } as unknown as NodeJS.ProcessEnv),
    ).toEqual({
      provider: 'volcengine_auc',
      appId: 'app-1',
      accessToken: 'tok-1',
      resourceId: 'volc.bigasr.auc',
    })

    expect(
      resolveAsrConfig({
        ASR_PROVIDER: 'openai_compatible',
        ASR_API_KEY: 'sk-test',
        ASR_BASE_URL: 'https://openlux.example.com/v1',
        ASR_MODEL: 'whisper-large-v3',
      } as unknown as NodeJS.ProcessEnv),
    ).toEqual({
      provider: 'openai_compatible',
      apiKey: 'sk-test',
      baseURL: 'https://openlux.example.com/v1',
      model: 'whisper-large-v3',
    })
  })

  it('parses ffmpeg silencedetect output accurately', () => {
    const stderr = [
      '[silencedetect @ 0x1] silence_start: 0',
      '[silencedetect @ 0x1] silence_end: 9.8 | silence_duration: 9.8',
    ].join('\n')
    expect(parseTotalSilenceDurationSec(stderr, 10)).toBeCloseTo(9.8, 2)
    expect(parseTotalSilenceDurationSec('no silence detected', 10)).toBe(0)
  })

  it('skips when no audio track or silent video or missing credentials', async () => {
    // 1. Missing credentials
    const noCreds = await extractAndTranscribeAudio({
      buffer: Buffer.from('video'),
      fileName: 'clip.mp4',
      deps: { resolveConfig: () => null },
    })
    expect(noCreds).toBeNull()

    // 2. No audio track
    const extractSpy = vi.fn()
    const noAudio = await extractAndTranscribeAudio({
      buffer: Buffer.from('video'),
      fileName: 'silent-track.mp4',
      deps: {
        resolveConfig: () => ({ provider: 'openai_compatible', apiKey: 'sk', model: 'whisper-1' }),
        probeMetadata: async () => ({ durationSec: 10, width: 1080, height: 1920, sizeBytes: 1000, hasAudio: false }),
        extractAudio: extractSpy,
      },
    })
    expect(noAudio).toBeNull()
    expect(extractSpy).not.toHaveBeenCalled()

    // 3. Silent video (speech < 0.5s)
    const transcribeSpy = vi.fn()
    const silentVideo = await extractAndTranscribeAudio({
      buffer: Buffer.from('video'),
      fileName: 'bgm-only.mp4',
      deps: {
        resolveConfig: () => ({ provider: 'openai_compatible', apiKey: 'sk', model: 'whisper-1' }),
        probeMetadata: async () => ({ durationSec: 10, width: 1080, height: 1920, sizeBytes: 1000, hasAudio: true }),
        extractAudio: async ({ outputPath }) => {
          const { writeFile } = await import('node:fs/promises')
          await writeFile(outputPath, Buffer.from('mp3'))
        },
        detectSpeech: async () => false,
        transcribeOpenAi: transcribeSpy,
      },
    })
    expect(silentVideo).toBeNull()
    expect(transcribeSpy).not.toHaveBeenCalled()
  })

  it('transcribes via Volcengine AUC polling with speakerHint and cleans up temp audio', async () => {
    let queryCount = 0
    const deleteAudio = vi.fn(async () => undefined)
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const target = String(url)
      if (target.endsWith('/submit')) {
        return new Response('{}', {
          status: 200,
          headers: { 'X-Api-Status-Code': '20000000' },
        })
      }
      queryCount += 1
      if (queryCount === 1) {
        return new Response('{}', {
          status: 200,
          headers: { 'X-Api-Status-Code': '20000001' },
        })
      }
      return new Response(
        JSON.stringify({
          result: {
            utterances: [
              { start_time: 1200, end_time: 4800, text: '这本《见人识相》你到底看没看？', speaker: 'A' },
              { start_time: 5100, end_time: 7600, text: '昨晚翻了两页，写得挺透。', additions: { speaker: 'B' } },
            ],
          },
        }),
        { status: 200, headers: { 'X-Api-Status-Code': '20000000' } },
      )
    })

    const res = await transcribeWithVolcengineAuc({
      config: { provider: 'volcengine_auc', appId: 'app', accessToken: 'tok', resourceId: 'volc.bigasr.auc' },
      mp3Buffer: Buffer.from('fake-mp3'),
      durationSec: 10,
      fetchImpl: fetchMock as unknown as typeof fetch,
      uploadAudio: async (key) => `https://tos.example.com/${key}`,
      deleteAudio,
    })

    expect(res.provider).toBe('volcengine_auc')
    expect(res.hasSpeech).toBe(true)
    expect(res.segments).toEqual([
      {
        index: 1,
        startSec: 1.2,
        endSec: 4.8,
        timecode: '00:01.2 - 00:04.8',
        speakerHint: '声纹A',
        text: '这本《见人识相》你到底看没看？',
      },
      {
        index: 2,
        startSec: 5.1,
        endSec: 7.6,
        timecode: '00:05.1 - 00:07.6',
        speakerHint: '声纹B',
        text: '昨晚翻了两页，写得挺透。',
      },
    ])
    expect(deleteAudio).toHaveBeenCalledOnce()
  })

  it('transcribes via OpenAI-compatible verbose_json endpoint', async () => {
    const createMock = vi.fn(async () => ({
      language: 'zh',
      segments: [
        { start: 0.5, end: 3.2, text: '冬至这天，必须吃饺子。' },
      ],
    }))

    const res = await transcribeWithOpenAiCompatible({
      config: { provider: 'openai_compatible', apiKey: 'sk-test', model: 'whisper-1' },
      mp3Buffer: Buffer.from('fake-mp3'),
      durationSec: 8,
      createClient: () => ({
        audio: { transcriptions: { create: createMock } },
      }),
    })

    expect(createMock).toHaveBeenCalledOnce()
    expect(res.provider).toBe('openai_compatible')
    expect(res.segments).toEqual([
      {
        index: 1,
        startSec: 0.5,
        endSec: 3.2,
        timecode: '00:00.5 - 00:03.2',
        text: '冬至这天，必须吃饺子。',
      },
    ])
  })

  it('slices long-video ASR transcript to segment-relative timecodes and enforces truncation limits', () => {
    const artifact: AsrTranscriptArtifact = {
      provider: 'volcengine_auc',
      language: 'zh',
      durationSec: 600,
      hasSpeech: true,
      segments: [
        { index: 1, startSec: 10, endSec: 15, timecode: '00:10.0 - 00:15.0', text: '第一段台词' },
        { index: 2, startSec: 299.5, endSec: 304, timecode: '04:59.5 - 05:04.0', speakerHint: '声纹1', text: '跨段边界台词' },
        { index: 3, startSec: 312, endSec: 318, timecode: '05:12.0 - 05:18.0', speakerHint: '声纹2', text: '第二段台词' },
      ],
    }

    const seg2 = sliceAsrTranscriptForWindow(artifact, 300, 600)!
    expect(seg2.segments).toHaveLength(2)
    expect(seg2.segments[0]).toMatchObject({
      index: 1,
      startSec: 0,
      endSec: 4,
      timecode: '00:00.0 - 00:04.0',
      speakerHint: '声纹1',
      text: '跨段边界台词',
    })
    expect(seg2.segments[1]).toMatchObject({
      index: 2,
      startSec: 12,
      endSec: 18,
      timecode: '00:12.0 - 00:18.0',
      speakerHint: '声纹2',
      text: '第二段台词',
    })

    // Truncation protection: > 120 segments and > 12,000 chars
    const hugeArtifact: AsrTranscriptArtifact = {
      provider: 'openai_compatible',
      language: 'zh',
      durationSec: 3600,
      hasSpeech: true,
      segments: Array.from({ length: 200 }, (_, i) => ({
        index: i + 1,
        startSec: i * 10,
        endSec: i * 10 + 5,
        timecode: `${String(Math.floor((i * 10) / 60)).padStart(2, '0')}:00.0 - ${String(Math.floor((i * 10) / 60)).padStart(2, '0')}:05.0`,
        text: '这是一段用于测试超长逐字稿截断保护的台词文本内容'.repeat(4),
      })),
    }

    const block = buildAsrPromptBlock(hugeArtifact)!
    expect(block).toContain('【独立 ASR 原声逐字稿')
    expect(block).toContain('音画冲突裁决原则')
    expect(block.length).toBeLessThanOrEqual(12_000)
    const bulletLines = block.split('\n').filter((l) => l.startsWith('- ['))
    expect(bulletLines.length).toBeLessThanOrEqual(120)
  })

  it('logs warning and falls back to null when ASR extraction or request throws/times out', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const res = await extractAndTranscribeAudio({
      buffer: Buffer.from('video'),
      fileName: 'timeout.mp4',
      deps: {
        resolveConfig: () => ({ provider: 'openai_compatible', apiKey: 'sk', model: 'whisper-1' }),
        probeMetadata: async () => ({ durationSec: 10, width: 1080, height: 1920, sizeBytes: 1000, hasAudio: true }),
        extractAudio: async () => {
          throw new Error('ASR_AUDIO_EXTRACT_FAILED: ffmpeg timed out')
        },
      },
    })

    expect(res).toBeNull()
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[asr] fallback to video-only'))
  })

  it('injects ASR block into Volcengine Ark and OpenLux Gemini S1 prompts and survives ASR failure', async () => {
    process.env.ARK_API_KEY = 'ark-test-key'
    process.env.OPENLUX_API_KEY = 'openlux-test-key'
    process.env.OPENLUX_BASE_URL = 'https://openlux.example.com'

    let arkPromptText = ''
    const arkFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url)
      if (target.endsWith('/api/v3/files')) {
        return new Response(JSON.stringify({ id: 'file-1', status: 'active' }), { status: 200 })
      }
      const body = JSON.parse(String(init?.body || '{}'))
      arkPromptText = (body.input?.[0]?.content as Array<{ type?: string; text?: string }> | undefined)?.find((c) => c.type === 'input_text')?.text || ''
      const sse = [
        'event: response.output_text.delta',
        `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: '{"beats":[]}' })}`,
        'event: response.completed',
        `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed' } })}`,
        '',
      ].join('\n')
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    })

    await understandStorageVideoWithSkill({
      storageKey: 'test/clip.mp4',
      knownDurationSeconds: 12,
      detectSceneCuts: false,
      fetchImpl: arkFetch as unknown as typeof fetch,
      asrTranscript: {
        provider: 'volcengine_auc',
        language: 'zh',
        durationSec: 12,
        hasSpeech: true,
        segments: [
          { index: 1, startSec: 1, endSec: 3, timecode: '00:01.0 - 00:03.0', speakerHint: '声纹1', text: '测试台词' },
        ],
      },
    })

    expect(arkPromptText).toContain('【独立 ASR 原声逐字稿')
    expect(arkPromptText).toContain('- [00:01.0 - 00:03.0] (声纹1) 测试台词')

    let geminiPromptText = ''
    const geminiFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'))
      geminiPromptText = (body.contents?.[0]?.parts as Array<{ text?: string }> | undefined)?.find((p) => typeof p.text === 'string')?.text || ''
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"beats":[]}' }] } }],
        }),
        { status: 200 },
      )
    })

    await understandStorageVideoWithGemini({
      storageKey: 'test/clip.mp4',
      userId: 'u1',
      knownDurationSeconds: 12,
      detectSceneCuts: false,
      compressVideo: async ({ buffer, mimeType }) => ({ buffer, mimeType, fps: 1 }),
      fetchImpl: geminiFetch as unknown as typeof fetch,
      asrTranscript: {
        provider: 'openai_compatible',
        language: 'zh',
        durationSec: 12,
        hasSpeech: true,
        segments: [
          { index: 1, startSec: 2, endSec: 4, timecode: '00:02.0 - 00:04.0', text: 'Gemini 台词' },
        ],
      },
    })

    expect(geminiPromptText).toContain('【独立 ASR 原声逐字稿')
    expect(geminiPromptText).toContain('- [00:02.0 - 00:04.0] Gemini 台词')
  })

  it('slices global ASR into each long-video segment userPrompt in analyzeStorageVideoForStage1', async () => {
    const segmentPrompts: string[] = []
    await analyzeStorageVideoForStage1({
      storageKey: 'long/movie.mp4',
      fileName: 'movie.mp4',
      itemTitle: '长片测试',
      workspaceOwnerId: 'u1',
      projectId: 'proj-1',
      videoEngine: 'gemini-3.8-flash',
      systemPrompt: 'sys',
      userPrompt: '分析长片',
      skipBilling: true,
      callMergeLlmJson: async () => ({
        modelKey: 'mock-merge-model',
        json: {
          title: '长片测试',
          beats: [{ beatIndex: 1, startSec: 0, endSec: 10, timecode: '00:00 - 00:10', sceneHeading: '场1', visualAction: '动作', dialogue: '台词1' }],
        },
      }),
      deps: {
        probeLocalVideoMetadata: async () => ({ durationSec: 420, width: 1280, height: 720, sizeBytes: 5_000_000, hasAudio: true }),
        detectSmartBoundaryTimes: async () => [210],
        sliceAndCompressSegmentToFile: async ({ outFilePath, segment }) => {
          const { writeFile } = await import('node:fs/promises')
          await writeFile(outFilePath, Buffer.from(`seg-${segment.segmentIndex}`))
          return { filePath: outFilePath, fps: 1, sizeBytes: 100 }
        },
        transcribeAudio: async () => ({
          provider: 'volcengine_auc',
          language: 'zh',
          durationSec: 420,
          hasSpeech: true,
          segments: [
            { index: 1, startSec: 10, endSec: 14, timecode: '00:10.0 - 00:14.0', text: '第一段对白' },
            { index: 2, startSec: 220, endSec: 225, timecode: '03:40.0 - 03:45.0', text: '第二段对白' },
          ],
        }),
        analyzeSegmentWithGemini: async (input) => {
          segmentPrompts.push(input.userPrompt || '')
          return {
            fileId: 'f1',
            model: 'gemini',
            fps: 1,
            durationSeconds: input.knownDurationSeconds ?? 210,
            cutHints: [],
            text: '{"beats":[{"beatIndex":1,"startSec":0,"endSec":10,"visualAction":"动作","dialogue":"台词"}]}',
            json: { beats: [{ beatIndex: 1, startSec: 0, endSec: 10, visualAction: '动作', dialogue: '台词' }] },
            usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
            incomplete: false,
          }
        },
      },
    })

    expect(segmentPrompts).toHaveLength(2)
    const seg1Prompt = segmentPrompts.find((p) => p.includes('第 1/2 段'))
    const seg2Prompt = segmentPrompts.find((p) => p.includes('第 2/2 段'))
    expect(seg1Prompt).toContain('第一段对白')
    expect(seg2Prompt).toContain('第二段对白')
  })
})
