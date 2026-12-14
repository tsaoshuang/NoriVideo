import { syncLooks } from '@/lib/frameos/asset-looks'
import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserPermission } from '@/lib/api-auth'
import { projectReadWhere } from '@/lib/collaboration/access'
import { getWorkspaceActor } from '@/lib/collaboration/access'
import { canActorAccessMaterial, PERSONAL_MATERIAL_PROJECT_ID } from '@/lib/frameos/material-ownership'
import { ACCOUNT_MATERIAL_PROJECT_IDS, requireMaterialProjectAccess } from '@/lib/frameos/material-access'
import {
  canvasMaterialReferenceConflictMessage,
  findCanvasMaterialReferences,
} from '@/lib/canvas/material-reference-guard'
import { prisma } from '@/lib/prisma'
import type { Prisma } from '@prisma/client'
import {
  frameosAssetCategoryFromMetadata,
  frameosCharacterBindingFromMetadata,
  isFrameosAssetCategory,
  withFrameosAssetCategory,
  withFrameosCharacterBinding,
} from '@/lib/frameos/material-category'
import { MAX_MATERIAL_TITLE_LENGTH } from '@/lib/frameos/upload-file-policy'
import { characterVoiceMaterialId, withCharacterVoiceMaterial } from '@/lib/frameos/character-voice-reference'
import { assertCharacterVoiceNotBound } from '@/lib/frameos/character-voice-service'
import { isUserManagedMaterial } from '@/lib/frameos/material-inherit'
import { materialNodeSyncPatch } from '@/lib/canvas/material-node-sync'
import { syncMaterialToCanvasNodes } from '@/lib/canvas/sync-material-to-canvas-nodes'

