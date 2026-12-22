import { beforeEach, describe, expect, it, vi } from 'vitest'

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

import { runOpenAICompatChatCompletion } from '@/lib/model-gateway/openai-compat/chat'

describe('DeepSeek reasoning=false parameter compatibility in openai-compat/chat', () => {
  beforeEach(() => {
    createChatCompletionMock.mockReset()
  })

  it('sends enable_thinking=false, thinking={type:disabled}, reasoning_effort=none and degrades step-by-step on 400', async () => {
    createChatCompletionMock
      .mockRejectedValueOnce(Object.assign(new Error('unknown parameter: reasoning_effort'), { status: 400 }))
      .mockRejectedValueOnce(Object.assign(new Error('unsupported parameter: thinking'), { status: 400 }))
      .mockResolvedValueOnce({
        id: 'cmpl-1',
        model: 'deepseek-v4.1-flash',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"ok":true}' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      })

    const res = await runOpenAICompatChatCompletion({
      userId: 'user-1',
      providerId: 'openlux',
      modelId: 'deepseek-v4.1-flash',
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0.55,
      reasoning: false,
      maxTokens: 16000,
    })

    expect(createChatCompletionMock).toHaveBeenCalledTimes(3)
    expect(createChatCompletionMock.mock.calls[0][0]).toMatchObject({
      model: 'deepseek-v4.1-flash',
      enable_thinking: false,
      thinking: { type: 'disabled' },
      reasoning_effort: 'none',
      max_tokens: 16000,
    })
    // Step 1 stripped only reasoning_effort, keeping thinking & enable_thinking
    expect(createChatCompletionMock.mock.calls[1][0]).not.toHaveProperty('reasoning_effort')
    expect(createChatCompletionMock.mock.calls[1][0]).toMatchObject({
      enable_thinking: false,
      thinking: { type: 'disabled' },
      max_tokens: 16000,
    })
    // Step 2 stripped only thinking, keeping enable_thinking
    expect(createChatCompletionMock.mock.calls[2][0]).not.toHaveProperty('thinking')
    expect(createChatCompletionMock.mock.calls[2][0]).toMatchObject({
      enable_thinking: false,
      max_tokens: 16000,
    })
    expect(res.choices[0]?.message?.content).toBe('{"ok":true}')
  })
})
