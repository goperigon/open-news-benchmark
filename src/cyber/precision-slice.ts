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
import { Database } from 'bun:sqlite'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { normalizeFromLlmPayload } from './claim-normalize.ts'
import { orgKeysFromNames, orgKeysMatch } from './org-normalize.ts'
import { normalizeUrl } from '../matching/normalize-url.ts'
import { resultsDir } from '../lib/paths.ts'
import { NormalizedCyberIncidentSchema, type NormalizedCyberIncident } from '../schema/cyber-breach.ts'

const EXCLUDED_PARTICIPANTS = new Set(['google_news_rss'])
const SAMPLE_SEED = 20261109
const AUDIT_SHARE_OF_AGREED = 0.1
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
  attackType: string | null
  citationUrls: string[]
}

interface StratumPopulation {
  participantId: string
  matched: number
  unmatched: number
}

interface SampleFile {
  runId: string
  createdAt: string
  seed: number
  perStratum: number
  populations: StratumPopulation[]
  units: GradingUnit[]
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
  needsHuman: boolean
  humanReason: string | null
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

function csvCell(value: string): string {
  return `"${value.replaceAll('"', '""').replaceAll(/\r?\n/g, ' ')}"`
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

interface IncidentIndex {
  id: number
  orgKeys: string[]
  urls: Set<string>
}

function loadIncidentIndex(db: Database, runId: string): IncidentIndex[] {
  const rows = db
    .prepare('SELECT id, org_key, primary_url, citation_urls_json, org_names_json FROM cyber_incidents WHERE run_id = ?')
    .all(runId) as Array<{
    id: number
    org_key: string
    primary_url: string
    citation_urls_json: string
    org_names_json: string
  }>
  return rows.map((row) => {
    const names = JSON.parse(row.org_names_json) as string[]
    const keys = orgKeysFromNames(names)
    const urls = new Set<string>()
    for (const raw of [row.primary_url, ...(JSON.parse(row.citation_urls_json) as string[])]) {
      const url = normalizeUrl(raw)
      if (url) {
        urls.add(url)
      }
    }
    return { id: row.id, orgKeys: keys.length > 0 ? keys : [row.org_key], urls }
  })
}

function matchIncident(incident: NormalizedCyberIncident, index: readonly IncidentIndex[]): number | null {
  const urls = incident.citationUrls.map((url) => normalizeUrl(url)).filter((url): url is string => url !== null)
  for (const entry of index) {
    if (urls.some((url) => entry.urls.has(url))) {
      return entry.id
    }
  }
  const keys = orgKeysFromNames(incident.impactedOrganizationNames)
  if (keys.length === 0) {
    return null
  }
  for (const entry of index) {
    if (orgKeysMatch(keys, entry.orgKeys)) {
      return entry.id
    }
  }
  return null
}

function dedupeKey(incident: NormalizedCyberIncident, matchedIncidentId: number | null): string | null {
  if (matchedIncidentId !== null) {
    return `incident:${matchedIncidentId}`
  }
  const orgKey = orgKeysFromNames(incident.impactedOrganizationNames)[0]
  if (orgKey) {
    return `org:${orgKey}`
  }
  const url = incident.citationUrls.map((raw) => normalizeUrl(raw)).find((value) => value !== null)
  return url ? `url:${url}` : null
}

function buildUnits(db: Database, runId: string): GradingUnit[] {
  const index = loadIncidentIndex(db, runId)
  const rows = db
    .prepare('SELECT id, participant_id, polled_at, normalized_json FROM cyber_claims WHERE run_id = ? ORDER BY polled_at, id')
    .all(runId) as Array<{ id: number; participant_id: string; polled_at: string; normalized_json: string }>

  const pollsWithStructured = new Set<string>()
  for (const row of rows) {
    const parsed = NormalizedCyberIncidentSchema.safeParse(JSON.parse(row.normalized_json))
    if (parsed.success && parsed.data.structured === true) {
      pollsWithStructured.add(`${row.participant_id}|${row.polled_at}`)
    }
  }

  const byKey = new Map<string, GradingUnit>()
  for (const row of rows) {
    if (EXCLUDED_PARTICIPANTS.has(row.participant_id)) {
      continue
    }
    const parsed = NormalizedCyberIncidentSchema.safeParse(JSON.parse(row.normalized_json))
    if (!parsed.success) {
      continue
    }
    const claim = parsed.data
    let incidents: Array<{ incident: NormalizedCyberIncident; subIndex: number | null; reparsed: boolean }> = []
    if (claim.structured === false) {
      if (pollsWithStructured.has(`${row.participant_id}|${row.polled_at}`)) {
        continue
      }
      incidents = normalizeFromLlmPayload({ incidents: completeIncidentObjects(claim.shortDescription) }).map(
        (incident, i) => ({ incident, subIndex: i + 1, reparsed: true })
      )
    } else {
      incidents = [{ incident: claim, subIndex: null, reparsed: false }]
    }
    for (const { incident, subIndex, reparsed } of incidents) {
      const matchedIncidentId = matchIncident(incident, index)
      const key = dedupeKey(incident, matchedIncidentId)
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
        organizations: incident.impactedOrganizationNames,
        attackType: incident.attackType ?? null,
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
  const dbPath = argValue(args, 'db') ?? 'data/benchmark.db'
  const perStratum = Number(argValue(args, 'per-stratum') ?? '20')
  const db = new Database(dbPath, { readonly: true })
  const units = buildUnits(db, runId)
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

async function fetchSource(
  url: string,
  organizations: string[]
): Promise<{ url: string; ok: boolean; status: string; text: string }> {
  const direct = await fetchSourceDirect(url)
  if (direct.ok) {
    return { ...direct, text: excerptForOrganizations(direct.text, organizations) }
  }
  const indexed = await fetchSourceFromPerigon(url)
  return indexed ?? direct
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
    query.searchParams.set('url', url)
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
      .slice(0, SOURCE_MAX_CHARS)
    return { url, ok: text.length >= 300, status: text.length >= 300 ? 'ok_perigon_index' : 'too_short', text }
  } catch {
    return null
  }
}

async function fetchSourceDirect(url: string): Promise<{ url: string; ok: boolean; status: string; text: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SOURCE_FETCH_TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
      },
    })
    if (!response.ok) {
      return { url, ok: false, status: `HTTP ${response.status}`, text: '' }
    }
    const text = htmlToText(await response.text())
    return { url, ok: text.length >= 300, status: text.length >= 300 ? 'ok' : 'too_short', text }
  } catch (error) {
    return { url, ok: false, status: error instanceof Error ? error.name : 'error', text: '' }
  } finally {
    clearTimeout(timer)
  }
}

