import type { CanvasFlowNode } from './editor-types'
import { composeCanvasGlobalStylePrompt, composeCanvasVideoPrefixPrompt, stripCanvasGlobalStylePrompt, stripCanvasVideoPrefixPrompt } from '@/lib/canvas/global-style-prompt'

export function linkedTexts(incoming: readonly CanvasFlowNode[]) {
  const seen = new Set<string>()
  return incoming.filter(n => {
    if (seen.has(n.id) || !(n.type === 'text' || n.type === 'note' || n.data.mediaType === 'text')) return false
    seen.add(n.id)
    return true
  })
}

// Keep the editable draft separate from dynamic text and the two canvas-wide blocks.
export function videoTextPlan(draft: string, incoming: readonly CanvasFlowNode[], prefix = '', style = '') {
  const text = linkedTexts(incoming)
  const body = stripCanvasGlobalStylePrompt(stripCanvasVideoPrefixPrompt(draft))
  const linked = text.filter(n => !n.data.videoPrefixPrompt && !n.data.globalStylePrompt)
    .map(n => n.data.text?.trim()).filter(Boolean).join('\n\n')
  const prompt = body || linked
  return {text,body,prompt: prompt || (text.some(n=>n.data.videoPrefixPrompt) ? prefix.trim() : '') || (text.some(n=>n.data.globalStylePrompt) ? style.trim() : ''),preview: composeVideoText(prompt,prefix,style)}
}

export function composeVideoText(prompt:string,prefix:string,style:string) {
  const body = stripCanvasGlobalStylePrompt(stripCanvasVideoPrefixPrompt(prompt))
  // An inserted text reference occupies a whole paragraph. Preserve partial matches
  // and the editable draft so clearing the prefix restores the original wording.
  let clean = body
  for (const block of [prefix.trim(),style.trim()]) {
    if (!block) continue
    const padded = `\n\n${clean}\n\n`
    clean = padded.split(`\n\n${block}\n\n`).join('\n\n').trim()
  }
  return composeCanvasVideoPrefixPrompt(composeCanvasGlobalStylePrompt(clean,style),prefix)
}