export const PATCH = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ materialId: string }> },
) => {
  const authResult = await requireUserPermission(['assetWrite'])
  if (isErrorResponse(authResult)) return authResult
  const { session } = authResult
  const { materialId } = await context.params

  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError('INVALID_PARAMS', { message: '素材更新请求无效。' })
  }
  const title = typeof body.title === 'string' ? body.title.replace(/\s+/g, ' ').trim() : null
  if (body.title !== undefined && (!title || title.length > MAX_MATERIAL_TITLE_LENGTH)) {
    throw new ApiError('INVALID_PARAMS', { message: `素材名称须为 1–${MAX_MATERIAL_TITLE_LENGTH} 个字符。` })
  }
  if (body.assetCategory !== undefined && !isFrameosAssetCategory(body.assetCategory)) {
    throw new ApiError('INVALID_PARAMS', { message: '素材归类无效。' })
  }
  if (body.characterId !== undefined && body.characterId !== null && typeof body.characterId !== 'string') {
    throw new ApiError('INVALID_PARAMS', { message: '项目角色绑定无效。' })
  }
  if (body.voiceMaterialId !== undefined && body.voiceMaterialId !== null && (typeof body.voiceMaterialId !== 'string' || !body.voiceMaterialId.trim() || body.voiceMaterialId.length > 191)) {
    throw new ApiError('INVALID_PARAMS', { message: '音色素材 ID 无效。' })
  }

  const updated = await prisma.$transaction(async (tx) => {
    const actor = getWorkspaceActor(session)
    const material = await tx.frameosMaterial.findFirst({
      where: { id: materialId, userId: actor.workspaceOwnerId },
    })
    if (!material || !canActorAccessMaterial(session, material)) throw new ApiError('NOT_FOUND')
    await requireMaterialProjectAccess(tx, session, material.projectId)
    const requestedProjectId = typeof body.projectId === 'string' ? body.projectId.trim() : null
    if (body.projectId !== undefined && (!requestedProjectId || requestedProjectId.length > 191)) {
      throw new ApiError('INVALID_PARAMS', { message: '素材项目归属无效。' })
    }
    const projectId = requestedProjectId || material.projectId
    const targetProjectId = projectId
    if (requestedProjectId === PERSONAL_MATERIAL_PROJECT_ID && material.projectId !== PERSONAL_MATERIAL_PROJECT_ID) {
      if (material.type !== 'image' || ACCOUNT_MATERIAL_PROJECT_IDS.has(material.projectId) || (material.metadata as Record<string,unknown> | null)?.assetAuthor !== actor.actorId) {
        throw new ApiError('FORBIDDEN', { message: '只能收回本人共享的项目图片。' })
      }
    }
    if (projectId !== material.projectId) {
      const personalCreator = material.personalOwnerId === actor.actorId
      if (!personalCreator && (material.personalOwnerId || !isUserManagedMaterial(material))) {
        throw new ApiError('FORBIDDEN', {
          message: material.personalOwnerId
            ? '只有个人素材的创建者可以更改项目归属。'
            : '项目生成的素材归属由对应工作流管理，只有上传或继承的素材可以手动变更位置。',
        })
      }
      await requireMaterialProjectAccess(tx, session, projectId)
      if (projectId !== PERSONAL_MATERIAL_PROJECT_ID && material.type === 'audio') {
        const boundVoice = await tx.frameosMaterial.findFirst({
          where: {
            userId: actor.workspaceOwnerId, deletedAt: null, type: 'image',
            metadata: { path: '$.voiceMaterialId', equals: material.id },
            projectId: { notIn: [targetProjectId, PERSONAL_MATERIAL_PROJECT_ID, ...ACCOUNT_MATERIAL_PROJECT_IDS] },
          },
          select: { title: true },
        })
        if (boundVoice) throw new ApiError('CONFLICT', { message: `该音色仍被角色「${boundVoice.title || '未命名角色'}」绑定，请先解除绑定再调整归属。` })
      }
      if (frameosCharacterBindingFromMetadata(material.metadata)) {
        throw new ApiError('CONFLICT', { message: '请先解除作品角色绑定，再调整素材归属。' })
      }
      const movedVoiceId = !personalCreator && targetProjectId !== PERSONAL_MATERIAL_PROJECT_ID && material.type === 'image' ? characterVoiceMaterialId(material.metadata) : null
      if (movedVoiceId) {
        const voice = await tx.frameosMaterial.findFirst({
          where: { id: movedVoiceId, userId: actor.workspaceOwnerId, type: 'audio', deletedAt: null },
          select: { projectId: true, title: true },
        })
        if (voice && voice.projectId !== PERSONAL_MATERIAL_PROJECT_ID && !ACCOUNT_MATERIAL_PROJECT_IDS.has(voice.projectId) && voice.projectId !== targetProjectId) {
          throw new ApiError('CONFLICT', { message: `该角色图片绑定的音色「${voice.title || '未命名音色'}」不在目标位置，请先解除音色绑定，或把音色一并移到目标位置。` })
        }
      }
    }
    const sharingPersonalMaterial = material.projectId === PERSONAL_MATERIAL_PROJECT_ID && targetProjectId !== PERSONAL_MATERIAL_PROJECT_ID
    const previousVoiceId = characterVoiceMaterialId(material.metadata)
    const sharedVoice = sharingPersonalMaterial && material.type === 'image' && previousVoiceId
      ? await tx.frameosMaterial.findFirst({
        where: {
          id: previousVoiceId, userId: actor.workspaceOwnerId, type: 'audio', status: 'ready', deletedAt: null,
          projectId: { in: [targetProjectId, ...ACCOUNT_MATERIAL_PROJECT_IDS] },
        },
        select: { id: true },
      })
      : null
    const shareClearedVoice = Boolean(previousVoiceId && sharingPersonalMaterial && material.type === 'image' && !sharedVoice)

    if (body.restore === true && !material.deletedAt) return { material, projectName: null, shareClearedVoice: false, metadataChanged: false }
    if (body.restore !== true && material.deletedAt) throw new ApiError('NOT_FOUND')

    const requestedCharacterId = typeof body.characterId === 'string' ? body.characterId.trim() : ''
    const nextCategory = body.assetCategory !== undefined
      ? body.assetCategory
      : frameosAssetCategoryFromMetadata(material.metadata)
    let characterBinding: { characterId: string; characterName: string | null } | null = null
    if (requestedCharacterId) {
      if (ACCOUNT_MATERIAL_PROJECT_IDS.has(targetProjectId) || targetProjectId === PERSONAL_MATERIAL_PROJECT_ID || nextCategory !== 'character') {
        throw new ApiError('INVALID_PARAMS', { message: '只有项目内的角色素材才能绑定项目角色。' })
      }
      const character = await tx.novelPromotionCharacter.findFirst({
        where: {
          id: requestedCharacterId,
          novelPromotionProject: { projectId: targetProjectId },
        },
        select: { id: true, name: true },
      })
      if (!character) throw new ApiError('NOT_FOUND')
      characterBinding = { characterId: character.id, characterName: character.name }
    } else if (body.characterId === undefined && nextCategory === 'character') {
      characterBinding = frameosCharacterBindingFromMetadata(material.metadata)
    }

    let nextMetadata = body.assetCategory !== undefined || body.characterId !== undefined
      ? withFrameosCharacterBinding(
          withFrameosAssetCategory(material.metadata, nextCategory),
          nextCategory === 'character' ? characterBinding : null,
        )
      : null
    if (body.voiceMaterialId !== undefined) {
      if (material.type !== 'image' || nextCategory !== 'character') {
        throw new ApiError('INVALID_PARAMS', { message: '只有角色图片资产可以设置音色。' })
      }
      const voiceId = typeof body.voiceMaterialId === 'string' ? body.voiceMaterialId.trim() : null
      if (voiceId) {
        const voice = await tx.frameosMaterial.findFirst({
          where: {
            id: voiceId, userId: actor.workspaceOwnerId, type: 'audio', status: 'ready', deletedAt: null,
            projectId: { in: [targetProjectId, PERSONAL_MATERIAL_PROJECT_ID, ...ACCOUNT_MATERIAL_PROJECT_IDS] },
            OR: [{ personalOwnerId: null }, { personalOwnerId: actor.actorId }],
          },
          select: { id: true, updatedAt: true },
        })
        if (!voice) throw new ApiError('NOT_FOUND', { message: '音色不存在、已删除或不属于当前作品。' })
        // Serialize binding against deletion: deletion's updatedAt guard must
        // fail if a role acquired this voice after the reference scan.
        const previousTime = voice.updatedAt instanceof Date ? voice.updatedAt.getTime() : 0
        const locked = await tx.frameosMaterial.updateMany({
          where: { id: voice.id, type: 'audio', status: 'ready', deletedAt: null },
          data: { updatedAt: new Date(Math.max(Date.now(), previousTime + 1)) },
        })
        if (locked.count !== 1) throw new ApiError('CONFLICT', { message: '音色已被删除或正在变更，请重新选择。' })
      }
      nextMetadata = withCharacterVoiceMaterial(nextMetadata || material.metadata, voiceId)
      if (nextMetadata.lookOf) nextMetadata.lookVoice = 'independent'
    } else if (nextMetadata && nextCategory !== 'character') {
      nextMetadata = withCharacterVoiceMaterial(nextMetadata, null)
    }
    const nextMetadataForScope = projectId !== material.projectId && !nextMetadata ? { ...(material.metadata as Record<string,unknown>|null) } : nextMetadata
    nextMetadata = nextMetadataForScope
    if (nextMetadata && (nextCategory !== 'character' || projectId !== material.projectId)) {
      delete nextMetadata.lookOf
      delete nextMetadata.lookVoice
    }
    if (shareClearedVoice && body.voiceMaterialId === undefined) throw new ApiError('CONFLICT', {message:'该角色绑定了私人音色，请在画布「设置资产」中确认共享音色，或先解绑音色。'})
    if (nextMetadata && projectId !== material.projectId && material.type === 'image') {
      if (sharingPersonalMaterial) nextMetadata.assetAuthor = actor.actorId
      nextMetadata.assetShared = targetProjectId !== PERSONAL_MATERIAL_PROJECT_ID
    }

    const result = await tx.frameosMaterial.updateMany({
      where: {
        id: material.id,
        userId: actor.workspaceOwnerId,
        projectId: material.projectId,
        updatedAt: material.updatedAt,
        ...(body.restore === true ? { deletedAt: material.deletedAt } : { deletedAt: null }),
      },
      data: body.restore === true
        ? { deletedAt: null, deletedById: null }
        : {
            ...(title ? { title } : {}),
          ...(requestedProjectId ? {
            projectId: targetProjectId,
            personalOwnerId: targetProjectId === PERSONAL_MATERIAL_PROJECT_ID ? actor.actorId : null,
          } : {}),
            ...(typeof body.isFavorited === 'boolean' ? { isFavorited: body.isFavorited } : {}),
            ...(nextMetadata ? {
              metadata: JSON.parse(JSON.stringify(nextMetadata)) as Prisma.InputJsonValue,
            } : {}),
          },
    })
    if (result.count !== 1) {
      throw new ApiError('CONFLICT', { message: '素材已发生变化，请刷新后重试。' })
    }
    const nextMaterial = await tx.frameosMaterial.findFirst({
      where: { id: material.id, userId: actor.workspaceOwnerId, ...(body.restore === true ? {} : { deletedAt: null }) },
    })
    if (!nextMaterial) throw new ApiError('NOT_FOUND')
    const project = ACCOUNT_MATERIAL_PROJECT_IDS.has(nextMaterial.projectId) || nextMaterial.projectId === PERSONAL_MATERIAL_PROJECT_ID
      ? null
      : await tx.project.findFirst({
        where: projectReadWhere(session, nextMaterial.projectId),
        select: { id: true, name: true },
      })

    if (material.type === 'image' && (nextMetadata || projectId !== material.projectId)) {
      const nextVoice = characterVoiceMaterialId(nextMaterial.metadata)
      if (nextVoice !== previousVoiceId || projectId !== material.projectId || nextCategory !== 'character') {
        await syncLooks(tx,material,nextVoice,projectId !== material.projectId || nextCategory !== 'character')
      }
    }
    if (material.type === 'audio' && characterBinding) {
      const voiceMedia = material.storageKey
        ? await tx.mediaObject.findUnique({ where: { storageKey: material.storageKey }, select: { id: true } })
        : null
      await tx.novelPromotionCharacter.update({
        where: { id: characterBinding.characterId },
        data: {
          voiceType: 'uploaded',
          voiceId: null,
          customVoiceUrl: material.resultUrl || material.storageKey,
          customVoiceMediaId: voiceMedia?.id || null,
        },
      })
    }
    return { material: nextMaterial, projectName: project?.name || null, shareClearedVoice, metadataChanged: Boolean(nextMetadata) }
  })
  const syncPatch = body.restore === true ? null : materialNodeSyncPatch(updated.material, {
    title: Boolean(title),
    metadata: updated.metadataChanged,
  })
  const canvasSync = syncPatch
    ? await syncMaterialToCanvasNodes({
      workspaceOwnerId: getWorkspaceActor(session).workspaceOwnerId,
      material: updated.material,
      patch: syncPatch,
    })
    : null
  return NextResponse.json({
    success: true,
    canvasSync,
    voiceCleared: updated.shareClearedVoice,
    message: updated.shareClearedVoice ? '素材已共享到项目。原私人音色不可被其他成员访问，已解除角色卡音色绑定；音频文件仍保留在个人素材中。' : null,
    material: {
      ...updated.material,
      canEdit: !updated.material.personalOwnerId || updated.material.personalOwnerId === getWorkspaceActor(session).actorId,
      personal: updated.material.personalOwnerId === getWorkspaceActor(session).actorId
        && updated.material.projectId === PERSONAL_MATERIAL_PROJECT_ID,
      projectName: updated.material.projectId === PERSONAL_MATERIAL_PROJECT_ID ? '个人素材'
        : ACCOUNT_MATERIAL_PROJECT_IDS.has(updated.material.projectId) ? '账号素材'
          : updated.projectName || '项目素材',
    },
  })
})

