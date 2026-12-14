import { videoSoundPolicy } from '@/lib/canvas/generator-options'
import { apiFetch } from '@/lib/api-fetch'
import { isTeamModelKey } from '@/lib/platform-services/team-model-mappings-contract'
import { videoTextPlan } from './video-text'
import { readCanvasGlobalStylePrompt, readCanvasVideoPrefixPrompt } from '@/lib/canvas/global-style-prompt'
import type { CanvasFlowNode as Node, CanvasFlowEdge as Edge } from './editor-types'
import type { CanvasGenerateRequest as Request } from './components/CanvasGenerator'
import {
  orderedReferenceSummaries,
  modelOptions,
  canvasProviderResolution,
  type CanvasGenerationModelOption as Model,
} from './generation/generate-request-core'
import {
  validateCanvasReferenceMedia,
  validateVideoReferenceMediaCombination,
  validateCanvasRequiredFields,
} from '@/lib/canvas/generation-input-schema'

export const running = (n: Node) =>
  n.data.__server?.status === 'RUNNING' || !!(n.data.generationTask && !n.data.generationTask.completed)
export const mediaUrl = (n: Node) => n.data.contentUrl || n.data.imageUrl || n.data.videoUrl || ''
export const ordinary = (n: Node) =>
  (n.type === 'image' || n.type === 'video') && !n.data.processType && !n.data.__canvasUnhydrated
