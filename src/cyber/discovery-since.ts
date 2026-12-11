import type { DiscoveryAdapter } from '../discovery/types.ts'

export function discoverySinceIso(
  adapter: Pick<DiscoveryAdapter, 'rollingLookback'>,
  lastPollIso: string | undefined,
  cycleStartMs: number,
  intervalMs: number,
  trackingWindowMs: number
): string {
  if (adapter.rollingLookback) {
    return new Date(cycleStartMs - trackingWindowMs).toISOString()
  }
  return lastPollIso ?? new Date(cycleStartMs - intervalMs).toISOString()
}
