import { createHash } from 'node:crypto'
import type {
  SeedanceAssetGroupListResult,
  SeedanceAssetGroupResult,
  SeedanceAssetResult,
  SeedanceAssetsApi,
} from '@/lib/volcengine/seedance-assets-contract'
import { sanitizePublicError } from '@/lib/errors/sanitize-public-error'
import {
  BytestreamHttpError,
  asRecord,
  buildBytestreamUrl,
  extractBytestreamErrorDetails,
  readString,
  requestBytestream,
} from './client'

export const BYTESTREAM_ASSETS_PATH = '/api/seedance/assets'
export const BYTESTREAM_ASSETS_VERSION = '2024-01-01'
export const BYTESTREAM_AUTO_ASSET_GROUP_NAME = 'nori-bytestream-auto-assets'

const ASSET_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const ASSET_URI_PATTERN = /^asset:\/\/([A-Za-z0-9_-]{1,128})$/
const DEFAULT_POLL_INTERVAL_MS = 1_500
const DEFAULT_READY_TIMEOUT_MS = 180_000
const IMAGE_CACHE_TTL_MS = 6 * 60 * 60 * 1_000
const IMAGE_CACHE_MAX_ENTRIES = 500
const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504])
const MAX_TRANSIENT_RETRIES = 3

export type BytestreamAssetType = 'Image' | 'Video' | 'Audio'

export interface BytestreamAssetListResult {
  TotalCount?: number
  PageNumber?: number
  PageSize?: number
  Items?: SeedanceAssetResult[]
}

export interface BytestreamVisualValidateSessionResult {
  BytedToken?: string
  H5Link?: string
  [key: string]: unknown
}

export interface BytestreamVisualValidateResult {
  Status?: string
  GroupId?: string
  [key: string]: unknown
}

export class BytestreamAssetApiError extends Error {
  readonly code: string
  readonly status?: number
  readonly requestId?: string

  constructor(message: string, options: { code: string; status?: number; requestId?: string }) {
    super(message)
    this.name = 'BytestreamAssetApiError'
    this.code = options.code
    this.status = options.status
    this.requestId = options.requestId
  }
}

export function requireBytestreamAssetId(value: unknown): string {
  // Reject non-strings (including numbers that could lose precision) and unsafe paths.
  if (typeof value !== 'string') throw new Error('BYTESTREAM_ASSET_ID_INVALID')
  const trimmed = value.trim()
  if (!ASSET_ID_PATTERN.test(trimmed)) throw new Error('BYTESTREAM_ASSET_ID_INVALID')
  return trimmed
}

