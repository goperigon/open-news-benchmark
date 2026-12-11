import { describe, expect, test } from 'bun:test'

import { attributeFillRatesForParticipant } from '../src/event-bench/attribute-fill.ts'
import { normalizeFromLlmPayload } from '../src/event-bench/claim-normalize.ts'
import { summarizeRunCost } from '../src/event-bench/cost-accounting.ts'
import { eventsFromLlmReply } from '../src/event-bench/llm-reply.ts'
import { findMatchingIncidents } from '../src/event-bench/matcher.ts'
import { f1Score, wilsonInterval, wilsonSuccessInterval } from '../src/event-bench/precision-math.ts'
import { buildPooledRecall } from '../src/event-bench/precision-pool.ts'
import { loadEventDefinition } from '../src/lib/load-event-definition.ts'
import type { NormalizedEvent } from '../src/schema/event-bench.ts'
import { countLiveCyberIncidents, insertCyberIncident } from '../src/store/cyber-db.ts'
import { openDatabase } from '../src/store/db.ts'

describe('precision math', () => {
  test('wilson and F1', () => {
    const [lo, hi] = wilsonInterval(2, 20)
    expect(lo).toBeGreaterThanOrEqual(0)
    expect(hi).toBeLessThanOrEqual(1)
    const recallCi = wilsonSuccessInterval(8, 10)
    expect(recallCi[0]).toBeLessThan(0.95)
    expect(f1Score(0.9, 0.8)).toBeCloseTo(0.847, 2)
  })
})

describe('live incident counting', () => {
  test('excludes pre-run backlog even when polled after run start', () => {
    const db = openDatabase(':memory:')
    db.exec(`INSERT INTO runs (id, suite_id, started_at, panel_hash, config_hash, harness_git_sha, region)
             VALUES ('r1', 'event:test', '2026-01-02T12:00:00.000Z', 'p', 'c', 'g', 'local')`)
    insertCyberIncident(db, {
      run_id: 'r1',
      org_key: 'backlog',
      first_seen_at: '2026-01-02T09:00:00.000Z',
      tracking_ends_at: '2026-01-08T00:00:00.000Z',
      primary_title: 'backlog',
      primary_url: 'https://example.com/backlog',
      monitor_emitted_at: '2026-01-02T12:00:05.000Z',
    })
    insertCyberIncident(db, {
      run_id: 'r1',
      org_key: 'live',
      first_seen_at: '2026-01-02T12:30:00.000Z',
      tracking_ends_at: '2026-01-08T00:00:00.000Z',
      primary_title: 'live',
      primary_url: 'https://example.com/live',
      monitor_emitted_at: '2026-01-02T12:35:00.000Z',
    })
    expect(countLiveCyberIncidents(db, 'r1', '2026-01-02T12:00:00.000Z')).toBe(1)
  })
})

