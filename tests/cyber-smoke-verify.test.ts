import { describe, expect, test } from 'bun:test'

import { CYBER_SMOKE_PARTICIPANT_IDS, verifyCyberSmoke } from '../src/cyber/verify-smoke.ts'
import { allDiscoveryAdapters } from '../src/discovery/registry.ts'
import { initCyberSchema, insertCyberPoll } from '../src/store/cyber-db.ts'
import { finishRun, insertRun, openDatabase } from '../src/store/db.ts'

function seedFinishedRun(db: ReturnType<typeof openDatabase>, runId: string): void {
  initCyberSchema(db)
  insertRun(db, {
    id: runId,
    suite_id: 'cyber-breach',
    started_at: new Date().toISOString(),
    panel_hash: 'test',
    config_hash: 'test',
    harness_git_sha: 'test',
    region: 'test',
  })
  finishRun(db, runId, new Date().toISOString())
}

describe('verifyCyberSmoke', () => {
  test('registry matches official smoke lineup without perigon_search', () => {
    const ids = allDiscoveryAdapters()
      .map((adapter) => adapter.id)
      .sort()
    expect(ids).toEqual([...CYBER_SMOKE_PARTICIPANT_IDS].sort())
  })

  test('requires MCP arms when full LLM and Perigon credentials are set', () => {
    const priorOpenAi = process.env.OPENAI_API_KEY
    const priorAnthropic = process.env.ANTHROPIC_API_KEY
    const priorPerigon = process.env.PERIGON_API_KEY
    process.env.OPENAI_API_KEY = 'test-openai'
    process.env.ANTHROPIC_API_KEY = 'test-anthropic'
    process.env.PERIGON_API_KEY = 'test-perigon'
    delete process.env.PERIGON_MCP_API_KEY

    try {
      const db = openDatabase(':memory:')
      const runId = 'smoke-mcp-required'
      seedFinishedRun(db, runId)
      insertCyberPoll(db, {
        run_id: runId,
        participant_id: 'google_news_rss',
        polled_at: new Date().toISOString(),
        status: 'ran',
        claim_count: 1,
        response_ms: 100,
      })
      const result = verifyCyberSmoke(db, runId)
      expect(result.ok).toBe(false)
      expect(result.issues.some((issue) => issue.includes('openai_perigon_mcp'))).toBe(true)
      expect(result.issues.some((issue) => issue.includes('anthropic_perigon_mcp'))).toBe(true)
    } finally {
      if (priorOpenAi === undefined) {
        delete process.env.OPENAI_API_KEY
      } else {
        process.env.OPENAI_API_KEY = priorOpenAi
      }
      if (priorAnthropic === undefined) {
        delete process.env.ANTHROPIC_API_KEY
      } else {
        process.env.ANTHROPIC_API_KEY = priorAnthropic
      }
      if (priorPerigon === undefined) {
        delete process.env.PERIGON_API_KEY
      } else {
        process.env.PERIGON_API_KEY = priorPerigon
      }
    }
  })
})
