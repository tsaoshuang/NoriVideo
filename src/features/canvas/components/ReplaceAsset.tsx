import { useEffect, useMemo, useRef, useState } from 'react'
import type { CanvasFlowNode } from '../editor-types'
import type { CanvasMentionAsset } from './canvas-mention-references'
import { audioSearchRows } from './audio-search'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import { fetchAllFrameosMaterials } from '@/components/frameos/materials/fetch-all-materials'
import type { FrameosMaterialItem as Material } from '@/components/frameos/materials/contracts'
import { Upload, X } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { canvasReplacementBlock } from '@/lib/frameos/canvas-replacement'
import { validateCharacterAudioFile } from '@/lib/frameos/character-voice-reference'
import { toPlayableAudioUrl, toDisplayImageUrl } from '@/lib/media/image-url'

export function replaceable(m: Material) {
  return !canvasReplacementBlock(m)
}

type Props = {
  projectId: string
  canvasId: string
  library: CanvasMentionAsset[]
  nodes: CanvasFlowNode[]
  image?: Material
  prepare: () => Promise<unknown>
  finish: (refresh: boolean) => Promise<void>
  close: () => void
}

export function ReplaceAsset({projectId,canvasId,library,nodes,image,prepare,finish,close}: Props) {
  const box = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [options,setOptions] = useState<Material[]>([])
  const [id,select] = useState('')
  const [query,search] = useState('')
  const [busy,lock] = useState(false)
  const [loading,wait] = useState(true)
  const [error,fail] = useState('')
  const [file,choose] = useState<File>()
  const [preview,show] = useState('')
  const current = image?.id === id ? image : options.find(m=>m.id===id)
  const audio = current?.type === 'audio' || !image
  const label = audio ? '音频' : '图片'
  const rows = useMemo(()=>audioSearchRows(options,library,nodes),[options,library,nodes])
  const matches = rows.filter(row=>row.matches(query))
  const bound = image?.voice?.materialId
  useEffect(()=>{
    const el=box.current!
    el.showModal()
    const controller=new AbortController()
    if (!image || bound) {
      fetchAllFrameosMaterials(new URLSearchParams({projectId,forCanvas:canvasId,type:'audio',limit:'500'}),controller.signal)
        .then(list=>{if(!controller.signal.aborted)setOptions(list.filter(m=>m.url && (!image || m.id===bound)))})
        .catch(()=>{if(!controller.signal.aborted)fail('音频加载失败，请重新打开。')})
        .finally(()=>{if(!controller.signal.aborted)wait(false)})
    } else wait(false)
    const first=image && replaceable(image) ? image.id : bound
    select(first || '')
    return ()=>{controller.abort();el.close()}
  },[projectId,canvasId,image,bound])
  useEffect(()=>{
    if (!file) { show('');return }
    const url=URL.createObjectURL(file)
    show(url)
    return ()=>URL.revokeObjectURL(url)
  },[file])
  function switchTo(key:string){select(key);choose(undefined);fail('')}
  async function save(){
    if(!file || busy || !current || !replaceable(current))return
    lock(true);fail('')
    try {
      await prepare()
      const form=new FormData()
      form.set('id',current.id);form.set('updatedAt',current.updatedAt);form.set('type',current.type);form.set('file',file)
      const res=await apiFetch(`/api/projects/${projectId}/canvas/${canvasId}/assets/replace`,{method:'POST',body:form})
      if(!res.ok)throw Error(await readApiErrorMessage(res,'替换失败，请重试'))
      const result=await res.json()
      await finish(result.refresh)
      close()
    }catch(e){fail(e instanceof Error?e.message:'替换失败');lock(false)}
  }
  function media(url:string,tag:string){
    return <div><small>{tag}</small>{url ? audio ? <audio key={url} controls preload="metadata" src={url}/> : <img alt={tag} src={url}/> : <div className="swap-empty">等待选择</div>}</div>
  }
  return <ViewportDialogLayer><dialog className="lm-assets-v2 lm-swap" ref={box} aria-label="替换资产文件"
    onPointerDown={e=>e.stopPropagation()} onKeyDown={e=>e.stopPropagation()} onWheel={e=>e.stopPropagation()}
    onCancel={e=>{e.preventDefault();if(!busy)close()}}>
    <header><strong>替换{label}</strong><button disabled={busy} aria-label="关闭" onClick={close}><X/></button></header>
    <fieldset disabled={busy}>
      {image && bound && <div className="av-row"><button disabled={!replaceable(image)} aria-pressed={!audio} onClick={()=>switchTo(image.id)}>角色图片</button>
        <button disabled={loading} aria-pressed={audio} onClick={()=>switchTo(bound)}>绑定音频</button></div>}
      {!image && <>
        <input type="search" aria-label="搜索音频" placeholder="搜索音频、文件名、角色或节点名" value={query}
          onChange={e=>{search(e.target.value);if(id)switchTo('')}}/>
        <small role="status">{loading?'正在加载音频…':error && !rows.length?'':!rows.length?'暂无可用音频。请先在角色的「编辑」中导入音色并保存。':!matches.length?'没有匹配的音频，请换个名称或清空搜索。':`找到 ${matches.length} 条音频，选择后可试听`}</small>
        <div className="swap-results" role="group" aria-label="音频搜索结果">
          {matches.map(({m,label,roles})=><button type="button" key={m.id} aria-pressed={id===m.id} onClick={()=>{if(id!==m.id)switchTo(m.id)}}>
            <span>{label}<small>{roles.length ? `已绑定 · ${roles.join('、')}` : '当前可见角色中未绑定'}</small></span>
            <small>{m.personal?'个人':'共享'}{!replaceable(m)?' · 只读':''}</small>
          </button>)}
        </div>
        {!id && <small>替换会更新共用这条音频的所有角色。仅给一个角色换声音，请在角色「编辑」中导入音色。</small>}
      </>}
      {current && <><p>{current.title || '未命名音频'} · {current.personal?'个人素材':'项目共享'}</p>
        <div className={audio?'swap-preview audio':'swap-preview'}>
          {media((audio?toPlayableAudioUrl(current.url):toDisplayImageUrl(current.url)) || '', '当前'+label)}
          {media(preview,'新'+label)}
        </div>
        <input key={id} hidden type="file" ref={input} accept={audio?'audio/*,.mp3,.wav,.m4a,.ogg,.flac':'image/*'} onChange={e=>{
          const next=e.target.files?.[0];e.target.value='';if(!next)return
          const issue=audio?validateCharacterAudioFile(next):(!next.type.startsWith('image/') || next.size>200*1024*1024?'请选择 200 MB 以内的图片':'')
          fail(issue || '');choose(issue?undefined:next)
        }}/>
        <button className="swap-pick" disabled={!replaceable(current)} onClick={()=>input.current?.click()}><Upload/> {file?'重新选择':'从本地选择'+label}</button>
        {file && <small>{file.name}</small>}
        {current.source === 'toolbox' && <small>工具箱生成记录会保留，后续引用将使用新文件。</small>}
        <small>{audio?'所有绑定这条音频的角色、造型和画布引用都会更新。只想修改一个角色时，请使用音色设置。':'所有引用这张图片的画布节点都会更新。名称、分类、音色、归属和连线保持不变。'}已生成的历史结果不会重做。</small>
      </>}
      {!loading && id && (!current || !replaceable(current)) && <small>当前文件不可替换，请检查素材归属和编辑权限。</small>}
    </fieldset>
    {error && <p role="alert">{error}</p>}
    <footer><button disabled={busy} onClick={close}>取消</button><button className="av-save" disabled={!file || busy || !current || !replaceable(current)} onClick={()=>void save()}>{busy?'替换中…':'确认替换'}</button></footer>
  </dialog></ViewportDialogLayer>
}
