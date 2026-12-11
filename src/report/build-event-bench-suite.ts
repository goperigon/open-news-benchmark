import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

import type { Database } from 'bun:sqlite'

import type { RunRow } from '../store/db.ts'
import { getCyberRunMeta, listCyberIncidents } from '../store/cyber-db.ts'
import type { EventHarnessConfig } from '../schema/event-harness.ts'
import {
  eventDefinitionPath,
  eventHarnessConfigPath,
  eventPromptRegistryPath,
  eventSuiteId,
  resolveMonitorPath,
  resolvePanelPath,
  resolvePromptPath,
} from '../lib/event-paths.ts'
import { loadEventDefinition, loadEventHarnessConfig } from '../lib/load-event-definition.ts'
import { summarizeRunCost } from '../event-bench/cost-accounting.ts'
import { attributeFillRatesForParticipant } from '../event-bench/attribute-fill.ts'
import { readPrecisionReport } from '../event-bench/precision-report.ts'
import { listCyberClaims } from '../store/cyber-db.ts'
import { buildCyberBreachSuite } from './build-cyber-suite.ts'
import { buildEventComparisonCard, buildCyberDifferential } from './cyber-comparison-card.ts'
import type { EventBenchSuiteResult } from '../schema/results.ts'

function hashFile(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function computeClockStats(db: Database, runId: string): EventBenchSuiteResult['clockStats'] {
  const incidents = listCyberIncidents(db, runId).filter((row) => row.pooled === 0)
  if (incidents.length === 0) {
    return { panelMovedShare: 0, medianShiftMs: null }
  }
  const shifts: number[] = []
  let panelMoved = 0
  for (const incident of incidents) {
    if (incident.clock_source !== 'panel') {
      continue
    }
    panelMoved += 1
    const monitorMs = Date.parse(incident.monitor_time_zero_at ?? incident.first_seen_at)
    const panelMs = incident.panel_time_zero_at ? Date.parse(incident.panel_time_zero_at) : Number.NaN
    if (!Number.isNaN(monitorMs) && !Number.isNaN(panelMs) && panelMs < monitorMs) {
      shifts.push(monitorMs - panelMs)
    }
  }
  shifts.sort((a, b) => a - b)
  const median = shifts.length > 0 ? shifts[Math.floor(shifts.length / 2)] ?? null : null
  return {
    panelMovedShare: panelMoved / incidents.length,
    medianShiftMs: median,
  }
}

export function buildEventBenchSuite(
  db: Database,
  run: RunRow,
  slug: string,
  config: Pick<EventHarnessConfig, 'scorePooledIncidents' | 'discoveryPollIntervalMs' | 'targetIncidentCount'>,
  trackingWindowMs: number
): EventBenchSuiteResult {
  const definition = loadEventDefinition(slug)
  const base = buildCyberBreachSuite(db, run, trackingWindowMs, config)
  const meta = getCyberRunMeta(db, run.id)
  const comparisonCard = buildEventComparisonCard(base.providers, definition.eventNoun)
  const differential = buildCyberDifferential(base.providers)
  const precisionReport = readPrecisionReport(run.id)
  const claims = listCyberClaims(db, run.id)
  const cost = summarizeRunCost(
    db,
    run.id,
    run.started_at,
    run.ended_at,
  precisionReport?.pooledRecall?.[0]?.pooledUniverseCount ?? null
  )
  const providers = base.providers.map((provider) => {
    const precisionRow = precisionReport?.perParticipant.find((row) => row.participantId === provider.id)
    const poolRow = precisionReport?.pooledRecall?.find((row) => row.participantId === provider.id)
    const attributeFillRates = attributeFillRatesForParticipant(definition, claims, provider.id)
    return {
      ...provider,
      metrics: provider.metrics
        ? {
            ...provider.metrics,
            precision: precisionRow
              ? {
                  precisionRate: precisionRow.precisionRate,
                  badClaimsPer100: precisionRow.badClaimsPer100Weighted,
                  wilson95: precisionRow.sampleWilson95,
                  gradedInSample: precisionRow.gradedInSample,
                  unresolvedCount: precisionRow.unresolvedCount,
                }
              : undefined,
            pooledRecall: poolRow
              ? {
                  pooledUniverseCount: poolRow.pooledUniverseCount,
                  recallRate: poolRow.recallRate,
                  wilson95: poolRow.wilson95,
                  f1: poolRow.f1,
                  foundCount: poolRow.foundCount,
                  estimatedRealNotInMonitor: poolRow.estimatedRealNotInMonitor,
                }
              : undefined,
            attributeFillRates,
          }
        : provider.metrics,
      inRunMetrics: provider.inRunMetrics,
    }
  })
  let promptRegistryHash: string
  try {
    promptRegistryHash = hashFile(eventPromptRegistryPath(slug))
  } catch {
    promptRegistryHash = ''
  }
  const artifactHashes = {
    definition: meta?.definition_hash ?? hashFile(eventDefinitionPath(slug)),
    monitor: meta?.monitor_hash ?? hashFile(resolveMonitorPath(slug)),
    prompt: hashFile(resolvePromptPath(slug)),
    harness: hashFile(eventHarnessConfigPath()),
    panel: hashFile(resolvePanelPath(slug)),
    promptRegistry: promptRegistryHash,
  }
  return {
    ...base,
    providers,
    id: eventSuiteId(slug),
    eventTypeSlug: slug,
    artifactHashes,
    clockStats: computeClockStats(db, run.id),
    comparisonCard,
    differential,
    methodologyVersion: 'event-bench-v2',
    cost,
    precisionSummary: precisionReport
      ? {
          generatedAt: precisionReport.generatedAt,
        }
      : undefined,
  }
}

export function eventBenchReportConfig(): Pick<
  EventHarnessConfig,
  'scorePooledIncidents' | 'discoveryPollIntervalMs' | 'targetIncidentCount'
> {
  const harness = loadEventHarnessConfig()
  return {
    scorePooledIncidents: harness.scorePooledIncidents,
    discoveryPollIntervalMs: harness.discoveryPollIntervalMs,
    targetIncidentCount: harness.targetIncidentCount,
  }
}
