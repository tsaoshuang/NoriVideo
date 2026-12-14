import { parseModelKeyStrict } from '@/lib/model-config-contract'
import { findBuiltinCapabilities } from '@/lib/model-capabilities/catalog'
import { findBuiltinPricingCatalogEntry, type PricingApiType } from '@/lib/model-pricing/catalog'
import {
  getProviderOfficialDiscountRate,
  resolveOfficialVideoBaseAmount,
  resolveOfficialVideoFamily,
} from '@/lib/model-pricing/official-video-base'
import { isTokenTierPricingEntry } from '@/lib/model-pricing/lookup'
import { readOpenLuxLiveModelPrice } from '@/lib/providers/openlux/pricing-sync'
import {
  calcUpstreamImage,
  calcUpstreamText,
  calcUpstreamVideo,
  calcUpstreamVoice,
  isSeedance2TokenPricedModel,
} from '@/lib/billing/cost'
import { POINTS_PER_CNY } from '@/lib/billing/credit-policy'
import type { CatalogModelType, RouteFixedRetailPrice, RoutePricingMode, ServiceConfigModel } from '@/lib/service-config'

export interface RuntimeModelCapabilityAndPriceSummary {
  modelKey: string
  type: CatalogModelType
  capabilityText: string
  /** Concise upstream unit price label (1.0x CNY), e.g. "720p ¥1.80/5s" or "¥0.098/张" */
  upstreamPriceText: string
  /** Human-readable cost origin tag, e.g. "OpenLux 最低组: Aistudio-Gemini-3" or "官方 × 0.6" */
  costOriginText?: string
  /** Numeric sample upstream cost in CNY (for instant retail = sample * multiplier display) */
  sampleUnit: string
  sampleUpstreamCny: number | null
  /** LLM-specific input/output per 1M tokens upstream cost (CNY) */
  sampleInputCny?: number | null
  sampleOutputCny?: number | null
  /** True when token-metered (Seedance 2.x) */
  isTokenMetered?: boolean
  /** Billing unit for video models ('request' for flat per-video models) */
  videoBillingUnit?: 'second' | 'request'
  /** Multi-resolution 5s upstream samples for video models (e.g. 480P / 720P / 1080P) */
  videoTierSamples?: Array<{ resolution: string; upstream5sCny: number }>
  /** True when OpenLux live snapshot reports this model as delisted / unavailable */
  delisted?: boolean
  /** Warning flag from OpenLux live sync (e.g. 'TOKEN_METERED_IMAGE') */
  pricingWarning?: 'TOKEN_METERED_IMAGE'
}

export type RoutePricingHealth = 'parity' | 'healthy' | 'thin' | 'danger'

export function fmtCnyCompact(v: number): string {
  if (!Number.isFinite(v)) return '--'
  if (v >= 10) return `¥${v.toFixed(2).replace(/\.?0+$/, '')}`
  if (v >= 0.1) {
    const fixed3 = v.toFixed(3)
    return fixed3.endsWith('0') ? `¥${v.toFixed(2)}` : `¥${fixed3}`
  }
  return `¥${v.toFixed(3).replace(/0+$/, '')}`
}

