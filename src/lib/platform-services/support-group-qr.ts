import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { resolveEffectiveServiceConfigPath } from '@/lib/service-config'
import { deleteObject, getObjectBuffer, uploadObject } from '@/lib/storage'

export const SUPPORT_QR_MAX_BYTES = 5 * 1024 * 1024
export const SUPPORT_QR_DEFAULT_TITLE = '企业微信服务群'
export const SUPPORT_QR_DEFAULT_SUBTITLE = '扫码进群 · 充值咨询、发票开具与专属技术支持'

const MIME_TO_EXT: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
}

export interface SupportGroupQrStoredConfig {
  version: 1
  enabled: boolean
  imageKey: string | null
  mimeType: string | null
  fileName: string | null
  title: string
  subtitle: string
  updatedAt: string | null
  updatedBy: string | null
}

export interface SupportGroupQrPublicView {
  enabled: boolean
  configured: boolean
  imageUrl: string | null
  title: string
  subtitle: string
  updatedAt: string | null
}

export interface SupportGroupQrAdminView extends SupportGroupQrPublicView {
  imageKey: string | null
  mimeType: string | null
  fileName: string | null
  updatedBy: string | null
}

let cachedConfig: SupportGroupQrStoredConfig | null = null
let cachedPath: string | null = null
let cachedSig: string | null = null

function defaultStoredConfig(): SupportGroupQrStoredConfig {
  return {
    version: 1,
    enabled: false,
    imageKey: null,
    mimeType: null,
    fileName: null,
    title: SUPPORT_QR_DEFAULT_TITLE,
    subtitle: SUPPORT_QR_DEFAULT_SUBTITLE,
    updatedAt: null,
    updatedBy: null,
  }
}

export function resolveSupportGroupQrConfigPath(): string {
  const serviceConfigPath = resolveEffectiveServiceConfigPath()
  return path.join(path.dirname(serviceConfigPath), 'support-group-qr.json')
}

export function resetSupportGroupQrCache(): void {
  cachedConfig = null
  cachedPath = null
  cachedSig = null
}

function fileSignature(filePath: string): string | null {
  try {
    const stat = fs.statSync(filePath)
    return `${stat.mtimeMs}:${stat.size}:${stat.ino}`
  } catch {
    return null
  }
}

function normalizeTitle(raw: unknown, fallback = SUPPORT_QR_DEFAULT_TITLE): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim().slice(0, 40)
  return trimmed || fallback
}

function normalizeSubtitle(raw: unknown, fallback = SUPPORT_QR_DEFAULT_SUBTITLE): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim().slice(0, 100)
  return trimmed || fallback
}

function normalizeStoredConfig(raw: unknown): SupportGroupQrStoredConfig {
  const base = defaultStoredConfig()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base
  const rec = raw as Record<string, unknown>
  const imageKey = typeof rec.imageKey === 'string' && rec.imageKey.trim() ? rec.imageKey.trim() : null
  const mimeType = typeof rec.mimeType === 'string' && rec.mimeType.trim() ? rec.mimeType.trim() : null
  const fileName = typeof rec.fileName === 'string' && rec.fileName.trim() ? rec.fileName.trim().slice(0, 120) : null
  const updatedAt = typeof rec.updatedAt === 'string' && rec.updatedAt.trim() ? rec.updatedAt.trim() : null
  const updatedBy = typeof rec.updatedBy === 'string' && rec.updatedBy.trim() ? rec.updatedBy.trim().slice(0, 120) : null
  return {
    version: 1,
    enabled: Boolean(rec.enabled) && Boolean(imageKey),
    imageKey,
    mimeType,
    fileName,
    title: normalizeTitle(rec.title),
    subtitle: normalizeSubtitle(rec.subtitle),
    updatedAt,
    updatedBy,
  }
}

