import { beforeEach, describe, expect, it, vi } from 'vitest'

const getUserModelConfigMock = vi.hoisted(() =>
  vi.fn(async (): Promise<{ analysisModel: string | null }> => ({ analysisModel: null })),
)
const billingMock = vi.hoisted(() => ({
  prepareStreamingTextBilling: vi.fn(),
  rollbackStreamingTextBilling: vi.fn(),
  settleStreamingTextBilling: vi.fn(),
}))
const recordServiceUsageMock = vi.hoisted(() => vi.fn())
const streamCapture = vi.hoisted(() => ({
  lastArgs: null as null | {
    onFinish?: (event: { totalUsage: { inputTokens?: number; outputTokens?: number } }) => Promise<void>
    onAbort?: () => Promise<void>
    onError?: () => Promise<void>
  },
}))
const streamTextMock = vi.hoisted(() =>
  vi.fn((args: NonNullable<typeof streamCapture.lastArgs>) => {
    streamCapture.lastArgs = args
    return {
      toUIMessageStreamResponse: () => new Response('ok', { status: 200 }),
    }
  }),
)

vi.mock('@/lib/config-service', () => ({
  getUserModelConfig: getUserModelConfigMock,
}))
vi.mock('@/lib/billing/service', () => billingMock)
vi.mock('@/lib/platform-services/usage', () => ({
  recordServiceUsage: recordServiceUsageMock,
}))
vi.mock('@/lib/assistant-platform/registry', () => ({
  getAssistantSkill: vi.fn(() => ({
    id: 'tutorial',
    systemPrompt: () => 'system prompt',
    maxSteps: 3,
  })),
}))
vi.mock('@/lib/llm/runtime-shared', () => ({
  resolveLlmRuntimeModel: vi.fn(async () => ({
    provider: 'openlux',
    modelId: 'gpt-5',
  })),
}))
vi.mock('@/lib/api-config', () => ({
  getProviderKey: (provider: string) => provider,
  getProviderConfig: vi.fn(async () => ({ apiKey: 'test-key', baseUrl: 'https://openlux.test/v1' })),
}))
vi.mock('@ai-sdk/openai', () => ({
  createOpenAI: () => ({
    chat: () => ({ modelId: 'gpt-5' }),
  }),
}))
vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>()
  return {
    ...actual,
    streamText: streamTextMock,
  }
})

import { AssistantPlatformError } from '@/lib/assistant-platform'
import { createAssistantChatResponse } from '@/lib/assistant-platform/runtime'

const validMessages = [{
  id: 'u1',
  role: 'user',
  parts: [{ type: 'text', text: 'hello assistant' }],
}]

describe('assistant-platform runtime', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    streamCapture.lastArgs = null
    getUserModelConfigMock.mockResolvedValue({ analysisModel: null })
    billingMock.prepareStreamingTextBilling.mockResolvedValue({
      id: 'stream-1',
      userId: 'user-1',
      projectId: 'assistant:tutorial',
      model: 'nori::nori-gpt',
      billingInfo: { billable: true, status: 'frozen', freezeId: 'freeze-1' },
    })
    billingMock.settleStreamingTextBilling.mockResolvedValue({ status: 'settled' })
    billingMock.rollbackStreamingTextBilling.mockResolvedValue({ status: 'rolled_back' })
  })

  it('throws invalid request when messages payload is malformed', async () => {
    await expect(createAssistantChatResponse({
      userId: 'user-1',
      assistantId: 'tutorial',
      context: {},
      messages: { invalid: true },
    })).rejects.toMatchObject({
      code: 'ASSISTANT_INVALID_REQUEST',
    } as Partial<AssistantPlatformError>)
  })

  it('throws missing model when analysisModel is not configured', async () => {
    await expect(createAssistantChatResponse({
      userId: 'user-1',
      assistantId: 'tutorial',
      context: {
        providerId: 'openai-compatible:oa-1',
      },
      messages: validMessages,
    })).rejects.toMatchObject({
      code: 'ASSISTANT_MODEL_NOT_CONFIGURED',
    } as Partial<AssistantPlatformError>)
  })

  it('rolls back pending freeze and records failed usage when settleStreamingTextBilling throws in onFinish', async () => {
    getUserModelConfigMock.mockResolvedValueOnce({ analysisModel: 'nori::nori-gpt' })
    billingMock.settleStreamingTextBilling.mockRejectedValueOnce(new Error('DB settle error'))

    const response = await createAssistantChatResponse({
      userId: 'user-1',
      assistantId: 'tutorial',
      context: {},
      messages: validMessages,
    })
    expect(response.status).toBe(200)

    await streamCapture.lastArgs?.onFinish?.({ totalUsage: { inputTokens: 200, outputTokens: 50 } })

    expect(billingMock.rollbackStreamingTextBilling).toHaveBeenCalledTimes(1)
    expect(recordServiceUsageMock).toHaveBeenCalledWith(expect.objectContaining({
      status: 'failed',
      inputTokens: 0,
      outputTokens: 0,
      errorCode: 'ASSISTANT_BILLING_SETTLE_FAILED',
    }))
  })

  it('records accurate settled minimum charge telemetry in onAbort when settlement succeeds, and rolls back if settlement fails', async () => {
    getUserModelConfigMock.mockResolvedValueOnce({ analysisModel: 'nori::nori-gpt' })
    await createAssistantChatResponse({
      userId: 'user-1',
      assistantId: 'tutorial',
      context: {},
      messages: validMessages,
    })

    await streamCapture.lastArgs?.onAbort?.()

    expect(billingMock.settleStreamingTextBilling).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'stream-1' }),
      expect.objectContaining({
        inputTokens: expect.any(Number),
        outputTokens: 0,
      }),
    )
    const settledTokens = billingMock.settleStreamingTextBilling.mock.calls[0]?.[1]?.inputTokens as number
    expect(settledTokens).toBeGreaterThanOrEqual(1_000)
    expect(billingMock.rollbackStreamingTextBilling).not.toHaveBeenCalled()
    expect(recordServiceUsageMock).toHaveBeenCalledWith(expect.objectContaining({
      status: 'success',
      inputTokens: settledTokens,
      outputTokens: 0,
      metadata: { aborted: true },
      errorCode: 'ASSISTANT_STREAM_ABORTED',
    }))

    vi.clearAllMocks()
    getUserModelConfigMock.mockResolvedValueOnce({ analysisModel: 'nori::nori-gpt' })
    billingMock.settleStreamingTextBilling.mockRejectedValueOnce(new Error('settle failed on abort'))
    await createAssistantChatResponse({
      userId: 'user-1',
      assistantId: 'tutorial',
      context: {},
      messages: validMessages,
    })

    await streamCapture.lastArgs?.onAbort?.()

    expect(billingMock.rollbackStreamingTextBilling).toHaveBeenCalledTimes(1)
    expect(recordServiceUsageMock).toHaveBeenCalledWith(expect.objectContaining({
      status: 'failed',
      inputTokens: 0,
      outputTokens: 0,
      errorCode: 'ASSISTANT_STREAM_ABORTED_BILLING_FAILED',
    }))
  })
})
