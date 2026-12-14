import { findBuiltinPricingCatalogEntry } from '@/lib/model-pricing/catalog'
import {
  assertOfficialModelRegistered,
  registerOfficialModel,
} from '@/lib/providers/official/model-registry'
import type {
  BytestreamModelModality,
  BytestreamOmniReferenceTaskType,
  BytestreamVideoModelId,
  BytestreamVideoProtocol,
} from './types'

export interface BytestreamModelDefinition {
  modelId: BytestreamVideoModelId
  name: string
  modality: BytestreamModelModality
  protocol: BytestreamVideoProtocol
  maxReferenceImages: number
  maxReferenceVideos: number
  maxReferenceAudios: number
  maxTotalReferences: number
  maxPromptLength?: number
  supportsFirstLastFrame: boolean
  allowsStandaloneLastFrame?: boolean
  supportsGenerateAudio: boolean
  supportedTaskModes?: readonly BytestreamOmniReferenceTaskType[]
  durationRange: readonly [number, number]
  resolutions: readonly string[]
  ratios: readonly string[]
}

const WAN3_RESOLUTIONS = ['480P', '720P', '1080P'] as const
const WAN3_RATIOS = ['adaptive', '16:9', '9:16', '4:3', '3:4', '1:1', '21:9'] as const
const HAPPYWAN_RATIOS = ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'] as const
const HAPPYWAN_TASK_MODES = ['auto', 'reference', 'edit', 'extend'] as const
const SEEDANCE_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive'] as const

const BYTESTREAM_CATALOG: readonly BytestreamModelDefinition[] = [
  {
    modelId: 'wan3.0-video',
    name: 'Wan 3.0 Video（ByteStream）',
    modality: 'video',
    protocol: 'wan3',
    maxReferenceImages: 10,
    maxReferenceVideos: 5,
    maxReferenceAudios: 5,
    maxTotalReferences: 20,
    supportsFirstLastFrame: true,
    supportsGenerateAudio: true,
    durationRange: [2, 30],
    resolutions: WAN3_RESOLUTIONS,
    ratios: WAN3_RATIOS,
  },
  {
    modelId: 'wan3.0-video-prime',
    name: 'Wan 3.0 Video Prime（ByteStream）',
    modality: 'video',
    protocol: 'wan3',
    maxReferenceImages: 10,
    maxReferenceVideos: 5,
    maxReferenceAudios: 5,
    maxTotalReferences: 20,
    supportsFirstLastFrame: true,
    supportsGenerateAudio: true,
    durationRange: [2, 30],
    resolutions: WAN3_RESOLUTIONS,
    ratios: WAN3_RATIOS,
  },
  {
    modelId: 'Happywan',
    name: 'HappyWan（ByteStream）',
    modality: 'video',
    protocol: 'happywan',
    maxReferenceImages: 50,
    maxReferenceVideos: 10,
    maxReferenceAudios: 10,
    maxTotalReferences: 70,
    maxPromptLength: 25_000,
    supportsFirstLastFrame: true,
    allowsStandaloneLastFrame: true,
    supportsGenerateAudio: true,
    supportedTaskModes: HAPPYWAN_TASK_MODES,
    durationRange: [2, 45],
    resolutions: WAN3_RESOLUTIONS,
    ratios: HAPPYWAN_RATIOS,
  },
  {
    modelId: 'Happywan-prime',
    name: 'HappyWan Prime（ByteStream）',
    modality: 'video',
    protocol: 'happywan',
    maxReferenceImages: 50,
    maxReferenceVideos: 10,
    maxReferenceAudios: 10,
    maxTotalReferences: 70,
    maxPromptLength: 25_000,
    supportsFirstLastFrame: true,
    allowsStandaloneLastFrame: true,
    supportsGenerateAudio: true,
    supportedTaskModes: HAPPYWAN_TASK_MODES,
    durationRange: [2, 45],
    resolutions: WAN3_RESOLUTIONS,
    ratios: HAPPYWAN_RATIOS,
  },
  {
    modelId: 'doubao-seedance-2-0',
    name: 'Seedance 2.0（ByteStream）',
    modality: 'video',
    protocol: 'seedance',
    maxReferenceImages: 9,
    maxReferenceVideos: 3,
    maxReferenceAudios: 3,
    maxTotalReferences: 12,
    supportsFirstLastFrame: true,
    supportsGenerateAudio: true,
    durationRange: [4, 15],
    resolutions: ['480p', '720p', '1080p', '4k'],
    ratios: SEEDANCE_RATIOS,
  },
  {
    modelId: 'doubao-seedance-2-0-fast',
    name: 'Seedance 2.0 Fast（ByteStream）',
    modality: 'video',
    protocol: 'seedance',
    maxReferenceImages: 9,
    maxReferenceVideos: 0,
    maxReferenceAudios: 3,
    maxTotalReferences: 12,
    supportsFirstLastFrame: true,
    supportsGenerateAudio: true,
    durationRange: [4, 15],
    resolutions: ['480p', '720p'],
    ratios: SEEDANCE_RATIOS,
  },
  {
    modelId: 'doubao-seedance-2-0-mini',
    name: 'Seedance 2.0 Mini（ByteStream）',
    modality: 'video',
    protocol: 'seedance',
    maxReferenceImages: 9,
    maxReferenceVideos: 0,
    maxReferenceAudios: 3,
    maxTotalReferences: 12,
    supportsFirstLastFrame: true,
    supportsGenerateAudio: true,
    durationRange: [4, 15],
    resolutions: ['480p', '720p'],
    ratios: SEEDANCE_RATIOS,
  },
  {
    modelId: 'doubao-seedance-2-5',
    name: 'Seedance 2.5（ByteStream）',
    modality: 'video',
    protocol: 'seedance',
    maxReferenceImages: 30,
    maxReferenceVideos: 10,
    maxReferenceAudios: 10,
    maxTotalReferences: 50,
    supportsFirstLastFrame: true,
    supportsGenerateAudio: true,
    durationRange: [4, 30],
    resolutions: ['480p', '720p', '1080p'],
    ratios: SEEDANCE_RATIOS,
  },
  {
    modelId: 'doubao-seedance-2-5-flash',
    name: 'Seedance 2.5 Flash（ByteStream）',
    modality: 'video',
    protocol: 'seedance',
    maxReferenceImages: 30,
    maxReferenceVideos: 10,
    maxReferenceAudios: 10,
    maxTotalReferences: 50,
    supportsFirstLastFrame: true,
    supportsGenerateAudio: true,
    durationRange: [4, 30],
    resolutions: ['480p', '720p'],
    ratios: SEEDANCE_RATIOS,
  },
]

