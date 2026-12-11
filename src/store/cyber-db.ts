import type { Database } from 'bun:sqlite'

const CYBER_SCHEMA = `
CREATE TABLE IF NOT EXISTS cyber_incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  org_key TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  tracking_ends_at TEXT NOT NULL,
  primary_title TEXT NOT NULL,
  primary_url TEXT NOT NULL,
  pooled INTEGER NOT NULL DEFAULT 0,
  citation_urls_json TEXT NOT NULL DEFAULT '[]',
  org_names_json TEXT NOT NULL DEFAULT '[]',
  UNIQUE(run_id, org_key, first_seen_at)
);

CREATE TABLE IF NOT EXISTS cyber_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  polled_at TEXT NOT NULL,
  external_id TEXT,
  payload_json TEXT NOT NULL,
  normalized_json TEXT NOT NULL,
  response_ms INTEGER NOT NULL,
  status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cyber_findings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  incident_id INTEGER NOT NULL,
  participant_id TEXT NOT NULL,
  first_found_at TEXT NOT NULL,
  time_to_find_ms INTEGER NOT NULL,
  claim_id INTEGER NOT NULL,
  UNIQUE(run_id, incident_id, participant_id)
);

CREATE TABLE IF NOT EXISTS cyber_adjudications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  claim_id INTEGER NOT NULL,
  verdict TEXT NOT NULL,
  reviewer TEXT,
  notes TEXT,
  UNIQUE(run_id, claim_id)
);

CREATE TABLE IF NOT EXISTS cyber_extractions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  article_url TEXT NOT NULL,
  article_title TEXT NOT NULL,
  extracted_json TEXT NOT NULL,
  graded_json TEXT,
  response_ms INTEGER NOT NULL,
  UNIQUE(run_id, participant_id, article_url)
);

CREATE INDEX IF NOT EXISTS idx_cyber_incidents_run ON cyber_incidents(run_id);
CREATE INDEX IF NOT EXISTS idx_cyber_claims_run ON cyber_claims(run_id, participant_id);
CREATE INDEX IF NOT EXISTS idx_cyber_findings_run ON cyber_findings(run_id, participant_id);

CREATE TABLE IF NOT EXISTS cyber_polls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  polled_at TEXT NOT NULL,
  status TEXT NOT NULL,
  claim_count INTEGER NOT NULL,
  response_ms INTEGER NOT NULL,
  error TEXT
);

CREATE TABLE IF NOT EXISTS cyber_run_meta (
  run_id TEXT PRIMARY KEY,
  tracking_window_ms INTEGER NOT NULL,
  score_pooled_incidents INTEGER NOT NULL,
  target_incident_count INTEGER,
  collection_stopped_at TEXT,
  collection_stop_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_cyber_polls_run ON cyber_polls(run_id, participant_id);
`

function migrateCyberRunMeta(db: Database): void {
  const columns = db.prepare(`PRAGMA table_info(cyber_run_meta)`).all() as Array<{ name: string }>
  const names = new Set(columns.map((c) => c.name))
  if (!names.has('target_incident_count')) {
    db.exec(`ALTER TABLE cyber_run_meta ADD COLUMN target_incident_count INTEGER`)
  }
  if (!names.has('collection_stopped_at')) {
    db.exec(`ALTER TABLE cyber_run_meta ADD COLUMN collection_stopped_at TEXT`)
  }
  if (!names.has('collection_stop_reason')) {
    db.exec(`ALTER TABLE cyber_run_meta ADD COLUMN collection_stop_reason TEXT`)
  }
}

function migrateCyberPolls(db: Database): void {
  const columns = db.prepare(`PRAGMA table_info(cyber_polls)`).all() as Array<{ name: string }>
  const names = new Set(columns.map((c) => c.name))
  if (!names.has('round_index')) {
    db.exec(`ALTER TABLE cyber_polls ADD COLUMN round_index INTEGER`)
  }
}

