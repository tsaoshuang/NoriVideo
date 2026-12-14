'use client'

import { useEffect, useRef } from 'react'
import { Boxes, Clipboard, Copy, Film, Focus, FolderHeart, GitBranch, LayoutGrid, ListVideo, Plus, RefreshCw, RotateCcw, Server, Sparkles, Trash2, Upload, type IconComponent } from '@/components/ui/icons'
import { CANVAS_ADD_NODE_ITEMS, STORY_ADD_NODE_ITEMS, STORY_INTERACTION_ADD_ITEMS, storyAddItemKey, type CanvasContextMenuState, type CanvasNodeMenuType, type CanvasWireMenuState, type StoryAddNodeItem } from '../editor-types'
import type { StoryInteractionKind } from '@/lib/interactive/types'
import { CanvasMenuPortal } from './CanvasMenuPortal'

const iconFor = (type: CanvasNodeMenuType) => CANVAS_ADD_NODE_ITEMS.find((item) => item.type === type)?.label || type

type ContextMenuItem =
  | { key: string; divider: true }
  | {
      key: string
      label: string
      icon: IconComponent
      shortcut?: string
      hint?: string
      danger?: boolean
      disabled?: boolean
    }

export function CanvasWireMenu({ state, items = CANVAS_ADD_NODE_ITEMS, onPick }: {
  state: CanvasWireMenuState
  items?: ReadonlyArray<{ type: CanvasNodeMenuType; label: string }>
  onPick: (type: CanvasNodeMenuType) => void
}) {
  return <CanvasMenuPortal point={state}><div className="nori-canvas-wire-menu" role="menu" aria-label="选择连接节点类型" style={{ left: state.x, top: state.y }} onPointerDown={(event) => event.stopPropagation()}><div>选择节点类型</div>{items.map((item) => <button type="button" role="menuitem" key={item.type} onClick={() => onPick(item.type)}><Plus /><span>{item.label}</span></button>)}</div></CanvasMenuPortal>
}

