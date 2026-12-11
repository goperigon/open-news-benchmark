import type { EventDefinition } from '../schema/event-definition.ts'
import {
  NormalizedCyberIncidentSchema,
  NormalizedEventSchema,
  legacyToNormalizedEvent,
  type NormalizedEvent,
} from '../schema/event-bench.ts'
import { buildKeysFromParticipantPayload } from './claim-normalize.ts'
import { flatOrgKeysForMatching, parseStoredKeysJson } from './keys.ts'

export function parseStoredClaim(normalizedJson: string, definition: EventDefinition): NormalizedEvent | null {
  let raw: unknown
  try {
    raw = JSON.parse(normalizedJson) as unknown
  } catch {
    return null
  }
  const asEvent = NormalizedEventSchema.safeParse(raw)
  if (asEvent.success) {
    return asEvent.data
  }
  const asLegacy = NormalizedCyberIncidentSchema.safeParse(raw)
  if (asLegacy.success) {
    const orgField =
      Object.entries(definition.fields).find(([, f]) => f.role === 'key' && f.kind === 'org')?.[0] ??
      'impactedOrganizationNames'
    return legacyToNormalizedEvent(asLegacy.data, orgField)
  }
  if (typeof raw === 'object' && raw !== null) {
    const record = raw as Record<string, unknown>
    if (Array.isArray(record.incidents)) {
      return null
    }
    const keys = buildKeysFromParticipantPayload(definition, record)
    const citationRaw = record.citationUrls
    const citationUrls = Array.isArray(citationRaw)
      ? citationRaw.filter((u): u is string => typeof u === 'string')
      : []
    const event: NormalizedEvent = {
      shortDescription: typeof record.shortDescription === 'string' ? record.shortDescription : '',
      keys,
      attributes: {},
      citationUrls,
      structured: record.structured === false ? false : true,
    }
    const parsed = NormalizedEventSchema.safeParse(event)
    return parsed.success ? parsed.data : null
  }
  return null
}

export function displayNamesFromIncidentRow(
  definition: EventDefinition,
  orgNamesJson: string,
  keysJson: string | undefined
): string[] {
  const orgKeys = flatOrgKeysForMatching(definition, parseStoredKeysJson(keysJson))
  if (orgKeys.length > 0) {
    return orgKeys
  }
  try {
    const names = JSON.parse(orgNamesJson) as unknown
    if (Array.isArray(names)) {
      const display = names.filter((n): n is string => typeof n === 'string')
      if (display.length > 0) {
        return display
      }
    }
  } catch {
    // fall through
  }
  return []
}
