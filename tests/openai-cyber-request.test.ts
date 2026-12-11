import { afterEach, describe, expect, test } from 'bun:test'

import {
  applyOpenAiCyberCostOptions,
  openAiCyberReasoningEffort,
} from '../src/discovery/openai-cyber-request.ts'

describe('openAiCyberReasoningEffort', () => {
  const prior = process.env.OPENAI_CYBER_REASONING_EFFORT

  afterEach(() => {
    if (prior === undefined) {
      delete process.env.OPENAI_CYBER_REASONING_EFFORT
    } else {
      process.env.OPENAI_CYBER_REASONING_EFFORT = prior
    }
  })

  test('defaults to low when unset', () => {
    delete process.env.OPENAI_CYBER_REASONING_EFFORT
    expect(openAiCyberReasoningEffort()).toBe('low')
  })

  test('honors none to skip reasoning block', () => {
    process.env.OPENAI_CYBER_REASONING_EFFORT = 'none'
    expect(openAiCyberReasoningEffort()).toBeUndefined()
  })
})

describe('applyOpenAiCyberCostOptions', () => {
  test('adds reasoning effort for gpt-5 models', () => {
    const body: Record<string, unknown> = { model: 'gpt-5.5-2026-04-23' }
    applyOpenAiCyberCostOptions(body, 'gpt-5.5-2026-04-23')
    expect(body.reasoning).toEqual({ effort: 'low' })
  })

  test('skips non-reasoning models', () => {
    const body: Record<string, unknown> = { model: 'gpt-4.1' }
    applyOpenAiCyberCostOptions(body, 'gpt-4.1')
    expect(body.reasoning).toBeUndefined()
  })
})
