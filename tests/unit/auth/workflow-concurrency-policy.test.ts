import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_USER_CONCURRENCY_CAP,
  normalizeUserConcurrencyCap,
  normalizeUserConcurrencyPolicy,
  normalizeWorkflowConcurrencyConfig,
  normalizeWorkflowConcurrencyValueWithCap,
} from '@/lib/workflow-concurrency'
import {
  buildTrustedTaskQuotaMeta,
  resolveGenerationPayerId,
  resolveTaskActorId,
  sanitizeTaskPayloadActorFields,
  setAccountActorContext,
  withAccountPermissionContext,
  withTaskQuotaContext,
} from '@/lib/account/request-context'

const prismaMock = vi.hoisted(() => ({
  userPreference: {
    findUnique: vi.fn(),
  },
}))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))

describe('workflow concurrency policy helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('normalizes user concurrency cap within [1, 10] with fallback', () => {
    expect(normalizeUserConcurrencyCap(undefined)).toBe(DEFAULT_USER_CONCURRENCY_CAP)
    expect(normalizeUserConcurrencyCap(null)).toBe(10)
    expect(normalizeUserConcurrencyCap(0)).toBe(10)
    expect(normalizeUserConcurrencyCap(-5)).toBe(10)
    expect(normalizeUserConcurrencyCap(Number.NaN)).toBe(10)
    expect(normalizeUserConcurrencyCap('7')).toBe(10)
    expect(normalizeUserConcurrencyCap(1)).toBe(1)
    expect(normalizeUserConcurrencyCap(5.9)).toBe(5)
    expect(normalizeUserConcurrencyCap(42)).toBe(10)
    expect(normalizeUserConcurrencyCap(null, 5)).toBe(5)
  })

  it('clamps channel values against cap and defaults safely when cap < 5', () => {
    expect(normalizeWorkflowConcurrencyValueWithCap(8, 5, 3)).toBe(3)
    expect(normalizeWorkflowConcurrencyValueWithCap(null, 5, 3)).toBe(3)
    expect(normalizeWorkflowConcurrencyValueWithCap(2, 5, 3)).toBe(2)
    expect(normalizeWorkflowConcurrencyValueWithCap(0, 5, 8)).toBe(5)
    expect(normalizeWorkflowConcurrencyValueWithCap(12, 5, 8)).toBe(8)
  })

  it('normalizes UserConcurrencyPolicy from both policy keys and DB columns', () => {
    expect(normalizeUserConcurrencyPolicy(null)).toEqual({
      analysis: 5,
      image: 5,
      video: 5,
      voice: 5,
      cap: 10,
    })

    expect(normalizeUserConcurrencyPolicy({
      analysisConcurrency: 9,
      imageConcurrency: 4,
      videoConcurrency: null,
      voiceConcurrency: 7,
      concurrencyCap: 3,
    })).toEqual({
      analysis: 3,
      image: 3,
      video: 3,
      voice: 3,
      cap: 3,
    })

    expect(normalizeUserConcurrencyPolicy({
      analysis: 10,
      image: 8,
      video: 6,
      voice: 9,
      cap: 10,
    })).toEqual({
      analysis: 10,
      image: 8,
      video: 6,
      voice: 9,
      cap: 10,
    })

    // Existing 3-key shape helper remains intact
    expect(normalizeWorkflowConcurrencyConfig({ analysis: 7, image: 0, video: 99 })).toEqual({
      analysis: 7,
      image: 5,
      video: 10,
    })
  })

  it('loads UserConcurrencyPolicy and preserves 3-key getUserWorkflowConcurrencyConfig bounded by cap', async () => {
    const { getUserConcurrencyPolicy, getUserWorkflowConcurrencyConfig } = await import('@/lib/config-service')

    prismaMock.userPreference.findUnique.mockResolvedValueOnce({
      analysisConcurrency: 8,
      imageConcurrency: 9,
      videoConcurrency: 10,
      voiceConcurrency: 7,
      concurrencyCap: 4,
    })

    await expect(getUserConcurrencyPolicy('user-capped')).resolves.toEqual({
      analysis: 4,
      image: 4,
      video: 4,
      voice: 4,
      cap: 4,
    })

    prismaMock.userPreference.findUnique.mockResolvedValueOnce({
      analysisConcurrency: 8,
      imageConcurrency: 9,
      videoConcurrency: 10,
      voiceConcurrency: 7,
      concurrencyCap: 6,
    })

    await expect(getUserWorkflowConcurrencyConfig('user-capped')).resolves.toEqual({
      analysis: 6,
      image: 6,
      video: 6,
    })
  })

  it('handles partial prisma mocks gracefully in getUserConcurrencyPolicy', async () => {
    const originalFindUnique = prismaMock.userPreference.findUnique
    // Simulate a partial test mock lacking userPreference.findUnique
    ;(prismaMock.userPreference as unknown as { findUnique?: unknown }).findUnique = undefined
    try {
      const { getUserConcurrencyPolicy } = await import('@/lib/config-service')
      await expect(getUserConcurrencyPolicy('user-partial')).resolves.toEqual({
        analysis: 5,
        image: 5,
        video: 5,
        voice: 5,
        cap: 10,
      })
    } finally {
      prismaMock.userPreference.findUnique = originalFindUnique
    }
  })
})