export function formatRetailPriceFromSummary(
  summary: RuntimeModelCapabilityAndPriceSummary | undefined,
  multiplier = 1,
  pricingMode: RoutePricingMode = 'multiplier',
  fixedRetailPrice?: RouteFixedRetailPrice,
): { retailCnyText: string; retailPointsText: string; health: RoutePricingHealth; healthLabel: string } {
  if (!summary) {
    return { retailCnyText: '未定价', retailPointsText: '--', health: 'danger', healthLabel: '未配置通道' }
  }
  if (summary.delisted) {
    return { retailCnyText: '上游已下架', retailPointsText: '--', health: 'danger', healthLabel: '上游下架' }
  }
  if (summary.sampleUpstreamCny === null) {
    return { retailCnyText: '未定价', retailPointsText: '--', health: 'danger', healthLabel: '未定价' }
  }

  const upstream = summary.sampleUpstreamCny
  let retailCny: number
  let antiInversion = false
  const isParityMode = pricingMode !== 'fixed' && Math.abs((Number.isFinite(multiplier) ? multiplier : 1) - 1) < 1e-6

  if (pricingMode === 'fixed' && fixedRetailPrice) {
    if (summary.type === 'llm') {
      const fixedIn = fixedRetailPrice.inputPerMillionCny ?? summary.sampleInputCny ?? 0
      const fixedOut = fixedRetailPrice.outputPerMillionCny ?? summary.sampleOutputCny ?? 0
      const upIn = summary.sampleInputCny ?? 0
      const upOut = summary.sampleOutputCny ?? 0
      const effIn = Math.max(fixedIn, upIn)
      const effOut = Math.max(fixedOut, upOut)
      antiInversion = fixedIn + 1e-9 < upIn || fixedOut + 1e-9 < upOut
      const ptsIn = Math.round(effIn * POINTS_PER_CNY)
      const ptsOut = Math.round(effOut * POINTS_PER_CNY)
      const health = evaluateHealth(effOut, upOut, false, antiInversion, false)
      return {
        retailCnyText: `入 ${fmtCnyCompact(effIn)} / 出 ${fmtCnyCompact(effOut)}`,
        retailPointsText: `${ptsIn}/${ptsOut} 积分/M`,
        ...health,
      }
    }
    const fixedFlat = fixedRetailPrice.flatCny ?? upstream
    antiInversion = fixedFlat + 1e-9 < upstream
    retailCny = Math.max(fixedFlat, upstream)
  } else {
    const safeMult = Number.isFinite(multiplier) && multiplier >= 1 ? multiplier : 1
    retailCny = Math.round(upstream * safeMult * 10_000) / 10_000
    if (summary.type === 'llm' && typeof summary.sampleInputCny === 'number' && typeof summary.sampleOutputCny === 'number') {
      const effIn = Math.round(summary.sampleInputCny * safeMult * 10_000) / 10_000
      const effOut = Math.round(summary.sampleOutputCny * safeMult * 10_000) / 10_000
      const ptsIn = Math.round(effIn * POINTS_PER_CNY)
      const ptsOut = Math.round(effOut * POINTS_PER_CNY)
      const health = evaluateHealth(effOut, summary.sampleOutputCny, isParityMode, false, false)
      return {
        retailCnyText: `入 ${fmtCnyCompact(effIn)} / 出 ${fmtCnyCompact(effOut)}`,
        retailPointsText: `${ptsIn}/${ptsOut} 积分/M`,
        ...health,
      }
    }
  }

  const points = Math.round(retailCny * POINTS_PER_CNY)
  const health = evaluateHealth(retailCny, upstream, isParityMode, antiInversion, false)
  if (summary.type === 'video' && pricingMode !== 'fixed' && summary.videoTierSamples && summary.videoTierSamples.length > 1) {
    const safeMult = Number.isFinite(multiplier) && multiplier >= 1 ? multiplier : 1
    const prefix = summary.isTokenMetered ? '~' : ''
    const isPerRequest = summary.videoBillingUnit === 'request'
    const tierPriceText = summary.videoTierSamples
      .map((tier) => {
        const tierRetail = Math.round(tier.upstream5sCny * safeMult * 10_000) / 10_000
        return `${tier.resolution.toUpperCase()} ${prefix}${fmtCnyCompact(tierRetail)}`
      })
      .join(' / ')
    const tierPtsText = summary.videoTierSamples
      .map((tier) => Math.round(tier.upstream5sCny * safeMult * POINTS_PER_CNY))
      .join(' / ')
    return {
      retailCnyText: `${tierPriceText} (${isPerRequest ? '按条' : '5s'})`,
      retailPointsText: `${tierPtsText} 积分/${isPerRequest ? '条' : '5s'}`,
      ...health,
    }
  }
  return {
    retailCnyText: `${fmtCnyCompact(retailCny)}/${summary.sampleUnit}`,
    retailPointsText: `${points} 积分/${summary.sampleUnit}`,
    ...health,
  }
}

