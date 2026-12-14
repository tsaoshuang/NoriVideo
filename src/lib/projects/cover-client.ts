import { apiFetch } from '@/lib/api-fetch'
import { toCanvasTextureUrl } from '@/lib/media/image-url'

export async function coverFile(src: string, crop?: { manual: boolean; x: number; y: number; zoom: number }) {
  const raw = src.startsWith('data:image/') ? src : toCanvasTextureUrl(src)
  if (!raw || (!raw.startsWith('data:image/') && new URL(raw, location.origin).origin !== location.origin))
    throw new Error('此图片无法直接读取，请下载后上传。')
  const response = await fetch(raw)
  if (!response.ok) throw new Error('无法读取图片，请确认访问权限。')
  const image = await createImageBitmap(await response.blob())
  try {
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 1600 / Math.max(image.width, image.height))
    canvas.width = crop?.manual ? 960 : Math.max(1, Math.round(image.width * scale))
    canvas.height = crop?.manual ? 540 : Math.max(1, Math.round(image.height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('当前浏览器无法处理封面。')
    if (crop?.manual) {
      const ratio = Math.max(960 / image.width, 540 / image.height) * crop.zoom
      const w = image.width * ratio,
        h = image.height * ratio
      ctx.drawImage(image, ((960 - w) * crop.x) / 100, ((540 - h) * crop.y) / 100, w, h)
    } else ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.91))
    if (!blob) throw new Error('封面处理失败。')
    return new File([blob], 'cover.jpg', { type: blob.type })
  } finally {
    image.close()
  }
}

export async function saveCoverFile(scope: 'work' | 'project', id: string, file?: File) {
  const endpoint =
    scope === 'work'
      ? `/api/cover-snapshots/work/${encodeURIComponent(id)}`
      : `/api/projects/${encodeURIComponent(id)}/cover`
  const body = new FormData()
  if (file) body.append('file', file)
  const response = await apiFetch(endpoint, file ? { method: 'POST', body } : { method: 'DELETE' })
  if (!response.ok)
    throw new Error(response.status === 403 ? '没有管理该封面的权限。' : '封面保存失败，请刷新后重试。')
  return (await response.json()).url as string | null
}
