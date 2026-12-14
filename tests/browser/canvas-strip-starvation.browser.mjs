// Verifies that 29 offscreen succeeded media nodes cannot starve an on-screen
// video node's reference thumbnail strip (`previewLoader` + `loading="eager"` + `thumbnail=480`).
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'

const DEFAULT_BROWSER_TOOLS_DIR = '/Users/headmasterx/.gemini/antigravity-cli/brain/c481a00f-d66b-45e5-84e5-4262e78ab9ae/scratch/browser-tools'
const DEFAULT_SCREENSHOT_PATH = path.join(
  os.homedir(),
  '.gemini/antigravity-cli/brain/3c4e1fbe-69f8-4192-b964-4262e78ab9ae/canvas-strip-starvation.png',
)

function resolveToolPackage(name) {
  const candidates = [
    process.env.NORI_BROWSER_TOOLS_DIR,
    DEFAULT_BROWSER_TOOLS_DIR,
    process.cwd(),
  ].filter(Boolean)
  for (const dir of candidates) {
    const pkgPath = path.resolve(dir, 'package.json')
    if (!existsSync(pkgPath)) continue
    try {
      return createRequire(pkgPath)(name)
    } catch {}
  }
  return createRequire(import.meta.url)(name)
}

const { chromium } = resolveToolPackage('playwright-core')
resolveToolPackage('esbuild')

const executablePath =
  process.env.NORI_BROWSER_EXECUTABLE_PATH
  || process.env.NORI_CHROME_EXECUTABLE
  || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

const screenshotPath = process.env.NORI_SCREENSHOT_PATH || DEFAULT_SCREENSHOT_PATH

const demo = spawn(process.execPath, ['--import', 'tsx', 'tests/browser/canvas-demo.mjs'], {
  env: { ...process.env, NORI_DEMO_PORT: '0' },
  stdio: ['ignore', 'pipe', 'inherit'],
})
const lines = createInterface({ input: demo.stdout })

