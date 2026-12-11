import { loadEventHarnessConfig } from '../lib/load-event-definition.ts'
import type { EventCostControls } from '../schema/event-harness.ts'

let cached: EventCostControls | null = null

export function loadEventCostControls(): EventCostControls {
  if (cached) {
    return cached
  }
  const config = loadEventHarnessConfig()
  cached = {
    mcpMaxToolCallsPerPoll: config.mcpMaxToolCallsPerPoll,
    mcpMaxToolResultChars: config.mcpMaxToolResultChars,
    mcpMaxPollMs: config.mcpMaxPollMs,
    mcpMaxTokenPressurePerPoll: config.mcpMaxTokenPressurePerPoll,
    anthropicWebSearchMaxUses: config.anthropicWebSearchMaxUses,
    anthropicMaxOutputTokens: config.anthropicMaxOutputTokens,
    webSearchMaxUsesHint: config.webSearchMaxUsesHint,
  }
  return cached
}

export function resetEventCostControlsCache(): void {
  cached = null
}

export function logEventCostControlsPreflight(): void {
  const c = loadEventCostControls()
  console.log(
    `[event cost] mcp toolCalls=${c.mcpMaxToolCallsPerPoll} resultChars=${c.mcpMaxToolResultChars} pollMs=${c.mcpMaxPollMs} tokenPressure=${c.mcpMaxTokenPressurePerPoll} anthropicWebUses=${c.anthropicWebSearchMaxUses} anthropicMaxOut=${c.anthropicMaxOutputTokens} webSearchHint=${c.webSearchMaxUsesHint}`,
  )
}

/** @deprecated */
export const loadCyberCostControls = loadEventCostControls
export const resetCyberCostControlsCache = resetEventCostControlsCache
export const logCyberCostControlsPreflight = logEventCostControlsPreflight
