import { safeValidateUIMessages, stepCountIs, streamText, type LanguageModel } from 'ai'
import { createOpenAI } from '@ai-sdk/openai'
import { getProviderConfig, getProviderKey } from '@/lib/api-config'
import { getUserModelConfig } from '@/lib/config-service'
import { resolveLlmRuntimeModel } from '@/lib/llm/runtime-shared'
import {
  prepareStreamingTextBilling,
  rollbackStreamingTextBilling,
  settleStreamingTextBilling,
} from '@/lib/billing/service'
import { recordServiceUsage } from '@/lib/platform-services/usage'
import { AssistantPlatformError } from './errors'
import { toModelMessages } from './messages'
import { getAssistantSkill } from './registry'
import type {
  AssistantContext,
  AssistantId,
  AssistantResolvedModel,
  AssistantRuntimeContext,
} from './types'

function normalizeAssistantContext(raw: unknown): AssistantContext {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const record = raw as Record<string, unknown>
  const providerId = typeof record.providerId === 'string' ? record.providerId.trim() : ''
  const locale = typeof record.locale === 'string' ? record.locale.trim() : ''
  return {
    ...(providerId ? { providerId } : {}),
    ...(locale ? { locale } : {}),
  }
}

async function resolveAssistantLanguageModel(input: {
  userId: string
  analysisModelKey: string
}): Promise<{
  resolvedModel: AssistantResolvedModel
  languageModel: LanguageModel
}> {
  const selection = await resolveLlmRuntimeModel(input.userId, input.analysisModelKey)
  const providerKey = getProviderKey(selection.provider).toLowerCase()

  if (providerKey !== 'openlux') {
    throw new Error(`TEXT_PROVIDER_UNSUPPORTED: 文本生成仅支持 OpenLux API (${selection.provider})`)
  }

  const providerConfig = await getProviderConfig(input.userId, selection.provider, selection.modelId)

  const openai = createOpenAI({
    apiKey: providerConfig.apiKey,
    ...(providerConfig.baseUrl ? { baseURL: providerConfig.baseUrl } : {}),
    name: providerKey,
  })
  return {
    resolvedModel: {
      providerId: selection.provider,
      providerKey,
      modelId: selection.modelId,
    },
    languageModel: openai.chat(selection.modelId),
  }
}

const MAX_ASSISTANT_MESSAGES = 40
const MAX_ASSISTANT_INPUT_RESERVE_TOKENS = 256_000

