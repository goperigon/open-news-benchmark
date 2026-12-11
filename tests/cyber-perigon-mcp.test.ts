import { describe, expect, test } from 'bun:test'

import { anthropicPerigonMcpMessages, withMessageCacheBreakpoint } from '../src/discovery/anthropic-perigon-mcp.ts'
import { openAiPerigonMcpResponses } from '../src/discovery/openai-perigon-mcp.ts'
import type { Tool } from '@modelcontextprotocol/client'

import {
  PERIGON_MCP_TOOL_ALLOWLIST,
  connectPerigonMcpSession,
  perigonMcpEndpointUrl,
  type PerigonMcpTransport,
} from '../src/discovery/perigon-mcp-agent.ts'
import { allDiscoveryAdapters } from '../src/discovery/registry.ts'
import { incidentsFromLlmReply } from '../src/cyber/llm-reply.ts'
import { setEventBenchContext } from '../src/event-bench/context.ts'
import { loadEventDefinition, loadEventHarnessConfig } from '../src/lib/load-event-definition.ts'

setEventBenchContext({
  slug: 'cyber-breach',
  definition: loadEventDefinition('cyber-breach'),
  harness: loadEventHarnessConfig(),
})

function fakeTool(name: string): Tool {
  return {
    name,
    description: name,
    inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
  } as Tool
}

function createFakeMcpTransport(options?: {
  onCall?: (name: string, args: Record<string, unknown>) => { text: string; isError?: boolean }
}): PerigonMcpTransport {
  return {
    async listTools() {
      return PERIGON_MCP_TOOL_ALLOWLIST.map((name) => fakeTool(name))
    },
    async callTool(name, args) {
      if (options?.onCall) {
        const result = options.onCall(name, args)
        return { text: result.text, isError: Boolean(result.isError) }
      }
      return { text: `ok:${name}`, isError: false }
    },
    async close() {},
  }
}

describe('Perigon MCP core', () => {
  test('endpoint advertises only allowlisted tools', () => {
    const url = perigonMcpEndpointUrl()
    expect(url.hostname).toBe('mcp.perigon.io')
    const toolsParam = url.searchParams.get('tools') ?? ''
    const listed = toolsParam.split(',').filter(Boolean).sort()
    expect(listed).toEqual([...PERIGON_MCP_TOOL_ALLOWLIST].sort())
  })

  test('rejects monitor and write tools before MCP transport', async () => {
    const session = await connectPerigonMcpSession({ transport: createFakeMcpTransport() })
    const blocked = await session.executeTool('list_monitors', {})
    expect(blocked).toContain('not allowlisted')
    expect(session.audit.at(-1)?.isError).toBe(true)
    await session.close()
  })

  test('local tool list matches allowlist', async () => {
    const session = await connectPerigonMcpSession({ transport: createFakeMcpTransport() })
    const names = session.openAiFunctionTools().map((tool) => tool.name).sort()
    expect(names).toEqual([...PERIGON_MCP_TOOL_ALLOWLIST].sort())
    await session.close()
  })
})

