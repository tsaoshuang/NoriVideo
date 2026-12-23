import { directionFields } from './direction-notices'
import type { PackageSession } from './package-agent'
import { parseArtifact } from './skill-artifact'
import type { BatchItemDTO, ScriptRewriteStageParams, StoryboardArtifact } from './types'
import { boardFindings, boardScenes } from './board-source'
import { spokenText } from '../skill-agent/shot-timeline.mjs'
import { activeRewrite, assetIdentities, identity, scriptIdentity } from './stage-integrity'
import { safeRewriteChange } from './product-protection'
import { revisionProducts } from './revision-fields'
import { sourceText } from './rewrite-review'
import { normalizeEvidenceText } from './rewrite-gates'

type Shots = StoryboardArtifact['shots']
export type Direction = { start:number; end:number; opening:string; closing:string; design:string; quote?:string }
export type ShotCheck = { shot:number; result:'pass'|'issue'|'unknown'; opening:string; closing:string; finding:string }
export type ShotPatch = { shot:number; before:string; after:string }
export type BoardRequest = { key:string; targets?:number[]; review?:string }
export type BoardReview = {
  key:string; createdAt:string; skillId:string; version:number; checks:ShotCheck[]; edits?:ShotPatch[]; verified?:ShotCheck[]
  calls:number; cost?:number; error?:string; raw:string[]; model?:string
}
export function checkBoardRequest(input:unknown, item:BatchItemDTO, skillId:string, version:number, worker:boolean) {
  const request=input as BoardRequest
  const report=item.stageOutputs.packageReports?.storyboard, state=item.stageStates.storyboard
  if (!request || !item.stageOutputs.storyboard?.shots.length || request.key!==boardKey(item) || state.stale ||
      state.status!==(worker?'running':'waiting_review') || report?.skillId!==skillId || report.version!==version || report.question || report.failure) throw Error('分镜或安装包已变更，请重新打开当前待审分镜。')
  if (request.targets!==undefined) {
    const prev=item.stageOutputs.boardReview
    const targets=request.targets
    if (!prev || request.review!==prev.createdAt || prev.key!==request.key || prev.skillId!==skillId || prev.version!==version || !Array.isArray(targets) || !targets.length || targets.length>12 ||
        new Set(targets).size!==targets.length || !targets.every(n=>prev.checks.some(c=>c.shot===n && c.result==='issue'))) throw Error('请选择当前复核中有依据的 1–12 个问题镜头。')
  }
  return request
}
export function readyEdits(review:BoardReview) {
  if (review.error || !review.edits?.length || !review.verified?.length) return false
  return review.edits.every(e=>review.verified!.some(c=>c.shot===e.shot && c.result==='pass')) &&
    review.verified.every(c=>c.result==='pass' || (!review.edits!.some(e=>Math.abs(c.shot-e.shot)<=1) && review.checks.some(old=>old.shot===c.shot && old.result===c.result)))
}
export function boardKey(item:BatchItemDTO, shots = item.stageOutputs.storyboard?.shots) {
  return identity([scriptIdentity(item),assetIdentities(item),(shots || []).map(s=>[s.shotId,s.shotIndex,s.sceneIndex,s.sceneEndIndex,s.durationSec,s.shotType,s.cameraMovement,s.videoPrompt,s.referencedAssetIds,s.negativeConstraints])])
}
export const directionRules = '逐镜承接地点、轴线、视线、时段光源、姿势、左右手、物品状态与去向。跳时或反打须有明确剪辑依据。一次动作只发生一次。区分固定机位、摇摄、变焦和移动。按对白实际时长给动作、反应与收尾留时间，多人接触分步拍，必要时拆镜。按情绪节拍设计景别、细节和声音桥，避免连续同构口播。对白逐字保留，禁止新增剧情或商业承诺。'
export const planRule = '本次只做全剧预规划。按 ranges 原顺序每段一项，start/end 照抄。opening/closing 描述首尾人物位置、左右手道具和姿态，前后段互相衔接。design 说明机位轴线、情绪、节奏、声音及动作时间安排。只返回 JSON {"plan":[{"start":1,"end":4,"opening":"...","closing":"...","design":"..."}]}。'
const valid = (s:unknown,min=4,max=600):s is string => typeof s==='string' && s.trim().length>=min && s.length<=max
type PlanRange = { start: number; end: number; units: Record<string, unknown>[] }

