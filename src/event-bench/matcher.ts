import type { Database } from 'bun:sqlite'

import { normalizeUrl } from '../matching/normalize-url.ts'
import type { EventDefinition } from '../schema/event-definition.ts'
import type { NormalizedEvent } from '../schema/event-bench.ts'
import type { CollectionClock } from '../lib/collection-clock.ts'
import { titleMatchesHeadlineKeywords } from './headline-filter.ts'
import { claimMentionsEventOrgs, flatOrgKeysForMatching, keysMatch, parseStoredKeysJson } from './keys.ts'
import { hasExplicitEmptyIncidentsJson } from './llm-reply.ts'
import { displayNamesFromIncidentRow, parseStoredClaim } from './parse-claim.ts'
import { filterIncidentsWithVerifiedUrls } from './url-verifier.ts'
import {
  countLiveCyberIncidents,
  insertCyberClaim,
  insertCyberIncident,
  listCyberClaims,
  listCyberIncidents,
  upsertCyberFinding,
  type CyberIncidentRow,
} from '../store/cyber-db.ts'

export interface EventCollectionContext {
  targetIncidentCount: number
  collectionEndsAtMs: number
  clock: CollectionClock
  runStartedAtIso: string
}

const MONITOR_PARTICIPANT = 'perigon_monitor'

