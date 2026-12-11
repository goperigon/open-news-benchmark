import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

import type { EventDefinition } from '../schema/event-definition.ts'
import { articlesFromEvent, parseMonitorEventsFromPayload } from '../discovery/perigon-monitor.ts'
import { normalizeFromMonitorEvent } from './claim-normalize.ts'
import { monitorEventTypeAllowed } from './monitor-event-types.ts'
import { loadFrozenMonitorFile } from '../lib/load-event-definition.ts'
import { resolveMonitorPath } from '../lib/event-paths.ts'

export interface MonitorContractResult {
  ok: boolean
  uuid: string
  issues: string[]
  sampleTotal: number
  sampleAllowedType: number
  sampleNormalized: number
}

function monitorApiBase(): string {
  return process.env.API_BASE_URL ?? 'https://api.perigon.io'
}

function apiKey(): string {
  const key = process.env.PERIGON_API_KEY ?? ''
  if (!key.trim()) {
    throw new Error('PERIGON_API_KEY required for monitor contract checks')
  }
  return key
}

function benchmarkMonitorName(definition: EventDefinition): string {
  if (definition.benchmarkMonitorName) {
    return `Benchmark: ${definition.benchmarkMonitorName}`
  }
  return `Benchmark: ${definition.displayName}`
}

export function frozenMonitorConfigBody(definition: EventDefinition): Record<string, unknown> {
  return {
    name: benchmarkMonitorName(definition),
    classificationType: definition.monitor.classificationType,
    monitoringObjective: definition.monitor.monitoringObjective,
    prompt: definition.monitor.prompt,
    dataSchema: definition.monitor.dataSchema,
    query: definition.monitor.query,
  }
}

export function configSha256ForDefinition(definition: EventDefinition): string {
  return createHash('sha256').update(JSON.stringify(frozenMonitorConfigBody(definition))).digest('hex')
}

export function readFrozenMonitorUuid(slug: string): string {
  const frozen = loadFrozenMonitorFile(slug)
  const uuid = frozen.uuid?.trim()
  if (!uuid) {
    throw new Error(`[monitor] missing uuid in ${resolveMonitorPath(slug)} — run bench event monitor create --type ${slug}`)
  }
  return uuid
}

export async function verifyMonitorContract(slug: string, definition: EventDefinition): Promise<MonitorContractResult> {
  const issues: string[] = []
  const frozen = loadFrozenMonitorFile(slug)
  const uuid = readFrozenMonitorUuid(slug)
  if (frozen.configSha256) {
    const expected = configSha256ForDefinition(definition)
    if (frozen.configSha256 !== expected) {
      issues.push(
        `perigon-monitor.json configSha256 does not match definition.json (${frozen.configSha256} vs ${expected}). Re-run bench event monitor create or sync the definition.`
      )
    }
  } else {
    issues.push('perigon-monitor.json has no configSha256; freeze with bench event monitor create.')
  }

  const response = await fetch(`${monitorApiBase()}/v1/api/monitors/${uuid}/events?page=0&size=10&sortBy=createdAt&sortOrder=desc`, {
    headers: { Authorization: `Bearer ${apiKey()}`, Accept: 'application/json' },
  })
  if (!response.ok) {
    issues.push(`Cannot read monitor events: HTTP ${response.status}`)
    return { ok: false, uuid, issues, sampleTotal: 0, sampleAllowedType: 0, sampleNormalized: 0 }
  }
  const payload: unknown = await response.json()
  const events =
    typeof payload === 'object' && payload !== null && 'data' in payload && Array.isArray(payload.data)
      ? payload.data
      : []

  let sampleAllowedType = 0
  let sampleNormalized = 0
  for (const event of events) {
    if (typeof event !== 'object' || event === null) {
      continue
    }
    const record = event as Record<string, unknown>
    if (!monitorEventTypeAllowed(definition, record)) {
      continue
    }
    sampleAllowedType += 1
    let dataField: Record<string, unknown> = {}
    if ('data' in record) {
      if (typeof record.data === 'string') {
        try {
          dataField = JSON.parse(record.data) as Record<string, unknown>
        } catch {
          continue
        }
      } else if (typeof record.data === 'object' && record.data !== null) {
        dataField = record.data as Record<string, unknown>
      }
    }
  if (typeof record.summary === 'string') {
      dataField.summary = record.summary
    }
    const normalized = normalizeFromMonitorEvent(definition, dataField, articlesFromEvent(record))
    if (normalized.length > 0) {
      sampleNormalized += 1
    }
  }

  const normalizedFromPayload = parseMonitorEventsFromPayload(definition, payload).incidents.length
  if (events.length > 0 && sampleAllowedType === 0) {
    issues.push(
      `Recent monitor events do not match expected eventType in definition (${events.length} rows in sample). Check uuid ${uuid} points at the benchmark-owned monitor for ${definition.slug}.`
    )
  }
  if (sampleAllowedType > 0 && sampleNormalized === 0 && normalizedFromPayload === 0) {
    issues.push(
      'Monitor events match eventType but none normalize to benchmark keys — dataSchema fields in definition.monitor must match monitor output (monitorField mapping).'
    )
  }

  return {
    ok: issues.length === 0,
    uuid,
    issues,
    sampleTotal: events.length,
    sampleAllowedType,
    sampleNormalized: normalizedFromPayload,
  }
}

export function monitorHashForRun(slug: string): string {
  return createHash('sha256').update(readFileSync(resolveMonitorPath(slug))).digest('hex')
}
