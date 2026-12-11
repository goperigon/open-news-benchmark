import { loadCyberCostControls } from '../cyber/cost-controls.ts'
import { pollLlmJsonDiscovery } from './llm-json-discovery.ts'
import type { DiscoveryAdapter } from './types.ts'

async function anthropicMessages(input: {
  model: string
  system: string
  user: string
}): Promise<{ text: string; responseMs: number; raw: unknown; error?: string }> {
  const apiKey = process.env.ANTHROPIC_API_KEY ?? ''
  const cost = loadCyberCostControls()
  const started = performance.now()
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: input.model,
      max_tokens: cost.anthropicMaxOutputTokens,
      system: input.system,
      tools: [
        {
          type: 'web_search_20250305',
          name: 'web_search',
          max_uses: cost.anthropicWebSearchMaxUses,
        },
      ],
      messages: [{ role: 'user', content: input.user }],
    }),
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
      error: detail ? `Anthropic HTTP ${response.status}: ${detail}` : `Anthropic HTTP ${response.status}`,
    }
  }
  return { text: extractAnthropicText(raw), responseMs, raw }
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

export function createAnthropicWebsearchDiscoveryAdapter(): DiscoveryAdapter {
  return {
    id: 'anthropic_websearch',
    displayName: 'Anthropic Claude (general-purpose LLM + web search)',
    rollingLookback: true,
    requiredEnv: ['ANTHROPIC_API_KEY'],
    isConfigured: () => Boolean(process.env.ANTHROPIC_API_KEY?.trim()),
    poll: (sinceIso) =>
      pollLlmJsonDiscovery({
        sinceIso,
        promptFile: 'anthropic.json',
        apiKeyEnv: 'ANTHROPIC_API_KEY',
        fetchCompletion: anthropicMessages,
      }),
  }
}
