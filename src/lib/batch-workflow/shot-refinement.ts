import type { BatchItemDTO, StoryboardArtifact, StoryboardShotItem, WorkflowSkillDTO } from './types'
import { reconcileShotAssetMentions, stripAssetMentionsInDialogue } from './types'
import { mergeKey } from './board-merge'
import { assetIdentities, identity, scriptIdentity } from './stage-integrity'

export const refinementPath = 'references/seedance-prompt-refinement.md'
export const refinementLimit = 12
export type RefineRequest = { ids: string[]; note: string; retry?: string }
export type Refinement = {
  id: string; key: string; skillId: string; version: number; note: string; createdAt: string
  source: StoryboardArtifact; cancelled?: boolean; finished?: boolean; retry?: string
  entries: { id: string; status: 'pending' | 'running' | 'ready' | 'failed' | 'cancelled'; prompt?: string; error?: string; model?: string; cost?: number }[]
}
export type RefinementChange = { batch: string; action: 'apply' | 'restore' | 'cancel'; ids: string[] }

export function requiresPacingReview(skill?: WorkflowSkillDTO | null) {
  return skill?.requiresPacingReview===true || !!skill?.skillPackage?.files['SKILL.md']?.includes('S4_PACING_REVIEW_V2')
}

export function supportsRefinement(skill?: WorkflowSkillDTO | null) {
  if (!skill?.persistedPackage || skill.stage !== 'storyboard' || skill.packageOrigin !== 'stored') return false
  const files = skill.skillPackage?.files
  return files ? Boolean(files['SKILL.md']?.includes('S4_REFINE_V1') && files[refinementPath]?.trim()) : skill.supportsRefinement === true
}

export function refinementKey(item: BatchItemDTO, board = item.stageOutputs.storyboard) {
  return identity([scriptIdentity(item), assetIdentities(item), board?.videoModelKey, board?.aspectRatio,
    board?.shots.map(s => [s.shotId, s.shotIndex, s.sceneIndex, s.sceneEndIndex, s.durationSec, s.dialogue, s.visualDescription,
      s.cameraMovement, s.shotType, s.referencedAssetIds, s.referencedAssetNames, s.negativeConstraints, s.inputMode, s.videoPrompt])])
}

function idsValid(ids: string[], source: StoryboardArtifact) {
  return Array.isArray(ids) && ids.length > 0 && ids.length <= refinementLimit && new Set(ids).size === ids.length &&
    ids.every(id => typeof id === 'string' && !!id && source.shots.filter(s => s.shotId === id).length === 1)
}

export function checkRefinement(item: BatchItemDTO, skill: WorkflowSkillDTO, request: RefineRequest, worker: boolean) {
  const board = item.stageOutputs.storyboard, state = item.stageStates.storyboard
  if(requiresPacingReview(skill) && item.stageOutputs.pacingReviewedKey!==mergeKey(item)) throw Error('请先分析时长并确认合并，或明确保留当前编排，再进行精细化。')
  if (!board || state.stale || state.status !== (worker ? 'running' : 'waiting_review') || !supportsRefinement(skill) ||
      !request || !idsValid(request.ids, board) || typeof request.note !== 'string' || request.note.length > 1000 ||
      Object.keys(request).some(k => !['ids','note','retry'].includes(k))) throw Error('请选择当前待审核分镜的 1–12 镜，补充要求最多 1000 字。')
  const key = refinementKey(item)
  const prior = item.stageOutputs.refinements?.filter(r => r.key === key && r.skillId === skill.id && r.version === skill.version && r.note === request.note) ?? []
  for (const id of request.ids) {
    const last = prior.find(r => r.entries.some(e => e.id === id))
    if (last && (!last.finished || last.entries.find(e => e.id === id)?.status === 'ready')) throw Error('该镜已生成或正在处理，请查看已有候选。')
    if (last?.id !== request.retry) throw Error('请从最新记录仅重试失败或已取消的镜头。')
  }
}

export function lockedShot(s: StoryboardShotItem) {
  return { shotId: s.shotId, shotIndex: s.shotIndex, durationSec: s.durationSec, dialogue: s.dialogue ?? '',
    referencedAssetIds: s.referencedAssetIds, visualDescription: s.visualDescription }
}

export function checkedPrompt(text: string) {
  if (text.length > 4000) throw Error(`视频提示词共 ${text.length} 字符，超过 4000 字符上限，请缩短后重试。`)
  return text
}

