// Local-only rendering of the real S4 component. No API, model, database or media generation.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import postcss from 'postcss'
import tailwind from '@tailwindcss/postcss'
import { build } from 'esbuild'
import path from 'node:path'
const root=process.cwd()
const bundle=await build({entryPoints:['tests/browser/s4-pacing.fixture.tsx'],bundle:true,write:false,outdir:'/fixture',jsx:'automatic',platform:'browser',alias:{'@':path.join(root,'src'),'next-intl':path.join(root,'tests/browser/stubs/next-intl.ts'),'next-auth/react':path.join(root,'tests/browser/stubs/next-auth-react.ts')},define:{'process.env':'{}','process.env.NODE_ENV':'"development"'}})
const js=bundle.outputFiles.find(f=>f.path.endsWith('.js')).contents
const css=bundle.outputFiles.find(f=>f.path.endsWith('.css'))?.contents??''
const globalPath=path.join(root,'src/app/globals.css')
const globalCss=(await postcss([tailwind()]).process(await readFile(globalPath,'utf8'),{from:globalPath})).css
const server=createServer((req,res)=>{
  if(req.url?.startsWith('/api/')) {res.writeHead(403);return res.end('Fixture refuses all API calls')}
  if(req.url==='/fixture.js') {res.setHeader('Content-Type','text/javascript');return res.end(js)}
  if(req.url==='/fixture.css') {res.setHeader('Content-Type','text/css');return res.end(css)}
  if(req.url==='/global.css') {res.setHeader('Content-Type','text/css');return res.end(globalCss)}
  res.setHeader('Content-Type','text/html');res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/global.css"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script src="/fixture.js"></script></html>')
})
server.listen(Number(process.env.S4_FIXTURE_PORT||43174),'127.0.0.1',()=>console.log('S4 fixture http://127.0.0.1:'+server.address().port))
