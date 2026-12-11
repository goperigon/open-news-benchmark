import { describe, expect, test } from 'bun:test'

import { loadEventDefinition } from '../src/lib/load-event-definition.ts'
import { keysMatch, normalizeKeyValues, normalizeLabelKey } from '../src/event-bench/keys.ts'

describe('label keys', () => {
  test('Series A and A1 do not match when both present', () => {
    const definition = loadEventDefinition('funding-rounds')
    expect(
      keysMatch(
        definition,
        { companyName: ['acme'], roundSeries: [normalizeLabelKey('Series A')] },
        { companyName: ['acme'], roundSeries: [normalizeLabelKey('Series A1')] }
      )
    ).toBe(false)
  })

  test('missing label does not block org match', () => {
    const definition = loadEventDefinition('funding-rounds')
    expect(
      keysMatch(
        definition,
        { companyName: ['acme'], roundSeries: [] },
        { companyName: ['acme'], roundSeries: [normalizeLabelKey('Series B')] }
      )
    ).toBe(true)
  })

  test('exec-departures normalizes role variants and middle initials/honorifics in personName', () => {
    const definition = loadEventDefinition('exec-departures')
    const monitorKeys = {
      companyName: normalizeKeyValues(definition, 'companyName', 'Ultragenyx Pharmaceutical Inc.'),
      personName: normalizeKeyValues(definition, 'personName', 'Emil D. Kakkis'),
      role: normalizeKeyValues(definition, 'role', 'CEO'),
    }
    const llmKeys = {
      companyName: normalizeKeyValues(definition, 'companyName', 'Ultragenyx Pharmaceutical'),
      personName: normalizeKeyValues(definition, 'personName', 'Dr. Emil Kakkis'),
      role: normalizeKeyValues(definition, 'role', 'Founder, President and CEO'),
    }
    expect(monitorKeys.personName).toEqual(['emilkakkis'])
    expect(llmKeys.personName).toEqual(['emilkakkis'])
    expect(llmKeys.role).toEqual(['ceo'])
    expect(keysMatch(definition, llmKeys, monitorKeys)).toBe(true)
    expect(normalizeKeyValues(definition, 'role', 'Chief Executive Officer')).toEqual(['ceo'])
    expect(normalizeKeyValues(definition, 'role', 'Interim Chief Financial Officer')).toEqual(['cfo'])
  })
})

describe('event definitions', () => {
  test('funding-rounds, ma-deals, and cyber-breach validate', () => {
    expect(loadEventDefinition('funding-rounds').slug).toBe('funding-rounds')
    expect(loadEventDefinition('ma-deals').slug).toBe('ma-deals')
    expect(loadEventDefinition('cyber-breach').slug).toBe('cyber-breach')
  })
})
