import { findBuiltinPricingCatalogEntry } from '@/lib/model-pricing/catalog'
import {
  assertOfficialModelRegistered,
  registerOfficialModel,
} from '@/lib/providers/official/model-registry'
import type { BopbopModelDefinition, BopbopModelModality } from './types'

const SEEDANCE_20_ASPECT_RATIOS = ['16:9', '9:16', '4:3', '3:4', '1:1', '21:9', 'Auto'] as const
const SEEDANCE_25_ASPECT_RATIOS = ['16:9', '9:16', '4:3', '3:4', '1:1', '21:9'] as const
const HAPPYWAN_RESOLUTIONS = ['480p', '720p', '1080p'] as const
const HAPPYWAN_ASPECT_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'] as const
const GPT_IMAGE_ASPECT_RATIOS = ['1:1', '3:2', '2:3', '16:9', '9:16', '4:3', '3:4'] as const

function createHappywanModel(input: {
  modelId: 'happywan' | 'happywan-nv' | 'happywan-fixed-nv'
  name: string
  maxReferenceVideos: number
}): BopbopModelDefinition {
  const maxReferenceImages = 50
  const maxReferenceAudios = 10
  return {
    modelId: input.modelId,
    name: input.name,
    modality: 'video',
    resolutions: HAPPYWAN_RESOLUTIONS,
    aspectRatios: HAPPYWAN_ASPECT_RATIOS,
    durationRange: [4, 45],
    maxReferenceImages,
    maxReferenceVideos: input.maxReferenceVideos,
    maxReferenceAudios,
    maxTotalReferences: maxReferenceImages + input.maxReferenceVideos + maxReferenceAudios,
    maxPromptLength: 10_000,
    maxOutputCount: 1,
    supportsAutoAspectRatio: false,
    supportsAutoDuration: false,
    supportsFirstFrame: false,
    supportsFirstLastFrame: false,
    supportsGenerateAudio: false,
    supportsInpaint: false,
    supportedTaskModes: [],
  }
}

