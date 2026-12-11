import { z } from 'zod'

import { PanelFileSchema } from './panel.ts'

export const CyberBreachConfigSchema = z.object({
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
  /** When false, leftover pooled rows from older runs stay out of the headline. New runs do not create them. */
  scorePooledIncidents: z.boolean().default(false),
  mcpMaxToolCallsPerPoll: z.number().int().positive(),
  mcpMaxToolResultChars: z.number().int().positive(),
  mcpMaxPollMs: z.number().int().positive(),
  mcpMaxTokenPressurePerPoll: z.number().int().positive(),
  anthropicWebSearchMaxUses: z.number().int().positive(),
  anthropicMaxOutputTokens: z.number().int().positive(),
  webSearchMaxUsesHint: z.number().int().positive(),
  panelMaxArticlesPerDomain: z.number().int().positive().optional(),
})

export const CyberCostControlsSchema = CyberBreachConfigSchema.pick({
  mcpMaxToolCallsPerPoll: true,
  mcpMaxToolResultChars: true,
  mcpMaxPollMs: true,
  mcpMaxTokenPressurePerPoll: true,
  anthropicWebSearchMaxUses: true,
  anthropicMaxOutputTokens: true,
  webSearchMaxUsesHint: true,
})

export type CyberCostControls = z.infer<typeof CyberCostControlsSchema>

export type CyberBreachConfig = z.infer<typeof CyberBreachConfigSchema>

export const CyberPanelFileSchema = PanelFileSchema

export const NormalizedCyberIncidentSchema = z.object({
  discoveryDate: z.string().optional(),
  shortDescription: z.string(),
  attackType: z.string().optional(),
  impactedOrganizationNames: z.array(z.string()),
  impactedOrganizationDomains: z.array(z.string()).optional(),
  organizationRoles: z.array(z.string()).optional(),
  peopleAffectedCount: z.number().int().nullable().optional(),
  dataTypesCompromised: z.array(z.string()).optional(),
  countriesAffected: z.array(z.string()).optional(),
  citationUrls: z.array(z.string()),
  /** Earliest cited-article publication time. Time zero for a monitor event. */
  articlePublishedAt: z.string().optional(),
  /**
   * False when this claim is the raw reply, kept for matching.
   * Enrichment counts only structured claims.
   */
  structured: z.boolean().optional(),
})

export type NormalizedCyberIncident = z.infer<typeof NormalizedCyberIncidentSchema>
