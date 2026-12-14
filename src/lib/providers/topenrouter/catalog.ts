import { findBuiltinPricingCatalogEntry } from '@/lib/model-pricing/catalog'
import {
  assertOfficialModelRegistered,
  registerOfficialModel,
} from '@/lib/providers/official/model-registry'
import type { TopenrouterVideoModelId, TopenrouterVideoProtocol } from './types'

export interface TopenrouterModelDefinition {
  modelId: TopenrouterVideoModelId
  name: string
  modality: 'video'
  protocol: TopenrouterVideoProtocol
  maxReferenceImages: number
  maxReferenceVideos: number
  maxReferenceAudios: number
  supportsFirstLastFrame: boolean
  supportsGenerateAudio: boolean
  durationRange: readonly [number, number]
  resolutions: readonly string[]
  ratios: readonly string[]
}

const SEEDANCE_RATIOS = ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9', 'adaptive'] as const
const WAN3_RATIOS = ['16:9', '4:3', '1:1', '3:4', '9:16', 'adaptive'] as const
const WAN3_RESOLUTIONS = ['480P', '720P', '1080P'] as const

const TOPENROUTER_CATALOG: readonly TopenrouterModelDefinition[] = [
  {
    modelId: 'doubao-seedance-2-5-260628',
    name: 'Seedance 2.5（TopenRouter）',
    modality: 'video',
    protocol: 'seedance',
    maxReferenceImages: 30,
    maxReferenceVideos: 10,
    maxReferenceAudios: 10,
    supportsFirstLastFrame: true,
    supportsGenerateAudio: true,
    durationRange: [4, 30],
    resolutions: ['480p', '720p', '1080p'],
    ratios: SEEDANCE_RATIOS,
  },
  {
    modelId: 'doubao-seedance-2-5-260628-exp',
    name: 'Seedance 2.5 Exp（TopenRouter）',
    modality: 'video',
    protocol: 'seedance',
    maxReferenceImages: 30,
    maxReferenceVideos: 10,
    maxReferenceAudios: 10,
    supportsFirstLastFrame: true,
    supportsGenerateAudio: true,
    durationRange: [4, 30],
    resolutions: ['480p', '720p', '1080p'],
    ratios: SEEDANCE_RATIOS,
  },
  {
    modelId: 'wan3.0-video',
    name: 'Wan 3.0 Video（TopenRouter）',
    modality: 'video',
    protocol: 'wan3',
    maxReferenceImages: 10,
    maxReferenceVideos: 5,
    maxReferenceAudios: 5,
    supportsFirstLastFrame: true,
    supportsGenerateAudio: true,
    durationRange: [2, 30],
    resolutions: WAN3_RESOLUTIONS,
    ratios: WAN3_RATIOS,
  },
  {
    modelId: 'wan3.0-video-prime',
    name: 'Wan 3.0 Video Prime（TopenRouter）',
    modality: 'video',
    protocol: 'wan3',
    maxReferenceImages: 10,
    maxReferenceVideos: 5,
    maxReferenceAudios: 5,
    supportsFirstLastFrame: true,
    supportsGenerateAudio: true,
    durationRange: [2, 30],
    resolutions: WAN3_RESOLUTIONS,
    ratios: WAN3_RATIOS,
  },
]

function ensureTopenrouterCatalogRegistered(): void {
  for (const model of TOPENROUTER_CATALOG) {
    registerOfficialModel({ provider: 'topenrouter', modality: 'video', modelId: model.modelId })
  }
}

export function isTopenrouterWanModelId(modelId: string): boolean {
  const normalized = modelId.trim()
  return TOPENROUTER_CATALOG.some((item) => item.modelId === normalized && item.protocol === 'wan3')
}

export function listTopenrouterCatalogModels(): TopenrouterModelDefinition[] {
  ensureTopenrouterCatalogRegistered()
  return [...TOPENROUTER_CATALOG]
}

export function listTopenrouterSelectableModels(): TopenrouterModelDefinition[] {
  return listTopenrouterCatalogModels().filter((model) => (
    Boolean(findBuiltinPricingCatalogEntry('video', 'topenrouter', model.modelId))
  ))
}

export function getTopenrouterModelDefinition(modelId: string): TopenrouterModelDefinition {
  ensureTopenrouterCatalogRegistered()
  const normalized = modelId.trim()
  const model = TOPENROUTER_CATALOG.find((item) => item.modelId === normalized)
  if (!model) throw new Error(`TOPENROUTER_MODEL_UNSUPPORTED: ${normalized}`)
  assertOfficialModelRegistered({ provider: 'topenrouter', modality: 'video', modelId: model.modelId })
  return model
}
