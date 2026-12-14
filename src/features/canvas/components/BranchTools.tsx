import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CanvasFlowNode as Node, CanvasFlowEdge as Edge } from '../editor-types'
import type { CanvasGenerateRequest as Request } from './CanvasGenerator'
import { apiFetch } from '@/lib/api-fetch'
import { useAccountBalance } from '@/hooks/common/useAccountBalance'
import { fetchAllFrameosMaterials } from '@/components/frameos/materials/fetch-all-materials'
import { buildCanvasLibraryMentionAssets, type CanvasMentionAsset } from './canvas-mention-references'
import { toCanvasDisplayImageUrl, toDisplayImageUrl } from '@/lib/media/image-url'
import { buildQuoteParams, type CanvasGenerationModelOption as Model } from '../generation/generate-request-core'
import {
  inspectInputs,
  scan,
  orderedPlan,
  repeat,
  variant,
  running,
  ordinary,
  mediaUrl,
  label,
  savedSoundPolicies,
  type Baseline,
} from '../branch-inputs'
import {
  Layers3,
  Play,
  Pause,
  X,
  RefreshCw,
  Check,
  Clock3,
  Trash2,
  ChevronLeft,
} from '@/components/ui/icons'
import GearSix from '@/components/ui/icons/ph/gear-six'
import SearchIcon from '@/components/ui/icons/ph/magnifying-glass'
import { Plus } from '@/components/ui/icons'
import LinkSimple from '@/components/ui/icons/ph/link-simple'
import {assetTypes, type AssetRequest} from './CanvasAssets'
import { CharacterMaterialVoiceDialog } from '@/components/frameos/materials/CharacterMaterialVoiceDialog'
import { toPlayableAudioUrl } from '@/lib/media/image-url'
import { canvasReplacementBlock } from '@/lib/frameos/canvas-replacement'
import { ReplaceAsset } from './ReplaceAsset'
import Waveform from '@/components/ui/icons/ph/waveform'
import type { FrameosMaterialItem } from '@/components/frameos/materials/contracts'
import { useSession } from 'next-auth/react'
import { hasAccountPermissions } from '@/lib/account/permissions'
import './branch-tools.css'
import './shot-voices.css'
export type BranchChoice = { request: Request; models: Model[] }
export type BranchRun = { fork: boolean; index: number; submitted: (id: string, asset: string) => void }
export type BranchMarks = { stale: Set<string>; folded: Set<string>; reasons?: Map<string,string[]> }
type Candidate = { id: string; asset: string; model: string; title: string }
type Batch = { source: string; items: Candidate[]; winner?: string; collapsed?: boolean; stamp: string }
type Props = {
  canvasId:string
  assetRevision:number
  lastCategory:string
  prepareSwap:()=>Promise<unknown>
  finishSwap:(refresh:boolean)=>Promise<void>
  onManage:(request:AssetRequest)=>void
  projectId: string
  cacheKey: string
  nodes: Node[]
  edges: Edge[]
  selected: Node | null
  choice: BranchChoice | null
  clearChoice: () => void
  onMarks: (m: BranchMarks) => void
  onVoiceSaved: (id:string,voiceId:string|null)=>void
  onQuick: (id: string, a: CanvasMentionAsset) => void
  onLocate: (id: string) => void
  submit: (r: Request, guard: () => void, run: BranchRun) => Promise<void>
  current: () => { nodes: Node[]; edges: Edge[]; locked: boolean }
  onAdopt: (target: Node, source: Node) => void
  onClean: (ids: string[]) => void
  message: (s: string) => void
}
type Item = { req: Request; points: number; signature: string }
function read<T>(key: string, def: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? def
  } catch {
    return def
  }
}
function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* Storage may be unavailable in private mode. */
  }
}
const message = (e: unknown) => (e instanceof Error ? e.message : '操作未完成，请重试')
function sourceKey(g: ReturnType<typeof inspectInputs>, id: string) {
  return JSON.stringify([g.signatures.get(id), g.outputs.get(id)])
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function quote(req: Request, nodes: Node[]) {
  const params = buildQuoteParams(req, nodes)
  const response = await apiFetch(`/api/frameos/generation-quote?${params}`, { cache: 'no-store' })
  if (!response.ok) throw Error(`${req.modelLabel} 暂无法报价，请核对参数`)
  const data = await response.json()
  if (!Number.isFinite(data.points) || data.points < 0) throw Error('未取得有效积分报价')
  return data.points as number
}
function ReferenceShelf({ projectId, canvasId, assetRevision, lastCategory, prepareSwap, finishSwap, onManage, selected, nodes, onQuick, message, onVoiceSaved }: Props) {
  const {data:session}=useSession()
  const canSwap=hasAccountPermissions({role:session?.user?.role,permissions:session?.user?.permissions},['assetWrite'])
  const [swap,setSwap]=useState<{image?:FrameosMaterialItem}|null>(null)
  const [scope,setScope]=useState('all')
  const [expanded,expand]=useState<string[]>([])
  const mounted=useMemo(()=>new Map(nodes.flatMap(n=>n.data.materialId?[[n.data.materialId,n.data.title] as const]:[])),[nodes])
  const [editing,setEditing]=useState<CanvasMentionAsset|null>(null)
  const player=useRef<HTMLAudioElement>(null)
  const [playing,setPlaying]=useState('')
  const stop=()=>{player.current?.pause();setPlaying('')}
  const listen=(a:CanvasMentionAsset)=>{
    const url=toPlayableAudioUrl(a.material?.voice?.url)
    if(!url || !player.current)return
    stop();if(playing===a.id)return
    player.current.src=url;setPlaying(a.id)
    void player.current.play().catch(err=>{if(err.name!=='AbortError'){stop();message('音色无法播放，请检查音频素材')}})
  }
  const [open, setOpen] = useState(() => read('lm-quick-open', true)),
    [library, setAssets] = useState<CanvasMentionAsset[]>([]),
    [category, chooseCategory] = useState('character'),
    [limit, more] = useState(20),
    [filter, search] = useState(''),
    [refresh, reload] = useState(0),
    [status, setStatus] = useState('')
  const assets=useMemo(()=>library.filter(a=>scope==='all'||(scope==='here'?mounted.has(a.materialId||''):scope==='mine'?a.material?.personal:!a.material?.personal)).map(a=>({...a,name:mounted.get(a.materialId||'')||a.name})).sort((a,b)=>Number(mounted.has(b.materialId||''))-Number(mounted.has(a.materialId||''))),[library,scope,mounted])
  useEffect(()=>{if(lastCategory){chooseCategory(lastCategory);search('');setScope('all');more(20)}},[assetRevision,lastCategory])
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setStatus('加载中…')
    fetchAllFrameosMaterials(
      new URLSearchParams({ projectId, forCanvas:canvasId, type: 'image', limit: '500' }),
      controller.signal,
    )
      .then((list) => {
        if (controller.signal.aborted) return
        setAssets(
          buildCanvasLibraryMentionAssets(list, ['image']).filter(
            (a) => !!a.category && Object.hasOwn(assetTypes,a.category),
          ),
        )
        setStatus('')
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus('加载失败，请刷新')
      })
    return () => controller.abort()
  }, [open, projectId, canvasId, assetRevision, refresh])
  const shelf = useRef<HTMLElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const layer = shelf.current?.parentElement
    const workspace = layer?.closest<HTMLElement>('.nori-canvas-workspace')
    const tools = workspace?.querySelector<HTMLElement>('.canvas-workspace-tools')
    const footer = workspace?.querySelector<HTMLElement>('.canvas-workspace-footer')
    if (!layer || !workspace || !tools) return
    // All offsets share the workspace's unscaled layout coordinates, including CSS zoom.
    const measure = () => {
      const top = tools.offsetTop + tools.offsetHeight + 10
      const bottom = footer?.offsetHeight ? workspace.clientHeight - footer.offsetTop + 10 : 12
      layer.style.setProperty('--lm-tools-end', `${top}px`)
      layer.style.setProperty('--lm-footer-space', `${bottom}px`)
    }
    const observer = new ResizeObserver(measure)
    for (const el of [workspace, tools, footer]) if (el) observer.observe(el)
    measure()
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0
  }, [category, filter, refresh])
  useEffect(() => {
    const el = list.current
    if (!el) return
    let idle = 0
    function scroll() {
      el!.classList.add('is-scrolling')
      clearTimeout(idle)
      idle = window.setTimeout(() => el!.classList.remove('is-scrolling'), 750)
    }
    el.addEventListener('scroll', scroll, { passive: true })
    return () => {
      clearTimeout(idle)
      el.removeEventListener('scroll', scroll)
    }
  }, [open])
  const ids = new Set(selected?.data.generation?.referenceNodeIds),
    linked = new Set(nodes.filter((n) => ids.has(n.id)).map((n) => n.data.materialId))
  return (
    <aside
      ref={shelf}
      aria-label="快捷引用"
      className={'lm-shelf ' + (open ? '' : 'compact')}
      onWheel={(e) => e.stopPropagation()}
    >
      <audio ref={player} hidden onEnded={stop}/>
      {swap && <ReplaceAsset library={library} nodes={nodes} projectId={projectId} canvasId={canvasId} image={swap.image} prepare={prepareSwap} finish={finishSwap} close={()=>setSwap(null)}/>}
      {editing?.material && <CharacterMaterialVoiceDialog canvasScope={{projectId,canvasId}} material={{id:editing.material.id,name:editing.name,projectId:editing.material.projectId,voiceUrl:editing.material.voice?.url}} onClose={()=>setEditing(null)} onSaved={voice=>{onVoiceSaved(editing.material!.id,voice?.id||null);reload(x=>x+1)}}/>}
      <div className="lm-shelf-head">
        <button
          aria-expanded={open}
          title={open ? '收起快捷引用' : '展开快捷引用'}
          onClick={() => {
            stop()
            write('lm-quick-open', !open)
            setOpen(!open)
          }}
        >
          {open ? (
            <>
              <LinkSimple />
              快捷引用
            </>
          ) : (
            <>
              <LinkSimple />
              引用
            </>
          )}
        </button>
        {open && (
          <>
            {canSwap && <button title="替换音频" aria-label="替换音频" onClick={()=>{stop();setSwap({})}}><Waveform/></button>}
            <button title="刷新素材" aria-label="刷新引用" onClick={() => reload(refresh + 1)}>
              <RefreshCw />
            </button>
            <button
              title="收起引用栏"
              aria-label="收起引用栏"
              onClick={() => {
                stop()
                write('lm-quick-open', false)
                setOpen(false)
              }}
            >
              <ChevronLeft />
            </button>
          </>
        )}
      </div>
      {open && (
        <>
          <select aria-label="快捷引用来源" value={scope} onChange={e=>{setScope(e.target.value);more(20)}}><option value="all">全部可用资产</option><option value="here">本画布</option><option value="mine">个人素材库</option><option value="shared">当前项目共享</option></select>
          <div className="lm-category">
            {Object.keys(assetTypes).map((k) => (
              <button
                key={k}
                aria-pressed={category === k}
                onClick={() => {
                  stop()
                  chooseCategory(k)
                  more(20)
                  search('')
                }}
              >
                {assetTypes[k]}
                <span>{assets.filter((a) => a.category === k).length}</span>
              </button>
            ))}
          </div>
          <label className="lm-search">
            <SearchIcon />
            <input
              aria-label="搜索角色、音色或场景"
              placeholder="搜索节点、素材、音色"
              value={filter}
              onChange={(e) => {
                search(e.target.value)
                more(20)
              }}
            />
            {filter && (
              <button aria-label="清空搜索" onClick={() => search('')}>
                <X />
              </button>
            )}
          </label>
          <button className="av-add" onClick={()=>{stop();onManage({category})}}><Plus/>添加{assetTypes[category]}{category==='other'?'素材':''}</button>
          <div ref={list} className="lm-materials" tabIndex={0} role="region" aria-label="引用素材列表">
            {status ? (
              <small>{status}</small>
            ) : (
              (filter.trim() ? Object.keys(assetTypes) : [category]).map((k) => {
                const query = filter.trim().toLowerCase()
                const pool = assets.filter(a => a.category === k && (
                  a.name.toLowerCase().includes(query) || a.material?.title?.toLowerCase().includes(query) || a.material?.voice?.title?.toLowerCase().includes(query)
                ))
                const looks=new Map<string,typeof pool>()
                const idsInScope=new Set(pool.map(a=>a.materialId))
                const items=pool.filter(a=>{
                  const parent=String(a.material?.metadata?.lookOf||'')
                  if(query||!parent||!idsInScope.has(parent))return true
                  looks.set(parent,[...(looks.get(parent)||[]),a]);return false
                }).slice(0,limit).flatMap(a=>expanded.includes(a.materialId||'')?[a,...(looks.get(a.materialId||'')||[])]:[a])
                if(query&&!pool.length)return k==='character'&&!assets.some(a=>[a.name,a.material?.title,a.material?.voice?.title].some(t=>t?.toLowerCase().includes(query)))?<small key="none">暂无匹配素材</small>:null
                return (
                  <section key={k} data-category={k}>
                    {filter.trim() && (
                      <b>
                        {assetTypes[k]} · {pool.length}
                      </b>
                    )}
                    {!items.length && <small>暂无匹配素材</small>}
                    <div>
                      {items.map((a) => (
                        <div className={k==='character'?'lm-role-card':'lm-scene-card'} key={a.id}>
                        <button
                          title={a.name}
                          aria-pressed={linked.has(a.materialId)}
                          onClick={() => {
                            if (!selected || !ordinary(selected) || running(selected))
                              return message('请先选中一个空闲的图片或视频生成节点')
                            if (selected.data.materialId === a.materialId) return message('不能引用自身')
                            onQuick(selected.id, a)
                          }}
                        >
                          <img
                            loading="lazy"
                            alt=""
                            decoding="async"
                            src={toCanvasDisplayImageUrl(a.material?.url, 480) || a.material?.url || ''}
                            onError={({currentTarget: image}) => {
                              const original = toDisplayImageUrl(a.material?.url)
                              if (original && image.getAttribute('src') !== original) image.src = original
                            }}
                          />
                          <span>{a.name}</span>
                          {linked.has(a.materialId) && <Check />}
                        </button>
                        {a.category==='character' && a.material && <div className="lm-role-controls">
                          {a.material.voice?.url && <button type="button" title={playing===a.id?'暂停试听':'试听 '+a.name} aria-label={(playing===a.id?'暂停试听 ':'试听 ')+a.name} onClick={()=>listen(a)}>{playing===a.id?<Pause/>:<Play/>}</button>}
                          <button type="button" title={a.material.voice?.title || '设置角色音色'} aria-label={`设置${a.name}的音色`} disabled={false} onClick={()=>{stop();                            if(a.material?.personal && !a.material.metadata?.lookOf && !looks.has(a.material.id))setEditing(a)
                            else if(a.materialId)onManage({ids:[a.materialId]})
                          }}>
                            {a.material.voice?<GearSix/>:<Plus/>}
                            <span>{a.material.voice ? a.material.voice.title?.trim() || '角色音色' : '绑定音色'}</span>
                          </button>
                        </div>}
                        {a.materialId&&<div className="av-card"><button title="设置资产类型、范围与造型" onClick={()=>onManage({ids:[a.materialId!]})}>{mounted.has(a.materialId)?'本画布 · ':''}{a.material?.personal?'个人':'共享'} · 编辑</button>{canSwap && a.material && (
                          <button className="av-swap" title={canvasReplacementBlock(a.material) || (a.material.voice?'替换图片或绑定音频':'替换图片')}
                            aria-label={`替换${a.name}`} aria-disabled={!!canvasReplacementBlock(a.material)}
                            onClick={()=>{
                              if (!a.material) return
                              const reason = canvasReplacementBlock(a.material)
                              if (reason) return message(reason)
                              stop();setSwap({image:a.material})
                            }}>替换</button>
                        )}{looks.has(a.materialId)&&<button onClick={()=>expand(old=>old.includes(a.materialId!)?old.filter(x=>x!==a.materialId):[...old,a.materialId!])}>{expanded.includes(a.materialId)?'收起':`${looks.get(a.materialId)!.length+1} 个造型`}</button>}</div>}
                        </div>
                      ))}
                    </div>
                    {pool.length-Array.from(looks.values()).flat().length > limit && <button onClick={() => more((n) => n + 20)}>加载更多</button>}
                  </section>
                )
              })
            )}
          </div>
          <small className="lm-target" title={selected && ordinary(selected) ? label(selected) : undefined}>
            {selected && ordinary(selected) ? '引用至 ' + label(selected) : `点击${assetTypes[category]}引用到当前镜头`}
            {category==='character' && !filter.trim() && <span>音色绑定对所有镜头生效</span>}
          </small>
        </>
      )}
    </aside>
  )
}
function Viewer({
  rows,
  video,
  choose,
  disabled,
  winner,
}: {
  rows: Array<{ item: Candidate; n: Node }>
  video: boolean
  choose: (c: Candidate) => void
  disabled: boolean
  winner?: string
}) {
  const container = useRef<HTMLDivElement>(null),
    [playing, play] = useState(false),
    [time, setTime] = useState(0),
    [duration, setDuration] = useState(0)
  const clips = () => Array.from(container.current?.querySelectorAll('video') || [])
  const seek = (s: number) => {
    setTime(s)
    clips().forEach((el) => {
      if (el.readyState) el.currentTime = s
    })
  }
  function stop() {
    clips().forEach((el) => el.pause())
    play(false)
  }
  useEffect(() => {
    if (!playing) return
    const id = setInterval(() => {
      const [first, ...rest] = clips()
      if (!first || first.ended || first.currentTime >= duration) {
        stop()
        seek(0)
        return
      }
      setTime(first.currentTime)
      rest.forEach((el) => {
        if (Math.abs(first.currentTime - el.currentTime) > 0.12) el.currentTime = first.currentTime
      })
    }, 100)
    return () => clearInterval(id)
  }, [playing, duration])
  return (
    <>
      <div className="lm-candidates" ref={container}>
        {rows.map(({ item, n }, idx) => {
          const ready =
            n.data.__server?.status === 'SUCCEEDED' && n.data.generation?.assetId === item.asset && !!mediaUrl(n)
          return (
            <section key={n.id}>
              <b>
                {'ABC'[idx]} · {item.model}
              </b>
              {ready ? (
                video ? (
                  <video
                    playsInline
                    muted
                    controls
                    src={mediaUrl(n)}
                    onLoadedMetadata={() =>
                      setDuration(
                        Math.min(
                          ...clips()
                            .map((v) => v.duration)
                            .filter(Number.isFinite),
                        ),
                      )
                    }
                  />
                ) : (
                  <img alt={label(n)} src={toDisplayImageUrl(mediaUrl(n)) || mediaUrl(n)} />
                )
              ) : (
                <p>{running(n) ? `生成中 ${n.data.progress || 0}%` : n.data.errorMessage || '结果待核对'}</p>
              )}
              <button
                disabled={disabled || !ready || !n.data.materialId || n.id === winner}
                onClick={() => choose(item)}
              >
                {n.id === winner ? '已采纳' : '采纳并收起'}
              </button>
            </section>
          )
        })}
      </div>
      {video && duration > 0 && (
        <div>
          <button
            onClick={() => {
              if (playing) return stop()
              seek(time)
              play(true)
              void Promise.all(clips().map((el) => el.play())).catch(stop)
            }}
          >
            {playing ? <Pause /> : <Play />}
            {playing ? '暂停' : '同步播放'}
          </button>
          <input
            aria-label="同步进度"
            type="range"
            min={0}
            max={duration}
            step={0.02}
            value={time}
            onChange={(e) => seek(+e.target.value)}
          />
          {time.toFixed(1)} s
        </div>
      )}
    </>
  )
}
export function BranchTools(p: Props) {
  const { nodes, edges, choice, selected, cacheKey } = p,
    { generationAllowed } = useAccountBalance()
  const latest = useRef(p)
  latest.current = p
  const graph = useMemo(() => inspectInputs(nodes, edges), [nodes, edges])
  const base = useRef<Baseline | null>(null)
  if (!base.current) base.current = read(cacheKey, {})
  const [reasons, setReasons] = useState(new Map<string,string[]>())
  const [stale, mark] = useState(new Set<string>()),
    [batches, setBatches] = useState<Batch[]>(() => read(cacheKey + ':b', []))
  const [page, show] = useState(''),
    [active, select] = useState(0),
    [picks, pick] = useState<string[]>([]),
    [items, review] = useState<Item[]>([]),
    [error, notice] = useState(''),
    [busy, setBusy] = useState(''),
    [query, filter] = useState('')
  const dialog = useRef<HTMLDialogElement>(null),
    mounted = useRef(true),
    lock = useRef(false),
    cancelled = useRef(false)
  const batch = batches[active],
    rows = (batch?.items || []).flatMap((item) => {
      const n = graph.byId.get(item.id)
      return n ? [{ item, n }] : []
    }),
    target = batch && graph.byId.get(batch.source)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      cancelled.current = true
    }
  }, [])
  useEffect(() => {
    const timer = setTimeout(() => {
      const { next, changed, reasons } = scan(graph, base.current!)
      setReasons(prev => JSON.stringify([...prev]) === JSON.stringify([...reasons]) ? prev : reasons)
      base.current = next
      write(cacheKey, next)
      mark((prev) => (prev.size === changed.size && [...prev].every((id) => changed.has(id)) ? prev : changed))
    }, 300)
    return () => clearTimeout(timer)
  }, [graph, cacheKey])
  function inUse(id: string) {
    return (
      edges.some((e) => e.source === id) ||
      nodes.some(
        (n) =>
          n.data.generation?.referenceNodeIds?.includes(id) ||
          n.data.generation?.pausedReferenceNodeIds?.includes(id) ||
          n.data.memberIds?.includes(id) ||
          ((n.type === 'playlist' || n.type === 'video_edit') && JSON.stringify(n.data).includes(id)),
      )
    )
  }
  function intact(item: Candidate) {
    const n = graph.byId.get(item.id)
    return (
      !!n &&
      n.data.generation?.assetId === item.asset &&
      label(n) === item.title &&
      !running(n) &&
      !inUse(item.id) &&
      !stale.has(item.id)
    )
  }
  const folded = new Set(
    batches.flatMap((b) =>
      b.collapsed && graph.byId.has(b.source) ? b.items.filter(intact).map((c) => c.id) : [],
    ),
  )
  const foldKey = [...folded].join('|')
  useEffect(() => {
    p.onMarks({ stale, folded, reasons })
  }, [stale, foldKey, reasons])
  useEffect(() => {
    write(cacheKey + ':b', batches)
  }, [batches, cacheKey])
  function open(name: string) {
    notice('')
    review([])
    show(name)
  }
  useEffect(() => {
    if (choice) {
      pick([choice.request.modelKey])
      filter('')
      open('models')
    }
  }, [choice])
  useEffect(() => {
    if (!page) {
      dialog.current?.close()
      return
    }
    const el = dialog.current
    if (!el?.open) el?.showModal()
    // The previous page's action was removed. Keep focus in the modal instead of the node editor.
    el?.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')?.focus({ preventScroll: true })
    function intercept(event: KeyboardEvent) {
      if (!el?.open || event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      close()
    }
    window.addEventListener('keydown', intercept, true)
    return () => window.removeEventListener('keydown', intercept, true)
  }, [page])
  function close() {
    if (lock.current) return
    show('')
    p.clearChoice()
    notice('')
  }
  function updateBatch(patch: Partial<Batch>) {
    setBatches((prev) => prev.map((b, i) => (active === i ? { ...b, ...patch } : b)))
  }
  function live() {
    const value = latest.current.current()
    if (!mounted.current || cancelled.current || value.locked) throw Error('已停止后续提交')
    return value
  }
  async function guarded(action: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    cancelled.current = false
    notice('')
    setBusy('正在核对…')
    try {
      await action()
    } catch (e) {
      notice(message(e))
    } finally {
      lock.current = false
      setBusy('')
    }
  }
  async function prepare(ids?: string[]) {
    await guarded(async () => {
      const cur = live(),
        g = inspectInputs(cur.nodes, cur.edges)
      if (!ids && choice) {
        const n = g.byId.get(choice.request.nodeId)
        if (!n || choice.request.referenceNodeIds.some((id) => !g.byId.has(id)))
          throw Error('引用已变化，请重新打开生成面板')
      }
      const requests = ids
        ? orderedPlan(g, scan(g, base.current!).changed, ids).map((id) => {
            const n = g.byId.get(id)
            if (!n) throw Error('节点已删除')
            return repeat(n, cur.nodes, cur.edges)
          })
        : choice!.models.filter((m) => picks.includes(m.modelKey)).map((m) => variant(choice!.request, m))
      if (!requests.length || (!ids && (requests.length < 2 || requests.length > 3)))
        throw Error('请选择 2–3 个可用模型')
      if (ids) {
        const policies = await savedSoundPolicies(p.projectId, requests.map(req => g.byId.get(req.nodeId)!))
        for (const req of requests) req.providerControlsSound = policies.get(req.modelKey) ?? req.providerControlsSound
      }
      const approved: Item[] = []
      for (const req of requests) {
        const n = g.byId.get(req.nodeId)
        if (!n || running(n) || !ordinary(n)) throw Error('节点已变化，请重新选择')
        if (req.referenceNodeIds.some((id) => !g.byId.has(id) || running(g.byId.get(id)!)))
          throw Error('引用缺失或正在生成')
        approved.push({ req, points: await quote(req, cur.nodes), signature: sourceKey(g, req.nodeId) })
      }
      review(approved)
      show(ids ? 'rerun' : 'fork')
    })
  }
  async function execute() {
    await guarded(async () => {
      if (!generationAllowed) throw Error('当前账号暂不可生成')
      const fork = page === 'fork',
        id = items[0].req.nodeId,
        done = new Map<string, string>(),
        created: Candidate[] = [],
        failures: string[] = []
      for (const [index, item] of items.entries()) {
        const { req, points } = item
        const guard = () => {
          const cur = live(),
            g = inspectInputs(cur.nodes, cur.edges)
          const n = g.byId.get(req.nodeId)
          if (!n || running(n) || !ordinary(n)) throw Error('节点不再可提交')
          const initial = graph.byId.get(req.nodeId)
          if (
            !initial ||
            n.data.prompt !== initial.data.prompt ||
            JSON.stringify(n.data.shotVoices)!==JSON.stringify(initial.data.shotVoices) ||
            JSON.stringify(n.data.generation?.referenceNodeIds) !==
              JSON.stringify(initial.data.generation?.referenceNodeIds)
          )
            throw Error('输入已变化，请重新确认')
          for (const dep of g.parents.get(req.nodeId) || [])
            if (
              !g.byId.has(dep) ||
              g.outputs.get(dep) !== (done.get(dep) || graph.outputs.get(dep)) ||
              running(g.byId.get(dep)!)
            )
              throw Error('上游已变化，请重新确认')
          if (!done.size && sourceKey(g, req.nodeId) !== item.signature)
            throw Error('报价后输入已变化，请重新确认')
        }
        setBusy(`提交 ${index + 1}/${items.length} · ${req.modelLabel}`)
        guard()
        const cur = live()
        if ((await quote(req, cur.nodes)) !== points) throw Error('报价变动，请重新确认')
        let asset = ''
        try {
          await p.submit({ ...req, quotedCostPoints: points }, guard, {
            fork,
            index,
            submitted: (nodeId, assetId) => {
              asset = assetId
              if (fork) {
                const n = graph.byId.get(id)!
                created.push({
                  id: nodeId,
                  asset,
                  model: req.modelLabel,
                  title: `${n.data.title || '对比'} · ${req.modelLabel} · ${'ABC'[index]}`,
                })
                const b = { source: id, items: [...created], stamp: graph.signatures.get(id)! }
                setBatches([b, ...batches])
                select(0)
              }
            },
          })
        } catch (e) {
          if (!fork || cancelled.current) throw e
          failures.push(`${req.modelLabel}：${message(e)}`)
          break
        }
        if (!asset) throw Error('未取得任务编号，已停止后续提交')
        if (!fork && index < items.length - 1) {
          setBusy(`等待 ${index + 1}/${items.length} 完成，完成后提交下一项`)
          const start = Date.now()
          while (true) {
            await pause(1200)
            const state = live(),
              n = state.nodes.find((x) => x.id === req.nodeId)
            if (!n || Date.now() - start > 1800000) throw Error('等待已结束，请查看画布任务')
            if (n.data.generation?.assetId !== asset) throw Error('任务已变化，已停止后续提交')
            if (n.data.__server?.status === 'FAILED') throw Error('上游生成失败，已停止后续提交')
            if (n.data.__server?.status === 'SUCCEEDED' && mediaUrl(n)) {
              done.set(n.id, inspectInputs(state.nodes, state.edges).outputs.get(n.id)!)
              break
            }
          }
        }
      }
      if (fork && created.length) {
        show('versions')
        p.clearChoice()
      } else if (!fork) {
        show('')
        p.message('重跑任务已提交')
      }
      if (failures.length) notice(failures.join('；'))
    })
  }
  function choose(item: Candidate) {
    try {
      const n = graph.byId.get(item.id)
      if (
        !target ||
        !n ||
        running(target) ||
        n.data.generation?.assetId !== item.asset ||
        graph.signatures.get(target.id) !== batch.stamp
      )
        throw Error('输入或候选已变化，不能覆盖原节点')
      p.onAdopt(target, n)
      updateBatch({ winner: n.id, collapsed: true })
      close()
      p.message('已采纳，点击「版本」可切换或恢复展示')
    } catch (e) {
      notice(message(e))
    }
  }
  const candidates = rows.filter(({ item }) => item.id !== batch?.winner && intact(item))
  const current = selected && ordinary(selected) ? selected : null
  const listed = [...stale].flatMap((id) => {
    const n = graph.byId.get(id)
    return n && !folded.has(id) ? [n] : []
  })
  return (
    <div
      className="lm-branch-tools"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <ReferenceShelf {...p} />
      <div className="lm-branch-bar">
        {listed.length > 0 && (
          <button className="lm-warn" onClick={() => open('stale')}>
            <Clock3 />
            {listed.length} 个已过时{selected && reasons.has(selected.id) ? ` · ${reasons.get(selected.id)![0].slice(0,24)}` : ''}
          </button>
        )}
        {current && current.data.generation?.modelKey && mediaUrl(current) && (
          <button
            disabled={running(current)}
            onClick={() => {
              open('stale')
              void prepare([current.id])
            }}
          >
            <RefreshCw />
            重跑此节点
          </button>
        )}
        {batches.length > 0 && (
          <button
            onClick={() => {
              select(0)
              open('versions')
            }}
          >
            <Layers3 />
            版本 ({batches.length})
          </button>
        )}
      </div>
      <dialog
        className="lm-branch-dialog"
        ref={dialog}
        onCancel={(e) => {
          e.preventDefault()
          close()
        }}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div>
          <strong>
            {
              {
                models: '同源多模型对比',
                stale: '上游已变化',
                fork: '确认并行生成',
                rerun: '确认依次重跑',
                versions: '对比版本',
                clean: '清理未采纳节点',
              }[page]
            }
          </strong>
          <button disabled={!!busy} aria-label="关闭" onClick={close}>
            <X />
          </button>
        </div>
        {page === 'models' && choice && (
          <>
            <p>同一提示词和引用，每个模型生成一份。请选择 2–3 个模型。</p>
            <input placeholder="搜索模型" value={query} onChange={(e) => filter(e.target.value)} />
            <section className="lm-model-list">
              {choice.models
                .filter((m) => m.name.toLowerCase().includes(query.toLowerCase()))
                .map((m) => {
                  const on = picks.includes(m.modelKey)
                  let reason = ''
                  try {
                    variant(choice.request, m)
                  } catch (e) {
                    reason = message(e)
                  }
                  return (
                    <button
                      key={m.modelKey}
                      aria-pressed={on}
                      disabled={!!busy || (!on && (!!reason || picks.length === 3))}
                      onClick={() => pick(on ? picks.filter((x) => x !== m.modelKey) : [...picks, m.modelKey])}
                    >
                      {on && <Check />}
                      {m.name}
                      {reason && <small>{reason}</small>}
                    </button>
                  )
                })}
            </section>
            <button className="lm-primary" disabled={picks.length < 2 || !!busy} onClick={() => void prepare()}>
              查看报价 ({picks.length})
            </button>
          </>
        )}
        {page === 'stale' && (
          <>
            {listed.map((n) => (
              <div key={n.id}>
                <button
                  onClick={() => {
                    close()
                    p.onLocate(n.id)
                  }}
                >
                  {label(n)} · 定位
                </button>
                <span style={{overflowWrap:'anywhere'}}>{reasons.get(n.id)?.join('、')}</span>
                <button disabled={!!busy} onClick={() => void prepare([n.id])}>
                  仅重跑此项及必要上游
                </button>
              </div>
            ))}
            {listed.length > 0 && (
              <button
                disabled={!!busy}
                className="lm-primary"
                onClick={() => void prepare(listed.map((n) => n.id))}
              >
                重跑下游 · 查看报价
              </button>
            )}
          </>
        )}
        {(page === 'rerun' || page === 'fork') && (
          <>
            <p>
              {page === 'fork'
                ? '逐项提交，任务可并行运行，原结果保留。'
                : '按依赖顺序执行。请保持画布打开，失败时停止后续提交。'}
            </p>
            {items.map(({ req, points }, i) => (
              <div key={i}>
                <span>
                  {graph.byId.get(req.nodeId)?.data.title} · {req.modelLabel} · {req.aspectRatio} {req.resolution}{' '}
                  {req.type === 'video'
                    ? `${req.duration}s ${req.providerControlsSound ? '声音由模型决定' : req.generateAudio ? '生成声音' : '请求静音'}`
                    : req.quality}
                </span>
                <b>{points} 积分</b>
              </div>
            ))}
            <p>预计合计 {Number(items.reduce((sum, x) => sum + x.points, 0).toFixed(2))} 积分，确认将实际扣费。</p>
            <button
              className="lm-primary"
              disabled={!!busy || !generationAllowed || !!error}
              onClick={() => void execute()}
            >
              确认提交 {items.length} 个任务
            </button>
          </>
        )}
        {page === 'versions' && batch && (
          <>
            <select
              value={active}
              onChange={(e) => {
                select(+e.target.value)
                notice('')
              }}
            >
              {batches.map((b, i) => (
                <option key={i} value={i}>
                  {graph.byId.get(b.source)?.data.title || '对比'} · 第 {batches.length - i} 组
                </option>
              ))}
            </select>
            {(!target || graph.signatures.get(batch.source) !== batch.stamp) && <p>原输入已变化，仅供预览。</p>}
            <Viewer
              key={batch.items[0].id}
              rows={rows}
              winner={batch.winner}
              video={target?.type === 'video'}
              choose={choose}
              disabled={!target || batch.stamp !== graph.signatures.get(batch.source) || running(target)}
            />
            <div>
              <button onClick={() => updateBatch({ collapsed: !batch.collapsed })}>
                {batch.collapsed ? '展开候选节点' : '收起候选节点'}
              </button>
              {batch.winner && (
                <button disabled={!candidates.length} onClick={() => open('clean')}>
                  <Trash2 />
                  清理未采纳节点 ({candidates.length})
                </button>
              )}
            </div>
          </>
        )}
        {page === 'clean' && (
          <>
            <p>仅移除本组未被其他节点引用的候选画布节点，保留素材库文件和采纳结果。可用画布撤销恢复。</p>
            {candidates.map(({ n }) => (
              <p key={n.id}>{label(n)}</p>
            ))}
            <button
              disabled={!candidates.length}
              onClick={() => {
                p.onClean(candidates.map(({ item }) => item.id))
                show('versions')
              }}
            >
              确认移除 {candidates.length} 个节点
            </button>
          </>
        )}
        {busy && (
          <div>
            {busy}
            {page === 'rerun' && (
              <button
                onClick={() => {
                  cancelled.current = true
                }}
              >
                停止后续提交
              </button>
            )}
          </div>
        )}
        {error && <p role="alert">{error}</p>}
      </dialog>
    </div>
  )
}
