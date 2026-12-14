import { prisma } from '@/lib/prisma'
import { boundSources } from './bound-cover'
import { existingPoster, renderSource, frameScore, thumbnail } from './cover-render'
import { snapshotFields, storeSnapshot, type Previous } from './cover-store'
import { coversEnabled } from './cover-directory'
import { prepareProjectCoverImage } from './project-cover-image'

const fields = {
  id: true,
  type: true,
  storageKey: true,
  resultUrl: true,
  source: true,
  updatedAt: true,
} as const
export function validKey(key: string | null): key is string {
  return (
    !!key &&
    /^(images|video|videos|canvas-operations|workflow-exports|toolbox-video-superresolved)\/[\w./-]+$/.test(
      key,
    ) &&
    !key.includes('..') &&
    !key.includes('//')
  )
}
export function automaticScope(projectId: string, userId: string) {
  return { projectId, userId, personalOwnerId: null, deletedAt: null, status: 'ready' } as const
}
type Project = { id: string; userId: string; workId: string }
type Material = {
  id: string
  type: string
  storageKey: string | null
  resultUrl: string | null
  source: string
  updatedAt: Date
}
type Candidate = { m: Material; key: string; personal: boolean }
export async function sourceKey(m: Material) {
  if (validKey(m.storageKey)) return m.storageKey
  if (!m.storageKey && m.resultUrl && /^\/m\/[\w-]+$/.test(m.resultUrl)) {
    const obj = await prisma.mediaObject.findUnique({
      where: { publicId: m.resultUrl.slice(3) },
      select: { storageKey: true, mimeType: true },
    })
    if (obj?.mimeType?.startsWith(m.type + '/') && validKey(obj.storageKey)) return obj.storageKey
  }
  return null
}
async function validSource(p: Project, c: Candidate) {
  const { m, key, personal } = c
  const current = await prisma.project.findFirst({
    where: {
      id: p.id,
      userId: p.userId,
      workId: p.workId,
      deletedAt: null,
      coverImageKey: null,
      work: { workspaceOwnerId: p.userId, deletedAt: null },
    },
    select: { id: true },
  })
  if (!current) return false
  if (personal) return (await boundSources(p, m.type, m.id)).some((row) => row.storageKey === key)
  return !!(await prisma.frameosMaterial.findFirst({
    where: { ...automaticScope(p.id, p.userId), id: m.id, type: m.type, updatedAt: m.updatedAt },
    select: { id: true },
  }))
}
async function commit(
  p: Project,
  c: Candidate,
  old: Previous | null,
  kind: string,
  body: Buffer,
  check?: () => Promise<boolean>,
) {
  const version = await storeSnapshot(
    { projectId: p.id, workspaceOwnerId: p.userId },
    old,
    body,
    c.personal ? 'bound-' + kind : kind,
    c.m.id,
    async () => (await validSource(p, c)) && (!check || (await check())),
  )
  return version ? kind : 'stale'
}
export async function refreshAutomatic(projectId: string, apply = false) {
  if (!coversEnabled()) return 'disabled'
  const p = await prisma.project.findFirst({
    where: { id: projectId, deletedAt: null, work: { deletedAt: null } },
    select: {
      id: true,
      userId: true,
      workId: true,
      coverImageKey: true,
      work: { select: { workspaceOwnerId: true } },
    },
  })
  if (!p || p.work.workspaceOwnerId !== p.userId || p.coverImageKey) return 'skip'
  const target = { projectId: p.id, workspaceOwnerId: p.userId }
  const old = await prisma.coverSnapshot.findFirst({ where: target, select: snapshotFields })
  if (old && old.kind !== 'pending' && old.kind !== 'empty') return 'cached'
  const list = async (type: string) => {
    const own = await prisma.frameosMaterial.findMany({
      where: { ...automaticScope(p.id, p.userId), type },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 16,
      select: fields,
    })
    const bound = await boundSources(p, type)
    const candidates: Candidate[] = []
    for (const m of [...own, ...bound]) {
      const key = await sourceKey(m)
      if (key) candidates.push({ m, key, personal: bound.includes(m as (typeof bound)[number]) })
    }
    return candidates
  }
  const images = await list('image'),
    videos = await list('video')
  if (!apply) return images.length ? 'image' : videos.length ? 'video' : 'none'
  const queue = [
    ...videos.slice(0, 3).map((c) => ({ c, kind: 'poster' })),
    ...images.slice(0, 5).map((c) => ({ c, kind: 'image' })),
    ...videos.slice(0, 2).map((c) => ({ c, kind: 'video' })),
  ]
  if (old?.materialId)
    queue.sort((a, b) => Number(a.c.m.id === old.materialId) - Number(b.c.m.id === old.materialId))
  for (const { c, kind } of queue) {
    let body: Buffer | null
    try {
      body = kind === 'poster' ? await existingPoster(c.key) : await renderSource(c.key, kind === 'video')
    } catch {
      continue
    }
    if (body) return commit(p, c, old, kind, body)
  }
  if (old?.kind === 'pending')
    await prisma.coverSnapshot.updateMany({
      where: { ...target, version: old.version, kind: 'pending' },
      data: { kind: old.materialId ? 'previous' : 'empty' },
    })
  return queue.length ? 'failed' : 'none'
}

