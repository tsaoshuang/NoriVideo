import { NextRequest, NextResponse } from 'next/server'
import type { FrameosMaterial } from '@prisma/client'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { requireProjectAuthLight, isErrorResponse } from '@/lib/api-auth'
import { getWorkspaceActor, workspaceUserWhere } from '@/lib/collaboration/access'
import { requireCanvasInProject } from '@/lib/canvas/access'
import { resolveCanvasAssetProjectIds } from '@/lib/frameos/project-asset-scope'
import { canvasMaterialWhere } from '@/lib/frameos/canvas-material-scope'
import { assetJson, assetMeta, syncLooks } from '@/lib/frameos/asset-looks'
import { characterVoiceMaterialId, withCharacterVoiceMaterial } from '@/lib/frameos/character-voice-reference'
import { frameosAssetCategoryFromMetadata, frameosCharacterBindingFromMetadata } from '@/lib/frameos/material-category'
import { MAX_MATERIAL_TITLE_LENGTH } from '@/lib/frameos/upload-file-policy'
import { prisma } from '@/lib/prisma'

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const invalid = (message: string): never => {
  throw new ApiError('INVALID_PARAMS', { message })
}
export const POST = apiHandler(
  async (req: NextRequest, ctx: { params: Promise<{ projectId: string; canvasId: string }> }) => {
    const { projectId, canvasId } = await ctx.params
    const auth = await requireProjectAuthLight(projectId, ['canvasWrite', 'assetWrite'])
    if (isErrorResponse(auth)) return auth
    await requireCanvasInProject(canvasId, projectId)
    const { session } = auth,
      actor = getWorkspaceActor(session)
    const input = assetMeta(await req.json()),
      category = text(input.category),
      shared = input.scope === 'shared'
    if (
      !['personal', 'shared'].includes(text(input.scope)) ||
      !['character', 'location', 'prop', 'other'].includes(category)
    )
      invalid('请选择资产类型和保存范围')
    const rows = Array.isArray(input.items) ? input.items.map(assetMeta) : [],
      ids = rows.map((r) => text(r.id))
    if (
      !ids.length ||
      ids.length > 100 ||
      new Set(ids).size !== ids.length ||
      rows.some((r) => !text(r.title) || text(r.title).length > MAX_MATERIAL_TITLE_LENGTH)
    )
      invalid('请选择 1–100 张图片并填写有效名称')
    const group = category === 'character' && input.group === true && ids.length > 1
    const parentId = category === 'character' ? text(input.parentId) : ''
    if (parentId && (ids.length !== 1 || ids.includes(parentId))) invalid('不能嵌套角色或引用自身')
    const projects = await resolveCanvasAssetProjectIds(session, auth.project)
    const users = await prisma.user.findMany({
      where: workspaceUserWhere(actor.workspaceOwnerId),
      select: { id: true },
    })
    const mounted = (await prisma.canvasNode.findMany({ where: { canvasId }, select: { data: true } }))
      .map((n) => text(assetMeta(n.data).materialId))
      .filter(Boolean)
    const access = canvasMaterialWhere(
      users.map((u) => u.id),
      actor.actorId,
      projects,
      canvasId,
      'all',
      mounted,
    )
    const destination = shared ? projectId : 'personal',
      owner = shared ? null : actor.actorId
    const results = await prisma.$transaction(
      async (tx) => {
        const images = await tx.frameosMaterial.findMany({
          where: {
            ...access,
            id: { in: [...ids, ...(parentId ? [parentId] : [])] },
            type: 'image',
            status: 'ready',
            deletedAt: null,
          },
        })
        const source = (id: string) => images.find((m) => m.id === id) ?? invalid('图片不可用，请刷新素材列表')
        const parent = parentId ? source(parentId) : null
        if (
          parent &&
          !parent.personalOwnerId &&
          !actor.isManagement &&
          assetMeta(parent.metadata).assetAuthor !== actor.actorId
        )
          invalid('请先将共享主图另存到个人素材库')
        if (
          parent &&
          (parent.projectId !== destination ||
            parent.personalOwnerId !== owner ||
            parent.userId !== actor.workspaceOwnerId ||
            assetMeta(parent.metadata).lookOf ||
            frameosAssetCategoryFromMetadata(parent.metadata) !== 'character')
        )
          invalid('主图与造型须同属一个素材库')
        const changed = new Map<string, FrameosMaterial>(),
          saved: string[] = []
        const verified = new Map<string, string>()
        async function checkVoice(id: string) {
          if (verified.has(id)) return verified.get(id)!
          const audio = await tx.frameosMaterial.findFirst({
            where: { ...access, id, type: 'audio', deletedAt: null, status: 'ready' },
          })
          if (!audio) throw new ApiError('INVALID_PARAMS', { message: '该音色不可用，请重新选择或取消绑定' })
          if (shared && audio.personalOwnerId && input.shareVoice !== true)
            invalid('共享角色前请确认是否同时共享私人音色')
          const locked = await tx.frameosMaterial.updateMany({
            where: { id, updatedAt: audio.updatedAt, deletedAt: null },
            data: { updatedAt: new Date(Math.max(Date.now(), audio.updatedAt.getTime() + 1)) },
          })
          if (!locked.count) throw new ApiError('CONFLICT')
          let result = id
          if (shared && audio.personalOwnerId) {
            const { durationSeconds } = assetMeta(audio.metadata)
            const copy = await tx.frameosMaterial.create({
              data: {
                userId: actor.workspaceOwnerId,
                projectId,
                ownerName: session.user.name,
                title: audio.title,
                type: 'audio',
                source: 'upload',
                storageKey: audio.storageKey,
                resultUrl: audio.resultUrl,
                metadata: assetJson({ durationSeconds, assetShared: true, assetAuthor: actor.actorId }),
              },
            })
            result = copy.id
          }
          verified.set(id, result)
          verified.set(result, result)
          return result
        }
        for (const [index, row] of rows.entries()) {
          const m = source(ids[index]),
            meta = assetMeta(m.metadata)
          if (text(row.updatedAt) !== m.updatedAt.toISOString())
            throw new ApiError('CONFLICT', { message: '素材已更新，请刷新后重试' })
          const owned = m.personalOwnerId === actor.actorId || (!m.personalOwnerId && meta.assetAuthor === actor.actorId)
          const moving = m.projectId !== destination || m.personalOwnerId !== owner
          if (shared && !owned && (!actor.isManagement || moving)) invalid('只有素材所有者能变更共享范围')
          const copy = !shared && !owned
          if (copy && input.copyOthers !== true) invalid('其他成员的素材只能另存个人副本')
          if (moving && !copy && frameosCharacterBindingFromMetadata(meta)) invalid('请先解除作品角色绑定，再调整素材归属。')
          if (moving && !copy && m.userId !== actor.workspaceOwnerId) invalid('该图片归属无法核实，请刷新素材列表')
          const base = copy ? { width: meta.width, height: meta.height } : meta
          const main = group && index ? changed.get(saved[0])! : parent
          const inherit = !!main && (group || input.voiceMode === 'inherit')
          const voice =
            category !== 'character'
              ? null
              : inherit
                ? characterVoiceMaterialId(main?.metadata)
                : input.voiceMode === 'keep'
                  ? characterVoiceMaterialId(m.metadata)
                  : text(input.voiceId) || null
          const next = withCharacterVoiceMaterial(base, voice ? await checkVoice(voice) : null)
          next.assetCategory = category
          next.assetShared = shared
          if (copy || m.personalOwnerId === actor.actorId) next.assetAuthor = actor.actorId
          if (typeof input.description === 'string') next.assetDescription = input.description.trim().slice(0, 240)
          if (category !== 'character') {
            delete next.characterId
            delete next.characterName
          }
          if (main) {
            next.lookOf = main.id
            next.lookVoice = inherit ? 'inherit' : 'independent'
          } else {
            delete next.lookOf
            delete next.lookVoice
          }
          const data = { title: text(row.title), metadata: assetJson(next) }
          let result: FrameosMaterial
          if (copy) {
            // Only an explicit personal copy of a teammate's asset gets a new image ID.
            result = await tx.frameosMaterial.create({
              data: {
                ...data,
                projectId: destination,
                userId: actor.workspaceOwnerId,
                personalOwnerId: owner,
                ownerName: session.user.name,
                type: 'image',
                source: 'upload',
                storageKey: m.storageKey,
                resultUrl: m.resultUrl,
              },
            })
          } else {
            const update = await tx.frameosMaterial.updateMany({
              where: { id: m.id, updatedAt: m.updatedAt, deletedAt: null, projectId: m.projectId, personalOwnerId: m.personalOwnerId },
              data: { ...data, projectId: destination, personalOwnerId: owner },
            })
            if (!update.count) throw new ApiError('CONFLICT')
            result = await tx.frameosMaterial.findUniqueOrThrow({ where: { id: m.id } })
          }
          saved.push(result.id)
          changed.set(result.id, result)
        }
        for (const id of saved) {
          const m = changed.get(id)!
          const original = images.find(image => image.id === id)
          if (original && original.projectId !== m.projectId) {
            // A single-image move must not publish other private looks or leave dangling links.
            for (const child of await syncLooks(tx, original, null, true)) changed.set(child.id,child)
          }
          for (const child of await syncLooks(
            tx,
            m,
            characterVoiceMaterialId(m.metadata),
            category !== 'character' || !!assetMeta(m.metadata).lookOf,
          ))
            changed.set(child.id, child)
        }
        return {
          saved,
          changes: [...changed.values()].map((m) => ({ id: m.id, metadata: m.metadata, title: m.title })),
        }
      },
      { timeout: 20000, isolationLevel: 'Serializable' },
    )
    return NextResponse.json(results)
  },
)
