import { getProviderConfig } from '@/lib/api-config'
import { sanitizePublicError } from '@/lib/errors/sanitize-public-error'
import type { GenerateResult } from '@/lib/generators/base'
import { normalizeReferenceImagesForGeneration } from '@/lib/media/outbound-image'
import { getBopbopModelDefinition } from './catalog'
import {
  asRecord,
  readInteger,
  readString,
  requestBopbop,
  requestBopbopForm,
} from './client'
import type { BopbopGenerateRequestOptions, BopbopModelDefinition } from './types'

export interface BopbopImageGenerateParams {
  userId: string
  prompt: string
  referenceImages?: string[]
  maskImage?: string
  editMode?: 'inpaint'
  options: BopbopGenerateRequestOptions
}

export interface BopbopImagePayloadFields {
  model: string
  prompt: string
  n: number
  resolution?: string
  aspect_ratio?: string
  size?: string
  response_format: 'url' | 'b64_json'
}

const BOPBOP_IMAGE_MAX_BODY_BYTES = 50 * 1024 * 1024
const BOPBOP_IMAGE_SOURCE_TIMEOUT_MS = 60_000
const BOPBOP_IMAGE_SOURCE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp'])
const BOPBOP_RESPONSE_FORMATS = new Set<'url' | 'b64_json'>(['url', 'b64_json'])

function extensionForMimeType(mimeType: string): string {
  const normalized = mimeType.split(';')[0]?.trim().toLowerCase()
  if (normalized === 'image/jpeg' || normalized === 'image/jpg') return 'jpg'
  if (normalized === 'image/webp') return 'webp'
  return 'png'
}

function resolveImageResolution(model: BopbopModelDefinition, rawResolution: string): string | undefined {
  const normalized = rawResolution.trim()
  if (!normalized) return undefined
  const candidate = normalized.toUpperCase()
  if (!model.resolutions.includes(candidate)) {
    throw new Error(`BOPBOP_IMAGE_RESOLUTION_UNSUPPORTED: ${normalized}`)
  }
  return candidate
}

function resolveImageAspectRatio(model: BopbopModelDefinition, rawRatio: string): string | undefined {
  const normalized = rawRatio.trim()
  if (!normalized) return undefined
  if (!model.aspectRatios.includes(normalized)) {
    throw new Error(`BOPBOP_IMAGE_RATIO_UNSUPPORTED: ${normalized}`)
  }
  return normalized
}

function resolveImageSize(rawSize: string): string | undefined {
  const normalized = rawSize.trim().toLowerCase()
  if (!normalized) return undefined
  const match = /^(\d+)x(\d+)$/.exec(normalized)
  if (!match) {
    throw new Error(`BOPBOP_IMAGE_SIZE_INVALID: ${rawSize}`)
  }
  const width = Number.parseInt(match[1], 10)
  const height = Number.parseInt(match[2], 10)
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`BOPBOP_IMAGE_SIZE_INVALID: ${rawSize}`)
  }
  return `${width}x${height}`
}

export function buildBopbopImageFields(input: {
  model: BopbopModelDefinition
  prompt: string
  options?: Record<string, unknown>
  editMode?: 'inpaint'
  maskImage?: string
}): BopbopImagePayloadFields {
  const options = input.options || {}
  if (
    input.editMode === 'inpaint'
    || readString(options.editMode).toLowerCase() === 'inpaint'
    || readString(input.maskImage)
    || readString(options.maskImage)
  ) {
    throw new Error('BOPBOP_IMAGE_INPAINT_UNSUPPORTED: bopbop GPT Image does not accept masks')
  }

  const prompt = readString(input.prompt) || readString(options.prompt)
  if (!prompt) {
    throw new Error('BOPBOP_IMAGE_PROMPT_REQUIRED')
  }

  const rawN = options.n
  const n = rawN === undefined || rawN === null || rawN === '' ? 1 : readInteger(rawN)
  if (n === undefined || n !== input.model.maxOutputCount) {
    throw new Error(`BOPBOP_IMAGE_N_INVALID: n must be ${input.model.maxOutputCount}`)
  }

  const resolution = resolveImageResolution(input.model, readString(options.resolution))
  const aspectRatio = resolveImageAspectRatio(
    input.model,
    readString(options.aspectRatio) || readString(options.aspect_ratio) || readString(options.ratio),
  )
  const size = resolveImageSize(readString(options.size))

  const responseFormatInput = (
    readString(options.responseFormat)
    || readString(options.response_format)
    || 'url'
  ).toLowerCase() as 'url' | 'b64_json'
  if (!BOPBOP_RESPONSE_FORMATS.has(responseFormatInput)) {
    throw new Error(`BOPBOP_IMAGE_RESPONSE_FORMAT_UNSUPPORTED: ${responseFormatInput}`)
  }

  return {
    model: input.model.modelId,
    prompt,
    n,
    ...(resolution ? { resolution } : {}),
    ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
    ...(size ? { size } : {}),
    response_format: responseFormatInput,
  }
}

