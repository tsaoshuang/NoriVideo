import { prisma } from '@/lib/prisma'
import { refreshAutomatic } from './automatic-cover'
import { coversEnabled } from './cover-directory'
import { cpus, freemem, totalmem } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'

function cpu() {
  let idle = 0,
    total = 0
  for (const core of cpus()) {
    idle += core.times.idle
    total += Object.values(core.times).reduce((a, b) => a + b, 0)
  }
  return { idle, total }
}
export async function spareCapacity() {
  const a = cpu()
  await wait(300)
  const b = cpu()
  return freemem() / totalmem() >= 0.2 && b.idle - a.idle >= (b.total - a.total) * 0.3
}
let cursor = '',
  lastSweep = 0
export async function scanCovers(apply = false, limit = 5, watch = false, running = () => true) {
  const counts: Record<string, number> = {}
  if (!coversEnabled()) throw Error('Covers disabled')
  const full = !watch || Date.now() - lastSweep >= 3600000
  if (!watch) cursor = ''
  let attempts = 0
  while (running()) {
    const rows = await prisma.project.findMany({
      where: { id: { gt: cursor }, deletedAt: null, work: { deletedAt: null }, coverImageKey: null },
      select: { id: true },
      take: 50,
      orderBy: { id: 'asc' },
    })
    if (!rows.length) {
      cursor = ''
      if (full) lastSweep = Date.now()
      break
    }
    const states = await prisma.coverSnapshot.findMany({
      where: { projectId: { in: rows.map((r) => r.id) } },
      select: { projectId: true, kind: true },
    })
    const status = new Map(states.map((s) => [s.projectId, s.kind]))
    const ids = rows.filter((r) => ['pending', 'empty', undefined].includes(status.get(r.id))).map((r) => r.id)
    const scope = {
      projectId: { in: ids },
      status: 'ready',
      type: { in: ['image', 'video'] },
      ...(full ? {} : { updatedAt: { gte: new Date(Date.now() - 300000) } }),
    }
    const [owned, outputs] = ids.length
      ? await Promise.all([
          prisma.frameosMaterial.groupBy({
            by: ['projectId'],
            where: { ...scope, deletedAt: null, personalOwnerId: null },
          }),
          prisma.frameosToolboxAsset.groupBy({ by: ['projectId'], where: scope }),
        ])
      : [[], []]
    const candidates = new Set([...owned, ...outputs].map((m) => m.projectId))
    for (const row of rows) {
      if (!running()) return counts
      if (candidates.has(row.id) || status.get(row.id) === 'pending') {
        if (apply && !(await spareCapacity())) return { ...counts, paused: 1 }
        const result = await refreshAutomatic(row.id, apply).catch(() => 'failed')
        counts[result] = (counts[result] || 0) + 1
        attempts++
      }
      cursor = row.id
      if (attempts >= limit) return counts
    }
  }
  return counts
}
