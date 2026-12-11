import type { CyberBreachSuiteResult } from '../schema/results.ts'

type CyberProvider = CyberBreachSuiteResult['providers'][number]

/** Incident count is the denominator, so this is the integer number of catches. */
export function caughtIncidentCount(incidentCount: number, neverFoundShare: number): number {
  if (incidentCount <= 0) {
    return 0
  }
  const caught = Math.round((1 - neverFoundShare) * incidentCount)
  return Math.min(incidentCount, Math.max(0, caught))
}

/**
 * Monitor count minus the number each other participant caught.
 * The monitor defined the set, so this is the size of the gap, not a second recall score.
 */
export function buildCyberDifferential(providers: readonly CyberProvider[]): string {
  const monitor = providers.find((provider) => provider.id === 'perigon_monitor')
  if (!monitor?.metrics || monitor.status !== 'ran') {
    return 'The difference versus other systems is undefined because the monitor did not complete a poll.'
  }
  const incidentCount = monitor.metrics.incidentCount
  if (incidentCount === 0) {
    return 'The monitor emitted no events, so the difference versus other systems is undefined.'
  }
  const sentences = providers
    .filter((provider) => provider.id !== 'perigon_monitor')
    .map((provider) => {
      if (provider.status !== 'ran' || !provider.metrics) {
        return `The difference versus ${provider.displayName} is undefined because that participant did not complete a poll.`
      }
      const caught = caughtIncidentCount(incidentCount, provider.metrics.neverFoundShare)
      const more = incidentCount - caught
      return `Perigon Monitors found ${more} more than ${provider.displayName}, which caught ${caught} of ${incidentCount}.`
    })
  return sentences.join(' ')
}

export interface EventComparisonNoun {
  singular: string
  plural: string
}

/** Plain-language summary for sales / homepage footnotes. */
export function buildEventComparisonCard(
  providers: readonly CyberProvider[],
  noun: EventComparisonNoun
): string {
  const monitor = providers.find((provider) => provider.id === 'perigon_monitor')
  if (!monitor?.metrics || monitor.status !== 'ran') {
    const reason = monitor?.lastError ? ` (${monitor.lastError})` : ''
    return `Event benchmark run completed; Perigon Monitor did not complete a successful poll${reason}.`
  }
  const incidentCount = monitor.metrics.incidentCount
  if (incidentCount === 0) {
    return `Event benchmark run completed. The monitor emitted no matching ${noun.plural}, so coverage is undefined.`
  }
  const others = providers.filter((provider) => provider.id !== 'perigon_monitor')
  const parts = others.map((provider) => {
    if (provider.status !== 'ran' || !provider.metrics) {
      const reason = provider.lastError ? ` (${provider.lastError})` : ''
      return `${provider.displayName} did not run${reason}`
    }
    const covered = Math.round((1 - provider.metrics.neverFoundShare) * 100)
    return `${provider.displayName} caught ${covered}%`
  })
  return `The monitor defined ${incidentCount} ${incidentCount === 1 ? noun.singular : noun.plural}. ${parts.join('. ')}. ${buildCyberDifferential(providers)}`
}

/** @deprecated Use buildEventComparisonCard with eventNoun from definition. */
export function buildCyberComparisonCard(providers: readonly CyberProvider[]): string {
  return buildEventComparisonCard(providers, {
    singular: 'cybersecurity breach',
    plural: 'cybersecurity breaches',
  })
}
