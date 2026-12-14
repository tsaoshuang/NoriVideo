import { type Job } from 'bullmq'
import { prisma } from '@/lib/prisma'
import { CHARACTER_ASSET_IMAGE_RATIO, LOCATION_IMAGE_RATIO, PROP_IMAGE_RATIO } from '@/lib/constants'
import { type TaskJobData } from '@/lib/task/types'
import { encodeImageUrls } from '@/lib/contracts/image-urls-contract'
import {
  assertTaskActive,
  getProjectModels,
  getUserModels,
  resolveImageSourceFromGeneration,
  stripLabelBar,
  uploadImageSourceToCos,
} from '../utils'
import {
  normalizeReferenceImagesForGeneration,
  normalizeToOriginalMediaUrl,
  normalizeToBase64ForGeneration,
} from '@/lib/media/outbound-image'
import {
  type LocationAvailableSlot,
  stringifyLocationAvailableSlots,
} from '@/lib/location-available-slots'
import {
  AnyObj,
  parseImageUrls,
  pickFirstString,
  resolveNovelData,
} from './image-task-handler-shared'
import { createScopedLogger } from '@/lib/logging/core'
import {
  buildCharacterDescriptionFields,
  generateModifiedAssetDescription,
  readIndexedDescription,
} from './modify-description-sync'
import { refreshProjectPanelReferenceAssets } from '@/lib/novel-promotion/refresh-panel-reference-assets'
import { registerFrameosMaterial } from '@/lib/frameos/material-service'

const logger = createScopedLogger({ module: 'worker.modify-asset-image' })

interface LocationImageRecord {
  id: string
  locationId: string
  description: string | null
  availableSlots?: string | null
  imageUrl: string | null
  previousDescription: string | null
  location: {
    name: string
  } | null
}

