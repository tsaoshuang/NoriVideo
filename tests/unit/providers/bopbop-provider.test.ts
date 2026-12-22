import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const TEST_API_KEY = 'sk-bopbop-unit-test-secret-0123456789'

const apiConfigMock = vi.hoisted(() => ({
  getProviderConfig: vi.fn(),
  resolveModelSelection: vi.fn(),
}))

const outboundImageMock = vi.hoisted(() => ({
  normalizeReferenceImagesForGeneration: vi.fn(async (urls: string[]) => urls),
  normalizeToOriginalMediaUrl: vi.fn(async (url: string) => url),
}))

vi.mock('@/lib/api-config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api-config')>()
  return {
    ...actual,
    getProviderConfig: apiConfigMock.getProviderConfig,
    resolveModelSelection: apiConfigMock.resolveModelSelection,
  }
})

vi.mock('@/lib/media/outbound-image', () => outboundImageMock)

vi.mock('@/lib/platform-services/usage', () => ({
  recordServiceUsageInBackground: vi.fn(),
}))

import { parseExternalId, pollAsyncTask, resolveExecutedModelKeyFromExternalId } from '@/lib/async-poll'
import { resolveCanvasGenerationInputSchema } from '@/lib/canvas/generation-input-schema'
import { sanitizePublicError } from '@/lib/errors/sanitize-public-error'
import { generateImage, generateVideo } from '@/lib/generator-api'
import { resolveBuiltinCapabilitiesByModelKey } from '@/lib/model-capabilities/lookup'
import * as pricingCatalog from '@/lib/model-pricing/catalog'
import {
  MODEL_PROVIDER,
  MODEL_PROVIDER_PRESETS,
  isSupportedModelProvider,
  normalizeModelProviderKey,
} from '@/lib/model-provider-contract'
import {
  ensureBopbopCatalogRegistered,
  getBopbopModelDefinition,
  listBopbopCatalogModels,
  listBopbopSelectableModels,
} from '@/lib/providers/bopbop/catalog'
import {
  BOPBOP_DEFAULT_BASE_URL,
  buildBopbopUrl,
  extractBopbopErrorDetails,
  fetchBopbopContentResponse,
  requestBopbop,
} from '@/lib/providers/bopbop/client'
import { formatBopbopExternalId } from '@/lib/providers/bopbop/external-id'
import { generateBopbopImage } from '@/lib/providers/bopbop/image'
import { pollBopbopTask, queryBopbopTaskStatus } from '@/lib/providers/bopbop/poll'
import { buildBopbopVideoRequest, generateBopbopVideo } from '@/lib/providers/bopbop/video'

const fetchMock = vi.fn()

function jsonResponse(payload: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', ...(headers || {}) },
  })
}

function imageResponse(contentType = 'image/png', bytes = [1, 2, 3, 4]): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { 'content-type': contentType },
  })
}

function redirectResponse(location: string, status = 302): Response {
  return new Response(null, {
    status,
    headers: { location },
  })
}

