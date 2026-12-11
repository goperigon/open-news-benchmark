import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Database } from 'bun:sqlite'

import type { EventDefinition } from '../schema/event-definition.ts'
import { orgKeysMatchHeuristic, parseStoredKeysJson } from './keys.ts'
import { consensusSameEvent, matchJudgeConfigured } from './match-judge.ts'
import { findMatchingIncidents } from './matcher.ts'
import { parseStoredClaim } from './parse-claim.ts'
import { isVerifiableCitationUrl, verifyCitationUrl } from './url-verifier.ts'
import type { NormalizedEvent } from '../schema/event-bench.ts'
import { listCyberClaims, listCyberIncidents, upsertCyberFinding } from '../store/cyber-db.ts'
import { resultsDir } from '../lib/paths.ts'

const MONITOR_PARTICIPANT = 'perigon_monitor'

async function claimHasVerifiedUrl(claim: NormalizedEvent): Promise<boolean> {
  const urls = claim.citationUrls.filter(isVerifiableCitationUrl)
  if (urls.length === 0) {
    return false
  }
  for (const url of urls.slice(0, 2)) {
    if ((await verifyCitationUrl(url)) === 'ok') {
      return true
    }
  }
  return false
}

export async function runEventJudge(db: Database, runId: string, definition: EventDefinition): Promise<string> {
  const incidents = listCyberIncidents(db, runId).filter((row) => row.pooled === 0)
  const existingFindings = new Set(
    (
      db
        .prepare(`SELECT incident_id, participant_id FROM cyber_findings WHERE run_id = ?`)
        .all(runId) as Array<{ incident_id: number; participant_id: string }>
    ).map((row) => `${row.participant_id}:${row.incident_id}`)
  )

  const rows: string[] = ['claim_id,participant_id,incident_id,decision,method']
  let judged = 0
  const useLlm = matchJudgeConfigured()
  if (!useLlm) {
    console.warn('[event judge] OPENAI_API_KEY and ANTHROPIC_API_KEY required for two-model judge; skipping leftovers')
  }

  const claims = listCyberClaims(db, runId).filter(
    (row) => row.participant_id !== MONITOR_PARTICIPANT && row.status === 'ran'
  )

  for (const claimRow of claims) {
    const claim = parseStoredClaim(claimRow.normalized_json, definition)
    if (!claim || claim.structured === false) {
      continue
    }
    const claimMs = Date.parse(claimRow.polled_at)
    if (Number.isNaN(claimMs)) {
      continue
    }
    if (!(await claimHasVerifiedUrl(claim))) {
      continue
    }
    const deterministic = findMatchingIncidents(
      definition,
      incidents,
      claim,
      claimMs,
      72 * 60 * 60 * 1000
    )
    if (deterministic.length > 0) {
      continue
    }
    const claimKeys = claim.keys
    for (const incident of incidents) {
      const key = `${claimRow.participant_id}:${incident.id}`
      if (existingFindings.has(key)) {
        continue
      }
      const eventKeys = parseStoredKeysJson(incident.keys_json)
      if (!orgKeysMatchHeuristic(definition, claimKeys, eventKeys)) {
        continue
      }
      const delta = Math.abs(claimMs - Date.parse(incident.first_seen_at))
      if (delta > 72 * 60 * 60 * 1000) {
        continue
      }
      let accept = false
      let method = 'heuristic'
      if (useLlm) {
        const consensus = await consensusSameEvent(definition, claim, incident)
        if (consensus === true) {
          accept = true
          method = 'judge'
        }
      }
      if (!accept) {
        rows.push(`${claimRow.id},${claimRow.participant_id},${incident.id},reject,${method}`)
        continue
      }
      const timeToFind = Math.max(0, claimMs - Date.parse(incident.first_seen_at))
      upsertCyberFinding(db, {
        run_id: runId,
        incident_id: incident.id,
        participant_id: claimRow.participant_id,
        first_found_at: claimRow.polled_at,
        time_to_find_ms: timeToFind,
        claim_id: claimRow.id,
        match_method: 'judge',
      })
      existingFindings.add(key)
      judged += 1
      rows.push(`${claimRow.id},${claimRow.participant_id},${incident.id},accept,${method}`)
    }
  }

  const outPath = join(resultsDir(), `${runId}-judge-decisions.csv`)
  writeFileSync(outPath, rows.join('\n'), 'utf8')
  console.log(`[event judge] added ${judged} judge findings`)
  return outPath
}
