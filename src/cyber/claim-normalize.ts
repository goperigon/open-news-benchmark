import { loadEventDefinition } from '../lib/load-event-definition.ts'
import {
  normalizeFromLlmPayload as normalizeFromLlmPayloadGeneric,
  normalizeFromMonitorEvent as normalizeFromMonitorEventGeneric,
  orgKeysForIncident as orgKeysForIncidentGeneric,
  type MonitorArticleRef,
} from '../event-bench/claim-normalize.ts'
import {
  NormalizedCyberIncidentSchema,
  type NormalizedCyberIncident,
} from '../schema/cyber-breach.ts'
import { legacyToNormalizedEvent, normalizedEventToLegacy } from '../schema/event-bench.ts'

export type { MonitorArticleRef }

const definition = (): ReturnType<typeof loadEventDefinition> => loadEventDefinition('cyber-breach')

export function normalizeFromLlmPayload(raw: unknown): NormalizedCyberIncident[] {
  return normalizeFromLlmPayloadGeneric(definition(), raw).map(normalizedEventToLegacy)
}

export function normalizeFromMonitorEvent(
  data: Record<string, unknown>,
  articles: readonly MonitorArticleRef[] = []
): NormalizedCyberIncident[] {
  return normalizeFromMonitorEventGeneric(definition(), data, articles).map(normalizedEventToLegacy)
}

export function orgKeysForIncident(incident: NormalizedCyberIncident): string[] {
  return orgKeysForIncidentGeneric(definition(), legacyToNormalizedEvent(incident))
}
