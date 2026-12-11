import { describe, expect, test } from 'bun:test'

import { normalizeFromMonitorEvent } from '../src/cyber/claim-normalize.ts'
import { articlesFromEvent } from '../src/discovery/perigon-monitor.ts'
import { findMatchingIncident } from '../src/cyber/matcher.ts'
import { textMentionsOrg } from '../src/cyber/org-normalize.ts'
import type { CyberIncidentRow } from '../src/store/cyber-db.ts'

describe('monitor event normalization', () => {
  test('reads organization names and article urls from an articles map', () => {
    const articles = articlesFromEvent({
      articles: {
        a1: { url: 'https://www.securityweek.com/denver-health', pubDate: '2026-10-26T12:00:00Z' },
        a2: { url: 'https://www.example.com/not-used' },
      },
    })
    const [incident] = normalizeFromMonitorEvent(
      {
        affectedOrganizationName: ['Denver Health Medical Plan'],
        shortDescription: 'Denver Health disclosed a data breach.',
        breachType: 'DATA LEAK',
      },
      articles
    )
    expect(incident?.impactedOrganizationNames).toEqual(['Denver Health Medical Plan'])
    expect(incident?.citationUrls).toEqual([
      'https://www.securityweek.com/denver-health',
      'https://www.example.com/not-used',
    ])
    expect(incident?.articlePublishedAt).toBe('2026-10-26T12:00:00.000Z')
  })
})

describe('monitor event matching', () => {
  const incident: CyberIncidentRow = {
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

  test('matches a publisher url after normalization', () => {
    const match = findMatchingIncident(
      [incident],
      [],
      ['https://securityweek.com/denver-health?utm_source=rss'],
      'unrelated headline',
      Date.parse('2026-10-26T18:00:00.000Z'),
      60_000
    )
    expect(match?.id).toBe(1)
  })

  test('matches when the claim text names the organization', () => {
    expect(textMentionsOrg('Denver Health Medical Plan Data Breach Impacts 238,000', 'Denver Health Medical Plan')).toBe(
      true
    )
    const match = findMatchingIncident(
      [incident],
      [],
      ['https://news.google.com/rss/articles/abc'],
      'Denver Health Medical Plan Data Breach Impacts 238,000',
      Date.parse('2026-10-26T13:00:00.000Z'),
      86_400_000
    )
    expect(match?.id).toBe(1)
  })

  test('does not match a different organization inside the time window', () => {
    const match = findMatchingIncident(
      [incident],
      [],
      ['https://example.com/other'],
      'Payday 3 Update patch notes',
      Date.parse('2026-10-26T13:00:00.000Z'),
      86_400_000
    )
    expect(match).toBeNull()
  })
})
