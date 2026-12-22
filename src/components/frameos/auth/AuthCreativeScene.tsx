'use client'

import { useEffect, useRef, useState } from 'react'
import { useLocale } from 'next-intl'

/*
 * 「开场 · Opening Leader」 — a 35mm film leader rendered in a fragment shader.
 * 3 → 2 → 1 with a brand-colour clock wipe, a cut, then the title card.
 * Everything (grain, flicker, gate weave, dust, scratch) is procedural: no
 * image assets and no CSS gradients are involved.
 */

const vertexShader = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position, 1.0);
  }
`

const fragmentShader = `
  precision highp float;
  varying vec2 vUv;

  uniform float uTime;
  uniform vec2 uSize;
  uniform vec2 uPointer;
  uniform vec3 uInk;
  uniform vec3 uBg;
  uniform vec3 uAccent;
  uniform float uMode;       // 0 = countdown leader, 1 = title card, 2 = black
  uniform float uBeat;       // 0..1 progress inside the current beat / title card
  uniform sampler2D uText;
  uniform float uTextAspect; // width / height of the text texture
  uniform float uTextSize;   // text box height, as a fraction of the frame height

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  float hash1(float n) {
    return fract(sin(n * 127.1 + 17.3) * 43758.5453);
  }

  float textMask(vec2 c, float boxHeight) {
    vec2 q = c / vec2(boxHeight * uTextAspect, boxHeight) + 0.5;
    float inside = step(0.0, q.x) * step(q.x, 1.0) * step(0.0, q.y) * step(q.y, 1.0);
    return texture2D(uText, clamp(q, 0.0, 1.0)).a * inside;
  }

  void main() {
    float frame = floor(uTime * 24.0);

    // Gate weave: a sub-pixel jitter that steps at 24 fps.
    vec2 weave = vec2(sin(frame * 1.71) + sin(frame * 0.43), cos(frame * 1.37) + sin(frame * 2.13)) * 0.5;
    vec2 uv = vUv + weave / uSize;

    float aspect = uSize.x / uSize.y;
    vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
    vec2 par = uPointer * vec2(0.012, 0.009);

    vec3 col = uBg;

    if (uMode < 0.5) {
      vec2 c = p - vec2(0.0, 0.055) - par;
      float r = length(c);
      float R = 0.305;

      // Crosshair through the whole frame.
      float cross = max(smoothstep(1.3, 0.0, abs(c.x) * uSize.y), smoothstep(1.3, 0.0, abs(c.y) * uSize.y));
      col = mix(col, uInk, cross * 0.14);

      // Main ring + hairline inner ring.
      col = mix(col, uInk, smoothstep(1.3, 0.2, abs(r - R) * uSize.y) * 0.82);
      col = mix(col, uInk, smoothstep(1.0, 0.0, abs(r - R * 0.955) * uSize.y) * 0.24);

      // Clock wipe: the brand-coloured sector that sweeps once per beat.
      float ang = atan(c.x, c.y);
      if (ang < 0.0) ang += 6.28318530718;
      float lead = uBeat * 6.28318530718;
      float inside = step(r, R);
      col = mix(col, uAccent, inside * step(ang, lead) * 0.26);
      vec2 dir = vec2(sin(lead), cos(lead));
      float across = abs(c.x * dir.y - c.y * dir.x) * uSize.y;
      float hand = smoothstep(1.6, 0.2, across) * step(0.0, dot(c, dir)) * inside;
      col = mix(col, uAccent, hand);
      col = mix(col, uAccent, smoothstep(5.0, 3.5, r * uSize.y));

      // Big serif numeral.
      float box = uTextSize * (1.0 + 0.035 * exp(-uBeat * 9.0));
      col = mix(col, uInk, textMask(c, box));

      // Cue mark, top-right corner of the gate: blinks in the last third of the beat.
      vec2 cuePos = vec2(aspect * 0.5 - 0.075, 0.5 - 0.075);
      float cue = smoothstep(4.6, 3.4, length(p - cuePos) * uSize.y);
      float blink = step(0.66, uBeat) * step(fract(uBeat * 9.0), 0.5);
      col = mix(col, uInk, cue * blink * 0.7);
    } else if (uMode < 1.5) {
      // Title card: a slow push-in from the cut.
      vec2 c = p - vec2(0.0, 0.04) - par * 0.5;
      float push = 1.0 + 0.05 * pow(1.0 - clamp(uBeat, 0.0, 1.0), 3.0);
      col = mix(col, uInk, textMask(c, uTextSize / push));
    }

    // Projector flicker.
    col *= 0.955 + 0.045 * hash1(frame);

    // Film grain.
    float g = hash(gl_FragCoord.xy + vec2(frame * 11.0, frame * 7.0));
    col += (g - 0.5) * 0.055;

    // Emulsion dust.
    vec2 cellUv = vUv * vec2(aspect, 1.0) * 13.0;
    vec2 cell = floor(cellUv);
    float dust = hash(cell + floor(uTime * 6.0) * 0.371);
    float speck = step(0.9955, dust) * smoothstep(0.075, 0.0, length(fract(cellUv) - 0.5));
    col = mix(col, uInk, speck * 0.45);

    // Occasional hairline scratch.
    float seg = floor(uTime * 1.3);
    float scratchOn = step(0.62, hash1(seg + 4.7));
    float sx = 0.1 + 0.8 * hash1(seg + 9.1);
    float scratch = smoothstep(1.1, 0.0, abs(uv.x - sx) * uSize.x) * scratchOn * (0.35 + 0.65 * hash1(frame + 2.0));
    col = mix(col, uInk, scratch * 0.16);

    // Vignette.
    vec2 vq = (vUv - 0.5) * vec2(1.05, 1.15);
    col *= 1.0 - 0.55 * smoothstep(0.38, 0.82, length(vq));

    gl_FragColor = vec4(col, 1.0);
  }