describe('OpenAI + Perigon MCP loop', () => {
  test('executes function_call through MCP without web_search_preview', async () => {
    const bodies: Record<string, unknown>[] = []
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      bodies.push(body)
      if (!('previous_response_id' in body)) {
        return new Response(
          JSON.stringify({
            id: 'resp_1',
            output: [
              {
                type: 'function_call',
                call_id: 'call_1',
                name: 'search_news_articles',
                arguments: '{"q":"ransomware"}',
              },
            ],
          }),
          { status: 200 },
        )
      }
      return new Response(
        JSON.stringify({
          id: 'resp_2',
          output: [
            {
              type: 'message',
              content: [{ type: 'output_text', text: 'One incident: Acme https://example.com/acme' }],
            },
          ],
          output_text: 'One incident: Acme https://example.com/acme',
        }),
        { status: 200 },
      )
    }) as unknown as typeof fetch

    const result = await openAiPerigonMcpResponses(
      { model: 'gpt-4.1', system: 'sys', user: 'user' },
      { fetchFn, mcpTransport: createFakeMcpTransport() },
    )
    expect(result.error).toBeUndefined()
    expect(result.text).toContain('Acme')
    const firstTools = bodies[0]?.tools
    expect(Array.isArray(firstTools)).toBe(true)
    for (const tool of firstTools as Array<{ type?: string; name?: string }>) {
      expect(tool.type).toBe('function')
      expect(PERIGON_MCP_TOOL_ALLOWLIST.includes(tool.name as (typeof PERIGON_MCP_TOOL_ALLOWLIST)[number])).toBe(true)
    }
    expect(JSON.stringify(bodies)).not.toContain('web_search_preview')
  })

  test('rejects follow-up when function_call_output is missing (OpenAI contract)', async () => {
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      if (!('previous_response_id' in body)) {
        return new Response(
          JSON.stringify({
            id: 'resp_1',
            output: [
              {
                type: 'function_call',
                call_id: 'call_must_answer',
                name: 'search_news_articles',
                arguments: '{}',
              },
            ],
          }),
          { status: 200 },
        )
      }
      const input = body.input as unknown[]
      const answered = Array.isArray(input) &&
        input.some(
          (item) =>
            typeof item === 'object' &&
            item !== null &&
            'type' in item &&
            item.type === 'function_call_output' &&
            'call_id' in item &&
            item.call_id === 'call_must_answer',
        )
      if (!answered) {
        return new Response(
          JSON.stringify({
            error: {
              message: 'No tool output found for function call call_must_answer.',
              type: 'invalid_request_error',
            },
          }),
          { status: 400 },
        )
      }
      return new Response(
        JSON.stringify({ id: 'resp_2', output_text: 'No incidents.', output: [] }),
        { status: 200 },
      )
    }) as unknown as typeof fetch

    const result = await openAiPerigonMcpResponses(
      { model: 'gpt-5.5-2026-04-23', system: 'sys', user: 'user' },
      { fetchFn, mcpTransport: createFakeMcpTransport() },
    )
    expect(result.error).toBeUndefined()
    expect(result.text).toContain('No incidents')
  })

  test('sums usage across every turn into the MCP payload', async () => {
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      if (!('previous_response_id' in body)) {
        return new Response(
          JSON.stringify({
            id: 'resp_1',
            output: [{ type: 'function_call', call_id: 'call_1', name: 'search_news_articles', arguments: '{}' }],
            usage: { input_tokens: 2000, output_tokens: 50, input_tokens_details: { cached_tokens: 0 } },
          }),
          { status: 200 },
        )
      }
      return new Response(
        JSON.stringify({
          id: 'resp_2',
          output_text: 'No incidents.',
          output: [],
          usage: { input_tokens: 3000, output_tokens: 20, input_tokens_details: { cached_tokens: 1920 } },
        }),
        { status: 200 },
      )
    }) as unknown as typeof fetch

    const result = await openAiPerigonMcpResponses(
      { model: 'gpt-4.1', system: 'sys', user: 'user' },
      { fetchFn, mcpTransport: createFakeMcpTransport() },
    )
    const mcp = (result.raw as { mcp: { providerTurns: number; usageTotals: Record<string, number> } }).mcp
    expect(mcp.providerTurns).toBe(2)
    expect(mcp.usageTotals['input_tokens']).toBe(5000)
    expect(mcp.usageTotals['output_tokens']).toBe(70)
    expect(mcp.usageTotals['input_tokens_details.cached_tokens']).toBe(1920)
  })
})

