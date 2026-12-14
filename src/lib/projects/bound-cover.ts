import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'

// Personal uploads are never scanned. Only a server-generated output with a matching
// persisted node or S3/S5 record in the same project can qualify.
export async function boundSources(
  p: { id: string; userId: string; workId: string },
  type: string,
  materialId?: string,
) {
  const stage =
    type === 'image'
      ? Prisma.sql`JSON_TABLE(i.stageOutputs,'$.asset_extraction.items[*]' COLUMNS(mid varchar(191) PATH '$.materialId',aid varchar(191) PATH '$.toolboxAssetId',storage varchar(1024) PATH '$.storageKey',state varchar(32) PATH '$.status'))`
      : Prisma.sql`JSON_TABLE(i.stageOutputs,'$.video_gen.shots[*].takes[*]' COLUMNS(mid varchar(191) PATH '$.materialId',aid varchar(191) PATH '$.assetId',storage varchar(1024) PATH '$.storageKey',state varchar(32) PATH '$.status'))`
  return prisma.$queryRaw<
    {
      id: string
      storageKey: string
      type: string
      source: string
      updatedAt: Date
      resultUrl: string | null
    }[]
  >(Prisma.sql`
    SELECT m.id,m.storageKey,m.type,m.source,m.updatedAt,m.resultUrl
    FROM frameos_toolbox_assets a JOIN frameos_materials m ON m.id=a.materialId
    WHERE a.projectId=${p.id} AND a.userId=${p.userId} AND a.type=${type} AND a.status='ready'
    AND m.userId=a.userId AND m.type=a.type AND m.projectId='personal' AND m.personalOwnerId IS NOT NULL
    AND m.source='toolbox' AND m.status='ready' AND m.deletedAt IS NULL AND BINARY a.resultUrl=BINARY m.storageKey
    ${materialId ? Prisma.sql`AND m.id=${materialId}` : Prisma.empty}
    AND (EXISTS (SELECT 1 FROM canvases c JOIN canvas_nodes n ON n.canvasId=c.id
      WHERE c.projectId=a.projectId AND c.id=a.params->>'$.canvasId' AND n.id=a.params->>'$.nodeId'
      AND n.type=m.type AND n.data->>'$.materialId'=m.id)
    OR EXISTS (SELECT 1 FROM batch_runs r JOIN batch_items i ON i.batchRunId=r.id JOIN ${stage} s
      WHERE r.projectId=a.projectId AND r.workId=${p.workId} AND r.userId=a.userId
      AND r.id=a.params->>'$.batchRunId' AND i.id=a.params->>'$.batchItemId'
      AND BINARY s.mid=BINARY m.id AND BINARY s.aid=BINARY a.id AND s.state='ready' AND BINARY s.storage=BINARY m.storageKey))
    ORDER BY a.createdAt DESC,a.id ASC LIMIT 6`)
}
