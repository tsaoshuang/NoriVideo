import { useEffect, useMemo, useRef, useState } from 'react'
import {useSession} from 'next-auth/react'
import {hasAccountPermissions} from '@/lib/account/permissions'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import { fetchAllFrameosMaterials } from '@/components/frameos/materials/fetch-all-materials'
import type { FrameosMaterialItem as Material } from '@/components/frameos/materials/contracts'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { frameosAssetCategoryFromMetadata } from '@/lib/frameos/material-category'
import { characterVoiceMaterialId, validateCharacterAudioFile } from '@/lib/frameos/character-voice-reference'
import { toCanvasDisplayImageUrl, toPlayableAudioUrl } from '@/lib/media/image-url'
import { FolderOpen, ImageIcon, Upload, X, Check, Plus } from '@/components/ui/icons'
import type { CanvasFlowNode } from '../editor-types'
import './canvas-assets.css'

export const assetTypes: Record<string, string> = { character: '角色', location: '场景', prop: '道具', other: '普通' }
export type AssetRequest = { category?: string; ids?: string[]; toolbar?: boolean }
type Change = Pick<Material, 'id' | 'metadata' | 'title'>
type Props = {
  projectId: string
  canvasId: string
  nodes: CanvasFlowNode[]
  request: AssetRequest
  close: () => void
  regular: () => void
  complete: (materials: Material[], changes: Change[], category: string) => void
}
export function CanvasAssets({ projectId, canvasId, nodes, request, close, regular, complete }: Props) {
  const {data:session}=useSession()
  const editable=hasAccountPermissions({role:session?.user?.role,permissions:session?.user?.permissions},['assetWrite'])
  const box = useRef<HTMLDialogElement>(null),
    imageInput = useRef<HTMLInputElement>(null),
    audioInput = useRef<HTMLInputElement>(null)
  const [step, go] = useState(request.toolbar ? 'upload' : request.ids ? 'edit' : 'source'),
    [category, choose] = useState(request.category || 'other'),
    [list, load] = useState<Material[]>([]),
    [voices, setVoices] = useState<Material[]>([]),
    [waiting, wait] = useState(true),
    [busy, lock] = useState(false),
    [error, fail] = useState(''),
    [query, search] = useState(''),
    [scope, filter] = useState('all'),
    [ids, pick] = useState<string[]>(request.ids || []),
    [shared, share] = useState(false),
    [group, merge] = useState(false),
    [parent, join] = useState(''),
    [voice, bind] = useState('keep'),
    [permit, allow] = useState(false),
    [desc, describe] = useState(''),
    [names, rename] = useState<Record<string, string>>({})
  const local = useRef(new Map<string, File>()),
    uploaded = useRef(new Map<string, Material>()),
    started = useRef(false)
  const endpoint = `/api/projects/${projectId}/canvas/${canvasId}`
  const mounted = useMemo(
    () => new Map(nodes.flatMap((n) => (n.data.materialId ? [[n.data.materialId, n.data.title] as const] : []))),
    [nodes],
  )
  const rows = ids.map((id) => list.find((m) => m.id === id)).filter((m): m is Material => !!m)
  const first = rows[0],
    role = category === 'character',
    single = ids.length === 1
  const copyOthers = !shared && rows.some(m => !m.personal && !m.canReturnToPersonal)
  const existingParent = first?.metadata?.lookOf
  const roots = list.filter(
    (m) =>
      m.canEdit!==false && !ids.includes(m.id) &&
      !m.metadata?.lookOf &&
      m.projectId === (shared ? projectId : 'personal') &&
      frameosAssetCategoryFromMetadata(m.metadata) === 'character',
  )
  const currentVoice =
    voice === 'keep'
      ? characterVoiceMaterialId(first?.metadata)
      : voice === 'inherit'
        ? characterVoiceMaterialId(roots.find((r) => r.id === parent)?.metadata)
        : voice
  const audio = voices.find((v) => v.id === currentVoice)
  const needsPermission =
    shared &&
    role &&
    (voice === 'keep'
      ? rows.some((m) => m.voice && voices.some((v) => v.personal && v.id === m.voice?.materialId))
      : !!audio?.personal)
  const title = (m: Material) => mounted.get(m.id) || m.title || '未命名图片'
  function edit(items: Material[], initial = false) {
    pick(items.map((m) => m.id))
    rename(Object.fromEntries(items.map((m) => [m.id, title(m)])))
    const one = items.length === 1 ? items[0] : null
    if (initial && !request.category && one) {
      const kind = frameosAssetCategoryFromMetadata(one.metadata)
      choose(assetTypes[kind] ? kind : 'other')
    }
    share(!!one && one.projectId === projectId && one.canEdit !== false)
    describe(String(one?.metadata?.assetDescription || ''))
    const sameScope=one?.personal || (one?.projectId===projectId && one.canEdit!==false)
    join(!sameScope ? '' : String(one?.metadata?.lookOf || ''))
    bind(sameScope && one?.metadata?.lookVoice === 'inherit' ? 'inherit' : 'keep')
    go('edit')
  }
  useEffect(() => {
    const el = box.current!,
      files = local.current,
      controller = new AbortController()
    el.showModal()
    const fetchType = (type: string) =>
      fetchAllFrameosMaterials(
        new URLSearchParams({ projectId, forCanvas: canvasId, type, limit: '500' }),
        controller.signal,
      )
    Promise.all([fetchType('image'), fetchType('audio')])
      .then(([images, audios]) => {
        if (controller.signal.aborted) return
        const usable = images.filter((m) => m.status === 'ready' && m.url)
        load(usable)
        setVoices(audios.filter((m) => m.url))
        if (request.ids) {
          const found = request.ids.flatMap((id) => usable.filter((m) => m.id === id))
          if (found.length !== request.ids.length) throw Error('部分图片不在本人素材库或当前项目内，请先由原作者共享。')
          edit(found, true)
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message)
      })
      .finally(() => {
        if (!controller.signal.aborted) wait(false)
      })
    return () => {
      controller.abort()
      el.close()
      for (const key of files.keys()) URL.revokeObjectURL(key)
    }
  }, [canvasId, projectId])
  function addFiles(files: FileList | null, sound = false) {
    const input = Array.from(files || [])
    if (!input.length) return
    if (input.length > 100 || input.some((f) => !sound && !f.type.startsWith('image/')))
      return fail('请选择最多 100 张图片')
    if (sound) {
      const problem = validateCharacterAudioFile(input[0])
      if (problem) return fail(problem)
    }
    fail('')
    const added: Material[] = input.map((f) => {
      const url = URL.createObjectURL(f)
      local.current.set(url, f)
      return {
        id: url,
        url,
        personal: true,
        projectId: 'personal',
        projectName: '个人素材',
        ownerName: null,
        title: f.name.replace(/\.[^.]+$/, '').slice(0, 160) || '上传素材',
        source: 'upload',
        type: sound ? 'audio' : 'image',
        status: 'ready',
        isFavorited: false,
        storageKey: null,
        resultUrl: null,
        createdAt: '',
        updatedAt: '',
      }
    })
    if (sound) {
      setVoices((v) => [...added, ...v])
      bind(added[0].id)
      allow(false)
    } else {
      load((l) => [...added, ...l])
      edit(added)
    }
  }
  async function upload(m: Material) {
    const file = local.current.get(m.id)
    if (!file) return m
    const done = uploaded.current.get(m.id)
    if (done) return done
    const form = new FormData()
    form.set('file', file)
    form.set('projectId', 'personal')
    form.set('title', names[m.id] || m.title || '素材')
    form.set('assetCategory', m.type === 'image' ? category : 'character')
    const r = await apiFetch(`${endpoint}/materials`, { method: 'POST', body: form })
    if (!r.ok) throw Error(await readApiErrorMessage(r, '上传失败'))
    const result = (await r.json()).material as Material
    uploaded.current.set(m.id, result)
    return result
  }
  async function save() {
    if (started.current || !first) return
    if (rows.some((m) => !names[m.id]?.trim())) return fail('请填写名称')
    if(!editable)return fail('当前账号没有资产编辑权限，可通过普通上传添加画布素材。')
    if (needsPermission && !permit) return fail('请确认是否共享音色，或选择不携带音色')
    started.current = true
    lock(true)
    fail('')
    try {
      const items: Array<{ id: string; updatedAt: string; title: string }> = []
      const materialById = new Map<string, Material>()
      for (const row of rows) {
        const m = await upload(row)
        items.push({ id: m.id, updatedAt: m.updatedAt, title: names[row.id] })
        materialById.set(m.id, m)
      }
      const selectedVoice = role && audio && voice !== 'keep' && voice !== 'inherit' ? (await upload(audio)).id : null
      const r = await apiFetch(`${endpoint}/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items,
          category,
          scope: shared ? 'shared' : 'personal',
          description: single ? desc : undefined,
          parentId: single ? parent : '',
          group,
          voiceMode: voice,
          voiceId: selectedVoice,
          copyOthers,
          shareVoice: permit,
        }),
      })
      if (!r.ok) throw Error(await readApiErrorMessage(r, '保存失败'))
      const result = (await r.json()) as { saved: string[]; changes: Change[] }
      const additions = result.saved.flatMap((id, i) => {
        if (!local.current.has(rows[i].id) && items[i].id === id) return []
        const original = materialById.get(items[i].id)!
        return [
          {
            ...original,
            ...result.changes.find((c) => c.id === id),
            id,
            personal: !shared,
            projectId: shared ? projectId : 'personal',
          },
        ]
      })
      complete(additions, result.changes, category)
    } catch (e) {
      fail(
        (e instanceof Error ? e.message : '保存失败') +
          (uploaded.current.size ? '。已上传的文件保留在个人库，可直接重试。' : ''),
      )
      lock(false)
      started.current = false
    }
  }
  const filtered = list.filter(
    (m) =>
      (scope === 'all' || (scope === 'here' ? mounted.has(m.id) : scope === 'mine' ? m.personal : !m.personal)) &&
      [title(m), m.title, m.voice?.title].some((s) => s?.toLowerCase().includes(query.trim().toLowerCase())),
  )
  const [limit, more] = useState(40)
  const thumb = (m: Material) => (
    <img
      alt=""
      loading="lazy"
      src={local.current.has(m.id) ? m.url! : toCanvasDisplayImageUrl(m.url, 480) || m.url || ''}
    />
  )
  return (
    <ViewportDialogLayer>
      <dialog
        ref={box}
        className="lm-assets-v2"
        onCancel={(e) => {
          e.preventDefault()
          if (!busy) close()
        }}
        onKeyDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <header>
          <strong>
            {step === 'upload'
              ? '上传素材'
              : step === 'source'
                ? `添加${assetTypes[category]}`
                : step === 'pick'
                  ? '选择图片'
                  : '设置资产'}
          </strong>
          <button aria-label="关闭" disabled={busy} onClick={close}>
            <X />
          </button>
        </header>
        <input
          hidden
          ref={imageInput}
          type="file"
          accept="image/*"
          multiple
          onChange={(e) => {
            addFiles(e.target.files)
            e.target.value = ''
          }}
        />
        <input
          hidden
          ref={audioInput}
          type="file"
          accept="audio/*"
          onChange={(e) => {
            addFiles(e.target.files, true)
            e.target.value = ''
          }}
        />
        {!editable&&<small>需要资产编辑权限才能归类、共享和绑定音色。普通上传仍可使用。</small>}
        <fieldset disabled={busy || (waiting && step!=='upload')}>
          {step === 'upload' ? (
            <div className="av-menu">
              <button onClick={regular}>
                <Upload />
                普通素材 · 图片、视频、音频、3D
              </button>
              {['character', 'location', 'prop'].map((k) => (
                <button
                  key={k}
                  onClick={() => {
                    choose(k)
                    imageInput.current?.click()
                  }}
                >
                  <Plus />
                  上传{assetTypes[k]}图片
                </button>
              ))}
            </div>
          ) : step === 'source' ? (
            <div className="av-menu">
              <button onClick={() => imageInput.current?.click()}>
                <Upload />
                从本地上传
              </button>
              <button
                onClick={() => {
                  filter('here')
                  go('pick')
                }}
              >
                <ImageIcon />
                从当前画布选择
              </button>
              <button onClick={() => go('pick')}>
                <FolderOpen />
                从素材库选择
              </button>
            </div>
          ) : step === 'pick' ? (
            <>
              <div className="av-row">
                <select
                  aria-label="素材范围"
                  value={scope}
                  onChange={(e) => {
                    filter(e.target.value)
                    pick([])
                  }}
                >
                  <option value="all">全部可用资产</option>
                  <option value="here">本画布</option>
                  <option value="mine">个人素材库</option>
                  <option value="shared">项目共享</option>
                </select>
                <input placeholder="搜索节点、素材、音色" value={query} onChange={(e) => search(e.target.value)} />
              </div>
              <div className="av-grid">
                {filtered.slice(0, limit).map((m) => (
                  <button
                    key={m.id}
                    aria-pressed={ids.includes(m.id)}
                    onClick={() => pick(ids.includes(m.id) ? ids.filter((id) => id !== m.id) : [...ids, m.id])}
                  >
                    {thumb(m)}
                    <span>{title(m)}</span>
                    {ids.includes(m.id) && <Check />}
                    <small>{m.personal ? '个人库' : '项目共享'}</small>
                  </button>
                ))}
              </div>
              {!waiting && !filtered.length && <small>暂无匹配图片</small>}
              {limit < filtered.length && <button onClick={() => more(limit + 40)}>加载更多</button>}
            </>
          ) : first ? (
            <>
              <div className="av-row">
                {thumb(first)}
                <div>
                  <strong>{single ? title(first) : `已选 ${rows.length} 张图片`}</strong>
                  <label>资产类型</label>
                  <div className="av-row">
                    {Object.entries(assetTypes).map(([k, t]) => (
                      <button
                        key={k}
                        aria-pressed={category === k}
                        onClick={() => {
                          choose(k)
                          merge(false)
                          join('')
                          bind('keep')
                        }}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <label>保存范围</label>
              <div className="av-row">
                {[false, true].map((v) => (
                  <button
                    key={String(v)}
                    disabled={v && rows.some((m) => m.canEdit === false)}
                    aria-pressed={shared === v}
                    onClick={() => {
                      share(v)
                      join('')
                      if (voice === 'inherit') bind('keep')
                      allow(false)
                    }}
                  >
                    {v ? '当前项目共享' : '个人素材库'}
                  </button>
                ))}
              </div>
              <small>
                {shared
                  ? '保存后同项目成员可见。本人图片原位转为共享，保留原 ID 和已有引用。'
                  : copyOthers
                    ? '非本人共享图片只会另存个人副本，本人图片则直接转为个人。'
                    : rows.some((m) => !m.personal)
                      ? '收回共享后保留已有节点和连线，其他成员将无法再取用这张图片。'
                    : '仅本人素材库可见。加入协作画布的图片仍会在画布上展示。'}
              </small>
              {role && !single && (
                <label>
                  <input type="checkbox" checked={group} onChange={(e) => merge(e.target.checked)} />{' '}
                  合并为同一角色，首张为主图，其他造型继承音色
                </label>
              )}
              {role && single && (roots.length > 0 || Boolean(existingParent)) && (
                <>
                  <label>所属角色</label>
                  <select
                    value={parent}
                    onChange={(e) => {
                      join(e.target.value)
                      bind(e.target.value ? 'inherit' : 'keep')
                    }}
                  >
                    <option value="">独立角色</option>
                    {roots.map((m) => (
                      <option key={m.id} value={m.id}>
                        {title(m)} · 添加为造型
                      </option>
                    ))}
                  </select>
                </>
              )}
              <label>图片名称</label>
              {rows.map((m) => (
                <div key={m.id} className="av-row av-name">
                  {!single && thumb(m)}
                  <input
                    maxLength={160}
                    aria-label="图片名称"
                    value={names[m.id] || ''}
                    onChange={(e) => rename({ ...names, [m.id]: e.target.value })}
                  />
                </div>
              ))}
              {role && (
                <>
                  <label>角色音色{group ? ' · 主图默认音色' : ''}</label>
                  <div className="av-row">
                    <select
                      value={voice}
                      onChange={(e) => {
                        bind(e.target.value)
                        allow(false)
                      }}
                    >
                      <option value="keep">保留原设置{single ? ' · ' + (first.voice?.title || '无配音') : ''}</option>
                      {parent && <option value="inherit">跟随角色默认音色</option>}
                      <option value="none">不携带音色</option>
                      {voices.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.title} · {v.personal ? '个人' : '共享'}
                        </option>
                      ))}
                    </select>
                    <button onClick={() => audioInput.current?.click()}>
                      <Upload />
                      导入音色
                    </button>
                  </div>
                  {audio?.url && (
                    <audio
                      controls
                      preload="none"
                      src={local.current.has(audio.id) ? audio.url : toPlayableAudioUrl(audio.url) || audio.url}
                    />
                  )}
                  {needsPermission && (
                    <label>
                      <input type="checkbox" checked={permit} onChange={(e) => allow(e.target.checked)} />{' '}
                      确认同时将私人音色复制到项目共享库
                    </label>
                  )}
                </>
              )}
              {single && (
                <>
                  <label>描述（可选）</label>
                  <input
                    maxLength={240}
                    value={desc}
                    onChange={(e) => describe(e.target.value)}
                    placeholder="外观、造型或用途"
                  />
                </>
              )}
            </>
          ) : null}
        </fieldset>
        {waiting && <small>正在读取可用素材…</small>}
        {error && <p role="alert">{error}</p>}
        {['edit', 'pick'].includes(step) && (
          <footer>
            <button disabled={busy} onClick={close}>
              取消
            </button>
            <button
              className="av-save"
              disabled={waiting || busy || !rows.length || rows.length !== ids.length || rows.length > 100}
              onClick={() => (step === 'pick' ? edit(rows) : void save())}
            >
              {step === 'pick' ? `下一步（${ids.length}）` : busy ? '正在保存…' : shared ? '保存并共享' : copyOthers ? '另存个人副本' : rows.some(m => !m.personal) ? '转为个人' : '保存资产'}
            </button>
          </footer>
        )}
      </dialog>
    </ViewportDialogLayer>
  )
}
