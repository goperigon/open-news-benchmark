import { mkdirSync, writeFileSync } from 'node:fs'

import { EventDefinitionSchema } from '../../schema/event-definition.ts'
import { eventDefinitionPath, eventTypeDir } from '../../lib/event-paths.ts'

interface MonitorPayload {
  name?: string
  monitoringObjective?: string
  prompt?: string
  query?: Record<string, unknown>
  dataSchema?: {
    version: 'V1'
    allowExtra?: boolean
    schema: Record<string, unknown>
  }
}

async function fetchMonitor(uuid: string): Promise<MonitorPayload> {
  const base = process.env.API_BASE_URL ?? 'https://api.perigon.io'
  const key = process.env.PERIGON_API_KEY ?? ''
  if (!key) {
    throw new Error('PERIGON_API_KEY required for event init')
  }
  const response = await fetch(`${base}/v1/api/monitors/${uuid}`, {
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
  })
  if (!response.ok) {
    throw new Error(`Monitor fetch failed: HTTP ${response.status}`)
  }
  const payload: unknown = await response.json()
  if (typeof payload !== 'object' || payload === null) {
    throw new Error('Invalid monitor response')
  }
  const data =
    'data' in payload && typeof payload.data === 'object' && payload.data !== null
      ? (payload.data as MonitorPayload)
      : (payload as MonitorPayload)
  return data
}

export async function initFromMonitor(slug: string, monitorUuid: string): Promise<void> {
  const monitor = await fetchMonitor(monitorUuid)
  const displayName = monitor.name?.replace(/^Benchmark:\s*/i, '') ?? slug
  const draft = EventDefinitionSchema.parse({
    schemaVersion: 1,
    slug,
    displayName,
    eventNoun: { singular: 'event', plural: 'events' },
    objective: monitor.monitoringObjective ?? displayName,
    include: ['TODO: fill include rules from monitor prompt'],
    exclude: ['TODO: fill exclude rules from monitor prompt'],
    monitor: {
      classificationType: 'EVENT',
      monitoringObjective: monitor.monitoringObjective ?? displayName,
      prompt: monitor.prompt ?? '',
      query: monitor.query ?? {},
      dataSchema: monitor.dataSchema ?? { version: 'V1', allowExtra: false, schema: {} },
    },
    fields: {
      shortDescription: { role: 'summary', required: true },
    },
    headlineKeywords: [],
    baselineQuery: 'TODO',
    panel: { seedDomains: [], languages: ['en'], countries: ['US'] },
  })
  mkdirSync(eventTypeDir(slug), { recursive: true })
  writeFileSync(eventDefinitionPath(slug), `${JSON.stringify(draft, null, 2)}\n`, 'utf8')
}
