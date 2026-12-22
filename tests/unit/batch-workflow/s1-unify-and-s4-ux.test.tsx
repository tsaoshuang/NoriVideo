// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { deflateSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { extractScriptTextFromFile } from '@/lib/script-file-extract'
import {
  buildS1TextScriptSystemPrompt,
  splitScriptTextIntoChunks,
  standardizePastedScriptWithLlm,
  tryFastMapExemptScript,
} from '@/lib/batch-workflow/s1-text-script'
import { buildOriginalScriptFromPastedText, type BatchItemDTO, type WorkflowSkillDTO } from '@/lib/batch-workflow/types'
import { separateBoardScenes } from '@/lib/batch-workflow/executor'
import { PackageStageControl } from '@/components/batch-workflow/PackageStageControl'
import type { ExecutionControl } from '@/components/batch-workflow/ExecutionBar'

function makeSamplePdfBuffer(text: string): Buffer {
  const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
  const contentStream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`
  const compressed = deflateSync(Buffer.from(contentStream, 'latin1'))
  return Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length ' + compressed.length + ' /Filter /FlateDecode >>\nstream\n', 'latin1'),
    compressed,
    Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1'),
  ])
}

describe('extractScriptTextFromFile', () => {
  it('extracts .txt, .md, .srt and compressed text-based .pdf files', async () => {
    const txtFile = new File(['第一场｜夜晚·出租屋\n小林：工资怎么还没到账？'], 'ep1.txt', { type: 'text/plain' })
    expect(await extractScriptTextFromFile(txtFile)).toContain('第一场｜夜晚·出租屋')

    const srtFile = new File(['1\n00:00:00,000 --> 00:00:03,000\n小林：快走！'], 'ep1.srt', { type: 'text/plain' })
    expect(await extractScriptTextFromFile(srtFile)).toContain('小林：快走！')

    const pdfBuf = makeSamplePdfBuffer('Scene 1 - Office - Day')
    const pdfFile = new File([new Uint8Array(pdfBuf)], 'ep1.pdf', { type: 'application/pdf' })
    expect(await extractScriptTextFromFile(pdfFile)).toContain('Scene 1 - Office - Day')
  })

  it('rejects unsupported extensions', async () => {
    const bad = new File(['binary'], 'ep1.exe', { type: 'application/octet-stream' })
    await expect(extractScriptTextFromFile(bad)).rejects.toThrow('仅支持导入')
  })
})

describe('S1 text-script standardization pipeline', () => {
  it('builds S1 text prompt sharing speaker enums without video-frame lip-sync rules', () => {
    const prompt = buildS1TextScriptSystemPrompt()
    expect(prompt).toContain('dialogueLines')
    expect(prompt).toContain('inner_monologue')
    expect(prompt).toContain('estimatedDurationSec')
    expect(prompt).not.toContain('明确同步说话口型和真实声源')
  })

  it('standardizes pasted script via LLM, preserves fullScriptText verbatim, and strips fabricated timecodes', async () => {
    const rawScript = '第一场｜夜晚·出租屋\n小林盯着手机屏幕。\n小林：工资怎么还没到账？'
    const callLlmJson = vi.fn(async () => ({
      modelKey: 'mock::flash',
      json: {
        title: '没有到账的工资',
        summary: '小林在出租屋发现工资未到账',
        estimatedDurationSec: 18,
        characters: [{ name: '小林', role: '主角', traits: '焦急', visualNote: '灰卫衣' }],
        locations: [{ name: '出租屋', description: '昏暗狭小卧室' }],
        props: [{ name: '手机', description: '屏幕发亮' }],
        beats: [
          {
            beatIndex: 1,
            startSec: 0,
            endSec: 8,
            timecode: '00:00 - 00:08',
            location: '出租屋',
            sceneHeading: '第一场｜夜晚·出租屋',
            visualAction: '小林盯着手机屏幕',
            dialogueLines: [{ speaker: '小林', text: '工资怎么还没到账？', delivery: 'dialogue', span: 'single' }],
          },
        ],
        fullScriptText: '被模型擅自改写的内容',
      },
    }))

    const artifact = await standardizePastedScriptWithLlm({
      pastedScript: rawScript,
      title: '158.2',
      callLlmJson,
    })

    expect(callLlmJson).toHaveBeenCalledTimes(1)
    expect(artifact.fullScriptText).toBe(rawScript)
    expect(artifact.beats[0].location).toBe('出租屋')
    expect(artifact.beats[0].explicitTiming).toBeUndefined()
    expect(artifact.beats[0].startSec).toBeUndefined()
    expect(artifact.characters[0].visualNote).toBe('灰卫衣')
    expect(artifact.props[0].name).toBe('手机')
  })

  it('triggers 1 fidelity retry when dialogue lines are missing from first pass', async () => {
    const rawScript = '场景1：客厅\n甲：第一句很重要的原稿台词！\n乙：第二句绝对不能漏掉的原稿台词！'
    const callLlmJson = vi
      .fn()
      .mockResolvedValueOnce({
        modelKey: 'mock::flash',
        json: {
          title: '客厅争执',
          beats: [
            {
              beatIndex: 1,
              location: '客厅',
              sceneHeading: '场景1：客厅',
              visualAction: '两人对峙',
              dialogueLines: [{ speaker: '甲', text: '第一句很重要的原稿台词！', delivery: 'dialogue', span: 'single' }],
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        modelKey: 'mock::flash',
        json: {
          title: '客厅争执',
          beats: [
            {
              beatIndex: 1,
              location: '客厅',
              sceneHeading: '场景1：客厅',
              visualAction: '两人对峙',
              dialogueLines: [
                { speaker: '甲', text: '第一句很重要的原稿台词！', delivery: 'dialogue', span: 'single' },
                { speaker: '乙', text: '第二句绝对不能漏掉的原稿台词！', delivery: 'dialogue', span: 'single' },
              ],
            },
          ],
        },
      })

    const artifact = await standardizePastedScriptWithLlm({ pastedScript: rawScript, callLlmJson })
    expect(callLlmJson).toHaveBeenCalledTimes(2)
    expect(artifact.beats[0].dialogueLines).toHaveLength(2)
  })

  it('splits >4000 char scripts into parallel chunks and merges beats/assets deterministically', async () => {
    const blockA = `第一场｜办公室\n${'甲在办公室整理文件。\n'.repeat(250)}`
    const blockB = `第二场｜天台\n${'乙站在天台吹风。\n'.repeat(250)}`
    const longScript = `${blockA}\n\n${blockB}`
    expect(longScript.length).toBeGreaterThan(4000)

    const chunks = splitScriptTextIntoChunks(longScript)
    expect(chunks.length).toBeGreaterThanOrEqual(2)

    const callLlmJson = vi.fn(async ({ action }) => ({
      modelKey: 'mock::flash',
      json: {
        title: '长剧本',
        characters: [{ name: action.includes('1') ? '甲' : '乙', role: '角色', traits: '' }],
        locations: [{ name: action.includes('1') ? '办公室' : '天台', description: '' }],
        props: [],
        beats: [
          {
            beatIndex: 1,
            location: action.includes('1') ? '办公室' : '天台',
            sceneHeading: action.includes('1') ? '第一场｜办公室' : '第二场｜天台',
            visualAction: action.includes('1') ? '甲在办公室整理文件。' : '乙站在天台吹风。',
          },
        ],
      },
    }))

    const artifact = await standardizePastedScriptWithLlm({ pastedScript: longScript, callLlmJson })
    expect(callLlmJson).toHaveBeenCalledTimes(chunks.length)
    expect(artifact.beats.map((b) => b.beatIndex)).toEqual(artifact.beats.map((_, i) => i + 1))
    expect(artifact.locations.map((l) => l.name)).toContain('办公室')
    expect(artifact.locations.map((l) => l.name)).toContain('天台')
  })

  it('fast-maps standard JSON imports without LLM and falls back cleanly on LLM error', async () => {
    const jsonScript = JSON.stringify({
      title: 'JSON剧本',
      beats: [{ beatIndex: 1, sceneHeading: '第一场｜咖啡馆', visualAction: '喝咖啡', dialogue: '小林：你好' }],
    })
    const fast = tryFastMapExemptScript({ pastedScript: jsonScript })
    expect(fast).not.toBeNull()
    expect(fast?.beats[0].location).toBe('咖啡馆')

    const fallback = await standardizePastedScriptWithLlm({
      pastedScript: '第一场｜没有到账的工资（00:00—00:18）夜晚·出租屋\n小林看手机。\n\n小林：怎么还没发？',
      callLlmJson: async () => {
        throw new Error('LLM unavailable')
      },
    })
    expect(fallback.hookAnalysis).toContain('已降级为本地规则解析')
    expect(fallback.beats.every((b) => !/^段落\s*\d+$/.test(b.sceneHeading))).toBe(true)
    expect(fallback.beats[0].location).toBe('出租屋')
    expect(fallback.beats[1].location).toBe('出租屋')
  })
})

describe('buildOriginalScriptFromPastedText & separateBoardScenes format-agnostic behavior', () => {
  it('inherits scene location across unmarked blocks and merges 158.2-style scenes', () => {
    const script158 = [
      '第一场｜没有到账的工资（00:00—00:18）夜晚·出租屋',
      '小林坐在床边盯着手机。',
      '',
      '小林：房东又在催租了。',
      '',
      '第二场｜公司走廊（00:18—00:35）白天·写字楼走廊',
      '小林快步走向财务室。',
    ].join('\n')

    const parsed = buildOriginalScriptFromPastedText({ pastedScript: script158 })
    expect(parsed.beats).toHaveLength(3)
    expect(parsed.beats[0].location).toBe('出租屋')
    expect(parsed.beats[1].location).toBe('出租屋')
    expect(parsed.beats[2].location).toBe('写字楼走廊')

    const unit = (b: typeof parsed.beats[number]) => ({ payload: b } as never)
    expect(separateBoardScenes(unit(parsed.beats[0]), unit(parsed.beats[1]))).toBe(false)
    expect(separateBoardScenes(unit(parsed.beats[1]), unit(parsed.beats[2]))).toBe(true)
  })

  it('handles INT./EXT., Act/Part/Section, 1-1 numbering, and pseudo-segment labels', () => {
    const beat = (sceneHeading: string, location?: string) => ({ payload: { sceneHeading, ...(location ? { location } : {}) } } as never)
    expect(separateBoardScenes(beat('INT. LIVING ROOM - DAY'), beat('INT. LIVING ROOM - NIGHT'))).toBe(false)
    expect(separateBoardScenes(beat('INT. LIVING ROOM - DAY'), beat('EXT. STREET - NIGHT'))).toBe(true)
    expect(separateBoardScenes(beat('1-1 办公室'), beat('1-2 办公室'))).toBe(false)
    expect(separateBoardScenes(beat('1-2 办公室'), beat('2-1 咖啡厅'))).toBe(true)
    expect(separateBoardScenes(beat('办公室'), beat('Part 2'))).toBe(false)
    expect(separateBoardScenes(beat('办公室'), beat('片段 3'))).toBe(false)
    expect(separateBoardScenes(beat('段落 1', '出租屋'), beat('段落 2', '出租屋'))).toBe(false)
    expect(separateBoardScenes(beat('段落 1', '出租屋'), beat('段落 2', '公司走廊'))).toBe(true)
  })
})

describe('PackageStageControl 048 input fix & prominent limit presets', () => {
  it('allows clearing limit input without turning into 048 and supports quick presets', async () => {
    let currentLimit = 16
    const control: ExecutionControl = {
      value: { smart: true, stagedReview: false, planBoard: true, parallelScenes: true, limit: currentLimit },
      change: vi.fn((patch) => {
        if (typeof patch.limit === 'number') currentLimit = patch.limit
        control.value = { ...control.value, ...patch }
      }),
    }
    const skill = {
      id: 's4-skill',
      name: '分镜技能',
      stage: 'storyboard',
      version: 3,
      persistedPackage: true,
      skillPackage: { instructions: '主指令', files: { 'SKILL.md': '主指令' } },
    } as unknown as WorkflowSkillDTO
    const item = {
      id: 'item-1',
      stageStates: { storyboard: { status: 'pending' } },
      stageOutputs: {},
      inputPayload: {},
    } as unknown as BatchItemDTO

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(<PackageStageControl skill={skill} item={item} manual control={control} onRun={async () => {}} />)
      })
      const trigger = host.querySelector<HTMLButtonElement>('[data-testid="wf-package-stage-trigger"]')!
      expect(trigger.textContent).toContain('上限 16 次')

      await act(async () => trigger.click())
      const input = document.querySelector<HTMLInputElement>('[data-testid="wf-package-limit-input"]')!
      expect(input.value).toBe('16')

      // Clear input to empty string (must stay '' and NOT become '0')
      const setNativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      await act(async () => {
        setNativeValue.call(input, '')
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })
      expect(input.value).toBe('')

      // Type '48' -> must become '48', never '048'
      await act(async () => {
        setNativeValue.call(input, '48')
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })
      expect(input.value).toBe('48')
      expect(currentLimit).toBe(48)

      // Click quick preset 24
      const preset24 = document.querySelector<HTMLButtonElement>('[data-testid="wf-package-limit-preset-24"]')!
      await act(async () => preset24.click())
      expect(currentLimit).toBe(24)
    } finally {
      await act(async () => root.unmount())
      host.remove()
    }
  })
})