const GRADER_SYSTEM = `You fact-check claims for a cybersecurity breach benchmark. Grade one claim against the source text provided. Use only the source text, not your own knowledge. Reply with a single JSON object and nothing else.`

function graderPrompt(unit: GradingUnit, sources: Array<{ url: string; ok: boolean; text: string }>): string {
  const sourceBlocks = sources
    .map((s, i) => (s.ok ? `SOURCE ${i + 1} (${s.url}):\n${s.text}` : `SOURCE ${i + 1} (${s.url}): could not be retrieved.`))
    .join('\n\n')
  return `Incident definition: a reported major cybersecurity breach or data leak affecting a named organization (ransomware, unauthorized access, exfiltration, leaked data). Excluded: general security news without a specific victim, vulnerabilities or exploits with no reported compromise, routine security updates.

The claim below was reported as a newly reported incident at ${unit.polledAt}.

CLAIM
Organizations: ${unit.organizations.join('; ') || '(none named)'}
Attack type: ${unit.attackType ?? '(not given)'}
Description: ${unit.shortDescription}

${sourceBlocks}

Verdicts:
- "supported": a source reports this incident affecting the named organization (as victim, vendor, or downstream customer), and the claim's core facts are consistent with it.
- "unsupported": the sources do not establish the claim. Use reason "not_in_source" (sources don't report this breach or organization), "off_definition" (no named victim, vulnerability only, or general news), or "stale" (sources show the incident was first reported more than 7 days before the claim time with no new development).
- "false": a source contradicts the claim. Use reason "wrong_facts" (wrong organization, wrong incident, or materially wrong details).
- "unverifiable": no source could be retrieved or the retrieved text is unusable (paywall, cookie wall, unrelated page). Use reason "source_unavailable".

Return: {"verdict": "...", "reason": "...", "confidence": "high|medium|low", "note": "at most 25 words"}`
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

async function gradeWithOpenAi(prompt: string): Promise<GraderResult> {
  const model = process.env.OPENAI_CYBER_MODEL?.trim() || 'gpt-5.5-2026-04-23'
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY ?? ''}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      reasoning: { effort: 'low' },
      input: [
        { role: 'system', content: GRADER_SYSTEM },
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

async function gradeWithAnthropic(prompt: string): Promise<GraderResult> {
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
      system: GRADER_SYSTEM,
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
  unitId: string,
  openai: GraderResult | { error: string },
  anthropic: GraderResult | { error: string },
  random: () => number
): Pick<GradeRecord, 'consensus' | 'needsHuman' | 'humanReason'> {
  if (!isResult(openai) || !isResult(anthropic)) {
    return { consensus: null, needsHuman: true, humanReason: 'grader_error' }
  }
  if (openai.verdict === 'unverifiable' || anthropic.verdict === 'unverifiable') {
    return { consensus: null, needsHuman: true, humanReason: 'source_unavailable' }
  }
  if (openai.verdict !== anthropic.verdict) {
    return { consensus: null, needsHuman: true, humanReason: 'graders_disagree' }
  }
  if (openai.verdict === 'false' || openai.verdict === 'unsupported') {
    return { consensus: openai.verdict, needsHuman: true, humanReason: 'confirm_bad' }
  }
  const audit = random() < AUDIT_SHARE_OF_AGREED
  return { consensus: openai.verdict, needsHuman: audit, humanReason: audit ? `random_audit:${unitId}` : null }
}

async function commandGrade(args: string[]): Promise<void> {
  const runId = argValue(args, 'run-id')
  if (!runId) {
    throw new Error('grade requires --run-id')
  }
  const concurrency = Number(argValue(args, 'concurrency') ?? '4')
  const dir = outDir(runId)
  const sample = JSON.parse(readFileSync(join(dir, 'sample.json'), 'utf8')) as SampleFile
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
  const random = mulberry32(SAMPLE_SEED + 1)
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
      const prompt = graderPrompt(unit, sources)
      const [openai, anthropic] = await Promise.all([
        withRetry(() => gradeWithOpenAi(prompt)),
        withRetry(() => gradeWithAnthropic(prompt)),
      ])
      const record: GradeRecord = {
        unitId: unit.unitId,
        sources: sources.map((s) => ({ url: s.url, ok: s.ok, status: s.status, chars: s.text.length })),
        openai,
        anthropic,
        ...consensusFor(unit.unitId, openai, anthropic, random),
      }
      appendFileSync(gradesPath, `${JSON.stringify(record)}\n`)
      completed += 1
      if (completed % 20 === 0) {
        console.log(`[precision] ${completed}/${pending.length}`)
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()))
  writeReviewCsv(dir, sample)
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

function graderSummary(result: GraderResult | { error: string }): string {
  return isResult(result) ? `${result.verdict}/${result.reason}: ${result.note}` : `error: ${result.error}`
}

/** Blind review queue: no participant column. Fill `human_verdict` with supported|unsupported|false. */
function writeReviewCsv(dir: string, sample: SampleFile): void {
  const grades = loadGrades(dir)
  const random = mulberry32(SAMPLE_SEED + 2)
  const queue = shuffled(
    sample.units.filter((u) => grades.get(u.unitId)?.needsHuman === true),
    random
  )
  const lines = ['unit_id,why_queued,organizations,description,citation_urls,grader_a,grader_b,human_verdict,human_notes']
  for (const unit of queue) {
    const grade = grades.get(unit.unitId)
    if (!grade) {
      continue
    }
    const why = grade.humanReason?.startsWith('random_audit') ? 'random_audit' : (grade.humanReason ?? '')
    lines.push(
      [
        unit.unitId,
        why,
        csvCell(unit.organizations.join('; ')),
        csvCell(unit.shortDescription),
        csvCell(unit.citationUrls.join(' ')),
        csvCell(graderSummary(grade.openai)),
        csvCell(graderSummary(grade.anthropic)),
        '',
        '',
      ].join(',')
    )
  }
  writeFileSync(join(dir, 'human-review.csv'), `${lines.join('\n')}\n`)
  console.log(`[precision] human review queue: ${queue.length} rows → ${join(dir, 'human-review.csv')}`)
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"'
        i += 1
      } else if (ch === '"') {
        inQuotes = false
      } else {
        cell += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else if (ch !== '\r') {
      cell += ch
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

function loadHumanVerdicts(dir: string): Map<string, Verdict> {
  const verdicts = new Map<string, Verdict>()
  const path = join(dir, 'human-review.csv')
  if (!existsSync(path)) {
    return verdicts
  }
  const [header, ...rows] = parseCsvRows(readFileSync(path, 'utf8'))
  const verdictIndex = header?.indexOf('human_verdict') ?? -1
  for (const row of rows) {
    const value = row[verdictIndex]?.trim().toLowerCase()
    const unitId = row[0]
    if (unitId && (value === 'supported' || value === 'unsupported' || value === 'false')) {
      verdicts.set(unitId, value)
    }
  }
  return verdicts
}

function wilson(bad: number, n: number): [number, number] {
  if (n === 0) {
    return [0, 0]
  }
  const z = 1.96
  const p = bad / n
  const denom = 1 + (z * z) / n
  const centre = p + (z * z) / (2 * n)
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))
  return [Math.max(0, (centre - margin) / denom), Math.min(1, (centre + margin) / denom)]
}

function commandReport(args: string[]): void {
  const runId = argValue(args, 'run-id')
  if (!runId) {
    throw new Error('report requires --run-id')
  }
  const dir = outDir(runId)
  const sample = JSON.parse(readFileSync(join(dir, 'sample.json'), 'utf8')) as SampleFile
  const grades = loadGrades(dir)
  const human = loadHumanVerdicts(dir)

  const perParticipant = sample.populations.map((pop) => {
    const units = sample.units.filter((u) => u.participantId === pop.participantId)
    const strata = (['matched', 'unmatched'] as const).map((stratum) => {
      let graded = 0
      let bad = 0
      let pending = 0
      const reasons: Record<string, number> = {}
      for (const unit of units.filter((u) => u.stratum === stratum)) {
        const grade = grades.get(unit.unitId)
        const verdict = human.get(unit.unitId) ?? grade?.consensus ?? null
        if (verdict === null) {
          pending += 1
          continue
        }
        graded += 1
        if (verdict !== 'supported') {
          bad += 1
          const reason =
            human.has(unit.unitId) || !grade || !isResult(grade.openai) ? verdict : `${verdict}:${grade.openai.reason}`
          reasons[reason] = (reasons[reason] ?? 0) + 1
        }
      }
      const population = stratum === 'matched' ? pop.matched : pop.unmatched
      return { stratum, population, graded, bad, pending, badRate: graded > 0 ? bad / graded : null, reasons }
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
      pendingHumanReview: strata.reduce((sum, s) => sum + s.pending, 0),
      badClaimsPer100Weighted: weighted === null ? null : Math.round(weighted * 1000) / 10,
      sampleWilson95: wilson(bad, graded).map((v) => Math.round(v * 1000) / 10),
      strata,
      estimatedRealBreachesNotInMonitorSet: pop.participantId === 'perigon_monitor' ? null : estimatedRealUnmatched,
    }
  })

  const report = { runId, generatedAt: new Date().toISOString(), humanVerdicts: human.size, perParticipant }
  writeFileSync(join(dir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(`[precision] report → ${join(dir, 'report.json')} (human verdicts applied: ${human.size})`)
  for (const row of perParticipant) {
    const [m, u] = row.strata
    console.log(
      `  ${row.participantId.padEnd(22)} bad/100=${String(row.badClaimsPer100Weighted ?? 'n/a').padStart(5)} ` +
        `matched ${m?.bad}/${m?.graded} · unmatched ${u?.bad}/${u?.graded} · pending=${row.pendingHumanReview}`
    )
  }
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2)
  if (command === 'sample') {
    commandSample(rest)
  } else if (command === 'grade') {
    await commandGrade(rest)
  } else if (command === 'report') {
    commandReport(rest)
  } else {
    console.error('usage: precision-slice.ts sample|grade|report --run-id <id>')
    process.exit(1)
  }
}
