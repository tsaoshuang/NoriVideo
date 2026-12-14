import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { assertValidVideoContainerFile } from '@/lib/mp/release/transcode'
import { stripInternalBillingMetadata } from '@/lib/billing/reporting'
import { getWorkspaceActor } from '@/lib/collaboration/access'
import { sanitizePublicRun } from '@/lib/task/public-presentation'
import { getPromptTemplate } from '@/lib/prompt-i18n/template-store'
import { snapVideoDurationForModel } from '@/lib/batch-workflow/cost-estimate'

describe('Round 7 billing & admin security regression guards', () => {
  it('ADM-027: rejects HLS playlist disguised as MP4 and accepts real MP4/WebM headers', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round7-video-guard-'))
    try {
      const fakeHls = path.join(tmpDir, 'fake.mp4')
      await fs.writeFile(fakeHls, '#EXTM3U\n#EXT-X-VERSION:3\nfile:///etc/passwd\n')
      await expect(assertValidVideoContainerFile(fakeHls)).rejects.toThrow()

      const plainText = path.join(tmpDir, 'text.mp4')
      await fs.writeFile(plainText, '<html>not a video</html>')
      await expect(assertValidVideoContainerFile(plainText)).rejects.toThrow()

      const validMp4 = path.join(tmpDir, 'valid.mp4')
      await fs.writeFile(
        validMp4,
        Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00]),
      )
      await expect(assertValidVideoContainerFile(validMp4)).resolves.toBeUndefined()

      const validWebm = path.join(tmpDir, 'valid.webm')
      await fs.writeFile(
        validWebm,
        Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81]),
      )
      await expect(assertValidVideoContainerFile(validWebm)).resolves.toBeUndefined()
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('ADM-034: strips internal provider/upstream cost fields from customer billing metadata', () => {
    const raw = JSON.stringify({
      modelKey: 'nori::norivideo2.5',
      resolution: '480p',
      duration: 5,
      runtimeModelKey: 'kuaizi::doubao-seedance-2-5-260628',
      upstreamCost: 0.42,
      actualCost: 0.42,
      __pricingSnapshot: { runtimeModelKey: 'kuaizi::secret', providerCost: 0.3 },
    })

    const customerSafe = stripInternalBillingMetadata(raw, false)
    expect(customerSafe).toBeTruthy()
    const parsed = JSON.parse(customerSafe!) as Record<string, unknown>
    expect(parsed.modelKey).toBe('nori::norivideo2.5')
    expect(parsed.resolution).toBe('480p')
    expect(parsed.runtimeModelKey).toBeUndefined()
    expect(parsed.upstreamCost).toBeUndefined()
    expect(parsed.actualCost).toBeUndefined()
    expect(parsed.__pricingSnapshot).toBeUndefined()

    const internalView = stripInternalBillingMetadata(raw, true)
    expect(JSON.parse(internalView!).runtimeModelKey).toBe('kuaizi::doubao-seedance-2-5-260628')
  })

  it('ADM-045: tracks asset-library content restriction on WorkspaceActor and sanitizes Run output', () => {
    const actor = getWorkspaceActor({
      user: {
        id: 'owner-1',
        actorId: 'member-1',
        workspaceOwnerId: 'owner-1',
        role: 'storyboard',
        contentRestrictions: ['asset-library'],
      },
    } as never)
    expect(actor.assetLibraryRestricted).toBe(true)

    const sanitized = sanitizePublicRun({
      errorCode: 'INTERNAL_ERROR',
      errorMessage: 'upstream kuaizi error',
      input: { externalId: 'KUAIZI:VIDEO:secret:id' },
      output: { externalId: 'TGG:VIDEO:secret:id' },
    })
    expect((sanitized.input as Record<string, unknown>).externalId).toBeNull()
    expect((sanitized.output as Record<string, unknown>).externalId).toBeNull()
  })

  it('ADM-042: rejects invalid prompt locale traversal attempts', () => {
    expect(() => getPromptTemplate('character_reference_to_sheet' as never, '../../etc/passwd' as never)).toThrow()
  })

  it('BILL-054: snaps video duration deterministically for cost estimation', () => {
    expect(snapVideoDurationForModel('nori::norivideo2.5', 5)).toBe(5)
    expect(snapVideoDurationForModel('nori::norivideo2.5', 3)).toBeGreaterThanOrEqual(4)
  })
})
