import { readFileSync } from 'node:fs'

import { getEventBenchContext, tryEventBenchContext } from '../event-bench/context.ts'
import { normalizeFromMonitorEvent } from '../event-bench/claim-normalize.ts'
import type { MonitorArticleRef } from '../event-bench/claim-normalize.ts'
import { monitorEventTypeAllowed } from '../event-bench/monitor-event-types.ts'
import type { EventDefinition } from '../schema/event-definition.ts'
import { resolveMonitorPath } from '../lib/event-paths.ts'
import { envPresent } from '../providers/types.ts'
import type { DiscoveryAdapter, DiscoveryPollResult } from './types.ts'

function monitorUuid(slug: string): string {
  const fromFile = JSON.parse(readFileSync(resolveMonitorPath(slug), 'utf8')) as { uuid?: string }
  const fileUuid = fromFile.uuid?.trim() ?? ''
  if (fileUuid) {
    return fileUuid
  }
  const fromEnv = process.env.PERIGON_MONITOR_ID?.trim()
  return fromEnv ?? ''
}

export function createPerigonMonitorDiscoveryAdapter(): DiscoveryAdapter {
  return {
    id: 'perigon_monitor',
    displayName: 'Perigon Monitor (benchmark config)',
    requiredEnv: ['PERIGON_API_KEY'],
    isConfigured() {
      const slug = tryEventBenchContext()?.slug ?? 'cyber-breach'
      return envPresent(['PERIGON_API_KEY']) && monitorUuid(slug).length > 0
    },
    async poll(sinceIso: string): Promise<DiscoveryPollResult> {
      const ctx = getEventBenchContext()
      const uuid = monitorUuid(ctx.slug)
      if (!uuid) {
        return { status: 'skipped_error', incidents: [], responseMs: 0, raw: null, error: 'no monitor uuid' }
      }
      const base = process.env.API_BASE_URL ?? 'https://api.perigon.io'
      const key = process.env.PERIGON_API_KEY ?? ''
      const params = new URLSearchParams({
        page: '0',
        size: '25',
        sortBy: 'createdAt',
        sortOrder: 'desc',
        createdAtFrom: sinceIso,
      })
      const started = performance.now()
      try {
        const response = await fetch(`${base}/v1/api/monitors/${uuid}/events?${params}`, {
          headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        })
        const responseMs = performance.now() - started
        if (!response.ok) {
          const text = await response.text()
          return {
            status: 'skipped_error',
            incidents: [],
            responseMs,
            raw: text.slice(0, 500),
            error: `HTTP ${response.status}`,
          }
        }
        const payload: unknown = await response.json()
        const { incidents, skippedWrongEventType } = parseMonitorEventsFromPayload(ctx.definition, payload)
        if (skippedWrongEventType > 0) {
          console.log(
            `[perigon_monitor] skipped ${skippedWrongEventType} events with eventType outside definition (${ctx.slug})`
          )
        }
        return { status: 'ok', incidents, responseMs, raw: payload }
      } catch (error) {
        return {
          status: 'skipped_error',
          incidents: [],
          responseMs: performance.now() - started,
          raw: null,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    },
  }
}

export function parseMonitorEventsFromPayload(
  definition: EventDefinition,
  payload: unknown
): { incidents: ReturnType<typeof normalizeFromMonitorEvent>; skippedWrongEventType: number } {
  const data =
    typeof payload === 'object' && payload !== null && 'data' in payload && Array.isArray(payload.data)
      ? payload.data
      : []
  const out: ReturnType<typeof normalizeFromMonitorEvent> = []
  let skippedWrongEventType = 0
  for (const event of data) {
    if (typeof event !== 'object' || event === null) {
      continue
    }
    const record = event as Record<string, unknown>
    if (!monitorEventTypeAllowed(definition, record)) {
      skippedWrongEventType += 1
      continue
    }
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
    out.push(...normalizeFromMonitorEvent(definition, dataField, articlesFromEvent(record)))
  }
  return { incidents: out, skippedWrongEventType }
}

export function articlesFromEvent(event: object): MonitorArticleRef[] {
  if (!('articles' in event)) {
    return []
  }
  const raw = event.articles
  const values = Array.isArray(raw) ? raw : typeof raw === 'object' && raw !== null ? Object.values(raw) : []
  const articles: MonitorArticleRef[] = []
  for (const value of values) {
    if (typeof value !== 'object' || value === null) {
      continue
    }
    const url = 'url' in value && typeof value.url === 'string' ? value.url : undefined
    const publishedAt =
      'pubDate' in value && typeof value.pubDate === 'string'
        ? value.pubDate
        : 'publishedAt' in value && typeof value.publishedAt === 'string'
          ? value.publishedAt
          : undefined
    if (url || publishedAt) {
      articles.push({ url, publishedAt })
    }
  }
  return articles
}