describe('BopBop provider catalog, contract & error sanitization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', fetchMock)
    apiConfigMock.getProviderConfig.mockResolvedValue({
      id: 'bopbop',
      name: 'BopBop API',
      apiKey: TEST_API_KEY,
      baseUrl: BOPBOP_DEFAULT_BASE_URL,
    })
    outboundImageMock.normalizeReferenceImagesForGeneration.mockImplementation(async (urls: string[]) => urls)
    outboundImageMock.normalizeToOriginalMediaUrl.mockImplementation(async (url: string) => url)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('registers bopbop in provider contract and official catalog', () => {
    expect(MODEL_PROVIDER.BOPBOP).toBe('bopbop')
    expect(normalizeModelProviderKey('bopbop')).toBe('bopbop')
    expect(isSupportedModelProvider('bopbop')).toBe(true)
    expect(MODEL_PROVIDER_PRESETS.find((item) => item.id === 'bopbop')).toEqual({
      id: 'bopbop',
      name: 'BopBop API',
      baseUrl: 'https://bopbop.tv',
    })

    ensureBopbopCatalogRegistered()
    expect(listBopbopCatalogModels('video').map((model) => model.modelId)).toEqual([
      'seedance2.0',
      'seedance2.0-fast',
      'seedance2.0-mini',
      'seedance2.5',
      'seedance2.5-flash',
      'happywan',
      'happywan-nv',
      'happywan-fixed-nv',
    ])
    expect(listBopbopCatalogModels('image').map((model) => model.modelId)).toEqual([
      'gpt-image-2.5',
      'gpt-image-2.5-sunburst',
    ])

    expect(() => getBopbopModelDefinition('gpt-6-astra', 'image')).toThrow('MODEL_NOT_REGISTERED')
    expect(() => getBopbopModelDefinition('seedance2.5', 'image')).toThrow('MODEL_NOT_REGISTERED')
    expect(() => getBopbopModelDefinition('gpt-image-2.5', 'video')).toThrow('MODEL_NOT_REGISTERED')
  })

  it('filters selectable models strictly by builtin pricing availability', () => {
    const pricingSpy = vi.spyOn(pricingCatalog, 'findBuiltinPricingCatalogEntry')
      .mockImplementation((_type, provider, modelId) => (
        provider === 'bopbop' && modelId === 'seedance2.5'
          ? { apiType: 'video', provider: 'bopbop', modelId: 'seedance2.5', pricing: { mode: 'flat', flatAmount: 1.55 } }
          : null
      ))

    expect(listBopbopSelectableModels().map((model) => model.modelId)).toEqual(['seedance2.5'])
    expect(pricingSpy).toHaveBeenCalled()
  })

  it('normalizes baseUrl without duplicating /v1', () => {
    expect(buildBopbopUrl(undefined, '/v1/videos')).toBe('https://bopbop.tv/v1/videos')
    expect(buildBopbopUrl('https://bopbop.tv/', 'v1/images/generations')).toBe('https://bopbop.tv/v1/images/generations')
    expect(buildBopbopUrl('https://bopbop.tv/v1', '/v1/videos/abc')).toBe('https://bopbop.tv/v1/videos/abc')
    expect(buildBopbopUrl('https://bopbop.tv/v1/', '/v1/images/edits')).toBe('https://bopbop.tv/v1/images/edits')
  })

  it('sanitizes bopbop secrets, hostnames, external ids and provider names', () => {
    const raw = `BOPBOP_HTTP_ERROR(401): 啵啵 rejected BOPBOP:VIDEO:YQ:Yg:task_1 at https://bopbop.tv/v1/videos?token=123 with Bearer ${TEST_API_KEY}`
    const clean = sanitizePublicError(raw)
    expect(clean).not.toContain(TEST_API_KEY)
    expect(clean).not.toContain('bopbop')
    expect(clean).not.toContain('BOPBOP')
    expect(clean).not.toContain('啵啵')
    expect(clean).not.toContain('token=123')
    expect(clean).toContain('GENERATION_SERVICE_HTTP_ERROR(401)')
    expect(clean).toContain('[已隐藏上游任务标识]')
    expect(clean).toContain('[已隐藏服务地址]')
  })

  it('extracts nested error detail, param, string detail, and requestId while keeping sanitization', () => {
    const nested = extractBopbopErrorDetails(
      {
        error: {
          code: 'invalid_request',
          message: 'bad input',
          detail: 'reference image too large',
          param: 'references[0]',
        },
      },
      'fallback',
      new Headers({ 'x-request-id': 'req_hdr_123' }),
    )
    expect(nested.errorCode).toBe('invalid_request')
    expect(nested.requestId).toBe('req_hdr_123')
    expect(nested.message).toContain('invalid_request: bad input (reference image too large) [param: references[0]] [req: req_hdr_123]')

    const strDetail = extractBopbopErrorDetails({ detail: 'upstream gateway timeout', request_id: 'req_body_456' }, 'fallback')
    expect(strDetail.requestId).toBe('req_body_456')
    expect(strDetail.message).toBe('upstream gateway timeout [req: req_body_456]')

    const objDetail = extractBopbopErrorDetails({
      detail: { error_code: 'queue_full', message: 'busy', reason: 'worker pool exhausted' },
    }, 'fallback')
    expect(objDetail.errorCode).toBe('queue_full')
    expect(objDetail.message).toBe('queue_full: busy (worker pool exhausted)')
  })

  it('includes sanitized body snippet and requestId on non-JSON HTTP errors', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('<html>502 Bad Gateway at https://bopbop.tv/v1?k=1</html>', {
      status: 502,
      headers: { 'x-request-id': 'req_502_html' },
    })))
    try {
      await expect(requestBopbop({
        apiKey: TEST_API_KEY,
        path: '/v1/videos',
        method: 'POST',
        body: { model: 'happywan-nv' },
      })).rejects.toThrow(/BOPBOP_RESPONSE_INVALID_JSON: HTTP 502.*502 Bad Gateway.*\[req: req_502_html\]/)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('BopBop GPT Image adapter', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', fetchMock)
    apiConfigMock.getProviderConfig.mockResolvedValue({
      id: 'bopbop',
      name: 'BopBop API',
      apiKey: TEST_API_KEY,
      baseUrl: BOPBOP_DEFAULT_BASE_URL,
    })
    outboundImageMock.normalizeReferenceImagesForGeneration.mockImplementation(async (urls: string[]) => urls)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('submits JSON generations for gpt-image-2.5 and gpt-image-2.5-sunburst and respects response mime_type', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({
      id: 'img_req_1',
      data: [{ url: 'https://cdn.example/out.png' }],
    }))

    const urlResult = await generateBopbopImage({
      userId: 'user-1',
      prompt: '一只白猫坐在窗边',
      options: {
        provider: 'bopbop',
        modelId: 'gpt-image-2.5',
        resolution: '1k',
        aspectRatio: '3:2',
        quality: 'high',
      },
    })

    const [url1, init1] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url1).toBe('https://bopbop.tv/v1/images/generations')
    expect(init1.method).toBe('POST')
    expect(init1.headers).toEqual({
      Authorization: `Bearer ${TEST_API_KEY}`,
      'Content-Type': 'application/json',
    })
    expect(JSON.parse(String(init1.body))).toEqual({
      model: 'gpt-image-2.5',
      prompt: '一只白猫坐在窗边',
      n: 1,
      resolution: '1K',
      aspect_ratio: '3:2',
      response_format: 'url',
    })
    expect(urlResult).toEqual({
      success: true,
      requestId: 'img_req_1',
      imageUrl: 'https://cdn.example/out.png',
    })

    fetchMock.mockResolvedValueOnce(jsonResponse({
      data: [{ b64_json: 'V0VCUA==', mime_type: 'image/webp' }],
    }))

    const b64Result = await generateBopbopImage({
      userId: 'user-1',
      prompt: 'neon skyline',
      options: {
        provider: 'bopbop',
        modelId: 'gpt-image-2.5-sunburst',
        resolution: '4K',
        aspectRatio: '16:9',
        responseFormat: 'b64_json',
      },
    })
    expect(JSON.parse(String(fetchMock.mock.calls[1][1].body))).toEqual({
      model: 'gpt-image-2.5-sunburst',
      prompt: 'neon skyline',
      n: 1,
      resolution: '4K',
      aspect_ratio: '16:9',
      response_format: 'b64_json',
    })
    expect(b64Result).toEqual({
      success: true,
      imageUrl: 'data:image/webp;base64,V0VCUA==',
      imageBase64: 'V0VCUA==',
    })
  })

  it('uses multipart image for single edit and image[] for multi-image edits without mask', async () => {
    fetchMock
      .mockResolvedValueOnce(imageResponse('image/png'))
      .mockResolvedValueOnce(jsonResponse({ data: [{ url: 'https://cdn.example/edit-1.png' }] }))

    const single = await generateBopbopImage({
      userId: 'user-1',
      prompt: '蓝色背景',
      referenceImages: ['https://cdn.example/src.png'],
      options: {
        provider: 'bopbop',
        modelId: 'gpt-image-2.5',
        resolution: '1K',
        aspectRatio: '4:3',
      },
    })
    expect(single.imageUrl).toBe('https://cdn.example/edit-1.png')
    const [editUrl1, editInit1] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(editUrl1).toBe('https://bopbop.tv/v1/images/edits')
    expect(editInit1.headers).toEqual({ Authorization: `Bearer ${TEST_API_KEY}` })
    const form1 = editInit1.body as FormData
    expect(form1).toBeInstanceOf(FormData)
    expect(form1.getAll('image')).toHaveLength(1)
    expect(form1.getAll('image[]')).toHaveLength(0)
    expect(form1.get('mask')).toBeNull()

    fetchMock
      .mockResolvedValueOnce(imageResponse('image/jpeg'))
      .mockResolvedValueOnce(imageResponse('image/webp'))
      .mockResolvedValueOnce(jsonResponse({ data: [{ url: 'https://cdn.example/edit-2.png' }] }))

    await generateBopbopImage({
      userId: 'user-1',
      prompt: '融合风格',
      referenceImages: ['https://cdn.example/a.jpg', 'https://cdn.example/b.webp'],
      options: {
        provider: 'bopbop',
        modelId: 'gpt-image-2.5-sunburst',
        resolution: '2K',
      },
    })
    const form2 = fetchMock.mock.calls[4][1].body as FormData
    expect(form2.getAll('image')).toHaveLength(0)
    expect(form2.getAll('image[]')).toHaveLength(2)
    expect(form2.get('mask')).toBeNull()
  })

  it('enforces 21:9 rejection, model resolutions, n=1, ref limit, no-mask, and no asset:// URIs', async () => {
    await expect(generateBopbopImage({
      userId: 'user-1',
      prompt: 'wide',
      options: { provider: 'bopbop', modelId: 'gpt-image-2.5', aspectRatio: '21:9' },
    })).rejects.toThrow('BOPBOP_IMAGE_RATIO_UNSUPPORTED')

    await expect(generateBopbopImage({
      userId: 'user-1',
      prompt: 'wide',
      options: { provider: 'bopbop', modelId: 'gpt-image-2.5-sunburst', aspectRatio: '21:9' },
    })).rejects.toThrow('BOPBOP_IMAGE_RATIO_UNSUPPORTED')

    await expect(generateBopbopImage({
      userId: 'user-1',
      prompt: 'hi-res',
      options: { provider: 'bopbop', modelId: 'gpt-image-2.5', resolution: '2K' },
    })).rejects.toThrow('BOPBOP_IMAGE_RESOLUTION_UNSUPPORTED')

    await expect(generateBopbopImage({
      userId: 'user-1',
      prompt: 'batch',
      options: { provider: 'bopbop', modelId: 'gpt-image-2.5-sunburst', n: 2 },
    })).rejects.toThrow('BOPBOP_IMAGE_N_INVALID')

    await expect(generateBopbopImage({
      userId: 'user-1',
      prompt: 'inpaint',
      referenceImages: ['https://cdn.example/a.png'],
      maskImage: 'https://cdn.example/mask.png',
      editMode: 'inpaint',
      options: { provider: 'bopbop', modelId: 'gpt-image-2.5-sunburst' },
    })).rejects.toThrow('BOPBOP_IMAGE_INPAINT_UNSUPPORTED')

    await expect(generateBopbopImage({
      userId: 'user-1',
      prompt: 'asset',
      referenceImages: ['asset://123'],
      options: { provider: 'bopbop', modelId: 'gpt-image-2.5' },
    })).rejects.toThrow('BOPBOP_ASSET_URI_UNSUPPORTED')

    await expect(generateBopbopImage({
      userId: 'user-1',
      prompt: 'too many',
      referenceImages: Array.from({ length: 11 }, (_, idx) => `https://cdn.example/${idx}.png`),
      options: { provider: 'bopbop', modelId: 'gpt-image-2.5-sunburst' },
    })).rejects.toThrow('BOPBOP_IMAGE_REFERENCE_LIMIT')

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('exposes HappyWan 4-45s capabilities and 10 vs 0 video inputSchema limits', () => {
    const expectedDurations = Array.from({ length: 42 }, (_, idx) => idx + 4)

    const omniCaps = resolveBuiltinCapabilitiesByModelKey('video', 'bopbop::happywan')
    expect(omniCaps?.video).toMatchObject({
      generationModeOptions: ['normal'],
      durationOptions: expectedDurations,
      resolutionOptions: ['480p', '720p', '1080p'],
      firstlastframe: false,
      supportGenerateAudio: false,
    })
    expect(resolveCanvasGenerationInputSchema('video', omniCaps)).toEqual({
      image: { min: 0, max: 50 },
      video: { min: 0, max: 10 },
      audio: { min: 0, max: 10 },
      requiredFields: ['prompt'],
    })

    for (const nvKey of ['bopbop::happywan-nv', 'bopbop::happywan-fixed-nv'] as const) {
      const nvCaps = resolveBuiltinCapabilitiesByModelKey('video', nvKey)
      expect(nvCaps?.video).toMatchObject({
        generationModeOptions: ['normal'],
        durationOptions: expectedDurations,
        resolutionOptions: ['480p', '720p', '1080p'],
        firstlastframe: false,
        supportGenerateAudio: false,
      })
      expect(resolveCanvasGenerationInputSchema('video', nvCaps)).toEqual({
        image: { min: 0, max: 50 },
        video: { min: 0, max: 0 },
        audio: { min: 0, max: 10 },
        requiredFields: ['prompt'],
      })
    }
  })
})

