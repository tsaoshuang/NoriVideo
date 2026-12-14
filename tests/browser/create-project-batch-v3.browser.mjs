// 独立浏览器验证：v3 创建作品弹窗（来源优先、自动命名、单个「创建」）。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, readFile } from 'node:fs/promises'
import postcss from 'postcss'
import tailwindcss from '@tailwindcss/postcss'
import { createServer } from 'node:http'
import path from 'node:path'
import { build } from 'esbuild'

const tools = createRequire(path.join(process.env.NORI_BROWSER_TOOLS_DIR || process.cwd(), 'package.json'))
const { chromium } = tools('playwright-core')
const root = process.cwd()
const artifacts = path.join(root, 'test-results/create-project-batch-v3')
await mkdir(artifacts, { recursive: true })

const bundle = await build({
  entryPoints: ['tests/browser/create-project-dialog.fixture.tsx'],
  bundle: true,
  write: false,
  outdir: '/fixture.js',
  jsx: 'automatic',
  platform: 'browser',
  external: ['tailwindcss'],
  alias: { '@': path.join(root, 'src') },
  define: { 'process.env.NODE_ENV': '"development"', 'process.env': '{}' },
})
const script = bundle.outputFiles.find((file) => file.path.endsWith('.js'))?.contents
const bundleCss = bundle.outputFiles.find((file) => file.path.endsWith('.css'))?.text
const globalCss = await readFile('src/app/globals.css', 'utf8')
const css = bundleCss && (await postcss([tailwindcss()]).process(`${globalCss}\n${bundleCss}`, { from: path.join(root, 'src/app/globals.css'), map: false })).css
assert.ok(script && css, 'fixture bundle must contain JavaScript and CSS')

const server = createServer((request, response) => {
  if (request.url === '/fixture.js') {
    response.setHeader('Content-Type', 'text/javascript')
    response.end(script)
    return
  }
  if (request.url === '/fixture.css') {
    response.setHeader('Content-Type', 'text/css')
    response.end(css)
    return
  }
  response.setHeader('Content-Type', 'text/html')
  response.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script src="/fixture.js"></script>')
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.NORI_CHROME_EXECUTABLE || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
})
const page = await browser.newPage({ viewport: { width: 1402, height: 970 } })
await page.route('**/api/**', async (route) => {
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ scripts: [], candidates: [] }) })
})

try {
  page.on('pageerror', (error) => console.error('pageerror', error.message))
  page.on('console', (message) => { if (message.type() === 'error') console.error('console', message.text()) })
  await page.goto(`${base}/?theme=${process.env.BW_THEME || 'light'}`, { waitUntil: 'domcontentloaded' })
  const dialog = page.getByRole('dialog', { name: '创建作品' })
  await dialog.waitFor({ state: 'visible', timeout: 15_000 })
  await page.screenshot({ path: path.join(artifacts, '01-default.png'), fullPage: true })

  assert.equal(await dialog.locator('[data-testid="wf-source-input"]').count(), 1, '默认进入来源输入')
  assert.equal(await dialog.getByRole('button', { name: '创建', exact: true }).count(), 1, '只有一个主按钮「创建」')
  assert.equal(await dialog.getByText('下一步').count(), 0, '不再有分步')
  const nameValue = await dialog.locator('input[required]').first().inputValue()
  assert.match(nameValue, /^新视频 \d{2}-\d{2} \d{2}:\d{2}$/, '名称自动生成')

  const metrics = await dialog.evaluate((element) => {
    const body = element.querySelector('.create-project-body')
    return { dialogHeight: element.getBoundingClientRect().height, scroll: body ? body.scrollHeight - body.clientHeight : -1, viewport: window.innerHeight }
  })
  assert.ok(metrics.scroll <= 1, '默认状态一屏内无需滚动')

  await dialog.getByTestId('wf-source-script').click()
  await page.screenshot({ path: path.join(artifacts, '02-script.png'), fullPage: true })
  await dialog.getByTestId('wf-source-script-input').fill('【客厅·傍晚】\n林晚推门而入')
  assert.equal(await dialog.locator('input[required]').first().inputValue(), '客厅·傍晚', '名称跟随剧本首行')

  await dialog.getByText('更多选项').click()
  await page.screenshot({ path: path.join(artifacts, '03-more.png'), fullPage: true })

  await dialog.getByRole('button', { name: '创建', exact: true }).click()
  const created = JSON.parse(await page.getByLabel('创建结果').innerText())
  assert.equal(created.creationMode, 'batch_workflow')
  assert.equal(created.name, '客厅·傍晚')
  assert.ok(created.batchWorkflow, 'batchWorkflow payload')

  console.log(JSON.stringify({ ok: true, metrics, artifacts }, null, 2))
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
}
