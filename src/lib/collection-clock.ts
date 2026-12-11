export type CollectionStopReason = 'target_reached' | 'time_ceiling' | 'manual_stop'

export interface CollectionClock {
  stopMs: number | null
  stopReason: CollectionStopReason | null
}

export function cyberEffectiveEndsAt(
  clock: CollectionClock,
  maxEndsAt: number,
  trackingWindowMs: number
): number {
  return clock.stopMs === null ? maxEndsAt : clock.stopMs + trackingWindowMs
}

export function isCyberDraining(clock: CollectionClock, nowMs: number = Date.now()): boolean {
  return clock.stopMs !== null && nowMs >= clock.stopMs
}