export const label = (n: Node) => n.data.title || (n.type === 'image' ? '图片' : '视频')
// Cache input fingerprints and short display names, never media URLs or prompt text.
function digest(data: unknown) {
  const value = JSON.stringify(data)
  let h = 2166136261
  for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 16777619)
  return (h >>> 0).toString(36)
}
export function result(n: Node) {
  const d = n.data
  return digest([
    d.materialId,
    mediaUrl(n).split('?')[0],
    d.text,
    d.voiceDetached,
    ...(d.sourceMetadata?.voiceFileRevision ? [d.sourceMetadata.voiceFileRevision] : []),
    ...(d.sourceMetadata?.voiceMaterialId ? [d.sourceMetadata.voiceMaterialId] : []),
    d.__server?.status === 'SUCCEEDED' ? d.generation?.assetId : undefined,
  ])
}
export function inspectInputs(nodes: Node[], edges: Edge[]) {
  const byId = new Map(nodes.map((n) => [n.id, n])),
    parents = new Map<string, Set<string>>(),
    outputs = new Map<string, string>()
  for (const n of nodes) {
    const paused = new Set(n.data.generation?.pausedReferenceNodeIds)
    parents.set(n.id, new Set(n.data.generation?.referenceNodeIds?.filter(id => !paused.has(id))))
    outputs.set(n.id, result(n))
  }
  for (const e of edges) {
    if (!byId.get(e.target)?.data.generation?.pausedReferenceNodeIds?.includes(e.source))
      parents.get(e.target)?.add(e.source)
  }
  const signatures = new Map<string, string>()
  for (const n of nodes) {
    const inputs = Array.from(parents.get(n.id)!, (id) => [id, outputs.get(id)])
    signatures.set(n.id, digest([n.data.prompt?.trim() || '', inputs, n.data.shotVoices]))
  }
  return { byId, parents, outputs, signatures }
}
export type Inputs = ReturnType<typeof inspectInputs>
type Snapshot = { prompt: string; voice: string; refs: [string,string,string][] }
export type Baseline = Record<string, [string, string, Snapshot?]>
function snapshot(graph: Inputs, n: Node): Snapshot {
  return {
    prompt: digest(n.data.prompt?.trim() || ''), voice: digest(n.data.shotVoices || {}),
    refs: Array.from(graph.parents.get(n.id)!, (id) => {
      const parent = graph.byId.get(id)
      return [id, graph.outputs.get(id) || '', parent ? label(parent).slice(0,100) : '缺失素材']
    }),
  }
}
function describe(before: Snapshot, after: Snapshot, paused: string[] = []) {
  const changes: string[] = []
  const old = new Map(before.refs.map(r => [r[0],r]))
  for (const [id, stamp, name] of after.refs) {
    const prev = old.get(id)
    if (!prev) changes.push(`新增引用「${name}」`)
    else if (prev[1] !== stamp) changes.push(`「${name}」已更新`)
    old.delete(id)
  }
  for (const [id,,name] of old.values()) changes.push(`${paused.includes(id) ? '暂停' : '移除'}引用「${name}」`)
  if (!changes.length && before.refs.some(([id], i) => id !== after.refs[i]?.[0])) changes.push('引用顺序已调整')
  if (before.prompt !== after.prompt) changes.push('提示词已修改')
  if (before.voice !== after.voice) changes.push('分镜音色设置已修改')
  return changes
}
export function scan(graph: Inputs, old: Baseline) {
  const next: Baseline = {},
    changed = new Set<string>(),
    reasons = new Map<string,string[]>(),
    children = new Map<string, string[]>()
  for (const [id, n] of graph.byId) {
    const signature = graph.signatures.get(id)!,
      out = graph.outputs.get(id)!
    if (
      !ordinary(n) ||
      running(n) ||
      !mediaUrl(n) ||
      !n.data.generation?.modelKey ||
      n.data.__server?.status === 'FAILED'
    ) {
      if (old[id]) next[id] = old[id]
      continue
    }
    const previous = old[id]
    const current = snapshot(graph,n)
    // Older caches have no individual inputs. Start tracking at the first comparable state.
    next[id] = previous?.[2] && previous[0] === out ? previous : [out, signature, current]
    if (next[id][1] !== signature) {
      const details = describe(next[id][2]!,current,n.data.generation?.pausedReferenceNodeIds)
      if (details.length) { changed.add(id); reasons.set(id,details) }
    } else next[id][2] = current
    for (const p of graph.parents.get(id)!) {
      if (!children.has(p)) children.set(p, [])
      children.get(p)!.push(id)
    }
  }
  // Set iteration visits newly added descendants once even with shared dependencies.
  for (const id of changed) for (const child of children.get(id) || []) {
    if (changed.has(child)) continue
    changed.add(child)
    reasons.set(child,[`上游「${label(graph.byId.get(id)!)}」 · ${reasons.get(id)![0].split(' · ').at(-1)}`])
  }
  return { next, changed, reasons }
}
export function orderedPlan(graph: Inputs, stale: Set<string>, ids: string[]) {
  const seen = new Set<string>(),
    active = new Set<string>(),
    plan: string[] = []
  function add(id: string) {
    if (active.has(id)) throw Error('检测到循环引用，请先解除循环')
    if (seen.has(id)) return
    active.add(id)
    for (const p of graph.parents.get(id) || []) if (stale.has(p)) add(p)
    active.delete(id)
    seen.add(id)
    plan.push(id)
  }
  ids.forEach(add)
  return plan
}
// Older nodes saved `false` for every model without an output switch. Resolve
// opaque aliases once per replay batch against the current viewer's routes.
export async function savedSoundPolicies(projectId: string, nodes: Node[]) {
  const keys = new Set(nodes.flatMap(n => {
    const key = n.data.generation?.modelKey
    return n.type === 'video' && key && (isTeamModelKey(key) || key.startsWith('nori::')) ? [key] : []
  }))
  const policies = new Map<string,boolean>()
  if (!keys.size) return policies
  const response = await apiFetch(`/api/frameos/generation-config?projectId=${encodeURIComponent(projectId)}`, {cache:'no-store'})
  if (!response.ok) throw Error('无法确认视频模型的声音设置，请重试')
  const cfg: {videoModels: Model[]; modelAliases?: Record<string,string>} = await response.json()
  for (const key of keys) {
    const model = cfg.videoModels.find(m => m.modelKey === (cfg.modelAliases?.[key] || key))
    if (model) policies.set(key, !!(model.soundPolicy || videoSoundPolicy(model.runtimeModelKey || model.modelKey)))
  }
  return policies
}

