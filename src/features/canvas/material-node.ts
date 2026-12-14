import type { FrameosMaterialItem } from '@/components/frameos/materials/contracts'
import { createFlowNode, type CanvasFlowNode } from './editor-types'

export function createMaterialFlowNode(material: FrameosMaterialItem, position: { x: number; y: number }): CanvasFlowNode | null {
  if (!material?.id || !material.url || !['image', 'video', 'audio', 'model3d'].includes(material.type)) return null
  const type = material.type
  const node = createFlowNode(type === 'model3d' ? 'model_3d' : type, position)
  const width = material.metadata?.width
  const height = material.metadata?.height
  if ((type === 'image' || type === 'video') && typeof width === 'number' && typeof height === 'number'
    && Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
    const scale = Math.min((node.width || 300) / width, (node.height || 200) / height)
    node.width = width * scale
    node.height = height * scale
  }
  node.position = {
    x: position.x - (node.width || 300) / 2,
    y: position.y - (node.height || 200) / 2,
  }
  node.data = {
    ...node.data,
    title: material.title || '作品资产',
    mediaType: type,
    origin: material.source === 'upload' ? 'upload' : 'project',
    contentUrl: material.url,
    imageUrl: type === 'image' ? material.url : null,
    videoUrl: type === 'video' ? material.url : null,
    audioUrl: type === 'audio' ? material.url : null,
    modelUrl: type === 'model3d' ? material.url : null,
    materialId: material.id,
    sourceMetadata: material.metadata || null,
    __server: { ...node.data.__server!, status: 'SUCCEEDED' },
  }
  return node
}

export function readCanvasUploadDimensions(file: File): Promise<{ width: number; height: number } | null> {
  if (!file.type.startsWith('image/') && !file.type.startsWith('video/')) return Promise.resolve(null)
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const media = file.type.startsWith('image/') ? new Image() : document.createElement('video')
    const finish = (width = 0, height = 0) => {
      window.clearTimeout(timeout)
      media.onerror = null
      if (media instanceof HTMLImageElement) media.onload = null
      else media.onloadedmetadata = null
      media.removeAttribute('src')
      URL.revokeObjectURL(url)
      resolve(width && height ? { width, height } : null)
    }
    const timeout = window.setTimeout(finish, 4000)
    media.onerror = () => finish()
    if (media instanceof HTMLImageElement) media.onload = () => finish(media.naturalWidth, media.naturalHeight)
    else {
      media.preload = 'metadata'
      media.onloadedmetadata = () => finish(media.videoWidth, media.videoHeight)
    }
    media.src = url
  })
}
