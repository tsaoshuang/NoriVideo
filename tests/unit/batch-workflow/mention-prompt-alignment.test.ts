import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

function readSource(relativePath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relativePath), 'utf8')
}

describe('Batch workflow MentionPromptEditor caret & highlight alignment', () => {
  it('applies identical line-height to both .mention-prompt-highlight and textarea inside .wf-shot-prompt-wrap', () => {
    const css = readSource('src/components/batch-workflow/batch-workflow.css')

    // Every CSS rule block mentioning .wf-shot-prompt-wrap textarea that sets
    // line-height/font-size/padding/letter-spacing must also target .mention-prompt-highlight.
    const ruleRegex = /([^{}]+)\{([^{}]+)\}/g
    const metricPropRegex = /\b(line-height|font-size|font-family|font-weight|letter-spacing|word-spacing|padding(?:-(?:top|right|bottom|left))?|border(?:-(?:width|left-width|right-width|top-width|bottom-width))?)\s*:/i
    const matchedBlocks: Array<{ selector: string; body: string }> = []

    for (const match of css.matchAll(ruleRegex)) {
      const selector = match[1].trim()
      const body = match[2].trim()
      if (!selector.includes('.wf-shot-prompt-wrap')) continue
      const targetsTextarea = /(^|,)\s*\.wf-shot-prompt-wrap\b[^,]*\b(textarea|\.mention-prompt-textarea)\b/.test(selector)
      if (!targetsTextarea) continue
      if (!metricPropRegex.test(body)) continue
      matchedBlocks.push({ selector, body })
      expect(
        selector,
        `Metric rule "${body}" on "${selector}" must also target .wf-shot-prompt-wrap .mention-prompt-highlight`,
      ).toMatch(/\.wf-shot-prompt-wrap\b[^,]*\.mention-prompt-highlight\b/)
    }

    expect(matchedBlocks.length).toBeGreaterThan(0)
    expect(matchedBlocks.some((block) => /line-height\s*:\s*1\.65\b/.test(block.body))).toBe(true)
  })

  it('keeps base .mention-prompt-highlight and .fos-textarea.mention-prompt-textarea typography and scrollbars aligned', () => {
    const css = readSource('src/styles/frameos-replica.css')
    const highlightRule = css.match(/\.mention-prompt-highlight\s*\{([^}]+)\}/)?.[1] || ''
    const textareaRule = css.match(/\.fos-textarea\.mention-prompt-textarea\s*\{([^}]+)\}/)?.[1] || ''

    for (const sharedDecl of [
      'font-family: inherit',
      'font-feature-settings: inherit',
      'font-variation-settings: inherit',
      'overflow-x: hidden',
      'overflow-y: auto',
      'white-space: pre-wrap',
      'overflow-wrap: break-word',
      'word-break: break-word',
    ]) {
      expect(highlightRule).toContain(sharedDecl)
      expect(textareaRule).toContain(sharedDecl)
    }

    expect(highlightRule).toContain('scrollbar-color: transparent transparent')
    expect(css).toContain('.mention-prompt-highlight::-webkit-scrollbar-thumb { border-radius: 999px; background: transparent; }')
  })

  it('synchronizes highlight scroll position and classic scrollbar gutter in MentionPromptEditor', () => {
    const editor = readSource('src/components/frameos/materials/MentionPromptEditor.tsx')

    expect(editor).toContain('const hasClassicVerticalScrollbar = textarea.offsetWidth - textarea.clientWidth - borderX > 1')
    expect(editor).toContain("const nextOverflowY = hasClassicVerticalScrollbar ? 'scroll' : 'hidden'")
    expect(editor).toContain('highlight.scrollTop = textarea.scrollTop')
    expect(editor).toContain('highlight.scrollLeft = textarea.scrollLeft')
    expect(editor).toContain('useLayoutEffect(() => {\n    synchronizeHighlightRef.current()\n  }, [value])')
  })
})
