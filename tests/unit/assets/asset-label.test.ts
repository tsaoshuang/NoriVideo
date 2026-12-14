import { beforeEach, describe, expect, it, vi } from 'vitest'

const prismaMock = vi.hoisted(() => ({
  novelPromotionCharacter: {
    findFirst: vi.fn(),
  },
  novelPromotionLocation: {
    findFirst: vi.fn(),
  },
  characterAppearance: {
    update: vi.fn(),
  },
  locationImage: {
    update: vi.fn(),
  },
}))

const updateImageLabelMock = vi.hoisted(() => vi.fn())
const resolveMediaRefMock = vi.hoisted(() => vi.fn())

vi.mock('@/lib/prisma', () => ({
  prisma: prismaMock,
}))
vi.mock('@/lib/image-label', () => ({
  updateImageLabel: updateImageLabelMock,
}))
vi.mock('@/lib/media/service', () => ({
  resolveMediaRefFromLegacyValue: resolveMediaRefMock,
}))

describe('project asset label updates', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    updateImageLabelMock.mockResolvedValue('renamed.png')
    resolveMediaRefMock.mockResolvedValue({ id: 'media-renamed', url: '/m/media-renamed' })
  })

  it('scopes project character lookup by projectId', async () => {
    prismaMock.novelPromotionCharacter.findFirst.mockResolvedValue({
      id: 'character-1',
      appearances: [],
    })
    const { updateAssetRenderLabel } = await import('@/lib/assets/services/asset-label')

    await updateAssetRenderLabel({
      scope: 'project',
      kind: 'character',
      assetId: 'character-1',
      projectId: 'project-1',
      newName: 'Alice',
    })

    expect(prismaMock.novelPromotionCharacter.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'character-1',
        novelPromotionProject: {
          projectId: 'project-1',
        },
      },
      include: { appearances: true },
    })
  })

  it('scopes project location lookup by projectId', async () => {
    prismaMock.novelPromotionLocation.findFirst.mockResolvedValue({
      id: 'location-1',
      images: [],
    })
    const { updateAssetRenderLabel } = await import('@/lib/assets/services/asset-label')

    await updateAssetRenderLabel({
      scope: 'project',
      kind: 'location',
      assetId: 'location-1',
      projectId: 'project-1',
      newName: 'Market',
    })

    expect(prismaMock.novelPromotionLocation.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'location-1',
        novelPromotionProject: {
          projectId: 'project-1',
        },
      },
      include: { images: true },
    })
  })

  it('preserves selectedIndex and refreshes imageMediaId when renaming character appearances', async () => {
    prismaMock.novelPromotionCharacter.findFirst.mockResolvedValue({
      id: 'character-1',
      appearances: [{
        id: 'app-1',
        imageUrls: JSON.stringify(['images/a.png', 'images/b.png']),
        selectedIndex: 1,
        changeReason: '初始形象',
      }],
    })
    updateImageLabelMock
      .mockResolvedValueOnce('images/a-renamed.png')
      .mockResolvedValueOnce('images/b-renamed.png')
    resolveMediaRefMock.mockResolvedValueOnce({ id: 'media-b-renamed', url: '/m/media-b-renamed' })

    const { updateAssetRenderLabel } = await import('@/lib/assets/services/asset-label')
    await updateAssetRenderLabel({
      scope: 'project',
      kind: 'character',
      assetId: 'character-1',
      projectId: 'project-1',
      newName: 'Alice',
    })

    expect(prismaMock.characterAppearance.update).toHaveBeenCalledWith({
      where: { id: 'app-1' },
      data: {
        imageUrls: JSON.stringify(['images/a-renamed.png', 'images/b-renamed.png']),
        imageUrl: 'images/b-renamed.png',
        imageMediaId: 'media-b-renamed',
      },
    })
  })
})