describe('BopBop Seedance video adapter', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', fetchMock)
    apiConfigMock.getProviderConfig.mockResolvedValue({
      id: 'bopbop',
      name: 'BopBop API',
      apiKey: TEST_API_KEY,
      baseUrl: BOPBOP_DEFAULT_BASE_URL,
    })
    outboundImageMock.normalizeReferenceImagesForGeneration.mockImplementation(async (urls: string[]) => urls)
    outboundImageMock.normalizeToOriginalMediaUrl.mockImplementation(async (url: string) => url)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('builds valid POST /v1/videos payloads across seedance2.0* and seedance2.5* models', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: 'task_sd20', status: 'queued' }))

    const res20 = await generateBopbopVideo({
      userId: 'user-1',
      imageUrl: '',
      prompt: '镜头沿湖面缓慢推进，参考 @图1 和 @视频1',
      options: {
        provider: 'bopbop',
        modelId: 'seedance2.0',
        resolution: '720p',
        aspectRatio: 'adaptive',
        duration: 8,
        generateAudio: false,
        referenceImages: ['https://cdn.example/lake.png'],
        videos: ['https://cdn.example/motion.mp4'],
        audios: ['https://cdn.example/bgm.mp3'],
      },
    })

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://bopbop.tv/v1/videos')
    expect(init.headers).toEqual({
      Authorization: `Bearer ${TEST_API_KEY}`,
      'Content-Type': 'application/json',
    })
    const body20 = JSON.parse(String(init.body))
    expect(body20).toEqual({
      model: 'seedance2.0',
      prompt: '镜头沿湖面缓慢推进，参考 @图1 和 @视频1',
      seconds: 8,
      resolution: '720p',
      aspect_ratio: 'Auto',
      references: [
        { type: 'image', role: 'reference', source: 'https://cdn.example/lake.png' },
        { type: 'video', role: 'reference', source: 'https://cdn.example/motion.mp4' },
        { type: 'audio', role: 'reference', source: 'https://cdn.example/bgm.mp3' },
      ],
    })
    expect(body20).not.toHaveProperty('generate_audio')
    expect(res20).toMatchObject({ success: true, async: true, requestId: 'task_sd20' })
    expect(res20.externalId?.startsWith('BOPBOP:VIDEO:')).toBe(true)

    const built25Flash = await buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: '城市夜景延时',
      options: {
        provider: 'bopbop',
        modelId: 'seedance2.5-flash',
        resolution: '720p',
        aspectRatio: '21:9',
        duration: 24,
      },
    })
    expect(built25Flash.body).toEqual({
      model: 'seedance2.5-flash',
      prompt: '城市夜景延时',
      seconds: 24,
      resolution: '720p',
      aspect_ratio: '21:9',
    })
  })

  it('enforces edit mode strictly on seedance2.5 at 480p/720p with 1 video, 0 image/audio, and omits aspect_ratio', async () => {
    const builtEdit = await buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: '把 @视频1 画面调暖',
      options: {
        provider: 'bopbop',
        modelId: 'seedance2.5',
        taskMode: 'edit',
        resolution: '480p',
        seconds: 12,
        aspectRatio: 'adaptive',
        videos: ['https://cdn.example/input.mp4'],
      },
    })
    expect(builtEdit.body).toEqual({
      model: 'seedance2.5',
      prompt: '把 @视频1 画面调暖',
      task_mode: 'edit',
      seconds: 12,
      resolution: '480p',
      references: [
        { type: 'video', role: 'reference', source: 'https://cdn.example/input.mp4' },
      ],
    })
    expect(builtEdit.body).not.toHaveProperty('aspect_ratio')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'edit on 2.5 flash',
      options: {
        provider: 'bopbop',
        modelId: 'seedance2.5-flash',
        omniReferenceTaskType: 'edit',
        videos: ['https://cdn.example/input.mp4'],
      },
    })).rejects.toThrow('BOPBOP_SEEDANCE_TASK_MODE_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'extend not supported',
      options: {
        provider: 'bopbop',
        modelId: 'seedance2.5',
        omniReferenceTaskType: 'extend',
        videos: ['https://cdn.example/input.mp4'],
      },
    })).rejects.toThrow('BOPBOP_SEEDANCE_TASK_MODE_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'edit 1080p rejected',
      options: {
        provider: 'bopbop',
        modelId: 'seedance2.5',
        taskMode: 'edit',
        resolution: '1080p',
        videos: ['https://cdn.example/input.mp4'],
      },
    })).rejects.toThrow('BOPBOP_VIDEO_EDIT_RESOLUTION_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'edit with image rejected',
      options: {
        provider: 'bopbop',
        modelId: 'seedance2.5',
        taskMode: 'edit',
        resolution: '720p',
        referenceImages: ['https://cdn.example/img.png'],
        videos: ['https://cdn.example/input.mp4'],
      },
    })).rejects.toThrow('BOPBOP_VIDEO_EDIT_NON_VIDEO_REFERENCES_FORBIDDEN')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'edit 2 videos rejected',
      options: {
        provider: 'bopbop',
        modelId: 'seedance2.5',
        taskMode: 'edit',
        resolution: '480p',
        videos: ['https://cdn.example/1.mp4', 'https://cdn.example/2.mp4'],
      },
    })).rejects.toThrow('BOPBOP_VIDEO_EDIT_SINGLE_VIDEO_REQUIRED')
  })

  it('rejects -1 duration, generate_audio, first_frame, first_last_frame, Auto/adaptive on 2.5*, 1080p/4k video refs, asset://, and non-HTTPS refs', async () => {
    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'auto duration',
      options: { provider: 'bopbop', modelId: 'seedance2.5', duration: -1 },
    })).rejects.toThrow('BOPBOP_VIDEO_DURATION_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'duration out of range',
      options: { provider: 'bopbop', modelId: 'seedance2.0-mini', seconds: 16 },
    })).rejects.toThrow('BOPBOP_VIDEO_DURATION_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'audio on',
      options: { provider: 'bopbop', modelId: 'seedance2.0', generateAudio: true },
    })).rejects.toThrow('BOPBOP_VIDEO_GENERATE_AUDIO_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: 'https://cdn.example/first.png',
      prompt: 'first frame',
      options: { provider: 'bopbop', modelId: 'seedance2.5' },
    })).rejects.toThrow('BOPBOP_VIDEO_FIRST_FRAME_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'last frame',
      options: {
        provider: 'bopbop',
        modelId: 'seedance2.0',
        lastFrameImageUrl: 'https://cdn.example/last.png',
      },
    })).rejects.toThrow('BOPBOP_VIDEO_FIRST_LAST_FRAME_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'adaptive on 2.5',
      options: { provider: 'bopbop', modelId: 'seedance2.5', aspectRatio: 'adaptive' },
    })).rejects.toThrow('BOPBOP_VIDEO_RATIO_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'Auto on 2.5 flash',
      options: { provider: 'bopbop', modelId: 'seedance2.5-flash', aspectRatio: 'Auto' },
    })).rejects.toThrow('BOPBOP_VIDEO_RATIO_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: '1080p video ref',
      options: {
        provider: 'bopbop',
        modelId: 'seedance2.0',
        resolution: '1080p',
        videos: ['https://cdn.example/motion.mp4'],
      },
    })).rejects.toThrow('BOPBOP_VIDEO_REFERENCE_RESOLUTION_FORBIDDEN')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: '4k video ref',
      options: {
        provider: 'bopbop',
        modelId: 'seedance2.5',
        resolution: '4k',
        videos: ['https://cdn.example/motion.mp4'],
      },
    })).rejects.toThrow('BOPBOP_VIDEO_REFERENCE_RESOLUTION_FORBIDDEN')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'ark uri',
      options: {
        provider: 'bopbop',
        modelId: 'seedance2.5',
        referenceImages: ['asset://12345'],
      },
    })).rejects.toThrow('BOPBOP_ASSET_URI_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'http video',
      options: {
        provider: 'bopbop',
        modelId: 'seedance2.5',
        videos: ['http://cdn.example/motion.mp4'],
      },
    })).rejects.toThrow('BOPBOP_VIDEO_URL_HTTPS_REQUIRED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'exceed total 12 on 2.0',
      options: {
        provider: 'bopbop',
        modelId: 'seedance2.0-fast',
        referenceImages: Array.from({ length: 8 }, (_, idx) => `https://cdn.example/i${idx}.png`),
        videos: ['https://cdn.example/v1.mp4', 'https://cdn.example/v2.mp4', 'https://cdn.example/v3.mp4'],
        audios: ['https://cdn.example/a1.mp3', 'https://cdn.example/a2.mp3'],
      },
    })).rejects.toThrow('BOPBOP_VIDEO_REFERENCE_TOTAL_LIMIT')

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('exposes HappyWan 4-45s capabilities and 10 vs 0 video inputSchema limits', () => {
    const expectedDurations = Array.from({ length: 42 }, (_, idx) => idx + 4)

    const omniCaps = resolveBuiltinCapabilitiesByModelKey('video', 'bopbop::happywan')
    expect(omniCaps?.video).toMatchObject({
      generationModeOptions: ['normal'],
      durationOptions: expectedDurations,
      resolutionOptions: ['480p', '720p', '1080p'],
      firstlastframe: false,
      supportGenerateAudio: false,
    })
    expect(resolveCanvasGenerationInputSchema('video', omniCaps)).toEqual({
      image: { min: 0, max: 50 },
      video: { min: 0, max: 10 },
      audio: { min: 0, max: 10 },
      requiredFields: ['prompt'],
    })

    for (const nvKey of ['bopbop::happywan-nv', 'bopbop::happywan-fixed-nv'] as const) {
      const nvCaps = resolveBuiltinCapabilitiesByModelKey('video', nvKey)
      expect(nvCaps?.video).toMatchObject({
        generationModeOptions: ['normal'],
        durationOptions: expectedDurations,
        resolutionOptions: ['480p', '720p', '1080p'],
        firstlastframe: false,
        supportGenerateAudio: false,
      })
      expect(resolveCanvasGenerationInputSchema('video', nvCaps)).toEqual({
        image: { min: 0, max: 50 },
        video: { min: 0, max: 0 },
        audio: { min: 0, max: 10 },
        requiredFields: ['prompt'],
      })
    }
  })
})