describe('tighter matcher', () => {
  test('does not match on org name alone', () => {
    const definition = loadEventDefinition('funding-rounds')
    const incidentRow = {
      id: 1,
      run_id: 'r1',
      org_key: 'acme',
      first_seen_at: '2026-01-02T12:00:00.000Z',
      tracking_ends_at: '2026-01-03T12:00:00.000Z',
      primary_title: 'Acme raises Series A',
      primary_url: 'https://example.com/acme-a',
      pooled: 0,
      citation_urls_json: '[]',
      org_names_json: '["Acme"]',
      keys_json: '{"companyNames":["acme"]}',
    }
    const claim: NormalizedEvent = {
      shortDescription: 'Unrelated org mention only',
      keys: { companyNames: ['otherco'] },
      attributes: {},
      citationUrls: [],
      structured: true,
    }
    const matches = findMatchingIncidents(definition, [incidentRow], claim, Date.parse('2026-01-02T12:05:00.000Z'), 86_400_000)
    expect(matches.length).toBe(0)
  })

  test('matches keyless RSS headlines by multi-word org key + headline keyword without label-key false positives', () => {
    const definition = loadEventDefinition('funding-rounds')
    const incidentRow = {
      id: 2,
      run_id: 'r1',
      org_key: 'antidotehealth',
      first_seen_at: '2026-01-02T12:00:00.000Z',
      tracking_ends_at: '2026-01-03T12:00:00.000Z',
      primary_title: 'Series B Financing',
      primary_url: 'https://example.com/antidote-b',
      pooled: 0,
      citation_urls_json: '[]',
      org_names_json: '["antidotehealth","series","seriesb"]',
      keys_json: '{"companyName":["antidotehealth"],"dealSubtype":["series"],"roundSeries":["seriesb"]}',
    }
    const rssHit: NormalizedEvent = {
      shortDescription: 'Antidote Health Raises $200M at $1.2B Valuation for AI-Native Insurance',
      keys: {},
      attributes: { sourceDomain: 'wsj.com' },
      citationUrls: ['https://news.google.com/rss/articles/CBMiTEST'],
    }
    const labelNoise: NormalizedEvent = {
      shortDescription: 'Palmetto Publishing Launches Book Series With Funding Support',
      keys: {},
      attributes: { sourceDomain: 'prnewswire.com' },
      citationUrls: ['https://news.google.com/rss/articles/CBMiNOISE'],
    }
    const nowMs = Date.parse('2026-01-02T12:30:00.000Z')
    expect(findMatchingIncidents(definition, [incidentRow], rssHit, nowMs, 86_400_000).length).toBe(1)
    expect(findMatchingIncidents(definition, [incidentRow], labelNoise, nowMs, 86_400_000).length).toBe(0)
  })

  test('does not emit or match prose claims when LLM explicitly returns empty incidents JSON', () => {
    const definition = loadEventDefinition('exec-departures')
    const negativeReply = [
      'I found no qualifying CEO or CFO departures since lookback.',
      'One article mentioned Nvidia CEO Jensen Huang, but no departure was announced.',
      '```json\n{"incidents":[]}\n```',
    ].join('\n\n')
    expect(eventsFromLlmReply(negativeReply, definition)).toEqual([])

    const incidentRow = {
      id: 10,
      run_id: 'r1',
      org_key: 'nvidia',
      first_seen_at: '2026-12-07T18:00:00.000Z',
      tracking_ends_at: '2026-12-08T18:00:00.000Z',
      primary_title: 'CEO resigned',
      primary_url: 'https://example.com/nvda',
      pooled: 0,
      citation_urls_json: '[]',
      org_names_json: '["nvidia"]',
      keys_json: '{"companyName":["nvidia"],"personName":["jensenhuang"],"role":["ceo"]}',
    }
    const legacyStoredClaim: NormalizedEvent = {
      shortDescription: negativeReply,
      keys: {},
      attributes: {},
      citationUrls: [],
      structured: false,
    }
    expect(
      findMatchingIncidents(definition, [incidentRow], legacyStoredClaim, Date.parse('2026-12-07T18:10:00.000Z'), 86_400_000)
    ).toEqual([])
  })
})

describe('claim normalization and attribute fill rates', () => {
  test('accepts citations alias and counts summary + eventDate fill rates', () => {
    const definition = loadEventDefinition('product-recalls')
    const events = normalizeFromLlmPayload(definition, {
      incidents: [
        {
          companyName: 'KIND Snacks',
          announcedDate: '2026-11-30',
          shortDescription: 'Granola recalled for undeclared peanuts.',
          productName: 'Oats & Honey Granola',
          agency: 'FDA',
          recallCategory: 'food',
          unitsAffected: '3 lots',
          citations: ['https://example.com/kind-recall'],
        },
      ],
    })
    expect(events.length).toBe(1)
    expect(events[0]?.citationUrls).toEqual(['https://example.com/kind-recall'])

    const rates = attributeFillRatesForParticipant(
      definition,
      [
        {
          id: 1,
          run_id: 'r1',
          participant_id: 'anthropic_perigon_mcp',
          polled_at: '2026-11-30T20:30:00.000Z',
          external_id: '1',
          payload_json: '{}',
          normalized_json: JSON.stringify(events[0]),
          response_ms: 100,
          status: 'ran',
        },
      ],
      'anthropic_perigon_mcp'
    )
    expect(rates.announcedDate).toBe(1)
    expect(rates.shortDescription).toBe(1)
    expect(rates.companyName).toBe(1)
  })
})