export function containsQuote(unit: Record<string, unknown>, quote: string) {
  const normalizedQuote = normalizeEvidenceText(quote)
  if (normalizedQuote.length < 4) return false
  const matches = (v: unknown) => {
    if (typeof v !== 'string') return false
    return v.includes(quote) || normalizeEvidenceText(v).includes(normalizedQuote)
  }
  if (Object.values(unit).flat().some(matches)) return true
  // Compact S4 payloads store spoken text inside objects. Never match speaker or tone metadata.
  if (Array.isArray(unit.dialogueLines) && unit.dialogueLines.some(line => matches(line?.text))) return true
  // Grouped scripts put the actual dialogue and action inside individual cuts.
  return Array.isArray(unit.cuts) && unit.cuts.some(c => matches(c?.line) || matches(c?.action))
}

export function readDirections(raw: Record<string, unknown>, ranges: PlanRange[]): Direction[] {
  const rows = raw.plan
  if (!Array.isArray(rows) || rows.length !== ranges.length) throw Error('预规划未完整覆盖全部分段。')
  return ranges.map(({ start, end }, i) => {
    const row = rows[i]
    const at = `第 ${i + 1} 段预规划`
    if (!row || row.start !== start || row.end !== end) throw Error(`${at}场次范围不符，应为第 ${start} 至 ${end} 场。`)
    for (const [key, label] of directionFields) {
      if (key === 'quote') continue
      const text = row[key]
      if (typeof text !== 'string' || !text.trim()) throw Error(`${at}的${label}缺失。`)
    }
    const quote = typeof row.quote === 'string' ? row.quote.trim() : ''
    return {
      start,
      end,
      opening: row.opening,
      closing: row.closing,
      design: row.design,
      ...(quote ? { quote } : {}),
    }
  })
}

// A failed plan normally bypasses the cache. Only reconsider a single complete
// response that now passes validation. runPackageRequest still checks the full input hash.
export function recheckDirectionPlan(session: PackageSession, action: string, ranges: PlanRange[]) {
  if (!session.audit.resumedFrom || !session.audit.contextKey || session.audit.segmentCount) return
  const turns = session.audit.turns.filter(t => t.action === action)
  const turn = turns[0]
  if (turns.length !== 1 || turn.truncated || !session.replay?.get(action)?.has(turn.inputHash) || session.cache.has(turn.inputHash)) return
  try {
    const { value, change } = parseArtifact(turn.text)
    if (change || Object.keys(value).length !== 1) return
    readDirections(value, ranges)
  } catch {
    return
  }
  session.cache.set(turn.inputHash, turn)
}

