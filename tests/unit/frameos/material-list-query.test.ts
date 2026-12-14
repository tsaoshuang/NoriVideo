import { describe, expect, it, vi } from 'vitest'
import { Prisma } from '@prisma/client'
import {
  frameosAssetCategoryWhere,
  frameosMissingVoiceWhere,
  resolveFrameosVoiceIds,
} from '@/lib/frameos/material-list-query'

describe('frameos material list query builders', () => {
  it('uses AND (not OR) to exclude known origin types when filtering category=other', () => {
    const where = frameosAssetCategoryWhere('other')
    const unclassifiedBranch = (where.OR as Array<Record<string, unknown>>)[1]
    const originBranch = ((unclassifiedBranch.AND as Array<Record<string, unknown>>)[1].OR as Array<Record<string, unknown>>)
    expect(originBranch).toHaveLength(2)
    expect(originBranch[0]).toEqual({ metadata: { path: '$.originType', equals: Prisma.AnyNull } })
    expect(originBranch[1]).toHaveProperty('AND')
    const negations = (originBranch[1] as { AND: unknown[] }).AND
    expect(negations.length).toBeGreaterThanOrEqual(8)
  })

  it('matches all characters (including dangling voiceMaterialId) when no valid voice ids exist', () => {
    expect(frameosMissingVoiceWhere(new Set())).toEqual({})
    const withValid = frameosMissingVoiceWhere(new Set(['voice-1', 'voice-2']))
    expect(withValid).toEqual({
      OR: [
        { metadata: { path: '$.voiceMaterialId', equals: Prisma.AnyNull } },
        { metadata: { path: '$.voiceMaterialId', equals: '' } },
        {
          AND: [
            { NOT: { metadata: { path: '$.voiceMaterialId', equals: 'voice-1' } } },
            { NOT: { metadata: { path: '$.voiceMaterialId', equals: 'voice-2' } } },
          ],
        },
      ],
    })
  })

  it('queries audio voices using voiceScopeWhere instead of character image constraints', async () => {
    const findMany = vi.fn()
      .mockResolvedValueOnce([
        { id: 'char-1', metadata: { assetCategory: 'character', voiceMaterialId: 'voice-1' } },
        { id: 'char-2', metadata: { assetCategory: 'character', voiceMaterialId: 'voice-missing' } },
      ])
      .mockResolvedValueOnce([{ id: 'voice-1', metadata: null }])

    const characterWhere = { AND: [{ projectId: { in: ['p1'] } }, { type: 'image' }] }
    const voiceScopeWhere = { userId: { in: ['u1'] }, projectId: { in: ['p1'] }, deletedAt: null }
    const valid = await resolveFrameosVoiceIds(characterWhere, findMany, voiceScopeWhere)

    expect([...valid]).toEqual(['voice-1'])
    expect(findMany).toHaveBeenNthCalledWith(1, {
      where: characterWhere,
      select: { id: true, metadata: true },
    })
    expect(findMany).toHaveBeenNthCalledWith(2, {
      where: {
        ...voiceScopeWhere,
        id: { in: ['voice-1', 'voice-missing'] },
        type: 'audio',
        status: 'ready',
        deletedAt: null,
      },
      select: { id: true, metadata: true },
    })
  })
})
