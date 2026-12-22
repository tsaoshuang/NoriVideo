import OpenAI from 'openai'
import type { ChatCompletionStreamCallbacks } from '@/lib/llm/types'
import type { InternalLLMStreamStepMeta } from '@/lib/llm-observe/internal-stream-context'
import { buildOpenAIChatCompletion } from '@/lib/llm/providers/openai-compat'
import { buildReasoningAwareContent, extractStreamDeltaParts } from '@/lib/llm/utils'
import { withStreamChunkTimeout } from '@/lib/llm/stream-timeout'
import { emitStreamChunk } from '@/lib/llm/stream-helpers'
import type { OpenAICompatChatRequest } from '../types'
import { createOpenAICompatClient, resolveOpenAICompatClientConfig } from './common'

const ENABLE_THINKING_DISABLE_MODEL_RE = /(?:qwen|deepseek|doubao|seed|glm|kimi)/i
const GPT6_MODEL_RE = /\bgpt-6(?![0-9])/i
const MINIMAL_REASONING_DISABLE_MODEL_RE = /(?:gpt-5|^o[134]\b|gemini)/i
const REASONING_EFFORT_SUPPORTED_MODEL_RE = /(?:gpt-5|^o[134]\b|gemini|qwen|deepseek|kimi)/i

function buildReasoningControlFields(input: OpenAICompatChatRequest): Record<string, unknown> {
  const extra: Record<string, unknown> = {}
  if (typeof input.maxTokens === 'number' && Number.isFinite(input.maxTokens) && input.maxTokens > 0) {
    extra.max_tokens = Math.round(input.maxTokens)
  }
  if (input.reasoning === false) {
    if (/deepseek/i.test(input.modelId)) {
      extra.enable_thinking = false
      extra.thinking = { type: 'disabled' }
      extra.reasoning_effort = 'none'
    } else if (ENABLE_THINKING_DISABLE_MODEL_RE.test(input.modelId)) {
      extra.enable_thinking = false
    } else if (GPT6_MODEL_RE.test(input.modelId)) {
      extra.reasoning_effort = 'none'
    } else if (MINIMAL_REASONING_DISABLE_MODEL_RE.test(input.modelId)) {
      extra.reasoning_effort = 'minimal'
    }
    return extra
  }

  if (input.reasoningEffort) {
    if (GPT6_MODEL_RE.test(input.modelId)) {
      extra.reasoning_effort = input.reasoningEffort === 'minimal' ? 'none' : input.reasoningEffort
    } else if (REASONING_EFFORT_SUPPORTED_MODEL_RE.test(input.modelId)) {
      extra.reasoning_effort = input.reasoningEffort
    }
  }
  if (input.tools?.length) {
    extra.tools = input.tools
    if (input.toolChoice !== undefined) extra.tool_choice = input.toolChoice
  }
  return extra
}

function isParamRejectionStatus(error: unknown): boolean {
  const status = (error as { status?: unknown })?.status
  return status === 400 || status === 422
}

function extractErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object' && 'message' in error && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message
  }
  return String(error)
}

