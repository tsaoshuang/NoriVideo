import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { requireProjectAuthLight, isErrorResponse } from '@/lib/api-auth'
import { getWorkspaceActor, workspaceUserWhere } from '@/lib/collaboration/access'
import { requireCanvasInProject } from '@/lib/canvas/access'
import { resolveCanvasAssetProjectIds } from '@/lib/frameos/project-asset-scope'
import { canvasMaterialWhere } from '@/lib/frameos/canvas-material-scope'
import { assetJson, assetMeta } from '@/lib/frameos/asset-looks'
import { INHERITED_FROM_KEY } from '@/lib/frameos/material-inherit'
import { supersededByMaterialId } from '@/lib/frameos/material-supersede'
import { canvasReplacementBlock } from '@/lib/frameos/canvas-replacement'
import { validateCharacterAudioFile } from '@/lib/frameos/character-voice-reference'
import { assertUploadContentLength, detectAudioMagicFormat, normalizeFrameosImageUpload, storeFrameosMaterialObject, withMaterialUploadPermit } from '@/lib/frameos/material-upload'
import { isImageUpload, MAX_MATERIAL_FILE_BYTES } from '@/lib/frameos/upload-file-policy'
import { readRequestFormData } from '@/lib/http/request-form-data'
import { ensureMediaObjectFromStorageKey } from '@/lib/media/service'
import { probeReplacementAudio } from '@/lib/media/duration-probe'
import { prisma } from '@/lib/prisma'

async function decode(file: File, audio: boolean) {
  if (audio) {
    const error = validateCharacterAudioFile(file)
    if (error) throw new ApiError('INVALID_PARAMS', {message:error})
    const body = Buffer.from(await file.arrayBuffer())
    const format = detectAudioMagicFormat(body)
    const durationSeconds = format && await probeReplacementAudio(body)
    if (!format || !durationSeconds) throw new ApiError('INVALID_PARAMS', {message:'无法读取音频，请使用有效的音频文件。'})
    return { ...format, body, details: { durationSeconds } }
  }
  if (!isImageUpload(file) || !file.size || file.size > MAX_MATERIAL_FILE_BYTES) throw new ApiError('INVALID_PARAMS', {message:'请选择 200 MB 以内的图片。'})
  const image = await normalizeFrameosImageUpload(Buffer.from(await file.arrayBuffer()))
  return { ...image, details: {width:image.width, height:image.height} }
}

export const POST = apiHandler(async (req:NextRequest, ctx:{params:Promise<{projectId:string;canvasId:string}>}) => {
  const {projectId,canvasId} = await ctx.params
  const auth = await requireProjectAuthLight(projectId,['canvasWrite','assetWrite'])
  if (isErrorResponse(auth)) return auth
  await requireCanvasInProject(canvasId,projectId)
  const actor = getWorkspaceActor(auth.session)
  const projects = await resolveCanvasAssetProjectIds(auth.session,auth.project)
  const users = await prisma.user.findMany({where:workspaceUserWhere(actor.workspaceOwnerId),select:{id:true}})
  const access = canvasMaterialWhere(users.map(u=>u.id),actor.actorId,projects,canvasId)
  assertUploadContentLength(req)
  return withMaterialUploadPermit(async () => {
    const form = await readRequestFormData(req,{fileSizeLabel:'200MB'})
    const id = String(form.get('id') || '')
    const file = form.get('file')
    if (!id || !(file instanceof File)) throw new ApiError('INVALID_PARAMS')
    const current = await prisma.frameosMaterial.findFirst({where:{...access,id,status:'ready',deletedAt:null}})
    if (!current || supersededByMaterialId(current.metadata)) throw new ApiError('NOT_FOUND')
    const meta = assetMeta(current.metadata)
    const canEdit = current.personalOwnerId === actor.actorId || (!current.personalOwnerId && (actor.isManagement || meta.assetAuthor === actor.actorId))
    const blocked = canvasReplacementBlock({...current, canEdit})
    if (blocked) throw new ApiError('FORBIDDEN',{message:blocked})
    if (!['audio','image'].includes(current.type) || current.type !== form.get('type')) throw new ApiError('INVALID_PARAMS')
    const conflict = () => new ApiError('CONFLICT',{message:'素材或画布已变更，请刷新后重试。'})
    if (current.updatedAt.toISOString() !== form.get('updatedAt')) throw conflict()
    const audio = current.type === 'audio'
    const incoming = await decode(file,audio)
    const storageKey = await storeFrameosMaterialObject(incoming.body,actor.workspaceOwnerId,incoming.extension,incoming.contentType)
    const details = {...incoming.details, originalName:file.name, mimeType:incoming.contentType,sizeBytes:incoming.body.length}
    const media = await ensureMediaObjectFromStorageKey(storageKey, {mimeType:details.mimeType,sizeBytes:details.sizeBytes,
      ...('durationSeconds' in details && details.durationSeconds ? {durationMs:Math.round(details.durationSeconds*1000)} : {width:details.width,height:details.height})})
    for (const key of ['seedancePrivateAsset',INHERITED_FROM_KEY,'width','height','durationSeconds']) delete meta[key]
    // Only update live references to this exact ID. Old media objects and snapshots stay intact.
    const result = await prisma.$transaction(async tx => {
      const saved = await tx.frameosMaterial.updateMany({where:{...access,id,updatedAt:current.updatedAt,deletedAt:null,status:'ready'},
        data:{source:current.source === 'toolbox' ? 'toolbox' : 'upload',storageKey,resultUrl:media.url,metadata:assetJson({...meta,...details})}})
      if (!saved.count) throw conflict()
      const matches = await tx.canvasNode.findMany({where:{canvas:{project:{userId:actor.workspaceOwnerId,deletedAt:null}},
        OR:[{data:{path:'$.materialId',equals:id}},...(audio?[{data:{path:'$.sourceMetadata.voiceMaterialId',equals:id}}]:[])]},
        select:{id:true,canvasId:true,data:true,updatedAt:true,status:true,mediaObjectId:true},orderBy:{canvasId:'asc'},take:2001})
      if (matches.length>2000) throw new ApiError('CONFLICT',{message:'引用节点过多，请联系管理员分批处理。'})
      const canvases = new Set(matches.map(n=>n.canvasId))
      for (const key of canvases) await tx.canvas.update({where:{id:key},data:{revision:{increment:1}}})
      for (const node of matches) {
        const data = assetMeta(node.data)
        const direct = data.materialId === id
        const source = assetMeta(data.sourceMetadata)
        if (direct) {
          if (node.status === 'RUNNING') throw new ApiError('CONFLICT',{message:'素材节点正在生成，请完成后再替换。'})
          data.contentUrl = media.url
          data[audio?'audioUrl':'imageUrl'] = media.url
          delete data.posterUrl
          delete source.seedancePrivateAsset
          delete source[INHERITED_FROM_KEY]
          Object.assign(source,details)
        } else source.voiceFileRevision = media.publicId
        data.sourceMetadata = source
        const updated = await tx.canvasNode.updateMany({where:{id:node.id,canvasId:node.canvasId,updatedAt:node.updatedAt},
          data:{data:assetJson(data),...(direct && node.mediaObjectId ? {mediaObjectId:media.id}:{})}})
        if (!updated.count) throw conflict()
      }
      return {refresh:canvases.has(canvasId), nodes:matches.filter(n=>n.canvasId===canvasId).length}
    },{timeout:30000,isolationLevel:'Serializable'})
    return NextResponse.json(result)
  },req.signal)
})
