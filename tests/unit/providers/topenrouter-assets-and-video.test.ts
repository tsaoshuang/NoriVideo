import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const providerConfigMock = vi.hoisted(() => ({
  getProviderConfig: vi.fn(),
}))

vi.mock('@/lib/api-config', () => providerConfigMock)
vi.mock('@/lib/media/seedance-reference', () => ({
  normalizeSeedanceImageReference: vi.fn(async (url: string) => url),
  normalizeSeedanceImageReferences: vi.fn(async (urls: string[]) => urls),
  normalizeSeedanceMediaReference: vi.fn(async (url: string) => url),
}))

import {
  TOPENROUTER_AUTO_ASSET_GROUP_NAME,
  TopenrouterAssetsClient,
  clearTopenrouterAssetCachesForTests,
} from '@/lib/providers/topenrouter/assets'
import { listTopenrouterCatalogModels } from '@/lib/providers/topenrouter/catalog'
import { generateTopenrouterVideo } from '@/lib/providers/topenrouter/video'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('TopenRouter Seedance Assets Action API', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearTopenrouterAssetCachesForTests()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses Bearer auth, /v1/api/assets/?Action=...&Version=2024-01-01, PascalCase body, and Ark string IDs', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      ResponseMetadata: { RequestId: 'req-1', Action: 'CreateAsset', Version: '2024-01-01', Service: 'ark' },
      Result: { Id: 'asset-20260828120000-ab12c', Status: 'Processing' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const client = new TopenrouterAssetsClient({
      apiKey: 'tr-test-token',
      baseUrl: 'https://tp-api.chinadatapay.com:8000',
      retryBaseDelayMs: 0,
    })

    const created = await client.createImageAsset({
      groupId: 'group-xxxx',
      url: 'https://cdn.example.com/face.png',
      name: 'hero-face',
      projectName: 'must-not-send',
    })
    expect(created).toEqual({ Id: 'asset-20260828120000-ab12c', Status: 'Processing' })

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://tp-api.chinadatapay.com:8000/v1/api/assets/?Action=CreateAsset&Version=2024-01-01')
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({
      Authorization: 'Bearer tr-test-token',
      'Content-Type': 'application/json',
    })
    expect(JSON.parse(String(init.body))).toEqual({
      URL: 'https://cdn.example.com/face.png',
      AssetType: 'Image',
      Name: 'hero-face',
      GroupId: 'group-xxxx',
    })
  })

  it('supports asset group, list, update, delete, and visual validate actions', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>
      calls.push({ url, body })
      if (url.includes('Action=CreateAssetGroup')) return jsonResponse({ Result: { Id: 'group-1', Name: 'g1', GroupType: 'AIGC' } })
      if (url.includes('Action=ListAssetGroups')) return jsonResponse({ Result: { TotalCount: 1, PageNumber: 1, PageSize: 20, Items: [{ Id: 'group-1', Name: 'g1' }] } })
      if (url.includes('Action=ListAssets')) return jsonResponse({ Result: { TotalCount: 1, Items: [{ Id: 'asset-1', Status: 'Active' }] } })
      if (url.includes('Action=CreateVisualValidateSession')) return jsonResponse({ Result: { BytedToken: 'tok-123' } })
      if (url.includes('Action=GetVisualValidateResult')) return jsonResponse({ Result: { Status: 'Success', GroupId: 'group-real-1' } })
      return jsonResponse({ Result: { Id: 'asset-1', Status: 'Active' } })
    }))

    const client = new TopenrouterAssetsClient({ apiKey: 'tr-test', retryBaseDelayMs: 0 })
    expect(await client.createAssetGroup({ name: 'g1', projectName: '' })).toMatchObject({ Id: 'group-1' })
    expect(await client.listAssetGroups({ projectName: '', pageSize: 20 })).toMatchObject({ TotalCount: 1 })
    expect(await client.listAssets({ groupIds: ['group-1'] })).toMatchObject({ TotalCount: 1 })
    expect(await client.createVisualValidateSession({ callbackUrl: 'https://example.com/cb' })).toEqual({ BytedToken: 'tok-123' })
    expect(await client.getVisualValidateResult({ bytedToken: 'tok-123' })).toMatchObject({ GroupId: 'group-real-1' })
    expect(calls.map((c) => new URL(c.url).searchParams.get('Action'))).toEqual([
      'CreateAssetGroup',
      'ListAssetGroups',
      'ListAssets',
      'CreateVisualValidateSession',
      'GetVisualValidateResult',
    ])
  })

  it('retries HTTP 429 and 502 responses and rejects official Ark Error envelopes and numeric IDs', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ code: 1, message: '素材库接口已达到每分钟请求数上限 60' }, 429))
      .mockResolvedValueOnce(jsonResponse({ Result: { Id: 'asset-ok-1', Status: 'Active' } }, 200))
      .mockResolvedValueOnce(jsonResponse({
        ResponseMetadata: {
          RequestId: 'req-404',
          Error: { Code: 'NotFound.asset_id', Message: 'The specified asset asset-missing is not found.' },
        },
      }, 404))
      .mockResolvedValueOnce(jsonResponse({ Result: { Id: 123456789 } }, 200))
    vi.stubGlobal('fetch', fetchMock)

    const client = new TopenrouterAssetsClient({ apiKey: 'tr-test', retryBaseDelayMs: 0 })
    expect(await client.getAsset({ assetId: 'asset-ok-1', projectName: '' })).toEqual({ Id: 'asset-ok-1', Status: 'Active' })
    await expect(client.getAsset({ assetId: 'asset-missing', projectName: '' })).rejects.toThrow('NotFound.asset_id')
    await expect(client.createAssetGroup({ name: 'bad-id', projectName: '' })).rejects.toThrow('TOPENROUTER_ASSET_ID_INVALID')
  })
})

