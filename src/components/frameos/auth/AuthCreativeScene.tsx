'use client'

import { useEffect, useRef, useState } from 'react'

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
  uniform float uAspect;
  uniform vec2 uPointer;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }

  float fbm(vec2 p) {
    float value = 0.0;
    float amplitude = 0.5;
    for (int i = 0; i < 4; i++) {
      value += amplitude * noise(p);
      p = mat2(1.6, 1.2, -1.2, 1.6) * p;
      amplitude *= 0.5;
    }
    return value;
  }

  void main() {
    vec2 p = vUv - 0.5;
    p.x *= uAspect;
    float t = uTime * 0.2;
    vec2 par = uPointer * 0.045;

    // Deep ink field with a slow bloom from the lower right.
    vec3 color = mix(vec3(0.020, 0.024, 0.062), vec3(0.050, 0.028, 0.112), smoothstep(1.0, 0.0, vUv.y + vUv.x * 0.18));

    // Volumetric nebula that drifts behind the whole stage.
    float cloud = fbm((p + par * 0.55) * 1.55 + vec2(t * 0.06, -t * 0.04));
    float warp = fbm((p + par * 0.3) * 2.3 + cloud * 1.25 - vec2(t * 0.05, t * 0.03));
    color += mix(vec3(0.020, 0.130, 0.320), vec3(0.210, 0.070, 0.330), cloud) * cloud * 0.9;

    // Two key lights: cold cyan on the left, violet on the right.
    float keyLight = exp(-3.0 * length(p - vec2(-0.46 * uAspect, 0.16) - par * 1.6 - vec2(sin(t * 0.7) * 0.06, cos(t * 0.6) * 0.04)));
    float rimLight = exp(-3.3 * length(p - vec2(0.42 * uAspect, -0.10) - par * 1.2 - vec2(cos(t * 0.8) * 0.07, sin(t * 0.9) * 0.05)));
    color += vec3(0.080, 0.420, 0.820) * keyLight * 0.80;
    color += vec3(0.400, 0.140, 0.720) * rimLight * 0.85;

    // Aurora ribbons across the stage.
    float wave = 0.16 * sin(p.x * 2.25 + t) + 0.06 * sin(p.x * 4.4 - t * 0.7);
    float ribbon = exp(-abs(p.y - wave - (cloud - 0.5) * 0.28) * 8.5);
    float filament = exp(-abs(p.y - wave - (warp - 0.5) * 0.16) * 58.0);
    vec3 ribbonColor = mix(vec3(0.05, 0.64, 0.92), vec3(0.62, 0.28, 0.95), smoothstep(-0.62, 0.62, p.x + par.x));
    color += ribbonColor * (ribbon * 0.20 + filament * 0.28);

    // The reel: a rotating aperture ring with ticks and one orbiting spark.
    vec2 ringCenter = vec2(0.10 * uAspect, -0.02) + par * 0.9;
    vec2 rp = p - ringCenter;
    float angle = atan(rp.y, rp.x);
    float radius = length(rp);
    float ringRadius = 0.30;
    float ring = abs(radius - ringRadius);
    color += vec3(0.34, 0.64, 1.0) * exp(-ring * 150.0) * (0.34 + 0.16 * sin(angle * 3.0 + uTime * 0.5));
    float tick = abs(fract(angle / 6.2831853 * 24.0 + uTime * 0.015) - 0.5);
    color += vec3(0.56, 0.78, 1.0) * smoothstep(0.09, 0.0, tick) * exp(-abs(radius - ringRadius - 0.036) * 240.0) * 0.5;
    float inner = abs(radius - ringRadius * 0.72);
    color += vec3(0.48, 0.34, 0.92) * exp(-inner * 190.0) * 0.22;
    float sparkAngle = uTime * 0.35;
    vec2 sparkPos = ringCenter + vec2(cos(sparkAngle), sin(sparkAngle)) * ringRadius;
    color += vec3(0.78, 0.92, 1.0) * exp(-length(p - sparkPos) * 64.0) * 0.95;

    // Star dust with slow twinkle.
    vec2 starGrid = (p + par * 0.4) * 42.0;
    vec2 starCell = floor(starGrid);
    vec2 starPoint = fract(starGrid) - 0.5;
    float starHash = hash(starCell);
    float star = (1.0 - smoothstep(0.0, 0.085, length(starPoint))) * step(0.972, starHash);
    color += vec3(0.76, 0.88, 1.0) * star * (0.38 + 0.34 * sin(uTime * 1.5 + starHash * 38.0));

    // Fine film grain + vignette to frame the stage.
    float grain = hash(vUv * vec2(1281.0, 721.0) + fract(uTime) * 11.0);
    color += (grain - 0.5) * 0.016;
    float vignette = 1.0 - smoothstep(0.34, 1.25, length(p * vec2(0.8, 1.16)));
    color *= 0.72 + vignette * 0.38;

    gl_FragColor = vec4(color, 1.0);
  }
