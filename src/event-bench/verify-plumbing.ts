import type { Database } from 'bun:sqlite'

import { allDiscoveryAdapters } from '../discovery/registry.ts'
import type { DiscoveryAdapter } from '../discovery/types.ts'
import type { EventDefinition } from '../schema/event-definition.ts'
import type { NormalizedEvent } from '../schema/event-bench.ts'
import type { CyberIncidentRow } from '../store/cyber-db.ts'
import { verifyCyberPlumbing, type CyberPlumbingVerification } from '../cyber/verify-plumbing.ts'
import { findMatchingIncidents } from './matcher.ts'

export type EventPlumbingVerification = CyberPlumbingVerification

/**
 * Verifies that unstructured Google News RSS claims (keys: {}, Google redirect URLs)
 * still match incidents by org key + event headline keyword, and do not false-match
 * on non-org label keys (e.g. dealSubtype "series"/"growth").
 */
export function verifyRssMatcherSanity(definition: EventDefinition): string[] {
  const issues: string[] = []
  const orgField = Object.entries(definition.fields).find(([, f]) => f.role === 'key' && f.kind === 'org')?.[0]
  if (!orgField) {
    return issues
  }
  const labelField = Object.entries(definition.fields).find(([, f]) => f.role === 'key' && f.kind === 'label')?.[0]
  const keyword = definition.headlineKeywords[0] ?? 'announced'
  const nowIso = '2026-12-01T12:00:00.000Z'
  const nowMs = Date.parse(nowIso)

  const keys: Record<string, string[]> = { [orgField]: ['acmehealth'] }
  if (labelField) {
    keys[labelField] = ['series']
  }
  const syntheticIncident: CyberIncidentRow = {
    id: 1,
    run_id: 'sanity',
    org_key: 'acmehealth',
    first_seen_at: nowIso,
    tracking_ends_at: '2026-12-02T12:00:00.000Z',
    primary_title: `Acme Health ${keyword}`,
    primary_url: 'https://example.com/acme-health-event',
    pooled: 0,
    citation_urls_json: '["https://example.com/acme-health-event"]',
    org_names_json: JSON.stringify(labelField ? ['acmehealth', 'series'] : ['acmehealth']),
    keys_json: JSON.stringify(keys),
  }

  const positiveRssClaim: NormalizedEvent = {
    shortDescription: `Acme Health ${keyword} in major announcement`,
    keys: {},
    attributes: { sourceDomain: 'reuters.com' },
    citationUrls: ['https://news.google.com/rss/articles/CBMiTEST', 'https://www.reuters.com'],
  }
  const posMatches = findMatchingIncidents(definition, [syntheticIncident], positiveRssClaim, nowMs + 60_000, 86_400_000)
  if (posMatches.length !== 1) {
    issues.push(
      `RSS matcher self-check failed for ${definition.slug}: keyless RSS headline failed to match synthetic org incident`
    )
  }

  if (labelField) {
    const labelOnlyClaim: NormalizedEvent = {
      shortDescription: `Unrelated book series ${keyword} today`,
      keys: {},
      attributes: { sourceDomain: 'prnewswire.com' },
      citationUrls: ['https://news.google.com/rss/articles/CBMiNOISE'],
    }
    const falseMatches = findMatchingIncidents(
      definition,
      [syntheticIncident],
      labelOnlyClaim,
      nowMs + 60_000,
      86_400_000
    )
    if (falseMatches.length > 0) {
      issues.push(
        `RSS matcher self-check failed for ${definition.slug}: non-org label key ("series") caused false headline match`
      )
    }
  }

  return issues
}

export function verifyEventPlumbing(
  db: Database,
  runId: string,
  adapters: readonly DiscoveryAdapter[] = allDiscoveryAdapters(),
  definition?: EventDefinition
): EventPlumbingVerification {
  const base = verifyCyberPlumbing(db, runId, adapters)
  const issues = [...base.issues]
  if (definition) {
    issues.push(...verifyRssMatcherSanity(definition))
  }
  return {
    ...base,
    ok: issues.length === 0,
    issues,
  }
}
