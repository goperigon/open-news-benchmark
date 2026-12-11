/**
 * Precision slice for a finished cyber run, kept outside the harness so runs are unaffected.
 *
 *   bun run src/cyber/precision-slice.ts sample --run-id <id> [--db <path>] [--per-stratum 20]
 *   bun run src/cyber/precision-slice.ts grade  --run-id <id> [--concurrency 4] [--limit N]
 *   bun run src/cyber/precision-slice.ts report --run-id <id>
 *
 * Verdict rubric matches `bench cyber adjudicate`: supported | unsupported | false.
 * Outputs go to results/precision/<run-id>/ (gitignored).
 */
import type { Database } from 'bun:sqlite'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { normalizeFromLlmPayload } from './claim-normalize.ts'
import { flatOrgKeysForMatching, keysMatch, parseStoredKeysJson } from './keys.ts'
import { orgKeysFromNames, orgKeysMatch } from './org-normalize.ts'
import { normalizeUrl } from '../matching/normalize-url.ts'
import { resultsDir } from '../lib/paths.ts'
import type { EventDefinition } from '../schema/event-definition.ts'
import type { NormalizedEvent } from '../schema/event-bench.ts'
import { loadEventDefinition } from '../lib/load-event-definition.ts'
import { parseStoredClaim, displayNamesFromIncidentRow } from './parse-claim.ts'
import { wilsonInterval } from './precision-math.ts'
import { buildPooledRecall } from './precision-pool.ts'
import { openDatabase } from '../store/db.ts'

const EXCLUDED_PARTICIPANTS = new Set(['google_news_rss'])
const SAMPLE_SEED = 20261109
const SOURCE_MAX_CHARS = 8000
const SOURCE_FETCH_TIMEOUT_MS = 15_000

type Verdict = 'supported' | 'unsupported' | 'false'
type GraderVerdict = Verdict | 'unverifiable'
type Stratum = 'matched' | 'unmatched'

interface GradingUnit {
  unitId: string
  claimId: number
  participantId: string
  polledAt: string
  stratum: Stratum
  matchedIncidentId: number | null
  reparsedFromTruncatedReply: boolean
  repeatCount: number
  shortDescription: string
  organizations: string[]
  extraLabel: string | null
  citationUrls: string[]
}

interface StratumPopulation {
  participantId: string
  matched: number
  unmatched: number
}

interface SampleFile {
  runId: string
  eventTypeSlug?: string
  createdAt: string
  seed: number
  perStratum: number
  populations: StratumPopulation[]
  units: GradingUnit[]
}

function requireSlug(args: string[]): string {
  const slug = argValue(args, 'type')
  if (!slug) {
    throw new Error('requires --type <event-slug>')
  }
  return slug
}

function definitionForSample(sample: SampleFile, args: string[]): EventDefinition {
  const slug = sample.eventTypeSlug ?? argValue(args, 'type') ?? 'cyber-breach'
  return loadEventDefinition(slug)
}

function graderSystem(definition: EventDefinition): string {
  return `You fact-check claims for a ${definition.displayName} benchmark. Grade one claim against the source text provided. Use only the source text, not your own knowledge. Reply with a single JSON object and nothing else.`
}

function graderPrompt(
  definition: EventDefinition,
  unit: GradingUnit,
  sources: Array<{ url: string; ok: boolean; text: string }>
): string {
  const include = definition.include.map((line) => `- ${line}`).join('\n')
  const exclude = definition.exclude.map((line) => `- ${line}`).join('\n')
  const sourceBlocks = sources
    .map((s, i) => (s.ok ? `SOURCE ${i + 1} (${s.url}):\n${s.text}` : `SOURCE ${i + 1} (${s.url}): could not be retrieved.`))
    .join('\n\n')
  return `Event definition (${definition.displayName}):
Objective: ${definition.objective}
Include:
${include}
Exclude:
${exclude}

The claim below was reported as a newly reported ${definition.eventNoun.singular} at ${unit.polledAt}.

CLAIM
Key entities: ${unit.organizations.join('; ') || '(none named)'}
Detail: ${unit.extraLabel ?? '(not given)'}
Description: ${unit.shortDescription}

${sourceBlocks}

Verdicts:
- "supported": a source establishes this ${definition.eventNoun.singular} per the definition above, and the claim's core facts are consistent with it.
- "unsupported": the sources do not establish the claim. Use reason "not_in_source", "off_definition", or "stale" (first reported more than 7 days before claim time with no new development).
- "false": a source contradicts the claim. Use reason "wrong_facts".
- "unverifiable": no source could be retrieved or the retrieved text is unusable. Use reason "source_unavailable".

Return: {"verdict": "...", "reason": "...", "confidence": "high|medium|low", "note": "at most 25 words"}`
}