export function CanvasContextMenu({
  state,
  canPaste,
  canRegenerate,
  canUploadToAssetLibrary,
  nodeMediaType,
  isGlobalStylePrompt,
  isVideoPrefixPrompt,
  readOnly,
  onAction,
  onDismiss,
}: {
  state: CanvasContextMenuState
  canPaste: boolean
  canRegenerate: boolean
  canUploadToAssetLibrary?: boolean
  nodeMediaType?: string | null
  isGlobalStylePrompt?: boolean
  isVideoPrefixPrompt?: boolean
  readOnly: boolean
  onAction: (action: string) => void
  onDismiss?: () => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!onDismiss) return
    const dismissOutside = (event: PointerEvent) => {
      const menu = menuRef.current
      if (menu && !event.composedPath().includes(menu)) onDismiss()
    }

    // Capture clicks before nested editors can stop them from bubbling.
    document.addEventListener('pointerdown', dismissOutside, true)
    return () => document.removeEventListener('pointerdown', dismissOutside, true)
  }, [onDismiss])

  const items: ContextMenuItem[] = state.scope === 'reference'
    ? [{ key: 'locate-reference', label: '定位到节点', icon: Focus }]
    : state.scope === 'group'
    ? readOnly ? [
      { key: 'copy', label: '复制', icon: Copy, shortcut: '⌘ C' },
    ] : [
      { key: 'copy', label: '复制', icon: Copy, shortcut: '⌘ C' },
      { key: 'duplicate', label: '创建副本', icon: GitBranch, shortcut: '⌘ D', hint: '复制组内节点及连线' },
      { key: 'save-workflow', label: '存为工作流模板', icon: Boxes, hint: '保存组内节点与连线以便复用' },
      { key: 'divider', divider: true },
      { key: 'delete', label: '删除组及成员', icon: Trash2, shortcut: '⌫', danger: true },
    ]
    : state.scope === 'node'
    ? readOnly ? [
      { key: 'copy', label: '复制', icon: Copy, shortcut: '⌘ C' },
    ] : [
      { key: 'copy', label: '复制', icon: Copy, shortcut: '⌘ C' },
      { key: 'duplicate', label: '创建副本', icon: GitBranch, shortcut: '⌘ D', hint: '复制节点及上游连线' },
      ...(nodeMediaType === 'image' ? [
        { key: 'cover-project', label: '设为作品封面', icon: LayoutGrid, hint: '作品成员可见' },
        { key: 'cover-work', label: '设为项目封面', icon: FolderHeart, hint: '所有项目成员可见' },
        { key: 'divider-grid', divider: true as const },
        { key: 'grid-split-2', label: '切分 2×2', icon: LayoutGrid, hint: '每个宫格生成独立节点与素材' },
        { key: 'grid-split-3', label: '切分 3×3', icon: LayoutGrid, hint: '每个宫格生成独立节点与素材' },
        { key: 'grid-split-4', label: '切分 4×4', icon: LayoutGrid, hint: '每个宫格生成独立节点与素材' },
      ] : []),
      ...(nodeMediaType === 'text' ? [
        { key: 'divider-style', divider: true as const },
        isGlobalStylePrompt
          ? { key: 'clear-global-style', label: '取消全局风格', icon: Sparkles, hint: '不再注入图片/视频提示词' }
          : { key: 'set-global-style', label: '设为全局风格', icon: Sparkles, hint: '注入所有图片/视频提示词' },
        isVideoPrefixPrompt
          ? { key: 'clear-video-prefix', label: '取消视频统一前置提示词', icon: Film, hint: '不再约束视频提示词' }
          : { key: 'set-video-prefix', label: '设为视频统一前置提示词', icon: Film, hint: '置于所有视频提示词最前面' },
      ] : []),
      ...(nodeMediaType === 'video' ? [
        { key: 'divider-task', divider: true as const },
        { key: 'view-task-id', label: '查看生成任务 ID', icon: Server, hint: '用于查询提交给上游的生成任务与提示词内容' },
      ] : []),
      { key: 'divider', divider: true },
      { key: 'regenerate', label: '重新生成', icon: RefreshCw, disabled: !canRegenerate },
      ...(canUploadToAssetLibrary ? [{ key: 'upload-asset-library', label: '设为资产', icon: FolderHeart, hint: '角色、场景、道具或普通素材' }] : []),
      { key: 'divider-2', divider: true },
      { key: 'delete', label: '删除', icon: Trash2, shortcut: '⌫', danger: true },
    ]
    : state.scope === 'edge'
      ? readOnly ? [] : [{ key: 'delete-edge', label: '删除连线', icon: Trash2, danger: true }]
      : readOnly ? [
        { key: 'reset-viewport', label: '重置视图', icon: RotateCcw, shortcut: '⌘ 0' },
      ] : [
        { key: 'add-playlist', label: '添加播放列表', icon: ListVideo, hint: '顺序剪辑与最终审核节点' },
        { key: 'add-node', label: '添加节点', icon: Plus },
        { key: 'upload', label: '上传文件', icon: Upload },
        { key: 'divider', divider: true },
        { key: 'paste', label: '粘贴', icon: Clipboard, shortcut: '⌘ V', disabled: !canPaste },
        { key: 'divider-2', divider: true },
        { key: 'organize', label: '一键整理（从左到右）', icon: LayoutGrid },
        { key: 'reset-viewport', label: '重置视图', icon: RotateCcw, shortcut: '⌘ 0' },
      ]
  return (
    <CanvasMenuPortal point={state}>
      <div
        ref={menuRef}
        className="nori-canvas-context-menu"
        data-menu-scope={state.scope}
        role="menu"
        aria-label={state.scope === 'reference' ? '引用素材操作' : state.scope === 'node' ? '节点操作' : state.scope === 'group' ? '分组操作' : state.scope === 'edge' ? '连线操作' : '画布操作'}
        style={{ left: state.x, top: state.y }}
        onPointerDown={(event) => event.stopPropagation()}
      >
        {items.map((item) => {
          if ('divider' in item) return <i key={item.key} />
          const Icon = item.icon
          return <button type="button" role="menuitem" key={item.key} disabled={item.disabled} className={item.danger ? 'is-danger' : ''} onClick={() => onAction(item.key)}><Icon /><span>{item.label}{item.hint ? <small title={item.hint}>ⓘ</small> : null}</span>{item.shortcut ? <kbd>{item.shortcut}</kbd> : null}</button>
        })}
      </div>
    </CanvasMenuPortal>
  )
}

