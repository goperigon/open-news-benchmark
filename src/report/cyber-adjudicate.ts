import type { Database } from 'bun:sqlite'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { resultsDir } from '../lib/paths.ts'
import { listCyberClaims } from '../store/cyber-db.ts'
import { upsertCyberAdjudication } from '../store/cyber-db.ts'

export const CYBER_ADJUDICATION_VERDICTS = ['supported', 'unsupported', 'false'] as const
export type CyberAdjudicationVerdict = (typeof CYBER_ADJUDICATION_VERDICTS)[number]

const VERDICT_SET = new Set<string>(CYBER_ADJUDICATION_VERDICTS)

export function exportAdjudicationCsv(db: Database, runId: string): string {
  const claims = listCyberClaims(db, runId)
  const blindLines = ['claim_id,polled_at,short_description,verdict,reviewer,notes']
  const keyLines = ['claim_id,participant_id']
  for (const row of claims) {
    const parsed = JSON.parse(row.normalized_json) as { shortDescription?: string }
    const desc = (parsed.shortDescription ?? '').replaceAll('"', '""')
    blindLines.push(`${row.id},${row.polled_at},"${desc}",,,`)
    keyLines.push(`${row.id},${row.participant_id}`)
  }
  const blindPath = join(resultsDir(), `cyber-adjudicate-${runId}.csv`)
  const keyPath = join(resultsDir(), `cyber-adjudicate-${runId}-key.csv`)
  writeFileSync(blindPath, `${blindLines.join('\n')}\n`)
  writeFileSync(keyPath, `${keyLines.join('\n')}\n`)
  return blindPath
}

export interface AdjudicationImportResult {
  imported: number
  rejected: number
}

export function importAdjudicationCsv(db: Database, runId: string, csvPath: string): AdjudicationImportResult {
  const text = readFileSync(csvPath, 'utf8')
  const lines = text.split('\n').filter((l) => l.trim().length > 0)
  let imported = 0
  let rejected = 0
  const header = lines[0]?.toLowerCase() ?? ''
  const blindFormat = !header.includes('participant_id')

  for (const line of lines.slice(1)) {
    const parts = parseCsvLine(line)
    const claimId = Number(parts[0])
    const verdictIndex = blindFormat ? 3 : 4
    const reviewerIndex = blindFormat ? 4 : 5
    const notesIndex = blindFormat ? 5 : 6
    const verdict = parts[verdictIndex]?.trim()
    if (!Number.isFinite(claimId) || !verdict) {
      continue
    }
    if (!VERDICT_SET.has(verdict)) {
      rejected += 1
      continue
    }
    upsertCyberAdjudication(db, {
      run_id: runId,
      claim_id: claimId,
      verdict,
      reviewer: parts[reviewerIndex]?.trim() || undefined,
      notes: parts[notesIndex]?.trim() || undefined,
    })
    imported += 1
  }
  return { imported, rejected }
}

function parseCsvLine(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === '"') {
      inQuotes = !inQuotes
      continue
    }
    if (ch === ',' && !inQuotes) {
      out.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  out.push(cur)
  return out
}
