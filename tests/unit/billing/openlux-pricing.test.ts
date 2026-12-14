import { describe, expect, it } from 'vitest'
import { calcImage } from '@/lib/billing/cost'
import { findBuiltinPricingCatalogEntry } from '@/lib/model-pricing/catalog'

describe('OpenLux image pricing', () => {
  it('prices the OpenLux token-metered image endpoints in CNY aligned with OpenLux USD billing', () => {
    // OpenLux bills gpt-image-2.5-flare/sunburst on Openai-Gpt-1 (0.58824) * 6.68274 -> ¥0.2182/image
    expect(calcImage('openlux::gpt-image-2.5-flare', 1)).toBeCloseTo(0.2182, 4)
    expect(calcImage('openlux::gpt-image-2.5-sunburst', 1)).toBeCloseTo(0.2182, 4)
    expect(calcImage('openlux::gpt-image-2.5-sunburst', 4)).toBeCloseTo(0.8728, 4)
  })

  it('prices every verified -c variant in CNY aligned with OpenLux USD × group_ratio × exchange_rate', () => {
    // 2-c: $0.12 * Gpt-Image-1 (0.07353) * 6.68274 = ¥0.059
    expect(calcImage('openlux::gpt-image-2-c', 1)).toBeCloseTo(0.059, 4)
    expect(calcImage('openlux::gpt-image-2-c', 3)).toBeCloseTo(0.177, 4)
    expect(findBuiltinPricingCatalogEntry('image', 'openlux', 'gpt-image-2-c')?.pricing)
      .toMatchObject({ mode: 'flat', flatAmount: 0.059 })

    // 2.5-*-c: $0.16 * Gpt-Image-1 (0.07353) * 6.68274 = ¥0.0786
    for (const modelId of ['gpt-image-2.5-flare-c', 'gpt-image-2.5-sunburst-c']) {
      expect(calcImage(`openlux::${modelId}`, 1)).toBeCloseTo(0.0786, 4)
      expect(calcImage(`openlux::${modelId}`, 3)).toBeCloseTo(0.2358, 4)
      expect(findBuiltinPricingCatalogEntry('image', 'openlux', modelId)?.pricing)
        .toMatchObject({ mode: 'flat', flatAmount: 0.0786 })
    }
    // 2.6-*-c: $0.16 * Gpt-Image-2 (0.09192) * 6.68274 = ¥0.0983
    for (const modelId of ['gpt-image-2.6-flare-c', 'gpt-image-2.6-sunburst-c']) {
      expect(calcImage(`openlux::${modelId}`, 1)).toBeCloseTo(0.0983, 4)
      expect(calcImage(`openlux::${modelId}`, 3)).toBeCloseTo(0.2949, 4)
      expect(findBuiltinPricingCatalogEntry('image', 'openlux', modelId)?.pricing)
        .toMatchObject({ mode: 'flat', flatAmount: 0.0983 })
    }
  })

  it('fails closed for ratio-priced models without a deterministic per-image price', () => {
    expect(() => calcImage('openlux::gpt-image-2.6-flare', 1)).toThrow('Unknown image model pricing')
    expect(() => calcImage('openlux::gpt-image-2.6-sunburst', 1)).toThrow('Unknown image model pricing')
  })

  it('does not let user custom pricing silently enable an unpriced OpenLux model', () => {
    for (const modelId of ['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst']) {
      expect(() => calcImage(`openlux::${modelId}`, 1, {}, {
        image: { basePrice: 0.01 },
      })).toThrow('Unknown image model pricing')
    }
  })

  it('uses unified 1.0x parity retail pricing over each routed upstream OpenLux image model', () => {
    // Site-wide default multiplier is 1.0x parity; aligned to OpenLux live USD × group_ratio × 6.68274
    expect(calcImage('nori::nori-image-mini', 1)).toBeCloseTo(0.2182, 4)
    expect(calcImage('nori::nori-image-fast', 1)).toBeCloseTo(0.2182, 4)
    expect(calcImage('nori::nori-image', 1)).toBeCloseTo(0.0983, 4)
    expect(calcImage('nori::nori-image-pro', 1)).toBeCloseTo(0.0983, 4)
    expect(calcImage('nori::nori-image-2.6', 1)).toBeCloseTo(0.0983, 4)
    expect(calcImage('nori::nori-image-2.6-pro', 1)).toBeCloseTo(0.0983, 4)

    expect(findBuiltinPricingCatalogEntry('image', 'openlux', 'gpt-image-2.5-flare')?.pricing)
      .toMatchObject({ mode: 'flat', flatAmount: 0.2182 })
    expect(findBuiltinPricingCatalogEntry('image', 'openlux', 'gpt-image-2.5-sunburst')?.pricing)
      .toMatchObject({ mode: 'flat', flatAmount: 0.2182 })
  })
})
