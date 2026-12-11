import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { Database } from 'bun:sqlite'

import { setEventBenchContext } from '../event-bench/context.ts'
import { logEventCostControlsPreflight } from '../event-bench/cost-controls.ts'
import { applyIndependentClock } from '../event-bench/clock.ts'
import { rematchRunClaims } from '../event-bench/matcher.ts'
import { runEventJudge } from '../event-bench/judge.ts'
import { drainExistingEventBenchRun } from '../event-bench/drain-run.ts'
import { startEventBenchRun } from '../event-bench/run-loop.ts'
import { verifyEventPlumbing } from '../event-bench/verify-plumbing.ts'
import { verifyEventSmoke } from '../event-bench/verify-smoke.ts'
import { initFromMonitor } from '../event-bench/build/init-from-monitor.ts'
import { runCalibration } from '../event-bench/build/calibrate.ts'
import { createBenchmarkMonitor } from '../event-bench/build/monitor-create.ts'
import { approvePanel, proposePanel } from '../event-bench/build/panel-propose.ts'
import { renderEventPrompts } from '../event-bench/build/prompts-render.ts'
import { verifyMonitorContract } from '../event-bench/monitor-contract.ts'
import { loadEventDefinition, loadEventHarnessConfig, loadEventPanel } from '../lib/load-event-definition.ts'
import { eventSuiteId, eventTypeDir } from '../lib/event-paths.ts'
import { defaultDbPath } from '../lib/paths.ts'
import { openDatabase } from '../store/db.ts'
import { buildSummary } from '../report/build-summary.ts'
import { publishResults } from '../report/publish.ts'
import { exportAdjudicationCsv, importAdjudicationCsv } from '../report/cyber-adjudicate.ts'
import { listCyberIncidents } from '../store/cyber-db.ts'
import { runEventPrecisionCli } from '../event-bench/precision-slice.ts'

function requireType(args: Map<string, string | boolean>): string {
  const type = args.get('type')
  if (typeof type !== 'string' || type.length === 0) {
    throw new Error('event commands require --type <slug>')
  }
  return type
}

function harnessFromArgs(args: Map<string, string | boolean>) {
  const loaded = loadEventHarnessConfig()
  let durationMs = loaded.defaultRunDurationMs
  let targetIncidentCount = loaded.targetIncidentCount
  let trackingWindowMs = loaded.trackingWindowMs
  let harness = loaded
  const durationArg = args.get('duration')
  if (durationArg === 'quick') {
    durationMs = loaded.quickRunDurationMs
    targetIncidentCount = loaded.quickTargetIncidentCount
    trackingWindowMs = loaded.quickTrackingWindowMs
  } else if (durationArg === 'plumbing') {
    durationMs = loaded.plumbingRunDurationMs
    targetIncidentCount = loaded.plumbingTargetIncidentCount
    trackingWindowMs = loaded.plumbingTrackingWindowMs
    harness = { ...harness, discoveryPollIntervalMs: loaded.plumbingDiscoveryPollIntervalMs }
  } else if (typeof durationArg === 'string' && durationArg !== 'default') {
    durationMs = Number(durationArg)
  }
  const collectionCeilingMs = loaded.defaultRunDurationMs
  if (durationMs > collectionCeilingMs) {
    console.warn(
      `[event] collection duration ${durationMs}ms exceeds harness ceiling ${collectionCeilingMs}ms; using ceiling`
    )
    durationMs = collectionCeilingMs
  }
  const discoveryIntervalArg = args.get('discovery-interval-ms')
  if (typeof discoveryIntervalArg === 'string' && Number(discoveryIntervalArg) > 0) {
    harness = { ...harness, discoveryPollIntervalMs: Number(discoveryIntervalArg) }
  }
  const targetArg = args.get('target-incidents')
  if (typeof targetArg === 'string' && Number(targetArg) > 0) {
    targetIncidentCount = Number(targetArg)
  }
  const windowArg = args.get('tracking-ms')
  if (typeof windowArg === 'string' && Number(windowArg) > 0) {
    trackingWindowMs = Number(windowArg)
  }
  return { harness, durationMs, targetIncidentCount, trackingWindowMs }
}

