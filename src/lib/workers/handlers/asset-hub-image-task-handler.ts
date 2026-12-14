import { type Job } from 'bullmq'
import { prisma } from '@/lib/prisma'
import { CHARACTER_ASSET_IMAGE_RATIO, LOCATION_IMAGE_RATIO, PROP_IMAGE_RATIO, addCharacterPromptSuffix, addLocationPromptSuffix, addPropPromptSuffix, getArtStylePrompt } from '@/lib/constants'
import { type TaskJobData } from '@/lib/task/types'
import { encodeImageUrls } from '@/lib/contracts/image-urls-contract'
import { normalizeImageGenerationCount } from '@/lib/image-generation/count'
import { PRIMARY_APPEARANCE_INDEX } from '@/lib/constants'
import { buildLocationImagePromptCore } from '@/lib/location-image-prompt'
import { buildPropImagePromptCore } from '@/lib/prop-image-prompt'
import {
  assertTaskActive,
  getUserModels,
  toSignedUrlIfCos,
} from '../utils'
import { normalizeReferenceImagesForGeneration } from '@/lib/media/outbound-image'
import {
  AnyObj,
  generateCleanImageToStorage,
  parseImageUrls,
  parseJsonStringArray,
} from './image-task-handler-shared'

interface GlobalCharacterAppearanceRecord {
  id: string
  appearanceIndex: number
  changeReason: string | null
  description: string | null
  descriptions: string | null
  imageUrl?: string | null
  imageUrls?: string | null
  selectedIndex?: number | null
}

interface GlobalCharacterRecord {
  id: string
  name: string
  appearances: GlobalCharacterAppearanceRecord[]
}

interface GlobalLocationImageRecord {
  id: string
  imageIndex?: number
  description: string | null
  availableSlots?: string | null
}

interface GlobalLocationRecord {
  id: string
  name: string
  images: GlobalLocationImageRecord[]
}

interface AssetHubImageDb {
  globalCharacter: {
    findFirst(args: Record<string, unknown>): Promise<GlobalCharacterRecord | null>
  }
  globalCharacterAppearance: {
    update(args: Record<string, unknown>): Promise<unknown>
  }
  globalLocation: {
    findFirst(args: Record<string, unknown>): Promise<GlobalLocationRecord | null>
  }
  globalLocationImage: {
    update(args: Record<string, unknown>): Promise<unknown>
  }
}