let browser
try {
  const base = await new Promise((resolve, reject) => {
    lines.on('line', (line) => {
      const match = /^Canvas demo ready: (http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
      if (match) resolve(match[1])
    })
    demo.once('error', reject)
    demo.once('exit', (code) => reject(new Error(`Canvas demo exited: ${code}`)))
  })

  const graphPath = '/api/projects/project-1/canvas/canvas-1'
  const initialGraph = await (await fetch(new URL(graphPath, base))).json()

  browser = await chromium.launch({ headless: true, executablePath })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))

  const storageRequests = []
  await page.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === base) return route.fallback()
    return route.abort()
  })

  await page.route('**/api/storage/sign*', async (route) => {
    const reqUrl = new URL(route.request().url())
    const key = reqUrl.searchParams.get('key') || ''
    storageRequests.push({
      key,
      thumbnail: reqUrl.searchParams.get('thumbnail'),
      poster: reqUrl.searchParams.get('poster'),
      expires: reqUrl.searchParams.get('expires'),
    })
    const label = path.basename(key, path.extname(key)).replace(/[^a-zA-Z0-9_-]/g, '') || 'img'
    const palette = key.includes('ref-')
      ? ['#3b82f6', '#8b5cf6', '#10b981', '#f59e0b'][Number.parseInt(label.replace(/\D+/g, ''), 10) % 4] || '#3b82f6'
      : '#334155'
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" rx="8" fill="${palette}"/><text x="48" y="54" text-anchor="middle" font-family="sans-serif" font-size="18" font-weight="700" fill="#ffffff">${label}</text></svg>`
    await route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      headers: { 'Cache-Control': 'no-store' },
      body: svg,
    })
  })

  await page.route(`**${graphPath}`, async (route) => {
    const graph = structuredClone(initialGraph)
    const common = { canvasId: 'canvas-1', runId: null, mediaObjectId: null, parentNodeId: null }
    const videoTemplate = graph.nodes.find((node) => node.id === 'gen-1')
    const modelKey = videoTemplate?.data?.generation?.modelKey || 'kuaizi::doubao-seedance-2-5-260628'

    const offscreenVideos = Array.from({ length: 8 }, (_, index) => {
      const posterUrl = `/api/storage/sign?key=${encodeURIComponent(`images/off-vid-${index}.jpg`)}&expires=3600`
      const videoUrl = `/api/storage/sign?key=${encodeURIComponent(`video/off-vid-${index}.mp4`)}&expires=3600`
      return {
        ...common,
        id: `off-vid-${index}`,
        type: 'video',
        position: { x: -12000, y: -12000 + index * 320 },
        size: { width: 320, height: 180 },
        status: 'SUCCEEDED',
        taskId: null,
        data: {
          title: `离线视频-${index}`,
          mediaType: 'video',
          origin: 'generate',
          contentUrl: videoUrl,
          videoUrl,
          posterUrl,
          imageUrl: posterUrl,
        },
      }
    })

    const offscreenImages = Array.from({ length: 21 }, (_, index) => {
      const url = `/api/storage/sign?key=${encodeURIComponent(`images/off-img-${index}.jpg`)}&expires=3600`
      return {
        ...common,
        id: `off-img-${index}`,
        type: 'image',
        position: { x: -10000, y: -10000 + index * 320 },
        size: { width: 320, height: 180 },
        status: 'SUCCEEDED',
        taskId: null,
        data: {
          title: `离线图片-${index}`,
          mediaType: 'image',
          origin: 'generate',
          contentUrl: url,
          imageUrl: url,
        },
      }
    })

    const referenceSummary = Array.from({ length: 10 }, (_, index) => ({
      id: `ref-${index}`,
      title: `参考素材${index + 1}`,
      type: 'image',
      previewUrl: `/api/storage/sign?key=${encodeURIComponent(`images/ref-${index}.jpg`)}&expires=3600`,
    }))

    const onScreenVideo = {
      ...common,
      id: 'gen-1',
      type: 'video',
      position: { x: 460, y: 210 },
      size: { width: 360, height: 210 },
      status: 'IDLE',
      taskId: null,
      data: {
        title: '在屏视频节点',
        mediaType: 'video',
        prompt: '使用 10 个参考素材生成视频',
        origin: 'empty',
        generation: {
          modelKey,
          referenceSummary,
        },
        history: [],
      },
    }

    graph.canvas = { ...graph.canvas, viewport: { x: 0, y: 0, zoom: 1 } }
    graph.edges = []
    graph.nodes = [...offscreenVideos, ...offscreenImages, onScreenVideo]
    assert.equal(graph.nodes.length, 30)
    await route.fulfill({ json: graph })
  })

  const startedAt = Date.now()
  await page.goto(`${base}/?generatorHotfixZoom=1`)

  await page.waitForFunction(() => {
    const imgs = Array.from(document.querySelectorAll('.nori-canvas-reference-strip button > i > img'))
    if (imgs.length !== 4) return false
    return imgs.every((img) => img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0)
  }, null, { timeout: 2000 })
  const elapsedMs = Date.now() - startedAt

  const mountedNodes = await page.locator('.react-flow__node').count()
  assert.equal(mountedNodes, 30, 'All 30 nodes must be mounted (onlyRenderVisibleElements=false)')

  const viewportTransform = await page.locator('.react-flow__viewport').evaluate((el) => el.style.transform)
  assert.match(viewportTransform, /scale\(1\)/, `Expected zoom 1.0, got: ${viewportTransform}`)

  const countText = await page.locator('.nori-canvas-reference-count').innerText()
  assert.equal(countText, '+6')

  const stripImgs = await page.locator('.nori-canvas-reference-strip button > i > img').evaluateAll((imgs) =>
    imgs.map((img) => ({
      src: img.getAttribute('src'),
      loading: img.getAttribute('loading'),
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
    })),
  )

  assert.equal(stripImgs.length, 4)
  for (let index = 0; index < 4; index += 1) {
    const info = stripImgs[index]
    assert.equal(info.complete, true, `strip img ${index} complete`)
    assert.ok(info.naturalWidth > 0, `strip img ${index} naturalWidth > 0 (got ${info.naturalWidth})`)
    assert.equal(info.loading, 'eager', `strip img ${index} loading=eager`)
    assert.ok(info.src?.includes(`images%2Fref-${index}.jpg`), `strip img ${index} key match: ${info.src}`)
    assert.ok(info.src?.includes('thumbnail=480'), `strip img ${index} must request thumbnail=480: ${info.src}`)
  }

  for (let index = 0; index < 4; index += 1) {
    const key = `images/ref-${index}.jpg`
    const req = storageRequests.find((item) => item.key === key)
    assert.ok(req, `Expected network request for ${key}`)
    assert.equal(req.thumbnail, '480', `Expected thumbnail=480 request for ${key}`)
  }

  // Wait briefly for offscreen nodes to verify previewLoader drained instead of deadlocking at 8.
  await page.waitForFunction(() => {
    const imgs = Array.from(document.querySelectorAll('.react-flow__node img'))
    return imgs.length >= 33 && imgs.every((img) => img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0)
  }, null, { timeout: 3000 })

  const demoClose = page.getByRole('button', { name: '收起', exact: true })
  if (await demoClose.isVisible().catch(() => false)) {
    await demoClose.click()
  }

  await mkdir(path.dirname(screenshotPath), { recursive: true })
  await page.screenshot({ path: screenshotPath, fullPage: true })
  assert.deepEqual(errors, [])

  console.log(
    `PASS: 4 strip thumbnails loaded with thumbnail=480 in ${elapsedMs}ms despite 29 offscreen nodes (${storageRequests.length} storage requests); screenshot=${screenshotPath}`,
  )
} finally {
  await browser?.close()
  lines.close()
  demo.kill()
}