export async function handleEventCommand(
  command: string,
  args: Map<string, string | boolean>
): Promise<boolean> {
  if (!command.startsWith('event')) {
    return false
  }

  if (command === 'event init') {
    const slug = requireType(args)
    const fromMonitor = args.get('from-monitor')
    if (typeof fromMonitor !== 'string') {
      throw new Error('event init requires --from-monitor <uuid>')
    }
    mkdirSync(eventTypeDir(slug), { recursive: true })
    await initFromMonitor(slug, fromMonitor)
    console.log(`[event init] wrote definition for ${slug}`)
    return true
  }

  if (command === 'event monitor create') {
    const slug = requireType(args)
    const activate = args.has('activate')
    await createBenchmarkMonitor(slug, activate)
    return true
  }

  if (command === 'event calibrate') {
    const slug = requireType(args)
    await runCalibration(slug)
    return true
  }

  if (command === 'event panel propose') {
    const slug = requireType(args)
    await proposePanel(slug)
    return true
  }

  if (command === 'event panel approve') {
    const slug = requireType(args)
    approvePanel(slug)
    console.log(`[event panel] approved panel.json for ${slug}`)
    return true
  }

  if (command === 'event prompts render') {
    const slug = requireType(args)
    renderEventPrompts(slug)
    console.log(`[event prompts] rendered prompt.md and registry for ${slug}`)
    return true
  }

  if (command === 'event doctor') {
    const slug = requireType(args)
    const definition = loadEventDefinition(slug)
    loadEventPanel(slug)
    const contract = await verifyMonitorContract(slug, definition)
    console.log(`[event doctor] type=${slug} monitor=${contract.uuid}`)
    console.log(
      `[event doctor] sample total=${contract.sampleTotal} allowedType=${contract.sampleAllowedType} normalized=${contract.sampleNormalized}`
    )
    for (const issue of contract.issues) {
      console.error(`[event doctor] FAIL: ${issue}`)
    }
    if (!contract.ok) {
      process.exitCode = 1
    }
    return true
  }

  if (command === 'event drain') {
    const slug = requireType(args)
    const runId = args.get('run-id')
    if (typeof runId !== 'string') {
      throw new Error('event drain requires --run-id')
    }
    const dbPath = typeof args.get('db') === 'string' ? String(args.get('db')) : defaultDbPath()
    const db = openDatabase(dbPath)
    const harness = loadEventHarnessConfig()
    let trackingWindowMs: number | undefined
    const trackingArg = args.get('tracking-ms')
    if (typeof trackingArg === 'string' && Number(trackingArg) > 0) {
      trackingWindowMs = Number(trackingArg)
    }
    const forceStopCollection = !args.has('no-force-stop')
    logEventCostControlsPreflight()
    await drainExistingEventBenchRun({
      slug,
      runId,
      db,
      harness,
      trackingWindowMs,
      forceStopCollection,
    })
    if (args.has('report')) {
      const region = process.env.BENCH_REGION ?? 'unknown'
      const definition = loadEventDefinition(slug)
      setEventBenchContext({ slug, definition, harness })
      try {
        applyIndependentClock(db, runId, definition)
      } finally {
        setEventBenchContext(null)
      }
      const summary = buildSummary(db, runId, region)
      if (args.has('publish')) {
        const path = await publishResults(summary, runId)
        console.log(`[event drain] published ${path}`)
      } else {
        console.log(JSON.stringify(summary, null, 2))
      }
    }
    return true
  }

  if (command === 'event run') {
    const slug = requireType(args)
    const { harness, durationMs, targetIncidentCount, trackingWindowMs } = harnessFromArgs(args)
    const runId =
      typeof args.get('run-id') === 'string' ? String(args.get('run-id')) : `${slug}-${randomUUID()}`
    const dbPath = typeof args.get('db') === 'string' ? String(args.get('db')) : defaultDbPath()
    const db = openDatabase(dbPath)
    const panel = loadEventPanel(slug)
    const region = process.env.BENCH_REGION ?? 'unknown'
    logEventCostControlsPreflight()
    await startEventBenchRun({
      slug,
      runId,
      db,
      panelSources: panel.sources,
      harness,
      durationMs,
      targetIncidentCount,
      trackingWindowMs,
      harnessGitSha: 'auto',
      region,
    })
    return true
  }

  if (command === 'event clock' || command === 'event report clock') {
    const slug = requireType(args)
    const runId = args.get('run-id')
    if (typeof runId !== 'string') {
      throw new Error('event clock requires --run-id')
    }
    const dbPath = typeof args.get('db') === 'string' ? String(args.get('db')) : defaultDbPath()
    const db = openDatabase(dbPath)
    const definition = loadEventDefinition(slug)
    const path = applyIndependentClock(db, runId, definition)
    console.log(`[event clock] wrote ${path}`)
    return true
  }

  if (command === 'event judge') {
    const slug = requireType(args)
    const runId = args.get('run-id')
    if (typeof runId !== 'string') {
      throw new Error('event judge requires --run-id')
    }
    const dbPath = typeof args.get('db') === 'string' ? String(args.get('db')) : defaultDbPath()
    const db = openDatabase(dbPath)
    const definition = loadEventDefinition(slug)
    const path = await runEventJudge(db, runId, definition)
    console.log(`[event judge] wrote ${path}`)
    return true
  }

  if (command === 'event verify-plumbing' || command === 'event verify-smoke') {
    const runId = args.get('run-id')
    if (typeof runId !== 'string') {
      throw new Error(`${command} requires --run-id`)
    }
    const dbPath = typeof args.get('db') === 'string' ? String(args.get('db')) : defaultDbPath()
    const db = openDatabase(dbPath)
    const slug = typeof args.get('type') === 'string' ? String(args.get('type')) : undefined
    const definition = slug ? loadEventDefinition(slug) : undefined
    const result =
      command === 'event verify-smoke'
        ? verifyEventSmoke(db, runId, definition)
        : verifyEventPlumbing(db, runId, undefined, definition)
    const label = command === 'event verify-smoke' ? 'verify-smoke' : 'verify-plumbing'
    console.log(`[event ${label}] run=${runId} ok=${result.ok}`)
    for (const issue of result.issues) {
      console.error(`[event ${label}] FAIL: ${issue}`)
    }
    if (!result.ok) {
      process.exitCode = 1
    }
    return true
  }

  if (command === 'event rematch') {
    const slug = requireType(args)
    const runId = args.get('run-id')
    if (typeof runId !== 'string') {
      throw new Error('event rematch requires --run-id')
    }
    const dbPath = typeof args.get('db') === 'string' ? String(args.get('db')) : defaultDbPath()
    const participantFilter = typeof args.get('participant') === 'string' ? String(args.get('participant')) : undefined
    const db = openDatabase(dbPath)
    const definition = loadEventDefinition(slug)
    const harness = loadEventHarnessConfig()
    const res = rematchRunClaims(db, runId, definition, harness.incidentClusterWindowMs, participantFilter)
    console.log(
      `[event rematch] run=${runId} scanned=${res.scannedClaims} matched=${res.matchedFindings}${participantFilter ? ` participant=${participantFilter}` : ''}`
    )
    return true
  }

  if (command === 'event report') {
    const runId = args.get('run-id')
    if (typeof runId !== 'string') {
      throw new Error('event report requires --run-id')
    }
    const dbPath = typeof args.get('db') === 'string' ? String(args.get('db')) : defaultDbPath()
    const db: Database = openDatabase(dbPath)
    const region = process.env.BENCH_REGION ?? 'unknown'
    const slug = requireType(args)
    const definition = loadEventDefinition(slug)
    setEventBenchContext({ slug, definition, harness: loadEventHarnessConfig() })
    try {
      applyIndependentClock(db, runId, definition)
    } finally {
      setEventBenchContext(null)
    }
    const summary = buildSummary(db, runId, region)
    if (args.has('publish')) {
      const path = await publishResults(summary, runId)
      console.log(`[event report] published ${path} (suite ${eventSuiteId(slug)})`)
    } else {
      console.log(JSON.stringify(summary, null, 2))
    }
    return true
  }

  if (
    command === 'event precision run' ||
    command === 'event precision sample' ||
    command === 'event precision grade' ||
    command === 'event precision report'
  ) {
    const slug = requireType(args)
    const subcommand = command.replace('event precision ', '')
    const runId = args.get('run-id')
    if (typeof runId !== 'string') {
      throw new Error(`${command} requires --run-id`)
    }
    const forwarded = [
      '--type',
      slug,
      '--run-id',
      runId,
      ...(typeof args.get('db') === 'string' ? ['--db', String(args.get('db'))] : []),
      ...(typeof args.get('per-stratum') === 'string' ? ['--per-stratum', String(args.get('per-stratum'))] : []),
      ...(typeof args.get('concurrency') === 'string' ? ['--concurrency', String(args.get('concurrency'))] : []),
      ...(typeof args.get('limit') === 'string' ? ['--limit', String(args.get('limit'))] : []),
      ...(args.has('resample') ? ['--resample'] : []),
    ]
    await runEventPrecisionCli(subcommand, forwarded)
    return true
  }

  if (command === 'event adjudicate export') {
    const runId = args.get('run-id')
    if (typeof runId !== 'string') {
      throw new Error('event adjudicate export requires --run-id')
    }
    const dbPath = typeof args.get('db') === 'string' ? String(args.get('db')) : defaultDbPath()
    const db = openDatabase(dbPath)
    const path = exportAdjudicationCsv(db, runId)
    console.log(`[event adjudicate] wrote ${path}`)
    return true
  }

  if (command === 'event adjudicate import') {
    const runId = args.get('run-id')
    const csv = args.get('csv')
    if (typeof runId !== 'string' || typeof csv !== 'string') {
      throw new Error('event adjudicate import requires --run-id and --csv')
    }
    const dbPath = typeof args.get('db') === 'string' ? String(args.get('db')) : defaultDbPath()
    const db = openDatabase(dbPath)
    const result = importAdjudicationCsv(db, runId, csv)
    console.log(`[event adjudicate] imported ${result.imported} rows`)
    return true
  }

  return false
}
