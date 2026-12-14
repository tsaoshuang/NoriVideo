import OpenAI from 'openai'
import { createScopedLogger } from '@/lib/logging/core'
import { getLogContext } from '@/lib/logging/context'
import { getAccountActorContext } from '@/lib/account/request-context'
import { resolveModelSelection } from '../api-config'
import { recordTextUsage as recordBillingTextUsage } from '@/lib/billing/runtime-usage'
import { recordServiceUsageInBackground } from '@/lib/platform-services/usage'

export const llmLogger = createScopedLogger({
  module: 'llm.client',
  action: 'llm.call',
})

export const _ulogInfo = (...args: unknown[]) => llmLogger.info(...args)
export const _ulogWarn = (...args: unknown[]) => llmLogger.warn(...args)
export const _ulogError = (...args: unknown[]) => llmLogger.error(...args)

export type LlmRawMessage = {
  role: 'user' | 'assistant' | 'system'
  content: string
}

type LlmUsage = {
  promptTokens: number
  completionTokens: number
}

export function completionUsageSummary(
  completion: OpenAI.Chat.Completions.ChatCompletion | null | undefined,
): LlmUsage | null {
  const usage = completion?.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined
  if (!usage) return null
  const promptTokens = Number(usage.prompt_tokens ?? 0)
  const completionTokens = Number(usage.completion_tokens ?? 0)
  if (!Number.isFinite(promptTokens) || !Number.isFinite(completionTokens)) return null
  return {
    promptTokens,
    completionTokens,
  }
}

export function logLlmRawInput(params: {
  userId: string
  projectId?: string
  provider: string
  modelId: string
  modelKey: string
  stream: boolean
  reasoning: boolean
  reasoningEffort: 'minimal' | 'low' | 'medium' | 'high'
  temperature: number
  action?: string
  messages: LlmRawMessage[]
}) {
  llmLogger.info({
    audit: true,
    action: 'llm.raw.input',
    message: 'llm raw input',
    userId: params.userId,
    projectId: params.projectId,
    provider: params.provider,
    details: {
      action: params.action || null,
      stream: params.stream,
      model: {
        id: params.modelId,
        key: params.modelKey,
      },
      options: {
        temperature: params.temperature,
        reasoning: params.reasoning,
        reasoningEffort: params.reasoningEffort,
      },
      messages: params.messages,
    },
  })
}

export function logLlmRawOutput(params: {
  userId: string
  projectId?: string
  provider: string
  modelId: string
  modelKey: string
  stream: boolean
  action?: string
  text: string
  reasoning: string
  usage?: LlmUsage | null
}) {
  const isEmpty = !params.text
  const logPayload = {
    audit: true,
    action: 'llm.raw.output',
    message: isEmpty ? 'llm raw output [EMPTY]' : 'llm raw output',
    userId: params.userId,
    projectId: params.projectId,
    provider: params.provider,
    details: {
      action: params.action || null,
      stream: params.stream,
      model: {
        id: params.modelId,
        key: params.modelKey,
      },
      output: {
        reasoning: params.reasoning,
        text: params.text,
        // 空响应时显式标记，方便 grep
        empty: isEmpty || undefined,
      },
      usage: params.usage || null,
    },
  }
  if (isEmpty) {
    llmLogger.warn(logPayload)
  } else {
    llmLogger.info(logPayload)
  }
}

export function isRetryableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const errorRecord = error as { code?: unknown; status?: unknown }
  if (errorRecord.code === 'ECONNRESET' || errorRecord.code === 'ETIMEDOUT') return true
  if (typeof errorRecord.status === 'number' && (errorRecord.status === 429 || (errorRecord.status >= 500 && errorRecord.status < 600))) {
    return true
  }
  return false
}

export function resolveLlmUsageActorId(explicitUserId?: string, optionActorId?: string): string {
  const explicitActor = typeof optionActorId === 'string' ? optionActorId.trim() : ''
  if (explicitActor) return explicitActor
  const trimmedExplicit = typeof explicitUserId === 'string' ? explicitUserId.trim() : ''
  const actorCtx = getAccountActorContext()
  const ctxActorId = typeof actorCtx?.actorId === 'string' ? actorCtx.actorId.trim() : ''
  const ctxOwnerId = typeof actorCtx?.workspaceOwnerId === 'string' ? actorCtx.workspaceOwnerId.trim() : ''
  if (ctxActorId && ctxOwnerId && (!trimmedExplicit || trimmedExplicit === ctxOwnerId) && ctxActorId !== ctxOwnerId) {
    return ctxActorId
  }
  const rawLogUserId = getLogContext().userId
  const logUserId = typeof rawLogUserId === 'string' ? rawLogUserId.trim() : ''
  if (logUserId && !trimmedExplicit) {
    return logUserId
  }
  return trimmedExplicit || ctxActorId || logUserId || ''
}

export function recordCompletionUsage(
  model: string,
  completion: OpenAI.Chat.Completions.ChatCompletion,
  context?: {
    userId: string
    provider: string
    modelKey: string
    projectId?: string
    operation?: string
    latencyMs?: number
  },
) {
  const summary = completionUsageSummary(completion)
  if (!summary) return

  recordBillingTextUsage({
    model: context?.modelKey || model,
    inputTokens: summary.promptTokens,
    outputTokens: summary.completionTokens,
  })
  if (context) {
    recordServiceUsageInBackground({
      provider: context.provider,
      modelKey: context.modelKey,
      serviceType: 'llm',
      operation: context.operation || 'chat-completion',
      userId: resolveLlmUsageActorId(context.userId),
      projectId: context.projectId,
      inputTokens: summary.promptTokens,
      outputTokens: summary.completionTokens,
      latencyMs: context.latencyMs,
      units: 1,
    })
  }
}

export function recordFailedCompletionUsage(context: {
  userId: string
  provider: string
  modelKey: string
  projectId?: string
  operation?: string
  latencyMs?: number
  errorCode?: string
}) {
  recordServiceUsageInBackground({
    provider: context.provider,
    modelKey: context.modelKey,
    serviceType: 'llm',
    operation: context.operation || 'chat-completion',
    status: 'failed',
    userId: resolveLlmUsageActorId(context.userId),
    projectId: context.projectId,
    latencyMs: context.latencyMs,
    units: 0,
    errorCode: context.errorCode || 'LLM_CALL_FAILED',
  })
}

export interface ResolvedLlmRuntimeModel {
  provider: string
  modelId: string
  modelKey: string
  llmProtocol?: 'responses' | 'chat-completions'
}

export async function resolveLlmRuntimeModel(
  userId: string,
  model: string,
): Promise<ResolvedLlmRuntimeModel> {
  const selection = await resolveModelSelection(userId, model, 'llm')
  return {
    provider: selection.provider,
    modelId: selection.modelId,
    modelKey: selection.modelKey,
    llmProtocol: selection.llmProtocol,
  }
}
