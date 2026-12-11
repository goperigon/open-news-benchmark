import type { Database } from 'bun:sqlite'

import { normalizeUrl } from '../matching/normalize-url.ts'
import { NormalizedCyberIncidentSchema, type NormalizedCyberIncident } from '../schema/cyber-breach.ts'
import { orgKeysForIncident } from './claim-normalize.ts'
import { orgKeysFromNames, orgKeysMatch, textMentionsOrg } from './org-normalize.ts'
import { filterIncidentsWithVerifiedUrls } from './url-verifier.ts'
import type { CollectionClock } from '../lib/collection-clock.ts'
import {
  countCyberIncidents,
  insertCyberClaim,
  insertCyberIncident,
  listCyberClaims,
  listCyberIncidents,
  upsertCyberFinding,
  type CyberIncidentRow,
} from '../store/cyber-db.ts'

export interface CyberCollectionContext {
  targetIncidentCount: number
  collectionEndsAtMs: number
  clock: CollectionClock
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

export function findMatchingIncidents(
  incidents: readonly CyberIncidentRow[],
  claimKeys: readonly string[],
  claimUrls: readonly string[],
  claimText: string,
  claimAtMs: number,
  clusterWindowMs: number
): CyberIncidentRow[] {
  const matches: CyberIncidentRow[] = []
  const seen = new Set<number>()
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

  for (const incident of incidents) {
    if (incident.pooled !== 0 || seen.has(incident.id)) {
      continue
    }
    const delta = Math.abs(claimAtMs - incidentTimeMs(incident))
    if (delta > clusterWindowMs) {
      continue
    }
    const names = parseJsonStrings(incident.org_names_json)
    const keys = orgKeysFromNames(names.length > 0 ? names : [incident.org_key])
    const nameHit = names.some((name) => textMentionsOrg(claimText, name))
    if (!nameHit && !orgKeysMatch(claimKeys, keys)) {
      continue
    }
    seen.add(incident.id)
    matches.push(incident)
  }
  return matches
}

export function findMatchingIncident(
  incidents: readonly CyberIncidentRow[],
  claimKeys: readonly string[],
  claimUrls: readonly string[],
  claimText: string,
  claimAtMs: number,
  clusterWindowMs: number
): CyberIncidentRow | null {
  return (
    findMatchingIncidents(incidents, claimKeys, claimUrls, claimText, claimAtMs, clusterWindowMs)[0] ?? null
  )
}

function eventTimeZero(incident: NormalizedCyberIncident, polledAt: string): string {
  if (incident.articlePublishedAt) {
    return incident.articlePublishedAt
  }
  if (incident.discoveryDate) {
    const ms = Date.parse(incident.discoveryDate)
    if (!Number.isNaN(ms)) {
      return new Date(ms).toISOString()
    }
  }
  return polledAt
}

function claimText(incident: NormalizedCyberIncident): string {
  return [incident.shortDescription, ...incident.impactedOrganizationNames].join('\n')
}

export function canCreateMonitorIncident(
  db: Database,
  runId: string,
  targetCount: number,
  context: CyberCollectionContext,
  nowMs: number = Date.now()
): boolean {
  if (context.clock.stopMs !== null) {
    return false
  }
  if (nowMs >= context.collectionEndsAtMs) {
    return false
  }
  return countCyberIncidents(db, runId) < targetCount
}

export async function recordClaimsForPoll(
  db: Database,
  runId: string,
  participantId: string,
  polledAt: string,
  incidents: NormalizedCyberIncident[],
  responseMs: number,
  status: string,
  payload: unknown,
  clusterWindowMs: number,
  trackingWindowMs: number,
  collection?: CyberCollectionContext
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
          impactedOrganizationNames: [],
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

    const keys = orgKeysForIncident(incident)
    const matches = isMonitor
      ? [
          createMonitorIncident(
            db,
            runId,
            incident,
            polledAt,
            trackingWindowMs,
            existing,
            clusterWindowMs,
            collection
          ),
        ].filter((row): row is CyberIncidentRow => row !== null)
      : findMatchingIncidents(existing, keys, incident.citationUrls, claimText(incident), polledMs, clusterWindowMs)

    for (const match of matches) {
      const timeToFind = Math.max(0, polledMs - incidentTimeMs(match))
      upsertCyberFinding(db, {
        run_id: runId,
        incident_id: match.id,
        participant_id: participantId,
        first_found_at: polledAt,
        time_to_find_ms: timeToFind,
        claim_id: claimId,
      })
    }
  }
}

function retroactiveMatchForNewIncident(
  db: Database,
  runId: string,
  newRow: CyberIncidentRow,
  clusterWindowMs: number
): void {
  const claims = listCyberClaims(db, runId).filter(
    (row) => row.participant_id !== MONITOR_PARTICIPANT && row.status === 'ran'
  )
  for (const row of claims) {
    const parsed = NormalizedCyberIncidentSchema.safeParse(JSON.parse(row.normalized_json))
    if (!parsed.success) {
      continue
    }
    const claim = parsed.data
    const claimMs = Date.parse(row.polled_at)
    if (Number.isNaN(claimMs)) {
      continue
    }
    const matches = findMatchingIncidents(
      [newRow],
      orgKeysForIncident(claim),
      claim.citationUrls,
      claimText(claim),
      claimMs,
      clusterWindowMs
    )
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
    })
  }
}

function createMonitorIncident(
  db: Database,
  runId: string,
  incident: NormalizedCyberIncident,
  polledAt: string,
  trackingWindowMs: number,
  existing: CyberIncidentRow[],
  clusterWindowMs: number,
  collection?: CyberCollectionContext
): CyberIncidentRow | null {
  if (
    collection &&
    !canCreateMonitorIncident(db, runId, collection.targetIncidentCount, collection, Date.parse(polledAt))
  ) {
    return null
  }
  const names = incident.impactedOrganizationNames
  const keys = orgKeysForIncident(incident)
  const orgKey = keys[0] ?? 'monitor-event'
  const urls = incident.citationUrls.filter((url) => url.startsWith('http'))
  const firstSeen = eventTimeZero(incident, polledAt)
  const primaryUrl = urls[0] ?? `urn:perigon:monitor-event:${orgKey}:${firstSeen}`
  const seenMs = Date.parse(firstSeen)
  const createdId = insertCyberIncident(db, {
    run_id: runId,
    org_key: orgKey,
    first_seen_at: firstSeen,
    tracking_ends_at: new Date(seenMs + trackingWindowMs).toISOString(),
    primary_title: incident.shortDescription.slice(0, 300),
    primary_url: primaryUrl,
    pooled: 0,
    citation_urls_json: JSON.stringify(urls),
    org_names_json: JSON.stringify(names),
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
      org_names_json: JSON.stringify(names),
    }
    existing.push(row)
    retroactiveMatchForNewIncident(db, runId, row, clusterWindowMs)
    return row
  }
  const duplicate =
    existing.find(
      (row) => row.pooled === 0 && row.org_key === orgKey && row.first_seen_at === firstSeen
    ) ?? null
  return duplicate
}