export function ensureBytestreamCatalogRegistered(): void {
  for (const model of BYTESTREAM_CATALOG) {
    registerOfficialModel({
      provider: 'bytestream',
      modality: model.modality,
      modelId: model.modelId,
    })
  }
}

export function isBytestreamWanFamilyModelId(modelId: string): boolean {
  const normalized = modelId.trim()
  return BYTESTREAM_CATALOG.some(
    (item) => item.modelId === normalized && (item.protocol === 'wan3' || item.protocol === 'happywan'),
  )
}

export function listBytestreamCatalogModels(modality?: BytestreamModelModality): BytestreamModelDefinition[] {
  ensureBytestreamCatalogRegistered()
  return BYTESTREAM_CATALOG
    .filter((model) => !modality || model.modality === modality)
    .map((model) => ({ ...model }))
}

export function listBytestreamSelectableModels(modality?: BytestreamModelModality): BytestreamModelDefinition[] {
  return listBytestreamCatalogModels(modality).filter((model) => (
    Boolean(findBuiltinPricingCatalogEntry(model.modality, 'bytestream', model.modelId))
  ))
}

export function getBytestreamModelDefinition(
  modelId: string,
  expectedModality?: BytestreamModelModality,
): BytestreamModelDefinition {
  ensureBytestreamCatalogRegistered()
  const normalizedModelId = modelId.trim()
  const model = BYTESTREAM_CATALOG.find((item) => item.modelId === normalizedModelId)
  if (!model || (expectedModality && model.modality !== expectedModality)) {
    throw new Error(`MODEL_NOT_REGISTERED: bytestream/${expectedModality || 'video'}/${normalizedModelId}`)
  }
  assertOfficialModelRegistered({
    provider: 'bytestream',
    modality: model.modality,
    modelId: model.modelId,
  })
  return { ...model }
}
