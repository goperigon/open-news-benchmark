import { describe, expect, test } from 'bun:test'

import { citationUrlsFromRaw, incidentsFromLlmReply } from '../src/cyber/llm-reply.ts'
import { setEventBenchContext } from '../src/event-bench/context.ts'
import { findMatchingIncidents } from '../src/event-bench/matcher.ts'
import { loadEventDefinition, loadEventHarnessConfig } from '../src/lib/load-event-definition.ts'
import { buildCyberComparisonCard, buildCyberDifferential } from '../src/report/cyber-comparison-card.ts'
import type { NormalizedEvent } from '../src/schema/event-bench.ts'
import type { CyberBreachSuiteResult } from '../src/schema/results.ts'
import type { CyberIncidentRow } from '../src/store/cyber-db.ts'

const denver: CyberIncidentRow = {
  id: 1,
  run_id: 'run',
  org_key: 'denverhealthmedicalplan',
  first_seen_at: '2026-10-26T12:00:00.000Z',
  tracking_ends_at: '2026-10-26T16:00:00.000Z',
  primary_title: 'Denver Health disclosed a data breach.',
  primary_url: 'https://securityweek.com/denver-health',
  pooled: 0,
  citation_urls_json: JSON.stringify(['https://www.securityweek.com/denver-health']),
  org_names_json: JSON.stringify(['Denver Health Medical Plan']),
}

const ey: CyberIncidentRow = {
  id: 2,
  run_id: 'run',
  org_key: 'ernstyoung',
  first_seen_at: '2026-10-26T19:50:00.000Z',
  tracking_ends_at: '2026-10-26T23:50:00.000Z',
  primary_title: 'Ernst & Young disclosed a breach.',
  primary_url: 'https://www.bleepingcomputer.com/news/ey',
  pooled: 0,
  citation_urls_json: JSON.stringify(['https://www.bleepingcomputer.com/news/ey']),
  org_names_json: JSON.stringify(['Ernst & Young']),
}

const definition = loadEventDefinition('cyber-breach')
setEventBenchContext({
  slug: 'cyber-breach',
  definition,
  harness: loadEventHarnessConfig(),
})

function matchClaims(incidents: typeof denver[], claim: NormalizedEvent, claimAtMs: number) {
  return findMatchingIncidents(definition, incidents, claim, claimAtMs, 86_400_000)
}

describe('llm reply ingestion', () => {
  test('reads a fenced JSON answer and keeps the surrounding prose', () => {
    const text = [
      'Based on the latest reporting, two organizations disclosed incidents.',
      '```json',
      JSON.stringify({
        incidents: [
          {
            shortDescription: 'Denver Health disclosed a data breach.',
            impactedOrganizationNames: ['Denver Health Medical Plan'],
            citationUrls: ['https://www.securityweek.com/denver-health'],
          },
        ],
      }),
      '```',
      'Ernst & Young was also named in https://www.bleepingcomputer.com/news/ey.',
    ].join('\n')
    const claims = incidentsFromLlmReply(text)
    const structured = claims.filter((claim) => claim.structured === true)
    const reply = claims.find((claim) => claim.structured === false)
    expect(structured).toHaveLength(1)
    expect(structured[0]?.keys.impactedOrganizationNames?.length).toBeGreaterThan(0)
    expect(reply?.shortDescription).toContain('Ernst & Young')
    expect(reply?.citationUrls).toContain('https://www.bleepingcomputer.com/news/ey')
    expect(reply?.citationUrls).toContain('https://www.securityweek.com/denver-health')
  })

  test('scores a prose answer from provider citation annotations', () => {
    const text = 'Denver Health Medical Plan disclosed that patient data was taken.'
    const raw = {
      output_text: text,
      output: [
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text,
              annotations: [
                {
                  type: 'url_citation',
                  url: 'https://www.securityweek.com/denver-health?utm_source=openai',
                },
              ],
            },
          ],
        },
      ],
    }
    const claims = incidentsFromLlmReply(text, citationUrlsFromRaw(raw))
    expect(claims.some((claim) => claim.structured === true)).toBe(false)
    const reply = claims.find((claim) => claim.structured === false)
    expect(reply?.citationUrls).toContain('https://www.securityweek.com/denver-health?utm_source=openai')
    expect(reply).toBeDefined()
    const matches = matchClaims([denver, ey], reply!, Date.parse('2026-10-26T20:00:00.000Z'))
    expect(matches.map((match) => match.id)).toEqual([1])
  })

  test('reads citation urls from a Gemini grounding payload', () => {
    const raw = {
      candidates: [
        {
          content: { parts: [{ text: 'Denver Health Medical Plan disclosed a breach.' }] },
          groundingMetadata: {
            groundingChunks: [{ web: { uri: 'https://www.securityweek.com/denver-health' } }],
          },
        },
      ],
    }
    expect(citationUrlsFromRaw(raw)).toContain('https://www.securityweek.com/denver-health')
  })

  test('one reply matches every cited or named monitor event', () => {
    const claims = incidentsFromLlmReply(
      'Reporting covers Denver Health Medical Plan and Ernst & Young. See https://www.bleepingcomputer.com/news/ey.'
    )
    const reply = claims[0]
    expect(reply).toBeDefined()
    const matches = matchClaims([denver, ey], reply!, Date.parse('2026-10-26T20:00:00.000Z'))
    expect(matches.map((match) => match.id).sort()).toEqual([1, 2])
  })
})

describe('cyber differential', () => {
  const metrics = {
    incidentCount: 33,
    coveredWithin: { m15: 0, m60: 0, m240: 0 },
    medianTimeToFindMs: null,
    neverFoundShare: 1,
    enrichment: { orgNamesRate: 0, peopleAffectedRate: 0, dataTypesRate: 0 },
    unsupportedClaimsPer100: 0,
  }
  const providers: CyberBreachSuiteResult['providers'] = [
    {
      id: 'perigon_monitor',
      displayName: 'Perigon Monitor (benchmark config)',
      status: 'ran',
      timingResolutionMs: 900_000,
      metrics: { ...metrics, neverFoundShare: 0 },
    },
    {
      id: 'openai_websearch',
      displayName: 'OpenAI (general-purpose LLM + web search)',
      status: 'ran',
      timingResolutionMs: 900_000,
      metrics: { ...metrics, neverFoundShare: 1 },
    },
    {
      id: 'anthropic_websearch',
      displayName: 'Anthropic Claude (general-purpose LLM + web search)',
      status: 'ran',
      timingResolutionMs: 900_000,
      metrics: { ...metrics, neverFoundShare: 1 - 5 / 33 },
    },
    {
      id: 'gemini_grounded',
      displayName: 'Google Gemini (general-purpose LLM + search grounding)',
      status: 'skipped_error',
      timingResolutionMs: 900_000,
      lastError: 'Gemini HTTP 400',
      metrics,
    },
  ]

  test('states how many more the monitor defined than each participant that ran', () => {
    const differential = buildCyberDifferential(providers)
    expect(differential).toContain(
      'Perigon Monitors found 33 more than OpenAI (general-purpose LLM + web search), which caught 0 of 33.'
    )
    expect(differential).toContain(
      'Perigon Monitors found 28 more than Anthropic Claude (general-purpose LLM + web search), which caught 5 of 33.'
    )
    expect(differential).toContain(
      'The difference versus Google Gemini (general-purpose LLM + search grounding) is undefined because that participant did not complete a poll.'
    )
    expect(buildCyberComparisonCard(providers)).toContain(differential)
  })
})
