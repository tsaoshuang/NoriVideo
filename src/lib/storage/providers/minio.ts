import type { DeleteObjectsResult, SignedUrlParams, StorageProvider, UploadObjectParams, UploadObjectResult } from '@/lib/storage/types'
import { normalizeKey, requireEnv, streamToBuffer, toFetchableUrl } from '@/lib/storage/utils'

const DEFAULT_MINIO_REGION = 'us-east-1'

type S3ClientLike = {
  send(command: unknown): Promise<unknown>
}

type S3SdkModule = {
  S3Client: new (config: Record<string, unknown>) => S3ClientLike
  PutObjectCommand: new (input: Record<string, unknown>) => unknown
  DeleteObjectCommand: new (input: Record<string, unknown>) => unknown
  DeleteObjectsCommand: new (input: Record<string, unknown>) => unknown
  GetObjectCommand: new (input: Record<string, unknown>) => unknown
}

type PresignerModule = {
  getSignedUrl: (client: S3ClientLike, command: unknown, options: { expiresIn: number }) => Promise<string>
}

export class MinioStorageProvider implements StorageProvider {
  readonly kind = 'minio' as const

  private readonly bucket: string
  private readonly endpoint: string
  private readonly publicEndpoint: string | null
  private readonly region: string
  private readonly forcePathStyle: boolean
  private readonly accessKeyId: string
  private readonly secretAccessKey: string
  private clientPromise: Promise<S3ClientLike> | null = null
  private signingClientPromise: Promise<S3ClientLike> | null = null

  constructor() {
    this.endpoint = requireEnv('MINIO_ENDPOINT')
    this.publicEndpoint = process.env.MINIO_PUBLIC_ENDPOINT || null
    this.accessKeyId = requireEnv('MINIO_ACCESS_KEY')
    this.secretAccessKey = requireEnv('MINIO_SECRET_KEY')
    this.bucket = requireEnv('MINIO_BUCKET')
    this.region = process.env.MINIO_REGION || DEFAULT_MINIO_REGION
    this.forcePathStyle = process.env.MINIO_FORCE_PATH_STYLE !== 'false'
  }

  private async loadSdk(): Promise<S3SdkModule> {
    return await import('@aws-sdk/client-s3') as unknown as S3SdkModule
  }

  private async loadPresigner(): Promise<PresignerModule> {
    return await import('@aws-sdk/s3-request-presigner') as unknown as PresignerModule
  }

  private async getClient(): Promise<S3ClientLike> {
    if (!this.clientPromise) {
      this.clientPromise = (async () => {
        const { S3Client } = await this.loadSdk()
        return new S3Client({
          endpoint: this.endpoint,
          region: this.region,
          forcePathStyle: this.forcePathStyle,
          credentials: {
            accessKeyId: this.accessKeyId,
            secretAccessKey: this.secretAccessKey,
          },
        })
      })()
    }
    return await this.clientPromise
  }

  private async getSigningClient(): Promise<S3ClientLike> {
    if (!this.publicEndpoint) return await this.getClient()
    if (!this.signingClientPromise) {
      this.signingClientPromise = (async () => {
        const { S3Client } = await this.loadSdk()
        return new S3Client({
          endpoint: this.publicEndpoint,
          region: this.region,
          forcePathStyle: this.forcePathStyle,
          credentials: {
            accessKeyId: this.accessKeyId,
            secretAccessKey: this.secretAccessKey,
          },
        })
      })()
    }
    return await this.signingClientPromise
  }

  async uploadObject(params: UploadObjectParams): Promise<UploadObjectResult> {
    const sdk = await this.loadSdk()
    const client = await this.getClient()
    await client.send(new sdk.PutObjectCommand({
      Bucket: this.bucket,
      Key: params.key,
      Body: params.body,
      ContentType: params.contentType,
    }))

    return { key: params.key }
  }

  async deleteObject(key: string): Promise<void> {
    const sdk = await this.loadSdk()
    const client = await this.getClient()
    await client.send(new sdk.DeleteObjectCommand({
      Bucket: this.bucket,
      Key: key,
    }))
  }

  async deleteObjects(keys: string[]): Promise<DeleteObjectsResult> {
    const validKeys = keys.filter((key) => typeof key === 'string' && key.trim().length > 0)
    if (validKeys.length === 0) {
      return { success: 0, failed: 0 }
    }

    const sdk = await this.loadSdk()
    const client = await this.getClient()
    const result = await client.send(new sdk.DeleteObjectsCommand({
      Bucket: this.bucket,
      Delete: {
        Objects: validKeys.map((key) => ({ Key: key })),
      },
    })) as { Deleted?: unknown[]; Errors?: unknown[] }

    return {
      success: result.Deleted?.length ?? 0,
      failed: result.Errors?.length ?? 0,
    }
  }

  async getSignedObjectUrl(params: SignedUrlParams): Promise<string> {
    const sdk = await this.loadSdk()
    const presigner = await this.loadPresigner()
    const client = await this.getSigningClient()

    return await presigner.getSignedUrl(
      client,
      new sdk.GetObjectCommand({
        Bucket: this.bucket,
        Key: params.key,
        ResponseContentType: params.responseContentType,
        ResponseContentDisposition: params.responseContentDisposition,
      }),
      {
        expiresIn: params.expiresInSeconds,
      },
    )
  }

  async getObjectBuffer(key: string): Promise<Buffer> {
    const sdk = await this.loadSdk()
    const client = await this.getClient()
    const result = await client.send(new sdk.GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
    })) as { Body?: unknown }
    return await streamToBuffer(result.Body)
  }

  extractStorageKey(input: string | null | undefined): string | null {
    if (!input) return null
    const trimmed = input.trim()
    if (!trimmed) return null
    if (trimmed.startsWith('/')) return null

    if (!/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
      try {
        return normalizeKey(trimmed) || null
      } catch {
        return null
      }
    }

    if (!/^https?:\/\//i.test(trimmed)) {
      return null
    }

    try {
      const parsed = new URL(trimmed)
      const host = parsed.host.toLowerCase()
      const endpointHosts = [this.endpoint, this.publicEndpoint]
        .filter((value): value is string => Boolean(value))
        .map((raw) => {
          try {
            return new URL(raw).host.toLowerCase()
          } catch {
            return raw.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase()
          }
        })
        .filter(Boolean)

      const decodedPath = parsed.pathname
        .replace(/^\/+/, '')
        .split('/')
        .map((segment) => decodeURIComponent(segment))
        .join('/')
      const bucketLower = this.bucket.toLowerCase()
      const bucketPrefix = `${this.bucket}/`

      for (const epHost of endpointHosts) {
        if (host === `${bucketLower}.${epHost}`) {
          return decodedPath ? normalizeKey(decodedPath) || null : null
        }
        if (host === epHost) {
          if (!decodedPath.startsWith(bucketPrefix)) return null
          const keyPart = decodedPath.slice(bucketPrefix.length)
          return keyPart ? normalizeKey(keyPart) || null : null
        }
      }
      return null
    } catch {
      return null
    }
  }

  toFetchableUrl(inputUrl: string): string {
    return toFetchableUrl(inputUrl)
  }

  generateUniqueKey(params: { prefix: string; ext: string }): string {
    const timestamp = Date.now()
    const random = Math.random().toString(36).slice(2, 8)
    return `images/${params.prefix}-${timestamp}-${random}.${params.ext}`
  }
}