async function readBoundedSourceBuffer(response: Response, remainingBudget: number): Promise<Buffer> {
  const declaredSize = Number(response.headers.get('content-length') || 0)
  if (Number.isFinite(declaredSize) && declaredSize > remainingBudget) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error('BOPBOP_IMAGE_SOURCE_TOO_LARGE: request exceeds 50MiB limit')
  }
  if (!response.body) {
    throw new Error('BOPBOP_IMAGE_SOURCE_EMPTY')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > remainingBudget) {
        await reader.cancel().catch(() => undefined)
        throw new Error('BOPBOP_IMAGE_SOURCE_TOO_LARGE: request exceeds 50MiB limit')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, size)
}

function decodeImageDataUrl(source: string, remainingBudget: number): { blob: Blob; extension: string; byteLength: number } {
  const marker = ';base64,'
  const markerIdx = source.indexOf(marker)
  if (markerIdx === -1) {
    throw new Error('BOPBOP_IMAGE_SOURCE_TYPE_UNSUPPORTED: invalid data URL')
  }
  const mimeType = source.slice(5, markerIdx).split(';')[0]?.trim().toLowerCase() || ''
  if (!BOPBOP_IMAGE_SOURCE_MIME_TYPES.has(mimeType)) {
    throw new Error(`BOPBOP_IMAGE_SOURCE_TYPE_UNSUPPORTED: ${mimeType || 'unknown'}`)
  }
  const buffer = Buffer.from(source.slice(markerIdx + marker.length), 'base64')
  if (buffer.length === 0) throw new Error('BOPBOP_IMAGE_SOURCE_EMPTY')
  if (buffer.length > remainingBudget) {
    throw new Error('BOPBOP_IMAGE_SOURCE_TOO_LARGE: request exceeds 50MiB limit')
  }
  return {
    blob: new Blob([new Uint8Array(buffer)], { type: mimeType }),
    extension: extensionForMimeType(mimeType),
    byteLength: buffer.length,
  }
}

async function fetchImageSourceBlob(
  source: string,
  remainingBudget: number,
  timeoutMs: number,
): Promise<{ blob: Blob; extension: string; byteLength: number }> {
  if (source.startsWith('data:')) {
    return decodeImageDataUrl(source, remainingBudget)
  }
  let response: Response
  try {
    response = await fetch(source, { signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new Error('BOPBOP_IMAGE_SOURCE_TIMEOUT')
    }
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`BOPBOP_IMAGE_SOURCE_FETCH_FAILED: ${sanitizePublicError(message)}`)
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`BOPBOP_IMAGE_SOURCE_FETCH_FAILED: HTTP ${response.status}`)
  }
  const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() || 'image/png'
  if (!BOPBOP_IMAGE_SOURCE_MIME_TYPES.has(contentType)) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`BOPBOP_IMAGE_SOURCE_TYPE_UNSUPPORTED: ${contentType}`)
  }
  const buffer = await readBoundedSourceBuffer(response, remainingBudget)
  if (buffer.length === 0) throw new Error('BOPBOP_IMAGE_SOURCE_EMPTY')
  return {
    blob: new Blob([new Uint8Array(buffer)], { type: contentType }),
    extension: extensionForMimeType(contentType),
    byteLength: buffer.length,
  }
}