const BOPBOP_CATALOG: readonly BopbopModelDefinition[] = [
  {
    modelId: 'seedance2.0',
    name: 'Seedance 2.0（BopBop）',
    modality: 'video',
    resolutions: ['480p', '720p', '1080p', '4k'],
    aspectRatios: SEEDANCE_20_ASPECT_RATIOS,
    durationRange: [4, 15],
    maxReferenceImages: 9,
    maxReferenceVideos: 3,
    maxReferenceAudios: 3,
    maxTotalReferences: 12,
    maxPromptLength: 10_000,
    maxOutputCount: 1,
    supportsAutoAspectRatio: true,
    supportsAutoDuration: false,
    supportsFirstFrame: false,
    supportsFirstLastFrame: false,
    supportsGenerateAudio: false,
    supportsInpaint: false,
    supportedTaskModes: [],
    videoReferenceForbiddenResolutions: ['1080p', '4k'],
  },
  {
    modelId: 'seedance2.0-fast',
    name: 'Seedance 2.0 Fast（BopBop）',
    modality: 'video',
    resolutions: ['480p', '720p'],
    aspectRatios: SEEDANCE_20_ASPECT_RATIOS,
    durationRange: [4, 15],
    maxReferenceImages: 9,
    maxReferenceVideos: 3,
    maxReferenceAudios: 3,
    maxTotalReferences: 12,
    maxPromptLength: 10_000,
    maxOutputCount: 1,
    supportsAutoAspectRatio: true,
    supportsAutoDuration: false,
    supportsFirstFrame: false,
    supportsFirstLastFrame: false,
    supportsGenerateAudio: false,
    supportsInpaint: false,
    supportedTaskModes: [],
  },
  {
    modelId: 'seedance2.0-mini',
    name: 'Seedance 2.0 Mini（BopBop）',
    modality: 'video',
    resolutions: ['480p', '720p'],
    aspectRatios: SEEDANCE_20_ASPECT_RATIOS,
    durationRange: [4, 15],
    maxReferenceImages: 9,
    maxReferenceVideos: 3,
    maxReferenceAudios: 3,
    maxTotalReferences: 12,
    maxPromptLength: 10_000,
    maxOutputCount: 1,
    supportsAutoAspectRatio: true,
    supportsAutoDuration: false,
    supportsFirstFrame: false,
    supportsFirstLastFrame: false,
    supportsGenerateAudio: false,
    supportsInpaint: false,
    supportedTaskModes: [],
  },
  {
    modelId: 'seedance2.5',
    name: 'Seedance 2.5（BopBop）',
    modality: 'video',
    resolutions: ['480p', '720p', '1080p', '4k'],
    aspectRatios: SEEDANCE_25_ASPECT_RATIOS,
    durationRange: [4, 30],
    maxReferenceImages: 30,
    maxReferenceVideos: 10,
    maxReferenceAudios: 10,
    maxTotalReferences: 50,
    maxPromptLength: 10_000,
    maxOutputCount: 1,
    supportsAutoAspectRatio: false,
    supportsAutoDuration: false,
    supportsFirstFrame: false,
    supportsFirstLastFrame: false,
    supportsGenerateAudio: false,
    supportsInpaint: false,
    supportedTaskModes: ['edit'],
    editResolutions: ['480p', '720p'],
    videoReferenceForbiddenResolutions: ['1080p', '4k'],
  },
  {
    modelId: 'seedance2.5-flash',
    name: 'Seedance 2.5 Flash（BopBop）',
    modality: 'video',
    resolutions: ['480p', '720p'],
    aspectRatios: SEEDANCE_25_ASPECT_RATIOS,
    durationRange: [4, 30],
    maxReferenceImages: 30,
    maxReferenceVideos: 10,
    maxReferenceAudios: 10,
    maxTotalReferences: 50,
    maxPromptLength: 10_000,
    maxOutputCount: 1,
    supportsAutoAspectRatio: false,
    supportsAutoDuration: false,
    supportsFirstFrame: false,
    supportsFirstLastFrame: false,
    supportsGenerateAudio: false,
    supportsInpaint: false,
    supportedTaskModes: [],
  },
  createHappywanModel({
    modelId: 'happywan',
    name: 'HappyWan 全能（BopBop）',
    maxReferenceVideos: 10,
  }),
  createHappywanModel({
    modelId: 'happywan-nv',
    name: 'HappyWan 仅文生（BopBop）',
    maxReferenceVideos: 0,
  }),
  createHappywanModel({
    modelId: 'happywan-fixed-nv',
    name: 'HappyWan 仅文生按条（BopBop）',
    maxReferenceVideos: 0,
  }),
  {
    modelId: 'gpt-image-2.5',
    name: 'GPT Image 2.5（BopBop）',
    modality: 'image',
    resolutions: ['1K'],
    aspectRatios: GPT_IMAGE_ASPECT_RATIOS,
    maxOutputCount: 1,
    supportsAutoDuration: false,
    supportsFirstFrame: false,
    supportsFirstLastFrame: false,
    supportsGenerateAudio: false,
    supportsInpaint: false,
  },
  {
    modelId: 'gpt-image-2.5-sunburst',
    name: 'GPT Image 2.5 Sunburst（BopBop）',
    modality: 'image',
    resolutions: ['1K', '2K', '4K'],
    aspectRatios: GPT_IMAGE_ASPECT_RATIOS,
    maxReferenceImages: 10,
    maxOutputCount: 1,
    supportsAutoDuration: false,
    supportsFirstFrame: false,
    supportsFirstLastFrame: false,
    supportsGenerateAudio: false,
    supportsInpaint: false,
  },
]

let initialized = false

export function ensureBopbopCatalogRegistered(): void {
  if (initialized) return
  initialized = true
  for (const model of BOPBOP_CATALOG) {
    registerOfficialModel({
      provider: 'bopbop',
      modality: model.modality,
      modelId: model.modelId,
    })
  }
}

export function listBopbopCatalogModels(modality?: BopbopModelModality): BopbopModelDefinition[] {
  ensureBopbopCatalogRegistered()
  return BOPBOP_CATALOG
    .filter((model) => !modality || model.modality === modality)
    .map((model) => ({ ...model }))
}

export function listBopbopSelectableModels(modality?: BopbopModelModality): BopbopModelDefinition[] {
  return listBopbopCatalogModels(modality).filter((model) => (
    Boolean(findBuiltinPricingCatalogEntry(model.modality, 'bopbop', model.modelId))
  ))
}

export function getBopbopModelDefinition(
  modelId: string,
  expectedModality?: BopbopModelModality,
): BopbopModelDefinition {
  ensureBopbopCatalogRegistered()
  const normalizedModelId = modelId.trim()
  const model = BOPBOP_CATALOG.find((item) => item.modelId === normalizedModelId)
  if (!model || (expectedModality && model.modality !== expectedModality)) {
    throw new Error(`MODEL_NOT_REGISTERED: bopbop/${expectedModality || 'unknown'}/${normalizedModelId}`)
  }
  assertOfficialModelRegistered({
    provider: 'bopbop',
    modality: model.modality,
    modelId: model.modelId,
  })
  return { ...model }
}
