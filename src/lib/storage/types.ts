export type StorageType = 'minio' | 'local' | 'cos' | 'tos'

export interface UploadObjectParams {
  key: string
  body: Buffer
  contentType?: string
}

export interface UploadObjectResult {
  key: string
}

export interface DeleteObjectsResult {
  success: number
  failed: number
}

export interface SignedUrlParams {
  key: string
  expiresInSeconds: number
  responseContentType?: string
  responseContentDisposition?: string
  signingBucketSeconds?: number
  responseCacheControl?: string
}

export interface MultipartUploadPart {
  partNumber: number
  etag: string
}

export interface InitiateMultipartUploadParams {
  key: string
  contentType?: string
}

export interface SignedMultipartPartUrlParams {
  key: string
  uploadId: string
  partNumber: number
  expiresInSeconds: number
}

export interface SignedPutObjectUrlParams {
  key: string
  expiresInSeconds: number
}

export interface UploadMultipartPartParams {
  key: string
  uploadId: string
  partNumber: number
  body: Buffer
}

export interface CompleteMultipartUploadParams {
  key: string
  uploadId: string
  parts: MultipartUploadPart[]
}

export interface AbortMultipartUploadParams {
  key: string
  uploadId: string
}

export interface StorageProvider {
  readonly kind: StorageType
  uploadObject(params: UploadObjectParams): Promise<UploadObjectResult>
  deleteObject(key: string): Promise<void>
  deleteObjects(keys: string[]): Promise<DeleteObjectsResult>
  getSignedObjectUrl(params: SignedUrlParams): Promise<string>
  buildCdnPlaybackUrl?(key: string, expiresInSeconds: number, signingBucketSeconds?: number): string | null
  getObjectBuffer(key: string): Promise<Buffer>
  downloadObjectToFile?(key: string, destPath: string, signal?: AbortSignal): Promise<{ sizeBytes: number }>
  initiateMultipartUpload?(params: InitiateMultipartUploadParams): Promise<{ uploadId: string }>
  getSignedPutObjectUrl?(params: SignedPutObjectUrlParams): Promise<string>
  getSignedMultipartPartUrl?(params: SignedMultipartPartUrlParams): Promise<string>
  uploadMultipartPart?(params: UploadMultipartPartParams): Promise<{ etag: string }>
  completeMultipartUpload?(params: CompleteMultipartUploadParams): Promise<{ key: string }>
  abortMultipartUpload?(params: AbortMultipartUploadParams): Promise<void>
  objectExists?(key: string): Promise<boolean>
  extractStorageKey(input: string | null | undefined): string | null
  toFetchableUrl(inputUrl: string): string
  generateUniqueKey(params: { prefix: string; ext: string }): string
}

export interface StorageFactoryOptions {
  storageType?: string
}