export async function handleModifyAssetImageTask(job: Job<TaskJobData>) {
  const payload = (job.data.payload || {}) as AnyObj
  const type = payload.type
  const modifyPrompt = payload.modifyPrompt

  if (!type || !modifyPrompt) {
    throw new Error('modify task missing type/modifyPrompt')
  }

  const projectModels = await getProjectModels(job.data.projectId, job.data.userId)
  // BILL-057: Pin imageModel to the billed payload value to eliminate TOCTOU drift against live DB config
  const editModel = pickFirstString(payload.imageModel, projectModels.editModel)
  if (!editModel) throw new Error('Edit model not configured')

  // 从 payload.generationOptions 读取 resolution（由 route 层 buildImageBillingPayload 注入）
  // 与老版本 getModelResolution 等价，但数据来源改为 capabilityDefaults/capabilityOverrides 体系
  const generationOptions = payload.generationOptions as Record<string, unknown> | undefined
  const resolution = typeof generationOptions?.resolution === 'string'
    ? generationOptions.resolution
    : undefined
  const modifyInstruction = typeof modifyPrompt === 'string' ? modifyPrompt.trim() : ''

  if (type === 'character') {
    const appearanceId = pickFirstString(payload.appearanceId, job.data.targetId)
    if (!appearanceId) throw new Error('character appearance id missing')

    const appearance = await prisma.characterAppearance.findFirst({
      where: {
        id: appearanceId,
        character: { novelPromotionProject: { projectId: job.data.projectId } },
      },
      include: { character: true },
    })
    if (!appearance) throw new Error('Character appearance not found')

    const imageIndex = Number(payload.imageIndex ?? appearance.selectedIndex ?? 0)
    const imageUrls = parseImageUrls(appearance.imageUrls, 'characterAppearance.imageUrls')
    const currentKey = imageUrls[imageIndex] || appearance.imageUrl
    if (!currentKey) throw new Error('No image to modify')
    const currentUrl = await normalizeToOriginalMediaUrl(currentKey)

    const requiredReference = await stripLabelBar(currentUrl)
    const extraReferenceInputs: string[] = []
    if (Array.isArray(payload.extraImageUrls)) {
      for (const url of payload.extraImageUrls) {
        if (typeof url === 'string' && url.trim().length > 0) {
          extraReferenceInputs.push(url.trim())
        }
      }
    }
    const normalizedExtras = await normalizeReferenceImagesForGeneration(extraReferenceInputs)
    const referenceImages = Array.from(new Set([requiredReference, ...normalizedExtras]))
    const currentDescription = readIndexedDescription({
      descriptions: appearance.descriptions,
      fallbackDescription: appearance.description,
      index: imageIndex,
    })

    const prompt = `请根据以下指令修改图片，保持人物核心特征一致：\n${modifyInstruction}`
    const source = await resolveImageSourceFromGeneration(job, {
      userId: job.data.userId,
      modelId: editModel,
      prompt,
      options: {
        referenceImages,
        aspectRatio: CHARACTER_ASSET_IMAGE_RATIO,
        ...(resolution ? { resolution } : {}),
      },
    })

    const cosKey = await uploadImageSourceToCos(source, 'character-modify', appearance.id)
    await registerFrameosMaterial({
      userId: job.data.userId,
      projectId: job.data.projectId,
      title: `${appearance.character.name} · ${appearance.changeReason || '形象'} · 改图 ${imageIndex + 1}`,
      type: 'image',
      source: 'creative',
      storageKey: cosKey,
      metadata: {
        taskId: job.data.taskId,
        originType: 'character-modify',
        originId: appearance.id,
        imageIndex,
        prompt: modifyInstruction,
      },
    })

    while (imageUrls.length <= imageIndex) imageUrls.push('')
    imageUrls[imageIndex] = cosKey

    const selectedIndex = appearance.selectedIndex
    const shouldUpdateMain = selectedIndex === imageIndex || (selectedIndex === null && imageIndex === 0) || imageUrls.length === 1

    let descriptionFields: { description: string; descriptions: string } | null = null
    if (currentDescription && modifyInstruction) {
      try {
        const userModels = await getUserModels(job.data.userId)
        const analysisModel = userModels.analysisModel
        if (analysisModel) {
          const nextDescription = await generateModifiedAssetDescription({
            userId: job.data.userId,
            model: analysisModel,
            locale: job.data.locale,
            type: 'character',
            currentDescription,
            modifyInstruction,
            referenceImages: normalizedExtras,
            projectId: job.data.projectId,
          })
          descriptionFields = buildCharacterDescriptionFields({
            descriptions: appearance.descriptions,
            fallbackDescription: appearance.description,
            index: imageIndex,
            nextDescription: nextDescription.prompt,
          })
        }
      } catch (err) {
        logger.warn({ message: '项目角色描述同步失败，不影响改图结果', details: { error: String(err) } })
      }
    }

    await assertTaskActive(job, 'persist_character_modify')
    await prisma.characterAppearance.update({
      where: { id: appearance.id },
      data: {
        previousImageUrl: appearance.imageUrl || null,
        previousImageUrls: appearance.imageUrls,
        previousDescription: appearance.description || null,
        previousDescriptions: appearance.descriptions || null,
        imageUrls: encodeImageUrls(imageUrls),
        imageUrl: shouldUpdateMain ? cosKey : appearance.imageUrl,
        ...(descriptionFields || {}),
      },
    })
    await refreshProjectPanelReferenceAssets({
      projectId: job.data.projectId,
      episodeId: job.data.episodeId,
    })

    return { type, appearanceId: appearance.id, imageIndex, imageUrl: cosKey }
  }

  if (type === 'location' || type === 'prop') {
    const locationImageId = pickFirstString(payload.locationImageId, job.data.targetId)
    let locationImage: LocationImageRecord | null = locationImageId
      ? await prisma.locationImage.findFirst({
        where: {
          id: locationImageId,
          location: { novelPromotionProject: { projectId: job.data.projectId } },
        },
        include: { location: true },
      }) as unknown as LocationImageRecord | null
      : null

    const payloadLocationId = typeof payload.locationId === 'string' ? payload.locationId : null
    if (!locationImage && payloadLocationId) {
      locationImage = await prisma.locationImage.findFirst({
        where: {
          locationId: payloadLocationId,
          imageIndex: Number(payload.imageIndex ?? 0),
          location: { novelPromotionProject: { projectId: job.data.projectId } },
        },
        include: { location: true },
      }) as unknown as LocationImageRecord | null
    }

    if (!locationImage || !locationImage.imageUrl) {
      throw new Error('Location image not found')
    }

    const currentUrl = await normalizeToOriginalMediaUrl(locationImage.imageUrl)

    const requiredReference = await stripLabelBar(currentUrl)
    const extraReferenceInputs: string[] = []
    if (Array.isArray(payload.extraImageUrls)) {
      for (const url of payload.extraImageUrls) {
        if (typeof url === 'string' && url.trim().length > 0) {
          extraReferenceInputs.push(url.trim())
        }
      }
    }
    const normalizedExtras = await normalizeReferenceImagesForGeneration(extraReferenceInputs)
    const referenceImages = Array.from(new Set([requiredReference, ...normalizedExtras]))

    const isProp = type === 'prop'
    const prompt = isProp
      ? `请根据以下指令修改道具图片，保持道具主体、结构和关键材质一致：\n${modifyInstruction}`
      : `请根据以下指令修改场景图片，保持整体风格一致：\n${modifyInstruction}`
    const aspectRatio = isProp ? PROP_IMAGE_RATIO : LOCATION_IMAGE_RATIO
    const source = await resolveImageSourceFromGeneration(job, {
      userId: job.data.userId,
      modelId: editModel,
      prompt,
      options: {
        referenceImages,
        aspectRatio,
        ...(resolution ? { resolution } : {}),
      },
    })

    const cosKey = await uploadImageSourceToCos(source, isProp ? 'prop-modify' : 'location-modify', locationImage.id)
    await registerFrameosMaterial({
      userId: job.data.userId,
      projectId: job.data.projectId,
      title: `${locationImage.location?.name || (isProp ? '物品' : '环境')} · 改图`,
      type: 'image',
      source: 'creative',
      storageKey: cosKey,
      metadata: {
        taskId: job.data.taskId,
        originType: isProp ? 'prop-modify' : 'location-modify',
        originId: locationImage.id,
        prompt: modifyInstruction,
      },
    })

    let extractedDescription: {
      prompt: string
      availableSlots: LocationAvailableSlot[]
    } | null = null
    if (locationImage.description && modifyInstruction) {
      try {
        const userModels = await getUserModels(job.data.userId)
        const analysisModel = userModels.analysisModel
        if (analysisModel) {
          extractedDescription = await generateModifiedAssetDescription({
            userId: job.data.userId,
            model: analysisModel,
            locale: job.data.locale,
            type: isProp ? 'prop' : 'location',
            currentDescription: locationImage.description,
            modifyInstruction,
            referenceImages: normalizedExtras,
            locationName: locationImage.location?.name || '场景',
            propName: isProp ? (locationImage.location?.name || '道具') : undefined,
            projectId: job.data.projectId,
          })
        }
      } catch (err) {
        logger.warn({ message: isProp ? '项目道具描述同步失败，不影响改图结果' : '项目场景描述同步失败，不影响改图结果', details: { error: String(err) } })
      }
    }

    await assertTaskActive(job, isProp ? 'persist_prop_modify' : 'persist_location_modify')
    await prisma.locationImage.update({
      where: { id: locationImage.id },
      data: {
        previousImageUrl: locationImage.imageUrl,
        previousDescription: locationImage.description || null,
        imageUrl: cosKey,
        ...(extractedDescription ? {
          description: extractedDescription.prompt,
          availableSlots: stringifyLocationAvailableSlots(extractedDescription.availableSlots),
        } : {}),
      },
    })
    await refreshProjectPanelReferenceAssets({
      projectId: job.data.projectId,
      episodeId: job.data.episodeId,
    })

    return { type, locationImageId: locationImage.id, imageUrl: cosKey }
  }

  if (type === 'storyboard') {
    const panelId = pickFirstString(payload.panelId, job.data.targetId)
    let panel = panelId
      ? await prisma.novelPromotionPanel.findFirst({
        where: {
          id: panelId,
          storyboard: { episode: { novelPromotionProject: { projectId: job.data.projectId } } },
        },
        select: {
          id: true,
          storyboardId: true,
          panelIndex: true,
          imageUrl: true,
          previousImageUrl: true,
        },
      })
      : null

    const storyboardId = pickFirstString(payload.storyboardId)
    if (!panel && storyboardId && payload.panelIndex !== undefined) {
      panel = await prisma.novelPromotionPanel.findFirst({
        where: {
          storyboardId,
          panelIndex: Number(payload.panelIndex),
          storyboard: { episode: { novelPromotionProject: { projectId: job.data.projectId } } },
        },
        select: {
          id: true,
          storyboardId: true,
          panelIndex: true,
          imageUrl: true,
          previousImageUrl: true,
        },
      })
    }

    if (!panel || !panel.imageUrl) {
      throw new Error('Storyboard panel image not found')
    }

    const currentUrl = await normalizeToOriginalMediaUrl(panel.imageUrl)

    const projectData = await resolveNovelData(job.data.projectId)
    if (!projectData.videoRatio) throw new Error('Project videoRatio not configured')
    const aspectRatio = projectData.videoRatio
    const requiredReference = await normalizeToBase64ForGeneration(currentUrl)
    const extraReferenceInputs: string[] = []

    const selectedAssets = Array.isArray(payload.selectedAssets)
      ? payload.selectedAssets
      : []
    for (const asset of selectedAssets) {
      if (!asset || typeof asset !== 'object') continue
      const assetImage = (asset as AnyObj).imageUrl
      if (typeof assetImage === 'string' && assetImage.trim()) {
        extraReferenceInputs.push(assetImage.trim())
      }
    }

    if (Array.isArray(payload.extraImageUrls)) {
      for (const url of payload.extraImageUrls) {
        if (typeof url === 'string' && url.trim().length > 0) {
          extraReferenceInputs.push(url.trim())
        }
      }
    }

    const normalizedExtras = await normalizeReferenceImagesForGeneration(extraReferenceInputs)
    const uniqueReferences = Array.from(new Set([requiredReference, ...normalizedExtras]))
    const prompt = `请根据以下指令修改分镜图片，保持镜头语言和主体一致：\n${modifyPrompt}`
    const source = await resolveImageSourceFromGeneration(job, {
      userId: job.data.userId,
      modelId: editModel,
      prompt,
      options: {
        referenceImages: uniqueReferences,
        aspectRatio,
        ...(resolution ? { resolution } : {}),
      },
    })

    const cosKey = await uploadImageSourceToCos(source, 'panel-modify', panel.id)
    await registerFrameosMaterial({
      userId: job.data.userId,
      projectId: job.data.projectId,
      title: `分镜 ${panel.panelIndex + 1} · 改图`,
      type: 'image',
      source: 'production',
      storageKey: cosKey,
      metadata: {
        taskId: job.data.taskId,
        originType: 'panel-modify',
        originId: panel.id,
        prompt: modifyPrompt,
      },
    })

    await assertTaskActive(job, 'persist_storyboard_modify')
    await prisma.novelPromotionPanel.update({
      where: { id: panel.id },
      data: {
        previousImageUrl: panel.imageUrl || panel.previousImageUrl || null,
        imageUrl: cosKey,
        candidateImages: null,
      },
    })

    return {
      type,
      panelId: panel.id,
      imageUrl: cosKey,
    }
  }

  throw new Error(`Unsupported modify type: ${String(type)}`)
}