interface GraderResult {
  verdict: GraderVerdict
  reason: string
  confidence: string
  note: string
}

interface GradeRecord {
  unitId: string
  sources: Array<{ url: string; ok: boolean; status: string; chars: number }>
  openai: GraderResult | { error: string }
  anthropic: GraderResult | { error: string }
  consensus: Verdict | null
  unresolvedReason?: string | null
}

function argValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : undefined
}

function outDir(runId: string): string {
  const dir = join(resultsDir(), 'precision', runId)
  mkdirSync(dir, { recursive: true })
  return dir
}

function mulberry32(seed: number): () => number {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1))
    const a = out[i]
    const b = out[j]
    if (a !== undefined && b !== undefined) {
      out[i] = b
      out[j] = a
    }
  }
  return out
}

/** Complete `{…}` objects inside an `"incidents": [` array, skipping a truncated tail. */
function completeIncidentObjects(text: string): unknown[] {
  const anchor = text.indexOf('"incidents"')
  if (anchor < 0) {
    return []
  }
  const arrayStart = text.indexOf('[', anchor)
  if (arrayStart < 0) {
    return []
  }
  const objects: unknown[] = []
  let depth = 0
  let inString = false
  let escaped = false
  let objectStart = -1
  for (let i = arrayStart + 1; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === '{') {
      if (depth === 0) {
        objectStart = i
      }
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0 && objectStart >= 0) {
        try {
          objects.push(JSON.parse(text.slice(objectStart, i + 1)) as unknown)
        } catch {
          // Malformed object; keep scanning for the next complete one.
        }
        objectStart = -1
      }
    } else if (ch === ']' && depth === 0) {
      break
    }
  }
  return objects
}

interface IncidentIndexRow {
  id: number
  orgKeys: string[]
  keysJson: Record<string, string[]>
  urls: Set<string>
}

function loadIncidentIndex(db: Database, runId: string, definition: EventDefinition): IncidentIndexRow[] {
  const rows = db
    .prepare(
      'SELECT id, org_key, primary_url, citation_urls_json, org_names_json, keys_json FROM cyber_incidents WHERE run_id = ? AND pooled = 0'
    )
    .all(runId) as Array<{
    id: number
    org_key: string
    primary_url: string
    citation_urls_json: string
    org_names_json: string
    keys_json: string
  }>
  return rows.map((row) => {
    const keysJson = parseStoredKeysJson(row.keys_json)
    const names = displayNamesFromIncidentRow(definition, row.org_names_json, row.keys_json)
    const keys = flatOrgKeysForMatching(definition, keysJson)
    const orgKeys = keys.length > 0 ? keys : orgKeysFromNames(names)
    const urls = new Set<string>()
    for (const raw of [row.primary_url, ...(JSON.parse(row.citation_urls_json) as string[])]) {
      const url = normalizeUrl(raw)
      if (url) {
        urls.add(url)
      }
    }
    return { id: row.id, orgKeys: orgKeys.length > 0 ? orgKeys : [row.org_key], keysJson, urls }
  })
}

