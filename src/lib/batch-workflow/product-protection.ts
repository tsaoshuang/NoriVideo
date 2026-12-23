import type { PackageAudit } from './package-agent'
import type { BatchItemDTO } from './types'

const COMMERCE_STOPWORDS = /^(?:大家|家人|家人们|姐妹|姐妹们|宝宝|宝宝们|朋友|朋友们|直播间|小黄车|购物车|商品链接|购买链接|视频|画面|镜头|价格|原价|优惠|福利|好物|链接|自己|我们|你们|他们)$/

export function hasCommerceSignal(source: string): boolean {
  if (/(?:下单|小黄车|购物车|商品链接|购买链接|到手价|包邮|拍一发|限时秒杀|挂车)/.test(source)) return true
  return /直播间/.test(source) && /(?:带货|主播|上链接|优惠|原价|拍|买|抢购|福利|折扣)/.test(source)
}

const COMMERCE_NEARBY_RE =
  /(?:下单|小黄车|购物车|商品链接|购买链接|上链接|到手价|包邮|拍一发|限时|秒杀|挂车|优惠|特价|折扣|原价|福利|买一送|购买|入手|抢购|同款|推荐|规格|净含量|价格|售价|多少钱|[¥￥]\s*\d|\d+(?:\.\d+)?\s*(?:元|块钱|块|折)|直播间)/

function hasNearbyCommerceContext(source: string, name: string): boolean {
  let idx = source.indexOf(name)
  while (idx !== -1) {
    const start = Math.max(0, idx - 80)
    const end = Math.min(source.length, idx + name.length + 80)
    if (COMMERCE_NEARBY_RE.test(source.slice(start, end))) return true
    idx = source.indexOf(name, idx + name.length)
  }
  return false
}

// Only promote repeated, source-verifiable mentions with nearby commerce context. A replacement brief is never an original product.
export function originalProducts(source: string) {
  const names = new Set<string>()
  if (!hasCommerceSignal(source)) return []
  for (const match of source.matchAll(/(?:这款|这袋|这瓶|这盒|这罐|这支|这包|这个|手拿|拿着|一盘|一袋|一瓶|一盒|一包|一罐|一支|同款|推荐|入手|抢购)([\p{L}\p{N}·-]{3,32})/gu)) {
    const phrase = match[1]
    for (let i = phrase.length; i >= 3; i--) {
      const name = phrase.slice(0, i)
      if (/^(?:就|能|可以|都|只要|不到|直接|的|给)|(?:的|了|就|能|是|都|还|和|给|把|得)$/.test(name)) continue
      if (/^[一二三四五六七八九十百千万零两0-9]+$/.test(name)) continue
      if (COMMERCE_STOPWORDS.test(name)) continue
      if (source.split(name).length < 4) continue
      // Require more than one context, e.g. both 「这款…」 and 「手拿…」.
      if (source.split(name).length === source.split(match[0].slice(0, -phrase.length) + name).length) break
      if (!hasNearbyCommerceContext(source, name)) break
      names.add(name)
      break
    }
  }
  return [...names].filter(n => ![...names].some(other => other !== n && other.includes(n)))
}

export type Stage2CandidateProp = {
  name: string
  description?: string
  highConfidence: boolean
}

export function extractStage2CandidateProps(
  item: Pick<BatchItemDTO, 'inputPayload' | 'stageOutputs'>,
): Stage2CandidateProp[] {
  const s1 = item.stageOutputs?.script_analysis
  const source = s1?.editedScriptText || s1?.fullScriptText || item.inputPayload?.pastedScript || ''
  const highConfidenceSet = new Set(source ? originalProducts(source) : [])
  const byName = new Map<string, Stage2CandidateProp>()
  for (const prop of s1?.props || []) {
    const name = typeof prop?.name === 'string' ? prop.name.trim() : ''
    if (!name || byName.has(name)) continue
    const desc = typeof prop?.description === 'string' && prop.description.trim() ? prop.description.trim() : undefined
    const highConfidence = highConfidenceSet.has(name)
      || Array.from(highConfidenceSet).some((n) => n.includes(name) || name.includes(n))
    byName.set(name, { name, ...(desc ? { description: desc } : {}), highConfidence })
  }
  for (const name of highConfidenceSet) {
    const trimmed = name.trim()
    if (!trimmed || byName.has(trimmed)) continue
    byName.set(trimmed, { name: trimmed, highConfidence: true })
  }
  return Array.from(byName.values())
}


const CLAIM_WORDS_RE = /下单|包邮|运费|购物车|小黄车|库存|功效|优惠|特价|限量|零失败|保证|赠送|买一送|免费|直播间|价格|[售价标]价|净含量|规格|保质期|配料|无添加|治疗|治愈|疗效|降价|原价|买赠|翻倍/gi
const PRICE_AND_UNIT_RE = /[¥￥$%]|[0-9零一二三四五六七八九十百千万两]+(?:\.[0-9]+)?(?:元|块钱|折|斤|公斤|克|毫升|升|g\b|kg\b|ml\b)|[0-9零一二三四五六七八九十百千万两]+(?:\.[0-9]+)?块/gi
const NON_VISUAL_MEASURE_RE = /[0-9零一二三四五六七八九十百千万两]+(?:\.[0-9]+)?(?:块|袋|包|盒|瓶|罐|件|份|箱|支)/gu

