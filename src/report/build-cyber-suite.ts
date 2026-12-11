import type { Database } from 'bun:sqlite'

import { allDiscoveryAdapters } from '../discovery/registry.ts'
import type { RunRow } from '../store/db.ts'
import {
  getCyberRunMeta,
  listCyberAdjudications,
  listCyberClaims,
  listCyberFindings,
  listCyberIncidents,
  listCyberPolls,
  type CyberCollectionStopReason,
} from '../store/cyber-db.ts'
import { loadCyberCostControls } from '../cyber/cost-controls.ts'
import type { CyberBreachConfig } from '../schema/cyber-breach.ts'
import type { CyberBreachSuiteResult } from '../schema/results.ts'
import { computeRoundFirstFoundPairs, type RoundFirstFoundInput } from '../metrics/first-found.ts'
import { buildCyberComparisonCard, buildCyberDifferential } from './cyber-comparison-card.ts'

const M15 = 15 * 60_000
const M60 = 60 * 60_000
const M240 = 240 * 60_000

function enrichmentFromClaims(claims: ReturnType<typeof listCyberClaims>, participantId: string) {
  const mine = claims.filter((c) => c.participant_id === participantId && c.status === 'ran')
  const structured = mine.filter((row) => {
    const parsed = JSON.parse(row.normalized_json) as { structured?: boolean }
    return parsed.structured !== false
  })
  if (structured.length === 0) {
    return { orgNamesRate: 0, peopleAffectedRate: 0, dataTypesRate: 0 }
  }
  let org = 0
  let people = 0
  let dataTypes = 0
  for (const row of structured) {
    const parsed = JSON.parse(row.normalized_json) as {
      impactedOrganizationNames?: string[]
      peopleAffectedCount?: number | null
      dataTypesCompromised?: string[]
    }
    if ((parsed.impactedOrganizationNames?.length ?? 0) > 0) {
      org += 1
    }
    if (typeof parsed.peopleAffectedCount === 'number' && parsed.peopleAffectedCount > 0) {
      people += 1
    }
    if ((parsed.dataTypesCompromised?.length ?? 0) > 0) {
      dataTypes += 1
    }
  }
  const n = structured.length
  return { orgNamesRate: org / n, peopleAffectedRate: people / n, dataTypesRate: dataTypes / n }
}

function incidentsForScore(
  incidents: ReturnType<typeof listCyberIncidents>,
  scorePooledIncidents: boolean
) {
  if (scorePooledIncidents) {
    return incidents
  }
  return incidents.filter((incident) => incident.pooled === 0)
}

export function capIncidentsForScore(
  incidents: ReturnType<typeof listCyberIncidents>,
  targetIncidentCount: number
): ReturnType<typeof listCyberIncidents> {
  if (incidents.length <= targetIncidentCount) {
    return incidents
  }
  console.warn(
    `[cyber report] ${incidents.length} incidents exceed target ${targetIncidentCount}; scoring first ${targetIncidentCount} by first_seen_at`
  )
  return incidents.slice(0, targetIncidentCount)
}

function metricsForParticipant(
  incidents: ReturnType<typeof listCyberIncidents>,
  findings: ReturnType<typeof listCyberFindings>,
  participantId: string,
  windowMs: number
) {
  const panelIncidents = incidents
  const n = panelIncidents.length
  if (n === 0) {
    return {
      incidentCount: 0,
      coveredWithin: { m15: 0, m60: 0, m240: 0 },
      medianTimeToFindMs: null,
      neverFoundShare: 1,
      enrichment: { orgNamesRate: 0, peopleAffectedRate: 0, dataTypesRate: 0 },
      unsupportedClaimsPer100: null,
      adjudicatedClaimCount: 0,
    }
  }
  const byIncident = new Map<number, number>()
  for (const f of findings.filter((x) => x.participant_id === participantId)) {
    byIncident.set(f.incident_id, f.time_to_find_ms)
  }
  let m15 = 0
  let m60 = 0
  let m240 = 0
  let found = 0
  const timesWithinWindow: number[] = []
  for (const incident of panelIncidents) {
    const t = byIncident.get(incident.id)
    if (t === undefined) {
      continue
    }
    found += 1
    if (t > windowMs) {
      continue
    }
    timesWithinWindow.push(t)
    if (t <= M15) {
      m15 += 1
    }
    if (t <= M60) {
      m60 += 1
    }
    if (t <= M240) {
      m240 += 1
    }
  }
  timesWithinWindow.sort((a, b) => a - b)
  const median =
    timesWithinWindow.length > 0 ? timesWithinWindow[Math.floor(timesWithinWindow.length / 2)] ?? null : null
  return {
    incidentCount: n,
    coveredWithin: { m15: m15 / n, m60: m60 / n, m240: m240 / n },
    medianTimeToFindMs: median,
    neverFoundShare: 1 - found / n,
    enrichment: { orgNamesRate: 0, peopleAffectedRate: 0, dataTypesRate: 0 },
    unsupportedClaimsPer100: null,
    adjudicatedClaimCount: 0,
  }
}

