import { describe, expect, test } from 'bun:test'

import { normalizeFromMonitorEvent } from '../src/event-bench/claim-normalize.ts'
import { loadEventDefinition } from '../src/lib/load-event-definition.ts'

describe('funding monitor normalize', () => {
  test('maps company and round', () => {
    const definition = loadEventDefinition('funding-rounds')
    const events = normalizeFromMonitorEvent(
      definition,
      {
        companyName: 'Acme Robotics',
        roundSeries: 'Series B',
        announcedDate: '2026-11-01',
        hqCountry: 'US',
        shortDescription: 'Acme Robotics raised Series B.',
      },
      [{ url: 'https://example.com/acme', publishedAt: '2026-11-01T14:00:00.000Z' }]
    )
    expect(events).toHaveLength(1)
    expect(events[0]?.keys.companyName).toContain('acmerobotics')
    expect(events[0]?.keys.roundSeries?.[0]).toBe('seriesb')
    expect(events[0]?.articlePublishedAt).toBe('2026-11-01T14:00:00.000Z')
  })
})
