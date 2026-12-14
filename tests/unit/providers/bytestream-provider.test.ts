import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const TEST_API_KEY = 'sk-bytestream-unit-test-secret-0123456789'

const apiConfigMock = vi.hoisted(() => ({
  getProviderConfig: vi.fn(),
  resolveModelSelection: vi.fn(),
}))

const outboundImageMock = vi.hoisted(() => ({
  normalizeToPublicImageUrlForGeneration: vi.fn(async (url: string) => url),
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
vi.mock('@/lib/media/seedance-reference', () => ({
  normalizeSeedanceImageReference: vi.fn(async (url: string) => url),
  normalizeSeedanceImageReferences: vi.fn(async (urls: string[]) => urls),
  normalizeSeedanceMediaReference: vi.fn(async (url: string) => url),
}))
vi.mock('@/lib/platform-services/usage', () => ({
  recordServiceUsageInBackground: vi.fn(),
}))

import {
  parseExternalId,
  pollAsyncTask,
  resolveExecutedModelKeyFromExternalId,
} from '@/lib/async-poll'
import { sanitizePublicError } from '@/lib/errors/sanitize-public-error'
import { generateVideo } from '@/lib/generator-api'
import * as pricingCatalog from '@/lib/model-pricing/catalog'
import {
  MODEL_PROVIDER,
  MODEL_PROVIDER_PRESETS,
  isSupportedModelProvider,
  normalizeModelProviderKey,
} from '@/lib/model-provider-contract'
import {
  BYTESTREAM_AUTO_ASSET_GROUP_NAME,
  BytestreamAssetsClient,
  clearBytestreamAssetCachesForTests,
} from '@/lib/providers/bytestream/assets'
import {
  ensureBytestreamCatalogRegistered,
  getBytestreamModelDefinition,
  isBytestreamWanFamilyModelId,
  listBytestreamCatalogModels,
  listBytestreamSelectableModels,
} from '@/lib/providers/bytestream/catalog'
import {
  BYTESTREAM_DEFAULT_BASE_URL,
  BytestreamHttpError,
  buildBytestreamUrl,
  requestBytestream,
} from '@/lib/providers/bytestream/client'
import { formatBytestreamExternalId } from '@/lib/providers/bytestream/external-id'
import { pollBytestreamTask, queryBytestreamTaskStatus } from '@/lib/providers/bytestream/poll'
import { buildBytestreamVideoRequest, generateBytestreamVideo } from '@/lib/providers/bytestream/video'

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...(headers || {}) },
  })
}