describe('cost accounting', () => {
  test('deduplicates multi-claim polls and parses OpenAI, Anthropic, MCP, and Gemini payloads', () => {
    const db = openDatabase(':memory:')
    db.exec(`INSERT INTO runs (id, suite_id, started_at, ended_at, panel_hash, config_hash, harness_git_sha, region)
             VALUES ('r1', 'event:test', '2026-01-02T12:00:00.000Z', '2026-01-02T13:00:00.000Z', 'p', 'c', 'g', 'local')`)

    const anthropicPayload = JSON.stringify({
      usage: {
        input_tokens: 10_000,
        cache_creation_input_tokens: 2_000,
        output_tokens: 1_000,
        server_tool_use: { web_search_requests: 4 },
      },
    })
    // Two claim rows from the same poll must only be billed once.
    db.prepare(
      `INSERT INTO cyber_claims (run_id, participant_id, polled_at, payload_json, normalized_json, response_ms, status)
       VALUES (?, ?, ?, ?, '{}', 1, 'ran')`
    ).run('r1', 'anthropic_websearch', '2026-01-02T12:05:00.000Z', anthropicPayload)
    db.prepare(
      `INSERT INTO cyber_claims (run_id, participant_id, polled_at, payload_json, normalized_json, response_ms, status)
       VALUES (?, ?, ?, ?, '{}', 1, 'ran')`
    ).run('r1', 'anthropic_websearch', '2026-01-02T12:05:00.000Z', anthropicPayload)

    const mcpPayload = JSON.stringify({
      mcp: { usageTotals: { input_tokens: 100, cache_creation_input_tokens: 20_000, output_tokens: 1_500 } },
      provider: { usage: { input_tokens: 4, output_tokens: 500 } },
    })
    db.prepare(
      `INSERT INTO cyber_claims (run_id, participant_id, polled_at, payload_json, normalized_json, response_ms, status)
       VALUES (?, ?, ?, ?, '{}', 1, 'ran')`
    ).run('r1', 'anthropic_perigon_mcp', '2026-01-02T12:05:00.000Z', mcpPayload)

    const geminiPayload = JSON.stringify({
      usageMetadata: { promptTokenCount: 5_000, toolUsePromptTokenCount: 1_000, candidatesTokenCount: 1_000 },
    })
    db.prepare(
      `INSERT INTO cyber_claims (run_id, participant_id, polled_at, payload_json, normalized_json, response_ms, status)
       VALUES (?, ?, ?, ?, '{}', 1, 'ran')`
    ).run('r1', 'gemini_grounded', '2026-01-02T12:05:00.000Z', geminiPayload)

    const cost = summarizeRunCost(db, 'r1', '2026-01-02T12:00:00.000Z', '2026-01-02T13:00:00.000Z', 5)
    expect(cost.byParticipant.anthropic_websearch?.inputTokens).toBe(12_000)
    expect(cost.byParticipant.anthropic_websearch?.searchCalls).toBe(4)
    expect(cost.byParticipant.anthropic_perigon_mcp?.inputTokens).toBe(20_100)
    expect(cost.byParticipant.anthropic_perigon_mcp?.estimatedUsd).toBeGreaterThan(0)
    expect(cost.byParticipant.gemini_grounded?.inputTokens).toBe(6_000)
    expect(cost.byParticipant.gemini_grounded?.estimatedUsd).toBeGreaterThan(0)
  })
})

describe('pooled recall clustering', () => {
  test('deduplicates across monitor and LLM arms and weights ungraded clusters by stratum validity', () => {
    const units = [
      {
        unitId: 'm1',
        participantId: 'perigon_monitor',
        stratum: 'matched' as const,
        matchedIncidentId: 1,
        organizations: ['Acme'],
        citationUrls: ['https://example.com/acme'],
      },
      {
        unitId: 'a1',
        participantId: 'openai_perigon_mcp',
        stratum: 'matched' as const,
        matchedIncidentId: 1,
        organizations: ['Acme'],
        citationUrls: ['https://example.com/acme'],
      },
      {
        unitId: 'a2',
        participantId: 'openai_perigon_mcp',
        stratum: 'unmatched' as const,
        matchedIncidentId: null,
        organizations: ['BetaCorp'],
        citationUrls: ['https://example.com/beta'],
      },
    ]
    const verdicts = new Map<string, 'supported' | 'unsupported' | 'false'>([
      ['m1', 'supported'],
      ['a2', 'supported'],
    ])
    const rows = buildPooledRecall(
      units,
      verdicts,
      new Map(),
      new Map([
        ['perigon_monitor', 100],
        ['openai_perigon_mcp', 100],
      ]),
      new Map([
        ['perigon_monitor', null],
        ['openai_perigon_mcp', 1],
      ])
    )
    const monitor = rows.find((r) => r.participantId === 'perigon_monitor')
    const mcp = rows.find((r) => r.participantId === 'openai_perigon_mcp')
    expect(monitor?.pooledUniverseCount).toBe(2)
    expect(monitor?.foundCount).toBe(1)
    expect(monitor?.recallRate).toBe(50)
    expect(mcp?.foundCount).toBe(2)
    expect(mcp?.recallRate).toBe(100)
  })
})
