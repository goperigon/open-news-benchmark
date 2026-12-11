import { describe, expect, test } from 'bun:test'

import { loadEventHarnessConfig, loadEventPanel } from '../src/lib/load-event-definition.ts'

describe('event panel size', () => {
  test('event type panels match harness targetPanelSourceCount', () => {
    const target = loadEventHarnessConfig().targetPanelSourceCount
    expect(target).toBe(20)
    for (const slug of ['funding-rounds', 'ma-deals', 'cyber-breach'] as const) {
      const panel = loadEventPanel(slug)
      expect(panel.sources).toHaveLength(target)
    }
  })
})
