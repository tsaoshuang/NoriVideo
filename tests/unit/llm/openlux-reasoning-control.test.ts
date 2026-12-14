import { beforeEach, describe, expect, it, vi } from 'vitest'

const resolveLlmRuntimeModelMock = vi.hoisted(() =>
  vi.fn(async () => ({
    provider: 'openlux',
    modelId: 'qwen3.8-max',
    modelKey: 'openlux::qwen3.8-max',
    llmProtocol: 'chat-completions' as const,
  })),
)
const createChatCompletionMock = vi.hoisted(() => vi.fn())

vi.mock('@/lib/model-gateway/openai-compat/common', () => ({
  resolveOpenAICompatClientConfig: vi.fn(async () => ({
    providerId: 'openlux',
    baseUrl: 'https://api.openlux.ai/v1',
    apiKey: 'sk-test',
  })),
  createOpenAICompatClient: vi.fn(() => ({
    chat: { completions: { create: createChatCompletionMock } },
  })),
}))
vi.mock('@/lib/api-config', () => ({
  getProviderConfig: vi.fn(async () => ({ id: 'openlux', name: 'OpenLux', apiKey: 'sk-test' })),
  getProviderKey: vi.fn((providerId: string) => providerId.split(':')[0] || providerId),
}))
vi.mock('@/lib/llm/runtime-shared', () => ({
  _ulogError: vi.fn(),
  completionUsageSummary: vi.fn((completion: { usage?: unknown }) => completion.usage),
  isRetryableError: vi.fn(() => false),
  llmLogger: { info: vi.fn(), warn: vi.fn() },
  logLlmRawInput: vi.fn(),
  logLlmRawOutput: vi.fn(),
  recordCompletionUsage: vi.fn(),
  recordFailedCompletionUsage: vi.fn(async () => undefined),
  resolveLlmRuntimeModel: resolveLlmRuntimeModelMock,
}))

import { chatCompletion } from '@/lib/llm/chat-completion'
import { chatCompletionStream } from '@/lib/llm/chat-stream'

function streamOf(chunks: unknown[]) {
  return {
    async *[Symbol.asyncIterator]() {
      yield* chunks
    },
  }
}

function mockOpenLuxModel(modelId: string) {
  resolveLlmRuntimeModelMock.mockResolvedValue({
    provider: 'openlux',
    modelId,
    modelKey: `openlux::${modelId}`,
    llmProtocol: 'chat-completions',
  })
}

function makeChatCompletion(model: string, content = '{"ok":true}') {
  return {
    id: 'chatcmpl_1',
    object: 'chat.completion',
    created: 1,
    model,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  }
}

