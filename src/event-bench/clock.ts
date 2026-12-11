import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Database } from 'bun:sqlite'

import type { EventDefinition } from '../schema/event-definition.ts'
import { normalizeUrl } from '../matching/normalize-url.ts'
import { titleMatchesHeadlineKeywords } from './headline-filter.ts'
import { displayNamesFromIncidentRow } from './parse-claim.ts'
import { textMentionsOrg } from './org-normalize.ts'
import { listCyberIncidents } from '../store/cyber-db.ts'
import { resultsDir } from '../lib/paths.ts'

interface ArticleRow {
  publisher_published_at: string | null
  normalized_url: string
  title: string
}

function listPanelArticles(db: Database, runId: string): ArticleRow[] {
  return db
    .prepare(
      `SELECT publisher_published_at, normalized_url, title FROM articles WHERE run_id = ? AND publisher_published_at IS NOT NULL`
    )
    .all(runId) as ArticleRow[]
}

export function applyIndependentClock(db: Database, runId: string, definition: EventDefinition): string {
  const incidents = listCyberIncidents(db, runId)
  const articles = listPanelArticles(db, runId)
  const clusterMs = 72 * 60 * 60 * 1000
  const rows: string[] = [
    'incident_id,monitor_time_zero,panel_time_zero,effective_time_zero,clock_source,shift_ms',
  ]

  let panelMoved = 0
  const shifts: number[] = []

  for (const incident of incidents) {
    if (incident.pooled !== 0) {
      continue
    }
    const monitorMs = Date.parse(incident.monitor_time_zero_at ?? incident.first_seen_at)
    const displayNames = displayNamesFromIncidentRow(definition, incident.org_names_json, incident.keys_json)
    const citationUrls = new Set<string>()
    try {
      const parsed = JSON.parse(incident.citation_urls_json) as unknown
      if (Array.isArray(parsed)) {
        for (const url of parsed) {
          if (typeof url === 'string') {
            const normalized = normalizeUrl(url)
            if (normalized) {
              citationUrls.add(normalized)
            }
          }
        }
      }
    } catch {
      // ignore
    }

    let panelMs: number | null = null
    for (const article of articles) {
      if (!article.publisher_published_at) {
        continue
      }
      const pubMs = Date.parse(article.publisher_published_at)
      if (Number.isNaN(pubMs) || pubMs > monitorMs || monitorMs - pubMs > clusterMs) {
        continue
      }
      const urlHit = citationUrls.has(article.normalized_url)
      const keywordHit = titleMatchesHeadlineKeywords(article.title, definition.headlineKeywords)
      const orgHit = displayNames.some((name) => textMentionsOrg(article.title, name))
      if (urlHit || (keywordHit && orgHit)) {
        if (panelMs === null || pubMs < panelMs) {
          panelMs = pubMs
        }
      }
    }

    const effectiveMs = panelMs !== null && panelMs < monitorMs ? panelMs : monitorMs
    const clockSource = panelMs !== null && panelMs < monitorMs ? 'panel' : 'monitor'
    const shift = monitorMs - effectiveMs
    if (clockSource === 'panel') {
      panelMoved += 1
      shifts.push(shift)
    }

    db.prepare(
      `UPDATE cyber_incidents
       SET first_seen_at = ?, panel_time_zero_at = ?, clock_source = ?
       WHERE id = ? AND run_id = ?`
    ).run(
      new Date(effectiveMs).toISOString(),
      panelMs !== null ? new Date(panelMs).toISOString() : null,
      clockSource,
      incident.id,
      runId
    )

    const findings = db
      .prepare(`SELECT id, first_found_at FROM cyber_findings WHERE incident_id = ? AND run_id = ?`)
      .all(incident.id, runId) as Array<{ id: number; first_found_at: string }>
    for (const finding of findings) {
      const foundMs = Date.parse(finding.first_found_at)
      const ttf = Number.isNaN(foundMs) ? 0 : Math.max(0, foundMs - effectiveMs)
      db.prepare(`UPDATE cyber_findings SET time_to_find_ms = ? WHERE id = ?`).run(ttf, finding.id)
    }

    rows.push(
      [
        String(incident.id),
        new Date(monitorMs).toISOString(),
        panelMs !== null ? new Date(panelMs).toISOString() : '',
        new Date(effectiveMs).toISOString(),
        clockSource,
        String(shift),
      ].join(',')
    )
  }

  const outPath = join(resultsDir(), `${runId}-clock-matches.csv`)
  writeFileSync(outPath, rows.join('\n'), 'utf8')
  const medianShift =
    shifts.length === 0
      ? 0
      : [...shifts].sort((a, b) => a - b)[Math.floor(shifts.length / 2)] ?? 0
  console.log(
    `[event clock] panel moved time zero on ${panelMoved}/${incidents.length} incidents; median shift ${medianShift}ms`
  )
  return outPath
}