describe('ByteStream provider catalog, contract & error sanitization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearBytestreamAssetCachesForTests()
    apiConfigMock.getProviderConfig.mockResolvedValue({
      id: 'bytestream',
      name: 'ByteStream API',
      apiKey: TEST_API_KEY,
      baseUrl: BYTESTREAM_DEFAULT_BASE_URL,
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('registers bytestream in provider contract and official catalog with exact 9 models and exact case', () => {
    expect(MODEL_PROVIDER.BYTESTREAM).toBe('bytestream')
    expect(normalizeModelProviderKey('bytestream')).toBe('bytestream')
    expect(isSupportedModelProvider('bytestream')).toBe(true)
    expect(MODEL_PROVIDER_PRESETS.find((item) => item.id === 'bytestream')).toEqual({
      id: 'bytestream',
      name: 'ByteStream API',
      baseUrl: 'https://aiapi.bytestream.com.cn',
    })

    ensureBytestreamCatalogRegistered()
    const models = listBytestreamCatalogModels()
    expect(models.map((model) => model.modelId)).toEqual([
      'wan3.0-video',
      'wan3.0-video-prime',
      'Happywan',
      'Happywan-prime',
      'doubao-seedance-2-0',
      'doubao-seedance-2-0-fast',
      'doubao-seedance-2-0-mini',
      'doubao-seedance-2-5',
      'doubao-seedance-2-5-flash',
    ])

    expect(isBytestreamWanFamilyModelId('wan3.0-video')).toBe(true)
    expect(isBytestreamWanFamilyModelId('wan3.0-video-prime')).toBe(true)
    expect(isBytestreamWanFamilyModelId('Happywan')).toBe(true)
    expect(isBytestreamWanFamilyModelId('Happywan-prime')).toBe(true)
    expect(isBytestreamWanFamilyModelId('happywan')).toBe(false)
    expect(isBytestreamWanFamilyModelId('doubao-seedance-2-0')).toBe(false)
    expect(isBytestreamWanFamilyModelId('doubao-seedance-2-5')).toBe(false)

    const happywan = getBytestreamModelDefinition('Happywan')
    expect(happywan).toMatchObject({
      modelId: 'Happywan',
      protocol: 'happywan',
      durationRange: [2, 45],
      maxReferenceImages: 50,
      maxReferenceVideos: 10,
      maxReferenceAudios: 10,
      maxTotalReferences: 70,
      maxPromptLength: 25000,
      supportsFirstLastFrame: true,
      allowsStandaloneLastFrame: true,
      supportsGenerateAudio: true,
      supportedTaskModes: ['auto', 'reference', 'edit', 'extend'],
    })

    expect(() => getBytestreamModelDefinition('happywan')).toThrow('MODEL_NOT_REGISTERED')
    expect(() => getBytestreamModelDefinition('unknown-model')).toThrow('MODEL_NOT_REGISTERED')
  })

  it('filters selectable models strictly by builtin pricing availability', () => {
    const pricingSpy = vi.spyOn(pricingCatalog, 'findBuiltinPricingCatalogEntry')
      .mockImplementation((_type, provider, modelId) => (
        provider === 'bytestream' && modelId === 'Happywan'
          ? { apiType: 'video', provider: 'bytestream', modelId: 'Happywan', pricing: { mode: 'flat', flatAmount: 0.8 } }
          : null
      ))

    expect(listBytestreamSelectableModels().map((model) => model.modelId)).toEqual(['Happywan'])
    expect(pricingSpy).toHaveBeenCalled()
  })

  it('builds URLs cleanly without duplicating /v1', () => {
    expect(buildBytestreamUrl(undefined, '/api/v3/contents/generations/tasks'))
      .toBe('https://aiapi.bytestream.com.cn/api/v3/contents/generations/tasks')
    expect(buildBytestreamUrl('https://aiapi.bytestream.com.cn/', 'api/seedance/assets'))
      .toBe('https://aiapi.bytestream.com.cn/api/seedance/assets')
    expect(buildBytestreamUrl('https://aiapi.bytestream.com.cn/v1/', '/v1/models'))
      .toBe('https://aiapi.bytestream.com.cn/v1/models')
  })

  it('sanitizes bytestream secrets, hostnames, external ids and provider names', () => {
    const raw = `BYTESTREAM_HTTP_ERROR(401): 字节流 rejected BYTESTREAM:VIDEO:Ynl0ZXN0cmVhbQ:SGFwcHl3YW4:task_1 at https://aiapi.bytestream.com.cn/api/v1/tasks/task_1?token=abc with Bearer ${TEST_API_KEY}`
    const clean = sanitizePublicError(raw)
    expect(clean).not.toContain(TEST_API_KEY)
    expect(clean).not.toContain('bytestream')
    expect(clean).not.toContain('BYTESTREAM')
    expect(clean).not.toContain('字节流')
    expect(clean).not.toContain('token=abc')
    expect(clean).toContain('GENERATION_SERVICE_HTTP_ERROR(401)')
    expect(clean).toContain('[已隐藏上游任务标识]')
    expect(clean).toContain('[已隐藏服务地址]')
  })

  it('round-trips BYTESTREAM externalId with case-sensitive Happywan modelId and routes through generator-api', async () => {
    const externalId = formatBytestreamExternalId({
      providerId: 'bytestream',
      modelId: 'Happywan-prime',
      taskId: 'task-hw-1',
    })
    expect(externalId.startsWith('BYTESTREAM:VIDEO:')).toBe(true)
    expect(parseExternalId(externalId)).toMatchObject({
      provider: 'BYTESTREAM',
      type: 'VIDEO',
      requestId: 'task-hw-1',
    })
    expect(resolveExecutedModelKeyFromExternalId(externalId)).toBe('bytestream::Happywan-prime')

    apiConfigMock.resolveModelSelection.mockResolvedValueOnce({
      provider: 'bytestream',
      modelId: 'Happywan',
      modelKey: 'bytestream::Happywan',
      mediaType: 'video',
    })
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      request_id: 'req-1',
      output: { task_id: 'task-via-gen', task_status: 'PENDING' },
    })))

    const result = await generateVideo('user-1', 'bytestream::Happywan', '', {
      prompt: '海风吹拂帆船',
      duration: 5,
    })
    expect(result.success).toBe(true)
    expect(result.requestId).toBe('task-via-gen')
    expect(resolveExecutedModelKeyFromExternalId(result.externalId)).toBe('bytestream::Happywan')
  })
})

