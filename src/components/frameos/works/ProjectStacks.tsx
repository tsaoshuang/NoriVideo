import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from '@/i18n/navigation'
import { projectEntryHref } from '@/lib/projects/navigation'
import { rememberProjectCreationMode } from '../FosShell'
import type { WorkSummary, WorkProject } from './types'
import { coverFile, saveCoverFile } from '@/lib/projects/cover-client'
import { ProjectCoverEditor } from './ProjectCoverEditor'
import { CoverAction, CoverTile, ShotCover, Picture, defaultCrop, type CoverInfo } from './ProjectCovers'
import { WorkMenu, type WorkActionHandlers } from './FosWorkPanels'
import './project-stacks.css'
const icons = {
  pile: 'M2 9l10-6 10 6-10 6z M2 13l10 6 10-6 M2 17l10 6 10-6',
  list: 'M3 5h2m4 0h12M3 12h2m4 0h12M3 19h2m4 0h12',
  full: 'M3 3h18v7H3zM3 14h18v7H3z',
  pin: 'M14 3l7 7-3 1-4 4v4l-9-9h4l4-4zM10 14l-7 7',
  sort: 'M3 5h13M3 11h9M3 17h5M18 10v11m-4-4 4 4 4-4',
  back: 'M21 12H3m7-7-7 7 7 7',
  arrow: 'm9 5 7 7-7 7',
  down: 'm6 9 6 6 6-6',
  check: 'm4 12 5 5L20 6',
  archive: 'M3 4h18v4H3zM5 8v12h14V8M10 12h4',
  close: 'M5 5l14 14M5 19 19 5',
  clock: 'M12 3a9 9 0 1 0 .1 0M12 7v5l4 2',
}
function Icon({ id }: { id: keyof typeof icons }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={icons[id]} />
    </svg>
  )
}
const toggle = (arr: string[], id: string) => (arr.includes(id) ? arr.filter((i) => i !== id) : [id, ...arr])
const date = (d: string) => {
  if (!Number.isFinite(Date.parse(d))) return '暂无记录'
  const m = Math.max(1, Math.floor((Date.now() - Date.parse(d)) / 60000))
  return m < 60 ? `${m} 分钟前` : m < 1440 ? `${Math.floor(m / 60)} 小时前` : `${Math.floor(m / 1440)} 天前`
}
const sorts = ['最近更新', '创建时间', '项目名称', '作品数量']
const modes = [
  ['pile', '叠放'],
  ['list', '列表'],
  ['full', '全部展开'],
] as const

function read<T>(key: string, initial: T): T {
  if (typeof window === 'undefined') return initial
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? initial
  } catch {
    return initial
  }
}
function useSaved<T>(key: string, initial: T) {
  const [v, set] = useState(() => read(key, initial))
  return [
    v,
    (value: T) => {
      set(value)
      try {
        localStorage.setItem(key, JSON.stringify(value))
      } catch {
        /* Storage restricted: keep this session usable. */
      }
    },
  ] as const
}
const focusId = () =>
  typeof window === 'undefined' ? '' : location.hash.startsWith('#project-') ? location.hash.slice(9) : ''