function matchIncident(
  definition: EventDefinition,
  incident: NormalizedEvent,
  index: readonly IncidentIndexRow[]
): number | null {
  const urls = incident.citationUrls.map((url) => normalizeUrl(url)).filter((url): url is string => url !== null)
  for (const entry of index) {
    if (urls.some((url) => entry.urls.has(url))) {
      return entry.id
    }
  }
  if (Object.keys(incident.keys).length === 0) {
    return null
  }
  for (const entry of index) {
    if (keysMatch(definition, incident.keys, entry.keysJson)) {
      return entry.id
    }
  }
  const orgKeys = flatOrgKeysForMatching(definition, incident.keys)
  if (orgKeys.length === 0) {
    return null
  }
  for (const entry of index) {
    if (orgKeysMatch(orgKeys, entry.orgKeys)) {
      return entry.id
    }
  }
  return null
}

function dedupeKey(
  definition: EventDefinition,
  incident: NormalizedEvent,
  matchedIncidentId: number | null
): string | null {
  if (matchedIncidentId !== null) {
    return `incident:${matchedIncidentId}`
  }
  const orgKey = flatOrgKeysForMatching(definition, incident.keys)[0]
  if (orgKey) {
    return `org:${orgKey}`
  }
  const url = incident.citationUrls.map((raw) => normalizeUrl(raw)).find((value) => value !== null)
  return url ? `url:${url}` : null
}

function orgLabels(definition: EventDefinition, incident: NormalizedEvent): string[] {
  const orgField = Object.entries(definition.fields).find(([, f]) => f.role === 'key' && f.kind === 'org')?.[0]
  if (orgField && incident.keys[orgField]?.length) {
    return incident.keys[orgField]!
  }
  const fromAttrs = Object.entries(incident.attributes)
    .filter(([name]) => definition.fields[name]?.kind === 'org')
  const names: string[] = []
  for (const [, value] of fromAttrs) {
    if (typeof value === 'string') {
      names.push(value)
    }
    if (Array.isArray(value)) {
      names.push(...value.filter((v): v is string => typeof v === 'string'))
    }
  }
  return names
}

function extraLabel(definition: EventDefinition, incident: NormalizedEvent): string | null {
  const labelField = Object.entries(definition.fields).find(([, f]) => f.role === 'key' && f.kind === 'label')?.[0]
  if (labelField) {
    const values = incident.keys[labelField]
    return values?.[0] ?? null
  }
  const attack = incident.attributes.attackType
  return typeof attack === 'string' ? attack : null
}

function buildUnits(db: Database, runId: string, definition: EventDefinition): GradingUnit[] {
  const index = loadIncidentIndex(db, runId, definition)
  const rows = db
    .prepare('SELECT id, participant_id, polled_at, normalized_json FROM cyber_claims WHERE run_id = ? ORDER BY polled_at, id')
    .all(runId) as Array<{ id: number; participant_id: string; polled_at: string; normalized_json: string }>

  const pollsWithStructured = new Set<string>()
  for (const row of rows) {
    const parsed = parseStoredClaim(row.normalized_json, definition)
    if (parsed && parsed.structured !== false) {
      pollsWithStructured.add(`${row.participant_id}|${row.polled_at}`)
    }
  }

  const byKey = new Map<string, GradingUnit>()
  for (const row of rows) {
    if (EXCLUDED_PARTICIPANTS.has(row.participant_id)) {
      continue
    }
    const claim = parseStoredClaim(row.normalized_json, definition)
    if (!claim) {
      continue
    }
    let incidents: Array<{ incident: NormalizedEvent; subIndex: number | null; reparsed: boolean }> = []
    if (claim.structured === false) {
      if (pollsWithStructured.has(`${row.participant_id}|${row.polled_at}`)) {
        continue
      }
      incidents = normalizeFromLlmPayload(definition, {
        incidents: completeIncidentObjects(claim.shortDescription),
      }).map((incident, i) => ({ incident, subIndex: i + 1, reparsed: true }))
    } else {
      incidents = [{ incident: claim, subIndex: null, reparsed: false }]
    }
    for (const { incident, subIndex, reparsed } of incidents) {
      const matchedIncidentId = matchIncident(definition, incident, index)
      const key = dedupeKey(definition, incident, matchedIncidentId)
      if (key === null) {
        continue
      }
      const fullKey = `${row.participant_id}|${key}`
      const existing = byKey.get(fullKey)
      if (existing) {
        existing.repeatCount += 1
        continue
      }
      byKey.set(fullKey, {
        unitId: subIndex === null ? String(row.id) : `${row.id}.${subIndex}`,
        claimId: row.id,
        participantId: row.participant_id,
        polledAt: row.polled_at,
        stratum: matchedIncidentId === null ? 'unmatched' : 'matched',
        matchedIncidentId,
        reparsedFromTruncatedReply: reparsed,
        repeatCount: 1,
        shortDescription: incident.shortDescription,
        organizations: orgLabels(definition, incident),
        extraLabel: extraLabel(definition, incident),
        citationUrls: incident.citationUrls.slice(0, 3),
      })
    }
  }
  return [...byKey.values()]
}