describe('BopBop async video polling, cross-origin auth stripping & generator-api dispatch', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', fetchMock)
    apiConfigMock.getProviderConfig.mockResolvedValue({
      id: 'bopbop',
      name: 'BopBop API',
      apiKey: TEST_API_KEY,
      baseUrl: BOPBOP_DEFAULT_BASE_URL,
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('round-trips BOPBOP external IDs and polls via async-poll', async () => {
    const externalId = formatBopbopExternalId({
      providerId: 'bopbop',
      modelId: 'seedance2.5',
      taskId: 'task_999',
    })
    expect(parseExternalId(externalId)).toMatchObject({
      provider: 'BOPBOP',
      type: 'VIDEO',
      requestId: 'task_999',
    })
    expect(resolveExecutedModelKeyFromExternalId(externalId)).toBe('bopbop::seedance2.5')

    fetchMock.mockResolvedValueOnce(jsonResponse({
      id: 'task_999',
      status: 'completed',
      seconds: 6,
      resolution: '720p',
      aspect_ratio: '16:9',
      download_url: 'https://media.cdn.example/final.mp4?sig=xyz',
    }))

    const polled = await pollAsyncTask(externalId, 'user-1')
    expect(polled).toMatchObject({
      downloadVideo: expect.any(Function),
      status: 'completed',
      resultUrl: 'https://media.cdn.example/final.mp4?sig=xyz',
      videoUrl: 'https://media.cdn.example/final.mp4?sig=xyz',
      durationSeconds: 6,
      resolution: '720p',
      aspectRatio: '16:9',
    })
    expect(typeof polled.downloadVideo).toBe('function')
    expect(polled.downloadHeaders).toBeUndefined()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('https://bopbop.tv/v1/videos/task_999')
  })

  it('resolves /v1/videos/{id}/content redirects manually and strips Authorization on cross-origin redirect', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({
        id: 'task_content_1',
        status: 'completed',
      }))
      .mockResolvedValueOnce(redirectResponse('https://bopbop.tv/v1/videos/task_content_1/edge', 302))
      .mockResolvedValueOnce(redirectResponse('https://oss.cdn.example/video.mp4?Expires=123', 307))
      .mockResolvedValueOnce(new Response(new Uint8Array([4, 5, 6]), {
        status: 200,
        headers: { 'content-type': 'video/mp4', 'content-length': '3' },
      }))

    const externalId = formatBopbopExternalId({
      providerId: 'bopbop',
      modelId: 'seedance2.0',
      taskId: 'task_content_1',
    })
    const parsed = parseExternalId(externalId)
    const polled = await pollBopbopTask({
      taskId: parsed.requestId,
      userId: 'user-1',
      providerToken: parsed.providerToken,
      modelToken: parsed.modelKeyToken,
    })

    expect(polled).toMatchObject({
      status: 'completed',
      resultUrl: 'https://bopbop.tv/v1/videos/task_content_1/content',
      videoUrl: 'https://bopbop.tv/v1/videos/task_content_1/content',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await polled.downloadVideo!(async () => {})).toEqual(Buffer.from([4, 5, 6]))
    expect(polled.downloadHeaders).toBeUndefined()
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(fetchMock.mock.calls[3][1].headers).toEqual({})
    expect(fetchMock.mock.calls[1][0]).toBe('https://bopbop.tv/v1/videos/task_content_1/content')
    expect(fetchMock.mock.calls[1][1]).toMatchObject({
      redirect: 'manual',
      headers: { Authorization: `Bearer ${TEST_API_KEY}` },
    })
    expect(fetchMock.mock.calls[2][0]).toBe('https://bopbop.tv/v1/videos/task_content_1/edge')
    expect(fetchMock.mock.calls[2][1]).toMatchObject({
      redirect: 'manual',
      headers: { Authorization: `Bearer ${TEST_API_KEY}` },
    })
    expect(fetchMock.mock.calls[3][0]).toBe('https://oss.cdn.example/video.mp4?Expires=123')
    expect(fetchMock.mock.calls[3][1]).toMatchObject({
      redirect: 'manual',
      headers: {},
    })

    fetchMock.mockClear()
    // Direct content fetch keeps Authorization permanently stripped after cross-origin hop
    fetchMock
      .mockResolvedValueOnce(redirectResponse('https://oss.cdn.example/step2', 302))
      .mockResolvedValueOnce(redirectResponse('https://bopbop.tv/back-to-origin', 302))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200 }))

    const downloaded = await fetchBopbopContentResponse({
      url: 'https://bopbop.tv/v1/videos/task_content_1/content',
      apiKey: TEST_API_KEY,
    })
    expect(downloaded.usedAuth).toBe(false)
    expect(downloaded.finalUrl).toBe('https://bopbop.tv/back-to-origin')
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ Authorization: `Bearer ${TEST_API_KEY}` })
    expect(fetchMock.mock.calls[1][1].headers).toEqual({})
    expect(fetchMock.mock.calls[2][1].headers).toEqual({})
  })

  it('keeps pending on unknown, recovery_required, and transient 503 errors, and sanitizes failure errors', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'unknown' }))
    await expect(queryBopbopTaskStatus({ taskId: 't1', apiKey: TEST_API_KEY }))
      .resolves.toEqual({ status: 'pending' })

    fetchMock.mockResolvedValueOnce(jsonResponse({
      status: 'completed',
      metadata: { recovery_required: true },
    }))
    await expect(queryBopbopTaskStatus({ taskId: 't1', apiKey: TEST_API_KEY }))
      .resolves.toEqual({ status: 'pending' })

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { message: 'upstream busy' } }, 503, { 'retry-after': '12' }))
    await expect(queryBopbopTaskStatus({ taskId: 't1', apiKey: TEST_API_KEY }))
      .resolves.toEqual({ status: 'pending', transient: true, retryAfterMs: 12000 })

    fetchMock.mockResolvedValueOnce(jsonResponse({
      status: 'failed',
      error: {
        code: 'video_generation_failed',
        message: `bopbop.tv failed with Bearer ${TEST_API_KEY}`,
      },
    }))
    const failed = await queryBopbopTaskStatus({ taskId: 't1', apiKey: TEST_API_KEY })
    expect(failed.status).toBe('failed')
    expect(failed.error).not.toContain(TEST_API_KEY)
    expect(failed.error).not.toContain('bopbop.tv')
    expect(failed.error).toContain('video_generation_failed')
  })

  it('retries the original file after 404, honors Retry-After and rejects truncated 206', async () => {
    vi.useFakeTimers()
    const url = 'https://cdn.example/result.mp4'
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'completed', video_url: url, metadata: { cache_status: 'ready' } }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '11' } }))
      .mockResolvedValueOnce(new Response(Buffer.from('ab'), { status: 206, headers: { 'content-range': 'bytes 0-1/3' } }))
      .mockResolvedValueOnce(new Response(Buffer.from('abc'), { status: 206, headers: { 'content-range': 'bytes 0-2/3' } }))
    const result = await queryBopbopTaskStatus({ taskId: 't', apiKey: TEST_API_KEY })
    const delivery = result.downloadVideo!(async () => {})
    await vi.advanceTimersByTimeAsync(7499)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(11000)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(7501)
    expect(await delivery).toEqual(Buffer.from('abc'))
    expect(fetchMock.mock.calls.slice(1).map(([u]) => u)).toEqual([url, url, url, url])
    expect(fetchMock.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true)
  })

  it('refreshes the same task after sustained file 404s and uses the rotated URL', async () => {
    vi.useFakeTimers()
    const taskUrl = 'https://bopbop.tv/v1/videos/t'
    let queries = 0
    fetchMock.mockImplementation(async url => {
      if (url === taskUrl) return jsonResponse({ status: 'completed', download_url: '/video/' + (++queries) })
      return url.endsWith('/2') ? new Response(Buffer.from('abc')) : new Response(null, { status: 404 })
    })
    try {
      const result = await queryBopbopTaskStatus({ taskId: 't', apiKey: TEST_API_KEY })
      const delivery = result.downloadVideo!(async () => {})
      await vi.advanceTimersByTimeAsync(30_000)
      expect(await delivery).toEqual(Buffer.from('abc'))
      expect(queries).toBe(2)
      expect(fetchMock.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true)
    } finally {
      fetchMock.mockReset()
    }
  })

  it('backs off on 5xx and stops when a refresh reports an explicit failure', async () => {
    vi.useFakeTimers()
    const start = Date.now()
    const attempts: number[] = []
    fetchMock.mockImplementation(async url => {
      if (!url.endsWith('/content')) return jsonResponse(attempts.length
        ? { status: 'failed', error: { message: 'render rejected' }, metadata: { recovery_required: true } }
        : { status: 'completed' })
      attempts.push(Date.now() - start)
      return new Response(null, { status: 503 })
    })
    try {
      const result = await queryBopbopTaskStatus({ taskId: 't', apiKey: TEST_API_KEY })
      const delivery = expect(result.downloadVideo!(async () => {})).rejects.toThrow('render rejected')
      await vi.advanceTimersByTimeAsync(35_000)
      await delivery
      expect(attempts).toEqual([0, 5000, 15000])
    } finally {
      fetchMock.mockReset()
    }
  })

  it('bounds persistent delivery failures and never submits another generation', async () => {
    vi.useFakeTimers()
    fetchMock.mockImplementation(async url => url.endsWith('/content')
      ? new Response(null, { status: 404 }) : jsonResponse({ status: 'completed' }))
    try {
      const result = await queryBopbopTaskStatus({ taskId: 't', apiKey: TEST_API_KEY })
      const delivery = expect(result.downloadVideo!(async () => {})).rejects.toThrow(/视频已生成.*404/)
      await vi.advanceTimersByTimeAsync(180_000)
      await delivery
      expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/content'))).toHaveLength(24)
      expect(fetchMock.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true)
    } finally {
      fetchMock.mockReset()
    }
  })

  it('dispatches generateImage and generateVideo for bopbop via generator-api', async () => {
    apiConfigMock.resolveModelSelection
      .mockResolvedValueOnce({
        provider: 'bopbop',
        modelId: 'gpt-image-2.5-sunburst',
        modelKey: 'bopbop::gpt-image-2.5-sunburst',
        mediaType: 'image',
      })
      .mockResolvedValueOnce({
        provider: 'bopbop',
        modelId: 'seedance2.5',
        modelKey: 'bopbop::seedance2.5',
        mediaType: 'video',
      })

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: [{ url: 'https://cdn.example/gen.png' }] }))
      .mockResolvedValueOnce(jsonResponse({ id: 'task_gen_vid', status: 'queued' }))

    const imageResult = await generateImage('user-1', 'bopbop::gpt-image-2.5-sunburst', 'draw cat', {
      resolution: '2K',
      aspectRatio: '16:9',
    })
    expect(imageResult).toEqual({
      success: true,
      imageUrl: 'https://cdn.example/gen.png',
    })

    const videoResult = await generateVideo('user-1', 'bopbop::seedance2.5', '', {
      prompt: 'camera orbits slowly',
      resolution: '720p',
      aspectRatio: '16:9',
      duration: 6,
    })
    expect(videoResult).toMatchObject({
      success: true,
      async: true,
      requestId: 'task_gen_vid',
    })
    expect(videoResult.externalId?.startsWith('BOPBOP:VIDEO:')).toBe(true)
  })
})