describe('ByteStream client error JSON envelope parsing', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('parses Ark ResponseMetadata.Error, OpenAI/Gateway error, Asset detail object/string, and Wan3 top-level error', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        ResponseMetadata: {
          RequestId: 'req-ark-1',
          Error: { Code: 'InvalidParameter.Video', Message: 'bad resolution at https://aiapi.bytestream.com.cn?k=secret' },
        },
      }, 400))
      .mockResolvedValueOnce(jsonResponse({
        error: { message: 'Unsupported asset Action: NotExists', type: 'asset_proxy_error' },
      }, 400))
      .mockResolvedValueOnce(jsonResponse({
        detail: { Code: 'NotFound.asset_id', Message: 'asset not found, or not accessible by the current account' },
      }, 400))
      .mockResolvedValueOnce(jsonResponse({
        detail: 'no available sd channel',
      }, 503))
      .mockResolvedValueOnce(jsonResponse({
        request_id: 'req-wan-1',
        code: 'InvalidParameter',
        message: 'parameters.duration must be -1 or between 2 and 45',
      }, 400)))

    await expect(requestBytestream({ apiKey: 'k', path: '/a', method: 'POST', body: {} }))
      .rejects.toMatchObject({
        name: 'BytestreamHttpError',
        status: 400,
        errorCode: 'InvalidParameter.Video',
        requestId: 'req-ark-1',
        message: expect.stringContaining('[已隐藏访问参数]'),
      })

    await expect(requestBytestream({ apiKey: 'k', path: '/b', method: 'POST', body: {} }))
      .rejects.toMatchObject({
        name: 'BytestreamHttpError',
        status: 400,
        errorCode: 'asset_proxy_error',
        message: expect.stringContaining('Unsupported asset Action: NotExists'),
      })

    await expect(requestBytestream({ apiKey: 'k', path: '/c', method: 'POST', body: {} }))
      .rejects.toMatchObject({
        name: 'BytestreamHttpError',
        status: 400,
        errorCode: 'NotFound.asset_id',
        message: expect.stringContaining('NotFound.asset_id'),
      })

    await expect(requestBytestream({ apiKey: 'k', path: '/d', method: 'POST', body: {} }))
      .rejects.toMatchObject({
        name: 'BytestreamHttpError',
        status: 503,
        message: expect.stringContaining('no available sd channel'),
      })

    await expect(requestBytestream({ apiKey: 'k', path: '/e', method: 'POST', body: {} }))
      .rejects.toMatchObject({
        name: 'BytestreamHttpError',
        status: 400,
        errorCode: 'InvalidParameter',
        requestId: 'req-wan-1',
        message: expect.stringContaining('parameters.duration must be -1 or between 2 and 45'),
      })
  })
})

