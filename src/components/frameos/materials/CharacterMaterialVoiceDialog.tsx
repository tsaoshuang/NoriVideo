'use client'
import { useEffect, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import { apiFetch } from '@/lib/api-fetch'
import { notifyCanvasRevisions } from '@/lib/canvas/revision-broadcast'
import { readCanvasSync } from './material-actions'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { toPlayableAudioUrl } from '@/lib/media/image-url'
import { validateCharacterAudioFile } from '@/lib/frameos/character-voice-reference'
import { ViewportDialogLayer } from '../ViewportDialogLayer'
import { MaterialPickerDialog } from './MaterialPickerDialog'
import type { FrameosMaterialItem } from './contracts'
import { FolderOpen, Upload, Play, Pause, X } from '@/components/ui/icons'
import Microphone from '@/components/ui/icons/ph/microphone'
import Waveform from '@/components/ui/icons/ph/waveform'
import './character-voice.css'

type Choice = { file: File } | { voice: FrameosMaterialItem } | 'clear' | null
export function CharacterMaterialVoiceDialog({
  canvasScope,
  material,
  onSaved,
  onClose,
}: {
  canvasScope?:{projectId:string;canvasId:string}
  material: {
    id: string
    name: string
    projectId: string
    voiceUrl?: string | null
    globalCharacter?: boolean
  }
  onSaved: (voice: FrameosMaterialItem | null) => void
  onClose: () => void
}) {
  const { data: session } = useSession()
  const [picker, setPicker] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [choice, choose] = useState<Choice>(null),
    [local, setLocal] = useState(''),
    [playing, setPlaying] = useState(false),
    [drag, setDrag] = useState(false)
  const busyRef = useRef(false),
    uploaded = useRef<FrameosMaterialItem | null>(null),
    input = useRef<HTMLInputElement>(null),
    player = useRef<HTMLAudioElement>(null)
  const file = choice && choice !== 'clear' && 'file' in choice ? choice.file : null
  const selected = choice && choice !== 'clear' && 'voice' in choice ? choice.voice : null
  const url = choice === 'clear' ? null : file ? local : selected ? selected.url : material.voiceUrl
  const label =
    choice === 'clear'
      ? '保存后解除音色绑定'
      : file?.name ||
        selected?.title ||
        (selected ? '已选音色' : material.voiceUrl ? '当前绑定音色' : '尚未绑定音色')
  useEffect(() => {
    if (!file) {
      setLocal('')
      return
    }
    const src = URL.createObjectURL(file)
    setLocal(src)
    return () => URL.revokeObjectURL(src)
  }, [file])
  useEffect(() => {
    const esc = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyRef.current && !picker) onClose()
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose, picker])
  function change(next: Choice) {
    player.current?.pause()
    setPlaying(false)
    uploaded.current = null
    choose(next)
    setError('')
  }
  function selectFile(f?: File) {
    if (!f || busyRef.current) return
    const invalid = validateCharacterAudioFile(f)
    if (invalid) {
      setError(invalid)
      return
    }
    change({ file: f })
  }
  async function save() {
    if (busyRef.current || !choice) return
    busyRef.current = true
    setBusy(true)
    setError('')
    player.current?.pause()
    try {
      let voice = selected
      if (file) {
        if (!uploaded.current) {
          const form = new FormData()
          form.set('file', file)
          form.set('title', `${material.name}音色`)
          form.set('projectId', material.projectId)
          form.set('assetCategory', 'character')
          const r = await apiFetch('/api/frameos/materials', { method: 'POST', body: form })
          if (!r.ok) throw new Error(await readApiErrorMessage(r, '上传音色失败'))
          const data = (await r.json()) as { material?: FrameosMaterialItem }
          if (!data.material?.id) throw new Error('未获取到上传的音频')
          uploaded.current = data.material
        }
        voice = uploaded.current
      }
      if (!voice && choice !== 'clear') throw new Error('请重新选择音色')
      const r = await apiFetch(
        material.globalCharacter
          ? `/api/frameos/character-voices/${material.id}`
          : `/api/frameos/materials/${material.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ voiceMaterialId: voice?.id || null }),
        },
      )
      if (!r.ok) throw new Error(await readApiErrorMessage(r, '绑定音色失败'))
      const data = (await r.json().catch(() => null)) as { canvasSync?: unknown } | null
      notifyCanvasRevisions(session?.user?.id || '', readCanvasSync(data?.canvasSync)?.canvases)
      onSaved(voice)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : '音色设置失败')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
  return (
    <>
      <ViewportDialogLayer>
        <div
          className="fos-overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !busyRef.current && !picker) onClose()
          }}
        >
          <section
            className="fos-dialog lm-voice-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={`设置角色音色 ${material.name}`}
          >
            <header>
              <Microphone />
              <h3>{material.name} · 设置音色</h3>
              <button type="button" disabled={busy} aria-label="关闭角色音色" onClick={onClose}>
                <X />
              </button>
            </header>
            <p>更换绑定会同步到引用此角色的所有分镜。单个镜头不需要音色时，选择「仅用形象」。</p>
            <div className="lv-track">
              <Waveform />
              <span title={label}>{label}</span>
              {url && (
                <>
                  <audio
                    key={url}
                    ref={player}
                    preload="none"
                    src={file ? url : toPlayableAudioUrl(url) || url}
                    onPlaying={() => setPlaying(true)}
                    onPause={() => setPlaying(false)}
                    onEnded={() => setPlaying(false)}
                  />
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={playing ? '暂停试听' : '试听音色'}
                    onClick={() => {
                      const audio = player.current
                      if (!audio) return
                      if (!audio.paused) audio.pause()
                      else
                        void audio.play().catch((e) => {
                          if (e.name !== 'AbortError') setError('无法试听，请检查音频格式或重新选择')
                        })
                    }}
                  >
                    {playing ? <Pause /> : <Play />}
                    {playing ? '暂停' : '试听'}
                  </button>
                </>
              )}
            </div>
            <button
              className="lv-source"
              type="button"
              disabled={busy}
              onClick={() => {
                player.current?.pause()
                setPicker(true)
              }}
            >
              <FolderOpen />
              从音色素材库选择
            </button>
            <input
              ref={input}
              hidden
              style={{ display: 'none' }}
              type="file"
              aria-label="选择本地音频文件"
              accept="audio/*,.mp3,.wav,.m4a,.ogg"
              disabled={busy}
              onChange={(e) => {
                selectFile(e.target.files?.[0])
                e.target.value = ''
              }}
            />
            <button
              className="lv-source lv-upload"
              type="button"
              disabled={busy}
              data-drag={drag}
              onClick={() => input.current?.click()}
              onDragOver={(e) => {
                e.preventDefault()
                e.stopPropagation()
                setDrag(true)
              }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => {
                e.preventDefault()
                e.stopPropagation()
                setDrag(false)
                selectFile(e.dataTransfer.files[0])
              }}
            >
              <Upload />
              {file ? '重新选择音频' : '导入本地音频'}
            </button>
            <small>支持 MP3、WAV、M4A、OGG，最大 50 MB，可拖入文件</small>
            {error && <p role="alert">{error}</p>}
            <footer>
              {choice ? (
                <button type="button" disabled={busy} onClick={() => change(null)}>
                  撤销选择
                </button>
              ) : (
                <button type="button" disabled={busy || !material.voiceUrl} onClick={() => change('clear')}>
                  解除绑定
                </button>
              )}
              <button
                type="button"
                className="lv-save"
                disabled={!choice || busy}
                onClick={() => void save()}
              >
                {busy
                  ? '保存中…'
                  : choice === 'clear'
                    ? '确认解除'
                    : uploaded.current && error
                      ? '重试绑定'
                      : '保存绑定'}
              </button>
            </footer>
          </section>
        </div>
      </ViewportDialogLayer>
      {picker && (
        <MaterialPickerDialog
          canvasId={canvasScope?.canvasId}
          projectId={canvasScope?.projectId || (
            material.projectId && !['personal', 'global', 'global-asset-hub'].includes(material.projectId)
              ? material.projectId
              : undefined
          )}
          type="audio"
          maxSelected={1}
          title="选择角色音色"
          onConfirm={(voices) => {
            setPicker(false)
            if (voices[0]) change({ voice: voices[0] })
          }}
          onClose={() => setPicker(false)}
        />
      )}
    </>
  )
}