function commandSample(args: string[]): void {
  const runId = argValue(args, 'run-id')
  if (!runId) {
    throw new Error('sample requires --run-id')
  }
  const slug = requireSlug(args)
  const definition = loadEventDefinition(slug)
  const dbPath = argValue(args, 'db') ?? 'data/benchmark.db'
  const perStratum = Number(argValue(args, 'per-stratum') ?? '20')
  const db = openDatabase(dbPath)
  const units = buildUnits(db, runId, definition)
  db.close()

  const random = mulberry32(SAMPLE_SEED)
  const participants = [...new Set(units.map((u) => u.participantId))].sort()
  const populations: StratumPopulation[] = []
  const sampled: GradingUnit[] = []
  for (const participantId of participants) {
    const mine = units.filter((u) => u.participantId === participantId)
    const matched = shuffled(mine.filter((u) => u.stratum === 'matched'), random)
    const unmatched = shuffled(mine.filter((u) => u.stratum === 'unmatched'), random)
    populations.push({ participantId, matched: matched.length, unmatched: unmatched.length })
    const target = perStratum * 2
    let takeMatched = Math.min(perStratum, matched.length)
    let takeUnmatched = Math.min(perStratum, unmatched.length)
    takeMatched = Math.min(matched.length, takeMatched + (target - takeMatched - takeUnmatched))
    takeUnmatched = Math.min(unmatched.length, target - takeMatched)
    sampled.push(...matched.slice(0, takeMatched), ...unmatched.slice(0, takeUnmatched))
  }

  const dir = outDir(runId)
  writeFileSync(join(dir, 'units.json'), `${JSON.stringify(units, null, 2)}\n`)
  const sample: SampleFile = {
    runId,
    eventTypeSlug: slug,
    createdAt: new Date().toISOString(),
    seed: SAMPLE_SEED,
    perStratum,
    populations,
    units: sampled,
  }
  writeFileSync(join(dir, 'sample.json'), `${JSON.stringify(sample, null, 2)}\n`)

  console.log(`[precision] ${units.length} unique claims · ${sampled.length} sampled → ${dir}`)
  for (const pop of populations) {
    const n = sampled.filter((u) => u.participantId === pop.participantId)
    const reparsed = units.filter((u) => u.participantId === pop.participantId && u.reparsedFromTruncatedReply).length
    console.log(
      `  ${pop.participantId.padEnd(22)} unique=${String(pop.matched + pop.unmatched).padStart(4)} matched=${String(pop.matched).padStart(3)} unmatched=${String(pop.unmatched).padStart(4)} sampled=${n.length} reparsed=${reparsed}`
    )
  }
}

function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

const SEC_EDGAR_USER_AGENT = 'PerigonOpenNewsBenchmark/1.0 (engineering@perigon.io)'
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

function isSecGovUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === 'sec.gov' || host.endsWith('.sec.gov')
  } catch {
    return false
  }
}

