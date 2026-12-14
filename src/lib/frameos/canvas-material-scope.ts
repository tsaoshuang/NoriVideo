import type { Prisma } from '@prisma/client'

// Project ids must come from resolveCanvasAssetProjectIds, never the request body.
export function canvasMaterialWhere(
  users: string[],
  actorId: string,
  projectIds: string[],
  canvasId: string,
  scope = 'all',
  mounted: string[] = [],
): Prisma.FrameosMaterialWhereInput {
  const shared = projectIds.filter((id) => !['personal', 'global', 'global-asset-hub'].includes(id))
  return {
    userId: { in: users },
    OR: [
      ...(scope === 'project' ? [] : [{ projectId: 'personal', personalOwnerId: actorId }]),
      ...(scope === 'personal'
        ? []
        : [
            {
              projectId: { in: shared },
              personalOwnerId: null,
              // Files registered for a reference only are local to their original canvas.
              OR: [
                ...(mounted.length ? [{ id: { in: mounted } }] : []),
                { source: { not: 'creative' } },
                { metadata: { path: '$.canvasId', equals: canvasId } },
                { metadata: { path: '$.assetShared', equals: true } },
                { metadata: { path: '$.originType', string_contains: 'character' } },
                { metadata: { path: '$.originType', string_contains: 'location' } },
                { metadata: { path: '$.originType', string_contains: 'prop' } },
              ],
            },
          ]),
    ],
  }
}