// The browser supplies only node identifiers. Resolve the actual source against the saved graph.
export async function fromCanvas(
  p: Project,
  canvasId: string,
  revision: number,
  ids: string[],
  frame?: { file: File; materialId: string },
) {
  const target = { projectId: p.id, workspaceOwnerId: p.userId }
  const old = await prisma.coverSnapshot.findFirst({ where: target, select: snapshotFields })
  if (old?.storageKey || old?.kind === 'pending') return { done: true }
  const nodes = await prisma.canvasNode.findMany({
    where: {
      canvasId,
      canvas: { projectId: p.id, revision },
      id: { in: ids },
      type: { in: ['image', 'video'] },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, type: true, data: true },
  })
  const candidates = nodes.flatMap((n) => {
    const data = n.data as Record<string, unknown> | null
    if (!data || data.hidden || data.protectionType === 'hidden' || typeof data.materialId !== 'string')
      return []
    return [{ nodeId: n.id, type: n.type, id: data.materialId }]
  })
  if (!candidates.length) return { done: false }
  const own = await prisma.frameosMaterial.findMany({
    where: { ...automaticScope(p.id, p.userId), id: { in: candidates.map((c) => c.id) } },
    select: fields,
  })
  const personal: Material[] = []
  for (const type of ['image', 'video'])
    if (candidates.some((c) => c.type === type && !own.some((m) => m.id === c.id)))
      personal.push(...(await boundSources(p, type)))
  for (const node of candidates) {
    const m = [...own, ...personal].find((m) => m.id === node.id && m.type === node.type)
    if (!m) continue
    const key = await sourceKey(m)
    if (!key) continue
    const video = node.type === 'video'
    if (frame && (!video || frame.materialId !== m.id)) return { done: false }
    let body: Buffer | null, kind: string
    if (frame) {
      const prepared = await prepareProjectCoverImage(frame.file)
      if (!Number.isFinite(await frameScore(prepared.body))) return { done: false }
      body = await thumbnail(prepared.body)
      kind = 'frame'
    } else if (video) {
      body = await existingPoster(key).catch(() => null)
      kind = 'poster'
      if (!body) return { done: false, nodeId: node.nodeId, materialId: m.id }
    } else {
      body = await renderSource(key, false).catch(() => null)
      kind = 'image'
      if (!body) continue
    }
    const result = await commit(
      p,
      { m, key, personal: personal.includes(m) },
      old,
      kind,
      body,
      async () =>
        !!(await prisma.canvasNode.findFirst({
          where: {
            id: node.nodeId,
            canvasId,
            canvas: { projectId: p.id, revision },
            data: { path: '$.materialId', equals: m.id },
          },
          select: { id: true },
        })),
    )
    return { done: result !== 'stale' }
  }
  return { done: false }
}