function parseJsonStrings(raw: string | undefined): string[] {
  if (!raw) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function normalizedUrls(urls: readonly string[]): Set<string> {
  const out = new Set<string>()
  for (const url of urls) {
    const normalized = normalizeUrl(url)
    if (normalized) {
      out.add(normalized)
    }
  }
  return out
}

function incidentTimeMs(incident: CyberIncidentRow): number {
  const ms = Date.parse(incident.first_seen_at)
  return Number.isNaN(ms) ? 0 : ms
}

function eventKeysFromRow(definition: EventDefinition, incident: CyberIncidentRow): Record<string, string[]> {
  const fromKeys = parseStoredKeysJson(incident.keys_json)
  if (Object.keys(fromKeys).length > 0) {
    return fromKeys
  }
  const orgField =
    Object.entries(definition.fields).find(([, f]) => f.role === 'key' && f.kind === 'org')?.[0] ??
    'impactedOrganizationNames'
  const names = parseJsonStrings(incident.org_names_json)
  return { [orgField]: names.map((n) => n.toLowerCase().replace(/[^a-z0-9]+/g, '')).filter((k) => k.length >= 3) }
}

export function findMatchingIncidents(
  definition: EventDefinition,
  incidents: readonly CyberIncidentRow[],
  claim: NormalizedEvent,
  claimAtMs: number,
  clusterWindowMs: number
): CyberIncidentRow[] {
  const matches: CyberIncidentRow[] = []
  const seen = new Set<number>()
  const claimKeys = claim.keys
  const claimUrls = claim.citationUrls
  const urls = normalizedUrls(claimUrls)

  if (urls.size > 0) {
    for (const incident of incidents) {
      if (incident.pooled !== 0 || seen.has(incident.id)) {
        continue
      }
      const incidentUrls = normalizedUrls([
        incident.primary_url,
        ...parseJsonStrings(incident.citation_urls_json),
      ])
      for (const url of urls) {
        if (incidentUrls.has(url)) {
          seen.add(incident.id)
          matches.push(incident)
          break
        }
      }
    }
  }

  const hasClaimKeys = Object.values(claimKeys).some((values) => values.length > 0)
  const explicitEmptyReply =
    claim.structured === false && hasExplicitEmptyIncidentsJson(claim.shortDescription)
  const textEligible =
    !hasClaimKeys &&
    !explicitEmptyReply &&
    claim.shortDescription.trim().length > 0 &&
    (claim.structured === false || titleMatchesHeadlineKeywords(claim.shortDescription, definition.headlineKeywords))

  for (const incident of incidents) {
    if (incident.pooled !== 0 || seen.has(incident.id)) {
      continue
    }
    const delta = Math.abs(claimAtMs - incidentTimeMs(incident))
    if (delta > clusterWindowMs) {
      continue
    }
    const eventKeys = eventKeysFromRow(definition, incident)
    if (hasClaimKeys) {
      if (keysMatch(definition, claimKeys, eventKeys)) {
        seen.add(incident.id)
        matches.push(incident)
      }
    } else if (textEligible) {
      const orgNames = displayNamesFromIncidentRow(definition, incident.org_names_json, incident.keys_json)
      if (claimMentionsEventOrgs(definition, claim.shortDescription, orgNames)) {
        seen.add(incident.id)
        matches.push(incident)
      }
    }
  }
  return matches
}

function eventTimeZero(incident: NormalizedEvent, polledAt: string): string {
  if (incident.articlePublishedAt) {
    return incident.articlePublishedAt
  }
  if (incident.eventDate) {
    const ms = Date.parse(incident.eventDate)
    if (!Number.isNaN(ms)) {
      return new Date(ms).toISOString()
    }
  }
  return polledAt
}

function displayNamesFromMonitorKeys(definition: EventDefinition, incident: NormalizedEvent): string[] {
  const orgNames = flatOrgKeysForMatching(definition, incident.keys).filter((v) => v.length >= 3)
  if (orgNames.length > 0) {
    return orgNames
  }
  const names: string[] = []
  for (const values of Object.values(incident.keys)) {
    for (const v of values) {
      if (v.length >= 3) {
        names.push(v)
      }
    }
  }
  return names.length > 0 ? names : Object.values(incident.attributes).flatMap((v) => (typeof v === 'string' ? [v] : []))
}

export function canCreateMonitorIncident(
  db: Database,
  runId: string,
  targetCount: number,
  context: EventCollectionContext,
  nowMs: number = Date.now()
): boolean {
  if (context.clock.stopMs !== null) {
    return false
  }
  if (nowMs >= context.collectionEndsAtMs) {
    return false
  }
  return countLiveCyberIncidents(db, runId, context.runStartedAtIso) < targetCount
}

export async function recordClaimsForPoll(
  db: Database,
  runId: string,
  definition: EventDefinition,
  participantId: string,
  polledAt: string,
  incidents: NormalizedEvent[],
  responseMs: number,
  status: string,
  payload: unknown,
  clusterWindowMs: number,
  trackingWindowMs: number,
  collection?: EventCollectionContext
): Promise<void> {
  const polledMs = Date.parse(polledAt)
  const existing = listCyberIncidents(db, runId)
  const isMonitor = participantId === MONITOR_PARTICIPANT
  const structuredClaims = incidents.filter((incident) => incident.structured !== false)
  const replyClaims = incidents.filter((incident) => incident.structured === false)
  const verifiedStructured =
    status === 'ran' && !isMonitor ? await filterIncidentsWithVerifiedUrls(structuredClaims) : structuredClaims
  const verifiedIncidents = [...verifiedStructured, ...replyClaims]

  if (verifiedIncidents.length === 0) {
    if (payload !== null && payload !== undefined) {
      insertCyberClaim(db, {
        run_id: runId,
        participant_id: participantId,
        polled_at: polledAt,
        external_id: `${polledAt}-raw`,
        payload_json: JSON.stringify(payload),
        normalized_json: JSON.stringify({
          shortDescription: '',
          keys: {},
          attributes: {},
          citationUrls: [],
          structured: false,
        }),
        response_ms: responseMs,
        status,
      })
    }
    return
  }

  for (const [index, incident] of verifiedIncidents.entries()) {
    const normalizedJson = JSON.stringify(incident)
    const claimId = insertCyberClaim(db, {
      run_id: runId,
      participant_id: participantId,
      polled_at: polledAt,
      external_id: `${polledAt}-${index}`,
      payload_json: JSON.stringify(payload),
      normalized_json: normalizedJson,
      response_ms: responseMs,
      status,
    })

    if (status !== 'ran') {
      continue
    }

    const matches = isMonitor
      ? [
          createMonitorIncident(
            db,
            runId,
            definition,
            incident,
            polledAt,
            trackingWindowMs,
            existing,
            clusterWindowMs,
            collection
          ),
        ].filter((row): row is CyberIncidentRow => row !== null)
      : findMatchingIncidents(definition, existing, incident, polledMs, clusterWindowMs)

    for (const match of matches) {
      const timeToFind = Math.max(0, polledMs - incidentTimeMs(match))
      const hasKeys = Object.values(incident.keys).some((values) => values.length > 0)
      const incidentUrls = normalizedUrls([match.primary_url, ...parseJsonStrings(match.citation_urls_json)])
      const claimUrls = normalizedUrls(incident.citationUrls)
      const urlMatched = [...claimUrls].some((u) => incidentUrls.has(u))
      const matchMethod = urlMatched ? 'url' : hasKeys ? 'key' : 'headline'
      upsertCyberFinding(db, {
        run_id: runId,
        incident_id: match.id,
        participant_id: participantId,
        first_found_at: polledAt,
        time_to_find_ms: timeToFind,
        claim_id: claimId,
        match_method: matchMethod,
      })
    }
  }
}

function retroactiveMatchForNewIncident(
  db: Database,
  runId: string,
  definition: EventDefinition,
  newRow: CyberIncidentRow,
  clusterWindowMs: number
): void {
  const claims = listCyberClaims(db, runId).filter(
    (row) => row.participant_id !== MONITOR_PARTICIPANT && row.status === 'ran'
  )
  for (const row of claims) {
    const claim = parseStoredClaim(row.normalized_json, definition)
    if (!claim) {
      continue
    }
    const claimMs = Date.parse(row.polled_at)
    if (Number.isNaN(claimMs)) {
      continue
    }
    const matches = findMatchingIncidents(definition, [newRow], claim, claimMs, clusterWindowMs)
    if (matches.length === 0) {
      continue
    }
    const timeToFind = Math.max(0, claimMs - incidentTimeMs(newRow))
    upsertCyberFinding(db, {
      run_id: runId,
      incident_id: newRow.id,
      participant_id: row.participant_id,
      first_found_at: row.polled_at,
      time_to_find_ms: timeToFind,
      claim_id: row.id,
      match_method: 'key',
    })
  }
}

function createMonitorIncident(
  db: Database,
  runId: string,
  definition: EventDefinition,
  incident: NormalizedEvent,
  polledAt: string,
  trackingWindowMs: number,
  existing: CyberIncidentRow[],
  clusterWindowMs: number,
  collection?: EventCollectionContext
): CyberIncidentRow | null {
  if (
    collection &&
    !canCreateMonitorIncident(db, runId, collection.targetIncidentCount, collection, Date.parse(polledAt))
  ) {
    return null
  }
  const orgKeys = flatOrgKeysForMatching(definition, incident.keys)
  const orgKey = orgKeys[0] ?? 'monitor-event'
  const urls = incident.citationUrls.filter((url) => url.startsWith('http'))
  const firstSeen = eventTimeZero(incident, polledAt)
  const primaryUrl = urls[0] ?? `urn:perigon:monitor-event:${orgKey}:${firstSeen}`
  const seenMs = Date.parse(firstSeen)
  const displayNames = displayNamesFromMonitorKeys(definition, incident)
  const createdId = insertCyberIncident(db, {
    run_id: runId,
    org_key: orgKey,
    first_seen_at: firstSeen,
    tracking_ends_at: new Date(seenMs + trackingWindowMs).toISOString(),
    primary_title: incident.shortDescription.slice(0, 300),
    primary_url: primaryUrl,
    pooled: 0,
    citation_urls_json: JSON.stringify(urls),
    org_names_json: JSON.stringify(displayNames),
    keys_json: JSON.stringify(incident.keys),
    monitor_time_zero_at: firstSeen,
    clock_source: 'monitor',
    monitor_emitted_at: polledAt,
  })
  if (createdId !== null) {
    const row: CyberIncidentRow = {
      id: createdId,
      run_id: runId,
      org_key: orgKey,
      first_seen_at: firstSeen,
      tracking_ends_at: new Date(seenMs + trackingWindowMs).toISOString(),
      primary_title: incident.shortDescription.slice(0, 300),
      primary_url: primaryUrl,
      pooled: 0,
      citation_urls_json: JSON.stringify(urls),
      org_names_json: JSON.stringify(displayNames),
      keys_json: JSON.stringify(incident.keys),
      monitor_time_zero_at: firstSeen,
      clock_source: 'monitor',
    }
    existing.push(row)
    retroactiveMatchForNewIncident(db, runId, definition, row, clusterWindowMs)
    return row
  }
  const duplicate =
    existing.find((row) => row.pooled === 0 && row.org_key === orgKey && row.first_seen_at === firstSeen) ?? null
  return duplicate
}

export function rematchRunClaims(
  db: Database,
  runId: string,
  definition: EventDefinition,
  clusterWindowMs: number,
  participantFilter?: string
): { scannedClaims: number; matchedFindings: number } {
  const incidents = listCyberIncidents(db, runId).filter((row) => row.pooled === 0)
  const claims = listCyberClaims(db, runId).filter(
    (row) =>
      row.participant_id !== MONITOR_PARTICIPANT &&
      row.status === 'ran' &&
      (!participantFilter || row.participant_id === participantFilter)
  )
  let matchedFindings = 0
  for (const row of claims) {
    const claim = parseStoredClaim(row.normalized_json, definition)
    if (!claim) {
      continue
    }
    const claimMs = Date.parse(row.polled_at)
    if (Number.isNaN(claimMs)) {
      continue
    }
    const matches = findMatchingIncidents(definition, incidents, claim, claimMs, clusterWindowMs)
    if (matches.length === 0) {
      continue
    }
    const hasKeys = Object.values(claim.keys).some((values) => values.length > 0)
    const claimUrls = normalizedUrls(claim.citationUrls)
    for (const match of matches) {
      const incidentUrls = normalizedUrls([match.primary_url, ...parseJsonStrings(match.citation_urls_json)])
      const urlMatched = [...claimUrls].some((u) => incidentUrls.has(u))
      const matchMethod = urlMatched ? 'url' : hasKeys ? 'key' : 'headline'
      const timeToFind = Math.max(0, claimMs - incidentTimeMs(match))
      upsertCyberFinding(db, {
        run_id: runId,
        incident_id: match.id,
        participant_id: row.participant_id,
        first_found_at: row.polled_at,
        time_to_find_ms: timeToFind,
        claim_id: row.id,
        match_method: matchMethod,
      })
      matchedFindings += 1
    }
  }
  return { scannedClaims: claims.length, matchedFindings }
}