// These are cues for an editor. A reverse angle, cutaway or change of subject can be intentional.
const tail = (text:string) => text.split(/镜尾[：:]?/).at(-1)!.slice(-110)
const head = (text:string) => text.split(/镜尾/)[0].slice(0,220)
function hands(text:string) {
  const map = new Map<string,string>()
  const textOnly = (s:string)=>s.replace(/“[^”]*”|"[^"\n]*"/g,'')
  for (const m of textOnly(text).matchAll(/([左右])手(?:仍|还|一把|紧紧|正)*(?:持|拿起|捏着|捏|拿着|握着|攥紧|抓起|拎着|拎|提着|托着|把|将)\s*@?([\p{Script=Han}]{1,10}?)(?=放|平放|切|举|递|[，。；、\s]|$)/gu)) map.set(m[2],m[1])
  return map
}
export function dialogueWarnings(shots:Shots, item:BatchItemDTO) {
  const warnings:string[]=[]
  const lines = spokenText
  const sources=boardScenes(item) || []
  for (const scene of sources) {
    const relevant=shots.filter(s=>s.sceneIndex===scene.sceneIndex)
    if (!relevant.length || relevant.some(s=>s.sceneEndIndex && s.sceneEndIndex!==s.sceneIndex)) continue
    const expected=lines(scene.dialogue || '')
    if (!expected) continue
    const actual=relevant.map(s=>lines(s.videoPrompt || ''))
    const joined=actual.join('')
    if (expected===joined) continue
    if (!joined) {
      warnings.push(`第 ${relevant[0].shotIndex} 镜未找到原稿对白的对应引语，请核对口播。`)
      continue
    }
    let i=0,offset=0
    while(i<expected.length && joined[i]===expected[i]) i++
    while(offset<actual.length-1 && i>=actual.slice(0,offset+1).join('').length) offset++
    const fragment=(s:string)=>s.slice(Math.max(0,i-5),i+7) || '缺失'
    warnings.push(`第 ${relevant[offset].shotIndex} 镜附近引语有差异 · 确认稿「${fragment(expected)}」· 分镜「${fragment(joined)}」。请区分对白、旁白和环境声。`)
  }
  return warnings
}
export function currentBoardWarnings(item:BatchItemDTO, shots:Shots, tracks?:Parameters<typeof boardFindings>[2]) {
  const cast = new Map((item.stageOutputs.asset_extraction?.items ?? []).filter(a=>a.kind==='character').map(a=>[a.id,a]))
  const references = new Map<string,number[]>()
  for (const shot of shots) {
    for (const id of new Set(shot.referencedAssetIds ?? [])) {
      if (!cast.has(id)) continue
      const indices = references.get(id) ?? []
      indices.push(shot.shotIndex)
      references.set(id,indices)
    }
  }
  const voiceNotes:string[]=[]
  for(const [id,indices] of references){
    const actor=cast.get(id)!
    const voice=actor.voiceProfile || ''
    const description=actor.description || ''
    const at=`${actor.name}（第 ${indices.slice(0,4).join('、')} 镜${indices.length>4?`等 ${indices.length} 镜`:''}）`
    if ((/女性外形|女性角色|女演员/.test(description) && /男音|男声/.test(voice)) ||
        (/男性外形|男性角色|男演员/.test(description) && /女音|女声/.test(voice))) {
      voiceNotes.push(`${at} 的外形与文字声线设定不同，请确认是否为有意配音。`)
    }
    if(indices.length>1 && voice && !actor.voiceMaterialId && !actor.voiceMaterialUrl) {
      voiceNotes.push(`${at} 仅见声线描述，未在此角色直接绑定音色。请核对素材关联音色和视频模型的音频支持。`)
    }
  }
  return [...new Set([...boardFindings(item,shots,tracks), ...dialogueWarnings(shots,item), ...voiceNotes, ...boardWarnings(shots)])]
}

export function boardHistory(outputs:BatchItemDTO['stageOutputs']) {
  const previous=outputs.boardReview
  const history=outputs.boardReviewHistory || []
  return previous ? [previous,...history.filter(r=>r.createdAt!==previous.createdAt)].slice(0,5) : history
}