function migrateCyberIncidents(db: Database): void {
  const columns = db.prepare(`PRAGMA table_info(cyber_incidents)`).all() as Array<{ name: string }>
  const names = new Set(columns.map((c) => c.name))
  if (!names.has('keys_json')) {
    db.exec(`ALTER TABLE cyber_incidents ADD COLUMN keys_json TEXT NOT NULL DEFAULT '{}'`)
  }
  if (!names.has('panel_time_zero_at')) {
    db.exec(`ALTER TABLE cyber_incidents ADD COLUMN panel_time_zero_at TEXT`)
  }
  if (!names.has('clock_source')) {
    db.exec(`ALTER TABLE cyber_incidents ADD COLUMN clock_source TEXT`)
  }
  if (!names.has('monitor_time_zero_at')) {
    db.exec(`ALTER TABLE cyber_incidents ADD COLUMN monitor_time_zero_at TEXT`)
  }
  if (!names.has('monitor_emitted_at')) {
    db.exec(`ALTER TABLE cyber_incidents ADD COLUMN monitor_emitted_at TEXT`)
  }
}

function migrateCyberFindings(db: Database): void {
  const columns = db.prepare(`PRAGMA table_info(cyber_findings)`).all() as Array<{ name: string }>
  const names = new Set(columns.map((c) => c.name))
  if (!names.has('match_method')) {
    db.exec(`ALTER TABLE cyber_findings ADD COLUMN match_method TEXT`)
  }
}

function migrateCyberRunMetaEventType(db: Database): void {
  const columns = db.prepare(`PRAGMA table_info(cyber_run_meta)`).all() as Array<{ name: string }>
  const names = new Set(columns.map((c) => c.name))
  if (!names.has('event_type_slug')) {
    db.exec(`ALTER TABLE cyber_run_meta ADD COLUMN event_type_slug TEXT`)
  }
  if (!names.has('definition_hash')) {
    db.exec(`ALTER TABLE cyber_run_meta ADD COLUMN definition_hash TEXT`)
  }
  if (!names.has('monitor_hash')) {
    db.exec(`ALTER TABLE cyber_run_meta ADD COLUMN monitor_hash TEXT`)
  }
}

export function initCyberSchema(db: Database): void {
  db.exec(CYBER_SCHEMA)
  migrateCyberRunMeta(db)
  migrateCyberPolls(db)
  migrateCyberIncidents(db)
  migrateCyberFindings(db)
  migrateCyberRunMetaEventType(db)
}

export interface CyberIncidentRow {
  id: number
  run_id: string
  org_key: string
  first_seen_at: string
  tracking_ends_at: string
  primary_title: string
  primary_url: string
  pooled: number
  citation_urls_json: string
  org_names_json: string
  keys_json?: string
  panel_time_zero_at?: string | null
  clock_source?: string | null
  monitor_time_zero_at?: string | null
  monitor_emitted_at?: string | null
}