function isUnsupportedMaxTokensError(error: unknown): boolean {
  if (!isParamRejectionStatus(error)) return false
  const message = extractErrorMessage(error)
  if (/\bmax_tokens\b/i.test(message) && /\bmax_completion_tokens\b/i.test(message)) {
    return true
  }
  return /unsupported\s+parameter[:\s'"]*\bmax_tokens\b/i.test(message)
}

function isUnsupportedReasoningParamError(error: unknown): boolean {
  if (!isParamRejectionStatus(error)) return false
  if (isUnsupportedMaxTokensError(error)) return false
  const message = extractErrorMessage(error)
  if (/\b(?:max_tokens|max_completion_tokens)\b/i.test(message) && !/enable_thinking|reasoning_effort|\bthinking\b/i.test(message)) {
    return false
  }
  return /enable_thinking|reasoning_effort|\bthinking\b|extra_body|unknown parameter|unrecognized|unsupported/i.test(message)
}

function isUnsupportedToolsParamError(error: unknown): boolean {
  if (!isParamRejectionStatus(error)) return false
  if (isUnsupportedMaxTokensError(error)) return false
  const message = extractErrorMessage(error)
  return /\b(?:tools|tool_choice|function_calling)\b/i.test(message)
}

function hasReasoningControlParams(extra: Record<string, unknown>): boolean {
  return 'enable_thinking' in extra || 'thinking' in extra || 'reasoning_effort' in extra
}

type OpenAICompatBasePayload = {
  model: string
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[]
  temperature: number
}

type OpenAICompatStreamingBasePayload = OpenAICompatBasePayload & {
  stream: true
  stream_options: { include_usage: true }
}

async function prepareOpenAICompatRequest(input: OpenAICompatChatRequest) {
  const config = await resolveOpenAICompatClientConfig(input.userId, input.providerId, input.modelId)
  const client = createOpenAICompatClient(config)
  const extra = buildReasoningControlFields(input)
  const basePayload: OpenAICompatBasePayload = {
    model: input.modelId,
    messages: input.messages as OpenAI.Chat.Completions.ChatCompletionMessageParam[],
    temperature: input.temperature,
  }
  return { client, extra, basePayload }
}

async function createChatCompletionWithParamFallback(
  client: OpenAI,
  basePayload: OpenAICompatStreamingBasePayload,
  extra: Record<string, unknown>,
): Promise<AsyncIterable<unknown>>
async function createChatCompletionWithParamFallback(
  client: OpenAI,
  basePayload: OpenAICompatBasePayload,
  extra: Record<string, unknown>,
): Promise<OpenAI.Chat.Completions.ChatCompletion>
async function createChatCompletionWithParamFallback(
  client: OpenAI,
  basePayload: OpenAICompatBasePayload | OpenAICompatStreamingBasePayload,
  extra: Record<string, unknown>,
): Promise<OpenAI.Chat.Completions.ChatCompletion | AsyncIterable<unknown>> {
  const isStreaming = 'stream' in basePayload && basePayload.stream === true
  let currentExtra: Record<string, unknown> = { ...extra }
  let strippedReasoning = false
  let strippedTools = false
  let swappedMaxTokens = false

  while (true) {
    const payload = { ...basePayload, ...currentExtra }
    try {
      if (isStreaming) {
        return await client.chat.completions.create(
          payload as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming,
        )
      }
      return await client.chat.completions.create(
        payload as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
      )
    } catch (error) {
      if (!swappedMaxTokens && 'max_tokens' in currentExtra && isUnsupportedMaxTokensError(error)) {
        const { max_tokens: maxTokens, ...rest } = currentExtra
        currentExtra = { ...rest, max_completion_tokens: maxTokens }
        swappedMaxTokens = true
        continue
      }
      if (!strippedTools && 'tools' in currentExtra && isUnsupportedToolsParamError(error)) {
        const nextExtra = { ...currentExtra }
        delete nextExtra.tools
        delete nextExtra.tool_choice
        currentExtra = nextExtra
        strippedTools = true
        continue
      }
      if (!strippedReasoning && hasReasoningControlParams(currentExtra) && isUnsupportedReasoningParamError(error)) {
        const message = extractErrorMessage(error)
        const nextExtra = { ...currentExtra }
        if (/reasoning_effort/i.test(message) && 'reasoning_effort' in nextExtra) {
          delete nextExtra.reasoning_effort
        } else if (/\bthinking\b/i.test(message) && !/enable_thinking/i.test(message) && 'thinking' in nextExtra) {
          delete nextExtra.thinking
        } else if (/enable_thinking/i.test(message) && 'enable_thinking' in nextExtra) {
          delete nextExtra.enable_thinking
        } else {
          delete nextExtra.enable_thinking
          delete nextExtra.thinking
          delete nextExtra.reasoning_effort
          strippedReasoning = true
        }
        if (!hasReasoningControlParams(nextExtra)) {
          strippedReasoning = true
        }
        currentExtra = nextExtra
        continue
      }
      throw error
    }
  }
}

export async function runOpenAICompatChatCompletion(input: OpenAICompatChatRequest): Promise<OpenAI.Chat.Completions.ChatCompletion> {
  const { client, extra, basePayload } = await prepareOpenAICompatRequest(input)
  return await createChatCompletionWithParamFallback(client, basePayload, extra)
}

type OpenAIStreamWithFinal = AsyncIterable<unknown> & {
  finalChatCompletion?: () => Promise<OpenAI.Chat.Completions.ChatCompletion>
}

export async function runOpenAICompatChatCompletionStream(
  input: OpenAICompatChatRequest,
  callbacks?: ChatCompletionStreamCallbacks,
  stepMeta?: InternalLLMStreamStepMeta,
): Promise<OpenAI.Chat.Completions.ChatCompletion> {
  const { client, extra, basePayload } = await prepareOpenAICompatRequest(input)
  const stream = await createChatCompletionWithParamFallback(
    client,
    {
      ...basePayload,
      stream: true,
      stream_options: { include_usage: true },
    },
    extra,
  )

  let text = ''
  let reasoning = ''
  let seq = 1
  let finalCompletion: OpenAI.Chat.Completions.ChatCompletion | null = null
  let streamedUsage: OpenAI.Chat.Completions.ChatCompletion['usage']
  let streamedFinishReason: string | null = null

  for await (const part of withStreamChunkTimeout(stream as AsyncIterable<unknown>)) {
    const usage = (part as { usage?: OpenAI.Chat.Completions.ChatCompletion['usage'] }).usage
    if (usage) streamedUsage = usage
    const chunkFinishReason = (part as { choices?: Array<{ finish_reason?: string | null }> }).choices?.[0]?.finish_reason
    if (typeof chunkFinishReason === 'string' && chunkFinishReason.trim()) {
      streamedFinishReason = chunkFinishReason.trim()
    }
    const { textDelta, reasoningDelta } = extractStreamDeltaParts(part)
    if (reasoningDelta) {
      reasoning += reasoningDelta
      emitStreamChunk(callbacks, stepMeta, {
        kind: 'reasoning',
        delta: reasoningDelta,
        seq,
        lane: 'reasoning',
      })
      seq += 1
    }
    if (textDelta) {
      text += textDelta
      emitStreamChunk(callbacks, stepMeta, {
        kind: 'text',
        delta: textDelta,
        seq,
        lane: 'main',
      })
      seq += 1
    }
  }

  const finalChatCompletionFn = (stream as OpenAIStreamWithFinal).finalChatCompletion
  if (typeof finalChatCompletionFn === 'function') {
    try {
      finalCompletion = await finalChatCompletionFn.call(stream)
    } catch {
      finalCompletion = null
    }
  }

  if (finalCompletion && reasoning && finalCompletion.choices[0]?.message) {
    finalCompletion.choices[0].message.content = buildReasoningAwareContent(text, reasoning) as string
  }

  const completion = finalCompletion || buildOpenAIChatCompletion(
    input.modelId,
    buildReasoningAwareContent(text, reasoning),
    streamedUsage ? {
      promptTokens: streamedUsage.prompt_tokens,
      completionTokens: streamedUsage.completion_tokens,
    } : undefined,
    streamedFinishReason,
  )

  return completion
}