export async function handleAssetHubImageTask(job: Job<TaskJobData>) {
  const db = prisma as unknown as AssetHubImageDb
  const payload = (job.data.payload || {}) as AnyObj
  const userId = job.data.userId
  const userModels = await getUserModels(userId)
  const artStyle = getArtStylePrompt(
    typeof payload.artStyle === 'string' ? payload.artStyle : undefined,
    job.data.locale,
  )

  if (payload.type === 'character') {
    const characterId = typeof payload.id === 'string' ? payload.id : null
    if (!characterId) throw new Error('Global character id missing')

    const character = await db.globalCharacter.findFirst({
      where: { id: characterId, userId },
      include: { appearances: { orderBy: { appearanceIndex: 'asc' } } },
    })

    if (!character) throw new Error('Global character not found')

    const appearanceIndex = Number(payload.appearanceIndex ?? PRIMARY_APPEARANCE_INDEX)
    const appearance = character.appearances.find((appearanceItem) => appearanceItem.appearanceIndex === appearanceIndex)
    if (!appearance) throw new Error('Global character appearance not found')

    // BILL-057: Pin imageModel & resolution from billed payload instead of drifting with live DB config
    const payloadImageModel = typeof payload.imageModel === 'string' && payload.imageModel.trim() ? payload.imageModel.trim() : null
    const modelId = payloadImageModel || userModels.characterModel
    if (!modelId) throw new Error('User character model not configured')
    const genOpts = (payload.generationOptions && typeof payload.generationOptions === 'object' && !Array.isArray(payload.generationOptions))
      ? payload.generationOptions as Record<string, unknown>
      : {}
    const pinnedResolution = typeof genOpts.resolution === 'string' && genOpts.resolution.trim()
      ? genOpts.resolution.trim()
      : (typeof payload.resolution === 'string' && payload.resolution.trim() ? payload.resolution.trim() : undefined)

    // Secondary appearances MUST use the primary appearance image as reference (image-to-image face lock)
    const primaryReferenceInputs: string[] = []
    if (appearance.appearanceIndex > PRIMARY_APPEARANCE_INDEX) {
      const primaryAppearance = character.appearances.find(
        (appearanceItem) => appearanceItem.appearanceIndex === PRIMARY_APPEARANCE_INDEX,
      )
      const primaryCandidates = [
        primaryAppearance?.imageUrl,
        ...(typeof primaryAppearance?.imageUrls === 'string' && primaryAppearance.imageUrls.trim()
          ? parseImageUrls(primaryAppearance.imageUrls, 'globalCharacterAppearance.imageUrls')
          : []),
      ].filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
      const primarySignedUrl = primaryCandidates[0]
        ? toSignedUrlIfCos(primaryCandidates[0], 3600)
        : null
      if (primarySignedUrl) {
        primaryReferenceInputs.push(primarySignedUrl)
      }
    }
    const primaryReferenceImages = primaryReferenceInputs.length > 0
      ? await normalizeReferenceImagesForGeneration(primaryReferenceInputs)
      : []
    if (appearance.appearanceIndex > PRIMARY_APPEARANCE_INDEX && primaryReferenceImages.length === 0) {
      throw new Error('请先生成该角色的主体形象图，再基于主图生成变体图（以保证同一角色人脸一致）')
    }

    const descriptions = parseJsonStringArray(appearance.descriptions)
    const base = descriptions.length ? descriptions : [appearance.description || '']
    const rawImageIndex = typeof payload.imageIndex === 'number' && Number.isFinite(payload.imageIndex)
      ? Math.floor(payload.imageIndex)
      : (typeof payload.imageIndex === 'string' && payload.imageIndex.trim() !== '' && Number.isFinite(Number(payload.imageIndex))
        ? Math.floor(Number(payload.imageIndex))
        : null)
    const count = normalizeImageGenerationCount('character', payload.count)
    // BILL-038: Respect single-slot imageIndex when regenerating a single global character candidate
    const indexes = rawImageIndex !== null
      ? [rawImageIndex]
      : Array.from({ length: count }, (_v, i) => i)
    const existingUrls = typeof appearance.imageUrls === 'string' && appearance.imageUrls.trim()
      ? parseImageUrls(appearance.imageUrls, 'globalCharacterAppearance.imageUrls')
      : (appearance.imageUrl ? [appearance.imageUrl] : [])
    const nextImageUrls = rawImageIndex !== null ? [...existingUrls] : []

    for (const index of indexes) {
      const raw = base[index] || base[0]
      const promptBody = appearance.appearanceIndex > PRIMARY_APPEARANCE_INDEX && !raw.includes('基于参考图')
        ? `基于参考图生成同一人物的角色变体设定图，严格保持脸型、五官骨相、肤色、发色、体型与主形象一致，仅按以下变体描述调整服装或状态：${raw}`
        : raw
      const prompt = artStyle ? `${addCharacterPromptSuffix(promptBody)}，${artStyle}` : addCharacterPromptSuffix(promptBody)
      const imageKey = await generateCleanImageToStorage({
        job,
        userId,
        modelId,
        prompt,
        targetId: `${appearance.id}-${index}`,
        keyPrefix: 'global-character',
        options: {
          ...(primaryReferenceImages.length > 0 ? { referenceImages: primaryReferenceImages } : {}),
          aspectRatio: CHARACTER_ASSET_IMAGE_RATIO,
          ...(pinnedResolution ? { resolution: pinnedResolution } : {}),
        },
        allowTaskExternalIdResume: indexes.length === 1,
        materialTitle: `${character.name} · ${appearance.changeReason || '主形象'}${indexes.length > 1 ? ` · ${index + 1}` : ''}`,
        materialSource: 'creative',
        materialMetadata: { originType: 'global-character', originId: appearance.id, imageIndex: index },
      })
      if (rawImageIndex !== null) {
        while (nextImageUrls.length <= index) nextImageUrls.push('')
        nextImageUrls[index] = imageKey
      } else {
        nextImageUrls.push(imageKey)
      }
    }

    const currentSelectedIndex = appearance.selectedIndex ?? null
    const nextSelectedIndex = rawImageIndex !== null ? currentSelectedIndex : null
    const nextPrimaryImageUrl = rawImageIndex !== null
      ? (currentSelectedIndex !== null && nextImageUrls[currentSelectedIndex]
        ? nextImageUrls[currentSelectedIndex]
        : (currentSelectedIndex === null && rawImageIndex === 0
          ? nextImageUrls[0] || appearance.imageUrl || null
          : appearance.imageUrl || nextImageUrls[0] || null))
      : (nextImageUrls[0] || null)

    await assertTaskActive(job, 'persist_global_character_image')
    await db.globalCharacterAppearance.update({
      where: { id: appearance.id },
      data: {
        imageUrls: encodeImageUrls(nextImageUrls),
        imageUrl: nextPrimaryImageUrl,
        selectedIndex: nextSelectedIndex,
      },
    })

    return { type: payload.type, appearanceId: appearance.id, imageCount: indexes.length, actualQuantity: indexes.length }
  }

  if (payload.type === 'location' || payload.type === 'prop') {
    const locationId = typeof payload.id === 'string' ? payload.id : null
    if (!locationId) throw new Error('Global location id missing')

    const location = await db.globalLocation.findFirst({
      where: { id: locationId, userId },
      include: { images: { orderBy: { imageIndex: 'asc' } } },
    })

    if (!location || !location.images?.length) throw new Error('Global location not found')

    const payloadImageModel = typeof payload.imageModel === 'string' && payload.imageModel.trim() ? payload.imageModel.trim() : null
    const modelId = payloadImageModel || userModels.locationModel
    if (!modelId) throw new Error('User location model not configured')
    const locGenOpts = (payload.generationOptions && typeof payload.generationOptions === 'object' && !Array.isArray(payload.generationOptions))
      ? payload.generationOptions as Record<string, unknown>
      : {}
    const locPinnedResolution = typeof locGenOpts.resolution === 'string' && locGenOpts.resolution.trim()
      ? locGenOpts.resolution.trim()
      : (typeof payload.resolution === 'string' && payload.resolution.trim() ? payload.resolution.trim() : undefined)

    const rawImageIndex = typeof payload.imageIndex === 'number' && Number.isFinite(payload.imageIndex)
      ? Math.floor(payload.imageIndex)
      : (typeof payload.imageIndex === 'string' && payload.imageIndex.trim() !== '' && Number.isFinite(Number(payload.imageIndex))
        ? Math.floor(Number(payload.imageIndex))
        : null)
    const count = normalizeImageGenerationCount('location', payload.count)
    // BILL-038: Respect single-slot imageIndex when regenerating one global location image
    const targetImages = rawImageIndex !== null
      ? location.images.filter((img) => img.imageIndex === rawImageIndex)
      : (Object.prototype.hasOwnProperty.call(payload, 'count')
        ? location.images.slice(0, count)
        : location.images)

    let generatedCount = 0
    for (const image of targetImages) {
      if (!image.description) continue
      const promptCore = payload.type === 'prop'
        ? buildPropImagePromptCore({
          description: image.description,
        })
        : buildLocationImagePromptCore({
          description: image.description,
          availableSlotsRaw: image.availableSlots,
          locale: job.data.locale === 'en' ? 'en' : 'zh',
        })
      const promptWithSuffix = payload.type === 'prop'
        ? addPropPromptSuffix(promptCore)
        : addLocationPromptSuffix(promptCore)
      const prompt = artStyle ? `${promptWithSuffix}，${artStyle}` : promptWithSuffix
      const aspectRatio = payload.type === 'prop' ? PROP_IMAGE_RATIO : LOCATION_IMAGE_RATIO

      const imageKey = await generateCleanImageToStorage({
        job,
        userId,
        modelId,
        prompt,
        targetId: image.id,
        keyPrefix: 'global-location',
        options: {
          aspectRatio,
          ...(locPinnedResolution ? { resolution: locPinnedResolution } : {}),
        },
        allowTaskExternalIdResume: targetImages.length === 1,
        materialTitle: `${location.name}${targetImages.length > 1 ? ` · ${targetImages.indexOf(image) + 1}` : ''}`,
        materialSource: 'creative',
        materialMetadata: { originType: payload.type, originId: image.id },
      })

      await assertTaskActive(job, 'persist_global_location_image')
      await db.globalLocationImage.update({
        where: { id: image.id },
        data: { imageUrl: imageKey },
      })
      generatedCount += 1
    }

    return { type: payload.type, locationId: location.id, imageCount: generatedCount, actualQuantity: generatedCount }
  }

  throw new Error(`Unsupported asset-hub image type: ${String(payload.type)}`)
}