function tokenCounts(text: string, re: RegExp): Map<string, number> {
  const counts = new Map<string, number>()
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`
  const matches = text.match(new RegExp(re.source, flags)) || []
  for (const m of matches) {
    const key = m.toLowerCase()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

function sameMultiset(before: string, after: string, re: RegExp): boolean {
  const b = tokenCounts(before, re)
  const a = tokenCounts(after, re)
  if (b.size !== a.size) return false
  for (const [k, count] of b) {
    if (a.get(k) !== count) return false
  }
  return true
}

// Only blocking can touch a product. Preserve the product label and quantity shown
// with it. A separate handoff (e.g. "又递过一袋") may be removed to fix continuity.
export function safeRewriteChange(field: string, before: string, after: string, products: string[]) {
  const beforeNorm = before.normalize('NFKC')
  const afterNorm = after.normalize('NFKC')
  if (!sameMultiset(beforeNorm, afterNorm, CLAIM_WORDS_RE)) return false
  if (!sameMultiset(beforeNorm, afterNorm, PRICE_AND_UNIT_RE)) return false
  if (field !== 'visualAction') {
    if (!sameMultiset(beforeNorm, afterNorm, NON_VISUAL_MEASURE_RE)) return false
    return products.every(name => !!name && before.split(name).length === after.split(name).length)
  }
  const measures = (v: string): string[] => (v.normalize('NFKC').match(/\d+(?:\.\d+)?[\p{L}]?|[零一二三四五六七八九十百千万两]+(?:袋|包|盒|瓶|罐|件|份|箱|支)/gu) || [])
  const original = measures(before)
  for (const q of measures(after)) {
    const i = original.indexOf(q)
    if (i === -1) return false
    original.splice(i, 1)
  }
  // A redundant handoff is not a sales quantity. Only permit its removal if
  // another identical unit is still visibly present in the same action.
  if (original.length && (original.length !== 1 || !/^一[袋包盒瓶罐件份箱支]$/.test(original[0]) ||
      !before.match(/又(?:递|交|送)(?:给|过|来)?一[袋包盒瓶罐件份箱支]/)?.[0].endsWith(original[0]) || !after.includes(original[0]))) return false
  return products.every(name => {
    if (!name) return false
    const signature = (v: string) => v.split(name).slice(0, -1).map(p => p.match(/[\d零一二三四五六七八九十百千万两]+(?:袋|包|盒|瓶|罐|件|份|箱|支)$/)?.[0] || '')
    return JSON.stringify(signature(before)) === JSON.stringify(signature(after))
  })
}

export type ProductProtectionViolation = {
  from: string
  to: string
  matchedName?: string
}

export class ProductProtectionError extends Error {
  violations: ProductProtectionViolation[]
  constructor(message: string, violations: ProductProtectionViolation[] = []) {
    super(message)
    this.name = 'ProductProtectionError'
    this.violations = violations
  }
}

export function preservationPrompt(names: string[]) {
  return [
    '【商品保护】replaceProduct=false。保留原稿商品、品牌、品类、包装、使用方法和演示菜品。商品不参与换皮，propRenameMap 不得为其改名。不得新增价格、功效、库存或优惠承诺。',
    names.length ? `原稿需原样保留的名称：${JSON.stringify(names)}。总纲及商品相关段落沿用原名，不在无关场次插入。` : '未确定名称时以原稿为准，不得编造商品。',
  ].join('\n')
}

export function verifyProducts(names: string[], step: '总纲' | '终稿', data: Record<string, unknown>, audit?: PackageAudit) {
  const mapping = data.propRenameMap
  const changes: string[] = []
  const violations: ProductProtectionViolation[] = []
  if (mapping && typeof mapping === 'object') {
    for (const [from, to] of Object.entries(mapping)) {
      if (typeof to !== 'string' || to.trim() === from.trim()) continue
      const matchedName = names.find(name => from.includes(name) || (from.length >= 3 && name.includes(from)))
      if (matchedName || /原商品|产品名称|商品名|商品包装|商品品牌/.test(from)) {
        changes.push(`${from} → ${to}`)
        violations.push({ from, to, ...(matchedName ? { matchedName } : {}) })
      }
    }
  }
  if (step === '终稿' && Array.isArray(data.scenes)) {
    const script = data.scenes.map(s => [s.dialogue,s.visualAction,s.voiceover,s.onscreenText].join('\n')).join('\n')
    for (const name of names) {
      if (!script.includes(name)) {
        changes.push(`正文缺少「${name}」`)
        violations.push({ from: name, to: '', matchedName: name })
      }
    }
  }
  if (changes.length) {
    const message = `${step}商品保护未通过：${changes.join('；')}。已停止本次改编，请核对原商品。`
    audit?.issues.push(message)
    throw new ProductProtectionError(message, violations)
  }
  if (names.length) audit?.events.push(`${step} · ${step === '总纲' ? '未发现违规改名' : '已核对正文名称'}：${names.join('、')}`)
  else audit?.issues.push(`${step} · 未自动识别原商品名，如有带货内容请人工核对。`)
}
