import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { uploadObject, generateUniqueKey } from '@/lib/storage'
import sharp from 'sharp'
import { decodeImageUrlsFromDb, encodeImageUrls } from '@/lib/contracts/image-urls-contract'
import { resolveMediaRefFromLegacyValue } from '@/lib/media/service'
import { requireUserAuth, isErrorResponse } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'

interface GlobalCharacterAppearanceRecord {
    id: string
    imageUrl: string | null
    imageMediaId?: string | null
    imageUrls: string | null
    previousImageUrl: string | null
    previousImageUrls: string | null
    selectedIndex: number | null
}

interface GlobalLocationImageRecord {
    id: string
    imageIndex: number
    imageUrl: string | null
    imageMediaId?: string | null
}

interface GlobalLocationRecord {
    id: string
    images?: GlobalLocationImageRecord[]
}

interface AssetHubUploadDb {
    globalCharacterAppearance: {
        findFirst(args: Record<string, unknown>): Promise<GlobalCharacterAppearanceRecord | null>
        update(args: Record<string, unknown>): Promise<unknown>
    }
    globalLocation: {
        findFirst(args: Record<string, unknown>): Promise<GlobalLocationRecord | null>
    }
    globalLocationImage: {
        update(args: Record<string, unknown>): Promise<unknown>
        create(args: Record<string, unknown>): Promise<unknown>
    }
}

const MAX_UPLOAD_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_UPLOAD_IMAGE_INDEX = 99
const MAX_SHARP_INPUT_PIXELS = 40_000_000

function parseBoundedIndex(raw: string | null, required: boolean): number | null {
    if (raw === null || raw.trim() === '') {
        if (required) throw new ApiError('INVALID_PARAMS', { message: '缺少有效的索引参数。' })
        return null
    }
    if (!/^\d+$/.test(raw.trim())) {
        throw new ApiError('INVALID_PARAMS', { message: '索引参数必须为非负整数。' })
    }
    const parsed = Number.parseInt(raw.trim(), 10)
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > MAX_UPLOAD_IMAGE_INDEX) {
        throw new ApiError('INVALID_PARAMS', { message: `索引参数超出允许范围 (0-${MAX_UPLOAD_IMAGE_INDEX})。` })
    }
    return parsed
}

/**
 * POST /api/asset-hub/upload-image
 * 上传用户自定义图片作为角色或场景资产
 */
