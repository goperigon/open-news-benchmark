import { describe, expect, test } from 'bun:test'
import { applyIndependentClock } from '../src/event-bench/clock.ts'
import { insertCyberIncident } from '../src/store/cyber-db.ts'
import { openDatabase } from '../src/store/db.ts'
import { loadEventDefinition } from '../src/lib/load-event-definition.ts'

describe('independent clock', () => {
  test('panel earlier than monitor moves time zero', () => {
    const db = openDatabase(':memory:')
    const runId = 'clock-test'
    const monitorTime = '2026-11-02T12:00:00.000Z'
    const panelTime = '2026-11-02T10:00:00.000Z'
    const id = insertCyberIncident(db, {
      run_id: runId,
      org_key: 'acme',
      first_seen_at: monitorTime,
      tracking_ends_at: '2026-11-03T12:00:00.000Z',
      primary_title: 'Acme raises Series B',
      primary_url: 'https://example.com/story',
      keys_json: JSON.stringify({ companyName: ['acme'] }),
      org_names_json: JSON.stringify(['Acme']),
      citation_urls_json: JSON.stringify(['https://example.com/story']),
      monitor_time_zero_at: monitorTime,
    })
    expect(id).not.toBeNull()
    db.prepare(
      `INSERT INTO articles (run_id, url, normalized_url, domain, title, normalized_title, source_type, language, country, publisher_published_at, first_seen_at, tracking_ends_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      runId,
      'https://wire.example/a',
      'https://wire.example/a',
      'wire.example',
      'Acme raises funding in Series B round',
      'acme raises funding',
      'business',
      'en',
      'US',
      panelTime,
      panelTime,
      '2026-11-03T12:00:00.000Z'
    )
    const definition = loadEventDefinition('funding-rounds')
    applyIndependentClock(db, runId, definition)
    const row = db
      .prepare(`SELECT first_seen_at, clock_source FROM cyber_incidents WHERE id = ?`)
      .get(id) as { first_seen_at: string; clock_source: string }
    expect(row.clock_source).toBe('panel')
    expect(row.first_seen_at).toBe(panelTime)
  })

  test('ignores non-org label keys like series/growth when matching panel articles', () => {
    const db = openDatabase(':memory:')
    const runId = 'clock-label-noise'
    const monitorTime = '2026-11-02T12:00:00.000Z'
    const panelTime = '2026-11-02T09:00:00.000Z'
    const id = insertCyberIncident(db, {
      run_id: runId,
      org_key: 'chowbus',
      first_seen_at: monitorTime,
      tracking_ends_at: '2026-11-03T12:00:00.000Z',
      primary_title: 'Series E funding',
      primary_url: 'https://example.com/chowbus',
      keys_json: JSON.stringify({ companyName: ['chowbus'], dealSubtype: ['series'] }),
      org_names_json: JSON.stringify(['chowbus', 'series']),
      citation_urls_json: JSON.stringify(['https://example.com/chowbus']),
      monitor_time_zero_at: monitorTime,
    })
    db.prepare(
      `INSERT INTO articles (run_id, url, normalized_url, domain, title, normalized_title, source_type, language, country, publisher_published_at, first_seen_at, tracking_ends_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      runId,
      'https://prnewswire.com/book-series',
      'https://prnewswire.com/book-series',
      'prnewswire.com',
      'Palmetto Publishing Book Series Funding Announcement',
      'palmetto publishing book series funding announcement',
      'wire',
      'en',
      'US',
      panelTime,
      panelTime,
      '2026-11-03T12:00:00.000Z'
    )
    const definition = loadEventDefinition('funding-rounds')
    applyIndependentClock(db, runId, definition)
    const row = db
      .prepare(`SELECT first_seen_at, clock_source FROM cyber_incidents WHERE id = ?`)
      .get(id) as { first_seen_at: string; clock_source: string }
    expect(row.clock_source).toBe('monitor')
    expect(row.first_seen_at).toBe(monitorTime)
  })
})
