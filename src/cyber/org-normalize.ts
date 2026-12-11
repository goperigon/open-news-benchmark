const GENERIC = new Set([
  'unknown',
  'unnamed',
  'undisclosed',
  'various',
  'multiple',
  'unidentified',
  'na',
  'none',
  'company',
])

export function normalizeOrgName(name: string): string {
  let s = name.toLowerCase().trim()
  s = s.replace(/\b(inc|corp|corporation|ltd|llc|plc|co|company|group|the)\b/g, ' ')
  s = s.replace(/[^a-z0-9]+/g, '')
  return s
}

export function orgKeysFromNames(names: readonly string[]): string[] {
  const keys = new Set<string>()
  for (const name of names) {
    const key = normalizeOrgName(name)
    if (key.length >= 3 && !GENERIC.has(key)) {
      keys.add(key)
    }
  }
  return [...keys]
}

export function orgKeysOverlap(a: readonly string[], b: readonly string[]): boolean {
  const setB = new Set(b)
  return a.some((k) => setB.has(k))
}

/** Equal keys, or one contains the other when both are long enough to be a name. */
export function orgKeysMatch(a: readonly string[], b: readonly string[]): boolean {
  if (orgKeysOverlap(a, b)) {
    return true
  }
  for (const left of a) {
    for (const right of b) {
      if (left.length >= 8 && right.length >= 8 && (left.includes(right) || right.includes(left))) {
        return true
      }
    }
  }
  return false
}

export function textMentionsOrg(text: string, orgName: string): boolean {
  const name = orgName.trim()
  if (name.length < 4) {
    return false
  }
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`\\b${escaped}\\b`, 'i').test(text)
}
