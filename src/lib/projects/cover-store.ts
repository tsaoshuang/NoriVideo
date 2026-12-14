import { createHash, randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { deleteObject, uploadObject } from '@/lib/storage'
import { coversEnabled } from './cover-directory'

export type Target = { workspaceOwnerId: string } & (
  | { projectId: string; workId?: never }
  | { workId: string; projectId?: never }
)
function prefix(target: Target) {
  const hash = createHash('sha256')
    .update(JSON.stringify([target.workspaceOwnerId, target.projectId, target.workId]))
    .digest('hex')
  return `cover-snapshots/v1/${hash}/`
}
export function safeSnapshot(target: Target, key: string | null | undefined): key is string {
  const root = prefix(target)
  return !!key && key.startsWith(root) && /^[a-f0-9-]{36}\.webp$/.test(key.slice(root.length))
}
export async function removeSnapshot(target: Target, key?: string | null) {
  if (safeSnapshot(target, key)) await deleteObject(key).catch(() => undefined)
}
export const snapshotFields = { storageKey: true, kind: true, version: true, materialId: true } as const
export type Previous = { storageKey: string | null; kind: string; version: string; materialId: string | null }
export async function storeSnapshot(
  target: Target,
  old: Previous | null,
  body: Buffer,
  kind: string,
  materialId: string | null,
  valid: () => Promise<boolean>,
) {
  if (!coversEnabled()) return null
  const version = randomUUID(),
    storageKey = prefix(target) + version + '.webp'
  if ((await uploadObject(body, storageKey, 1, 'image/webp')) !== storageKey)
    throw Error('Unexpected storage key')
  const data = { version, storageKey, kind, materialId }
  let committed = false
  try {
    if (!(await valid())) return null
    if (old) {
      const saved = await prisma.coverSnapshot.updateMany({
        where: { ...target, version: old.version, kind: old.kind },
        data,
      })
      if (!saved.count) return null
    } else await prisma.coverSnapshot.create({ data: { ...target, ...data }, select: { id: true } })
    committed = true
  } catch (error) {
    // If the connection dropped after commit, never delete a potentially live object.
    const state = await prisma.coverSnapshot
      .findFirst({ where: { ...target, version }, select: { id: true } })
      .catch(() => undefined)
    if (state !== null) committed = true
    throw error
  } finally {
    if (!committed) await removeSnapshot(target, storageKey)
  }
  await removeSnapshot(target, old?.storageKey)
  return version
}
