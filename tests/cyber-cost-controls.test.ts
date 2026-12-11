import { afterEach, describe, expect, test } from 'bun:test'

import {
  loadCyberCostControls,
  logCyberCostControlsPreflight,
  resetCyberCostControlsCache,
} from '../src/cyber/cost-controls.ts'
import { loadCyberBreachConfig } from '../src/lib/load-config.ts'
import {
  mcpMaxPollMs,
  mcpMaxToolCallsPerPoll,
  mcpMaxToolResultChars,
  PERIGON_MCP_TOOL_ALLOWLIST,
  PerigonMcpSession,
  slimMcpToolResultText,
  type PerigonMcpTransport,
} from '../src/discovery/perigon-mcp-agent.ts'
import type { Tool } from '@modelcontextprotocol/client'

describe('loadCyberCostControls', () => {
  afterEach(() => {
    resetCyberCostControlsCache()
  })

  test('loads caps from committed cyber-breach config', () => {
    const config = loadCyberBreachConfig()
    const controls = loadCyberCostControls()
    expect(controls.mcpMaxToolCallsPerPoll).toBe(config.mcpMaxToolCallsPerPoll)
    expect(controls.mcpMaxTokenPressurePerPoll).toBe(config.mcpMaxTokenPressurePerPoll)
    expect(mcpMaxPollMs()).toBe(config.mcpMaxPollMs)
    expect(mcpMaxToolCallsPerPoll()).toBe(config.mcpMaxToolCallsPerPoll)
    expect(mcpMaxToolResultChars()).toBe(config.mcpMaxToolResultChars)
  })

  test('preflight logs without throwing', () => {
    expect(() => logCyberCostControlsPreflight()).not.toThrow()
  })
})

describe('slimMcpToolResultText', () => {
  test('shrinks article arrays to title and url', () => {
    const raw = JSON.stringify({
      results: Array.from({ length: 60 }, (_, i) => ({
        title: `Story ${i}`,
        url: `https://example.com/${i}`,
        body: 'x'.repeat(5000),
      })),
    })
    const slim = slimMcpToolResultText(raw, 'search_news_articles')
    const parsed: unknown = JSON.parse(slim)
    expect(typeof parsed).toBe('object')
    if (typeof parsed === 'object' && parsed !== null && 'results' in parsed && Array.isArray(parsed.results)) {
      expect(parsed.results.length).toBe(50)
      expect(JSON.stringify(parsed.results[0])).not.toContain('body')
    } else {
      throw new Error('expected slim results array')
    }
    expect(slim.length).toBeLessThan(raw.length / 10)
  })

  test('slims Perigon tagged article blocks to whitelisted fields', () => {
    const raw = [
      'Got 396235 articles (page 0 of 132078)',
      '<articles>',
      '<article id="abc" title="Pluxee breach">',
      'URL: https://www.vrt.be/vrtnws/nl/2026/11/04/pluxee',
      'Description: Pluxee identified harmful activity on a server.',
      `Content: ${'x'.repeat(4000)}`,
      'Pub Date: 2026-11-04T14:11:40+00:00 (utc)',
      'Image URL: https://cdn.example.com/a.jpg',
      'Relevance Score: 108.5',
      'Language: nl',
      'People: ',
      'Companies: N/A',
      '</article>',
      '</articles>',
    ].join('\n')
    const slim = slimMcpToolResultText(raw, 'search_news_articles')
    expect(slim).toContain('<article id="abc" title="Pluxee breach">')
    expect(slim).toContain('URL: https://www.vrt.be/vrtnws/nl/2026/11/04/pluxee')
    expect(slim).toContain('Pub Date: 2026-11-04T14:11:40+00:00 (utc)')
    expect(slim).toContain('Language: nl')
    expect(slim).not.toContain('Content:')
    expect(slim).not.toContain('Image URL')
    expect(slim).not.toContain('Relevance Score')
    expect(slim).not.toContain('People:')
    expect(slim).not.toContain('Companies:')
    expect(slim.length).toBeLessThan(raw.length / 10)
  })

  test('keeps Content when article has no Description (vector / company news)', () => {
    const raw = [
      '<articles>',
      '<article id="abc" title="Ransomware surge" score="0.63">',
      `Content: ${'breach details '.repeat(80)}`,
      'URL: https://example.com/ransomware',
      'Pub Date: 2026-10-13T16:00:01Z (utc)',
      'Source: securityweek.com',
      '</article>',
      '</articles>',
    ].join('\n')
    const slim = slimMcpToolResultText(raw, 'search_vector_news')
    expect(slim).toContain('Content: breach details')
    expect(slim).toMatch(/Content: .+…$/m)
    expect(slim).toContain('URL: https://example.com/ransomware')
  })

  test('returns original text when not JSON', () => {
    const text = 'plain error message'
    expect(slimMcpToolResultText(text, 'search_news_articles')).toBe(text)
  })
})

function fakeTool(name: string): Tool {
  return {
    name,
    description: name,
    inputSchema: { type: 'object', properties: {} },
  } as Tool
}

describe('PerigonMcpSession token pressure', () => {
  test('tokenPressureExceeded blocks further tool semantics', () => {
    const transport: PerigonMcpTransport = {
      async listTools() {
        return PERIGON_MCP_TOOL_ALLOWLIST.map((name) => fakeTool(name))
      },
      async callTool() {
        return { text: '{"results":[]}', isError: false }
      },
      async close() {},
    }
    const session = new PerigonMcpSession(transport, PERIGON_MCP_TOOL_ALLOWLIST.map((name) => fakeTool(name)))
    session.beginPoll(performance.now())
    session.recordProviderResponse({
      usage: { input_tokens: 500_000, cache_read_input_tokens: 0 },
    })
    expect(session.tokenPressureExceeded()).toBe(true)
    expect(session.budgetExhaustedReason()).toBe('token_pressure')
    expect(session.withinPollBudget()).toBe(false)
  })
})