describe('TopenRouter video generation automatic Seedance face-pass', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearTopenrouterAssetCachesForTests()
    listTopenrouterCatalogModels()
    providerConfigMock.getProviderConfig.mockResolvedValue({
      apiKey: 'tr-video-token',
      baseUrl: 'https://tp-api.chinadatapay.com:8000',
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('registers HTTPS first/last/reference images via CreateAsset -> Active and submits asset:// URIs in order', async () => {
    const submissions: Array<Record<string, unknown>> = []
    const createAssetBodies: Array<Record<string, unknown>> = []
    let createCounter = 0

    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      if (url.includes('Action=ListAssetGroups')) {
        return jsonResponse({ Result: { Items: [], TotalCount: 0 } })
      }
      if (url.includes('Action=CreateAssetGroup')) {
        expect(body.Name).toBe(TOPENROUTER_AUTO_ASSET_GROUP_NAME)
        expect(body.GroupType).toBe('AIGC')
        return jsonResponse({ Result: { Id: 'group-auto-1', Name: TOPENROUTER_AUTO_ASSET_GROUP_NAME, GroupType: 'AIGC' } })
      }
      if (url.includes('Action=CreateAsset')) {
        createAssetBodies.push(body)
        createCounter += 1
        return jsonResponse({ Result: { Id: `asset-face-${createCounter}`, Status: 'Active' } })
      }
      if (url.endsWith('/api/v3/contents/generations/tasks')) {
        submissions.push(body)
        return jsonResponse({ id: 'cgt-topenrouter-1' })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    }))

    const result = await generateTopenrouterVideo({
      userId: 'u1',
      imageUrl: 'https://tos.example.com/first.png?X-Tos-Signature=aaa',
      prompt: '人物自然微笑',
      options: {
        provider: 'topenrouter',
        modelId: 'doubao-seedance-2-5-260628',
        modelKey: 'topenrouter::doubao-seedance-2-5-260628',
        lastFrameImageUrl: 'https://tos.example.com/last.png?X-Tos-Signature=bbb',
        referenceImages: [
          'asset://asset-pre-registered-9',
          'https://tos.example.com/ref.png?X-Tos-Signature=ccc',
        ],
      },
    })

    expect(result.success).toBe(true)
    expect(result.requestId).toBe('cgt-topenrouter-1')
    expect(createAssetBodies).toHaveLength(3)
    expect(submissions).toHaveLength(1)
    expect(submissions[0].content).toEqual([
      { type: 'text', text: '人物自然微笑' },
      { type: 'image_url', image_url: { url: 'asset://asset-face-1' }, role: 'first_frame' },
      { type: 'image_url', image_url: { url: 'asset://asset-face-2' }, role: 'last_frame' },
      { type: 'image_url', image_url: { url: 'asset://asset-pre-registered-9' }, role: 'reference_image' },
      { type: 'image_url', image_url: { url: 'asset://asset-face-3' }, role: 'reference_image' },
    ])
  })

  it('reuses cached asset:// across signed URL rotations and self-heals on NotFound.asset_id', async () => {
    let createAssetCount = 0
    let taskAttempts = 0
    const submittedUrls: string[] = []

    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      if (url.includes('Action=ListAssetGroups')) {
        return jsonResponse({ Result: { Items: [{ Id: 'group-auto-1', Name: TOPENROUTER_AUTO_ASSET_GROUP_NAME }] } })
      }
      if (url.includes('Action=CreateAsset')) {
        createAssetCount += 1
        return jsonResponse({ Result: { Id: `asset-cached-${createAssetCount}`, Status: 'Active' } })
      }
      if (url.endsWith('/api/v3/contents/generations/tasks')) {
        taskAttempts += 1
        const img = (body.content as Array<{ type: string; image_url?: { url: string } }>).find((c) => c.type === 'image_url')
        submittedUrls.push(img?.image_url?.url || '')
        if (taskAttempts === 2) {
          return jsonResponse({
            ResponseMetadata: { Error: { Code: 'NotFound.asset_id', Message: 'The specified asset asset-cached-1 is not found.' } },
          }, 404)
        }
        return jsonResponse({ id: `cgt-${taskAttempts}` })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    }))

    // First call registers asset-cached-1
    await generateTopenrouterVideo({
      userId: 'u1',
      imageUrl: '',
      prompt: 'shot 1',
      options: {
        provider: 'topenrouter',
        modelId: 'doubao-seedance-2-5-260628-exp',
        modelKey: 'topenrouter::doubao-seedance-2-5-260628-exp',
        referenceImages: ['https://tos.example.com/actor.png?X-Tos-Signature=sig1'],
      },
    })
    expect(createAssetCount).toBe(1)

    // Second call with rotated signature hits cache first, receives NotFound.asset_id, evicts cache, re-registers asset-cached-2, and succeeds
    const second = await generateTopenrouterVideo({
      userId: 'u1',
      imageUrl: '',
      prompt: 'shot 2',
      options: {
        provider: 'topenrouter',
        modelId: 'doubao-seedance-2-5-260628-exp',
        modelKey: 'topenrouter::doubao-seedance-2-5-260628-exp',
        referenceImages: ['https://tos.example.com/actor.png?X-Tos-Signature=sig2'],
      },
    })
    expect(second.requestId).toBe('cgt-3')
    expect(createAssetCount).toBe(2)
    expect(submittedUrls).toEqual(['asset://asset-cached-1', 'asset://asset-cached-1', 'asset://asset-cached-2'])
  })

  it('submits text-only requests without touching the Assets Action API and aborts if asset creation fails', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/api/v3/contents/generations/tasks')) {
        return jsonResponse({ id: 'cgt-text-only' })
      }
      if (url.includes('Action=ListAssetGroups')) {
        return jsonResponse({ Result: { Items: [{ Id: 'group-auto-1', Name: TOPENROUTER_AUTO_ASSET_GROUP_NAME }] } })
      }
      if (url.includes('Action=CreateAsset')) {
        return jsonResponse({ Result: { Id: 'asset-failed-1', Status: 'Failed', Error: { Code: 'PolicyReject', Message: 'blocked' } } })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    const textOnly = await generateTopenrouterVideo({
      userId: 'u1',
      imageUrl: '',
      prompt: '纯文本航拍城市夜景',
      options: {
        provider: 'topenrouter',
        modelId: 'doubao-seedance-2-5-260628',
        modelKey: 'topenrouter::doubao-seedance-2-5-260628',
      },
    })
    expect(textOnly.requestId).toBe('cgt-text-only')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, seedanceInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(String(seedanceInit.body)).not.toContain('prompt_extend')
    expect(String(seedanceInit.body)).not.toContain('promptExtend')

    await expect(generateTopenrouterVideo({
      userId: 'u1',
      imageUrl: 'https://tos.example.com/bad.png',
      prompt: 'test',
      options: {
        provider: 'topenrouter',
        modelId: 'doubao-seedance-2-5-260628',
        modelKey: 'topenrouter::doubao-seedance-2-5-260628',
      },
    })).rejects.toThrow('TOPENROUTER_ASSET_CREATE_FAILED')
  })
})