export const POST = apiHandler(async (request: NextRequest) => {
    const db = prisma as unknown as AssetHubUploadDb

    // 🔐 统一权限验证
    const authResult = await requireUserAuth()
    if (isErrorResponse(authResult)) return authResult
    const { session } = authResult

    const formData = await request.formData()
    const rawFile = formData.get('file')
    const file = rawFile instanceof File ? rawFile : null
    const type = typeof formData.get('type') === 'string' ? String(formData.get('type')).trim() : ''
    const id = typeof formData.get('id') === 'string' ? String(formData.get('id')).trim() : ''
    const appearanceIndexRaw = typeof formData.get('appearanceIndex') === 'string' ? String(formData.get('appearanceIndex')) : null
    const imageIndexRaw = typeof formData.get('imageIndex') === 'string' ? String(formData.get('imageIndex')) : null
    const labelTextValue = formData.get('labelText')
    const labelText = typeof labelTextValue === 'string' ? labelTextValue : ''

    if (!file || file.size <= 0 || file.size > MAX_UPLOAD_IMAGE_BYTES || !id || (type !== 'character' && type !== 'location') || (type === 'location' && !labelText.trim())) {
        throw new ApiError('INVALID_PARAMS')
    }

    const parsedAppearanceIndex = type === 'character' ? parseBoundedIndex(appearanceIndexRaw, true) : null
    const parsedImageIndex = parseBoundedIndex(imageIndexRaw, false)

    // ADM-046: Verify DB ownership BEFORE decoding image with sharp or uploading to object storage
    let verifiedAppearance: Awaited<ReturnType<AssetHubUploadDb['globalCharacterAppearance']['findFirst']>> = null
    let verifiedLocation: Awaited<ReturnType<AssetHubUploadDb['globalLocation']['findFirst']>> = null
    if (type === 'character') {
        verifiedAppearance = await db.globalCharacterAppearance.findFirst({
            where: {
                characterId: id,
                appearanceIndex: parsedAppearanceIndex!,
                character: { userId: session.user.id }
            }
        })
        if (!verifiedAppearance) {
            throw new ApiError('NOT_FOUND')
        }
    } else {
        verifiedLocation = await db.globalLocation.findFirst({
            where: { id, userId: session.user.id },
            include: { images: { orderBy: { imageIndex: 'asc' } } }
        })
        if (!verifiedLocation) {
            throw new ApiError('NOT_FOUND')
        }
    }

    // 读取文件并安全解码（限制像素数防止解压炸弹，拒绝 SVG/非光栅图）
    const arrayBuffer = await file.arrayBuffer()
    const buffer = Buffer.from(arrayBuffer)
    const meta = await sharp(buffer, { limitInputPixels: MAX_SHARP_INPUT_PIXELS }).metadata().catch(() => null)
    if (!meta || !meta.format || !['jpeg', 'png', 'webp', 'gif'].includes(meta.format)) {
        throw new ApiError('INVALID_PARAMS', { message: '仅支持 JPEG、PNG、WebP 或 GIF 图片。' })
    }
    if (!meta.width || !meta.height || meta.width * meta.height > MAX_SHARP_INPUT_PIXELS) {
        throw new ApiError('INVALID_PARAMS', { message: '图片分辨率超出上限。' })
    }

    const processed = await sharp(buffer, { limitInputPixels: MAX_SHARP_INPUT_PIXELS })
        .rotate()
        .jpeg({ quality: 90, mozjpeg: true })
        .toBuffer()

    const keyPrefix = type === 'character'
        ? `global-char-${verifiedAppearance!.id}-${parsedAppearanceIndex}-upload`
        : `global-loc-${verifiedLocation!.id}-upload`
    const key = generateUniqueKey(keyPrefix, 'jpg')
    await uploadObject(processed, key)
    const uploadedMedia = await resolveMediaRefFromLegacyValue(key)

    if (type === 'character') {
        const appearance = verifiedAppearance!
        const currentImageUrls = decodeImageUrlsFromDb(appearance.imageUrls, 'globalCharacterAppearance.imageUrls')

        // 保存历史版本
        if (appearance.imageUrl || currentImageUrls.length > 0) {
            await db.globalCharacterAppearance.update({
                where: { id: appearance.id },
                data: {
                    previousImageUrl: appearance.imageUrl,
                    previousImageMediaId: appearance.imageMediaId ?? null,
                    previousImageUrls: appearance.imageUrls
                }
            })
        }

        const imageUrls = [...currentImageUrls]

        const targetIndex = parsedImageIndex !== null ? parsedImageIndex : Math.min(imageUrls.length, MAX_UPLOAD_IMAGE_INDEX)
        while (imageUrls.length <= targetIndex) {
            imageUrls.push('')
        }
        imageUrls[targetIndex] = key

        const selectedIndex = appearance.selectedIndex
        const shouldUpdateImageUrl =
            selectedIndex === targetIndex ||
            (selectedIndex === null && targetIndex === 0) ||
            imageUrls.filter(u => !!u).length === 1

        const updateData: Record<string, unknown> = { imageUrls: encodeImageUrls(imageUrls) }
        if (shouldUpdateImageUrl) {
            updateData.imageUrl = key
            updateData.imageMediaId = uploadedMedia?.id ?? null
        }

        await db.globalCharacterAppearance.update({
            where: { id: appearance.id },
            data: updateData
        })

        return NextResponse.json({ success: true, imageKey: key, imageIndex: targetIndex })

    } else if (type === 'location') {
        const location = verifiedLocation!

        if (parsedImageIndex !== null) {
            const targetImageIndex = parsedImageIndex
            const existingImage = location.images?.find((img) => img.imageIndex === targetImageIndex)

            if (existingImage) {
                // 保存历史版本
                if (existingImage.imageUrl) {
                    await db.globalLocationImage.update({
                        where: { id: existingImage.id },
                        data: {
                            previousImageUrl: existingImage.imageUrl,
                            previousImageMediaId: existingImage.imageMediaId ?? null,
                        }
                    })
                }
                await db.globalLocationImage.update({
                    where: { id: existingImage.id },
                    data: {
                        imageUrl: key,
                        imageMediaId: uploadedMedia?.id ?? null,
                    }
                })
            } else {
                await db.globalLocationImage.create({
                    data: {
                        locationId: id,
                        imageIndex: targetImageIndex,
                        imageUrl: key,
                        imageMediaId: uploadedMedia?.id ?? null,
                        description: labelText,
                        isSelected: targetImageIndex === 0
                    }
                })
            }

            return NextResponse.json({ success: true, imageKey: key, imageIndex: targetImageIndex })
        } else {
            const maxIndex = (location.images || []).reduce((max, img) => Math.max(max, img.imageIndex), -1) + 1
            await db.globalLocationImage.create({
                data: {
                    locationId: id,
                    imageIndex: maxIndex,
                    imageUrl: key,
                    imageMediaId: uploadedMedia?.id ?? null,
                    description: labelText,
                    isSelected: maxIndex === 0
                }
            })

            return NextResponse.json({ success: true, imageKey: key, imageIndex: maxIndex })
        }
    }

    throw new ApiError('INVALID_PARAMS')
})