`

const LOOP = 7.2
const COUNT_END = 3.0
const TITLE_START = 3.12
const TITLE_END = 6.6
const STATIC_TIME = 0.55

type ScenePhase = { mode: number; beat: number; glyph: number }

function phaseAt(time: number): ScenePhase {
  const t = ((time % LOOP) + LOOP) % LOOP
  if (t < COUNT_END) {
    const glyph = Math.min(2, Math.floor(t))
    return { mode: 0, beat: t - glyph, glyph }
  }
  if (t < TITLE_START) return { mode: 2, beat: 0, glyph: 0 }
  if (t < TITLE_END) return { mode: 1, beat: (t - TITLE_START) / (TITLE_END - TITLE_START), glyph: 0 }
  return { mode: 2, beat: 0, glyph: 0 }
}

const SERIF_STACK = '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", ui-serif, Georgia, serif'
const MONO_STACK = '"Geist Mono", "SF Mono", ui-monospace, Menlo, monospace'

/** Parse the computed accent colour (`rgb(r, g, b)` / `color(srgb r g b)`) into 0..1 floats. */
function parseAccent(raw: string, fallback: [number, number, number]): [number, number, number] {
  const rgb = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(raw)
  if (rgb) return [Number(rgb[1]) / 255, Number(rgb[2]) / 255, Number(rgb[3]) / 255]
  const srgb = /color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(raw)
  if (srgb) return [Number(srgb[1]), Number(srgb[2]), Number(srgb[3])]
  const hex = /^\s*#([0-9a-f]{6})\s*$/i.exec(raw)
  if (hex) {
    const value = parseInt(hex[1], 16)
    return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255]
  }
  return fallback
}

export function AuthCreativeScene() {
  const hostRef = useRef<HTMLDivElement>(null)
  const english = useLocale() === 'en'
  const [state, setState] = useState<'loading' | 'ready' | 'fallback'>('loading')

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let cancelled = false
    let dispose = () => {}

    const initialize = async () => {
      try {
        const THREE = await import('three')
        if (cancelled) return
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
        const renderer = new THREE.WebGLRenderer({ alpha: false, antialias: false, powerPreference: 'low-power' })
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75))
        renderer.setClearColor(0x0b0a09, 1)
        renderer.domElement.setAttribute('aria-hidden', 'true')
        host.appendChild(renderer.domElement)

        // Text is drawn to offscreen canvases once and sampled in the shader.
        const textures: Array<{ dispose: () => void }> = []
        const makeTexture = (width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) => {
          const canvas = document.createElement('canvas')
          canvas.width = width
          canvas.height = height
          const ctx = canvas.getContext('2d')
          if (!ctx) return null
          ctx.fillStyle = '#ffffff'
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          draw(ctx)
          const texture = new THREE.CanvasTexture(canvas)
          texture.minFilter = THREE.LinearFilter
          texture.magFilter = THREE.LinearFilter
          texture.generateMipmaps = false
          texture.wrapS = THREE.ClampToEdgeWrapping
          texture.wrapT = THREE.ClampToEdgeWrapping
          texture.needsUpdate = true
          textures.push(texture)
          return texture
        }
        const digits = (['3', '2', '1'] as const).map((glyph) => makeTexture(512, 512, (ctx) => {
          ctx.font = `600 400px ${SERIF_STACK}`
          ctx.fillText(glyph, 256, 276)
        })).filter((texture): texture is NonNullable<typeof texture> => texture !== null)
        const title = makeTexture(1024, 512, (ctx) => {
          if (english) {
            ctx.font = `600 190px ${SERIF_STACK}`
            ctx.fillText('ACTION', 512, 232)
            ctx.globalAlpha = 0.78
            ctx.font = `500 26px ${MONO_STACK}`
            ctx.fillText('A  L A N M I A O T V  P I C T U R E', 512, 428)
          } else {
            ctx.font = `600 240px ${SERIF_STACK}`
            ctx.fillText('开拍', 512, 226)
            ctx.globalAlpha = 0.78
            ctx.font = `500 26px ${MONO_STACK}`
            ctx.fillText('L A N M I A O T V  出 品', 512, 428)
          }
        })
        if (digits.length < 3 || !title) throw new Error('scene textures unavailable')

        const scene = new THREE.Scene()
        const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
        const uniforms = {
          uTime: { value: 0 },
          uSize: { value: new THREE.Vector2(1, 1) },
          uPointer: { value: new THREE.Vector2() },
          uInk: { value: new THREE.Vector3(0.95, 0.92, 0.87) },
          uBg: { value: new THREE.Vector3(0.043, 0.039, 0.035) },
          uAccent: { value: new THREE.Vector3(0.914, 0.345, 0.024) },
          uMode: { value: 2 },
          uBeat: { value: 0 },
          uText: { value: digits[0] },
          uTextAspect: { value: 1 },
          uTextSize: { value: 0.66 },
        }
        const geometry = new THREE.PlaneGeometry(2, 2)
        const material = new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, depthTest: false, depthWrite: false })
        const mesh = new THREE.Mesh(geometry, material)
        scene.add(mesh)

        const readAccent = () => {
          const raw = getComputedStyle(host).getPropertyValue('--fos-brand-solid') || getComputedStyle(host).getPropertyValue('--nori-primary')
          return parseAccent(raw, [0.914, 0.345, 0.024])
        }
        const syncAccent = () => {
          const [r, g, b] = readAccent()
          uniforms.uAccent.value.set(r, g, b)
        }
        syncAccent()

        const applyPhase = (time: number) => {
          const phase = phaseAt(time)
          uniforms.uMode.value = phase.mode
          uniforms.uBeat.value = phase.beat
          if (phase.mode === 0) {
            uniforms.uText.value = digits[phase.glyph]
            uniforms.uTextAspect.value = 1
            uniforms.uTextSize.value = 0.66
          } else {
            uniforms.uText.value = title
            uniforms.uTextAspect.value = 2
            uniforms.uTextSize.value = 0.5
          }
        }

        const pointer = new THREE.Vector2()
        let width = 0
        let height = 0
        let frame = 0
        let lastFrame = 0
        let visible = true
        const started = performance.now()
        const resize = () => {
          const bounds = host.getBoundingClientRect()
          width = Math.max(1, Math.round(bounds.width))
          height = Math.max(1, Math.round(bounds.height))
          uniforms.uSize.value.set(width, height)
          renderer.setSize(width, height, false)
          if (reducedMotion.matches) {
            applyPhase(STATIC_TIME)
            renderer.render(scene, camera)
          }
        }
        const render = (now: number) => {
          frame = 0
          if (cancelled || reducedMotion.matches || document.hidden || !visible) return
          const interval = width < 600 ? 1000 / 30 : 1000 / 45
          if (now - lastFrame >= interval) {
            const time = (now - started) / 1000
            uniforms.uTime.value = time
            uniforms.uPointer.value.lerp(pointer, 0.045)
            applyPhase(time)
            renderer.render(scene, camera)
            lastFrame = now
          }
          frame = requestAnimationFrame(render)
        }
        const schedule = () => {
          if (!frame && !cancelled && !reducedMotion.matches && !document.hidden && visible) frame = requestAnimationFrame(render)
        }
        const onPointerMove = (event: PointerEvent) => {
          const bounds = host.getBoundingClientRect()
          pointer.set(
            Math.max(-1, Math.min(1, ((event.clientX - bounds.left) / Math.max(1, bounds.width) - 0.5) * 2)),
            Math.max(-1, Math.min(1, (0.5 - (event.clientY - bounds.top) / Math.max(1, bounds.height)) * 2)),
          )
        }
        const onMotionChange = () => {
          cancelAnimationFrame(frame)
          frame = 0
          if (reducedMotion.matches) {
            applyPhase(STATIC_TIME)
            renderer.render(scene, camera)
          } else schedule()
        }
        const onVisibilityChange = () => {
          if (document.hidden) {
            cancelAnimationFrame(frame)
            frame = 0
          } else schedule()
        }
        const onContextLost = (event: Event) => {
          event.preventDefault()
          cancelAnimationFrame(frame)
          frame = 0
          setState('fallback')
        }
        const onContextRestored = () => {
          setState('ready')
          schedule()
        }
        const onThemeChange = () => {
          syncAccent()
          if (reducedMotion.matches) {
            applyPhase(STATIC_TIME)
            renderer.render(scene, camera)
          }
        }
        const themeObserver = new MutationObserver(onThemeChange)
        themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-nori-theme', 'data-nori-theme-pref'] })
        const observer = new IntersectionObserver(([entry]) => {
          visible = entry.isIntersecting
          if (visible) schedule()
          else {
            cancelAnimationFrame(frame)
            frame = 0
          }
        })
        observer.observe(host)
        const resizeObserver = new ResizeObserver(resize)
        resizeObserver.observe(host)
        window.addEventListener('pointermove', onPointerMove, { passive: true })
        document.addEventListener('visibilitychange', onVisibilityChange)
        reducedMotion.addEventListener('change', onMotionChange)
        renderer.domElement.addEventListener('webglcontextlost', onContextLost)
        renderer.domElement.addEventListener('webglcontextrestored', onContextRestored)
        resize()
        applyPhase(0)
        renderer.render(scene, camera)
        setState('ready')
        schedule()
        dispose = () => {
          cancelAnimationFrame(frame)
          themeObserver.disconnect()
          observer.disconnect()
          resizeObserver.disconnect()
          window.removeEventListener('pointermove', onPointerMove)
          document.removeEventListener('visibilitychange', onVisibilityChange)
          reducedMotion.removeEventListener('change', onMotionChange)
          renderer.domElement.removeEventListener('webglcontextlost', onContextLost)
          renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored)
          geometry.dispose()
          material.dispose()
          textures.forEach((texture) => texture.dispose())
          renderer.dispose()
          renderer.domElement.remove()
        }
      } catch {
        if (!cancelled) setState('fallback')
      }
    }

    void initialize()
    return () => {
      cancelled = true
      dispose()
    }
  }, [english])

  return (
    <div className={`nori-auth-creative-scene is-${state}`} data-scene-state={state}>
      <div className="nori-auth-scene-fallback" aria-hidden="true" />
      <div ref={hostRef} className="nori-auth-scene-renderer" aria-hidden="true" />
    </div>
  )
}