export function isBytestreamAssetUri(value: string): boolean {
  return ASSET_URI_PATTERN.test(value.trim())
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('BYTESTREAM_ASSET_ABORTED'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason instanceof Error ? signal.reason : new Error('BYTESTREAM_ASSET_ABORTED'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function assetErrorDetail(asset: SeedanceAssetResult): string {
  return sanitizePublicError([asset.Error?.Code, asset.Error?.Message].filter(Boolean).join(': '))
}

function hasAssetPayloadError(payload: JsonRecord | null): boolean {
  if (!payload) return false
  const metadata = asRecord(payload.ResponseMetadata)
  if (asRecord(metadata?.Error)) return true
  if (asRecord(payload.error)) return true
  if (typeof payload.detail === 'string' && readString(payload.detail)) return true
  if (asRecord(payload.detail)) return true
  return false
}

type JsonRecord = Record<string, unknown>

export class BytestreamAssetsClient implements SeedanceAssetsApi {
  private readonly retryBaseDelayMs: number

  constructor(private readonly config: { apiKey: string; baseUrl?: string; retryBaseDelayMs?: number }) {
    this.retryBaseDelayMs = config.retryBaseDelayMs ?? 1_500
  }

  private async call<T>(
    action: string,
    body: Record<string, unknown>,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<T> {
    const path = `${BYTESTREAM_ASSETS_PATH}?Action=${encodeURIComponent(action)}&Version=${BYTESTREAM_ASSETS_VERSION}`
    let lastError: unknown
    for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt += 1) {
      try {
        const raw = await requestBytestream({
          apiKey: this.config.apiKey,
          baseUrl: this.config.baseUrl,
          path,
          method: 'POST',
          body,
          timeoutMs: options?.timeoutMs,
          signal: options?.signal,
        })
        const payload = asRecord(raw)
        if (hasAssetPayloadError(payload)) {
          const details = extractBytestreamErrorDetails(payload, `${action} failed`)
          const code = details.errorCode || 'UnknownError'
          throw new BytestreamAssetApiError(`BYTESTREAM_ASSET_ERROR(${code}): ${details.message}`, {
            code,
            requestId: details.requestId,
          })
        }
        const result = asRecord(payload?.Result)
        if (!result) throw new Error(`BYTESTREAM_ASSET_RESULT_MISSING: ${action}`)
        return result as T
      } catch (error) {
        lastError = error
        const retryable = error instanceof BytestreamHttpError && RETRYABLE_HTTP_STATUSES.has(error.status)
        if (!retryable || attempt >= MAX_TRANSIENT_RETRIES) {
          throw error
        }
        const backoffMs = this.retryBaseDelayMs * (2 ** attempt)
        await sleep(backoffMs, options?.signal)
      }
    }
    throw lastError
  }

  async createAssetGroup(input: Parameters<SeedanceAssetsApi['createAssetGroup']>[0] & {
    groupType?: string
    signal?: AbortSignal
  }): Promise<SeedanceAssetGroupResult> {
    const description = readString(input.description)
    const result = await this.call<SeedanceAssetGroupResult>('CreateAssetGroup', {
      Name: input.name.slice(0, 64),
      ...(description ? { Description: description.slice(0, 300) } : {}),
      GroupType: readString(input.groupType) || 'AIGC',
    }, { signal: input.signal })
    result.Id = requireBytestreamAssetId(result.Id)
    return result
  }

  async listAssetGroups(input: Parameters<SeedanceAssetsApi['listAssetGroups']>[0] & {
    page?: number
    pageNumber?: number
    signal?: AbortSignal
  }): Promise<SeedanceAssetGroupListResult> {
    const result = await this.call<SeedanceAssetGroupListResult>('ListAssetGroups', {
      PageNumber: Math.max(1, Math.floor(input.pageNumber ?? input.page ?? 1)),
      PageSize: Math.max(1, Math.min(Math.floor(input.pageSize ?? 20), 100)),
    }, { signal: input.signal })
    for (const group of result.Items || []) {
      group.Id = requireBytestreamAssetId(group.Id)
    }
    return result
  }

  async getAssetGroup(input: { groupId: string; signal?: AbortSignal }): Promise<SeedanceAssetGroupResult> {
    const result = await this.call<SeedanceAssetGroupResult>('GetAssetGroup', {
      Id: requireBytestreamAssetId(input.groupId),
    }, { signal: input.signal })
    result.Id = requireBytestreamAssetId(result.Id)
    return result
  }

  async updateAssetGroup(input: {
    groupId: string
    name?: string
    description?: string
    signal?: AbortSignal
  }): Promise<SeedanceAssetGroupResult> {
    const result = await this.call<SeedanceAssetGroupResult>('UpdateAssetGroup', {
      Id: requireBytestreamAssetId(input.groupId),
      ...(input.name !== undefined ? { Name: input.name.slice(0, 64) } : {}),
      ...(input.description !== undefined ? { Description: input.description.slice(0, 300) } : {}),
    }, { signal: input.signal })
    if (result.Id !== undefined) result.Id = requireBytestreamAssetId(result.Id)
    return result
  }

  async deleteAssetGroup(input: { groupId: string; signal?: AbortSignal }): Promise<Record<string, unknown>> {
    return await this.call<Record<string, unknown>>('DeleteAssetGroup', {
      Id: requireBytestreamAssetId(input.groupId),
    }, { signal: input.signal })
  }

  async createAsset(input: {
    url?: string
    data?: string
    assetType: BytestreamAssetType
    name?: string
    groupId?: string
    signal?: AbortSignal
  }): Promise<SeedanceAssetResult> {
    const groupId = readString(input.groupId)
    const name = readString(input.name)
    const url = readString(input.url)
    const rawData = readString(input.data)
    const data = rawData.replace(/^data:[^;]+;base64,/i, '')
    if (!url && !data) {
      throw new Error('BYTESTREAM_ASSET_SOURCE_REQUIRED: CreateAsset requires url or data')
    }
    const result = await this.call<SeedanceAssetResult>('CreateAsset', {
      ...(url ? { URL: url } : { Data: data }),
      AssetType: input.assetType,
      ...(name ? { Name: name.slice(0, 64) } : {}),
      ...(groupId ? { GroupId: requireBytestreamAssetId(groupId) } : {}),
    }, { signal: input.signal })
    result.Id = requireBytestreamAssetId(result.Id)
    return result
  }

  async createImageAsset(input: Parameters<SeedanceAssetsApi['createImageAsset']>[0] & {
    signal?: AbortSignal
  }): Promise<SeedanceAssetResult> {
    return await this.createAsset({
      url: input.url,
      assetType: 'Image',
      name: input.name,
      groupId: input.groupId,
      signal: input.signal,
    })
  }

  async getAsset(input: Parameters<SeedanceAssetsApi['getAsset']>[0] & {
    signal?: AbortSignal
  }): Promise<SeedanceAssetResult> {
    const result = await this.call<SeedanceAssetResult>('GetAsset', {
      Id: requireBytestreamAssetId(input.assetId),
    }, { signal: input.signal })
    result.Id = requireBytestreamAssetId(result.Id)
    return result
  }

  async listAssets(input?: {
    groupIds?: string[]
    statuses?: Array<'Active' | 'Processing' | 'Failed'>
    name?: string
    page?: number
    pageNumber?: number
    pageSize?: number
    signal?: AbortSignal
  }): Promise<BytestreamAssetListResult> {
    const groupIds = (input?.groupIds || []).map(requireBytestreamAssetId)
    const name = readString(input?.name)
    const filter: Record<string, unknown> = {
      ...(groupIds.length ? { GroupIds: groupIds } : {}),
      ...(input?.statuses?.length ? { Statuses: input.statuses } : {}),
      ...(name ? { Name: name.slice(0, 64) } : {}),
    }
    const result = await this.call<BytestreamAssetListResult>('ListAssets', {
      ...(Object.keys(filter).length > 0 ? { Filter: filter } : {}),
      PageNumber: Math.max(1, Math.floor(input?.pageNumber ?? input?.page ?? 1)),
      PageSize: Math.max(1, Math.min(Math.floor(input?.pageSize ?? 20), 100)),
    }, { signal: input?.signal })
    for (const item of result.Items || []) {
      item.Id = requireBytestreamAssetId(item.Id)
    }
    return result
  }

  async updateAsset(input: { assetId: string; name?: string; signal?: AbortSignal }): Promise<SeedanceAssetResult> {
    const result = await this.call<SeedanceAssetResult>('UpdateAsset', {
      Id: requireBytestreamAssetId(input.assetId),
      ...(input.name !== undefined ? { Name: input.name.slice(0, 64) } : {}),
    }, { signal: input.signal })
    if (result.Id !== undefined) result.Id = requireBytestreamAssetId(result.Id)
    return result
  }

  async deleteAsset(input: { assetId: string; signal?: AbortSignal }): Promise<Record<string, unknown>> {
    return await this.call<Record<string, unknown>>('DeleteAsset', {
      Id: requireBytestreamAssetId(input.assetId),
    }, { signal: input.signal })
  }

  async createVisualValidateSession(input?: {
    callbackUrl?: string
    signal?: AbortSignal
  }): Promise<BytestreamVisualValidateSessionResult> {
    const callbackUrl = readString(input?.callbackUrl)
    return await this.call<BytestreamVisualValidateSessionResult>('CreateVisualValidateSession', {
      ...(callbackUrl ? { CallbackURL: callbackUrl } : {}),
    }, { signal: input?.signal })
  }

  async getVisualValidateResult(input: {
    bytedToken: string
    signal?: AbortSignal
  }): Promise<BytestreamVisualValidateResult> {
    const token = readString(input.bytedToken)
    if (!token) throw new Error('BYTESTREAM_VISUAL_VALIDATE_TOKEN_REQUIRED')
    return await this.call<BytestreamVisualValidateResult>('GetVisualValidateResult', {
      BytedToken: token,
    }, { signal: input?.signal })
  }

  async waitForActiveAsset(input: {
    assetId: string
    pollIntervalMs?: number
    timeoutMs?: number
    signal?: AbortSignal
  }): Promise<SeedanceAssetResult> {
    const pollIntervalMs = Math.max(1_000, input.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS)
    const timeoutMs = Math.max(pollIntervalMs, input.timeoutMs ?? DEFAULT_READY_TIMEOUT_MS)
    const startedAt = Date.now()
    while (true) {
      const asset = await this.getAsset({
        assetId: input.assetId,
        projectName: '',
        signal: input.signal,
      })
      const status = asset.Status || 'Processing'
      if (status === 'Active') return asset
      if (status === 'Failed') {
        throw new Error(`BYTESTREAM_ASSET_CREATE_FAILED: ${assetErrorDetail(asset) || '素材审核未通过'}`)
      }
      if (Date.now() - startedAt >= timeoutMs) {
        throw new Error('BYTESTREAM_ASSET_CREATE_TIMEOUT: 素材审核超时，请稍后重试')
      }
      await sleep(pollIntervalMs, input.signal)
    }
  }
}

type CachedImageAsset = {
  assetUri: string
  expiresAt: number
}

const autoGroupIdCache = new Map<string, string>()
const autoGroupInFlight = new Map<string, Promise<string | undefined>>()
const imageAssetCache = new Map<string, CachedImageAsset>()
const imageAssetInFlight = new Map<string, Promise<string>>()

function accountScopeHash(apiKey: string, baseUrl?: string): string {
  const endpoint = buildBytestreamUrl(baseUrl, BYTESTREAM_ASSETS_PATH)
  return createHash('sha256').update(JSON.stringify([endpoint, apiKey])).digest('hex')
}

export function canonicalBytestreamImageCacheKey(imageUrl: string): string {
  const trimmed = imageUrl.trim()
  try {
    const parsed = new URL(trimmed)
    const params = parsed.searchParams
    const isSignedStorageUrl = params.has('X-Tos-Signature')
      || params.has('X-Amz-Signature')
      || params.has('Signature')
      || params.has('OSSAccessKeyId')
      || params.has('X-Tos-Algorithm')
      || params.has('X-Amz-Algorithm')
    if (isSignedStorageUrl) {
      return `${parsed.origin}${parsed.pathname}`
    }
    return parsed.toString()
  } catch {
    return trimmed
  }
}

function setBoundedImageCache(key: string, assetUri: string) {
  if (imageAssetCache.size >= IMAGE_CACHE_MAX_ENTRIES) {
    const now = Date.now()
    for (const [k, entry] of imageAssetCache) {
      if (entry.expiresAt <= now) imageAssetCache.delete(k)
    }
    while (imageAssetCache.size >= IMAGE_CACHE_MAX_ENTRIES) {
      const oldest = imageAssetCache.keys().next().value
      if (!oldest) break
      imageAssetCache.delete(oldest)
    }
  }
  imageAssetCache.set(key, {
    assetUri,
    expiresAt: Date.now() + IMAGE_CACHE_TTL_MS,
  })
}

async function ensureDefaultAutoAssetGroup(
  client: BytestreamAssetsClient,
  scopeKey: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const cached = autoGroupIdCache.get(scopeKey)
  if (cached) return cached

  const pending = autoGroupInFlight.get(scopeKey)
  if (pending) return await pending

  const promise = (async (): Promise<string | undefined> => {
    try {
      const listed = await client.listAssetGroups({
        projectName: '',
        page: 1,
        pageSize: 50,
        signal,
      })
      const items = listed.Items || listed.AssetGroups || listed.Groups || []
      const matched = items.find((group) => group.Name === BYTESTREAM_AUTO_ASSET_GROUP_NAME)
      if (matched?.Id) {
        autoGroupIdCache.set(scopeKey, matched.Id)
        return matched.Id
      }
      const created = await client.createAssetGroup({
        name: BYTESTREAM_AUTO_ASSET_GROUP_NAME,
        description: 'Auto-managed Seedance image asset group for ByteStream video generation',
        groupType: 'AIGC',
        projectName: '',
        signal,
      })
      if (created.Id) {
        autoGroupIdCache.set(scopeKey, created.Id)
        return created.Id
      }
      return undefined
    } catch {
      // CreateAsset accepts omitting GroupId to fall back to the default group.
      return undefined
    } finally {
      autoGroupInFlight.delete(scopeKey)
    }
  })()

  autoGroupInFlight.set(scopeKey, promise)
  return await promise
}

function isMissingGroupError(error: unknown): boolean {
  const code = error instanceof BytestreamAssetApiError
    ? error.code
    : error instanceof BytestreamHttpError
      ? error.errorCode
      : undefined
  return code === 'NotFound.group_id' || code === 'NotFound.asset_id'
}

export async function resolveBytestreamImageToAssetUri(input: {
  apiKey: string
  baseUrl?: string
  imageUrl: string
  name?: string
  groupId?: string
  forceRefresh?: boolean
  signal?: AbortSignal
  pollIntervalMs?: number
  timeoutMs?: number
  retryBaseDelayMs?: number
}): Promise<{ assetUri: string; fromCache: boolean; cacheKey: string | null }> {
  const trimmed = input.imageUrl.trim()
  if (isBytestreamAssetUri(trimmed)) {
    return { assetUri: trimmed, fromCache: false, cacheKey: null }
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('BYTESTREAM_ASSET_PUBLIC_URL_REQUIRED: 素材过人脸需要公网可访问的图片地址')
  }

  const scopeKey = accountScopeHash(input.apiKey, input.baseUrl)
  const cacheKey = createHash('sha256')
    .update(JSON.stringify([scopeKey, canonicalBytestreamImageCacheKey(trimmed), readString(input.groupId)]))
    .digest('hex')

  if (!input.forceRefresh) {
    const cached = imageAssetCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      return { assetUri: cached.assetUri, fromCache: true, cacheKey }
    }
    if (cached) imageAssetCache.delete(cacheKey)
  } else {
    imageAssetCache.delete(cacheKey)
  }

  const existingInFlight = !input.forceRefresh ? imageAssetInFlight.get(cacheKey) : undefined
  if (existingInFlight) {
    const assetUri = await existingInFlight
    return { assetUri, fromCache: false, cacheKey }
  }

  const registrationPromise = (async (): Promise<string> => {
    const client = new BytestreamAssetsClient({
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      retryBaseDelayMs: input.retryBaseDelayMs,
    })
    const groupId = readString(input.groupId)
      || await ensureDefaultAutoAssetGroup(client, scopeKey, input.signal)

    const createPayload = {
      url: trimmed,
      assetType: 'Image' as const,
      name: readString(input.name) || `nori-img-${cacheKey.slice(0, 12)}`,
      ...(groupId ? { groupId } : {}),
      signal: input.signal,
    }
    let created: SeedanceAssetResult
    try {
      created = await client.createAsset(createPayload)
    } catch (error) {
      if (!(groupId && !readString(input.groupId) && isMissingGroupError(error))) {
        throw error
      }
      autoGroupIdCache.delete(scopeKey)
      const recreatedGroupId = await ensureDefaultAutoAssetGroup(client, scopeKey, input.signal)
      created = await client.createAsset({
        ...createPayload,
        ...(recreatedGroupId ? { groupId: recreatedGroupId } : { groupId: undefined }),
      })
    }

    if (created.Status === 'Failed') {
      throw new Error(`BYTESTREAM_ASSET_CREATE_FAILED: ${assetErrorDetail(created) || '素材审核未通过'}`)
    }
    const active = created.Status === 'Active'
      ? created
      : await client.waitForActiveAsset({
          assetId: created.Id,
          pollIntervalMs: input.pollIntervalMs,
          timeoutMs: input.timeoutMs,
          signal: input.signal,
        })
    const assetUri = `asset://${active.Id || created.Id}`
    setBoundedImageCache(cacheKey, assetUri)
    return assetUri
  })().finally(() => {
    imageAssetInFlight.delete(cacheKey)
  })

  imageAssetInFlight.set(cacheKey, registrationPromise)
  const assetUri = await registrationPromise
  return { assetUri, fromCache: false, cacheKey }
}

export function evictBytestreamImageAssetCache(cacheKeys: Array<string | null | undefined>): void {
  for (const key of cacheKeys) {
    if (key) imageAssetCache.delete(key)
  }
}

export function clearBytestreamAssetCachesForTests(): void {
  autoGroupIdCache.clear()
  autoGroupInFlight.clear()
  imageAssetCache.clear()
  imageAssetInFlight.clear()
}
