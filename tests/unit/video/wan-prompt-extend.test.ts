import { describe, expect, it } from 'vitest'
import {
  extractVideoModelId,
  isWanVideoModelKey,
  readExplicitPromptExtend,
  resolveWanPromptExtend,
} from '@/lib/video/wan-prompt-extend'

describe('wan-prompt-extend helpers', () => {
  it('extracts normalized model ids from provider::model keys', () => {
    expect(extractVideoModelId('topenrouter::wan3.0-video')).toBe('wan3.0-video')
    expect(extractVideoModelId(' huimengi::wan3.0-video-value ')).toBe('wan3.0-video-value')
    expect(extractVideoModelId('wan3.0-video-prime')).toBe('wan3.0-video-prime')
    expect(extractVideoModelId('')).toBe('')
    expect(extractVideoModelId(null)).toBe('')
  })

  it('matches Wan video model keys and excludes non-Wan models', () => {
    expect(isWanVideoModelKey('topenrouter::wan3.0-video')).toBe(true)
    expect(isWanVideoModelKey('topenrouter::wan3.0-video-prime')).toBe(true)
    expect(isWanVideoModelKey('huimengi::wan3.0-video')).toBe(true)
    expect(isWanVideoModelKey('huimengi::wan3.0-video-value')).toBe(true)
    expect(isWanVideoModelKey('nori::wan3.0')).toBe(true)
    expect(isWanVideoModelKey('nori::wan3.0-prime')).toBe(true)
    expect(isWanVideoModelKey('bailian::wan2.6-i2v')).toBe(true)
    expect(isWanVideoModelKey('wan2.5-t2v-preview')).toBe(true)
    expect(isWanVideoModelKey('wanx2.1-kf2v-plus')).toBe(true)
    expect(isWanVideoModelKey('wan')).toBe(true)

    expect(isWanVideoModelKey('topenrouter::doubao-seedance-2-5-260628')).toBe(false)
    expect(isWanVideoModelKey('huimengi::seedance-2.5')).toBe(false)
    expect(isWanVideoModelKey('kuaizi::kling-v3-omni')).toBe(false)
    expect(isWanVideoModelKey('kuaizi::happyhorse-1.0')).toBe(false)
    expect(isWanVideoModelKey('huimengi::minimax-h3')).toBe(false)
    expect(isWanVideoModelKey('openlux::gpt-5.4')).toBe(false)
    expect(isWanVideoModelKey('wander-video-1')).toBe(false)
    expect(isWanVideoModelKey('')).toBe(false)
    expect(isWanVideoModelKey(undefined)).toBe(false)
  })

  it('reads explicit boolean promptExtend / prompt_extend by source precedence', () => {
    expect(readExplicitPromptExtend({ promptExtend: false }, { promptExtend: true })).toBe(false)
    expect(readExplicitPromptExtend({ promptExtend: undefined }, { prompt_extend: false })).toBe(false)
    expect(readExplicitPromptExtend({ prompt_extend: true })).toBe(true)
    expect(readExplicitPromptExtend({ promptExtend: 'true' }, { prompt_extend: 1 })).toBeUndefined()
    expect(readExplicitPromptExtend(null, undefined, {})).toBeUndefined()
  })

  it('defaults Wan models to promptExtend=false, preserves explicit true/false overrides, and omits non-Wan models', () => {
    expect(resolveWanPromptExtend({ modelKey: 'topenrouter::wan3.0-video' })).toBe(false)
    expect(resolveWanPromptExtend({ modelKey: 'nori::wan3.0' })).toBe(false)
    expect(resolveWanPromptExtend({
      modelKey: 'huimengi::wan3.0-video-value',
      sources: [{ promptExtend: undefined }, { prompt_extend: false }],
    })).toBe(false)
    expect(resolveWanPromptExtend({
      modelKey: 'topenrouter::wan3.0-video',
      sources: [{ promptExtend: true }],
    })).toBe(true)
    expect(resolveWanPromptExtend({
      modelKey: 'huimengi::wan3.0-video-value',
      sources: [{ promptExtend: undefined }, { prompt_extend: true }],
    })).toBe(true)
    expect(resolveWanPromptExtend({
      modelKey: 'topenrouter::doubao-seedance-2-5-260628',
      sources: [{ promptExtend: true }],
    })).toBeUndefined()
    expect(resolveWanPromptExtend({
      modelKey: 'topenrouter::custom-wan-alias',
      supported: true,
    })).toBe(false)
    expect(resolveWanPromptExtend({
      modelKey: 'topenrouter::custom-wan-alias',
      supported: true,
      sources: [{ prompt_extend: true }],
    })).toBe(true)
    expect(resolveWanPromptExtend({
      modelKey: 'topenrouter::wan3.0-video',
      supported: false,
      sources: [{ promptExtend: true }],
    })).toBeUndefined()
  })
})
