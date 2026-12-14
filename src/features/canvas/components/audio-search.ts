import type { FrameosMaterialItem as Material } from '@/components/frameos/materials/contracts'
import { frameosAssetAliasesFromMetadata } from '@/lib/frameos/material-category'
import type { CanvasFlowNode } from '../editor-types'
import type { CanvasMentionAsset } from './canvas-mention-references'

const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')

// Only authorized audio rows become results. Names can describe a row, never grant access to it.
export function audioSearchRows(audio: Material[], library: CanvasMentionAsset[], nodes: CanvasFlowNode[]) {
  const nodeNames = new Map<string,string[]>()
  for (const {data} of nodes) {
    if (!data.materialId || !data.title) continue
    const names = nodeNames.get(data.materialId) || []
    names.push(data.title)
    nodeNames.set(data.materialId,names)
  }
  const bindings = new Map<string,Set<string>>()
  for (const {material:m} of library) {
    const voice = m?.voice?.materialId
    if (!m || !voice) continue
    const names = bindings.get(voice) || new Set<string>()
    for (const name of [m.title,...(nodeNames.get(m.id) || []),...frameosAssetAliasesFromMetadata(m.metadata)]) {
      if (name?.trim()) names.add(name.trim())
    }
    bindings.set(voice,names)
  }
  return audio.map(m=>{
    const roles = [...(bindings.get(m.id) || [])]
    const original = m.metadata?.originalName
    const file = typeof original === 'string' ? original : ''
    const label = m.title?.trim() || file || '未命名音频'
    const fields = [label,file,...roles,...(nodeNames.get(m.id) || []),...frameosAssetAliasesFromMetadata(m.metadata)].map(normalize)
    return {m,label,roles,matches:(query:string)=>fields.some(s=>s.includes(normalize(query)))}
  })
}
