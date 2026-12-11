import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { citationUrlsFromRaw, incidentsFromLlmReply } from '../event-bench/llm-reply.ts'
import { tryEventBenchContext } from '../event-bench/context.ts'
import { resolvePromptsDir } from '../lib/event-paths.ts'
import { loadEventTaskMarkdown, renderPromptTemplate } from './load-task-prompt.ts'
import type { DiscoveryAdapter, DiscoveryPollResult } from './types.ts'

export function createGeminiGroundedDiscoveryAdapter(): DiscoveryAdapter {
  return {
    id: 'gemini_grounded',
    displayName: 'Google Gemini (general-purpose LLM + search grounding)',
    rollingLookback: true,
    requiredEnv: ['GEMINI_API_KEY'],
    isConfigured: () => Boolean(process.env.GEMINI_API_KEY?.trim()),
    async poll(sinceIso: string): Promise<DiscoveryPollResult> {
      const apiKey = process.env.GEMINI_API_KEY?.trim()
      if (!apiKey) {
        return { status: 'skipped_missing_key', incidents: [], responseMs: 0, raw: null }
      }
      const prompt = JSON.parse(
        readFileSync(join(resolvePromptsDir(tryEventBenchContext()?.slug ?? 'cyber-breach'), 'gemini.json'), 'utf8')
      ) as {
        modelEnv: string
        defaultModel: string
        system: string
        userTemplate: string
      }
      const model = process.env[prompt.modelEnv]?.trim() || prompt.defaultModel
      const user = renderPromptTemplate(prompt.userTemplate, sinceIso, loadEventTaskMarkdown())
      const started = performance.now()
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: prompt.system }] },
            tools: [{ google_search: {} }],
            contents: [{ role: 'user', parts: [{ text: user }] }],
            generationConfig: { temperature: 0 },
          }),
        })
        const responseMs = performance.now() - started
        const raw: unknown = await response.json()
        if (!response.ok) {
          const detail = extractGeminiText(raw).slice(0, 300)
          return {
            status: 'skipped_error',
            incidents: [],
            responseMs,
            raw,
            error: detail ? `Gemini HTTP ${response.status}: ${detail}` : `Gemini HTTP ${response.status}`,
          }
        }
        const text = extractGeminiText(raw)
        const incidents = incidentsFromLlmReply(text, citationUrlsFromRaw(raw))
        return { status: 'ok', incidents, responseMs, raw }
      } catch (error) {
        return {
          status: 'skipped_error',
          incidents: [],
          responseMs: performance.now() - started,
          raw: null,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    },
  }
}

function extractGeminiText(raw: unknown): string {
  if (typeof raw !== 'object' || raw === null) {
    return ''
  }
  if ('error' in raw) {
    const error = raw.error
    if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
      return error.message
    }
  }
  const candidates = 'candidates' in raw && Array.isArray(raw.candidates) ? raw.candidates : []
  const texts: string[] = []
  for (const candidate of candidates) {
    if (typeof candidate !== 'object' || candidate === null || !('content' in candidate)) {
      continue
    }
    const content = candidate.content
    if (typeof content !== 'object' || content === null || !('parts' in content) || !Array.isArray(content.parts)) {
      continue
    }
    for (const part of content.parts) {
      if (typeof part === 'object' && part !== null && 'text' in part && typeof part.text === 'string') {
        texts.push(part.text)
      }
    }
  }
  return texts.join('\n').trim()
}
