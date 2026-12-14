import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireUserAuth, isErrorResponse } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import {
  getWorkAccess,
  requireWorkManager,
  requireProjectManager,
  requireProjectReader,
  getWorkspaceActor,
} from '@/lib/collaboration/access'
import { prepareProjectCoverImage } from '@/lib/projects/project-cover-image'
import { boundSources } from '@/lib/projects/bound-cover'
import { thumbnail } from '@/lib/projects/cover-render'
import { coversEnabled, snapshotUrl } from '@/lib/projects/cover-directory'
import { storeSnapshot, safeSnapshot, removeSnapshot, snapshotFields } from '@/lib/projects/cover-store'
import { getObjectBuffer } from '@/lib/storage'
import { fromCanvas } from '@/lib/projects/automatic-cover'

type Context = { params: Promise<{ scope: string; id: string }> }
async function target(context: Context, workspaceOwnerId: string) {
  const { scope, id } = await context.params
  if (!coversEnabled() || (scope !== 'work' && scope !== 'project')) throw new ApiError('NOT_FOUND')
  const where = scope === 'work' ? { workId: id, workspaceOwnerId } : { projectId: id, workspaceOwnerId }
  return { scope, id, where }
}
export const GET = apiHandler(async (request: NextRequest, context: Context) => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth
  const { scope, id, where } = await target(context, getWorkspaceActor(auth.session).workspaceOwnerId)
  let source: { id: string; workId: string; userId: string } | undefined
  if (scope === 'work') await getWorkAccess(auth.session, id)
  else {
    const { project } = await requireProjectReader(auth.session, id)
    if (project.coverImageKey || project.work.deletedAt) throw new ApiError('NOT_FOUND')
    source = project
  }
  const version = request.nextUrl.searchParams.get('v')
  if (!version) throw new ApiError('NOT_FOUND')
  const row = await prisma.coverSnapshot.findFirst({ where: { ...where, version }, select: snapshotFields })
  if (!safeSnapshot(where, row?.storageKey) || !row) throw new ApiError('NOT_FOUND')
  if (source) {
    if (!row.materialId) throw new ApiError('NOT_FOUND')
    const m = await prisma.frameosMaterial.findFirst({
      where: { id: row.materialId, userId: source.userId, status: 'ready', deletedAt: null },
      select: { type: true, personalOwnerId: true, projectId: true },
    })
    if (
      !m ||
      ((m.personalOwnerId || m.projectId !== source.id) &&
        !(await boundSources(source, m.type, row.materialId)).length)
    )
      throw new ApiError('NOT_FOUND')
  }
  const headers = {
    'Content-Type': 'image/webp',
    'Cache-Control': 'private, no-cache',
    'X-Content-Type-Options': 'nosniff',
    ETag: `"${row.version}"`,
  }
  if (request.headers.get('if-none-match') === headers.ETag)
    return new NextResponse(null, { status: 304, headers })
  const bytes = await getObjectBuffer(row.storageKey).catch(() => null)
  if (!bytes) throw new ApiError('NOT_FOUND')
  return new NextResponse(new Uint8Array(bytes), { headers })
})
export const POST = apiHandler(async (request: NextRequest, context: Context) => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth
  const actor = getWorkspaceActor(auth.session)
  const { scope, id, where } = await target(context, actor.workspaceOwnerId)
  if (scope === 'project') {
    const { project } = await requireProjectManager(auth.session, id)
    if (project.coverImageKey) throw new ApiError('CONFLICT', { message: '请先移除手动封面。' })
    if (request.nextUrl.searchParams.get('initial') === '1') {
      const form = await request.formData()
      const canvasId = form.get('canvasId'),
        revision = Number(form.get('revision')),
        file = form.get('file'),
        materialId = form.get('materialId')
      const ids = form
        .getAll('nodeId')
        .filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 191)
      if (
        form.get('actorId') !== actor.actorId ||
        form.get('workspace') !== actor.workspaceOwnerId ||
        form.get('workId') !== project.workId
      )
        throw new ApiError('FORBIDDEN')
      if (
        typeof canvasId !== 'string' ||
        !canvasId ||
        !form.has('revision') ||
        !Number.isSafeInteger(revision) ||
        !ids.length ||
        ids.length > 32
      )
        throw new ApiError('INVALID_PARAMS')
      const frame = file instanceof File && typeof materialId === 'string' ? { file, materialId } : undefined
      return NextResponse.json(await fromCanvas(project, canvasId, revision, ids, frame))
    }
    const current = await prisma.coverSnapshot.findFirst({ where, select: snapshotFields })
    if (current)
      await prisma.coverSnapshot.updateMany({
        where: { ...where, version: current.version },
        data: { kind: 'pending', version: randomUUID() },
      })
    else await prisma.coverSnapshot.create({ data: { ...where, kind: 'pending' } })
    return NextResponse.json({ queued: true }, { status: 202 })
  }
  await requireWorkManager(auth.session, id)
  const old = await prisma.coverSnapshot.findFirst({ where, select: snapshotFields })
  const file = (await request.formData()).get('file')
  if (!(file instanceof File)) throw new ApiError('INVALID_PARAMS')
  const image = await prepareProjectCoverImage(file)
  const version = await storeSnapshot(where, old, await thumbnail(image.body), 'manual', null, async () => {
    await requireWorkManager(auth.session, id)
    return true
  })
  if (!version) throw new ApiError('CONFLICT')
  return NextResponse.json({ url: snapshotUrl('work', id, version) })
})
export const DELETE = apiHandler(async (_request: NextRequest, context: Context) => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth
  const { scope, id, where } = await target(context, getWorkspaceActor(auth.session).workspaceOwnerId)
  if (scope !== 'work') throw new ApiError('INVALID_PARAMS')
  await requireWorkManager(auth.session, id)
  const old = await prisma.coverSnapshot.findFirst({ where, select: snapshotFields })
  if (old) {
    const result = await prisma.coverSnapshot.deleteMany({ where: { ...where, version: old.version } })
    if (!result.count) throw new ApiError('CONFLICT')
    await removeSnapshot(where, old.storageKey)
  }
  return NextResponse.json({ url: null })
})