describe('task actor resolution and payload sanitization', () => {
  it('resolves actor id with precedence meta.quotaUserId > actorId > personalOwnerId > workspaceOwnerId', () => {
    expect(resolveTaskActorId('owner-1', null)).toBe('owner-1')
    expect(resolveTaskActorId('owner-1', ['invalid'])).toBe('owner-1')
    expect(resolveTaskActorId('owner-1', {
      personalOwnerId: '  child-personal  ',
    })).toBe('child-personal')
    expect(resolveTaskActorId('owner-1', {
      actorId: '  child-actor  ',
      personalOwnerId: 'child-personal',
    })).toBe('child-actor')
    expect(resolveTaskActorId('owner-1', {
      meta: { quotaUserId: '  child-quota  ' },
      actorId: 'child-actor',
      personalOwnerId: 'child-personal',
    })).toBe('child-quota')

    // Rejects blank or >191 char strings
    expect(resolveTaskActorId('owner-1', {
      meta: { quotaUserId: '   ' },
      actorId: 'a'.repeat(192),
      personalOwnerId: 'child-personal',
    })).toBe('child-personal')
  })

  it('restores actor/personalOwnerId/quotaUserId inside withTaskQuotaContext', () => {
    withTaskQuotaContext('manager-1', { actorId: 'child-actor' }, () => {
      expect(resolveGenerationPayerId('manager-1')).toBe('child-actor')
    })
    withTaskQuotaContext('manager-1', { personalOwnerId: 'child-personal' }, () => {
      expect(resolveGenerationPayerId('manager-1')).toBe('child-personal')
    })
    expect(resolveGenerationPayerId('manager-1')).toBe('manager-1')
  })

  it('strips spoofed actorId/personalOwnerId under active ALS while keeping verified actor fields and non-ALS calls', async () => {
    // Non-ALS internal caller preserves actorId & personalOwnerId
    expect(
      sanitizeTaskPayloadActorFields('manager-1', { actorId: 'child-1', personalOwnerId: 'child-1', x: 1 }, false),
    ).toEqual({ actorId: 'child-1', personalOwnerId: 'child-1', x: 1 })

    // Authenticated subaccount strips forged victim ids, keeps own verified id
    await withAccountPermissionContext([], async () => {
      setAccountActorContext('child-1', 'manager-1')
      expect(
        sanitizeTaskPayloadActorFields(
          'manager-1',
          { actorId: 'victim', personalOwnerId: 'child-1', extra: true },
          true,
        ),
      ).toEqual({ personalOwnerId: 'child-1', extra: true })

      expect(buildTrustedTaskQuotaMeta('manager-1', { quotaUserId: 'victim', locale: 'zh' })).toEqual({
        quotaUserId: 'child-1',
        locale: 'zh',
      })
    })

    // Authenticated workspace owner strips forged child ids
    await withAccountPermissionContext([], async () => {
      setAccountActorContext('manager-1', 'manager-1')
      expect(
        sanitizeTaskPayloadActorFields(
          'manager-1',
          { actorId: 'child-1', personalOwnerId: 'victim', keep: 1 },
          true,
        ),
      ).toEqual({ keep: 1 })
    })
  })
})
