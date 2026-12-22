import { ApiError } from '@/lib/api-errors'
import { updateBatchItemForUser, updateBatchItemWithRetry } from './item-store'
import { mapBatchItemRow } from './service'
import { changeBoard, refinementKey, type Refinement, type RefinementChange } from './shot-refinement'
import type { BatchItemDTO, WorkflowSkillDTO } from './types'

export async function editRefinement(item: BatchItemDTO, skill: WorkflowSkillDTO, change: RefinementChange, workspaceOwnerId: string) {
  const state = item.stageStates.storyboard
  const outputs = item.stageOutputs
  const rows = outputs.refinements ?? []
  const batch = rows.find(b => b.id === change?.batch)
  if (!batch || !Array.isArray(change.ids) || Object.keys(change).some(k => !['action','batch','ids'].includes(k))) throw new ApiError('INVALID_PARAMS')
  const patch = { stageOutputs: { ...outputs }, stageStates: { ...item.stageStates } }
  if (change.action === 'cancel') {
    if (batch.finished || state.status !== 'running' || state.executionKey !== batch.id || change.ids.length) throw new ApiError('INVALID_PARAMS')
    patch.stageOutputs.refinements = rows.map(b => b === batch ? { ...b, cancelled: true } : b)
  } else {
    try { patch.stageOutputs.storyboard = changeBoard(item, change, skill) }
    catch (e) { throw new ApiError('INVALID_PARAMS', { message: String(e) }) }
    if (outputs.video_gen) patch.stageStates.video_gen = { ...item.stageStates.video_gen, stale: true, staleReason: '分镜提示词已更新，已有视频版本保留，请核对。' }
  }
  return mapBatchItemRow(await updateBatchItemForUser({ itemId:item.id, workspaceOwnerId, expectedRevision:item.revision ?? 0, patch }))
}

// Store a durable claim before each model request. CAS retries only repeat the JSON mutation.
export function refinementStore(item: BatchItemDTO, batch: Refinement, workspaceOwnerId: string) {
  const original = refinementKey(item)
  type Mutation = (b: Refinement | undefined) => Refinement | undefined
  // Serialize local writes to the shared history column. Other workers and user edits still use CAS.
  let tail = Promise.resolve()
  function mutate(fn: Mutation) {
    const operation = tail.then(() => write(fn))
    tail = operation.then(() => undefined, () => undefined)
    return operation
  }
  async function write(fn: Mutation) {
    let written = false
    await updateBatchItemWithRetry(item.id, row => {
      written = false
      const current = mapBatchItemRow(row), state = current.stageStates.storyboard
      if (state.status !== 'running' || state.executionKey !== batch.id || state.stale || original !== refinementKey(current)) return null
      const history = current.stageOutputs.refinements ?? []
      const next = fn(history.find(b => b.id === batch.id))
      if (!next) return null
      written = true
      return {stageOutputs:{...current.stageOutputs, refinements:[next, ...history.filter(b => b.id !== batch.id)].slice(0, 8)}}
    }, {workspaceOwnerId})
    return written
  }
  return {
    begin: () => mutate(existing => existing ? undefined : batch),
    claim: (id: string) => mutate(b => {
      if (!b || b.cancelled || b.finished || !b.entries.some(e => e.id === id && e.status === 'pending')) return
      return {...b, entries:b.entries.map(e => e.id === id ? {...e, status:'running'} : e)}
    }),
    save: async (entry: Refinement['entries'][number]) => {
      await mutate(b => b && !b.finished ? {...b, entries:b.entries.map(e => e.id === entry.id && e.status === 'running' ? entry : e)} : undefined)
    },
    finish: () => mutate(b => b && !b.finished ? {...b, finished:true, entries:b.entries.map(e =>
      e.status === 'pending' || e.status === 'running' ? {...e,status:b.cancelled ? 'cancelled' : 'failed',error:b.cancelled ? '已取消' : '任务中断，请核查费用。'} : e)} : undefined),
  }
}