async function fetchSource(
  url: string,
  organizations: string[]
): Promise<{ url: string; ok: boolean; status: string; text: string }> {
  let direct = await fetchSourceDirect(url)
  if (!direct.ok && direct.status === 'HTTP 403' && !isSecGovUrl(url) && isSecGovUrl(direct.finalUrl)) {
    direct = await fetchSourceDirect(direct.finalUrl)
  }
  if (direct.ok) {
    return { ...direct, text: excerptForOrganizations(direct.text, organizations) }
  }
  const lookupUrl = direct.finalUrl || url
  const indexed = await fetchSourceFromPerigon(lookupUrl)
  if (indexed?.ok) {
    return { ...indexed, text: excerptForOrganizations(indexed.text, organizations) }
  }
  return indexed ?? { url: lookupUrl, ok: direct.ok, status: direct.status, text: direct.text }
}

/** Long listing pages bury the claimed org past the cap; keep the page head plus windows around org mentions. */
function excerptForOrganizations(text: string, organizations: string[]): string {
  if (text.length <= SOURCE_MAX_CHARS) {
    return text
  }
  const lower = text.toLowerCase()
  const hits: number[] = []
  for (const org of organizations) {
    const needle = org.trim().toLowerCase()
    if (needle.length < 3) {
      continue
    }
    let index = lower.indexOf(needle)
    while (index >= 0 && hits.length < 3) {
      hits.push(index)
      index = lower.indexOf(needle, index + needle.length + 1500)
    }
  }
  if (hits.length === 0) {
    return text.slice(0, SOURCE_MAX_CHARS)
  }
  const windows = hits
    .sort((a, b) => a - b)
    .map((hit) => `… ${text.slice(Math.max(0, hit - 1200), hit + 1200)} …`)
  return [text.slice(0, 2000), ...windows].join('\n').slice(0, SOURCE_MAX_CHARS)
}

/** Fallback for sites that block plain fetches; only accepts an exact normalized-URL match. */
async function fetchSourceFromPerigon(
  url: string
): Promise<{ url: string; ok: boolean; status: string; text: string } | null> {
  const apiKey = process.env.PERIGON_API_KEY
  if (!apiKey) {
    return null
  }
  try {
    const query = new URL(`${process.env.API_BASE_URL || 'https://api.perigon.io'}/v1/articles/all`)
    query.searchParams.set('url', `"${url.replace(/"/g, '\\"')}"`)
    query.searchParams.set('size', '5')
    const response = await fetch(query, {
      headers: { 'x-api-key': apiKey },
      signal: AbortSignal.timeout(SOURCE_FETCH_TIMEOUT_MS),
    })
    if (!response.ok) {
      return null
    }
    const raw = (await response.json()) as {
      articles?: Array<{ url?: string; title?: string; pubDate?: string; description?: string; content?: string }>
    }
    const target = normalizeUrl(url)
    const article = (raw.articles ?? []).find((a) => typeof a.url === 'string' && normalizeUrl(a.url) === target)
    if (!article) {
      return null
    }
    const text = [article.title, article.pubDate ? `Published: ${article.pubDate}` : '', article.content || article.description]
      .filter(Boolean)
      .join('\n')
    return { url, ok: text.length >= 300, status: text.length >= 300 ? 'ok_perigon_index' : 'too_short', text }
  } catch {
    return null
  }
}

async function fetchSourceDirect(
  url: string
): Promise<{ url: string; finalUrl: string; ok: boolean; status: string; text: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SOURCE_FETCH_TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': isSecGovUrl(url) ? SEC_EDGAR_USER_AGENT : BROWSER_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml',
      },
    })
    const finalUrl = response.url || url
    if (!response.ok) {
      return { url, finalUrl, ok: false, status: `HTTP ${response.status}`, text: '' }
    }
    const text = htmlToText(await response.text())
    return { url, finalUrl, ok: text.length >= 300, status: text.length >= 300 ? 'ok' : 'too_short', text }
  } catch (error) {
    return { url, finalUrl: url, ok: false, status: error instanceof Error ? error.name : 'error', text: '' }
  } finally {
    clearTimeout(timer)
  }
}

