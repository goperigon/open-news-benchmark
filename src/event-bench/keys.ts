import type { EventDefinition } from '../schema/event-definition.ts'
import type { NormalizedEvent } from '../schema/event-bench.ts'
import { orgKeysFromNames, orgKeysMatch, textMentionsOrg } from './org-normalize.ts'

const PERSON_AFFICES = new Set(['dr', 'mr', 'ms', 'mrs', 'jr', 'sr', 'ii', 'iii', 'iv'])

export function normalizeLabelKey(label: string): string {
  return label
    .toLowerCase()
    .trim()
    .replace(/\b(round|funding|extension|close)\b/g, '')
    .replace(/[^a-z0-9]+/g, '')
}

export function normalizeRoleLabel(label: string): string {
  const lower = label.toLowerCase().trim()
  const hasCeo = /\bceo\b/.test(lower) || /chief\s*executive/.test(lower)
  const hasCfo = /\bcfo\b/.test(lower) || /chief\s*financial/.test(lower)
  if (hasCeo && !hasCfo) {
    return 'ceo'
  }
  if (hasCfo && !hasCeo) {
    return 'cfo'
  }
  return normalizeLabelKey(label)
}

export function normalizePersonLabel(label: string): string {
  const tokens = (label.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((t) => !PERSON_AFFICES.has(t))
  if (tokens.length >= 3) {
    const first = tokens[0]!
    const last = tokens[tokens.length - 1]!
    const middle = tokens.slice(1, -1).filter((t) => t.length > 1)
    return [first, ...middle, last].join('')
  }
  return tokens.join('')
}

export function keyFieldNames(definition: EventDefinition): string[] {
  return Object.entries(definition.fields)
    .filter(([, field]) => field.role === 'key')
    .map(([name]) => name)
}

export function normalizeKeyValues(definition: EventDefinition, fieldName: string, raw: unknown): string[] {
  const field = definition.fields[fieldName]
  if (!field) {
    return []
  }
  const values = arrayify(raw)
  if (field.kind === 'org') {
    return orgKeysFromNames(values)
  }
  if (field.kind === 'label') {
    const normalize =
      fieldName === 'role'
        ? normalizeRoleLabel
        : fieldName === 'personName'
          ? normalizePersonLabel
          : normalizeLabelKey
    return values.map(normalize).filter((k) => k.length >= 1)
  }
  return values.map((v) => v.toLowerCase().replace(/[^a-z0-9]+/g, '')).filter((k) => k.length >= 2)
}

export function keysForEvent(definition: EventDefinition, incident: NormalizedEvent): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const name of keyFieldNames(definition)) {
    const fromIncident = incident.keys[name]
    if (fromIncident && fromIncident.length > 0) {
      out[name] = fromIncident
    }
  }
  return out
}

export function flatOrgKeysForMatching(definition: EventDefinition, keys: Record<string, string[]>): string[] {
  const orgFields = Object.entries(definition.fields).filter(([, f]) => f.role === 'key' && f.kind === 'org')
  const combined: string[] = []
  for (const [name] of orgFields) {
    combined.push(...(keys[name] ?? []))
  }
  return [...new Set(combined)]
}

export function labelKeys(definition: EventDefinition, keys: Record<string, string[]>): string[] {
  const labelFields = Object.entries(definition.fields).filter(([, f]) => f.role === 'key' && f.kind === 'label')
  const combined: string[] = []
  for (const [name] of labelFields) {
    const raw = keys[name] ?? []
    combined.push(...(name === 'role' ? raw.map(normalizeRoleLabel) : raw))
  }
  return [...new Set(combined)]
}

export function orgKeysMatchHeuristic(
  definition: EventDefinition,
  claimKeys: Record<string, string[]>,
  eventKeys: Record<string, string[]>
): boolean {
  const claimOrg = flatOrgKeysForMatching(definition, claimKeys)
  const eventOrg = flatOrgKeysForMatching(definition, eventKeys)
  return claimOrg.length > 0 && eventOrg.length > 0 && orgKeysMatch(claimOrg, eventOrg)
}

export function keysMatch(
  definition: EventDefinition,
  claimKeys: Record<string, string[]>,
  eventKeys: Record<string, string[]>
): boolean {
  const claimOrg = flatOrgKeysForMatching(definition, claimKeys)
  const eventOrg = flatOrgKeysForMatching(definition, eventKeys)
  if (claimOrg.length > 0 && eventOrg.length > 0 && !orgKeysMatch(claimOrg, eventOrg)) {
    return false
  }
  if (claimOrg.length === 0 && eventOrg.length > 0) {
    return false
  }

  const claimLabels = labelKeys(definition, claimKeys)
  const eventLabels = labelKeys(definition, eventKeys)
  if (claimLabels.length > 0 && eventLabels.length > 0) {
    const claimSet = new Set(claimLabels)
    const eventSet = new Set(eventLabels)
    for (const c of claimSet) {
      for (const e of eventSet) {
        if (c === e) {
          return true
        }
      }
    }
    return false
  }
  return claimOrg.length > 0 && eventOrg.length > 0
}

export function claimMentionsEventOrgs(
  definition: EventDefinition,
  claimText: string,
  displayNames: readonly string[]
): boolean {
  for (const name of displayNames) {
    if (textMentionsOrg(claimText, name)) {
      return true
    }
  }
  return false
}

export function incidentDedupeKey(definition: EventDefinition, keys: Record<string, string[]>, timeIso: string): string {
  const parts = keyFieldNames(definition)
    .map((name) => (keys[name] ?? []).sort().join('|'))
    .join('::')
  return `${parts}@${timeIso}`
}

export function parseStoredKeysJson(raw: string | undefined): Record<string, string[]> {
  if (!raw) {
    return {}
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null) {
      return {}
    }
    const out: Record<string, string[]> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (Array.isArray(value)) {
        out[key] = value.filter((item): item is string => typeof item === 'string')
      }
    }
    return out
  } catch {
    return {}
  }
}

function arrayify(raw: unknown): string[] {
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return [raw.trim()]
  }
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((s) => s.trim())
  }
  return []
}