function precisionMetrics(
  participantClaims: ReturnType<typeof listCyberClaims>,
  adjudications: ReturnType<typeof listCyberAdjudications>
): { unsupportedClaimsPer100: number | null; adjudicatedClaimCount: number } {
  const claimIds = new Set(participantClaims.map((row) => row.id))
  const mine = adjudications.filter((row) => claimIds.has(row.claim_id))
  if (mine.length === 0) {
    return { unsupportedClaimsPer100: null, adjudicatedClaimCount: 0 }
  }
  const bad = mine.filter((row) => row.verdict === 'unsupported' || row.verdict === 'false').length
  return {
    unsupportedClaimsPer100: (bad / mine.length) * 100,
    adjudicatedClaimCount: mine.length,
  }
}

function pollRoundIndexMap(polls: ReturnType<typeof listCyberPolls>): Map<string, number> {
  const map = new Map<string, number>()
  for (const poll of polls) {
    if (poll.round_index !== null) {
      map.set(`${poll.participant_id}\0${poll.polled_at}`, poll.round_index)
    }
  }
  return map
}

function buildRoundFirstFoundRows(
  incidents: ReturnType<typeof listCyberIncidents>,
  findings: ReturnType<typeof listCyberFindings>,
  polls: ReturnType<typeof listCyberPolls>,
  trackingWindowMs: number
): RoundFirstFoundInput[] {
  const roundMap = pollRoundIndexMap(polls)
  const rows: RoundFirstFoundInput[] = []
  for (const incident of incidents) {
    const mapped = findings
      .filter((f) => f.incident_id === incident.id && f.time_to_find_ms <= trackingWindowMs)
      .flatMap((f) => {
        const roundIndex = roundMap.get(`${f.participant_id}\0${f.first_found_at}`)
        if (roundIndex === undefined) {
          return []
        }
        const foundAtMs = Date.parse(f.first_found_at)
        if (Number.isNaN(foundAtMs)) {
          return []
        }
        return [{ participantId: f.participant_id, roundIndex, foundAtMs }]
      })
    if (mapped.length >= 2) {
      rows.push({ incidentId: incident.id, findings: mapped })
    }
  }
  return rows
}

function statusFromPolls(
  polls: ReturnType<typeof listCyberPolls>,
  participantId: string,
  configured: boolean
): { status: 'ran' | 'skipped_missing_key' | 'skipped_error'; lastError?: string } {
  const mine = polls.filter((poll) => poll.participant_id === participantId)
  const lastError = [...mine].reverse().find((poll) => poll.error)?.error ?? undefined
  if (mine.some((poll) => poll.status === 'ran')) {
    return { status: 'ran' }
  }
  if (mine.some((poll) => poll.status === 'skipped_missing_key')) {
    return { status: 'skipped_missing_key', lastError }
  }
  if (!configured) {
    return { status: 'skipped_missing_key', lastError }
  }
  if (mine.length === 0) {
    return {
      status: 'skipped_error',
      lastError:
        lastError ??
        'No polls recorded for this participant during the run (wrong lineup, stale DB, or run started before this arm existed).',
    }
  }
  return { status: 'skipped_error', lastError }
}

