'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

const FILM_SRC = '/auth/lanmiao-showcase.mp4'
const FILM_POSTER = '/auth/lanmiao-showcase-poster.webp'

type FilmState = 'idle' | 'playing' | 'paused' | 'fallback'

/**
 * 「正在放映」 — pure muted looping showcase film embed on the screening panel.
 * No player chrome (no play button, timeline, timecode, or reel badge).
 * The poster stays up until the first frame plays, while `prefers-reduced-motion`
 * requests stillness, or if the video fails to load. Playback pauses when offscreen
 * or when the tab is hidden.
 */
export function AuthShowcaseFilm({ english }: { english?: boolean }) {
  void english
  const filmRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const [state, setState] = useState<FilmState>('idle')

  useEffect(() => {
    const video = videoRef.current
    const film = filmRef.current
    if (!video || !film) return
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let onScreen = true

    const play = () => {
      if (reducedMotion.matches || !onScreen || document.hidden) return
      video.muted = true
      const attempt = video.play()
      if (attempt && typeof attempt.catch === 'function') attempt.catch(() => {})
    }

    const onReducedMotionChange = () => {
      if (reducedMotion.matches) video.pause()
      else play()
    }
    const onVisibilityChange = () => {
      if (document.hidden) video.pause()
      else play()
    }
    const observer = new IntersectionObserver((entries) => {
      onScreen = entries[0]?.isIntersecting ?? true
      if (onScreen) play()
      else video.pause()
    }, { threshold: 0.25 })

    observer.observe(film)
    document.addEventListener('visibilitychange', onVisibilityChange)
    reducedMotion.addEventListener('change', onReducedMotionChange)
    play()
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      reducedMotion.removeEventListener('change', onReducedMotionChange)
    }
  }, [])

  const fail = useCallback(() => {
    setState('fallback')
  }, [])

  return (
    <div ref={filmRef} className="nori-auth-film" data-film-state={state}>
      <video
        ref={videoRef}
        className="nori-auth-film-video"
        muted
        loop
        playsInline
        autoPlay
        preload="auto"
        poster={FILM_POSTER}
        aria-hidden="true"
        tabIndex={-1}
        disablePictureInPicture
        onPlay={() => setState('playing')}
        onPause={() => setState((previous) => (previous === 'fallback' ? previous : 'paused'))}
        onError={fail}
      >
        <source src={FILM_SRC} type="video/mp4" onError={fail} />
      </video>
    </div>
  )
}
