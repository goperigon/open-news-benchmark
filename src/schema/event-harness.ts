import { z } from 'zod'

/** Fixed harness settings shared across all event-benchmark types. */
export const EventHarnessConfigSchema = z.object({
  groundTruthPollIntervalMs: z.number().int().positive(),
  maxPublisherAgeMs: z.number().int().positive(),
  discoveryPollIntervalMs: z.number().int().positive(),
  trackingWindowMs: z.number().int().positive(),
  incidentClusterWindowMs: z.number().int().positive(),
  targetIncidentCount: z.number().int().positive(),
  quickTargetIncidentCount: z.number().int().positive(),
  quickRunDurationMs: z.number().int().positive(),
  quickTrackingWindowMs: z.number().int().positive(),
  plumbingTargetIncidentCount: z.number().int().positive(),
  plumbingRunDurationMs: z.number().int().positive(),
  plumbingTrackingWindowMs: z.number().int().positive(),
  plumbingDiscoveryPollIntervalMs: z.number().int().positive(),
  defaultRunDurationMs: z.number().int().positive(),
  scorePooledIncidents: z.boolean().default(false),
  mcpMaxToolCallsPerPoll: z.number().int().positive(),
  mcpMaxToolResultChars: z.number().int().positive(),
  mcpMaxPollMs: z.number().int().positive(),
  mcpMaxTokenPressurePerPoll: z.number().int().positive(),
  anthropicWebSearchMaxUses: z.number().int().positive(),
  anthropicMaxOutputTokens: z.number().int().positive(),
  webSearchMaxUsesHint: z.number().int().positive(),
  panelMaxArticlesPerDomain: z.number().int().positive().default(2000),
  /** Approved `panel.json` for each event type should list exactly this many sources. */
  targetPanelSourceCount: z.number().int().positive().default(20),
})

export const EventCostControlsSchema = EventHarnessConfigSchema.pick({
  mcpMaxToolCallsPerPoll: true,
  mcpMaxToolResultChars: true,
  mcpMaxPollMs: true,
  mcpMaxTokenPressurePerPoll: true,
  anthropicWebSearchMaxUses: true,
  anthropicMaxOutputTokens: true,
  webSearchMaxUsesHint: true,
})

export type EventHarnessConfig = z.infer<typeof EventHarnessConfigSchema>
export type EventCostControls = z.infer<typeof EventCostControlsSchema>
