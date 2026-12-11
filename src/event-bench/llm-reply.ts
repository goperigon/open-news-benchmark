import type { EventDefinition } from '../schema/event-definition.ts'
import type { NormalizedEvent } from '../schema/event-bench.ts'
import { normalizeFromLlmPayload } from './claim-normalize.ts'
import { getEventBenchContext, tryEventBenchContext } from './context.ts'

const HTTP_URL = /https?:\/\/[^\s<>"'`)\]]+/gi
const MAX_URLS = 200
const MAX_REPLY_CHARS = 100_000

function cleanUrl(raw: string): string {
  let url = raw.trim()
  while (url.length > 0 && /[),.;:]$/.test(url)) {
    url = url.slice(0, -1)
  }
  if (url.endsWith(')') && !url.includes('(')) {
    url = url.slice(0, -1)
  }
  return url
}

export function httpUrlsInText(text: string): string[] {
  const found = text.match(HTTP_URL) ?? []
  const urls: string[] = []
  for (const raw of found) {
    const url = cleanUrl(raw)
    if (url.startsWith('http://') || url.startsWith('https://')) {
      urls.push(url)
    }
  }
  return urls
}

function collectHttpUrls(value: unknown, out: Set<string>, depth: number): void {
  if (depth > 12 || out.size >= MAX_URLS) {
    return
  }
  if (typeof value === 'string') {
    for (const url of httpUrlsInText(value)) {
      if (out.size >= MAX_URLS) {
        return
      }
      out.add(url)
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectHttpUrls(item, out, depth + 1)
    }
    return
  }
  if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) {
      collectHttpUrls(item, out, depth + 1)
    }
  }
}

export function citationUrlsFromRaw(raw: unknown): string[] {
  const urls = new Set<string>()
  collectHttpUrls(raw, urls, 0)
  return [...urls]
}

function parseJsonCandidates(text: string): unknown[] {
  const values: unknown[] = []
  const seen = new Set<string>()
  const push = (raw: string) => {
    const trimmed = raw.trim()
    if (trimmed.length === 0 || seen.has(trimmed)) {
      return
    }
    seen.add(trimmed)
    try {
      values.push(JSON.parse(trimmed) as unknown)
    } catch {
      // expected for prose fragments
    }
  }
  for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const block = match[1]
    if (block) {
      push(block)
    }
  }
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) {
    push(text.slice(start, end + 1))
  }
  return values
}

export function hasExplicitEmptyIncidentsJson(text: string): boolean {
  for (const value of parseJsonCandidates(text)) {
    if (
      typeof value === 'object' &&
      value !== null &&
      'incidents' in value &&
      Array.isArray((value as { incidents: unknown }).incidents) &&
      (value as { incidents: unknown[] }).incidents.length === 0
    ) {
      return true
    }
  }
  return false
}

function structuredEvents(definition: EventDefinition, text: string): NormalizedEvent[] {
  for (const value of parseJsonCandidates(text)) {
    const incidents = normalizeFromLlmPayload(definition, value).map((incident) => ({
      ...incident,
      structured: true,
    }))
    if (incidents.length > 0) {
      return incidents
    }
  }
  return []
}

export function eventsFromLlmReply(
  text: string,
  definition: EventDefinition,
  extraUrls: readonly string[] = []
): NormalizedEvent[] {
  const trimmed = text.trim().slice(0, MAX_REPLY_CHARS)
  const structured = structuredEvents(definition, trimmed)
  if (structured.length === 0 && hasExplicitEmptyIncidentsJson(trimmed)) {
    return []
  }
  const urls = new Set<string>()
  for (const url of extraUrls) {
    if (urls.size >= MAX_URLS) {
      break
    }
    if (url.startsWith('http://') || url.startsWith('https://')) {
      urls.add(url)
    }
  }
  for (const url of httpUrlsInText(trimmed)) {
    if (urls.size >= MAX_URLS) {
      break
    }
    urls.add(url)
  }
  for (const incident of structured) {
    for (const url of incident.citationUrls) {
      if (urls.size >= MAX_URLS) {
        break
      }
      urls.add(url)
    }
  }
  if (trimmed.length === 0 && structured.length === 0 && urls.size === 0) {
    return []
  }
  const reply: NormalizedEvent = {
    shortDescription: trimmed.length > 0 ? trimmed : 'Provider reply contained citation URLs and no text.',
    keys: {},
    attributes: {},
    citationUrls: [...urls],
    structured: false,
  }
  return [...structured, reply]
}

export function incidentsFromLlmReply(text: string, extraUrls: readonly string[] = []): NormalizedEvent[] {
  const ctx = tryEventBenchContext()
  if (!ctx) {
    throw new Error('Event bench context required for incidentsFromLlmReply')
  }
  return eventsFromLlmReply(text, ctx.definition, extraUrls)
}
