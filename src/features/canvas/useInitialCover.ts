import { useEffect, useRef, type RefObject } from 'react'
import { apiFetch } from '@/lib/api-fetch'
import { toPlayableVideoUrl } from '@/lib/media/image-url'
import type { CanvasFlowNode } from './editor-types'

export function usableFrame(pixels: Uint8ClampedArray) {
  let sum = 0,
    sq = 0
  for (let i = 0; i < pixels.length; i += 4) {
    const v = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2]
    sum += v
    sq += v * v
  }
  const n = pixels.length / 4,
    avg = sum / n
  return avg >= 12 && avg <= 244 && sq / n - avg * avg >= 36
}
function waitFor(video: HTMLVideoElement, event: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer)
      video.removeEventListener(event, ok)
      video.removeEventListener('error', fail)
      signal.removeEventListener('abort', fail)
    }
    const ok = () => {
        finish()
        resolve()
      },
      fail = () => {
        finish()
        reject(Error('Frame unavailable'))
      }
    const timer = setTimeout(fail, 10000)
    video.addEventListener(event, ok)
    video.addEventListener('error', fail)
    signal.addEventListener('abort', fail, { once: true })
    if (signal.aborted) fail()
  })
}
export async function captureInitialFrame(raw: string, signal: AbortSignal) {
  const url = toPlayableVideoUrl(raw, { sameOrigin: true })
  if (!url || new URL(url, location.origin).origin !== location.origin) return null
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'metadata'
  try {
    const ready = waitFor(video, 'loadeddata', signal)
    video.preload = 'auto'
    video.src = url
    await ready
    if (!Number.isFinite(video.duration) || video.duration <= 0) return null
    const canvas = document.createElement('canvas'),
      ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return null
    const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight))
    for (const t of [0, video.duration * 0.3, video.duration * 0.5]) {
      if (signal.aborted) return null
      if (t > 0) {
        const seek = waitFor(video, 'seeked', signal)
        video.currentTime = t
        await seek
      }
      canvas.width = 96
      canvas.height = 54
      ctx.drawImage(video, 0, 0, 96, 54)
      if (!usableFrame(ctx.getImageData(0, 0, 96, 54).data)) continue
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
      return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
    }
    return null
  } finally {
    video.removeAttribute('src')
    video.load()
  }
}
export async function visibleCandidates(nodes: CanvasFlowNode[], signal: AbortSignal) {
  const choices: { id: string; material: string; url: string }[] = []
  for (let i = 0; i < nodes.length; i++) {
    if (signal.aborted) return []
    if (nodes.length >= 100 && i && i % 32 === 0) await new Promise((resolve) => setTimeout(resolve, 0))
    const node = nodes[i],
      data = node.data,
      type = data.mediaType || node.type
    if (
      node.hidden ||
      data.hidden ||
      data.protectionType === 'hidden' ||
      !data.materialId ||
      !['image', 'video'].includes(type || '')
    )
      continue
    const url = (type === 'video' ? data.videoUrl : data.imageUrl) || data.contentUrl
    if (url && !/^(blob:|data:)/i.test(url)) choices.push({ id: node.id, material: data.materialId, url })
  }
  return choices
}

type Params = {
  projectId: string
  canvasId: string
  workId?: string | null
  actorId?: string
  workspace?: string
  enabled: boolean
  nodes: RefObject<CanvasFlowNode[]>
  revision: RefObject<number>
  saveState: string
}
export function useInitialCover({
  projectId,
  canvasId,
  workId,
  actorId,
  workspace,
  enabled,
  nodes,
  revision,
  saveState,
}: Params) {
  const completed = useRef(''),
    attempt = useRef('')
  const ready = enabled && (saveState === 'idle' || saveState === 'saved')
  useEffect(() => {
    if (!ready || !actorId || !workspace || !workId) return
    const scope = JSON.stringify([actorId, workspace, workId, projectId, canvasId])
    if (completed.current === scope) return
    const controller = new AbortController(),
      { signal } = controller
    async function run() {
      const rev = revision.current,
        items = await visibleCandidates(nodes.current, signal)
      const key = JSON.stringify([scope, items.map((i) => [i.id, i.material])])
      if (!items.length || signal.aborted || attempt.current === key) return
      const form = new FormData()
      for (const [k, v] of Object.entries({ canvasId, workId, workspace, actorId, revision: rev }))
        form.set(k, String(v))
      const send = async () => {
        if (signal.aborted || rev !== revision.current) return null
        const res = await apiFetch(`/api/cover-snapshots/project/${encodeURIComponent(projectId)}?initial=1`, {
          method: 'POST',
          body: form,
          signal,
        })
        if ([403, 404, 409].includes(res.status)) return { done: true }
        return res.ok ? await res.json() : null
      }
      // Bound per-save requests. The worker handles older or off-screen material.
      for (let offset = 0; offset < Math.min(items.length, 96); offset += 32) {
        form.delete('nodeId')
        for (const item of items.slice(offset, offset + 32)) form.append('nodeId', item.id)
        let result = await send()
        if (!result || signal.aborted) return
        if (result.nodeId) {
          const choice = items.find((item) => item.id === result.nodeId && item.material === result.materialId)
          if (!choice) return
          // A failed local decode is handed off to the worker, not retried on every pan/save.
          const blob = await captureInitialFrame(choice.url, signal).catch(() => null)
          if (!blob) {
            if (!signal.aborted) attempt.current = key
            return
          }
          if (
            signal.aborted ||
            !nodes.current.some(
              (n) =>
                n.id === choice.id &&
                !n.hidden &&
                !n.data.hidden &&
                n.data.protectionType !== 'hidden' &&
                n.data.materialId === choice.material &&
                (n.data.videoUrl || n.data.contentUrl) === choice.url,
            )
          )
            return
          form.set('nodeId', choice.id)
          form.set('materialId', choice.material)
          form.set('file', blob, 'frame.jpg')
          result = await send()
          if (!result?.done) return
        }
        if (result.done && !signal.aborted) {
          completed.current = scope
          return
        }
      }
      if (!signal.aborted) attempt.current = key
    }
    const timer = setTimeout(() => {
      void run().catch(() => {
        /* Optional thumbnail generation never blocks saving. */
      })
    }, 850)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [projectId, canvasId, workId, actorId, workspace, ready, nodes, revision])
}
