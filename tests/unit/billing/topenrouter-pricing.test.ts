import { describe, expect, it } from 'vitest'
import { calcVideo, calcVideoByDuration, calcVideoByTokens } from '@/lib/billing/cost'
import { listBuiltinCapabilityCatalog } from '@/lib/model-capabilities/catalog'
import { listBuiltinPricingCatalog } from '@/lib/model-pricing/catalog'
import { listTopenrouterCatalogModels, listTopenrouterSelectableModels } from '@/lib/providers/topenrouter/catalog'

// TopenRouter 合同折后价（对齐《视频模型价格表sd和wan3.xlsx》）：
// - Seedance 2.5（7 折）：49 / 29.4（480p/720p）、53.9 / 32.2（1080p）元/百万 token
// - wan3.0-video（4.3 折）：480P 0.129 元/秒（0.645/5s）、720P 0.258 元/秒（1.29/5s）、1080P 0.516 元/秒（2.58/5s）
// - wan3.0-video-prime（5 折）：480P 0.225 元/秒（1.125/5s）、720P 0.45 元/秒（2.25/5s）、1080P 0.90 元/秒（4.50/5s）
// - Wan 3.0 含参考视频按 (输入秒数 + 输出秒数) 计费
describe('topenrouter pricing & catalog parity', () => {
  it('publishes one capability and one pricing entry for every selectable catalog model', () => {
    const models = listTopenrouterCatalogModels()
    const capabilities = listBuiltinCapabilityCatalog().filter((entry) => entry.provider === 'topenrouter')
    const pricing = listBuiltinPricingCatalog().filter((entry) => entry.provider === 'topenrouter')

    expect(listTopenrouterSelectableModels().map((model) => model.modelId).sort()).toEqual([
      'doubao-seedance-2-5-260628',
      'doubao-seedance-2-5-260628-exp',
      'wan3.0-video',
      'wan3.0-video-prime',
    ])
    expect(capabilities).toHaveLength(models.length)
    expect(pricing).toHaveLength(models.length)
  })

  it('Seedance 2.5 720p 5s matches TopenRouter 70% discounted rate (~¥5.292)', () => {
    const cost = calcVideo('topenrouter::doubao-seedance-2-5-260628', '720p', 1, { duration: 5, containsVideoInput: false })
    expect(cost).toBeCloseTo(108_000 / 1_000_000 * 49, 6)
    expect(cost).toBeCloseTo(5.292, 3)
  })

  it.each([
    ['topenrouter::doubao-seedance-2-5-260628', false, '720p', 49],
    ['topenrouter::doubao-seedance-2-5-260628-exp', true, '720p', 29.4],
    ['topenrouter::doubao-seedance-2-5-260628', false, '1080p', 53.9],
    ['topenrouter::doubao-seedance-2-5-260628-exp', true, '1080p', 32.2],
    ['huimengi::seedance-2.5', false, '720p', 70],
    ['huimengi::seedance-2.5', true, '1080p', 46],
    ['kuaizi::doubao-seedance-2-5-260628', false, '480p', 70],
  ])('%s containsVideoInput=%s %s settles at expected rate', (model, containsVideoInput, resolution, rate) => {
    expect(calcVideoByTokens(model, 1_000_000, { containsVideoInput, resolution })).toBeCloseTo(rate, 5)
  })

  it('wan3.0-video scales 4.3折 per-second rates across 480p/720p/1080p and bills input + output seconds', () => {
    const modelKey = 'topenrouter::wan3.0-video'
    expect(calcVideo(modelKey, '480p', 1, { resolution: '480p', duration: 5, generateAudio: true })).toBeCloseTo(0.645, 8)
    expect(calcVideo(modelKey, '720p', 1, { resolution: '720p', duration: 5, generateAudio: false })).toBeCloseTo(1.29, 8)
    expect(calcVideo(modelKey, '1080p', 1, { resolution: '1080p', duration: 10, generateAudio: true })).toBeCloseTo(5.16, 8)
    expect(calcVideoByDuration(modelKey, 7.5, '720p', 1)).toBeCloseTo(1.935, 8)
    expect(calcVideoByDuration(modelKey, 2, '480p', 1)).toBeCloseTo(0.258, 8)
    expect(calcVideoByDuration(modelKey, 30, '1080p', 1)).toBeCloseTo(15.48, 8)

    // Excel example: wan3.0-video 480p (¥0.129/s), input 5s + output 5s = 10s -> ¥1.29
    expect(calcVideo(modelKey, '480p', 1, {
      resolution: '480p',
      duration: 5,
      containsVideoInput: true,
      inputVideoSeconds: 5,
    })).toBeCloseTo(1.29, 8)
    expect(calcVideoByDuration(modelKey, 5, '480p', 1, {
      resolution: '480p',
      containsVideoInput: true,
      inputVideoSeconds: 5,
    })).toBeCloseTo(1.29, 8)
  })

  it('wan3.0-video-prime scales 5.0折 per-second rates across 480p/720p/1080p and bills input + output seconds', () => {
    const modelKey = 'topenrouter::wan3.0-video-prime'
    expect(calcVideo(modelKey, '480p', 1, { resolution: '480p', duration: 5, generateAudio: true })).toBeCloseTo(1.125, 8)
    expect(calcVideo(modelKey, '720p', 1, { resolution: '720p', duration: 5, generateAudio: false })).toBeCloseTo(2.25, 8)
    expect(calcVideo(modelKey, '1080p', 1, { resolution: '1080p', duration: 10, generateAudio: true })).toBeCloseTo(9.0, 8)
    expect(calcVideoByDuration(modelKey, 7.5, '720p', 1)).toBeCloseTo(3.375, 8)
    expect(calcVideoByDuration(modelKey, 2, '480p', 1)).toBeCloseTo(0.45, 8)
    expect(calcVideoByDuration(modelKey, 30, '1080p', 1)).toBeCloseTo(27.0, 8)

    // Prime 720p (¥0.45/s), input 5s + output 5s = 10s -> ¥4.50
    expect(calcVideo(modelKey, '720p', 1, {
      resolution: '720p',
      duration: 5,
      containsVideoInput: true,
      inputVideoSeconds: 5,
    })).toBeCloseTo(4.5, 8)
    expect(calcVideoByDuration(modelKey, 5, '720p', 1, {
      resolution: '720p',
      containsVideoInput: true,
      inputVideoSeconds: 5,
    })).toBeCloseTo(4.5, 8)
  })
})
