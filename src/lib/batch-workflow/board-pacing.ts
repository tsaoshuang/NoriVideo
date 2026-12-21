import type { StoryboardStageParams } from './types'

export function pacingError(p: StoryboardStageParams, allowed?: number[]) {
  if (p.clipStrategy !== undefined && !['auto', 'fill', 'range'].includes(p.clipStrategy))
    return '请选择有效的镜头编排策略。'
  for (const n of [p.clipMinSec, p.clipMaxSec]) {
    if (n != null && (!Number.isInteger(n) || n < 1 || n > 60)) return '片段区间请填写 1–60 的整数秒。'
  }
  const target = p.boardTargetSec
  if (target != null && (!Number.isInteger(target) || target < 1 || target > 18000))
    return '目标总时长请填写 1–18000 的整数秒。'
  if (p.boardMode === 'strict') return
  if (p.clipStrategy === 'range') {
    if (!p.clipMinSec || !p.clipMaxSec || p.clipMinSec > p.clipMaxSec)
      return '请填写完整区间，起始秒数不能大于结束秒数。'
    if (allowed && (!allowed.includes(p.clipMinSec) || !allowed.includes(p.clipMaxSec)))
      return '区间端点必须是当前模型及单镜上限支持的秒数，请重新选择。'
  }
  if (allowed && target && (target < Math.min(...allowed) || target > Math.max(...allowed) * 300))
    return '目标总时长超出当前单镜时长和 300 镜容量，请调整。'
}

export function clipPlan(p: StoryboardStageParams, options: number[], seconds: number) {
  const allowed = [...new Set(options.filter(n=>Number.isFinite(n)&&n>0))].sort((a, b) => a - b)
  const high = allowed.at(-1) ?? 0
  const lo = p.clipStrategy === 'range' ? (p.clipMinSec ?? 0) : Math.ceil((high * 2) / 3)
  const hi = p.clipStrategy === 'range' ? (p.clipMaxSec ?? high) : high
  const preferred = allowed.filter((n) => n >= lo && n <= hi)
  const min = preferred[0] ?? 0,
    max = preferred.at(-1) ?? 0
  const fewest = max ? Math.ceil(seconds / max) : 0,
    most = min ? Math.floor(seconds / min) : 0
  return {
    min,
    max,
    preferred,
    estimate: fewest && most >= fewest ? (fewest === most ? `${fewest}` : `${fewest}–${most}`) : '',
  }
}

export function pacingInstruction(p: StoryboardStageParams, allowed: number[], seconds: number) {
  if (p.boardMode === 'strict' || !p.clipStrategy) return ''
  const target = seconds > 0 ? `本次合计优先贴近 ${seconds} 秒，避免为凑满单镜而延长。` : ''
  if (p.clipStrategy === 'auto') return `${target}镜数与剪辑节奏由 Skill 自主编排。`
  const { preferred, estimate } = clipPlan(p, allowed, seconds)
  return [
    target,
    `每条 shot 对应一次视频生成。单镜上限不是必须填满的时长；连续剧情优先选择 ${preferred.join('、')} 秒。先编排全剧连续片段，再按场景分配执行请求；技术分段和上游小镜不等于独立视频。`,
    estimate && !p.targetShotCount ? `按时长估算约 ${estimate} 个生成片段，按剧情调整。` : '',
    '将连续剧情组织成多切镜片段，保留内部小镜头，在 videoPrompt 内用从零开始的连续时间码写明每个小镜的切点、景别、动作和原声。跨场合并标注 sceneEndIndex。转场、剧情转折、素材引用限制或收尾可用较短合法时长。不得跨越不连续的场景强行合并，不删减台词或压缩到无法表演。',
  ].join('')
}

// Allocate whole seconds without changing the script or accumulating rounding drift.
export function distributeTarget<T extends { targetSec: number }>(chunks: T[], target?: number | null) {
  if (!target || !chunks.length) return chunks
  const total = chunks.reduce((n, c) => n + c.targetSec, 0)
  if (!total) return chunks
  let elapsed = 0,
    assigned = 0
  return chunks.map((c, i) => {
    elapsed += c.targetSec
    const end = i === chunks.length - 1 ? target : Math.round((target * elapsed) / total)
    const targetSec = end - assigned
    assigned = end
    return { ...c, targetSec }
  })
}
