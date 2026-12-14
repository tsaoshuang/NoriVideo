// Stored on the target video, never on the shared character. Keys are image material IDs.
export type ShotVoices = { muteAll?: boolean; overrides?: Record<string,boolean> }
export type VoiceSource = {id:string; voice?:string|null; legacyMuted?:boolean}
export function carries(s:ShotVoices|undefined,c:VoiceSource){
  return !s?.muteAll && (s?.overrides?.[c.id] ?? !c.legacyMuted)
}
export function toggleShot(s:ShotVoices|undefined, sources:VoiceSource[], id?:string, enabled=false):ShotVoices {
  if(!id) return {muteAll:!enabled,overrides:Object.fromEntries(sources.map(c=>[c.id,enabled]))}
  const overrides=s?.muteAll?Object.fromEntries(sources.map(c=>[c.id,false])):{...s?.overrides}
  const voice = sources.find(c=>c.id===id)?.voice
  const linked = sources.filter(c=>c.id===id || (voice && c.voice===voice))
  return {overrides:{...overrides,...Object.fromEntries(linked.map(c=>[c.id,enabled])),[id]:enabled}}
}
export function resolveShot(s:ShotVoices|undefined, images:VoiceSource[], manual:string[], send:boolean){
  const disabled=images.filter(c=>!send||!carries(s,c))
  const detached=[...new Set(disabled.map(c=>c.id))]
  const voices=[...new Set(images.flatMap(c=>c.voice&&!detached.includes(c.id)?[c.voice]:[]))]
  const blocked=new Set(disabled.flatMap(c=>c.voice?[c.voice]:[]))
  // The same clip can be wired independently. Keep other sound effects intact.
  const explicit=manual.filter(id=>!blocked.has(id)||voices.includes(id))
  return {detached,voices,explicit,audio:[...new Set([...explicit,...voices])]}
}
