import type { Database } from 'bun:sqlite'

import type { EventDefinition } from '../schema/event-definition.ts'
import { CYBER_SMOKE_PARTICIPANT_IDS, verifyCyberSmoke } from '../cyber/verify-smoke.ts'
import { verifyRssMatcherSanity, type EventPlumbingVerification } from './verify-plumbing.ts'

export const EVENT_SMOKE_PARTICIPANT_IDS = CYBER_SMOKE_PARTICIPANT_IDS

export function verifyEventSmoke(
  db: Database,
  runId: string,
  definition?: EventDefinition
): EventPlumbingVerification {
  const base = verifyCyberSmoke(db, runId)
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