export function detectSupportQrImageMime(buffer: Buffer): string | null {
  if (buffer.length < 12) return null
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return 'image/png'
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg'
  }
  // WebP: RIFF....WEBP
  if (
    buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46
    && buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

export function readSupportGroupQrStoredConfig(): SupportGroupQrStoredConfig {
  const filePath = resolveSupportGroupQrConfigPath()
  const sig = fileSignature(filePath)
  if (!sig) {
    cachedConfig = null
    cachedPath = filePath
    cachedSig = null
    return defaultStoredConfig()
  }
  if (cachedConfig && cachedPath === filePath && cachedSig === sig) {
    return cachedConfig
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    const parsed = normalizeStoredConfig(JSON.parse(raw) as unknown)
    cachedConfig = parsed
    cachedPath = filePath
    cachedSig = sig
    return parsed
  } catch {
    return defaultStoredConfig()
  }
}

async function writeSupportGroupQrStoredConfigAtomic(config: SupportGroupQrStoredConfig): Promise<void> {
  const targetPath = resolveSupportGroupQrConfigPath()
  await fsp.mkdir(path.dirname(targetPath), { recursive: true })
  const tmpPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`
  await fsp.writeFile(tmpPath, `${JSON.stringify(config, null, 2)}\n`, { encoding: 'utf8', mode: 0o644 })
  await fsp.rename(tmpPath, targetPath)
  cachedConfig = config
  cachedPath = targetPath
  cachedSig = fileSignature(targetPath)
}

function buildSupportQrImageUrl(scope: 'billing' | 'admin', stored: SupportGroupQrStoredConfig): string | null {
  if (!stored.imageKey) return null
  const version = encodeURIComponent(stored.updatedAt || stored.imageKey)
  return scope === 'admin'
    ? `/api/admin/payments/support-qr?image=1&v=${version}`
    : `/api/billing/support-qr?image=1&v=${version}`
}

export function getSupportGroupQrPublicView(): SupportGroupQrPublicView {
  const stored = readSupportGroupQrStoredConfig()
  const configured = Boolean(stored.imageKey)
  const imageUrl = stored.enabled && configured ? buildSupportQrImageUrl('billing', stored) : null
  return {
    enabled: Boolean(stored.enabled && imageUrl),
    configured,
    imageUrl,
    title: stored.title,
    subtitle: stored.subtitle,
    updatedAt: stored.updatedAt,
  }
}

export function getSupportGroupQrAdminView(): SupportGroupQrAdminView {
  const stored = readSupportGroupQrStoredConfig()
  const configured = Boolean(stored.imageKey)
  const imageUrl = configured ? buildSupportQrImageUrl('admin', stored) : null
  return {
    enabled: Boolean(stored.enabled && configured),
    configured,
    imageUrl,
    imageKey: stored.imageKey,
    mimeType: stored.mimeType,
    fileName: stored.fileName,
    title: stored.title,
    subtitle: stored.subtitle,
    updatedAt: stored.updatedAt,
    updatedBy: stored.updatedBy,
  }
}

export async function readSupportGroupQrImageBuffer(options?: {
  allowDisabled?: boolean
}): Promise<{ buffer: Buffer; mimeType: string; updatedAt: string | null } | null> {
  const stored = readSupportGroupQrStoredConfig()
  if (!stored.imageKey) return null
  if (!options?.allowDisabled && !stored.enabled) return null
  const buffer = await getObjectBuffer(stored.imageKey)
  const mimeType = stored.mimeType || detectSupportQrImageMime(buffer) || 'image/png'
  return { buffer, mimeType, updatedAt: stored.updatedAt }
}

export async function uploadSupportGroupQrImage(input: {
  buffer: Buffer
  fileName?: string
  title?: string
  subtitle?: string
  enabled?: boolean
  operatorId: string
}): Promise<SupportGroupQrAdminView> {
  if (!input.buffer || input.buffer.length <= 0) {
    throw new Error('SUPPORT_QR_EMPTY_FILE')
  }
  if (input.buffer.length > SUPPORT_QR_MAX_BYTES) {
    throw new Error('SUPPORT_QR_FILE_TOO_LARGE')
  }
  const mimeType = detectSupportQrImageMime(input.buffer)
  const ext = mimeType ? MIME_TO_EXT[mimeType] : undefined
  if (!mimeType || !ext) {
    throw new Error('SUPPORT_QR_UNSUPPORTED_MIME')
  }

  const prev = readSupportGroupQrStoredConfig()
  const key = `platform-assets/support-group-qr/${Date.now()}-${randomUUID().slice(0, 8)}.${ext}`
  await uploadObject(input.buffer, key, 3, mimeType)

  const next: SupportGroupQrStoredConfig = {
    version: 1,
    enabled: input.enabled ?? true,
    imageKey: key,
    mimeType,
    fileName: (input.fileName || `wecom-support-qr.${ext}`).trim().slice(0, 120),
    title: input.title !== undefined ? normalizeTitle(input.title, prev.title) : prev.title,
    subtitle: input.subtitle !== undefined ? normalizeSubtitle(input.subtitle, prev.subtitle) : prev.subtitle,
    updatedAt: new Date().toISOString(),
    updatedBy: input.operatorId.trim().slice(0, 120),
  }
  await writeSupportGroupQrStoredConfigAtomic(next)

  if (prev.imageKey && prev.imageKey !== key) {
    await deleteObject(prev.imageKey).catch(() => {})
  }

  return getSupportGroupQrAdminView()
}

export async function updateSupportGroupQrMeta(input: {
  enabled?: boolean
  title?: string
  subtitle?: string
  operatorId: string
}): Promise<SupportGroupQrAdminView> {
  const prev = readSupportGroupQrStoredConfig()
  const nextEnabled = typeof input.enabled === 'boolean'
    ? (input.enabled && Boolean(prev.imageKey))
    : prev.enabled
  const next: SupportGroupQrStoredConfig = {
    ...prev,
    enabled: nextEnabled,
    title: input.title !== undefined ? normalizeTitle(input.title) : prev.title,
    subtitle: input.subtitle !== undefined ? normalizeSubtitle(input.subtitle) : prev.subtitle,
    updatedAt: new Date().toISOString(),
    updatedBy: input.operatorId.trim().slice(0, 120),
  }
  await writeSupportGroupQrStoredConfigAtomic(next)
  return getSupportGroupQrAdminView()
}

export async function clearSupportGroupQrImage(operatorId: string): Promise<SupportGroupQrAdminView> {
  const prev = readSupportGroupQrStoredConfig()
  const next: SupportGroupQrStoredConfig = {
    ...prev,
    enabled: false,
    imageKey: null,
    mimeType: null,
    fileName: null,
    updatedAt: new Date().toISOString(),
    updatedBy: operatorId.trim().slice(0, 120),
  }
  await writeSupportGroupQrStoredConfigAtomic(next)
  if (prev.imageKey) {
    await deleteObject(prev.imageKey).catch(() => {})
  }
  return getSupportGroupQrAdminView()
}
