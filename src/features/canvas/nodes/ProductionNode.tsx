'use client'

import { memo } from 'react'
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { MediaImage } from '@/components/media/MediaImage'
import { areCanvasNodePropsEqual } from '../drag-perf'
import type { CanvasNodeData } from '../types'
import { CanvasNodeVideo } from './CanvasNodeVideo'

function readNodeData(data: NodeProps['data']): CanvasNodeData {
  return (data || {}) as CanvasNodeData
}

function Badge({ children, tone = 'neutral' }: { children: React.ReactNode; tone?: 'neutral' | 'success' | 'warning' }) {
  return (
    <span className={`nori-canvas-production-node-badge is-${tone}`}>
      {children}
    </span>
  )
}

function ProductionNodeImpl(props: NodeProps) {
  const data = readNodeData(props.data)
  const isPanel = props.type === 'production_panel'
  const isVideo = props.type === 'production_video'
  const isStoryboard = props.type === 'production_storyboard'
  const hasVisual = Boolean(data.imageUrl || data.videoUrl)
  const kindClass = isVideo
    ? 'nori-canvas-production-node--video'
    : isPanel
      ? 'nori-canvas-production-node--panel'
      : isStoryboard
        ? 'nori-canvas-production-node--storyboard'
        : 'nori-canvas-production-node--episode'
  const fallbackTitle = isVideo ? '分镜视频' : isPanel ? '分镜画面' : isStoryboard ? '分镜组' : '剧集'
  const legacyStatusLabels: Record<string, string> = {
    Video: '视频',
    Panel: '分镜画面',
    Storyboard: '分镜组',
    Episode: '剧集',
  }
  const statusLabel = data.statusLabel
    ? legacyStatusLabels[data.statusLabel] || data.statusLabel
    : isVideo ? '视频' : isPanel ? '分镜画面' : isStoryboard ? '分镜组' : '剧集'

  return (
    <div
      className={`nori-canvas-production-node ${kindClass}${props.selected ? ' is-selected' : ''}`}
    >
      <Handle type="source" id="input" position={Position.Left} />

      {hasVisual ? (
        <div className="nori-canvas-production-node-media">
          {data.videoUrl ? (
            <CanvasNodeVideo src={data.videoUrl} fit="cover" />
          ) : (
            <MediaImage
              src={data.imageUrl || ''}
              alt=""
              draggable={false}
              width={640}
              height={360}
            />
          )}
        </div>
      ) : (
        <div className={`nori-canvas-production-node-empty${isPanel ? ' is-panel' : ''}`}>
          {isVideo ? '等待视频结果' : isPanel ? '等待分镜图' : '生产数据节点'}
        </div>
      )}

      <div className="nori-canvas-production-node-body">
        <div className="nori-canvas-production-node-head">
          <div className="nori-canvas-production-node-title">
            {data.title || fallbackTitle}
          </div>
          <Badge tone={data.hasVideo ? 'success' : data.hasImage ? 'warning' : 'neutral'}>
            {statusLabel}
          </Badge>
        </div>

        {data.subtitle ? (
          <div className="nori-canvas-production-node-subtitle">
            {data.subtitle}
          </div>
        ) : null}

        {data.description ? (
          <div className="nori-canvas-production-node-desc">
            {data.description}
          </div>
        ) : null}

        {data.prompt ? (
          <div className="nori-canvas-production-node-prompt">
            {data.prompt}
          </div>
        ) : null}

        {data.stats ? (
          <div className="nori-canvas-production-node-stats">
            {Object.entries(data.stats).map(([key, value]) => (
              <Badge key={key}>{key}: {value}</Badge>
            ))}
          </div>
        ) : null}
      </div>

      <Handle type="source" id="output" position={Position.Right} />
    </div>
  )
}

export const ProductionNode = memo(ProductionNodeImpl, areCanvasNodePropsEqual)
ProductionNode.displayName = 'ProductionNode'