describe('BopBop HappyWan video adapter', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', fetchMock)
    apiConfigMock.getProviderConfig.mockResolvedValue({
      id: 'bopbop',
      name: 'BopBop API',
      apiKey: TEST_API_KEY,
      baseUrl: BOPBOP_DEFAULT_BASE_URL,
    })
    outboundImageMock.normalizeReferenceImagesForGeneration.mockImplementation(async (urls: string[]) => urls)
    outboundImageMock.normalizeToOriginalMediaUrl.mockImplementation(async (url: string) => url)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('builds 4-45s payloads for happywan including 1080p with video, image, and audio references', async () => {
    const built45 = await buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: '参考 @图1 和 @视频1，镜头随 @音频1 推进',
      options: {
        provider: 'bopbop',
        modelId: 'happywan',
        resolution: '1080p',
        aspectRatio: '21:9',
        duration: 45,
        omniReferenceTaskType: 'reference',
        referenceImages: ['https://cdn.example/char.png'],
        videos: ['https://cdn.example/motion.mp4'],
        audios: ['https://cdn.example/bgm.mp3'],
      },
    })
    expect(built45.model.maxReferenceImages).toBe(50)
    expect(built45.model.maxReferenceVideos).toBe(10)
    expect(built45.model.maxReferenceAudios).toBe(10)
    expect(built45.model.maxTotalReferences).toBe(70)
    expect(built45.body).toEqual({
      model: 'happywan',
      prompt: '参考 @图1 和 @视频1，镜头随 @音频1 推进',
      seconds: 45,
      resolution: '1080p',
      aspect_ratio: '21:9',
      references: [
        { type: 'image', role: 'reference', source: 'https://cdn.example/char.png' },
        { type: 'video', role: 'reference', source: 'https://cdn.example/motion.mp4' },
        { type: 'audio', role: 'reference', source: 'https://cdn.example/bgm.mp3' },
      ],
    })
    expect(built45.body).not.toHaveProperty('task_mode')
    expect(built45.body).not.toHaveProperty('generate_audio')

    const builtMin = await buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: '4s minimum duration',
      options: {
        provider: 'bopbop',
        modelId: 'happywan',
        resolution: '480p',
        aspectRatio: '16:9',
        seconds: 4,
      },
    })
    expect(builtMin.body).toEqual({
      model: 'happywan',
      prompt: '4s minimum duration',
      seconds: 4,
      resolution: '480p',
      aspect_ratio: '16:9',
    })
  })

  it('builds 4-45s payloads for happywan-nv and happywan-fixed-nv and rejects all video references', async () => {
    for (const modelId of ['happywan-nv', 'happywan-fixed-nv'] as const) {
      const built = await buildBopbopVideoRequest({
        userId: 'user-1',
        imageUrl: '',
        prompt: '仅图音参考生成 45 秒视频',
        options: {
          provider: 'bopbop',
          modelId,
          resolution: '720p',
          aspectRatio: '9:16',
          duration: 45,
          referenceImages: ['https://cdn.example/scene.png'],
          audios: ['https://cdn.example/voice.mp3'],
        },
      })
      expect(built.model.maxReferenceImages).toBe(50)
      expect(built.model.maxReferenceVideos).toBe(0)
      expect(built.model.maxReferenceAudios).toBe(10)
      expect(built.model.maxTotalReferences).toBe(60)
      expect(built.body).toEqual({
        model: modelId,
        prompt: '仅图音参考生成 45 秒视频',
        seconds: 45,
        resolution: '720p',
        aspect_ratio: '9:16',
        references: [
          { type: 'image', role: 'reference', source: 'https://cdn.example/scene.png' },
          { type: 'audio', role: 'reference', source: 'https://cdn.example/voice.mp3' },
        ],
      })

      await expect(buildBopbopVideoRequest({
        userId: 'user-1',
        imageUrl: '',
        prompt: 'should reject video ref',
        options: {
          provider: 'bopbop',
          modelId,
          resolution: '480p',
          aspectRatio: '16:9',
          duration: 10,
          videos: ['https://cdn.example/motion.mp4'],
        },
      })).rejects.toThrow('BOPBOP_VIDEO_REFERENCE_VIDEOS_LIMIT')

      await expect(buildBopbopVideoRequest({
        userId: 'user-1',
        imageUrl: '',
        prompt: 'should reject reference_videos snake_case',
        options: {
          provider: 'bopbop',
          modelId,
          reference_videos: ['https://cdn.example/motion.mp4'],
        },
      })).rejects.toThrow('BOPBOP_VIDEO_REFERENCE_VIDEOS_LIMIT')
    }
  })

  it('enforces HappyWan duration bounds (4-45), ratio/resolution/audio/frame/taskMode/ref-limit guards, and dynamic taskMode errors', async () => {
    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'too short',
      options: { provider: 'bopbop', modelId: 'happywan', duration: 3 },
    })).rejects.toThrow('BOPBOP_VIDEO_DURATION_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'too long',
      options: { provider: 'bopbop', modelId: 'happywan', duration: 46 },
    })).rejects.toThrow('BOPBOP_VIDEO_DURATION_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'non-integer',
      options: { provider: 'bopbop', modelId: 'happywan-fixed-nv', duration: 10.5 },
    })).rejects.toThrow('BOPBOP_VIDEO_DURATION_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: '4k not supported',
      options: { provider: 'bopbop', modelId: 'happywan', resolution: '4k' },
    })).rejects.toThrow('BOPBOP_VIDEO_RESOLUTION_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'adaptive rejected',
      options: { provider: 'bopbop', modelId: 'happywan', aspectRatio: 'adaptive' },
    })).rejects.toThrow('BOPBOP_VIDEO_RATIO_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'Auto rejected',
      options: { provider: 'bopbop', modelId: 'happywan-nv', aspectRatio: 'Auto' },
    })).rejects.toThrow('BOPBOP_VIDEO_RATIO_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: 'https://cdn.example/first.png',
      prompt: 'first frame rejected',
      options: { provider: 'bopbop', modelId: 'happywan' },
    })).rejects.toThrow('BOPBOP_VIDEO_FIRST_FRAME_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'firstlastframe rejected',
      options: { provider: 'bopbop', modelId: 'happywan-nv', generationMode: 'firstlastframe' },
    })).rejects.toThrow('BOPBOP_VIDEO_FIRST_LAST_FRAME_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'generateAudio rejected',
      options: { provider: 'bopbop', modelId: 'happywan-fixed-nv', generateAudio: true },
    })).rejects.toThrow('BOPBOP_VIDEO_GENERATE_AUDIO_UNSUPPORTED')

    const editErr = await buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'edit rejected',
      options: { provider: 'bopbop', modelId: 'happywan', taskMode: 'edit' },
    }).catch((error: Error) => error)
    expect(editErr).toBeInstanceOf(Error)
    expect((editErr as Error).message).toContain('BOPBOP_SEEDANCE_TASK_MODE_UNSUPPORTED')
    expect((editErr as Error).message).toContain('supportedTaskModes: none')
    expect((editErr as Error).message).not.toContain('only supported on seedance2.5')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'extend rejected',
      options: { provider: 'bopbop', modelId: 'happywan-nv', taskMode: 'extend' },
    })).rejects.toThrow('BOPBOP_SEEDANCE_TASK_MODE_UNSUPPORTED')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'too many images',
      options: {
        provider: 'bopbop',
        modelId: 'happywan',
        referenceImages: Array.from({ length: 51 }, (_, idx) => `https://cdn.example/${idx}.png`),
      },
    })).rejects.toThrow('BOPBOP_VIDEO_REFERENCE_IMAGES_LIMIT')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'too many videos',
      options: {
        provider: 'bopbop',
        modelId: 'happywan',
        videos: Array.from({ length: 11 }, (_, idx) => `https://cdn.example/${idx}.mp4`),
      },
    })).rejects.toThrow('BOPBOP_VIDEO_REFERENCE_VIDEOS_LIMIT')

    await expect(buildBopbopVideoRequest({
      userId: 'user-1',
      imageUrl: '',
      prompt: 'too many audios',
      options: {
        provider: 'bopbop',
        modelId: 'happywan',
        audios: Array.from({ length: 11 }, (_, idx) => `https://cdn.example/${idx}.mp3`),
      },
    })).rejects.toThrow('BOPBOP_VIDEO_REFERENCE_AUDIOS_LIMIT')

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('exposes HappyWan 4-45s capabilities and 10 vs 0 video inputSchema limits', () => {
    const expectedDurations = Array.from({ length: 42 }, (_, idx) => idx + 4)

    const omniCaps = resolveBuiltinCapabilitiesByModelKey('video', 'bopbop::happywan')
    expect(omniCaps?.video).toMatchObject({
      generationModeOptions: ['normal'],
      durationOptions: expectedDurations,
      resolutionOptions: ['480p', '720p', '1080p'],
      firstlastframe: false,
      supportGenerateAudio: false,
    })
    expect(resolveCanvasGenerationInputSchema('video', omniCaps)).toEqual({
      image: { min: 0, max: 50 },
      video: { min: 0, max: 10 },
      audio: { min: 0, max: 10 },
      requiredFields: ['prompt'],
    })

    for (const nvKey of ['bopbop::happywan-nv', 'bopbop::happywan-fixed-nv'] as const) {
      const nvCaps = resolveBuiltinCapabilitiesByModelKey('video', nvKey)
      expect(nvCaps?.video).toMatchObject({
        generationModeOptions: ['normal'],
        durationOptions: expectedDurations,
        resolutionOptions: ['480p', '720p', '1080p'],
        firstlastframe: false,
        supportGenerateAudio: false,
      })
      expect(resolveCanvasGenerationInputSchema('video', nvCaps)).toEqual({
        image: { min: 0, max: 50 },
        video: { min: 0, max: 0 },
        audio: { min: 0, max: 10 },
        requiredFields: ['prompt'],
      })
    }
  })
})
