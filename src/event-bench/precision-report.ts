import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { resultsDir } from '../lib/paths.ts'

export interface PrecisionParticipantRow {
  participantId: string
  uniqueClaims: number
  gradedInSample: number
  unresolvedCount?: number
  badClaimsPer100Weighted: number | null
  precisionRate: number | null
  sampleWilson95: [number, number]
  estimatedRealEventsNotInMonitorSet: number | null
}

export interface PooledRecallReportRow {
  participantId: string
  pooledUniverseCount: number
  foundCount: number
  recallRate: number | null
  wilson95: [number, number] | null
  f1: number | null
  precisionRate: number | null
  estimatedRealNotInMonitor: number | null
}

export interface PrecisionReportFile {
  runId: string
  eventTypeSlug?: string
  generatedAt: string
  perParticipant: PrecisionParticipantRow[]
  pooledRecall?: PooledRecallReportRow[]
}

export function readPrecisionReport(runId: string): PrecisionReportFile | null {
  const path = join(resultsDir(), 'precision', runId, 'report.json')
  if (!existsSync(path)) {
    return null
  }
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as PrecisionReportFile
  } catch {
    return null
  }
}