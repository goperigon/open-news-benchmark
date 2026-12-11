import type { NormalizedEvent } from '../schema/event-bench.ts'

export type DiscoveryPollStatus = 'ok' | 'skipped_missing_key' | 'skipped_error'

export interface DiscoveryPollResult {
  status: DiscoveryPollStatus
  incidents: NormalizedEvent[]
  responseMs: number
  raw: unknown
  error?: string
}

export interface DiscoveryAdapter {
  id: string
  displayName: string
  requiredEnv: readonly string[]
  /** When true, lookback is `trackingWindowMs` ending at round start, not since last poll. */
  rollingLookback?: boolean
  isConfigured(): boolean
  poll(sinceIso: string): Promise<DiscoveryPollResult>
}
