import { describe, expect, test } from 'bun:test'

import { monitorEventTypeAllowed } from '../src/event-bench/monitor-event-types.ts'
import { parseMonitorEventsFromPayload } from '../src/discovery/perigon-monitor.ts'
import { loadEventDefinition } from '../src/lib/load-event-definition.ts'

describe('monitor eventType filter', () => {
  test('rejects cyber events for funding definition', () => {
    const definition = loadEventDefinition('funding-rounds')
    const payload = {
      data: [
        {
          eventType: 'CYBERSECURITY_BREACH',
          data: { affectedOrganizationName: ['Acme'], discoveryDate: '2026-01-01' },
        },
        {
          eventType: 'MA_DEAL',
          data: {
            companyName: 'Acme',
            announcedDate: '2026-01-01',
            hqCountry: 'US',
            shortDescription: 'Acquired Acme.',
          },
        },
        {
          eventType: 'FUNDING_ROUND',
          data: {
            companyName: 'Beta',
            announcedDate: '2026-01-02',
            hqCountry: 'US',
            shortDescription: 'Raised seed.',
          },
        },
      ],
    }
    const { incidents, skippedWrongEventType } = parseMonitorEventsFromPayload(definition, payload)
    expect(skippedWrongEventType).toBe(2)
    expect(incidents.length).toBe(1)
    expect(monitorEventTypeAllowed(definition, { eventType: 'FUNDING_ROUND' })).toBe(true)
    expect(monitorEventTypeAllowed(definition, { eventType: 'CYBERSECURITY_BREACH' })).toBe(false)
  })
})
