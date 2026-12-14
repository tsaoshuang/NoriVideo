import { ApiError } from '@/lib/api-errors'
import { prisma } from '@/lib/prisma'
import { resolveStorageKeyFromMediaValue } from '@/lib/media/service'
import { safeDeleteStorageObjectIfUnreferenced } from '@/lib/media/storage-ownership'

export async function confirmProjectLocationBackedSelection(
  assetId: string,
  projectId?: string,
  workspaceOwnerId?: string,
): Promise<{ success: true }> {
  const location = projectId
    ? await prisma.novelPromotionLocation.findFirst({
      where: {
        id: assetId,
        novelPromotionProject: { projectId },
      },
      include: { images: { orderBy: { imageIndex: 'asc' } } },
    })
    : await prisma.novelPromotionLocation.findUnique({
      where: { id: assetId },
      include: { images: { orderBy: { imageIndex: 'asc' } } },
    })
  if (!location) {
    throw new ApiError('NOT_FOUND')
  }

  const selectedImage = location.selectedImageId
    ? location.images.find((image) => image.id === location.selectedImageId)
    : location.images.find((image) => image.isSelected)

  if (location.images.length <= 1) {
    const onlyImage = location.images[0] ?? null
    if (onlyImage) {
      await prisma.$transaction(async (tx) => {
        await tx.locationImage.update({
          where: { id: onlyImage.id },
          data: {
            imageIndex: 0,
            isSelected: true,
          },
        })
        await tx.novelPromotionLocation.update({
          where: { id: assetId },
          data: { selectedImageId: onlyImage.id },
        })
      })
    }
    return { success: true }
  }

  if (!selectedImage || !selectedImage.imageUrl) {
    throw new ApiError('INVALID_PARAMS')
  }

  const imagesToDelete = location.images.filter((image) => image.id !== selectedImage.id)
  const keysToDelete: string[] = []
  for (const image of imagesToDelete) {
    if (!image.imageUrl) continue
    const storageKey = await resolveStorageKeyFromMediaValue(image.imageUrl)
    if (storageKey) keysToDelete.push(storageKey)
  }

  await prisma.$transaction(async (tx) => {
    await tx.locationImage.deleteMany({
      where: {
        locationId: assetId,
        id: { not: selectedImage.id },
      },
    })
    await tx.locationImage.update({
      where: { id: selectedImage.id },
      data: {
        imageIndex: 0,
        isSelected: true,
      },
    })
    await tx.novelPromotionLocation.update({
      where: { id: assetId },
      data: { selectedImageId: selectedImage.id },
    })
  })

  // ADM-038: Only delete unselected storage objects AFTER DB commit and only if globally unreferenced
  for (const storageKey of keysToDelete) {
    try {
      await safeDeleteStorageObjectIfUnreferenced({ storageKey, workspaceOwnerId })
    } catch {
    }
  }

  return { success: true }
}
