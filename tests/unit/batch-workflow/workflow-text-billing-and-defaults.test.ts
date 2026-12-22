import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_WORKFLOW_MODEL_CONFIG,
  pickCreateWorkflowDefaultImageModelKey,
  pickCreateWorkflowDefaultTextModelKey,
} from '@/lib/batch-workflow/types'
import { BUILTIN_WORKFLOW_SKILLS } from '@/lib/batch-workflow/builtin-presets'
import { calcRetailText } from '@/lib/billing/cost'
import { InsufficientBalanceError } from '@/lib/billing/errors'
import { recordTextUsage } from '@/lib/billing/runtime-usage'
import { withLogContext } from '@/lib/logging/context'

const billingState = vi.hoisted(() => ({
  balance: 100,
  frozen: 0,
  discountRate: 1.0,
  freezes: new Map<string, { id: string; idempotencyKey: string; amount: number; status: string }>(),
  usageCosts: [] as Array<{ apiType: string; model: string; cost: number; quantity: number; metadata?: unknown }>,
  freezeCounter: 0,
}))

const mocks = vi.hoisted(() => ({
  runModelGatewayTextCompletion: vi.fn(),
  getSpendableBalance: vi.fn(),
  assertDailyLimit: vi.fn(),
}))

vi.mock('@/lib/model-gateway/llm', () => ({
  runModelGatewayTextCompletion: mocks.runModelGatewayTextCompletion,
}))

vi.mock('@/lib/llm-client', () => ({
  getCompletionContent: (completion: { choices?: Array<{ message?: { content?: unknown } }> }) => {
    const raw = completion?.choices?.[0]?.message?.content
    if (typeof raw === 'string') return raw
    if (Array.isArray(raw)) {
      return raw
        .filter((part: { type?: string }) => part?.type !== 'reasoning')
        .map((part: { text?: string }) => part?.text ?? '')
        .join('')
    }
    return ''
  },
}))

vi.mock('@/lib/platform-services/config', () => ({
  getPlatformServiceConfigResponse: () => ({ models: [], defaults: {} }),
}))

vi.mock('@/lib/platform-services/model-selection', () => ({
  resolveModelKeyForViewer: (_cfg: unknown, key: string) => ({
    allowed: true,
    modelKey: key || 'nori::nori-gemini',
    runtimeModelKey: key?.includes('deepseek-v4-pro')
      ? 'openlux::deepseek-v4-pro'
      : 'openlux::gemini-3.6-flash',
  }),
  listSelectableModelsForViewer: () => [
    { modelKey: 'nori::nori-gemini', runtimeModelKey: 'openlux::gemini-3.6-flash' },
    { modelKey: 'nori::nori-deepseek-pro', runtimeModelKey: 'openlux::deepseek-v4-pro' },
  ],
}))

vi.mock('@/lib/api-config', () => ({
  resolveModelSelection: vi.fn(async (_u: string, key: string) => ({ modelKey: key })),
}))

vi.mock('@/lib/billing/generation-gate', () => ({
  requireGenerationCredit: vi.fn(async () => {
    if (billingState.balance <= 0) {
      throw new InsufficientBalanceError(0.01, billingState.balance)
    }
    return { balance: billingState.balance, frozenAmount: billingState.frozen }
  }),
}))

