import type { FrameosMaterialItem } from '@/components/frameos/materials/contracts'

export function readMaterialDurationSec(material: FrameosMaterialItem): number | null {
  const meta = material.metadata
  if (!meta || typeof meta !== 'object') return null
  const raw = Number(meta.durationSec ?? meta.duration ?? meta.durationSeconds)
  return Number.isFinite(raw) && raw > 0 ? raw : null
}

export function buildVideoSeedInput(material: FrameosMaterialItem, aspectRatio?: string) {
  return {
    sourceType: 'video' as const,
    sourceVideoMaterialId: material.id,
    sourceVideoStorageKey: material.storageKey,
    sourceVideoUrl: material.url || material.resultUrl,
    sourceVideoFileName: material.title || null,
    sourceVideoDurationSec: readMaterialDurationSec(material),
    skipVideoAnalysis: false,
    ...(aspectRatio ? { aspectRatio } : {}),
  }
}
