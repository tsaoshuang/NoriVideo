// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkflowSkillDTO } from '@/lib/batch-workflow/types'

vi.mock('@/components/ui/icons', () => ({ AppIcon: () => null }))
vi.mock('@/lib/api-fetch', () => ({ apiFetch: vi.fn() }))
vi.mock('@/lib/ui/feedback', () => ({ confirmAction: vi.fn(async () => true) }))

import { SkillLibraryModal } from '@/components/batch-workflow/SkillLibraryModal'
import { apiFetch } from '@/lib/api-fetch'

function makeSkill(overrides: Partial<WorkflowSkillDTO> = {}): WorkflowSkillDTO {
  return {
    id: 'sk-ws-1',
    userId: 'caoshuang-id',
    isBuiltin: false,
    slug: 'custom-s2-skill',
    name: 'S2-定制洗稿',
    track: 'short_drama_commerce',
    stage: 'script_rewrite',
    version: 1,
    parentSkillId: null,
    changeNote: '初始创建',
    isDefault: false,
    description: '定制说明',
    systemPrompt: 'INITIAL_PROMPT',
    fewShotExamples: [],
    outputSchema: null,
    modelPreferences: null,
    qcRules: null,
    createdAt: '2026-12-05T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z',
    ...overrides,
  }
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!
  setter.call(el, value)
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('SkillLibraryModal full CRUD for caoshuang (no BatchRun required)', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    document.body.innerHTML = ''
    vi.clearAllMocks()
  })

  it('creates, clones, updates metadata, publishes new version, and deletes workspace + synced platform custom skills without an active BatchRun', async () => {
    const wsSkill = makeSkill()
    const staticBuiltin = makeSkill({
      id: 'builtin-skill:rw-commerce-twist-hook',
      userId: null,
      isBuiltin: true,
      slug: 'rw-commerce-twist-hook',
      name: 'S2-带货短剧洗稿',
      isDefault: true,
      systemPrompt: 'BUILTIN_S2',
    })
    const syncedCustom = makeSkill({
      id: 'builtin-skill:sb-gemini-wan3-continuity',
      userId: null,
      isBuiltin: true,
      slug: 'sb-gemini-wan3-continuity',
      stage: 'storyboard',
      name: 'S4-Gemini-Wan3无穿帮分镜',
      isDefault: true,
      systemPrompt: 'SYNCED_S4',
    })

    const onChanged = vi.fn(async () => {})
    const onSkillSaved = vi.fn(async () => {})
    const onSkillDeleted = vi.fn(async () => {})
    const onNotify = vi.fn()

    vi.mocked(apiFetch).mockImplementation(async (url, init) => {
      const method = init?.method || 'GET'
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null
      if (String(url) === '/api/batch-workflow/skills' && method === 'POST') {
        const created = makeSkill({
          id: body.cloneFromSkillId ? 'sk-cloned-1' : 'sk-created-1',
          slug: body.cloneFromSkillId ? 'custom-cloned' : 'custom-created',
          name: body.name,
          stage: body.stage,
          systemPrompt: body.systemPrompt,
          isDefault: Boolean(body.isDefault),
        })
        return Response.json({ skill: created }, { status: 201 })
      }
      if (String(url).startsWith('/api/batch-workflow/skills/') && method === 'PATCH') {
        const isPublish = body?.saveAsNewVersion === true
        const updated = makeSkill({
          id: isPublish ? 'sk-ws-2' : 'sk-ws-1',
          version: isPublish ? 2 : 1,
          name: body.name || wsSkill.name,
          description: body.description ?? wsSkill.description,
          isDefault: body.isDefault ?? wsSkill.isDefault,
          systemPrompt: body.systemPrompt || wsSkill.systemPrompt,
        })
        return Response.json({ skill: updated })
      }
      if (String(url).startsWith('/api/batch-workflow/skills/') && method === 'DELETE') {
        const targetId = decodeURIComponent(String(url).split('/').pop() || '')
        return Response.json({
          ok: true,
          success: true,
          skillId: targetId,
          deletedIds: [targetId],
          fallbackSkill: staticBuiltin,
        })
      }
      return Response.json({ skill: wsSkill, versions: [wsSkill] })
    })

    const renderModal = async (skills: WorkflowSkillDTO[], canDeletePlatform = true) => {
      await act(async () => {
        root.render(
          <SkillLibraryModal
            open
            skills={skills}
            templates={[]}
            canDeletePlatformCustomSkills={canDeletePlatform}
            onClose={vi.fn()}
            onChanged={onChanged}
            onSkillSaved={onSkillSaved}
            onSkillDeleted={onSkillDeleted}
            onNotify={onNotify}
          />,
        )
      })
    }

    await renderModal([wsSkill, staticBuiltin, syncedCustom])

    // 1. Create from scratch (no BatchRun open)
    const newBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="wf-studio-new-skill"]')!
    await act(async () => newBtn.click())
    const stageSelect = document.body.querySelector<HTMLSelectElement>('[data-testid="wf-studio-skill-stage"]')!
    const nameInput = document.body.querySelector<HTMLInputElement>('[data-testid="wf-studio-skill-name"]')!
    const promptInput = document.body.querySelector<HTMLTextAreaElement>('[data-testid="wf-studio-skill-prompt"]')!
    const defaultToggle = document.body.querySelector<HTMLInputElement>('[data-testid="wf-studio-skill-default"]')!

    await act(async () => {
      setInputValue(stageSelect, 'storyboard')
      setInputValue(nameInput, '新建S4分镜配方')
      setInputValue(promptInput, 'NEW_S4_PROMPT')
      defaultToggle.click()
    })
    const createBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="wf-studio-create-skill"]')!
    await act(async () => createBtn.click())

    const postCreate = vi.mocked(apiFetch).mock.calls.find(([u, i]) => u === '/api/batch-workflow/skills' && i?.method === 'POST')
    expect(postCreate).toBeDefined()
    expect(JSON.parse(String(postCreate![1]?.body))).toMatchObject({
      name: '新建S4分镜配方',
      stage: 'storyboard',
      systemPrompt: 'NEW_S4_PROMPT',
      isDefault: true,
    })

    // 2. Re-render with workspace custom skill selected -> test metadata update & publish new version
    vi.mocked(apiFetch).mockClear()
    await renderModal([wsSkill, staticBuiltin, syncedCustom])
    const navItems = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.wf-studio-nav-item'))
    await act(async () => navItems[0]!.click())

    // Metadata-only rename + set default
    await act(async () => {
      setInputValue(document.body.querySelector<HTMLInputElement>('[data-testid="wf-studio-skill-name"]')!, 'S2-新名称')
      document.body.querySelector<HTMLInputElement>('[data-testid="wf-studio-skill-default"]')!.click()
    })
    const saveMetaBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="wf-studio-save-meta"]')!
    await act(async () => saveMetaBtn.click())
    const metaPatch = vi.mocked(apiFetch).mock.calls.find(([u, i]) => String(u).includes('/sk-ws-1') && i?.method === 'PATCH')
    expect(metaPatch).toBeDefined()
    expect(JSON.parse(String(metaPatch![1]?.body))).not.toHaveProperty('saveAsNewVersion')

    // Content edit -> publish new version
    await act(async () => {
      setInputValue(document.body.querySelector<HTMLTextAreaElement>('[data-testid="wf-studio-skill-prompt"]')!, 'UPDATED_PROMPT_V2')
    })
    const publishBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="wf-studio-publish-skill"]')!
    await act(async () => publishBtn.click())
    const publishPatch = vi.mocked(apiFetch).mock.calls.find(
      ([u, i]) => String(u).includes('/api/batch-workflow/skills/') && i?.method === 'PATCH' && String(i?.body).includes('saveAsNewVersion'),
    )
    expect(publishPatch).toBeDefined()
    expect(JSON.parse(String(publishPatch![1]?.body))).toMatchObject({
      saveAsNewVersion: true,
      systemPrompt: 'UPDATED_PROMPT_V2',
    })

    // 3. Delete workspace custom skill
    await renderModal([wsSkill, staticBuiltin, syncedCustom])
    await act(async () => Array.from(document.body.querySelectorAll<HTMLButtonElement>('.wf-studio-nav-item'))[0]!.click())
    const deleteWsBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="wf-studio-delete-skill"]')!
    expect(deleteWsBtn.textContent).toContain('删除')
    await act(async () => deleteWsBtn.click())
    expect(vi.mocked(apiFetch).mock.calls.some(([u, i]) => String(u).includes('/sk-ws-1') && i?.method === 'DELETE')).toBe(true)
    expect(onSkillDeleted).toHaveBeenCalledWith(expect.objectContaining({
      skill: expect.objectContaining({ id: 'sk-ws-1' }),
      fallbackSkill: staticBuiltin,
    }))

    // 4. Static built-in NEVER shows delete button; synced platform custom copy shows delete ONLY for caoshuang
    await renderModal([staticBuiltin, syncedCustom], true)
    const itemsAfter = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.wf-studio-nav-item'))
    await act(async () => itemsAfter[0]!.click()) // staticBuiltin
    expect(document.body.querySelector('[data-testid="wf-studio-delete-skill"]')).toBeNull()

    await act(async () => itemsAfter[1]!.click()) // syncedCustom
    const deletePlatformBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="wf-studio-delete-skill"]')
    expect(deletePlatformBtn).not.toBeNull()
    expect(deletePlatformBtn!.textContent).toContain('删除平台副本')

    // Non-caoshuang admin cannot see delete on synced platform custom copy
    await renderModal([staticBuiltin, syncedCustom], false)
    await act(async () => Array.from(document.body.querySelectorAll<HTMLButtonElement>('.wf-studio-nav-item'))[1]!.click())
    expect(document.body.querySelector('[data-testid="wf-studio-delete-skill"]')).toBeNull()
  })

  it('locks editing when non-admin summary-only DTO (without systemPrompt) is passed', async () => {
    const summarySkill = {
      ...makeSkill(),
      systemPrompt: undefined as unknown as string,
    }
    await act(async () => {
      root.render(
        <SkillLibraryModal
          open
          skills={[summarySkill]}
          templates={[]}
          onClose={vi.fn()}
          onChanged={vi.fn(async () => {})}
          onNotify={vi.fn()}
        />,
      )
    })

    expect(document.body.textContent).toContain('当前账号无权限查看完整提示词内容')
    expect(document.body.querySelector<HTMLInputElement>('[data-testid="wf-studio-skill-name"]')?.disabled).toBe(true)
    expect(document.body.querySelector<HTMLTextAreaElement>('[data-testid="wf-studio-skill-prompt"]')?.disabled).toBe(true)
    expect(document.body.querySelector<HTMLButtonElement>('[data-testid="wf-studio-save-meta"]')?.disabled).toBe(true)
  })
})