function parseGraderJson(text: string): GraderResult {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) {
    throw new Error(`grader returned no JSON: ${text.slice(0, 120)}`)
  }
  const raw = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>
  const verdict = raw.verdict
  if (verdict !== 'supported' && verdict !== 'unsupported' && verdict !== 'false' && verdict !== 'unverifiable') {
    throw new Error(`grader returned invalid verdict: ${String(verdict)}`)
  }
  return {
    verdict,
    reason: verdict === 'supported' ? 'supported' : typeof raw.reason === 'string' ? raw.reason : '',
    confidence: typeof raw.confidence === 'string' ? raw.confidence : '',
    note: typeof raw.note === 'string' ? raw.note : '',
  }
}

async function gradeWithOpenAi(system: string, prompt: string): Promise<GraderResult> {
  const model = process.env.OPENAI_CYBER_MODEL?.trim() || 'gpt-5.5-2026-04-23'
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY ?? ''}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      reasoning: { effort: 'low' },
      input: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
    }),
  })
  const raw = (await response.json()) as { output_text?: string; output?: unknown[]; error?: unknown }
  if (!response.ok) {
    throw new Error(`OpenAI HTTP ${response.status}: ${JSON.stringify(raw.error ?? '').slice(0, 200)}`)
  }
  if (typeof raw.output_text === 'string') {
    return parseGraderJson(raw.output_text)
  }
  for (const item of raw.output ?? []) {
    if (typeof item === 'object' && item !== null && 'content' in item && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (typeof part === 'object' && part !== null && 'text' in part && typeof part.text === 'string') {
          return parseGraderJson(part.text)
        }
      }
    }
  }
  throw new Error('OpenAI returned no text')
}

async function gradeWithAnthropic(system: string, prompt: string): Promise<GraderResult> {
  const model = process.env.ANTHROPIC_CYBER_MODEL?.trim() || 'claude-sonnet-5-5'
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': process.env.ANTHROPIC_API_KEY ?? '',
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      max_tokens: 2048,
      system,
      messages: [{ role: 'user', content: prompt }],
    }),
  })
  const raw = (await response.json()) as {
    content?: Array<{ type?: string; text?: string }>
    stop_reason?: string
    error?: unknown
  }
  if (!response.ok) {
    throw new Error(`Anthropic HTTP ${response.status}: ${JSON.stringify(raw.error ?? '').slice(0, 200)}`)
  }
  const text = (raw.content ?? [])
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
  if (!text.trim()) {
    throw new Error(`Anthropic returned no text (stop_reason=${raw.stop_reason ?? 'unknown'})`)
  }
  return parseGraderJson(text)
}

async function withRetry<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await fn()
  } catch {
    try {
      return await fn()
    } catch (error) {
      return { error: String(error) }
    }
  }
}

function isResult(value: GraderResult | { error: string }): value is GraderResult {
  return 'verdict' in value
}

function consensusFor(
  openai: GraderResult | { error: string },
  anthropic: GraderResult | { error: string }
): Pick<GradeRecord, 'consensus' | 'unresolvedReason'> {
  if (!isResult(openai) || !isResult(anthropic)) {
    return { consensus: null, unresolvedReason: 'grader_error' }
  }
  if (openai.verdict === 'unverifiable' || anthropic.verdict === 'unverifiable') {
    return { consensus: null, unresolvedReason: 'source_unavailable' }
  }
  if (openai.verdict !== anthropic.verdict) {
    return { consensus: null, unresolvedReason: 'graders_disagree' }
  }
  return { consensus: openai.verdict, unresolvedReason: null }
}

