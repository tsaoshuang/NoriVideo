import type { Job } from 'bullmq'
import { resolveTaskActorId } from '@/lib/account/request-context'
import { ApiError } from '@/lib/api-errors'
import { runBatchItemStage } from '@/lib/batch-workflow/executor'
import { isWorkflowStage, type StageParams, type WorkflowStage } from '@/lib/batch-workflow/types'
import type { TaskJobData } from '@/lib/task/types'
import { isTaskActive } from '@/lib/task/service'
import { reportTaskProgress } from '@/lib/workers/shared'
import { createWorkerLLMStreamCallbacks, createWorkerLLMStreamContext } from './llm-stream'

export async function handleBatchWorkflowStageTask(job: Job<TaskJobData>) {
  const payload = job.data.payload || {}
  const stage = payload.stage
  const batchRunId = typeof payload.batchRunId === 'string' ? payload.batchRunId : ''
  const executionKey = typeof payload.executionKey === 'string' ? payload.executionKey : ''
  const actorId = resolveTaskActorId(job.data.userId, payload)
  if (!batchRunId || !executionKey || !isWorkflowStage(stage)) {
    throw new ApiError('INVALID_PARAMS', { message: 'workflow_stage_run requires batchRunId, executionKey and a valid stage.' })
  }

  await reportTaskProgress(job, 20, { stage: 'batch_workflow_stage_start', workflowStage: stage, executionKey })
  const streamContext = createWorkerLLMStreamContext(job, `batch_workflow_${stage}`)
  const agentRewrite = (stage === 'script_rewrite' || stage === 'asset_extraction' || stage === 'storyboard') && Boolean((payload.stageParamsOverride as { packageAgentV2?: unknown } | null)?.packageAgentV2)
  // Agent output is saved in the item report. Keep cancellation probes and phase
  // progress, without queuing a DB check + event per streamed token.
  let reportingPackage = false
  const completed = new Set<number>()
  let latest = 20
  const callbacks = createWorkerLLMStreamCallbacks(job, streamContext, undefined, agentRewrite ? { progressOnly: true, packageProgress: () => reportingPackage } : undefined)
  const { withInternalLLMStreamCallbacks } = await import('@/lib/llm-observe/internal-stream-context')
  const result = await withInternalLLMStreamCallbacks(callbacks, async () => await runBatchItemStage({
    workspaceOwnerId: job.data.userId,
    actorId,
    batchRunId,
    itemId: job.data.targetId,
    stage: stage as WorkflowStage,
    skillIdOverride: typeof payload.skillIdOverride === 'string' ? payload.skillIdOverride : null,
    skillSlugOverride: typeof payload.skillSlugOverride === 'string' ? payload.skillSlugOverride : null,
    refinementSource: typeof payload.refinementSource === 'string' ? payload.refinementSource : undefined,
    stageParamsOverride: (payload.stageParamsOverride || null) as StageParams | null,
    targetStage: typeof payload.targetStage === 'string' && isWorkflowStage(payload.targetStage) ? payload.targetStage : null,
    locale: job.data.locale,
    executionKey,
    taskId: job.data.taskId,
    ...(agentRewrite ? { onChunk: async (index:number,total:number) => {
      completed.add(index)
      const name = stage === 'storyboard' ? '分镜' : '正文'
      const title = `${name}已完成 ${completed.size}/${total} 段`
      latest = Math.max(latest, stage === 'storyboard' ? 30 + Math.floor(64*completed.size/total) : 55 + Math.floor(13*completed.size/total))
      try {
        await reportTaskProgress(job,latest,{stage:'batch_workflow_package_chunk',workflowStage:stage,stepTitle:title,message:title,displayMode:'detail',meta:{index,total,completed:completed.size}})
      } catch (err) {
        // Never retry a billed generation because a progress update failed.
        console.warn('[batch-workflow] chunk progress unavailable',err)
      }
    }, onPackageRequest: async (action:string, index:number, limit:number) => {
      reportingPackage = true
      const key = action.split('.').at(-1) || ''
      const gate = /^g([1-4])_(\d+)$/.exec(key)
      const title = gate ? `G${gate[1]} · 第 ${gate[2]} 轮审核` : key === 'bible' ? '编制总纲'
        : key === 'refine_shot' ? '逐镜精细化' : key === 'direction_plan' ? '规划全剧分镜' : key === 'board_review' ? '整稿逐镜复核' : key === 'board_verify' ? '修订后整稿复查'
        : key.startsWith('prepare_') ? `准备步骤 ${key.slice(8)}` : key.startsWith('chunk_') ? `${stage === 'storyboard' ? '分镜' : '正文'}第 ${key.slice(6)} 段` : key.includes('repair') ? '局部修订' : '生成阶段成果'
      const message = `${title} · 第 ${index} 次请求，上限 ${limit} 次`
      // Phase milestones, independent of the billing limit and of parallel completion order.
      const milestone = gate ? [0,25,42,70,82][Number(gate[1])] : key === 'bible' ? 32 : 55
      latest = Math.max(latest,key.startsWith('prepare_') ? 23 : stage === 'storyboard' ? 30 : milestone)
      await reportTaskProgress(job, latest, {stage:'batch_workflow_package_request',workflowStage:stage,
        stepId:action,stepTitle:title,message,displayMode:'detail',meta:{index,limit}})
    }} : {}),
  }))
  try {
    await callbacks.flush()
  } catch (error) {
    if (stage !== 'script_rewrite' || !agentRewrite || result.outcome !== 'waiting_review' || result.item.stageStates[stage].status !== 'waiting_review'
      || !await isTaskActive(job.data.taskId)) throw error
    console.warn('[batch-workflow] progress flush failed after saved rewrite', { taskId: job.data.taskId })
  }

  if (result.outcome === 'skipped') {
    await reportTaskProgress(job, 100, {
      stage: 'batch_workflow_stage_skipped',
      workflowStage: stage,
      executionKey,
    })
    return { itemId: result.item.id, batchRunId, stage, outcome: 'skipped' }
  }

  if (result.outcome === 'failed') {
    const stageState = result.item.stageStates[stage]
    const errorMessage = result.attemptError || result.item.errorMessage || `工作流阶段 ${stage} 执行失败。`
    const code = stageState.qcStatus === 'failed'
      ? 'QC_FAILED'
      : /模型.*(不可用|失败)|无法解析.*模型|调用文本大模型失败/.test(errorMessage)
        ? 'MODEL_UNAVAILABLE'
        : 'EXTERNAL_ERROR'
    throw new ApiError(code, {
      message: errorMessage,
      ...(code === 'QC_FAILED' && stageState.qcReport
        ? { qc: stageState.qcReport as unknown as Record<string, unknown> }
        : {}),
    })
  }
  await reportTaskProgress(job, 100, { stage: 'batch_workflow_stage_finished', workflowStage: stage, outcome: result.outcome })
  return { itemId: result.item.id, batchRunId, stage, outcome: result.outcome }
}
