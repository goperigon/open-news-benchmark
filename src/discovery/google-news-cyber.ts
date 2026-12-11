import { tryEventBenchContext } from '../event-bench/context.ts'
import { createGoogleNewsRssAdapter } from '../providers/google-news-rss.ts'
import type { NormalizedEvent } from '../schema/event-bench.ts'
import type { DiscoveryAdapter, DiscoveryPollResult } from './types.ts'

const DEFAULT_QUERY =
  'breach OR ransomware OR cyberattack OR "data leak" OR "data breach" OR hacked OR "unauthorized access"'

function baselineQuery(): string {
  return tryEventBenchContext()?.definition.baselineQuery ?? DEFAULT_QUERY
}

export function createGoogleNewsBaselineDiscoveryAdapter(): DiscoveryAdapter {
  const google = createGoogleNewsRssAdapter()
  return {
    id: 'google_news_rss',
    displayName: 'Google News RSS (event baseline query)',
    requiredEnv: [],
    isConfigured: () => true,
    async poll(sinceIso: string): Promise<DiscoveryPollResult> {
      try {
        const { articles, responseMs } = await google.searchText({ query: baselineQuery(), sinceIso })
        const incidents: NormalizedEvent[] = articles.slice(0, 25).map((article) => ({
          shortDescription: article.title,
          keys: {},
          attributes: {
            sourceDomain: article.sourceDomain,
          },
          citationUrls: [article.url, article.sourceUrl].filter(
            (url): url is string => typeof url === 'string' && url.startsWith('http')
          ),
        }))
        return { status: 'ok', incidents, responseMs, raw: { count: incidents.length } }
      } catch (error) {
        return {
          status: 'skipped_error',
          incidents: [],
          responseMs: 0,
          raw: null,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    },
  }
}

/** @deprecated */
export const createGoogleNewsCyberDiscoveryAdapter = createGoogleNewsBaselineDiscoveryAdapter
