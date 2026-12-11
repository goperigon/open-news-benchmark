import { describe, expect, test } from 'bun:test'

import { verifyCyberPlumbing } from '../src/cyber/verify-plumbing.ts'
import type { DiscoveryAdapter } from '../src/discovery/types.ts'
import { initCyberSchema, insertCyberClaim, insertCyberPoll } from '../src/store/cyber-db.ts'
import { finishRun, insertRun, openDatabase } from '../src/store/db.ts'

function stubAdapter(id: string, configured: boolean): DiscoveryAdapter {
  return {
    id,
    displayName: id,
    requiredEnv: [],
    isConfigured: () => configured,
    poll: async () => ({ status: 'ok', incidents: [], responseMs: 0, raw: null }),
  }
}

function seedRun(db: ReturnType<typeof openDatabase>, runId: string, finished: boolean): void {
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
  if (finished) {
    finishRun(db, runId, new Date().toISOString())
  }
}

describe('verifyCyberPlumbing', () => {
  test('flags missing runs and forbidden participants', () => {
    const db = openDatabase(':memory:')
    const missing = verifyCyberPlumbing(db, 'nope', [])
    expect(missing.ok).toBe(false)
    expect(missing.issues[0]).toContain('Run not found')

    const runId = 'run-plumbing'
    seedRun(db, runId, true)
    insertCyberPoll(db, {
      run_id: runId,
      participant_id: 'perigon_search',
      polled_at: new Date().toISOString(),
      status: 'ran',
      claim_count: 0,
      response_ms: 1,
    })
    const forbidden = verifyCyberPlumbing(db, runId, [stubAdapter('google_news_rss', true)])
    expect(forbidden.ok).toBe(false)
    expect(forbidden.issues.some((issue) => issue.includes('perigon_search'))).toBe(true)
  })

  test('requires configured participants to poll successfully', () => {
    const db = openDatabase(':memory:')
    const runId = 'run-ok'
    seedRun(db, runId, true)
    insertCyberPoll(db, {
      run_id: runId,
      participant_id: 'google_news_rss',
      polled_at: new Date().toISOString(),
      status: 'ran',
      claim_count: 2,
      response_ms: 100,
    })
    const ok = verifyCyberPlumbing(db, runId, [stubAdapter('google_news_rss', true)])
    expect(ok.ok).toBe(true)
    expect(ok.ranParticipants).toEqual(['google_news_rss'])
  })

  test('rejects non-allowlisted MCP tools in stored audit', () => {
    const db = openDatabase(':memory:')
    const runId = 'run-mcp'
    seedRun(db, runId, true)
    insertCyberPoll(db, {
      run_id: runId,
      participant_id: 'openai_perigon_mcp',
      polled_at: new Date().toISOString(),
      status: 'ran',
      claim_count: 1,
      response_ms: 1000,
    })
    insertCyberClaim(db, {
      run_id: runId,
      participant_id: 'openai_perigon_mcp',
      polled_at: new Date().toISOString(),
      external_id: '0',
      payload_json: JSON.stringify({
        mcp: { audit: [{ name: 'list_monitors' }] },
      }),
      normalized_json: '{}',
      response_ms: 1000,
      status: 'ran',
    })
    const result = verifyCyberPlumbing(db, runId, [stubAdapter('openai_perigon_mcp', true)])
    expect(result.ok).toBe(false)
    expect(result.issues.some((issue) => issue.includes('list_monitors'))).toBe(true)
  })

  test('flags silent provider model mismatch against requested env model', () => {
    const prior = process.env.GEMINI_CYBER_MODEL
    process.env.GEMINI_CYBER_MODEL = 'gemini-2.5-pro'
    try {
      const db = openDatabase(':memory:')
      const runId = 'run-model-drift'
      seedRun(db, runId, true)
      insertCyberPoll(db, {
        run_id: runId,
        participant_id: 'gemini_grounded',
        polled_at: new Date().toISOString(),
        status: 'ran',
        claim_count: 1,
        response_ms: 500,
      })
      insertCyberClaim(db, {
        run_id: runId,
        participant_id: 'gemini_grounded',
        polled_at: new Date().toISOString(),
        external_id: '0',
        payload_json: JSON.stringify({ modelVersion: 'gemini-3.8-flash' }),
        normalized_json: '{}',
        response_ms: 500,
        status: 'ran',
      })
      const result = verifyCyberPlumbing(db, runId, [stubAdapter('gemini_grounded', true)])
      expect(result.ok).toBe(false)
      expect(result.issues.some((issue) => issue.includes('gemini-3.8-flash'))).toBe(true)
    } finally {
      if (prior === undefined) {
        delete process.env.GEMINI_CYBER_MODEL
      } else {
        process.env.GEMINI_CYBER_MODEL = prior
      }
    }
  })
})