export async function createAssistantChatResponse(input: {
  userId: string
  assistantId: AssistantId
  context: unknown
  messages: unknown
  signal?: AbortSignal
}): Promise<Response> {
  const validation = await safeValidateUIMessages({ messages: input.messages })
  if (!validation.success) {
    throw new AssistantPlatformError('ASSISTANT_INVALID_REQUEST', 'messages payload is invalid')
  }

  const normalizedMessages = validation.data
  if (normalizedMessages.length === 0) {
    throw new AssistantPlatformError('ASSISTANT_INVALID_REQUEST', 'messages must not be empty')
  }
  if (normalizedMessages.length > MAX_ASSISTANT_MESSAGES) {
    throw new AssistantPlatformError('ASSISTANT_INVALID_REQUEST', 'too many messages in conversation')
  }

  // ADM-041 & BILL-061: Reject system-role injection and non-text file/URL parts that trigger AI SDK downloadAssets SSRF
  for (const message of normalizedMessages) {
    if (message.role === 'system') {
      throw new AssistantPlatformError('ASSISTANT_INVALID_REQUEST', 'system messages are not allowed')
    }
    for (const part of message.parts || []) {
      const partType = typeof (part as { type?: unknown })?.type === 'string'
        ? (part as { type: string }).type
        : ''
      if (message.role === 'user') {
        if (partType !== 'text') {
          throw new AssistantPlatformError('ASSISTANT_INVALID_REQUEST', 'only text message parts are allowed')
        }
      } else if (partType !== 'text' && partType !== 'step-start' && !partType.startsWith('tool-')) {
        throw new AssistantPlatformError('ASSISTANT_INVALID_REQUEST', 'unsupported assistant message part')
      }
    }
  }

  const userConfig = await getUserModelConfig(input.userId)
  const analysisModelKey = userConfig.analysisModel?.trim() || ''
  if (!analysisModelKey) {
    throw new AssistantPlatformError('ASSISTANT_MODEL_NOT_CONFIGURED', 'analysisModel is required')
  }

  const context = normalizeAssistantContext(input.context)
  const skill = getAssistantSkill(input.assistantId)
  const resolved = await resolveAssistantLanguageModel({
    userId: input.userId,
    analysisModelKey,
  })
  const runtimeContext: AssistantRuntimeContext = {
    userId: input.userId,
    assistantId: input.assistantId,
    context,
    analysisModelKey,
    resolvedModel: resolved.resolvedModel,
  }

  const tools = skill.tools ? skill.tools(runtimeContext) : undefined
  const systemPrompt = skill.systemPrompt(runtimeContext)
  const modelMessages = await toModelMessages(normalizedMessages)
  const inputBytes = new TextEncoder().encode(systemPrompt + JSON.stringify(modelMessages)).byteLength
  const inputReserveTokens = Math.max(4_000, inputBytes + 8_192)
  if (inputReserveTokens > MAX_ASSISTANT_INPUT_RESERVE_TOKENS) {
    throw new AssistantPlatformError('ASSISTANT_INVALID_REQUEST', 'conversation input exceeds maximum token budget')
  }

  const maxSteps = skill.maxSteps ?? 4
  const maxOutputTokensPerStep = 8_192
  const preparedBilling = await prepareStreamingTextBilling({
    userId: input.userId,
    projectId: `assistant:${input.assistantId}`,
    action: `assistant_${input.assistantId}`,
    model: analysisModelKey,
    maxInputTokens: inputReserveTokens,
    maxOutputTokens: maxOutputTokensPerStep * maxSteps,
    metadata: {
      assistantId: input.assistantId,
      maxSteps,
    },
  })
  const startedAt = Date.now()
  let billingFinalized = false

  const rollbackBilling = async (errorCode: string) => {
    if (billingFinalized) return
    billingFinalized = true
    await rollbackStreamingTextBilling(preparedBilling)
    await recordServiceUsage({
      provider: resolved.resolvedModel.providerId,
      modelKey: analysisModelKey,
      serviceType: 'llm',
      operation: `assistant:${input.assistantId}`,
      status: 'failed',
      userId: input.userId,
      latencyMs: Date.now() - startedAt,
      errorCode,
    })
  }

  const billingModel = `${resolved.resolvedModel.providerId}::${resolved.resolvedModel.modelId}`
  const settleOrRollback = async (params: {
    inputTokens: number
    outputTokens: number
    units: number
    settleFailureErrorCode: string
    aborted?: boolean
    successErrorCode?: string
  }) => {
    try {
      const settled = await settleStreamingTextBilling(preparedBilling, {
        model: billingModel,
        inputTokens: params.inputTokens,
        outputTokens: params.outputTokens,
      })
      if (settled && 'status' in settled && settled.status === 'failed') {
        throw new Error('Assistant streaming billing settlement returned failed status')
      }
    } catch {
      await rollbackStreamingTextBilling(preparedBilling).catch(() => undefined)
      await recordServiceUsage({
        provider: resolved.resolvedModel.providerId,
        modelKey: analysisModelKey,
        serviceType: 'llm',
        operation: `assistant:${input.assistantId}`,
        status: 'failed',
        userId: input.userId,
        inputTokens: 0,
        outputTokens: 0,
        latencyMs: Date.now() - startedAt,
        errorCode: params.settleFailureErrorCode,
      })
      return
    }
    await recordServiceUsage({
      provider: resolved.resolvedModel.providerId,
      modelKey: analysisModelKey,
      serviceType: 'llm',
      operation: `assistant:${input.assistantId}`,
      status: 'success',
      userId: input.userId,
      inputTokens: params.inputTokens,
      outputTokens: params.outputTokens,
      units: params.units,
      ...(params.aborted ? { metadata: { aborted: true } } : {}),
      latencyMs: Date.now() - startedAt,
      ...(params.successErrorCode ? { errorCode: params.successErrorCode } : {}),
    })
  }

  let result: ReturnType<typeof streamText>
  try {
    result = streamText({
      model: resolved.languageModel,
      system: systemPrompt,
      messages: modelMessages,
      ...(tools ? { tools } : {}),
      stopWhen: stepCountIs(maxSteps),
      temperature: skill.temperature ?? 0.2,
      maxOutputTokens: maxOutputTokensPerStep,
      maxRetries: 0,
      ...(input.signal ? { abortSignal: input.signal } : {}),
      onFinish: async ({ totalUsage }) => {
        if (billingFinalized) return
        billingFinalized = true
        await settleOrRollback({
          inputTokens: totalUsage.inputTokens || 0,
          outputTokens: totalUsage.outputTokens || 0,
          units: maxSteps,
          settleFailureErrorCode: 'ASSISTANT_BILLING_SETTLE_FAILED',
        })
      },
      onError: async () => {
        await rollbackBilling('ASSISTANT_STREAM_FAILED')
      },
      onAbort: async () => {
        if (billingFinalized) return
        // BILL-061: Settle conservative minimum consumed input when client disconnects mid-stream
        billingFinalized = true
        const abortInputTokens = Math.max(1_000, Math.ceil(inputBytes / 3))
        await settleOrRollback({
          inputTokens: abortInputTokens,
          outputTokens: 0,
          units: 1,
          aborted: true,
          successErrorCode: 'ASSISTANT_STREAM_ABORTED',
          settleFailureErrorCode: 'ASSISTANT_STREAM_ABORTED_BILLING_FAILED',
        })
      },
    })
  } catch (error) {
    await rollbackBilling('ASSISTANT_STREAM_START_FAILED')
    throw error
  }

  return result.toUIMessageStreamResponse({
    onError: () => 'ASSISTANT_STREAM_FAILED',
  })
}