export function CanvasEmptyState({ readOnly, onAdd, onUpload }: { readOnly: boolean; onAdd: (type: CanvasNodeMenuType) => void; onUpload: () => void }) {
  return (
    <div className="nori-canvas-empty-state">
      <p>{readOnly ? '当前画布暂无内容 · 只读模式' : '选择一种方式开始创作'}</p>
      {readOnly ? null : <div>
          {CANVAS_ADD_NODE_ITEMS.slice(0, 3).map((item) => <button type="button" key={item.type} onClick={() => onAdd(item.type)}><Plus /><span>{iconFor(item.type)}</span></button>)}
          <button type="button" onClick={onUpload}><Upload /><span>上传文件</span></button>
        </div>}
    </div>
  )
}

export type CanvasNodeTypeMenuState = { x: number; y: number; flowPosition: { x: number; y: number } }

export function CanvasNodeTypeMenu({
  state,
  storyMode,
  onPick,
  onUpload,
  onDismiss,
}: {
  state: CanvasNodeTypeMenuState
  storyMode: boolean
  onPick: (type: CanvasNodeMenuType, interaction?: StoryInteractionKind) => void
  onUpload: () => void
  onDismiss: () => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const close = () => onDismiss()
    const dismissOutside = (event: PointerEvent) => {
      const menu = menuRef.current
      if (menu && !event.composedPath().includes(menu)) onDismiss()
    }
    window.addEventListener('wheel', close, { passive: true })
    document.addEventListener('pointerdown', dismissOutside, true)
    return () => {
      window.removeEventListener('wheel', close)
      document.removeEventListener('pointerdown', dismissOutside, true)
    }
  }, [onDismiss])

  const storyItems: StoryAddNodeItem[] = storyMode ? STORY_ADD_NODE_ITEMS : []
  const interactionItems: StoryAddNodeItem[] = storyMode ? STORY_INTERACTION_ADD_ITEMS : []

  return (
    <CanvasMenuPortal point={state}>
      <div
        ref={menuRef}
        className="nori-canvas-wire-menu nori-canvas-node-type-menu"
        role="menu"
        aria-label="添加节点"
        style={{ left: state.x, top: state.y }}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div>添加节点</div>
        {storyItems.length > 0 ? (
          <>
            <div className="nori-canvas-node-type-group">剧情节点</div>
            {storyItems.map((item) => (
              <button type="button" role="menuitem" key={storyAddItemKey(item)} onClick={() => onPick(item.type)}>
                <Plus /><span>{item.label}</span>
              </button>
            ))}
            {interactionItems.length > 0 ? <div className="nori-canvas-node-type-group">互动节点</div> : null}
            {interactionItems.map((item) => (
              <button type="button" role="menuitem" key={storyAddItemKey(item)} onClick={() => onPick(item.type, item.interaction)}>
                <Plus /><span>{item.label}</span>
              </button>
            ))}
            <i />
          </>
        ) : null}
        {CANVAS_ADD_NODE_ITEMS.map((item) => (
          <button type="button" role="menuitem" key={item.type} onClick={() => onPick(item.type)}>
            <Plus /><span>{item.label}</span>
          </button>
        ))}
        <button type="button" role="menuitem" disabled title="音频节点暂不支持新建，请通过下方“上传文件”添加"><Plus /><span>音频</span></button>
        <i />
        <button type="button" role="menuitem" onClick={onUpload}><Upload /><span>上传文件</span></button>
      </div>
    </CanvasMenuPortal>
  )
}
