import { useRef, useState, useEffect } from 'react'
import { Picture, defaultCrop, type CoverInfo } from './ProjectCovers'
import type { WorkSummary } from './types'

export function ProjectCoverEditor({
  work,
  initial,
  save,
  close,
}: {
  work: WorkSummary
  initial?: CoverInfo
  save: (value?: CoverInfo) => void
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const picks = work.projects.filter((p) => p.coverImageUrl)
  const [info, setInfo] = useState<CoverInfo>(initial || { ...defaultCrop, projectId: picks[0]?.id })
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const drag = useRef<{ x: number; y: number; top: number; left: number } | null>(null)
  const src = info.upload || picks.find((p) => p.id === info.projectId)?.coverImageUrl
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  async function upload(file: File) {
    setLoading(true)
    setError('')
    try {
      if (file.size > 20 * 1024 * 1024 || !/^image\/(jpeg|png|webp|avif)$/.test(file.type)) throw Error()
      const bitmap = await createImageBitmap(file)
      try {
        const canvas = document.createElement('canvas')
        const factor = Math.min(1, 960 / Math.max(bitmap.width, bitmap.height))
        canvas.width = Math.max(1, Math.round(bitmap.width * factor))
        canvas.height = Math.max(1, Math.round(bitmap.height * factor))
        const context = canvas.getContext('2d')
        if (!context) throw Error()
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
        setInfo({ ...defaultCrop, upload: canvas.toDataURL('image/webp', 0.83) })
      } finally {
        bitmap.close()
      }
    } catch {
      setError('请选择可读取、20 MB 以内的 JPG、PNG、WebP 或 AVIF 图片。')
    } finally {
      setLoading(false)
    }
  }
  return (
    <dialog
      ref={dialog}
      className="cv-edit"
      aria-label="设置项目封面"
      onCancel={close}
      onClick={(e) => {
        if (e.target === dialog.current) close()
      }}
    >
      <div>
        <header>
          项目封面 · {work.name}
          <button onClick={close} aria-label="关闭">
            ×
          </button>
        </header>
        <div
          className="cv-preview"
          style={{ touchAction: info.manual ? 'none' : 'auto' }}
          onPointerDown={(e) => {
            if (!info.manual) return
            e.currentTarget.setPointerCapture(e.pointerId)
            drag.current = { x: e.clientX, y: e.clientY, top: info.y, left: info.x }
          }}
          onLostPointerCapture={() => (drag.current = null)}
          onPointerMove={(e) => {
            if (!drag.current) return
            const d = drag.current
            setInfo({
              ...info,
              y: Math.min(100, Math.max(0, d.top + (d.y - e.clientY) * 0.25)),
              x: Math.min(100, Math.max(0, d.left + (d.x - e.clientX) * 0.3)),
            })
          }}
        >
          <Picture src={src} name={work.name} adjust={info} />
        </div>
        {src && (
          <div className="cv-adjust">
            <label>
              <input
                type="checkbox"
                checked={info.manual}
                onChange={(e) => setInfo({ ...info, manual: e.target.checked })}
              />
              手动裁切
            </label>
            {info.manual && (
              <>
                <input
                  aria-label="缩放"
                  type="range"
                  min="1"
                  max="2.5"
                  step="0.05"
                  value={info.zoom}
                  onChange={(e) => setInfo({ ...info, zoom: Number(e.target.value) })}
                />
                <small>拖动调整位置</small>
              </>
            )}
          </div>
        )}
        <div className="cv-picker">
          <label>
            ＋ 上传
            <input
              type="file"
              disabled={loading}
              hidden
              accept="image/png,image/jpeg,image/webp,image/avif"
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) void upload(file)
                e.target.value = ''
              }}
            />
          </label>
          {picks.map((p) => (
            <button
              key={p.id}
              title={p.name}
              aria-label={p.name}
              aria-pressed={p.id === info.projectId}
              disabled={loading}
              onClick={() => setInfo({ ...defaultCrop, projectId: p.id })}
            >
              <img loading="lazy" src={p.coverImageUrl!} alt="" />
            </button>
          ))}
        </div>
        <small>{work.canManage && work.sharedCoversEnabled ? '保存后同步至其他设备，所有项目成员可见。' : '封面偏好仅保存在当前浏览器，不影响其他成员。'}</small>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button onClick={() => save()}>恢复默认</button>
          <button onClick={close}>取消</button>
          <button disabled={!src || loading} onClick={() => save(info)}>
            保存封面
          </button>
        </footer>
      </div>
    </dialog>
  )
}
