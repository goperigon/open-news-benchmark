import { describe, expect, test } from 'bun:test'
import type { Database } from 'bun:sqlite'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { resultsDir } from '../src/lib/paths.ts'

import { discoverySinceIso } from '../src/cyber/discovery-since.ts'
import { recordClaimsForPoll } from '../src/cyber/matcher.ts'
import { computeRoundFirstFoundPairs } from '../src/metrics/first-found.ts'
import { buildCyberBreachSuite } from '../src/report/build-cyber-suite.ts'
import {
  exportAdjudicationCsv,
  importAdjudicationCsv,
} from '../src/report/cyber-adjudicate.ts'
import type { NormalizedCyberIncident } from '../src/schema/cyber-breach.ts'
import {
  insertCyberClaim,
  insertCyberIncident,
  insertCyberPoll,
  insertCyberRunMeta,
  listCyberFindings,
  upsertCyberAdjudication,
  upsertCyberFinding,
} from '../src/store/cyber-db.ts'
import { insertRun, openDatabase } from '../src/store/db.ts'

function openTestDb(): Database {
  return openDatabase(':memory:')
}

function sampleIncident(org: string, url: string, publishedAt: string): NormalizedCyberIncident {
  return {
    shortDescription: `${org} breach`,
    impactedOrganizationNames: [org],
    citationUrls: [url],
    articlePublishedAt: publishedAt,
    structured: true,
  }
}

describe('discoverySinceIso', () => {
  test('rolling adapter uses tracking window ending at cycle start', () => {
    const iso = discoverySinceIso({ rollingLookback: true }, undefined, 1_000_000, 900_000, 14_400_000)
    expect(iso).toBe(new Date(1_000_000 - 14_400_000).toISOString())
  })

  test('incremental adapter uses last poll when set', () => {
    const iso = discoverySinceIso({ rollingLookback: false }, '2026-01-01T12:00:00.000Z', 1_000_000, 900_000, 14_400_000)
    expect(iso).toBe('2026-01-01T12:00:00.000Z')
  })

  test('incremental adapter falls back to interval when no last poll', () => {
    const iso = discoverySinceIso({ rollingLookback: false }, undefined, 1_000_000, 900_000, 14_400_000)
    expect(iso).toBe(new Date(100_000).toISOString())
  })
})

describe('computeRoundFirstFoundPairs', () => {
  test('lower round wins and same round ties', () => {
    const result = computeRoundFirstFoundPairs('a', 'b', [
      {
        incidentId: 1,
        findings: [
          { participantId: 'a', roundIndex: 1, foundAtMs: 1000 },
          { participantId: 'b', roundIndex: 2, foundAtMs: 2000 },
        ],
      },
      {
        incidentId: 2,
        findings: [
          { participantId: 'a', roundIndex: 3, foundAtMs: 3000 },
          { participantId: 'b', roundIndex: 3, foundAtMs: 3000 },
        ],
      },
    ])
    expect(result.comparable).toBe(2)
    expect(result.aFirstShare).toBe(0.75)
  })
})

describe('retroactive matching', () => {
  test('credits an earlier arm claim when monitor creates the incident later', async () => {
    const db = openTestDb()
    const runId = 'retro-run'
    const trackingWindowMs = 14_400_000
    const clusterWindowMs = 259_200_000
    const publishedAt = '2026-06-01T10:00:00.000Z'
    const url = 'https://www.bbc.com/news/acme-breach-retro'
    const armPoll = '2026-06-01T10:30:00.000Z'
    const monitorPoll = '2026-06-01T11:00:00.000Z'
    const incident = { ...sampleIncident('Acme Corp', url, publishedAt), structured: false as const }

    await recordClaimsForPoll(
      db,
      runId,
      'openai_websearch',
      armPoll,
      [incident],
      100,
      'ran',
      {},
      clusterWindowMs,
      trackingWindowMs
    )
    expect(listCyberFindings(db, runId).length).toBe(0)

    await recordClaimsForPoll(
      db,
      runId,
      'perigon_monitor',
      monitorPoll,
      [incident],
      50,
      'ran',
      {},
      clusterWindowMs,
      trackingWindowMs,
      { targetIncidentCount: 100, collectionEndsAtMs: Date.now() + 60_000, clock: { stopMs: null, stopReason: null } }
    )
    const findings = listCyberFindings(db, runId)
    const armFind = findings.find((f) => f.participant_id === 'openai_websearch')
    expect(armFind?.first_found_at).toBe(armPoll)
    expect(armFind?.time_to_find_ms).toBe(30 * 60_000)
  })
})