vi.mock('@/lib/billing/ledger', () => ({
  getBalance: vi.fn(async () => ({
    balance: billingState.balance,
    frozenAmount: billingState.frozen,
    totalSpent: 0,
  })),
  resolveFundingSource: vi.fn(async () => ({ pointMode: 'independent' })),
  getFreezeByIdempotencyKey: vi.fn(async (key: string) => {
    for (const freeze of billingState.freezes.values()) {
      if (freeze.idempotencyKey === key) return freeze
    }
    return null
  }),
  freezeBalance: vi.fn(async (_payerId: string, amount: number, opts?: { idempotencyKey?: string }) => {
    if (billingState.balance < amount) return null
    const idempotencyKey = opts?.idempotencyKey || `k_${++billingState.freezeCounter}`
    for (const existing of billingState.freezes.values()) {
      if (existing.idempotencyKey === idempotencyKey) return null
    }
    const id = `freeze_${++billingState.freezeCounter}`
    billingState.balance = Math.round((billingState.balance - amount) * 1e6) / 1e6
    billingState.frozen = Math.round((billingState.frozen + amount) * 1e6) / 1e6
    billingState.freezes.set(id, { id, idempotencyKey, amount, status: 'pending' })
    return id
  }),
  increasePendingFreezeAmount: vi.fn(async (freezeId: string, delta: number) => {
    const f = billingState.freezes.get(freezeId)
    if (!f || billingState.balance < delta) return false
    billingState.balance = Math.round((billingState.balance - delta) * 1e6) / 1e6
    billingState.frozen = Math.round((billingState.frozen + delta) * 1e6) / 1e6
    f.amount += delta
    return true
  }),
  confirmChargeWithRecord: vi.fn(async (
    freezeId: string,
    record: { apiType: string; model: string; quantity: number; metadata?: unknown },
    opts?: { chargedAmount?: number },
  ) => {
    const f = billingState.freezes.get(freezeId)
    if (!f) return false
    const charged = opts?.chargedAmount ?? f.amount
    const refund = Math.max(0, f.amount - charged)
    billingState.frozen = Math.round((billingState.frozen - f.amount) * 1e6) / 1e6
    billingState.balance = Math.round((billingState.balance + refund) * 1e6) / 1e6
    f.status = 'confirmed'
    billingState.usageCosts.push({
      apiType: record.apiType,
      model: record.model,
      cost: charged,
      quantity: record.quantity,
      metadata: record.metadata,
    })
    return true
  }),
  rollbackFreeze: vi.fn(async (freezeId: string) => {
    const f = billingState.freezes.get(freezeId)
    if (!f || f.status !== 'pending') return false
    billingState.frozen = Math.round((billingState.frozen - f.amount) * 1e6) / 1e6
    billingState.balance = Math.round((billingState.balance + f.amount) * 1e6) / 1e6
    f.status = 'rolled_back'
    return true
  }),
  recordShadowUsage: vi.fn(async () => undefined),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findMany: async () => [] },
    userPreference: { findUnique: vi.fn(async () => null) },
    membershipSubscription: {
      findUnique: vi.fn(async () => (
        billingState.discountRate < 1
          ? {
              status: 'active',
              currentPeriodEnd: new Date(Date.now() + 86_400_000),
              discountRate: billingState.discountRate,
            }
          : null
      )),
    },
  },
}))

import { callWorkflowLlmJson } from '@/lib/batch-workflow/executor'
import { analyzeStorageVideoForStage1 } from '@/lib/batch-workflow/long-video-understanding'
import { understandLocalVideoFileWithSkill } from '@/lib/volcengine/video-understanding'
import { withTextUsageCollection } from '@/lib/billing/runtime-usage'

describe('Workflow low-cost defaults', () => {
  it('uses DeepSeek Flash, cheapest image, and Wan 3.0 as workflow defaults and removes hardcoded nori-gpt in builtin presets', () => {
    expect(DEFAULT_WORKFLOW_MODEL_CONFIG.textModelKey).toBe('nori::nori-deepseek')
    expect(DEFAULT_WORKFLOW_MODEL_CONFIG.imageModelKey).toBe('nori::nori-image-fast')
    expect(DEFAULT_WORKFLOW_MODEL_CONFIG.videoModelKey).toBe('nori::wan3.0')

    // Text selector priority: nori::nori-deepseek / deepseek*flash -> nori::nori-gemini -> other gemini*flash
    expect(pickCreateWorkflowDefaultTextModelKey([
      { modelKey: 'nori::nori-gpt', available: true },
      { modelKey: 'nori::nori-gemini', available: true },
      { modelKey: 'nori::nori-deepseek', available: true },
    ])).toBe('nori::nori-deepseek')

    expect(pickCreateWorkflowDefaultTextModelKey([
      { modelKey: 'nori::nori-gpt', available: true },
      { modelKey: 'openlux::gemini-3-flash-preview', available: true },
      { modelKey: 'openlux::deepseek-v4.1-flash', available: true },
    ])).toBe('openlux::deepseek-v4.1-flash')

    expect(pickCreateWorkflowDefaultTextModelKey([
      { modelKey: 'nori::nori-gpt', available: true },
      { modelKey: 'openlux::gemini-3-flash-preview', available: true },
      { modelKey: 'nori::nori-deepseek-pro', available: true },
    ])).toBe('openlux::gemini-3-flash-preview')

    // Image selector strictly picks cheapest positive unitPriceCny
    expect(pickCreateWorkflowDefaultImageModelKey([
      { modelKey: 'nori::nori-image-pro', available: true, unitPriceCny: 0.30 },
      { modelKey: 'nori::nori-image-2.6', available: true, unitPriceCny: 0.10 },
      { modelKey: 'nori::nori-image', available: true, unitPriceCny: 0.50 },
    ])).toBe('nori::nori-image-2.6')

    // Builtin presets contain zero hardcoded nori::nori-gpt
    for (const skill of BUILTIN_WORKFLOW_SKILLS) {
      expect(skill.modelPreferences?.llmModelKey).not.toBe('nori::nori-gpt')
    }
    const presetSource = fs.readFileSync(
      path.join(process.cwd(), 'src/lib/batch-workflow/builtin-presets.ts'),
      'utf8',
    )
    expect(presetSource).not.toContain("llmModelKey: 'nori::nori-gpt'")
  })
})