function parseBopbopImageResult(payload: unknown): Omit<GenerateResult, 'success'> {
  const record = asRecord(payload)
  const data = record?.data
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error('BOPBOP_IMAGE_RESULT_EMPTY')
  }

  const allUrls: string[] = []
  const base64Values: string[] = []
  for (const item of data) {
    const entry = asRecord(item)
    if (!entry) continue
    const url = readString(entry.url)
    if (url) allUrls.push(url)
    const b64 = readString(entry.b64_json)
    if (b64) {
      base64Values.push(b64)
      if (!url) {
        const mimeType = readString(entry.mime_type) || 'image/png'
        allUrls.push(`data:${mimeType};base64,${b64}`)
      }
    }
  }

  if (allUrls.length === 0) {
    throw new Error('BOPBOP_IMAGE_RESULT_EMPTY')
  }

  const requestId = readString(record?.id) || readString(record?.request_id)
  return {
    ...(requestId ? { requestId } : {}),
    imageUrl: allUrls[0],
    ...(allUrls.length > 1 ? { imageUrls: allUrls } : {}),
    ...(base64Values.length > 0 ? { imageBase64: base64Values[0] } : {}),
  }
}

function assertNoArkAssetUris(values: readonly string[]): void {
  if (values.some((item) => /^asset:/i.test(item.trim()))) {
    throw new Error('BOPBOP_ASSET_URI_UNSUPPORTED: Ark asset:// URIs are not supported by bopbop')
  }
}

export async function generateBopbopImage(params: BopbopImageGenerateParams): Promise<GenerateResult> {
  const model = getBopbopModelDefinition(params.options.modelId, 'image')
  const fields = buildBopbopImageFields({
    model,
    prompt: params.prompt,
    options: params.options,
    editMode: params.editMode,
    maskImage: params.maskImage,
  })

  const rawReferences = (params.referenceImages || []).map((item) => item.trim()).filter(Boolean)
  assertNoArkAssetUris(rawReferences)

  const referenceImages = await normalizeReferenceImagesForGeneration(rawReferences, {
    context: { provider: params.options.provider, modelId: model.modelId },
    onIssue: (issue) => {
      throw new Error(`BOPBOP_IMAGE_REFERENCE_INVALID[${issue.index + 1}]: ${issue.message}`)
    },
  })
  if (model.maxReferenceImages !== undefined && referenceImages.length > model.maxReferenceImages) {
    throw new Error(`BOPBOP_IMAGE_REFERENCE_LIMIT: max ${model.maxReferenceImages} images`)
  }

  const config = await getProviderConfig(params.userId, params.options.provider)
  const timeoutMs = readInteger(params.options.timeoutMs) || BOPBOP_IMAGE_SOURCE_TIMEOUT_MS

  if (referenceImages.length === 0) {
    const payload = await requestBopbop({
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      path: '/v1/images/generations',
      method: 'POST',
      body: { ...fields },
      timeoutMs,
    })
    return { success: true, ...parseBopbopImageResult(payload) }
  }

  const form = new FormData()
  form.append('model', fields.model)
  form.append('prompt', fields.prompt)
  form.append('n', String(fields.n))
  form.append('response_format', fields.response_format)
  if (fields.resolution) form.append('resolution', fields.resolution)
  if (fields.aspect_ratio) form.append('aspect_ratio', fields.aspect_ratio)
  if (fields.size) form.append('size', fields.size)

  const imageFieldName = referenceImages.length === 1 ? 'image' : 'image[]'
  let remainingBudget = BOPBOP_IMAGE_MAX_BODY_BYTES
  for (let index = 0; index < referenceImages.length; index += 1) {
    const source = await fetchImageSourceBlob(referenceImages[index], remainingBudget, timeoutMs)
    remainingBudget -= source.byteLength
    form.append(imageFieldName, source.blob, `image-${index}.${source.extension}`)
  }

  const payload = await requestBopbopForm({
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    path: '/v1/images/edits',
    form,
    timeoutMs,
  })

  return { success: true, ...parseBopbopImageResult(payload) }
}
