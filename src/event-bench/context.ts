import type { EventDefinition } from '../schema/event-definition.ts'
import type { EventHarnessConfig } from '../schema/event-harness.ts'

export interface EventBenchContext {
  slug: string
  definition: EventDefinition
  harness: EventHarnessConfig
}

let active: EventBenchContext | null = null

export function setEventBenchContext(ctx: EventBenchContext | null): void {
  active = ctx
}

export function getEventBenchContext(): EventBenchContext {
  if (!active) {
    throw new Error('Event bench context not set; call setEventBenchContext before discovery')
  }
  return active
}

export function tryEventBenchContext(): EventBenchContext | null {
  return active
}
