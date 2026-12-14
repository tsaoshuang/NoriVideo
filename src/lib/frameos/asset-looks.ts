import type { FrameosMaterial, Prisma } from '@prisma/client'
import { ApiError } from '@/lib/api-errors'
import { withCharacterVoiceMaterial } from './character-voice-reference'

export function assetMeta(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {}
}
export const assetJson = (value: Record<string, unknown>) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue

// Keep effective voiceMaterialId readable by existing generators and older canvases.
export async function syncLooks(
  tx: Prisma.TransactionClient,
  main: FrameosMaterial,
  voice: string | null,
  detach = false,
) {
  const looks = await tx.frameosMaterial.findMany({
    where: {
      projectId: main.projectId,
      userId: main.userId,
      personalOwnerId: main.personalOwnerId,
      type: 'image',
      deletedAt: null,
      metadata: { path: '$.lookOf', equals: main.id },
    },
  })
  const changed: FrameosMaterial[] = []
  for (const look of looks) {
    const meta = assetMeta(look.metadata)
    if (!detach && meta.lookVoice !== 'inherit') continue
    if (detach) {
      delete meta.lookOf
      delete meta.lookVoice
    }
    const result = await tx.frameosMaterial.updateMany({
      where: { id: look.id, updatedAt: look.updatedAt, deletedAt: null },
      data: { metadata: assetJson(detach ? meta : withCharacterVoiceMaterial(meta, voice)) },
    })
    if (!result.count) throw new ApiError('CONFLICT', { message: '造型已变更，请刷新后重试' })
    changed.push(await tx.frameosMaterial.findUniqueOrThrow({ where: { id: look.id } }))
  }
  return changed
}
