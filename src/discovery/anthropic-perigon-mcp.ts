import { loadCyberCostControls } from '../cyber/cost-controls.ts'
import {
  compactMcpRawPayload,
  connectPerigonMcpSession,
  parseToolArguments,
  type PerigonMcpTransport,
} from './perigon-mcp-agent.ts'
import { pollLlmJsonDiscovery } from './llm-json-discovery.ts'
import type { DiscoveryAdapter } from './types.ts'

const FINAL_NO_TOOLS_INSTRUCTION =
  'You have reached the MCP tool budget. Answer only from evidence already gathered. Return only valid JSON: {"incidents":[...]} with each incident including citationUrls.'

interface AnthropicToolUse {
  id: string
  name: string
  input: Record<string, unknown>
}

function extractAnthropicText(raw: unknown): string {
  if (typeof raw !== 'object' || raw === null || !('content' in raw) || !Array.isArray(raw.content)) {
    return ''
  }
  const texts: string[] = []
  for (const block of raw.content) {
    if (typeof block === 'object' && block !== null && 'type' in block && block.type === 'text') {
      if ('text' in block && typeof block.text === 'string') {
        texts.push(block.text)
      }
    }
  }
  return texts.join('\n').trim()
}

function extractToolUses(raw: unknown): AnthropicToolUse[] {
  if (typeof raw !== 'object' || raw === null || !('content' in raw) || !Array.isArray(raw.content)) {
    return []
  }
  const uses: AnthropicToolUse[] = []
  for (const block of raw.content) {
    if (typeof block !== 'object' || block === null || !('type' in block) || block.type !== 'tool_use') {
      continue
    }
    const id = 'id' in block && typeof block.id === 'string' ? block.id : ''
    const name = 'name' in block && typeof block.name === 'string' ? block.name : ''
    const input =
      'input' in block && typeof block.input === 'object' && block.input !== null && !Array.isArray(block.input)
        ? (block.input as Record<string, unknown>)
        : {}
    if (id && name) {
      uses.push({ id, name, input })
    }
  }
  return uses
}

type AnthropicMessage = { role: 'user' | 'assistant'; content: unknown }

const EPHEMERAL_CACHE = { type: 'ephemeral' } as const

function cachedSystem(system: string): Array<{ type: 'text'; text: string; cache_control: typeof EPHEMERAL_CACHE }> {
  return [{ type: 'text', text: system, cache_control: EPHEMERAL_CACHE }]
}

/**
 * Anthropic caches the prompt prefix up to a cache_control breakpoint. Marking only the
 * newest message each turn lets earlier turns hit the cache while staying under the
 * 4-breakpoint limit.
 */
export function withMessageCacheBreakpoint(messages: readonly AnthropicMessage[]): AnthropicMessage[] {
  const last = messages.at(-1)
  if (!last) {
    return []
  }
  const head = messages.slice(0, -1)
  if (typeof last.content === 'string') {
    return [
      ...head,
      { role: last.role, content: [{ type: 'text', text: last.content, cache_control: EPHEMERAL_CACHE }] },
    ]
  }
  if (Array.isArray(last.content) && last.content.length > 0) {
    const blocks: unknown[] = [...last.content]
    const finalBlock = blocks.at(-1)
    if (typeof finalBlock === 'object' && finalBlock !== null) {
      blocks[blocks.length - 1] = { ...finalBlock, cache_control: EPHEMERAL_CACHE }
    }
    return [...head, { role: last.role, content: blocks }]
  }
  return [...messages]
}

function stopReason(raw: unknown): string | undefined {
  if (typeof raw === 'object' && raw !== null && 'stop_reason' in raw && typeof raw.stop_reason === 'string') {
    return raw.stop_reason
  }
  return undefined
}