describe('Anthropic + Perigon MCP loop', () => {
  test('executes tool_use through MCP without native web search', async () => {
    let call = 0
    const fetchFn = (async () => {
      call += 1
      if (call === 1) {
        return new Response(
          JSON.stringify({
            stop_reason: 'tool_use',
            content: [
              {
                type: 'tool_use',
                id: 'tu_1',
                name: 'search_news_articles',
                input: { q: 'breach' },
              },
            ],
          }),
          { status: 200 },
        )
      }
      return new Response(
        JSON.stringify({
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Incident at Beta https://example.com/beta' }],
        }),
        { status: 200 },
      )
    }) as unknown as typeof fetch

    const result = await anthropicPerigonMcpMessages(
      { model: 'claude-sonnet-5-5', system: 'sys', user: 'user' },
      { fetchFn, mcpTransport: createFakeMcpTransport() },
    )
    expect(result.error).toBeUndefined()
    expect(result.text).toContain('Beta')
  })

  test('caches system prompt and only the newest message, and sums usage per turn', async () => {
    const bodies: Record<string, unknown>[] = []
    let call = 0
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      call += 1
      if (call === 1) {
        return new Response(
          JSON.stringify({
            stop_reason: 'tool_use',
            content: [{ type: 'tool_use', id: 'tu_1', name: 'search_news_articles', input: { q: 'breach' } }],
            usage: { input_tokens: 100, output_tokens: 40, cache_creation_input_tokens: 4000, cache_read_input_tokens: 0 },
          }),
          { status: 200 },
        )
      }
      return new Response(
        JSON.stringify({
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'No incidents.' }],
          usage: { input_tokens: 60, output_tokens: 10, cache_creation_input_tokens: 900, cache_read_input_tokens: 4000 },
        }),
        { status: 200 },
      )
    }) as unknown as typeof fetch

    const result = await anthropicPerigonMcpMessages(
      { model: 'claude-sonnet-5-5', system: 'sys', user: 'user' },
      { fetchFn, mcpTransport: createFakeMcpTransport() },
    )

    const second = bodies[1] as {
      system: Array<{ cache_control?: unknown }>
      messages: Array<{ content: Array<{ cache_control?: unknown }> | string }>
    }
    expect(second.system[0]?.cache_control).toEqual({ type: 'ephemeral' })
    const breakpoints = JSON.stringify(second.messages).split('"cache_control"').length - 1
    expect(breakpoints).toBe(1)
    const lastContent = second.messages.at(-1)?.content
    expect(Array.isArray(lastContent) && lastContent.at(-1)?.cache_control).toEqual({ type: 'ephemeral' })

    const mcp = (result.raw as { mcp: { providerTurns: number; usageTotals: Record<string, number> } }).mcp
    expect(mcp.providerTurns).toBe(2)
    expect(mcp.usageTotals['cache_read_input_tokens']).toBe(4000)
    expect(mcp.usageTotals['cache_creation_input_tokens']).toBe(4900)
    expect(mcp.usageTotals['output_tokens']).toBe(50)
  })
})

describe('withMessageCacheBreakpoint', () => {
  test('converts a string message to a cached text block without mutating input', () => {
    const messages = [{ role: 'user' as const, content: 'hello' }]
    const marked = withMessageCacheBreakpoint(messages)
    expect(marked[0]?.content).toEqual([{ type: 'text', text: 'hello', cache_control: { type: 'ephemeral' } }])
    expect(messages[0]?.content).toBe('hello')
  })
})

describe('MCP scoring and registry', () => {
  test('URL only in tool payload does not score when final answer omits it', () => {
    const finalText = 'No incidents this poll.'
    const toolOnlyUrl = 'https://only-in-mcp-tool.example/breach'
    const mcpScored = incidentsFromLlmReply(finalText, [])
    const nativeWeb = incidentsFromLlmReply(finalText, [toolOnlyUrl])
    expect(mcpScored[0]?.citationUrls).toEqual([])
    expect(nativeWeb[0]?.citationUrls).toContain(toolOnlyUrl)
  })

  test('registry includes MCP participants and excludes perigon_search', () => {
    const ids = allDiscoveryAdapters().map((adapter) => adapter.id)
    expect(ids).toContain('openai_perigon_mcp')
    expect(ids).toContain('anthropic_perigon_mcp')
    expect(ids).not.toContain('perigon_search')
  })
})
