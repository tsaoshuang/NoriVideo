import { createRequire } from 'node:module'
import { mkdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import postcss from 'postcss'
import tailwindcss from '@tailwindcss/postcss'
import { build } from 'esbuild'

const root = process.cwd()
const { chromium } = createRequire(path.join(process.env.NORI_BROWSER_TOOLS_DIR || root, 'package.json'))('playwright-core')
const requireTs = createRequire(import.meta.url)
requireTs('tsx/cjs')
const { BUILTIN_WORKFLOW_SKILLS, BUILTIN_WORKFLOW_TEMPLATES, BUILTIN_SHORT_DRAMA_COMMERCE_TEMPLATE } = requireTs('../../src/lib/batch-workflow/builtin-presets')
const { DEFAULT_WORKFLOW_MODEL_CONFIG } = requireTs('../../src/lib/batch-workflow/types')
const artifacts = path.join(root, process.env.BW_OUT || 'test-results/batch-workflow-ui')
await mkdir(artifacts, { recursive: true })

const bundle = await build({
  entryPoints: ['tests/browser/batch-workflow-ui.fixture.tsx'], bundle: true, splitting: true, write: false,
  format: 'esm', jsx: 'automatic', platform: 'browser', outdir: '/fixture', external: ['tailwindcss'],
  alias: {
    '@': path.join(root, 'src'),
    '@/i18n/navigation': path.join(root, 'tests/browser/stubs/navigation.tsx'),
    'next/navigation': path.join(root, 'tests/browser/stubs/navigation.tsx'),
    'next-auth/react': path.join(root, 'tests/browser/stubs/next-auth-react.ts'),
    'next-intl': path.join(root, 'tests/browser/stubs/next-intl.ts'),
    'next/image': path.join(root, 'tests/browser/stubs/next-image.tsx'),
  },
  define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
})
const assets = new Map(bundle.outputFiles.filter((asset) => asset.path.endsWith('.js')).map((asset) => [asset.path, asset.contents]))
const globalCss = await readFile('src/app/globals.css', 'utf8')
const bundleCss = bundle.outputFiles.filter((asset) => asset.path.endsWith('.css')).map((asset) => asset.text).join('\n')
const styles = (await postcss([tailwindcss()]).process(`${globalCss}\n${bundleCss}`, { from: path.join(root, 'src/app/globals.css'), map: false })).css

const RATIO = process.env.BW_RATIO || '9:16'
const swatch = (label, bg, fg = '#fff', ratio = '9:16') => {
  const [w, h] = ratio === '16:9' ? [960, 540] : ratio === '1:1' ? [720, 720] : [540, 960]
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="${bg}"/><circle cx="${w / 2}" cy="${h * 0.38}" r="${Math.min(w, h) * 0.16}" fill="${fg}" fill-opacity=".22"/><rect x="${w * 0.28}" y="${h * 0.56}" width="${w * 0.44}" height="${h * 0.3}" rx="${w * 0.12}" fill="${fg}" fill-opacity=".16"/><text x="50%" y="${h - 48}" text-anchor="middle" font-family="PingFang SC, sans-serif" font-size="${Math.round(w / 16)}" fill="${fg}" fill-opacity=".8">${label}</text></svg>`
}
const media = {
  'lin.svg': swatch('林晚 · 女主', '#7d6b5d'),
  'gu.svg': swatch('顾沉 · 男主', '#3e4a5c'),
  'mom.svg': swatch('婆婆 · 反派', '#6b4e4e'),
  'office.svg': swatch('总裁办公室', '#4c5d58', '#fff', '16:9'),
  'bedroom.svg': swatch('主卧', '#8a7a68', '#fff', '16:9'),
  'pillow.svg': swatch('云感蚕丝枕', '#c8bfb2', '#3a332b', '1:1'),
  ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`shot-${i + 1}.svg`, swatch(`镜 ${i + 1}`, ['#4b5563', '#5b4b43', '#3f5149', '#584a5c', '#4a4f5f', '#5f5440', '#3d4f5e', '#5c4747'][i])])),
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://fixture')
  if (assets.has(url.pathname)) return response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(assets.get(url.pathname))
  if (url.pathname === '/fixture.css') return response.writeHead(200, { 'Content-Type': 'text/css' }).end(styles)
  if (url.pathname.startsWith('/fixture-media/')) {
    const body = media[url.pathname.slice('/fixture-media/'.length)]
    if (body) return response.writeHead(200, { 'Content-Type': 'image/svg+xml' }).end(body)
    return response.writeHead(404).end()
  }
  if (url.pathname.startsWith('/public/')) {
    try { return response.writeHead(200).end(await readFile(path.join(root, decodeURIComponent(url.pathname)))) } catch { return response.writeHead(404).end() }
  }
  response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><html lang="zh"><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture/batch-workflow-ui.fixture.js"></script>')
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`
const m = (name) => `${base}/fixture-media/${name}`

const now = Date.now()
const iso = (offsetMin) => new Date(now - offsetMin * 60_000).toISOString()
const skillFor = (stage) => BUILTIN_WORKFLOW_SKILLS.find((s) => s.stage === stage && s.track === 'short_drama_commerce') || BUILTIN_WORKFLOW_SKILLS.find((s) => s.stage === stage)
const stageState = (stage, status, extra = {}) => {
  const skill = skillFor(stage)
  return { status, skillSlug: skill?.slug || stage, skillId: skill?.id || null, skillName: skill?.name || null, skillVersion: skill?.version || 1, qcStatus: status === 'pending' ? undefined : 'passed', attempt: status === 'pending' ? 0 : 1, startedAt: status === 'pending' ? null : iso(40), finishedAt: ['approved', 'completed', 'waiting_review'].includes(status) ? iso(38) : null, durationMs: 41000, ...extra }
}

const s1 = {
  sourceMode: 'video_analysis', title: '婆婆嫌我乱花钱，结果老公一句话让她闭嘴', genre: '家庭反转 · 带货',
  summary: '女主网购一只蚕丝枕被婆婆当众数落败家，男主回家后揭穿婆婆偷偷用了一整晚，反转后自然带出产品卖点。',
  estimatedDurationSec: 46, hookAnalysis: '前 3 秒用婆婆摔快递的冲突镜头抓注意力，第 18 秒反转，第 38 秒自然露出产品与价格。',
  characters: [
    { name: '林晚', role: '女主 / 儿媳', traits: '隐忍、聪明，会过日子', visualNote: '米色家居服，低马尾' },
    { name: '顾沉', role: '男主 / 丈夫', traits: '护妻、冷幽默', visualNote: '深灰西装，刚下班' },
    { name: '婆婆', role: '反派 / 喜剧担当', traits: '嘴硬心软，爱面子', visualNote: '碎花衬衫，老花镜' },
  ],
  locations: [{ name: '客厅', description: '暖色调中式客厅，傍晚' }, { name: '主卧', description: '清晨柔光，床品整洁' }],
  props: [{ name: '云感蚕丝枕', description: '白色，带金色包边，快递盒包装' }, { name: '快递盒', description: '印有品牌 logo' }],
  beats: [
    { beatIndex: 0, timecode: '00:00–00:03', sceneHeading: '客厅 · 傍晚', visualAction: '婆婆把快递盒重重摔在茶几上', dialogue: '婆婆：三百多一个枕头？你当钱是大风刮来的！', hookNote: '冲突开场' },
    { beatIndex: 1, timecode: '00:03–00:11', sceneHeading: '客厅 · 傍晚', visualAction: '林晚低头解释，婆婆不依不饶', dialogue: '林晚：妈，这是蚕丝的，对颈椎好。', voiceover: '' },
    { beatIndex: 2, timecode: '00:11–00:18', sceneHeading: '客厅 · 傍晚', visualAction: '顾沉推门进来，看了一眼快递盒', dialogue: '顾沉：妈，昨晚睡得好吗？' },
    { beatIndex: 3, timecode: '00:18–00:27', sceneHeading: '主卧 · 闪回', visualAction: '闪回：婆婆半夜偷偷抱走枕头', dialogue: '', voiceover: '原来她早就试过了', hookNote: '反转' },
    { beatIndex: 4, timecode: '00:27–00:38', sceneHeading: '客厅 · 傍晚', visualAction: '婆婆脸红，嘴硬说“一般般”', dialogue: '婆婆：……也就那样吧，再给我买一个。' },
    { beatIndex: 5, timecode: '00:38–00:46', sceneHeading: '主卧 · 清晨', visualAction: '产品特写，林晚微笑', dialogue: '', voiceover: '云感蚕丝枕，今天下单第二个半价', hookNote: 'CTA' },
  ],
  fullScriptText: '【客厅·傍晚】婆婆把快递盒重重摔在茶几上……',
}
const s2 = {
  title: '三百块的枕头，婆婆偷偷睡了一夜', styleTag: '家庭反转 · 强冲突', rewriteSummary: '把“被数落”改成“当众审判”，冲突提前到第 1 秒；反转改为婆婆的打呼声被录下，喜剧感更强。',
  changeHighlights: ['开场冲突提前到第 1 秒', '新增“录音反转”桥段', '产品卖点改为婆婆亲口说出', 'CTA 改成限时第二件半价'],
  hookLine3s: '“三百多一个枕头？你当钱是大风刮来的！”', estimatedDurationSec: 44,
  conflictArc: { hook: '婆婆当众摔快递', escalation: '亲戚视频通话围观', twistOrReveal: '老公放出婆婆的打呼录音', climaxOrDemo: '婆婆抱着枕头不撒手', ctaOrEnding: '第二件半价，今晚下单' },
  characters: [
    { name: '林晚', role: '女主', persona: '表面隐忍，实则留了一手', voiceTone: '温柔克制' },
    { name: '顾沉', role: '男主', persona: '护妻、冷幽默', voiceTone: '低沉、带笑意' },
    { name: '婆婆', role: '反派', persona: '嘴硬心软', voiceTone: '大嗓门、方言感' },
  ],
  scenes: [
    { sceneIndex: 0, location: '客厅', beat: '冲突', visualAction: '婆婆举起快递盒当众质问', dialogue: '婆婆：三百多一个枕头？你当钱是大风刮来的！', durationSec: 6, highlightNote: '开场冲突提前' },
    { sceneIndex: 1, location: '客厅', beat: '升级', visualAction: '婆婆打开视频通话给亲戚看', dialogue: '婆婆：大家评评理！', durationSec: 8 },
    { sceneIndex: 2, location: '客厅', beat: '反转', visualAction: '顾沉掏出手机放出打呼录音', dialogue: '顾沉：妈，这是您昨晚在主卧的录音。', durationSec: 10, highlightNote: '新增录音反转' },
    { sceneIndex: 3, location: '主卧', beat: '高潮', visualAction: '婆婆抱着枕头不撒手', dialogue: '婆婆：这枕头……我先替你们试试。', durationSec: 10 },
    { sceneIndex: 4, location: '主卧', beat: 'CTA', visualAction: '产品特写 + 价格贴片', dialogue: '', voiceover: '云感蚕丝枕，第二件半价', onscreenText: '今晚下单 第二件半价', durationSec: 10 },
  ],
  fullScriptText: '……',
}
const asset = (id, kind, name, roleOrUsage, file, status = 'ready', extra = {}) => ({
  id, kind, name, aliases: [], roleOrUsage, description: `${name}的标准形象`, imagePrompt: `${name}，写实电影感，柔和自然光`, aspectRatio: kind === 'location' ? '16:9' : '9:16',
  status, materialId: status === 'ready' ? `mat-${id}` : null, imageUrl: status === 'ready' ? m(file) : null, storageKey: null,
  versions: status === 'ready' ? [{ versionIndex: 0, materialId: `mat-${id}`, imageUrl: m(file), prompt: `${name}`, aspectRatio: '9:16', source: 'generated', status: 'ready', createdAt: iso(30) }] : [],
  selectedVersionIndex: 0, ...extra,
})
const s3 = {
  styleBible: '写实电影感，暖色家居，浅景深；人物皮肤质感自然，避免过度磨皮。', colorPalette: '米白 / 胡桃木 / 暖橙点缀', lightingDirection: '傍晚侧逆光 + 室内暖光',
  items: [
    asset('a-lin', 'character', '林晚', '女主 · 儿媳', 'lin.svg', 'ready', { voiceProfile: '温柔女声', voiceMaterialTitle: '温柔女声 02' }),
    asset('a-gu', 'character', '顾沉', '男主 · 丈夫', 'gu.svg'),
    asset('a-mom', 'character', '婆婆', '反派 · 喜剧担当', 'mom.svg'),
    asset('a-living', 'location', '客厅', '主场景', 'office.svg'),
    asset('a-bedroom', 'location', '主卧', '反转与 CTA', 'bedroom.svg', 'processing'),
    asset('a-pillow', 'prop', '云感蚕丝枕', '带货主角', 'pillow.svg'),
  ],
  readyCount: 5, totalCount: 6, pendingCount: 1, failedCount: 0,
}
const shotTitles = ['婆婆摔快递', '视频通话围观', '录音反转', '婆婆抱枕不撒手', '产品特写', '价格贴片']
const s4 = {
  aspectRatio: RATIO, totalDurationSec: 44, pacingStyle: '快切 · 强冲突', videoModelKey: 'nori::norivideo2.5', supportsFirstLastFrame: true, allowedDurationRange: { min: 4, max: 12 },
  shots: shotTitles.map((title, i) => ({
    shotId: `shot-${i + 1}`, shotIndex: i, sceneIndex: Math.min(i, 4), title, durationSec: [6, 8, 10, 8, 6, 6][i], shotType: ['中景', '近景', '特写', '中景', '特写', '全景'][i],
    cameraMovement: ['缓推', '手持跟拍', '固定', '环绕', '微距推进', '固定'][i], visualDescription: `${title}的画面`,
    videoPrompt: `@婆婆 在 @客厅 ${title}，手持镜头轻微晃动，暖色侧逆光，电影感`, dialogue: i === 0 ? '婆婆：三百多一个枕头？' : '', referencedAssetIds: ['a-mom', 'a-living'], referencedAssetNames: ['婆婆', '客厅'], inputMode: 'image', negativeConstraints: '不要字幕水印',
  })),
}
const take = (i, status, extra = {}) => ({ takeIndex: 0, taskId: `task-${i}`, prompt: s4.shots[i].videoPrompt, modelKey: 'nori::norivideo2.5', inputMode: 'image', aspectRatio: RATIO, resolution: '720p', durationSec: s4.shots[i].durationSec, generateAudio: true, status, posterUrl: status === 'ready' ? m(`shot-${i + 1}.svg`) : null, videoUrl: null, submittedAt: iso(20), completedAt: status === 'ready' ? iso(12) : null, ...extra })
const s5 = {
  modelKey: 'nori::norivideo2.5', aspectRatio: RATIO, resolution: '720p', generateAudio: true, inputMode: 'image',
  shots: s4.shots.map((shot, i) => ({ shotId: shot.shotId, shotIndex: i, title: shot.title, durationSec: shot.durationSec, prompt: shot.videoPrompt, referencedAssetIds: shot.referencedAssetIds,
    takes: i < 4 ? [take(i, 'ready')] : i === 4 ? [take(i, 'processing')] : [take(i, 'failed', { errorMessage: '上游超时，可重试' })], selectedTakeIndex: 0 })),
  readyCount: 4, totalCount: 6, pendingCount: 1, failedCount: 1,
}

const snapshot = { ...BUILTIN_SHORT_DRAMA_COMMERCE_TEMPLATE, modelConfig: DEFAULT_WORKFLOW_MODEL_CONFIG, stageParams: {} }
const item = (id, index, title, currentStage, states, outputs, status = 'waiting_review') => ({
  id, batchRunId: 'run-1', revision: 3, executionKey: null, index, title, currentStage, status,
  inputPayload: { sourceType: 'video', sourceVideoUrl: null, sourceVideoFileName: `${title}.mp4` },
  stageStates: Object.fromEntries(['script_analysis', 'script_rewrite', 'asset_extraction', 'storyboard', 'video_gen'].map((stage) => [stage, stageState(stage, states[stage] || 'pending')])),
  stageOutputs: outputs, errorMessage: null, hasPendingAsyncTasks: false, createdAt: iso(90), updatedAt: iso(5),
})
const fullItem = item('item-1', 0, '婆婆嫌我乱花钱', 'video_gen', { script_analysis: 'approved', script_rewrite: 'approved', asset_extraction: 'approved', storyboard: 'approved', video_gen: 'waiting_review' }, { script_analysis: s1, script_rewrite: s2, asset_extraction: s3, storyboard: s4, video_gen: s5 })
const items = [
  fullItem,
  item('item-2', 1, '闺蜜抢我男友反被打脸', 'script_rewrite', { script_analysis: 'approved', script_rewrite: 'waiting_review' }, { script_analysis: { ...s1, title: '闺蜜抢我男友反被打脸' }, script_rewrite: { ...s2, title: '闺蜜抢我男友反被打脸' } }),
  item('item-3', 2, '外卖小哥竟是隐藏富豪', 'script_analysis', {}, {}, 'queued'),
]
const run = (overrides = {}) => ({
  id: 'run-1', userId: 'user-1', createdById: 'user-1', workId: null, projectId: 'proj-1', templateId: snapshot.id, templateSnapshot: snapshot, modelConfig: DEFAULT_WORKFLOW_MODEL_CONFIG,
  title: '11 月 · 家庭反转带货', track: 'short_drama_commerce', runMode: 'gated', status: 'waiting_review', totalItems: items.length, completedItems: 0, failedItems: 0, hasPendingAsyncTasks: false,
  createdAt: iso(120), updatedAt: iso(5), items, ...overrides,
})
const stageNames = ['script_analysis', 'script_rewrite', 'asset_extraction', 'storyboard', 'video_gen']
const costPayload = () => ({
  currency: 'CNY', total: 41.3786, pendingCny: 6.2,
  byStage: { script_analysis: 0.2156, script_rewrite: 0.0213, asset_extraction: 1.45, storyboard: 0.0417, video_gen: 39.65 },
  items: { 'item-1': { total: 41.3786, byStage: { script_analysis: 0.2156, script_rewrite: 0.0213, asset_extraction: 1.45, storyboard: 0.0417, video_gen: 39.65 } } },
  taskCosts: Object.fromEntries([0, 1, 2, 3].map((i) => [`task-${i}`, { cny: 8.25 + i, basis: 'charged' }]).concat([['task-4', { cny: 6.2, basis: 'frozen' }]])),
  estimates: Object.fromEntries(['item-1', 'item-2', 'item-3'].map((id) => [id, { stages: Object.fromEntries(stageNames.map((st) => [st, st === 'video_gen' ? 18.4 : 0.05])), assetImages: 0.78 }])),
  unpricedModels: [], generatedAt: new Date().toISOString(),
})
const videoModel = (key, name, extra = {}) => ({ modelKey: key, name, available: true, configured: true, firstLastFrame: true, supportGenerateAudio: true, options: { durationOptions: [4, 5, 6, 8, 10, 12], resolutionOptions: ['480p', '720p', '1080p'], aspectRatioOptions: ['9:16', '16:9', '1:1'] }, ...extra })
const genConfig = {
  textModels: [{ modelKey: 'nori::nori-gpt', name: 'Nori GPT', available: true, configured: true }, { modelKey: 'deepseek::deepseek-v3', name: 'DeepSeek V3', available: true }],
  imageModels: [{ modelKey: 'nori::nori-image', name: 'Nori Image', available: true, configured: true, options: { resolutionOptions: ['1K', '2K'] } }],
  videoModels: [videoModel('nori::norivideo2.5', 'NoriVideo 2.5'), videoModel('nori::seedance-pro', 'Seedance Pro')],
}

async function open({ admin = false, empty = false, project = '', posts = null, theme = 'light', expert = true, viewport = { width: 1440, height: 900 }, handler = null } = {}) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: Number(process.env.BW_DPR) || 1 })
  page.on('pageerror', (error) => issues.push(`${admin ? 'admin' : 'student'}: ${error.message}`))
  page.on('console', (msg) => {
    if (process.env.BW_DEBUG) console.error('console', msg.type(), msg.text().slice(0, 400))
    if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) issues.push(`console: ${msg.text()}`)
  })
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== base) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    const p = url.pathname
    if (process.env.BW_DEBUG) console.error('api', route.request().method(), p + url.search)
    let payload = {}
    const method = route.request().method()
    if (method === 'POST') posts?.push({ path: p, body: route.request().postData() || '' })
    if (handler) {
      const handled = await handler({ method, p, body: route.request().postData() || '' })
      if (handled) return route.fulfill({ status: 200, json: handled })
    }
    if (method === 'POST' && p === '/api/batch-workflow/runs') return route.fulfill({ status: 200, json: { run: run() } })
    if (method === 'POST' && p === '/api/frameos/materials') return route.fulfill({ status: 200, json: { material: { id: 'mat-1', projectId: 'personal', projectName: '个人', ownerName: null, title: '同款口播.mp4', type: 'video', source: 'upload', status: 'ready', isFavorited: false, resultUrl: null, storageKey: 'k/mat-1.mp4', url: '/fixture-media/lin.svg', metadata: { durationSec: 42 }, createdAt: iso(0), updatedAt: iso(0) } } })
    if (method === 'POST' && p === '/api/projects') return route.fulfill({ status: 200, json: { work: { id: 'proj-new' } } })
    if (p === '/api/batch-workflow/skills') payload = { skills: BUILTIN_WORKFLOW_SKILLS }
    else if (p === '/api/batch-workflow/templates') payload = { templates: BUILTIN_WORKFLOW_TEMPLATES }
    else if (p === '/api/batch-workflow/runs') payload = { runs: empty ? [] : [run({ items: undefined }), run({ id: 'run-2', title: '10 月 · 霸总系列', items: undefined, status: 'completed', createdAt: iso(60 * 24 * 9) })] }
    else if (/^\/api\/batch-workflow\/runs\/[^/]+\/cost$/.test(p)) payload = { cost: costPayload() }
    else if (/\/items\/[^/]+\/step$/.test(p)) { await new Promise((resolve) => setTimeout(resolve, 120000)); return route.abort() }
    else if (/^\/api\/batch-workflow\/runs\/[^/]+(\/sync)?$/.test(p)) payload = { run: run() }
    else if (p === '/api/frameos/generation-config') payload = genConfig
    else if (p === '/api/works') payload = { works: [{ id: 'work-1', name: '我的作品', canCreateProjects: true, projects: [] }], pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1 } }
    else if (p === '/api/projects') payload = { projects: [{ id: 'proj-1', name: '家庭反转带货' }, { id: 'proj-2', name: '霸总系列' }] }
    else if (p.startsWith('/api/projects/')) payload = { project: { name: '家庭反转带货' } }
    else if (p === '/api/frameos/materials') payload = { materials: [], items: [] }
    return route.fulfill({ status: 200, json: payload })
  })
  if (expert) await page.addInitScript(() => { try { window.localStorage.setItem('wf-expert', '1') } catch {} })
  const query = new URLSearchParams({ theme, ...(admin ? { admin: '1' } : {}), ...(project ? { project } : {}) })
  await page.goto(`${base}/?${query}`)
  try {
    await page.waitForSelector(empty ? '.wf-empty' : '.wf-stage-node', { timeout: 15000 })
  } catch (error) {
    await page.screenshot({ path: path.join(artifacts, 'failed-open.png') })
    console.error(issues.join('\n'), (await page.content()).slice(0, 3000))
    throw error
  }
  await page.waitForTimeout(400)
  return page
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.NORI_CHROME_EXECUTABLE || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' })
const issues = []
const shots = []
const snap = async (page, name, options = {}) => { const file = path.join(artifacts, `${name}.png`); await page.screenshot({ path: file, ...options }); shots.push(file) }
const only = (process.env.BW_ONLY || '').split(',').filter(Boolean)
const want = (name) => only.length === 0 || only.some((prefix) => name.startsWith(prefix))
const stages = ['script_analysis', 'script_rewrite', 'asset_extraction', 'storyboard', 'video_gen']

