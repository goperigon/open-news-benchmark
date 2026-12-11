import type { Database } from 'bun:sqlite'

import type { EventHarnessConfig } from '../schema/event-harness.ts'
import type { PanelSource } from '../schema/panel.ts'
import { BaselineTracker, isPlausiblyNew } from '../ground-truth/baseline-tracker.ts'
import { pollSource, persistDiscoveredArticles } from '../ground-truth/poller.ts'
import { configuredDiscoveryAdapters } from '../discovery/registry.ts'
import type { DiscoveryAdapter, DiscoveryPollResult } from '../discovery/types.ts'
import { fileHash } from '../lib/hash.ts'
import { mapWithConcurrency, sleepUntil } from '../lib/concurrency.ts'
import {
  cyberEffectiveEndsAt,
  isCyberDraining,
  type CollectionClock,
  type CollectionStopReason,
} from '../lib/collection-clock.ts'
import {
  eventDefinitionPath,
  eventHarnessConfigPath,
  eventSuiteId,
  resolvePanelPath,
} from '../lib/event-paths.ts'
import { loadEventDefinition } from '../lib/load-event-definition.ts'
import { finishRun, insertRun } from '../store/db.ts'
import {
  countCyberIncidents,
  countLiveCyberIncidents,
  countCyberFindingsForParticipant,
  insertCyberPoll,
  insertCyberRunMeta,
  updateCyberRunCollectionStop,
} from '../store/cyber-db.ts'
import { setEventBenchContext, type EventBenchContext } from './context.ts'
import { discoverySinceIso } from './discovery-since.ts'
import { titleMatchesHeadlineKeywords } from './headline-filter.ts'
import { recordClaimsForPoll } from './matcher.ts'
import { monitorHashForRun, verifyMonitorContract } from './monitor-contract.ts'

const GROUND_TRUTH_CONCURRENCY = 12
const MONITOR_PARTICIPANT = 'perigon_monitor'

export interface EventRunOptions {
  slug: string
  runId: string
  db: Database
  panelSources: PanelSource[]
  harness: EventHarnessConfig
  durationMs: number
  targetIncidentCount: number
  trackingWindowMs: number
  harnessGitSha: string
  region: string
  /** Set automatically at run start when omitted. */
  runStartedAtIso?: string
}

async function getGitSha(): Promise<string> {
  try {
    const proc = Bun.spawn(['git', 'rev-parse', '--short', 'HEAD'], {
      stdout: 'pipe',
      stderr: 'ignore',
    })
    const out = await new Response(proc.stdout).text()
    const code = await proc.exited
    if (code === 0 && out.trim()) {
      return out.trim()
    }
  } catch {
    // git unavailable
  }
  return 'unknown'
}

export function markCollectionStopped(
  db: Database,
  runId: string,
  clock: CollectionClock,
  reason: CollectionStopReason,
  trackingWindowMs: number
): void {
  if (clock.stopMs !== null) {
    return
  }
  clock.stopMs = Date.now()
  clock.stopReason = reason
  const stoppedAt = new Date(clock.stopMs).toISOString()
  updateCyberRunCollectionStop(db, runId, stoppedAt, reason)
  console.log(
    `[event] collection stopped (${reason}) — draining until ${new Date(clock.stopMs + trackingWindowMs).toISOString()}`
  )
}

function logDrainProgress(
  options: EventRunOptions,
  participantId: string,
  clock: CollectionClock
): void {
  const stopMs = clock.stopMs
  if (stopMs === null) {
    return
  }
  const total = countCyberIncidents(options.db, options.runId)
  const found = countCyberFindingsForParticipant(options.db, options.runId, participantId)
  const drainEndMs = stopMs + options.trackingWindowMs
  const remainingMin = Math.max(0, Math.ceil((drainEndMs - Date.now()) / 60_000))
  console.log(
    `[event-drain] ${participantId} ${found}/${total} incidents with a find, ~${remainingMin}m left`
  )
}

function discoveryIngestOrder(adapters: readonly DiscoveryAdapter[]): DiscoveryAdapter[] {
  const monitor = adapters.filter((a) => a.id === MONITOR_PARTICIPANT)
  const rest = adapters.filter((a) => a.id !== MONITOR_PARTICIPANT)
  return [...monitor, ...rest]
}

function pollStatusFromResult(result: DiscoveryPollResult): 'ran' | 'skipped_missing_key' | 'skipped_error' {
  if (result.status === 'ok') {
    return 'ran'
  }
  if (result.status === 'skipped_missing_key') {
    return 'skipped_missing_key'
  }
  return 'skipped_error'
}

function runStartedIso(options: EventRunOptions): string {
  return options.runStartedAtIso ?? new Date(0).toISOString()
}