export default function ProjectStacks({
  items,
  query,
  single,
  scope,
  workActions,
  changeBatch,
  children,
}: {
  workActions: WorkActionHandlers
  changeBatch: (id: string | null) => void
  items: WorkSummary[]
  query: string
  single: boolean
  scope: string
  children: (work: WorkSummary) => ReactNode
}) {
  const prefix = `nori.projects.v1.${scope}.`
  const [mode, setMode] = useSaved(prefix + 'mode', 'pile'),
    [sort, setSort] = useSaved(prefix + 'sort', 0),
    [pins, setPins] = useSaved<string[]>(prefix + 'pins', []),
    [arch, setArch] = useSaved<string[]>(prefix + 'archive', []),
    [recent, setRecent] = useSaved<string[]>(prefix + 'recent', [])
  const [tab, setTab] = useState(0),
    [menu, setMenu] = useState(''),
    [expanded, setExpanded] = useState<string[]>([]),
    [focus, setFocus] = useState(focusId)
  const [editor, setEditor] = useState(''),
    [notice, setNotice] = useState('')
  const [covers, setCovers] = useState<Record<string, CoverInfo>>(() => read(prefix + 'covers', {}))
  const root = useRef<HTMLDivElement>(null),
    pos = useRef(0)
  const active = items.find((w) => w.id === focus),
    editing = items.find((w) => w.id === editor)
  const byId = new Map(items.flatMap((w) => w.projects.map((p) => [p.id, { p, w }] as const)))
  const recentList = recent.flatMap((id) => {
    const item = byId.get(id)
    return item && !arch.includes(item.w.id) ? [item.p] : []
  })
  const archivedCount = items.filter((w) => arch.includes(w.id)).length
  const scroller = () => root.current?.closest('.fos-scroll')
  useEffect(() => {
    const hash = () => { setFocus(focusId()); setMenu(''); changeBatch(null) }
    const close = () => setMenu('')
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('hashchange', hash)
    // Next delegates clicks on document. Listen one level above it so a trigger
    // that stops propagation cannot also dismiss the menu it just opened.
    window.addEventListener('click', close)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('hashchange', hash)
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', esc)
    }
  }, [])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 3400)
    return () => clearTimeout(timer)
  }, [notice])
  useLayoutEffect(() => {
    scroller()?.scrollTo(0, focus ? 0 : pos.current)
  }, [focus])
  const open = (id: string) => {
    pos.current = scroller()?.scrollTop || 0
    history.pushState({ projectStack: true }, '', '#project-' + id)
    setFocus(id)
    setMenu('')
  }
  const back = () => {
    if (history.state?.projectStack) history.back()
    else {
      history.replaceState(null, '', location.pathname + location.search)
      setFocus('')
    }
  }
  const [shared, setShared] = useState<Record<string, string | null>>({})
  const [savingCover, setSavingCover] = useState(false)
  const currentCover = (work: WorkSummary) => {
    const url = work.id in shared ? shared[work.id] : work.sharedCoverUrl
    if (!work.canManage && covers[work.id]) return covers[work.id]
    return url ? { ...defaultCrop, upload: url } : covers[work.id]
  }
  const save = async (w: WorkSummary, value?: CoverInfo) => {
    if (savingCover) return
    const copy = { ...covers }
    if (w.canManage && w.sharedCoversEnabled) {
      setSavingCover(true)
      try {
        const src = value?.upload || w.projects.find(p => p.id === value?.projectId)?.coverImageUrl
        if (value && !src) throw new Error('请选择可用图片。')
        const url = await saveCoverFile('work', w.id, value && src ? await coverFile(src, value) : undefined)
        setShared(prev => ({ ...prev, [w.id]: url }))
        delete copy[w.id]
        setCovers(copy)
        try { localStorage.setItem(prefix + 'covers', JSON.stringify(copy)) } catch { /* shared cover saved */ }
        setNotice(url ? '项目封面已同步给项目成员' : '已恢复默认封面')
      } catch (error) {
        setNotice(error instanceof Error ? error.message : '封面保存失败')
      } finally { setSavingCover(false); setEditor('') }
      return
    }
    if (value) copy[w.id] = value
    else delete copy[w.id]
    try {
      localStorage.setItem(prefix + 'covers', JSON.stringify(copy))
      setCovers(copy)
      setEditor('')
      setNotice(value ? '已设置本机项目封面' : '已恢复默认封面')
    } catch {
      setEditor('')
      setNotice('本机存储不足或被禁用，封面未保存。')
    }
  }
  const record = (id: string) => {
    if (byId.has(id)) setRecent([id, ...recent.filter((i) => i !== id)].slice(0, 20))
  }
  const sorted = items
    .filter((w) => arch.includes(w.id) === (tab === 2))
    .sort(
      (a, b) =>
        Number(pins.includes(b.id)) - Number(pins.includes(a.id)) ||
        [
          b.updatedAt.localeCompare(a.updatedAt),
          b.createdAt.localeCompare(a.createdAt),
          a.name.localeCompare(b.name, 'zh'),
          b.projectCount - a.projectCount,
        ][sort],
    )
  function options(w: WorkSummary) {
    return (
      <WorkMenu work={w} workActions={workActions} open={menu === w.id}
        setOpen={(value) => setMenu(value ? w.id : '')}
        startBatch={() => { open(w.id); changeBatch(w.id) }}>
        <button type="button" role="menuitem" className="fos-menu-item" onClick={() => open(w.id)}>
          <Icon id="arrow" />打开项目
        </button>
        <button type="button" role="menuitem" className="fos-menu-item" onClick={() => setEditor(w.id)}>
          <Icon id="pile" />设置封面
        </button>
        <button type="button" role="menuitem" className="fos-menu-item" onClick={() => setPins(toggle(pins, w.id))}>
          <Icon id="pin" />{pins.includes(w.id) ? '取消置顶' : '置顶项目'}
        </button>
        <button type="button" role="menuitem" className="fos-menu-item" onClick={() => {
          setArch(toggle(arch, w.id))
          setNotice(arch.includes(w.id) ? '已移出归档' : '已在当前浏览器归档，可在已归档中恢复')
        }}>
          <Icon id="archive" />{arch.includes(w.id) ? '移出归档' : '归档项目'}
        </button>
      </WorkMenu>
    )
  }
  const shots = (list: WorkProject[]) => (
    <div className="ps-shots">
      {list.map((p) => (
        <Link
          key={p.id}
          href={{ pathname: projectEntryHref(p.id, p.creationMode) }}
          onClick={() => {
            record(p.id)
            rememberProjectCreationMode(p.id, p.creationMode || 'workflow')
          }}
        >
          <ShotCover shot={p} />
          <strong>{p.name}</strong>
          <small>{byId.get(p.id)?.w.name}</small>
        </Link>
      ))}
    </div>
  )
  return (
    <CoverAction.Provider value={(w, p) => save(w, { ...defaultCrop, projectId: p.id })}>
      <div
        className="ps-root"
        ref={root}
        onClickCapture={(e) => {
          const el = e.target as Element
          if (!el.closest('a')) return
          const id = el.closest('[data-production-work-id]')?.getAttribute('data-production-work-id')
          if (id) record(id)
        }}
      >
        {notice && (
          <div role="status" className="ps-notice">
            {notice}
          </div>
        )}
        {single || query ? (
          <div className="works-panel-list">{items.map(children)}</div>
        ) : active ? (
          <>
            <button className="ps-back" onClick={back}>
              <Icon id="back" />
              返回项目列表
            </button>
            {children(active)}
          </>
        ) : (
          <>
            <div className="ps-toolbar">
              <div className="ps-tabs">
                {['全部项目', '最近访问', '已归档'].map((s, i) => (
                  <button key={s} aria-pressed={tab === i} onClick={() => setTab(i)}>
                    {s}
                    <span>{[items.length - archivedCount, recentList.length, archivedCount][i]}</span>
                  </button>
                ))}
              </div>
              {tab !== 1 && (
                <div className="ps-controls">
                  <div className="ps-options">
                    <button
                      className="ps-sort"
                      onClick={(e) => {
                        e.stopPropagation()
                        setMenu(menu === 'sort' ? '' : 'sort')
                      }}
                    >
                      <Icon id="sort" />
                      {sorts[sort]}
                      <Icon id="down" />
                    </button>
                    {menu === 'sort' && (
                      <div className="ps-menu">
                        {sorts.map((s, i) => (
                          <button key={s} onClick={() => setSort(i)}>
                            {s}
                            {sort === i && <Icon id="check" />}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="ps-modes">
                    {modes.map(([id, label]) => (
                      <button key={id} title={label} aria-pressed={mode === id} onClick={() => setMode(id)}>
                        <Icon id={id} />
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            {tab === 1 ? (
              recentList.length ? (
                shots(recentList)
              ) : (
                <div className="ps-empty">最近打开的作品会显示在这里。</div>
              )
            ) : !sorted.length ? (
              <div className="ps-empty">{tab === 2 ? '暂无归档项目，在项目的「•••」菜单中可以归档。' : '暂无项目'}</div>
            ) : mode === 'full' ? (
              <div className="works-panel-list">{sorted.map(children)}</div>
            ) : mode === 'list' ? (
              <div className="ps-list">
                <div className="ps-row ps-head">
                  <span>项目名称</span>
                  <span>作品数量</span>
                  <span>最近更新</span>
                </div>
                {sorted.map((w) => (
                  <div key={w.id}>
                    <div className="ps-row">
                      <div>
                        <button
                          aria-expanded={expanded.includes(w.id)}
                          aria-label={(expanded.includes(w.id) ? '收起' : '展开') + w.name}
                          onClick={() => setExpanded(toggle(expanded, w.id))}
                        >
                          <Icon id={expanded.includes(w.id) ? 'down' : 'arrow'} />
                        </button>
                        <button onClick={() => open(w.id)}>
                          <span className="cv-mini">
                            <CoverTile work={w} mini cover={currentCover(w)} />
                          </span>
                          {w.name}
                          {pins.includes(w.id) && <Icon id="pin" />}
                        </button>
                      </div>
                      <span>{w.projectCount} 个作品</span>
                      <span>{date(w.updatedAt)}</span>
                      {options(w)}
                    </div>
                    {expanded.includes(w.id) && shots(w.projects)}
                  </div>
                ))}
              </div>
            ) : (
              <div className="ps-grid">
                {sorted.map((w) => (
                  <article key={w.id} className="ps-tile">
                    <button className="ps-open" onClick={() => open(w.id)}>
                      <CoverTile work={w} cover={currentCover(w)} />
                      <strong>
                        {pins.includes(w.id) && <Icon id="pin" />}
                        {w.name}
                      </strong>
                      <small>{date(w.updatedAt)}更新</small>
                    </button>
                    {options(w)}
                  </article>
                ))}
              </div>
            )}
          </>
        )}
        {editing && (
          <ProjectCoverEditor
            work={editing}
            initial={currentCover(editing)}
            save={(v) => save(editing, v)}
            close={() => setEditor('')}
          />
        )}
      </div>
    </CoverAction.Provider>
  )
}
