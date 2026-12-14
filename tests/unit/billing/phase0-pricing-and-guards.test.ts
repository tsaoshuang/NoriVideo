import { afterEach, describe, expect, it } from 'vitest'
import {
  applyMembershipDiscount,
  calcImage,
  calcRetailImage,
  calcRetailVideo,
  calcText,
  calcUpstreamImage,
  calcUpstreamText,
  calcUpstreamVideo,
  calcUpstreamVoice,
  calcVideo,
  calcVoice,
} from '@/lib/billing/cost'
import { cnyToPoints } from '@/lib/billing/credit-policy'
import { assertBillingEnforceMode } from '@/lib/billing/mode'
import { NORI_BUSINESS_MODELS } from '@/lib/nori-model-catalog'
import { calculateUsageCost } from '@/lib/platform-services/usage-cost'

const originalBillingMode = process.env.BILLING_MODE

afterEach(() => {
  if (originalBillingMode === undefined) {
    delete process.env.BILLING_MODE
  } else {
    process.env.BILLING_MODE = originalBillingMode
  }
})

describe('phase 0 retail margin calibration and upstream/retail decoupling', () => {
  it('enforces >= 1.0x parity retail floor for all Nori models and keeps Aha fast/mini video accessible', () => {
    for (const model of NORI_BUSINESS_MODELS) {
      if (model.type === 'llm') {
        const retail = calcText(model.key, 1_000_000, 1_000_000)
        const upstream = calcUpstreamText(model.key, 1_000_000, 1_000_000)
        expect(retail, `${model.key} retail >= 1.0x upstream`).toBeGreaterThanOrEqual(upstream)
        expect(retail).toBeCloseTo(upstream, 6)
        continue
      }
      if (model.type === 'image') {
        const retail = calcImage(model.key, 1)
        const upstream = calcUpstreamImage(model.key, 1)
        expect(retail, `${model.key} retail >= 1.0x upstream`).toBeGreaterThanOrEqual(upstream)
        expect(retail).toBeCloseTo(upstream, 6)
        continue
      }
      if (model.type === 'video') {
        if (model.key === 'nori::seedance2.0-fast') {
          const fast5s = calcVideo(model.key, '480p', 1, {
            resolution: '480p',
            duration: 5,
            aspectRatio: '16:9',
            containsVideoInput: false,
          })
          const fastPoints = cnyToPoints(fast5s)
          expect(fastPoints).toBeLessThanOrEqual(300)
          continue
        }
        if (model.key === 'nori::seedance2.0-mini') {
          const mini5s = calcVideo(model.key, '480p', 1, {
            resolution: '480p',
            duration: 5,
            aspectRatio: '16:9',
          })
          expect(cnyToPoints(mini5s)).toBeLessThanOrEqual(300)
          expect(mini5s).toBeCloseTo(0.49, 6)
          continue
        }
        const retail = calcVideo(model.key, '720p', 1, {
          resolution: '720p',
          duration: 5,
          aspectRatio: '16:9',
          containsVideoInput: false,
        })
        const upstream = calcUpstreamVideo(model.key, '720p', 1, {
          resolution: '720p',
          duration: 5,
          aspectRatio: '16:9',
          containsVideoInput: false,
        })
        expect(retail, `${model.key} retail >= 1.0x upstream`).toBeGreaterThanOrEqual(upstream)
        continue
      }

      const retailVoice = calcVoice(10, model.key)
      const upstreamVoice = model.suggestedRoute ? calcUpstreamVoice(10, model.key) : 0.5
      expect(retailVoice, `${model.key} retail >= 1.0x upstream`).toBeGreaterThanOrEqual(upstreamVoice)
    }
  })

  it('decouples calculateUsageCost (1.0x upstream) from retail pricing and membership discounts', () => {
    const usageImage = calculateUsageCost({
      modelKey: 'nori::nori-image',
      serviceType: 'image',
      operation: 'image-generate',
      status: 'success',
      inputTokens: 0,
      outputTokens: 0,
      units: 1,
      metadata: null,
    })
    // nori::nori-image routes to flat openlux::gpt-image-2.6-sunburst-c (¥0.0983/张)
    expect(usageImage).toBeCloseTo(0.0983, 6)
    expect(calcRetailImage('nori::nori-image', 1, undefined, 1.0)).toBeCloseTo(0.0983, 6)
    expect(calcRetailImage('nori::nori-image', 1, undefined, 0.9)).toBeCloseTo(0.0983 * 0.9, 6)

    const usageVideo = calculateUsageCost({
      modelKey: 'nori::norivideo2.5',
      serviceType: 'video',
      operation: 'video-generate:no-video-input',
      status: 'success',
      inputTokens: 0,
      outputTokens: 1_000_000,
      units: 5,
      metadata: { resolution: '720p' },
    })
    expect(usageVideo).toBeCloseTo(70, 8)
    expect(calcRetailVideo('nori::norivideo2.5', '720p', 1, {
      resolution: '720p',
      duration: 5,
      aspectRatio: '16:9',
    }, 0.9)).toBeCloseTo(
      applyMembershipDiscount(
        calcVideo('nori::norivideo2.5', '720p', 1, {
          resolution: '720p',
          duration: 5,
          aspectRatio: '16:9',
        }),
        0.9,
      ),
      8,
    )
    expect(applyMembershipDiscount(100, 0.2)).toBeCloseTo(50, 8)
    expect(applyMembershipDiscount(100, 1.4)).toBeCloseTo(100, 8)
  })

  it('blocks payment order creation via assertBillingEnforceMode unless BILLING_MODE=ENFORCE', async () => {
    process.env.BILLING_MODE = 'OFF'
    await expect(assertBillingEnforceMode()).rejects.toMatchObject({
      code: 'CONFLICT',
      details: expect.objectContaining({ code: 'BILLING_ENFORCE_REQUIRED' }),
    })

    process.env.BILLING_MODE = 'SHADOW'
    await expect(assertBillingEnforceMode()).rejects.toMatchObject({
      code: 'CONFLICT',
      details: expect.objectContaining({ code: 'BILLING_ENFORCE_REQUIRED' }),
    })

    process.env.BILLING_MODE = 'ENFORCE'
    await expect(assertBillingEnforceMode()).resolves.toBe('ENFORCE')
  })
})
