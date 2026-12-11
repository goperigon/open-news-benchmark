import type { Database } from 'bun:sqlite'

import type { EventHarnessConfig } from '../schema/event-harness.ts'
import type { CollectionClock, CollectionStopReason } from '../lib/collection-clock.ts'
import { loadEventDefinition, loadEventHarnessConfig } from '../lib/load-event-definition.ts'
import { finishRun, getRun } from '../store/db.ts'
import { getCyberRunMeta, listCyberPolls } from '../store/cyber-db.ts'
import { setEventBenchContext } from './context.ts'
import { logEventCostControlsPreflight } from './cost-controls.ts'
import { markCollectionStopped, runDiscoveryLoopOnly, type EventDrainRunOptions } from './run-loop.ts'

export function lastPollByParticipantFromDb(db: Database, runId: string): Map<string, string> {
  const map = new Map<string, string>()
  const polls = listCyberPolls(db, runId)
  for (const row of polls) {
    const prev = map.get(row.participant_id)
    if (!prev || row.polled_at > prev) {
      map.set(row.participant_id, row.polled_at)
    }
  }
  return map
}

export interface DrainExistingRunOptions {
  slug: string
  runId: string
  db: Database
  harness?: EventHarnessConfig
  trackingWindowMs?: number
  /** When collection is still open, stamp stop and begin drain (default true). */
  forceStopCollection?: boolean
  stopReason?: CollectionStopReason
}

export async function drainExistingEventBenchRun(options: DrainExistingRunOptions): Promise<void> {
  const run = getRun(options.db, options.runId)
  if (!run) {
    throw new Error(`[event drain] no run row for ${options.runId}`)
  }
  if (run.ended_at) {
    console.warn(`[event drain] run already ended at ${run.ended_at}; continuing drain polls anyway`)
  }

  const meta = getCyberRunMeta(options.db, options.runId)
  if (!meta) {
    throw new Error(`[event drain] missing cyber_run_meta for ${options.runId}`)
  }

  const slug = options.slug
  const definition = loadEventDefinition(slug)
  const harness = options.harness ?? loadEventHarnessConfig()
  const trackingWindowMs = options.trackingWindowMs ?? meta.tracking_window_ms
  const targetIncidentCount = meta.target_incident_count ?? harness.targetIncidentCount
  const forceStop = options.forceStopCollection !== false
  const stopReason: CollectionStopReason = options.stopReason ?? 'manual_stop'

  const clock: CollectionClock = {
    stopMs: meta.collection_stopped_at ? Date.parse(meta.collection_stopped_at) : null,
    stopReason: meta.collection_stop_reason,
  }

  if (clock.stopMs === null) {
    if (!forceStop) {
      throw new Error(
        '[event drain] collection has not stopped; pass force stop (default) or run bench event drain after stopping collection'
      )
    }
    markCollectionStopped(options.db, options.runId, clock, stopReason, trackingWindowMs)
  }

  const stopMs = clock.stopMs
  if (stopMs === null) {
    throw new Error('[event drain] failed to establish collection stop time')
  }

  const drainEndMs = stopMs + trackingWindowMs
  if (Date.now() >= drainEndMs) {
    console.log(
      `[event drain] tracking window already elapsed (ended ${new Date(drainEndMs).toISOString()}); marking run finished`
    )
    finishRun(options.db, options.runId, new Date().toISOString())
    return
  }

  const collectionEndsAt = stopMs
  const maxEndsAt = collectionEndsAt + trackingWindowMs

  setEventBenchContext({ slug, definition, harness })
  logEventCostControlsPreflight()

  const lastPollByParticipant = lastPollByParticipantFromDb(options.db, options.runId)
  const remainingMin = Math.max(0, Math.ceil((drainEndMs - Date.now()) / 60_000))
  console.log(
    `[event drain] type=${slug} run=${options.runId} stopReason=${clock.stopReason} trackingWindowMs=${trackingWindowMs} ~${remainingMin}m remaining until ${new Date(drainEndMs).toISOString()}`
  )

  const drainOptions: EventDrainRunOptions = {
    slug,
    runId: options.runId,
    db: options.db,
    harness,
    targetIncidentCount,
    trackingWindowMs,
  }

  try {
    await runDiscoveryLoopOnly(
      { slug, definition, harness },
      drainOptions,
      collectionEndsAt,
      maxEndsAt,
      clock,
      lastPollByParticipant
    )
    finishRun(options.db, options.runId, new Date().toISOString())
    console.log(`[event drain] finished ${options.runId}`)
  } finally {
    setEventBenchContext(null)
  }
}
