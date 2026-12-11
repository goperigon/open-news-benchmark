import { applyOpenAiCyberCostOptions } from './openai-cyber-request.ts'
import { pollLlmJsonDiscovery } from './llm-json-discovery.ts'
import type { DiscoveryAdapter } from './types.ts'

async function openAiResponses(input: {
  model: string
  system: string
  user: string
}): Promise<{ text: string; responseMs: number; raw: unknown; error?: string }> {
  const apiKey = process.env.OPENAI_API_KEY ?? ''
  const started = performance.now()
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(
      (() => {
        const body: Record<string, unknown> = {
          model: input.model,
          tools: [{ type: 'web_search_preview' }],
          input: [
            { role: 'system', content: input.system },
            { role: 'user', content: input.user },
          ],
        }
        applyOpenAiCyberCostOptions(body, input.model)
        return body
      })(),
    ),
  })
  const responseMs = performance.now() - started
  const raw: unknown = await response.json()
  if (!response.ok) {
    const detail =
      typeof raw === 'object' && raw !== null && 'error' in raw ? JSON.stringify(raw.error).slice(0, 300) : ''
    return {
      text: '',
      responseMs,
      raw,
      error: detail ? `OpenAI HTTP ${response.status}: ${detail}` : `OpenAI HTTP ${response.status}`,
    }
  }
  return { text: extractOpenAiText(raw), responseMs, raw }
}

function extractOpenAiText(raw: unknown): string {
  if (typeof raw !== 'object' || raw === null) {
    return ''
  }
  if ('output_text' in raw && typeof raw.output_text === 'string') {
    return raw.output_text
  }
  if ('output' in raw && Array.isArray(raw.output)) {
    for (const item of raw.output) {
      if (typeof item === 'object' && item !== null && 'content' in item && Array.isArray(item.content)) {
        for (const part of item.content) {
          if (
            typeof part === 'object' &&
            part !== null &&
            'type' in part &&
            part.type === 'output_text' &&
            'text' in part &&
            typeof part.text === 'string'
          ) {
            return part.text
          }
        }
      }
    }
  }
  return ''
}

export function createOpenAiWebsearchDiscoveryAdapter(): DiscoveryAdapter {
  return {
    id: 'openai_websearch',
    displayName: 'OpenAI (general-purpose LLM + web search)',
    rollingLookback: true,
    requiredEnv: ['OPENAI_API_KEY'],
    isConfigured: () => Boolean(process.env.OPENAI_API_KEY?.trim()),
    poll: (sinceIso) =>
      pollLlmJsonDiscovery({
        sinceIso,
        promptFile: 'openai.json',
        apiKeyEnv: 'OPENAI_API_KEY',
        fetchCompletion: openAiResponses,
      }),
  }
}