export function boardWarnings(shots:Shots) {
  const warnings:string[]=[]
  let run = 0
  const weights=new Map<string,{prop:string;shot:number}>()
  for (const [i,s] of shots.entries()) {
    const text = s.videoPrompt || '', camera = s.cameraMovement || ''
    const at = `第 ${s.shotIndex} 镜`
    const prev = shots[i-1], a = prev?.videoPrompt || ''
    const bridge = `${tail(a)} ${head(text)}`
    const pair = `第 ${prev?.shotIndex}→${s.shotIndex} 镜`
    const actions = text.replace(/“[^”]*”/g,'').split(/镜尾/)[0]
    if (/固定机位/.test(camera) && /横移|后拉|手持跟|跟拍/.test(camera) && !/起幅|随后|切|先固定/.test(camera)) warnings.push(`${at}固定机位与移动指令并存，请注明切点或移动起点。`)
    const count = (actions.match(/跑回|跑到|小跑|扑到|转身|站起|起身|坐下|走回|走到|推开|放下|拿起|抓起|抱出|举过|举杯|抱住|接稳|蹲下|夹菜|拽起|塞进|伸手|坐进|拉开|扶起|搂住|摔开|转向|绕过|跪下|跪在|关上|开门|转头/g)||[]).length
    const speech = spokenText(text).length
    const budget = Math.ceil(count*1.4 + speech/5)
    if (count>=4 && budget>s.durationSec) warnings.push(`${at}约 ${count} 个动作、${speech} 字引语共用 ${s.durationSec} 秒，若依次演完粗估需 ${budget} 秒。可将主要动作和反应收尾分开，或在总时长内调配约 ${budget-s.durationSec} 秒。请核对可并行动作再决定是否拆镜。`)
    if ((actions.match(/抱住|搂住|抱进|揽住|扶起|拥抱|插到|拍了拍|扑进|搭在|按住|抓住|拉住|解她|拽起/g)||[]).length>=3) warnings.push(`${at}连续多人接触，请分清手部归属与遮挡顺序。`)
    if (/一手.{1,16}一手.{1,22}(?:回手|腾手)/.test(actions)) warnings.push(`${at}双手已占用，请交代如何腾手。`)
    run = /镜头前|朝向镜头|看镜头|面向镜头|朝镜头|正面朝外|朝向画面/.test(text) ? run+1 : 0
    if (run===4) warnings.push(`第 ${shots[i-3].shotIndex}–${s.shotIndex} 镜连续对镜展示，请核对节奏和景别变化。`)
    const weight=text.match(/([\p{Script=Han}]{2,6})\s*(?:仍)?被\s*@?([\p{Script=Han}]{1,8})压[住着稳]/u)
    if (weight) {
      const key=weight[1].replace(/仍$/,'').slice(-2), last=weights.get(key)
      if (last && last.prop!==weight[2]) warnings.push(`第 ${last.shot}→${s.shotIndex} 镜压住「${key}」的物品由「${last.prop}」变为「${weight[2]}」，请核对。`)
      weights.set(key,{prop:weight[2],shot:s.shotIndex})
    }
    if (!prev) continue
    if (/换手|转交|交给|接过|换到/.test(bridge)) continue
    const old = hands(a), current = hands(text)
    for (const [obj,side] of current) if (old.has(obj) && old.get(obj)!==side) warnings.push(`${pair}「${obj}」由${old.get(obj)}手变为${side}手，请核对人物及交接。`)
    if (/(?:拎着|提着|拿着|抱着|握着)/.test(tail(a)) && /双手空着/.test(head(text))) warnings.push(`${pair}持物变空手，请核对物品去向与站位。`)
    if (/滑跪|跪回/.test(a) && /滑跪|跪回/.test(text)) warnings.push(`${pair}重复跪地，请区分动作重演与反应镜头。`)
    if (/站在画[左右]/.test(a) && /坐画[左右]/.test(head(text)) && !/坐下|落座|转场/.test(bridge)) warnings.push(`${pair}站坐与构图变化，请核对是否需要过渡。`)
    const held = tail(a).match(/怀里仍抱着([\p{Script=Han}]{2,8})[，。]/u)?.[1]
    if (held && !text.includes(held) && /左手/.test(text) && /右手/.test(text)) warnings.push(`${pair}请交代「${held}」去向再安排双手动作。`)
  }
  return warnings
}