export function buildCyberBreachSuite(
  db: Database,
  run: RunRow,
  trackingWindowMs: number,
  config: Pick<CyberBreachConfig, 'scorePooledIncidents' | 'discoveryPollIntervalMs' | 'targetIncidentCount'>
): CyberBreachSuiteResult {
  const meta = getCyberRunMeta(db, run.id)
  const targetIncidentCount = meta?.target_incident_count ?? config.targetIncidentCount
  const incidents = capIncidentsForScore(
    incidentsForScore(listCyberIncidents(db, run.id), config.scorePooledIncidents),
    targetIncidentCount
  )
  const findings = listCyberFindings(db, run.id)
  const claims = listCyberClaims(db, run.id)
  const polls = listCyberPolls(db, run.id)
  const adjudications = listCyberAdjudications(db, run.id)

  const runStartedMs = Date.parse(run.started_at)
  const inRunIncidents = incidents.filter((row) => {
    const seenMs = Date.parse(row.first_seen_at)
    return !Number.isNaN(seenMs) && !Number.isNaN(runStartedMs) && seenMs >= runStartedMs
  })
  const inRunIncidentCount = inRunIncidents.length
  const preRunIncidentCount = incidents.length - inRunIncidentCount

  const firstFoundRows = buildRoundFirstFoundRows(incidents, findings, polls, trackingWindowMs)

  const providers = allDiscoveryAdapters().map((adapter) => {
    const participantClaims = claims.filter((c) => c.participant_id === adapter.id)
    const configured = adapter.isConfigured()
    const pollStatus = statusFromPolls(polls, adapter.id, configured)
    const claimRan = participantClaims.some((claim) => claim.status === 'ran')
    const status = pollStatus.status === 'ran' || claimRan ? ('ran' as const) : pollStatus.status
    const base = metricsForParticipant(incidents, findings, adapter.id, trackingWindowMs)
    const inRunBase = metricsForParticipant(inRunIncidents, findings, adapter.id, trackingWindowMs)
    const enrichment = enrichmentFromClaims(claims, adapter.id)
    const inRunEnrichment = enrichmentFromClaims(claims, adapter.id)
    const precision = precisionMetrics(participantClaims, adjudications)
    return {
      id: adapter.id,
      displayName: adapter.displayName,
      status,
      lastError: pollStatus.lastError,
      timingResolutionMs: config.discoveryPollIntervalMs,
      metrics: {
        ...base,
        enrichment,
        ...precision,
      },
      inRunMetrics:
        inRunIncidents.length > 0
          ? {
              ...inRunBase,
              enrichment: inRunEnrichment,
              ...precision,
            }
          : undefined,
    }
  })

  const ranIds = providers.filter((p) => p.status === 'ran').map((p) => p.id)
  const firstFoundPairs = []
  for (let i = 0; i < ranIds.length; i += 1) {
    for (let j = i + 1; j < ranIds.length; j += 1) {
      const providerA = ranIds[i]
      const providerB = ranIds[j]
      if (providerA && providerB) {
        firstFoundPairs.push(computeRoundFirstFoundPairs(providerA, providerB, firstFoundRows))
      }
    }
  }

  const collectionStopReason: CyberCollectionStopReason | undefined =
    meta?.collection_stop_reason ?? undefined

  return {
    id: 'cyber-breach',
    runId: run.id,
    windowStart: run.started_at,
    windowEnd: run.ended_at ?? new Date().toISOString(),
    panelHash: run.panel_hash,
    configHash: run.config_hash,
    discoveryPollIntervalMs: config.discoveryPollIntervalMs,
    trackingWindowMs,
    targetIncidentCount,
    scoredIncidentCount: incidents.length,
    collectionStoppedAt: meta?.collection_stopped_at ?? undefined,
    collectionStopReason,
    costControls: loadCyberCostControls(),
    inRunIncidentCount,
    preRunIncidentCount,
    firstFoundPairs,
    providers,
    comparisonCard: buildCyberComparisonCard(providers),
    differential: buildCyberDifferential(providers),
  }
}
