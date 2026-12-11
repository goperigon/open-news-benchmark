import type { EventDefinition } from '../schema/event-definition.ts'
import { listCyberClaims } from '../store/cyber-db.ts'

type ClaimRow = ReturnType<typeof listCyberClaims>[number]
import { parseStoredClaim } from './parse-claim.ts'

export function attributeFillRatesForParticipant(
  definition: EventDefinition,
  claims: readonly ClaimRow[],
  participantId: string
): Record<string, number> {
  const mine = claims.filter((c) => c.participant_id === participantId && c.status === 'ran')
  const structured = mine.filter((row) => {
    const parsed = parseStoredClaim(row.normalized_json, definition)
    return parsed && parsed.structured !== false
  })
  const fields = Object.entries(definition.fields).filter(
    ([, field]) => field.role !== 'summary' || field.participantField
  )
  const rates: Record<string, number> = {}
  if (structured.length === 0) {
    for (const [name] of fields) {
      rates[name] = 0
    }
    return rates
  }
  for (const [name, field] of fields) {
    const outName = field.participantField ?? name
    let filled = 0
    for (const row of structured) {
      const parsed = parseStoredClaim(row.normalized_json, definition)
      if (!parsed) {
        continue
      }
      if (field.role === 'summary') {
        if (parsed.shortDescription.trim().length > 0) {
          filled += 1
        }
        continue
      }
      if (field.role === 'eventDate') {
        if (typeof parsed.eventDate === 'string' && parsed.eventDate.trim().length > 0) {
          filled += 1
        }
        continue
      }
      const fromKeys = parsed.keys[outName] ?? parsed.keys[name]
      const fromAttr = parsed.attributes[outName] ?? parsed.attributes[name]
      const hasKey = Array.isArray(fromKeys) && fromKeys.length > 0
      const hasAttr =
        (typeof fromAttr === 'string' && fromAttr.trim().length > 0) ||
        (typeof fromAttr === 'number' && Number.isFinite(fromAttr)) ||
        (Array.isArray(fromAttr) && fromAttr.length > 0)
      if (hasKey || hasAttr) {
        filled += 1
      }
    }
    rates[name] = filled / structured.length
  }
  return rates
}