export const checkRule = `独立审阅整部实际分镜。${directionRules} 每镜与前镜真实镜尾及确认稿对照，检查空间光影、表演反应、摄影机、对白、道具、时间和商业节奏。明确跳切可省略合理动作。按镜号每镜一项。opening 和 closing 为可选的首尾动作简述。finding 说明判断依据。每次只返回 JSON {"checks":[{"shot":1,"result":"pass 或 issue 或 unknown","opening":"...","closing":"...","finding":"..."}]}。`
export function readChecks(raw:Record<string,unknown>, shots:Shots):ShotCheck[] {
  if (!Array.isArray(raw.checks)) throw Error('未返回逐镜复核记录。')
  const rows = raw.checks
  return shots.map(({shotIndex:shot})=>{
    const found = rows.filter(row=>row?.shot===shot), r=found[0]
    if (found.length!==1 || !['pass','issue','unknown'].includes(r.result) || !valid(r.finding,4)) {
      return {shot,result:'unknown',opening:'',closing:'',finding:'缺少唯一结论或复核说明不完整。'}
    }
    return {
      shot,
      result:r.result,
      opening: typeof r.opening === 'string' ? r.opening : '',
      closing: typeof r.closing === 'string' ? r.closing : '',
      finding:r.finding,
    }
  })
}
export const fixRule = '只修复指定问题镜的动作、运镜、站位和表演衔接，参考前后镜。每镜只替换一段唯一原文，不含引号、对白、时间码、资产标记、价格或商品承诺，不添加字幕花字。保留所有原始剧情与时长。无法安全修订则跳过。只返回 JSON {"edits":[{"shot":1,"before":"待改片段","after":"改后片段"}]}。'
export function readFixes(raw:Record<string,unknown>, item:BatchItemDTO, targets:number[]): ShotPatch[] {
  const shots=item.stageOutputs.storyboard!.shots
  const script=activeRewrite(item)
  const rewriteParams =
    (item.inputPayload as { stageParamsOverride?: { script_rewrite?: ScriptRewriteStageParams } } | undefined)?.stageParamsOverride?.script_rewrite
    ?? (item as unknown as { stageParams?: { script_rewrite?: ScriptRewriteStageParams } }).stageParams?.script_rewrite
  const isCommerce = rewriteParams?.isCommerceVideo
  const selectedProducts = Array.isArray(rewriteParams?.selectedSourceProducts)
    ? rewriteParams.selectedSourceProducts
    : []
  const products = isCommerce === false
    ? []
    : Array.from(new Set([
        ...(script ? revisionProducts(sourceText(item), script) : []),
        ...selectedProducts,
      ]))
  const checkProducts = products.length > 0 && isCommerce !== false
  if (!Array.isArray(raw.edits) || !raw.edits.length || raw.edits.length>targets.length) throw Error('未收到范围内的局部修改。')
  const seen=new Set<number>()
  const accepted: ShotPatch[] = []
  const skipped: string[] = []
  for (const row of raw.edits) {
    const {shot,before,after}=row||{}
    const text=shots.find(s=>s.shotIndex===shot)?.videoPrompt || ''
    if (!valid(before,2,240) || !valid(after,2,300)) {
      skipped.push(`第 ${shot ?? '?'} 镜修改片段长度不符合要求`)
      continue
    }
    const beforeIdx = text.indexOf(before)
    const prefix = beforeIdx >= 0 ? text.slice(0, beforeIdx) : ''
    if (!targets.includes(shot) || seen.has(shot) || before===after || text.split(before).length!==2 ||
        /[“”「」『』"@【】\d\n]|字幕|花字|旁白|对白/.test(before+after) || /[@][^\s，。；]*$/.test(prefix) ||
        (prefix.match(/[“”「」『』"]/g)||[]).length%2 || (checkProducts && !safeRewriteChange('visualAction',before,after,products))) {
      skipped.push(`第 ${shot} 镜提案越界、原文不唯一或触及受保护内容`)
      continue
    }
    seen.add(shot)
    accepted.push({shot,before,after})
  }
  if (!accepted.length) {
    throw Error(skipped[0] ? `${skipped[0]}。未采用。` : '未收到可安全采用的局部修改。')
  }
  return accepted
}
export function patchedShots(shots:Shots, edits:ShotPatch[]) {
  return shots.map(s=>{
    const edit=edits.find(e=>s.shotIndex===e.shot)
    return edit ? {...s,videoPrompt:s.videoPrompt.replace(edit.before,()=>edit.after)} : s
  })
}
