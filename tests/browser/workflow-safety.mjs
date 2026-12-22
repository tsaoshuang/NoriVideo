import assert from 'node:assert/strict'

// BW_ONLY=workflow-safety node tests/browser/batch-workflow-ui.browser.mjs
export async function checkWorkflowSafety({ open, run, fullItem, snapshot, asset, skills }) {
  const item = structuredClone(fullItem)
  const out = item.stageOutputs
  out.script_analysis.chapters = Array.from({ length: 80 }, (_, i) => ({ chapterIndex: i + 1, title: `章节${i + 1}`, timecode: '00:00' }))
  const list = out.asset_extraction.items
  list.splice(4, 1, asset('blank', 'prop', '空资产', '', '', 'pending'))
  list.push(asset('ref', 'location', '场景反打', '', '', 'pending', { referenceImageUrl: 'ref' }))
  const skill = { ...skills.find(s => s.stage === 'storyboard'), stage: 'storyboard', id: 'stored', slug: 'stored', version: 2,
    persistedPackage: true, packageOrigin: 'stored', supportsRefinement: true, skillPackage: undefined }
  item.stageStates.storyboard.status = 'waiting_review'
  const templateSnapshot = { ...snapshot, stages: snapshot.stages.map(s => s.stage === 'storyboard'
    ? { ...s, skillId: skill.id, skillSlug: skill.slug, gateMode: 'manual_review' } : s) }
  const model = run({ items: [item], templateSnapshot })
  templateSnapshot.stageParams = {storyboard:{maxShotDurationSec:45,boardMode:'director'}}
  model.modelConfig = {...model.modelConfig,videoInputMode:'text',videoModelKey:'nori::seedance-pro'}
  out.storyboard.shots.forEach(shot=>{shot.inputMode='text'})
  const posts = []
  const page = await open({ posts, handler: ({ p, method, body }) => {
    if (p === '/api/frameos/generation-config') return {videoModels:[{modelKey:'nori::seedance-pro',name:'Seedance Pro',available:true,configured:true,options:{durationOptions:[4,5,6,8,10,12,45]}}]}
    if (p.endsWith('/skills')) return { skills: [skill, ...skills] }
    if (p.endsWith('/runs')) return { runs: [model] }
    if (p.endsWith('/run-1') || p.endsWith('/sync')) return { run: model }
    if (method === 'POST' && p.endsWith('/assets') && JSON.parse(body).action === 'delete_imageless') {
      assert.deepEqual(JSON.parse(body), { action: 'delete_imageless', assetItemIds: ['blank'], confirmed: true, expectedRevision: 3 })
      out.asset_extraction.items = list.filter(a => a.id !== 'blank')
      item.revision++
      return { run: model, removed: 1 }
    }
  } })
  page.setDefaultTimeout(4000)
  const stage = name => page.locator(`.wf-stage-node[data-stage="${name}"]`).click()
  await stage('script_rewrite')
  await page.getByRole('button', { name: '重新洗稿', exact: true }).first().click()
  const chapters = page.locator('.wf-chapter-range')
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 820 })
    const last = chapters.getByText('第80章', { exact: true })
    await last.click()
    assert.equal(await last.getAttribute('aria-pressed'), 'true')
    assert.equal(await chapters.locator('button').count(), 81)
    assert.ok(await chapters.evaluate(el => {
      const pills = el.querySelector('.wf-param-pills')
      const parent = el.closest('.wf-stage-params-bar').getBoundingClientRect()
      const button = pills.lastElementChild.getBoundingClientRect()
      return pills.scrollWidth <= pills.clientWidth + 1 && button.right <= Math.min(parent.right, innerWidth) + 1 &&
        button.left >= Math.max(0, parent.left) - 1 && document.documentElement.scrollWidth <= innerWidth + 1
    }), `chapter overflow at ${width}`)
    await chapters.getByText('整剧', { exact: true }).click()
    assert.equal(await last.getAttribute('aria-pressed'), 'false')
    console.log('chapters', width, 'passed')
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await stage('asset_extraction')
  const cleanup = page.getByTestId('wf-clean-imageless')
  const dialog = page.getByRole('alertdialog')
  await cleanup.click()
  assert.match(await dialog.innerText(), /无法撤销/)
  await dialog.getByText('取消', { exact: true }).click()
  assert.equal(posts.filter(p => p.path.endsWith('/assets')).length, 0)
  await cleanup.click()
  await dialog.getByText('确认删除 1 个').click()
  await page.waitForFunction(() => document.querySelector('[data-testid="wf-clean-imageless"]')?.textContent.includes('· 0'))
  assert.equal(posts.filter(p => p.path.endsWith('/assets')).length, 1)
  assert.equal(await page.getByTestId('wf-asset-reverse-angle').count(), 1)
  console.log('cleanup cancel/confirm and manual reverse passed')
  await stage('storyboard')
  const requests = []
  const secondPass = []
  await page.route('**/items/item-1/step', route => {
    const payload = route.request().postDataJSON()
    const opts = payload.stageParamsOverride
    if (opts.packageAgentV2?.refine || opts.refinementChange) {
      secondPass.push(payload)
      if (opts.packageAgentV2) {
        const shot = out.storyboard.shots[0]
        out.refinements = [{ id:'test-batch', source:structuredClone(out.storyboard), createdAt:new Date().toISOString(), finished:true,
          entries:[{id:shot.shotId,status:'ready',prompt:'测试候选'}] }]
      } else out.storyboard.shots[0].videoPrompt = '测试候选'
      item.revision++
      return route.fulfill({status:200,json:{run:model,item}})
    }
    requests.push(payload)
    return route.fulfill({ status: 403, json: { error: { message: '执行设置被拒绝', code: 'FORBIDDEN' } } })
  })
  const auto = page.getByLabel(/生成后精细化/).first()
  assert.equal(await auto.isChecked(), false)
  await page.locator('summary').filter({hasText:'视频提示词精细化'}).click()
  await page.getByLabel('精细化补充要求').fill('保留机位')
  await page.getByText('单镜精细化',{exact:true}).first().click()
  await dialog.getByText('确认',{exact:true}).click()
  await page.locator('summary').filter({hasText:'已就绪'}).first().click()
  await page.getByText('应用候选',{exact:true}).click()
  await dialog.getByText('确认',{exact:true}).click()
  await page.getByText('恢复原稿',{exact:true}).waitFor()
  const panel = page.locator('details').filter({has:page.getByLabel('精细化补充要求')}).last()
  for (const i of [0,1]) await panel.locator('input[type=checkbox]').nth(i).check()
  await page.getByText(/精细化所选/).click()
  const batchResponse = page.waitForResponse(r=>r.url().endsWith('/step'))
  await dialog.getByText('确认',{exact:true}).click()
  await batchResponse
  assert.deepEqual(secondPass.map(p=>p.stageParamsOverride.packageAgentV2?.limit ?? p.stageParamsOverride.refinementChange.action),[1,'apply',2])
  assert.ok(secondPass.every(p=>!p.skillIdOverride && Number.isInteger(p.expectedRevision)))
  assert.equal(secondPass[0].stageParamsOverride.packageAgentV2.refine.note,'保留机位')
  await auto.check()
  await page.getByTestId('wf-s4-regenerate').click()
  await dialog.getByText('确认按量生成').click()
  await page.getByText(/执行失败：/).first().waitFor()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].stageParamsOverride.maxShotDurationSec,45)
  assert.equal(requests[0].stageParamsOverride.packageAgentV2.autoRefine, true)
  assert.equal(requests[0].stageParamsOverride.packageAgentV2.smart, true)
  assert.equal(requests[0].stageParamsOverride.packageAgentV2.planBoard, true)
  assert.equal(requests[0].stageParamsOverride.packageAgentV2.parallelScenes, true)
  assert.equal(await page.getByText('重试保存').count(), 0)
  console.log('member S4 and execution error passed')
  await page.route('**/items/item-1/review', route => route.fulfill({ status: 400, json: { error: { message: '草稿保存被拒绝', code: 'INVALID_PARAMS' } } }))
  await page.getByTestId('wf-s4-bottom-add-shot').click()
  await page.getByTestId('wf-s4-regenerate').click()
  await dialog.getByText('保存并重跑').click()
  await page.getByText('重试保存').click()
  await page.getByText(/有未保存修改/).first().waitFor()
  assert.equal(requests.length, 1)
  console.log('failed save retained edits and retry did not run a step')
  await page.close()
}