describe('ByteStream Seedance Assets Action API & video face-pass', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearBytestreamAssetCachesForTests()
    apiConfigMock.getProviderConfig.mockResolvedValue({
      id: 'bytestream',
      name: 'ByteStream API',
      apiKey: TEST_API_KEY,
      baseUrl: BYTESTREAM_DEFAULT_BASE_URL,
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('calls /api/seedance/assets?Action=...&Version=2024-01-01, retries 429/503, and parses detail errors', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ detail: 'rate limit' }, 429))
      .mockResolvedValueOnce(jsonResponse({
        ResponseMetadata: { RequestId: 'r1', Action: 'CreateAsset', Version: '2024-01-01' },
        Result: { Id: 'asset-20260701111803-yqveg' },
      }, 200))
      .mockResolvedValueOnce(jsonResponse({
        Result: { TotalCount: 1, PageNumber: 1, PageSize: 100, Items: [{ Id: 'asset-1', Status: 'Active' }] },
      }, 200))
      .mockResolvedValueOnce(jsonResponse({
        detail: { Code: 'NotFound.asset_id', Message: 'asset not found, or not accessible' },
      }, 400))
      .mockResolvedValueOnce(jsonResponse({ Result: { Id: 99999 } }, 200))
    vi.stubGlobal('fetch', fetchMock)

    const client = new BytestreamAssetsClient({
      apiKey: TEST_API_KEY,
      retryBaseDelayMs: 0,
    })

    const created = await client.createImageAsset({
      url: 'https://cdn.example.com/face.png',
      name: 'hero-face',
      groupId: 'group-1',
      projectName: 'ignored',
    })
    expect(created).toEqual({ Id: 'asset-20260701111803-yqveg' })
    const [createUrl, createInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit]
    expect(createUrl).toBe('https://aiapi.bytestream.com.cn/api/seedance/assets?Action=CreateAsset&Version=2024-01-01')
    expect(JSON.parse(String(createInit.body))).toEqual({
      URL: 'https://cdn.example.com/face.png',
      AssetType: 'Image',
      Name: 'hero-face',
      GroupId: 'group-1',
    })

    await client.listAssets({ groupIds: ['group-1'], pageNumber: 1, pageSize: 200 })
    const [, listInit] = fetchMock.mock.calls[2] as unknown as [string, RequestInit]
    expect(JSON.parse(String(listInit.body))).toEqual({
      Filter: { GroupIds: ['group-1'] },
      PageNumber: 1,
      PageSize: 100,
    })

    await expect(client.getAsset({ assetId: 'asset-missing', projectName: '' })).rejects.toThrow(BytestreamHttpError)
    await expect(client.createAssetGroup({ name: 'bad', projectName: '' })).rejects.toThrow('BYTESTREAM_ASSET_ID_INVALID')
  })

  it('auto-registers images via /api/seedance/assets, submits native Ark v3 top-level params, and self-heals on NotFound.asset_id', async () => {
    let createAssetCount = 0
    let taskAttempts = 0
    const submissions: Array<Record<string, unknown>> = []

    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      if (url.includes('Action=ListAssetGroups')) {
        return jsonResponse({ Result: { Items: [], TotalCount: 0 } })
      }
      if (url.includes('Action=CreateAssetGroup')) {
        expect(body.Name).toBe(BYTESTREAM_AUTO_ASSET_GROUP_NAME)
        return jsonResponse({ Result: { Id: 'group-bs-1', Name: BYTESTREAM_AUTO_ASSET_GROUP_NAME } })
      }
      if (url.includes('Action=CreateAsset')) {
        createAssetCount += 1
        return jsonResponse({ Result: { Id: `asset-bs-${createAssetCount}` } })
      }
      if (url.includes('Action=GetAsset')) {
        return jsonResponse({ Result: { Id: body.Id, Status: 'Active' } })
      }
      if (url.endsWith('/api/v3/contents/generations/tasks')) {
        taskAttempts += 1
        submissions.push(body)
        if (taskAttempts === 2) {
          return jsonResponse({
            detail: { Code: 'NotFound.asset_id', Message: 'asset not found' },
          }, 400)
        }
        return jsonResponse({ id: `cgt-bs-${taskAttempts}` })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }))

    const first = await generateBytestreamVideo({
      userId: 'u1',
      imageUrl: 'https://tos.example.com/first.png?X-Tos-Signature=s1',
      prompt: '镜头推进',
      options: {
        provider: 'bytestream',
        modelId: 'doubao-seedance-2-0',
        modelKey: 'bytestream::doubao-seedance-2-0',
        lastFrameImageUrl: 'https://tos.example.com/last.png?X-Tos-Signature=s2',
        resolution: '4k',
        duration: 6,
      },
    })

    expect(first.requestId).toBe('cgt-bs-1')
    expect(submissions[0]).toEqual({
      model: 'doubao-seedance-2-0',
      content: [
        { type: 'text', text: '镜头推进' },
        { type: 'image_url', image_url: { url: 'asset://asset-bs-1' }, role: 'first_frame' },
        { type: 'image_url', image_url: { url: 'asset://asset-bs-2' }, role: 'last_frame' },
      ],
      resolution: '4k',
      ratio: 'adaptive',
      duration: 6,
      generate_audio: true,
    })
    expect(submissions[0]).not.toHaveProperty('metadata')

    // Second request hits cached asset://asset-bs-1 with rotated signature, fails with NotFound.asset_id, evicts cache, re-registers, and succeeds
    const second = await generateBytestreamVideo({
      userId: 'u1',
      imageUrl: '',
      prompt: '继续镜头',
      options: {
        provider: 'bytestream',
        modelId: 'doubao-seedance-2-5',
        modelKey: 'bytestream::doubao-seedance-2-5',
        referenceImages: ['https://tos.example.com/first.png?X-Tos-Signature=s999'],
        videos: ['https://cdn.example.com/motion.mp4'],
        omniReferenceTaskType: 'edit',
        duration: 8,
        generateAudio: false,
        watermark: false,
      },
    })
    expect(second.requestId).toBe('cgt-bs-3')
    expect(createAssetCount).toBe(3)
    expect(submissions[2]).toEqual({
      model: 'doubao-seedance-2-5',
      content: [
        { type: 'text', text: '继续镜头' },
        { type: 'image_url', image_url: { url: 'asset://asset-bs-3' }, role: 'reference_image' },
        { type: 'video_url', video_url: { url: 'https://cdn.example.com/motion.mp4' }, role: 'reference_video' },
      ],
      resolution: '720p',
      ratio: 'adaptive',
      duration: -1,
      generate_audio: false,
      watermark: false,
      omni_reference_task_type: 'edit',
    })
  })

  it('enforces Seedance 2.0 vs fast/mini vs 2.5 vs 2.5-flash caps and polls /api/v3 tokens/metadata', async () => {
    await expect(buildBytestreamVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: 'bad video on mini',
      options: {
        provider: 'bytestream',
        modelId: 'doubao-seedance-2-0-mini',
        videos: ['https://cdn.example.com/ref.mp4'],
      },
    })).rejects.toThrow('BYTESTREAM_VIDEO_REFERENCE_VIDEOS_LIMIT')

    await expect(buildBytestreamVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: 'bad 1080p on fast',
      options: {
        provider: 'bytestream',
        modelId: 'doubao-seedance-2-0-fast',
        resolution: '1080p',
      },
    })).rejects.toThrow('BYTESTREAM_VIDEO_RESOLUTION_UNSUPPORTED')

    await expect(buildBytestreamVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: 'bad 1080p on 2.5 flash',
      options: {
        provider: 'bytestream',
        modelId: 'doubao-seedance-2-5-flash',
        resolution: '1080p',
      },
    })).rejects.toThrow('BYTESTREAM_VIDEO_RESOLUTION_UNSUPPORTED')

    await expect(buildBytestreamVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: 'bad 20s on 2.0',
      options: {
        provider: 'bytestream',
        modelId: 'doubao-seedance-2-0',
        duration: 20,
      },
    })).rejects.toThrow('BYTESTREAM_VIDEO_DURATION_UNSUPPORTED')

    const built25 = await buildBytestreamVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: 'valid 30s on 2.5',
      options: {
        provider: 'bytestream',
        modelId: 'doubao-seedance-2-5',
        resolution: '1080p',
        duration: 30,
        videos: ['https://cdn.example.com/base.mp4'],
        omniReferenceTaskType: 'extend',
      },
    })
    expect(built25.body).toMatchObject({
      model: 'doubao-seedance-2-5',
      resolution: '1080p',
      ratio: 'adaptive',
      duration: 30,
      generate_audio: true,
      omni_reference_task_type: 'extend',
    })

    const fetchMock = vi.fn(async () => jsonResponse({
      id: 'cgt-seedance-9',
      status: 'succeeded',
      content: { video_url: 'https://cdn.example.com/sd.mp4' },
      usage: { completion_tokens: 108900, total_tokens: 109000 },
      resolution: '1080p',
      duration: 8,
    }))
    vi.stubGlobal('fetch', fetchMock)

    const externalId = formatBytestreamExternalId({
      providerId: 'bytestream',
      modelId: 'doubao-seedance-2-0',
      taskId: 'cgt-seedance-9',
    })
    const parsed = parseExternalId(externalId)
    const polled = await pollBytestreamTask({
      taskId: parsed.requestId,
      userId: 'u1',
      providerToken: parsed.providerToken,
      modelToken: parsed.modelKeyToken,
    })
    expect(polled).toEqual({
      status: 'completed',
      resultUrl: 'https://cdn.example.com/sd.mp4',
      videoUrl: 'https://cdn.example.com/sd.mp4',
      actualVideoTokens: 108900,
      durationSeconds: 8,
      resolution: '1080p',
    })
    expect((fetchMock.mock.calls[0] as unknown as [string])[0])
      .toBe('https://aiapi.bytestream.com.cn/api/v3/contents/generations/tasks/cgt-seedance-9')
  })
})

