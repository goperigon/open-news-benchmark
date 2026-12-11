import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'

import { canCreateMonitorIncident, recordClaimsForPoll } from '../src/cyber/matcher.ts'
import { cyberEffectiveEndsAt, isCyberDraining } from '../src/lib/collection-clock.ts'
import { capIncidentsForScore } from '../src/report/build-cyber-suite.ts'
import type { NormalizedCyberIncident } from '../src/schema/cyber-breach.ts'
import {
  countCyberIncidents,
  initCyberSchema,
  insertCyberIncident,
  listCyberIncidents,
} from '../src/store/cyber-db.ts'

function openTestDb(): Database {
  const db = new Database(':memory:')
  initCyberSchema(db)
  return db
}

function sampleIncident(org: string, publishedAt: string): NormalizedCyberIncident {
  return {
    shortDescription: `${org} breach`,
    impactedOrganizationNames: [org],
    citationUrls: [`https://example.com/${org.replace(/\s+/g, '-').toLowerCase()}`],
    articlePublishedAt: publishedAt,
    structured: true,
  }
}

describe('cyberEffectiveEndsAt', () => {
  test('uses maxEndsAt before collection stops', () => {
    const clock = { stopMs: null, stopReason: null }
    expect(cyberEffectiveEndsAt(clock, 10_000, 4_000)).toBe(10_000)
  })

  test('extends by tracking window after stopMs', () => {
    const clock = { stopMs: 5_000, stopReason: 'target_reached' as const }
    expect(cyberEffectiveEndsAt(clock, 10_000, 4_000)).toBe(9_000)
  })
})

describe('isCyberDraining', () => {
  test('is false before stopMs', () => {
    const clock = { stopMs: 10_000, stopReason: 'target_reached' as const }
    expect(isCyberDraining(clock, 9_000)).toBe(false)
  })

  test('is true at or after stopMs', () => {
    const clock = { stopMs: 10_000, stopReason: 'target_reached' as const }
    expect(isCyberDraining(clock, 10_000)).toBe(true)
  })
})

describe('canCreateMonitorIncident', () => {
  test('blocks when incident count reaches target', () => {
    const db = openTestDb()
    const runId = 'run-cap'
    const context = {
      targetIncidentCount: 2,
      collectionEndsAtMs: Date.now() + 60_000,
      clock: { stopMs: null, stopReason: null },
    }
    insertCyberIncident(db, {
      run_id: runId,
      org_key: 'a',
      first_seen_at: '2026-01-01T00:00:00.000Z',
      tracking_ends_at: '2026-01-01T04:00:00.000Z',
      primary_title: 'a',
      primary_url: 'https://example.com/a',
    })
    insertCyberIncident(db, {
      run_id: runId,
      org_key: 'b',
      first_seen_at: '2026-01-02T00:00:00.000Z',
      tracking_ends_at: '2026-01-02T04:00:00.000Z',
      primary_title: 'b',
      primary_url: 'https://example.com/b',
    })
    expect(canCreateMonitorIncident(db, runId, 2, context)).toBe(false)
  })

  test('blocks when collection clock has stopped', () => {
    const db = openTestDb()
    const runId = 'run-stop'
    const context = {
      targetIncidentCount: 100,
      collectionEndsAtMs: Date.now() + 60_000,
      clock: { stopMs: Date.now(), stopReason: 'target_reached' as const },
    }
    expect(canCreateMonitorIncident(db, runId, 100, context)).toBe(false)
  })
})

describe('recordClaimsForPoll monitor cap', () => {
  test('does not insert more than targetIncidentCount monitor incidents', async () => {
    const db = openTestDb()
    const runId = 'run-monitor'
    const context = {
      targetIncidentCount: 2,
      collectionEndsAtMs: Date.now() + 60_000,
      clock: { stopMs: null, stopReason: null },
    }
    const incidents = [
      sampleIncident('Org One', '2026-01-01T00:00:00.000Z'),
      sampleIncident('Org Two', '2026-01-02T00:00:00.000Z'),
      sampleIncident('Org Three', '2026-01-03T00:00:00.000Z'),
    ]
    await recordClaimsForPoll(
      db,
      runId,
      'perigon_monitor',
      '2026-01-03T12:00:00.000Z',
      incidents,
      100,
      'ran',
      {},
      86_400_000,
      14_400_000,
      context
    )
    expect(countCyberIncidents(db, runId)).toBe(2)
  })
})

describe('capIncidentsForScore', () => {
  test('trims to first N by first_seen_at order', () => {
    const db = openTestDb()
    const runId = 'run-score'
    for (let i = 0; i < 3; i++) {
      insertCyberIncident(db, {
        run_id: runId,
        org_key: `org${i}`,
        first_seen_at: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
        tracking_ends_at: new Date(Date.UTC(2026, 0, i + 1, 4)).toISOString(),
        primary_title: `t${i}`,
        primary_url: `https://example.com/${i}`,
      })
    }
    const all = listCyberIncidents(db, runId)
    const capped = capIncidentsForScore(all, 2)
    expect(capped).toHaveLength(2)
    expect(capped[0]?.org_key).toBe('org0')
    expect(capped[1]?.org_key).toBe('org1')
  })
})