export function repeat(n: Node, nodes: Node[], edges: Edge[]): Request {
  const g = n.data.generation
  if (!ordinary(n) || !g?.modelKey || running(n)) throw Error('节点未就绪，请在生成面板核对模型')
  const sources = edges
    .filter((e) => e.target === n.id)
    .map((e) => nodes.find((x) => x.id === e.source))
    .filter((x): x is Node => !!x)
  const linked = sources
    .filter((x) => x?.type === 'text' || x?.type === 'note')
    .map((x) => x?.data.text?.trim())
    .filter(Boolean)
    .join('\n\n')
  const prompt = n.type === 'video' ? videoTextPlan(n.data.prompt || '',sources,readCanvasVideoPrefixPrompt(nodes),readCanvasGlobalStylePrompt(nodes)).prompt : n.data.prompt?.trim() || linked
  if (!prompt) throw Error(`${label(n)} 缺少提示词`)
  const referenceNodeIds = g.referenceNodeIds || []
  return {
    nodeId: n.id,
    type: n.type === 'image' ? 'image' : 'video',
    prompt,
    ...(n.type === 'video' ? {videoDraft:n.data.prompt || ''} : {}),
    modelKey: g.modelKey,
    modelLabel: g.modelLabel || g.modelKey,
    referenceNodeIds,
    referenceSummary: orderedReferenceSummaries(referenceNodeIds, nodes, g.inputMode === 'firstlastframe'),
    referenceMentionNames: g.referenceMentionNames,
    inputMode: g.inputMode || 'text',
    aspectRatio: g.aspectRatio || '16:9',
    resolution: g.resolution || '',
    quality: g.quality || 'high',
    duration: g.duration || 5,
    providerControlsSound: n.type==='video' && (g.parameters?.providerControlsSound === true || !!videoSoundPolicy(g.modelKey)),
    generateAudio: g.generateAudio ?? false,
    count: 1,
    storyboard: false,
    audioMode: 'tts',
    audioVoice: '',
    audioGenre: '',
    audioSfxKind: '',
    omniReferenceTaskType: g.omniReferenceTaskType,
    ...(typeof g.parameters?.fps === 'number' ? { fps: g.parameters.fps } : {}),
  }
}
export function variant(req: Request, m: Model): Request {
  if (m.available === false || m.configured === false) throw Error('模型暂不可用')
  const video = req.type === 'video'
  if (video && req.inputMode === 'firstlastframe' && !m.firstLastFrame) throw Error('不支持首尾帧')
  const options = (key: string, preferred: string) => {
    const list = modelOptions(m, key)
    return list.length && !list.includes(preferred) ? list[0] : preferred
  }
  const resolution = canvasProviderResolution(req.type, options('resolution', req.resolution), m)
  const duration = video ? Number(options('duration', String(req.duration))) : req.duration
  if (video && (!Number.isFinite(duration) || duration <= 0)) throw Error('时长不兼容')
  const request = {
    ...req,
    modelKey: m.modelKey,
    modelLabel: m.name,
    aspectRatio: options('aspectRatio', req.aspectRatio),
    resolution,
    duration,
    count: 1,
    storyboard: false,
    createComparison: false,
    providerControlsSound: video && !!(m.soundPolicy || videoSoundPolicy(m.runtimeModelKey || m.modelKey)),
    generateAudio: video && !!m.supportGenerateAudio && (req.providerControlsSound || req.generateAudio),
    supportsOmniReferenceTaskMode: !!m.supportsOmniReferenceTaskMode,
  }
  if (req.fps && options('fps', String(req.fps)) !== String(req.fps)) delete request.fps
  const refs = req.referenceSummary || []
  if (m.inputSchema) {
    const errors = [
      ...validateCanvasReferenceMedia(m.inputSchema, refs, {
        enforceMinimums: true,
        requireKnownAudioDuration: false,
      }),
      ...validateCanvasRequiredFields(m.inputSchema, { ...request, voice: '' }),
    ]
    if (errors.length) throw Error(errors[0])
  }
  if (video) {
    const errors = validateVideoReferenceMediaCombination(refs, { allowAudioOnly: !!m.supportsAudioOnlyReference })
    if (errors.length) throw Error(errors[0])
  }
  return request
}
