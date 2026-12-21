import type { BatchItemDTO, StoryboardArtifact, WorkflowSkillDTO } from './types'
import { lockedShot, readRefined, refinementKey, refinementLimit, supportsRefinement, type Refinement, type RefineRequest } from './shot-refinement'
import { resolveReuse } from './stage-integrity'
import { inspectRequiredReferences } from './stage-engine'

export function fullRefinementPrompt(skill: WorkflowSkillDTO) {
  const files = skill.skillPackage?.files
  if (!files || !supportsRefinement(skill)) throw Error('当前安装包没有第二轮精细化能力，请先选择支持该操作的版本。')
  const paths = ['SKILL.md', ...Object.keys(files).filter(p => p.startsWith('references/')).sort()]
  if (paths.some(p => !files[p].trim()) || inspectRequiredReferences(files['SKILL.md'], files, 'storyboard').missing.length) throw Error('安装包资料缺失，未发起模型请求。')
  const system = [
    'S4_REFINE_V1。仅执行单镜精细化，使用以下当前安装包与全部参考资料。',
    ...paths.map(p => `【${p}】\n${files[p]}`),
    'S4_REFINE_V1：只输出合法 JSON 对象，照抄 locked 的所有字段并增加 videoPrompt 字符串。禁止工具、解释或额外字段。',
    '正文首行第N镜 0–Xs，随后用自然段写拍摄提示。原镜剧情、动作结果、运镜意图、时长、对白原文与归属、全部引文及 @ 标记不可变，禁止增删资产。补充要求不能覆盖这些约束。',
  ].join('\n')
  if (system.length > 200000) throw Error('完整安装包超过 20 万字符，未截断或发送。')
  return system
}

export function startRefinement(id: string, item: BatchItemDTO, source: StoryboardArtifact, skill: WorkflowSkillDTO, request?: RefineRequest): Refinement {
  const ids = request?.ids ?? source.shots.slice(0, refinementLimit).map(s => s.shotId)
  return { id, source, key: refinementKey(item, source), createdAt: new Date().toISOString(), skillId: skill.id, version: skill.version,
    note: request?.note ?? '', retry: request?.retry, entries: ids.map(id => ({ id, status: 'pending' })) }
}

type Entry = Refinement['entries'][number]
export async function refineShots(input: {
  batch: Refinement; item: BatchItemDTO; skill: WorkflowSkillDTO; script: unknown; model: unknown; reuse: unknown
  claim: (id: string) => Promise<boolean>; save: (entry: Entry) => Promise<void>
  call: (system: string, user: string, index: number) => Promise<{ text: string; model: string; cost?: number; truncated?: boolean }>
}) {
  const { batch, skill, item } = input
  const { selected, config } = resolveReuse(item, input.reuse)
  const assets = selected.map(({id, name, kind, aliases, roleOrUsage}) => ({id, name, kind, aliases, roleOrUsage, role:config.roles[id]}))
  const system = fullRefinementPrompt(skill), shots = batch.source.shots
  let cursor = 0, calls = 0, stopped = false
  async function lane() {
    while (!stopped && cursor < batch.entries.length) {
      const entry = { ...batch.entries[cursor++] }
      const index = shots.findIndex(s => s.shotId === entry.id), shot = shots[index]
      if (!await input.claim(entry.id)) { stopped = true; return }
      try {
        if (!shot || shot.referencedAssetIds.some(id => !assets.some(a => a.id === id))) throw Error('原镜引用不在 S3 白名单中。')
        const user = JSON.stringify({operation:'refine_shot', locked:lockedShot(shot), shot, previous:shots[index-1] ?? null,
          next:shots[index+1] ?? null, script:input.script, assets, model:input.model, aspectRatio:batch.source.aspectRatio,
          videoModelKey:batch.source.videoModelKey, note:batch.note})
        if (user.length + system.length > 400000) throw Error('本镜上下文超过 40 万字符，未截断或发送。')
        const response = await input.call(system, user, ++calls)
        entry.model = response.model
        entry.cost = response.cost
        if (response.truncated) throw Error('返回内容被截断。')
        entry.prompt = readRefined(response.text, shot, item)
        entry.status = 'ready'
      } catch (error) {
        entry.status = 'failed'
        entry.error = error instanceof SyntaxError ? '未返回合法 JSON。' : error instanceof Error && /^(镜号|请核对|对白|资产白名单|原镜|视频提示词|返回内容|本镜上下文)/.test(error.message) ? error.message : '请求未完成，请核查费用后再重试。'
      }
      await input.save(entry)
    }
  }
  // Wait for both lanes even if a storage write fails. Never retry a paid call on CAS conflicts.
  const results = await Promise.allSettled([lane(), lane()])
  for (const result of results) if (result.status === 'rejected') throw result.reason
}