describe('OpenLux reasoning & max_tokens forwarding', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    createChatCompletionMock.mockReset()
    mockOpenLuxModel('qwen3.8-max')
  })

  it('forwards enable_thinking=false and max_tokens on streaming Qwen calls and falls back cleanly on 400', async () => {
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    createChatCompletionMock.mockResolvedValueOnce(
      streamOf([{ choices: [{ delta: { content: '{"ok":true}' } }] }, { choices: [], usage }]),
    )

    const res = await chatCompletionStream(
      'user-1',
      'openlux::qwen3.8-max',
      [{ role: 'user', content: 'hi' }],
      { reasoning: false, maxTokens: 4500 },
    )
    expect(createChatCompletionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'qwen3.8-max',
        enable_thinking: false,
        max_tokens: 4500,
        stream: true,
      }),
    )
    expect(res.choices[0]?.message?.content).toBe('{"ok":true}')

    // Verify 400 unsupported-parameter error automatically retries once without enable_thinking
    createChatCompletionMock.mockReset()
    const badParamErr = Object.assign(new Error('unknown parameter: enable_thinking'), { status: 400 })
    createChatCompletionMock
      .mockRejectedValueOnce(badParamErr)
      .mockResolvedValueOnce(
        streamOf([{ choices: [{ delta: { content: '{"fallback":true}' } }] }, { choices: [], usage }]),
      )

    const fallbackRes = await chatCompletionStream(
      'user-1',
      'openlux::qwen3.8-max',
      [{ role: 'user', content: 'hi' }],
      { reasoning: false, maxTokens: 4500 },
    )
    expect(createChatCompletionMock).toHaveBeenCalledTimes(2)
    expect(createChatCompletionMock.mock.calls[1][0]).not.toHaveProperty('enable_thinking')
    expect(createChatCompletionMock.mock.calls[1][0]).toMatchObject({ max_tokens: 4500 })
    expect(fallbackRes.choices[0]?.message?.content).toBe('{"fallback":true}')
  })

  it('forwards enable_thinking=false and max_tokens on non-streaming Qwen calls too', async () => {
    createChatCompletionMock.mockResolvedValueOnce(makeChatCompletion('qwen3.8-max'))

    await chatCompletion(
      'user-1',
      'openlux::qwen3.8-max',
      [{ role: 'user', content: 'hi' }],
      { reasoning: false, maxTokens: 3200, __skipAutoStream: true },
    )
    expect(createChatCompletionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'qwen3.8-max',
        enable_thinking: false,
        max_tokens: 3200,
      }),
    )
  })

  it('forwards reasoning_effort=minimal when reasoning=false and reasoningEffort=high for GPT-5.6 across sync and stream', async () => {
    mockOpenLuxModel('gpt-5.6-luna')
    createChatCompletionMock.mockResolvedValueOnce(makeChatCompletion('gpt-5.6-luna'))

    await chatCompletion(
      'user-1',
      'openlux::gpt-5.6-luna',
      [{ role: 'user', content: 'hi' }],
      { reasoning: false, maxTokens: 2048, temperature: 0.7, __skipAutoStream: true },
    )
    expect(createChatCompletionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-5.6-luna',
        reasoning_effort: 'minimal',
        max_tokens: 2048,
        temperature: 0.7,
      }),
    )
    expect(createChatCompletionMock.mock.calls[0][0]).not.toHaveProperty('enable_thinking')

    createChatCompletionMock.mockReset()
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    createChatCompletionMock.mockResolvedValueOnce(
      streamOf([{ choices: [{ delta: { content: '{"ok":true}' } }] }, { choices: [], usage }]),
    )

    await chatCompletionStream(
      'user-1',
      'openlux::gpt-5.6-luna',
      [{ role: 'user', content: 'hi' }],
      { reasoningEffort: 'high', maxTokens: 4096 },
    )
    expect(createChatCompletionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-5.6-luna',
        reasoning_effort: 'high',
        max_tokens: 4096,
        stream: true,
        stream_options: { include_usage: true },
      }),
    )
  })

  it('uses reasoning_effort=none when reasoning=false or reasoningEffort=minimal on GPT-6 and preserves high', async () => {
    mockOpenLuxModel('gpt-6-luna')
    createChatCompletionMock.mockResolvedValueOnce(makeChatCompletion('gpt-6-luna'))

    await chatCompletion(
      'user-1',
      'openlux::gpt-6-luna',
      [{ role: 'user', content: 'hi' }],
      { reasoning: false, maxTokens: 3000, temperature: 0.7, __skipAutoStream: true },
    )
    expect(createChatCompletionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-6-luna',
        reasoning_effort: 'none',
        max_tokens: 3000,
        temperature: 0.7,
      }),
    )
    expect(createChatCompletionMock.mock.calls[0][0]).not.toHaveProperty('enable_thinking')

    createChatCompletionMock.mockReset()
    mockOpenLuxModel('gpt-6.1-terra')
    createChatCompletionMock.mockResolvedValueOnce(makeChatCompletion('gpt-6.1-terra'))

    await chatCompletion(
      'user-1',
      'openlux::gpt-6.1-terra',
      [{ role: 'user', content: 'hi' }],
      { reasoningEffort: 'minimal', maxTokens: 2500, __skipAutoStream: true },
    )
    expect(createChatCompletionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-6.1-terra',
        reasoning_effort: 'none',
        max_tokens: 2500,
      }),
    )

    createChatCompletionMock.mockReset()
    mockOpenLuxModel('gpt-6.2-sol')
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    createChatCompletionMock.mockResolvedValueOnce(
      streamOf([{ choices: [{ delta: { content: '{"ok":true}' } }] }, { choices: [], usage }]),
    )

    await chatCompletionStream(
      'user-1',
      'openlux::gpt-6.2-sol',
      [{ role: 'user', content: 'hi' }],
      { reasoningEffort: 'high', maxTokens: 6000 },
    )
    expect(createChatCompletionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-6.2-sol',
        reasoning_effort: 'high',
        max_tokens: 6000,
        stream: true,
      }),
    )
  })

  it('forwards reasoningEffort=high for kimi models when reasoning is enabled', async () => {
    mockOpenLuxModel('kimi-k2.5')
    createChatCompletionMock.mockResolvedValueOnce(makeChatCompletion('kimi-k2.5'))

    await chatCompletion(
      'user-1',
      'openlux::kimi-k2.5',
      [{ role: 'user', content: 'hi' }],
      { reasoningEffort: 'high', maxTokens: 2000, __skipAutoStream: true },
    )
    expect(createChatCompletionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'kimi-k2.5',
        reasoning_effort: 'high',
        max_tokens: 2000,
      }),
    )
  })

  it('retries once stripping reasoning_effort on 400 while preserving max_tokens across sync and stream', async () => {
    mockOpenLuxModel('gpt-6-sol')
    const badReasoningErr = Object.assign(
      new Error("Unsupported value: 'reasoning_effort' does not support 'minimal' with this model."),
      { status: 400 },
    )
    createChatCompletionMock
      .mockRejectedValueOnce(badReasoningErr)
      .mockResolvedValueOnce(makeChatCompletion('gpt-6-sol', '{"syncFallback":true}'))

    const syncRes = await chatCompletion(
      'user-1',
      'openlux::gpt-6-sol',
      [{ role: 'user', content: 'hi' }],
      { reasoningEffort: 'high', maxTokens: 3500, temperature: 0.7, __skipAutoStream: true },
    )
    expect(createChatCompletionMock).toHaveBeenCalledTimes(2)
    expect(createChatCompletionMock.mock.calls[0][0]).toMatchObject({
      reasoning_effort: 'high',
      max_tokens: 3500,
      temperature: 0.7,
    })
    expect(createChatCompletionMock.mock.calls[1][0]).not.toHaveProperty('reasoning_effort')
    expect(createChatCompletionMock.mock.calls[1][0]).toMatchObject({
      max_tokens: 3500,
      temperature: 0.7,
    })
    expect(syncRes.choices[0]?.message?.content).toBe('{"syncFallback":true}')

    createChatCompletionMock.mockReset()
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    createChatCompletionMock
      .mockRejectedValueOnce(badReasoningErr)
      .mockResolvedValueOnce(
        streamOf([{ choices: [{ delta: { content: '{"streamFallback":true}' } }] }, { choices: [], usage }]),
      )

    const streamRes = await chatCompletionStream(
      'user-1',
      'openlux::gpt-6-sol',
      [{ role: 'user', content: 'hi' }],
      { reasoning: false, maxTokens: 3500, temperature: 0.7 },
    )
    expect(createChatCompletionMock).toHaveBeenCalledTimes(2)
    expect(createChatCompletionMock.mock.calls[0][0]).toMatchObject({
      reasoning_effort: 'none',
      max_tokens: 3500,
      temperature: 0.7,
      stream: true,
    })
    expect(createChatCompletionMock.mock.calls[1][0]).not.toHaveProperty('reasoning_effort')
    expect(createChatCompletionMock.mock.calls[1][0]).toMatchObject({
      max_tokens: 3500,
      temperature: 0.7,
      stream: true,
      stream_options: { include_usage: true },
    })
    expect(streamRes.choices[0]?.message?.content).toBe('{"streamFallback":true}')
  })

  it('retries once swapping max_tokens to max_completion_tokens on 400 across sync and stream', async () => {
    mockOpenLuxModel('gpt-5.6-terra')
    const maxTokensErr = Object.assign(
      new Error("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."),
      { status: 400 },
    )
    createChatCompletionMock
      .mockRejectedValueOnce(maxTokensErr)
      .mockResolvedValueOnce(makeChatCompletion('gpt-5.6-terra', '{"swappedSync":true}'))

    const syncRes = await chatCompletion(
      'user-1',
      'openlux::gpt-5.6-terra',
      [{ role: 'user', content: 'hi' }],
      { reasoningEffort: 'high', maxTokens: 4200, temperature: 0.7, __skipAutoStream: true },
    )
    expect(createChatCompletionMock).toHaveBeenCalledTimes(2)
    expect(createChatCompletionMock.mock.calls[0][0]).toMatchObject({
      reasoning_effort: 'high',
      max_tokens: 4200,
      temperature: 0.7,
    })
    expect(createChatCompletionMock.mock.calls[1][0]).not.toHaveProperty('max_tokens')
    expect(createChatCompletionMock.mock.calls[1][0]).toMatchObject({
      reasoning_effort: 'high',
      max_completion_tokens: 4200,
      temperature: 0.7,
    })
    expect(syncRes.choices[0]?.message?.content).toBe('{"swappedSync":true}')

    createChatCompletionMock.mockReset()
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    createChatCompletionMock
      .mockRejectedValueOnce(maxTokensErr)
      .mockResolvedValueOnce(
        streamOf([{ choices: [{ delta: { content: '{"swappedStream":true}' } }] }, { choices: [], usage }]),
      )

    const streamRes = await chatCompletionStream(
      'user-1',
      'openlux::gpt-5.6-terra',
      [{ role: 'user', content: 'hi' }],
      { reasoning: false, maxTokens: 4200, temperature: 0.7 },
    )
    expect(createChatCompletionMock).toHaveBeenCalledTimes(2)
    expect(createChatCompletionMock.mock.calls[0][0]).toMatchObject({
      reasoning_effort: 'minimal',
      max_tokens: 4200,
      temperature: 0.7,
      stream: true,
    })
    expect(createChatCompletionMock.mock.calls[1][0]).not.toHaveProperty('max_tokens')
    expect(createChatCompletionMock.mock.calls[1][0]).toMatchObject({
      reasoning_effort: 'minimal',
      max_completion_tokens: 4200,
      temperature: 0.7,
      stream: true,
      stream_options: { include_usage: true },
    })
    expect(streamRes.choices[0]?.message?.content).toBe('{"swappedStream":true}')
  })

  it('handles sequential 422 reasoning_effort + 400 max_tokens fallbacks and does not retry unrelated 400 errors', async () => {
    mockOpenLuxModel('gpt-6-sol')
    const reasoning422 = Object.assign(new Error("Unrecognized request argument: reasoning_effort"), { status: 422 })
    const maxTokens400 = Object.assign(
      new Error("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."),
      { status: 400 },
    )
    createChatCompletionMock
      .mockRejectedValueOnce(reasoning422)
      .mockRejectedValueOnce(maxTokens400)
      .mockResolvedValueOnce(makeChatCompletion('gpt-6-sol', '{"bothFallbacks":true}'))

    const res = await chatCompletion(
      'user-1',
      'openlux::gpt-6-sol',
      [{ role: 'user', content: 'hi' }],
      { reasoningEffort: 'medium', maxTokens: 5000, __skipAutoStream: true },
    )
    expect(createChatCompletionMock).toHaveBeenCalledTimes(3)
    expect(createChatCompletionMock.mock.calls[2][0]).not.toHaveProperty('reasoning_effort')
    expect(createChatCompletionMock.mock.calls[2][0]).not.toHaveProperty('max_tokens')
    expect(createChatCompletionMock.mock.calls[2][0]).toMatchObject({ max_completion_tokens: 5000 })
    expect(res.choices[0]?.message?.content).toBe('{"bothFallbacks":true}')

    createChatCompletionMock.mockReset()
    const contextLengthErr = Object.assign(
      new Error("This model's maximum context length is 8192 tokens, requested 12000 in max_tokens."),
      { status: 400 },
    )
    createChatCompletionMock.mockRejectedValueOnce(contextLengthErr)

    await expect(
      chatCompletion(
        'user-1',
        'openlux::gpt-6-sol',
        [{ role: 'user', content: 'hi' }],
        { reasoningEffort: 'high', maxTokens: 12000, __skipAutoStream: true },
      ),
    ).rejects.toThrow('maximum context length')
    expect(createChatCompletionMock).toHaveBeenCalledTimes(1)
  })
})
