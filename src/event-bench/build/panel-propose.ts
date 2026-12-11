import { copyFileSync, existsSync, writeFileSync } from 'node:fs'

import { checkPanel } from '../../panel/check.ts'
import { loadEventDefinition, loadEventHarnessConfig } from '../../lib/load-event-definition.ts'
import {
  eventPanelPath,
  eventPanelProposedPath,
  eventPanelReportPath,
} from '../../lib/event-paths.ts'
import type { PanelSource } from '../../schema/panel.ts'

const SEED_FEEDS: Record<string, Partial<PanelSource>> = {
  'businesswire.com': { feedUrl: 'https://feed.businesswire.com/rss/home/?rss=G1QFDERJXkJeGVtTWw==' },
  'prnewswire.com': { feedUrl: 'https://www.prnewswire.com/rss/news-releases-list.rss' },
  'globenewswire.com': { feedUrl: 'https://www.globenewswire.com/RssFeed/orgclass/1/feedTitle/GlobeNewswire%20News' },
  'techcrunch.com': { feedUrl: 'https://techcrunch.com/feed/' },
  'axios.com': { feedUrl: 'https://api.axios.com/feed/' },
  'fortune.com': { feedUrl: 'https://fortune.com/feed/' },
  'finsmes.com': { feedUrl: 'https://www.finsmes.com/feed' },
  'geekwire.com': { feedUrl: 'https://www.geekwire.com/feed/' },
  'siliconangle.com': { feedUrl: 'https://siliconangle.com/feed/' },
  'news.crunchbase.com': { feedUrl: 'https://news.crunchbase.com/feed/' },
  'venturebeat.com': { feedUrl: 'https://venturebeat.com/feed/' },
  'cnbc.com': {
    feedUrl: 'https://www.cnbc.com/id/100003114/device/rss/rss.html',
    sitemapUrl: 'https://www.cnbc.com/sitemap_news.xml',
  },
  'bloomberg.com': { sitemapUrl: 'https://www.bloomberg.com/sitemaps/news/index.xml' },
  'wsj.com': { sitemapUrl: 'https://www.wsj.com/wsjsitemaps/wsj_google_news.xml' },
  'ft.com': { feedUrl: 'https://www.ft.com/rss/home/international' },
  'nytimes.com': {
    feedUrl:
      'https://www.nytimes.com/svc/collections/v1/publish/https://www.nytimes.com/section/business/rss.xml',
    sitemapUrl: 'https://www.nytimes.com/sitemaps/new/news.xml.gz',
  },
  'forbes.com': { feedUrl: 'https://www.forbes.com/business/feed/' },
  'businessinsider.com': { feedUrl: 'https://www.businessinsider.com/rss' },
  'wired.com': {
    feedUrl: 'https://www.wired.com/feed/rss',
    sitemapUrl: 'https://www.wired.com/feed/google-latest-news/sitemap-google-news',
  },
  'reuters.com': {
    feedUrl: 'https://feeds.reuters.com/reuters/businessNews',
    sourceType: 'wire',
  },
}

function seedsForDefinition(seedDomains: string[]): PanelSource[] {
  return seedDomains.map((domain) => {
    const preset = SEED_FEEDS[domain] ?? {}
    return {
      domain,
      sourceType: 'business' as const,
      language: 'en',
      country: 'US',
      ...preset,
    }
  })
}

export async function proposePanel(slug: string): Promise<void> {
  const definition = loadEventDefinition(slug)
  const targetCount = loadEventHarnessConfig().targetPanelSourceCount
  const seedDomains = definition.panel.seedDomains.slice(0, targetCount)
  const candidates = seedsForDefinition(seedDomains)
  const checks = await checkPanel(candidates)
  const ok = checks.filter((row) => row.verdict === 'ok')
  const sources: PanelSource[] = []
  for (const row of ok) {
    const candidate = candidates.find((c) => c.domain === row.domain)
    if (!candidate) {
      continue
    }
    const feedUrl = row.feed?.url ?? candidate.feedUrl
    const sitemapUrl = row.sitemap?.url ?? candidate.sitemapUrl
    if (!feedUrl && !sitemapUrl) {
      continue
    }
    sources.push({
      domain: row.domain,
      sourceType: candidate.sourceType,
      language: candidate.language,
      country: candidate.country,
      feedUrl,
      sitemapUrl,
    })
    if (sources.length >= targetCount) {
      break
    }
  }
  if (sources.length < targetCount) {
    console.warn(
      `[event panel] only ${sources.length} verified sources (target ${targetCount}); review proposal before approve`,
    )
  }
  const panel = {
    schemaVersion: 1 as const,
    registeredAt: new Date().toISOString(),
    description: `Proposed panel for ${definition.displayName}. Review before approve.`,
    sources,
  }
  writeFileSync(eventPanelProposedPath(slug), `${JSON.stringify(panel, null, 2)}\n`, 'utf8')
  const reportLines = [
    `# Panel proposal: ${definition.displayName}`,
    '',
    `OK sources: ${sources.length} / ${candidates.length}`,
    '',
    ...checks.map(
      (row) => `- ${row.domain}: ${row.verdict} (feed ${row.feed?.usable ? 'ok' : '—'}, sitemap ${row.sitemap?.usable ? 'ok' : '—'})`
    ),
    '',
    'Approve with: `bench event panel approve --type ' + slug + '`',
  ]
  writeFileSync(eventPanelReportPath(slug), reportLines.join('\n'), 'utf8')
  console.log(`[event panel] proposed ${sources.length} sources -> ${eventPanelProposedPath(slug)}`)
}

export function approvePanel(slug: string): void {
  if (!existsSync(eventPanelProposedPath(slug))) {
    throw new Error(`Missing ${eventPanelProposedPath(slug)}; run event panel propose first`)
  }
  copyFileSync(eventPanelProposedPath(slug), eventPanelPath(slug))
}
