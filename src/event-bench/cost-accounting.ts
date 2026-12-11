import type { Database } from 'bun:sqlite'

/** Versioned list prices (USD); estimates only. */
const PRICING_VERSION = '2026-11-v1'

interface TokenPrice {
  inputPer1M: number
  outputPer1M: number
  cachedInputPer1M?: number
  cacheWritePer1M?: number
  webSearchPerCall?: number
}

const MODEL_PRICES: Record<string, TokenPrice> = {
  'gpt-5.5-2026-04-23': { inputPer1M: 2.5, outputPer1M: 10, cachedInputPer1M: 1.25, webSearchPerCall: 0.035 },
  'claude-sonnet-5-5': {
    inputPer1M: 3,
    outputPer1M: 15,
    cachedInputPer1M: 0.3,
    cacheWritePer1M: 3.75,
    webSearchPerCall: 0.01,
  },
  'gemini-3.1-pro-preview': { inputPer1M: 1.25, outputPer1M: 5, cachedInputPer1M: 0.3125 },
  'gemini-3-pro-preview': { inputPer1M: 1.25, outputPer1M: 5, cachedInputPer1M: 0.3125 },
  'gemini-2.5-pro': { inputPer1M: 1.25, outputPer1M: 10, cachedInputPer1M: 0.3125 },
  'gemini-3.8-flash': { inputPer1M: 0.3, outputPer1M: 2.5, cachedInputPer1M: 0.075 },
}

const PARTICIPANT_MODEL: Record<string, string> = {
  openai_websearch: 'gpt-5.5-2026-04-23',
  openai_web_search: 'gpt-5.5-2026-04-23',
  anthropic_websearch: 'claude-sonnet-5-5',
  anthropic_web_search: 'claude-sonnet-5-5',
  gemini_grounded: 'gemini-3.1-pro-preview',
  gemini_web_search: 'gemini-3.1-pro-preview',
  openai_perigon_mcp: 'gpt-5.5-2026-04-23',
  anthropic_perigon_mcp: 'claude-sonnet-5-5',
}

function modelFromUsagePayload(payload: unknown): string | null {
  const record = asRecord(payload)
  if (!record) {
    return null
  }
  if (typeof record.modelVersion === 'string' && record.modelVersion.trim().length > 0) {
    return record.modelVersion.trim()
  }
  if (typeof record.model === 'string' && record.model.trim().length > 0) {
    return record.model.trim()
  }
  const provider = asRecord(record.provider)
  if (provider && typeof provider.model === 'string' && provider.model.trim().length > 0) {
    return provider.model.trim()
  }
  return null
}

export interface RunCostSummary {
  pricingVersion: string
  estimatedUsdTotal: number
  estimatedUsdPer24h: number | null
  estimatedUsdPerVerifiedEvent: number | null
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  searchCalls: number
  byParticipant: Record<
    string,
    { inputTokens: number; outputTokens: number; searchCalls: number; estimatedUsd: number }
  >
}

