export type BytestreamModelModality = 'video'

export type BytestreamVideoProtocol = 'seedance' | 'wan3' | 'happywan'

export type BytestreamVideoModelId =
  | 'wan3.0-video'
  | 'wan3.0-video-prime'
  | 'Happywan'
  | 'Happywan-prime'
  | 'doubao-seedance-2-0'
  | 'doubao-seedance-2-0-fast'
  | 'doubao-seedance-2-0-mini'
  | 'doubao-seedance-2-5'
  | 'doubao-seedance-2-5-flash'

export type BytestreamOmniReferenceTaskType = 'auto' | 'reference' | 'edit' | 'extend'

export interface BytestreamGenerateRequestOptions {
  provider: string
  modelId: string
  modelKey?: string
  [key: string]: unknown
}
