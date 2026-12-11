import { normalizeUrl } from '../matching/normalize-url.ts'
import { orgKeysFromNames, orgKeysMatch } from './org-normalize.ts'
import { f1Score, wilsonSuccessInterval } from './precision-math.ts'

export interface PoolUnitInput {
  unitId: string
  participantId: string
  stratum: 'matched' | 'unmatched'
  matchedIncidentId: number | null
  organizations: string[]
  citationUrls: string[]
}

export interface PooledRecallRow {
  participantId: string
  pooledUniverseCount: number
  foundCount: number
  recallRate: number | null
  wilson95: [number, number] | null
  f1: number | null
  precisionRate: number | null
  estimatedRealNotInMonitor: number | null
}

interface EventCluster {
  id: string
  incidentId: number | null
  urls: Set<string>
  orgKeys: Set<string>
  units: PoolUnitInput[]
  participants: Set<string>
}

function unitNormalizedUrls(urls: readonly string[]): string[] {
  const out: string[] = []
  for (const raw of urls) {
    const normalized = normalizeUrl(raw)
    if (normalized) {
      out.push(normalized)
    }
  }
  return out
}

function findOrCreateCluster(clusters: EventCluster[], unit: PoolUnitInput): EventCluster {
  if (unit.matchedIncidentId !== null) {
    const existing = clusters.find((c) => c.incidentId === unit.matchedIncidentId)
    if (existing) {
      return existing
    }
    const created: EventCluster = {
      id: `incident:${unit.matchedIncidentId}`,
      incidentId: unit.matchedIncidentId,
      urls: new Set(),
      orgKeys: new Set(),
      units: [],
      participants: new Set(),
    }
    clusters.push(created)
    return created
  }

  const urls = unitNormalizedUrls(unit.citationUrls)
  const orgKeys = orgKeysFromNames(unit.organizations)

  for (const cluster of clusters) {
    if (urls.some((u) => cluster.urls.has(u))) {
      return cluster
    }
  }
  if (orgKeys.length > 0) {
    for (const cluster of clusters) {
      if (cluster.orgKeys.size > 0 && orgKeysMatch(orgKeys, [...cluster.orgKeys])) {
        return cluster
      }
    }
  }

  const key = urls[0] ? `url:${urls[0]}` : orgKeys[0] ? `org:${orgKeys[0]}` : `unit:${unit.unitId}`
  const created: EventCluster = {
    id: key,
    incidentId: null,
    urls: new Set(),
    orgKeys: new Set(),
    units: [],
    participants: new Set(),
  }
  clusters.push(created)
  return created
}

function clusterValidityWeight(
  cluster: EventCluster,
  verdicts: ReadonlyMap<string, 'supported' | 'unsupported' | 'false'>,
  stratumValidRate: ReadonlyMap<string, number>
): number {
  let hasSupported = false
  let hasGradedBad = false
  for (const unit of cluster.units) {
    const verdict = verdicts.get(unit.unitId)
    if (verdict === 'supported') {
      hasSupported = true
      break
    }
    if (verdict === 'unsupported' || verdict === 'false') {
      hasGradedBad = true
    }
  }
  if (hasSupported) {
    return 1
  }
  if (hasGradedBad) {
    return 0
  }
  let best = 0
  let foundRate = false
  for (const unit of cluster.units) {
    const rate = stratumValidRate.get(`${unit.participantId}|${unit.stratum}`)
    if (rate !== undefined) {
      foundRate = true
      best = Math.max(best, rate)
    }
  }
  return foundRate ? best : 0
}

/**
 * Stratified-precision-weighted cross-arm pooled-union recall.
 * Deduplicates all arms' unique units (including reparsed prose and monitor incidents) into
 * canonical event clusters, uses exact graded verdicts where available and stratum validity rates
 * for ungraded clusters, and computes Recall, Wilson 95% CI, and F1 for every arm equally.
 */
export function buildPooledRecall(
  units: readonly PoolUnitInput[],
  verdicts: ReadonlyMap<string, 'supported' | 'unsupported' | 'false'>,
  stratumValidRate: ReadonlyMap<string, number>,
  perParticipantPrecisionRate: ReadonlyMap<string, number | null>,
  perParticipantEstimatedRealUnmatched: ReadonlyMap<string, number | null>
): PooledRecallRow[] {
  const clusters: EventCluster[] = []
  const participants = new Set<string>()

  // Insert matched units first so unmatched units from other arms can merge onto their URL/org keys.
  const ordered = [
    ...units.filter((u) => u.matchedIncidentId !== null),
    ...units.filter((u) => u.matchedIncidentId === null),
  ]

  for (const unit of ordered) {
    participants.add(unit.participantId)
    const cluster = findOrCreateCluster(clusters, unit)
    cluster.units.push(unit)
    cluster.participants.add(unit.participantId)
    for (const url of unitNormalizedUrls(unit.citationUrls)) {
      cluster.urls.add(url)
    }
    for (const key of orgKeysFromNames(unit.organizations)) {
      cluster.orgKeys.add(key)
    }
  }

  const weights = clusters.map((cluster) => ({
    cluster,
    weight: clusterValidityWeight(cluster, verdicts, stratumValidRate),
  }))

  const universeRaw = weights.reduce((sum, entry) => sum + entry.weight, 0)
  const pooledUniverseCount = Math.round(universeRaw)

  const out: PooledRecallRow[] = []
  for (const participantId of [...participants].sort()) {
    const foundRaw = weights
      .filter((entry) => entry.cluster.participants.has(participantId))
      .reduce((sum, entry) => sum + entry.weight, 0)
    const foundCount = Math.min(pooledUniverseCount, Math.round(foundRaw))
    const recallRate = pooledUniverseCount > 0 ? foundCount / pooledUniverseCount : null
    const wilson95 =
      recallRate === null || pooledUniverseCount === 0
        ? null
        : (wilsonSuccessInterval(foundCount, pooledUniverseCount).map((v) => Math.round(v * 1000) / 10) as [
            number,
            number,
          ])
    const precisionPct = perParticipantPrecisionRate.get(participantId) ?? null
    const precisionFrac = precisionPct === null ? null : precisionPct / 100
    const f1 = f1Score(precisionFrac, recallRate)

    out.push({
      participantId,
      pooledUniverseCount,
      foundCount,
      recallRate: recallRate === null ? null : Math.round(recallRate * 1000) / 10,
      wilson95,
      f1: f1 === null ? null : Math.round(f1 * 1000) / 10,
      precisionRate: precisionPct,
      estimatedRealNotInMonitor: perParticipantEstimatedRealUnmatched.get(participantId) ?? null,
    })
  }
  return out
}
