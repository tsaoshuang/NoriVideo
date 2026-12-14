import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const providerConfigMock = vi.hoisted(() => ({
  getProviderConfig: vi.fn(),
}))

vi.mock('@/lib/api-config', () => providerConfigMock)
vi.mock('@/lib/media/outbound-image', () => ({
  normalizeToPublicImageUrlForGeneration: vi.fn(async (url: string) => url),
  normalizeReferenceImagesForGeneration: vi.fn(async (urls: string[]) => urls),
  normalizeToOriginalMediaUrl: vi.fn(async (url: string) => url),
}))

import { parseExternalId, pollAsyncTask } from '@/lib/async-poll'
import { buildTopenrouterVideoRequest, generateTopenrouterVideo } from '@/lib/providers/topenrouter/video'
import { pollTopenrouterTask, queryTopenrouterTaskStatus } from '@/lib/providers/topenrouter/poll'
import { formatTopenrouterExternalId } from '@/lib/providers/topenrouter/external-id'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('TopenRouter Wan 3.0 video synthesis & task polling', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    providerConfigMock.getProviderConfig.mockResolvedValue({
      apiKey: 'tr-wan-gateway-token',
      baseUrl: 'https://tp-api.chinadatapay.com:8000',
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('submits text-to-video to /api/v1/services/aigc/video-generation/video-synthesis with uppercase resolution and audio flag', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      output: {
        task_status: 'PENDING',
        task_id: 'task_7K4M2P9Q8R6T3V5X1Y0A4B7C9D2E6F8G',
      },
      request_id: 'req_20260904_001',
    }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await generateTopenrouterVideo({
      userId: 'u1',
      imageUrl: '',
      prompt: '一只小猫在月光下的屋顶上奔跑',
      options: {
        provider: 'topenrouter',
        modelId: 'wan3.0-video',
        modelKey: 'topenrouter::wan3.0-video',
        resolution: '480p',
        aspectRatio: '16:9',
        duration: 5,
        generateAudio: true,
        promptExtend: true,
        watermark: false,
        seed: 42,
      },
    })

    expect(result.success).toBe(true)
    expect(result.async).toBe(true)
    expect(result.requestId).toBe('task_7K4M2P9Q8R6T3V5X1Y0A4B7C9D2E6F8G')
    expect(result.externalId).toBe(formatTopenrouterExternalId({
      providerId: 'topenrouter',
      modelId: 'wan3.0-video',
      taskId: 'task_7K4M2P9Q8R6T3V5X1Y0A4B7C9D2E6F8G',
    }))

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://tp-api.chinadatapay.com:8000/api/v1/services/aigc/video-generation/video-synthesis')
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({
      Authorization: 'Bearer tr-wan-gateway-token',
      'Content-Type': 'application/json',
    })
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'wan3.0-video',
      input: {
        prompt: '一只小猫在月光下的屋顶上奔跑',
      },
      parameters: {
        resolution: '480P',
        ratio: '16:9',
        duration: 5,
        audio: true,
        seed: 42,
        prompt_extend: true,
        watermark: false,
      },
    })
  })

  it('submits wan3.0-video-prime first/last frame directly without Seedance face-pass asset registration', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      output: {
        task_status: 'PENDING',
        task_id: 'task_prime_flf_1',
      },
      request_id: 'req_prime_1',
    }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await generateTopenrouterVideo({
      userId: 'u1',
      imageUrl: 'https://cdn.example.com/first.png',
      prompt: '镜头缓慢推进，人物自然地转头并微笑。',
      options: {
        provider: 'topenrouter',
        modelId: 'wan3.0-video-prime',
        modelKey: 'topenrouter::wan3.0-video-prime',
        lastFrameImageUrl: 'https://cdn.example.com/last.png',
        resolution: '720p',
        duration: -1,
        generateAudio: false,
      },
    })

    expect(result.requestId).toBe('task_prime_flf_1')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'wan3.0-video-prime',
      input: {
        prompt: '镜头缓慢推进，人物自然地转头并微笑。',
        media: [
          { type: 'first_frame', url: 'https://cdn.example.com/first.png' },
          { type: 'last_frame', url: 'https://cdn.example.com/last.png' },
        ],
      },
      parameters: {
        resolution: '720P',
        duration: -1,
        audio: false,
        prompt_extend: false,
      },
    })
  })

  it('builds multimodal reference media requests and rejects first_frame + reference mixing', async () => {
    const { body } = await buildTopenrouterVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: '参考人物与背景生成一段电影级镜头',
      options: {
        provider: 'topenrouter',
        modelId: 'wan3.0-video',
        modelKey: 'topenrouter::wan3.0-video',
        referenceImages: ['https://cdn.example.com/char.png', 'https://cdn.example.com/scene.png'],
        videos: ['https://cdn.example.com/motion.mp4'],
        audios: ['https://cdn.example.com/voice.mp3'],
        aspectRatio: 'auto',
        resolution: '1080p',
        duration: 8,
      },
    })

    expect(body).toEqual({
      model: 'wan3.0-video',
      input: {
        prompt: '参考人物与背景生成一段电影级镜头',
        media: [
          { type: 'reference_image', url: 'https://cdn.example.com/char.png' },
          { type: 'reference_image', url: 'https://cdn.example.com/scene.png' },
          { type: 'reference_video', url: 'https://cdn.example.com/motion.mp4' },
          { type: 'reference_audio', url: 'https://cdn.example.com/voice.mp3' },
        ],
      },
      parameters: {
        resolution: '1080P',
        ratio: 'adaptive',
        duration: 8,
        audio: true,
        prompt_extend: false,
      },
    })

    await expect(buildTopenrouterVideoRequest({
      userId: 'u1',
      imageUrl: 'https://cdn.example.com/first.png',
      prompt: 'conflict',
      options: {
        provider: 'topenrouter',
        modelId: 'wan3.0-video',
        modelKey: 'topenrouter::wan3.0-video',
        referenceImages: ['https://cdn.example.com/ref.png'],
      },
    })).rejects.toThrow('TOPENROUTER_WAN_MEDIA_MODE_CONFLICT')

    await expect(buildTopenrouterVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: 'invalid duration',
      options: {
        provider: 'topenrouter',
        modelId: 'wan3.0-video',
        modelKey: 'topenrouter::wan3.0-video',
        duration: 1,
      },
    })).rejects.toThrow('TOPENROUTER_VIDEO_DURATION_UNSUPPORTED')

    await expect(buildTopenrouterVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: 'invalid ratio',
      options: {
        provider: 'topenrouter',
        modelId: 'wan3.0-video',
        modelKey: 'topenrouter::wan3.0-video',
        aspectRatio: '21:9',
      },
    })).rejects.toThrow('TOPENROUTER_VIDEO_RATIO_UNSUPPORTED')
  })

  it('polls Wan 3.0 tasks via GET /api/v1/tasks/{task_id} through pollAsyncTask and settles output_video_duration + SR', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        request_id: 'req_1',
        output: { task_id: 'task_wan_99', task_status: 'PENDING' },
      }))
      .mockResolvedValueOnce(jsonResponse({
        request_id: 'req_2',
        output: { task_id: 'task_wan_99', task_status: 'UNKNOWN' },
      }))
      .mockResolvedValueOnce(jsonResponse({
        request_id: 'req_3',
        output: {
          task_id: 'task_wan_99',
          task_status: 'SUCCEEDED',
          video_url: 'https://example.com/result/video.mp4',
        },
        usage: {
          video_count: 1,
          duration: 5.0,
          input_video_duration: 2.0,
          output_video_duration: 6.5,
          fps: 30,
          SR: 720,
          ratio: '9:16',
        },
      }))
    vi.stubGlobal('fetch', fetchMock)

    const externalId = formatTopenrouterExternalId({
      providerId: 'topenrouter',
      modelId: 'wan3.0-video-prime',
      taskId: 'task_wan_99',
    })
    expect(parseExternalId(externalId)).toMatchObject({
      provider: 'TOPENROUTER',
      type: 'VIDEO',
      requestId: 'task_wan_99',
    })

    await expect(pollAsyncTask(externalId, 'u1')).resolves.toEqual({ status: 'pending' })
    await expect(pollAsyncTask(externalId, 'u1')).resolves.toEqual({ status: 'pending' })
    await expect(pollAsyncTask(externalId, 'u1')).resolves.toEqual({
      status: 'completed',
      resultUrl: 'https://example.com/result/video.mp4',
      videoUrl: 'https://example.com/result/video.mp4',
      durationSeconds: 6.5,
      resolution: '720p',
      aspectRatio: '9:16',
      fps: 30,
    })

    for (const [url, init] of fetchMock.mock.calls as unknown as Array<[string, RequestInit]>) {
      expect(url).toBe('https://tp-api.chinadatapay.com:8000/api/v1/tasks/task_wan_99')
      expect(init.method).toBe('GET')
    }
  })

  it('handles Wan 3.0 FAILED/CANCELED terminals, transient 429/5xx/network retries, and permanent 404 errors', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ code: 'rate_limit', message: 'too many requests' }, 429))
      .mockResolvedValueOnce(jsonResponse({ code: 'InternalError', message: 'upstream busy' }, 502))
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(jsonResponse({
        output: {
          task_id: 'task_err_1',
          task_status: 'FAILED',
          code: 'Failed to download multimodal content',
          message: 'image url unreachable',
        },
      }))
      .mockResolvedValueOnce(jsonResponse({
        code: 'InvalidParameter',
        message: 'task not found',
        data: null,
      }, 404))
    vi.stubGlobal('fetch', fetchMock)

    const baseInput = {
      taskId: 'task_err_1',
      modelId: 'wan3.0-video',
      apiKey: 'tr-wan-gateway-token',
    }
    await expect(queryTopenrouterTaskStatus(baseInput)).resolves.toEqual({ status: 'pending' })
    await expect(queryTopenrouterTaskStatus(baseInput)).resolves.toEqual({ status: 'pending' })
    await expect(queryTopenrouterTaskStatus(baseInput)).resolves.toEqual({ status: 'pending' })

    const failed = await queryTopenrouterTaskStatus(baseInput)
    expect(failed.status).toBe('failed')
    expect(failed.error).toContain('Failed to download multimodal content')

    const notFound = await queryTopenrouterTaskStatus(baseInput)
    expect(notFound.status).toBe('failed')
    expect(notFound.error).toContain('404')
  })

  it('keeps Seedance polling on /api/v3/contents/generations/tasks/{task_id} via pollTopenrouterTask', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      id: 'cgt-seedance-1',
      status: 'succeeded',
      content: { video_url: 'https://example.com/seedance.mp4' },
      duration: 5,
      resolution: '720p',
      usage: { completion_tokens: 108000 },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const externalId = formatTopenrouterExternalId({
      providerId: 'topenrouter',
      modelId: 'doubao-seedance-2-5-260628',
      taskId: 'cgt-seedance-1',
    })
    const parsed = parseExternalId(externalId)
    const polled = await pollTopenrouterTask({
      taskId: parsed.requestId,
      userId: 'u1',
      providerToken: parsed.providerToken,
      modelToken: parsed.modelKeyToken,
    })

    expect(polled).toMatchObject({
      status: 'completed',
      videoUrl: 'https://example.com/seedance.mp4',
      actualVideoTokens: 108000,
    })
    const [url] = fetchMock.mock.calls[0] as unknown as [string]
    expect(url).toBe('https://tp-api.chinadatapay.com:8000/api/v3/contents/generations/tasks/cgt-seedance-1')
  })

  it('defaults parameters.prompt_extend to false across Wan 3.0 models and modes, honors explicit true/false overrides, and omits on non-Wan models', async () => {
    for (const modelId of ['wan3.0-video', 'wan3.0-video-prime'] as const) {
      const t2v = await buildTopenrouterVideoRequest({
        userId: 'u1',
        imageUrl: '',
        prompt: '无人机航拍雪山日出',
        options: {
          provider: 'topenrouter',
          modelId,
          modelKey: `topenrouter::${modelId}`,
        },
      })
      expect((t2v.body as { parameters: Record<string, unknown> }).parameters.prompt_extend, `${modelId} t2v`).toBe(false)

      const i2vEmptyPrompt = await buildTopenrouterVideoRequest({
        userId: 'u1',
        imageUrl: 'https://cdn.example.com/first.png',
        prompt: '',
        options: {
          provider: 'topenrouter',
          modelId,
          modelKey: `topenrouter::${modelId}`,
        },
      })
      expect((i2vEmptyPrompt.body as { parameters: Record<string, unknown> }).parameters.prompt_extend, `${modelId} i2v`).toBe(false)
    }

    const camelTrueOverride = await buildTopenrouterVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: '显式开启扩写',
      options: {
        provider: 'topenrouter',
        modelId: 'wan3.0-video',
        modelKey: 'topenrouter::wan3.0-video',
        promptExtend: true,
      },
    })
    expect((camelTrueOverride.body as { parameters: Record<string, unknown> }).parameters.prompt_extend).toBe(true)

    const snakeTrueOverride = await buildTopenrouterVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: '显式开启扩写',
      options: {
        provider: 'topenrouter',
        modelId: 'wan3.0-video-prime',
        modelKey: 'topenrouter::wan3.0-video-prime',
        prompt_extend: true,
      },
    })
    expect((snakeTrueOverride.body as { parameters: Record<string, unknown> }).parameters.prompt_extend).toBe(true)

    const camelOverride = await buildTopenrouterVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: '关闭扩写',
      options: {
        provider: 'topenrouter',
        modelId: 'wan3.0-video',
        modelKey: 'topenrouter::wan3.0-video',
        promptExtend: false,
      },
    })
    expect((camelOverride.body as { parameters: Record<string, unknown> }).parameters.prompt_extend).toBe(false)

    const snakeOverride = await buildTopenrouterVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: '关闭扩写',
      options: {
        provider: 'topenrouter',
        modelId: 'wan3.0-video-prime',
        modelKey: 'topenrouter::wan3.0-video-prime',
        prompt_extend: false,
      },
    })
    expect((snakeOverride.body as { parameters: Record<string, unknown> }).parameters.prompt_extend).toBe(false)

    const seedanceReq = await buildTopenrouterVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: 'seedance prompt',
      options: {
        provider: 'topenrouter',
        modelId: 'doubao-seedance-2-5-260628',
        modelKey: 'topenrouter::doubao-seedance-2-5-260628',
        promptExtend: true,
        prompt_extend: true,
      },
    })
    const serializedSeedance = JSON.stringify(seedanceReq.body)
    expect(serializedSeedance).not.toContain('prompt_extend')
    expect(serializedSeedance).not.toContain('promptExtend')
  })
})