try {
  if (want('simple')) {
    const page = await open({ expert: false })
    const bar = page.locator('.wf-action-bar')
    await bar.waitFor({ timeout: 5000 })
    const costTrigger = page.locator('.wf-cost-trigger').first()
    if (await costTrigger.count() && await costTrigger.isVisible()) issues.push('simple: cost trigger should be hidden in simple mode')
    const toolbar = page.locator('.wf-stage-toolbar').first()
    if (await toolbar.count() && await toolbar.isVisible()) issues.push('simple: stage toolbar should be hidden in simple mode')
    const primary = page.locator('[data-testid="wf-primary-action"]').first()
    if (!(await primary.count())) issues.push('simple: primary action button missing')
    for (const [i, stage] of stages.entries()) {
      await page.click(`.wf-stage-node[data-stage="${stage}"] .wf-stage-title`)
      await page.waitForTimeout(300)
      if (!(await primary.isVisible())) issues.push(`simple: primary action missing on s${i + 1}`)
      const label = ((await primary.textContent()) || '').trim()
      if (!label) issues.push(`simple: primary action label empty on s${i + 1}`)
      await snap(page, `simple-s${i + 1}`)
      const audit = await page.evaluate(() => {
        const root = document.querySelector('.wf-studio:not(.is-expert)')
        if (!root) return { solid: ['no-simple-root'], codes: [] }
        const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' }
        const solid = Array.from(root.querySelectorAll('button, a')).filter((el) => {
          if (!visible(el)) return false
          const bg = getComputedStyle(el).backgroundColor
          const m = bg.match(/rgba?\(([^)]+)\)/)
          if (!m) return false
          const parts = m[1].split(',').map((x) => parseFloat(x))
          const alpha = parts.length > 3 ? parts[3] : 1
          return alpha > 0.9 && /(^|\s)(wf-btn-primary|wf-btn-stage|wf-action-primary)(\s|$)/.test(el.className)
        }).map((el) => `${el.className}|${(el.textContent || '').trim().slice(0, 20)}`)
        const text = root.innerText || ''
        const codes = text.match(/\bS[1-5]\b/g) || []
        return { solid, codes }
      })
      if (audit.solid.length !== 1) issues.push(`simple: s${i + 1} should show exactly one solid primary button, got ${JSON.stringify(audit.solid)}`)
      if (audit.codes.length) issues.push(`simple: s${i + 1} leaks stage codes ${audit.codes.join(',')}`)
    }
    await page.evaluate(() => { const el = document.querySelector('.wf-workbench-scroll'); if (el) el.scrollTop = 640 })
    await page.click('.wf-stage-node[data-stage="script_analysis"] .wf-stage-title')
    await page.waitForTimeout(250)
    await page.evaluate(() => { const el = document.querySelector('.wf-workbench-scroll'); if (el) el.scrollTop = 640 })
    await page.waitForTimeout(250)
    await snap(page, 'simple-s1-scrolled')
    const topbar = page.locator('.wf-topbar.is-simple')
    if (!(await topbar.count())) issues.push('simple: simple topbar missing')
    if (await page.locator('.wf-topbar + .wf-ribbon, .wf-topbar ~ .wf-ribbon').count()) issues.push('simple: stepper should live inside the topbar, not on its own row')
    const topbarHeight = await topbar.evaluate((el) => el.offsetHeight)
    if (topbarHeight !== 48) issues.push(`simple: topbar height should be 48, got ${topbarHeight}`)
    const visibleActions = await page.locator('.wf-topbar.is-simple .wf-topbar-actions button:visible').count()
    if (visibleActions !== 1) issues.push(`simple: topbar right side should hold only the ⋯ button, got ${visibleActions}`)
    if (!(await page.locator('[data-testid="wf-more-menu-trigger"]').isVisible())) issues.push('simple: ⋯ trigger missing')
    if (await page.locator('.wf-topbar.is-simple .wf-stage-status-tag:visible, .wf-topbar.is-simple .wf-stage-skill-pill').count()) issues.push('simple: stepper should not show status tags or skill pills')
    const topbarText = ((await topbar.innerText()) || '')
    if (/\bS[1-5]\b/.test(topbarText)) issues.push(`simple: stage codes leaked into the topbar: ${topbarText}`)
    const fills = await page.evaluate(() => Array.from(document.querySelectorAll('.wf-ribbon.is-compact .wf-stage-node')).map((node) => ({
      active: node.classList.contains('is-active'),
      bg: getComputedStyle(node.querySelector('.wf-stage-index')).backgroundColor,
    })))
    const isClear = (color) => color === 'rgba(0, 0, 0, 0)' || color === 'transparent'
    if (fills.filter((entry) => entry.active && isClear(entry.bg)).length) issues.push('simple: the current step should be filled with its stage color')
    if (fills.filter((entry) => !entry.active && !isClear(entry.bg) && !/rgba\(.*,\s*0\.\d+\)/.test(entry.bg)).length) issues.push('simple: only the current step may carry a solid stage color')
    await page.locator('[data-testid="wf-more-menu-trigger"]').click()
    await page.locator('[data-testid="wf-more-menu"]').waitFor({ timeout: 3000 })
    await snap(page, 'simple-more-menu')
    for (const id of ['add', 'refresh', 'expert']) {
      if (!(await page.locator(`[data-testid="wf-more-${id}"]`).count())) issues.push(`simple: menu item ${id} missing`)
    }
    await page.keyboard.press('Escape')
    await page.waitForTimeout(150)
    if (await page.locator('[data-testid="wf-more-menu"]').count()) issues.push('simple: Escape should close the menu')
    await page.locator('[data-testid="wf-more-menu-trigger"]').click()
    await page.locator('[data-testid="wf-more-expert"]').click()
    await page.waitForTimeout(300)
    await snap(page, 'simple-expert-on')
    if (!(await costTrigger.isVisible())) issues.push('simple: expert switch should reveal cost trigger')
    await page.locator('.wf-expert-toggle').first().click()
    await page.waitForTimeout(300)
    if (!(await page.locator('.wf-topbar.is-simple').count())) issues.push('simple: switching back should restore the one-row topbar')
    await page.close()
    const narrowPage = await open({ expert: false, viewport: { width: 1180, height: 760 } })
    await narrowPage.locator('.wf-action-bar').waitFor({ timeout: 5000 })
    await narrowPage.click('.wf-stage-node[data-stage="asset_extraction"]')
    await narrowPage.waitForTimeout(300)
    await snap(narrowPage, 'simple-narrow-s3')
    await narrowPage.close()
  }
  if (want('doc')) {
    const auditStage = async (page, tag) => {
      const audit = await page.evaluate(() => {
        const root = document.querySelector('.wf-studio:not(.is-expert)')
        if (!root) return { solid: ['no-simple-root'], codes: [], prices: [] }
        const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' }
        const solid = Array.from(root.querySelectorAll('button, a')).filter((el) => {
          if (!visible(el)) return false
          const m = getComputedStyle(el).backgroundColor.match(/rgba?\(([^)]+)\)/)
          if (!m) return false
          const parts = m[1].split(',').map((x) => parseFloat(x))
          return (parts.length > 3 ? parts[3] : 1) > 0.9 && /(^|\s)(wf-btn-primary|wf-btn-stage|wf-action-primary)(\s|$)/.test(el.className)
        }).map((el) => `${el.className}|${(el.textContent || '').trim().slice(0, 20)}`)
        const text = root.innerText || ''
        const scope = root.querySelector('.wf-workbench-scroll') || root
        const body = scope.innerText || ''
        return { solid, codes: text.match(/\bS[1-5]\b/g) || [], prices: Array.from(body.matchAll(/¥\s*\d/g)).map((m) => body.slice(Math.max(0, m.index - 24), m.index + 10).replace(/\n/g, ' ')) }
      })
      if (audit.solid.length !== 1) issues.push(`doc: ${tag} should show exactly one solid primary button, got ${JSON.stringify(audit.solid)}`)
      if (audit.codes.length) issues.push(`doc: ${tag} leaks stage codes ${audit.codes.join(',')}`)
      if (audit.prices.length) issues.push(`doc: ${tag} shows prices ${audit.prices.join(',')}`)
    }
    // 1) 空态：第三条视频还没跑过，五个阶段都应该只有动作条一个主按钮
    const emptyPage = await open({ expert: false })
    await emptyPage.locator('.wf-action-bar').waitFor({ timeout: 5000 })
    await emptyPage.locator('.wf-rail-item').nth(2).click().catch(() => {})
    await emptyPage.waitForTimeout(400)
    for (const [i, stage] of stages.entries()) {
      await emptyPage.click(`.wf-stage-node[data-stage="${stage}"] .wf-stage-title`)
      await emptyPage.waitForTimeout(350)
      await snap(emptyPage, `doc-empty-s${i + 1}`)
      await auditStage(emptyPage, `empty s${i + 1}`)
    }
    await emptyPage.close()

    const page = await open({ expert: false })
    await page.locator('.wf-action-bar').waitFor({ timeout: 5000 })
    // 2) S1：正文像文稿
    await page.click('.wf-stage-node[data-stage="script_analysis"] .wf-stage-title')
    await page.waitForTimeout(350)
    const ghost = page.locator('.wf-studio:not(.is-expert) :is(.wf-s1-summary, .wf-beat-card) .wf-textarea').first()
    if (await ghost.count()) {
      const rest = await ghost.evaluate((el) => getComputedStyle(el).borderTopColor)
      if (!/rgba\(0, 0, 0, 0\)|transparent/.test(rest)) issues.push(`doc: s1 ghost textarea border should be transparent at rest, got ${rest}`)
      await ghost.focus()
      await page.waitForTimeout(350)
      const focused = await ghost.evaluate((el) => getComputedStyle(el).borderTopColor)
      if (/rgba\(0, 0, 0, 0\)|transparent/.test(focused)) issues.push('doc: s1 ghost textarea should show a border on focus')
      await page.evaluate(() => document.activeElement && document.activeElement.blur())
    } else issues.push('doc: s1 ghost textarea not found')
    await auditStage(page, 's1')
    await snap(page, 'doc-s1')
    // 3) S2：默认单栏，「对照原稿」展开双栏
    await page.click('.wf-stage-node[data-stage="script_rewrite"] .wf-stage-title')
    await page.waitForTimeout(350)
    if (!(await page.locator('.wf-s2-split.is-ref-collapsed').count())) issues.push('doc: s2 should default to a single column')
    if (await page.locator('.wf-s2-pane.is-original:visible').count()) issues.push('doc: s2 original pane should be hidden by default')
    await snap(page, 'doc-s2')
    await auditStage(page, 's2')
    await page.locator('[data-testid="wf-s2-compare"]').click()
    await page.waitForTimeout(300)
    if (await page.locator('.wf-s2-split.is-ref-collapsed').count()) issues.push('doc: 对照原稿 should open the two-column layout')
    await snap(page, 'doc-s2-compare')
    await page.locator('[data-testid="wf-s2-compare"]').click()
    await page.waitForTimeout(200)
    // 4) S3：卡片悬停只有 重做/换图
    await page.click('.wf-stage-node[data-stage="asset_extraction"] .wf-stage-title')
    await page.waitForTimeout(400)
    const card = page.locator('.wf-asset-card').first()
    if (await card.count()) {
      await card.hover()
      await page.waitForTimeout(250)
      const labels = await card.locator('.wf-asset-overlay-btn:visible').allTextContents()
      const bad = labels.map((x) => x.trim()).filter((x) => !/^(重做|换图|生成)$/.test(x))
      if (!labels.length) issues.push('doc: s3 hover overlay shows no actions')
      if (bad.length) issues.push(`doc: s3 hover overlay has extra actions ${JSON.stringify(bad)}`)
      const cardText = (await card.innerText()) || ''
      if (/\bv\d+\b/.test(cardText) || /\d+\s*:\s*\d+/.test(cardText)) issues.push(`doc: s3 card leaks version/ratio badges: ${cardText.slice(0, 80)}`)
      await snap(page, 'doc-s3-hover')
    } else issues.push('doc: s3 asset card not found')
    await auditStage(page, 's3')
    // 5) S4：每镜一行摘要，「调整」展开原控件
    await page.click('.wf-stage-node[data-stage="storyboard"] .wf-stage-title')
    await page.waitForTimeout(400)
    const shotCards = await page.locator('.wf-shot-card').count()
    const summaries = await page.locator('.wf-shot-card .wf-shot-summary:visible').count()
    if (!shotCards) issues.push('doc: s4 has no shot cards')
    else if (summaries !== shotCards) issues.push(`doc: s4 should show one summary per shot, got ${summaries}/${shotCards}`)
    const firstShot = page.locator('.wf-shot-card').first()
    const selectsBefore = await firstShot.locator('select:visible').count()
    await firstShot.locator('[data-testid="wf-shot-adjust"]').click()
    await page.waitForTimeout(250)
    const selectsAfter = await firstShot.locator('select:visible').count()
    if (selectsAfter <= selectsBefore) issues.push(`doc: s4 「调整」 should reveal the original controls (${selectsBefore} → ${selectsAfter})`)
    await snap(page, 'doc-s4-adjust')
    await firstShot.locator('[data-testid="wf-shot-adjust"]').click()
    await auditStage(page, 's4')
    // 6) S5：镜头卡只剩画面、状态与两个动作
    await page.click('.wf-stage-node[data-stage="video_gen"] .wf-stage-title')
    await page.waitForTimeout(400)
    const reel = page.locator('.wf-reel-card').first()
    if (await reel.count()) {
      const reelText = (await reel.innerText()) || ''
      if (/¥/.test(reelText)) issues.push('doc: s5 reel card shows a price')
      if (/\bv\d+\b/.test(reelText)) issues.push('doc: s5 reel card shows version pills')
      if (await reel.locator('.wf-reel-prompt:visible, .wf-take-pills:visible').count()) issues.push('doc: s5 reel card shows prompt or version pills')
      await snap(page, 'doc-s5')
    } else issues.push('doc: s5 reel card not found')
    await auditStage(page, 's5')
    await page.close()
  }
  if (want('chain')) {
    const ALL = ['script_analysis', 'script_rewrite', 'asset_extraction', 'storyboard', 'video_gen']
    const scenario = ({ outputs, states, current, mode = 'gated', errors = {} }) => {
      const state = { outputs: { ...outputs }, states: { ...states }, current, errors: { ...errors } }
      const build = () => {
        const it = item('item-1', 0, '婆婆嫌我乱花钱', state.current, state.states, state.outputs, 'waiting_review')
        for (const [stage, message] of Object.entries(state.errors)) it.stageStates[stage].error = message
        return run({ items: [it], totalItems: 1, runMode: mode })
      }
      return { state, build }
    }
    const handlerFor = (sc, onPost = () => {}) => async ({ method, p, body }) => {
      if (/^\/api\/batch-workflow\/runs\/[^/]+(\/sync)?$/.test(p)) return { run: sc.build() }
      if (method === 'GET' && p === '/api/batch-workflow/runs') return { runs: [{ ...sc.build(), items: undefined }] }
      if (method === 'POST' && /\/items\/[^/]+\/review$/.test(p)) {
        const parsed = JSON.parse(body)
        sc.state.states[parsed.stage] = 'approved'
        onPost({ kind: 'review', body: parsed })
        return { run: sc.build(), item: sc.build().items[0] }
      }
      if (method === 'POST' && /\/items\/[^/]+\/step$/.test(p)) {
        const parsed = JSON.parse(body)
        sc.state.outputs[parsed.stage] = { script_rewrite: s2, asset_extraction: { ...s3, readyCount: 0, pendingCount: 6, items: s3.items.map((a) => ({ ...a, status: 'pending', imageUrl: null, materialId: null, versions: [] })) }, storyboard: s4, script_analysis: s1 }[parsed.stage]
        sc.state.states[parsed.stage] = 'waiting_review'
        delete sc.state.errors[parsed.stage]
        onPost({ kind: 'step', body: parsed })
        return { run: sc.build(), item: sc.build().items[0], outcome: 'completed' }
      }
      return null
    }
    const settle = (page) => page.waitForTimeout(900)
    const activeStageOf = (page) => page.locator('.wf-stage-node[aria-current="step"]').first().getAttribute('data-stage')
    const bar = (page) => ({
      primary: page.locator('[data-testid="wf-primary-action"]'),
      footnote: page.locator('.wf-action-bar-footnote'),
      summary: page.locator('[data-testid="wf-action-bar-summary"]'),
    })

    {
      const sc = scenario({ outputs: { script_analysis: s1 }, states: { script_analysis: 'waiting_review' }, current: 'script_analysis' })
      const posts = []
      const page = await open({ expert: false, handler: handlerFor(sc, (entry) => posts.push(entry)) })
      const { primary, footnote } = bar(page)
      await primary.waitFor({ timeout: 5000 })
      if ((await primary.getAttribute('data-chained')) !== 'true') issues.push('chain: 看懂 approve should be chained')
      if (!/改编/.test((await primary.textContent()) || '')) issues.push('chain: approve label should name 改编')
      if (!/¥0\.05/.test((await footnote.textContent().catch(() => '')) || '')) issues.push('chain: footnote should foretell the next stage cost')
      await snap(page, 'chain-s1-approve')
      await primary.click()
      await settle(page)
      if ((await activeStageOf(page)) !== 'script_rewrite') issues.push('chain: should land on 改编 after approving 看懂')
      const sent = posts.map((entry) => `${entry.kind}:${entry.body.stage}`)
      if (sent.join(',') !== 'review:script_analysis,step:script_rewrite') issues.push(`chain: expected review then step, got ${sent.join(',')}`)
      const toasts = await page.locator('.wf-toast').allInnerTexts()
      if (toasts.length !== 1 || !/已进入「改编」，正在生成/.test(toasts[0])) issues.push(`chain: expected exactly one 已进入 toast, got ${JSON.stringify(toasts)}`)
      await snap(page, 'chain-s2-landed')
      await page.close()
    }

    {
      const sc = scenario({ outputs: { script_analysis: s1, script_rewrite: s2 }, states: { script_analysis: 'waiting_review', script_rewrite: 'waiting_review' }, current: 'script_analysis' })
      const posts = []
      const page = await open({ expert: false, handler: handlerFor(sc, (entry) => posts.push(entry)) })
      const { primary } = bar(page)
      await primary.waitFor({ timeout: 5000 })
      if ((await primary.getAttribute('data-chained')) === 'true') issues.push('chain: must not chain into a stage that already has output')
      await primary.click()
      await settle(page)
      if (posts.some((entry) => entry.kind === 'step')) issues.push('chain: existing next-stage output must not be re-run')
      if ((await activeStageOf(page)) !== 'script_rewrite') issues.push('chain: should still jump to 改编')
      await page.close()
    }

    {
      const sc = scenario({ outputs: { script_analysis: s1, script_rewrite: s2, asset_extraction: s3, storyboard: s4 }, states: { script_analysis: 'approved', script_rewrite: 'approved', asset_extraction: 'approved', storyboard: 'waiting_review' }, current: 'storyboard' })
      const posts = []
      const page = await open({ expert: false, handler: handlerFor(sc, (entry) => posts.push(entry)) })
      const { primary, footnote } = bar(page)
      await primary.waitFor({ timeout: 5000 })
      if ((await primary.getAttribute('data-chained')) === 'true') issues.push('chain: 分镜 → 审片 must never chain')
      await primary.click()
      await settle(page)
      if (posts.some((entry) => entry.kind === 'step')) issues.push('chain: video generation must not auto-start')
      if ((await activeStageOf(page)) !== 'video_gen') issues.push('chain: should land on 审片')
      if (!/生成全部 6 镜/.test((await primary.textContent()) || '')) issues.push(`chain: 审片 button should read 生成全部 6 镜, got ${await primary.textContent()}`)
      if (!/¥18\.40/.test((await footnote.textContent().catch(() => '')) || '')) issues.push('chain: 审片 button needs a cost footnote')
      await snap(page, 'chain-s5-cost')
      await page.close()
    }

    {
      const sc = scenario({ outputs: { script_analysis: s1, script_rewrite: s2, asset_extraction: { ...s3, readyCount: 2, pendingCount: 4 } }, states: { script_analysis: 'approved', script_rewrite: 'approved', asset_extraction: 'waiting_review' }, current: 'asset_extraction' })
      const page = await open({ expert: false, handler: handlerFor(sc) })
      const { primary, footnote } = bar(page)
      await primary.waitFor({ timeout: 5000 })
      if ((await primary.getAttribute('data-kind')) !== 'generate_assets') issues.push('chain: 配图 with missing images should offer 出图')
      if (!/¥0\.78/.test((await footnote.textContent().catch(() => '')) || '')) issues.push('chain: 出图 button needs a cost footnote')
      await page.close()
    }

    {
      const sc = scenario({ outputs: { script_analysis: s1 }, states: { script_analysis: 'approved', script_rewrite: 'failed' }, current: 'script_rewrite', errors: { script_rewrite: 'Request timed out after 60s' } })
      const posts = []
      const page = await open({ expert: false, handler: handlerFor(sc, (entry) => posts.push(entry)) })
      const { primary, summary } = bar(page)
      await primary.waitFor({ timeout: 5000 })
      if (!(await page.locator('.wf-action-bar.is-error').count())) issues.push('error: action bar should switch to the error tone')
      if (((await summary.textContent()) || '').trim() !== '没成功：等太久了') issues.push(`error: summary should be human, got ${await summary.textContent()}`)
      if ((await primary.getAttribute('data-kind')) !== 'retry' || !/再试一次/.test((await primary.textContent()) || '')) issues.push('error: primary should be 再试一次')
      if (await page.locator('[data-testid="wf-secondary-action"]').count()) issues.push('error: 换一版 should be hidden on error')
      await snap(page, 'action-bar-error')
      await primary.click()
      await settle(page)
      if (!posts.some((entry) => entry.kind === 'step' && entry.body.stage === 'script_rewrite')) issues.push('error: retry should re-run the failed stage')
      await page.close()
    }

    {
      const running = { ...s3, readyCount: 2, pendingCount: 4 }
      const sc = scenario({ outputs: { script_analysis: s1, script_rewrite: s2, asset_extraction: running }, states: { script_analysis: 'approved', script_rewrite: 'approved', asset_extraction: 'running' }, current: 'asset_extraction' })
      const page = await open({ expert: false, handler: handlerFor(sc) })
      const { primary, summary } = bar(page)
      await primary.waitFor({ timeout: 5000 })
      if (!(await page.locator('[data-testid="wf-action-bar-progress"]').isVisible())) issues.push('progress: action bar should show the progress line')
      if (((await summary.textContent()) || '').trim() !== '配图中 2/6') issues.push(`progress: summary should count images, got ${await summary.textContent()}`)
      if (await page.locator('.wf-progress:visible').count()) issues.push('progress: stage .wf-progress bar should be hidden in simple mode')
      await snap(page, 'action-bar-progress')
      await page.close()
      const expert = await open({ expert: true, handler: handlerFor(sc) })
      if (await expert.locator('.wf-action-bar').isVisible()) issues.push('progress: expert mode must not show the action bar')
      await expert.close()
    }

    {
      const sc = scenario({ outputs: { script_analysis: s1, script_rewrite: s2 }, states: { script_analysis: 'approved', script_rewrite: 'waiting_review' }, current: 'script_rewrite' })
      const page = await open({ expert: false, handler: handlerFor(sc) })
      const secondary = page.locator('[data-testid="wf-secondary-action"]')
      await secondary.waitFor({ timeout: 5000 })
      if (await page.locator('.wf-stage-params-bar').count()) issues.push('regen: params bar should be closed until 换一版')
      await secondary.click()
      await page.waitForTimeout(400)
      if (!(await page.locator('.wf-stage-params-bar').isVisible())) issues.push('regen: 换一版 should open the adjust panel')
      const confirm = ((await page.locator('[data-testid="wf-regen-confirm"]').textContent()) || '').trim()
      if (!/按这个换一版/.test(confirm)) issues.push(`regen: confirm label should be 按这个换一版, got ${confirm}`)
      await snap(page, 'regen-open')
      await page.close()
    }

    {
      const sc = scenario({ outputs: { script_analysis: s1 }, states: { script_analysis: 'approved' }, current: 'script_rewrite' })
      const page = await open({ expert: false, handler: handlerFor(sc) })
      await page.locator('[data-testid="wf-primary-action"]').waitFor({ timeout: 5000 })
      if (await page.locator('[data-testid="wf-secondary-action"]').count()) issues.push('regen: no 换一版 without output')
      if (await page.locator('.wf-stage-params-bar').count()) issues.push('regen: simple mode hides the params bar before there is an output')
      await page.close()
    }

    {
      const sc = scenario({ outputs: { script_analysis: s1 }, states: { script_analysis: 'waiting_review' }, current: 'script_analysis', mode: 'auto' })
      const page = await open({ expert: false, handler: handlerFor(sc) })
      await page.locator('.wf-stage-node').first().waitFor({ timeout: 5000 })
      await page.waitForTimeout(300)
      if (await page.locator('.wf-action-bar').count()) issues.push('auto: action bar should stay hidden in auto mode')
      await page.close()
    }
  }
  if (want('student')) {
    const page = await open()
    for (const [i, stage] of stages.entries()) {
      await page.click(`.wf-stage-node[data-stage="${stage}"]`)
      await page.waitForTimeout(350)
      await snap(page, `student-s${i + 1}`)
    }
    const scroll = await page.$('.wf-workbench-scroll')
    if (scroll) {
      await page.click('.wf-stage-node[data-stage="video_gen"]')
      await page.waitForTimeout(200)
      await page.evaluate(() => { const el = document.querySelector('.wf-workbench-scroll'); if (el) el.scrollTop = 480 })
      await page.waitForTimeout(250)
      await snap(page, 'student-s5-full', { fullPage: false })
      const tweak = page.locator('.wf-reel-card button:has-text("单镜微调")').last()
      if (await tweak.count()) { await tweak.click(); await page.waitForTimeout(250); await snap(page, 'student-s5-reroll'); await tweak.click() }
      await page.evaluate(() => { const el = document.querySelector('.wf-workbench-scroll'); if (el) el.scrollTop = 0 })
    }
    for (const [stage, name] of [['script_analysis', 's1'], ['asset_extraction', 's3'], ['storyboard', 's4']]) {
      await page.click(`.wf-stage-node[data-stage="${stage}"] .wf-stage-title`)
      await page.waitForTimeout(250)
      await page.evaluate(() => { const el = document.querySelector('.wf-workbench-scroll'); if (el) el.scrollTop = 640 })
      await page.waitForTimeout(250)
      await snap(page, `student-${name}-scrolled`)
      await page.evaluate(() => { const el = document.querySelector('.wf-workbench-scroll'); if (el) el.scrollTop = 0 })
    }
    for (const [stage, name] of [['script_rewrite', 's2'], ['storyboard', 's4']]) {
      await page.click(`.wf-stage-node[data-stage="${stage}"] .wf-stage-title`)
      await page.waitForTimeout(250)
      const regen = page.locator('.wf-stage-toolbar button[aria-expanded]').first()
      if (await regen.count()) { await regen.click(); await page.waitForTimeout(250); await snap(page, `student-${name}-regen`); await regen.click() }
    }
    await page.click('.wf-stage-node[data-stage="script_rewrite"]')
    await page.locator('.wf-rail-item').nth(1).click().catch(() => {})
    await page.waitForTimeout(300)
    await snap(page, 'student-item2-s2')
    const modelTrigger = page.locator('.wf-model-trigger').first()
    if (await modelTrigger.count()) {
      await modelTrigger.click()
      await page.waitForTimeout(250)
      await snap(page, 'student-model-menu')
      await page.locator('.wf-model-menu-row').first().click()
      await page.waitForTimeout(300)
      await snap(page, 'student-model-config')
      await page.keyboard.press('Escape')
    }
    await page.close()
  }
  if (want('admin')) {
    const page = await open({ admin: true })
    await page.click('.wf-stage-node[data-stage="script_rewrite"] .wf-stage-title')
    await page.waitForTimeout(300)
    await snap(page, 'admin-s2')
    const dock = page.getByRole('button', { name: /调优/ }).first()
    if (await dock.count()) { await dock.click(); await page.waitForTimeout(500); await snap(page, 'admin-dock') }
    await page.close()
  }
  if (want('dark')) {
    const darkSimple = await open({ theme: 'dark', expert: false })
    await darkSimple.locator('.wf-action-bar').waitFor({ timeout: 5000 })
    await darkSimple.click('.wf-stage-node[data-stage="asset_extraction"] .wf-stage-title')
    await darkSimple.waitForTimeout(300)
    await snap(darkSimple, 'dark-simple-s3')
    await darkSimple.click('.wf-stage-node[data-stage="video_gen"] .wf-stage-title')
    await darkSimple.waitForTimeout(300)
    await snap(darkSimple, 'dark-simple-s5')
    await darkSimple.close()
    const page = await open({ theme: 'dark' })
    await snap(page, 'dark-s5')
    for (const [i, stage] of stages.entries()) {
      if (i === 4) continue
      await page.click(`.wf-stage-node[data-stage="${stage}"] .wf-stage-title`)
      await page.waitForTimeout(300)
      await snap(page, `dark-s${i + 1}`)
    }
    await page.close()
  }
  if (want('cost')) {
    for (const theme of ['light', 'dark']) {
      const page = await open({ theme })
      const trigger = page.locator('.wf-cost-trigger')
      await trigger.waitFor({ timeout: 5000 })
      await trigger.click()
      await page.waitForTimeout(250)
      await snap(page, `cost-popover-${theme}`)
      await page.keyboard.press('Escape')
      await page.mouse.click(700, 18)
      await page.click('.wf-stage-node[data-stage="asset_extraction"] .wf-stage-title')
      await page.waitForTimeout(300)
      await snap(page, `cost-s3-${theme}`)
      await page.click('.wf-stage-node[data-stage="video_gen"] .wf-stage-title')
      await page.waitForTimeout(300)
      await snap(page, `cost-s5-${theme}`)
      await page.close()
    }
  }
  if (want('progress')) {
    const page = await open({ theme: 'light' })
    await page.click('.wf-stage-node[data-stage="storyboard"] .wf-stage-title')
    await page.waitForTimeout(300)
    const regen = page.locator('.wf-stage-toolbar button[aria-expanded]').first()
    await regen.click()
    await page.waitForTimeout(250)
    await page.locator('button:has-text("按此设置重新")').first().click()
    await page.waitForTimeout(2500)
    await snap(page, 'progress-s4-running')
    await page.close()
  }
  if (want('empty')) {
    const video = { name: '同款口播.mp4', mimeType: 'video/mp4', buffer: Buffer.from('x') }
    const posts = []
    const page = await open({ empty: true, posts })
    await snap(page, 'empty')
    if (await page.locator('.wf-empty-desc, .wf-empty-steps').count()) issues.push('empty: description / step list should be gone')
    if (!(await page.locator('[data-testid="wf-source-input"]').count())) issues.push('empty: source input missing')
    const heroText = ((await page.locator('.wf-empty-hero').innerText()) || '').replace(/\s/g, '')
    if (!heroText.includes('看懂→改编→配图→分镜→审片')) issues.push(`empty: verb line missing: ${heroText}`)
    await page.locator('[data-testid="wf-source-file"]').setInputFiles(video)
    await page.locator('[data-testid="wf-create-modal"]').waitFor({ timeout: 5000 })
    await page.waitForTimeout(300)
    await snap(page, 'create-modal')
    const nameValue = await page.locator('[data-testid="wf-create-modal"] input.wf-input').first().inputValue()
    if (nameValue !== '同款口播') issues.push(`create modal: name should follow the video, got ${nameValue}`)
    if (await page.locator('[data-testid="wf-create-modal"] select').count()) issues.push('create modal: single project should not show 存到 / extra selects before 更多选项')
    await page.locator('.wf-modal .wf-disclosure').first().click()
    await page.waitForTimeout(200)
    await snap(page, 'create-modal-more')
    await page.locator('[data-testid="wf-create-submit"]').click()
    await page.waitForTimeout(500)
    const created = posts.find((entry) => entry.path === '/api/projects')
    if (!created) issues.push('create modal: POST /api/projects not sent')
    else if (!created.body.includes('sourceVideoMaterialId') || !created.body.includes('mat-1')) issues.push('create modal: video seed missing from the payload')
    await page.close()

    const projectPosts = []
    const inProject = await open({ empty: true, project: 'proj-1', posts: projectPosts })
    await inProject.locator('[data-testid="wf-source-file"]').setInputFiles(video)
    await inProject.waitForTimeout(800)
    if (await inProject.locator('[data-testid="wf-create-modal"]').count()) issues.push('empty(project): should create directly without a modal')
    const runPost = projectPosts.find((entry) => entry.path === '/api/batch-workflow/runs')
    if (!runPost) issues.push('empty(project): POST /api/batch-workflow/runs not sent')
    else if (!runPost.body.includes('"sourceType":"video"') || !runPost.body.includes('mat-1')) issues.push('empty(project): run payload misses the video seed')
    await inProject.close()

    const main = await open({ expert: false })
    await main.locator('[data-testid="wf-more-menu-trigger"]').click()
    await main.locator('[data-testid="wf-more-add"]').click()
    await main.locator('[data-testid="wf-add-item-modal"]').waitFor({ timeout: 5000 })
    await snap(main, 'add-item-modal')
    if (!(await main.locator('[data-testid="wf-add-item-submit"]').isDisabled())) issues.push('add item: 加入 should be disabled without a source')
    if (await main.locator('[data-testid="wf-add-item-modal"] .wf-param-pills').count()) issues.push('add item: 输入方式 pills should be gone')
    await main.close()
  }
  if (want('narrow')) {
    const page = await open({ viewport: { width: 1180, height: 760 } })
    await snap(page, 'narrow-s5')
    for (const [i, stage] of stages.entries()) {
      if (i === 4) continue
      await page.click(`.wf-stage-node[data-stage="${stage}"]`)
      await page.waitForTimeout(300)
      await snap(page, `narrow-s${i + 1}`)
    }
    await page.close()
  }
} finally {
  await browser.close()
  server.close()
}
console.log(JSON.stringify({ shots: shots.map((file) => path.relative(root, file)), issues }, null, 2))
