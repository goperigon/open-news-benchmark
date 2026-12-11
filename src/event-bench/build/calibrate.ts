import { writeFileSync } from 'node:fs'

import { loadEventDefinition, loadFrozenMonitorFile } from '../../lib/load-event-definition.ts'
import { eventCalibrationPath } from '../../lib/event-paths.ts'
import { loadEventHarnessConfig } from '../../lib/load-event-definition.ts'

export async function runCalibration(slug: string): Promise<void> {
  const definition = loadEventDefinition(slug)
  const harness = loadEventHarnessConfig()
  const monitor = loadFrozenMonitorFile(slug)
  const uuid = monitor.uuid ?? process.env.PERIGON_MONITOR_ID
  if (!uuid) {
    throw new Error('perigon-monitor.json uuid or PERIGON_MONITOR_ID required')
  }
  const base = process.env.API_BASE_URL ?? 'https://api.perigon.io'
  const key = process.env.PERIGON_API_KEY ?? ''
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  const params = new URLSearchParams({
    page: '0',
    size: '100',
    sortBy: 'createdAt',
    sortOrder: 'desc',
    createdAtFrom: since,
  })
  const response = await fetch(`${base}/v1/api/monitors/${uuid}/events?${params}`, {
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
  })
  if (!response.ok) {
    throw new Error(`Calibration fetch failed: HTTP ${response.status}`)
  }
  const payload: unknown = await response.json()
  const data =
    typeof payload === 'object' && payload !== null && 'data' in payload && Array.isArray(payload.data)
      ? payload.data
      : []
  const eventsPer24h = data.length
  const hoursToTarget =
    eventsPer24h > 0 ? (harness.targetIncidentCount / eventsPer24h) * 24 : null
  const report = {
    calibratedAt: new Date().toISOString(),
    slug,
    monitorUuid: uuid,
    eventsLast24h: eventsPer24h,
    targetIncidentCount: harness.targetIncidentCount,
    collectionCeilingMs: harness.defaultRunDurationMs,
    estimatedHoursToTarget: hoursToTarget,
    fitsDefaultWindow:
      hoursToTarget !== null ? hoursToTarget * 60 * 60 * 1000 <= harness.defaultRunDurationMs : false,
    objective: definition.objective,
  }
  writeFileSync(eventCalibrationPath(slug), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  console.log(
    `[event calibrate] ${eventsPer24h} events/24h; est. ${hoursToTarget?.toFixed(1) ?? 'n/a'}h to ${harness.targetIncidentCount}`
  )
}