export function readRefined(raw: string, shot: StoryboardShotItem, item: BatchItemDTO) {
  const result = JSON.parse(raw), locked = lockedShot(shot)
  if (!result || Object.keys(result).length !== Object.keys(locked).length + 1 || typeof result.videoPrompt !== 'string' ||
      Object.entries(locked).some(([k,v]) => JSON.stringify(result[k]) !== JSON.stringify(v))) throw Error('镜号、时长、剧情、对白或资产字段与原镜不符。')
  const prompt = checkedPrompt(result.videoPrompt.trim()), source = shot.videoPrompt
  const header = prompt.match(/^第(\d+)镜\s*0\s*[-–—~至]\s*(\d+(?:\.\d+)?)\s*(?:s|秒)(?=\s|$)/i)
  if (!header || Number(header[1]) !== shot.shotIndex || Number(header[2]) !== shot.durationSec || !prompt.includes('\n') ||
      /```|系统提示|输出契约|S4_REFINE|SKILL\.md|作为.{0,6}模型|以下是/.test(prompt) || /第\d+镜/.test(prompt.slice(header[0].length))) throw Error('请核对镜号时间、自然分段和正文格式。')
  const quotes = (s: string) => s.match(/“[^”]*”|「[^」]*」|"[^"\n]*"|『[^』]*』/g) ?? []
  if (JSON.stringify(quotes(source)) !== JSON.stringify(quotes(prompt)) || (shot.dialogue?.trim() && shot.dialogue.trim().split('\n').filter(Boolean).some(line=>!prompt.includes(line)))) throw Error('对白或引文与原镜不一致。')
  const assets = item.stageOutputs.asset_extraction?.items ?? []
  const mentions = (s: string) => s.match(/@[^\s，。！？、；：,.!?:;（）()【】「」“”@]+/gu) ?? []
  const refs = reconcileShotAssetMentions(prompt, assets).referencedAssetIds
  if (JSON.stringify(mentions(source)) !== JSON.stringify(mentions(prompt)) || (source.match(/@/g)?.length ?? 0) !== (prompt.match(/@/g)?.length ?? 0) ||
      JSON.stringify(refs) !== JSON.stringify(reconcileShotAssetMentions(source, assets).referencedAssetIds) ||
      refs.some(id => !shot.referencedAssetIds.includes(id)) || shot.referencedAssetIds.some(id => !assets.some(a => a.id === id)) ||
      stripAssetMentionsInDialogue(prompt, assets).videoPrompt !== prompt) throw Error('资产白名单或 @ 绑定发生变化。')
  return prompt
}

export function changeBoard(item: BatchItemDTO, change: RefinementChange, skill: WorkflowSkillDTO) {
  const batch = item.stageOutputs.refinements?.find(b => b.id === change.batch)
  const current = item.stageOutputs.storyboard
  if (!batch?.finished || !current || !idsValid(change.ids, batch.source) || !['apply','restore'].includes(change.action) ||
      batch.skillId !== skill.id || batch.version !== skill.version || !supportsRefinement(skill) || item.stageStates.storyboard.stale ||
      item.stageStates.storyboard.status !== 'waiting_review' || Object.values(item.stageStates).some(s => s.status === 'running')) throw Error('当前版本不可应用，请核对分镜、安装包和任务状态。')
  const shots = current.shots.map((s, i) => {
    const original = batch.source.shots[i], entry = batch.entries.find(e => e.id === s.shotId)
    if (!original || original.shotId !== s.shotId || (s.videoPrompt !== original.videoPrompt && s.videoPrompt !== entry?.prompt)) throw Error('分镜已有人工或其他版本修改，未覆盖。')
    return { ...s, videoPrompt: original.videoPrompt }
  })
  if (refinementKey(item, { ...current, shots }) !== batch.key) throw Error('剧本、资产或分镜已更改，未覆盖。')
  for (const id of change.ids) {
    const i = shots.findIndex(s => s.shotId === id), entry = batch.entries.find(e => e.id === id)
    if (i < 0 || !entry?.prompt || entry.status !== 'ready' || (change.action === 'restore' && current.shots[i].videoPrompt !== entry.prompt)) throw Error('没有可用的候选或恢复点。')
  }
  return { ...current, shots: current.shots.map((s, i) => !change.ids.includes(s.shotId) ? s : {
    ...s, videoPrompt: change.action === 'restore' ? shots[i].videoPrompt : batch.entries.find(e => e.id === s.shotId)!.prompt!,
  }) }
}