interface ExtractedUsage {
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  cacheWriteTokens: number
  searchCalls: number
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function usageFromBlock(u: Record<string, unknown>): ExtractedUsage {
  const outputTokens = num(u.output_tokens ?? u.completion_tokens ?? u.outputTokens)
  const cacheWriteTokens = num(u.cache_creation_input_tokens)
  const anthropicCacheRead = num(u.cache_read_input_tokens)
  const details = asRecord(u.input_tokens_details)
  const openaiCached = num(details?.cached_tokens ?? u['input_tokens_details.cached_tokens'] ?? u.cached_tokens)

  let inputTokens = num(u.input_tokens ?? u.prompt_tokens ?? u.inputTokens)
  let cachedInputTokens = anthropicCacheRead
  if (openaiCached > 0 && anthropicCacheRead === 0) {
    cachedInputTokens = openaiCached
    inputTokens = Math.max(0, inputTokens - openaiCached)
  }

  let searchCalls = 0
  const serverToolUse = asRecord(u.server_tool_use)
  if (serverToolUse) {
    searchCalls += num(serverToolUse.web_search_requests)
  } else {
    searchCalls += num(u['server_tool_use.web_search_requests'])
  }

  return { inputTokens, outputTokens, cachedInputTokens, cacheWriteTokens, searchCalls }
}

export function extractUsageFromPayload(payload: unknown): ExtractedUsage {
  const empty: ExtractedUsage = {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    searchCalls: 0,
  }
  const record = asRecord(payload)
  if (!record) {
    return empty
  }

  // MCP payloads aggregate every provider turn in mcp.usageTotals (fallback to provider.usage).
  const mcp = asRecord(record.mcp)
  const mcpUsage = asRecord(mcp?.usageTotals)
  if (mcpUsage && Object.keys(mcpUsage).length > 0) {
    return usageFromBlock(mcpUsage)
  }
  const provider = asRecord(record.provider)
  const providerUsage = asRecord(provider?.usage)
  if (providerUsage) {
    return usageFromBlock(providerUsage)
  }

  // Gemini usageMetadata.
  const gemini = asRecord(record.usageMetadata)
  if (gemini) {
    const cached = num(gemini.cachedContentTokenCount)
    const promptTotal = num(gemini.promptTokenCount) + num(gemini.toolUsePromptTokenCount)
    const inputTokens = Math.max(0, promptTotal - cached)
    const outputTokens = num(gemini.candidatesTokenCount) + num(gemini.thoughtsTokenCount)
    return { inputTokens, outputTokens, cachedInputTokens: cached, cacheWriteTokens: 0, searchCalls: 0 }
  }

  // Standard OpenAI / Anthropic payloads.
  const usage = asRecord(record.usage)
  const extracted = usage ? usageFromBlock(usage) : { ...empty }

  const output = record.output
  if (Array.isArray(output)) {
    for (const item of output) {
      const row = asRecord(item)
      if (row?.type === 'web_search_call') {
        extracted.searchCalls += 1
      }
    }
  }
  if (Array.isArray(record.server_tool_use)) {
    extracted.searchCalls += record.server_tool_use.length
  }
  return extracted
}

function priceTokens(model: string, usage: ExtractedUsage): number {
  const table = MODEL_PRICES[model] ?? MODEL_PRICES['gpt-5.5-2026-04-23']!
  const cachedRate = table.cachedInputPer1M ?? table.inputPer1M * 0.5
  const cacheWriteRate = table.cacheWritePer1M ?? table.inputPer1M
  const tokenUsd =
    (usage.inputTokens / 1_000_000) * table.inputPer1M +
    (usage.cacheWriteTokens / 1_000_000) * cacheWriteRate +
    (usage.cachedInputTokens / 1_000_000) * cachedRate +
    (usage.outputTokens / 1_000_000) * table.outputPer1M
  const searchUsd = (table.webSearchPerCall ?? 0) * usage.searchCalls
  return tokenUsd + searchUsd
}

export function summarizeRunCost(
  db: Database,
  runId: string,
  runStartedAt: string,
  runEndedAt: string | null,
  verifiedEventCount: number | null
): RunCostSummary {
  const rows = db
    .prepare(
      `SELECT participant_id, polled_at, payload_json
       FROM cyber_claims
       WHERE run_id = ? AND status = 'ran'
       ORDER BY id`
    )
    .all(runId) as Array<{ participant_id: string; polled_at: string; payload_json: string }>

  const seenPolls = new Set<string>()
  const byParticipant: RunCostSummary['byParticipant'] = {}
  let inputTokens = 0
  let outputTokens = 0
  let cachedInputTokens = 0
  let searchCalls = 0

  for (const row of rows) {
    const pollKey = `${row.participant_id}|${row.polled_at}`
    if (seenPolls.has(pollKey)) {
      continue
    }
    seenPolls.add(pollKey)

    let payload: unknown = null
    try {
      payload = JSON.parse(row.payload_json) as unknown
    } catch {
      continue
    }
    const usage = extractUsageFromPayload(payload)
    const fallbackModel = PARTICIPANT_MODEL[row.participant_id]
    const payloadModel = modelFromUsagePayload(payload)
    const model = payloadModel && payloadModel in MODEL_PRICES ? payloadModel : fallbackModel
    const usd = model ? priceTokens(model, usage) : 0
    const totalInputForDisplay = usage.inputTokens + usage.cacheWriteTokens
    inputTokens += totalInputForDisplay
    outputTokens += usage.outputTokens
    cachedInputTokens += usage.cachedInputTokens
    searchCalls += usage.searchCalls
    const prev = byParticipant[row.participant_id] ?? {
      inputTokens: 0,
      outputTokens: 0,
      searchCalls: 0,
      estimatedUsd: 0,
    }
    byParticipant[row.participant_id] = {
      inputTokens: prev.inputTokens + totalInputForDisplay,
      outputTokens: prev.outputTokens + usage.outputTokens,
      searchCalls: prev.searchCalls + usage.searchCalls,
      estimatedUsd: Math.round((prev.estimatedUsd + usd) * 10_000) / 10_000,
    }
  }

  const estimatedUsdTotal = Object.values(byParticipant).reduce((sum, row) => sum + row.estimatedUsd, 0)
  const startMs = Date.parse(runStartedAt)
  const endMs = runEndedAt ? Date.parse(runEndedAt) : Date.now()
  const durationMs = Number.isNaN(startMs) || Number.isNaN(endMs) ? 0 : Math.max(0, endMs - startMs)
  const estimatedUsdPer24h = durationMs > 0 ? (estimatedUsdTotal / durationMs) * 86_400_000 : null
  const estimatedUsdPerVerifiedEvent =
    verifiedEventCount !== null && verifiedEventCount > 0 ? estimatedUsdTotal / verifiedEventCount : null

  return {
    pricingVersion: PRICING_VERSION,
    estimatedUsdTotal: Math.round(estimatedUsdTotal * 100) / 100,
    estimatedUsdPer24h: estimatedUsdPer24h === null ? null : Math.round(estimatedUsdPer24h * 100) / 100,
    estimatedUsdPerVerifiedEvent:
      estimatedUsdPerVerifiedEvent === null ? null : Math.round(estimatedUsdPerVerifiedEvent * 100) / 100,
    inputTokens,
    outputTokens,
    cachedInputTokens,
    searchCalls,
    byParticipant,
  }
}
