import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { citationUrlsFromRaw, incidentsFromLlmReply } from '../event-bench/llm-reply.ts'
import { tryEventBenchContext } from '../event-bench/context.ts'
import { resolvePromptsDir } from '../lib/event-paths.ts'
import { loadEventTaskMarkdown, renderPromptTemplate } from './load-task-prompt.ts'
import type { DiscoveryPollResult } from './types.ts'

interface PromptFile {
  modelEnv: string
  defaultModel: string
  system: string
  userTemplate: string
}

function loadPromptFile(name: string): PromptFile {
  const slug = tryEventBenchContext()?.slug ?? 'cyber-breach'
  return JSON.parse(readFileSync(join(resolvePromptsDir(slug), name), 'utf8')) as PromptFile
}

export async function pollLlmJsonDiscovery(options: {
  sinceIso: string
  promptFile: string
  apiKeyEnv: string
  extraCitationUrls?: (raw: unknown) => string[]
  fetchCompletion: (input: {
    model: string
    system: string
    user: string
  }) => Promise<{ text: string; responseMs: number; raw: unknown; error?: string }>
}): Promise<DiscoveryPollResult> {
  const apiKey = process.env[options.apiKeyEnv]?.trim()
  if (!apiKey) {
    return { status: 'skipped_missing_key', incidents: [], responseMs: 0, raw: null }
  }
  const prompt = loadPromptFile(options.promptFile)
  const model = process.env[prompt.modelEnv]?.trim() || prompt.defaultModel
  const sinceIso = options.sinceIso
  const user = renderPromptTemplate(prompt.userTemplate, sinceIso, loadEventTaskMarkdown())
  try {
    const completion = await options.fetchCompletion({
      model,
      system: prompt.system,
      user,
    })
    if (completion.error) {
      return {
        status: 'skipped_error',
        incidents: [],
        responseMs: completion.responseMs,
        raw: completion.raw,
        error: completion.error,
      }
    }
    const extraUrls = options.extraCitationUrls
      ? options.extraCitationUrls(completion.raw)
      : citationUrlsFromRaw(completion.raw)
    const incidents = incidentsFromLlmReply(completion.text, extraUrls)
    return { status: 'ok', incidents, responseMs: completion.responseMs, raw: completion.raw }
  } catch (error) {
    return {
      status: 'skipped_error',
      incidents: [],
      responseMs: 0,
      raw: null,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