`

export function AuthCreativeScene() {
  const hostRef = useRef<HTMLDivElement>(null)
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
        const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: false, powerPreference: 'low-power' })
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5))
        renderer.setClearColor(0x000000, 0)
        renderer.domElement.setAttribute('aria-hidden', 'true')
        host.appendChild(renderer.domElement)

        const scene = new THREE.Scene()
        const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
        const uniforms = {
          uTime: { value: 4 },
          uAspect: { value: 1 },
          uPointer: { value: new THREE.Vector2() },
        }
        const geometry = new THREE.PlaneGeometry(2, 2)
        const material = new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, depthTest: false, depthWrite: false })
        const mesh = new THREE.Mesh(geometry, material)
        scene.add(mesh)

        const pointer = new THREE.Vector2()
        let width = 0
        let height = 0
        let frame = 0
        let lastFrame = 0
        let visible = true
        const resize = () => {
          const bounds = host.getBoundingClientRect()
          width = Math.max(1, Math.round(bounds.width))
          height = Math.max(1, Math.round(bounds.height))
          uniforms.uAspect.value = width / height
          renderer.setSize(width, height, false)
          if (reducedMotion.matches) renderer.render(scene, camera)
        }
        const render = (now: number) => {
          frame = 0
          if (cancelled || reducedMotion.matches || document.hidden || !visible) return
          const interval = width < 600 ? 1000 / 30 : 1000 / 45
          if (now - lastFrame >= interval) {
            uniforms.uTime.value = now / 1000
            uniforms.uPointer.value.lerp(pointer, 0.045)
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
            Math.max(-1, Math.min(1, ((event.clientX - bounds.left) / bounds.width - 0.5) * 2)),
            Math.max(-1, Math.min(1, (0.5 - (event.clientY - bounds.top) / bounds.height) * 2)),
          )
        }
        const onMotionChange = () => {
          cancelAnimationFrame(frame)
          frame = 0
          if (reducedMotion.matches) renderer.render(scene, camera)
          else schedule()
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
        renderer.render(scene, camera)
        setState('ready')
        schedule()
        dispose = () => {
          cancelAnimationFrame(frame)
          observer.disconnect()
          resizeObserver.disconnect()
          window.removeEventListener('pointermove', onPointerMove)
          document.removeEventListener('visibilitychange', onVisibilityChange)
          reducedMotion.removeEventListener('change', onMotionChange)
          renderer.domElement.removeEventListener('webglcontextlost', onContextLost)
          renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored)
          geometry.dispose()
          material.dispose()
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
  }, [])

  return (
    <div className={`nori-auth-creative-scene is-${state}`} data-scene-state={state}>
      <div className="nori-auth-scene-fallback" aria-hidden="true" />
      <div ref={hostRef} className="nori-auth-scene-renderer" aria-hidden="true" />
    </div>
  )
}
