export type TopenrouterVideoProtocol = 'seedance' | 'wan3'

export type TopenrouterVideoModelId =
  | 'doubao-seedance-2-5-260628'
  | 'doubao-seedance-2-5-260628-exp'
  | 'wan3.0-video'
  | 'wan3.0-video-prime'

export interface TopenrouterGenerateRequestOptions {
  provider: string
  modelId: string
  modelKey: string
  [key: string]: unknown
}