async function commandGrade(args: string[]): Promise<void> {
  const runId = argValue(args, 'run-id')
  if (!runId) {
    throw new Error('grade requires --run-id')
  }
  const concurrency = Number(argValue(args, 'concurrency') ?? '4')
  const dir = outDir(runId)
  const sample = JSON.parse(readFileSync(join(dir, 'sample.json'), 'utf8')) as SampleFile
  const definition = definitionForSample(sample, args)
  const system = graderSystem(definition)
  const gradesPath = join(dir, 'grades.jsonl')
  const done = new Set<string>()
  if (existsSync(gradesPath)) {
    for (const line of readFileSync(gradesPath, 'utf8').split('\n')) {
      if (line.trim()) {
        done.add((JSON.parse(line) as GradeRecord).unitId)
      }
    }
  }
  const limit = Number(argValue(args, 'limit') ?? String(sample.units.length))
  const pending = sample.units.filter((u) => !done.has(u.unitId)).slice(0, limit)
  console.log(`[precision] grading ${pending.length} units (${done.size} already graded)`)

  let cursor = 0
  let completed = 0
  async function worker(): Promise<void> {
    while (cursor < pending.length) {
      const unit = pending[cursor]
      cursor += 1
      if (!unit) {
        continue
      }
      const sources = await Promise.all(unit.citationUrls.slice(0, 2).map((url) => fetchSource(url, unit.organizations)))
      const prompt = graderPrompt(definition, unit, sources)
      const [openai, anthropic] = await Promise.all([
        withRetry(() => gradeWithOpenAi(system, prompt)),
        withRetry(() => gradeWithAnthropic(system, prompt)),
      ])
      const record: GradeRecord = {
        unitId: unit.unitId,
        sources: sources.map((s) => ({ url: s.url, ok: s.ok, status: s.status, chars: s.text.length })),
        openai,
        anthropic,
        ...consensusFor(openai, anthropic),
      }
      appendFileSync(gradesPath, `${JSON.stringify(record)}\n`)
      completed += 1
      if (completed % 20 === 0) {
        console.log(`[precision] ${completed}/${pending.length}`)
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()))
  console.log(`[precision] done → ${gradesPath}`)
}

function loadGrades(dir: string): Map<string, GradeRecord> {
  const grades = new Map<string, GradeRecord>()
  const path = join(dir, 'grades.jsonl')
  if (!existsSync(path)) {
    return grades
  }
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.trim()) {
      const record = JSON.parse(line) as GradeRecord
      grades.set(record.unitId, record)
    }
  }
  return grades
}

