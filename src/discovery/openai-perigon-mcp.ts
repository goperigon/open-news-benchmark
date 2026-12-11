import {
  compactMcpRawPayload,
  connectPerigonMcpSession,
  parseToolArguments,
  type PerigonMcpTransport,
} from './perigon-mcp-agent.ts'
import { applyOpenAiCyberCostOptions } from './openai-cyber-request.ts'
import { pollLlmJsonDiscovery } from './llm-json-discovery.ts'
import type { DiscoveryAdapter } from './types.ts'

const FINAL_NO_TOOLS_INSTRUCTION =
  'You have reached the MCP tool budget. Answer only from evidence already gathered. Return only valid JSON: {"incidents":[...]} with each incident including citationUrls.'

interface OpenAiFunctionCall {
  callId: string
  name: string
  arguments: string
}

function extractOpenAiText(raw: unknown): string {
  if (typeof raw !== 'object' || raw === null) {
    return ''
  }
  if ('output_text' in raw && typeof raw.output_text === 'string') {
    return raw.output_text
  }
  if ('output' in raw && Array.isArray(raw.output)) {
    const texts: string[] = []
    for (const item of raw.output) {
      if (typeof item !== 'object' || item === null) {
        continue
      }
      if ('type' in item && item.type === 'message' && 'content' in item && Array.isArray(item.content)) {
        for (const part of item.content) {
          if (
            typeof part === 'object' &&
            part !== null &&
            'type' in part &&
            part.type === 'output_text' &&
            'text' in part &&
            typeof part.text === 'string'
          ) {
            texts.push(part.text)
          }
        }
      }
    }
    return texts.join('\n').trim()
  }
  return ''
}

function extractFunctionCalls(raw: unknown): OpenAiFunctionCall[] {
  if (typeof raw !== 'object' || raw === null || !('output' in raw) || !Array.isArray(raw.output)) {
    return []
  }
  const calls: OpenAiFunctionCall[] = []
  for (const item of raw.output) {
    if (typeof item !== 'object' || item === null || !('type' in item) || item.type !== 'function_call') {
      continue
    }
    const callId = 'call_id' in item && typeof item.call_id === 'string' ? item.call_id : ''
    const name = 'name' in item && typeof item.name === 'string' ? item.name : ''
    const args = 'arguments' in item && typeof item.arguments === 'string' ? item.arguments : '{}'
    if (callId && name) {
      calls.push({ callId, name, arguments: args })
    }
  }
  return calls
}

function responseId(raw: unknown): string | undefined {
  if (typeof raw === 'object' && raw !== null && 'id' in raw && typeof raw.id === 'string') {
    return raw.id
  }
  return undefined
}

async function postOpenAiResponses(body: Record<string, unknown>, fetchFn: typeof fetch): Promise<Response> {
  const apiKey = process.env.OPENAI_API_KEY ?? ''
  return fetchFn('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
}

export async function openAiPerigonMcpResponses(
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
      clientInfo: { name: 'chatgpt', version: '1.0' },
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
  const tools = session.openAiFunctionTools()
  let previousResponseId: string | undefined
  let turnInput: unknown[] = [
    { role: 'system', content: input.system },
    { role: 'user', content: input.user },
  ]
  let lastRaw: unknown = null

  try {
    while (session.withinPollBudget()) {
      const body: Record<string, unknown> = {
        model: input.model,
        tools,
        parallel_tool_calls: false,
        input: turnInput,
      }
      applyOpenAiCyberCostOptions(body, input.model)
      if (previousResponseId) {
        body.previous_response_id = previousResponseId
      }
      const response = await postOpenAiResponses(body, fetchFn)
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
          error: detail ? `OpenAI HTTP ${response.status}: ${detail}` : `OpenAI HTTP ${response.status}`,
        }
      }
      previousResponseId = responseId(lastRaw)
      const functionCalls = extractFunctionCalls(lastRaw)
      if (functionCalls.length === 0) {
        break
      }
      const outputs: unknown[] = []
      for (const call of functionCalls) {
        if (session.remainingToolCalls <= 0 || !session.withinPollBudget()) {
          outputs.push({
            type: 'function_call_output',
            call_id: call.callId,
            output: session.toolBudgetErrorMessage(),
          })
          continue
        }
        const resultText = await session.executeTool(call.name, parseToolArguments(call.arguments))
        outputs.push({
          type: 'function_call_output',
          call_id: call.callId,
          output: resultText,
        })
      }
      if (outputs.length === 0) {
        break
      }
      turnInput = outputs
    }

    const pendingCalls = extractFunctionCalls(lastRaw)
    const needsFinalNoTools =
      Boolean(previousResponseId) &&
      pendingCalls.length === 0 &&
      extractOpenAiText(lastRaw).length === 0 &&
      session.budgetExhaustedReason() !== null

    if (needsFinalNoTools) {
      const finalBody: Record<string, unknown> = {
        model: input.model,
        previous_response_id: previousResponseId,
        input: [{ role: 'user', content: FINAL_NO_TOOLS_INSTRUCTION }],
      }
      applyOpenAiCyberCostOptions(finalBody, input.model)
      const finalResponse = await postOpenAiResponses(finalBody, fetchFn)
      lastRaw = await finalResponse.json()
      session.recordProviderResponse(lastRaw)
      if (!finalResponse.ok) {
        const detail =
          typeof lastRaw === 'object' && lastRaw !== null && 'error' in lastRaw
            ? JSON.stringify(lastRaw.error).slice(0, 300)
            : ''
        return {
          text: extractOpenAiText(lastRaw),
          responseMs: performance.now() - pollStarted,
          raw: compactMcpRawPayload({
            providerRaw: lastRaw,
            session,
            finalText: extractOpenAiText(lastRaw),
          }),
          error: detail ? `OpenAI HTTP ${finalResponse.status}: ${detail}` : undefined,
        }
      }
    }

    const finalText = extractOpenAiText(lastRaw)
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

export function createOpenAiPerigonMcpDiscoveryAdapter(deps?: {
  fetchFn?: typeof fetch
  mcpTransport?: PerigonMcpTransport
}): DiscoveryAdapter {
  return {
    id: 'openai_perigon_mcp',
    displayName: 'OpenAI ChatGPT + Perigon MCP',
    rollingLookback: true,
    requiredEnv: ['OPENAI_API_KEY', 'PERIGON_MCP_API_KEY'],
    isConfigured: () => Boolean(process.env.OPENAI_API_KEY?.trim()) && hasPerigonMcpKey(),
    poll: (sinceIso) =>
      pollLlmJsonDiscovery({
        sinceIso,
        promptFile: 'openai-perigon-mcp.json',
        apiKeyEnv: 'OPENAI_API_KEY',
        extraCitationUrls: () => [],
        fetchCompletion: (input) => openAiPerigonMcpResponses(input, deps),
      }),
  }
}
