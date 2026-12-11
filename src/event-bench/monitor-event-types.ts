import type { EventDefinition } from '../schema/event-definition.ts'

export function expectedMonitorEventTypes(definition: EventDefinition): string[] {
  const raw = definition.monitor.dataSchema.schema.eventType
  if (typeof raw !== 'object' || raw === null || !('values' in raw)) {
    return []
  }
  const values = raw.values
  return Array.isArray(values) ? values.filter((v): v is string => typeof v === 'string') : []
}

export function monitorEventTypeAllowed(definition: EventDefinition, event: Record<string, unknown>): boolean {
  const allowed = expectedMonitorEventTypes(definition)
  if (allowed.length === 0) {
    return true
  }
  const top = typeof event.eventType === 'string' ? event.eventType : undefined
  if (top && allowed.includes(top)) {
    return true
  }
  if ('data' in event) {
    let data: Record<string, unknown> | null = null
    if (typeof event.data === 'string') {
      try {
        data = JSON.parse(event.data) as Record<string, unknown>
      } catch {
        return false
      }
    } else if (typeof event.data === 'object' && event.data !== null) {
      data = event.data as Record<string, unknown>
    }
    const nested = data && typeof data.eventType === 'string' ? data.eventType : undefined
    if (nested && allowed.includes(nested)) {
      return true
    }
  }
  return false
}