async function runGroundTruthLoop(
  ctx: EventBenchContext,
  options: EventRunOptions,
  collectionEndsAt: number,
  clock: CollectionClock
): Promise<void> {
  const startedIso = runStartedIso(options)
  const tracker = new BaselineTracker()
  const intervalMs = options.harness.groundTruthPollIntervalMs
  const persistConfig = {
    trackingWindowMs: options.trackingWindowMs,
    targetArticleCount: 10_000,
    maxArticlesPerDomain: options.harness.panelMaxArticlesPerDomain,
  }

  while (clock.stopMs === null && Date.now() < collectionEndsAt) {
    const liveIncidents = countLiveCyberIncidents(options.db, options.runId, startedIso)
    if (liveIncidents >= options.targetIncidentCount) {
      console.log(`[event-gt] ${liveIncidents}/${options.targetIncidentCount} live incidents — target reached`)
      break
    }

    const cycleStart = Date.now()
    const observedAt = new Date(cycleStart).toISOString()
    await mapWithConcurrency(options.panelSources, GROUND_TRUTH_CONCURRENCY, async (source) => {
      const result = await pollSource(source)
      const observedAtMs = Date.now()
      for (const channel of ['feed', 'sitemap'] as const) {
        const unseen = tracker.ingest(source.domain, channel, result[channel])
        const fresh = unseen.filter((item) =>
          isPlausiblyNew(item, observedAtMs, options.harness.maxPublisherAgeMs)
        )
        const relevant = fresh.filter((item) =>
          titleMatchesHeadlineKeywords(item.title, ctx.definition.headlineKeywords)
        )
        persistDiscoveredArticles(options.db, options.runId, relevant, observedAt, persistConfig)
      }
    })

    console.log(
      `[event-gt] liveIncidents=${countLiveCyberIncidents(options.db, options.runId, startedIso)}/${options.targetIncidentCount}`
    )
    await sleepUntil(cycleStart + intervalMs, collectionEndsAt)
  }

  if (clock.stopMs === null && Date.now() >= collectionEndsAt) {
    const total = countCyberIncidents(options.db, options.runId)
    console.log(`[event-gt] ${total}/${options.targetIncidentCount} incidents — collection time limit reached`)
    markCollectionStopped(options.db, options.runId, clock, 'time_ceiling', options.trackingWindowMs)
  }
}

export interface EventDrainRunOptions {
  slug: string
  runId: string
  db: Database
  harness: EventHarnessConfig
  targetIncidentCount: number
  trackingWindowMs: number
}

export async function runDiscoveryLoopOnly(
  ctx: EventBenchContext,
  options: EventDrainRunOptions,
  collectionEndsAt: number,
  maxEndsAt: number,
  clock: CollectionClock,
  lastPollByParticipant: Map<string, string>
): Promise<void> {
  const runRow = options.db
    .prepare(`SELECT started_at FROM runs WHERE id = ?`)
    .get(options.runId) as { started_at: string } | null
  const runStartedAtIso = runRow?.started_at ?? new Date(0).toISOString()
  const full: EventRunOptions = {
    ...options,
    panelSources: [],
    durationMs: 0,
    harnessGitSha: 'drain',
    region: 'drain',
    runStartedAtIso,
  }
  await runDiscoveryLoop(ctx, full, collectionEndsAt, maxEndsAt, clock, lastPollByParticipant)
}

async function runDiscoveryLoop(
  ctx: EventBenchContext,
  options: EventRunOptions,
  collectionEndsAt: number,
  maxEndsAt: number,
  clock: CollectionClock,
  lastPollByParticipant: Map<string, string>
): Promise<void> {
  const adapters = configuredDiscoveryAdapters()
  const intervalMs = options.harness.discoveryPollIntervalMs
  let roundIndex = 0

  const effectiveEndsAt = (): number => cyberEffectiveEndsAt(clock, maxEndsAt, options.trackingWindowMs)
  const startedIso = runStartedIso(options)

  while (Date.now() < effectiveEndsAt()) {
    const cycleStart = Date.now()
    roundIndex += 1
    const roundPolledAt = new Date(cycleStart).toISOString()

    const pollResults = await Promise.all(
      adapters.map(async (adapter) => {
        const sinceIso = discoverySinceIso(
          adapter,
          lastPollByParticipant.get(adapter.id),
          cycleStart,
          intervalMs,
          options.trackingWindowMs
        )
        const result = await adapter.poll(sinceIso)
        return { adapter, result }
      })
    )

    for (const adapter of discoveryIngestOrder(adapters)) {
      const entry = pollResults.find((row) => row.adapter.id === adapter.id)
      if (!entry) {
        continue
      }
      const { result: pollResult } = entry
      const status = pollStatusFromResult(pollResult)

      lastPollByParticipant.set(adapter.id, roundPolledAt)

      await recordClaimsForPoll(
        options.db,
        options.runId,
        ctx.definition,
        adapter.id,
        roundPolledAt,
        pollResult.incidents,
        pollResult.responseMs,
        status,
        pollResult.raw,
        options.harness.incidentClusterWindowMs,
        options.trackingWindowMs,
        {
          targetIncidentCount: options.targetIncidentCount,
          collectionEndsAtMs: collectionEndsAt,
          clock,
          runStartedAtIso: startedIso,
        }
      )
      insertCyberPoll(options.db, {
        run_id: options.runId,
        participant_id: adapter.id,
        polled_at: roundPolledAt,
        status,
        claim_count: pollResult.incidents.length,
        response_ms: Math.round(pollResult.responseMs),
        error: pollResult.error,
        round_index: roundIndex,
      })
      const errorSuffix = pollResult.error ? ` error=${pollResult.error}` : ''
      console.log(
        `[event-discovery] round=${roundIndex} ${adapter.id} status=${status} claims=${pollResult.incidents.length} ms=${Math.round(pollResult.responseMs)}${errorSuffix}`
      )
      if (isCyberDraining(clock)) {
        logDrainProgress(options, adapter.id, clock)
      }
    }

    const liveIncidents = countLiveCyberIncidents(options.db, options.runId, startedIso)
    if (clock.stopMs === null) {
      if (liveIncidents >= options.targetIncidentCount) {
        markCollectionStopped(
          options.db,
          options.runId,
          clock,
          'target_reached',
          options.trackingWindowMs
        )
      } else if (Date.now() >= collectionEndsAt) {
        markCollectionStopped(
          options.db,
          options.runId,
          clock,
          'time_ceiling',
          options.trackingWindowMs
        )
      }
    }

    await sleepUntil(cycleStart + intervalMs, effectiveEndsAt())
  }
}

