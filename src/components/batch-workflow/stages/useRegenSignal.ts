import { useEffect, useRef } from 'react'

export function useRegenSignal(signal: number | undefined, onSignal: () => void) {
  const last = useRef(signal ?? 0)
  const callback = useRef(onSignal)
  callback.current = onSignal
  useEffect(() => {
    const next = signal ?? 0
    if (next === last.current) return
    last.current = next
    callback.current()
  }, [signal])
}

export function scrollParamsBarIntoView() {
  window.setTimeout(() => {
    document.querySelector('.wf-stage-params-bar')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, 60)
}