function commandReport(args: string[]): void {
  const runId = argValue(args, 'run-id')
  if (!runId) {
    throw new Error('report requires --run-id')
  }
  const dbPath = argValue(args, 'db') ?? 'data/benchmark.db'
  const dir = outDir(runId)
  const sample = JSON.parse(readFileSync(join(dir, 'sample.json'), 'utf8')) as SampleFile
  const definition = definitionForSample(sample, args)
  const grades = loadGrades(dir)
  const unitsPath = join(dir, 'units.json')
  let allUnits: GradingUnit[]
  if (existsSync(unitsPath)) {
    allUnits = JSON.parse(readFileSync(unitsPath, 'utf8')) as GradingUnit[]
  } else {
    const db = openDatabase(dbPath)
    allUnits = buildUnits(db, runId, definition)
    db.close()
  }

  const perParticipant = sample.populations.map((pop) => {
    const units = sample.units.filter((u) => u.participantId === pop.participantId)
    const strata = (['matched', 'unmatched'] as const).map((stratum) => {
      let graded = 0
      let bad = 0
      let unresolved = 0
      const reasons: Record<string, number> = {}
      for (const unit of units.filter((u) => u.stratum === stratum)) {
        const grade = grades.get(unit.unitId)
        const verdict = grade?.consensus ?? null
        if (verdict === null) {
          unresolved += 1
          continue
        }
        graded += 1
        if (verdict !== 'supported') {
          bad += 1
          const reason = !grade || !isResult(grade.openai) ? verdict : `${verdict}:${grade.openai.reason}`
          reasons[reason] = (reasons[reason] ?? 0) + 1
        }
      }
      const population = stratum === 'matched' ? pop.matched : pop.unmatched
      return { stratum, population, graded, bad, unresolved, badRate: graded > 0 ? bad / graded : null, reasons }
    })
    const totalPopulation = strata.reduce((sum, s) => sum + s.population, 0)
    const weighted =
      strata.every((s) => s.population === 0 || s.badRate !== null) && totalPopulation > 0
        ? strata.reduce((sum, s) => sum + s.population * (s.badRate ?? 0), 0) / totalPopulation
        : null
    const graded = strata.reduce((sum, s) => sum + s.graded, 0)
    const bad = strata.reduce((sum, s) => sum + s.bad, 0)
    const unmatched = strata.find((s) => s.stratum === 'unmatched')
    const estimatedRealUnmatched =
      unmatched && unmatched.badRate !== null ? Math.round(unmatched.population * (1 - unmatched.badRate)) : null
    return {
      participantId: pop.participantId,
      uniqueClaims: totalPopulation,
      gradedInSample: graded,
      unresolvedCount: strata.reduce((sum, s) => sum + s.unresolved, 0),
      badClaimsPer100Weighted: weighted === null ? null : Math.round(weighted * 1000) / 10,
      precisionRate: weighted === null ? null : Math.round((1 - weighted) * 1000) / 10,
      sampleWilson95: wilsonInterval(bad, graded).map((v) => Math.round(v * 1000) / 10),
      strata,
      estimatedRealEventsNotInMonitorSet: pop.participantId === 'perigon_monitor' ? null : estimatedRealUnmatched,
      estimatedRealBreachesNotInMonitorSet: pop.participantId === 'perigon_monitor' ? null : estimatedRealUnmatched,
    }
  })

  const verdicts = new Map<string, Verdict>()
  for (const unit of sample.units) {
    const grade = grades.get(unit.unitId)
    if (grade?.consensus) {
      verdicts.set(unit.unitId, grade.consensus)
    }
  }
  const stratumValidRate = new Map<string, number>()
  for (const row of perParticipant) {
    for (const s of row.strata) {
      if (s.badRate !== null) {
        stratumValidRate.set(`${row.participantId}|${s.stratum}`, Math.max(0, 1 - s.badRate))
      }
    }
  }
  const precisionRateByParticipant = new Map(perParticipant.map((row) => [row.participantId, row.precisionRate]))
  const estimatedRealUnmatchedByParticipant = new Map(
    perParticipant.map((row) => [row.participantId, row.estimatedRealEventsNotInMonitorSet])
  )
  const pooledRecall = buildPooledRecall(
    allUnits,
    verdicts,
    stratumValidRate,
    precisionRateByParticipant,
    estimatedRealUnmatchedByParticipant
  )

  const report = {
    runId,
    eventTypeSlug: sample.eventTypeSlug ?? argValue(args, 'type'),
    generatedAt: new Date().toISOString(),
    perParticipant,
    pooledRecall,
  }
  writeFileSync(join(dir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(`[precision] report → ${join(dir, 'report.json')}`)
  for (const row of perParticipant) {
    const [m, u] = row.strata
    console.log(
      `  ${row.participantId.padEnd(22)} bad/100=${String(row.badClaimsPer100Weighted ?? 'n/a').padStart(5)} ` +
        `matched ${m?.bad}/${m?.graded} · unmatched ${u?.bad}/${u?.graded} · unresolved=${row.unresolvedCount}`
    )
  }
}

async function commandRun(args: string[]): Promise<void> {
  const runId = argValue(args, 'run-id')
  if (!runId) {
    throw new Error('run requires --run-id')
  }
  const dir = outDir(runId)
  const resample = args.includes('--resample')
  if (resample || !existsSync(join(dir, 'sample.json'))) {
    commandSample(args)
  } else {
    console.log(`[precision] reusing existing ${join(dir, 'sample.json')} (pass --resample to regenerate)`)
  }
  await commandGrade(args)
  commandReport(args)
}

export async function runEventPrecisionCli(subcommand: string, args: string[]): Promise<void> {
  if (subcommand === 'run') {
    await commandRun(args)
    return
  }
  if (subcommand === 'sample') {
    commandSample(args)
    return
  }
  if (subcommand === 'grade') {
    await commandGrade(args)
    return
  }
  if (subcommand === 'report') {
    commandReport(args)
    return
  }
  throw new Error(`unknown precision subcommand: ${subcommand}`)
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2)
  try {
    await runEventPrecisionCli(command ?? '', rest)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    console.error('usage: precision-slice.ts run|sample|grade|report --type <slug> --run-id <id> [--db <path>]')
    process.exit(1)
  }
}