describe('buildCyberBreachSuite parity metrics', () => {
  test('splits in-run incidents and precision uses adjudicated claims only', () => {
    const db = openTestDb()
    const runId = 'report-run'
    const startedAt = '2026-06-01T08:00:00.000Z'
    insertRun(db, {
      id: runId,
      suite_id: 'cyber-breach',
      started_at: startedAt,
      panel_hash: 'p',
      config_hash: 'c',
      harness_git_sha: 'sha',
      region: 'test',
    })
    insertCyberRunMeta(db, {
      run_id: runId,
      tracking_window_ms: 14_400_000,
      score_pooled_incidents: 0,
      target_incident_count: 100,
    })
    const inc1 = insertCyberIncident(db, {
      run_id: runId,
      org_key: 'pre',
      first_seen_at: '2026-06-01T07:00:00.000Z',
      tracking_ends_at: '2026-06-01T11:00:00.000Z',
      primary_title: 'pre',
      primary_url: 'https://example.com/pre',
    })
    const inc2 = insertCyberIncident(db, {
      run_id: runId,
      org_key: 'inrun',
      first_seen_at: '2026-06-01T09:00:00.000Z',
      tracking_ends_at: '2026-06-01T13:00:00.000Z',
      primary_title: 'inrun',
      primary_url: 'https://example.com/inrun',
    })
    const claimA = insertCyberClaim(db, {
      run_id: runId,
      participant_id: 'openai_websearch',
      polled_at: '2026-06-01T09:15:00.000Z',
      external_id: 'c1',
      payload_json: '{}',
      normalized_json: '{}',
      response_ms: 1,
      status: 'ran',
    })
    const claimB = insertCyberClaim(db, {
      run_id: runId,
      participant_id: 'anthropic_websearch',
      polled_at: '2026-06-01T09:15:00.000Z',
      external_id: 'c2',
      payload_json: '{}',
      normalized_json: '{}',
      response_ms: 1,
      status: 'ran',
    })
    upsertCyberAdjudication(db, { run_id: runId, claim_id: claimA, verdict: 'unsupported' })
    upsertCyberAdjudication(db, { run_id: runId, claim_id: claimB, verdict: 'supported' })
    insertCyberPoll(db, {
      run_id: runId,
      participant_id: 'openai_websearch',
      polled_at: '2026-06-01T09:15:00.000Z',
      status: 'ran',
      claim_count: 1,
      response_ms: 1,
      round_index: 1,
    })
    insertCyberPoll(db, {
      run_id: runId,
      participant_id: 'anthropic_websearch',
      polled_at: '2026-06-01T09:15:00.000Z',
      status: 'ran',
      claim_count: 1,
      response_ms: 1,
      round_index: 1,
    })

    if (inc1 && inc2) {
      upsertCyberFinding(db, {
        run_id: runId,
        incident_id: inc2,
        participant_id: 'openai_websearch',
        first_found_at: '2026-06-01T09:15:00.000Z',
        time_to_find_ms: 15 * 60_000,
        claim_id: claimA,
      })
      upsertCyberFinding(db, {
        run_id: runId,
        incident_id: inc2,
        participant_id: 'anthropic_websearch',
        first_found_at: '2026-06-01T09:15:00.000Z',
        time_to_find_ms: 15 * 60_000,
        claim_id: claimB,
      })
    }
    const suiteWithFindings = buildCyberBreachSuite(
      db,
      {
        id: runId,
        suite_id: 'cyber-breach',
        started_at: startedAt,
        ended_at: '2026-06-01T12:00:00.000Z',
        panel_hash: 'p',
        config_hash: 'c',
        harness_git_sha: 'sha',
        region: 'test',
      },
      14_400_000,
      { scorePooledIncidents: false, discoveryPollIntervalMs: 900_000, targetIncidentCount: 100 }
    )
    expect(suiteWithFindings.preRunIncidentCount).toBe(1)
    expect(suiteWithFindings.inRunIncidentCount).toBe(1)
    const openai = suiteWithFindings.providers.find((p) => p.id === 'openai_websearch')
    expect(openai?.metrics?.unsupportedClaimsPer100).toBe(100)
    expect(openai?.metrics?.adjudicatedClaimCount).toBe(1)
    const anthropic = suiteWithFindings.providers.find((p) => p.id === 'anthropic_websearch')
    expect(anthropic?.metrics?.unsupportedClaimsPer100).toBe(0)
    expect(suiteWithFindings.firstFoundPairs?.some((p) => p.comparable > 0)).toBe(true)
  })
})

describe('adjudication export/import', () => {
  test('blind export omits participant and import rejects unknown verdicts', () => {
    const db = openTestDb()
    const runId = 'adj-run'
    insertCyberClaim(db, {
      run_id: runId,
      participant_id: 'openai_websearch',
      polled_at: '2026-01-01T00:00:00.000Z',
      external_id: 'x',
      payload_json: '{}',
      normalized_json: '{"shortDescription":"test"}',
      response_ms: 1,
      status: 'ran',
    })
    const blindPath = exportAdjudicationCsv(db, runId)
    const keyPath = join(resultsDir(), `cyber-adjudicate-${runId}-key.csv`)
    try {
      const blind = readFileSync(blindPath, 'utf8')
      expect(blind).not.toContain('openai_websearch')
      expect(blind).toContain('claim_id,polled_at')
      expect(readFileSync(keyPath, 'utf8')).toContain('openai_websearch')

      const csvWithBadVerdict = `claim_id,polled_at,short_description,verdict,reviewer,notes\n1,2026-01-01T00:00:00.000Z,"test",bogus,,\n`
      const badPath = join(resultsDir(), 'cyber-adj-bad-import.csv')
      Bun.write(badPath, csvWithBadVerdict)
      const bad = importAdjudicationCsv(db, runId, badPath)
      expect(bad.rejected).toBe(1)
      expect(bad.imported).toBe(0)
    } finally {
      rmSync(blindPath, { force: true })
      rmSync(keyPath, { force: true })
      rmSync(join(resultsDir(), 'cyber-adj-bad-import.csv'), { force: true })
    }
  })
})