function evaluateHealth(
  retail: number,
  upstream: number,
  isParityMode: boolean,
  antiInversion: boolean,
  delisted: boolean,
): { health: RoutePricingHealth; healthLabel: string } {
  if (delisted) return { health: 'danger', healthLabel: '上游下架' }
  if (antiInversion || retail + 1e-9 < upstream) {
    return { health: 'danger', healthLabel: '倒挂保护中' }
  }
  if (isParityMode || Math.abs(retail - upstream) <= 1e-9) {
    return { health: 'parity', healthLabel: '1.0x 平价' }
  }
  // 0.7x lowest membership discount still retains >= 1.25x upstream
  if (retail * 0.7 + 1e-9 >= upstream * 1.25) {
    return { health: 'healthy', healthLabel: '健康' }
  }
  return { health: 'thin', healthLabel: '偏薄预警' }
}

export function buildRuntimeModelSummary(
  model: Pick<ServiceConfigModel, 'provider' | 'modelId' | 'type'>,
): RuntimeModelCapabilityAndPriceSummary | null {
  if (model.type !== 'llm' && model.type !== 'image' && model.type !== 'video' && model.type !== 'audio') {
    return null
  }
  const modelKey = `${model.provider}::${model.modelId}`
  const parsed = parseModelKeyStrict(modelKey)
  if (!parsed) return null

  const caps = findBuiltinCapabilities(model.type, parsed.provider, parsed.modelId)
  const capParts: string[] = []
  if (model.type === 'video' && caps?.video) {
    const res = caps.video.resolutionOptions
    if (Array.isArray(res) && res.length > 0) {
      capParts.push(res.map((r) => String(r).toUpperCase()).join('/'))
    }
    const durs = caps.video.durationOptions?.filter((d): d is number => typeof d === 'number')
    if (durs && durs.length > 0) {
      const minD = Math.min(...durs)
      const maxD = Math.max(...durs)
      capParts.push(minD === maxD ? `${minD}s` : `${minD}~${maxD}s`)
    }
    if (caps.video.supportGenerateAudio) capParts.push('含音效')
    if (caps.video.firstlastframe) capParts.push('首尾帧')
  } else if (model.type === 'image' && caps?.image) {
    const res = caps.image.resolutionOptions
    if (Array.isArray(res) && res.length > 0) {
      capParts.push(res.map((r) => String(r).toUpperCase()).join('/'))
    }
    if (caps.image.supportsInpaint) capParts.push('局部重绘')
  } else if (model.type === 'audio' && caps?.audio) {
    const modes = caps.audio.modeOptions
    if (Array.isArray(modes) && modes.length > 0) capParts.push(modes.join('/').toUpperCase())
  }

  let upstreamPriceText = '未定价'
  let costOriginText: string | undefined
  let sampleUnit = '次'
  let sampleUpstreamCny: number | null = null
  let sampleInputCny: number | null = null
  let sampleOutputCny: number | null = null
  let isTokenMetered = false
  let videoBillingUnit: 'second' | 'request' | undefined
  let videoTierSamples: Array<{ resolution: string; upstream5sCny: number }> | undefined
  let delisted = false
  let pricingWarning: 'TOKEN_METERED_IMAGE' | undefined

  if (parsed.provider === 'openlux') {
    const live = readOpenLuxLiveModelPrice(parsed.modelId)
    if (live) {
      if (live.delisted || live.available === false) {
        delisted = true
        costOriginText = 'OpenLux 已下架'
      } else if (live.pricingWarning === 'TOKEN_METERED_IMAGE') {
        pricingWarning = 'TOKEN_METERED_IMAGE'
        costOriginText = live.resolvedGroup
          ? `OpenLux 按 Token 估算 (${live.resolvedGroup} · 建议切 -c)`
          : '静态兜底 (按 Token 生图，建议切 -c)'
      } else if (live.resolvedGroup) {
        costOriginText = `OpenLux 最低组: ${live.resolvedGroup}`
      }
    } else {
      costOriginText = '静态成本表 (待同步)'
    }
  }

  try {
    if (model.type === 'llm') {
      const inCost = calcUpstreamText(modelKey, 1_000_000, 0)
      const outCost = calcUpstreamText(modelKey, 0, 1_000_000)
      upstreamPriceText = `入 ${fmtCnyCompact(inCost)} / 出 ${fmtCnyCompact(outCost)} (每百万 tok)`
      sampleUnit = '百万输出'
      sampleUpstreamCny = outCost
      sampleInputCny = inCost
      sampleOutputCny = outCost
      if (parsed.provider === 'ark') {
        costOriginText = '火山方舟官方价'
        if (parsed.modelId === 'doubao-seed-2-1-pro-260628') {
          capParts.push('S1 视频理解专用（不进文本对话下拉）')
        }
      }
    } else if (model.type === 'image') {
      const entry = findBuiltinPricingCatalogEntry('image', parsed.provider, parsed.modelId)
      const baseCost = calcUpstreamImage(modelKey, 1)
      if (entry?.pricing.mode === 'capability' && entry.pricing.tiers?.length) {
        const tiersLabel = entry.pricing.tiers
          .map((t) => `${String(t.when.resolution || '').toUpperCase()} ${fmtCnyCompact(t.amount)}`)
          .join(' / ')
        upstreamPriceText = `${tiersLabel} (每张)`
      } else {
        upstreamPriceText = `${fmtCnyCompact(baseCost)}/张`
      }
      sampleUnit = '张'
      sampleUpstreamCny = baseCost
      if (parsed.provider === 'bopbop') {
        costOriginText = 'BopBop 官网直连价'
      }
    } else if (model.type === 'video') {
      const entry = findBuiltinPricingCatalogEntry('video' as PricingApiType, parsed.provider, parsed.modelId)
      const isPerRequest = entry?.pricing.unit === 'request'
      const resList = caps?.video?.resolutionOptions?.map((r) => String(r)) || ['720p']
      const defaultRes = resList.find((r) => r.toLowerCase() === '480p')
        || resList.find((r) => r.toLowerCase() === '720p')
        || resList[0]
        || '480p'
      const computedTiers: Array<{ resolution: string; upstream5sCny: number }> = []
      for (const res of resList) {
        try {
          const val = calcUpstreamVideo(modelKey, res, 1, {
            resolution: res,
            duration: 5,
            containsVideoInput: false,
          })
          if (Number.isFinite(val) && val > 0) {
            computedTiers.push({ resolution: res, upstream5sCny: val })
          }
        } catch {
          // Skip unpriced tier gracefully
        }
      }
      const sample5s = computedTiers.find((t) => t.resolution.toLowerCase() === defaultRes.toLowerCase())?.upstream5sCny
        ?? calcUpstreamVideo(modelKey, defaultRes, 1, {
          resolution: defaultRes,
          duration: 5,
          containsVideoInput: false,
        })
      if (computedTiers.length > 0) {
        videoTierSamples = computedTiers
      }
      isTokenMetered = isSeedance2TokenPricedModel(modelKey)
      if (isPerRequest) {
        videoBillingUnit = 'request'
      }
      sampleUnit = isPerRequest ? '条' : `5s ${defaultRes.toUpperCase()}`
      sampleUpstreamCny = sample5s
      const discountRate = getProviderOfficialDiscountRate(parsed.provider)
      const family = resolveOfficialVideoFamily(parsed.modelId)
      const entryIsToken = entry ? isTokenTierPricingEntry(entry) : isTokenMetered
      const officialBase = family
        ? resolveOfficialVideoBaseAmount(family, { resolution: defaultRes, containsVideoInput: false }, entryIsToken)
        : null
      if (discountRate !== null && officialBase !== null) {
        costOriginText = `官方 × ${discountRate}`
      } else if (parsed.provider === 'bopbop') {
        costOriginText = 'BopBop 官网直连价'
      } else if (parsed.provider === 'bytestream') {
        costOriginText = 'ByteStream 网关基准价'
      } else if (parsed.provider === 'topenrouter') {
        costOriginText = parsed.modelId === 'wan3.0-video'
          ? 'TopenRouter 合同 4.3 折'
          : parsed.modelId === 'wan3.0-video-prime'
            ? 'TopenRouter 合同 5.0 折'
            : 'TopenRouter 合同 7.0 折'
      } else {
        costOriginText = '供应商静态表'
      }
      const tierSummaryText = computedTiers.length > 1
        ? computedTiers
            .map((t) => `${t.resolution.toUpperCase()} ${isTokenMetered ? '~' : ''}${fmtCnyCompact(t.upstream5sCny)}`)
            .join(' / ')
        : null
      if (isTokenMetered) {
        const rate720 = discountRate !== null && officialBase !== null
          ? Math.round(officialBase.amount * discountRate * 10_000) / 10_000
          : (
            entry?.pricing.tiers?.find((t) => t.when.containsVideoInput === false && !t.when.resolution)?.amount
            ?? entry?.pricing.tiers?.find((t) => t.when.containsVideoInput === false && String(t.when.resolution || '').toLowerCase() === '720p')?.amount
            ?? entry?.pricing.tiers?.find((t) => t.when.containsVideoInput === undefined && String(t.when.resolution || '').toLowerCase() === '720p')?.amount
          )
        upstreamPriceText = tierSummaryText
          ? `${tierSummaryText} (5s${rate720 ? ` · ${fmtCnyCompact(rate720)}/M tok` : ''})`
          : (rate720
            ? `约 ${fmtCnyCompact(sample5s)}/5s ${defaultRes.toUpperCase()} (${fmtCnyCompact(rate720)}/M tok)`
            : `约 ${fmtCnyCompact(sample5s)}/5s ${defaultRes.toUpperCase()}`)
      } else if (isPerRequest) {
        upstreamPriceText = tierSummaryText
          ? `${tierSummaryText} (按条)`
          : `${fmtCnyCompact(sample5s)}/条 ${defaultRes.toUpperCase()}`
      } else {
        upstreamPriceText = tierSummaryText
          ? `${tierSummaryText} (5s)`
          : `${fmtCnyCompact(sample5s)}/5s ${defaultRes.toUpperCase()}`
      }
    } else if (model.type === 'audio') {
      const per10s = calcUpstreamVoice(10, modelKey)
      const per1s = calcUpstreamVoice(1, modelKey)
      upstreamPriceText = `${fmtCnyCompact(per1s)}/秒 (${fmtCnyCompact(per10s)}/10s)`
      // BILL-002: Keep sampleUnit & sampleUpstreamCny aligned with fixedRetailPrice.flatCny (¥/1s)
      sampleUnit = '秒'
      sampleUpstreamCny = per1s
      costOriginText = '供应商静态表'
    }
  } catch {
    // Keep safe '未定价' fallback for unpriced discovery entries
  }

  return {
    modelKey,
    type: model.type,
    capabilityText: capParts.join(' · ') || (model.type === 'llm' ? '文本对话与剧本创作' : '标准能力'),
    upstreamPriceText,
    ...(costOriginText ? { costOriginText } : {}),
    sampleUnit,
    sampleUpstreamCny,
    ...(sampleInputCny !== null ? { sampleInputCny } : {}),
    ...(sampleOutputCny !== null ? { sampleOutputCny } : {}),
    ...(isTokenMetered ? { isTokenMetered: true } : {}),
    ...(videoBillingUnit ? { videoBillingUnit } : {}),
    ...(videoTierSamples ? { videoTierSamples } : {}),
    ...(delisted ? { delisted: true } : {}),
    ...(pricingWarning ? { pricingWarning } : {}),
  }
}

export function buildRuntimeModelSummariesMap(
  models: readonly Pick<ServiceConfigModel, 'provider' | 'modelId' | 'type'>[],
): Record<string, RuntimeModelCapabilityAndPriceSummary> {
  const result: Record<string, RuntimeModelCapabilityAndPriceSummary> = {}
  for (const model of models) {
    const summary = buildRuntimeModelSummary(model)
    if (summary) result[summary.modelKey] = summary
  }
  return result
}