describe('Workflow Text LLM & S1 Video Understanding formal wallet billing', () => {
  let prevBillingMode: string | undefined

  beforeEach(() => {
    vi.clearAllMocks()
    prevBillingMode = process.env.BILLING_MODE
    process.env.BILLING_MODE = 'ENFORCE'
    billingState.balance = 100
    billingState.frozen = 0
    billingState.discountRate = 1.0
    billingState.freezes.clear()
    billingState.usageCosts = []
    billingState.freezeCounter = 0
  })

  afterEach(() => {
    if (prevBillingMode === undefined) delete process.env.BILLING_MODE
    else process.env.BILLING_MODE = prevBillingMode
  })

  it('charges wallet via withTextBilling using unified 1.0x nori::nori-gemini retail price with zero double billing', async () => {
    billingState.discountRate = 0.85
    mocks.runModelGatewayTextCompletion.mockImplementation(async () => {
      // Simulate runtime-shared.ts recording actual usage inside chatCompletion
      recordTextUsage({
        model: 'openlux::gemini-3.6-flash',
        inputTokens: 5000,
        outputTokens: 2000,
      })
      return {
        choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5000, completion_tokens: 2000 },
      }
    })

    const res = await callWorkflowLlmJson({
      workspaceOwnerId: 'user-1',
      actorId: 'user-1',
      projectId: 'proj-1',
      action: 'script_rewrite',
      modelKey: 'nori::nori-gemini',
      systemPrompt: 'sys',
      userPrompt: 'hello',
      maxTokens: 2000,
    })

    expect(res.json).toEqual({ ok: true })
    expect(billingState.usageCosts).toHaveLength(1)
    expect(billingState.usageCosts[0].apiType).toBe('text')
    expect(billingState.usageCosts[0].quantity).toBe(7000)

    const expectedCost = Math.round(calcRetailText('nori::nori-gemini', 5000, 2000, 1.0) * 1e6) / 1e6
    expect(billingState.usageCosts[0].cost).toBeCloseTo(expectedCost, 6)
    expect(billingState.balance).toBeCloseTo(100 - expectedCost, 5)
    expect(billingState.frozen).toBeCloseTo(0, 6)
  })

  it('generates unique billingKeys for 4 parallel chunks sharing one requestId without idempotency lock collisions', async () => {
    mocks.runModelGatewayTextCompletion.mockImplementation(async () => {
      recordTextUsage({
        model: 'openlux::gemini-3.6-flash',
        inputTokens: 1000,
        outputTokens: 500,
      })
      return {
        choices: [{ message: { content: '{"chunk":1}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1000, completion_tokens: 500 },
      }
    })

    await withLogContext({ requestId: 'shared-worker-req-1' }, async () => {
      const results = await Promise.all(
        [1, 2, 3, 4].map((idx) => callWorkflowLlmJson({
          workspaceOwnerId: 'user-1',
          actorId: 'user-1',
          projectId: 'proj-1',
          action: 'script_rewrite_chunk',
          modelKey: 'nori::nori-gemini',
          systemPrompt: 'sys',
          userPrompt: `chunk ${idx}`,
          maxTokens: 1000,
        })),
      )
      expect(results).toHaveLength(4)
    })

    expect(billingState.usageCosts).toHaveLength(4)
    const keys = Array.from(billingState.freezes.values()).map((f) => f.idempotencyKey)
    expect(new Set(keys).size).toBe(4)
    expect(keys.every((k) => k.startsWith('wf_llm_'))).toBe(true)
  })

  it('passes through InsufficientBalanceError without wrapping as MODEL_UNAVAILABLE and skips upstream LLM call', async () => {
    billingState.balance = 0.0001
    await expect(callWorkflowLlmJson({
      workspaceOwnerId: 'user-1',
      actorId: 'user-1',
      projectId: 'proj-1',
      action: 'script_rewrite',
      modelKey: 'nori::nori-gemini',
      systemPrompt: 'sys',
      userPrompt: 'hello',
      maxTokens: 6000,
    })).rejects.toBeInstanceOf(InsufficientBalanceError)

    expect(mocks.runModelGatewayTextCompletion).not.toHaveBeenCalled()
  })

  it('skips wallet billing when skipBilling is true (admin skill refinement studio)', async () => {
    billingState.balance = 0
    mocks.runModelGatewayTextCompletion.mockResolvedValueOnce({
      choices: [{ message: { content: '{"refined":true}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 100 },
    })

    const res = await callWorkflowLlmJson({
      workspaceOwnerId: 'admin-1',
      actorId: 'admin-1',
      projectId: 'skill-studio',
      action: 'batch-workflow.skill_refine',
      modelKey: 'nori::nori-gemini',
      systemPrompt: 'sys',
      userPrompt: 'refine',
      skipBilling: true,
    })

    expect(res.json).toEqual({ refined: true })
    expect(billingState.usageCosts).toHaveLength(0)
    expect(billingState.balance).toBe(0)
  })

  it('records text usage in volcengine/video-understanding and bills S1 video understanding via withTextBilling', async () => {
    // 1) Verify volcengine/video-understanding reports usage via recordTextUsage
    const tmpFile = path.join(process.cwd(), `.tmp-test-vid-${Date.now()}.mp4`)
    fs.writeFileSync(tmpFile, Buffer.from('00000018ftypmp42', 'utf8'))
    const prevArkKey = process.env.ARK_API_KEY
    process.env.ARK_API_KEY = 'ark-test-key'

    try {
      const fakeFetch = vi.fn(async (url: string) => {
        if (url.endsWith('/files')) {
          return new Response(JSON.stringify({ id: 'file_1', status: 'active' }), { status: 200 })
        }
        if (url.includes('/files/file_1')) {
          return new Response(JSON.stringify({ id: 'file_1', status: 'active' }), { status: 200 })
        }
        const sse = [
          `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: '{"beats":[]}' })}`,
          `data: ${JSON.stringify({
            type: 'response.completed',
            response: {
              status: 'completed',
              usage: { input_tokens: 12000, output_tokens: 1500 },
            },
          })}`,
        ].join('\n\n')
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      })

      const collected = await withTextUsageCollection(async () => {
        await understandLocalVideoFileWithSkill({
          filePath: tmpFile,
          knownDurationSeconds: 10,
          detectSceneCuts: false,
          fetchImpl: fakeFetch as unknown as typeof fetch,
        })
      })

      expect(collected.textUsage).toEqual([
        { model: 'ark::doubao-seed-2-1-pro-260628', inputTokens: 12000, outputTokens: 1500 },
      ])
    } finally {
      if (prevArkKey === undefined) delete process.env.ARK_API_KEY
      else process.env.ARK_API_KEY = prevArkKey
      fs.rmSync(tmpFile, { force: true })
    }

    // 2) Verify S1 analyzeStorageVideoForStage1 charges wallet via withTextBilling when skipBilling=false
    const analyzed = await analyzeStorageVideoForStage1({
      storageKey: 'videos/demo.mp4',
      itemTitle: 'Demo',
      workspaceOwnerId: 'user-1',
      projectId: 'proj-1',
      videoEngine: 'doubao-seed-2-1-pro',
      systemPrompt: 'sys',
      userPrompt: 'analyze',
      knownDurationSec: 30,
      skipBilling: false,
      callMergeLlmJson: async () => ({ json: {}, modelKey: 'nori::nori-gemini' }),
      deps: {
        downloadObjectToFile: async () => ({ sizeBytes: 1024 }),
        probeLocalVideoMetadata: async () => ({ durationSec: 30, width: 1280, height: 720, sizeBytes: 1024, hasAudio: true }),
        analyzeSinglePassWithDoubao: async () => {
          recordTextUsage({
            model: 'ark::doubao-seed-2-1-pro-260628',
            inputTokens: 12000,
            outputTokens: 1500,
          })
          return {
            fileId: 'file_1',
            model: 'doubao-seed-2-1-pro-260628',
            fps: 1,
            durationSeconds: 30,
            cutHints: [],
            text: '{"beats":[]}',
            json: { beats: [] },
            usage: { inputTokens: 12000, outputTokens: 1500 },
            incomplete: false,
          }
        },
      },
    })

    expect(analyzed.mode).toBe('single_pass')
    expect(billingState.usageCosts).toHaveLength(1)
    expect(billingState.usageCosts[0].apiType).toBe('text')
    expect(billingState.usageCosts[0].quantity).toBe(13500)
    const expectedS1Cost = Math.round(calcRetailText('ark::doubao-seed-2-1-pro-260628', 12000, 1500, 1.0) * 1e6) / 1e6
    expect(billingState.usageCosts[0].cost).toBeCloseTo(expectedS1Cost, 6)
  })

  it('forwards explicit maxTokens to upstream LLM and retries cleanly when attempt 1 returns reasoning-only empty text', async () => {
    mocks.runModelGatewayTextCompletion
      .mockImplementationOnce(async (callArg: { options?: { maxTokens?: number } }) => {
        expect(callArg.options?.maxTokens).toBe(2800)
        recordTextUsage({
          model: 'openlux::deepseek-v4-pro',
          inputTokens: 3000,
          outputTokens: 5000,
        })
        return {
          choices: [{
            message: {
              content: [
                { type: 'reasoning', text: '长篇内部推演但正文为空...' },
                { type: 'text', text: '' },
              ],
            },
            finish_reason: 'length',
          }],
          usage: { prompt_tokens: 3000, completion_tokens: 5000 },
        }
      })
      .mockImplementationOnce(async (callArg: { messages?: Array<{ content?: string }>; options?: { maxTokens?: number } }) => {
        expect(callArg.options?.maxTokens).toBe(2800)
        expect(callArg.messages?.[1]?.content).toContain('上一次调用正文为空')
        recordTextUsage({
          model: 'openlux::deepseek-v4-pro',
          inputTokens: 3100,
          outputTokens: 1800,
        })
        return {
          choices: [{
            message: {
              content: [
                { type: 'reasoning', text: '精简思考' },
                { type: 'text', text: '{"title":"新山药棒传奇"}' },
              ],
            },
            finish_reason: 'stop',
          }],
          usage: { prompt_tokens: 3100, completion_tokens: 1800 },
        }
      })

    const res = await callWorkflowLlmJson({
      workspaceOwnerId: 'user-1',
      actorId: 'user-1',
      projectId: 'proj-1',
      action: 'batch-workflow.script_rewrite.bible',
      modelKey: 'openlux::deepseek-v4-pro',
      systemPrompt: 'sys',
      userPrompt: 'bible prompt',
      maxTokens: 2800,
    })

    expect(res.json).toEqual({ title: '新山药棒传奇' })
    expect(mocks.runModelGatewayTextCompletion).toHaveBeenCalledTimes(2)
    expect(res.usage).toEqual({ inputTokens: 6100, outputTokens: 6800 })
    // Distinct billing keys for attempt 1 and retry attempt 2
    expect(billingState.usageCosts).toHaveLength(2)
  })

  it('throws a clear reasoning-exhaustion error if retry still returns empty text after reasoning', async () => {
    mocks.runModelGatewayTextCompletion.mockResolvedValue({
      choices: [{
        message: {
          content: [
            { type: 'reasoning', text: '持续思考但未输出正文' },
            { type: 'text', text: '' },
          ],
        },
        finish_reason: 'length',
      }],
      usage: { prompt_tokens: 1000, completion_tokens: 16000 },
    })

    await expect(callWorkflowLlmJson({
      workspaceOwnerId: 'user-1',
      actorId: 'user-1',
      projectId: 'proj-1',
      action: 'batch-workflow.script_rewrite.bible',
      modelKey: 'openlux::deepseek-v4-pro',
      systemPrompt: 'sys',
      userPrompt: 'bible prompt',
      skipBilling: true,
    })).rejects.toThrow('思考过程过长导致正文为空')
    expect(mocks.runModelGatewayTextCompletion).toHaveBeenCalledTimes(2)
  })
})