async function postAnthropicMessages(body: Record<string, unknown>, fetchFn: typeof fetch): Promise<Response> {
  const apiKey = process.env.ANTHROPIC_API_KEY ?? ''
  return fetchFn('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
}

export async function anthropicPerigonMcpMessages(
  input: {
    model: string
    system: string
    user: string
  },
  deps?: { fetchFn?: typeof fetch; mcpTransport?: PerigonMcpTransport },
): Promise<{ text: string; responseMs: number; raw: unknown; error?: string }> {
  const fetchFn = deps?.fetchFn ?? fetch
  const pollStarted = performance.now()
  let session
  try {
    session = await connectPerigonMcpSession({
      transport: deps?.mcpTransport,
      clientInfo: { name: 'claude', version: '1.0' },
    })
  } catch (error) {
    return {
      text: '',
      responseMs: performance.now() - pollStarted,
      raw: null,
      error: error instanceof Error ? error.message : String(error),
    }
  }

  session.beginPoll(pollStarted)
  const maxTokens = loadCyberCostControls().anthropicMaxOutputTokens
  const tools = session.anthropicClientTools()
  const system = cachedSystem(input.system)
  const messages: AnthropicMessage[] = [{ role: 'user', content: input.user }]
  let lastRaw: unknown = null

  try {
    while (session.withinPollBudget()) {
      const response = await postAnthropicMessages(
        {
          model: input.model,
          max_tokens: maxTokens,
          system,
          tools,
          tool_choice: { type: 'auto', disable_parallel_tool_use: true },
          messages: withMessageCacheBreakpoint(messages),
        },
        fetchFn,
      )
      lastRaw = await response.json()
      session.recordProviderResponse(lastRaw)
      if (!response.ok) {
        const detail =
          typeof lastRaw === 'object' && lastRaw !== null && 'error' in lastRaw
            ? JSON.stringify(lastRaw.error).slice(0, 300)
            : ''
        return {
          text: '',
          responseMs: performance.now() - pollStarted,
          raw: compactMcpRawPayload({
            providerRaw: lastRaw,
            session,
            finalText: '',
          }),
          error: detail ? `Anthropic HTTP ${response.status}: ${detail}` : `Anthropic HTTP ${response.status}`,
        }
      }
      if (stopReason(lastRaw) !== 'tool_use') {
        break
      }
      const toolUses = extractToolUses(lastRaw)
      const toolResults: Array<{ type: 'tool_result'; tool_use_id: string; content: string }> = []
      for (const toolUse of toolUses) {
        if (session.remainingToolCalls <= 0 || !session.withinPollBudget()) {
          break
        }
        const resultText = await session.executeTool(toolUse.name, toolUse.input)
        toolResults.push({
          type: 'tool_result',
          tool_use_id: toolUse.id,
          content: resultText,
        })
      }
      messages.push({ role: 'assistant', content: lastRaw && typeof lastRaw === 'object' && 'content' in lastRaw ? lastRaw.content : [] })
      if (toolResults.length === 0) {
        break
      }
      messages.push({ role: 'user', content: toolResults })
      if (session.remainingToolCalls <= 0 || !session.withinPollBudget()) {
        break
      }
    }

    const needsFinalNoTools =
      extractAnthropicText(lastRaw).length === 0 && session.budgetExhaustedReason() !== null

    if (needsFinalNoTools) {
      messages.push({ role: 'user', content: FINAL_NO_TOOLS_INSTRUCTION })
      const finalResponse = await postAnthropicMessages(
        {
          model: input.model,
          max_tokens: maxTokens,
          system,
          messages: withMessageCacheBreakpoint(messages),
        },
        fetchFn,
      )
      lastRaw = await finalResponse.json()
      session.recordProviderResponse(lastRaw)
      if (!finalResponse.ok) {
        const detail =
          typeof lastRaw === 'object' && lastRaw !== null && 'error' in lastRaw
            ? JSON.stringify(lastRaw.error).slice(0, 300)
            : ''
        return {
          text: extractAnthropicText(lastRaw),
          responseMs: performance.now() - pollStarted,
          raw: compactMcpRawPayload({
            providerRaw: lastRaw,
            session,
            finalText: extractAnthropicText(lastRaw),
          }),
          error: detail ? `Anthropic HTTP ${finalResponse.status}: ${detail}` : undefined,
        }
      }
    }

    const finalText = extractAnthropicText(lastRaw)
    return {
      text: finalText,
      responseMs: performance.now() - pollStarted,
      raw: compactMcpRawPayload({
        providerRaw: lastRaw,
        session,
        finalText,
      }),
    }
  } catch (error) {
    return {
      text: '',
      responseMs: performance.now() - pollStarted,
      raw: compactMcpRawPayload({
        providerRaw: lastRaw,
        session,
        finalText: '',
      }),
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    await session.close()
  }
}

function hasPerigonMcpKey(): boolean {
  return Boolean((process.env.PERIGON_MCP_API_KEY ?? process.env.PERIGON_API_KEY ?? '').trim())
}

export function createAnthropicPerigonMcpDiscoveryAdapter(deps?: {
  fetchFn?: typeof fetch
  mcpTransport?: PerigonMcpTransport
}): DiscoveryAdapter {
  return {
    id: 'anthropic_perigon_mcp',
    displayName: 'Anthropic Claude + Perigon MCP',
    rollingLookback: true,
    requiredEnv: ['ANTHROPIC_API_KEY', 'PERIGON_MCP_API_KEY'],
    isConfigured: () => Boolean(process.env.ANTHROPIC_API_KEY?.trim()) && hasPerigonMcpKey(),
    poll: (sinceIso) =>
      pollLlmJsonDiscovery({
        sinceIso,
        promptFile: 'anthropic-perigon-mcp.json',
        apiKeyEnv: 'ANTHROPIC_API_KEY',
        extraCitationUrls: () => [],
        fetchCompletion: (input) => anthropicPerigonMcpMessages(input, deps),
      }),
  }
}