export async function startEventBenchRun(options: EventRunOptions): Promise<void> {
  const definition = loadEventDefinition(options.slug)
  const ctx: EventBenchContext = {
    slug: options.slug,
    definition,
    harness: options.harness,
  }
  setEventBenchContext(ctx)

  const contract = await verifyMonitorContract(options.slug, definition)
  for (const issue of contract.issues) {
    throw new Error(`[monitor contract] ${issue}`)
  }
  if (contract.sampleTotal > 0) {
    console.log(
      `[monitor contract] uuid=${contract.uuid} sample=${contract.sampleTotal} allowedType=${contract.sampleAllowedType} normalized=${contract.sampleNormalized}`
    )
  } else {
    console.warn(`[monitor contract] uuid=${contract.uuid} — no recent events in sample (poll will proceed)`)
  }

  const panelPath = resolvePanelPath(options.slug)
  const panelHash = await fileHash(panelPath)
  const configHash = await fileHash(eventHarnessConfigPath())
  const definitionHash = await fileHash(eventDefinitionPath(options.slug))
  const runStartedAtIso = options.runStartedAtIso ?? new Date().toISOString()
  const gitSha = options.harnessGitSha === 'auto' ? await getGitSha() : options.harnessGitSha

  const runWithStart: EventRunOptions = { ...options, runStartedAtIso }
  insertRun(options.db, {
    id: options.runId,
    suite_id: eventSuiteId(options.slug),
    started_at: runStartedAtIso,
    panel_hash: panelHash,
    config_hash: configHash,
    harness_git_sha: gitSha,
    region: options.region,
  })
  insertCyberRunMeta(options.db, {
    run_id: options.runId,
    tracking_window_ms: options.trackingWindowMs,
    score_pooled_incidents: options.harness.scorePooledIncidents ? 1 : 0,
    target_incident_count: options.targetIncidentCount,
    event_type_slug: options.slug,
    definition_hash: definitionHash,
    monitor_hash: monitorHashForRun(options.slug),
  })

  const collectionEndsAt = Date.now() + options.durationMs
  const maxEndsAt = collectionEndsAt + options.trackingWindowMs
  const lastPollByParticipant = new Map<string, string>()
  const clock: CollectionClock = { stopMs: null, stopReason: null }

  console.log(
    `[event run] type=${options.slug} id=${options.runId} collectionMs=${options.durationMs} trackingWindowMs=${options.trackingWindowMs} targetIncidents=${options.targetIncidentCount}`
  )

  try {
    await Promise.all([
      runGroundTruthLoop(ctx, runWithStart, collectionEndsAt, clock),
      runDiscoveryLoop(ctx, runWithStart, collectionEndsAt, maxEndsAt, clock, lastPollByParticipant),
    ])

    if (clock.stopMs === null) {
      markCollectionStopped(runWithStart.db, runWithStart.runId, clock, 'time_ceiling', runWithStart.trackingWindowMs)
    }

    finishRun(runWithStart.db, runWithStart.runId, new Date().toISOString())
    console.log(`[event run] finished ${options.runId}`)
  } finally {
    setEventBenchContext(null)
  }
}

export interface LegacyCyberRunOptions {
  runId: string
  db: Database
  panelSources: PanelSource[]
  config: EventHarnessConfig
  durationMs: number
  targetIncidentCount: number
  trackingWindowMs: number
  harnessGitSha: string
  region: string
}

export function startCyberBreachRun(options: LegacyCyberRunOptions): Promise<void> {
  return startEventBenchRun({
    slug: 'cyber-breach',
    runId: options.runId,
    db: options.db,
    panelSources: options.panelSources,
    harness: {
      ...options.config,
      panelMaxArticlesPerDomain:
        options.config.panelMaxArticlesPerDomain ?? 2000,
    },
    durationMs: options.durationMs,
    targetIncidentCount: options.targetIncidentCount,
    trackingWindowMs: options.trackingWindowMs,
    harnessGitSha: options.harnessGitSha,
    region: options.region,
  })
}
