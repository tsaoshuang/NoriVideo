'use client'

import React, { useEffect, useRef, useState } from 'react'
import { Link } from '@/i18n/navigation'
import { NoriBrandMark } from '@/components/brand/NoriBrandMark'
import { AppIcon, type AppIconName } from '@/components/ui/icons'
import { useFosCanvasShell } from '@/components/frameos/FosCanvasShellContext'
import type { Canvas, CanvasProjectOption, CanvasStoryNavigation } from '../types'
import { projectHref, projectLinkProps, toNavigationLinkHref } from '@/lib/projects/navigation'
import { chapterHref } from '@/lib/interactive/routes'
import { ViewportPopover } from '@/components/ui/viewport-popover'
import { useNoriTheme } from '@/lib/theme/useNoriTheme'

const CANVAS_THEMES = [
  { value: 'light', label: '日间' },
  { value: 'dark', label: '深色' },
  { value: 'system', label: '跟随系统' },
] as const

function CanvasThemeIcon({ theme }: { theme: typeof CANVAS_THEMES[number]['value'] }) {
  if (theme === 'system') return <AppIcon name="monitor" aria-hidden="true" />
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {theme === 'light' ? <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4m0-14.2-1.4 1.4M6.3 17.7l-1.4 1.4" /></> : <path d="M20.9 13.3A9 9 0 0 1 10.7 3.1 9 9 0 1 0 20.9 13.3Z" />}
  </svg>
}

export type CanvasSaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'conflict' | 'error' | 'offline' | 'recovery'

function SaveStatus({ state, onRetry }: { state: CanvasSaveState; onRetry: () => void }) {
  const info: { icon: AppIconName; label: string; spin: boolean } = state === 'saving' || state === 'pending'
    ? { icon: 'loader', label: '保存中', spin: true }
    : state === 'saved'
      ? { icon: 'check', label: '已保存', spin: false }
      : state === 'conflict'
        ? { icon: 'alert', label: '多标签冲突', spin: false }
        : state === 'recovery'
          ? { icon: 'history', label: '本地版本待确认', spin: false }
          : state === 'offline'
            ? { icon: 'cloudOff', label: '本地已缓存', spin: false }
        : state === 'error'
          ? { icon: 'cloudOff', label: '保存失败', spin: false }
          : { icon: 'cloud', label: '自动保存', spin: false }
  return <button type="button" className={`nori-canvas-save-state is-${state}`} title={state === 'offline' ? '修改已保存在当前浏览器，点击立即重试同步' : undefined} onClick={state === 'error' || state === 'offline' ? onRetry : undefined}><AppIcon name={info.icon} className={info.spin ? 'animate-spin' : ''} /><span>{info.label}</span></button>
}

export const CanvasChrome = React.memo(function CanvasChrome({
  projectId,
  projectName,
  canvases,
  activeCanvas,
  saveState,
  canUndo,
  canRedo,
  onSelectCanvas,
  onCreateCanvas,
  onRenameCanvas,
  onDeleteCanvas,
  projectOptions,
  storyNavigation,
  parentProjectId,
  parentProjectName,
  parentProjectHref,
  onSelectProject,
  canvasHomeHref,
  createProjectHref,
  batchWorkflowHref,
  onUndo,
  onRedo,
  onRetrySave,
  onOpenRevisions,
  syncingProduction,
  canSyncProduction,
  readOnly,
  onOpenProjectAssets,
  onSyncProduction,
}: {
  projectId: string
  projectName: string
  canvases: Canvas[]
  activeCanvas: Canvas
  saveState: CanvasSaveState
  canUndo: boolean
  canRedo: boolean
  onSelectCanvas: (canvasId: string) => void
  onCreateCanvas: () => void
  onRenameCanvas: () => void
  onDeleteCanvas: () => void
  projectOptions?: CanvasProjectOption[]
  /** Replaces the project/work pickers with 影游 → chapter navigation. */
  storyNavigation?: CanvasStoryNavigation
  parentProjectId?: string | null
  parentProjectName?: string | null
  parentProjectHref?: string
  onSelectProject?: (projectId: string) => void
  canvasHomeHref?: string
  createProjectHref?: string
  batchWorkflowHref?: string
  onUndo: () => void
  onRedo: () => void
  onRetrySave: () => void
  onOpenRevisions: () => void
  syncingProduction: boolean
  canSyncProduction: boolean
  readOnly: boolean
  onOpenProjectAssets: () => void
  onSyncProduction: () => void
}) {
  const canvasShell = useFosCanvasShell()
  const { preference, setPreference } = useNoriTheme()
  const [menu, setMenu] = useState<'work' | 'project' | 'canvas' | null>(null)
  const [keyword, setKeyword] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  const workPickerRef = useRef<HTMLButtonElement>(null)
  const projectPickerRef = useRef<HTMLButtonElement>(null)
  const canvasPickerRef = useRef<HTMLButtonElement>(null)
  const activeProject = projectOptions?.find((project) => project.id === projectId) || null
  const activeWorkId = parentProjectId || activeProject?.workId || null
  const activeWorkName = parentProjectName || activeProject?.workName || (activeWorkId ? '未命名项目' : '未归属项目')
  const parentLink = parentProjectHref
    ? toNavigationLinkHref(parentProjectHref)
    : activeWorkId
      ? projectLinkProps(activeWorkId)
      : { pathname: '/projects' }
  const hasGlobalHierarchy = Boolean(canvasHomeHref && activeWorkId && projectOptions?.length)
  const story = storyNavigation
  const storyWorkHref = story ? `/interactive/${encodeURIComponent(story.workId)}` : null
  const currentChapter = story?.chapters.find((chapter) => chapter.projectId === story.currentProjectId) || null
  const currentChapterLabel = currentChapter ? `第 ${currentChapter.order + 1} 章 · ${currentChapter.name}` : projectName
  const workOptions = Array.from(new Map((projectOptions || []).flatMap((project) => (
    project.workId ? [[project.workId, { id: project.workId, name: project.workName || '未归属项目' }] as const] : []
  ))).values())
  const visibleProjects = hasGlobalHierarchy
    ? (projectOptions || []).filter((project) => project.workId === activeWorkId)
    : projectOptions
  const normalizedKeyword = keyword.trim().toLocaleLowerCase()
  const filteredWorkOptions = normalizedKeyword
    ? workOptions.filter((work) => work.name.toLocaleLowerCase().includes(normalizedKeyword))
    : workOptions
  const filteredProjects = normalizedKeyword
    ? (visibleProjects || []).filter((project) => project.name.toLocaleLowerCase().includes(normalizedKeyword))
    : visibleProjects
  const toggleMenu = (next: 'work' | 'project' | 'canvas') => {
    setKeyword('')
    setMenu((current) => current === next ? null : next)
  }
  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)
        && !(event.target instanceof Element && event.target.closest('[data-canvas-navigation-menu]'))) setMenu(null)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setMenu(null)
      setKeyword('')
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [])

  useEffect(() => {
    setMenu(null)
    setKeyword('')
  }, [canvasShell.sidebarCollapsed])

  const sidebarStateClass = !canvasShell.enabled
    ? ''
    : canvasShell.sidebarCollapsed
      ? ' is-sidebar-collapsed'
      : ' is-sidebar-expanded'

  return (
    <div className={`nori-canvas-chrome${sidebarStateClass}`} ref={rootRef}>
      {canvasShell.enabled && canvasShell.sidebarCollapsed ? (
        <button
          type="button"
          className="nori-canvas-sidebar-reveal"
          aria-label="展开菜单"
          title="展开菜单（⌘/Ctrl+B）"
          aria-expanded={false}
          onClick={canvasShell.toggleSidebar}
        >
          <AppIcon name="chevronRight" />
        </button>
      ) : null}
      <div data-canvas-menu-open={menu === "project" || menu === "work" ? "true" : undefined} className={`nori-canvas-breadcrumbs${hasGlobalHierarchy ? ' is-global-hierarchy' : ''}`}>
        <Link
          href={story ? storyWorkHref! : parentLink}
          className="nori-canvas-parent-back"
          aria-label={story ? '返回影游总览' : '返回我的项目'}
          title={story ? '返回影游总览' : activeWorkId ? `返回项目：${activeWorkName}` : '返回我的项目'}
          data-testid="canvas-parent-back"
        ><AppIcon name="chevronLeft" /></Link>
        {!story ? <span className="canvas-workspace-brand"><NoriBrandMark size={23} alt="" /><b>LanmiaoTV</b></span> : null}
        {canvasShell.enabled && !canvasShell.sidebarCollapsed ? (
            <button
              type="button"
              className="nori-canvas-sidebar-toggle"
              aria-label="收起菜单"
              title="收起菜单（⌘/Ctrl+B）"
              aria-expanded
              onClick={canvasShell.toggleSidebar}
            >
              <AppIcon name="menu" />
            </button>
        ) : null}
        {story ? (
          <>
            <Link href="/interactive" className="nori-canvas-work-link" title="返回影游画布" data-testid="canvas-story-root-link">影游画布</Link>
            <i>/</i>
            <Link href={storyWorkHref!} className="nori-canvas-work-link" title={`返回影游：${story.workName}`} data-testid="canvas-work-link">{story.workName}</Link>
            <i>/</i>
            <button ref={projectPickerRef} type="button" className="nori-canvas-project-picker" data-testid="canvas-chapter-picker" title="切换章节" onClick={() => toggleMenu('project')}><span>{currentChapterLabel}</span><AppIcon name="chevronDown" /></button>
            {menu === 'project' ? (
              <ViewportPopover anchorRef={projectPickerRef} onClose={() => setMenu(null)} width={360} maxHeight={480} className="nori-canvas-dropdown nori-canvas-project-dropdown" data-canvas-navigation-menu>
                <div className="nori-canvas-dropdown-title">{story.workName} · 选择章节</div>
                <div className="nori-canvas-dropdown-scroll">
                  {story.chapters.map((chapter) => (
                    <Link
                      key={chapter.projectId}
                      href={chapterHref(story.workId, chapter.projectId)}
                      className={chapter.projectId === story.currentProjectId ? 'is-active' : ''}
                      onClick={() => setMenu(null)}
                    >
                      <span>第 {chapter.order + 1} 章 · {chapter.name}</span>
                      {chapter.projectId === story.currentProjectId ? <AppIcon name="check" /> : null}
                    </Link>
                  ))}
                </div>
              </ViewportPopover>
            ) : null}
          </>
        ) : (
          <>
            <Link
              href={parentLink}
              className="nori-canvas-work-link"
              title={`返回项目：${activeWorkName}`}
              data-testid="canvas-work-link"
            >{activeWorkName}</Link>
            <i>/</i>
            {hasGlobalHierarchy ? (
              <button type="button" className="nori-canvas-work-switch" aria-label="切换项目" title="切换项目" ref={workPickerRef} data-testid="global-canvas-active-work-picker" onClick={() => toggleMenu('work')}><AppIcon name="chevronDown" /></button>
            ) : null}
            <button ref={projectPickerRef} type="button" className="nori-canvas-project-picker" onClick={() => toggleMenu('project')}><span>{projectName}</span><AppIcon name="chevronDown" /></button>
            {batchWorkflowHref ? (
              <Link
                href={toNavigationLinkHref(batchWorkflowHref)}
                className="nori-canvas-work-link"
                title="返回视频工作流"
                data-testid="canvas-return-batch-workflow"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  marginLeft: 6,
                  padding: '2px 8px',
                  borderRadius: 999,
                  fontSize: 11.5,
                  fontWeight: 600,
                  border: '1px solid rgba(167, 139, 250, 0.4)',
                  background: 'rgba(108, 92, 255, 0.16)',
                  color: 'var(--fos-primary-text)',
                }}
              >
                <AppIcon name="sparkles" className="h-3 w-3" />
                <span>返回工作流</span>
              </Link>
            ) : null}
            {menu === 'work' && hasGlobalHierarchy ? (
              <ViewportPopover anchorRef={workPickerRef} onClose={() => setMenu(null)} width={360} maxHeight={480} className="nori-canvas-dropdown nori-canvas-project-dropdown nori-canvas-work-dropdown" data-canvas-navigation-menu>
                <div className="nori-canvas-dropdown-title">选择项目</div>
                <label className="nori-canvas-dropdown-search"><AppIcon name="search" /><input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索项目" autoFocus /></label>
                <div className="nori-canvas-dropdown-scroll">
                  {filteredWorkOptions.map((work) => (
                    <Link
                      key={work.id}
                      href={projectHref(work.id)}
                      className={work.id === activeWorkId ? 'is-active' : ''}
                      onClick={() => setMenu(null)}
                    >
                      <span>{work.name}</span>
                      <small>{(projectOptions || []).filter((project) => project.workId === work.id).length} 个作品</small>
                      {work.id === activeWorkId ? <AppIcon name="check" /> : null}
                    </Link>
                  ))}
                  {filteredWorkOptions.length === 0 ? <p className="nori-canvas-dropdown-empty">没有匹配的项目</p> : null}
                </div>
              </ViewportPopover>
            ) : null}
            {menu === 'project' ? (
              <ViewportPopover anchorRef={projectPickerRef} onClose={() => setMenu(null)} width={360} maxHeight={480} className="nori-canvas-dropdown nori-canvas-project-dropdown" data-canvas-navigation-menu>
                <div className="nori-canvas-dropdown-title">{visibleProjects?.length ? `${hasGlobalHierarchy ? `${activeProject?.workName || '项目'} · ` : ''}选择作品` : '当前作品'}</div>
                {visibleProjects?.length && onSelectProject ? (
                  <>
                    <label className="nori-canvas-dropdown-search"><AppIcon name="search" /><input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索作品" autoFocus /></label>
                    <div className="nori-canvas-dropdown-scroll">
                      {filteredProjects?.map((project) => (
                        <button
                          type="button"
                          key={project.id}
                          className={project.id === projectId ? 'is-active' : ''}
                          onClick={() => { onSelectProject(project.id); setMenu(null) }}
                        >
                          <span>{project.name}</span>
                          <small>{project.workName || '未归属项目'}</small>
                          {project.id === projectId ? <AppIcon name="check" /> : null}
                        </button>
                      ))}
                      {filteredProjects?.length === 0 ? <p className="nori-canvas-dropdown-empty">没有匹配的作品</p> : null}
                    </div>
                  </>
                ) : (
                  <Link href={{ pathname: '/projects' }}><span>{projectName}</span><small>返回项目列表切换作品</small></Link>
                )}
                {hasGlobalHierarchy && createProjectHref ? (
                  <div className="nori-canvas-dropdown-actions nori-canvas-project-actions">
                    <Link href={createProjectHref} data-testid="global-canvas-active-create-project" onClick={() => setMenu(null)}><AppIcon name="plus" />在此项目中新建作品</Link>
                  </div>
                ) : null}
              </ViewportPopover>
            ) : null}
          </>
        )}
      </div>
      <div className="nori-canvas-chrome-actions">
        <button
          ref={canvasPickerRef}
          type="button"
          className="nori-canvas-tools-trigger"
          aria-label="画布工具"
          title="画布工具与历史版本"
          aria-expanded={menu === 'canvas'}
          onClick={() => toggleMenu('canvas')}
        ><AppIcon name="menu" /></button>
        {menu === 'canvas' ? (
          <ViewportPopover anchorRef={canvasPickerRef} onClose={() => setMenu(null)} width={360} maxHeight={480} className="nori-canvas-dropdown nori-canvas-list-dropdown" data-canvas-navigation-menu>
            <div className="nori-canvas-dropdown-title">{activeCanvas.title}</div>
            <div className="nori-canvas-dropdown-scroll">
              {canvases.map((canvas) => (
                <button type="button" key={canvas.id} className={canvas.id === activeCanvas.id ? 'is-active' : ''} onClick={() => { onSelectCanvas(canvas.id); setMenu(null) }}>
                  <span>{canvas.title}</span><small>{canvas.id === activeCanvas.id ? activeCanvas.nodeCount ?? canvas.nodeCount ?? 0 : canvas.nodeCount ?? 0} 个节点 · {new Date(canvas.updatedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</small>{canvas.id === activeCanvas.id ? <AppIcon name="check" /> : null}
                </button>
              ))}
            </div>
            {readOnly ? (
              <div className="nori-canvas-dropdown-readonly"><AppIcon name="lock" />当前账号仅可查看画布</div>
            ) : (
              <div className="nori-canvas-dropdown-actions">
                <button type="button" onClick={() => { onCreateCanvas(); setMenu(null) }}><AppIcon name="plus" />新建画布</button>
                <button type="button" onClick={() => { onRenameCanvas(); setMenu(null) }}><AppIcon name="edit" />重命名</button>
                <button type="button" className="is-danger" title={canvases.length === 1 ? '删除后回到画布创建引导' : '删除当前画布'} onClick={() => { onDeleteCanvas(); setMenu(null) }}><AppIcon name="trash" />删除</button>
              </div>
            )}
            <div className="nori-canvas-dropdown-utilities">
              <button type="button" className="nori-canvas-project-assets-button" title={readOnly ? '当前账号只有查看权限' : '打开作品资产'} disabled={readOnly} onClick={() => { onOpenProjectAssets(); setMenu(null) }}><AppIcon name="folderOpen" /><span>作品资产</span></button>
              <button type="button" className="nori-canvas-sync-button" title={canSyncProduction ? '同步作品剧本、分镜、图片和视频到当前画布' : '当前账号只有查看权限'} disabled={!canSyncProduction || syncingProduction} onClick={() => { onSyncProduction(); setMenu(null) }}>
                <AppIcon name="refresh" className={syncingProduction ? 'animate-spin' : ''} /><span>{syncingProduction ? '同步中' : '同步作品'}</span>
              </button>
              <button type="button" className="nori-canvas-history-button" title="历史版本" onClick={() => { onOpenRevisions(); setMenu(null) }}><AppIcon name="history" /><span>历史</span></button>
              {readOnly ? <span className="nori-canvas-readonly-state" title="当前账号只有查看权限"><AppIcon name="lock" /><span>只读</span></span> : <SaveStatus state={saveState} onRetry={onRetrySave} />}
            </div>
            <div className="nori-canvas-theme-setting">
              <span>外观</span>
              <div className="nori-canvas-theme-switch" role="group" aria-label="画布外观">
                {CANVAS_THEMES.map(({ value, label }) => <button type="button" key={value} title={label} aria-label={label} aria-pressed={preference === value} onClick={(event) => setPreference(value, event)}><CanvasThemeIcon theme={value} /></button>)}
              </div>
            </div>
          </ViewportPopover>
        ) : null}
        <div className="nori-canvas-undo-redo">
          <button type="button" aria-label="撤销" title={readOnly ? '只读模式不可撤销' : '撤销 ⌘Z'} disabled={readOnly || !canUndo} onClick={onUndo}><AppIcon name="undo" /></button>
          <button type="button" aria-label="重做" title={readOnly ? '只读模式不可重做' : '重做 ⇧⌘Z'} disabled={readOnly || !canRedo} onClick={onRedo}><AppIcon name="redo" /></button>
        </div>
      </div>
    </div>
  )
})
