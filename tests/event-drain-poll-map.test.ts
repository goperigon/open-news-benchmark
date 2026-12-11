import { describe, expect, test } from 'bun:test'

import { lastPollByParticipantFromDb } from '../src/event-bench/drain-run.ts'
import { initCyberSchema, insertCyberPoll } from '../src/store/cyber-db.ts'
import { insertRun, openDatabase } from '../src/store/db.ts'

describe('event drain poll map', () => {
  test('lastPollByParticipantFromDb keeps latest polled_at per participant', () => {
    const db = openDatabase(':memory:')
    initCyberSchema(db)
    const runId = 'test-drain'
    insertRun(db, {
      id: runId,
      suite_id: 'event:funding-rounds',
      started_at: new Date().toISOString(),
      panel_hash: 'x',
      config_hash: 'x',
      harness_git_sha: 'x',
      region: 'test',
    })
    insertCyberPoll(db, {
      run_id: runId,
      participant_id: 'openai_websearch',
      polled_at: '2026-01-01T00:00:00.000Z',
      status: 'ran',
      claim_count: 0,
      response_ms: 1,
    })
    insertCyberPoll(db, {
      run_id: runId,
      participant_id: 'openai_websearch',
      polled_at: '2026-01-02T00:00:00.000Z',
      status: 'ran',
      claim_count: 0,
      response_ms: 1,
    })
    const map = lastPollByParticipantFromDb(db, runId)
    expect(map.get('openai_websearch')).toBe('2026-01-02T00:00:00.000Z')
  })
})