export function insertCyberIncident(
  db: Database,
  row: Omit<CyberIncidentRow, 'id' | 'pooled' | 'citation_urls_json' | 'org_names_json'> & {
    pooled?: number
    citation_urls_json?: string
    org_names_json?: string
    keys_json?: string
    panel_time_zero_at?: string | null
    clock_source?: string | null
    monitor_time_zero_at?: string | null
    monitor_emitted_at?: string | null
  }
): number | null {
  try {
    const result = db
      .prepare(
        `INSERT INTO cyber_incidents (
           run_id, org_key, first_seen_at, tracking_ends_at, primary_title, primary_url, pooled,
           citation_urls_json, org_names_json, keys_json, panel_time_zero_at, clock_source, monitor_time_zero_at,
           monitor_emitted_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.run_id,
        row.org_key,
        row.first_seen_at,
        row.tracking_ends_at,
        row.primary_title,
        row.primary_url,
        row.pooled ?? 0,
        row.citation_urls_json ?? '[]',
        row.org_names_json ?? '[]',
        row.keys_json ?? '{}',
        row.panel_time_zero_at ?? null,
        row.clock_source ?? 'monitor',
        row.monitor_time_zero_at ?? row.first_seen_at,
        row.monitor_emitted_at ?? null
      )
    return Number(result.lastInsertRowid)
  } catch {
    return null
  }
}

export function listCyberIncidents(db: Database, runId: string): CyberIncidentRow[] {
  return db
    .prepare(`SELECT * FROM cyber_incidents WHERE run_id = ? ORDER BY first_seen_at`)
    .all(runId) as CyberIncidentRow[]
}

export function countCyberIncidents(db: Database, runId: string): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS c FROM cyber_incidents WHERE run_id = ? AND pooled = 0`)
    .get(runId) as { c: number }
  return row.c
}

/** Live monitor incidents whose event time is on or after run start (excludes pre-run backlog). */
export function countLiveCyberIncidents(db: Database, runId: string, runStartedAtIso: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS c FROM cyber_incidents
       WHERE run_id = ? AND pooled = 0 AND first_seen_at >= ?`
    )
    .get(runId, runStartedAtIso) as { c: number }
  return row.c
}

export function insertCyberClaim(
  db: Database,
  row: {
    run_id: string
    participant_id: string
    polled_at: string
    external_id: string | null
    payload_json: string
    normalized_json: string
    response_ms: number
    status: string
  }
): number {
  const result = db
    .prepare(
      `INSERT INTO cyber_claims (run_id, participant_id, polled_at, external_id, payload_json, normalized_json, response_ms, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      row.run_id,
      row.participant_id,
      row.polled_at,
      row.external_id,
      row.payload_json,
      row.normalized_json,
      row.response_ms,
      row.status
    )
  return Number(result.lastInsertRowid)
}

export function listCyberClaims(db: Database, runId: string) {
  return db.prepare(`SELECT * FROM cyber_claims WHERE run_id = ?`).all(runId) as Array<{
    id: number
    run_id: string
    participant_id: string
    polled_at: string
    external_id: string | null
    payload_json: string
    normalized_json: string
    response_ms: number
    status: string
  }>
}

export function upsertCyberFinding(
  db: Database,
  row: {
    run_id: string
    incident_id: number
    participant_id: string
    first_found_at: string
    time_to_find_ms: number
    claim_id: number
    match_method?: string | null
  }
): void {
  const existing = db
    .prepare(
      `SELECT time_to_find_ms FROM cyber_findings WHERE run_id = ? AND incident_id = ? AND participant_id = ?`
    )
    .get(row.run_id, row.incident_id, row.participant_id) as { time_to_find_ms: number } | null
  if (existing && existing.time_to_find_ms <= row.time_to_find_ms) {
    return
  }
  db.prepare(
    `INSERT INTO cyber_findings (run_id, incident_id, participant_id, first_found_at, time_to_find_ms, claim_id, match_method)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(run_id, incident_id, participant_id) DO UPDATE SET
       first_found_at = excluded.first_found_at,
       time_to_find_ms = excluded.time_to_find_ms,
       claim_id = excluded.claim_id,
       match_method = excluded.match_method`
  ).run(
    row.run_id,
    row.incident_id,
    row.participant_id,
    row.first_found_at,
    row.time_to_find_ms,
    row.claim_id,
    row.match_method ?? null
  )
}

export function listCyberFindings(db: Database, runId: string) {
  return db.prepare(`SELECT * FROM cyber_findings WHERE run_id = ?`).all(runId) as Array<{
    id: number
    run_id: string
    incident_id: number
    participant_id: string
    first_found_at: string
    time_to_find_ms: number
    claim_id: number
  }>
}

export function listCyberAdjudications(db: Database, runId: string) {
  return db
    .prepare(`SELECT * FROM cyber_adjudications WHERE run_id = ?`)
    .all(runId) as Array<{
    id: number
    run_id: string
    claim_id: number
    verdict: string
    reviewer: string | null
    notes: string | null
  }>
}

export function upsertCyberAdjudication(
  db: Database,
  row: { run_id: string; claim_id: number; verdict: string; reviewer?: string; notes?: string }
): void {
  db.prepare(
    `INSERT INTO cyber_adjudications (run_id, claim_id, verdict, reviewer, notes)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(run_id, claim_id) DO UPDATE SET verdict = excluded.verdict, reviewer = excluded.reviewer, notes = excluded.notes`
  ).run(row.run_id, row.claim_id, row.verdict, row.reviewer ?? null, row.notes ?? null)
}

export type CyberCollectionStopReason = 'target_reached' | 'time_ceiling' | 'manual_stop'

export function insertCyberRunMeta(
  db: Database,
  row: {
    run_id: string
    tracking_window_ms: number
    score_pooled_incidents: number
    target_incident_count?: number
    event_type_slug?: string
    definition_hash?: string
    monitor_hash?: string
  }
): void {
  db.prepare(
    `INSERT INTO cyber_run_meta (run_id, tracking_window_ms, score_pooled_incidents, target_incident_count, event_type_slug, definition_hash, monitor_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(run_id) DO UPDATE SET
       tracking_window_ms = excluded.tracking_window_ms,
       score_pooled_incidents = excluded.score_pooled_incidents,
       target_incident_count = excluded.target_incident_count,
       event_type_slug = excluded.event_type_slug,
       definition_hash = excluded.definition_hash,
       monitor_hash = excluded.monitor_hash`
  ).run(
    row.run_id,
    row.tracking_window_ms,
    row.score_pooled_incidents,
    row.target_incident_count ?? null,
    row.event_type_slug ?? null,
    row.definition_hash ?? null,
    row.monitor_hash ?? null
  )
}

export function updateCyberRunCollectionStop(
  db: Database,
  runId: string,
  collectionStoppedAt: string,
  reason: CyberCollectionStopReason
): void {
  db.prepare(
    `UPDATE cyber_run_meta
     SET collection_stopped_at = ?, collection_stop_reason = ?
     WHERE run_id = ?`
  ).run(collectionStoppedAt, reason, runId)
}

export function getCyberRunMeta(db: Database, runId: string): {
  tracking_window_ms: number
  score_pooled_incidents: number
  target_incident_count: number | null
  collection_stopped_at: string | null
  collection_stop_reason: CyberCollectionStopReason | null
  event_type_slug: string | null
  definition_hash: string | null
  monitor_hash: string | null
} | null {
  const row = db
    .prepare(
      `SELECT tracking_window_ms, score_pooled_incidents, target_incident_count,
              collection_stopped_at, collection_stop_reason, event_type_slug,
              definition_hash, monitor_hash
       FROM cyber_run_meta WHERE run_id = ?`
    )
    .get(runId) as {
    tracking_window_ms: number
    score_pooled_incidents: number
    target_incident_count: number | null
    collection_stopped_at: string | null
    collection_stop_reason: string | null
    event_type_slug: string | null
    definition_hash: string | null
    monitor_hash: string | null
  } | null
  if (!row) {
    return null
  }
  const reason = row.collection_stop_reason
  const parsedReason: CyberCollectionStopReason | null =
    reason === 'target_reached' || reason === 'time_ceiling' || reason === 'manual_stop' ? reason : null
  return {
    tracking_window_ms: row.tracking_window_ms,
    score_pooled_incidents: row.score_pooled_incidents,
    target_incident_count: row.target_incident_count,
    collection_stopped_at: row.collection_stopped_at,
    collection_stop_reason: parsedReason,
    event_type_slug: row.event_type_slug,
    definition_hash: row.definition_hash,
    monitor_hash: row.monitor_hash,
  }
}

export function countCyberFindingsForParticipant(
  db: Database,
  runId: string,
  participantId: string
): number {
  const row = db
    .prepare(
      `SELECT COUNT(DISTINCT incident_id) AS c FROM cyber_findings WHERE run_id = ? AND participant_id = ?`
    )
    .get(runId, participantId) as { c: number }
  return row.c
}

export function insertCyberPoll(
  db: Database,
  row: {
    run_id: string
    participant_id: string
    polled_at: string
    status: string
    claim_count: number
    response_ms: number
    error?: string
    round_index?: number
  }
): void {
  db.prepare(
    `INSERT INTO cyber_polls (run_id, participant_id, polled_at, status, claim_count, response_ms, error, round_index)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    row.run_id,
    row.participant_id,
    row.polled_at,
    row.status,
    row.claim_count,
    row.response_ms,
    row.error ?? null,
    row.round_index ?? null
  )
}

export function listCyberPolls(db: Database, runId: string) {
  return db.prepare(`SELECT * FROM cyber_polls WHERE run_id = ? ORDER BY polled_at`).all(runId) as Array<{
    id: number
    run_id: string
    participant_id: string
    polled_at: string
    status: string
    claim_count: number
    response_ms: number
    error: string | null
    round_index: number | null
  }>
}

export function insertCyberExtraction(
  db: Database,
  row: {
    run_id: string
    participant_id: string
    article_url: string
    article_title: string
    extracted_json: string
    response_ms: number
  }
): void {
  db.prepare(
    `INSERT INTO cyber_extractions (run_id, participant_id, article_url, article_title, extracted_json, response_ms)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(run_id, participant_id, article_url) DO UPDATE SET extracted_json = excluded.extracted_json, response_ms = excluded.response_ms`
  ).run(
    row.run_id,
    row.participant_id,
    row.article_url,
    row.article_title,
    row.extracted_json,
    row.response_ms
  )
}
