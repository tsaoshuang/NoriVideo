import { prisma } from '@/lib/prisma'

export const coversEnabled = () => process.env.NORI_COVERS_ENABLED === '1'
export function snapshotUrl(scope: 'work' | 'project', id: string, version: string) {
  return `/api/cover-snapshots/${scope}/${encodeURIComponent(id)}?v=${encodeURIComponent(version)}`
}
export async function directoryCovers(
  workspaceOwnerId: string,
  rows: { id: string; projects: { id: string }[] }[],
) {
  const result = new Map<string, { version: string; kind: string; materialId: string | null }>()
  if (!coversEnabled() || !rows.length) return result
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const covers = await Promise.race([
      prisma.coverSnapshot.findMany({
        where: {
          workspaceOwnerId,
          OR: [
            { workId: { in: rows.map((w) => w.id) } },
            { projectId: { in: rows.flatMap((w) => w.projects.map((p) => p.id)) } },
          ],
        },
        select: { workId: true, projectId: true, version: true, kind: true, materialId: true },
      }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 350)
      }),
    ])
    if (!covers) return result
    for (const row of covers) result.set(row.workId ? `work:${row.workId}` : `project:${row.projectId}`, row)
    result.set('available', { kind: 'available', version: '', materialId: null })
  } catch {
    /* Keep the authenticated directory and original manual covers available. */
  } finally {
    clearTimeout(timer)
  }
  return result
}
