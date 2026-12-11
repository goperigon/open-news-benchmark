import type { EventDefinition } from '../schema/event-definition.ts'
import { NormalizedEventSchema, type NormalizedEvent } from '../schema/event-bench.ts'
import { normalizeKeyValues } from './keys.ts'

export interface MonitorArticleRef {
  url?: string
  publishedAt?: string
}

function httpUrl(value: unknown): string | null {
  return typeof value === 'string' && value.startsWith('http') ? value : null
}

function citationUrlsFromEvent(
  data: Record<string, unknown>,
  articles: readonly MonitorArticleRef[]
): string[] {
  const urls: string[] = []
  const direct = httpUrl(data.url)
  if (direct) {
    urls.push(direct)
  }
  for (const article of articles) {
    const url = httpUrl(article.url)
    if (url) {
      urls.push(url)
    }
  }
  if (Array.isArray(data.articles)) {
    for (const article of data.articles) {
      if (typeof article === 'object' && article !== null && 'url' in article) {
        const url = httpUrl(article.url)
        if (url) {
          urls.push(url)
        }
      }
    }
  }
  return [...new Set(urls)]
}

function earliestPublishedAt(articles: readonly MonitorArticleRef[]): string | undefined {
  let earliestMs = Number.POSITIVE_INFINITY
  let earliest: string | undefined
  for (const article of articles) {
    if (!article.publishedAt) {
      continue
    }
    const ms = Date.parse(article.publishedAt)
    if (Number.isNaN(ms) || ms >= earliestMs) {
      continue
    }
    earliestMs = ms
    earliest = new Date(ms).toISOString()
  }
  return earliest
}

function fieldFromMonitor(data: Record<string, unknown>, monitorField: string): unknown {
  return data[monitorField]
}

function buildKeysFromMonitor(definition: EventDefinition, data: Record<string, unknown>): Record<string, string[]> {
  const keys: Record<string, string[]> = {}
  for (const [name, field] of Object.entries(definition.fields)) {
    if (field.role !== 'key') {
      continue
    }
    const monitorField = field.monitorField ?? name
    const raw = fieldFromMonitor(data, monitorField)
    const normalized = normalizeKeyValues(definition, name, raw)
    if (normalized.length > 0) {
      keys[name] = normalized
    }
  }
  return keys
}

function hasRequiredKeys(definition: EventDefinition, keys: Record<string, string[]>): boolean {
  for (const [name, field] of Object.entries(definition.fields)) {
    if (field.role === 'key' && field.required !== false && (keys[name]?.length ?? 0) === 0) {
      return false
    }
  }
  return Object.keys(keys).length > 0
}

export function normalizeFromMonitorEvent(
  definition: EventDefinition,
  data: Record<string, unknown>,
  articles: readonly MonitorArticleRef[] = []
): NormalizedEvent[] {
  const keys = buildKeysFromMonitor(definition, data)
  if (!hasRequiredKeys(definition, keys)) {
    return []
  }
  const summaryField = Object.entries(definition.fields).find(([, f]) => f.role === 'summary')?.[0] ?? 'shortDescription'
  const dateField = Object.entries(definition.fields).find(([, f]) => f.role === 'eventDate')?.[0]
  const summaryRaw = fieldFromMonitor(data, summaryField)
  const citationUrls = citationUrlsFromEvent(data, articles)

  const attributes: Record<string, unknown> = {}
  for (const [name, field] of Object.entries(definition.fields)) {
    if (field.role === 'attribute' || field.role === 'key') {
      const monitorField = field.monitorField ?? name
      const participantField = field.participantField ?? name
      if (fieldFromMonitor(data, monitorField) !== undefined) {
        attributes[participantField] = fieldFromMonitor(data, monitorField)
      }
    }
  }

  const incident: NormalizedEvent = {
    shortDescription:
      typeof summaryRaw === 'string'
        ? summaryRaw
        : typeof data.summary === 'string'
          ? data.summary
          : Object.values(keys).flat().join(', '),
    keys,
    attributes,
    citationUrls,
    eventDate:
      dateField && typeof fieldFromMonitor(data, dateField) === 'string'
        ? String(fieldFromMonitor(data, dateField))
        : undefined,
    articlePublishedAt: earliestPublishedAt(articles),
  }
  return [incident]
}

export function buildKeysFromParticipantPayload(
  definition: EventDefinition,
  item: Record<string, unknown>
): Record<string, string[]> {
  const keys: Record<string, string[]> = {}
  for (const [name, field] of Object.entries(definition.fields)) {
    if (field.role !== 'key') {
      continue
    }
    const participantField = field.participantField ?? name
    const raw = item[participantField] ?? item[name]
    const normalized = normalizeKeyValues(definition, name, raw)
    if (normalized.length > 0) {
      keys[name] = normalized
    }
  }
  return keys
}

export function normalizeFromLlmPayload(definition: EventDefinition, raw: unknown): NormalizedEvent[] {
  if (typeof raw !== 'object' || raw === null || !('incidents' in raw)) {
    return []
  }
  const incidents = raw.incidents
  if (!Array.isArray(incidents)) {
    return []
  }
  const out: NormalizedEvent[] = []
  for (const item of incidents) {
    if (typeof item !== 'object' || item === null) {
      continue
    }
    const record = item as Record<string, unknown>
    const keys = buildKeysFromParticipantPayload(definition, record)
    const summaryField = Object.entries(definition.fields).find(([, f]) => f.role === 'summary')?.[0] ?? 'shortDescription'
    const participantSummary = definition.fields[summaryField]?.participantField ?? summaryField
    const citationRaw = record.citationUrls ?? record.citation_urls ?? record.citations
    const citationUrls = Array.isArray(citationRaw)
      ? citationRaw.filter((u): u is string => typeof u === 'string' && u.startsWith('http'))
      : []
    if (citationUrls.length === 0) {
      continue
    }
    const attributes: Record<string, unknown> = {}
    for (const [name, field] of Object.entries(definition.fields)) {
      if (field.role === 'attribute') {
        const participantField = field.participantField ?? name
        if (record[participantField] !== undefined) {
          attributes[participantField] = record[participantField]
        }
      }
    }
    const incident: NormalizedEvent = {
      shortDescription:
        typeof record[participantSummary] === 'string'
          ? record[participantSummary]
          : typeof record.shortDescription === 'string'
            ? record.shortDescription
            : '',
      keys,
      attributes,
      citationUrls,
      eventDate:
        typeof record.discoveryDate === 'string'
          ? record.discoveryDate
          : typeof record.announcedDate === 'string'
            ? record.announcedDate
            : undefined,
      structured: true,
    }
    const parsed = NormalizedEventSchema.safeParse(incident)
    if (parsed.success && incident.shortDescription.length > 0) {
      out.push(parsed.data)
    }
  }
  return out
}

export function orgKeysForIncident(definition: EventDefinition, incident: NormalizedEvent): string[] {
  const keys: Record<string, string[]> = {}
  for (const [name, values] of Object.entries(incident.keys)) {
    keys[name] = values
  }
  return Object.values(keys).flat()
}
