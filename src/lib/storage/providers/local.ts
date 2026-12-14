import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import type {
  AbortMultipartUploadParams,
  CompleteMultipartUploadParams,
  DeleteObjectsResult,
  InitiateMultipartUploadParams,
  SignedUrlParams,
  StorageProvider,
  UploadMultipartPartParams,
  UploadObjectParams,
  UploadObjectResult,
} from '@/lib/storage/types'
import { normalizeKey, toFetchableUrl } from '@/lib/storage/utils'

const UPLOAD_DIR = process.env.UPLOAD_DIR || './data/uploads'

function resolveUploadRoot(): string {
  return path.resolve(process.cwd(), UPLOAD_DIR)
}

function resolveUploadPath(key: string): string {
  const normalized = normalizeKey(key)
  if (!normalized) {
    throw new Error('INVALID_STORAGE_KEY')
  }
  const rootDir = resolveUploadRoot()
  const resolved = path.resolve(rootDir, normalized)
  if (resolved !== rootDir && !resolved.startsWith(`${rootDir}${path.sep}`)) {
    throw new Error('INVALID_STORAGE_KEY')
  }
  return resolved
}

function resolveLocalMultipartDir(uploadId: string): string {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(uploadId)) {
    throw new Error('INVALID_MULTIPART_UPLOAD_ID')
  }
  const rootDir = path.resolve(resolveUploadRoot(), '.multipart')
  const resolved = path.resolve(rootDir, uploadId)
  if (resolved !== rootDir && !resolved.startsWith(`${rootDir}${path.sep}`)) {
    throw new Error('INVALID_MULTIPART_UPLOAD_ID')
  }
  return resolved
}

export class LocalStorageProvider implements StorageProvider {
  readonly kind = 'local' as const

  async uploadObject(params: UploadObjectParams): Promise<UploadObjectResult> {
    const normalizedKey = normalizeKey(params.key)
    const filePath = resolveUploadPath(normalizedKey)
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    await fs.writeFile(filePath, params.body)
    return { key: normalizedKey }
  }

  async deleteObject(key: string): Promise<void> {
    try {
      await fs.unlink(resolveUploadPath(key))
    } catch (error: unknown) {
      const code = (error as { code?: string })?.code
      if (code !== 'ENOENT') {
        throw error
      }
    }
  }

  async deleteObjects(keys: string[]): Promise<DeleteObjectsResult> {
    const validKeys = keys.filter((key) => typeof key === 'string' && key.trim().length > 0)
    let success = 0
    let failed = 0

    for (const key of validKeys) {
      try {
        await this.deleteObject(key)
        success += 1
      } catch {
        failed += 1
      }
    }

    return { success, failed }
  }

  async getSignedObjectUrl(params: SignedUrlParams): Promise<string> {
    void params.expiresInSeconds
    return `/api/files/${encodeURIComponent(normalizeKey(params.key))}`
  }

  async getObjectBuffer(key: string): Promise<Buffer> {
    return await fs.readFile(resolveUploadPath(key))
  }

  async downloadObjectToFile(key: string, destPath: string): Promise<{ sizeBytes: number }> {
    const sourcePath = resolveUploadPath(key)
    await fs.mkdir(path.dirname(destPath), { recursive: true })
    await fs.copyFile(sourcePath, destPath)
    const stat = await fs.stat(destPath)
    return { sizeBytes: stat.size }
  }

  async initiateMultipartUpload(_params: InitiateMultipartUploadParams): Promise<{ uploadId: string }> {
    const uploadId = randomUUID().replace(/-/g, '')
    const dir = resolveLocalMultipartDir(uploadId)
    await fs.mkdir(dir, { recursive: true })
    return { uploadId }
  }

  async uploadMultipartPart(params: UploadMultipartPartParams): Promise<{ etag: string }> {
    const dir = resolveLocalMultipartDir(params.uploadId)
    await fs.mkdir(dir, { recursive: true })
    const partNumber = Math.floor(params.partNumber)
    if (!Number.isFinite(partNumber) || partNumber < 1 || partNumber > 10000) {
      throw new Error('INVALID_PART_NUMBER')
    }
    const partPath = path.join(dir, `part-${String(partNumber).padStart(5, '0')}`)
    await fs.writeFile(partPath, params.body)
    return { etag: `"local-part-${partNumber}-${params.body.byteLength}"` }
  }

  async completeMultipartUpload(params: CompleteMultipartUploadParams): Promise<{ key: string }> {
    const normalizedKey = normalizeKey(params.key)
    const finalPath = resolveUploadPath(normalizedKey)
    const dir = resolveLocalMultipartDir(params.uploadId)
    const sorted = [...params.parts].sort((a, b) => a.partNumber - b.partNumber)
    await fs.mkdir(path.dirname(finalPath), { recursive: true })
    const tempPath = `${finalPath}.assembling-${params.uploadId}`
    const sink = createWriteStream(tempPath)
    try {
      for (const part of sorted) {
        const partPath = path.join(dir, `part-${String(Math.floor(part.partNumber)).padStart(5, '0')}`)
        await pipeline(createReadStream(partPath), sink, { end: false })
      }
      await new Promise<void>((resolve, reject) => {
        sink.once('error', reject)
        sink.once('finish', () => resolve())
        sink.end()
      })
      await fs.rename(tempPath, finalPath)
    } catch (error) {
      sink.destroy()
      await fs.rm(tempPath, { force: true }).catch(() => undefined)
      throw error
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
    return { key: normalizedKey }
  }

  async abortMultipartUpload(params: AbortMultipartUploadParams): Promise<void> {
    const dir = resolveLocalMultipartDir(params.uploadId)
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }

  async objectExists(key: string): Promise<boolean> {
    try {
      await fs.access(resolveUploadPath(key))
      return true
    } catch (error: unknown) {
      if ((error as { code?: string })?.code === 'ENOENT') return false
      throw error
    }
  }

  extractStorageKey(input: string | null | undefined): string | null {
    if (!input) return null
    const trimmed = input.trim()
    if (!trimmed) return null

    if (trimmed.startsWith('/api/files/')) {
      try {
        const pathOnly = trimmed.slice('/api/files/'.length).split('?')[0]?.split('#')[0] || ''
        return pathOnly ? normalizeKey(decodeURIComponent(pathOnly)) || null : null
      } catch {
        return null
      }
    }

    if (trimmed.startsWith('/')) {
      return null
    }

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
      if (!parsed.pathname.startsWith('/api/files/')) {
        return null
      }
      const allowedHosts = new Set(['127.0.0.1', 'localhost', '::1'])
      for (const envUrl of [process.env.NEXTAUTH_URL, process.env.NEXT_PUBLIC_APP_URL, process.env.INTERNAL_TASK_API_BASE_URL]) {
        if (!envUrl) continue
        try {
          allowedHosts.add(new URL(envUrl).hostname.toLowerCase())
        } catch {
          // ignore invalid env URL
        }
      }
      if (!allowedHosts.has(parsed.hostname.toLowerCase())) {
        return null
      }
      const pathOnly = parsed.pathname.slice('/api/files/'.length)
      return pathOnly ? normalizeKey(decodeURIComponent(pathOnly)) || null : null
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
