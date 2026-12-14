export type BopbopModelModality = 'image' | 'video'

export type BopbopImageModelId = 'gpt-image-2.5' | 'gpt-image-2.5-sunburst'

export type BopbopVideoModelId =
  | 'seedance2.0'
  | 'seedance2.0-fast'
  | 'seedance2.0-mini'
  | 'seedance2.5'
  | 'seedance2.5-flash'
  | 'happywan'
  | 'happywan-nv'
  | 'happywan-fixed-nv'

export type BopbopModelId = BopbopImageModelId | BopbopVideoModelId

export type BopbopVideoTaskMode = 'edit'

export interface BopbopModelDefinition {
  modelId: BopbopModelId
  name: string
  modality: BopbopModelModality
  resolutions: readonly string[]
  aspectRatios: readonly string[]
  durationRange?: readonly [number, number]
  maxReferenceImages?: number
  maxReferenceVideos?: number
  maxReferenceAudios?: number
  maxTotalReferences?: number
  maxPromptLength?: number
  maxOutputCount: number
  supportsAutoAspectRatio?: boolean
  supportsAutoDuration: false
  supportsFirstFrame: false
  supportsFirstLastFrame: false
  supportsGenerateAudio: false
  supportsInpaint: false
  supportedTaskModes?: readonly BopbopVideoTaskMode[]
  editResolutions?: readonly string[]
  videoReferenceForbiddenResolutions?: readonly string[]
}

export interface BopbopGenerateRequestOptions {
  provider: string
  modelId: string
  modelKey?: string
  [key: string]: unknown
}