describe('ByteStream Wan3 & HappyWan video synthesis & polling', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiConfigMock.getProviderConfig.mockResolvedValue({
      id: 'bytestream',
      name: 'ByteStream API',
      apiKey: TEST_API_KEY,
      baseUrl: BYTESTREAM_DEFAULT_BASE_URL,
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('builds Wan3 payloads with prompt_extend default false, audio default true, 21:9 support, and first/last frame rules', async () => {
    const t2v = await buildBytestreamVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: '一只小猫在屋顶奔跑',
      options: {
        provider: 'bytestream',
        modelId: 'wan3.0-video',
        aspectRatio: '21:9',
        resolution: '1080p',
        duration: 30,
        seed: 7,
      },
    })
    expect(t2v.body).toEqual({
      model: 'wan3.0-video',
      input: { prompt: '一只小猫在屋顶奔跑' },
      parameters: {
        resolution: '1080P',
        ratio: '21:9',
        duration: 30,
        audio: true,
        seed: 7,
        prompt_extend: false,
      },
    })

    await expect(buildBytestreamVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: 'standalone last frame rejected on wan3',
      options: {
        provider: 'bytestream',
        modelId: 'wan3.0-video-prime',
        lastFrameImageUrl: 'https://cdn.example.com/last.png',
      },
    })).rejects.toThrow('BYTESTREAM_VIDEO_FIRST_FRAME_REQUIRED')

    await expect(buildBytestreamVideoRequest({
      userId: 'u1',
      imageUrl: 'https://cdn.example.com/first.png',
      prompt: 'mix conflict',
      options: {
        provider: 'bytestream',
        modelId: 'wan3.0-video',
        referenceImages: ['https://cdn.example.com/ref.png'],
      },
    })).rejects.toThrow('BYTESTREAM_WAN_MEDIA_MODE_CONFLICT')

    await expect(buildBytestreamVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: 'file with explicit false prompt_extend',
      options: {
        provider: 'bytestream',
        modelId: 'wan3.0-video',
        files: ['https://cdn.example.com/doc.pdf'],
        promptExtend: false,
      },
    })).rejects.toThrow('BYTESTREAM_WAN_PROMPT_EXTEND_FORBIDDEN_WITH_FILE_LINK')
  })

  it('builds HappyWan & HappyWan-prime payloads with standalone last_frame, task modes, 45s max, no prompt_extend, and exact H case', async () => {
    const standaloneLast = await buildBytestreamVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: '逆推至结尾画面',
      options: {
        provider: 'bytestream',
        modelId: 'Happywan',
        lastFrameImageUrl: 'https://cdn.example.com/last.jpg',
        duration: 45,
        returnLastFrame: true,
        outputFormat: 'mov',
        watermark: false,
        promptExtend: true,
        seed: 99,
      },
    })
    expect(standaloneLast.body).toEqual({
      model: 'Happywan',
      input: {
        prompt: '逆推至结尾画面',
        media: [{ type: 'last_frame', url: 'https://cdn.example.com/last.jpg' }],
      },
      parameters: {
        resolution: '720P',
        duration: 45,
        audio: true,
        return_last_frame: true,
        output_format: 'mov',
        watermark: false,
      },
    })
    expect(JSON.stringify(standaloneLast.body)).not.toContain('prompt_extend')
    expect(JSON.stringify(standaloneLast.body)).not.toContain('"seed"')

    const editMode = await buildBytestreamVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: '把色调改成暖阳黄昏',
      options: {
        provider: 'bytestream',
        modelId: 'Happywan-prime',
        omniReferenceTaskType: 'edit',
        videos: ['https://cdn.example.com/source.mp4'],
        aspectRatio: '16:9',
        duration: 10,
        generateAudio: false,
        resolution: '1080p',
      },
    })
    expect(editMode.body).toEqual({
      model: 'Happywan-prime',
      input: {
        prompt: '把色调改成暖阳黄昏',
        media: [{ type: 'reference_video', url: 'https://cdn.example.com/source.mp4' }],
      },
      parameters: {
        reference_task_type: 'edit',
        resolution: '1080P',
        ratio: 'adaptive',
        duration: -1,
        audio: false,
      },
    })

    const extendMode = await buildBytestreamVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: '续写后半段运镜',
      options: {
        provider: 'bytestream',
        modelId: 'Happywan',
        reference_task_type: 'extend',
        videos: ['https://cdn.example.com/source.mp4'],
        aspectRatio: '9:16',
        duration: 12,
      },
    })
    expect((extendMode.body as { parameters: Record<string, unknown> }).parameters).toMatchObject({
      reference_task_type: 'extend',
      ratio: 'adaptive',
      duration: 12,
      audio: true,
    })

    await expect(buildBytestreamVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: 'edit missing video',
      options: {
        provider: 'bytestream',
        modelId: 'Happywan',
        omniReferenceTaskType: 'edit',
      },
    })).rejects.toThrow('BYTESTREAM_HAPPYWAN_EDIT_VIDEO_REQUIRED')

    await expect(buildBytestreamVideoRequest({
      userId: 'u1',
      imageUrl: 'https://cdn.example.com/first.jpg',
      prompt: 'conflict on happywan',
      options: {
        provider: 'bytestream',
        modelId: 'Happywan-prime',
        referenceImages: ['https://cdn.example.com/ref.jpg'],
      },
    })).rejects.toThrow('BYTESTREAM_WAN_MEDIA_MODE_CONFLICT')

    await expect(buildBytestreamVideoRequest({
      userId: 'u1',
      imageUrl: '',
      prompt: 'a'.repeat(25001),
      options: {
        provider: 'bytestream',
        modelId: 'Happywan',
      },
    })).rejects.toThrow('BYTESTREAM_VIDEO_PROMPT_TOO_LONG')
  })

  it('submits Happywan to /api/v1/services/aigc/video-generation/video-synthesis and polls /api/v1/tasks/{task_id} with transient retries and last_frame_url', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        request_id: 'req-submit-1',
        output: { task_id: 'task-hw-99', task_status: 'PENDING' },
      }))
      .mockResolvedValueOnce(jsonResponse({ output: { task_id: 'task-hw-99', task_status: 'PENDING' } }))
      .mockResolvedValueOnce(jsonResponse({ output: { task_id: 'task-hw-99', task_status: 'RUNNING' } }))
      .mockResolvedValueOnce(jsonResponse({ output: { task_id: 'task-hw-99', task_status: 'UNKNOWN' } }))
      .mockResolvedValueOnce(jsonResponse({ code: 'Throttling', message: 'rate limit' }, 429))
      .mockResolvedValueOnce(jsonResponse({ code: 'InternalError', message: 'busy' }, 502))
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockRejectedValueOnce(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))
      .mockResolvedValueOnce(new Response('not-json', { status: 502 }))
      .mockResolvedValueOnce(jsonResponse({
        request_id: 'req-done-1',
        output: {
          task_id: 'task-hw-99',
          task_status: 'SUCCEEDED',
          video_url: 'https://cdn.example.com/hw.mp4',
          last_frame_url: 'https://cdn.example.com/hw-last.jpg',
        },
      }))
      .mockResolvedValueOnce(jsonResponse({
        request_id: 'req-err-1',
        code: 'InvalidParameter',
        message: 'task not found',
      }, 404))
    vi.stubGlobal('fetch', fetchMock)

    const submitted = await generateBytestreamVideo({
      userId: 'u1',
      imageUrl: '',
      prompt: '帆船航行',
      options: {
        provider: 'bytestream',
        modelId: 'Happywan',
        returnLastFrame: true,
      },
    })
    expect(submitted.externalId).toBe(formatBytestreamExternalId({
      providerId: 'bytestream',
      modelId: 'Happywan',
      taskId: 'task-hw-99',
    }))
    const [submitUrl] = fetchMock.mock.calls[0] as unknown as [string]
    expect(submitUrl).toBe('https://aiapi.bytestream.com.cn/api/v1/services/aigc/video-generation/video-synthesis')

    for (let i = 0; i < 8; i += 1) {
      await expect(pollAsyncTask(submitted.externalId!, 'u1')).resolves.toEqual({ status: 'pending' })
    }

    await expect(pollAsyncTask(submitted.externalId!, 'u1')).resolves.toEqual({
      status: 'completed',
      resultUrl: 'https://cdn.example.com/hw.mp4',
      videoUrl: 'https://cdn.example.com/hw.mp4',
      lastFrameUrl: 'https://cdn.example.com/hw-last.jpg',
    })

    const notFound = await queryBytestreamTaskStatus({
      taskId: 'task-missing',
      modelId: 'wan3.0-video',
      apiKey: TEST_API_KEY,
    })
    expect(notFound.status).toBe('failed')
    expect(notFound.error).toContain('404')
  })
})