export const DELETE = apiHandler(async (
  _request: NextRequest,
  context: { params: Promise<{ materialId: string }> },
) => {
  const authResult = await requireUserPermission(['assetWrite'])
  if (isErrorResponse(authResult)) return authResult
  const { session } = authResult
  const { materialId } = await context.params

  const trashed = await prisma.$transaction(async (tx) => {
    const actor = getWorkspaceActor(session)
    const material = await tx.frameosMaterial.findFirst({
      where: { id: materialId, userId: actor.workspaceOwnerId },
    })
    if (!material || !canActorAccessMaterial(session, material)) throw new ApiError('NOT_FOUND')
    await requireMaterialProjectAccess(tx, session, material.projectId)
    if (material.deletedAt) return material
    if (!isUserManagedMaterial(material)) {
      throw new ApiError('FORBIDDEN', { message: '这里只能删除本地上传或继承的素材；项目产物请在对应工作流中管理。' })
    }
    if (material.type === 'audio') await assertCharacterVoiceNotBound(tx, actor.workspaceOwnerId, [material.id])

    const references = await findCanvasMaterialReferences(tx, actor.workspaceOwnerId, material, { includeHistory: false })
    if (references.referenced) {
      const { currentCanvases, workflowTemplates } = references.counts
      throw new ApiError('CONFLICT', {
        message: canvasMaterialReferenceConflictMessage(references.counts),
        materialId: material.id,
        referenceCounts: { currentCanvases, workflowTemplates },
      })
    }

    const result = await tx.frameosMaterial.updateMany({
      where: {
        id: material.id,
        userId: actor.workspaceOwnerId,
        projectId: material.projectId,
        source: material.source,
        updatedAt: material.updatedAt,
        deletedAt: null,
      },
      data: {
        deletedAt: new Date(),
        deletedById: actor.actorId,
        isFavorited: false,
      },
    })
    if (result.count !== 1) {
      throw new ApiError('CONFLICT', { message: '素材已发生变化，请刷新后重试。' })
    }
    const nextMaterial = await tx.frameosMaterial.findFirst({
      where: { id: material.id, userId: actor.workspaceOwnerId },
    })
    if (!nextMaterial) throw new ApiError('NOT_FOUND')
    return nextMaterial
  })

  return NextResponse.json({ success: true, materialId: trashed.id, trashed: true })
})
